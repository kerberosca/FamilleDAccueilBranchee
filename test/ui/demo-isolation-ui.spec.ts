import { expect, test } from "@playwright/test";

// Essai réel réservé à la démo locale et à ses six profils fictifs.
test.skip(process.env.NEXT_PUBLIC_DEMO_MODE !== "true", "Utiliser le frontend et l’API démo de test.");

test("démo locale sur mobile et ordinateur, messages privés et aucun service externe", async ({ browser, baseURL }) => {
  const api = process.env.NEXT_PUBLIC_API_URL ?? "";
  for (const endpoint of [api, baseURL!]) {
    expect(new URL(endpoint).hostname).toBe("127.0.0.1");
  }
  test.setTimeout(150_000);
  const sessions = await Promise.all([360, 1280].map(width =>
    browser.newContext({ baseURL, viewport: { width, height: 820 } })
  ));
  const externalRequests: string[] = [];
  try {
    for (const session of sessions) {
      await session.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(api).origin || url.origin === new URL(baseURL!).origin) return route.continue();
        externalRequests.push(url.hostname);
        return route.abort();
      });
    }
    const [first, second] = await Promise.all(sessions.map(session => session.newPage()));
    const ids: string[] = [];
    for (const page of [first, second]) {
      await page.goto("/infolettre");
      await expect(page).toHaveURL("/");
      await expect(page.getByText(/DÉMONSTRATION FAMILLES ·/)).toBeVisible();
      await expect(page.locator("header")).toHaveCSS("position", "sticky");
      const [enter] = await Promise.all([
        page.waitForResponse(response => response.url() === api + "/auth/demo-family", { timeout: 20000 }),
        page.getByRole("button", { name: "Entrer dans la démo" }).click({ timeout: 20000 })
      ]);
      expect(enter.status()).toBe(201);
      const entry = await enter.json();
      expect(entry.user.role).toBe("FAMILY");
      ids.push(entry.user.id);
      await expect(page.getByRole("link", { name: "Voir le profil" })).toHaveCount(3, { timeout: 40000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    expect(ids[0]).not.toEqual(ids[1]);
    const input = first.getByRole("textbox", { name: "Code postal" });
    await input.fill("G1R");
    await first.getByRole("button", { name: "Rechercher", exact: true }).click();
    await expect(first.getByRole("heading", { name: "Sophie G. (démo)" })).toBeVisible();
    await first.getByRole("link", { name: "Voir le profil" }).click();
    await first.getByRole("button", { name: "Contacter cet allié" }).click({ timeout: 30000 });
    const message = "Essai fictif pour une seule famille";
    await first.getByRole("textbox", { name: "Votre message initial" }).fill(message, { timeout: 30000 });
    await first.getByRole("button", { name: "Envoyer et ouvrir la conversation" }).click();
    await expect(first.getByText(message)).toBeVisible({ timeout: 30000 });
    await first.getByRole("textbox", { name: "Votre message", exact: true }).fill("Une réponse fictive");
    await first.getByRole("button", { name: "Envoyer", exact: true }).click();
    await expect(first.getByText("Une réponse fictive")).toBeVisible();
    expect(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await second.goto(first.url());
    await expect(second.getByText(/Conversation introuvable/)).toBeVisible();
    await expect(second.getByText(message)).toHaveCount(0);
    await second.goto("/messages");
    await expect(second.getByRole("link", { name: /Avec Camille/ })).toBeVisible();
    await expect(second.getByRole("link", { name: /Avec Sophie/ })).toHaveCount(0);
    await first.goto("/search?postalCode=Z9Z");
    await expect(first.getByText(/Aucun résultat pour ce filtre/)).toBeVisible();
    await expect(first.getByText(/Home Nanny/)).toHaveCount(0);
    await first.goto("/me");
    await expect(first.getByRole("textbox", { name: "Nom affiché" })).toHaveValue("Famille de démonstration", { timeout: 30000 });
    await expect(first.getByText(/Devenir allié avec ce compte|Gérer mon abonnement|Souscrire/)).toHaveCount(0);
    expect(externalRequests).toEqual([]);
  } finally {
    await Promise.all(sessions.map(session => session.close()));
  }
});
