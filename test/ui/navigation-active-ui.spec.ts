import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const user = { id: "navigation-ui", email: "navigation@example.invalid", role: "RESOURCE", status: "ACTIVE", availableRoles: ["RESOURCE"] };
  const accessToken = `header.${Buffer.from(JSON.stringify({ sub: user.id, role: user.role, status: user.status })).toString("base64url")}.signature`;
  const responses: Record<string, unknown> = {
    "/auth/refresh": { accessToken },
    "/maintenance/status": { enabled: false },
    "/users/me": user,
    "/billing/family/readiness": { state: "PREPARATORY" },
    "/messaging/conversations": [],
    "/profiles/me": {
      id: "navigation-profile", userId: user.id, displayName: "Allié test menu", postalCode: "H2X1Y4", city: "Montréal", region: "QC",
      skillsTags: [], verificationStatus: "PENDING_VERIFICATION", publishStatus: "HIDDEN", onboardingState: "PENDING_VERIFICATION"
    },
    "/resource-documents/me": { documents: [], requirements: { required: [], missing: [], complete: true } },
    "/training/me": {
      id: "navigation-training", title: "Formation FAB", courseVersion: "1", status: "PASSED", progressPercent: 100,
      currentLessonKey: "", attemptsUsed: 1, attemptsRemaining: 2, certificateAvailable: true, lessons: [], quizQuestions: []
    }
  };
  await page.addInitScript(() => window.localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "");
    return route.fulfill(path in responses
      ? { json: responses[path] }
      : { status: 404, json: { message: "Route de test absente" } });
  });
});

for (const { path, activeLinks } of [
  { path: "/messages", activeLinks: ["Messages"] },
  { path: "/me", activeLinks: ["Mon profil"] },
  { path: "/me/formation", activeLinks: ["Mon profil", "Formation"] }
]) {
  test(`active les liens appropriés sur ${path}`, async ({ page }) => {
    await page.goto(path);
    const navigation = page.getByRole("navigation", { name: "Navigation principale" });
    await expect(navigation.getByRole("link", { name: "Mon profil", exact: true })).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Messages", exact: true })).toBeVisible();
    await expect(navigation.locator("a.text-cyan-400")).toHaveText(activeLinks);
  });
}
