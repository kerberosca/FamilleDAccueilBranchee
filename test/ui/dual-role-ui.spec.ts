import { expect, test } from "@playwright/test";

const token = (role: "FAMILY" | "RESOURCE") =>
  `header.${Buffer.from(JSON.stringify({ sub: "dual-ui", role, status: "ACTIVE", email: "existant@local.test" })).toString("base64url")}.signature`;

test("conserve le formulaire Famille après un courriel existant et permet de changer d’espace", async ({ page }) => {
  await page.route(/\/api\/v1\/auth\/refresh$/, (route) => route.fulfill({ status: 401, json: { message: "Session absente" } }));
  await page.route(/\/api\/v1\/billing\/family\/readiness$/, (route) => route.fulfill({ json: { isOpen: false } }));
  await page.route(/\/api\/v1\/auth\/register$/, (route) => route.fulfill({ status: 409, json: { message: "Cette adresse courriel est déjà utilisée." } }));
  await page.route(/\/api\/v1\/auth\/login$/, (route) => route.fulfill({ json: {
    accessToken: token("RESOURCE"), user: { id: "dual-ui", email: "existant@local.test", role: "RESOURCE" }
  } }));
  await page.route(/\/api\/v1\/auth\/roles$/, (route) => route.fulfill({ status: 201, json: {
    accessToken: token("FAMILY"), user: { id: "dual-ui", email: "existant@local.test", role: "FAMILY", availableRoles: ["FAMILY", "RESOURCE"] }
  } }));
  await page.route(/\/api\/v1\/auth\/active-role$/, (route) => route.fulfill({ status: 201, json: {
    accessToken: token("RESOURCE"), user: { id: "dual-ui", email: "existant@local.test", role: "RESOURCE", availableRoles: ["FAMILY", "RESOURCE"] }
  } }));
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({ json: {
    id: "dual-ui", email: "existant@local.test", role: "FAMILY", status: "ACTIVE", availableRoles: ["FAMILY", "RESOURCE"]
  } }));
  await page.route(/\/api\/v1\/profiles\/me$/, (route) => route.fulfill({ json: {
    id: "profile-ui", displayName: "Famille existante", postalCode: "H2X1Y4", city: "Montréal", region: "QC", needsTags: []
  } }));

  await page.goto("/onboarding/family");
  await page.getByRole("checkbox").check();
  await page.getByPlaceholder("Courriel").fill("existant@local.test");
  await page.getByPlaceholder(/Mot de passe \(8 caractères/).fill("Nouveau123!");
  await page.getByPlaceholder("Nom affiché").fill("Famille existante");
  await page.getByPlaceholder("Code postal").fill("H2X1Y4");
  await page.getByPlaceholder("Ville").fill("Montréal");
  await page.getByPlaceholder("Région").fill("QC");
  await page.getByRole("button", { name: "Créer mon compte famille" }).click();

  await expect(page.getByText(/Connectez-vous ci-dessous/)).toBeVisible();
  await expect(page.getByPlaceholder("Nom affiché")).toHaveValue("Famille existante");
  await page.getByPlaceholder("Mot de passe actuel").fill("Bienvenue123!");
  await page.getByRole("button", { name: /Se connecter et ajouter l’espace Famille/ }).click();
  await expect(page.getByText("Votre espace Famille a été ajouté à votre compte FAB.")).toBeVisible();
  await page.getByRole("button", { name: /Espace Famille · Passer en Allié/ }).click();
  await expect(page.getByRole("button", { name: /Espace Allié · Passer en Famille/ })).toBeVisible();
});

test("rattache la candidature Allié remplie à un compte Famille existant", async ({ page }) => {
  let addedRole: Record<string, unknown> | null = null;
  await page.route(/\/api\/v1\/auth\/refresh$/, (route) => route.fulfill({ status: 401, json: { message: "Session absente" } }));
  await page.route(/\/api\/v1\/billing\/family\/readiness$/, (route) => route.fulfill({ json: { isOpen: false } }));
  await page.route(/\/api\/v1\/auth\/register$/, (route) => route.fulfill({ status: 409, json: { message: "Cette adresse courriel est déjà utilisée." } }));
  await page.route(/\/api\/v1\/auth\/login$/, (route) => route.fulfill({ json: {
    accessToken: token("FAMILY"), user: { id: "dual-ui", email: "existant@local.test", role: "FAMILY" }
  } }));
  await page.route(/\/api\/v1\/auth\/roles$/, (route) => {
    addedRole = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ status: 201, json: {
      accessToken: token("RESOURCE"), user: { id: "dual-ui", email: "existant@local.test", role: "RESOURCE", availableRoles: ["FAMILY", "RESOURCE"] }
    } });
  });
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({ json: {
    id: "dual-ui", email: "existant@local.test", role: "RESOURCE", status: "ACTIVE", availableRoles: ["FAMILY", "RESOURCE"]
  } }));
  await page.route(/\/api\/v1\/resource-documents\/me$/, (route) => route.fulfill({ json: [] }));

  await page.goto("/onboarding/resource");
  await page.getByRole("button", { name: "Commencer" }).click();
  await page.getByLabel("Adresse de connexion").fill("existant@local.test");
  await page.getByPlaceholder("Mot de passe (8 car., majuscule, chiffre, spécial)").fill("Nouveau123!");
  await page.getByRole("checkbox", { name: /Politique de confidentialité/ }).check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByRole("button", { name: "Entretien Ménage" }).click();
  await page.getByPlaceholder("Nom complet").fill("Allié du même compte");
  await page.getByPlaceholder("Code postal").fill("H2X1Y4");
  await page.getByPlaceholder("Ville").fill("Montréal");
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByPlaceholder("Adresse postale complète").fill("123 rue Locale");
  await page.getByLabel("Téléphone de contact").fill("514-555-1111");
  await page.getByLabel("Courriel de contact").fill("contact@local.test");
  await page.getByRole("checkbox", { name: "Je confirme avoir 18 ans ou plus." }).check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByPlaceholder("Décrivez brièvement votre approche...").fill("Une approche fiable et respectueuse des besoins de chaque famille.");
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByRole("checkbox", { name: "Entretien ménager régulier" }).check();
  await page.getByLabel("Tarif horaire suggéré ($/h)").fill("25");
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByRole("checkbox", { name: /Je m'engage à fournir une attestation valide de vérification d'antécédents judiciaires/ }).check();
  await page.getByRole("checkbox", { name: "Deux références professionnelles *" }).check();
  const declarations = page.locator("label").filter({ hasText: /Je déclare|Je comprends|Je confirme que les informations|J'accepte que mon profil/ });
  for (const declaration of await declarations.all()) await declaration.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByRole("button", { name: "Créer mon compte allié" }).click();

  await expect(page.getByRole("heading", { name: "Ajouter cette candidature à votre compte" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Récapitulatif" })).toBeVisible();
  await page.getByPlaceholder("Mot de passe actuel").fill("Bienvenue123!");
  await page.getByRole("button", { name: "Se connecter et ajouter l’espace allié" }).click();
  await expect(page.getByText(/Candidature ajoutée à votre compte/)).toBeVisible();
  expect(addedRole).toMatchObject({ role: "RESOURCE", displayName: "Allié du même compte", allyType: "MENAGE" });
});
