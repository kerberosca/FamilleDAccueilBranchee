import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { AllyDraftService } from "../src/modules/auth/ally-draft.service";
import { AuthService } from "../src/modules/auth/auth.service";
import { EmailService } from "../src/modules/email/email.service";
import { PrismaService } from "../src/prisma/prisma.service";

const mockSend = jest.fn();
jest.mock("resend", () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));

const email = "famille@example.invalid";
const payload = { to: email, subject: "Notification", html: "<p>Test local</p>" };
const settings = (values: Record<string, string> = {}) => new ConfigService({
  NODE_ENV: "production", CLIENT_EMAILS_GO_LIVE_AT: "", APP_FRONTEND_URL: "https://fab.example.invalid",
  EMAIL_DELIVERY_MODE: "live", RESEND_API_KEY: "simulation", ...values
});

describe("Pause avant le feu vert des envois directs", () => {
  beforeEach(() => mockSend.mockReset().mockResolvedValue({ data: { id: "simule" }, error: null }));

  it("laisse passer les liens de confirmation famille, candidature et récupération de compte", async () => {
    const user = { id: "famille", email, status: "ACTIVE" };
    const db = {
      user: { findUnique: jest.fn().mockResolvedValueOnce(user).mockResolvedValueOnce(user).mockResolvedValue(null) },
      passwordResetToken: { create: jest.fn() },
      emailVerificationToken: { upsert: jest.fn() },
      allyDraftInvite: { upsert: jest.fn() }
    };
    const mod = await Test.createTestingModule({
      providers: [EmailService, AuthService, AllyDraftService, { provide: ConfigService, useValue: settings() },
        { provide: PrismaService, useValue: db }]
    }).useMocker(() => ({})).compile();
    try {
      const auth = mod.get(AuthService);
      await auth.resendEmailVerification(user.id);
      await auth.requestPasswordReset(email);
      await mod.get(AllyDraftService).invite(email);
      expect(mockSend.mock.calls.map(([message]) => message.subject)).toEqual([
        "Confirmez votre adresse de connexion FAB",
        "Réinitialisation de votre mot de passe",
        "Confirmez votre courriel pour commencer votre candidature FAB"
      ]);
    } finally {
      await mod.close();
    }
  });

  it.each(["", "2026-02-30T12:00:00Z", "2035-12-31T12:00:00Z", "hier"])(
    "bloque un envoi ordinaire même avec un objet de confirmation (%s)", async date => {
      const service = new EmailService(settings({ CLIENT_EMAILS_GO_LIVE_AT: date }));
      const message = { ...payload, subject: "Confirmez votre adresse de connexion FAB" };
      await expect(service.send(message)).resolves.toEqual({ ok: false, error: "client_delivery_paused", delivered: false });
      expect(mockSend).not.toHaveBeenCalled();
    }
  );

  it("maintient la liste autorisée pour une demande de confirmation pendant la pause", async () => {
    const service = new EmailService(settings({ EMAIL_DELIVERY_MODE: "allowlist", EMAIL_ALLOWLIST: "test@example.invalid" }));
    await expect(service.send({ ...payload, purpose: "email-verification" })).resolves.toMatchObject({ delivered: false });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("autorise un nouvel avis après le feu vert", async () => {
    const service = new EmailService(settings({ CLIENT_EMAILS_GO_LIVE_AT: "2025-01-01T00:00:00Z" }));
    await expect(service.send(payload)).resolves.toMatchObject({ ok: true, delivered: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});
