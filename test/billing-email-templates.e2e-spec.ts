import { buildFamilyBillingEmail, FamilyBillingEmailInput, FamilyBillingEmailKind } from "../src/modules/email/billing-email.templates";

const receipt: FamilyBillingEmailInput = {
  kind: "PAYMENT_RECEIPT", displayName: "Camille", accountUrl: "https://familledaccueilbranchee.ca/me",
  amount: 5748, subtotalAmount: 5999, discountAmount: 1000, taxAmount: 749, currency: "cad",
  invoiceNumber: "FAB-EXEMPLE-001", hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_example/example",
  periodEnd: "2027-01-11T18:00:00.000Z"
};

describe("Courriels financiers FAB", () => {
  it("présente les montants exacts de la facture après rabais et taxes", () => {
    const result = buildFamilyBillingEmail(receipt);
    expect(result.subject).toBe("FAB — Votre reçu de paiement");
    for (const amount of ["57,48 $ CAD", "59,99 $ CAD", "10,00 $ CAD", "7,49 $ CAD"]) expect(result.html).toContain(amount);
    expect(result.html).toContain("11 janvier 2027");
    expect(result.html).toContain('href="https://invoice.stripe.com/i/acct_example/example"');
    expect(result.html).toContain("Consulter ma facture");
    expect(result.html).not.toContain("[APERÇU]");
  });

  it("ne remplace pas le montant réel par le prix catalogue", () => {
    const result = buildFamilyBillingEmail({ ...receipt, amount: 1234, subtotalAmount: undefined, taxAmount: undefined, discountAmount: undefined });
    expect(result.html).toContain("12,34 $ CAD");
    expect(result.html).not.toContain("59,99");
  });

  it("affiche une facture de zéro sans inventer de paiement par carte", () => {
    const result = buildFamilyBillingEmail({ ...receipt, amount: 0 });
    expect(result.html).toContain("0,00 $ CAD");
    expect(result.html).not.toContain("carte débitée");
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("refuse le montant invalide %s", (amount) => {
    expect(() => buildFamilyBillingEmail({ ...receipt, amount })).toThrow("billing_email_amount_invalid");
  });

  it("refuse une devise autre que celle de l’offre FAB", () => {
    expect(() => buildFamilyBillingEmail({ ...receipt, currency: "USD" })).toThrow("billing_email_amount_invalid");
  });

  it("échappe le nom et le numéro de facture", () => {
    const result = buildFamilyBillingEmail({ ...receipt, displayName: '<script>alert("x")</script>', invoiceNumber: '<img src=x onerror="bad">' });
    expect(result.html).not.toContain("<script>");
    expect(result.html).not.toContain('<img src=x');
    expect(result.html).toContain("&lt;script&gt;");
    expect(result.subject).not.toContain("alert");
  });

  it.each([
    "javascript:alert(1)", "http://invoice.stripe.com/i/x", "https://invoice.stripe.com.evil.example/i/x",
    "https://evil.example/i/x", "https://user:secret@invoice.stripe.com/i/x", "https://invoice.stripe.com/redirect?url=elsewhere",
    "https://invoice.stripe.com/i/x\r\nInjected: value"
  ])("remplace un lien de facture non autorisé par le compte FAB", (hostedInvoiceUrl) => {
    const result = buildFamilyBillingEmail({ ...receipt, hostedInvoiceUrl });
    expect(result.html).toContain('href="https://familledaccueilbranchee.ca/me"');
    expect(result.html).not.toContain("Consulter ma facture");
    expect(result.html).not.toContain("evil.example");
    expect(result.html).not.toContain("javascript:");
  });

  it.each(["https://evil.example/me", "javascript:alert(1)", "https://familledaccueilbranchee.ca/redirect", "https://u:p@familledaccueilbranchee.ca/me"])("refuse un compte FAB non autorisé", (accountUrl) => {
    expect(() => buildFamilyBillingEmail({ ...receipt, accountUrl })).toThrow();
  });

  it("ne transporte aucun paramètre de redirection du lien du compte", () => {
    expect(buildFamilyBillingEmail({ ...receipt, accountUrl: "https://familledaccueilbranchee.ca/me?redirect=secret#token" }).html).not.toContain("secret");
  });

  it.each<FamilyBillingEmailKind>(["PAYMENT_RECEIPT", "PAYMENT_FAILED", "CANCELLATION_SCHEDULED", "SUBSCRIPTION_CANCELED", "REFUND_RECEIPT"])("fournit une mise en page mobile et un lien de gestion pour %s", (kind) => {
    const result = buildFamilyBillingEmail({ ...receipt, kind });
    expect(result.html).toContain('@media only screen and (max-width:480px)');
    expect(result.html).toContain('role="presentation"');
    expect(result.html).toContain("Gérer mon abonnement et mes factures");
    expect(result.html).not.toContain("stripe.local");
    expect(result.subject).not.toMatch(/[\r\n]/);
  });

  it("annonce l’arrêt du renouvellement sans promettre un accès si le paiement est en retard", () => {
    const result = buildFamilyBillingEmail({ ...receipt, kind: "CANCELLATION_SCHEDULED" });
    expect(result.html).toContain("11 janvier 2027");
    expect(result.html).toContain("Votre abonnement ne sera pas renouvelé");
    expect(result.html).not.toContain("Renouvellement automatique");
    expect(result.html).not.toContain("Vous conservez votre accès");
  });

  it("identifie clairement un aperçu sans paiement réel", () => {
    const result = buildFamilyBillingEmail({ ...receipt, preview: true });
    expect(result.subject).toContain("[APERÇU]");
    expect(result.html).toContain("Montants fictifs. Aucun paiement n’a été effectué.");
  });
});
