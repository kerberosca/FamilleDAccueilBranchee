import { INestApplication } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { execFileSync } from "node:child_process";
import request from "supertest";
import { setupApp } from "../src/app.setup";
import { NewsletterModule } from "../src/modules/newsletter/newsletter.module";
import { CONSENT_TEXT } from "../src/modules/newsletter/newsletter.service";
import { PrismaService } from "../src/prisma/prisma.service";

describe("Formulaires et preuves d’inscription FAB", () => {
  let app: INestApplication;
  let now: number;
  let fetchMock: jest.SpyInstance;
  let config: ConfigService;
  let db: PrismaService;
  const agent = "FAB-newsletter-e2e";
  const email = "test-newsletter@example.org";

  beforeAll(async () => {
    const url = new URL(process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/famille_accueil");
    if (!["localhost", "127.0.0.1", "postgres", "[::1]"].includes(url.hostname)) throw new Error("Base d’essai locale requise.");
    url.searchParams.set("schema", "newsletter_migration_tests");
    execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe"
    });
    db = new PrismaService({ datasources: { db: { url: url.toString() } } });
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({
        CORS_ORIGINS: "http://localhost:3002", NEWSLETTER_ENABLED: "true",
        NEWSLETTER_FORM_SECRET: "test-only-secret-with-at-least-32-characters", NEWSLETTER_TRUST_PROXY: "false"
      })] }), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]), NewsletterModule]
    }).overrideProvider(PrismaService).useValue(db).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
    config = app.get(ConfigService);
  }, 30000);

  beforeEach(async () => {
    now = Date.now();
    jest.spyOn(Date, "now").mockImplementation(() => now);
    fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Pas de requête externe"));
    config.set("NEWSLETTER_ENABLED", "true");
    config.set("NEWSLETTER_TRUST_PROXY", "false");
    await db.newsletterSubscriber.deleteMany({ where: { email } });
    await db.newsletterConsent.deleteMany({ where: { email } });
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await app?.close(); await db?.$disconnect(); });

  async function token(source = "site") {
    const response = await request(app.getHttpServer()).get(`/api/v1/newsletter/form?source=${source}`).set("User-Agent", agent).expect(200);
    expect(response.headers["cache-control"]).toBe("no-store"); expect(response.body.consentText).toBe(CONSENT_TEXT);
    now += 2000; return response.body.formToken as string;
  }
  function submit(formToken: string, extra: Record<string, unknown> = {}) {
    return request(app.getHttpServer()).post("/api/v1/newsletter/subscribe").set("User-Agent", agent)
      .send({ firstName: " Marie ", email: " TEST-NEWSLETTER@example.org ", source: "site", consent: true, website: "", formToken, ...extra });
  }

  it("conserve deux provenances, un abonné et une seule échéance de bienvenue", async () => {
    const first = await token();
    await submit(first).expect(200, { subscribed: true });
    const original = await db.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(original.welcomeAt).toBeTruthy();
    await submit(first).expect(200);
    await submit(first, { email: "different@example.org" }).expect(409);
    await submit(await token("congres"), { source: "congres" }).expect(200);
    const contact = await db.newsletterSubscriber.findUniqueOrThrow({ where: { email } });
    expect(contact.sources).toEqual(["site", "congres"]);
    expect(contact.welcomeAt).toEqual(original.welcomeAt);
    expect(await db.newsletterConsent.count({ where: { email, status: "REGISTERED" } })).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ne réactive pas un retrait même en cas de nouvelle inscription", async () => {
    await db.newsletterSubscriber.create({ data: { email, firstName: "Marie", sources: ["site"], groups: [], active: false } });
    await submit(await token()).expect(400);
    expect(await db.newsletterConsent.count({where:{email}})).toBe(0);
  });

  it("résiste aux inscriptions simultanées sur les deux pages", async () => {
    const first = await token(), second = await token("congres");
    await Promise.all([submit(first).expect(200), submit(second, {source:"congres"}).expect(200)]);
    expect((await db.newsletterSubscriber.findUniqueOrThrow({ where: { email } })).sources.sort()).toEqual(["congres", "site"]);
  });

  it("refuse l’inscription si la preuve ne peut pas être conservée", async () => {
    jest.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("indisponible"));
    await submit(await token()).expect(503);
    expect(await db.newsletterSubscriber.count({where:{email}})).toBe(0);
  });

  it("bloque un formulaire altéré, expiré, trop rapide, d’une autre source ou rempli par un robot", async () => {
    const formToken = await token();
    await submit(`${formToken}x`).expect(400); await submit(formToken, { source: "congres" }).expect(400);
    await submit(formToken, { website: "robot.example.org" }).expect(400);
    await request(app.getHttpServer()).post("/api/v1/newsletter/subscribe").set("User-Agent", "different")
      .send({ firstName: "Marie", email, source: "site", consent: true, formToken }).expect(400);
    now -= 2000; await submit(formToken).expect(400); now += 31 * 60_000; await submit(formToken).expect(400);
    expect(fetchMock).not.toHaveBeenCalled(); expect(await db.newsletterConsent.count({where:{email}})).toBe(0);
  });
  it("valide courriel, prénom, source et consentement côté serveur", async () => {
    const formToken = await token();
    await submit(formToken, { email: "invalid" }).expect(400); await submit(formToken, { firstName: "   " }).expect(400);
    await submit(formToken, { consent: false }).expect(400); await submit(formToken, { source: "unknown" }).expect(400);
    await submit(formToken, { groups: "999" }).expect(400); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("reste fermé sans activation et ne divulgue pas la clé au navigateur", async () => {
    config.set("NEWSLETTER_ENABLED", "false");
    const response = await request(app.getHttpServer()).get("/api/v1/newsletter/form?source=site").expect(503);
    expect(JSON.stringify(response.body)).not.toContain("test-only-secret"); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("limite les soumissions excessives sans appeler le fournisseur", async () => {
    config.set("NEWSLETTER_TRUST_PROXY", "true");
    const attempt = () => request(app.getHttpServer()).post("/api/v1/newsletter/subscribe")
      .set("X-Forwarded-For", "192.0.2.200")
      .send({ firstName: "Marie", email, source: "site", consent: true, formToken: "invalid" });
    for (let index = 0; index < 60; index++) await attempt().expect(400);
    await attempt().expect(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
