import { expect, Page, Route, test } from "@playwright/test";

type HomeNanny =
  | null
  | { state: "LOCKED" }
  | { state: "AVAILABLE"; contactEmail?: string; contactPhone?: string };

const FAMILY_TOKEN = token("FAMILY", "famille-home-nanny");
const CONTACTS: HomeNanny = {
  state: "AVAILABLE",
  contactEmail: "recrutement@example.test",
  contactPhone: "+1 514 555-0100",
};

function token(role: string, sub: string) {
  return `header.${Buffer.from(JSON.stringify({ sub, role, status: "ACTIVE" })).toString("base64url")}.signature`;
}

function empty(homeNanny: HomeNanny = { state: "LOCKED" }) {
  return { totalFound: 0, page: 1, pageSize: 3, limitedPreview: true, results: [], homeNanny };
}

async function mockPage(
  page: Page,
  options: {
    role?: "FAMILY" | "RESOURCE" | "ADMIN";
    open?: boolean;
    search?: (route: Route) => Promise<void>;
  } = {},
) {
  await page.addInitScript(() => window.localStorage.setItem("fab-cookie-notice-seen", "1"));
  let loggedOut = false;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/refresh")) {
      return options.role && !loggedOut
        ? route.fulfill({ json: { accessToken: token(options.role, "famille-home-nanny") } })
        : route.fulfill({ status: 401, json: { message: "Session absente" } });
    }
    if (path.endsWith("/auth/logout")) {
      loggedOut = true;
      return route.fulfill({ json: { success: true } });
    }
    if (path.endsWith("/billing/family/readiness")) {
      return route.fulfill({ json: { state: options.open ? "OPEN" : "PREPARATORY" } });
    }
    if (path.endsWith("/maintenance/status")) return route.fulfill({ json: { enabled: false } });
    if (path.endsWith("/users/me")) {
      return route.fulfill({ json: { id: "famille-home-nanny", role: options.role, availableRoles: [options.role] } });
    }
    if (path.endsWith("/search/resources")) {
      return options.search ? options.search(route) : route.fulfill({ json: empty() });
    }
    return route.fulfill({ json: {} });
  });
}

test("propose le compte gratuit au visiteur et conserve les critères avant la connexion", async ({ page }) => {
  await mockPage(page);
  await page.goto("/search?postalCode=G1R&deliveryMode=REMOTE&tags=tutorat");

  await expect(page.getByRole("heading", { name: "Un accompagnement avec Home Nanny" })).toBeVisible();
  await expect(page.getByText("facturés séparément par Home Nanny", { exact: false })).toBeVisible();
  await expect(page.getByText("Aucun paiement n’est possible", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Créer mon compte famille" })).toHaveAttribute("href", "/onboarding/family");
  const homeNannyCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Un accompagnement avec Home Nanny" }) });
  await expect(homeNannyCard.locator('a[href^="mailto:"], a[href^="tel:"]')).toHaveCount(0);
  await page.getByRole("link", { name: "Me connecter", exact: true }).click();

  await expect(page).toHaveURL(/\/login\?next=%2Fme$/);
  const stored = await page.evaluate(() => window.sessionStorage.getItem("fab.home-nanny.search-return"));
  const params = new URL(stored!, "http://fab.test").searchParams;
  expect(params.get("postalCode")).toBe("G1R");
  expect(params.get("deliveryMode")).toBe("REMOTE");
  expect(params.get("tags")).toBe("tutorat");
});

test("présente l’offre renouvelable à la famille lorsque les paiements sont ouverts", async ({ page }) => {
  await mockPage(page, { role: "FAMILY", open: true });
  await page.goto("/search");
  await expect(page.getByRole("link", { name: "Voir l’abonnement famille" })).toHaveAttribute("href", "/me");
  await expect(page.getByText("renouvelé chaque mois et annulable", { exact: false })).toBeVisible();
  const homeNannyCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Un accompagnement avec Home Nanny" }) });
  await expect(homeNannyCard.locator('a[href^="mailto:"], a[href^="tel:"]')).toHaveCount(0);
});

test("reste préparatoire pour la famille lorsque les paiements sont fermés", async ({ page }) => {
  await mockPage(page, { role: "FAMILY" });
  await page.goto("/search");
  await expect(page.getByText("L’accès aux coordonnées sera disponible", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Voir l’abonnement famille" })).toHaveCount(0);
});

test("montre les coordonnées à la famille abonnée même lorsque les nouveaux paiements sont fermés", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPage(page, { role: "FAMILY", search: (route) => route.fulfill({ json: empty(CONTACTS) }) });
  await page.goto("/search?postalCode=H2X&deliveryMode=REMOTE");
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toHaveAttribute("href", "mailto:recrutement@example.test");
  await expect(page.getByRole("link", { name: "+1 514 555-0100" })).toHaveAttribute("href", "tel:+15145550100");
  await expect(page.getByRole("link", { name: "Voir l’abonnement famille" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const scenario of ["disabled", "has-results", "out-of-range", "resource", "admin"] as const) {
  test(`ne propose pas Home Nanny dans le cas ${scenario}`, async ({ page }) => {
    await mockPage(page, {
      role: scenario === "resource" ? "RESOURCE" : scenario === "admin" ? "ADMIN" : undefined,
      search: (route) => route.fulfill({
        json: {
          ...empty(scenario === "disabled" ? null : { state: "LOCKED" }),
          totalFound: scenario === "has-results" || scenario === "out-of-range" ? 1 : 0,
          results: scenario === "has-results"
            ? [{ id: "allie-test", displayName: "Allié visible", skillsTags: ["tutorat"] }]
            : [],
          page: scenario === "out-of-range" ? 9 : 1,
        },
      }),
    });
    await page.goto("/search");
    await expect(page.getByRole("button", { name: "Rechercher", exact: true })).toBeEnabled();
    await expect(page.getByRole("heading", { name: "Un accompagnement avec Home Nanny" })).toHaveCount(0);
  });
}

test("efface les coordonnées pendant une recherche puis après un échec", async ({ page }) => {
  let requestCount = 0;
  let releaseFailure!: () => void;
  const failure = new Promise<void>((resolve) => { releaseFailure = resolve; });
  await mockPage(page, {
    role: "FAMILY",
    search: async (route) => {
      requestCount += 1;
      if (requestCount === 1) return route.fulfill({ json: empty(CONTACTS) });
      await failure;
      return route.fulfill({ status: 500, json: { message: "Recherche temporairement indisponible" } });
    },
  });
  await page.goto("/search");
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toBeVisible();
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Un accompagnement avec Home Nanny" })).toHaveCount(0);
  releaseFailure();
  await expect(page.getByText("Recherche temporairement indisponible")).toBeVisible();
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toHaveCount(0);
});

test("ignore une réponse tardive après un changement de compte", async ({ page }) => {
  let releaseOldResponse!: () => void;
  let oldResponseReturned!: () => void;
  const oldResponse = new Promise<void>((resolve) => { releaseOldResponse = resolve; });
  const responseReturned = new Promise<void>((resolve) => { oldResponseReturned = resolve; });
  let oldRequestStarted = false;
  await mockPage(page, {
    role: "FAMILY",
    open: true,
    search: async (route) => {
      if (route.request().headers().authorization === `Bearer ${FAMILY_TOKEN}`) {
        oldRequestStarted = true;
        await oldResponse;
        await route.fulfill({ json: empty(CONTACTS) });
        oldResponseReturned();
        return;
      }
      return route.fulfill({ json: empty() });
    },
  });
  await page.goto("/search");
  await expect.poll(() => oldRequestStarted).toBe(true);
  await page.evaluate((accessToken) => {
    window.dispatchEvent(new CustomEvent("fab-auth-tokens", { detail: { accessToken } }));
  }, token("FAMILY", "autre-famille"));
  await expect(page.getByRole("link", { name: "Voir l’abonnement famille" })).toBeVisible();
  const delayedResponse = page.waitForEvent("requestfinished", {
    predicate: (request) => request.url().includes("/search/resources") && request.headers().authorization === `Bearer ${FAMILY_TOKEN}`,
  });
  releaseOldResponse();
  await responseReturned;
  await delayedResponse;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Voir l’abonnement famille" })).toBeVisible();
});

test("ignore la réponse d’une recherche dépassée par le retour dans l’historique", async ({ page }) => {
  let releaseOldResponse!: () => void;
  let oldResponseReturned!: () => void;
  const oldResponse = new Promise<void>((resolve) => { releaseOldResponse = resolve; });
  const responseReturned = new Promise<void>((resolve) => { oldResponseReturned = resolve; });
  let oldRequestStarted = false;
  await mockPage(page, {
    role: "FAMILY",
    search: async (route) => {
      if (new URL(route.request().url()).searchParams.get("postalCode") === "H2X") {
        oldRequestStarted = true;
        await oldResponse;
        await route.fulfill({ json: empty(CONTACTS) });
        oldResponseReturned();
        return;
      }
      return route.fulfill({ json: { ...empty(null), totalFound: 1, results: [{ id: "allie-actuel", displayName: "Allié de la recherche actuelle" }] } });
    },
  });
  await page.goto("/search?postalCode=H2X");
  await expect.poll(() => oldRequestStarted).toBe(true);
  await page.evaluate(() => {
    window.history.pushState({}, "", "/search?postalCode=G1R");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByText("Allié de la recherche actuelle", { exact: true })).toBeVisible();
  const delayedResponse = page.waitForEvent("requestfinished", {
    predicate: (request) => request.url().includes("/search/resources") && new URL(request.url()).searchParams.get("postalCode") === "H2X",
  });
  releaseOldResponse();
  await responseReturned;
  await delayedResponse;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toHaveCount(0);
  await expect(page.getByText("Allié de la recherche actuelle", { exact: true })).toBeVisible();
});

test("retire les coordonnées après la déconnexion", async ({ page }) => {
  await mockPage(page, { role: "FAMILY", search: (route) => route.fulfill({ json: empty(CONTACTS) }) });
  await page.goto("/search");
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toBeVisible();
  await page.getByRole("button", { name: "Déconnexion", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("link", { name: "recrutement@example.test" })).toHaveCount(0);
});
