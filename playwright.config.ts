import { defineConfig } from "@playwright/test";

const production = process.env.PLAYWRIGHT_PRODUCTION === "true";
const port = Number(process.env.PLAYWRIGHT_PORT ?? 3002);
const baseURL = `http://127.0.0.1:${port}`;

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
    command: `node frontend/node_modules/next/dist/bin/next ${production ? "start" : "dev"} frontend -p ${port} -H 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: !production,
    timeout: 120_000
  }
});
