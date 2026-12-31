import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { clientDeliveryPaused, clientDeliveryStart } from "../email/client-delivery";
import { EmailService } from "../email/email.service";
import { CampaignDto, ImportDto, RuleDto } from "./communications.dto";
import { MarketingService } from "./marketing.service";
import { defaultRules } from "./rules";

export function validateRule(key: string, delays: number[]) {
  if (
    !Object.prototype.hasOwnProperty.call(defaultRules, key) ||
    (key === "TRAINING" && (delays.length !== 3 || delays[0] === 0)) ||
    (["WELCOME", "FAMILY"].includes(key) && delays.length !== 1) ||
    delays.some((days, i) => (key === "DRAFT" && days >= 30) || (i > 0 && delays[i - 1] >= days))
  ) {
    throw new BadRequestException(
      "Vérifiez le nombre et l’ordre des délais. Les rappels de brouillon doivent précéder le jour 30."
    );
  }
}

@Injectable()
export class CommunicationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CommunicationsService.name);
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private db: PrismaService,
    private config: ConfigService,
    private email: EmailService,
    private marketing: MarketingService
  ) {}

  onModuleInit() {
    if (this.config.get("NODE_ENV") === "test" || !this.enabled()) return;
    this.timer = setInterval(
      () => void this.processDue().catch(() => this.logger.error("Traitement des communications interrompu.")),
      30000
    );
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private enabled() {
    return this.config.get("NEWSLETTER_ENABLED") === "true";
  }

  async dashboard() {
    const [rules, subscribers, campaigns, stats] = await Promise.all([
      this.db.communicationRule.findMany(),
      this.db.newsletterSubscriber.findMany({
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          email: true,
          firstName: true,
          active: true,
          groups: true,
          sources: true,
          createdAt: true,
          unsubscribedAt: true,
          welcomedAt: true
        }
      }),
      this.db.newsletterCampaign.findMany({ orderBy: { createdAt: "desc" } }),
      this.db.newsletterEvent.groupBy({ by: ["campaignId", "type"], _count: true })
    ]);
    return {
      rules: Object.values(defaultRules).map((def) => rules.find((r) => r.key === def.key) ?? def),
      subscribers,
      campaigns: campaigns.map((c) => ({
        ...c,
        stats: Object.fromEntries(stats.filter((s) => s.campaignId === c.id).map((s) => [s.type, s._count]))
      })),
      newsletterEnabled: this.enabled(),
      clientDeliveryPaused: clientDeliveryPaused(this.config),
      mode: this.config.get("EMAIL_DELIVERY_MODE", "log"),
      testEmail: this.config.get("NEWSLETTER_TEST_EMAIL") || null
    };
  }

  async saveRule(key: string, dto: RuleDto) {
    validateRule(key, dto.delays);
    return this.db.communicationRule.upsert({ where: { key }, create: { key, ...dto }, update: dto });
  }

  async groups(id: string, groups: string[]) {
    const value = [...new Set(groups.map((g) => g.trim()).filter(Boolean))];
    return this.db.newsletterSubscriber.update({
      where: { id },
      data: { groups: value },
      select: { id: true, groups: true }
    });
  }

  async unsubscribe(where: { id: string } | { unsubscribeToken: string }) {
    const changed = await this.db.newsletterSubscriber.updateMany({
      where: { ...where, active: true },
      data: { active: false, unsubscribedAt: new Date(), welcomeAt: null, syncedAt: null }
    });
    if (changed.count && this.enabled()) {
      const sub = await this.db.newsletterSubscriber.findFirst({ where });
      if (sub)
        await this.marketing
          .syncWithdrawal(sub.email)
          .catch(() => this.logger.warn("Retrait enregistré dans FAB, synchronisation en attente."));
    }
    return { ok: true };
  }

  async importContacts(dto: ImportDto) {
    const uncertain = new Set(
      dto.contacts.filter((c) => ["test", "unknown"].includes(c.status)).map((c) => c.email)
    );
    const incoming = new Map<
      string,
      { firstName: string; email: string; proofs: Map<string, Date>; excluded: boolean }
    >();
    for (const row of dto.contacts) {
      const current = incoming.get(row.email) ?? {
        email: row.email,
        firstName: row.firstName,
        proofs: new Map<string, Date>(),
        excluded: false
      };
      if (row.status === "unsubscribed" || row.status === "invalid") current.excluded = true;
      if (row.status === "confirmed" && row.consentAt && Date.parse(row.consentAt) <= Date.now()) {
        const date = new Date(row.consentAt);
        const previous = current.proofs.get(row.source);
        if (!previous || date > previous) current.proofs.set(row.source, date);
      }
      incoming.set(row.email, current);
    }
    const existing = await this.db.newsletterSubscriber.findMany({
      where: { email: { in: [...incoming.keys()] } }
    });
    const old = new Map(existing.map((row) => [row.email, row]));
    const records = [...incoming.values()];
    const withdrawn = records.filter((r) => r.excluded);
    const accepted = records.filter(
      (r) => !r.excluded && !uncertain.has(r.email) && r.proofs.size > 0 && old.get(r.email)?.active !== false
    );
    const added = accepted.filter((r) => !old.has(r.email));
    const capacity = clientDeliveryPaused(this.config) ? null : await this.marketing.capacity(added).catch(() => null);
    if (dto.confirm) {
      await this.db.$transaction(async (tx) => {
        const now = new Date();
        const excludedEmails = withdrawn.map((r) => r.email);
        await tx.newsletterSubscriber.updateMany({
          where: { email: { in: excludedEmails }, active: true },
          data: { active: false, unsubscribedAt: now, welcomeAt: null, syncedAt: null }
        });
        await tx.newsletterSubscriber.createMany({
          data: withdrawn.map((r) => ({
            email: r.email,
            firstName: "",
            sources: [],
            active: false,
            unsubscribedAt: now,
            groups: [],
            syncedAt: now
          })),
          skipDuplicates: true
        });
        await tx.newsletterSubscriber.createMany({
          data: added.map((r) => ({
            email: r.email,
            firstName: r.firstName,
            sources: [...r.proofs.keys()],
            groups: [],
            createdAt: new Date(Math.min(...Array.from(r.proofs.values(), date => date.getTime())))
          })),
          skipDuplicates: true
        });
        await tx.newsletterConsent.createMany({
          // Le journal impose une provenance par preuve. Conserver aussi la date propre à chacune.
          data: accepted.flatMap((r) => Array.from(r.proofs, ([source, submittedAt]) => ({
            requestId: "import:" + source + ":" + r.email,
            email: r.email,
            firstName: r.firstName,
            source,
            consentVersion: "migration-fab",
            consentText: "Consentement FAB vérifié à la reprise du fichier historique",
            status: "IMPORTED",
            submittedAt,
            completedAt: now,
            ipAddress: "",
            userAgent: ""
          }))),
          skipDuplicates: true
        });
        for (const source of ["site", "congres"]) {
          await tx.newsletterSubscriber.updateMany({
            where: {
              email: { in: accepted.filter((r) => r.proofs.has(source)).map((r) => r.email) },
              active: true,
              NOT: { sources: { has: source } }
            },
            data: { sources: { push: source } }
          });
        }
      });
    }
    return {
      confirmed: dto.confirm,
      added: added.length,
      retained: accepted.length - added.length,
      excluded: records.length - accepted.length,
      duplicates: dto.contacts.length - incoming.size,
      capacity
    };
  }

  async saveCampaign(dto: CampaignDto, id?: string) {
    if (
      !!dto.link !== !!dto.button ||
      [dto.subject, dto.body, dto.title, dto.button, dto.photo, dto.link].some((s) => s?.includes("{{"))
    ) {
      throw new BadRequestException(
        "Fournissez un lien et son libellé ensemble. Les variables de gabarit sont réservées à FAB."
      );
    }
    const data = {
      ...dto,
      group: dto.group || null,
      button: dto.button || null,
      link: dto.link || null,
      photo: dto.photo || null
    };
    if (!id) return this.db.newsletterCampaign.create({ data });
    const saved = await this.db.newsletterCampaign.updateMany({ where: { id, status: "DRAFT" }, data });
    if (!saved.count) throw new ConflictException("Cette édition n’est plus modifiable.");
    return this.db.newsletterCampaign.findUniqueOrThrow({ where: { id } });
  }

  async testCampaign(id: string) {
    if (clientDeliveryPaused(this.config)) throw new BadRequestException("Les envois sont en pause.");
    const to = this.config.get<string>("NEWSLETTER_TEST_EMAIL");
    if (!to || !this.enabled())
      throw new BadRequestException("Configurez la boîte d’essai et activez l’infolettre.");
    const campaign = await this.db.newsletterCampaign.findUniqueOrThrow({ where: { id } });
    const result = await this.email.send({
      to,
      subject: "[Essai FAB] " + campaign.subject,
      html: this.marketing.render(campaign),
      sensitive: true
    });
    if (!result.ok) throw new ServiceUnavailableException("Le fournisseur n’a pas confirmé l’envoi d’essai.");
    return { accepted: result.delivered };
  }

  async schedule(id: string, at?: string) {
    if (clientDeliveryPaused(this.config)) throw new BadRequestException("Les envois sont en pause.");
    if (!this.enabled() || this.config.get("EMAIL_DELIVERY_MODE") === "log")
      throw new BadRequestException("La diffusion est désactivée.");
    if (at && Date.parse(at) <= Date.now()) throw new BadRequestException("Choisissez une date future.");
    const changed = await this.db.newsletterCampaign.updateMany({
      where: { id, status: "DRAFT", broadcastId: null },
      data: { scheduledAt: at ? new Date(at) : new Date(), status: "SCHEDULED", error: null }
    });
    if (!changed.count) throw new ConflictException("Cette édition a déjà été programmée ou envoyée.");
    return { scheduled: true };
  }

  async cancel(id: string) {
    const changed = await this.db.newsletterCampaign.updateMany({
      where: { id, status: { in: ["SCHEDULED", "FAILED"] }, broadcastId: null },
      data: { scheduledAt: null, status: "DRAFT", error: null }
    });
    if (!changed.count) throw new ConflictException("Cette édition ne peut plus être annulée.");
    return { cancelled: true };
  }

  async processDue() {
    const mode = this.config.get("EMAIL_DELIVERY_MODE");
    if (
      this.busy ||
      !this.enabled() ||
      this.config.get("DEMO_MODE") === "true" ||
      !["live", "allowlist"].includes(mode)
    )
      return;
    const test = this.config.get<string>("NEWSLETTER_TEST_EMAIL")?.toLowerCase();
    if (
      mode === "allowlist" &&
      (!test || test !== this.config.get<string>("EMAIL_ALLOWLIST")?.toLowerCase().trim())
    )
      return;
    const allowed = mode === "allowlist" ? { email: test } : {};
    this.busy = true;
    try {
      // Un retrait reste prioritaire, même lorsque les envois sont en pause.
      const pending = await this.db.newsletterSubscriber.findMany({
        where: { ...allowed, active: false, syncedAt: null },
        take: 10
      });
      for (const row of pending)
        await this.marketing.syncWithdrawal(row.email).catch(() => this.logger.warn("Retrait à resynchroniser."));
      if (clientDeliveryPaused(this.config)) return;
      const start = clientDeliveryStart(this.config);
      const due = { ...(start ? { gte: start } : {}), lte: new Date() };
      if (start) {
        // Une édition échue reste modifiable. Une nouvelle programmation exige un geste de l’admin.
        await this.db.newsletterCampaign.updateMany({
          where: { status: "SCHEDULED", broadcastId: null, scheduledAt: { lt: start } },
          data: { status: "DRAFT", scheduledAt: null, error: "Échéance passée pendant la pause. Reprogrammez cette édition." }
        });
        await this.db.newsletterSubscriber.updateMany({
          where: { ...allowed, active: true, welcomedAt: null, welcomeAt: { lt: start } },
          data: { welcomeAt: null }
        });
      }
      // Après une panne, ne jamais relancer automatiquement une diffusion potentiellement acceptée.
      await this.db.newsletterCampaign.updateMany({
        where: { status: "PROCESSING", updatedAt: { lt: new Date(Date.now() - 3600000) } },
        data: { status: "FAILED", error: "Traitement interrompu. Vérifiez la diffusion chez Resend." }
      });
      const welcome =
        (await this.db.communicationRule.findUnique({ where: { key: "WELCOME" } })) ?? defaultRules.WELCOME;
      if (welcome.enabled) {
        const rows = await this.db.newsletterSubscriber.findMany({
          where: { ...allowed, active: true, welcomedAt: null, welcomeAt: due },
          take: 10
        });
        for (const row of rows) {
          const claim = await this.db.newsletterSubscriber.updateMany({
            where: { id: row.id, active: true, welcomedAt: null, welcomeAt: row.welcomeAt },
            data: { welcomeAt: new Date(Date.now() + 600000) }
          });
          if (!claim.count) continue;
          const url =
            this.config.getOrThrow<string>("APP_FRONTEND_URL").replace(/\/$/, "") +
            "/infolettre/desabonnement#" +
            row.unsubscribeToken;
          const result = await this.email.send({
            to: row.email,
            subject: welcome.subject,
            html: this.marketing.render(welcome, url),
            sensitive: true,
            idempotencyKey: "fab-welcome-" + row.id
          });
          if (result.ok && result.delivered)
            await this.db.newsletterSubscriber.update({
              where: { id: row.id },
              data: { welcomedAt: new Date(), welcomeAt: null }
            });
        }
      }
      // Réserver une seule édition à la fois, même avec plusieurs serveurs.
      // Libérer la transaction avant les appels à Resend.
      const campaign = await this.db.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('fab-newsletter-dispatch', 0))`;
        if (await tx.newsletterCampaign.findFirst({ where: { status: "PROCESSING" }, select: { id: true } }))
          return null;
        const row = await tx.newsletterCampaign.findFirst({
          where: { status: "SCHEDULED", broadcastId: null, scheduledAt: due },
          orderBy: [{ scheduledAt: "asc" }, { id: "asc" }]
        });
        if (!row) return null;
        const claim = await tx.newsletterCampaign.updateMany({
          where: { id: row.id, status: "SCHEDULED", scheduledAt: row.scheduledAt, updatedAt: row.updatedAt },
          data: { status: "PROCESSING" }
        });
        return claim.count ? row : null;
      });
      if (!campaign) return;
      try {
        await this.marketing.broadcast(campaign);
        await this.db.newsletterCampaign.update({
          where: { id: campaign.id },
          data: { status: "ACCEPTED", sentAt: new Date() }
        });
      } catch (err) {
        const error =
          err instanceof BadRequestException
            ? err.message
            : "Envoi non confirmé. Vérifiez le journal Resend avant toute reprise.";
        await this.db.newsletterCampaign.update({ where: { id: campaign.id }, data: { status: "FAILED", error } });
      }
    } finally {
      this.busy = false;
    }
  }
}
