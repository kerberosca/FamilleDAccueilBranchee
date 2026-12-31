import { ConfigService } from "@nestjs/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildFabEmail } from "../src/modules/email/fab-email.templates";
import { buildFamilyBillingEmail } from "../src/modules/email/billing-email.templates";
import { logoCid } from "../src/modules/email/email-logo";
import { EmailService } from "../src/modules/email/email.service";

const mockSend = jest.fn().mockResolvedValue({ data: { id: "local-only" }, error: null });
jest.mock("resend", () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));
const frontendUrl = "https://familledaccueilbranchee.ca";
const message = { title: "Les nouvelles FAB", intro: "Merci de votre inscription", frontendUrl };

describe("Logo dans les courriels FAB", () => {
  it("associe le CID du gabarit général et de la facturation au même PNG", async () => {
    const service = new EmailService(
      new ConfigService({ RESEND_API_KEY: "simulated-only", EMAIL_DELIVERY_MODE: "live" })
    );
    for (const html of [
      buildFabEmail(message),
      buildFamilyBillingEmail({
        kind: "PAYMENT_RECEIPT",
        amount: 1900,
        currency: "cad",
        accountUrl: frontendUrl + "/me"
      }).html
    ]) {
      await service.send({ to: "essai@local.test", subject: "Essai", html });
      const mail = mockSend.mock.calls[mockSend.mock.calls.length - 1][0];
      expect(html).not.toContain("data:image");
      expect(html).toContain('src="' + logoCid + '"');
      expect(mail.attachments).toHaveLength(1);
      const logo = mail.attachments[0];
      expect("cid:" + logo.contentId).toBe(logoCid);
      expect(logo.contentType).toBe("image/png");
      expect(logo.content.readUInt32BE(16)).toBe(112);
      expect(logo.content.subarray(-8).toString("hex")).toBe("49454e44ae426082");
      expect(
        logo.content.equals(readFileSync(join(__dirname, "../frontend/public/images/logo-courriel.png")))
      ).toBe(true);
    }
  });

  it("utilise une adresse publique pour les campagnes diffusées sans pièce jointe", () => {
    const html = buildFabEmail({ ...message, broadcast: true });
    expect(html).toContain('src="https://familledaccueilbranchee.ca/images/logo-courriel.png"');
    expect(html).not.toMatch(/data:image|src="cid:/);
  });
});
