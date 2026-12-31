import { expect, test } from "@playwright/test";

for (const width of [390, 768, 1280]) {
  test(`présente les deux parcours et leurs explications à ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => window.localStorage.setItem("fab-cookie-notice-seen", "1"));
    await page.route("**/billing/family/readiness", (route) => route.fulfill({ json: { state: "PREPARATORY" } }));
    await page.goto("/");

    const hero = page.getByRole("region", { name: "Du soutien pour les familles d’accueil, à portée de main." });
    const allies = hero.getByRole("article", { name: "Alliés" });
    const families = hero.getByRole("article", { name: "Familles d’accueil" });
    await expect(hero.getByText("FAB est maintenant accessible.", { exact: false })).toBeVisible();
    await expect(hero.getByRole("link", { name: "Soyez informé du lancement" })).toHaveCount(0);
    await expect(allies.getByRole("link", { name: "Découvrir le rôle d’allié" })).toHaveAttribute("href", "/devenir-allie");
    await expect(hero.getByText("Vidéo à venir", { exact: true })).toHaveCount(2);

    const allyBox = (await allies.boundingBox())!;
    const familyBox = (await families.boundingBox())!;
    if (width === 390) {
      expect(familyBox.x).toBe(allyBox.x);
      expect(familyBox.y).toBeGreaterThanOrEqual(allyBox.y + allyBox.height);
    } else {
      expect(familyBox.y).toBe(allyBox.y);
      expect(familyBox.x).toBeGreaterThanOrEqual(allyBox.x + allyBox.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await allies.getByRole("link", { name: "Alliés", exact: true }).click();
    await expect(page).toHaveURL(/#espace-allies$/);
    await expect(page.getByRole("heading", { name: "Offrir du soutien comme allié" })).toBeInViewport();
    await expect(page.getByRole("link", { name: "Devenir allié", exact: true })).toHaveAttribute("href", "/onboarding/resource");

    await families.getByRole("link", { name: "Familles d’accueil", exact: true }).click();
    await expect(page).toHaveURL(/#espace-familles$/);
    const familySection = page.getByRole("region", { name: "Trouver du soutien pour votre famille" });
    await expect(familySection.getByRole("heading", { level: 2 })).toBeInViewport();
    await expect(familySection.getByText("Le répertoire est accessible en aperçu.", { exact: false })).toBeVisible();

    await familySection.getByPlaceholder("Code postal").fill("H2X 1Y4");
    await familySection.getByRole("button", { name: "Voir les alliés près de moi" }).click();
    await expect(page).toHaveURL(/\/search\?postalCode=H2X1Y4&deliveryMode=IN_PERSON$/);
  });
}
