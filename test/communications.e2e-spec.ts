import { ExecutionContext, INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import request from "supertest";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { CommunicationsController, PreferencesController } from "../src/modules/communications/communications.controller";
import { CommunicationsService } from "../src/modules/communications/communications.service";
import { MarketingService } from "../src/modules/communications/marketing.service";
import { EmailService, SendMailOptions, SendMailResult } from "../src/modules/email/email.service";
import { PrismaService } from "../src/prisma/prisma.service";

// Le client réseau est remplacé à l’import. Seule la logique FAB utilise la vraie base locale.
jest.mock("resend", () => ({ Resend: jest.fn(() => mockProvider) }));

const SCHEMA = "comm_migration_tests";
const MAILBOX = "boite-essai@example.invalid";
const OTHER = "hors-liste@example.invalid";
const MESSAGE = { subject: "Édition d’essai", title: "Les nouvelles de FAB", body: "Un texte <à échapper>." };
const date = (days: number) => new Date(Date.now() + days * 86_400_000);
const success = <T>(data: T) => ({ data, error: null });
const contact = (email = MAILBOX, unsubscribed = false) => ({ id: `id-${email}`, email, unsubscribed });
const page = (data: ReturnType<typeof contact>[], has_more = false) => success({ data, has_more });
const mockProvider = {
  contacts: {
    list: jest.fn(), get: jest.fn(), update: jest.fn(), create: jest.fn(),
    segments: { add: jest.fn() }
  },
  segments: { create: jest.fn(), list: jest.fn() },
  broadcasts: { create: jest.fn(), send: jest.fn() },
  webhooks: { verify: jest.fn() }
};

describe("Communications FAB avec PostgreSQL local et Resend simulé", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: CommunicationsService;
  let marketing: MarketingService;
  const send = jest.fn<Promise<SendMailResult>, [SendMailOptions]>();
  const email = { send } as unknown as EmailService;
  const config = new ConfigService({
    NODE_ENV: "test", DEMO_MODE: "false", APP_FRONTEND_URL: "https://fab.example.invalid",
    NEWSLETTER_ENABLED: "true", EMAIL_DELIVERY_MODE: "allowlist", EMAIL_ALLOWLIST: MAILBOX,
    NEWSLETTER_TEST_EMAIL: MAILBOX, EMAIL_FROM: "FAB <info@example.invalid>",
    NEWSLETTER_SENDER_ADDRESS: "Adresse fictive d’essai", RESEND_MARKETING_API_KEY: "simulated-only",
    RESEND_WEBHOOK_SECRET: "simulated-only"
  });
  const worker = () => new CommunicationsService(prisma, config, email, marketing);
  const http = () => request(app.getHttpServer());
  const subscriber = (address = MAILBOX, groups: string[] = [], welcomeAt?: Date) =>
    prisma.newsletterSubscriber.create({ data: { email: address, firstName: "Essai", sources: ["site"], groups, welcomeAt } });
  const campaign = (id: string) => prisma.newsletterCampaign.findUniqueOrThrow({ where: { id } });
  const serverGuard = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      req.user = { status: "ACTIVE", role: req.headers["x-test-role"] ?? "ADMIN" };
      return true;
    }
  };
  async function clean() {
    await prisma.newsletterCampaign.deleteMany({ where: { subject: { startsWith: MESSAGE.subject } } });
    await prisma.newsletterSubscriber.deleteMany({ where: { email: { endsWith: "@example.invalid" } } });
    await prisma.newsletterConsent.deleteMany({ where: { email: { endsWith: "@example.invalid" } } });
    await prisma.communicationRule.deleteMany({ where: { key: { in: ["FAMILY", "TRAINING", "DRAFT", "DOCUMENTS", "WELCOME"] } } });
  }
  beforeAll(async () => {
    const url = new URL(process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ??
      "postgresql://postgres:postgres@127.0.0.1:55433/famille_accueil");
    if (process.platform === "win32" && url.hostname === "postgres") url.hostname = "localhost";
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("Les essais des campagnes exigent une base locale.");
    }
    url.searchParams.set("schema", SCHEMA);
    execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), "migrate", "deploy",
      "--schema", join(__dirname, "../prisma/schema.prisma")], {
      cwd: join(__dirname, ".."), stdio: "pipe",
      env: { ...process.env, DATABASE_URL: url.toString(), NODE_ENV: "test", RESEND_API_KEY: "", EMAIL_DELIVERY_MODE: "log" }
    });
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    const result = await prisma.$queryRaw<Array<{ current_schema: string }>>`SELECT current_schema()`;
    expect(result[0]?.current_schema).toBe(SCHEMA);
    marketing = new MarketingService(config, prisma);
    service = worker();
    const module = await Test.createTestingModule({
      controllers: [CommunicationsController, PreferencesController],
      providers: [
        { provide: CommunicationsService, useValue: service },
        { provide: MarketingService, useValue: marketing }
      ]
    }).overrideGuard(JwtAuthGuard).useValue(serverGuard).compile();
    app = module.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  }, 60_000);

  beforeEach(async () => {
    await clean();
    config.set("NEWSLETTER_ENABLED", "true");
    config.set("EMAIL_DELIVERY_MODE", "allowlist");
    config.set("EMAIL_ALLOWLIST", MAILBOX);
    jest.clearAllMocks();
    send.mockReset().mockResolvedValue({ ok: true, delivered: true, messageId: "fictif" });
    mockProvider.contacts.list.mockReset().mockImplementation(({ segmentId }) => page(segmentId ? [contact()] : []));
    mockProvider.contacts.get.mockResolvedValue(success(contact()));
    mockProvider.contacts.update.mockResolvedValue(success({ id: "contact" }));
    mockProvider.contacts.create.mockResolvedValue(success({ id: "contact" }));
    mockProvider.contacts.segments.add.mockResolvedValue(success({ id: "contact" }));
    mockProvider.segments.list.mockResolvedValue(page([]));
    mockProvider.segments.create.mockResolvedValue(success({ id: "segment" }));
    mockProvider.broadcasts.create.mockResolvedValue(success({ id: "diffusion" }));
    mockProvider.broadcasts.send.mockReset().mockResolvedValue(success({ id: "diffusion" }));
    mockProvider.webhooks.verify.mockReset();
  });
  afterAll(async () => {
    if (app) { await app.close(); await clean(); }
    await prisma?.$disconnect();
  });

  it("garde les éditions échues en pause et les remet en brouillon après le feu vert sans les envoyer", async () => {
    const paused = (start: string) => {
      const cfg = new ConfigService({
        NODE_ENV: "production", EMAIL_DELIVERY_MODE: "live", NEWSLETTER_ENABLED: "true",
        CLIENT_EMAILS_GO_LIVE_AT: start, DEMO_MODE: "false", RESEND_MARKETING_API_KEY: "simulation"
      });
      return new CommunicationsService(prisma, cfg, email, new MarketingService(cfg, prisma));
    };
    const oldDate = date(-4);
    const user = await subscriber(MAILBOX, [], oldDate);
    const { id } = await service.saveCampaign(MESSAGE);
    await prisma.newsletterCampaign.update({ where: { id }, data: { status: "SCHEDULED", scheduledAt: oldDate } });
    const readUser = () => prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id: user.id } });
    await paused("").processDue();
    expect(await campaign(id)).toMatchObject({ status: "SCHEDULED", scheduledAt: oldDate, sentAt: null });
    expect((await readUser()).welcomeAt).toEqual(oldDate);

    const enabled = paused(date(-1).toISOString());
    await Promise.all([enabled.processDue(), paused(date(-1).toISOString()).processDue()]);
    expect(await campaign(id)).toMatchObject({ status: "DRAFT", scheduledAt: null, sentAt: null });
    expect(await readUser()).toMatchObject({ welcomeAt: null, welcomedAt: null, active: true });
    expect(send).not.toHaveBeenCalled();
    expect(mockProvider.broadcasts.send).not.toHaveBeenCalled();
    await enabled.schedule(id, date(1).toISOString());
    expect((await campaign(id)).status).toBe("SCHEDULED");
  });

  it("réserve la gestion aux administrateurs et valide les cinq règles et les délais", async () => {
    await http().get("/communications").set("x-test-role", "FAMILY").expect(403);
    const dashboard = await http().get("/communications").expect(200);
    expect(dashboard.body.rules).toHaveLength(5);
    const save = (key: string, delays: number[]) =>
      http().patch(`/communications/rules/${key}`).send({ ...MESSAGE, enabled: true, delays });
    await save("TRAINING", [2, 5, 8]).expect(200);
    await save("TRAINING", [2, 8]).expect(400);
    await save("TRAINING", [2, 2, 7]).expect(400);
    await save("FAMILY", [1, 2]).expect(400);
    await save("DOCUMENTS", [91]).expect(400);
    await save("DRAFT", [30]).expect(400);
    await save("WELCOME", [-1]).expect(400);
    await save("INCONNU", [1]).expect(400);
    expect((await service.dashboard()).rules.find(r => r.key === "TRAINING")?.delays).toEqual([2, 5, 8]);
  });

  it("prévisualise et déduplique l’import, conserve les sources et donne priorité aux retraits", async () => {
    const row = (email: string, status = "confirmed", source = "site") =>
      ({ firstName: "Essai", email, source, status, consentAt: date(-3).toISOString() });
    const contacts = [
      row("  " + MAILBOX.toUpperCase() + " "), row(MAILBOX, "confirmed", "congres"),
      row(OTHER), row(OTHER, "unsubscribed"),
      row("invalide@example.invalid", "invalid"), row("essai@example.invalid", "test"),
      row("inconnu@example.invalid", "unknown"), row("inconnu@example.invalid"),
      { ...row("futur@example.invalid"), consentAt: date(1).toISOString() },
      { ...row("sans-date@example.invalid"), consentAt: undefined }
    ];
    const submit = (confirm: boolean) => http().post("/communications/subscribers/import").send({ confirm, contacts });
    const preview = await submit(false).expect(201);
    expect(preview.body).toMatchObject({ confirmed: false, added: 1, duplicates: 3, excluded: 6 });
    expect(await prisma.newsletterSubscriber.count()).toBe(0);
    await submit(true).expect(201);
    const again = await submit(true).expect(201);
    expect(again.body).toMatchObject({ added: 0, retained: 1 });
    const list = await prisma.newsletterSubscriber.findMany({ where: { active: true } });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ email: MAILBOX, sources: ["site", "congres"], welcomeAt: null });
    const proofs = await prisma.newsletterConsent.findMany({ where: { status: "IMPORTED" } });
    expect(proofs.map(row => row.source).sort()).toEqual(["congres", "site"]);
    expect(new Set(proofs.map(row => row.email))).toEqual(new Set([MAILBOX]));
    await service.unsubscribe({ id: list[0].id });
    await service.importContacts({ confirm: true, contacts: [row(MAILBOX), row(OTHER)] });
    expect(await prisma.newsletterSubscriber.count({ where: { active: true } })).toBe(0);
    await service.processDue();
    expect(send).not.toHaveBeenCalled();
  });

  it("limite l’accueil à la boîte autorisée, respecte les pauses et le retrait public", async () => {
    const user = await subscriber(MAILBOX, [], date(-1));
    await subscriber(OTHER, [], date(-1));
    await service.saveRule("WELCOME", { ...MESSAGE, delays: [0], enabled: false });
    await service.processDue();
    expect(send).not.toHaveBeenCalled();
    await service.saveRule("WELCOME", { ...MESSAGE, delays: [0], enabled: true });
    await Promise.all([service.processDue(), worker().processDue()]);
    await worker().processDue();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      to: MAILBOX, idempotencyKey: "fab-welcome-" + user.id,
      html: expect.stringContaining("/infolettre/desabonnement#" + user.unsubscribeToken)
    }));
    const unsubscribe = () => http().post("/newsletter/unsubscribe").send({ token: user.unsubscribeToken });
    await unsubscribe().expect(200);
    await unsubscribe().expect(200);
    expect(mockProvider.contacts.update).toHaveBeenCalledTimes(1);
    expect(await prisma.newsletterSubscriber.findUnique({ where: { id: user.id } })).toMatchObject({
      active: false, welcomeAt: null, unsubscribedAt: expect.any(Date)
    });
  });

  it("annule une programmation future et bloque les envois hors liste ou en simulation", async () => {
    const { id } = await service.saveCampaign(MESSAGE);
    await subscriber(OTHER);
    await http().post(`/communications/campaigns/${id}/schedule`).send({ confirmed: false }).expect(400);
    await expect(service.schedule(id, date(-1).toISOString())).rejects.toThrow();
    await service.schedule(id, date(1).toISOString());
    await expect(service.saveCampaign(MESSAGE, id)).rejects.toThrow();
    await service.processDue();
    expect((await campaign(id)).status).toBe("SCHEDULED");
    await service.cancel(id);
    expect((await campaign(id)).status).toBe("DRAFT");
    config.set("EMAIL_DELIVERY_MODE", "log");
    await expect(service.schedule(id)).rejects.toThrow();
    config.set("EMAIL_DELIVERY_MODE", "allowlist");
    await service.schedule(id);
    await service.processDue();
    expect((await campaign(id)).status).toBe("FAILED");
    expect(mockProvider.segments.create).not.toHaveBeenCalled();
    expect(mockProvider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("contrôle le plafond de 1 000 contacts, y compris ceux déjà chez le fournisseur", async () => {
    await subscriber();
    const external = Array.from({ length: 1000 }, (_, i) => contact(`archive-${i}@example.invalid`, i < 20));
    mockProvider.contacts.list.mockResolvedValueOnce(page(external.slice(0, 100), true))
      .mockResolvedValueOnce(page(external.slice(100, 999)));
    expect(await marketing.capacity()).toEqual({ added: 1, used: 999, warning: true, exceeds: false, limit: 1000 });
    expect(mockProvider.contacts.list).toHaveBeenLastCalledWith(expect.objectContaining({ after: external[99].id }));
    mockProvider.contacts.list.mockResolvedValue(page(external));
    expect(await marketing.capacity()).toMatchObject({ exceeds: true, warning: true });
    const { id } = await service.saveCampaign(MESSAGE);
    await service.schedule(id);
    await service.processDue();
    expect((await campaign(id)).status).toBe("FAILED");
    expect(mockProvider.segments.create).not.toHaveBeenCalled();
    expect(mockProvider.broadcasts.send).not.toHaveBeenCalled();
  }, 15_000);

  it("laisse la deuxième édition en attente tant qu’un autre serveur prépare le segment", async () => {
    await subscriber();
    const first = await service.saveCampaign(MESSAGE);
    const second = await service.saveCampaign({ ...MESSAGE, subject: MESSAGE.subject + " 2" });
    await prisma.newsletterCampaign.update({ where: { id: first.id }, data: { status: "PROCESSING" } });
    await service.schedule(second.id);
    await worker().processDue();
    expect((await campaign(second.id)).status).toBe("SCHEDULED");
    expect(mockProvider.segments.create).not.toHaveBeenCalled();
    expect(mockProvider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("diffère une campagne, filtre le groupe et les retraits puis n’envoie qu’une seule fois", async () => {
    const user = await subscriber();
    await service.groups(user.id, [" Familles ", "Familles"]);
    const outside = await subscriber(OTHER);
    const withdrawn = await subscriber("retrait@example.invalid", ["Familles"]);
    await service.unsubscribe({ id: withdrawn.id });
    const { id } = await service.saveCampaign({ ...MESSAGE, group: "Familles", button: "Lire", link: "https://fab.example.invalid" });
    await service.testCampaign(id);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: MAILBOX, subject: "[Essai FAB] " + MESSAGE.subject }));
    expect((await campaign(id)).status).toBe("DRAFT");
    await service.schedule(id, date(1).toISOString());
    await service.processDue();
    expect(mockProvider.broadcasts.send).not.toHaveBeenCalled();
    await prisma.newsletterCampaign.update({ where: { id }, data: { scheduledAt: date(-1) } });
    await Promise.all([service.processDue(), worker().processDue()]);
    await service.processDue();
    expect(await campaign(id)).toMatchObject({ status: "ACCEPTED", recipients: 1, broadcastId: "diffusion" });
    expect(mockProvider.contacts.create).toHaveBeenCalledTimes(1);
    expect(mockProvider.contacts.create).toHaveBeenCalledWith(expect.objectContaining({ email: MAILBOX }));
    expect(mockProvider.broadcasts.send).toHaveBeenCalledTimes(1);
    expect(mockProvider.broadcasts.create).toHaveBeenCalledWith(expect.objectContaining({
      html: expect.stringContaining("{{{RESEND_UNSUBSCRIBE_URL}}}")
    }));
    expect(mockProvider.broadcasts.create.mock.calls[0][0].html).toContain("&lt;à échapper&gt;");
    expect(mockProvider.broadcasts.create.mock.calls[0][0].html).not.toContain(outside.email);
    await expect(service.schedule(id)).rejects.toThrow();
    await expect(service.cancel(id)).rejects.toThrow();
  }, 20_000);

  it("arrête la diffusion si un retrait survient pendant la préparation du segment", async () => {
    const user = await subscriber();
    const { id } = await service.saveCampaign(MESSAGE);
    mockProvider.contacts.list.mockImplementation(async ({ segmentId }) => {
      if (!segmentId) return page([]);
      await service.unsubscribe({ id: user.id });
      return page([contact()]);
    });
    await service.schedule(id);
    await service.processDue();
    expect((await campaign(id)).status).toBe("FAILED");
    expect(mockProvider.broadcasts.send).not.toHaveBeenCalled();
  }, 20_000);

  it("ne relance pas un envoi dont la réponse du fournisseur est ambiguë", async () => {
    await subscriber();
    const { id } = await service.saveCampaign(MESSAGE);
    mockProvider.contacts.list.mockResolvedValue(page([contact()]));
    mockProvider.broadcasts.send.mockRejectedValueOnce(new Error("réponse interrompue"));
    await service.schedule(id);
    await service.processDue();
    await worker().processDue();
    expect(await campaign(id)).toMatchObject({ status: "FAILED", broadcastId: "diffusion" });
    expect(mockProvider.broadcasts.send).toHaveBeenCalledTimes(1);
    await expect(service.cancel(id)).rejects.toThrow();
  }, 20_000);

  it("refuse les événements non vérifiés, déduplique les livraisons et exclut les plaintes et les retraits", async () => {
    await subscriber();
    await subscriber(OTHER);
    const { id } = await service.saveCampaign(MESSAGE);
    await prisma.newsletterCampaign.update({ where: { id }, data: { broadcastId: "diffusion", status: "ACCEPTED" } });
    const notify = (eventId: string) => http().post("/newsletter/resend")
      .set("svix-id", eventId).set("svix-signature", "simulée").set("svix-timestamp", "1").send({ test: true });
    mockProvider.webhooks.verify.mockImplementationOnce(() => { throw new Error("signature refusée"); });
    await notify("non-verifie").expect(401);
    const data = { broadcast_id: "diffusion", email_id: "message", to: [MAILBOX] };
    mockProvider.webhooks.verify.mockReturnValue({ type: "email.delivered", data });
    await notify("livraison").expect(200);
    await notify("livraison").expect(200);
    await notify("nouvel-id-meme-livraison").expect(200);
    mockProvider.webhooks.verify.mockReturnValue({ type: "email.complained", data });
    await notify("plainte").expect(200);
    mockProvider.webhooks.verify.mockReturnValue({ type: "contact.updated", data: { email: OTHER, unsubscribed: true } });
    await notify("retrait").expect(200);
    const dashboard = await service.dashboard();
    expect(dashboard.campaigns.find(c => c.id === id)?.stats).toEqual({ "email.delivered": 1, "email.complained": 1 });
    expect(await prisma.newsletterSubscriber.count({ where: { active: true } })).toBe(0);
  });
});
