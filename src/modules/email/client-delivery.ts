import { ConfigService } from "@nestjs/config";

// Une date future ne vaut pas autorisation de programmer le lancement.
const startedAt = Date.now();

export function clientDeliveryStart(config: ConfigService): Date | undefined {
  const value = config.get<string>("CLIENT_EMAILS_GO_LIVE_AT")?.trim();
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return undefined;
  const start = new Date(value);
  if (!Number.isFinite(start.getTime()) || start.getTime() > startedAt) return undefined;
  const normalized = value.includes(".") ? value : value.replace("Z", ".000Z");
  if (start.toISOString() !== normalized) return undefined;
  return start;
}

export function clientDeliveryPaused(config: ConfigService): boolean {
  const configured = config.get<string>("CLIENT_EMAILS_GO_LIVE_AT")?.trim();
  if (!configured) return config.get<string>("NODE_ENV") === "production";
  return !clientDeliveryStart(config);
}
