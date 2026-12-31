import { ExecutionContext, INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { Prisma, Role } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import request from "supertest";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { defaultRules } from "../src/modules/communications/rules";
import { EmailService, SendMailOptions, SendMailResult } from "../src/modules/email/email.service";
import { DAY_MS } from "../src/modules/reminders/reminder-policy";
import { RemindersController } from "../src/modules/reminders/reminders.controller";
import { RemindersService } from "../src/modules/reminders/reminders.service";
import { ResourceDocumentsController } from "../src/modules/resource-documents/resource-documents.controller";
import { ResourceDocumentsService } from "../src/modules/resource-documents/resource-documents.service";
import { TrainingService } from "../src/modules/training/training.service";
import { UsersService } from "../src/modules/users/users.service";
import { PrismaService } from "../src/prisma/prisma.service";

const SCHEMA = "reminder_tests";
const START = new Date();
const day = (n: number) => new Date(START.getTime() + n * DAY_MS);
const profile = { displayName: "Essai FAB", city: "Montréal", region: "QC", postalCode: "H2X1Y4", createdAt: START };
const resource = {
  ...profile, skillsTags: [], verificationStatus: "PENDING_VERIFICATION" as const,
  allyRegistration: { section2: { rcrValid: "yes" } }
};
const family = { ...profile, needsTags: [] };
const draft = { payload: {}, step: 1, remindersAllowed: true, updatedAt: START };

describe("Relances FAB sur une base locale, sans fournisseur externe", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let documents: ResourceDocumentsService;
  let admin: string;
  const send = jest.fn<Promise<SendMailResult>, [SendMailOptions]>();
  const email = { send } as unknown as EmailService;
  const config = new ConfigService({
    NODE_ENV: "test", DEMO_MODE: "false", ALLY_TRAINING_EMAILS_ENABLED: "true",
    ALLY_TRAINING_EMAILS_START_AT: day(-1).toISOString(), APP_FRONTEND_URL: "https://fab.example.invalid"
  });
  const worker = () => new RemindersService(prisma, config, email, documents);
  const gate = { canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.user = { sub: admin, status: "ACTIVE", role: req.headers["x-test-role"] ?? "ADMIN" };
    return true;
  } };

  const create = (name: string, data: Partial<Prisma.UserCreateInput> = {}) => prisma.user.create({
    data: {
      email: `reminder-${name}@example.invalid`, passwordHash: "unused", role: Role.RESOURCE,
      emailVerifiedAt: START, ...data
    },
    include: { resourceProfile: true, familyProfile: true, allyDraft: true }
  });
  const enable = (key: string, delays?: number[]) => prisma.communicationRule.create({
    data: { ...defaultRules[key], enabled: true, delays: delays ?? defaultRules[key].delays, updatedAt: START }
  });
  async function clear() {
    await prisma.user.deleteMany({ where: { email: { startsWith: "reminder-", endsWith: "@example.invalid" } } });
    await prisma.communicationRule.deleteMany({ where: { key: { in: ["TRAINING", "FAMILY", "DRAFT", "DOCUMENTS"] } } });
  }

  beforeAll(async () => {
    const url = new URL(process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ??
      "postgresql://postgres:postgres@127.0.0.1:55433/famille_accueil");
    if (process.platform === "win32" && url.hostname === "postgres") url.hostname = "localhost";
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("Les essais des rappels exigent une base locale.");
    }
    url.searchParams.set("schema", SCHEMA);
    execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), "db", "push", "--skip-generate",
      "--schema", join(__dirname, "../prisma/schema.prisma")], {
      cwd: join(__dirname, ".."), stdio: "pipe",
      env: { ...process.env, DATABASE_URL: url.toString(), NODE_ENV: "test", RESEND_API_KEY: "", EMAIL_DELIVERY_MODE: "log" }
    });
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    const result = await prisma.$queryRaw<Array<{ current_schema: string }>>`SELECT current_schema()`;
    expect(result[0].current_schema).toBe(SCHEMA);
    documents = new ResourceDocumentsService(prisma, config, {} as UsersService);
    const module = await Test.createTestingModule({
      controllers: [RemindersController, ResourceDocumentsController],
      providers: [
        { provide: RemindersService, useValue: worker() },
        { provide: ResourceDocumentsService, useValue: documents }
      ]
    }).overrideGuard(JwtAuthGuard).useValue(gate).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  }, 60_000);

  beforeEach(async () => {
    await clear();
    send.mockReset().mockResolvedValue({ ok: true, delivered: false });
    admin = (await create("admin", { role: "ADMIN" })).id;
  });

  afterAll(async () => {
    if (app) { await app.close(); await clear(); }
    await prisma?.$disconnect();
  });

  it("invite une seule fois si les deux champs sont vides, même en concurrence et sur un compte mixte", async () => {
    await enable("FAMILY");
    const candidates = [
      create("mixte", { familyProfile: { create: { ...family, bio: "Texte libre", availability: { urgent: false } } },
        resourceProfile: { create: resource } }),
      create("besoin", { familyProfile: { create: { ...family, needsTags: ["Aide aux devoirs"] } } }),
      create("soir", { familyProfile: { create: { ...family, availability: { evenings: true } } } }),
      create("ancien", { familyProfile: { create: { ...family, availability: JSON.stringify({ soir: true }) } } }),
      create("test", { familyProfile: { create: { ...family, isInternalTest: true } } }),
      create("ferme", { status: "BANNED", familyProfile: { create: family } }),
      create("non-confirme", { emailVerifiedAt: null, familyProfile: { create: family } })
    ];
    const [mixed] = await Promise.all(candidates);
    const late = await create("derniere-minute", { role: "FAMILY", familyProfile: { create: family } });
    await worker().processDueReminders(day(6));
    expect(send).not.toHaveBeenCalled();
    await prisma.familyProfile.update({ where: { userId: late.id }, data: { availability: { weekends: true } } });
    await Promise.all([worker().processDueReminders(day(7)), worker().processDueReminders(day(7))]);
    await worker().processDueReminders(day(15));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: mixed.email, sensitive: true }));
    await request(app.getHttpServer()).get("/reminders/admin/history").set("x-test-role", "FAMILY").expect(403);
    const { body } = await request(app.getHttpServer()).get("/reminders/admin/history").expect(200);
    expect(body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "FAMILY", simulated: true, status: "SENT" }),
      expect.objectContaining({ key: "FAMILY", status: "SKIPPED" })
    ]));
  });

  it("réserve chaque dérogation à une seule pièce, sans changer la publication ni exposer le motif", async () => {
    await enable("DOCUMENTS");
    const ally = await create("pieces", { resourceProfile: { create: resource } });
    const id = ally.resourceProfile!.id;
    const url = `/resource-documents/admin/resource/${id}/decision`;
    const offline = { type: "BACKGROUND_CHECK", decision: "RECEIVED_OFFLINE" };
    await request(app.getHttpServer()).post(url).set("x-test-role", "RESOURCE").send(offline).expect(403);
    await request(app.getHttpServer()).post(url).send({ ...offline, decision: "PUBLISHED" }).expect(400);
    const { body } = await request(app.getHttpServer()).post(url).send(offline).expect(201);
    expect(body.requirements.missing).toEqual(["RCR_PROOF"]);
    expect((await documents.listMine({ sub: ally.id, role: "RESOURCE", status: "ACTIVE", email: ally.email }))
      .requirements).toEqual(body.requirements);
    await worker().processDueReminders(day(7));
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0][0];
    expect(message.subject + message.html.replace(/data:image[^"]+/g, "")).not.toMatch(/antécédents|RCR|WAIVED|RECEIVED_OFFLINE/i);
    expect(send.mock.calls[0][0].html).toContain("%2Fme%23documents");
    await request(app.getHttpServer()).post(url).send({ type: "RCR_PROOF", decision: "WAIVED" }).expect(201);
    await worker().processDueReminders(day(14));
    expect(send).toHaveBeenCalledTimes(1);
    expect(await prisma.resourceProfile.findUnique({ where: { id } })).toMatchObject({
      verificationStatus: "PENDING_VERIFICATION", publishStatus: "HIDDEN"
    });
    await expect(documents.assertResourceDocumentsComplete([id])).rejects.toThrow();
    expect(await prisma.adminAuditLog.count({ where: { targetId: id } })).toBe(2);
    const reverted = await request(app.getHttpServer()).post(url).send({ ...offline, decision: "PENDING" }).expect(201);
    expect(reverted.body.requirements.missing).toEqual(["BACKGROUND_CHECK"]);
  });

  it("ignore les pièces déjà déposées, les antécédents reçus et une preuve RCR facultative", async () => {
    await enable("DOCUMENTS");
    const noRcr = { ...resource, allyRegistration: { section2: { rcrValid: "no" } } };
    await create("recu", { resourceProfile: { create: { ...noRcr, backgroundCheckStatus: "RECEIVED" } } });
    const file = await create("depot", { resourceProfile: { create: noRcr } });
    await worker().processDueReminders(START);
    await prisma.resourceDocument.create({ data: {
      resourceProfileId: file.resourceProfile!.id, type: "BACKGROUND_CHECK", originalName: "test.pdf",
      storedName: "essai-local.pdf", mimeType: "application/pdf", sizeBytes: 100
    } });
    await worker().processDueReminders(day(7));
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.reminderLog.count({ where: { key: "DOCUMENTS", status: "PENDING" } })).toBe(0);
  });

  it("respecte le consentement, l’expiration, la suppression et le dépôt final des candidatures", async () => {
    await enable("DRAFT");
    const [active, removed, withdrawn, submitted, edited] = await Promise.all(
      ["actif", "supprime", "retrait", "soumis", "modifie"].map((key) => create(key, { allyDraft: { create: draft } }))
    );
    await create("sans-accord", { allyDraft: { create: { ...draft, remindersAllowed: false } } });
    await create("expire", { allyDraft: { create: { ...draft, updatedAt: day(-30) } } });
    await worker().processDueReminders(START);
    await prisma.allyDraft.delete({ where: { userId: removed.id } });
    await prisma.allyDraft.update({ where: { userId: withdrawn.id }, data: { remindersAllowed: false } });
    await prisma.resourceProfile.create({ data: { ...resource, userId: submitted.id } });
    await prisma.allyDraft.update({ where: { userId: edited.id }, data: { updatedAt: day(1) } });
    await worker().processDueReminders(day(2));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: active.email,
      html: expect.stringContaining("/login?next=%2Fonboarding%2Fresource") }));
    await worker().processDueReminders(day(3));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ to: edited.email }));
    await worker().processDueReminders(day(31));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("rejoue une erreur avec la même clé et relit la règle", async () => {
    await enable("FAMILY");
    await create("retry", { familyProfile: { create: family } });
    send.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true, delivered: true, messageId: "fictif" });
    await worker().processDueReminders(day(7));
    await prisma.communicationRule.update({ where: { key: "FAMILY" }, data: { enabled: false } });
    await worker().processDueReminders(day(8));
    expect(send).toHaveBeenCalledTimes(1);
    await prisma.communicationRule.update({ where: { key: "FAMILY" }, data: { enabled: true } });
    await worker().processDueReminders(day(8));
    expect(send.mock.calls[0][0].idempotencyKey).toBeTruthy();
    expect(send.mock.calls[1][0].idempotencyKey).toBe(send.mock.calls[0][0].idempotencyKey);
    expect((await worker().history()).items[0]).toMatchObject({ status: "SENT", simulated: false });
  });

  it("reprend une tâche interrompue, sans rattrapage en double ni courriel à un compte désactivé", async () => {
    await enable("DRAFT");
    const user = await create("retard", { allyDraft: { create: draft } });
    const banned = await create("bloque", { allyDraft: { create: draft } });
    await worker().processDueReminders(START);
    await prisma.reminderLog.updateMany({
      where: { userId: user.id, slot: 1 }, data: { status: "PROCESSING", processingAt: day(7) }
    });
    await prisma.user.update({ where: { id: banned.id }, data: { status: "BANNED" } });
    await worker().processDueReminders(day(8));
    await worker().processDueReminders(day(10));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: user.email }));
    expect(await prisma.reminderLog.count({ where: { key: "DRAFT", status: "SKIPPED" } })).toBe(3);
  });

  it("préserve le calendrier actif, puis recalcule seulement les étapes en attente à la reprise", async () => {
    await enable("TRAINING", [2, 5, 9]);
    const ally = await create("formation", { resourceProfile: { create: resource } });
    const training = new TrainingService(prisma, config, email, { logAdminAction: jest.fn() } as unknown as UsersService);
    const { enrollment } = await training.ensureEnrollment(ally.resourceProfile!.id);
    const id = enrollment.id;
    const logs = () => prisma.trainingEmailLog.findMany({ where: { enrollmentId: id }, orderBy: { scheduledFor: "asc" } });
    const active = await training.enableEmailAutomation(id, admin);
    await training.processDueEmails();
    const original = await logs();
    expect(original.map((log) => (log.scheduledFor.getTime() - active.emailAutomationEnabledAt!.getTime()) / DAY_MS))
      .toEqual([0, 2, 5, 9]);
    expect(original[0].status).toBe("SENT");
    await prisma.communicationRule.update({ where: { key: "TRAINING" }, data: { delays: [1, 4, 6], subject: "Rappel personnalisé" } });
    await training.prepareEmailAutomation();
    expect((await training.enableEmailAutomation(id, admin)).changed).toBe(false);
    expect(await logs()).toEqual(original);
    await training.pauseEmailAutomation(id, admin);
    await training.prepareEmailAutomation();
    expect((await prisma.trainingEnrollment.findUniqueOrThrow({ where: { id } })).emailAutomationEnabledAt).toBeNull();
    const resumed = await training.enableEmailAutomation(id, admin);
    const next = await logs();
    expect(next[0]).toEqual(original[0]);
    expect(next.slice(1).map((log) => (log.scheduledFor.getTime() - resumed.emailAutomationEnabledAt!.getTime()) / DAY_MS))
      .toEqual([1, 4, 6]);
    await prisma.trainingEmailLog.update({ where: { id: next[1].id }, data: { scheduledFor: day(-1) } });
    await prisma.communicationRule.update({ where: { key: "TRAINING" }, data: { enabled: false } });
    await training.processDueEmails();
    expect(send).toHaveBeenCalledTimes(1);
    await prisma.communicationRule.update({ where: { key: "TRAINING" }, data: { enabled: true } });
    await training.processDueEmails();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ subject: "Rappel personnalisé" }));
  });
});
