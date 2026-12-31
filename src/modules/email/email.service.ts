import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Resend } from "resend";
import { clientDeliveryPaused } from "./client-delivery";
import { logoAttachment, logoCid } from "./email-logo";

export type SendMailOptions = {
  /** Seuls les liens de confirmation et de récupération demandés restent disponibles avant le lancement. */
  purpose?: "email-verification" | "password-reset";
  to: string;
  subject: string;
  html: string;
  /** Optionnel : expéditeur (sinon EMAIL_FROM) */
  from?: string;
  /** Clé stable pour reprendre un envoi sans créer de doublon chez Resend. */
  idempotencyKey?: string;
  /** Les courriels financiers ne doivent pas écrire leur contenu ou destinataire dans les logs. */
  sensitive?: boolean;
};

export type SendMailResult = {
  ok: boolean;
  error?: string;
  messageId?: string;
  delivered: boolean;
};

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly resend: Resend | null = null;
  private readonly from: string;
  private readonly deliveryMode: "live" | "log" | "allowlist";
  private readonly allowlist: Set<string>;

  constructor(private readonly configService: ConfigService) {
    const apiKey = (this.configService.get<string>("RESEND_API_KEY", "") ?? "").trim();
    this.from =
      (this.configService.get<string>("EMAIL_FROM", "") ?? "").trim() ||
      "FAB <onboarding@resend.dev>";
    const configuredMode = (this.configService.get<string>("EMAIL_DELIVERY_MODE", "") ?? "").trim().toLowerCase();
    this.deliveryMode =
      configuredMode === "live" || configuredMode === "allowlist" || configuredMode === "log"
        ? configuredMode
        : this.configService.get<string>("NODE_ENV") === "production"
          ? "live"
          : "log";
    this.allowlist = new Set(
      (this.configService.get<string>("EMAIL_ALLOWLIST", "") ?? "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
    );
    if (apiKey) {
      this.resend = new Resend(apiKey);
      this.logger.log(`Resend configuré : mode courriel ${this.deliveryMode}.`);
    } else {
      this.logger.warn(
        "RESEND_API_KEY non configuré : les emails ne seront pas envoyés (log uniquement)."
      );
    }
  }

  /**
   * Envoie un email. Une simulation ne doit jamais journaliser le contenu ni les liens privés.
   */
  async send(options: SendMailOptions): Promise<SendMailResult> {
    if (options.purpose !== "email-verification" && options.purpose !== "password-reset" &&
        clientDeliveryPaused(this.configService)) {
      return { ok: false, delivered: false, error: "client_delivery_paused" };
    }
    const { to, subject, html, from, idempotencyKey, sensitive = false } = options;
    const fromAddress = from ?? this.from;

    if (idempotencyKey && !/^[\x21-\x7E]{1,256}$/.test(idempotencyKey)) {
      return { ok: false, delivered: false, error: "email_idempotency_key_invalid" };
    }

    const normalizedTo = to.trim().toLowerCase();
    const blockedByMode =
      this.deliveryMode === "log" ||
      (this.deliveryMode === "allowlist" && !this.allowlist.has(normalizedTo));
    if (sensitive && this.deliveryMode === "live" && !this.resend) {
      this.logger.warn("Service d'envoi des courriels financiers non configuré.");
      return { ok: false, delivered: false, error: "email_provider_not_configured" };
    }
    if (!this.resend || blockedByMode) {
      const reason = !this.resend ? "pas de clé" : `mode ${this.deliveryMode}`;
      if (sensitive) {
        this.logger.log(`Courriel financier non envoyé : ${reason}.`);
      } else {
        this.logger.log(`Courriel simulé (${reason}).`);
      }
      return { ok: true, delivered: false };
    }

    try {
      const payload = {
        from: fromAddress,
        to: [to],
        subject,
        ...(html.includes('src="' + logoCid + '"') && { attachments: [logoAttachment()] }),
        html
      };
      const { data, error } = idempotencyKey
        ? await this.resend.emails.send(payload, { idempotencyKey })
        : await this.resend.emails.send(payload);
      if (error) {
        const message = sensitive ? "email_provider_rejected" : error.message;
        this.logger.warn(sensitive ? "Envoi du courriel financier refusé par le fournisseur." : `Envoi email échoué: ${error.message} (to=${to})`);
        return { ok: false, error: message, delivered: false };
      }
      if (sensitive && !data?.id) {
        return { ok: false, delivered: false, error: "email_provider_response_invalid" };
      }
      this.logger.log(sensitive ? "Courriel financier accepté par le fournisseur." : `Email envoyé: ${data?.id} -> ${to}`);
      return { ok: true, messageId: data?.id, delivered: true };
    } catch (err) {
      const message = sensitive ? "email_provider_exception" : err instanceof Error ? err.message : String(err);
      this.logger.warn(sensitive ? "Erreur lors de l'envoi du courriel financier." : `Envoi email exception: ${message} (to=${to})`);
      return { ok: false, error: message, delivered: false };
    }
  }
}
