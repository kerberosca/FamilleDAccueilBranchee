import { ConfigService } from "@nestjs/config";
import {
  FamilyBillingNotificationStatus as Status,
  FamilyBillingNotificationType as Kind,
  Role,
  StripeEnvironment,
  UserStatus
} from "@prisma/client";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import Stripe from "stripe";
import { BillingNotificationService } from "../src/modules/billing/billing-notification.service";
import { StripeService } from "../src/modules/billing/stripe.service";
import { EmailService, SendMailOptions, SendMailResult } from "../src/modules/email/email.service";
import { PrismaService } from "../src/prisma/prisma.service";

const SCHEMA = "billing_email_e2e";
const PRICE = "price_billing_email_e2e";
const EMAIL_PREFIX = "billing-email-e2e-";
const REFUND_PREFIX = "re_billing_email_e2e_";
const EVENT_AT = new Date("2026-12-11T12:00:00.000Z");

/** No env-file loading, remote host, public schema or external provider is permitted. */
function isolatedLocalDatabaseUrl() {
  const raw = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@127.0.0.1:55433/famille_accueil";
  const url = new URL(raw);
  if (process.platform === "win32" && url.hostname === "postgres") url.hostname = "localhost";
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Billing email E2E requires an explicitly local PostgreSQL host.");
  }
  url.searchParams.set("schema", SCHEMA);
  return url.toString();
}

describe("FAB financial notifications — durable delivery and strict ownership", () => {
  let prisma: PrismaService;
  let config: ConfigService;
  let stripe: StripeService;
  let subscription: Stripe.Subscription;
  let invoice: Stripe.Invoice;
  let paymentList: Stripe.ApiList<Stripe.InvoicePayment>;
  let fixture: { userId: string; profileId: string; customerId: string; reference: string };
  let serial = 0;
  const subscriptions = new Map<string, Stripe.Subscription>();
  const invoices = new Map<string, Stripe.Invoice>();
  const send = jest.fn<Promise<SendMailResult>, [SendMailOptions]>();
  const retrieveSubscription = jest.fn(async (id: string) => {
    const value = subscriptions.get(id);
    if (!value) throw new Error("offline_subscription_not_found");
    return structuredClone(value);
  });
  const retrieveInvoice = jest.fn(async (id: string) => {
    const value = invoices.get(id);
    if (!value) throw new Error("offline_invoice_not_found");
    return structuredClone(value);
  });
  const listInvoicePayments = jest.fn(async () => structuredClone(paymentList));
  const email = { send } as unknown as EmailService;
  const worker = () => new BillingNotificationService(prisma, config, stripe, email);

  async function cleanFixtures() {
    await prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await prisma.familyBillingRefundState.deleteMany({ where: { stripeRefundId: { startsWith: REFUND_PREFIX } } });
  }

  beforeAll(async () => {
    const databaseUrl = isolatedLocalDatabaseUrl();
    // Validate and fix the target before allowing Prisma CLI to create any table.
    expect(new URL(databaseUrl).searchParams.get("schema")).toBe(SCHEMA);
    execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), "db", "push", "--skip-generate",
      "--schema", join(__dirname, "../prisma/schema.prisma")], {
      cwd: join(__dirname, ".."), stdio: "pipe",
      env: { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: "test", RESEND_API_KEY: "", EMAIL_DELIVERY_MODE: "log" }
    });
    prisma = new PrismaService({ datasources: { db: { url: databaseUrl } }, log: [] });
    await prisma.$connect();
    const schema = await prisma.$queryRaw<Array<{ current_schema: string }>>`SELECT current_schema()`;
    expect(schema[0]?.current_schema).toBe(SCHEMA);
  }, 60_000);

  beforeEach(async () => {
    await cleanFixtures();
    jest.clearAllMocks();
    send.mockReset().mockResolvedValue({ ok: true, delivered: true, messageId: "msg_offline_fab" });
    subscriptions.clear(); invoices.clear();
    config = new ConfigService({ NODE_ENV: "test", FAMILY_BILLING_EMAILS_ENABLED: "true",
      EMAIL_DELIVERY_MODE: "allowlist", EMAIL_FROM: "FAB <billing@fab.local.test>",
      APP_FRONTEND_URL: "http://localhost:5173" });
    stripe = { mode: "TEST", priceId: PRICE, client: {
      subscriptions: { retrieve: retrieveSubscription }, invoices: { retrieve: retrieveInvoice },
      invoicePayments: { list: listInvoicePayments }
    } } as unknown as StripeService;
    const key = `${Date.now()}${++serial}`;
    const user = await prisma.user.create({ data: {
      email: `${EMAIL_PREFIX}${key}@example.invalid`, emailVerifiedAt: new Date(), passwordHash: "unused_offline_hash",
      role: Role.FAMILY, status: UserStatus.ACTIVE,
      familyProfile: { create: { displayName: "Famille essai FAB", postalCode: "H2X1Y4", city: "Montréal",
        region: "QC", needsTags: [], isInternalTest: true } }
    }, include: { familyProfile: true } });
    const customer = await prisma.familyStripeCustomer.create({ data: { familyProfileId: user.familyProfile!.id,
      environment: StripeEnvironment.TEST, stripeCustomerId: `cus_email_${key}`, billingReference: `fab_email_${key}` } });
    fixture = { userId: user.id, profileId: user.familyProfile!.id, customerId: customer.stripeCustomerId, reference: customer.billingReference };
    const invoiceId = `in_email_${key}`;
    subscription = { id: `sub_email_${key}`, object: "subscription", customer: fixture.customerId, livemode: false,
      status: "active", cancel_at_period_end: false, cancel_at: null, latest_invoice: invoiceId,
      metadata: { kind: "FAMILY_SUBSCRIPTION", environment: "TEST", billingReference: fixture.reference },
      items: { data: [{ id: `si_email_${key}`, price: { id: PRICE }, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 }] }
    } as unknown as Stripe.Subscription;
    invoice = { id: invoiceId, object: "invoice", customer: fixture.customerId, customer_email: "invoice-address-must-be-ignored@example.invalid",
      livemode: false, currency: "cad", status: "paid", amount_paid: 6897, amount_remaining: 0, attempt_count: 1,
      subtotal: 5999, total_taxes: [{ amount: 898 }], total_discount_amounts: [], number: "FAB-OFFLINE-001",
      hosted_invoice_url: "https://invoice.stripe.com/i/offline_fab_invoice",
      parent: { type: "subscription_details", subscription_details: { subscription: subscription.id } },
      lines: { has_more: false, data: [{ id: `il_email_${key}`, livemode: false, currency: "cad",
        period: { start: Math.floor(Date.now() / 1000), end: Math.floor(Date.now() / 1000) + 30 * 86400 },
        pricing: { type: "price_details", price_details: { price: PRICE } } }] }
    } as unknown as Stripe.Invoice;
    subscriptions.set(subscription.id, subscription); invoices.set(invoice.id, invoice);
    paymentList = { object: "list", has_more: false, url: "/v1/invoice_payments", data: [{ id: `inpay_email_${key}`,
      invoice: invoice.id, status: "paid", livemode: false, currency: "cad", amount_paid: 6897,
      payment: { type: "payment_intent", payment_intent: "pi_offline_fab" } }] } as unknown as Stripe.ApiList<Stripe.InvoicePayment>;
  });

  afterAll(async () => {
    if (prisma) { await cleanFixtures(); await prisma.$disconnect(); }
  });

  // PostgreSQL and the Node host can differ by a few milliseconds. Make fixture
  // jobs explicitly due instead of relying on their database-default timestamp.
  const makeDue = () => prisma.familyBillingNotification.updateMany({ where: { userId: fixture.userId, status: Status.PENDING },
    data: { nextAttemptAt: new Date(0) } });
  const enqueueReceipt = async () => {
    await worker().enqueueInvoice(invoice, subscription, StripeEnvironment.TEST, EVENT_AT, false);
    await makeDue();
  };
  const refund = (status: string, id = "ordering") => ({ id: `${REFUND_PREFIX}${id}`, object: "refund", status,
    payment_intent: "pi_offline_fab", amount: 1000, currency: "cad" } as unknown as Stripe.Refund);

  it("deduplicates concurrent callbacks durably and sends once across independent workers", async () => {
    await Promise.all(Array.from({ length: 12 }, () => enqueueReceipt()));
    expect(await prisma.familyBillingNotification.count()).toBe(1);
    await Promise.all([worker().processDueNotifications(), worker().processDueNotifications()]);
    await enqueueReceipt();
    await worker().processDueNotifications();
    const row = await prisma.familyBillingNotification.findFirstOrThrow();
    expect(row).toMatchObject({ status: Status.SENT, type: Kind.PAYMENT_RECEIPT, attempts: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: `${EMAIL_PREFIX}${fixture.reference.slice("fab_email_".length)}@example.invalid`,
      sensitive: true, idempotencyKey: `fab-billing-TEST-${row.id}` });
    expect(send.mock.calls[0][0].to).not.toBe(invoice.customer_email);
  });

  it("keeps disabled notifications dormant without Stripe or email calls", async () => {
    await enqueueReceipt();
    config.set("FAMILY_BILLING_EMAILS_ENABLED", "false");
    retrieveSubscription.mockClear(); retrieveInvoice.mockClear();
    await worker().enqueueInvoice(invoice, subscription, StripeEnvironment.TEST, EVENT_AT, false);
    await worker().enqueueRefund(refund("succeeded"), StripeEnvironment.TEST, EVENT_AT);
    await worker().processDueNotifications();
    expect(send).not.toHaveBeenCalled();
    expect(retrieveSubscription).not.toHaveBeenCalled(); expect(retrieveInvoice).not.toHaveBeenCalled();
    expect(listInvoicePayments).not.toHaveBeenCalled();
    expect(await prisma.familyBillingNotification.count({ where: { status: Status.PENDING } })).toBe(1);
  });

  it.each(["kind", "price", "customer", "metadataEnvironment", "eventEnvironment", "livemode", "reference"])(
    "never emails a foreign Forméduc subscription (%s mismatch)", async (mismatch) => {
      const foreign = structuredClone(subscription);
      if (mismatch === "kind") foreign.metadata.kind = "FORMEDUC_SUBSCRIPTION";
      if (mismatch === "price") foreign.items.data[0].price.id = "price_formeduc_foreign";
      if (mismatch === "customer") foreign.customer = "cus_formeduc_foreign";
      if (mismatch === "metadataEnvironment") foreign.metadata.environment = "LIVE";
      if (mismatch === "livemode") foreign.livemode = true;
      if (mismatch === "reference") foreign.metadata.billingReference = "formeduc_foreign_reference";
      await worker().enqueueInvoice(invoice, foreign, mismatch === "eventEnvironment" ? StripeEnvironment.LIVE : StripeEnvironment.TEST, EVENT_AT, false);
      await worker().processDueNotifications();
      expect(await prisma.familyBillingNotification.count()).toBe(0);
      expect(send).not.toHaveBeenCalled();
    });

  it("requires a verified FAB account recipient and a TEST/internal-family mapping", async () => {
    await prisma.user.update({ where: { id: fixture.userId }, data: { emailVerifiedAt: null } });
    await enqueueReceipt();
    expect(await prisma.familyBillingNotification.count()).toBe(0);
    await prisma.user.update({ where: { id: fixture.userId }, data: { emailVerifiedAt: new Date() } });
    await prisma.familyProfile.update({ where: { id: fixture.profileId }, data: { isInternalTest: false } });
    await enqueueReceipt();
    await worker().processDueNotifications();
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.familyBillingNotification.count()).toBe(0);
  });

  it("suppresses an invoice whose price line is foreign at delivery", async () => {
    await enqueueReceipt();
    invoice.lines.data[0].pricing!.price_details!.price = "price_formeduc_foreign";
    await worker().processDueNotifications();
    expect((await prisma.familyBillingNotification.findFirstOrThrow()).status).toBe(Status.SUPPRESSED);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["two_allocations", "has_more", "foreign_customer"])("ignores an ambiguous or foreign refund (%s)", async (reason) => {
    if (reason === "two_allocations") paymentList.data.push(structuredClone(paymentList.data[0]));
    if (reason === "has_more") paymentList.has_more = true;
    const value = refund("succeeded", reason) as Stripe.Refund & { customer?: string };
    if (reason === "foreign_customer") value.customer = "cus_formeduc_foreign";
    await worker().enqueueRefund(value, StripeEnvironment.TEST, EVENT_AT);
    await worker().processDueNotifications();
    expect(await prisma.familyBillingNotification.count()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([[
    "pending", "succeeded", 1
  ], ["succeeded", "pending", 1], ["failed", "succeeded", 0], ["succeeded", "failed", 0]] as const)(
    "orders same-timestamp refund states %s then %s", async (first, second, expected) => {
      const service = worker();
      await service.enqueueRefund(refund(first), StripeEnvironment.TEST, EVENT_AT);
      await service.enqueueRefund(refund(second), StripeEnvironment.TEST, EVENT_AT);
      await makeDue();
      await service.processDueNotifications();
      expect(send).toHaveBeenCalledTimes(expected);
      expect(await prisma.familyBillingNotification.count({ where: { status: Status.SENT, type: Kind.REFUND_RECEIPT } })).toBe(expected);
    });

  it("suppresses a payment failure made obsolete before delivery", async () => {
    subscription.status = "past_due"; invoice.status = "open"; invoice.amount_remaining = 6897;
    await worker().enqueueInvoice(invoice, subscription, StripeEnvironment.TEST, EVENT_AT, true);
    subscription.status = "active"; invoice.status = "paid"; invoice.amount_remaining = 0;
    await makeDue();
    await worker().processDueNotifications();
    expect(await prisma.familyBillingNotification.findFirstOrThrow()).toMatchObject({ status: Status.SUPPRESSED,
      suppressedReason: "payment_failure_obsolete" });
    expect(send).not.toHaveBeenCalled();
  });

  it("retries the frozen payload with the same provider idempotency key", async () => {
    send.mockResolvedValueOnce({ ok: false, delivered: false, error: "offline_temporary_error" });
    await enqueueReceipt(); await worker().processDueNotifications();
    const pending = await prisma.familyBillingNotification.findFirstOrThrow();
    expect(pending).toMatchObject({ status: Status.PENDING, attempts: 1 });
    expect(pending.deliverySnapshot).not.toBeNull();
    config.set("EMAIL_FROM", "Changed <changed@fab.local.test>");
    invoice.amount_paid = 1000; invoice.number = "CHANGED-INVOICE";
    await prisma.familyProfile.update({ where: { id: fixture.profileId }, data: { displayName: "Changed family" } });
    await prisma.familyBillingNotification.update({ where: { id: pending.id }, data: { nextAttemptAt: new Date(0) } });
    await worker().processDueNotifications();
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    expect(await prisma.familyBillingNotification.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: Status.SENT, attempts: 2 });
  });

  it("uses lease CAS so an expired owner cannot overwrite a later successful owner", async () => {
    let releaseFirst!: (value: SendMailResult) => void;
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    send.mockImplementationOnce(async () => { firstStarted(); return new Promise<SendMailResult>((resolve) => { releaseFirst = resolve; }); });
    send.mockResolvedValueOnce({ ok: true, delivered: true, messageId: "msg_new_lease" });
    await enqueueReceipt();
    const first = worker().processDueNotifications();
    await started;
    const row = await prisma.familyBillingNotification.findFirstOrThrow();
    await worker().processDueNotifications();
    expect(send).toHaveBeenCalledTimes(1); // An unexpired lease cannot be stolen.
    await prisma.familyBillingNotification.update({ where: { id: row.id }, data: { lockedAt: new Date(Date.now() - 6 * 60_000) } });
    await worker().processDueNotifications();
    releaseFirst({ ok: true, delivered: true, messageId: "msg_stale_owner" });
    await first;
    expect(await prisma.familyBillingNotification.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: Status.SENT,
      attempts: 2, providerMessageId: "msg_new_lease", lockToken: null });
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    expect(new Set(send.mock.calls.map(([options]) => options.idempotencyKey)).size).toBe(1);
  });

  it("never marks a simulated delivery as SENT", async () => {
    config.set("EMAIL_DELIVERY_MODE", "log");
    send.mockResolvedValue({ ok: true, delivered: false });
    await enqueueReceipt(); await worker().processDueNotifications();
    expect(await prisma.familyBillingNotification.findFirstOrThrow()).toMatchObject({ status: Status.SUPPRESSED,
      suppressedReason: "delivery_policy", sentAt: null, providerMessageId: null });
    expect(await prisma.familyBillingNotification.count({ where: { status: Status.SENT } })).toBe(0);
  });

  it("never resends after the 23-hour idempotency safety window, including a replayed callback", async () => {
    send.mockResolvedValue({ ok: false, delivered: false, error: "offline_temporary_error" });
    await enqueueReceipt(); await worker().processDueNotifications();
    const row = await prisma.familyBillingNotification.findFirstOrThrow();
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(23 * 60 * 60_000 + 1000);
    await prisma.familyBillingNotification.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1), nextAttemptAt: new Date(0) } });
    await worker().processDueNotifications(); await enqueueReceipt(); await worker().processDueNotifications();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await prisma.familyBillingNotification.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: Status.FAILED,
      lastErrorCode: "delivery_window_expired", attempts: 1 });
  });

  it("supports a flexible cancellation cancel_at even with cancel_at_period_end=false", async () => {
    subscription.cancel_at = Math.floor(Date.now() / 1000) + 20 * 86400;
    subscription.cancel_at_period_end = false;
    await Promise.all([worker().enqueueCancellation(subscription, StripeEnvironment.TEST, EVENT_AT),
      worker().enqueueCancellation(subscription, StripeEnvironment.TEST, EVENT_AT)]);
    await makeDue();
    await worker().processDueNotifications();
    expect(await prisma.familyBillingNotification.findFirstOrThrow()).toMatchObject({ type: Kind.CANCELLATION_SCHEDULED,
      status: Status.SENT, dedupeKey: `${subscription.id}:${subscription.cancel_at}` });
    expect(send).toHaveBeenCalledTimes(1);
    expect(retrieveInvoice).not.toHaveBeenCalled();
  });
});
