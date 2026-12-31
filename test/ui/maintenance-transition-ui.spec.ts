import { test, expect } from "@playwright/test";

test("une panne isolée ne masque pas le site, le mode maintenance s’active et se désactive sans rechargement", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let maintenance = false;
  let checks = 0;
  await page.addInitScript(() => localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/maintenance/status")) {
      checks++;
      return route.fulfill({ json: { enabled: maintenance } });
    }
    if (path.endsWith("/auth/refresh")) return route.fulfill({ status: 401, json: {} });
    if (path.endsWith("/search/resources")) {
      return route.fulfill({ status: 503, json: { message: "Recherche temporairement indisponible" } });
    }
    return route.fulfill({ json: { state: "PREPARATORY" } });
  });
  await page.goto("/search?postalCode=H2X");
  await expect(page.getByText("Recherche temporairement indisponible", { exact: false })).toBeVisible();
  await expect.poll(() => checks).toBeGreaterThan(1);
  const title = page.getByRole("heading", { name: "Maintenance en cours" });
  await expect(title).toHaveCount(0);
  maintenance = true;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("fab-maintenance-503")));
  await expect(title).toBeVisible();
  maintenance = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("heading", { name: /Recherche d.alliés/ })).toBeVisible();
  await expect(title).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("une erreur 503 de Communications laisse les autres sections accessibles", async ({ page }) => {
  const admin = { id: "admin-maintenance", role: "ADMIN", status: "ACTIVE" };
  const token = "header." + Buffer.from(JSON.stringify(admin)).toString("base64url") + ".signature";
  let failed = 0;
  await page.addInitScript(() => localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/refresh")) return route.fulfill({ json: { accessToken: token } });
    if (path.endsWith("/users/me")) return route.fulfill({ json: admin });
    if (path.endsWith("/maintenance/status")) return route.fulfill({ json: { enabled: false } });
    if (path.endsWith("/system-status")) return route.fulfill({ status: 500, json: { message: "État simulé" } });
    if (path.includes("/communications")) {
      failed++;
      return route.fulfill({ status: 503, json: { message: "Communications temporairement indisponibles" } });
    }
    if (path.endsWith("/search/resources")) return route.fulfill({ json: { totalFound: 0, results: [] } });
    return route.fulfill({ json: { total: 0, page: 1, pageSize: 10, totalPages: 1, items: [] } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Communications", exact: true }).click();
  await expect.poll(() => failed).toBeGreaterThan(0);
  await page.getByRole("link", { name: "Recherche", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Recherche d.alliés/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Maintenance en cours" })).toHaveCount(0);
});
