import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  FamilyBillingNotification,
  FamilyBillingNotificationStatus as Status,
  FamilyBillingNotificationType as Kind,
  Prisma,
  Role,
  StripeEnvironment,
  UserStatus
} from "@prisma/client";
import { randomUUID } from "crypto";
import Stripe from "stripe";
import { PrismaService } from "../../prisma/prisma.service";
import { EmailService } from "../email/email.service";
import { clientDeliveryPaused, clientDeliveryStart } from "../email/client-delivery";
import { buildFamilyBillingEmail } from "../email/billing-email.templates";
import { StripeService } from "./stripe.service";

// Resend retains idempotency keys for 24 h. Never retry beyond our shorter window.
const DELIVERY_WINDOW_MS = 23 * 60 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 6;
type Envelope = { to: string; from: string; subject: string; html: string };
type Payload = { attemptCount?: number; cancelAt?: number; amount?: number; currency?: string; paymentIntentId?: string; refundCustomerId?: string };
type Scope = NonNullable<Awaited<ReturnType<BillingNotificationService["findScope"]>>>;

class SuppressNotification extends Error {}

@Injectable()
export class BillingNotificationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BillingNotificationService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly stripe: StripeService,
    private readonly email: EmailService
  ) {}

  onModuleInit() {
    if (!this.enabled() || clientDeliveryPaused(this.config) || this.config.get<string>("NODE_ENV") === "test") return;
    this.timer = setInterval(() => { void this.processDueNotifications().catch(() => this.logger.warn("File de courriels financiers temporairement indisponible.")); }, 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private enabled() {
    return this.config.get<string>("FAMILY_BILLING_EMAILS_ENABLED", "false") === "true" && this.stripe.mode !== "DISABLED";
  }

  /** Only called after Stripe signature verification and entitlement synchronization. */
  async enqueueInvoice(invoice: Stripe.Invoice, subscription: Stripe.Subscription, environment: StripeEnvironment, eventAt: Date, failed: boolean) {
    if (!this.enabled()) return;
    const scope = await this.findScope(subscription, environment);
    if (!scope || invoice.livemode !== (environment === StripeEnvironment.LIVE) || stripeId(invoice.customer) !== scope.stripeCustomerId || invoiceSubscriptionId(invoice) !== subscription.id) return;
    const attemptCount = invoice.attempt_count;
    if (failed && (!Number.isSafeInteger(attemptCount) || attemptCount < 0)) return;
    await this.enqueue(scope, environment, failed ? Kind.PAYMENT_FAILED : Kind.PAYMENT_RECEIPT,
      failed ? `${invoice.id}:${attemptCount}` : invoice.id, invoice.id, subscription.id, eventAt,
      failed ? { attemptCount } : {});
  }

  async enqueueCancellation(subscription: Stripe.Subscription, environment: StripeEnvironment, eventAt: Date) {
    if (!this.enabled()) return;
    const scope = await this.findScope(subscription, environment);
    if (!scope) return;
    const cancelAt = cancellationAt(subscription);
    if (subscription.status === "canceled") {
      await this.enqueue(scope, environment, Kind.SUBSCRIPTION_CANCELED, subscription.id, subscription.id, subscription.id, eventAt, {});
    } else if (cancelAt && cancelAt * 1000 > Date.now()) {
      await this.enqueue(scope, environment, Kind.CANCELLATION_SCHEDULED, `${subscription.id}:${cancelAt}`, subscription.id, subscription.id, eventAt, { cancelAt });
    }
  }

  /** The signed refund snapshot is the only refund source; no Charge/Refund API rights. */
  async enqueueRefund(refund: Stripe.Refund, environment: StripeEnvironment, eventAt: Date) {
    // Refund has no livemode field: the verified Event supplies the environment,
    // then InvoicePayment, Invoice and Subscription each independently confirm it.
    if (!this.enabled() || !this.matchesEnvironment(environment)) return;
    const accepted = await this.recordRefundState(refund.id, environment, refund.status ?? "unknown", eventAt);
    if (!accepted || refund.status !== "succeeded") return;
    const paymentIntentId = stripeId(refund.payment_intent);
    if (!paymentIntentId || refund.currency !== "cad" || !positiveAmount(refund.amount)) return;
    const payload: Payload = { paymentIntentId, amount: refund.amount, currency: refund.currency };
    const refundCustomerId = stripeId(refund.customer);
    if (refundCustomerId) payload.refundCustomerId = refundCustomerId;
    const resolved = await this.resolveRefund(payload, environment);
    if (!resolved) return;
    // Serialize with a newer non-success event, including while the Stripe reads ran.
    await this.prisma.$transaction(async (tx) => {
      await this.refundLock(tx, environment, refund.id);
      const state = await tx.familyBillingRefundState.findUnique({ where: { environment_stripeRefundId: { environment, stripeRefundId: refund.id } } });
      if (state?.status !== "succeeded" || state.sourceEventAt.getTime() < eventAt.getTime()) return;
      await this.enqueue(resolved.scope, environment, Kind.REFUND_RECEIPT, refund.id, refund.id, resolved.subscription.id, eventAt, payload, tx);
    });
  }

  private async recordRefundState(refundId: string, environment: StripeEnvironment, status: string, eventAt: Date) {
    return this.prisma.$transaction(async (tx) => {
      await this.refundLock(tx, environment, refundId);
      const where = { environment_stripeRefundId: { environment, stripeRefundId: refundId } };
      const old = await tx.familyBillingRefundState.findUnique({ where });
      // Stripe timestamps have second precision. At a tie, succeeded wins over
      // a normal pending transition; failed/canceled still win over succeeded.
      if (old && (old.sourceEventAt > eventAt || (old.sourceEventAt.getTime() === eventAt.getTime() && refundStatusPriority(old.status) > refundStatusPriority(status)))) return false;
      await tx.familyBillingRefundState.upsert({ where, create: { environment, stripeRefundId: refundId, status, sourceEventAt: eventAt }, update: { status, sourceEventAt: eventAt } });
      if (status !== "succeeded") {
        await tx.familyBillingNotification.updateMany({
          where: { environment, type: Kind.REFUND_RECEIPT, dedupeKey: refundId, status: { in: [Status.PENDING, Status.PROCESSING] } },
          data: { status: Status.SUPPRESSED, suppressedReason: "refund_not_succeeded", lockedAt: null, lockToken: null }
        });
      }
      return true;
    });
  }

  private async refundLock(tx: Prisma.TransactionClient, environment: StripeEnvironment, refundId: string) {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`fab-refund:${environment}:${refundId}`}, 0))`;
  }

  private async enqueue(scope: Scope, environment: StripeEnvironment, type: Kind, dedupeKey: string, stripeObjectId: string, stripeSubscriptionId: string, eventAt: Date, payload: Payload, tx: Prisma.TransactionClient = this.prisma) {
    // ON CONFLICT prevents concurrent deliveries of two distinct webhook events
    // for the same invoice/refund from racing through an emulated upsert.
    await tx.familyBillingNotification.createMany({
      data: [{ userId: scope.familyProfile.userId, familyStripeCustomerId: scope.id, environment, type, dedupeKey, stripeObjectId, stripeSubscriptionId, sourceEventAt: eventAt, payload: payload as Prisma.InputJsonValue, expiresAt: new Date(Date.now() + DELIVERY_WINDOW_MS) }],
      skipDuplicates: true
    });
  }

  /** Public for operational jobs/tests. CAS leases also protect multiple API instances. */
  async processDueNotifications() {
    if (!this.enabled() || this.running || clientDeliveryPaused(this.config)) return;
    this.running = true;
    try {
      const now = new Date();
      const start = clientDeliveryStart(this.config);
      // Le suivi des webhooks reste actif pendant la pause. Une notification historique,
      // y compris celle d’un événement reçu en retard, ne doit pas repartir au redémarrage.
      if (start) await this.prisma.familyBillingNotification.updateMany({
        where: {
          status: { in: [Status.PENDING, Status.PROCESSING] },
          OR: [{ sourceEventAt: { lt: start } }, { nextAttemptAt: { lt: start } }]
        },
        data: { status: Status.SUPPRESSED, suppressedReason: "before_delivery_start", lockedAt: null, lockToken: null }
      });
      await this.prisma.familyBillingNotification.updateMany({
        where: { status: { in: [Status.PENDING, Status.PROCESSING] }, expiresAt: { lte: now } },
        data: { status: Status.FAILED, lastErrorCode: "delivery_window_expired", lockedAt: null, lockToken: null }
      });
      const due = { ...(start && { sourceEventAt: { gte: start }, nextAttemptAt: { gte: start } }),
        expiresAt: { gt: now }, attempts: { lt: MAX_ATTEMPTS }, OR: [
        { status: Status.PENDING, nextAttemptAt: { lte: now } },
        { status: Status.PROCESSING, lockedAt: { lt: new Date(now.getTime() - LEASE_MS) } }
      ] };
      const candidates = await this.prisma.familyBillingNotification.findMany({ where: due, orderBy: { nextAttemptAt: "asc" }, take: 25, select: { id: true } });
      for (const candidate of candidates) {
        if (clientDeliveryPaused(this.config)) break;
        const lockToken = randomUUID();
        const claim = await this.prisma.familyBillingNotification.updateMany({ where: { id: candidate.id, ...due }, data: { status: Status.PROCESSING, lockedAt: new Date(), lockToken, attempts: { increment: 1 } } });
        if (claim.count !== 1) continue;
        const job = await this.prisma.familyBillingNotification.findUnique({ where: { id: candidate.id } });
        if (job) await this.deliver(job, lockToken);
      }
    } finally {
      this.running = false;
    }
  }

  private async deliver(job: FamilyBillingNotification, lockToken: string) {
    const owned = { id: job.id, status: Status.PROCESSING, lockToken };
    try {
      const envelope = await this.prepareDelivery(job);
      const frozen = job.deliverySnapshot ? readEnvelope(job.deliverySnapshot) : envelope;
      if (!frozen || frozen.to !== envelope.to) throw new SuppressNotification("recipient_changed");
      const prepared = await this.prisma.familyBillingNotification.updateMany({ where: { ...owned, expiresAt: { gt: new Date() } }, data: { deliverySnapshot: frozen as Prisma.InputJsonValue } });
      if (prepared.count !== 1) return;
      if (clientDeliveryPaused(this.config)) {
        await this.prisma.familyBillingNotification.updateMany({
          where: owned, data: { status: Status.PENDING, attempts: { decrement: 1 }, lockedAt: null, lockToken: null }
        });
        return;
      }
      // Every retry uses the exact same provider payload, including sender and HTML.
      const result = await this.email.send({ ...frozen, sensitive: true, idempotencyKey: `fab-billing-${job.environment}-${job.id}` });
      if (!result.ok) throw new Error("email_delivery_failed");
      await this.prisma.familyBillingNotification.updateMany({ where: owned, data: {
        status: result.delivered ? Status.SENT : Status.SUPPRESSED,
        sentAt: result.delivered ? new Date() : null,
        providerMessageId: result.messageId ?? null,
        suppressedReason: result.delivered ? null : "delivery_policy",
        lockedAt: null, lockToken: null, lastErrorCode: null
      } });
    } catch (error) {
      if (error instanceof SuppressNotification) {
        await this.prisma.familyBillingNotification.updateMany({ where: owned, data: { status: Status.SUPPRESSED, suppressedReason: error.message, lockedAt: null, lockToken: null } });
      } else {
        const terminal = job.attempts >= MAX_ATTEMPTS || job.expiresAt.getTime() <= Date.now();
        await this.prisma.familyBillingNotification.updateMany({ where: owned, data: {
          status: terminal ? Status.FAILED : Status.PENDING,
          nextAttemptAt: new Date(Date.now() + Math.min(60 * 60 * 1000, 60_000 * 2 ** Math.max(0, job.attempts - 1))),
          lastErrorCode: "delivery_or_validation_unavailable", lockedAt: null, lockToken: null
        } });
        this.logger.warn("Courriel financier différé après un échec temporaire.");
      }
    }
  }

  private async prepareDelivery(job: FamilyBillingNotification): Promise<Envelope> {
    const environment = job.environment;
    if (!this.matchesEnvironment(environment)) throw new SuppressNotification("environment_mismatch");
    const deliveryMode = (this.config.get<string>("EMAIL_DELIVERY_MODE", this.config.get<string>("NODE_ENV") === "production" ? "live" : "log") ?? "").trim().toLowerCase();
    if (environment === StripeEnvironment.TEST && deliveryMode !== "log" && deliveryMode !== "allowlist") throw new SuppressNotification("test_requires_safe_delivery_mode");
    const subscription = await this.stripe.client.subscriptions.retrieve(job.stripeSubscriptionId);
    const scope = await this.findScope(subscription, environment);
    if (!scope || scope.id !== job.familyStripeCustomerId || scope.familyProfile.userId !== job.userId) throw new SuppressNotification("family_scope_invalid");
    const payload = job.payload as Payload;
    let invoice: Stripe.Invoice | null = null;
    let amount: number | undefined;
    let periodEnd: Date | null = null;
    if (job.type === Kind.PAYMENT_RECEIPT || job.type === Kind.PAYMENT_FAILED) {
      invoice = await this.stripe.client.invoices.retrieve(job.stripeObjectId);
      if (!this.validInvoice(invoice, subscription, scope, environment)) throw new SuppressNotification("invoice_scope_invalid");
      if (job.type === Kind.PAYMENT_RECEIPT) {
        if (invoice.status !== "paid" || !nonNegativeAmount(invoice.amount_paid)) throw new SuppressNotification("invoice_not_paid");
        amount = invoice.amount_paid;
        const linePeriodEnds = invoice.lines.data.map((line) => line.period.end);
        if (linePeriodEnds.every((end) => Number.isSafeInteger(end) && end > 0)) {
          periodEnd = new Date(Math.max(...linePeriodEnds) * 1000);
        }
      } else {
        if (invoice.status !== "open" || !positiveAmount(invoice.amount_remaining) || invoice.attempt_count !== payload.attemptCount || stripeId(subscription.latest_invoice) !== invoice.id || !["past_due", "unpaid", "incomplete"].includes(subscription.status)) throw new SuppressNotification("payment_failure_obsolete");
        amount = invoice.amount_remaining;
      }
    } else if (job.type === Kind.CANCELLATION_SCHEDULED) {
      const cancelAt = cancellationAt(subscription);
      if (subscription.status === "canceled" || !cancelAt || cancelAt !== payload.cancelAt || cancelAt * 1000 <= Date.now()) throw new SuppressNotification("cancellation_changed");
      periodEnd = new Date(cancelAt * 1000);
    } else if (job.type === Kind.SUBSCRIPTION_CANCELED) {
      if (subscription.status !== "canceled") throw new SuppressNotification("subscription_not_canceled");
    } else if (job.type === Kind.REFUND_RECEIPT) {
      const state = await this.prisma.familyBillingRefundState.findUnique({ where: { environment_stripeRefundId: { environment, stripeRefundId: job.stripeObjectId } } });
      if (state?.status !== "succeeded" || state.sourceEventAt < job.sourceEventAt) throw new SuppressNotification("refund_not_succeeded");
      const resolved = await this.resolveRefund(payload, environment);
      if (!resolved || resolved.scope.id !== scope.id || resolved.subscription.id !== subscription.id) throw new SuppressNotification("refund_scope_invalid");
      invoice = resolved.invoice;
      amount = payload.amount;
    } else {
      throw new SuppressNotification("notification_kind_invalid");
    }
    const content = buildFamilyBillingEmail({
      kind: job.type,
      displayName: scope.familyProfile.displayName,
      amount,
      currency: invoice?.currency,
      taxAmount: invoice ? sumAmounts(invoice.total_taxes) : undefined,
      discountAmount: invoice ? sumAmounts(invoice.total_discount_amounts) : undefined,
      subtotalAmount: invoice?.subtotal,
      periodEnd,
      hostedInvoiceUrl: validatedInvoiceUrl(invoice?.hosted_invoice_url),
      invoiceNumber: invoice?.number,
      accountUrl: new URL("/me", this.config.get<string>("APP_FRONTEND_URL", "http://localhost:5173")).toString()
    });
    return { to: scope.familyProfile.user.email, from: (this.config.get<string>("EMAIL_FROM", "") ?? "").trim() || "FAB <onboarding@resend.dev>", ...content };
  }

  async findScope(subscription: Stripe.Subscription, environment: StripeEnvironment) {
    if (!this.matchesEnvironment(environment) || subscription.livemode !== (environment === StripeEnvironment.LIVE) || subscription.items.data.length !== 1 || stripeId(subscription.items.data[0].price) !== this.stripe.priceId) return null;
    const customerId = stripeId(subscription.customer);
    if (!customerId) return null;
    const customer = await this.prisma.familyStripeCustomer.findUnique({ where: { stripeCustomerId: customerId }, include: { familyProfile: { include: { user: true } } } });
    if (!customer || customer.environment !== environment || customer.familyProfile.isInternalTest !== (environment === StripeEnvironment.TEST)) return null;
    const user = customer.familyProfile.user;
    if (!user.emailVerifiedAt || user.status !== UserStatus.ACTIVE || user.role === Role.ADMIN || !user.email) return null;
    if (subscription.metadata?.kind !== "FAMILY_SUBSCRIPTION" || subscription.metadata.environment !== environment || subscription.metadata.billingReference !== customer.billingReference) return null;
    return customer;
  }

  private matchesEnvironment(environment: StripeEnvironment) {
    return (environment === StripeEnvironment.TEST && this.stripe.mode === "TEST") || (environment === StripeEnvironment.LIVE && this.stripe.mode === "LIVE");
  }

  private validInvoice(invoice: Stripe.Invoice, subscription: Stripe.Subscription, scope: Scope, environment: StripeEnvironment) {
    return invoice.livemode === (environment === StripeEnvironment.LIVE) && stripeId(invoice.customer) === scope.stripeCustomerId && invoiceSubscriptionId(invoice) === subscription.id && invoice.currency === "cad" && invoice.lines?.has_more === false && invoice.lines.data.length > 0 && invoice.lines.data.every((line) => line.livemode === (environment === StripeEnvironment.LIVE) && line.currency === "cad" && stripeId(line.pricing?.price_details?.price) === this.stripe.priceId);
  }

  private async resolveRefund(payload: Payload, environment: StripeEnvironment) {
    if (!payload.paymentIntentId || payload.currency !== "cad" || !positiveAmount(payload.amount)) return null;
    const payments = await this.stripe.client.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: payload.paymentIntentId }, status: "paid", limit: 2 });
    // More than one allocation is intentionally rejected even if the invoice IDs happen to match.
    if (payments.has_more || payments.data.length !== 1) return null;
    const payment = payments.data[0];
    const invoiceId = stripeId(payment.invoice);
    if (!invoiceId || payment.status !== "paid" || payment.livemode !== (environment === StripeEnvironment.LIVE) || payment.currency !== "cad" || payment.payment.type !== "payment_intent" || stripeId(payment.payment.payment_intent) !== payload.paymentIntentId || !positiveAmount(payment.amount_paid) || payload.amount! > payment.amount_paid!) return null;
    const invoice = await this.stripe.client.invoices.retrieve(invoiceId);
    const subscriptionId = invoiceSubscriptionId(invoice);
    if (!subscriptionId) return null;
    const subscription = await this.stripe.client.subscriptions.retrieve(subscriptionId);
    const scope = await this.findScope(subscription, environment);
    if (!scope || !this.validInvoice(invoice, subscription, scope, environment) || invoice.status !== "paid" || !positiveAmount(invoice.amount_paid) || payload.amount! > invoice.amount_paid || (payload.refundCustomerId && payload.refundCustomerId !== scope.stripeCustomerId)) return null;
    return { scope, invoice, subscription };
  }
}

function stripeId(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string") return value.id;
  return null;
}

function invoiceSubscriptionId(invoice: Stripe.Invoice) {
  return stripeId(invoice.parent?.subscription_details?.subscription);
}

function cancellationAt(subscription: Stripe.Subscription): number | null {
  if (Number.isSafeInteger(subscription.cancel_at) && subscription.cancel_at! > 0) return subscription.cancel_at;
  const periodEnd = subscription.items.data[0]?.current_period_end;
  return subscription.cancel_at_period_end && Number.isSafeInteger(periodEnd) && periodEnd > 0 ? periodEnd : null;
}

function nonNegativeAmount(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function positiveAmount(value: unknown): value is number { return nonNegativeAmount(value) && value > 0; }
function refundStatusPriority(status: string) {
  return status === "failed" || status === "canceled" ? 2 : status === "succeeded" ? 1 : 0;
}
function sumAmounts(values: Array<{ amount: number }> | null | undefined): number | undefined {
  if (!values || values.some((value) => !nonNegativeAmount(value.amount))) return undefined;
  const total = values.reduce((sum, value) => sum + value.amount, 0);
  return nonNegativeAmount(total) ? total : undefined;
}
function validatedInvoiceUrl(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && ["invoice.stripe.com", "pay.stripe.com"].includes(url.hostname) ? url.toString() : null;
  } catch { return null; }
}
function readEnvelope(raw: Prisma.JsonValue): Envelope | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return ["to", "from", "subject", "html"].every((key) => typeof raw[key] === "string") ? raw as Envelope : null;
}
