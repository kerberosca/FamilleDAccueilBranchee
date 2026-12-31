import { expect, test } from "@playwright/test";

const email = "candidature.ui@local.test";
const accessToken = `header.${Buffer.from(JSON.stringify({ sub: "candidate", role: "RESOURCE", draftOnly: true })).toString("base64url")}.signature`;

test("confirme l’adresse avant la sauvegarde, réessaie et reprend une étape sur un autre appareil", async ({ page, browser, baseURL }) => {
  let saved: null | Record<string, unknown> = null;
  let failOnce = true;
  let stepChanges = 0;
  await page.route("**/api/v1/auth/refresh", (route) => route.fulfill({ status: 401, json: {} }));
  await page.route("**/api/v1/auth/ally-draft/invite", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ email });
    await route.fulfill({ json: { success: true } });
  });
  await page.route("**/api/v1/auth/ally-draft/confirm", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ token: "a".repeat(64), acceptPolicy: true });
    await route.fulfill({ json: { accessToken } });
  });
  await page.route("**/api/v1/auth/ally-draft", async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      expect(JSON.stringify(body)).not.toContain("password");
      if (body.step === 3 && failOnce) {
        failOnce = false;
        return route.fulfill({ status: 500, json: { message: "Réessayez." } });
      }
      const updatedAt = new Date(Date.UTC(2026, 11, 1, 12, ++stepChanges)).toISOString();
      saved = { ...body, updatedAt };
      return route.fulfill({ json: { updatedAt } });
    }
    return route.fulfill({ json: { email, confirmed: true, submitted: false, draft: saved } });
  });
  await page.goto("/onboarding/resource");
  await page.getByRole("button", { name: "Commencer" }).click();
  await page.getByLabel("Adresse de connexion").fill(email);
  await page.getByRole("checkbox", { name: /Politique de confidentialité/ }).check();
  await page.getByRole("button", { name: "Recevoir le lien de confirmation" }).click();
  await expect(page.getByText(/Le dernier lien reste valide/)).toBeVisible();
  await page.goto("/onboarding/resource/confirm#token=" + "a".repeat(64));
  await page.getByLabel("Mot de passe", { exact: true }).fill("TestCompte123!");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Confirmer et ouvrir ma candidature" }).click();
  await expect(page.getByRole("link", { name: "Ma candidature" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Formation", exact: true })).toHaveCount(0);
  await page.getByRole("checkbox", { name: /Politique de confidentialité/ }).check();
  await expect(page.getByRole("checkbox", { name: /recevoir des rappels/ })).not.toBeChecked();
  await page.getByRole("checkbox", { name: /recevoir des rappels/ }).check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByRole("button", { name: "Entretien Ménage" }).click();
  await page.getByPlaceholder("Nom complet").fill("Candidature interrompue");
  await page.getByPlaceholder("Code postal").fill("G1R 1A1");
  await page.getByPlaceholder("Ville").fill("Québec");
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText(/Sauvegarde impossible/)).toBeVisible();
  await expect(page.getByPlaceholder("Nom complet")).toHaveValue("Candidature interrompue");
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByPlaceholder("Adresse postale complète").fill("1 rue du Test");
  await page.getByLabel("Téléphone de contact").fill("418-555-0100");
  await page.getByLabel("Courriel de contact").fill("contact@local.test");
  await page.getByRole("checkbox", { name: "Je confirme avoir 18 ans ou plus." }).check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByPlaceholder("Décrivez brièvement votre approche...").fill("Une approche bienveillante et respectueuse.");
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText(/Étape 6 enregistrée/)).toBeVisible();
  expect(saved).toMatchObject({ step: 5, remindersAllowed: true });

  const mobile = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    await mobile.route("**/api/v1/auth/refresh", (route) => route.fulfill({ json: { accessToken } }));
    await mobile.route("**/api/v1/auth/ally-draft", (route) => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        const updatedAt = new Date().toISOString();
        saved = { ...body, updatedAt };
        return route.fulfill({ json: { updatedAt } });
      }
      return route.fulfill({ json: { email, confirmed: true, submitted: false, draft: saved } });
    });
    await mobile.goto("/onboarding/resource");
    await expect(mobile.getByRole("checkbox", { name: "Entretien ménager régulier" })).toBeVisible();
    await mobile.getByRole("checkbox", { name: /recevoir des rappels/ }).uncheck();
    await expect.poll(() => saved?.remindersAllowed).toBe(false);
    await mobile.getByRole("button", { name: "Retour" }).click();
    await expect(mobile.getByPlaceholder("Décrivez brièvement votre approche...")).toHaveValue("Une approche bienveillante et respectueuse.");
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await mobile.close();
  }
});

test("la confirmation tardive d’une famille conserve la saisie en cours", async ({ page }) => {
  const familyToken = `header.${Buffer.from(JSON.stringify({ sub: "family", role: "FAMILY" })).toString("base64url")}.signature`;
  let confirmed = false;
  await page.route("**/api/v1/auth/refresh", (route) => route.fulfill({ json: { accessToken: familyToken } }));
  await page.route("**/api/v1/users/me", (route) => route.fulfill({ json: { availableRoles: ["FAMILY"] } }));
  await page.route("**/api/v1/auth/ally-draft", (route) => {
    if (route.request().method() === "PATCH") {
      expect(route.request().postDataJSON()).toMatchObject({
        step: 3, remindersAllowed: false, payload: { displayName: "Famille en cours" }
      });
      return route.fulfill({ json: { updatedAt: new Date().toISOString() } });
    }
    return route.fulfill({ json: { email, confirmed, submitted: false, draft: null } });
  });
  await page.goto("/onboarding/resource");
  await page.getByRole("checkbox", { name: /Politique de confidentialité/ }).check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByRole("button", { name: "Entretien Ménage" }).click();
  await page.getByPlaceholder("Nom complet").fill("Famille en cours");
  await page.getByRole("button", { name: "J’ai confirmé mon courriel" }).click();
  await expect(page.getByText(/Votre adresse n’est pas encore confirmée/)).toBeVisible();
  confirmed = true;
  await page.getByRole("button", { name: "J’ai confirmé mon courriel" }).click();
  await expect(page.getByText(/Sauvegarde automatique à chaque changement/)).toBeVisible();
  await expect(page.getByPlaceholder("Nom complet")).toHaveValue("Famille en cours");
  await page.getByPlaceholder("Code postal").fill("G1R 1A1");
  await page.getByPlaceholder("Ville").fill("Québec");
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText(/Étape 4 enregistrée/)).toBeVisible();
});
