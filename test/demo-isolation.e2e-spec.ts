import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { setupApp } from "../src/app.setup";
import { assertDemoModeIsolation } from "../src/demo-mode.guard";
import { AuthService } from "../src/modules/auth/auth.service";
import { PrismaService } from "../src/prisma/prisma.service";

const demoSettings = {
  DEMO_MODE: "true", NODE_ENV: "test", EMAIL_DELIVERY_MODE: "log", DEV_BYPASS_AUTH: "false",
  APP_FRONTEND_URL: "http://127.0.0.1:32832", CORS_ORIGINS: "http://127.0.0.1:32832",
  NEWSLETTER_ENABLED: "false", HOME_NANNY_ENABLED: "false", ALLY_TRAINING_EMAILS_ENABLED: "false",
  STRIPE_BILLING_MODE: "DISABLED", STRIPE_CHECKOUT_ENABLED: "false", N8N_ALLY_WEBHOOK_URL: "",
  ADMIN_EMAIL: "admin@demo.invalid", ADMIN_PASSWORD: randomUUID(),
  JWT_ACCESS_SECRET: randomUUID(), JWT_REFRESH_SECRET: randomUUID()
};

describe("Garde-fous de la démo", () => {
  const settings = { ...demoSettings, DATABASE_URL: "postgresql://localhost/fab_demo" };
  it("accepte la configuration sans envoi", () => {
    expect(() => assertDemoModeIsolation(settings)).not.toThrow();
  });
  it.each([
    { DATABASE_URL: "postgresql://localhost/autre" },
    { NEWSLETTER_ENABLED: "true" }, { HOME_NANNY_ENABLED: "true" }, { ALLY_TRAINING_EMAILS_ENABLED: "true" },
    { EMAIL_DELIVERY_MODE: "live" }, { STRIPE_BILLING_MODE: "TEST" }, { STRIPE_CHECKOUT_ENABLED: "true" },
    { N8N_ALLY_WEBHOOK_URL: "http://example.invalid" }, { DEV_BYPASS_AUTH: "true" }
  ])("refuse une configuration incompatible %j", (invalid) => {
    expect(() => assertDemoModeIsolation({ ...settings, ...invalid })).toThrow();
  });
});

// Base temporaire locale, déjà migrée et peuplée avec prisma/seed-demo.ts.
const demoUrl = process.env.DEMO_E2E_DATABASE_URL;
const demoSuite = demoUrl ? describe : describe.skip;
demoSuite("Démo familles sur PostgreSQL isolé", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const visitors: string[] = [];
  beforeAll(async () => {
    const target = new URL(demoUrl!);
    if (target.hostname !== "127.0.0.1" || target.pathname !== "/fab_demo" || target.port === "5432" || !target.port) {
      throw new Error("Utiliser un conteneur de test dédié sur un port local distinct.");
    }
    Object.assign(process.env, demoSettings, { DATABASE_URL: demoUrl });
    assertDemoModeIsolation(process.env);
    const { AppModule } = await import("../src/app.module");
    const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = fixture.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  }, 30000);

  afterAll(async () => {
    if (visitors.length) await prisma.user.deleteMany({ where: { id: { in: visitors } } });
    await app?.close();
  });

  it("isole les visiteurs, interdit les paiements et supprime les anciens messages avec leur compte", async () => {
    const server = request(app.getHttpServer());
    const enter = async () => {
      const { body } = await server.post("/api/v1/auth/demo-family").expect(201);
      visitors.push(body.user.id);
      return "Bearer " + body.accessToken;
    };
    const a = await enter();
    const b = await enter();
    expect(visitors[0]).not.toEqual(visitors[1]);
    const threads = await server.get("/api/v1/messaging/conversations").set("Authorization", a).expect(200);
    const id = threads.body[0].id;
    const path = "/api/v1/messaging/conversations/" + id;
    await server.get(path).set("Authorization", b).expect(404);
    await server.post(path + "/messages").set("Authorization", b).send({ content: "Essai fictif" }).expect(404);
    await server.post(path + "/messages").set("Authorization", a).send({ content: "   " }).expect(400);
    await server.post(path + "/messages").set("Authorization", a).send({ content: "Réponse fictive" }).expect(201);
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(2);
    await server.post("/api/v1/billing/family/checkout-session").set("Authorization", a).expect(403);
    await server.get("/api/v1/newsletter/form?source=site").expect(503);
    const empty = await server.get("/api/v1/search/resources?postalCode=Z9Z").set("Authorization", a).expect(200);
    expect(empty.body).toMatchObject({ totalFound: 0, homeNanny: null });
    await prisma.user.update({ where: { id: visitors[0] }, data: { createdAt: new Date(Date.now() - 25 * 3600000) } });
    const auth = app.get(AuthService);
    auth.onModuleDestroy();
    auth.onModuleInit();
    for (let i = 0; i < 50 && await prisma.user.findUnique({ where: { id: visitors[0] } }); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    expect(await prisma.user.findUnique({ where: { id: visitors[0] } })).toBeNull();
    expect(await prisma.conversation.findUnique({ where: { id } })).toBeNull();
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(0);
    await server.get("/api/v1/messaging/conversations").set("Authorization", b).expect(200);
  }, 20000);
});
