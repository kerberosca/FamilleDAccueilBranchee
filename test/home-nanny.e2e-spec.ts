import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { ResourceProfile, Role, StripeEnvironment, SubscriptionStatus, UserStatus } from "@prisma/client";
import request from "supertest";
import { setupApp } from "../src/app.setup";
import { JwtStrategy } from "../src/modules/auth/jwt.strategy";
import { SubscriptionAccessService } from "../src/modules/billing/subscription-access.service";
import { HomeNannyService } from "../src/modules/search/home-nanny.service";
import { SearchController } from "../src/modules/search/search.controller";
import { SearchService } from "../src/modules/search/search.service";
import { PrismaService } from "../src/prisma/prisma.service";

const CONTACT_EMAIL = "recrutement@example.test";
const CONTACT_PHONE = "+1 (514) 555-0100";
const ACCESS_SECRET = "home-nanny-test-access-secret";

describe("Home Nanny — recherche et droits d'accès", () => {
  let app: INestApplication;
  let jwt: JwtService;
  let config: ConfigService;
  let resources: ResourceProfile[];
  const users = new Map<string, { role: Role; status: UserStatus; email: string; internal: boolean }>();
  const subscriptions = new Map<string, {
    environment: StripeEnvironment;
    status: SubscriptionStatus;
    currentPeriodEnd: Date;
  }>();

  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        const user = users.get(where.id);
        return user ? {
          ...user,
          familyProfile: user.role === Role.FAMILY ? { id: `profile-${where.id}` } : null,
          resourceProfile: user.role === Role.RESOURCE ? { id: `profile-${where.id}` } : null
        } : null;
      })
    },
    familyProfile: {
      findUnique: jest.fn(async ({ where }: { where: { userId: string } }) => {
        const user = users.get(where.userId);
        return user?.role === Role.FAMILY
          ? { isInternalTest: user.internal, user: { email: user.email } }
          : null;
      })
    },
    subscription: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string; environment: StripeEnvironment } }) => {
        const subscription = subscriptions.get(where.userId);
        return subscription?.environment === where.environment ? subscription : null;
      })
    },
    resourceProfile: { findMany: jest.fn(async () => resources) }
  };

  beforeAll(async () => {
    config = new ConfigService({
      JWT_ACCESS_SECRET: ACCESS_SECRET,
      CORS_ORIGINS: "http://localhost:3002",
      DEMO_MODE: "false",
      HOME_NANNY_ENABLED: "true",
      HOME_NANNY_CONTACT_EMAIL: CONTACT_EMAIL,
      HOME_NANNY_CONTACT_PHONE: CONTACT_PHONE,
      STRIPE_BILLING_MODE: "DISABLED",
      STRIPE_CHECKOUT_ENABLED: "false"
    });
    const fixture = await Test.createTestingModule({
      imports: [PassportModule, JwtModule.register({ secret: ACCESS_SECRET })],
      controllers: [SearchController],
      providers: [
        JwtStrategy,
        SearchService,
        HomeNannyService,
        SubscriptionAccessService,
        { provide: ConfigService, useValue: config },
        { provide: PrismaService, useValue: prisma }
      ]
    }).compile();
    app = fixture.createNestApplication();
    setupApp(app);
    await app.init();
    jwt = fixture.get(JwtService);
  });

  beforeEach(() => {
    users.clear();
    subscriptions.clear();
    resources = [];
    config.set("DEMO_MODE", "false");
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app?.close();
  });

  function family(
    status?: SubscriptionStatus,
    options: { internal?: boolean; environment?: StripeEnvironment; expired?: boolean; email?: string } = {}
  ) {
    const id = "family-search";
    users.set(id, {
      role: Role.FAMILY,
      status: UserStatus.ACTIVE,
      email: options.email ?? "famille@example.test",
      internal: options.internal ?? false
    });
    if (status) {
      subscriptions.set(id, {
        environment: options.environment ?? StripeEnvironment.LIVE,
        status,
        currentPeriodEnd: new Date(Date.now() + (options.expired ? -60_000 : 86_400_000))
      });
    }
    return jwt.sign({ sub: id, role: Role.FAMILY, status: UserStatus.ACTIVE, email: "famille@example.test" });
  }

  function search(token?: string, query = "postalCode=H2X1Y4") {
    const req = request(app.getHttpServer()).get(`/api/v1/search/resources?${query}`);
    return token ? req.set("Authorization", `Bearer ${token}`) : req;
  }

  function expectNoContacts(body: unknown) {
    expect(JSON.stringify(body)).not.toContain(CONTACT_EMAIL);
    expect(JSON.stringify(body)).not.toContain(CONTACT_PHONE);
  }

  it("propose le service verrouillé à un visiteur sans publier les coordonnées", async () => {
    const response = await search().set("Origin", "http://localhost:3002").expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
    expectNoContacts(response.body);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers.vary).toContain("Authorization");
    expect(response.headers.vary).toContain("Origin");
  });

  it("garde les coordonnées verrouillées sans abonnement", async () => {
    const response = await search(family()).expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
    expectNoContacts(response.body);
  });

  it.each([
    SubscriptionStatus.INACTIVE,
    SubscriptionStatus.INCOMPLETE,
    SubscriptionStatus.INCOMPLETE_EXPIRED,
    SubscriptionStatus.PAST_DUE,
    SubscriptionStatus.UNPAID,
    SubscriptionStatus.CANCELED,
    SubscriptionStatus.PAUSED
  ])("ne publie pas les coordonnées pour un abonnement %s", async (status) => {
    const response = await search(family(status)).expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
    expectNoContacts(response.body);
  });

  it.each([SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING])(
    "affiche les coordonnées à une famille %s même lorsque les nouveaux paiements sont fermés",
    async (status) => {
      const response = await search(family(status)).expect(200);
      expect(response.body.homeNanny).toEqual({
        state: "AVAILABLE",
        contactEmail: CONTACT_EMAIL,
        contactPhone: CONTACT_PHONE
      });
      expect(response.body.limitedPreview).toBe(false);
    }
  );

  it("refuse un abonnement actif dont la période est expirée", async () => {
    const response = await search(family(SubscriptionStatus.ACTIVE, { expired: true })).expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
    expectNoContacts(response.body);
  });

  it("refuse un ancien abonnement LEGACY", async () => {
    const response = await search(family(SubscriptionStatus.ACTIVE, { environment: StripeEnvironment.LEGACY })).expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
    expectNoContacts(response.body);
  });

  it("autorise les essais internes avec un abonnement TEST et des coordonnées fictives", async () => {
    const response = await search(family(SubscriptionStatus.ACTIVE, {
      internal: true,
      environment: StripeEnvironment.TEST
    })).expect(200);
    expect(response.body.homeNanny.state).toBe("AVAILABLE");
  });

  it.each([
    { internal: false, environment: StripeEnvironment.TEST },
    { internal: true, environment: StripeEnvironment.LIVE }
  ])("ne mélange pas les abonnements TEST et LIVE (%j)", async (options) => {
    const response = await search(family(SubscriptionStatus.ACTIVE, options)).expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
    expectNoContacts(response.body);
  });

  it.each([Role.RESOURCE, Role.ADMIN])("ne propose pas Home Nanny au rôle actif %s", async (role) => {
    users.set("other", { role, status: UserStatus.ACTIVE, email: "autre@example.test", internal: false });
    const token = jwt.sign({ sub: "other", role, status: UserStatus.ACTIVE, email: "autre@example.test" });
    const response = await search(token).expect(200);
    expect(response.body.homeNanny).toBeNull();
    expectNoContacts(response.body);
  });

  it("retourne 401 pour permettre le renouvellement d'un jeton expiré", async () => {
    family(SubscriptionStatus.ACTIVE);
    const token = jwt.sign({ sub: "family-search", role: Role.FAMILY }, { expiresIn: -1 });
    const response = await search(token).expect(401);
    expect(response.body.message).toBe("Votre session est invalide ou a expiré.");
    expectNoContacts(response.body);
  });

  it.each(["jeton-invalide", "header.invalid.signature"])("retourne 401 pour un jeton fourni invalide (%s)", async (token) => {
    const response = await search(token).expect(401);
    expect(response.body.message).toBe("Votre session est invalide ou a expiré.");
    expectNoContacts(response.body);
  });

  it("refuse la session fournie d'un compte banni sans revenir à un aperçu anonyme", async () => {
    const token = family(SubscriptionStatus.ACTIVE);
    users.get("family-search")!.status = UserStatus.BANNED;
    const response = await search(token).expect(401);
    expect(response.body.message).toBe("Votre session est invalide ou a expiré.");
    expectNoContacts(response.body);
  });

  it("refuse un jeton signé dont le compte n'existe plus", async () => {
    const token = family(SubscriptionStatus.ACTIVE);
    users.delete("family-search");
    const response = await search(token).expect(401);
    expect(response.body.message).toBe("Votre session est invalide ou a expiré.");
    expectNoContacts(response.body);
  });

  it("désactive le service dans la démonstration, même pour un visiteur premium fictif", async () => {
    config.set("DEMO_MODE", "true");
    const token = family(SubscriptionStatus.ACTIVE, { internal: true, email: "visiteur-abc123@demo.invalid" });
    const response = await search(token).expect(200);
    expect(response.body.homeNanny).toBeNull();
    expectNoContacts(response.body);
  });

  it("propose aussi le service après une recherche à distance sans résultat", async () => {
    const response = await search(undefined, "postalCode=G1V2M2&deliveryMode=REMOTE").expect(200);
    expect(response.body.homeNanny).toEqual({ state: "LOCKED" });
  });

  it("ne confond pas une page hors limites avec une recherche sans résultat", async () => {
    resources = [{ id: "ally", skillsTags: ["tutorat"] } as ResourceProfile];
    const token = family(SubscriptionStatus.ACTIVE);
    const first = await search(token).expect(200);
    expect(first.body.homeNanny).toBeNull();
    const second = await search(token, "postalCode=H2X1Y4&page=2").expect(200);
    expect(second.body.totalFound).toBe(1);
    expect(second.body.results).toEqual([]);
    expect(second.body.homeNanny).toBeNull();
    expectNoContacts(second.body);
  });
});

describe("Configuration Home Nanny", () => {
  it("reste désactivé par défaut sans coordonnées", () => {
    const service = new HomeNannyService(new ConfigService({}));
    expect(service.forSearch(0, undefined, false)).toBeNull();
  });

  it.each([
    { HOME_NANNY_ENABLED: "true" },
    { HOME_NANNY_ENABLED: "true", HOME_NANNY_CONTACT_EMAIL: "invalide" },
    { HOME_NANNY_ENABLED: "true", HOME_NANNY_CONTACT_PHONE: "javascript:1234567" },
    { HOME_NANNY_ENABLED: "true", HOME_NANNY_CONTACT_PHONE: "123" },
    { HOME_NANNY_ENABLED: "true", HOME_NANNY_CONTACT_EMAIL: "  ", HOME_NANNY_CONTACT_PHONE: "  " }
  ])("refuse d'activer le service avec une configuration invalide (%j)", (values) => {
    expect(() => new HomeNannyService(new ConfigService(values))).toThrow("Configuration Home Nanny invalide");
  });

  it.each([
    { HOME_NANNY_CONTACT_EMAIL: CONTACT_EMAIL },
    { HOME_NANNY_CONTACT_PHONE: CONTACT_PHONE }
  ])("accepte une seule coordonnée valide (%j)", (contact) => {
    expect(() => new HomeNannyService(new ConfigService({ HOME_NANNY_ENABLED: "true", ...contact }))).not.toThrow();
  });
});
