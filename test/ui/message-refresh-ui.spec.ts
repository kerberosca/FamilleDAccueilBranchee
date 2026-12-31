import { expect, test } from "@playwright/test";

test("actualise les messages sans perdre le brouillon ni remplacer un échange plus récent", async ({ page }) => {
  const user = { id: "famille-messages", role: "FAMILY", status: "ACTIVE" };
  const accessToken = "header." + Buffer.from(JSON.stringify({ ...user, sub: user.id })).toString("base64url") + ".signature";
  const responses: Record<string, unknown> = {
    "/auth/refresh": { accessToken },
    "/maintenance/status": { enabled: false },
    "/users/me": user,
    "/billing/family/readiness": { state: "OPEN" },
    "/billing/family/subscription": { hasPremiumAccess: true }
  };
  const conversation = (contents: string[]) => {
    const messages = contents.map((content, id) => ({
      id: String(id), senderRole: id === 2 ? "FAMILY" : "RESOURCE", content,
      createdAt: new Date(Date.UTC(2026, 1, 1, 10, id)).toISOString()
    }));
    return {
      id: "fil", resource: { displayName: "Allié test" }, family: { displayName: "Famille test" },
      messages, updatedAt: messages[messages.length - 1].createdAt
    };
  };
  const received = ["Premier message", "Réponse de l’allié"];
  let mode: "initial" | "unavailable" | "new" = "initial";
  await page.clock.install();
  await page.addInitScript(() => localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "");
    if (path === "/messaging/conversations/fil") {
      if (mode === "unavailable") return route.fulfill({ status: 503, json: { message: "Panne fictive" } });
      return route.fulfill({ json: conversation(mode === "initial" ? received.slice(0, 1) : received) });
    }
    if (path === "/messaging/conversations/fil/messages") {
      return route.fulfill({ json: conversation([...received, route.request().postDataJSON().content]) });
    }
    return route.fulfill({ json: responses[path] ?? {} });
  });
  await page.goto("/messages/fil");
  await expect(page.getByText("Premier message")).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Votre message" });
  const refresh = page.getByRole("button", { name: "Actualiser les messages" });
  await draft.fill("Mon brouillon");
  mode = "unavailable";
  await refresh.click();
  await expect(page.getByText(/Actualisation impossible/)).toBeVisible();
  await expect(draft).toHaveValue("Mon brouillon");
  mode = "new";
  await page.clock.runFor(30_000);
  await expect(page.getByText("Réponse de l’allié")).toBeVisible();
  await expect(page.getByText(/Actualisation impossible/)).toHaveCount(0);
  await expect(draft).toHaveValue("Mon brouillon");
  await page.getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(page.getByText("Mon brouillon")).toBeVisible();
  await expect(draft).toHaveValue("");
  // La lecture suivante est plus ancienne que l’envoi.
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/messaging/conversations/fil")),
    refresh.click()
  ]);
  await expect(refresh).toBeEnabled();
  await expect(page.getByText("Mon brouillon")).toBeVisible();
});
