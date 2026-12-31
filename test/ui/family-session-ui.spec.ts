import { expect, test, type BrowserContext, type Page } from "@playwright/test";

const FAMILY_TOKEN = `header.${Buffer.from(JSON.stringify({ sub: "family-session-ui", role: "FAMILY", status: "ACTIVE" })).toString("base64url")}.signature`;
const SEARCH_RETURN_KEY = "fab.home-nanny.search-return";

async function mockFamilySession(page: Page, context: BrowserContext, baseURL: string) {
  const refreshRequests: string[] = [];
  const protectedRequests: Array<{ path: string; authorization?: string }> = [];
  await context.addCookies([{ name: "fab_refresh", value: "cookie-session-ui", url: baseURL, httpOnly: true, sameSite: "Lax" }]);
  await page.addInitScript(() => {
    localStorage.removeItem("fab.dev.access_token");
    localStorage.setItem("fab-cookie-notice-seen", "1");
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    if (path === "/auth/refresh") {
      refreshRequests.push((await request.headerValue("cookie")) ?? "");
      await route.fulfill({ json: { accessToken: FAMILY_TOKEN } });
    } else if (path === "/users/me") {
      await route.fulfill({ json: { id: "family-session-ui", role: "FAMILY", status: "ACTIVE", availableRoles: ["FAMILY"] } });
    } else if (path === "/maintenance/status") {
      await route.fulfill({ json: { enabled: false } });
    } else if (path === "/billing/family/readiness") {
      await route.fulfill({ json: { state: "OPEN" } });
    } else if (path === "/search/resources") {
      protectedRequests.push({ path, authorization: request.headers().authorization });
      await route.fulfill({ json: {
        totalFound: 1, page: 1, pageSize: 10, limitedPreview: false, homeNanny: null,
        results: [{ id: "session-ally", displayName: "Allié session", city: "Montréal", region: "QC", contactEmail: "allie-session@example.test" }]
      } });
    } else if (path === "/profiles/resource/session-ally") {
      protectedRequests.push({ path, authorization: request.headers().authorization });
      await route.fulfill({ json: {
        id: "session-ally", displayName: "Allié session", city: "Montréal", region: "QC", postalCode: "H2X1Y4",
        skillsTags: [], verificationStatus: "VERIFIED", publishStatus: "PUBLISHED", canContact: true,
        contactEmail: "allie-session@example.test"
      } });
    } else if (path === "/billing/family/subscription") {
      await route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: true } });
    } else if (path === "/auth/logout") {
      await route.fulfill({ json: { success: true } });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  return { refreshRequests, protectedRequests };
}

test("restaure le cookie de session sur recherche et fiche allié après un chargement direct et un rechargement", async ({ page, context, baseURL }) => {
  const { refreshRequests, protectedRequests } = await mockFamilySession(page, context, baseURL!);
  for (const path of ["/search?postalCode=H2X1Y4", "/resource/session-ally"]) {
    await page.goto(path);
    await expect(page.getByText("allie-session@example.test", { exact: false })).toBeVisible();
    await page.reload();
    await expect(page.getByText("allie-session@example.test", { exact: false })).toBeVisible();
  }
  expect(refreshRequests).toHaveLength(4);
  expect(refreshRequests.every((cookie) => cookie.includes("fab_refresh=cookie-session-ui"))).toBe(true);
  expect(protectedRequests.length).toBeGreaterThanOrEqual(4);
  expect(protectedRequests.every((request) => request.authorization === `Bearer ${FAMILY_TOKEN}`)).toBe(true);
  if (process.env.PLAYWRIGHT_PRODUCTION === "true") {
    expect(await page.evaluate(() => localStorage.getItem("fab.dev.access_token"))).toBeNull();
  }
});

test("restaure la session au retour Stripe et confirme l'accès même si le statut est TRIALING", async ({ page, context, baseURL }) => {
  const { refreshRequests } = await mockFamilySession(page, context, baseURL!);
  let calls = 0;
  await page.route("**/api/v1/billing/family/subscription", async (route) => {
    calls += 1;
    await route.fulfill({ json: { status: "TRIALING", hasPremiumAccess: true } });
  });
  await page.goto("/billing/success?session_id=untrusted-ui-parameter");
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toBeVisible();
  expect(refreshRequests).toHaveLength(1);
  expect(calls).toBe(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toBeVisible();
  expect(refreshRequests).toHaveLength(2);
});

test("n'annonce pas un abonnement actif sans droit premium et permet de réessayer après une erreur", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  let calls = 0;
  await page.route("**/api/v1/billing/family/subscription", async (route) => {
    calls += 1;
    if (calls === 1) await route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: false } });
    else if (calls === 2) await route.fulfill({ status: 500, json: { message: "Essai indisponible" } });
    else await route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: true } });
  });
  await page.goto("/billing/success");
  await expect(page.getByRole("heading", { name: "Confirmation du paiement en cours" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toHaveCount(0);
  await expect(page.getByText("La confirmation n'a pas pu être vérifiée.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Actualiser la confirmation" }).click();
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toBeVisible();
  expect(calls).toBe(3);
});

test("interrompt une vérification suspendue et permet de réessayer", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  await page.clock.install();
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  await page.route("**/api/v1/billing/family/subscription", async (route) => {
    calls += 1;
    if (calls === 1) await released;
    await route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: true } });
  });
  await page.goto("/billing/success");
  await expect.poll(() => calls).toBe(1);
  await expect(page.getByRole("button", { name: "Vérification…", exact: true })).toBeDisabled();
  await page.clock.runFor(15_000);
  await expect(page.getByText("La vérification prend trop de temps.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Actualiser la confirmation" })).toBeEnabled();
  await page.getByRole("button", { name: "Actualiser la confirmation" }).click();
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toBeVisible();
  release();
  expect(calls).toBe(2);
});

test("interrompt aussi un renouvellement de session suspendu sans rediriger vers la connexion", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  await page.clock.install();
  const renewedToken = `header.${Buffer.from(JSON.stringify({ sub: "family-session-ui", role: "FAMILY", status: "ACTIVE", refreshed: true })).toString("base64url")}.signature`;
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let refreshes = 0;
  let refreshSuspended = false;
  await page.route("**/api/v1/auth/refresh", async (route) => {
    refreshes += 1;
    if (refreshes === 2) {
      refreshSuspended = true;
      await released;
    }
    await route.fulfill({ json: { accessToken: refreshes === 1 ? FAMILY_TOKEN : renewedToken } });
  });
  await page.route("**/api/v1/billing/family/subscription", async (route) => {
    if (route.request().headers().authorization !== `Bearer ${renewedToken}`) {
      await route.fulfill({ status: 401, json: { message: "Jeton expiré" } });
    } else {
      await route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: true } });
    }
  });
  await page.goto("/billing/success");
  await expect.poll(() => refreshSuspended).toBe(true);
  await page.clock.runFor(15_000);
  await expect(page.getByText("La vérification prend trop de temps.", { exact: false })).toBeVisible();
  await expect(page).toHaveURL(/\/billing\/success$/);
  await page.getByRole("button", { name: "Actualiser la confirmation" }).click();
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toBeVisible();
  release();
  expect(refreshes).toBe(3);
});

test("borne l'attente du webhook et offre une actualisation manuelle", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  await page.clock.install();
  let calls = 0;
  await page.route("**/api/v1/billing/family/subscription", async (route) => {
    calls += 1;
    await route.fulfill({ json: { status: "INCOMPLETE", hasPremiumAccess: false } });
  });
  await page.goto("/billing/success");
  for (let count = 1; count <= 15; count += 1) {
    await expect.poll(() => calls).toBe(count);
    await expect(page.getByRole("button", { name: "Actualiser la confirmation" })).toBeEnabled();
    if (count < 15) await page.clock.runFor(2000);
  }
  await expect(page.getByText("La confirmation prend plus de temps que prévu.", { exact: false })).toBeVisible();
  await page.clock.runFor(10000);
  expect(calls).toBe(15);
  await page.getByRole("button", { name: "Actualiser la confirmation" }).click();
  await expect.poll(() => calls).toBe(16);
});

test("propose la recherche conservée seulement après confirmation premium", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  await page.addInitScript(({ key, path }) => sessionStorage.setItem(key, path), {
    key: SEARCH_RETURN_KEY, path: "/search?postalCode=G1A&deliveryMode=REMOTE&tags=tutorat&page=1"
  });
  let premium = false;
  await page.route("**/api/v1/billing/family/subscription", (route) => route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: premium } }));
  await page.goto("/billing/success");
  await expect(page.getByRole("heading", { name: "Confirmation du paiement en cours" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Revenir à ma recherche" })).toHaveCount(0);
  premium = true;
  await page.getByRole("button", { name: "Actualiser la confirmation" }).click();
  await expect(page.getByRole("link", { name: "Revenir à ma recherche" })).toHaveAttribute("href", "/search?postalCode=G1A&deliveryMode=REMOTE&tags=tutorat&page=1");
});

for (const unsafePath of ["https://example.test/search?postalCode=H2X", "//example.test/search?postalCode=H2X", "/search?postalCode=H2X&next=https://example.test", "/search?postalCode=invalid"]) {
  test(`ignore une destination de retour invalide : ${unsafePath}`, async ({ page, context, baseURL }) => {
    await mockFamilySession(page, context, baseURL!);
    await page.addInitScript(({ key, path }) => sessionStorage.setItem(key, path), { key: SEARCH_RETURN_KEY, path: unsafePath });
    await page.goto("/billing/success");
    await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Revenir à ma recherche" })).toHaveCount(0);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), SEARCH_RETURN_KEY)).toBeNull();
  });
}

test("une réponse de confirmation tardive ne restaure pas l'accès après déconnexion", async ({ page, context, baseURL }) => {
  const { refreshRequests } = await mockFamilySession(page, context, baseURL!);
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let started = false;
  await page.route("**/api/v1/billing/family/subscription", async (route) => {
    started = true;
    await released;
    await route.fulfill({ json: { status: "ACTIVE", hasPremiumAccess: true } });
  });
  await page.goto("/billing/success");
  await expect.poll(() => started).toBe(true);
  await page.getByRole("button", { name: "Déconnexion", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connexion", exact: true })).toBeVisible();
  release();
  await expect(page.getByRole("heading", { name: "Abonnement confirmé" })).toHaveCount(0);
  expect(refreshRequests).toHaveLength(1);
});

test("ignore une ancienne restauration de session après un changement de compte", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  const nextToken = `header.${Buffer.from(JSON.stringify({ sub: "other-family-ui", role: "FAMILY", status: "ACTIVE" })).toString("base64url")}.signature`;
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let refreshStarted = false;
  let refreshFinished = false;
  await page.route("**/api/v1/auth/refresh", async (route) => {
    refreshStarted = true;
    await released;
    await route.fulfill({ json: { accessToken: FAMILY_TOKEN } });
    refreshFinished = true;
  });
  const searchTokens: Array<string | undefined> = [];
  await page.route("**/api/v1/search/resources**", async (route) => {
    const authorization = route.request().headers().authorization;
    searchTokens.push(authorization);
    await route.fulfill({ json: {
      totalFound: 1, page: 1, pageSize: 10, limitedPreview: false,
      results: [{ id: "current-account", displayName: "Allié du compte actuel", contactEmail: authorization === `Bearer ${nextToken}` ? "current@example.test" : "previous@example.test" }]
    } });
  });
  await page.goto("/search?postalCode=H2X");
  await expect.poll(() => refreshStarted).toBe(true);
  await page.evaluate((accessToken) => window.dispatchEvent(new CustomEvent("fab-auth-tokens", { detail: { accessToken } })), nextToken);
  await expect(page.getByText("current@example.test", { exact: true })).toBeVisible();
  release();
  await expect.poll(() => refreshFinished).toBe(true);
  await expect(page.getByText("previous@example.test", { exact: true })).toHaveCount(0);
  expect(searchTokens.every((token) => token === `Bearer ${nextToken}`)).toBe(true);
});

test("renouvelle le jeton expiré sur une recherche sans perdre les coordonnées premium", async ({ page, context, baseURL }) => {
  await mockFamilySession(page, context, baseURL!);
  const renewedToken = `header.${Buffer.from(JSON.stringify({ sub: "family-session-ui", role: "FAMILY", status: "ACTIVE", refreshed: true })).toString("base64url")}.signature`;
  let refreshes = 0;
  let expiredRequests = 0;
  await page.route("**/api/v1/auth/refresh", async (route) => {
    refreshes += 1;
    await route.fulfill({ json: { accessToken: refreshes === 1 ? FAMILY_TOKEN : renewedToken } });
  });
  await page.route("**/api/v1/search/resources**", async (route) => {
    if (route.request().headers().authorization !== `Bearer ${renewedToken}`) {
      expiredRequests += 1;
      await route.fulfill({ status: 401, json: { message: "Jeton expiré" } });
      return;
    }
    await route.fulfill({ json: {
      totalFound: 0, page: 1, pageSize: 10, limitedPreview: false, results: [],
      homeNanny: { state: "AVAILABLE", contactEmail: "premium-after-refresh@example.test" }
    } });
  });
  await page.goto("/search?postalCode=H2X");
  await expect(page.getByRole("link", { name: "premium-after-refresh@example.test" })).toBeVisible();
  expect(refreshes).toBe(2);
  expect(expiredRequests).toBe(1);
  await expect(page.getByRole("link", { name: /abonnement/i })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Connexion", exact: true })).toHaveCount(0);
});
