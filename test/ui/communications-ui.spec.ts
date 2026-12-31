import { expect, test } from "@playwright/test";

const admin = "header.eyJyb2xlIjoiQURNSU4ifQ.signature";
const message = { subject: "Édition de février", title: "Les nouvelles FAB", body: "Notre rencontre des familles." };

test("la pause bloque les envois en mode réel et permet de modifier un brouillon", async ({ page, baseURL }) => {
  const draft = { ...message, id: "edition", status: "DRAFT" };
  const testEmail = "boite-essai@example.invalid";
  const subscriber = { id: "abonne", email: "abonne@example.invalid", firstName: "Essai",
    active: true, groups: [], sources: ["site"] };
  const changes: unknown[] = [];
  const unexpected: string[] = [];
  let paused = true;
  await page.addInitScript(() => window.localStorage.setItem("fab-cookie-notice-seen", "1"));
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/v1/")) {
      if (url.origin === new URL(baseURL!).origin) return route.continue();
      unexpected.push(url.hostname);
      return route.abort();
    }
    const path = url.pathname.slice("/api/v1/".length);
    const action = request.method() + " " + path;
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "auth/refresh") return json({ accessToken: admin });
    if (path === "users/me") return json({ id: "admin-ui", role: "ADMIN", status: "ACTIVE" });
    if (path === "maintenance/status") return json({ enabled: false });
    if (path === "users/families") return json({ total: 0, page: 1, pageSize: 10, totalPages: 1, items: [] });
    if (action === "GET communications") return json({
      mode: "live", newsletterEnabled: true, clientDeliveryPaused: paused, testEmail,
      subscribers: [subscriber], campaigns: [draft],
      rules: [{ key: "WELCOME", enabled: true, delays: [0], ...message }]
    });
    if (action === "PATCH communications/campaigns/edition") {
      const update = request.postDataJSON();
      changes.push(update);
      return json(Object.assign(draft, update));
    }
    if (path.startsWith("communications/") || request.method() !== "GET") unexpected.push(action);
    return route.fulfill({ status: 404, json: { message: "Route simulée indisponible" } });
  });

  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/admin");
  await button("Communications").click();
  await expect(page.getByText("Envois en pause", { exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "attendent le feu vert" })).toBeVisible();
  await button("Modifier").click();
  const body = page.getByRole("textbox", { name: "Texte", exact: true });
  await expect(body).toHaveValue(message.body);
  await expect(page.getByText("1 destinataire admissible dans FAB")).toBeVisible();
  await expect(page.getByText(testEmail, { exact: true })).toBeVisible();
  await expect(button("Vérifier la capacité")).toBeEnabled();
  await expect(button("Envoyer un essai")).toBeDisabled();
  await expect(button("Confirmer la diffusion")).toBeDisabled();
  await page.getByLabel(/Date et heure locales/).fill("2090-02-10T15:00");
  await expect(button("Programmer la diffusion")).toBeDisabled();
  await body.fill("Texte révisé pendant la pause.");
  await button("Enregistrer le brouillon").click();
  await expect(page.getByText("Brouillon enregistré.")).toBeVisible();
  expect(changes).toEqual([{ ...message, body: "Texte révisé pendant la pause." }]);
  await expect(button("Envoyer un essai")).toBeDisabled();
  await expect(button("Programmer la diffusion")).toBeDisabled();

  // Seul le feu vert change dans la réponse simulée. Aucun bouton d’envoi n’est actionné.
  paused = false;
  await button("Actualiser").click();
  await expect(page.getByText("Envoi réel", { exact: true })).toBeVisible();
  await expect(button("Envoyer un essai")).toBeEnabled();
  await expect(button("Programmer la diffusion")).toBeEnabled();
  await expect(button("Vérifier la capacité")).toBeEnabled();
  expect(unexpected).toEqual([]);
});

test("prépare une édition, retire un consentement, ajuste la formation puis confirme la programmation", async ({ page }) => {
  const subscribers = ["essai", "retrait"].map((id) => ({
    id, email: id + "@local.test", firstName: id, active: true, groups: ["Congrès"], sources: ["site"]
  }));
  const training = {
    key: "TRAINING", enabled: true, delays: [3, 7, 14],
    subject: "Votre formation", title: "Formation", body: "Poursuivez votre parcours."
  };
  const campaigns: Record<string, unknown>[] = [];
  const actions: string[] = [];
  const unexpected: string[] = [];
  await page.addInitScript(() => window.localStorage.setItem("fab-cookie-notice-seen", "1"));

  // Toutes les requêtes de l’API sont interceptées. Aucun service d’envoi n’est sollicité.
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/", "");
    const action = request.method() + " " + path;
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "auth/refresh") return json({ accessToken: admin });
    if (path === "users/me") return json({ id: "admin-ui", email: "admin@local.test", role: "ADMIN", status: "ACTIVE" });
    if (path === "maintenance/status") return json({ enabled: false, updatedAt: null });
    if (path === "users/families") return json({ total: 0, page: 1, pageSize: 10, totalPages: 1, items: [] });
    if (action === "GET communications") {
      return json({ mode: "allowlist", newsletterEnabled: true, testEmail: subscribers[0].email,
        subscribers, campaigns, rules: [training] });
    }
    if (action === "POST communications/campaigns") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ ...message, group: "Congrès" });
      campaigns.push({ id: "edition", status: "DRAFT", ...body });
      actions.push("brouillon");
      return json(campaigns[0]);
    }
    if (action === "POST communications/subscribers/retrait/unsubscribe") {
      subscribers[1].active = false;
      actions.push("retrait");
      return json({ success: true });
    }
    if (action === "PATCH communications/rules/TRAINING") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ enabled: true, delays: [2, 6, 12], body: "Retrouvez votre formation." });
      Object.assign(training, body);
      actions.push("formation");
      return json(training);
    }
    if (action === "POST communications/campaigns/edition/schedule") {
      const body = request.postDataJSON();
      expect(body).toEqual({ confirmed: true, at: "2090-02-10T15:00:00.000Z" });
      Object.assign(campaigns[0], { status: "SCHEDULED", scheduledAt: body.at });
      actions.push("programmation");
      return json(campaigns[0]);
    }
    if (path.startsWith("communications/") || request.method() !== "GET") unexpected.push(action);
    return route.fulfill({ status: 404, json: { message: "Route simulée indisponible" } });
  });

  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const text = (name: string) => page.getByRole("textbox", { name, exact: true });
  await page.goto("/admin");
  await button("Communications").click();
  await expect(page.getByText("Essais restreints")).toBeVisible();
  await text("Objet du courriel").fill(message.subject);
  await text("Titre").fill(message.title);
  await text("Texte").fill(message.body);
  await page.getByRole("combobox", { name: "Destinataires" }).selectOption("Congrès");
  await expect(page.getByRole("heading", { name: message.title })).toBeVisible();
  await button("Enregistrer le brouillon").click();
  await expect(page.getByText("Brouillon enregistré.")).toBeVisible();
  await expect(button("Confirmer la diffusion")).toBeDisabled();

  await button("Abonnés").click();
  await page.getByLabel(/Rechercher un nom/).fill(subscribers[1].email);
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain(subscribers[1].email);
    await dialog.accept();
  });
  await button("Désabonner").click();
  await expect(page.getByText("Retrait enregistré.")).toBeVisible();
  await expect(page.getByText(/Retiré · site/)).toBeVisible();

  await button("Automatisations").click();
  await page.getByRole("button", { name: /Formation des alliés/ }).click();
  await text("Texte").fill("Retrouvez votre formation.");
  await text("Délais en jours").fill("2, 6, 12");
  await button("Enregistrer la règle").click();
  await expect(page.getByText("Automatisation enregistrée.")).toBeVisible();

  await button("Infolettres").click();
  await expect(text("Objet du courriel")).toHaveValue(message.subject);
  await expect(page.getByText(/1 destinataire admissible/)).toBeVisible();
  // Le navigateur interprète datetime-local dans le fuseau de l’administrateur.
  const localDate = await page.evaluate(() => {
    const date = new Date("2090-02-10T15:00:00.000Z");
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  await page.getByLabel(/Date et heure locales/).fill(localDate);
  page.once("dialog", (dialog) => dialog.dismiss());
  await button("Programmer la diffusion").click();
  expect(actions).toEqual(["brouillon", "retrait", "formation"]);
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain(message.subject);
    expect(dialog.message()).toContain("Congrès");
    await dialog.accept();
  });
  await button("Programmer la diffusion").click();
  await expect(page.getByText(/Diffusion programmée/)).toBeVisible();
  await expect(page.getByText(/Programmé · Congrès/)).toBeVisible();
  expect(actions).toEqual(["brouillon", "retrait", "formation", "programmation"]);
  expect(unexpected).toEqual([]);
});
