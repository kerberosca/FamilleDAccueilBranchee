import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CommunicationRule, Prisma, ReminderLog, TrainingEmailStatus } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { clientDeliveryPaused, clientDeliveryStart } from "../email/client-delivery";
import { EmailService, SendMailResult } from "../email/email.service";
import { buildFabEmail } from "../email/fab-email.templates";
import { ResourceDocumentsService } from "../resource-documents/resource-documents.service";
import { DAY_MS, eligibleUser, familyNeedsInvitation, SIMULATED_EMAIL } from "./reminder-policy";

const ACTIONS = {
  DRAFT: { label: "Reprendre ma candidature", next: "/onboarding/resource" },
  DOCUMENTS: { label: "Consulter mon espace privé", next: "/me#documents" },
  FAMILY: { label: "Mettre à jour mon profil", next: "/me" }
};
const BATCH = 200;
const documentFields = {
  allyRegistration: true,
  backgroundCheckStatus: true,
  documents: { where: { deletedAt: null }, select: { type: true } },
  documentDecisions: { select: { type: true, decision: true } }
} satisfies Prisma.ResourceProfileSelect;
const activeApplication: Prisma.ResourceProfileWhereInput = {
  verificationStatus: { in: ["PENDING_VERIFICATION", "VERIFIED"] },
  publishStatus: { not: "SUSPENDED" }
};
const historyFields = { id: true, status: true, scheduledFor: true, sentAt: true, lastError: true };
type Target = { id: string; userId: string; baseline: Date };

@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemindersService.name);
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
    private readonly documents: ResourceDocumentsService
  ) {}

  onModuleInit() {
    if (clientDeliveryPaused(this.config) || this.config.get<string>("NODE_ENV") === "test") return;
    let nextScan = 0;
    const tick = async () => {
      if (this.processing) return;
      const scan = Date.now() >= nextScan;
      try {
        await this.processDueReminders(new Date(), scan);
        if (scan) nextScan = Date.now() + 15 * 60_000;
      } catch {
        this.logger.warn("Traitement des rappels reporté au prochain passage.");
      }
    };
    this.timer = setInterval(() => void tick(), 60_000);
    this.timer.unref();
    void tick();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async processDueReminders(now = new Date(), scan = true) {
    if (this.processing || clientDeliveryPaused(this.config) || this.config.get<string>("DEMO_MODE") === "true") return;
    const start = clientDeliveryStart(this.config);
    this.processing = true;
    try {
      const rules = await this.prisma.communicationRule.findMany({
        where: { key: { in: Object.keys(ACTIONS) }, enabled: true }
      });
      if (!rules.length) return;
      await this.prisma.reminderLog.updateMany({
        where: { status: "PROCESSING", processingAt: { lt: new Date(now.getTime() - 10 * 60_000) } },
        data: { status: "PENDING", processingAt: null }
      });
      if (scan) {
        for (const rule of rules) await this.plan(rule, now);
      }
      // Le premier balayage peut aussi créer des échéances historiques.
      if (start) await this.prisma.reminderLog.updateMany({
        where: { status: "PENDING", scheduledFor: { lt: start } },
        data: { status: "SKIPPED", lastError: "Échéance antérieure à l’autorisation d’envoi" }
      });
      const due = await this.prisma.reminderLog.findMany({
        where: { key: { in: rules.map((rule) => rule.key) }, status: "PENDING", scheduledFor: { gte: start, lte: now } },
        orderBy: { scheduledFor: "asc" },
        take: 20
      });
      for (const log of due) await this.process(log, now);
    } finally {
      this.processing = false;
    }
  }

  private async candidates(key: string, now: Date, after?: string) {
    const page = { take: BATCH, orderBy: { id: "asc" as const } };
    const id = after ? { gt: after } : undefined;
    const user = { ...eligibleUser, reminderLogs: { none: { key } } };
    const fields = { id: true, userId: true, createdAt: true };
    if (key === "DRAFT") {
      // Une nouvelle candidature a son propre identifiant, même sur un ancien compte.
      const drafts = await this.prisma.allyDraft.findMany({
        ...page,
        where: {
          id, user: { ...eligibleUser, resourceProfile: null },
          remindersAllowed: true, updatedAt: { gt: new Date(now.getTime() - 30 * DAY_MS) }
        },
        select: { id: true, userId: true, updatedAt: true }
      });
      return drafts.map((draft) => ({ ...draft, baseline: draft.updatedAt, eligible: true }));
    }
    if (key === "FAMILY") {
      const families = await this.prisma.familyProfile.findMany({
        ...page, where: { id, user }, select: { ...fields, needsTags: true, availability: true }
      });
      return families.map((family) => ({
        id: family.id, userId: family.userId, baseline: family.createdAt, eligible: familyNeedsInvitation(family)
      }));
    }
    const profiles = await this.prisma.resourceProfile.findMany({
      ...page, where: { id, user, ...activeApplication }, select: { ...fields, ...documentFields }
    });
    return profiles.map((profile) => ({
      id: profile.id, userId: profile.userId, baseline: profile.createdAt,
      eligible: !this.documents.reminderRequirements(profile).complete
    }));
  }

  private async plan(rule: CommunicationRule, now: Date) {
    let after: string | undefined;
    const delays = rule.key === "FAMILY" ? rule.delays.slice(0, 1) : rule.delays;
    const rows = (target: Target) => {
      // À la première activation, ne pas envoyer immédiatement tout le retard des profils existants.
      const baseline = rule.key === "DRAFT"
        ? target.baseline.getTime()
        : Math.max(target.baseline.getTime(), rule.updatedAt.getTime());
      return delays.map((days, slot) => ({
        key: rule.key, userId: target.userId, targetId: target.id, slot,
        scheduledFor: new Date(baseline + days * DAY_MS)
      }));
    };
    for (;;) {
      const page = await this.candidates(rule.key, now, after);
      const data = page.filter((target) => target.eligible).flatMap(rows);
      if (data.length) await this.prisma.reminderLog.createMany({ data, skipDuplicates: true });
      if (page.length < BATCH) break;
      after = page[page.length - 1].id;
    }
  }

  // Relire le dossier et le courriel confirmé, sans utiliser le rôle de la dernière session.
  private async recipient(log: ReminderLog, now: Date) {
    const where = { id: log.targetId, userId: log.userId, user: eligibleUser };
    const user = { select: { email: true } };
    if (log.key === "DRAFT") {
      const draft = await this.prisma.allyDraft.findFirst({
        where: {
          ...where, remindersAllowed: true, user: { ...eligibleUser, resourceProfile: null },
          updatedAt: { gt: new Date(now.getTime() - 30 * DAY_MS) }
        },
        select: { user, updatedAt: true }
      });
      return draft ? { email: draft.user.email, editedAt: draft.updatedAt } : null;
    }
    if (log.key === "FAMILY") {
      const profile = await this.prisma.familyProfile.findFirst({
        where, select: { user, needsTags: true, availability: true }
      });
      return profile && familyNeedsInvitation(profile) ? { email: profile.user.email } : null;
    }
    const profile = await this.prisma.resourceProfile.findFirst({
      where: { ...where, ...activeApplication }, select: { user, ...documentFields }
    });
    return profile && !this.documents.reminderRequirements(profile).complete ? { email: profile.user.email } : null;
  }

  private async process(log: ReminderLog, now: Date) {
    if (clientDeliveryPaused(this.config)) return;
    const claimed = await this.prisma.reminderLog.updateMany({
      where: { id: log.id, status: "PENDING", scheduledFor: { gte: clientDeliveryStart(this.config), lte: now } },
      data: { status: "PROCESSING", processingAt: now }
    });
    if (!claimed.count) return;
    const finish = (data: Prisma.ReminderLogUpdateManyMutationInput) => this.prisma.reminderLog.updateMany({
      where: { id: log.id, status: "PROCESSING", processingAt: now },
      data: { processingAt: null, ...data }
    });
    const rule = await this.prisma.communicationRule.findUnique({ where: { key: log.key } });
    if (!rule?.enabled) return finish({ status: "PENDING" });
    const days = rule.delays[log.slot];
    if (days === undefined) return finish({ status: "SKIPPED" });
    // Si plusieurs dates sont dépassées, ne conserver que la plus récente.
    const newer = await this.prisma.reminderLog.findFirst({
      where: {
        key: log.key, targetId: log.targetId, slot: { gt: log.slot },
        scheduledFor: { lte: now }, status: { not: "SKIPPED" }
      },
      select: { id: true }
    });
    if (newer) return finish({ status: "SKIPPED" });
    const recipient = await this.recipient(log, now);
    if (!recipient) {
      await this.prisma.reminderLog.updateMany({
        where: { key: log.key, targetId: log.targetId, status: "PENDING" },
        data: { status: "SKIPPED" }
      });
      return finish({ status: "SKIPPED" });
    }
    if (recipient.editedAt) {
      const scheduledFor = new Date(recipient.editedAt.getTime() + days * DAY_MS);
      if (scheduledFor > now) return finish({ status: "PENDING", scheduledFor });
    }
    if (clientDeliveryPaused(this.config)) return finish({ status: "PENDING" });
    const frontendUrl = this.config.get<string>("APP_FRONTEND_URL", "http://localhost:3002").replace(/\/$/, "");
    const action = ACTIONS[log.key as keyof typeof ACTIONS];
    let result: SendMailResult;
    try {
      result = await this.email.send({
        to: recipient.email, sensitive: true, idempotencyKey: `fab-reminder-${log.id}`,
        subject: rule.subject,
        html: buildFabEmail({
          frontendUrl, title: rule.title, intro: rule.body,
          action: { label: action.label, href: `${frontendUrl}/login?next=${encodeURIComponent(action.next)}` }
        })
      });
    } catch {
      result = { ok: false, delivered: false };
    }
    if (result.ok) {
      return finish({
        status: "SENT", sentAt: now, providerMessageId: result.messageId ?? null,
        lastError: result.delivered ? null : SIMULATED_EMAIL
      });
    }
    const retryCount = log.retryCount + 1;
    return finish({
      status: retryCount >= 5 ? "FAILED" : "PENDING",
      retryCount, scheduledFor: new Date(now.getTime() + 5 * 2 ** retryCount * 60_000),
      lastError: "Erreur d’envoi"
    });
  }

  async history() {
    const query = {
      where: { status: { in: [TrainingEmailStatus.SENT, TrainingEmailStatus.FAILED, TrainingEmailStatus.SKIPPED] } },
      orderBy: { scheduledFor: "desc" as const }, take: 50
    };
    const name = { select: { displayName: true } };
    const [reminders, training] = await this.prisma.$transaction([
      this.prisma.reminderLog.findMany({
        ...query, select: {
          ...historyFields, key: true, user: { select: { familyProfile: name, resourceProfile: name } }
        }
      }),
      this.prisma.trainingEmailLog.findMany({
        ...query, select: { ...historyFields, enrollment: { select: { resourceProfile: name } } }
      })
    ]);
    const items = [
      ...reminders.map(({ user, ...log }) => ({
        ...log, displayName: log.key === "FAMILY" ? user.familyProfile?.displayName : user.resourceProfile?.displayName
      })),
      ...training.map(({ enrollment, ...log }) => ({
        ...log, key: "TRAINING", displayName: enrollment.resourceProfile.displayName
      }))
    ].sort((a, b) => (b.sentAt ?? b.scheduledFor).getTime() - (a.sentAt ?? a.scheduledFor).getTime());
    return {
      items: items.slice(0, 50).map(({ lastError, displayName, ...log }) => ({
        ...log, displayName: displayName ?? null, simulated: lastError === SIMULATED_EMAIL
      }))
    };
  }
}
