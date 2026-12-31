import { ConfigService } from "@nestjs/config";
import { NewsletterCampaign } from "@prisma/client";
import { Resend } from "resend";
import { CommunicationsService } from "../src/modules/communications/communications.service";
import { MarketingService } from "../src/modules/communications/marketing.service";
import { EmailService } from "../src/modules/email/email.service";
import { NewsletterService } from "../src/modules/newsletter/newsletter.service";
import { PrismaService } from "../src/prisma/prisma.service";

// Aucun transport ni connexion à une base. Le client simulé ne sait pas envoyer de courriel.
jest.mock("resend", () => ({ Resend: jest.fn(() => ({ webhooks: { verify: mockVerify }, contacts: mockContacts })) }));
const mockVerify = jest.fn();
const mockContacts = {
  list: jest.fn().mockResolvedValue({ data: { data: [], has_more: false }, error: null }),
  get: jest.fn().mockResolvedValue({ data: { id: "contact", unsubscribed: false }, error: null }),
  update: jest.fn().mockResolvedValue({ data: { id: "contact" }, error: null })
};
const address = "essai@example.invalid";
const message = { title: "Nouvelle édition", subject: "Infolettre", body: "Texte fictif" };
const now = new Date();
const start = new Date(+now - 60_000);

function fixture(settings: Record<string, string> = {}) {
  const config = new ConfigService({
    NODE_ENV: "production", CLIENT_EMAILS_GO_LIVE_AT: "", DEMO_MODE: "false", NEWSLETTER_ENABLED: "true",
    NEWSLETTER_TEST_EMAIL: address, NEWSLETTER_FORM_SECRET: "secret-reserve-aux-essais-du-formulaire",
    EMAIL_DELIVERY_MODE: "live", EMAIL_FROM: address, NEWSLETTER_SENDER_ADDRESS: "Adresse fictive",
    APP_FRONTEND_URL: "https://fab.example.invalid", RESEND_MARKETING_API_KEY: "simulation",
    RESEND_WEBHOOK_SECRET: "simulation", ...settings
  });
  const db = {
    communicationRule: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) },
    newsletterConsent: { create: jest.fn() },
    newsletterSubscriber: {
      createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ active: true }),
      findFirst: jest.fn().mockResolvedValue({ email: address }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn()
    },
    newsletterCampaign: {
      create: jest.fn().mockResolvedValue({ ...message, id: "edition", status: "DRAFT" }),
      findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn()
    },
    newsletterEvent: { groupBy: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn(),
    $transaction: jest.fn()
  };
  db.$transaction.mockImplementation(fn => fn(db));
  const prisma = db as unknown as PrismaService;
  const send = jest.fn().mockResolvedValue({ ok: true, delivered: true });
  const marketing = new MarketingService(config, prisma);
  const service = new CommunicationsService(prisma, config, { send } as unknown as EmailService, marketing);
  return { db, service, marketing, send, newsletter: new NewsletterService(config, prisma) };
}

describe("Pause des communications FAB", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(now);
  });
  afterEach(() => { jest.useRealTimers(); });

  it("garde les brouillons et interdit la programmation, les essais et la diffusion même en mode live", async () => {
    const { db, service, marketing, send } = fixture();
    expect(await service.dashboard()).toMatchObject({ newsletterEnabled: true, clientDeliveryPaused: true });
    await expect(service.saveCampaign(message)).resolves.toMatchObject({ status: "DRAFT" });
    await expect(service.testCampaign("edition")).rejects.toThrow("pause");
    await expect(service.schedule("edition")).rejects.toThrow("pause");
    await expect(service.schedule("edition", new Date(+now + 60000).toISOString())).rejects.toThrow("pause");
    await expect(marketing.broadcast({ scheduledAt: now } as NewsletterCampaign)).rejects.toThrow("pause");
    await service.processDue();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.newsletterCampaign.updateMany).not.toHaveBeenCalled();
    expect(db.newsletterCampaign.update).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(Resend).not.toHaveBeenCalled();
  });

  it("permet de vérifier la capacité de diffusion en lecture seule pendant la pause", async () => {
    const { marketing } = fixture();
    await expect(marketing.capacity()).resolves.toMatchObject({ used: 0, added: 0, limit: 1000 });
    expect(mockContacts.list).toHaveBeenCalledTimes(1);
    expect(mockContacts.update).not.toHaveBeenCalled();
  });

  it("conserve les consentements sans préparer de bienvenue différée et synchronise les retraits", async () => {
    const { db, newsletter, service } = fixture();
    const context = { ip: "127.0.0.1", userAgent: "FAB-test" };
    const { formToken } = newsletter.challenge("site", context);
    jest.advanceTimersByTime(1500);
    db.communicationRule.findUnique.mockResolvedValue({ enabled: true, delays: [7] });
    await expect(newsletter.subscribe({
      email: address, firstName: "Essai", consent: true, source: "site", formToken
    }, context)).resolves.toEqual({ subscribed: true });
    expect(db.newsletterConsent.create).toHaveBeenCalledTimes(1);
    expect(db.newsletterSubscriber.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ email: address, welcomeAt: null })], skipDuplicates: true
    });
    await expect(service.unsubscribe({ id: "abonne" })).resolves.toEqual({ ok: true });
    expect(db.newsletterSubscriber.updateMany).toHaveBeenCalledWith({
      where: { id: "abonne", active: true },
      data: expect.objectContaining({ active: false, welcomeAt: null, syncedAt: null })
    });
    expect(mockContacts.get).toHaveBeenCalledWith({ email: address });
    expect(mockContacts.update).toHaveBeenCalledWith({ id: "contact", unsubscribed: true });
    expect(db.newsletterSubscriber.updateMany).toHaveBeenLastCalledWith({
      where: { email: address, active: false }, data: { syncedAt: expect.any(Date) }
    });
    await expect(service.importContacts({
      confirm: false, contacts: [{ email: address, firstName: "Essai", source: "site", status: "unknown" }]
    })).resolves.toMatchObject({ capacity: null });
    expect(Resend).toHaveBeenCalledTimes(1);
  });

  it("réessaie les retraits en attente sans lancer le traitement des envois", async () => {
    const { db, service, send } = fixture({ CLIENT_EMAILS_GO_LIVE_AT: new Date(+now + 1000).toISOString() });
    db.newsletterSubscriber.findMany.mockResolvedValueOnce([{ email: address }]);
    await service.processDue();
    expect(mockContacts.update).toHaveBeenCalledWith({ id: "contact", unsubscribed: true });
    expect(db.newsletterCampaign.updateMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("continue de prendre en compte un retrait reçu par événement signé", async () => {
    const { db, marketing } = fixture();
    mockVerify.mockReturnValue({ type: "contact.updated", data: { unsubscribed: true, email: address } });
    const headers = { id: "evenement", timestamp: "1", signature: "simulation" };
    await expect(marketing.webhook("{}", headers)).resolves.toEqual({ received: true });
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(db.newsletterSubscriber.updateMany).toHaveBeenCalledWith({
      where: { email: address, active: true },
      data: expect.objectContaining({ active: false, welcomeAt: null, syncedAt: now })
    });
  });

  it("à la reprise, écarte les anciennes échéances et traite celles du feu vert inclusivement", async () => {
    const { db, service, marketing, send } = fixture({ CLIENT_EMAILS_GO_LIVE_AT: start.toISOString() });
    expect(await service.dashboard()).toMatchObject({ clientDeliveryPaused: false });
    await expect(marketing.broadcast({ scheduledAt: new Date(+start - 1) } as NewsletterCampaign))
      .rejects.toThrow("reprogrammée");
    expect(Resend).not.toHaveBeenCalled();
    const broadcast = jest.spyOn(marketing, "broadcast").mockResolvedValue(undefined);
    db.newsletterSubscriber.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "nouveau", email: address, welcomeAt: start, unsubscribeToken: "jeton" }
    ]);
    db.newsletterCampaign.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      ...message, id: "actuelle", status: "SCHEDULED", scheduledAt: start, updatedAt: start
    });
    await service.processDue();
    expect(db.newsletterSubscriber.updateMany).toHaveBeenCalledWith({
      where: { active: true, welcomedAt: null, welcomeAt: { lt: start } }, data: { welcomeAt: null }
    });
    expect(db.newsletterCampaign.updateMany).toHaveBeenCalledWith({
      where: { status: "SCHEDULED", broadcastId: null, scheduledAt: { lt: start } },
      data: { status: "DRAFT", scheduledAt: null, error: expect.any(String) }
    });
    const due = { gte: start, lte: now };
    expect(db.newsletterSubscriber.findMany).toHaveBeenLastCalledWith({
      where: { active: true, welcomedAt: null, welcomeAt: due }, take: 10
    });
    expect(db.newsletterCampaign.findFirst).toHaveBeenLastCalledWith({
      where: { status: "SCHEDULED", broadcastId: null, scheduledAt: due }, orderBy: expect.any(Array)
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: address, idempotencyKey: "fab-welcome-nouveau" }));
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ id: "actuelle" }));
  });
});
