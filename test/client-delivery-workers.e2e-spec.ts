import { ConfigService } from "@nestjs/config";
import type Stripe from "stripe";
import { AllyWebhooksService } from "../src/modules/ally-webhooks/ally-webhooks.service";
import { BillingNotificationService } from "../src/modules/billing/billing-notification.service";
import { StripeService } from "../src/modules/billing/stripe.service";
import { defaultRules } from "../src/modules/communications/rules";
import { EmailService } from "../src/modules/email/email.service";
import { RemindersService } from "../src/modules/reminders/reminders.service";
import { ResourceDocumentsService } from "../src/modules/resource-documents/resource-documents.service";
import { TrainingService } from "../src/modules/training/training.service";
import { UsersService } from "../src/modules/users/users.service";
import { PrismaService } from "../src/prisma/prisma.service";

const start = new Date("2025-07-01T12:00:00.000Z");
const resource = {
  id: "profile", userId: "ally", displayName: "Exemple", contactPhone: null, allyType: null,
  city: "Québec", region: "QC", postalCode: "G1R 1A1", verificationStatus: "PENDING_VERIFICATION",
  publishStatus: "HIDDEN", onboardingState: "PENDING_VERIFICATION", backgroundCheckStatus: "PENDING",
  user: { email: "exemple@local.test" }
} as Parameters<AllyWebhooksService["sendApplicationEvent"]>[1];

function workers(goLive = "", nodeEnv = "production") {
  const config = new ConfigService({
    NODE_ENV: nodeEnv, CLIENT_EMAILS_GO_LIVE_AT: goLive, DEMO_MODE: "false",
    ALLY_TRAINING_ENABLED: "true", ALLY_TRAINING_EMAILS_ENABLED: "true",
    ALLY_TRAINING_EMAILS_START_AT: "2025-06-01T00:00:00.000Z",
    FAMILY_BILLING_EMAILS_ENABLED: "true", APP_FRONTEND_URL: "https://example.invalid",
    N8N_ALLY_WEBHOOK_URL: "https://example.invalid/webhook", N8N_ALLY_WEBHOOK_SECRET: "simulation"
  });
  const queue = () => ({
    findMany: jest.fn().mockResolvedValue([]),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    createMany: jest.fn().mockResolvedValue({ count: 1 })
  });
  const rule = { ...defaultRules.FAMILY, enabled: true };
  const rows = {
    communicationRule: {
      findMany: jest.fn().mockResolvedValue([rule]),
      findUnique: jest.fn().mockResolvedValue(null)
    },
    reminderLog: { ...queue(), findFirst: jest.fn().mockResolvedValue(null) },
    familyProfile: { findFirst: jest.fn().mockResolvedValue({ needsTags: [], user: resource.user }) },
    trainingEmailLog: queue(),
    familyBillingNotification: queue(),
    familyStripeCustomer: { findUnique: jest.fn().mockResolvedValue({
      id: "client", environment: "TEST", stripeCustomerId: "cus_local", billingReference: "lab",
      familyProfile: { isInternalTest: true, userId: "family", user: {
        emailVerifiedAt: start, status: "ACTIVE", role: "FAMILY", email: "famille@local.test"
      } }
    }) }
  };
  const db = rows as unknown as PrismaService;
  const send = jest.fn().mockResolvedValue({ ok: true, delivered: true, messageId: "simulation" });
  const email = { send } as unknown as EmailService;
  const stripe = { mode: "TEST", priceId: "price_local" } as StripeService;
  return {
    rows, send,
    reminders: new RemindersService(db, config, email, {} as ResourceDocumentsService),
    training: new TrainingService(db, config, email, {} as UsersService),
    financial: new BillingNotificationService(db, config, stripe, email),
    relay: new AllyWebhooksService(config)
  };
}

describe("Feu vert des envois aux clients", () => {
  beforeEach(() => { jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 200 })); });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each(["", "invalide", "2099-01-01T00:00:00.000Z"])(
    "ne consomme aucune file ni ne contacte n8n avant l’autorisation (%s)", async goLive => {
      const { reminders, training, financial, relay, rows, send } = workers(goLive);
      await reminders.processDueReminders(new Date(), false);
      await training.processDueEmails();
      await financial.processDueNotifications();
      await relay.sendApplicationEvent("ally.application.created", resource);
      expect(rows.communicationRule.findMany).not.toHaveBeenCalled();
      expect(rows.communicationRule.findUnique).not.toHaveBeenCalled();
      for (const queue of [rows.reminderLog, rows.trainingEmailLog, rows.familyBillingNotification]) {
        expect(queue.findMany).not.toHaveBeenCalled();
        expect(queue.updateMany).not.toHaveBeenCalled();
      }
      expect(send).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    }
  );

  it("conserve la trace d’une facture entrante pendant la pause sans traiter la file", async () => {
    const { financial, rows, send } = workers();
    const subscription = {
      id: "sub_local", customer: "cus_local", livemode: false, items: { data: [{ price: "price_local" }] },
      metadata: { kind: "FAMILY_SUBSCRIPTION", environment: "TEST", billingReference: "lab" }
    } as unknown as Stripe.Subscription;
    const invoice = {
      id: "in_local", customer: "cus_local", livemode: false,
      parent: { subscription_details: { subscription: "sub_local" } }
    } as unknown as Stripe.Invoice;
    await financial.enqueueInvoice(invoice, subscription, "TEST", start, false);
    await financial.processDueNotifications();
    expect(rows.familyBillingNotification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ type: "PAYMENT_RECEIPT", sourceEventAt: start })]
    }));
    expect(rows.familyBillingNotification.updateMany).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("écarte les échéances précédentes sans rattrapage et permet une échéance au feu vert", async () => {
    const { reminders, training, financial, rows, send } = workers(start.toISOString());
    rows.reminderLog.findMany.mockResolvedValue([{ id: "log", key: "FAMILY", slot: 0, scheduledFor: start }]);
    rows.communicationRule.findUnique.mockResolvedValueOnce({ ...defaultRules.FAMILY, enabled: true });
    await reminders.processDueReminders(new Date(), false);
    await training.processDueEmails();
    await financial.processDueNotifications();
    for (const queue of [rows.reminderLog, rows.trainingEmailLog]) {
      expect(queue.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ scheduledFor: { lt: start }, status: "PENDING" }),
        data: expect.objectContaining({ status: "SKIPPED" })
      });
      expect(queue.findMany.mock.calls[0][0].where.scheduledFor.gte).toEqual(start);
    }
    expect(rows.familyBillingNotification.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ OR: [{ sourceEventAt: { lt: start } }, { nextAttemptAt: { lt: start } }] }),
      data: expect.objectContaining({ status: "SUPPRESSED", suppressedReason: "before_delivery_start" })
    });
    expect(rows.familyBillingNotification.findMany.mock.calls[0][0].where).toMatchObject({
      sourceEventAt: { gte: start }, nextAttemptAt: { gte: start }
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("conserve le fonctionnement hors production sans date de démarrage", async () => {
    const { reminders, training, financial, rows } = workers("", "test");
    await reminders.processDueReminders(new Date(), false);
    await training.processDueEmails();
    await financial.processDueNotifications();
    for (const queue of [rows.reminderLog, rows.trainingEmailLog, rows.familyBillingNotification]) {
      expect(queue.findMany).toHaveBeenCalledTimes(1);
      expect(queue.updateMany).toHaveBeenCalledTimes(1);
    }
  });
});
