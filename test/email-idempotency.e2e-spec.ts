import { ConfigService } from "@nestjs/config";
import { Logger } from "@nestjs/common";
import { EmailService } from "../src/modules/email/email.service";

const providerSend = jest.fn();
jest.mock("resend", () => ({ Resend: jest.fn().mockImplementation(() => ({ emails: { send: providerSend } })) }));

describe("Envoi confidentiel et idempotent des courriels financiers", () => {
  const payload = { to: "recipient@example.test", subject: "Donnée financière privée", html: "<p>Contenu confidentiel</p>", idempotencyKey: "fab-billing/LIVE/example", sensitive: true };
  const config = (extra = {}) => new ConfigService({ RESEND_API_KEY: "re_example_not_a_real_key", EMAIL_FROM: "FAB <sender@example.test>", EMAIL_DELIVERY_MODE: "live", ...extra });
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let debug: jest.SpyInstance;
  beforeEach(() => {
    providerSend.mockReset();
    log = jest.spyOn(Logger.prototype, "log").mockImplementation();
    warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    debug = jest.spyOn(Logger.prototype, "debug").mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const expectNoPrivateLogs = () => {
    const output = JSON.stringify([...log.mock.calls, ...warn.mock.calls, ...debug.mock.calls]);
    for (const value of [payload.to, payload.subject, payload.html, "provider secret"]) expect(output).not.toContain(value);
  };

  it("transmet une clé stable au fournisseur et retourne la preuve d’acceptation", async () => {
    providerSend.mockResolvedValue({ data: { id: "provider_example" }, error: null });
    const result = await new EmailService(config()).send(payload);
    expect(providerSend).toHaveBeenCalledWith({ from: "FAB <sender@example.test>", to: [payload.to], subject: payload.subject, html: payload.html }, { idempotencyKey: payload.idempotencyKey });
    expect(result).toEqual({ ok: true, delivered: true, messageId: "provider_example" });
    expectNoPrivateLogs();
  });

  it("une simulation ne prétend pas avoir livré un courriel", async () => {
    const result = await new EmailService(config({ EMAIL_DELIVERY_MODE: "log" })).send(payload);
    expect(result).toEqual({ ok: true, delivered: false });
    expect(providerSend).not.toHaveBeenCalled();
    expectNoPrivateLogs();
  });

  it("la liste de tests bloque les autres destinataires", async () => {
    const result = await new EmailService(config({ EMAIL_DELIVERY_MODE: "allowlist", EMAIL_ALLOWLIST: "allowed@example.test" })).send(payload);
    expect(result.delivered).toBe(false);
    expect(providerSend).not.toHaveBeenCalled();
    expectNoPrivateLogs();
  });

  it("un fournisseur absent en production reste un échec pouvant être repris", async () => {
    const result = await new EmailService(config({ RESEND_API_KEY: "" })).send(payload);
    expect(result).toEqual({ ok: false, delivered: false, error: "email_provider_not_configured" });
    expect(providerSend).not.toHaveBeenCalled();
    expectNoPrivateLogs();
  });

  it.each(["rejected", "exception", "empty"])("retourne un échec sûr après une réponse %s", async (mode) => {
    if (mode === "exception") providerSend.mockRejectedValue(new Error("provider secret"));
    else providerSend.mockResolvedValue(mode === "rejected" ? { data: null, error: { message: "provider secret" } } : { data: null, error: null });
    const result = await new EmailService(config()).send(payload);
    expect(result.ok).toBe(false);
    expect(result.delivered).toBe(false);
    expect(result.error).not.toContain("provider secret");
    expectNoPrivateLogs();
  });

  it("refuse une clé contenant une injection d’en-tête", async () => {
    const result = await new EmailService(config()).send({ ...payload, idempotencyKey: "bad\r\nInjected: value" });
    expect(result.error).toBe("email_idempotency_key_invalid");
    expect(providerSend).not.toHaveBeenCalled();
  });
});
