import { expect, test, type Page, type Route } from "@playwright/test";

const FAMILY_TOKEN = `header.${Buffer.from(JSON.stringify({ sub: "family-promotion-ui", role: "FAMILY", status: "ACTIVE" })).toString("base64url")}.signature`;
const FIELD_LABEL = "Code promotionnel (facultatif)";

type OfferOptions = {
  available?: boolean;
  promotionCodeAvailable?: boolean;
  publicState?: "OPEN" | "PREPARATORY";
  subscriptionStatus?: "INACTIVE" | "ACTIVE" | "CANCELED";
  cancellationScheduled?: boolean;
  checkout?: (route: Route, attempt: number) => Promise<void>;
};

async function mockBilling(page: Page, baseURL: string, options: OfferOptions = {}) {
  const checkoutBodies: unknown[] = [];
  await page.addInitScript(() => localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/auth/refresh")) return route.fulfill({ json: { accessToken: FAMILY_TOKEN } });
    if (path.endsWith("/maintenance/status")) return route.fulfill({ json: { enabled: false } });
    if (path.endsWith("/users/me")) return route.fulfill({ json: {
      id: "family-promotion-ui", email: "promotion-ui@example.test", emailVerifiedAt: "2026-12-01T00:00:00.000Z",
      role: "FAMILY", status: "ACTIVE", availableRoles: ["FAMILY"]
    } });
    if (path.endsWith("/profiles/me")) return route.fulfill({ json: {
      id: "family-profile-promotion-ui", userId: "family-promotion-ui", displayName: "Famille promotion UI",
      postalCode: "H2X1Y4", city: "Montréal", region: "QC", needsTags: []
    } });
    if (path.endsWith("/billing/family/readiness")) return route.fulfill({ json: { state: options.publicState ?? "OPEN" } });
    if (path.endsWith("/billing/family/offer")) return route.fulfill({ json: {
      available: options.available ?? true, amount: 5999, currency: "CAD", interval: "month", taxes: "AUTOMATIC",
      publicState: options.publicState ?? "OPEN", reason: options.available === false ? "Le paiement est temporairement fermé." : null,
      ...(options.promotionCodeAvailable === undefined ? {} : { promotionCodeAvailable: options.promotionCodeAvailable })
    } });
    if (path.endsWith("/billing/family/subscription")) return route.fulfill({ json: {
      status: options.subscriptionStatus ?? "INACTIVE",
      currentPeriodEnd: options.cancellationScheduled ? "2030-01-15T12:00:00Z" : null,
      cancelAtPeriodEnd: options.cancellationScheduled ?? false,
      canManage: options.subscriptionStatus === "ACTIVE", hasPremiumAccess: options.subscriptionStatus === "ACTIVE", needsAdminReview: false
    } });
    if (path.endsWith("/billing/family/checkout-session")) {
      checkoutBodies.push(request.postData() ? request.postDataJSON() : null);
      return options.checkout
        ? options.checkout(route, checkoutBodies.length)
        : route.fulfill({ json: { checkoutUrl: `${baseURL}/billing/success` } });
    }
    return route.fulfill({ json: {} });
  });
  return checkoutBodies;
}

test("une famille dont l’abonnement est annulé ne voit plus de promesse d’accès même si l’ancien indicateur est resté actif", async ({ page, baseURL }) => {
  await mockBilling(page, baseURL!, { subscriptionStatus: "CANCELED", cancellationScheduled: true });
  await page.goto("/me");
  await expect(page.getByText(/État\s*:\s*Annulé/)).toBeVisible();
  await expect(page.getByText(/Accès conservé jusqu'au|Période actuelle jusqu'au/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "S'abonner avec Stripe", exact: true })).toBeVisible();
});

test("une annulation à venir conserve la date de fin tant que les droits restent actifs", async ({ page, baseURL }) => {
  await mockBilling(page, baseURL!, { subscriptionStatus: "ACTIVE", cancellationScheduled: true });
  await page.goto("/me");
  await expect(page.getByText(/Accès conservé jusqu'au/)).toBeVisible();
  await expect(page.getByRole("button", { name: "S'abonner avec Stripe", exact: true })).toHaveCount(0);
});

test("transmet seulement le code saisi, sans modifier le tarif affiché, et bloque le champ pendant le paiement", async ({ page, baseURL }) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const requests = await mockBilling(page, baseURL!, {
    promotionCodeAvailable: true,
    checkout: async (route) => {
      await released;
      await route.fulfill({ json: { checkoutUrl: `${baseURL}/billing/success` } });
    }
  });
  await page.goto("/me");
  const field = page.getByLabel(FIELD_LABEL, { exact: true });
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute("maxlength", "64");
  await expect(field).toHaveAttribute("autocomplete", "off");
  await expect(field).toHaveValue("");
  await expect(page.getByText("Le rabais applicable sera affiché au paiement sécurisé.", { exact: false })).toBeVisible();
  await field.fill("   RABAIS-UI-TEST   ");
  await expect(page.getByText("Offre mensuelle :", { exact: false })).toContainText("59,99");
  await expect(page.getByText("Offre mensuelle :", { exact: false })).toContainText("plus taxes calculées au paiement");
  await expect(page.getByText("Offre mensuelle :", { exact: false })).not.toContainText("49,99");
  await page.getByRole("button", { name: "S'abonner avec Stripe", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests).toEqual([{ promotionCode: "RABAIS-UI-TEST" }]);
  await expect(field).toBeDisabled();
  await expect(page.getByRole("button", { name: "Ouverture…", exact: true })).toBeDisabled();
  release();
  await expect(page).toHaveURL(/\/billing\/success$/);
});

test("affiche le refus du code puis permet de le corriger et de réessayer", async ({ page, baseURL }) => {
  const requests = await mockBilling(page, baseURL!, {
    promotionCodeAvailable: true,
    checkout: async (route, attempt) => {
      if (attempt === 1) {
        await route.fulfill({ status: 400, json: { message: "Ce code promotionnel n'est pas valide." } });
      } else {
        await route.fulfill({ json: { checkoutUrl: `${baseURL}/billing/success` } });
      }
    }
  });
  await page.goto("/me");
  const field = page.getByLabel(FIELD_LABEL, { exact: true });
  await field.fill("ERREUR-UI");
  await page.getByRole("button", { name: "S'abonner avec Stripe", exact: true }).click();
  await expect(page.getByText("Ce code promotionnel n'est pas valide.", { exact: true })).toBeVisible();
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue("ERREUR-UI");
  await field.fill("CORRECTION-UI");
  await page.getByRole("button", { name: "S'abonner avec Stripe", exact: true }).click();
  await expect(page).toHaveURL(/\/billing\/success$/);
  expect(requests).toEqual([{ promotionCode: "ERREUR-UI" }, { promotionCode: "CORRECTION-UI" }]);
});

test("le code reste facultatif et un champ vide n'envoie aucun rabais", async ({ page, baseURL }) => {
  const requests = await mockBilling(page, baseURL!, { promotionCodeAvailable: true });
  await page.goto("/me");
  await page.getByLabel(FIELD_LABEL, { exact: true }).fill("   ");
  await page.getByRole("button", { name: "S'abonner avec Stripe", exact: true }).click();
  await expect(page).toHaveURL(/\/billing\/success$/);
  expect(requests).toEqual([null]);
});

for (const scenario of [
  { name: "offre ordinaire sans promotion", options: { promotionCodeAvailable: false } },
  { name: "facturation fermée", options: { available: false, publicState: "PREPARATORY", promotionCodeAvailable: true } },
  { name: "ancien contrat sans configuration de promotion", options: {} },
  { name: "abonnement déjà présent", options: { subscriptionStatus: "ACTIVE", promotionCodeAvailable: true } }
] satisfies Array<{ name: string; options: OfferOptions }>) {
  test(`ne propose aucun code pour ${scenario.name}`, async ({ page, baseURL }) => {
    await mockBilling(page, baseURL!, scenario.options);
    await page.goto("/me");
    await expect(page.getByRole("heading", { name: /Abonnement famille/ })).toBeVisible();
    await expect(page.getByText("Chargement de l'abonnement…", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel(FIELD_LABEL, { exact: true })).toHaveCount(0);
    await expect(page.getByText("Le rabais applicable sera affiché au paiement sécurisé.", { exact: false })).toHaveCount(0);
    if (scenario.options.available === false || scenario.options.subscriptionStatus === "ACTIVE") {
      await expect(page.getByRole("button", { name: "S'abonner avec Stripe", exact: true })).toHaveCount(0);
    } else {
      await expect(page.getByRole("button", { name: "S'abonner avec Stripe", exact: true })).toBeVisible();
    }
  });
}
