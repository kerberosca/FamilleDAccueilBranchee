import { defineConfig } from "@playwright/test";

const production = process.env.PLAYWRIGHT_PRODUCTION === "true";
const port = Number(process.env.PLAYWRIGHT_PORT ?? 3002);
// Le témoin de renouvellement SameSite=Lax exige le même hôte côté page et côté API.
const apiURL = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:3000/api/v1";
const hostname = new URL(apiURL, "http://127.0.0.1").hostname === "localhost" ? "localhost" : "127.0.0.1";
const baseURL = `http://${hostname}:${port}`;

export default defineConfig({
  testDir: "./test/ui",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL,
    channel: "msedge",
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  webServer: {
    // Next et Tailwind doivent résoudre les chemins depuis le même dossier que le build.
    cwd: "./frontend",
    env: { NEXT_PUBLIC_API_URL: apiURL },
    command: `node node_modules/next/dist/bin/next ${production ? "start" : "dev"} -p ${port} -H ${hostname}`,
    url: baseURL,
    reuseExistingServer: !production,
    timeout: 120_000
  }
});
