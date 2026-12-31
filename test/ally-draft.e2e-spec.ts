import { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { execFileSync } from "node:child_process";
import request from "supertest";
import { emptyAllyRegistration } from "../frontend/lib/ally-registration";
import { setupApp } from "../src/app.setup";
import { AllyWebhooksService } from "../src/modules/ally-webhooks/ally-webhooks.service";
import { AllyDraftService } from "../src/modules/auth/ally-draft.service";
import { AuthModule } from "../src/modules/auth/auth.module";
import { EmailService, SendMailOptions } from "../src/modules/email/email.service";
import { ProfilesModule } from "../src/modules/profiles/profiles.module";
import { PrismaModule } from "../src/prisma/prisma.module";
import { PrismaService } from "../src/prisma/prisma.service";

const day = 86_400_000;
const email = "candidature@local.test";
const familyEmail = "famille-candidature@local.test";
const password = "Essai!2026";
const base = "/api/v1/auth";
const drafts = base + "/ally-draft";
const registration = emptyAllyRegistration();
Object.assign(registration.section1, {
  streetAddress: "1 rue du Test", sectorServiced: "Québec", contactEmail: "contact@local.test", age18Confirmed: true
});
registration.section2.approachChildren = "Approche patiente et bienveillante";
Object.assign(registration.section3, { repitSoiree: true, hourlyRateSuggested: "25" });
for (const key of Object.keys(registration.section4) as (keyof typeof registration.section4)[]) {
  registration.section4[key] = key !== "canProvideRcrProof";
}
const answers = {
  displayName: "Candidature test", postalCode: "G1R 1A1", city: "Québec", region: "QC",
  allyType: "MENAGE", contactPhone: "418-555-0100", allyRegistration: registration
};
const draft = { step: 5, payload: { ...answers, acceptPolicy: true }, remindersAllowed: true };

describe("Candidatures d’alliés sauvegardées", () => {
  jest.setTimeout(30_000);
  let app: INestApplication;
  let db: PrismaService;
  const api = () => request(app.getHttpServer());
  const send = jest.fn(async (_: SendMailOptions) => ({ ok: true, delivered: true }));
  const partner = jest.fn(async () => undefined);

  async function cleanup() {
    const addresses = [email, familyEmail];
    await db.allyDraftInvite.deleteMany({ where: { email: { in: addresses } } });
    await db.user.deleteMany({ where: { email: { in: addresses } } });
  }

  beforeAll(async () => {
    const url = new URL(process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ??
      "postgresql://postgres:postgres@localhost:5432/famille_accueil");
    if (process.platform === "win32" && url.hostname === "postgres") url.hostname = "localhost";
    url.searchParams.set("schema", "draft_tests");
    Object.assign(process.env, {
      NODE_ENV: "test", DATABASE_URL: url.toString(), CORS_ORIGINS: "http://localhost:3002",
      APP_FRONTEND_URL: "http://localhost:3002", ADMIN_EMAIL: "admin@local.test", ADMIN_PASSWORD: password,
      JWT_ACCESS_SECRET: "draft-access-test", JWT_REFRESH_SECRET: "draft-refresh-test",
      STRIPE_BILLING_MODE: "DISABLED", STRIPE_CHECKOUT_ENABLED: "false",
      STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: "", STRIPE_FAMILY_SUBSCRIPTION_PRICE_ID: "",
      STRIPE_FAMILY_PROMOTION_CODE: "", STRIPE_FAMILY_PROMOTION_CODE_ID: "",
      FAMILY_BILLING_EMAILS_ENABLED: "false", N8N_ALLY_WEBHOOK_URL: "", EMAIL_DELIVERY_MODE: "log",
      HOME_NANNY_ENABLED: "false", NEWSLETTER_ENABLED: "false",
      ALLY_TRAINING_EMAILS_ENABLED: "true", ALLY_TRAINING_EMAILS_START_AT: "2020-01-01T00:00:00.000Z"
    });
    execFileSync(process.execPath, [require.resolve("prisma"), "db", "push", "--skip-generate"], {
      env: process.env, stdio: "inherit"
    });
    const fixture = await Test.createTestingModule({ imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 60 }] }),
      PrismaModule, AuthModule, ProfilesModule
    ] })
      .overrideProvider(EmailService).useValue({ send })
      .overrideProvider(AllyWebhooksService).useValue({ sendApplicationEvent: partner })
      .compile();
    app = fixture.createNestApplication();
    setupApp(app);
    await app.init();
    db = app.get(PrismaService);
    await cleanup();
  }, 60_000);

  afterAll(async () => {
    if (db) await cleanup();
    if (app) await app.close();
  });

  it("confirme une seule fois, reprend depuis un autre appareil et déclenche les avis uniquement après soumission", async () => {
    await api().get(drafts).expect(401);
    await api().post(drafts + "/invite").send({ email }).expect(201);
    expect(await db.user.findUnique({ where: { email } })).toBeNull();
    const token = send.mock.calls[0][0].html.match(/#token=([a-f0-9]{64})/)?.[1];
    expect(token).toBeTruthy();
    const confirm = () => api().post(drafts + "/confirm").send({ token, password, acceptPolicy: true });
    const account = await confirm().expect(201);
    await confirm().expect(400);
    const first = "Bearer " + account.body.accessToken;
    const user = await db.user.findUniqueOrThrow({ where: { email }, include: { resourceProfile: true } });
    expect(user.emailVerifiedAt).toBeTruthy();
    expect(user.passwordHash).not.toBe(password);
    expect(user.resourceProfile).toBeNull();
    await api().get("/api/v1/profiles/me").set("Authorization", first).expect(403);
    const save = (body: unknown) => api().patch(drafts).set("Authorization", first).send(body as object);
    await save({ ...draft, payload: { ...draft.payload, password } }).expect(400);
    await save({ ...draft, payload: { ...draft.payload, allyRegistration: { ...registration, password } } }).expect(400);
    const result = await save(draft).expect(200);
    expect((await save(draft).expect(200)).body.updatedAt).toBe(result.body.updatedAt);
    expect(await db.trainingEnrollment.count({ where: { resourceProfile: { userId: user.id } } })).toBe(0);
    expect(partner).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    const login = await api().post(base + "/login").send({ email, password }).expect(201);
    const second = "Bearer " + login.body.accessToken;
    const restored = await api().get(drafts).set("Authorization", second).expect(200);
    expect(restored.headers["cache-control"]).toBe("no-store");
    expect(restored.body.draft).toMatchObject({ step: 5, payload: { displayName: answers.displayName }, remindersAllowed: true });
    const reminder = await db.reminderLog.create({ data: {
      userId: user.id, key: "DRAFT", slot: 0, scheduledFor: new Date(), targetId: user.id
    } });
    const updated = await api().patch(drafts).set("Authorization", second)
      .send({ ...draft, remindersAllowed: false, expectedUpdatedAt: result.body.updatedAt }).expect(200);
    expect((await db.reminderLog.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("SKIPPED");
    await save({ ...draft, expectedUpdatedAt: result.body.updatedAt }).expect(409);
    const submit = (draftUpdatedAt: string) => api().post(base + "/roles").set("Authorization", second)
      .send({ ...answers, role: "RESOURCE", draftUpdatedAt });
    await submit(result.body.updatedAt).expect(409);
    const completion = await submit(updated.body.updatedAt).expect(201);
    await submit(updated.body.updatedAt).expect(409);
    await api().get("/api/v1/profiles/me").set("Authorization", "Bearer " + completion.body.accessToken).expect(200);
    expect(await db.allyDraft.findUnique({ where: { userId: user.id } })).toBeNull();
    const profile = await db.resourceProfile.findUniqueOrThrow({ where: { userId: user.id }, include: { trainingEnrollments: true } });
    expect(profile.verificationStatus).toBe("PENDING_VERIFICATION");
    expect(profile.publishStatus).toBe("HIDDEN");
    expect(profile.trainingEnrollments).toHaveLength(1);
    expect(profile.trainingEnrollments[0].emailAutomationEnabledAt).toBeNull();
    expect(partner).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(await db.newsletterConsent.count({ where: { email } })).toBe(0);
  });

  it("préserve la famille et supprime seulement le brouillon après 30 jours sans modification", async () => {
    const response = await api().post(base + "/register").send({
      email: familyEmail, password, role: "FAMILY", displayName: "Famille test", postalCode: "G1R 1A1", city: "Québec", region: "QC"
    }).expect(201);
    const auth = "Bearer " + response.body.accessToken;
    const userId = response.body.user.id;
    const save = (changes = {}) => api().patch(drafts).set("Authorization", auth).send({ ...draft, ...changes });
    await save().expect(403);
    await db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    await save().expect(200);
    const stamp = new Date(Date.now() - 29 * day);
    await db.allyDraft.update({ where: { userId }, data: { updatedAt: stamp } });
    await save({ step: 6, expectedUpdatedAt: stamp.toISOString() }).expect(200);
    await app.get(AllyDraftService).purgeExpired();
    expect((await db.allyDraft.findUniqueOrThrow({ where: { userId } })).step).toBe(6);
    await db.allyDraft.update({ where: { userId }, data: { updatedAt: new Date(Date.now() - 30 * day) } });
    expect((await api().get(drafts).set("Authorization", auth).expect(200)).body.draft).toBeNull();
    expect(await db.allyDraft.count({ where: { userId } })).toBe(0);
    expect(await db.resourceProfile.count({ where: { userId } })).toBe(0);
    await save().expect(200);
    await api().delete(drafts).set("Authorization", auth).expect(200);
    expect(await db.allyDraft.count({ where: { userId } })).toBe(0);
    const resumed = await save().expect(200);
    const delivered = await api().post(base + "/roles").set("Authorization", auth)
      .send({ ...answers, role: "RESOURCE", draftUpdatedAt: resumed.body.updatedAt }).expect(201);
    expect(delivered.body.user.availableRoles).toEqual(["FAMILY", "RESOURCE"]);
    expect(await db.familyProfile.count({ where: { userId } })).toBe(1);
    expect(await db.allyDraft.count({ where: { userId } })).toBe(0);
  });
});
