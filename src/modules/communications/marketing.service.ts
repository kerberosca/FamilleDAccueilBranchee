import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NewsletterCampaign } from "@prisma/client";
import { Resend } from "resend";
import { setTimeout as pause } from "node:timers/promises";
import { PrismaService } from "../../prisma/prisma.service";
import { clientDeliveryPaused, clientDeliveryStart } from "../email/client-delivery";
import { buildFabEmail } from "../email/fab-email.templates";
import { MessageDto } from "./communications.dto";

const LIMIT = 1000;
type Recipient = { email: string; firstName: string };
type Audience = { email: string; id: string; unsubscribed: boolean };

export function checkCapacity(all: Audience[], selected: Recipient[]) {
  const current = new Map(all.map((c) => [c.email.toLowerCase(), c]));
  const added = new Set(selected.filter((c) => !current.has(c.email)).map((c) => c.email)).size;
  return {
    used: current.size,
    added,
    limit: LIMIT,
    warning: current.size + added >= 800,
    exceeds: current.size + added > LIMIT
  };
}

@Injectable()
export class MarketingService {
  constructor(
    private config: ConfigService,
    private db: PrismaService
  ) {}

  private ensureDeliveryAllowed(campaign: NewsletterCampaign) {
    if (clientDeliveryPaused(this.config)) throw new BadRequestException("Les envois sont en pause.");
    const start = clientDeliveryStart(this.config);
    if (start && (!campaign.scheduledAt || campaign.scheduledAt < start)) {
      throw new BadRequestException("Cette édition doit être reprogrammée après la pause.");
    }
  }

  private client() {
    const key = this.config.get<string>("RESEND_MARKETING_API_KEY") || this.config.get<string>("RESEND_API_KEY");
    if (!key) throw new ServiceUnavailableException("Accès Resend Marketing non configuré.");
    return new Resend(key);
  }

  private async result<T>(promise: Promise<{ data: T | null; error: unknown }>): Promise<T> {
    const response = await promise;
    if (response.error || !response.data)
      throw new ServiceUnavailableException(
        "Opération Resend non confirmée. Vérifiez les droits, les quotas et le journal du fournisseur."
      );
    return response.data;
  }

  private async allPages<T extends { id: string }>(
    read: (after?: string) => Promise<{ data: T[]; has_more: boolean }>
  ): Promise<T[]> {
    const rows: T[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    for (;;) {
      const page = await read(after);
      if (typeof page.has_more !== "boolean" || (page.has_more && !page.data.length))
        throw new ServiceUnavailableException("Liste Resend incomplète.");
      for (const row of page.data) {
        if (!row.id || seen.has(row.id)) throw new ServiceUnavailableException("Pagination Resend incohérente.");
        seen.add(row.id);
        rows.push(row);
      }
      if (!page.has_more) return rows;
      after = page.data.at(-1)!.id;
      await pause(550);
    }
  }

  private async contacts(resend: Resend, segmentId?: string): Promise<Audience[]> {
    const contacts = await this.allPages(after => this.result(resend.contacts.list({ segmentId, limit: 100, after })));
    if (new Set(contacts.map(c => c.email.toLowerCase())).size !== contacts.length)
      throw new ServiceUnavailableException("Adresse en double dans la liste Resend.");
    return contacts;
  }

  private async campaignSegment(resend: Resend, campaign: NewsletterCampaign) {
    // Un segment dédié par mode, jamais le segment par défaut ou celui d’un autre projet.
    const name = this.config.get("EMAIL_DELIVERY_MODE") === "allowlist" ? "FAB - Essais" : "FAB - Infolettres";
    await pause(550);
    const segments = await this.allPages(after => this.result(resend.segments.list({ limit: 100, after })));
    const matches = segments.filter(segment => segment.name === name);
    if (matches.length > 1) throw new BadRequestException("Plusieurs segments Resend portent le même nom.");
    const existing = matches[0];
    let id: string;
    let members: Audience[] = [];
    if (existing) {
      id = existing.id;
      const known = await this.db.newsletterCampaign.findFirst({ where: { segmentId: id }, select: { id: true } });
      if (!known) throw new BadRequestException("Segment Resend non reconnu par FAB. Vérifiez son origine.");
      await pause(550);
      const broadcasts = await this.allPages(after => this.result(resend.broadcasts.list({ limit: 100, after })));
      if (broadcasts.some(b => (b.segment_id === id || b.audience_id === id) && b.status !== "sent"))
        throw new BadRequestException("Une autre édition utilise ce segment. Vérifiez ses brouillons et envois dans Resend.");
      await pause(550);
      members = await this.contacts(resend, id);
      if (members.some(m => !this.allowed(m.email.toLowerCase())))
        throw new BadRequestException("Le segment d’essai contient une adresse non autorisée.");
    } else {
      await pause(550);
      id = (await this.result(resend.segments.create({ name }))).id;
    }
    await this.db.newsletterCampaign.update({ where: { id: campaign.id }, data: { segmentId: id } });
    return { id, members };
  }

  async capacity(pending: Recipient[] = []) {
    const existing = await this.db.newsletterSubscriber.findMany({
      where: { active: true },
      select: { email: true, firstName: true }
    });
    return checkCapacity(await this.contacts(this.client()), [...existing, ...pending]);
  }

  render(
    message: MessageDto & { photo?: string | null; link?: string | null; button?: string | null },
    unsubscribeUrl?: string
  ) {
    const address = this.config.get<string>("NEWSLETTER_SENDER_ADDRESS");
    return buildFabEmail({
      broadcast: unsubscribeUrl === "{{{RESEND_UNSUBSCRIBE_URL}}}",
      title: message.title,
      intro: message.body,
      eyebrow: "L’infolettre FAB",
      photo: message.photo ?? undefined,
      action: message.link && message.button ? { label: message.button, href: message.link } : undefined,
      frontendUrl: this.config.getOrThrow("APP_FRONTEND_URL"),
      unsubscribeUrl,
      footerText: [
        "Forméduc · Famille d’accueil branchée",
        address,
        this.config.get("EMAIL_FROM"),
        unsubscribeUrl
          ? "Vous recevez l’infolettre à la suite de votre inscription."
          : "Aperçu d’essai, aucune inscription effectuée."
      ]
        .filter(Boolean)
        .join(" · ")
    });
  }

  private allowed(email: string) {
    const mode = this.config.get("EMAIL_DELIVERY_MODE");
    if (mode === "live") return true;
    const test = this.config.get<string>("NEWSLETTER_TEST_EMAIL")?.toLowerCase();
    return (
      mode === "allowlist" &&
      !!test &&
      email === test &&
      this.config.get<string>("EMAIL_ALLOWLIST")?.trim().toLowerCase() === test
    );
  }

  async syncWithdrawal(email: string) {
    if (!this.allowed(email)) return;
    const resend = this.client();
    const found = await resend.contacts.get({ email });
    if (found.error && found.error.name !== "not_found") throw new ServiceUnavailableException();
    if (found.data && !found.data.unsubscribed) {
      await this.result(resend.contacts.update({ id: found.data.id, unsubscribed: true }));
    }
    await this.db.newsletterSubscriber.updateMany({
      where: { email, active: false },
      data: { syncedAt: new Date() }
    });
  }

  async broadcast(campaign: NewsletterCampaign) {
    this.ensureDeliveryAllowed(campaign);
    const from = this.config.get<string>("EMAIL_FROM");
    if (!from || !this.config.get("NEWSLETTER_SENDER_ADDRESS") || !this.config.get("RESEND_WEBHOOK_SECRET")) {
      throw new BadRequestException(
        "Vérifiez l’expéditeur, l’adresse postale et la configuration des événements Resend."
      );
    }
    const where = { active: true, ...(campaign.group ? { groups: { has: campaign.group } } : {}) };
    const recipients = await this.db.newsletterSubscriber.findMany({
      where,
      select: { email: true, firstName: true }
    });
    if (!recipients.length) throw new BadRequestException("Aucun destinataire actif.");
    if (recipients.length > LIMIT || recipients.some((r) => !this.allowed(r.email))) {
      throw new BadRequestException("Liste non autorisée ou supérieure à 1 000 contacts. Aucun envoi.");
    }

    const resend = this.client();
    const all = await this.contacts(resend);
    if (checkCapacity(all, recipients).exceeds)
      throw new BadRequestException("La capacité du forfait gratuit est dépassée.");
    const byEmail = new Map(all.map((c) => [c.email.toLowerCase(), c]));
    const permitted: Recipient[] = [];
    for (const user of recipients) {
      if (byEmail.get(user.email)?.unsubscribed) await this.withdrawByProvider(user.email);
      else permitted.push(user);
    }
    if (!permitted.length) throw new BadRequestException("Aucun destinataire admissible.");
    const segment = await this.campaignSegment(resend, campaign);
    const selected = new Set(permitted.map(r => r.email));
    const retained = new Set<string>();
    for (const member of segment.members) {
      const email = member.email.toLowerCase();
      if (!selected.has(email)) {
        // Retirer uniquement l’association, le contact conserve son abonnement et ses autres groupes.
        await pause(550);
        await this.result(resend.contacts.segments.remove({ contactId: member.id, segmentId: segment.id }));
      } else {
        if (member.unsubscribed || byEmail.get(email)?.id !== member.id)
          throw new BadRequestException("La liste Resend a changé pendant la préparation.");
        retained.add(email);
      }
    }
    const expected = new Set<string>();
    for (const user of permitted) {
      if (retained.has(user.email)) {
        expected.add(user.email);
        continue;
      }
      const current = byEmail.get(user.email);
      await pause(550);
      if (!(await this.db.newsletterSubscriber.count({ where: { ...where, email: user.email } }))) continue;
      if (current) {
        await this.result(resend.contacts.segments.add({ contactId: current.id, segmentId: segment.id }));
      } else {
        await this.result(
          resend.contacts.create({ email: user.email, firstName: user.firstName, segments: [{ id: segment.id }] })
        );
      }
      expected.add(user.email);
    }
    if (!expected.size) throw new BadRequestException("Aucun destinataire admissible.");
    await pause(550);
    const draft = await this.result(
      resend.broadcasts.create({
        name: "FAB " + campaign.id,
        segmentId: segment.id,
        from,
        subject: campaign.subject,
        html: this.render(campaign, "{{{RESEND_UNSUBSCRIBE_URL}}}")
      })
    );
    await pause(550);
    const confirmed = await this.contacts(resend, segment.id);
    const addresses = confirmed.map((c) => c.email.toLowerCase());
    if (
      addresses.length !== expected.size ||
      confirmed.some(
        (c) => c.unsubscribed || !expected.has(c.email.toLowerCase()) || !this.allowed(c.email.toLowerCase())
      )
    ) {
      throw new BadRequestException("La liste Resend ne correspond pas aux destinataires. Diffusion interrompue.");
    }
    await pause(550);
    const valid = await this.db.newsletterSubscriber.count({ where: { ...where, email: { in: addresses } } });
    if (valid !== expected.size)
      throw new BadRequestException(
        "Les inscriptions ont changé. Revérifiez la liste avant une nouvelle tentative."
      );
    // Enregistrer l’identifiant AVANT la demande irréversible. Aucun renvoi automatique en cas de réponse ambiguë.
    await this.db.newsletterCampaign.update({
      where: { id: campaign.id },
      data: { broadcastId: draft.id, recipients: valid }
    });
    // La préparation d’un grand segment peut prendre plusieurs minutes.
    this.ensureDeliveryAllowed(campaign);
    await this.result(resend.broadcasts.send(draft.id));
  }

  private async withdrawByProvider(email: string) {
    await this.db.newsletterSubscriber.updateMany({
      where: { email: email.toLowerCase(), active: true },
      data: { active: false, welcomeAt: null, unsubscribedAt: new Date(), syncedAt: new Date() }
    });
  }

  async withdrawals(id: string) {
    const campaign = await this.db.newsletterCampaign.findUnique({ where: { id } });
    if (!campaign?.broadcastId || campaign.status !== "ACCEPTED")
      throw new BadRequestException("Diffusion non confirmée.");
    const resend = this.client();
    const rows = await this.allPages(after => this.result(
      resend.broadcasts.recipients(campaign.broadcastId!, { type: "unsubscribed", limit: 100, after })
    ));
    for (const row of rows) {
      await this.withdrawByProvider(row.email);
      await this.db.newsletterEvent.createMany({
        data: [
          { id: "withdraw:" + id + ":" + row.id, campaignId: id, messageId: row.id, type: "email.unsubscribed" }
        ],
        skipDuplicates: true
      });
    }
    const total = rows.length;
    return { total };
  }

  async webhook(payload: string, headers: { id: string; timestamp: string; signature: string }) {
    const webhookSecret = this.config.get<string>("RESEND_WEBHOOK_SECRET");
    if (!webhookSecret || !payload) throw new UnauthorizedException();
    let event;
    try {
      event = this.client().webhooks.verify({ payload, headers, webhookSecret });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      (event.type === "contact.updated" || event.type === "contact.deleted" || event.type === "contact.created") &&
      (event.data.unsubscribed || event.type === "contact.deleted")
    ) {
      await this.withdrawByProvider(event.data.email);
    }
    if ("broadcast_id" in event.data && event.data.broadcast_id && "email_id" in event.data) {
      const campaign = await this.db.newsletterCampaign.findUnique({
        where: { broadcastId: event.data.broadcast_id }
      });
      if (campaign) {
        await this.db.newsletterEvent.createMany({
          data: [{ id: headers.id, campaignId: campaign.id, type: event.type, messageId: event.data.email_id }],
          skipDuplicates: true
        });
        if ((event.type === "email.complained" || event.type === "email.bounced") && event.data.to.length === 1) {
          await this.withdrawByProvider(event.data.to[0]);
        }
      }
    }
    return { received: true };
  }
}
