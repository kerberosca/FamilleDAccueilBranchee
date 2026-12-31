import { logoCid } from "./email-logo";

export type FamilyBillingEmailKind =
  | "PAYMENT_RECEIPT"
  | "PAYMENT_FAILED"
  | "CANCELLATION_SCHEDULED"
  | "SUBSCRIPTION_CANCELED"
  | "REFUND_RECEIPT";

export type FamilyBillingEmailInput = {
  kind: FamilyBillingEmailKind;
  displayName?: string;
  amount?: number;
  currency?: string;
  subtotalAmount?: number;
  taxAmount?: number;
  discountAmount?: number;
  periodEnd?: Date | string | null;
  hostedInvoiceUrl?: string | null;
  invoiceNumber?: string | null;
  accountUrl: string;
  /** Réservé aux maquettes envoyées au propriétaire, jamais aux événements Stripe. */
  preview?: boolean;
};

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function accountUrl(value: string): URL {
  const url = new URL(value);
  const production = url.protocol === "https:" &&
    ["familledaccueilbranchee.ca", "www.familledaccueilbranchee.ca"].includes(url.hostname);
  const development = ["http:", "https:"].includes(url.protocol) &&
    ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((!production && !development) || url.username || url.password || url.pathname !== "/me" || /[\r\n]/.test(value)) {
    throw new Error("billing_email_account_url_invalid");
  }
  url.search = "";
  url.hash = "";
  return url;
}

function invoiceUrl(value?: string | null): string | null {
  if (!value || /[\r\n]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password ||
        !["invoice.stripe.com", "pay.stripe.com"].includes(url.hostname) ||
        !/^\/(i|invoice)\//.test(url.pathname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function money(value: number, currency: string): string {
  if (currency.toUpperCase() !== "CAD" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("billing_email_amount_invalid");
  }
  return `${new Intl.NumberFormat("fr-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100)} $ CAD`;
}

function dateLabel(value?: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("fr-CA", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Toronto" }).format(date);
}

export function buildFamilyBillingEmail(input: FamilyBillingEmailInput): { subject: string; html: string } {
  const account = accountUrl(input.accountUrl);
  const invoice = invoiceUrl(input.hostedInvoiceUrl);
  const currency = input.currency ?? "CAD";
  const amount = input.amount === undefined ? null : money(input.amount, currency);
  const end = dateLabel(input.periodEnd);
  const messages: Record<FamilyBillingEmailKind, { subject: string; title: string; intro: string; label: string; status: string; color: string }> = {
    PAYMENT_RECEIPT: {
      subject: "FAB — Votre reçu de paiement", title: "Merci de faire partie de FAB.",
      intro: "Votre facture d’abonnement est acquittée. Retrouvez les détails de votre paiement et votre facture dans cet espace.",
      label: "Montant payé", status: "Paiement confirmé", color: "#166b51"
    },
    PAYMENT_FAILED: {
      subject: "FAB — Votre paiement demande votre attention", title: "Un petit suivi pour votre abonnement.",
      intro: "Le paiement de votre abonnement n’a pas abouti. Ouvrez votre compte FAB pour vérifier votre moyen de paiement et régulariser votre situation.",
      label: "Montant à régler", status: "Paiement à vérifier", color: "#96600f"
    },
    CANCELLATION_SCHEDULED: {
      subject: "FAB — Votre annulation est programmée", title: "Votre demande a bien été reçue.",
      intro: "Votre abonnement ne sera pas renouvelé. Retrouvez sa date de fin et l’état de votre accès dans votre compte FAB.",
      label: "Fin prévue de l’abonnement", status: "Annulation programmée", color: "#4c4b87"
    },
    SUBSCRIPTION_CANCELED: {
      subject: "FAB — Votre abonnement est terminé", title: "Merci pour votre confiance.",
      intro: "Votre abonnement famille est terminé. Retrouvez les renseignements de votre compte et vos factures dans votre espace FAB.",
      label: "Votre abonnement", status: "Abonnement terminé", color: "#4c4b87"
    },
    REFUND_RECEIPT: {
      subject: "FAB — Votre remboursement est confirmé", title: "Votre remboursement a été émis.",
      intro: "Un remboursement lié à votre abonnement FAB a été confirmé. Le délai d’apparition sur votre relevé dépend de votre établissement financier.",
      label: "Montant remboursé", status: "Remboursement confirmé", color: "#166b51"
    }
  };
  const message = messages[input.kind];
  if (!message) throw new Error("billing_email_kind_invalid");
  const name = input.displayName?.replace(/[\r\n\t]/g, " ").trim().slice(0, 120);
  const greeting = name ? `Bonjour ${name},` : "Bonjour,";
  const line = (label: string, value: string, emphasize = false) => `<tr><td style="padding:9px 0;color:#655e78;font-size:14px;${emphasize ? "font-weight:700;" : ""}">${escape(label)}</td><td align="right" style="padding:9px 0;color:#241c3e;font-size:14px;white-space:nowrap;${emphasize ? "font-weight:700;" : ""}">${escape(value)}</td></tr>`;
  const details: string[] = [];
  if (input.kind === "PAYMENT_RECEIPT") {
    if (input.subtotalAmount !== undefined) details.push(line("Sous-total", money(input.subtotalAmount, currency)));
    if (input.discountAmount !== undefined && input.discountAmount > 0) details.push(line("Rabais appliqué", `− ${money(input.discountAmount, currency)}`));
    if (input.taxAmount !== undefined) details.push(line("Taxes", money(input.taxAmount, currency)));
  }
  if (input.invoiceNumber) details.push(line("Facture", input.invoiceNumber.slice(0, 80)));
  if (end && input.kind === "PAYMENT_RECEIPT") details.push(line("Période payée jusqu’au", end));
  const mainValue = input.kind === "CANCELLATION_SCHEDULED"
    ? end ?? "Consulter mon compte"
    : input.kind === "SUBSCRIPTION_CANCELED" ? "Terminé" : amount ?? "Voir votre compte";
  const actionUrl = input.kind === "PAYMENT_RECEIPT" && invoice ? invoice : account.href;
  const actionLabel = input.kind === "PAYMENT_RECEIPT" && invoice ? "Consulter ma facture" : "Ouvrir mon compte FAB";
  const note = input.kind === "PAYMENT_RECEIPT"
    ? "Votre facture officielle est créée par Stripe. Vous pouvez y consulter les taxes et télécharger le PDF."
    : input.kind === "CANCELLATION_SCHEDULED"
      ? "Vous pouvez consulter l’état de votre abonnement dans votre compte FAB."
      : "Vous pouvez consulter vos factures et gérer votre abonnement depuis votre compte FAB.";
  const preheader = input.preview ? "Exemple de présentation — aucun paiement n’a été effectué." : `${message.status}. ${note}`;
  const preview = input.preview ? `<tr><td style="background:#fff4d6;color:#715019;padding:12px 28px;font-size:12px;line-height:1.5;text-align:center;"><strong>APERÇU</strong> · Montants fictifs. Aucun paiement n’a été effectué.</td></tr>` : "";
  const subject = `${input.preview ? "[APERÇU] " : ""}${message.subject}`;
  return {
    subject,
    html: `<!doctype html>
<html lang="fr-CA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escape(subject)}</title>
<style>@media only screen and (max-width:480px){.outer{padding:16px 10px!important}.content{padding:28px 22px!important}.header{padding:24px 22px!important}.amount{font-size:33px!important}.headline{font-size:27px!important}.summary{padding:22px!important}}</style></head>
<body style="margin:0;padding:0;background:#f2f3fa;color:#241c3e;font-family:Arial,Helvetica,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#f2f3fa;mso-hide:all;">${escape(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f3fa;"><tr><td align="center" class="outer" style="padding:36px 16px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;border:1px solid #e2e1ed;border-radius:22px;overflow:hidden;background:#fff;">
${preview}
<tr><td class="header" style="padding:26px 32px;background:#15112c;border-bottom:4px solid #48cce1;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td width="60" style="vertical-align:middle;"><img src="${logoCid}" alt="FAB" width="52" height="52" style="display:block;border:0;object-fit:contain;"></td><td style="padding-left:12px;vertical-align:middle;"><div style="color:#fff;font-size:24px;font-weight:800;letter-spacing:1px;">FAB</div><div style="color:#c7c2dc;font-size:12px;line-height:1.7;">Famille d’accueil branchée</div></td><td align="right" style="font-size:10px;color:#83deeb;letter-spacing:1.5px;line-height:1.6;">VOTRE<br>ABONNEMENT</td></tr></table>
</td></tr>
<tr><td class="content" style="padding:36px 32px 32px;">
<span style="display:inline-block;border:1px solid #dce9e4;background:#f3f9f6;border-radius:30px;padding:7px 11px;font-size:11px;font-weight:700;color:${message.color};">${escape(message.status)}</span>
<h1 class="headline" style="margin:21px 0 18px;font-size:31px;line-height:1.2;font-weight:800;letter-spacing:-0.6px;color:#241c3e;">${escape(message.title)}</h1>
<p style="font-size:15px;line-height:1.7;color:#615a73;margin:0 0 6px;">${escape(greeting)}</p>
<p style="font-size:15px;line-height:1.7;color:#615a73;margin:0 0 26px;">${escape(message.intro)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e6e1f1;border-radius:16px;background:#f8f6fc;"><tr><td class="summary" style="padding:26px;">
<div style="font-size:11px;letter-spacing:1.3px;color:#6a6281;font-weight:700;text-transform:uppercase;">${escape(message.label)}</div>
<div class="amount" style="font-size:${amount && !["CANCELLATION_SCHEDULED", "SUBSCRIPTION_CANCELED"].includes(input.kind) ? "40" : "27"}px;line-height:1.25;font-weight:800;letter-spacing:-1px;color:#241c3e;margin:10px 0 5px;">${escape(mainValue)}</div>
${amount ? `<div style="font-size:12px;line-height:1.6;color:#787089;">Abonnement famille FAB</div>` : ""}
${details.length ? `<div style="height:1px;background:#e0dbea;margin:20px 0 9px;"></div><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${details.join("")}</table>` : ""}
</td></tr></table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:26px 0 14px;"><tr><td align="center" bgcolor="#3167b9" style="border-radius:11px;"><a href="${escape(actionUrl)}" style="display:block;text-decoration:none;color:#fff;font-size:15px;font-weight:700;line-height:1.5;padding:16px 20px;">${escape(actionLabel)} &nbsp; →</a></td></tr></table>
<p style="font-size:12px;line-height:1.7;color:#827a92;text-align:center;margin:0 0 25px;">${escape(note)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid #ece9f2;"><tr><td style="padding-top:21px;font-size:13px;line-height:1.7;color:#6a637a;">Un réseau pour vous accompagner.<br><strong style="color:#423858;">Vos alliés, à portée de main.</strong></td><td align="right" style="padding-top:21px;vertical-align:bottom;"><a href="${escape(account.href)}" style="font-size:12px;color:#3167b9;text-decoration:underline;">Mon espace FAB</a></td></tr></table>
</td></tr>
<tr><td style="padding:21px 32px;background:#f8f9fc;border-top:1px solid #eeedf4;font-size:11px;color:#8a8397;line-height:1.7;text-align:center;">Famille d’accueil branchée<br>Ce courriel concerne votre abonnement famille FAB.<br><a href="${escape(account.href)}" style="color:#706783;text-decoration:underline;">Gérer mon abonnement et mes factures</a></td></tr>
</table>
<p style="font-size:10px;line-height:1.6;color:#aaa4b5;text-align:center;margin:18px 0 0;">FAB · Un peu de soutien, beaucoup de possibilités.</p>
</td></tr></table></body></html>`
  };
}
