import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import {
  AllyType,
  BackgroundCheckStatus,
  ResourceDocumentType,
  ResourceOnboardingState,
  ResourcePublishStatus,
  ResourceServiceDeliveryMode,
  ResourceVerificationStatus,
  Role,
  StripeCheckoutSessionStatus,
  StripeEnvironment,
  SubscriptionStatus,
  TrainingEmailStatus,
  TrainingReminderType,
  TrainingStatus,
  UserStatus
} from "@prisma/client";
import * as argon2 from "argon2";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import request from "supertest";
import Stripe from "stripe";
import { setupApp } from "../src/app.setup";
import { AuthService } from "../src/modules/auth/auth.service";
import { StripeService } from "../src/modules/billing/stripe.service";
import { EmailService } from "../src/modules/email/email.service";
import { TrainingService } from "../src/modules/training/training.service";
import { PrismaService } from "../src/prisma/prisma.service";

const E2E_SCHEMA = "e2e_tests";

describe("Smoke e2e", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let familyUserId: string;

  let stripeCustomerCounter = 0;
  let stripeCheckoutCounter = 0;
  const stripeSessions = new Map<string, Stripe.Checkout.Session>();
  const stripeSessionKeys = new Map<string, string>();
  const stripeSessionParams = new Map<string, string>();
  const stripeCustomerKeys = new Map<string, { params: string; customer: { id: string; metadata: Stripe.MetadataParam } }>();
  const familyPromotionCode = "FAB_PRIVATE_TEST";
  const familyPromotionCodeId = "promo_familytest";
  const checkoutSnapshot = (session: Stripe.Checkout.Session): Stripe.Checkout.Session => JSON.parse(JSON.stringify(session));
  const stripePrice = {
    id: "price_family_mock",
    object: "price",
    active: true,
    currency: "cad",
    livemode: false,
    type: "recurring",
    unit_amount: 1900,
    recurring: { interval: "month", interval_count: 1 }
  } as unknown as Stripe.Price;
  const stripeCreateCustomerMock = jest.fn(async (params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions) => {
    const existing = options?.idempotencyKey ? stripeCustomerKeys.get(options.idempotencyKey) : undefined;
    if (existing) {
      expect(JSON.stringify(params)).toBe(existing.params);
      return existing.customer;
    }
    const customer = {
      id: `cus_test_${++stripeCustomerCounter}`,
      metadata: typeof params.metadata === "object" && params.metadata ? params.metadata : {}
    };
    if (options?.idempotencyKey) stripeCustomerKeys.set(options.idempotencyKey, { params: JSON.stringify(params), customer });
    return customer;
  });
  const createStripeSessionFixture = async (params: Stripe.Checkout.SessionCreateParams, options?: Stripe.RequestOptions) => {
    const existingId = options?.idempotencyKey ? stripeSessionKeys.get(options.idempotencyKey) : undefined;
    if (existingId) {
      if (stripeSessionParams.get(options!.idempotencyKey!) !== JSON.stringify(params)) {
        throw new Stripe.errors.StripeIdempotencyError({ message: "Idempotency parameters changed" });
      }
      return checkoutSnapshot(stripeSessions.get(existingId)!);
    }
    const number = ++stripeCheckoutCounter;
    const session = {
      url: `https://stripe.local/checkout/session-${number}`,
      id: `cs_test_${number}`,
      status: "open",
      customer: params.customer,
      metadata: params.metadata ?? {},
      subscription: null,
      expires_at: params.expires_at ?? Math.floor(Date.now() / 1000) + 1800
    } as unknown as Stripe.Checkout.Session;
    stripeSessions.set(session.id, session);
    if (options?.idempotencyKey) {
      stripeSessionKeys.set(options.idempotencyKey, session.id);
      stripeSessionParams.set(options.idempotencyKey, JSON.stringify(params));
    }
    return checkoutSnapshot(session);
  };
  const stripeCreateSessionMock = jest.fn(createStripeSessionFixture);
  const stripeRetrieveSessionMock = jest.fn(async (id: string) => checkoutSnapshot(stripeSessions.get(id) ?? ({
    id,
    status: "open",
    url: `https://stripe.local/checkout/${id}`,
    metadata: {}
  } as Stripe.Checkout.Session)));
  const expireStripeSessionFixture = async (id: string) => {
    const session = stripeSessions.get(id);
    if (session?.status === "complete") {
      throw new Stripe.errors.StripeInvalidRequestError({ message: "Session already complete" });
    }
    if (session) session.status = "expired";
    return checkoutSnapshot(session ?? ({ id, status: "expired" } as Stripe.Checkout.Session));
  };
  const stripeExpireSessionMock = jest.fn(expireStripeSessionFixture);
  const stripeSubscriptionRetrieveMock = jest.fn(async (id: string) => stripeSubscriptionFixture(id));
  const stripeSubscriptionCancelMock = jest.fn(async (id: string) =>
    stripeSubscriptionFixture(id, { status: "canceled", canceledAt: Math.floor(Date.now() / 1000) })
  );
  const stripePortalMock = jest.fn(async () => ({ url: "https://stripe.local/portal/session-test" }));
  const stripeWebhookClient = new Stripe("sk_test_mock", {
    apiVersion: "2026-03-25.dahlia" as Stripe.LatestApiVersion
  });
  const emailSendMock = jest.fn(async () => ({ ok: true }));

  const sendSignedStripeEvent = async (
    id: string,
    type: string,
    object: Record<string, unknown>,
    created?: number
  ) => {
    const payload = stripeEventPayload(id, type, object, created);
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_e2e_stripe" });
    return request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(payload)
      .expect(200, { received: true });
  };

  const checkoutFamily = async (label: string) => {
    const family = await prisma.user.create({
      data: {
        email: `stripe.${label}@local.test`,
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: `Famille Stripe ${label}`,
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      },
      include: { familyProfile: true }
    });
    const { accessToken } = await app.get(AuthService).issueTokensForUser(family.id);
    const checkout = (body?: Record<string, unknown>) => {
      const call = request(app.getHttpServer())
        .post("/api/v1/billing/family/checkout-session")
        .set("Authorization", `Bearer ${accessToken}`);
      return body === undefined ? call : call.send(body);
    };
    return { family, accessToken, checkout };
  };

  const openRemoteSessions = (stripeCustomerId: string) =>
    [...stripeSessions.values()].filter((session) => session.customer === stripeCustomerId && session.status === "open");

  beforeAll(async () => {
    configureTestEnv();
    execSync("npx prisma db push --skip-generate", { stdio: "inherit", env: process.env });
    const { AppModule } = await import("../src/app.module");

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule]
    })
      .overrideProvider(StripeService)
      .useValue({
        mode: "TEST",
        checkoutEnabled: true,
        taxMode: "AUTOMATIC",
        priceId: "price_family_mock",
        webhookSecret: "whsec_e2e_stripe",
        familyPromotionCode,
        familyPromotionCodeId,
        client: {
          prices: { retrieve: jest.fn(async () => stripePrice) },
          customers: { create: stripeCreateCustomerMock },
          checkout: {
            sessions: {
              create: stripeCreateSessionMock,
              retrieve: stripeRetrieveSessionMock,
              expire: stripeExpireSessionMock
            }
          },
          billingPortal: { sessions: { create: stripePortalMock } },
          subscriptions: {
            retrieve: stripeSubscriptionRetrieveMock,
            cancel: stripeSubscriptionCancelMock
          },
          webhooks: {
            constructEvent: stripeWebhookClient.webhooks.constructEvent.bind(stripeWebhookClient.webhooks)
          }
        }
      })
      .overrideProvider(EmailService)
      .useValue({
        send: emailSendMock
      })
      .compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    setupApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    await cleanDatabase(prisma);
    const ids = await seedDevUsers(prisma);
    familyUserId = ids.familyUserId;
  }, 30_000);

  afterAll(async () => {
    if (prisma) {
      await cleanDatabase(prisma);
    }
    if (app) {
      await app.close();
    }
  });

  it("GET /api/v1/health retourne ok", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/health").expect(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("traite une requête JSON compressée valide et survit à des octets ajoutés après gzip", async () => {
    const body = gzipSync(Buffer.from(JSON.stringify({ email: "absent@example.invalid", password: "secret123" })));
    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      .serialize((value) => value)
      .send(body)
      .expect(401);

    const malformed = Buffer.concat([body, Buffer.from([0xff])]);
    const response = await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      .serialize((value) => value)
      .send(malformed);
    expect(response.status).toBe(400);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await request(app.getHttpServer()).get("/api/v1/health").expect(200);
  });

  it("POST /api/v1/dev/login-as puis GET /api/v1/users/me", async () => {
    const token = await loginAs("ADMIN");
    const me = await request(app.getHttpServer())
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(me.body.role).toBe("ADMIN");
    expect(me.body.passwordHash).toBeUndefined();
  });

  it("GET /api/v1/system-status est reserve aux admins", async () => {
    const adminToken = await loginAs("ADMIN");
    const familyToken = await loginAs("FAMILLE");

    const anonymous = await request(app.getHttpServer()).get("/api/v1/system-status").expect(401);
    expect(anonymous.body.message).toBe("Votre session est invalide ou a expiré.");

    const forbidden = await request(app.getHttpServer())
      .get("/api/v1/system-status")
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(403);
    expect(forbidden.body.message).toBe("Vous n'avez pas les droits requis pour effectuer cette action.");

    const res = await request(app.getHttpServer())
      .get("/api/v1/system-status")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);

    expect(res.body.generatedAt).toBeDefined();
    expect(res.body.host.uptimeSeconds).toEqual(expect.any(Number));
    expect(res.body.cpu.cores).toBeGreaterThan(0);
    expect(res.body.memory.totalBytes).toBeGreaterThan(0);
    expect(res.body.scope).toBe("os-visible-from-api-container");
  });

  it("GET /api/v1/search/resources retourne preview sans contact en public", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=H2X1Y4").expect(200);

    expect(typeof res.body.totalFound).toBe("number");
    expect(Array.isArray(res.body.results)).toBe(true);
    expect(res.body.results.length).toBeGreaterThan(0);
    expect(res.body.results[0].contactEmail).toBeUndefined();
    expect(res.body.results[0].contactPhone).toBeUndefined();
  });

  it("GET /api/v1/search/resources filtre les etiquettes sans tenir compte de la casse", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4&tags=tutorat")
      .expect(200);

    expect(res.body.totalFound).toBeGreaterThan(0);
    expect(res.body.results[0].displayName).toBe("Ressource Locale");
  });

  it("refuse une configuration Stripe incohérente et reste fermé sans clé en mode DISABLED", () => {
    const disabled = new StripeService(
      new ConfigService({
        STRIPE_BILLING_MODE: "DISABLED",
        STRIPE_CHECKOUT_ENABLED: "false"
      })
    );
    expect(disabled.mode).toBe("DISABLED");
    expect(() => disabled.client).toThrow("désactivée");

    expect(
      () =>
        new StripeService(
          new ConfigService({
            STRIPE_BILLING_MODE: "LIVE",
            STRIPE_CHECKOUT_ENABLED: "true",
            STRIPE_SECRET_KEY: "sk_test_mauvais_environnement",
            STRIPE_FAMILY_SUBSCRIPTION_PRICE_ID: "price_live",
            STRIPE_WEBHOOK_SECRET: "whsec_live"
          })
        )
    ).toThrow("ne correspond pas au mode LIVE");
  });

  it.each(["TEST", "LIVE"])("valide la paire promotion familiale sans lire les autres promotions Stripe en mode %s", (mode) => {
    const baseConfig = {
      STRIPE_BILLING_MODE: mode,
      STRIPE_SECRET_KEY: `sk_${mode.toLowerCase()}_mock`,
      STRIPE_FAMILY_SUBSCRIPTION_PRICE_ID: "price_mock",
      STRIPE_WEBHOOK_SECRET: "whsec_mock"
    };
    const withoutPromotion = new StripeService(new ConfigService(baseConfig));
    expect(withoutPromotion.familyPromotionCode).toBe("");
    expect(withoutPromotion.familyPromotionCodeId).toBe("");
    for (const promotion of [
      { STRIPE_FAMILY_PROMOTION_CODE: "TEST_FAMILY" },
      { STRIPE_FAMILY_PROMOTION_CODE_ID: "promo_testfamily" },
      { STRIPE_FAMILY_PROMOTION_CODE: "TEST_FAMILY", STRIPE_FAMILY_PROMOTION_CODE_ID: "coupon_other" }
    ]) {
      expect(() => new StripeService(new ConfigService({ ...baseConfig, ...promotion }))).toThrow();
    }
    const configured = new StripeService(new ConfigService({
      ...baseConfig,
      STRIPE_FAMILY_PROMOTION_CODE: " test_family ",
      STRIPE_FAMILY_PROMOTION_CODE_ID: " promo_testfamily "
    }));
    expect(configured.familyPromotionCode).toBe("TEST_FAMILY");
    expect(configured.familyPromotionCodeId).toBe("promo_testfamily");
  });

  it("recherche le tutorat a distance partout au Quebec et conserve la recherche locale en personne", async () => {
    const tag = "scenario-prestation-e2e";
    await prisma.resourceProfile.createMany({
      data: [
        {
          userId: (
            await prisma.user.create({
              data: {
                email: "tutorat.remote@local.test",
                passwordHash: "hash",
                role: Role.RESOURCE,
                status: UserStatus.ACTIVE,
                emailVerifiedAt: new Date()
              }
            })
          ).id,
          allyType: AllyType.AUTRES,
          displayName: "Tutorat distance e2e",
          postalCode: "G1V2M2",
          city: "Quebec",
          region: "QC",
          skillsTags: [tag],
          serviceDeliveryMode: ResourceServiceDeliveryMode.REMOTE,
          verificationStatus: ResourceVerificationStatus.VERIFIED,
          publishStatus: ResourcePublishStatus.PUBLISHED,
          onboardingState: ResourceOnboardingState.PUBLISHED
        },
        {
          userId: (
            await prisma.user.create({
              data: {
                email: "tutorat.hybride@local.test",
                passwordHash: "hash",
                role: Role.RESOURCE,
                status: UserStatus.ACTIVE,
                emailVerifiedAt: new Date()
              }
            })
          ).id,
          allyType: AllyType.AUTRES,
          displayName: "Tutorat hybride e2e",
          postalCode: "H2X1Y4",
          city: "Montreal",
          region: "QC",
          skillsTags: [tag],
          serviceDeliveryMode: ResourceServiceDeliveryMode.BOTH,
          verificationStatus: ResourceVerificationStatus.VERIFIED,
          publishStatus: ResourcePublishStatus.PUBLISHED,
          onboardingState: ResourceOnboardingState.PUBLISHED
        },
        {
          userId: (
            await prisma.user.create({
              data: {
                email: "tutorat.presentiel@local.test",
                passwordHash: "hash",
                role: Role.RESOURCE,
                status: UserStatus.ACTIVE,
                emailVerifiedAt: new Date()
              }
            })
          ).id,
          allyType: AllyType.AUTRES,
          displayName: "Tutorat presentiel e2e",
          postalCode: "H2X2Y5",
          city: "Montreal",
          region: "QC",
          skillsTags: [tag],
          serviceDeliveryMode: ResourceServiceDeliveryMode.IN_PERSON,
          verificationStatus: ResourceVerificationStatus.VERIFIED,
          publishStatus: ResourcePublishStatus.PUBLISHED,
          onboardingState: ResourceOnboardingState.PUBLISHED
        }
      ]
    });

    const adminToken = await loginAs("ADMIN");
    const remote = await request(app.getHttpServer())
      .get(`/api/v1/search/resources?postalCode=H2X1Y4&tags=${tag}&deliveryMode=REMOTE`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(remote.body.results.map((item: { displayName: string }) => item.displayName).sort()).toEqual([
      "Tutorat distance e2e",
      "Tutorat hybride e2e"
    ]);

    const inPerson = await request(app.getHttpServer())
      .get(`/api/v1/search/resources?postalCode=H2X1Y4&tags=${tag}&deliveryMode=IN_PERSON`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(inPerson.body.results.map((item: { displayName: string }) => item.displayName).sort()).toEqual([
      "Tutorat hybride e2e",
      "Tutorat presentiel e2e"
    ]);

    await request(app.getHttpServer())
      .get(`/api/v1/search/resources?postalCode=H2X1Y4&tags=${tag}&deliveryMode=BOTH`)
      .expect(400);

    await prisma.user.deleteMany({
      where: {
        email: {
          in: ["tutorat.remote@local.test", "tutorat.hybride@local.test", "tutorat.presentiel@local.test"]
        }
      }
    });
  });

  it("GET /api/v1/profiles/resource/:id expose le detail public sans contact", async () => {
    const search = await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=H2X1Y4").expect(200);
    const resourceId = search.body.results[0].id;

    const res = await request(app.getHttpServer()).get(`/api/v1/profiles/resource/${resourceId}`).expect(200);

    expect(res.body.displayName).toBe("Ressource Locale");
    expect(res.body.contactEmail).toBeUndefined();
    expect(res.body.contactPhone).toBeUndefined();
    expect(res.body.canContact).toBe(false);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers.vary).toContain("Authorization");
  });

  it("refuse une recherche locale sans préfixe valide et accepte une séparation usuelle", async () => {
    await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=%20").expect(400);
    await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=H").expect(400);
    const valid = await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=h2x%201y4").expect(200);
    expect(valid.body.totalFound).toBeGreaterThan(0);
  });

  /** R2 / charge visiteur : pas de 401 sur la recherche publique (pas de refresh côté client dans ce scénario). */
  it("GET /api/v1/search/resources sans jeton supporte plusieurs appels consécutifs (200)", async () => {
    const server = app.getHttpServer();
    for (let i = 0; i < 15; i += 1) {
      await request(server).get("/api/v1/search/resources?postalCode=H2X1Y4").expect(200);
    }
  });

  /**
   * R4 : enchaîner des POST /auth/refresh légitimes reste sous la limite throttle (10 / 60 s sur refresh).
   * Simule un usage type « quelques pages /me » sans déclencher de 429.
   */
  it("POST /api/v1/auth/refresh en chaîne (8x) ne renvoie pas 429", async () => {
    const server = app.getHttpServer();
    const login = await request(server).post("/api/v1/dev/login-as").send({ role: "FAMILLE" }).expect(201);
    let refreshToken = login.body.refreshToken as string;
    expect(refreshToken).toBeDefined();

    for (let i = 0; i < 8; i += 1) {
      const res = await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refreshToken })
        .expect(201);
      expect(res.body.accessToken).toBeDefined();
      const next = refreshTokenFromSetCookie(res);
      expect(next).toBeTruthy();
      refreshToken = next!;
    }
  });

  it("GET /api/v1/search/resources avec famille premium inclut les contacts", async () => {
    const token = await loginAs("FAMILLE");
    const res = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.results[0].contactEmail).toBe("ressource@local.test");
    expect(res.body.results[0].contactPhone).toBe("514-555-0000");
  });

  /** S1 (option B) : administrateur — même niveau d’accès que famille premium (contacts, pagination). */
  it("GET /api/v1/search/resources avec jeton admin : limitedPreview false et contacts inclus", async () => {
    const token = await loginAs("ADMIN");
    const res = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.limitedPreview).toBe(false);
    expect(res.body.pageSize).toBe(10);
    expect(res.body.results.length).toBeGreaterThan(0);
    expect(res.body.results[0].contactEmail).toBe("ressource@local.test");
    expect(res.body.results[0].contactPhone).toBe("514-555-0000");
  });

  it("GET /api/v1/profiles/resource/:id avec jeton admin inclut les contacts", async () => {
    const token = await loginAs("ADMIN");
    const search = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const resourceId = search.body.results[0].id;

    const res = await request(app.getHttpServer())
      .get(`/api/v1/profiles/resource/${resourceId}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.contactEmail).toBe("ressource@local.test");
    expect(res.body.contactPhone).toBe("514-555-0000");
    expect(res.body.canContact).toBe(false);
  });

  it("GET /api/v1/profiles/resource/:id avec famille premium autorise le contact", async () => {
    const token = await loginAs("FAMILLE");
    const search = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const resourceId = search.body.results[0].id;

    const res = await request(app.getHttpServer())
      .get(`/api/v1/profiles/resource/${resourceId}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.contactEmail).toBe("ressource@local.test");
    expect(res.body.contactPhone).toBe("514-555-0000");
    expect(res.body.canContact).toBe(true);
  });

  /** S3 : allié (ressource) — pas d’accès plein à la recherche. */
  it("GET /api/v1/search/resources avec jeton ressource : preview sans contacts", async () => {
    const token = await loginAs("RESSOURCE");
    const res = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.limitedPreview).toBe(true);
    expect(res.body.pageSize).toBe(3);
    expect(res.body.results[0].contactEmail).toBeUndefined();
    expect(res.body.results[0].contactPhone).toBeUndefined();
  });

  /** S3 : famille sans abonnement actif — preview comme le visiteur. */
  it("GET /api/v1/search/resources avec famille sans abonnement : preview sans contacts", async () => {
    const authService = app.get(AuthService);
    const noSubFamily = await prisma.user.create({
      data: {
        email: "e2e_famille_sans_sub@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille sans abo e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        }
      }
    });
    const { accessToken } = await authService.issueTokensForUser(noSubFamily.id);
    const res = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.limitedPreview).toBe(true);
    expect(res.body.pageSize).toBe(3);
    expect(res.body.results[0].contactEmail).toBeUndefined();
  });

  it("GET /api/v1/profiles/resource/:id avec famille sans abonnement interdit le contact", async () => {
    const authService = app.get(AuthService);
    const noSubFamily = await prisma.user.create({
      data: {
        email: "e2e_detail_famille_sans_sub@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille detail sans abo e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        }
      }
    });
    const { accessToken } = await authService.issueTokensForUser(noSubFamily.id);
    const search = await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=H2X1Y4").expect(200);
    const resourceId = search.body.results[0].id;

    const res = await request(app.getHttpServer())
      .get(`/api/v1/profiles/resource/${resourceId}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.contactEmail).toBeUndefined();
    expect(res.body.contactPhone).toBeUndefined();
    expect(res.body.canContact).toBe(false);
  });

  it("PATCH /api/v1/profiles/resource/me refuse un tarif horaire negatif", async () => {
    const token = await loginAs("RESSOURCE");
    const res = await request(app.getHttpServer())
      .patch("/api/v1/profiles/resource/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ hourlyRate: -5 })
      .expect(400);

    expect(res.body.message).toContain("Le tarif horaire doit etre un nombre positif.");
  });

  it("POST /api/v1/auth/register envoie un courriel de bienvenue aux allies", async () => {
    emailSendMock.mockClear();
    const legacyAllyRegistration = validAllyRegistration();

    await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: "nouvel.allie@local.test",
        password: "Bienvenue123!",
        role: Role.RESOURCE,
        displayName: "Nouvel Allie",
        postalCode: "H2X1Y4",
        city: "Montreal",
        region: "QC",
        allyType: AllyType.GARDIENS,
        contactPhone: "514-555-1212",
        allyRegistration: {
          ...legacyAllyRegistration,
          section2: {
            ...legacyAllyRegistration.section2,
            // Compatibilite avec les candidatures sauvegardees avant la fusion
            // des deux questions RCR dans le formulaire.
            rcrLevelC: "yes"
          }
        }
      })
      .expect(201);

    expect(emailSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "nouvel.allie@local.test",
        subject: expect.stringContaining("Bienvenue"),
        html: expect.stringContaining("Bienvenue Nouvel Allie")
      })
    );
    expect(emailSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "notifications@local.test",
        subject: "Nouvel allié à approuver sur FAB",
        html: expect.stringContaining("Un nouvel allié attend une approbation")
      })
    );
    const legacyProfile = await prisma.resourceProfile.findFirstOrThrow({
      where: { user: { email: "nouvel.allie@local.test" } }
    });
    expect(legacyProfile.serviceDeliveryMode).toBe(ResourceServiceDeliveryMode.IN_PERSON);
    expect(
      (legacyProfile.allyRegistration as { version: string; section3: { serviceDeliveryMode: string } }).version
    ).toBe("2026-09-allie-v2");
    expect(
      (legacyProfile.allyRegistration as { section3: { serviceDeliveryMode: string } }).section3.serviceDeliveryMode
    ).toBe(ResourceServiceDeliveryMode.IN_PERSON);
  });

  it("assigne automatiquement la formation apres une candidature allie complete", async () => {
    await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: "formation.assignment@local.test",
        password: "Bienvenue123!",
        role: Role.RESOURCE,
        displayName: "Allie Formation Assignee",
        postalCode: "H2X1Y4",
        city: "Montreal",
        region: "QC",
        allyType: AllyType.AUTRES,
        contactPhone: "514-555-1212",
        allyRegistration: validAllyRegistration({
          version: "2026-09-allie-v2",
          serviceDeliveryMode: ResourceServiceDeliveryMode.REMOTE
        })
      })
      .expect(201);

    const enrollment = await prisma.trainingEnrollment.findFirst({
      where: { resourceProfile: { user: { email: "formation.assignment@local.test" } }, courseVersion: "faba-v1" },
      include: { emailLogs: true }
    });

    expect(enrollment).toBeTruthy();
    expect(enrollment?.status).toBe("NOT_STARTED");
    expect(enrollment?.emailLogs.map((log) => log.type).sort()).toEqual(
      ["ASSIGNMENT", "DAY_3", "DAY_7", "DAY_14"].sort()
    );
    const remoteTutor = await prisma.resourceProfile.findFirstOrThrow({
      where: { user: { email: "formation.assignment@local.test" } }
    });
    expect(remoteTutor.serviceDeliveryMode).toBe(ResourceServiceDeliveryMode.REMOTE);
    expect(remoteTutor.skillsTags).toContain("tutorat à distance");
    expect((remoteTutor.allyRegistration as { version: string }).version).toBe("2026-09-allie-v2");
  });

  it("POST /api/v1/auth/register notifie l'equipe quand une famille s'inscrit", async () => {
    emailSendMock.mockClear();

    await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: "nouvelle.famille@local.test",
        password: "Bienvenue123!",
        role: Role.FAMILY,
        displayName: "Famille Nouvelle",
        postalCode: "H2X1Y4",
        city: "Montreal",
        region: "QC",
        bio: "Famille e2e",
        tags: ["repit"]
      })
      .expect(201);

    expect(emailSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "notifications@local.test",
        subject: "Nouvelle famille inscrite sur FAB",
        html: expect.stringContaining("Une nouvelle famille d'accueil s'est inscrite")
      })
    );
  });

  it("PATCH /api/v1/profiles/resource/me envoie un courriel de confirmation", async () => {
    emailSendMock.mockClear();
    const token = await loginAs("RESSOURCE");

    const updated = await request(app.getHttpServer())
      .patch("/api/v1/profiles/resource/me")
      .set("Authorization", `Bearer ${token}`)
      .send({
        displayName: "Ressource Locale",
        allyRegistration: validAllyRegistration({
          hourlyRateSuggested: "36",
          repitNuit: true,
          nightlyRateSuggested: "145",
          dailyRateSuggested: "210"
        })
      })
      .expect(200);

    expect(updated.body.hourlyRate).toBe(36);
    expect(updated.body.availability).toEqual(
      expect.objectContaining({ tarifParNuit: "145", tarifParJour: "210" })
    );
    expect(updated.body.allyRegistration.section3).toEqual(
      expect.objectContaining({ nightlyRateSuggested: "145", dailyRateSuggested: "210" })
    );

    expect(emailSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ressource@local.test",
        subject: expect.stringContaining("profil allié"),
        html: expect.stringContaining("Vos modifications ont été enregistrées")
      })
    );
  });

  it("structure les services et accepte un tarif forfaitaire pour l'entretien ménager", async () => {
    const token = await loginAs("RESSOURCE");

    const directUpdate = await request(app.getHttpServer())
      .patch("/api/v1/profiles/resource/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ skillsTags: ["Service libre"], hourlyRate: 99 })
      .expect(400);
    expect(directUpdate.body.message).toContain("formulaire complet de candidature");

    const updated = await request(app.getHttpServer())
      .patch("/api/v1/profiles/resource/me")
      .set("Authorization", `Bearer ${token}`)
      .send({
        allyType: AllyType.MENAGE,
        contactPhone: "514-555-0000",
        allyRegistration: validAllyRegistration({ hourlyRateSuggested: "125", rateType: "FLAT" })
      })
      .expect(200);

    expect(updated.body.rateType).toBe("FLAT");
    expect(updated.body.hourlyRate).toBe(125);
    expect(updated.body.skillsTags).toContain("entretien régulier");
    expect(updated.body.skillsTags).not.toContain("Service libre");
  });

  it("refuse de publier un profil dont l'adresse de connexion n'est pas confirmée", async () => {
    const adminToken = await loginAs("ADMIN");
    const unverified = await prisma.user.create({
      data: {
        email: "publication.non.verifiee@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        resourceProfile: {
          create: {
            displayName: "Allié non vérifié",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["Tutorat"]
          }
        }
      },
      include: { resourceProfile: true }
    });

    const result = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${unverified.resourceProfile!.id}/moderation`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ publishStatus: ResourcePublishStatus.PUBLISHED })
      .expect(400);
    expect(result.body.message).toContain("adresse de connexion");
  });

  it("permet une approbation exceptionnelle individuelle et consigne les critères manquants", async () => {
    const adminToken = await loginAs("ADMIN");
    const user = await prisma.user.create({
      data: {
        email: "exception-individuelle@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        resourceProfile: {
          create: {
            displayName: "Allié Exception Individuelle",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["repit"],
            verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
            publishStatus: ResourcePublishStatus.HIDDEN,
            onboardingState: ResourceOnboardingState.PENDING_VERIFICATION,
            allyRegistration: { section2: { rcrValid: "yes" } },
            trainingEnrollments: { create: { courseVersion: "faba-v1" } }
          }
        }
      },
      include: { resourceProfile: true }
    });
    const resourceId = user.resourceProfile!.id;
    const approval = {
      verificationStatus: ResourceVerificationStatus.VERIFIED,
      publishStatus: ResourcePublishStatus.PUBLISHED,
      onboardingState: ResourceOnboardingState.PUBLISHED
    };

    await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/moderation`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send(approval)
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/moderation`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ ...approval, overrideRequirements: true })
      .expect(200);

    const audit = await prisma.adminAuditLog.findFirstOrThrow({
      where: { action: "RESOURCE_MODERATED", targetId: resourceId },
      orderBy: { createdAt: "desc" }
    });
    expect(audit.payload).toMatchObject({
      overrideRequirements: true,
      requirementsException: {
        missingDocuments: [ResourceDocumentType.BACKGROUND_CHECK, ResourceDocumentType.RCR_PROOF],
        trainingStatus: TrainingStatus.NOT_STARTED
      }
    });

    await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/moderation`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ ...approval, backgroundCheckStatus: BackgroundCheckStatus.RECEIVED })
      .expect(200);

    const pending = await request(app.getHttpServer())
      .get("/api/v1/profiles/resources/admin?query=Exception Individuelle")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(pending.body.items[0]).toMatchObject({
      publishStatus: ResourcePublishStatus.PUBLISHED,
      trainingStatus: TrainingStatus.NOT_STARTED,
      documentRequirements: { complete: false },
      user: { emailVerified: true }
    });

    await prisma.resourceDocument.createMany({
      data: [ResourceDocumentType.BACKGROUND_CHECK, ResourceDocumentType.RCR_PROOF].map((type) => ({
        resourceProfileId: resourceId,
        type,
        originalName: `${type}.pdf`,
        storedName: `${type}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 10
      }))
    });
    await prisma.trainingEnrollment.update({
      where: { resourceProfileId_courseVersion: { resourceProfileId: resourceId, courseVersion: "faba-v1" } },
      data: { status: TrainingStatus.PASSED }
    });
    const complete = await request(app.getHttpServer())
      .get("/api/v1/profiles/resources/admin?query=Exception Individuelle")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(complete.body.items[0]).toMatchObject({
      trainingStatus: TrainingStatus.PASSED,
      documentRequirements: { complete: true, missing: [] }
    });
  });

  it("publie une sélection mixte par exception sans outrepasser le courriel ni les profils de test", async () => {
    const adminToken = await loginAs("ADMIN");
    const createAlly = async (suffix: string, options: { complete: boolean; emailVerified?: boolean; isInternalTest?: boolean }) => {
      const user = await prisma.user.create({
        data: {
          email: `exception-${suffix}@local.test`,
          passwordHash: "hash",
          role: Role.RESOURCE,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: options.emailVerified === false ? null : new Date(),
          resourceProfile: {
            create: {
              displayName: `Allié Exception ${suffix}`,
              postalCode: "H2X1Y4",
              city: "Montreal",
              region: "QC",
              skillsTags: ["repit"],
              isInternalTest: options.isInternalTest ?? false,
              verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
              publishStatus: ResourcePublishStatus.HIDDEN,
              onboardingState: ResourceOnboardingState.PENDING_VERIFICATION,
              ...(options.complete && {
                documents: { create: { type: ResourceDocumentType.BACKGROUND_CHECK, originalName: "check.pdf", storedName: "check.pdf", mimeType: "application/pdf", sizeBytes: 10 } }
              }),
              trainingEnrollments: { create: { courseVersion: "faba-v1", status: options.complete ? TrainingStatus.PASSED : TrainingStatus.NOT_STARTED } }
            }
          }
        },
        include: { resourceProfile: true }
      });
      return user.resourceProfile!.id;
    };
    const completeId = await createAlly("complete", { complete: true });
    const incompleteId = await createAlly("incomplete", { complete: false });
    const unverifiedId = await createAlly("unverified", { complete: false, emailVerified: false });
    const testId = await createAlly("test", { complete: false, isInternalTest: true });
    const approval = {
      verificationStatus: ResourceVerificationStatus.VERIFIED,
      publishStatus: ResourcePublishStatus.PUBLISHED,
      onboardingState: ResourceOnboardingState.PUBLISHED
    };
    const bulk = (resourceIds: string[], overrideRequirements?: boolean) => request(app.getHttpServer())
      .patch("/api/v1/profiles/resources/moderation/bulk")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ resourceIds, ...approval, ...(overrideRequirements && { overrideRequirements }) });

    await bulk([completeId, incompleteId]).expect(400);
    await bulk([completeId, unverifiedId], true).expect(400);
    await bulk([completeId, testId], true).expect(400);
    expect((await prisma.resourceProfile.findUniqueOrThrow({ where: { id: completeId } })).publishStatus).toBe(ResourcePublishStatus.HIDDEN);

    await bulk([completeId, incompleteId], true).expect(200, { updatedCount: 2 });
    const audit = await prisma.adminAuditLog.findFirstOrThrow({
      where: { action: "RESOURCE_BULK_MODERATED" },
      orderBy: { createdAt: "desc" }
    });
    expect(audit.payload).toMatchObject({
      overrideRequirements: true,
      requirementsExceptions: [{
        resourceId: incompleteId,
        missingDocuments: [ResourceDocumentType.BACKGROUND_CHECK],
        trainingStatus: TrainingStatus.NOT_STARTED
      }]
    });
    expect((await prisma.resourceProfile.findUniqueOrThrow({ where: { id: completeId } })).publishStatus).toBe(ResourcePublishStatus.PUBLISHED);
    expect((await prisma.resourceProfile.findUniqueOrThrow({ where: { id: incompleteId } })).publishStatus).toBe(ResourcePublishStatus.PUBLISHED);
  });

  it("PATCH /api/v1/profiles/resource/:id/moderation envoie un courriel a l'allie", async () => {
    emailSendMock.mockClear();
    const token = await loginAs("ADMIN");
    const resource = await prisma.resourceProfile.findFirstOrThrow({
      where: { displayName: "Ressource Locale" }
    });
    await prisma.resourceDocument.createMany({
      data: [
        {
          resourceProfileId: resource.id,
          type: ResourceDocumentType.BACKGROUND_CHECK,
          originalName: "antecedents-test.pdf",
          storedName: "antecedents-test.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000
        },
        {
          resourceProfileId: resource.id,
          type: ResourceDocumentType.RCR_PROOF,
          originalName: "rcr-test.pdf",
          storedName: "rcr-test.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000
        }
      ]
    });

    await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resource.id}/moderation`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        verificationStatus: ResourceVerificationStatus.VERIFIED,
        publishStatus: ResourcePublishStatus.PUBLISHED,
        onboardingState: ResourceOnboardingState.PUBLISHED
      })
      .expect(200);

    expect(emailSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ressource@local.test",
        subject: "Votre profil allié FAB est approuvé",
        html: expect.stringContaining("Votre profil allié est approuvé")
      })
    );
    const moderationEmail = (emailSendMock.mock.calls as unknown as Array<[{ html?: string }]>)[0]?.[0];
    expect(moderationEmail.html).toContain("Vérifié");
    expect(moderationEmail.html).toContain("Publié");
    expect(moderationEmail.html).not.toContain("VERIFIED");
    expect(moderationEmail.html).not.toContain("PUBLISHED");
  });

  it("GET /api/v1/search/resources avec abonnement actif expire : preview sans contacts", async () => {
    const authService = app.get(AuthService);
    const expiredFamily = await prisma.user.create({
      data: {
        email: "e2e_famille_sub_expiree@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille sub expiree e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        },
        subscriptions: {
          create: {
            status: SubscriptionStatus.ACTIVE,
            stripeCustomerId: "cus_expired_family",
            stripeSubscriptionId: "sub_expired_family",
            currentPeriodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000)
          }
        }
      }
    });
    const { accessToken } = await authService.issueTokensForUser(expiredFamily.id);
    const res = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.limitedPreview).toBe(true);
    expect(res.body.results[0].contactEmail).toBeUndefined();
    expect(res.body.results[0].contactPhone).toBeUndefined();
  });

  it("expose l'offre mensuelle CAD sans identifiants Stripe", async () => {
    const readiness = await request(app.getHttpServer()).get("/api/v1/billing/family/readiness").expect(200);
    expect(readiness.body).toEqual({ state: "PREPARATORY" });

    const familyToken = await loginAs("FAMILLE");
    const offer = await request(app.getHttpServer())
      .get("/api/v1/billing/family/offer")
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(200);

    expect(offer.body).toMatchObject({
      available: true,
      amount: 1900,
      currency: "CAD",
      interval: "month",
      taxes: "AUTOMATIC",
      publicState: "PREPARATORY"
    });
    expect(JSON.stringify(offer.body)).not.toContain("price_family_mock");
    expect(offer.body.promotionCodeAvailable).toBe(true);
    expect(JSON.stringify(offer.body)).not.toContain(familyPromotionCode);
    expect(JSON.stringify(offer.body)).not.toContain(familyPromotionCodeId);

    const resourceToken = await loginAs("RESSOURCE");
    await request(app.getHttpServer())
      .get("/api/v1/billing/family/offer")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(403);
  });

  it("réserve le Checkout TEST aux familles internes et réutilise un double clic", async () => {
    const authService = app.get(AuthService);
    const family = await prisma.user.create({
      data: {
        email: "stripe.checkout@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille Checkout Stripe",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      }
    });
    const { accessToken } = await authService.issueTokensForUser(family.id);
    stripeCreateSessionMock.mockClear();

    const first = await request(app.getHttpServer())
      .post("/api/v1/billing/family/checkout-session")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(201);
    const second = await request(app.getHttpServer())
      .post("/api/v1/billing/family/checkout-session")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(201);

    expect(first.body.checkoutUrl).toContain("https://stripe.local/checkout/");
    expect(first.body.sessionId).toBeUndefined();
    expect(second.body.checkoutUrl).toContain("https://stripe.local/checkout/");
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(1);
    await expect(prisma.stripeCheckoutSession.count({ where: { environment: StripeEnvironment.TEST } })).resolves.toBe(1);
    const pendingCheckout = await prisma.stripeCheckoutSession.findFirstOrThrow({
      where: { environment: StripeEnvironment.TEST }
    });
    await sendSignedStripeEvent("evt_checkout_expired", "checkout.session.expired", {
      id: pendingCheckout.stripeCheckoutSessionId,
      object: "checkout.session",
      livemode: false
    });
    await expect(prisma.stripeCheckoutSession.findUnique({ where: { id: pendingCheckout.id } })).resolves.toMatchObject({
      status: "EXPIRED",
      activeKey: null
    });

    const ordinaryFamily = await prisma.user.create({
      data: {
        email: "stripe.blocked@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille non test",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: []
          }
        }
      }
    });
    const ordinaryToken = await authService.issueTokensForUser(ordinaryFamily.id);
    const ordinaryOffer = await request(app.getHttpServer())
      .get("/api/v1/billing/family/offer")
      .set("Authorization", `Bearer ${ordinaryToken.accessToken}`)
      .expect(200);
    expect(ordinaryOffer.body).toMatchObject({ available: false, publicState: "PREPARATORY" });
    expect(ordinaryOffer.body.reason).toContain("pas encore ouvert au public");
    expect(ordinaryOffer.body.reason).not.toContain("test");

    await request(app.getHttpServer())
      .post("/api/v1/billing/family/checkout-session")
      .set("Authorization", `Bearer ${ordinaryToken.accessToken}`)
      .expect(403);

    const unverifiedFamily = await prisma.user.create({
      data: {
        email: "stripe.unverified@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille non confirmée",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      }
    });
    const unverifiedToken = await authService.issueTokensForUser(unverifiedFamily.id);
    await request(app.getHttpServer())
      .post("/api/v1/billing/family/checkout-session")
      .set("Authorization", `Bearer ${unverifiedToken.accessToken}`)
      .expect(403);

    const resourceToken = await loginAs("RESSOURCE");
    const resourceCheckout = await request(app.getHttpServer())
      .post("/api/v1/billing/resource/checkout-session")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(410);
    expect(resourceCheckout.body.message).toContain("gratuite");
  });

  it.each(["AUTOMATIC", "DISABLED"] as const)("prépare le premier Checkout avec taxe %s pour un client créé sans adresse", async (taxMode) => {
    const configuredTax = jest.replaceProperty(app.get(StripeService), "taxMode", taxMode);
    try {
      const { family, checkout } = await checkoutFamily(`tax-${taxMode.toLowerCase()}`);
      const customerCalls = stripeCreateCustomerMock.mock.calls.length;
      const checkoutCalls = stripeCreateSessionMock.mock.calls.length;
      await checkout().expect(201);
      expect(stripeCreateCustomerMock.mock.calls[customerCalls][0]).toMatchObject({ email: family.email });
      expect(stripeCreateCustomerMock.mock.calls[customerCalls][0].address).toBeUndefined();
      const params = stripeCreateSessionMock.mock.calls[checkoutCalls][0];
      expect(params.customer).toEqual(expect.any(String));
      expect(params.billing_address_collection).toBe("required");
      expect(params.automatic_tax).toEqual({ enabled: taxMode === "AUTOMATIC" });
      if (taxMode === "AUTOMATIC") expect(params.customer_update).toEqual({ address: "auto" });
      else expect(params.customer_update).toBeUndefined();
    } finally {
      configuredTax.restore();
    }
  });

  it("refuse les codes inconnus et les champs Checkout non autorisés avant tout appel de création Stripe", async () => {
    const { checkout } = await checkoutFamily("promotion-invalid");
    const customerCalls = stripeCreateCustomerMock.mock.calls.length;
    const checkoutCalls = stripeCreateSessionMock.mock.calls.length;
    for (const body of [
      { promotionCode: "ANOTHER_FORMEDUC_CODE" },
      { promotionCode: "promo_otheraccount" },
      { promotionCode: 123 },
      { promotionCode: null },
      { promotionCode: "a".repeat(65) },
      { promotionCode: familyPromotionCode, priceId: "price_other" },
      { promotionCode: familyPromotionCode, discount: "promo_otheraccount" },
      { amount: 1 }
    ]) {
      await checkout(body).expect(400);
    }
    expect(stripeCreateCustomerMock).toHaveBeenCalledTimes(customerCalls);
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(checkoutCalls);
  });

  it("applique exclusivement la promotion configurée après normalisation et remplace une séance au changement de choix", async () => {
    const { family, checkout } = await checkoutFamily("promotion-switch");
    const start = stripeCreateSessionMock.mock.calls.length;
    const first = await checkout().expect(201);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const baseSession = openRemoteSessions(customer.stripeCustomerId)[0];
    expect(stripeCreateSessionMock.mock.calls[start][0].discounts).toBeUndefined();
    expect(stripeCreateSessionMock.mock.calls[start][0].allow_promotion_codes).toBeUndefined();
    const reduced = await checkout({ promotionCode: `  ${familyPromotionCode.toLowerCase()}  ` }).expect(201);
    expect(reduced.body.checkoutUrl).not.toBe(first.body.checkoutUrl);
    expect(baseSession.status).toBe("expired");
    const discountedParams = stripeCreateSessionMock.mock.calls[start + 1][0];
    expect(discountedParams.discounts).toEqual([{ promotion_code: familyPromotionCodeId }]);
    expect(discountedParams.metadata).toMatchObject({ familyPromotionCodeId });
    expect(discountedParams.allow_promotion_codes).toBeUndefined();
    const repeated = await checkout({ promotionCode: familyPromotionCode }).expect(201);
    expect(repeated.body).toEqual(reduced.body);
    expect(stripeCreateSessionMock.mock.calls.length).toBe(start + 2);
    const withoutCode = await checkout({ promotionCode: "  " }).expect(201);
    expect(withoutCode.body.checkoutUrl).not.toBe(reduced.body.checkoutUrl);
    expect(stripeCreateSessionMock.mock.calls[start + 2][0].discounts).toBeUndefined();
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
    expect(await prisma.stripeCheckoutSession.count({
      where: { familyStripeCustomerId: customer.id, status: StripeCheckoutSessionStatus.OPEN }
    })).toBe(1);
  });

  it("conserve une seule séance pour deux clics simultanés avec le même code", async () => {
    const { family, checkout } = await checkoutFamily("promotion-concurrent-same");
    const [first, second] = await Promise.all([
      checkout({ promotionCode: familyPromotionCode }).expect(201),
      checkout({ promotionCode: familyPromotionCode.toLowerCase() }).expect(201)
    ]);
    expect(first.body).toEqual(second.body);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
    expect(await prisma.stripeCheckoutSession.count({ where: { familyStripeCustomerId: customer.id } })).toBe(1);
  });

  it("ne laisse jamais deux séances payables lors de choix promotionnels simultanés différents", async () => {
    const { family, checkout } = await checkoutFamily("promotion-concurrent-different");
    const responses = await Promise.all([checkout(), checkout({ promotionCode: familyPromotionCode })]);
    expect(responses.map((response) => ({ status: response.status, message: response.body.message ?? "" })))
      .toEqual(expect.arrayContaining([expect.objectContaining({ status: 201 })]));
    expect(responses.every((response) => [201, 409].includes(response.status))).toBe(true);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
    expect(await prisma.stripeCheckoutSession.count({
      where: { familyStripeCustomerId: customer.id, status: StripeCheckoutSessionStatus.OPEN }
    })).toBe(1);
    expect(await prisma.stripeCheckoutSession.count({ where: { familyStripeCustomerId: customer.id } })).toBeLessThanOrEqual(2);
  });

  it("rejoue la même création après une réponse perdue et ne libère pas son slot après deux minutes", async () => {
    const { family, checkout } = await checkoutFamily("promotion-create-network");
    const calls = stripeCreateSessionMock.mock.calls.length;
    stripeCreateSessionMock.mockImplementationOnce(async (params, options) => {
      await createStripeSessionFixture(params, options);
      throw new Error("Réponse de création perdue");
    });
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const pending = await prisma.stripeCheckoutSession.findFirstOrThrow({ where: { familyStripeCustomerId: customer.id } });
    await prisma.stripeCheckoutSession.update({ where: { id: pending.id }, data: { updatedAt: new Date(Date.now() - 3 * 60_000) } });
    await checkout().expect(409);
    await checkout({ promotionCode: familyPromotionCode }).expect(201);
    expect(stripeCreateSessionMock.mock.calls[calls][1]?.idempotencyKey).toBe(stripeCreateSessionMock.mock.calls[calls + 1][1]?.idempotencyKey);
    expect(stripeCreateSessionMock.mock.calls[calls][0]).toEqual(stripeCreateSessionMock.mock.calls[calls + 1][0]);
    expect(stripeCreateSessionMock.mock.calls[calls][0].customer_update).toEqual({ address: "auto" });
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
    expect(await prisma.stripeCheckoutSession.count({ where: { familyStripeCustomerId: customer.id } })).toBe(1);
  });

  it("ne crée pas une seconde séance si la configuration fiscale change après une création ambiguë", async () => {
    const { family, checkout } = await checkoutFamily("tax-changed-after-network");
    const calls = stripeCreateSessionMock.mock.calls.length;
    stripeCreateSessionMock.mockImplementationOnce(async (params, options) => {
      await createStripeSessionFixture(params, options);
      throw new Error("Réponse de création perdue");
    });
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    const configuredTax = jest.replaceProperty(app.get(StripeService), "taxMode", "DISABLED");
    try {
      await checkout({ promotionCode: familyPromotionCode }).expect(503);
      expect(stripeCreateSessionMock.mock.calls[calls + 1][0].automatic_tax).toEqual({ enabled: false });
      expect(stripeCreateSessionMock.mock.calls[calls + 1][0].customer_update).toBeUndefined();
      expect(stripeCreateSessionMock.mock.calls[calls + 1][1]?.idempotencyKey).toBe(stripeCreateSessionMock.mock.calls[calls][1]?.idempotencyKey);
    } finally {
      configuredTax.restore();
    }
    await checkout({ promotionCode: familyPromotionCode }).expect(201);
    expect(stripeCreateSessionMock.mock.calls[calls + 2][0]).toEqual(stripeCreateSessionMock.mock.calls[calls][0]);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
    expect(await prisma.stripeCheckoutSession.count({ where: { familyStripeCustomerId: customer.id } })).toBe(1);
  });

  it("conserve le slot sans identifiant même après un rejet 4xx de Stripe", async () => {
    const { family, checkout } = await checkoutFamily("promotion-definitive-rejection");
    stripeCreateSessionMock.mockRejectedValueOnce(new Stripe.errors.StripeInvalidRequestError({
      message: "Promotion code is inactive",
      statusCode: 400
    }));
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    await checkout().expect(409);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const sessions = await prisma.stripeCheckoutSession.findMany({ where: { familyStripeCustomerId: customer.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].status).toBe(StripeCheckoutSessionStatus.OPEN);
    expect(sessions[0].activeKey).not.toBeNull();
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(0);
  });

  it("ne libère pas une création ambiguë lorsqu'une nouvelle tentative reçoit un rejet 4xx", async () => {
    const { family, checkout } = await checkoutFamily("promotion-ambiguous-then-rejected");
    const calls = stripeCreateSessionMock.mock.calls.length;
    stripeCreateSessionMock.mockImplementationOnce(async (params, options) => {
      await createStripeSessionFixture(params, options);
      throw new Error("Réponse perdue après création");
    });
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    stripeCreateSessionMock.mockRejectedValueOnce(new Stripe.errors.StripePermissionError({
      message: "Checkout response unavailable",
      statusCode: 403
    }));
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    await checkout().expect(409);
    expect(stripeCreateSessionMock.mock.calls[calls][1]?.idempotencyKey).toBe(stripeCreateSessionMock.mock.calls[calls + 1][1]?.idempotencyKey);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
    expect(await prisma.stripeCheckoutSession.count({ where: { familyStripeCustomerId: customer.id } })).toBe(1);
    await checkout({ promotionCode: familyPromotionCode }).expect(201);
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
  });

  it("garde la séance existante si sa lecture ou son expiration échoue", async () => {
    const { family, checkout } = await checkoutFamily("promotion-replace-network");
    await checkout().expect(201);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const existing = openRemoteSessions(customer.stripeCustomerId)[0];
    const calls = stripeCreateSessionMock.mock.calls.length;
    stripeRetrieveSessionMock.mockRejectedValueOnce(new Error("Lecture indisponible"));
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(calls);
    stripeExpireSessionMock.mockRejectedValueOnce(new Error("Expiration indisponible"));
    await checkout({ promotionCode: familyPromotionCode }).expect(503);
    expect(existing.status).toBe("open");
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(calls);
    const local = await prisma.stripeCheckoutSession.findFirstOrThrow({ where: { familyStripeCustomerId: customer.id } });
    expect(local).toMatchObject({ status: StripeCheckoutSessionStatus.OPEN, stripeCheckoutSessionId: existing.id });
    expect(local.activeKey).not.toBeNull();
    await checkout({ promotionCode: familyPromotionCode }).expect(201);
    expect(existing.status).toBe("expired");
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
  });

  it("confirme une expiration dont la réponse a été perdue avant de remplacer la séance", async () => {
    const { family, checkout } = await checkoutFamily("promotion-expire-response");
    await checkout().expect(201);
    stripeExpireSessionMock.mockImplementationOnce(async (id) => {
      await expireStripeSessionFixture(id);
      throw new Error("Réponse d'expiration perdue");
    });
    await checkout({ promotionCode: familyPromotionCode }).expect(201);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
  });

  it("refuse de remplacer une séance complète même si le webhook d'abonnement tarde", async () => {
    const { family, checkout } = await checkoutFamily("promotion-complete");
    await checkout().expect(201);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const session = openRemoteSessions(customer.stripeCustomerId)[0];
    session.status = "complete";
    const calls = stripeCreateSessionMock.mock.calls.length;
    await checkout({ promotionCode: familyPromotionCode }).expect(409);
    await checkout().expect(409);
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(calls);
    expect(await prisma.stripeCheckoutSession.count({ where: { familyStripeCustomerId: customer.id } })).toBe(1);
  });

  it("synchronise une séance complète avant de libérer son slot et bloque un nouveau Checkout", async () => {
    const { family, checkout } = await checkoutFamily("promotion-complete-subscription");
    await checkout().expect(201);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const session = openRemoteSessions(customer.stripeCustomerId)[0];
    session.status = "complete";
    session.subscription = "sub_checkout_completed_before_webhook";
    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id) => stripeSubscriptionFixture(id, {
      customerId: customer.stripeCustomerId,
      billingReference: customer.billingReference,
      status: "active"
    }));
    const calls = stripeCreateSessionMock.mock.calls.length;
    await checkout({ promotionCode: familyPromotionCode }).expect(409);
    await checkout().expect(409);
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(calls);
    await expect(prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_checkout_completed_before_webhook" } }))
      .resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, userId: family.id });
    await expect(prisma.stripeCheckoutSession.findUnique({ where: { stripeCheckoutSessionId: session.id } }))
      .resolves.toMatchObject({ status: StripeCheckoutSessionStatus.COMPLETED, activeKey: null });
  });

  it("réutilise les anciens slots sans suffixe promotionnel", async () => {
    const { family, checkout } = await checkoutFamily("promotion-legacy-slot");
    await checkout().expect(201);
    const customer = await prisma.familyStripeCustomer.findUniqueOrThrow({
      where: { familyProfileId_environment: { familyProfileId: family.familyProfile!.id, environment: StripeEnvironment.TEST } }
    });
    const local = await prisma.stripeCheckoutSession.findFirstOrThrow({ where: { familyStripeCustomerId: customer.id } });
    await prisma.stripeCheckoutSession.update({ where: { id: local.id }, data: { activeKey: `TEST:${customer.id}` } });
    const calls = stripeCreateSessionMock.mock.calls.length;
    await checkout().expect(201);
    expect(stripeCreateSessionMock).toHaveBeenCalledTimes(calls);
    await checkout({ promotionCode: familyPromotionCode }).expect(201);
    expect(openRemoteSessions(customer.stripeCustomerId)).toHaveLength(1);
  });

  it("exige la signature réelle du corps brut Stripe et ignore un événement en double", async () => {
    const family = await prisma.user.findUniqueOrThrow({
      where: { id: familyUserId },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_signed_webhook",
        billingReference: "billing-signed-webhook"
      }
    });
    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference
      })
    );

    const payload = stripeEventPayload("evt_signed_checkout", "checkout.session.completed", {
      id: "cs_signed_checkout",
      object: "checkout.session",
      customer: customer.stripeCustomerId,
      subscription: "sub_signed_checkout",
      livemode: false
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_e2e_stripe" });

    await request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(payload)
      .expect(200, { received: true });

    const callsAfterFirstDelivery = stripeSubscriptionRetrieveMock.mock.calls.length;
    await request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(payload)
      .expect(200, { received: true });
    expect(stripeSubscriptionRetrieveMock.mock.calls.length).toBe(callsAfterFirstDelivery);
    await expect(prisma.stripeWebhookEvent.count({ where: { id: "evt_signed_checkout" } })).resolves.toBe(1);
    await expect(
      prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_signed_checkout" } })
    ).resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, environment: StripeEnvironment.TEST });

    await request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", "signature-invalide")
      .send(payload)
      .expect(400);
    await request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(payload.replace("sub_signed_checkout", "sub_corps_modifie"))
      .expect(400);

    const livePayload = stripeEventPayload("evt_wrong_mode", "checkout.session.expired", {
      id: "cs_live_wrong_mode",
      object: "checkout.session",
      livemode: true
    }).replace('"livemode":false', '"livemode":true');
    const liveSignature = Stripe.webhooks.generateTestHeaderString({
      payload: livePayload,
      secret: "whsec_e2e_stripe"
    });
    await request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", liveSignature)
      .send(livePayload)
      .expect(400);
  });

  it("refuse un abonnement Stripe lié au mauvais prix", async () => {
    const family = await prisma.user.create({
      data: {
        email: "stripe.wrong-price@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille mauvais prix",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_wrong_price",
        billingReference: "billing-wrong-price"
      }
    });
    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        priceId: "price_not_allowed"
      })
    );
    const payload = stripeEventPayload("evt_wrong_price", "customer.subscription.created", {
      id: "sub_wrong_price",
      object: "subscription",
      livemode: false
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_e2e_stripe" });
    await request(app.getHttpServer())
      .post("/api/v1/billing/stripe/webhook")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(payload)
      .expect(400);

    await expect(prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_wrong_price" } })).resolves.toBeNull();
    await expect(prisma.stripeWebhookEvent.findUnique({ where: { id: "evt_wrong_price" } })).resolves.toMatchObject({
      status: "FAILED"
    });
  });

  it("journalise un remboursement sans modifier automatiquement l'accès", async () => {
    const before = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: "sub_seed_family" }
    });
    await sendSignedStripeEvent("evt_manual_refund", "charge.refunded", {
      id: "ch_manual_refund",
      object: "charge",
      livemode: false
    });
    const after = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: "sub_seed_family" }
    });
    expect(after.status).toBe(before.status);
    await expect(prisma.stripeWebhookEvent.findUnique({ where: { id: "evt_manual_refund" } })).resolves.toMatchObject({
      status: "PROCESSED"
    });
  });

  it("bloque l'accès au renouvellement échoué et le restaure après invoice.paid", async () => {
    const authService = app.get(AuthService);
    const family = await prisma.user.create({
      data: {
        email: "stripe.invoice@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille Facture Stripe",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_invoice_cycle",
        billingReference: "billing-invoice-cycle"
      }
    });
    stripeSubscriptionRetrieveMock
      .mockImplementationOnce(async (id: string) =>
        stripeSubscriptionFixture(id, {
          customerId: customer.stripeCustomerId,
          billingReference: customer.billingReference,
          status: "past_due"
        })
      )
      .mockImplementationOnce(async (id: string) =>
        stripeSubscriptionFixture(id, {
          customerId: customer.stripeCustomerId,
          billingReference: customer.billingReference,
          status: "active"
        })
      );

    await sendSignedStripeEvent("evt_invoice_failed", "invoice.payment_failed", {
      id: "in_failed",
      object: "invoice",
      livemode: false,
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_invoice_cycle" } }
    });
    await expect(
      prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_invoice_cycle" } })
    ).resolves.toMatchObject({ status: SubscriptionStatus.PAST_DUE });
    const familyToken = await authService.issueTokensForUser(family.id);
    const suspendedSubscription = await request(app.getHttpServer())
      .get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(suspendedSubscription.body).toMatchObject({
      status: SubscriptionStatus.PAST_DUE,
      hasPremiumAccess: false
    });
    const blockedSearch = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(blockedSearch.body.limitedPreview).toBe(true);

    await sendSignedStripeEvent("evt_invoice_paid", "invoice.paid", {
      id: "in_paid",
      object: "invoice",
      livemode: false,
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_invoice_cycle" } }
    });
    await expect(
      prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_invoice_cycle" } })
    ).resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, paymentFailedAt: null });
    const restoredSearch = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(restoredSearch.body.limitedPreview).toBe(false);
    const restoredSubscription = await request(app.getHttpServer())
      .get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(restoredSubscription.body).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      hasPremiumAccess: true
    });

    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        status: "active"
      })
    );
    await sendSignedStripeEvent(
      "evt_invoice_failed_delayed",
      "invoice.payment_failed",
      {
        id: "in_failed_delayed",
        object: "invoice",
        livemode: false,
        parent: { type: "subscription_details", subscription_details: { subscription: "sub_invoice_cycle" } }
      },
      Math.floor(Date.now() / 1000) - 60
    );
    await expect(
      prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_invoice_cycle" } })
    ).resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, paymentFailedAt: null });
  });

  it("conserve le statut INCOMPLETE de Stripe après un premier paiement échoué", async () => {
    const { family, accessToken } = await checkoutFamily("invoice-initial-incomplete");
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_initial_incomplete",
        billingReference: "billing-initial-incomplete"
      }
    });
    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id) => stripeSubscriptionFixture(id, {
      customerId: customer.stripeCustomerId,
      billingReference: customer.billingReference,
      status: "incomplete"
    }));
    await sendSignedStripeEvent("evt_initial_payment_failed", "invoice.payment_failed", {
      id: "in_initial_failed",
      object: "invoice",
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_initial_incomplete" } }
    });
    await expect(prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_initial_incomplete" } }))
      .resolves.toMatchObject({ status: SubscriptionStatus.INCOMPLETE, paymentFailedAt: null });
    const summary = await request(app.getHttpServer())
      .get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);
    expect(summary.body).toMatchObject({ status: SubscriptionStatus.INCOMPLETE, hasPremiumAccess: false });
  });

  it.each([
    ["invoice.paid", "invoice.payment_failed"],
    ["invoice.payment_failed", "invoice.paid"]
  ])("respecte Stripe ACTIVE pour deux événements de même seconde dans l'ordre %s puis %s et leur rejeu", async (firstType, secondType) => {
    const label = firstType === "invoice.paid" ? "paid-then-failed" : "failed-then-paid";
    const { family, accessToken } = await checkoutFamily(`same-second-${label}`);
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: `cus_same_second_${label}`,
        billingReference: `billing-same-second-${label}`
      }
    });
    const subscriptionId = `sub_same_second_${label}`;
    const eventAt = Math.floor(Date.now() / 1000) - 5;
    const invoice = {
      id: `in_same_second_${label}`,
      object: "invoice",
      parent: { type: "subscription_details", subscription_details: { subscription: subscriptionId } }
    };
    for (const [index, type] of [firstType, secondType].entries()) {
      stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id) => stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        status: "active"
      }));
      await sendSignedStripeEvent(`evt_same_second_${label}_${index}`, type, invoice, eventAt);
      await expect(prisma.subscription.findUnique({ where: { stripeSubscriptionId: subscriptionId } }))
        .resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, paymentFailedAt: null });
    }
    const beforeReplay = stripeSubscriptionRetrieveMock.mock.calls.length;
    await sendSignedStripeEvent(`evt_same_second_${label}_1`, secondType, invoice, eventAt);
    expect(stripeSubscriptionRetrieveMock).toHaveBeenCalledTimes(beforeReplay);
    const summary = await request(app.getHttpServer())
      .get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);
    expect(summary.body).toMatchObject({ status: SubscriptionStatus.ACTIVE, hasPremiumAccess: true });
    await expect(prisma.subscription.findUnique({ where: { stripeSubscriptionId: subscriptionId } }))
      .resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, paymentFailedAt: null });
  });

  it("conserve l'accès jusqu'à la fin d'une annulation planifiée puis le retire à la suppression Stripe", async () => {
    const authService = app.get(AuthService);
    const family = await prisma.user.create({
      data: {
        email: "stripe.cancellation@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille annulation Stripe",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_cancellation_cycle",
        billingReference: "billing-cancellation-cycle"
      }
    });
    const periodEnd = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        status: "active",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: periodEnd
      })
    );
    await sendSignedStripeEvent("evt_subscription_cancel_scheduled", "customer.subscription.updated", {
      id: "sub_cancellation_cycle",
      object: "subscription",
      livemode: false
    });
    const familyToken = await authService.issueTokensForUser(family.id);
    const beforeEnd = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(beforeEnd.body.limitedPreview).toBe(false);
    await expect(
      prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_cancellation_cycle" } })
    ).resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, cancelAtPeriodEnd: true });

    // Flexible Billing exposes the absolute cancellation date with the legacy boolean false.
    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        status: "active",
        cancelAtPeriodEnd: false,
        cancelAt: periodEnd,
        currentPeriodEnd: periodEnd
      })
    );
    await sendSignedStripeEvent("evt_subscription_cancel_flexible", "customer.subscription.updated", {
      id: "sub_cancellation_cycle", object: "subscription", livemode: false
    });
    await expect(
      prisma.subscription.findUnique({ where: { stripeSubscriptionId: "sub_cancellation_cycle" } })
    ).resolves.toMatchObject({ status: SubscriptionStatus.ACTIVE, cancelAtPeriodEnd: true });

    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        status: "canceled",
        cancelAtPeriodEnd: true,
        cancelAt: periodEnd,
        canceledAt: Math.floor(Date.now() / 1000)
      })
    );
    await sendSignedStripeEvent("evt_subscription_deleted", "customer.subscription.deleted", {
      id: "sub_cancellation_cycle",
      object: "subscription",
      livemode: false
    });
    const afterEnd = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(afterEnd.body.limitedPreview).toBe(true);
    const where = { stripeSubscriptionId: "sub_cancellation_cycle" };
    await expect(prisma.subscription.findUnique({ where })).resolves.toMatchObject({
      status: SubscriptionStatus.CANCELED,
      cancelAtPeriodEnd: false
    });

    // Un ancien dossier peut encore avoir le drapeau en base avant sa prochaine synchronisation.
    await prisma.subscription.update({ where, data: { cancelAtPeriodEnd: true } });
    const historical = await request(app.getHttpServer())
      .get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(historical.body).toMatchObject({ status: "CANCELED", cancelAtPeriodEnd: false, hasPremiumAccess: false });
  });

  it("réserve le statut Famille test à l'administration et le journalise", async () => {
    const authService = app.get(AuthService);
    const adminToken = await loginAs("ADMIN");
    const family = await prisma.user.create({
      data: {
        email: "family.internal-test@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille statut test",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: []
          }
        }
      },
      include: { familyProfile: true }
    });
    const familyToken = await authService.issueTokensForUser(family.id);

    await request(app.getHttpServer())
      .patch(`/api/v1/users/families/${family.id}/internal-test`)
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .send({ isInternalTest: true })
      .expect(403);

    const updated = await request(app.getHttpServer())
      .patch(`/api/v1/users/families/${family.id}/internal-test`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isInternalTest: true })
      .expect(200);
    expect(updated.body).toMatchObject({ isInternalTest: true });

    const testFamilies = await request(app.getHttpServer())
      .get("/api/v1/users/families?testProfile=only&query=family.internal-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(testFamilies.body.items).toHaveLength(1);
    expect(testFamilies.body.items[0].profile.isInternalTest).toBe(true);
    await expect(
      prisma.adminAuditLog.findFirst({
        where: { action: "FAMILY_INTERNAL_TEST_ENABLED", targetId: family.familyProfile?.id }
      })
    ).resolves.toBeTruthy();
  });

  it("ouvre le portail Stripe sans exposer l'identifiant client", async () => {
    const authService = app.get(AuthService);
    const adminToken = await loginAs("ADMIN");
    const family = await prisma.user.create({
      data: {
        email: "family.portal@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille portail",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_portal_family",
        billingReference: "billing-portal-family"
      }
    });
    await prisma.subscription.create({
      data: {
        userId: family.id,
        environment: StripeEnvironment.TEST,
        status: SubscriptionStatus.ACTIVE,
        stripeCustomerId: customer.stripeCustomerId,
        stripeCustomerRecordId: customer.id,
        stripeSubscriptionId: "sub_portal_family",
        stripePriceId: "price_family_mock"
      }
    });
    const familyToken = await authService.issueTokensForUser(family.id);
    const portal = await request(app.getHttpServer())
      .post("/api/v1/billing/family/portal-session")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(201);
    expect(portal.body).toEqual({ portalUrl: "https://stripe.local/portal/session-test" });
    expect(JSON.stringify(portal.body)).not.toContain("cus_portal_family");

    stripeSubscriptionRetrieveMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference
      })
    );
    await request(app.getHttpServer())
      .post(`/api/v1/billing/admin/families/${family.id}/resync`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(201);
    await expect(
      prisma.adminAuditLog.findFirst({ where: { action: "FAMILY_SUBSCRIPTION_RESYNCED", targetId: family.id } })
    ).resolves.toBeTruthy();
  });

  it("ne donne jamais l'accès premium à un ancien abonnement LEGACY actif", async () => {
    const authService = app.get(AuthService);
    const family = await prisma.user.create({
      data: {
        email: "family.legacy@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        familyProfile: {
          create: {
            displayName: "Famille abonnement historique",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: []
          }
        },
        subscriptions: {
          create: {
            status: SubscriptionStatus.ACTIVE,
            stripeCustomerId: "cus_legacy_active",
            stripeSubscriptionId: "sub_legacy_active",
            currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
          }
        }
      }
    });
    const familyToken = await authService.issueTokensForUser(family.id);
    const search = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(search.body.limitedPreview).toBe(true);
    expect(search.body.results[0].contactEmail).toBeUndefined();

    const subscription = await request(app.getHttpServer())
      .get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${familyToken.accessToken}`)
      .expect(200);
    expect(subscription.body).toMatchObject({
      status: "LEGACY",
      canManage: false,
      hasPremiumAccess: false,
      needsAdminReview: true
    });
  });

  it("DELETE /api/v1/users/families/:userId supprime une famille et cree un audit log", async () => {
    const adminToken = await loginAs("ADMIN");
    const family = await prisma.user.create({
      data: {
        email: "e2e_delete_family@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille a supprimer e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        }
      },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_delete_family",
        billingReference: "billing-delete-family"
      }
    });
    await prisma.subscription.create({
      data: {
        userId: family.id,
        environment: StripeEnvironment.TEST,
        status: SubscriptionStatus.ACTIVE,
        stripeCustomerId: customer.stripeCustomerId,
        stripeCustomerRecordId: customer.id,
        stripeSubscriptionId: "sub_delete_family",
        stripePriceId: "price_family_mock",
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      }
    });
    stripeSubscriptionCancelMock.mockImplementationOnce(async (id: string) =>
      stripeSubscriptionFixture(id, {
        customerId: customer.stripeCustomerId,
        billingReference: customer.billingReference,
        status: "canceled",
        canceledAt: Math.floor(Date.now() / 1000)
      })
    );

    const res = await request(app.getHttpServer())
      .delete(`/api/v1/users/families/${family.id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Compte test e2e" })
      .expect(200);

    expect(res.body).toEqual({ success: true });
    expect(stripeSubscriptionCancelMock).toHaveBeenCalledWith("sub_delete_family", {
      invoice_now: false,
      prorate: false
    });
    await expect(prisma.user.findUnique({ where: { id: family.id } })).resolves.toBeNull();
    await expect(prisma.familyProfile.findUnique({ where: { userId: family.id } })).resolves.toBeNull();
    await expect(prisma.subscription.findMany({ where: { userId: family.id } })).resolves.toEqual([]);

    const audit = await prisma.adminAuditLog.findFirst({
      where: { action: "FAMILY_DELETED", targetId: family.id },
      orderBy: { createdAt: "desc" }
    });
    expect(audit).toBeTruthy();
    expect(audit?.payload).toMatchObject({
      reason: "Compte test e2e",
      email: "e2e_delete_family@local.test",
      displayName: "Famille a supprimer e2e"
    });
  });

  it("DELETE /api/v1/users/families/:userId refuse un compte non-famille", async () => {
    const adminToken = await loginAs("ADMIN");
    const resource = await prisma.user.findFirstOrThrow({ where: { role: Role.RESOURCE } });

    await request(app.getHttpServer())
      .delete(`/api/v1/users/families/${resource.id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Mauvais type de compte" })
      .expect(400);
  });

  it("CORS expose les headers pour localhost:3000", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/health")
      .set("Origin", "http://localhost:3000")
      .expect(200);

    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
  });

  it("DTO invalide retourne une erreur JSON normalisee", async () => {
    const res = await request(app.getHttpServer()).post("/api/v1/dev/login-as").send({ role: "INVALID" }).expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(res.body.message).toBeDefined();
    expect(res.body.path).toBe("/api/v1/dev/login-as");
    expect(res.body.timestamp).toBeDefined();
  });

  it("POST /api/v1/auth/verify-email refuse un jeton inconnu", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/v1/auth/verify-email")
      .send({ token: "jeton-inconnu" })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(res.body.message).toBeDefined();
  });

  it("ajoute un espace Allié au compte Famille et conserve le rôle actif au renouvellement", async () => {
    const client = request.agent(app.getHttpServer());
    const email = "double-famille-allie@local.test";
    const auth = app.get(AuthService);
    const original = await prisma.user.create({ data: {
      email, passwordHash: await argon2.hash("Bienvenue123!"), role: Role.FAMILY,
      familyProfile: { create: { displayName: "Famille double", postalCode: "H2X1Y4", city: "Montreal", region: "QC", needsTags: [] } }
    } });
    const initialToken = (await auth.issueTokensForUser(original.id)).accessToken;
    await expect(auth.register({
      email, password: "AutrePasse123!", role: Role.RESOURCE, displayName: "Allié double",
      postalCode: "H2X1Y4", city: "Montreal", region: "QC", allyType: AllyType.GARDIENS,
      contactPhone: "514-555-1212", allyRegistration: validAllyRegistration()
    })).rejects.toThrow("Cette adresse courriel est déjà utilisée");
    await client.post("/api/v1/auth/roles").send({ role: Role.RESOURCE }).expect(401);
    const added = await client.post("/api/v1/auth/roles")
      .set("Authorization", `Bearer ${initialToken}`)
      .send({ role: Role.RESOURCE, displayName: "Allié double", postalCode: "H2X1Y4", city: "Montreal",
        region: "QC", allyType: AllyType.GARDIENS, contactPhone: "514-555-1212",
        allyRegistration: validAllyRegistration() })
      .expect(201);
    expect(added.body.user.role).toBe(Role.RESOURCE);
    expect(added.body.user.availableRoles).toEqual([Role.FAMILY, Role.RESOURCE]);
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { familyProfile: true, resourceProfile: true } });
    expect(user.role).toBe(Role.FAMILY);
    expect(user.familyProfile).toBeTruthy();
    expect(user.resourceProfile?.verificationStatus).toBe(ResourceVerificationStatus.PENDING_VERIFICATION);
    expect(user.resourceProfile?.publishStatus).toBe(ResourcePublishStatus.HIDDEN);
    await client.get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${added.body.accessToken}`).expect(403);
    const switched = await auth.setActiveRole(user.id, Role.RESOURCE);
    const refreshed = await auth.refreshWithToken(switched.refreshToken);
    expect(refreshed.user.role).toBe(Role.RESOURCE);
    const family = await client.post("/api/v1/auth/active-role")
      .set("Authorization", `Bearer ${refreshed.accessToken}`)
      .send({ role: Role.FAMILY }).expect(201);
    expect(family.body.user.role).toBe(Role.FAMILY);
    const me = await client.get("/api/v1/users/me")
      .set("Authorization", `Bearer ${family.body.accessToken}`).expect(200);
    expect(me.body.availableRoles).toEqual([Role.FAMILY, Role.RESOURCE]);
    await client.post("/api/v1/auth/roles")
      .set("Authorization", `Bearer ${family.body.accessToken}`)
      .send({ role: Role.FAMILY, displayName: "Doublon", postalCode: "H2X1Y4", city: "Montreal", region: "QC" })
      .expect(409);
    const admin = await prisma.user.findFirstOrThrow({ where: { role: Role.ADMIN } });
    const adminToken = (await app.get(AuthService).issueTokensForUser(admin.id)).accessToken;
    const families = await client.get(`/api/v1/users/families?query=${encodeURIComponent(email)}&testProfile=all`)
      .set("Authorization", `Bearer ${adminToken}`).expect(200);
    expect(families.body.items.some((item: { id: string }) => item.id === user.id)).toBe(true);
    const allies = await client.get(`/api/v1/profiles/resources/admin?query=${encodeURIComponent(email)}&testProfile=all`)
      .set("Authorization", `Bearer ${adminToken}`).expect(200);
    expect(allies.body.items.some((item: { id: string }) => item.id === user.resourceProfile!.id)).toBe(true);
    await client.patch(`/api/v1/users/${user.id}/role`)
      .set("Authorization", `Bearer ${adminToken}`).send({ role: Role.RESOURCE }).expect(400);
    await client.delete(`/api/v1/profiles/resource/${user.resourceProfile!.id}`)
      .set("Authorization", `Bearer ${adminToken}`).expect(200);
    const remaining = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { familyProfile: true, resourceProfile: true } });
    expect(remaining.familyProfile).toBeTruthy();
    expect(remaining.resourceProfile).toBeNull();
    await client.get("/api/v1/profiles/me")
      .set("Authorization", `Bearer ${added.body.accessToken}`).expect(403);
  });

  it("ajoute un espace Famille au compte Allié sans ouvrir la facturation", async () => {
    const email = "double-allie-famille@local.test";
    const original = await prisma.user.create({ data: {
      email, passwordHash: await argon2.hash("Bienvenue123!"), role: Role.RESOURCE,
      resourceProfile: { create: { displayName: "Allié initial", postalCode: "H2X1Y4", city: "Montreal", region: "QC", skillsTags: [] } }
    } });
    const initialToken = (await app.get(AuthService).issueTokensForUser(original.id)).accessToken;
    const added = await request(app.getHttpServer()).post("/api/v1/auth/roles")
      .set("Authorization", `Bearer ${initialToken}`)
      .send({ role: Role.FAMILY, displayName: "Famille seconde", postalCode: "H2X1Y4", city: "Montreal", region: "QC" })
      .expect(201);
    expect(added.body.user.role).toBe(Role.FAMILY);
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { familyProfile: true, resourceProfile: true } });
    expect(user.role).toBe(Role.RESOURCE);
    expect(user.familyProfile).toBeTruthy();
    expect(user.resourceProfile).toBeTruthy();
    const subscription = await request(app.getHttpServer()).get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${added.body.accessToken}`).expect(200);
    expect(subscription.body.hasPremiumAccess).toBe(false);
    await request(app.getHttpServer()).post("/api/v1/auth/active-role")
      .set("Authorization", `Bearer ${added.body.accessToken}`).send({ role: Role.ADMIN }).expect(403);
    const admin = await prisma.user.findFirstOrThrow({ where: { role: Role.ADMIN } });
    const adminToken = (await app.get(AuthService).issueTokensForUser(admin.id)).accessToken;
    await request(app.getHttpServer()).delete(`/api/v1/users/families/${user.id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Vérification du retrait d'un seul espace" }).expect(200);
    const remaining = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { familyProfile: true, resourceProfile: true } });
    expect(remaining.familyProfile).toBeNull();
    expect(remaining.resourceProfile).toBeTruthy();
    expect(remaining.role).toBe(Role.RESOURCE);
    await request(app.getHttpServer()).get("/api/v1/profiles/me")
      .set("Authorization", `Bearer ${added.body.accessToken}`).expect(403);
  });

  it("distingue les messages de chaque espace et refuse de contacter son propre profil", async () => {
    const auth = app.get(AuthService);
    const owner = await prisma.user.create({ data: {
      email: "double-messagerie@local.test", passwordHash: await argon2.hash("Bienvenue123!"), role: Role.FAMILY,
      familyProfile: { create: { displayName: "Famille double", postalCode: "H2X1Y4", city: "Montreal", region: "QC", needsTags: [] } },
      resourceProfile: { create: { displayName: "Allié double", postalCode: "H2X1Y4", city: "Montreal", region: "QC", skillsTags: [],
        verificationStatus: ResourceVerificationStatus.VERIFIED, publishStatus: ResourcePublishStatus.PUBLISHED,
        onboardingState: ResourceOnboardingState.PUBLISHED } }
    }, include: { resourceProfile: true } });
    const otherFamily = await prisma.user.create({ data: {
      email: "autre-famille-messagerie@local.test", passwordHash: await argon2.hash("Bienvenue123!"), role: Role.FAMILY,
      familyProfile: { create: { displayName: "Autre famille", postalCode: "H2X1Y4", city: "Montreal", region: "QC", needsTags: [] } }
    } });
    for (const userId of [owner.id, otherFamily.id]) {
      await prisma.subscription.create({ data: { userId, status: SubscriptionStatus.ACTIVE,
        environment: StripeEnvironment.LIVE, currentPeriodEnd: new Date(Date.now() + 86_400_000) } });
    }
    const ownerFamilyToken = (await auth.issueTokensForUser(owner.id)).accessToken;
    const otherFamilyToken = (await auth.issueTokensForUser(otherFamily.id)).accessToken;
    const ownProfile = await request(app.getHttpServer()).get(`/api/v1/profiles/resource/${owner.resourceProfile!.id}`)
      .set("Authorization", `Bearer ${ownerFamilyToken}`).expect(200);
    expect(ownProfile.body.canContact).toBe(false);
    // Le mode TEST de Stripe bloque le portail réel et les nouveaux débits, pas les droits déjà acquis.
    const summary = await request(app.getHttpServer()).get("/api/v1/billing/family/subscription")
      .set("Authorization", `Bearer ${otherFamilyToken}`).expect(200);
    expect(summary.body).toMatchObject({ hasPremiumAccess: true, canManage: false });
    await request(app.getHttpServer()).post("/api/v1/messaging/conversations")
      .set("Authorization", `Bearer ${otherFamilyToken}`)
      .send({ resourceProfileId: owner.resourceProfile!.id, initialMessage: "   " }).expect(400);
    await request(app.getHttpServer()).post("/api/v1/messaging/conversations")
      .set("Authorization", `Bearer ${ownerFamilyToken}`)
      .send({ resourceProfileId: owner.resourceProfile!.id, initialMessage: "À moi-même" }).expect(403);
    const conversation = await request(app.getHttpServer()).post("/api/v1/messaging/conversations")
      .set("Authorization", `Bearer ${otherFamilyToken}`)
      .send({ resourceProfileId: owner.resourceProfile!.id, initialMessage: "Bonjour allié" }).expect(201);
    const allyToken = await request(app.getHttpServer()).post("/api/v1/auth/active-role")
      .set("Authorization", `Bearer ${ownerFamilyToken}`).send({ role: Role.RESOURCE }).expect(201);
    const oldDate = new Date(0);
    await prisma.conversation.update({ where: { id: conversation.body.id }, data: { updatedAt: oldDate } });
    const reply = await request(app.getHttpServer()).post(`/api/v1/messaging/conversations/${conversation.body.id}/messages`)
      .set("Authorization", `Bearer ${allyToken.body.accessToken}`)
      .send({ content: "Bonjour famille" }).expect(201);
    expect(new Date(reply.body.updatedAt).getTime()).toBeGreaterThan(oldDate.getTime());
    expectMessageWithRole(reply.body, "Bonjour allié", Role.FAMILY);
    expectMessageWithRole(reply.body, "Bonjour famille", Role.RESOURCE);
    const rows = await prisma.message.findMany({ where: { conversationId: conversation.body.id }, orderBy: { createdAt: "asc" } });
    expect(rows.map((row) => row.senderRole)).toEqual([Role.FAMILY, Role.RESOURCE]);
    await prisma.user.update({ where: { id: owner.id }, data: { status: UserStatus.BANNED } });
    const results = await request(app.getHttpServer()).get("/api/v1/search/resources?postalCode=H2X")
      .set("Authorization", `Bearer ${otherFamilyToken}`).expect(200);
    expect(results.body.results.map((row: { id: string }) => row.id)).not.toContain(owner.resourceProfile!.id);
    await request(app.getHttpServer()).get(`/api/v1/profiles/resource/${owner.resourceProfile!.id}`)
      .set("Authorization", `Bearer ${otherFamilyToken}`).expect(404);
    await request(app.getHttpServer()).post("/api/v1/messaging/conversations")
      .set("Authorization", `Bearer ${otherFamilyToken}`)
      .send({ resourceProfileId: owner.resourceProfile!.id, initialMessage: "Nouvel échange" }).expect(404);
    await request(app.getHttpServer()).post(`/api/v1/messaging/conversations/${conversation.body.id}/messages`)
      .set("Authorization", `Bearer ${otherFamilyToken}`).send({ content: "Nouvelle réponse" }).expect(404);
    expect(await prisma.message.count({ where: { conversationId: conversation.body.id } })).toBe(2);
  });

  it("supprime les deux profils lorsque leur titulaire supprime son compte", async () => {
    const user = await prisma.user.create({ data: {
      email: "double-suppression@local.test", passwordHash: await argon2.hash("Bienvenue123!"), role: Role.FAMILY,
      familyProfile: { create: { displayName: "Famille à supprimer", postalCode: "H2X1Y4", city: "Montreal", region: "QC", needsTags: [] } },
      resourceProfile: { create: { displayName: "Allié à supprimer", postalCode: "H2X1Y4", city: "Montreal", region: "QC", skillsTags: [] } }
    }, include: { familyProfile: true, resourceProfile: true } });
    const token = (await app.get(AuthService).issueTokensForUser(user.id)).accessToken;
    await request(app.getHttpServer()).delete("/api/v1/auth/me")
      .set("Authorization", `Bearer ${token}`).expect(200);
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(await prisma.familyProfile.findUnique({ where: { id: user.familyProfile!.id } })).toBeNull();
    expect(await prisma.resourceProfile.findUnique({ where: { id: user.resourceProfile!.id } })).toBeNull();
  });

  it("verifie l'adresse de connexion et permet de renvoyer un lien", async () => {
    emailSendMock.mockClear();
    const registered = await request(app.getHttpServer())
      .post("/api/v1/auth/register")
      .send({
        email: "verification.compte@local.test",
        password: "Bienvenue123!",
        role: Role.FAMILY,
        displayName: "Compte à vérifier",
        postalCode: "H2X1Y4",
        city: "Montreal",
        region: "QC"
      })
      .expect(201);

    expect(registered.body.user.emailVerifiedAt).toBeNull();
    const pendingUser = await prisma.user.findUniqueOrThrow({ where: { email: "verification.compte@local.test" } });
    expect(pendingUser.emailVerifiedAt).toBeNull();
    expect(await prisma.emailVerificationToken.count({ where: { userId: pendingUser.id } })).toBe(1);

    await request(app.getHttpServer())
      .post("/api/v1/auth/resend-email-verification")
      .set("Authorization", `Bearer ${registered.body.accessToken}`)
      .expect(200);

    const verificationMessages = (emailSendMock.mock.calls as unknown as Array<[{ subject?: string; html?: string }]>).filter(
      ([message]) => message.subject === "Confirmez votre adresse de connexion FAB"
    );
    expect(verificationMessages).toHaveLength(2);
    const html = verificationMessages.at(-1)?.[0].html ?? "";
    const rawToken = html.match(/verify-email\?token=([a-f0-9]+)/)?.[1];
    expect(rawToken).toBeTruthy();

    await request(app.getHttpServer())
      .post("/api/v1/auth/verify-email")
      .send({ token: rawToken })
      .expect(201);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: pendingUser.id } })).emailVerifiedAt).toBeTruthy();
    expect(await prisma.emailVerificationToken.count({ where: { userId: pendingUser.id } })).toBe(0);
  });

  it("POST /api/v1/auth/login authentifie puis logout invalide le refresh token", async () => {
    const password = "Bienvenue123!";
    const user = await prisma.user.create({
      data: {
        email: "e2e_login@local.test",
        passwordHash: await argon2.hash(password),
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille login e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: ["repit"]
          }
        }
      }
    });

    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: "e2e_login@local.test", password: "Mauvais123!" })
      .expect(401);

    const login = await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: "E2E_LOGIN@LOCAL.TEST", password })
      .expect(201);

    expect(login.body.accessToken).toBeDefined();
    expect(login.body.user.email).toBe("e2e_login@local.test");
    expect(login.body.user.passwordHash).toBeUndefined();
    expect(refreshTokenFromSetCookie(login)).toBeTruthy();
    await expect(
      prisma.user.findUnique({ where: { id: user.id } }).then((saved) => saved?.refreshTokenHash ?? null)
    ).resolves.toBeTruthy();

    const logout = await request(app.getHttpServer())
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${login.body.accessToken}`)
      .expect(200);

    expect(logout.body).toEqual({ success: true });
    await expect(
      prisma.user.findUnique({ where: { id: user.id } }).then((saved) => saved?.refreshTokenHash ?? null)
    ).resolves.toBeNull();
  });

  it("POST /api/v1/auth/request-password-reset puis reset-password changent le mot de passe", async () => {
    emailSendMock.mockClear();
    const user = await prisma.user.create({
      data: {
        email: "e2e_reset@local.test",
        passwordHash: await argon2.hash("Ancien123!"),
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille reset e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        }
      }
    });

    const requestReset = await request(app.getHttpServer())
      .post("/api/v1/auth/request-password-reset")
      .send({ email: "E2E_RESET@LOCAL.TEST" })
      .expect(201);

    expect(requestReset.body.message).toBeDefined();
    expect(emailSendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "e2e_reset@local.test",
        subject: expect.stringContaining("mot de passe")
      })
    );

    const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });

    await request(app.getHttpServer())
      .post("/api/v1/auth/reset-password")
      .send({ token: token.token, newPassword: "Nouveau123!" })
      .expect(201);

    await expect(prisma.passwordResetToken.count({ where: { userId: user.id } })).resolves.toBe(0);

    const login = await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: "e2e_reset@local.test", password: "Nouveau123!" })
      .expect(201);
    expect(login.body.accessToken).toBeDefined();

    await request(app.getHttpServer())
      .post("/api/v1/auth/reset-password")
      .send({ token: token.token, newPassword: "Encore123!" })
      .expect(400);
  });

  it("POST /api/v1/auth/refresh refuse un jeton manquant", async () => {
    const res = await request(app.getHttpServer()).post("/api/v1/auth/refresh").send({}).expect(401);

    expect(res.body.message).toBe("Votre session est invalide ou a expiré.");
  });

  it("POST /api/v1/auth/refresh refuse un jeton invalide avec un message français", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: "jeton-invalide" })
      .expect(401);

    expect(res.body.message).toBe("Votre session est invalide ou a expiré.");
  });

  it("GET /api/v1/users/me refuse un jeton invalide avec un message français", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/users/me")
      .set("Authorization", "Bearer jeton-invalide")
      .expect(401);

    expect(res.body.message).toBe("Votre session est invalide ou a expiré.");
  });

  it("DELETE /api/v1/auth/me supprime le compte connecte", async () => {
    const authService = app.get(AuthService);
    const user = await prisma.user.create({
      data: {
        email: "e2e_delete_me@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille delete me e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        }
      }
    });
    const { accessToken } = await authService.issueTokensForUser(user.id);

    await request(app.getHttpServer())
      .delete("/api/v1/auth/me")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);

    await expect(prisma.user.findUnique({ where: { id: user.id } })).resolves.toBeNull();
  });

  it("GET/PATCH /api/v1/profiles/me couvre les profils famille, ressource et admin", async () => {
    const familyToken = await loginAs("FAMILLE");
    const resourceToken = await loginAs("RESSOURCE");
    const adminToken = await loginAs("ADMIN");

    const familyProfile = await request(app.getHttpServer())
      .get("/api/v1/profiles/me")
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(200);
    expect(familyProfile.body.displayName).toBe("Famille Locale");

    const updatedFamily = await request(app.getHttpServer())
      .patch("/api/v1/profiles/family/me")
      .set("Authorization", `Bearer ${familyToken}`)
      .send({
        displayName: "Famille Locale MAJ",
        postalCode: "h2x 1y4",
        needsTags: ["repit", "transport"],
        availability: { soir: true }
      })
      .expect(200);
    expect(updatedFamily.body.displayName).toBe("Famille Locale MAJ");
    expect(updatedFamily.body.postalCode).toBe("H2X1Y4");
    expect(updatedFamily.body.availability).toEqual({ soir: true });

    const resourceProfile = await request(app.getHttpServer())
      .get("/api/v1/profiles/me")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    expect(resourceProfile.body.displayName).toBe("Ressource Locale");
    expect(resourceProfile.body.contactEmail).toBeDefined();

    const adminProfile = await request(app.getHttpServer())
      .get("/api/v1/profiles/me")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(adminProfile.body).toEqual({ userRole: Role.ADMIN });
  });

  it("GET/PATCH /api/v1/profiles/resources/admin protege et modere en lot", async () => {
    const adminToken = await loginAs("ADMIN");
    const familyToken = await loginAs("FAMILLE");
    const created = await prisma.user.create({
      data: {
        email: "e2e_bulk_resource@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        resourceProfile: {
          create: {
            displayName: "Ressource Bulk e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            skillsTags: ["repit"],
            hourlyRate: 28,
            verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
            publishStatus: ResourcePublishStatus.HIDDEN,
            onboardingState: ResourceOnboardingState.PENDING_VERIFICATION,
            contactEmail: "bulk-resource@local.test",
            contactPhone: "514-555-4141",
            backgroundCheckStatus: BackgroundCheckStatus.REQUESTED
          }
        }
      },
      include: { resourceProfile: true }
    });
    const resourceId = created.resourceProfile!.id;

    await request(app.getHttpServer())
      .get("/api/v1/profiles/resources/admin")
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(403);

    const list = await request(app.getHttpServer())
      .get("/api/v1/profiles/resources/admin?query=Bulk&pageSize=5")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].id).toBe(resourceId);
    expect(list.body.items[0].documentRequirements.missing).toContain(ResourceDocumentType.BACKGROUND_CHECK);

    const bulk = await request(app.getHttpServer())
      .patch("/api/v1/profiles/resources/moderation/bulk")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        resourceIds: [resourceId],
        verificationStatus: ResourceVerificationStatus.REJECTED,
        publishStatus: ResourcePublishStatus.SUSPENDED,
        onboardingState: ResourceOnboardingState.SUSPENDED,
        backgroundCheckStatus: BackgroundCheckStatus.RECEIVED
      })
      .expect(200);

    expect(bulk.body.updatedCount).toBe(1);
    const updated = await prisma.resourceProfile.findUniqueOrThrow({ where: { id: resourceId } });
    expect(updated.verificationStatus).toBe(ResourceVerificationStatus.REJECTED);
    expect(updated.publishStatus).toBe(ResourcePublishStatus.SUSPENDED);
    expect(updated.backgroundCheckStatus).toBe(BackgroundCheckStatus.RECEIVED);
  });

  it("reserve le statut de test interne aux admins et bloque toute validation ou publication", async () => {
    const adminToken = await loginAs("ADMIN");
    const familyToken = await loginAs("FAMILLE");
    const testUser = await prisma.user.create({
      data: {
        email: "profil.test.interne@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        resourceProfile: {
          create: {
            displayName: "Profil test interne e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["profil-test-interne-e2e"],
            verificationStatus: ResourceVerificationStatus.VERIFIED,
            publishStatus: ResourcePublishStatus.PUBLISHED,
            onboardingState: ResourceOnboardingState.PUBLISHED
          }
        }
      },
      include: { resourceProfile: true }
    });
    const resourceId = testUser.resourceProfile!.id;
    await app.get(TrainingService).ensureEnrollment(resourceId);
    const emailCallsBeforeToggle = emailSendMock.mock.calls.length;

    await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/internal-test`)
      .set("Authorization", `Bearer ${familyToken}`)
      .send({ isInternalTest: true })
      .expect(403);

    const enabled = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/internal-test`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isInternalTest: true })
      .expect(200);
    expect(enabled.body).toEqual(
      expect.objectContaining({
        isInternalTest: true,
        changed: true,
        verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
        publishStatus: ResourcePublishStatus.HIDDEN,
        onboardingState: ResourceOnboardingState.PENDING_VERIFICATION
      })
    );
    expect(emailSendMock.mock.calls).toHaveLength(emailCallsBeforeToggle);

    const idempotent = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/internal-test`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isInternalTest: true })
      .expect(200);
    expect(idempotent.body.changed).toBe(false);

    const blocked = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/moderation`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        verificationStatus: ResourceVerificationStatus.VERIFIED,
        publishStatus: ResourcePublishStatus.PUBLISHED,
        onboardingState: ResourceOnboardingState.PUBLISHED
      })
      .expect(400);
    expect(blocked.body.message).toContain("test interne");

    await request(app.getHttpServer())
      .patch("/api/v1/profiles/resources/moderation/bulk")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        resourceIds: [resourceId],
        verificationStatus: ResourceVerificationStatus.VERIFIED,
        publishStatus: ResourcePublishStatus.PUBLISHED,
        onboardingState: ResourceOnboardingState.PUBLISHED
      })
      .expect(400);

    await request(app.getHttpServer()).get(`/api/v1/profiles/resource/${resourceId}`).expect(404);
    const publicSearch = await request(app.getHttpServer())
      .get("/api/v1/search/resources?postalCode=H2X1Y4&tags=profil-test-interne-e2e")
      .expect(200);
    expect(publicSearch.body.totalFound).toBe(0);

    const defaultAdminList = await request(app.getHttpServer())
      .get("/api/v1/profiles/resources/admin?query=Profil%20test%20interne%20e2e")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(defaultAdminList.body.total).toBe(0);
    const testAdminList = await request(app.getHttpServer())
      .get("/api/v1/profiles/resources/admin?query=Profil%20test%20interne%20e2e&testProfile=only")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(testAdminList.body.total).toBe(1);
    expect(testAdminList.body.items[0].isInternalTest).toBe(true);

    const defaultTrainingList = await request(app.getHttpServer())
      .get("/api/v1/training/admin/enrollments?query=Profil%20test%20interne%20e2e")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(defaultTrainingList.body.total).toBe(0);
    const testTrainingList = await request(app.getHttpServer())
      .get("/api/v1/training/admin/enrollments?query=Profil%20test%20interne%20e2e&testProfile=only")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(testTrainingList.body.total).toBe(1);
    expect(testTrainingList.body.items[0].isInternalTest).toBe(true);

    const disabled = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${resourceId}/internal-test`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ isInternalTest: false })
      .expect(200);
    expect(disabled.body).toEqual(
      expect.objectContaining({ isInternalTest: false, publishStatus: ResourcePublishStatus.HIDDEN })
    );
    expect(emailSendMock.mock.calls).toHaveLength(emailCallsBeforeToggle);

    const actions = await prisma.adminAuditLog.findMany({
      where: { targetId: resourceId },
      select: { action: true }
    });
    expect(actions.map((item) => item.action)).toEqual(
      expect.arrayContaining(["RESOURCE_INTERNAL_TEST_ENABLED", "RESOURCE_INTERNAL_TEST_DISABLED"])
    );
  });

  it("GET/PATCH /api/v1/users admin liste familles, statuts et audit", async () => {
    const adminToken = await loginAs("ADMIN");
    const family = await prisma.user.create({
      data: {
        email: "e2e_admin_family@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille admin e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            needsTags: []
          }
        }
      }
    });

    const list = await request(app.getHttpServer())
      .get("/api/v1/users/families?query=admin&pageSize=5")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(list.body.items.some((item: { id: string }) => item.id === family.id)).toBe(true);

    const banned = await request(app.getHttpServer())
      .patch(`/api/v1/users/${family.id}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: UserStatus.BANNED })
      .expect(200);
    expect(banned.body.status).toBe(UserStatus.BANNED);

    const bulk = await request(app.getHttpServer())
      .patch("/api/v1/users/status/bulk")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ userIds: [family.id], status: UserStatus.ACTIVE })
      .expect(200);
    expect(bulk.body.updatedCount).toBe(1);

    const adminMe = await request(app.getHttpServer())
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/v1/users/${adminMe.body.id}/role`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ role: Role.FAMILY })
      .expect(400);

    const audit = await request(app.getHttpServer())
      .get("/api/v1/users/admin/audit?pageSize=10")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(audit.body.items.some((item: { action: string }) => item.action === "USER_STATUS_UPDATED")).toBe(true);
    expect(audit.body.items.some((item: { action: string }) => item.action === "USER_STATUS_BULK_UPDATED")).toBe(true);
  });

  describe("protection des renseignements dans la messagerie", () => {
    const initialMessage = "Bonjour, etes-vous disponible samedi?";
    const resourceReply = "Oui, je suis disponible.";
    const familyReply = "Parfait, merci pour votre reponse.";
    const totalMessageCount = 54;
    const privateSentinels = [
      "private-family-login@messaging.test",
      "PRIVATE_FAMILY_POSTAL_9Z9",
      "PRIVATE_FAMILY_CITY",
      "PRIVATE_FAMILY_REGION",
      "PRIVATE_FAMILY_BIO",
      "PRIVATE_FAMILY_NEED",
      "PRIVATE_FAMILY_AVAILABILITY",
      "private-resource-login@messaging.test",
      "PRIVATE_RESOURCE_POSTAL_8Y8",
      "PRIVATE_RESOURCE_CITY",
      "PRIVATE_RESOURCE_REGION",
      "PRIVATE_RESOURCE_STREET_ADDRESS",
      "PRIVATE_RESOURCE_BIO",
      "PRIVATE_RESOURCE_SKILL",
      "9876.54",
      "PRIVATE_RESOURCE_AVAILABILITY",
      "private-resource-contact@messaging.test",
      "PRIVATE_RESOURCE_PHONE_555_4242",
      "PRIVATE_RESOURCE_QUESTIONNAIRE",
      "PRIVATE_RESOURCE_APPLICATION",
      "PRIVATE_RESOURCE_DOCUMENT_ORIGINAL.pdf",
      "PRIVATE_RESOURCE_DOCUMENT_STORED.pdf"
    ];

    let familyToken: string;
    let resourceToken: string;
    let adminToken: string;
    let outsiderFamilyToken: string;
    let outsiderResourceToken: string;
    let noSubscriptionFamilyToken: string;
    let familyUserIdForMessaging: string;
    let resourceUserIdForMessaging: string;
    let familyProfileId: string;
    let resourceProfileId: string;
    let conversationId: string;
    let createdBody: unknown;
    let createdCacheControl: string | undefined;
    let resourceReplyBody: unknown;
    let resourceReplyCacheControl: string | undefined;
    let familyReplyBody: unknown;
    let familyReplyCacheControl: string | undefined;

    beforeAll(async () => {
      const authService = app.get(AuthService);
      adminToken = await loginAs("ADMIN");
      outsiderFamilyToken = await loginAs("FAMILLE");
      outsiderResourceToken = await loginAs("RESSOURCE");

      const familyUser = await prisma.user.create({
        data: {
          email: privateSentinels[0],
          passwordHash: "PRIVATE_FAMILY_PASSWORD_HASH",
          role: Role.FAMILY,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: new Date("2031-01-02T03:04:05.000Z"),
          familyProfile: {
            create: {
              displayName: "Famille message e2e",
              postalCode: privateSentinels[1],
              city: privateSentinels[2],
              region: privateSentinels[3],
              bio: privateSentinels[4],
              needsTags: [privateSentinels[5]],
              availability: { privateMarker: privateSentinels[6] },
              isInternalTest: true
            }
          },
          subscriptions: {
            create: {
              status: SubscriptionStatus.ACTIVE,
              environment: StripeEnvironment.TEST,
              stripeCustomerId: "PRIVATE_STRIPE_CUSTOMER_MESSAGE_FAMILY",
              stripeSubscriptionId: "PRIVATE_STRIPE_SUBSCRIPTION_MESSAGE_FAMILY",
              stripePriceId: "price_family_mock",
              currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
            }
          }
        },
        include: { familyProfile: true }
      });
      const resourceUser = await prisma.user.create({
        data: {
          email: privateSentinels[7],
          passwordHash: "PRIVATE_RESOURCE_PASSWORD_HASH",
          role: Role.RESOURCE,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: new Date("2032-02-03T04:05:06.000Z"),
          resourceProfile: {
            create: {
              allyType: AllyType.AUTRES,
              displayName: "Ressource Message e2e",
              postalCode: privateSentinels[8],
              city: privateSentinels[9],
              region: privateSentinels[10],
              streetAddress: privateSentinels[11],
              bio: privateSentinels[12],
              skillsTags: [privateSentinels[13]],
              hourlyRate: 9876.54,
              serviceDeliveryMode: ResourceServiceDeliveryMode.REMOTE,
              availability: { privateMarker: privateSentinels[15] },
              verificationStatus: ResourceVerificationStatus.VERIFIED,
              publishStatus: ResourcePublishStatus.PUBLISHED,
              onboardingState: ResourceOnboardingState.PUBLISHED,
              contactEmail: privateSentinels[16],
              contactPhone: privateSentinels[17],
              questionnaireAnswers: { privateMarker: privateSentinels[18] },
              allyRegistration: { privateMarker: privateSentinels[19] },
              allyDeclarationsAcceptedAt: new Date("2033-03-04T05:06:07.000Z"),
              backgroundCheckStatus: BackgroundCheckStatus.RECEIVED
            }
          }
        },
        include: { resourceProfile: true }
      });
      familyUserIdForMessaging = familyUser.id;
      resourceUserIdForMessaging = resourceUser.id;
      familyProfileId = familyUser.familyProfile!.id;
      resourceProfileId = resourceUser.resourceProfile!.id;
      privateSentinels.push(
        familyUserIdForMessaging,
        resourceUserIdForMessaging,
        "PRIVATE_FAMILY_PASSWORD_HASH",
        "PRIVATE_RESOURCE_PASSWORD_HASH",
        "PRIVATE_STRIPE_CUSTOMER_MESSAGE_FAMILY",
        "PRIVATE_STRIPE_SUBSCRIPTION_MESSAGE_FAMILY"
      );

      await prisma.resourceDocument.create({
        data: {
          resourceProfileId,
          type: ResourceDocumentType.CV,
          originalName: privateSentinels[20],
          storedName: privateSentinels[21],
          mimeType: "application/private-messaging-test",
          sizeBytes: 424242
        }
      });

      const noSubscriptionFamily = await prisma.user.create({
        data: {
          email: "e2e_message_no_sub@local.test",
          passwordHash: "hash",
          role: Role.FAMILY,
          status: UserStatus.ACTIVE,
          familyProfile: {
            create: {
              displayName: "Famille message sans abo e2e",
              postalCode: "H2X1Y4",
              city: "Montreal",
              region: "QC",
              bio: "e2e",
              needsTags: []
            }
          }
        }
      });
      ({ accessToken: familyToken } = await authService.issueTokensForUser(familyUser.id));
      ({ accessToken: resourceToken } = await authService.issueTokensForUser(resourceUser.id));
      ({ accessToken: noSubscriptionFamilyToken } = await authService.issueTokensForUser(noSubscriptionFamily.id));

      const created = await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${familyToken}`)
        .send({ resourceProfileId, initialMessage })
        .expect(201);
      createdBody = created.body;
      createdCacheControl = created.headers["cache-control"];
      conversationId = (created.body as { id: string }).id;

      const historicalStart = Date.now() - 60_000;
      await prisma.message.createMany({
        data: Array.from({ length: 51 }, (_, index) => ({
          conversationId,
          senderUserId: index % 2 === 0 ? familyUser.id : resourceUser.id,
          content: `Message historique ${index + 1}`,
          createdAt: new Date(historicalStart + index)
        }))
      });

      const replyFromResource = await request(app.getHttpServer())
        .post(`/api/v1/messaging/conversations/${conversationId}/messages`)
        .set("Authorization", `Bearer ${resourceToken}`)
        .send({ content: resourceReply })
        .expect(201);
      resourceReplyBody = replyFromResource.body;
      resourceReplyCacheControl = replyFromResource.headers["cache-control"];

      const replyFromFamily = await request(app.getHttpServer())
        .post(`/api/v1/messaging/conversations/${conversationId}/messages`)
        .set("Authorization", `Bearer ${familyToken}`)
        .send({ content: familyReply })
        .expect(201);
      familyReplyBody = replyFromFamily.body;
      familyReplyCacheControl = replyFromFamily.headers["cache-control"];
    });

    it("limite exactement la reponse de creation et les reponses envoyees", () => {
      expect(createdCacheControl).toBe("private, no-store");
      expectMessagingConversationDetail(createdBody, {
        familyProfileId,
        resourceProfileId,
        familyDisplayName: "Famille message e2e",
        resourceDisplayName: "Ressource Message e2e",
        expectedMessageCount: 1,
        privateSentinels
      });
      expectMessageWithRole(createdBody, initialMessage, Role.FAMILY);

      expect(resourceReplyCacheControl).toBe("private, no-store");
      expectMessagingConversationDetail(resourceReplyBody, {
        familyProfileId,
        resourceProfileId,
        familyDisplayName: "Famille message e2e",
        resourceDisplayName: "Ressource Message e2e",
        expectedMessageCount: totalMessageCount - 1,
        privateSentinels
      });
      expectMessageWithRole(resourceReplyBody, resourceReply, Role.RESOURCE);

      expect(familyReplyCacheControl).toBe("private, no-store");
      expectMessagingConversationDetail(familyReplyBody, {
        familyProfileId,
        resourceProfileId,
        familyDisplayName: "Famille message e2e",
        resourceDisplayName: "Ressource Message e2e",
        expectedMessageCount: totalMessageCount,
        privateSentinels
      });
      expectMessageWithRole(familyReplyBody, familyReply, Role.FAMILY);
    });

    it.each([
      ["Famille", () => familyToken],
      ["Allie", () => resourceToken],
      ["Administrateur", () => adminToken]
    ])("retourne une liste minimale a %s avec le nombre total de messages", async (_label, getToken) => {
      const response = await request(app.getHttpServer())
        .get("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${getToken()}`)
        .expect(200);

      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(Array.isArray(response.body)).toBe(true);
      const conversation = (response.body as Array<{ id: string }>).find((item) => item.id === conversationId);
      expect(conversation).toBeDefined();
      expectMessagingConversationSummary(conversation, {
        familyProfileId,
        resourceProfileId,
        familyDisplayName: "Famille message e2e",
        resourceDisplayName: "Ressource Message e2e",
        expectedMessageCount: totalMessageCount,
        privateSentinels
      });
    });

    it.each([
      ["Famille", () => familyToken],
      ["Allie", () => resourceToken],
      ["Administrateur", () => adminToken]
    ])("retourne un detail minimal a %s avec le role de chaque auteur", async (_label, getToken) => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/messaging/conversations/${conversationId}`)
        .set("Authorization", `Bearer ${getToken()}`)
        .expect(200);

      expect(response.headers["cache-control"]).toBe("private, no-store");
      expectMessagingConversationDetail(response.body, {
        familyProfileId,
        resourceProfileId,
        familyDisplayName: "Famille message e2e",
        resourceDisplayName: "Ressource Message e2e",
        expectedMessageCount: totalMessageCount,
        privateSentinels
      });
      expectMessageWithRole(response.body, initialMessage, Role.FAMILY);
      expectMessageWithRole(response.body, resourceReply, Role.RESOURCE);
      expectMessageWithRole(response.body, familyReply, Role.FAMILY);
    });

    it("refuse les non-participants et ne revele pas la conversation dans leurs listes", async () => {
      for (const token of [outsiderFamilyToken, outsiderResourceToken]) {
        const list = await request(app.getHttpServer())
          .get("/api/v1/messaging/conversations")
          .set("Authorization", `Bearer ${token}`)
          .expect(200);
        expect((list.body as Array<{ id: string }>).some((item) => item.id === conversationId)).toBe(false);

        await request(app.getHttpServer())
          .get(`/api/v1/messaging/conversations/${conversationId}`)
          .set("Authorization", `Bearer ${token}`)
          .expect(404);
        await request(app.getHttpServer())
          .post(`/api/v1/messaging/conversations/${conversationId}/messages`)
          .set("Authorization", `Bearer ${token}`)
          .send({ content: "Message non-participant interdit" })
          .expect(404);
      }
    });

    it("refuse la messagerie tant que la candidature n’a pas créé de profil allié", async () => {
      const draft = await prisma.user.create({ data: {
        email: "candidature@messaging.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date()
      } });
      const { accessToken } = await app.get(AuthService).issueTokensForUser(draft.id);
      await request(app.getHttpServer()).get("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${accessToken}`).expect(403);
    });

    it.each([
      ["Famille", Role.FAMILY, Role.ADMIN, "stale-family@messaging.test"],
      ["Allie", Role.RESOURCE, Role.FAMILY, "stale-resource@messaging.test"],
      ["Administrateur", Role.ADMIN, Role.RESOURCE, "stale-admin@messaging.test"]
    ])("refuse le jeton %s devenu obsolete apres bannissement ou changement de role", async (
      _label,
      originalRole,
      changedRole,
      email
    ) => {
      const authService = app.get(AuthService);
      const user = await prisma.user.create({
        data: {
          email,
          passwordHash: "hash",
          role: originalRole,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: new Date(),
          // Un compte allié sans profil est une candidature en cours, sans accès à la messagerie.
          resourceProfile: originalRole === Role.RESOURCE ? {
            create: {
              displayName: "Allié contrôle de session",
              postalCode: "H2X1Y4",
              city: "Montréal",
              region: "QC",
              skillsTags: []
            }
          } : undefined
        }
      });
      const { accessToken } = await authService.issueTokensForUser(user.id);

      try {
        await prisma.user.update({ where: { id: user.id }, data: { status: UserStatus.BANNED } });
        await request(app.getHttpServer())
          .get("/api/v1/messaging/conversations")
          .set("Authorization", `Bearer ${accessToken}`)
          .expect(403);

        await prisma.user.update({
          where: { id: user.id },
          data: { status: UserStatus.ACTIVE, role: changedRole }
        });
        await request(app.getHttpServer())
          .get("/api/v1/messaging/conversations")
          .set("Authorization", `Bearer ${accessToken}`)
          .expect(403);
      } finally {
        await prisma.user.update({
          where: { id: user.id },
          data: { status: UserStatus.ACTIVE, role: originalRole }
        });
      }

      await request(app.getHttpServer())
        .get("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${accessToken}`)
        .expect(200);
    });

    it("rend un allie masque indistinguable d'un identifiant inexistant a la creation", async () => {
      const hiddenResourceUser = await prisma.user.create({
        data: {
          email: "hidden-resource@messaging.test",
          passwordHash: "hash",
          role: Role.RESOURCE,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: new Date(),
          resourceProfile: {
            create: {
              displayName: "PRIVATE_HIDDEN_RESOURCE_NAME",
              postalCode: "PRIVATE_HIDDEN_RESOURCE_POSTAL",
              city: "PRIVATE_HIDDEN_RESOURCE_CITY",
              region: "PRIVATE_HIDDEN_RESOURCE_REGION",
              skillsTags: ["PRIVATE_HIDDEN_RESOURCE_SKILL"],
              verificationStatus: ResourceVerificationStatus.VERIFIED,
              publishStatus: ResourcePublishStatus.HIDDEN,
              onboardingState: ResourceOnboardingState.VERIFIED,
              contactEmail: "private-hidden-resource@messaging.test",
              contactPhone: "PRIVATE_HIDDEN_RESOURCE_PHONE"
            }
          }
        },
        include: { resourceProfile: true }
      });
      const hiddenResourceId = hiddenResourceUser.resourceProfile!.id;
      const nonexistentResourceId = "nonexistent-resource-profile-messaging-e2e";

      const hidden = await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${familyToken}`)
        .send({ resourceProfileId: hiddenResourceId, initialMessage: "Tentative vers un profil masque" })
        .expect(404);
      const nonexistent = await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${familyToken}`)
        .send({ resourceProfileId: nonexistentResourceId, initialMessage: "Tentative vers un profil inexistant" })
        .expect(404);

      expect(hidden.body.statusCode).toBe(404);
      expect(hidden.body.message).toBe(nonexistent.body.message);
      expect(JSON.stringify(hidden.body)).not.toContain(hiddenResourceId);
      expect(JSON.stringify(hidden.body)).not.toContain("PRIVATE_HIDDEN_RESOURCE");
      expect(await prisma.conversation.count({ where: { resourceId: hiddenResourceId } })).toBe(0);
    });

    it("refuse un allie de test interne meme publie sans creer de conversation ni message", async () => {
      const internalUser = await prisma.user.create({
        data: {
          email: "internal-resource@messaging.test",
          passwordHash: "hash",
          role: Role.RESOURCE,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: new Date(),
          resourceProfile: {
            create: {
              displayName: "Allie de test interne",
              postalCode: "H2X1Y4",
              city: "Montreal",
              region: "QC",
              skillsTags: [],
              isInternalTest: true,
              verificationStatus: ResourceVerificationStatus.VERIFIED,
              publishStatus: ResourcePublishStatus.PUBLISHED,
              onboardingState: ResourceOnboardingState.PUBLISHED
            }
          }
        },
        include: { resourceProfile: true }
      });
      const internalId = internalUser.resourceProfile!.id;
      const messagesBefore = await prisma.message.count();
      const response = await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${familyToken}`)
        .send({ resourceProfileId: internalId, initialMessage: "Tentative vers un profil interne" })
        .expect(404);

      expect(response.body.message).toBe("Allié introuvable.");
      expect(JSON.stringify(response.body)).not.toContain(internalId);
      expect(await prisma.conversation.count({ where: { resourceId: internalId } })).toBe(0);
      expect(await prisma.message.count()).toBe(messagesBefore);
    });

    it("refuse tous les acces anonymes a la messagerie", async () => {
      await request(app.getHttpServer()).get("/api/v1/messaging/conversations").expect(401);
      await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .send({ resourceProfileId, initialMessage: "Message anonyme interdit" })
        .expect(401);
      await request(app.getHttpServer()).get(`/api/v1/messaging/conversations/${conversationId}`).expect(401);
      await request(app.getHttpServer())
        .post(`/api/v1/messaging/conversations/${conversationId}/messages`)
        .send({ content: "Message anonyme interdit" })
        .expect(401);
    });

    it("maintient l'administrateur en lecture seule et exige l'abonnement pour demarrer", async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/messaging/conversations/${conversationId}/messages`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ content: "Message admin interdit" })
        .expect(403);
      await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ resourceProfileId, initialMessage: "Conversation admin interdite" })
        .expect(403);
      await request(app.getHttpServer())
        .post("/api/v1/messaging/conversations")
        .set("Authorization", `Bearer ${noSubscriptionFamilyToken}`)
        .send({ resourceProfileId, initialMessage: "Tentative sans abonnement" })
        .expect(403);
    });

    it("reserve les coordonnees a la fiche premium de l'allie", async () => {
      const profile = await request(app.getHttpServer())
        .get(`/api/v1/profiles/resource/${resourceProfileId}`)
        .set("Authorization", `Bearer ${familyToken}`)
        .expect(200);

      expect(profile.body.contactEmail).toBe(privateSentinels[16]);
      expect(profile.body.contactPhone).toBe(privateSentinels[17]);
      expect(profile.body.canContact).toBe(true);

      for (const payload of [createdBody, resourceReplyBody, familyReplyBody]) {
        expectSerializedPayloadToExclude(payload, privateSentinels);
      }
    });
  });

  it("suspend la suppression locale si Stripe refuse l'annulation", async () => {
    const adminToken = await loginAs("ADMIN");
    const family = await prisma.user.create({
      data: {
        email: "e2e_delete_stripe_failure@local.test",
        passwordHash: "hash",
        role: Role.FAMILY,
        status: UserStatus.ACTIVE,
        familyProfile: {
          create: {
            displayName: "Famille suppression Stripe impossible",
            postalCode: "H2X1Y4",
            city: "Montréal",
            region: "QC",
            needsTags: [],
            isInternalTest: true
          }
        }
      },
      include: { familyProfile: true }
    });
    const customer = await prisma.familyStripeCustomer.create({
      data: {
        familyProfileId: family.familyProfile!.id,
        environment: StripeEnvironment.TEST,
        stripeCustomerId: "cus_delete_failure",
        billingReference: "billing-delete-failure"
      }
    });
    const subscription = await prisma.subscription.create({
      data: {
        userId: family.id,
        environment: StripeEnvironment.TEST,
        status: SubscriptionStatus.ACTIVE,
        stripeCustomerId: customer.stripeCustomerId,
        stripeCustomerRecordId: customer.id,
        stripeSubscriptionId: "sub_delete_failure",
        stripePriceId: "price_family_mock"
      }
    });
    stripeSubscriptionCancelMock.mockRejectedValueOnce(new Error("Stripe temporairement indisponible"));
    stripeSubscriptionRetrieveMock.mockRejectedValueOnce(new Error("Stripe temporairement indisponible"));

    await request(app.getHttpServer())
      .delete(`/api/v1/users/families/${family.id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Demande de suppression" })
      .expect(503);

    await expect(prisma.user.findUnique({ where: { id: family.id } })).resolves.toBeTruthy();
    await expect(prisma.subscription.findUnique({ where: { id: subscription.id } })).resolves.toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      lastSyncError: "Stripe temporairement indisponible"
    });
  });

  it("GET/POST/DELETE /api/v1/resource-documents couvre upload, download et audit admin", async () => {
    const authService = app.get(AuthService);
    const created = await prisma.user.create({
      data: {
        email: "e2e_docs_resource@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        resourceProfile: {
          create: {
            displayName: "Ressource Docs e2e",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            bio: "e2e",
            skillsTags: ["repit"],
            hourlyRate: 31,
            verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
            publishStatus: ResourcePublishStatus.HIDDEN,
            onboardingState: ResourceOnboardingState.PENDING_VERIFICATION,
            contactEmail: "docs-resource@local.test",
            contactPhone: "514-555-3131",
            allyRegistration: validAllyRegistration(),
            backgroundCheckStatus: BackgroundCheckStatus.REQUESTED
          }
        }
      },
      include: { resourceProfile: true }
    });
    const resourceId = created.resourceProfile!.id;
    const { accessToken: resourceToken } = await authService.issueTokensForUser(created.id);
    const adminToken = await loginAs("ADMIN");
    const familyToken = await loginAs("FAMILLE");

    const initial = await request(app.getHttpServer())
      .get("/api/v1/resource-documents/me")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    expect(initial.body.requirements.missing).toEqual(
      expect.arrayContaining([ResourceDocumentType.BACKGROUND_CHECK, ResourceDocumentType.RCR_PROOF])
    );

    const malformedMultipart = await request(app.getHttpServer())
      .post(`/api/v1/resource-documents/me?type=${ResourceDocumentType.BACKGROUND_CHECK}`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .field("items[4294967294]", "x")
      .field("items[]", "y");
    expect(malformedMultipart.status).toBeGreaterThanOrEqual(400);
    expect(malformedMultipart.status).toBeLessThan(600);

    await request(app.getHttpServer()).get("/api/v1/health").expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/resource-documents/me?type=${ResourceDocumentType.BACKGROUND_CHECK}`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(400);

    const background = await request(app.getHttpServer())
      .post(`/api/v1/resource-documents/me?type=${ResourceDocumentType.BACKGROUND_CHECK}`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .attach("file", Buffer.from("fake pdf background"), {
        filename: "antecedents.pdf",
        contentType: "application/pdf"
      })
      .expect(201);
    expect(background.body.requirements.complete).toBe(false);
    expect(background.body.documents).toHaveLength(1);

    const rcr = await request(app.getHttpServer())
      .post(`/api/v1/resource-documents/me?type=${ResourceDocumentType.RCR_PROOF}`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .attach("file", Buffer.from("fake pdf rcr"), {
        filename: "rcr.pdf",
        contentType: "application/pdf"
      })
      .expect(201);
    expect(rcr.body.requirements.complete).toBe(true);
    expect(rcr.body.documents).toHaveLength(2);

    const documentId = rcr.body.documents.find(
      (document: { type: ResourceDocumentType }) => document.type === ResourceDocumentType.BACKGROUND_CHECK
    ).id as string;
    const rcrDocumentId = rcr.body.documents.find(
      (document: { type: ResourceDocumentType }) => document.type === ResourceDocumentType.RCR_PROOF
    ).id as string;

    const ownerDownload = await request(app.getHttpServer())
      .get(`/api/v1/resource-documents/${documentId}/download`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    expect(ownerDownload.headers["content-type"]).toContain("application/pdf");

    await request(app.getHttpServer())
      .get(`/api/v1/resource-documents/${documentId}/download`)
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(403);

    const adminList = await request(app.getHttpServer())
      .get(`/api/v1/resource-documents/admin/resource/${resourceId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(adminList.body.requirements.complete).toBe(true);

    await request(app.getHttpServer())
      .get(`/api/v1/resource-documents/${documentId}/download`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/api/v1/resource-documents/${documentId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);

    const afterDelete = await request(app.getHttpServer())
      .get(`/api/v1/resource-documents/admin/resource/${resourceId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(afterDelete.body.requirements.missing).toContain(ResourceDocumentType.BACKGROUND_CHECK);

    const audit = await prisma.adminAuditLog.findFirst({
      where: { action: "RESOURCE_DOCUMENT_DELETED", targetId: documentId }
    });
    expect(audit).toBeTruthy();

    await request(app.getHttpServer())
      .delete(`/api/v1/resource-documents/${rcrDocumentId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
  });

  it("parcours formation: 8 modules, quiz, 3 essais, reset admin, réussite et certificat PDF", async () => {
    const resourceToken = await loginAs("RESSOURCE");
    const adminToken = await loginAs("ADMIN");

    const overview = await request(app.getHttpServer())
      .get("/api/v1/training/me")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    expect(overview.body.status).toBe("NOT_STARTED");
    expect(overview.body.lessons).toHaveLength(8);
    expect(overview.body.quizQuestions).toHaveLength(13);
    expect(overview.body.quizQuestions[0].correctIndex).toBeUndefined();
    expect(overview.body.quizQuestions[7].answers).toContain(
      "Ignorer la situation et poursuivre comme si de rien n'était."
    );
    expect(overview.body.quizQuestions[7].answers.join(" ")).not.toContain("DPJ");
    const reminders = await prisma.trainingEmailLog.findMany({
      where: { enrollmentId: overview.body.id },
      orderBy: { scheduledFor: "asc" }
    });
    expect(reminders.map((item) => item.type)).toEqual(["ASSIGNMENT", "DAY_3", "DAY_7", "DAY_14"]);
    expect(
      reminders.map((item) => Math.round((item.scheduledFor.getTime() - reminders[0].scheduledFor.getTime()) / 86_400_000))
    ).toEqual([0, 3, 7, 14]);

    await request(app.getHttpServer())
      .get("/api/v1/training/me/exam")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/v1/training/me/lessons/${overview.body.lessons[0].key}`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/v1/training/me/lessons/${overview.body.lessons[0].key}/complete`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .send({ confirmed: false })
      .expect(400);
    expect(
      await prisma.trainingLessonProgress.count({
        where: { enrollmentId: overview.body.id, completedAt: { not: null } }
      })
    ).toBe(0);

    for (const lesson of overview.body.lessons as { key: string }[]) {
      await request(app.getHttpServer())
        .get(`/api/v1/training/me/lessons/${lesson.key}`)
        .set("Authorization", `Bearer ${resourceToken}`)
        .expect(200);
      await request(app.getHttpServer())
        .patch(`/api/v1/training/me/lessons/${lesson.key}/complete`)
        .set("Authorization", `Bearer ${resourceToken}`)
        .send({ confirmed: true })
        .expect(200);
    }

    const correctAnswers = {
      "3261": 1,
      "3262": 2,
      "3263": 2,
      "3265": 2,
      "3266": 3,
      "3267": 2,
      "3268": 1,
      "3269": 2,
      "3270": 1,
      "3271": 2,
      "3272": 1,
      "3273": 2,
      "3264": 0
    };
    const { "3264": _missingFinalAnswer, ...incompleteAnswers } = correctAnswers;
    await request(app.getHttpServer())
      .post("/api/v1/training/me/quiz/submit")
      .set("Authorization", `Bearer ${resourceToken}`)
      .send({ answers: incompleteAnswers })
      .expect(400);
    expect(
      await prisma.trainingAssessmentAttempt.count({
        where: { enrollmentId: overview.body.id, type: "QUIZ" }
      })
    ).toBe(0);
    await request(app.getHttpServer())
      .get("/api/v1/training/me/certificate")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(404);

    const sevenCorrect = answersWithCorrectCount(correctAnswers, 7);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = await request(app.getHttpServer())
        .post("/api/v1/training/me/quiz/submit")
        .set("Authorization", `Bearer ${resourceToken}`)
        .send({ answers: sevenCorrect })
        .expect(201);
      expect(failed.body.passed).toBe(false);
      expect(failed.body.scorePercent).toBe(54);
      expect(failed.body.attemptsRemaining).toBe(2 - attempt);
      expect(failed.body.feedback).toHaveLength(6);
      expect(failed.body.feedback[0]).not.toHaveProperty("correctIndex");
      expect(failed.body.feedback[0]).not.toHaveProperty("correct");
      expect(failed.body.feedback[0]).not.toHaveProperty("answer");
    }
    const blocked = await request(app.getHttpServer())
      .get("/api/v1/training/me")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    expect(blocked.body.status).toBe("ATTENTION_REQUIRED");

    const reset = await request(app.getHttpServer())
      .post(`/api/v1/training/admin/enrollments/${blocked.body.id}/reset-attempts`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(201);
    expect(reset.body.status).toBe("IN_PROGRESS");

    const eightCorrect = answersWithCorrectCount(correctAnswers, 8);
    const passed = await request(app.getHttpServer())
      .post("/api/v1/training/me/quiz/submit")
      .set("Authorization", `Bearer ${resourceToken}`)
      .send({ answers: eightCorrect })
      .expect(201);
    expect(passed.body.passed).toBe(true);
    expect(passed.body.scorePercent).toBe(62);
    expect(passed.body.correctAnswers).toBe(8);
    expect(passed.body.totalQuestions).toBe(13);
    expect(passed.body.certificateAvailable).toBe(true);

    const completedCourse = await request(app.getHttpServer())
      .get("/api/v1/training/me")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    expect(completedCourse.body.finalResult).toEqual(
      expect.objectContaining({ scorePercent: 62, correctAnswers: 8, totalQuestions: 13 })
    );

    const certificate = await request(app.getHttpServer())
      .get("/api/v1/training/me/certificate")
      .set("Authorization", `Bearer ${resourceToken}`)
      .buffer(true)
      .expect(200);
    expect(certificate.headers["content-type"]).toContain("application/pdf");
    const certificateBuffer = Buffer.from(certificate.body);
    expect(certificateBuffer.subarray(0, 4).toString()).toBe("%PDF");
    const certificateSource = certificateBuffer.toString("latin1");
    expect(certificateSource).toContain("1 1 1 rg 0 0 792 612 re f");
    expect(certificateSource).not.toContain("0.05 0.04 0.12 rg 0 0 792 612 re f");
    expect(certificateSource).toContain("/Subtype /Image");
    expect(certificateSource).toContain("/Sig 6 0 R");
    expect(certificateSource).toContain("Andr\u00e9e Bouchard");

    const stored = await prisma.trainingCertificate.count({ where: { enrollmentId: blocked.body.id } });
    const successEmails = await prisma.trainingEmailLog.count({
      where: { enrollmentId: blocked.body.id, type: "SUCCESS", status: TrainingEmailStatus.PENDING, providerMessageId: null }
    });
    const activeReminders = await prisma.trainingEmailLog.count({
      where: {
        enrollmentId: blocked.body.id,
        type: { in: ["DAY_3", "DAY_7", "DAY_14"] },
        status: { in: ["PENDING", "PROCESSING"] }
      }
    });
    expect(stored).toBe(1);
    expect(successEmails).toBe(1);
    expect(activeReminders).toBe(0);
  }, 30000);

  it("bloque une nouvelle publication tant que la formation n'est pas réussie", async () => {
    const adminToken = await loginAs("ADMIN");
    const user = await prisma.user.create({
      data: {
        email: "formation-gate@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        resourceProfile: {
          create: {
            displayName: "Allié Formation Requise",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["repit"],
            verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
            publishStatus: ResourcePublishStatus.HIDDEN,
            onboardingState: ResourceOnboardingState.PENDING_VERIFICATION,
            contactEmail: "formation-gate@local.test",
            contactPhone: "514-555-1212",
            documents: {
              create: {
                type: ResourceDocumentType.BACKGROUND_CHECK,
                originalName: "background.pdf",
                storedName: "background-test.pdf",
                mimeType: "application/pdf",
                sizeBytes: 12
              }
            },
            trainingEnrollments: { create: { courseVersion: "faba-v1" } }
          }
        }
      },
      include: { resourceProfile: true }
    });

    const response = await request(app.getHttpServer())
      .patch(`/api/v1/profiles/resource/${user.resourceProfile!.id}/moderation`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        verificationStatus: "VERIFIED",
        publishStatus: "PUBLISHED",
        onboardingState: "PUBLISHED"
      })
      .expect(400);
    expect(response.body.message).toContain("formation allié");
  });

  it("rattrape les allies existants une seule fois et sans dupliquer les relances", async () => {
    const trainingService = app.get(TrainingService);
    const legacyUser = await prisma.user.create({
      data: {
        email: "allie-rattrapage@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        resourceProfile: {
          create: {
            displayName: "Allie a rattraper",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["repit"],
            contactEmail: "allie-rattrapage@local.test"
          }
        }
      },
      include: { resourceProfile: true }
    });

    expect(
      await prisma.trainingEnrollment.count({ where: { resourceProfileId: legacyUser.resourceProfile!.id } })
    ).toBe(0);

    await trainingService.backfillExistingAllies();
    const firstEnrollment = await prisma.trainingEnrollment.findFirstOrThrow({
      where: { resourceProfileId: legacyUser.resourceProfile!.id },
      include: { emailLogs: true }
    });
    expect(firstEnrollment.emailLogs).toHaveLength(4);

    const secondRun = await trainingService.backfillExistingAllies();
    expect(secondRun.created).toBe(0);
    expect(
      await prisma.trainingEnrollment.count({ where: { resourceProfileId: legacyUser.resourceProfile!.id } })
    ).toBe(1);
    expect(await prisma.trainingEmailLog.count({ where: { enrollmentId: firstEnrollment.id } })).toBe(4);
  });

  it("remet les anciennes évaluations incomplètes à zéro sans toucher aux certificats existants", async () => {
    const trainingService = app.get(TrainingService);
    const legacyProfile = await prisma.resourceProfile.create({
      data: {
        user: {
          create: {
            email: "ancien-examen@local.test",
            passwordHash: "hash",
            role: Role.RESOURCE,
            status: UserStatus.ACTIVE
          }
        },
        displayName: "Ancien examen",
        postalCode: "H2X1Y4",
        city: "Montreal",
        region: "QC",
        skillsTags: ["repit"],
        trainingEnrollments: {
          create: {
            courseVersion: "faba-v1",
            status: TrainingStatus.ATTENTION_REQUIRED,
            attempts: {
              create: [
                { type: "FORMATIVE", attemptNumber: 1, answers: {}, scorePercent: 100, passed: true },
                { type: "FINAL", attemptNumber: 1, answers: {}, scorePercent: 0, passed: false }
              ]
            },
            emailLogs: {
              create: {
                type: TrainingReminderType.ATTENTION,
                status: TrainingEmailStatus.PENDING,
                scheduledFor: new Date()
              }
            }
          }
        }
      },
      include: { trainingEnrollments: true }
    });

    const passedProfile = await prisma.resourceProfile.create({
      data: {
        user: {
          create: {
            email: "certificat-existant@local.test",
            passwordHash: "hash",
            role: Role.RESOURCE,
            status: UserStatus.ACTIVE
          }
        },
        displayName: "Certificat existant",
        postalCode: "H2X1Y4",
        city: "Montreal",
        region: "QC",
        skillsTags: ["repit"],
        trainingEnrollments: {
          create: {
            courseVersion: "faba-v1",
            status: TrainingStatus.PASSED,
            completedAt: new Date(),
            certificate: {
              create: {
                certificateCode: "FAB-TEST-EXISTANT",
                participantName: "Certificat existant",
                courseTitle: "Formation des Alliés FAB",
                courseVersion: "faba-v1",
                scorePercent: 100
              }
            }
          }
        }
      },
      include: { trainingEnrollments: true }
    });

    expect(await trainingService.normalizeLegacyAssessmentStates()).toBeGreaterThanOrEqual(1);
    const migrated = await prisma.trainingEnrollment.findUniqueOrThrow({
      where: { id: legacyProfile.trainingEnrollments[0].id },
      include: { attempts: true, emailLogs: true }
    });
    expect(migrated.status).toBe(TrainingStatus.IN_PROGRESS);
    expect(migrated.attemptsResetAt).toBeTruthy();
    expect(migrated.attempts).toHaveLength(2);
    expect(migrated.attempts.some((attempt) => attempt.type === "QUIZ")).toBe(false);
    expect(migrated.emailLogs[0].status).toBe(TrainingEmailStatus.SKIPPED);
    expect(await trainingService.normalizeLegacyAssessmentStates()).toBe(0);

    const preserved = await prisma.trainingEnrollment.findUniqueOrThrow({
      where: { id: passedProfile.trainingEnrollments[0].id },
      include: { certificate: true }
    });
    expect(preserved.status).toBe(TrainingStatus.PASSED);
    expect(preserved.certificate?.certificateCode).toBe("FAB-TEST-EXISTANT");
  });

  it("traite J0, J3, J7 et J14 en mode simule sans doublon et ignore J3 apres le debut", async () => {
    const trainingService = app.get(TrainingService);
    await prisma.trainingEmailLog.updateMany({
      where: { status: TrainingEmailStatus.PENDING },
      data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
    });

    const reminderUser = await prisma.user.create({
      data: {
        email: "allie-relances@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        resourceProfile: {
          create: {
            displayName: "Allie Relances",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["repit"],
            contactEmail: "allie-relances@local.test"
          }
        }
      },
      include: { resourceProfile: true }
    });
    const { enrollment } = await trainingService.ensureEnrollment(reminderUser.resourceProfile!.id);
    await prisma.trainingEnrollment.update({
      where: { id: enrollment.id },
      data: { emailAutomationEnabledAt: new Date() }
    });
    await prisma.trainingEmailLog.updateMany({
      where: { enrollmentId: enrollment.id },
      data: { scheduledFor: new Date(Date.now() - 60_000) }
    });

    emailSendMock.mockClear();
    await trainingService.processDueEmails();
    expect(emailSendMock).toHaveBeenCalledTimes(4);
    const sentMessages = emailSendMock.mock.calls as unknown as Array<[{ to: string }]>;
    expect(sentMessages.map(([message]) => message.to)).toEqual([
      "allie-relances@local.test",
      "allie-relances@local.test",
      "allie-relances@local.test",
      "allie-relances@local.test"
    ]);
    expect(
      await prisma.trainingEmailLog.count({
        where: { enrollmentId: enrollment.id, status: TrainingEmailStatus.SENT }
      })
    ).toBe(4);

    await trainingService.processDueEmails();
    expect(emailSendMock).toHaveBeenCalledTimes(4);

    const startedUser = await prisma.user.create({
      data: {
        email: "allie-deja-commence@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        resourceProfile: {
          create: {
            displayName: "Allie Deja Commence",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["repit"],
            contactEmail: "allie-deja-commence@local.test"
          }
        }
      },
      include: { resourceProfile: true }
    });
    const started = await trainingService.ensureEnrollment(startedUser.resourceProfile!.id);
    await prisma.trainingEnrollment.update({
      where: { id: started.enrollment.id },
      data: { emailAutomationEnabledAt: new Date() }
    });
    const startedCourse = await trainingService.getMyCourse(startedUser.id);
    await trainingService.openLesson(startedUser.id, startedCourse.lessons[0].key);
    await prisma.trainingEmailLog.updateMany({
      where: { enrollmentId: started.enrollment.id },
      data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
    });
    await prisma.trainingEmailLog.update({
      where: {
        enrollmentId_type: {
          enrollmentId: started.enrollment.id,
          type: TrainingReminderType.DAY_3
        }
      },
      data: { scheduledFor: new Date(Date.now() - 60_000) }
    });

    await trainingService.processDueEmails();
    expect(emailSendMock).toHaveBeenCalledTimes(4);
    const day3 = await prisma.trainingEmailLog.findUniqueOrThrow({
      where: {
        enrollmentId_type: {
          enrollmentId: started.enrollment.id,
          type: TrainingReminderType.DAY_3
        }
      }
    });
    expect(day3.status).toBe(TrainingEmailStatus.SKIPPED);
  });

  it("garde les relances en attente tant que l'adresse de connexion n'est pas confirmée", async () => {
    const trainingService = app.get(TrainingService);
    await prisma.trainingEmailLog.updateMany({
      where: { status: TrainingEmailStatus.PENDING },
      data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
    });
    const user = await prisma.user.create({
      data: {
        email: "allie-relances-non-verifie@local.test",
        passwordHash: "hash",
        role: Role.RESOURCE,
        status: UserStatus.ACTIVE,
        resourceProfile: {
          create: {
            displayName: "Allié sans courriel vérifié",
            postalCode: "H2X1Y4",
            city: "Montreal",
            region: "QC",
            skillsTags: ["Tutorat"],
            contactEmail: "contact-public@local.test"
          }
        }
      },
      include: { resourceProfile: true }
    });
    const { enrollment } = await trainingService.ensureEnrollment(user.resourceProfile!.id);
    const adminToken = await loginAs("ADMIN");
    await request(app.getHttpServer())
      .post(`/api/v1/training/admin/enrollments/${enrollment.id}/emails/enable`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(400);
    await prisma.trainingEnrollment.update({
      where: { id: enrollment.id },
      data: { emailAutomationEnabledAt: new Date() }
    });
    await prisma.trainingEmailLog.updateMany({
      where: { enrollmentId: enrollment.id },
      data: { scheduledFor: new Date(Date.now() - 60_000) }
    });

    emailSendMock.mockClear();
    await trainingService.processDueEmails();

    expect(emailSendMock).not.toHaveBeenCalled();
    expect(
      await prisma.trainingEmailLog.count({
        where: { enrollmentId: enrollment.id, status: TrainingEmailStatus.PENDING, providerMessageId: null }
      })
    ).toBe(4);
  });

  it("bloque toutes les relances de formation sans bloquer les autres courriels FAB", async () => {
    const trainingService = app.get(TrainingService);
    const configService = app.get(ConfigService);
    const previousEnabled = configService.get<string>("ALLY_TRAINING_EMAILS_ENABLED", "false");
    const previousStartAt = configService.get<string>("ALLY_TRAINING_EMAILS_START_AT", "");
    configService.set("ALLY_TRAINING_EMAILS_ENABLED", "false");
    configService.set("ALLY_TRAINING_EMAILS_START_AT", "");

    try {
      await prisma.trainingEmailLog.updateMany({
        where: { status: TrainingEmailStatus.PENDING },
        data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
      });
      emailSendMock.mockClear();

      await request(app.getHttpServer())
        .post("/api/v1/auth/register")
        .send({
          email: "allie-courriels-pauses@local.test",
          password: "Bienvenue123!",
          role: Role.RESOURCE,
          displayName: "Allie Courriels Pauses",
          postalCode: "H2X1Y4",
          city: "Montreal",
          region: "QC",
          allyType: AllyType.GARDIENS,
          contactPhone: "514-555-1212",
          allyRegistration: validAllyRegistration()
        })
        .expect(201);

      // Les courriels transactionnels normaux (vérification, bienvenue et avis équipe) restent actifs.
      expect(emailSendMock).toHaveBeenCalledTimes(3);
      const enrollment = await prisma.trainingEnrollment.findFirstOrThrow({
        where: { resourceProfile: { user: { email: "allie-courriels-pauses@local.test" } } }
      });
      await prisma.trainingEnrollment.update({
        where: { id: enrollment.id },
        data: { emailAutomationEnabledAt: new Date() }
      });
      await prisma.trainingEmailLog.updateMany({
        where: { enrollmentId: enrollment.id },
        data: { scheduledFor: new Date(Date.now() - 60_000) }
      });

      await trainingService.processDueEmails();
      expect(emailSendMock).toHaveBeenCalledTimes(3);
      expect(
        await prisma.trainingEmailLog.count({
          where: { enrollmentId: enrollment.id, status: TrainingEmailStatus.PENDING, providerMessageId: null }
        })
      ).toBe(4);

      // Même une demande d'activation reste fail-closed sans date ISO valide.
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", "true");
      configService.set("ALLY_TRAINING_EMAILS_START_AT", "");
      await trainingService.processDueEmails();
      expect(emailSendMock).toHaveBeenCalledTimes(3);
      expect(
        await prisma.trainingEmailLog.count({
          where: { enrollmentId: enrollment.id, status: TrainingEmailStatus.PENDING }
        })
      ).toBe(4);
    } finally {
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", previousEnabled);
      configService.set("ALLY_TRAINING_EMAILS_START_AT", previousStartAt);
    }
  });

  it("verrouille les parcours par défaut et active seulement les alliés choisis", async () => {
    const trainingService = app.get(TrainingService);
    const configService = app.get(ConfigService);
    const previousEnabled = configService.get<string>("ALLY_TRAINING_EMAILS_ENABLED", "false");
    const previousStartAt = configService.get<string>("ALLY_TRAINING_EMAILS_START_AT", "");
    configService.set("ALLY_TRAINING_EMAILS_ENABLED", "false");
    configService.set("ALLY_TRAINING_EMAILS_START_AT", "2020-01-01T00:00:00.000Z");

    try {
      await prisma.trainingEmailLog.updateMany({
        where: { status: TrainingEmailStatus.PENDING },
        data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
      });
      const allies = await Promise.all(
        [
          ["allie-individuel-un@local.test", "Allié individuel un"],
          ["allie-individuel-deux@local.test", "Allié individuel deux"]
        ].map(async ([email, displayName]) => {
          const user = await prisma.user.create({
            data: {
              email,
              passwordHash: "hash",
              role: Role.RESOURCE,
              status: UserStatus.ACTIVE,
              emailVerifiedAt: new Date(),
              resourceProfile: {
                create: {
                  displayName,
                  postalCode: "H2X1Y4",
                  city: "Montreal",
                  region: "QC",
                  skillsTags: ["repit"],
                  contactEmail: email
                }
              }
            },
            include: { resourceProfile: true }
          });
          return (await trainingService.ensureEnrollment(user.resourceProfile!.id)).enrollment;
        })
      );
      expect(allies[0].emailAutomationEnabledAt).toBeNull();
      expect(allies[1].emailAutomationEnabledAt).toBeNull();

      await prisma.trainingEmailLog.updateMany({
        where: { enrollmentId: { in: allies.map((item) => item.id) } },
        data: { scheduledFor: new Date(Date.now() - 60_000) }
      });
      emailSendMock.mockClear();
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", "true");
      await trainingService.processDueEmails();
      expect(emailSendMock).not.toHaveBeenCalled();

      const adminToken = await loginAs("ADMIN");
      const resourceToken = await loginAs("RESSOURCE");
      await request(app.getHttpServer())
        .post(`/api/v1/training/admin/enrollments/${allies[0].id}/emails/enable`)
        .set("Authorization", `Bearer ${resourceToken}`)
        .expect(403);

      configService.set("ALLY_TRAINING_EMAILS_ENABLED", "false");
      const enabled = await request(app.getHttpServer())
        .post(`/api/v1/training/admin/enrollments/${allies[0].id}/emails/enable`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(201);
      expect(enabled.body.changed).toBe(true);
      expect(enabled.body.emailAutomationEnabledAt).toEqual(expect.any(String));

      const enabledAgain = await request(app.getHttpServer())
        .post(`/api/v1/training/admin/enrollments/${allies[0].id}/emails/enable`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(201);
      expect(enabledAgain.body).toEqual({
        id: allies[0].id,
        emailAutomationEnabledAt: enabled.body.emailAutomationEnabledAt,
        changed: false
      });
      expect(
        await prisma.adminAuditLog.count({
          where: { targetId: allies[0].id, action: "ALLY_TRAINING_EMAILS_ENABLED" }
        })
      ).toBe(1);

      await trainingService.processDueEmails();
      expect(emailSendMock).not.toHaveBeenCalled();
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", "true");
      await trainingService.processDueEmails();
      expect(emailSendMock).toHaveBeenCalledTimes(1);
      expect(emailSendMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ to: "allie-individuel-un@local.test" })
      );
      expect(
        await prisma.trainingEmailLog.count({
          where: { enrollmentId: allies[1].id, status: TrainingEmailStatus.SENT }
        })
      ).toBe(0);

      const paused = await request(app.getHttpServer())
        .post(`/api/v1/training/admin/enrollments/${allies[0].id}/emails/pause`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(201);
      expect(paused.body).toEqual({ id: allies[0].id, emailAutomationEnabledAt: null, changed: true });
      await prisma.trainingEmailLog.update({
        where: {
          enrollmentId_type: { enrollmentId: allies[0].id, type: TrainingReminderType.DAY_3 }
        },
        data: { scheduledFor: new Date(Date.now() - 60_000) }
      });
      await trainingService.processDueEmails();
      expect(emailSendMock).toHaveBeenCalledTimes(1);

      configService.set("ALLY_TRAINING_EMAILS_ENABLED", "false");
      const reenabled = await request(app.getHttpServer())
        .post(`/api/v1/training/admin/enrollments/${allies[0].id}/emails/enable`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(201);
      expect(reenabled.body.changed).toBe(true);
      const day3 = await prisma.trainingEmailLog.findUniqueOrThrow({
        where: {
          enrollmentId_type: { enrollmentId: allies[0].id, type: TrainingReminderType.DAY_3 }
        }
      });
      expect(day3.status).toBe(TrainingEmailStatus.PENDING);
      expect(day3.scheduledFor.getTime()).toBeGreaterThan(Date.now() + 2 * 24 * 60 * 60_000);

      await request(app.getHttpServer())
        .post(`/api/v1/training/admin/enrollments/${allies[1].id}/emails/enable`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(201);
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", "true");
      await trainingService.processDueEmails();
      expect(emailSendMock).toHaveBeenCalledTimes(2);
      expect(emailSendMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ to: "allie-individuel-deux@local.test" })
      );

      const dashboard = await request(app.getHttpServer())
        .get("/api/v1/training/admin/enrollments?page=1&pageSize=5")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      expect(dashboard.body.emailAutomation).toEqual(
        expect.objectContaining({ individuallyEnabled: expect.any(Number), individuallyLocked: expect.any(Number) })
      );
    } finally {
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", previousEnabled);
      configService.set("ALLY_TRAINING_EMAILS_START_AT", previousStartAt);
    }
  });

  it("recale les relances en attente depuis la date d'activation de facon idempotente", async () => {
    const trainingService = app.get(TrainingService);
    const configService = app.get(ConfigService);
    const previousEnabled = configService.get<string>("ALLY_TRAINING_EMAILS_ENABLED", "false");
    const previousStartAt = configService.get<string>("ALLY_TRAINING_EMAILS_START_AT", "");
    configService.set("ALLY_TRAINING_EMAILS_ENABLED", "false");
    configService.set("ALLY_TRAINING_EMAILS_START_AT", "");

    try {
      const user = await prisma.user.create({
        data: {
          email: "allie-activation@local.test",
          passwordHash: "hash",
          role: Role.RESOURCE,
          status: UserStatus.ACTIVE,
          resourceProfile: {
            create: {
              displayName: "Allie Activation",
              postalCode: "H2X1Y4",
              city: "Montreal",
              region: "QC",
              skillsTags: ["repit"],
              contactEmail: "allie-activation@local.test"
            }
          }
        },
        include: { resourceProfile: true }
      });
      const { enrollment } = await trainingService.ensureEnrollment(user.resourceProfile!.id);
      const startAt = new Date("2035-01-15T14:00:00.000Z");
      await prisma.trainingEnrollment.update({
        where: { id: enrollment.id },
        data: { emailAutomationEnabledAt: new Date("2035-01-01T14:00:00.000Z") }
      });
      configService.set("ALLY_TRAINING_EMAILS_START_AT", startAt.toISOString());

      const first = await trainingService.prepareEmailAutomation();
      expect(first.rescheduled).toBeGreaterThanOrEqual(4);
      const logs = await prisma.trainingEmailLog.findMany({
        where: { enrollmentId: enrollment.id },
        orderBy: { scheduledFor: "asc" }
      });
      expect(logs.map((log) => log.scheduledFor.toISOString())).toEqual([
        "2035-01-15T14:00:00.000Z",
        "2035-01-18T14:00:00.000Z",
        "2035-01-22T14:00:00.000Z",
        "2035-01-29T14:00:00.000Z"
      ]);

      const second = await trainingService.prepareEmailAutomation();
      expect(second.rescheduled).toBe(0);
      expect(await prisma.trainingEmailLog.count({ where: { enrollmentId: enrollment.id } })).toBe(4);
    } finally {
      configService.set("ALLY_TRAINING_EMAILS_ENABLED", previousEnabled);
      configService.set("ALLY_TRAINING_EMAILS_START_AT", previousStartAt);
    }
  });

  it("applique le verrou individuel aux confirmations de réussite et aux avis d'attention", async () => {
    const trainingService = app.get(TrainingService);
    await prisma.trainingEmailLog.updateMany({
      where: { status: TrainingEmailStatus.PENDING },
      data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
    });
    const enrollments = await Promise.all(
      [
        ["allie-succes-active@local.test", "Allié succès actif", TrainingStatus.PASSED, TrainingReminderType.SUCCESS],
        ["allie-attention-active@local.test", "Allié attention actif", TrainingStatus.ATTENTION_REQUIRED, TrainingReminderType.ATTENTION]
      ].map(async ([email, displayName, status, type]) => {
        const user = await prisma.user.create({
          data: {
            email,
            passwordHash: "hash",
            role: Role.RESOURCE,
            status: UserStatus.ACTIVE,
            emailVerifiedAt: new Date(),
            resourceProfile: {
              create: {
                displayName,
                postalCode: "H2X1Y4",
                city: "Montreal",
                region: "QC",
                skillsTags: ["repit"],
                contactEmail: email
              }
            }
          },
          include: { resourceProfile: true }
        });
        const { enrollment } = await trainingService.ensureEnrollment(user.resourceProfile!.id);
        await prisma.trainingEnrollment.update({
          where: { id: enrollment.id },
          data: { status: status as TrainingStatus, emailAutomationEnabledAt: new Date() }
        });
        await prisma.trainingEmailLog.upsert({
          where: { enrollmentId_type: { enrollmentId: enrollment.id, type: type as TrainingReminderType } },
          update: { status: TrainingEmailStatus.PENDING, scheduledFor: new Date(Date.now() - 60_000) },
          create: { enrollmentId: enrollment.id, type: type as TrainingReminderType, scheduledFor: new Date(Date.now() - 60_000) }
        });
        return enrollment.id;
      })
    );

    emailSendMock.mockClear();
    await trainingService.processDueEmails();
    expect(emailSendMock).toHaveBeenCalledTimes(2);
    const recipients = (emailSendMock.mock.calls as unknown as Array<[{ to: string }]>).map(([message]) => message.to);
    expect(recipients).toEqual(expect.arrayContaining(["allie-succes-active@local.test", "notifications@local.test"]));
    expect(
      await prisma.trainingEmailLog.count({
        where: {
          enrollmentId: { in: enrollments },
          type: { in: [TrainingReminderType.SUCCESS, TrainingReminderType.ATTENTION] },
          status: TrainingEmailStatus.SENT
        }
      })
    ).toBe(2);
  });

  it("ne relance pas les parcours reussis ou en attention requise", async () => {
    const trainingService = app.get(TrainingService);
    await prisma.trainingEmailLog.updateMany({
      where: { status: TrainingEmailStatus.PENDING },
      data: { scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60_000) }
    });
    const users = await Promise.all(
      [
        ["allie-passed-sans-relance@local.test", "Allie Passed Sans Relance", TrainingStatus.PASSED],
        ["allie-attention-sans-relance@local.test", "Allie Attention Sans Relance", TrainingStatus.ATTENTION_REQUIRED]
      ].map(async ([email, displayName, status]) => {
        const user = await prisma.user.create({
          data: {
            email,
            passwordHash: "hash",
            role: Role.RESOURCE,
            status: UserStatus.ACTIVE,
            resourceProfile: {
              create: { displayName, postalCode: "H2X1Y4", city: "Montreal", region: "QC", skillsTags: ["repit"], contactEmail: email }
            }
          },
          include: { resourceProfile: true }
        });
        const result = await trainingService.ensureEnrollment(user.resourceProfile!.id);
        await prisma.trainingEnrollment.update({
          where: { id: result.enrollment.id },
          data: { status: status as TrainingStatus, emailAutomationEnabledAt: new Date() }
        });
        await prisma.trainingEmailLog.updateMany({
          where: { enrollmentId: result.enrollment.id },
          data: { scheduledFor: new Date(Date.now() - 60_000) }
        });
        return result.enrollment.id;
      })
    );

    emailSendMock.mockClear();
    await trainingService.processDueEmails();
    expect(emailSendMock).not.toHaveBeenCalled();
    expect(
      await prisma.trainingEmailLog.count({
        where: { enrollmentId: { in: users }, status: TrainingEmailStatus.SKIPPED }
      })
    ).toBe(8);
  });

  it("protege les parcours personnels et reserve le tableau de bord aux administrateurs", async () => {
    const resourceToken = await loginAs("RESSOURCE");
    const familyToken = await loginAs("FAMILLE");
    const adminToken = await loginAs("ADMIN");

    const anonymous = await request(app.getHttpServer()).get("/api/v1/training/me");
    expect([401, 403]).toContain(anonymous.status);
    await request(app.getHttpServer())
      .get("/api/v1/training/me")
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get("/api/v1/training/admin/enrollments")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get("/api/v1/training/admin/enrollments")
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(403);

    const ownCourse = await request(app.getHttpServer())
      .get("/api/v1/training/me")
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(200);
    const ownEnrollment = await prisma.trainingEnrollment.findUniqueOrThrow({
      where: { id: ownCourse.body.id }, include: { resourceProfile: { include: { user: true } } }
    });
    const dashboard = await request(app.getHttpServer())
      .get(`/api/v1/training/admin/enrollments?query=${encodeURIComponent(ownEnrollment.resourceProfile.user.email)}&page=1&pageSize=5`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    expect(dashboard.body.stats).toEqual(
      expect.objectContaining({ NOT_STARTED: expect.any(Number), IN_PROGRESS: expect.any(Number), PASSED: expect.any(Number) })
    );
    expect(dashboard.body.emailAutomation).toEqual(
      expect.objectContaining({ enabled: true, status: "ACTIVE", startAt: expect.any(String) })
    );
    expect(dashboard.body.items.some((item: { id: string }) => item.id === ownCourse.body.id)).toBe(true);

    await request(app.getHttpServer())
      .post(`/api/v1/training/admin/enrollments/${ownCourse.body.id}/reset-attempts`)
      .set("Authorization", `Bearer ${resourceToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/v1/training/admin/enrollments/${ownCourse.body.id}/certificate`)
      .set("Authorization", `Bearer ${familyToken}`)
      .expect(403);
  });

  it("POST /api/v1/maintenance est reserve aux admins et met a jour le statut public", async () => {
    const adminToken = await loginAs("ADMIN");
    const familyToken = await loginAs("FAMILLE");

    await request(app.getHttpServer())
      .post("/api/v1/maintenance")
      .set("Authorization", `Bearer ${familyToken}`)
      .send({ enabled: true })
      .expect(403);

    const enabled = await request(app.getHttpServer())
      .post("/api/v1/maintenance")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ enabled: true })
      .expect(201);
    expect(enabled.body.enabled).toBe(true);

    const status = await request(app.getHttpServer()).get("/api/v1/maintenance/status").expect(200);
    expect(status.body.enabled).toBe(true);

    const disabled = await request(app.getHttpServer())
      .post("/api/v1/maintenance")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ enabled: false })
      .expect(201);
    expect(disabled.body.enabled).toBe(false);
  });

  it("GET /api/v1/dev/email-preview rend les templates connus et refuse les inconnus", async () => {
    const preview = await request(app.getHttpServer())
      .get("/api/v1/dev/email-preview/password-reset")
      .expect(200);

    expect(preview.headers["content-type"]).toContain("text/html");
    expect(preview.text).toContain("reset-password");

    await request(app.getHttpServer()).get("/api/v1/dev/email-preview/inconnu").expect(404);
  });

  async function loginAs(role: "ADMIN" | "FAMILLE" | "RESSOURCE") {
    const res = await request(app.getHttpServer()).post("/api/v1/dev/login-as").send({ role }).expect(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeDefined();
    return res.body.accessToken as string;
  }
});

type MessagingContractExpectation = {
  familyProfileId: string;
  resourceProfileId: string;
  familyDisplayName: string;
  resourceDisplayName: string;
  expectedMessageCount: number;
  privateSentinels: readonly string[];
};

function expectMessagingConversationSummary(payload: unknown, expected: MessagingContractExpectation) {
  expectExactObjectKeys(payload, ["id", "createdAt", "updatedAt", "family", "resource", "messageCount"]);
  const conversation = payload as {
    id: unknown;
    createdAt: unknown;
    updatedAt: unknown;
    family: unknown;
    resource: unknown;
    messageCount: unknown;
  };
  expect(conversation.id).toEqual(expect.any(String));
  expect(conversation.createdAt).toEqual(expect.any(String));
  expect(conversation.updatedAt).toEqual(expect.any(String));
  expect(conversation.messageCount).toBe(expected.expectedMessageCount);
  expectMessagingParticipant(conversation.family, expected.familyProfileId, expected.familyDisplayName);
  expectMessagingParticipant(conversation.resource, expected.resourceProfileId, expected.resourceDisplayName);
  expectSerializedPayloadToExclude(payload, expected.privateSentinels);
}

function expectMessagingConversationDetail(payload: unknown, expected: MessagingContractExpectation) {
  expectExactObjectKeys(payload, ["id", "createdAt", "updatedAt", "family", "resource", "messages"]);
  const conversation = payload as {
    id: unknown;
    createdAt: unknown;
    updatedAt: unknown;
    family: unknown;
    resource: unknown;
    messages: unknown;
  };
  expect(conversation.id).toEqual(expect.any(String));
  expect(conversation.createdAt).toEqual(expect.any(String));
  expect(conversation.updatedAt).toEqual(expect.any(String));
  expectMessagingParticipant(conversation.family, expected.familyProfileId, expected.familyDisplayName);
  expectMessagingParticipant(conversation.resource, expected.resourceProfileId, expected.resourceDisplayName);
  expect(Array.isArray(conversation.messages)).toBe(true);
  expect(conversation.messages).toHaveLength(expected.expectedMessageCount);
  for (const message of conversation.messages as unknown[]) {
    expectExactObjectKeys(message, ["id", "content", "createdAt", "senderRole"]);
    expect((message as { id: unknown }).id).toEqual(expect.any(String));
    expect((message as { content: unknown }).content).toEqual(expect.any(String));
    expect((message as { createdAt: unknown }).createdAt).toEqual(expect.any(String));
    expect([Role.FAMILY, Role.RESOURCE]).toContain((message as { senderRole: unknown }).senderRole);
  }
  expectSerializedPayloadToExclude(payload, expected.privateSentinels);
}

function expectMessagingParticipant(payload: unknown, id: string, displayName: string) {
  expectExactObjectKeys(payload, ["id", "displayName"]);
  expect(payload).toEqual({ id, displayName });
}

function expectMessageWithRole(payload: unknown, content: string, senderRole: Role) {
  const messages = (payload as { messages: Array<{ content: string; senderRole: Role }> }).messages;
  expect(messages.find((message) => message.content === content)).toEqual(
    expect.objectContaining({ content, senderRole })
  );
}

function expectExactObjectKeys(payload: unknown, keys: readonly string[]) {
  expect(payload).not.toBeNull();
  expect(typeof payload).toBe("object");
  expect(Array.isArray(payload)).toBe(false);
  expect(Object.keys(payload as Record<string, unknown>).sort()).toEqual([...keys].sort());
}

function expectSerializedPayloadToExclude(payload: unknown, sentinels: readonly string[]) {
  const serialized = JSON.stringify(payload);
  for (const sentinel of sentinels) {
    expect(serialized).not.toContain(sentinel);
  }
}

function stripeSubscriptionFixture(
  id: string,
  overrides: {
    customerId?: string;
    billingReference?: string;
    status?: Stripe.Subscription.Status;
    canceledAt?: number | null;
    cancelAtPeriodEnd?: boolean;
    cancelAt?: number | null;
    currentPeriodEnd?: number;
    priceId?: string;
  } = {}
): Stripe.Subscription {
  const now = Math.floor(Date.now() / 1000);
  return {
    id,
    object: "subscription",
    customer: overrides.customerId ?? "cus_test_fixture",
    status: overrides.status ?? "active",
    metadata: overrides.billingReference ? { billingReference: overrides.billingReference } : {},
    cancel_at_period_end: overrides.cancelAtPeriodEnd ?? false,
    cancel_at: overrides.cancelAt ?? null,
    canceled_at: overrides.canceledAt ?? null,
    items: {
      object: "list",
      data: [
        {
          id: `si_${id}`,
          object: "subscription_item",
          current_period_start: now,
          current_period_end: overrides.currentPeriodEnd ?? now + 30 * 24 * 60 * 60,
          price: { id: overrides.priceId ?? "price_family_mock" }
        }
      ],
      has_more: false,
      url: "/v1/subscription_items"
    }
  } as unknown as Stripe.Subscription;
}

function stripeEventPayload(id: string, type: string, object: Record<string, unknown>, created?: number): string {
  return JSON.stringify({
    id,
    object: "event",
    api_version: "2026-03-25.dahlia",
    created: created ?? Math.floor(Date.now() / 1000),
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type
  });
}

function refreshTokenFromSetCookie(res: { headers: Record<string, string | string[] | undefined> }): string | null {
  const raw = res.headers["set-cookie"];
  if (!raw) return null;
  const lines = Array.isArray(raw) ? raw : [raw];
  for (const line of lines) {
    const m = /^refresh_token=([^;]+)/.exec(line);
    if (m) return m[1];
  }
  return null;
}

function configureTestEnv() {
  process.env.NODE_ENV = "test";
  process.env.PORT = process.env.PORT ?? "3000";
  process.env.DEV_BYPASS_AUTH = "true";
  process.env.CORS_ORIGINS = "http://localhost:3000";
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? "test_access_secret_123";
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? "test_refresh_secret_123";
  process.env.JWT_ACCESS_EXPIRES_IN = "15m";
  process.env.JWT_REFRESH_EXPIRES_IN = "30d";
  process.env.STRIPE_SECRET_KEY = "sk_test_mock";
  process.env.STRIPE_BILLING_MODE = "TEST";
  process.env.STRIPE_CHECKOUT_ENABLED = "true";
  process.env.STRIPE_TAX_MODE = "AUTOMATIC";
  process.env.STRIPE_FAMILY_SUBSCRIPTION_PRICE_ID = "price_family_mock";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_e2e_stripe";
  process.env.STRIPE_FAMILY_PROMOTION_CODE = "";
  process.env.STRIPE_FAMILY_PROMOTION_CODE_ID = "";
  process.env.STRIPE_RECONCILIATION_INTERVAL_MS = "60000";
  process.env.APP_FRONTEND_URL = "http://localhost:5173";
  process.env.ADMIN_EMAIL = "admin@fab.local";
  process.env.ADMIN_PASSWORD = "ChangeMe123!";
  process.env.NOTIFICATION_EMAIL = "notifications@local.test";
  process.env.ALLY_TRAINING_EMAILS_ENABLED = "true";
  process.env.ALLY_TRAINING_EMAILS_START_AT = "2020-01-01T00:00:00.000Z";
  process.env.RESOURCE_DOCUMENTS_DIR = join(process.cwd(), "tmp", "e2e-resource-documents");
  process.env.DATABASE_URL = withSchema(
    process.env.E2E_DATABASE_URL ??
      normalizeHostDatabaseUrl(
        process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/famille_accueil?schema=public"
      ),
    E2E_SCHEMA
  );
}

function normalizeHostDatabaseUrl(databaseUrl: string) {
  if (process.platform !== "win32") {
    return databaseUrl;
  }

  try {
    const url = new URL(databaseUrl);
    if (url.hostname === "postgres") {
      url.hostname = "localhost";
    }
    return url.toString();
  } catch {
    return databaseUrl;
  }
}

function withSchema(databaseUrl: string, schema: string) {
  if (databaseUrl.includes("schema=")) {
    return databaseUrl.replace(/schema=[^&]+/, `schema=${schema}`);
  }
  const separator = databaseUrl.includes("?") ? "&" : "?";
  return `${databaseUrl}${separator}schema=${schema}`;
}

function answersWithCorrectCount(correctAnswers: Record<string, number>, correctCount: number) {
  return Object.fromEntries(
    Object.entries(correctAnswers).map(([questionId, correctIndex], index) => [
      questionId,
      index < correctCount ? correctIndex : correctIndex === 0 ? 1 : 0
    ])
  );
}

function validAllyRegistration(
  overrides: {
    version?: string;
    hourlyRateSuggested?: string;
    rateType?: "HOURLY" | "FLAT";
    serviceDeliveryMode?: ResourceServiceDeliveryMode;
    repitNuit?: boolean;
    nightlyRateSuggested?: string;
    dailyRateSuggested?: string;
  } = {}
) {
  return {
    version: overrides.version ?? "2025-03-repit-v1",
    section1: {
      sectorServiced: "Montreal",
      streetAddress: "123 rue Test",
      contactEmail: "allie.contact@local.test",
      age18Confirmed: true
    },
    section2: {
      rcrValid: "yes",
      experienceChildren: "1_3",
      experienceParticularNeeds: false,
      experienceFoster: false,
      experienceTrauma: false,
      approachChildren: "Approche calme, fiable et respectueuse avec les enfants."
    },
    section3: {
      repitSoiree: true,
      repitNuit: overrides.repitNuit ?? false,
      repitWeekend: true,
      repitUrgence: false,
      age0_5: false,
      age6_12: true,
      age12p: true,
      maxChildren: "2",
      serviceRadius: "25",
      ...(overrides.serviceDeliveryMode ? { serviceDeliveryMode: overrides.serviceDeliveryMode } : {}),
      rateType: overrides.rateType ?? "HOURLY",
      hourlyRateSuggested: overrides.hourlyRateSuggested ?? "32",
      ...(overrides.nightlyRateSuggested
        ? { nightlyRateSuggested: overrides.nightlyRateSuggested }
        : {}),
      ...(overrides.dailyRateSuggested
        ? { dailyRateSuggested: overrides.dailyRateSuggested }
        : {}),
      dispoSemaine: true,
      dispoSoir: true,
      dispoWeekend: true,
      dispoFlexible: false
    },
    section4: {
      canProvideBackgroundCheck: true,
      canProvideTwoRefs: true,
      canProvideRcrProof: true,
      declNoBan: true,
      declNoInvestigation: true,
      declFalseStatement: true,
      declInfoAccurate: true,
      declIntermediary: true,
      declFinancialDirect: true,
      declProfileVisible: true
    }
  };
}

async function cleanDatabase(prisma: PrismaService) {
  await prisma.resourceDocument.deleteMany();
  await prisma.message.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.stripeWebhookEvent.deleteMany();
  await prisma.stripeCheckoutSession.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.familyStripeCustomer.deleteMany();
  await prisma.passwordResetToken.deleteMany();
  await prisma.adminAuditLog.deleteMany();
  await prisma.familyProfile.deleteMany();
  await prisma.resourceProfile.deleteMany();
  await prisma.user.deleteMany();
  await prisma.maintenanceState.deleteMany();
}

async function seedDevUsers(prisma: PrismaService) {
  await prisma.user.create({
    data: {
      email: "admin@local.test",
      passwordHash: "hash",
      role: Role.ADMIN,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date()
    }
  });

  const familyUser = await prisma.user.create({
    data: {
      email: "famille@local.test",
      passwordHash: "hash",
      role: Role.FAMILY,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
      familyProfile: {
        create: {
          displayName: "Famille Locale",
          postalCode: "H2X1Y4",
          city: "Montreal",
          region: "QC",
          bio: "Profile e2e",
          needsTags: ["repit"],
          isInternalTest: true
        }
      }
    }
  });

  await prisma.subscription.create({
    data: {
      userId: familyUser.id,
      status: SubscriptionStatus.ACTIVE,
      environment: StripeEnvironment.TEST,
      stripeCustomerId: "cus_seed_family",
      stripeSubscriptionId: "sub_seed_family",
      stripePriceId: "price_family_mock",
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    }
  });

  await prisma.user.create({
    data: {
      email: "ressource@local.test",
      passwordHash: "hash",
      role: Role.RESOURCE,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
      resourceProfile: {
        create: {
          displayName: "Ressource Locale",
          postalCode: "H2X1Y4",
          city: "Montreal",
          region: "QC",
          bio: "Profile e2e",
          skillsTags: ["Tutorat", "transport", "repit"],
          hourlyRate: 30,
          verificationStatus: ResourceVerificationStatus.VERIFIED,
          publishStatus: ResourcePublishStatus.PUBLISHED,
          onboardingState: ResourceOnboardingState.PUBLISHED,
          contactEmail: "ressource@local.test",
          contactPhone: "514-555-0000"
        }
      }
    }
  });

  return {
    familyUserId: familyUser.id
  };
}
