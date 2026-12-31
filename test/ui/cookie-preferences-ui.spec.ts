import { expect, test } from "@playwright/test";

test("HubSpot reste bloqué avant l’accord, après refus et après retrait", async ({ page }) => {
  let loads = 0;
  await page.route("**/api/v1/**", route => route.fulfill({ json: { enabled: false } }));
  await page.route("https://js-na2.hs-scripts.com/**", route => {
    loads++;
    return route.fulfill({
      contentType: "application/javascript",
      body: `window._hsp = { push: ([name]) => sessionStorage.setItem('test-retrait',name) };
             window._hsq = { push: ([name]) => sessionStorage.setItem('test-suivi',name) };`
    });
  });
  await page.goto("/");
  const banner = page.getByRole("dialog", { name: "Préférences de confidentialité" });
  await expect(banner).toBeVisible();
  expect(loads).toBe(0);
  await banner.getByRole("button", { name: "Refuser HubSpot" }).click();
  await expect(banner).toHaveCount(0);
  await page.goto("/confidentialite#cookies");
  await expect(page.getByText("HubSpot est désactivé.")).toBeVisible();
  expect(loads).toBe(0);
  await page.getByRole("button", { name: "Autoriser HubSpot" }).click();
  await expect(page.getByText("HubSpot est autorisé.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof (window as Window & { _hsp?: unknown })._hsp)).toBe("object");
  expect(loads).toBe(1);
  await Promise.all([
    page.waitForEvent("framenavigated", frame => frame === page.mainFrame()),
    page.getByRole("button", { name: "Refuser HubSpot" }).click()
  ]);
  await expect(page.getByText("HubSpot est désactivé.")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("test-retrait"))).toBe("revokeCookieConsent");
  await page.goto("/");
  await expect(banner).toHaveCount(0);
  expect(loads).toBe(1);
});

test("l’ancien avis de cookies ne vaut pas autorisation", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/api/v1/**", route => route.fulfill({ json: { enabled: false } }));
  let attempted = false;
  await page.route("https://js-na2.hs-scripts.com/**", route => {
    attempted = true;
    return route.abort();
  });
  await page.goto("/confidentialite#cookies");
  await expect(page.getByText("HubSpot est désactivé.")).toBeVisible();
  expect(attempted).toBe(false);
});

test("les liens de confirmation restent sans script de mesure après accord", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fab.hubspot-consent.v1", "yes"));
  await page.route("**/api/v1/**", route => route.fulfill({ json: { enabled: false } }));
  let attempted = false;
  await page.route("https://js-na2.hs-scripts.com/**", route => {
    attempted = true;
    return route.abort();
  });
  await page.goto("/reset-password?token=jeton-fictif");
  await expect(page.getByRole("heading").first()).toBeVisible();
  expect(attempted).toBe(false);
});
