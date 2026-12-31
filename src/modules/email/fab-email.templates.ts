import { logoCid } from "./email-logo";

type FabEmailAction = {
  label: string;
  href: string;
};

type FabEmailOptions = {
  title: string;
  eyebrow?: string;
  intro: string;
  sections?: { title: string; body: string }[];
  action?: FabEmailAction;
  note?: string;
  footerText?: string;
  unsubscribeUrl?: string;
  photo?: string;
  broadcast?: boolean;
  frontendUrl: string;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function absoluteUrl(frontendUrl: string, path: string): string {
  return `${frontendUrl.replace(/\/$/, "")}${path}`;
}

export function buildFabEmail(options: FabEmailOptions): string {
  const sections = options.sections ?? [];
  const safeTitle = escapeHtml(options.title);
  const safeIntro = escapeHtml(options.intro).replace(/\n/g, "<br>");
  const safeEyebrow = escapeHtml(options.eyebrow ?? "Famille d'accueil branchée");
  const safeNote = options.note ? escapeHtml(options.note) : null;

  return `
<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${safeTitle}</title>
  </head>
  <body style="margin:0;background:#100c26;color:#f8fafc;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#100c26;padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;overflow:hidden;border-radius:24px;background:#ffffff;color:#211a3e;border:1px solid #e4def4;">
            <tr>
              <td style="background:#080817;padding:24px 28px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td width="56" style="width:56px;vertical-align:middle;">
                      <img src="${options.broadcast ? escapeHtml(absoluteUrl(options.frontendUrl, "/images/logo-courriel.png")) : logoCid}" width="56" height="56" alt="FAB" style="display:block;border:0;width:56px;height:56px;color:#fff;">
                    </td>
                    <td style="vertical-align:middle;padding-left:14px;">
                      <div style="font-size:22px;font-weight:800;letter-spacing:-0.01em;color:#ffffff;">FAB</div>
                      <div style="font-size:13px;color:#9eeaf9;">Famille d'accueil branchée</div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:34px 28px 28px;">
                <div style="display:inline-block;border:1px solid #d9d2ec;border-radius:999px;padding:7px 13px;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#5a5275;">
                  ${safeEyebrow}
                </div>
                <h1 style="margin:18px 0 12px;font-size:30px;line-height:1.15;color:#211a3e;">${safeTitle}</h1>
                <p style="margin:0 0 22px;font-size:16px;line-height:1.65;color:#4d4669;">${safeIntro}</p>
                ${options.photo ? `<img src="${escapeHtml(options.photo)}" alt="" width="580" style="display:block;max-width:100%;height:auto;border-radius:12px;">` : ""}
                ${
                  sections.length > 0
                    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0;border-collapse:separate;border-spacing:0 10px;">
                        ${sections
                          .map(
                            (section) => `
                              <tr>
                                <td style="border:1px solid #e7e1f2;border-radius:16px;background:#f8f6fc;padding:16px 18px;">
                                  <div style="font-size:15px;font-weight:800;color:#2a2247;margin-bottom:5px;">${escapeHtml(section.title)}</div>
                                  <div style="font-size:14px;line-height:1.55;color:#5a5275;">${escapeHtml(section.body)}</div>
                                </td>
                              </tr>`
                          )
                          .join("")}
                      </table>`
                    : ""
                }
                ${
                  options.action
                    ? `<p style="margin:26px 0 18px;">
                        <a href="${escapeHtml(options.action.href)}" style="display:inline-block;border-radius:12px;background:#3368bd;color:#ffffff;text-decoration:none;font-size:15px;font-weight:800;padding:14px 20px;">
                          ${escapeHtml(options.action.label)}
                        </a>
                      </p>`
                    : ""
                }
                ${
                  safeNote
                    ? `<p style="margin:18px 0 0;border-left:4px solid #21c7df;background:#eefcff;padding:13px 15px;border-radius:10px;font-size:14px;line-height:1.55;color:#31515d;">${safeNote}</p>`
                    : ""
                }
              </td>
            </tr>
            <tr>
              <td style="background:#f4f0fb;padding:18px 28px;font-size:12px;line-height:1.55;color:#71688b;">
                ${escapeHtml(options.footerText ?? "Vous recevez ce courriel parce que vous avez un compte sur FAB. Pour toute question, répondez à ce message ou contactez l'équipe.")}
                ${options.unsubscribeUrl ? `<br><a href="${escapeHtml(options.unsubscribeUrl)}" style="color:#345a9b">Me désabonner de l’infolettre</a>` : ""}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`.trim();
}

export function buildAllyWelcomeEmail(params: {
  displayName: string;
  allyTypeLabel: string;
  frontendUrl: string;
}): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Bienvenue parmi les alliés FAB",
    title: `Bienvenue ${params.displayName}`,
    intro:
      "Votre candidature allié a bien été reçue. Merci d'offrir votre présence et vos services aux familles d'accueil.",
    sections: [
      {
        title: "Prochaine étape",
        body: "Votre profil est maintenant en attente de vérification par l'équipe FAB avant publication."
      },
      {
        title: "Type d'allié",
        body: params.allyTypeLabel
      },
      {
        title: "À préparer",
        body: "Gardez vos références et documents de vérification à portée de main. Nous pourrons vous les demander pendant la validation."
      }
    ],
    action: { label: "Voir mon profil", href: absoluteUrl(params.frontendUrl, "/me") },
    note: "Nous vous aviserons lorsque votre profil sera vérifié ou si des informations supplémentaires sont nécessaires."
  });
}

export function buildEmailVerificationEmail(params: {
  displayName: string;
  verificationUrl: string;
  frontendUrl: string;
}): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Sécurité du compte",
    title: "Confirmez votre adresse de connexion",
    intro: `Bonjour ${params.displayName}, confirmez cette adresse courriel pour sécuriser votre compte FAB.`,
    sections: [
      {
        title: "Pourquoi la confirmer?",
        body: "Cette adresse sert à vous connecter et à recevoir les messages liés à votre compte et à votre formation."
      },
      {
        title: "Courriel public de contact",
        body: "Vous pourrez conserver une adresse différente dans votre profil pour les communications avec les familles."
      },
      {
        title: "Durée de validité",
        body: "Ce lien est valide pendant 24 heures."
      }
    ],
    action: { label: "Confirmer mon adresse", href: params.verificationUrl },
    note: "Votre espace demeure accessible, mais certaines actions sensibles resteront limitées tant que cette adresse n'est pas confirmée."
  });
}

export function buildAllyProfileUpdatedEmail(params: {
  displayName: string;
  frontendUrl: string;
}): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Profil allié mis à jour",
    title: "Vos modifications ont été enregistrées",
    intro: `Bonjour ${params.displayName}, les changements apportés à votre profil allié ont bien été sauvegardés.`,
    sections: [
      {
        title: "Validation",
        body: "Si vos modifications touchent votre offre de service ou vos informations de vérification, l'équipe FAB pourra les réviser."
      },
      {
        title: "Visibilité",
        body: "Les informations publiées restent soumises aux statuts de vérification et de publication de votre profil."
      }
    ],
    action: { label: "Revoir mon profil", href: absoluteUrl(params.frontendUrl, "/me") },
    note: "Si vous n'êtes pas à l'origine de cette modification, contactez l'équipe FAB rapidement."
  });
}

export function buildAllyTrainingEmail(params: {
  displayName: string;
  kind: "ASSIGNMENT" | "DAY_3" | "DAY_7" | "DAY_14" | "SUCCESS";
  progressPercent: number;
  frontendUrl: string;
}): string {
  const progress = Math.max(0, Math.min(100, Math.round(params.progressPercent)));
  const copy = {
    ASSIGNMENT: {
      eyebrow: "Votre formation allié FAB",
      title: "Votre formation est prête",
      intro: `Bonjour ${params.displayName}, votre candidature est complétée. Vous pouvez maintenant commencer la formation des alliés directement dans FAB.`,
      note: "Votre progression est sauvegardée automatiquement; vous pourrez reprendre là où vous vous êtes arrêté."
    },
    DAY_3: {
      eyebrow: "Rappel formation FAB",
      title: "Prêt à commencer votre formation?",
      intro: `Bonjour ${params.displayName}, votre formation allié n'a pas encore été commencée. Elle demeure accessible dans votre compte FAB.`,
      note: "La formation vous prépare à offrir un soutien sécurisant, concret et respectueux aux familles d'accueil."
    },
    DAY_7: {
      eyebrow: "Votre progression FAB",
      title: "Continuez sur votre belle lancée",
      intro: `Bonjour ${params.displayName}, votre formation allié est complétée à ${progress} %. Quelques étapes vous séparent encore du test officiel.`,
      note: "Même une courte séance suffit : FAB vous ramènera automatiquement à votre prochaine étape."
    },
    DAY_14: {
      eyebrow: "Dernier rappel formation FAB",
      title: "Votre parcours allié vous attend",
      intro: `Bonjour ${params.displayName}, votre formation est toujours disponible et votre progression de ${progress} % a été conservée.`,
      note: "Si vous avez besoin d'aide pour poursuivre, répondez à ce courriel pour joindre l'équipe FAB."
    },
    SUCCESS: {
      eyebrow: "Formation réussie",
      title: "Félicitations, votre formation est réussie!",
      intro: `Bonjour ${params.displayName}, vous avez réussi la Formation des Alliés FAB. Les relances sont maintenant terminées et votre certificat est disponible.`,
      note: "L'équipe FAB poursuivra la validation de vos documents et de votre candidature avant la publication finale."
    }
  }[params.kind];
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: copy.eyebrow,
    title: copy.title,
    intro: copy.intro,
    sections:
      params.kind === "SUCCESS"
        ? [{ title: "Prochaine étape", body: "Téléchargez votre certificat et vérifiez que vos documents sont à jour dans votre profil." }]
        : [{ title: "Progression", body: `${progress} % de la formation complétée` }],
    action: {
      label: params.kind === "SUCCESS" ? "Voir mon certificat" : "Continuer ma formation",
      href: absoluteUrl(params.frontendUrl, "/me/formation")
    },
    note: copy.note
  });
}

export function buildTeamTrainingAttentionEmail(params: {
  displayName: string;
  email: string;
  frontendUrl: string;
}): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Parcours allié - intervention requise",
    title: "Trois tentatives au test officiel échouées",
    intro: `${params.displayName} (${params.email}) a utilisé ses trois tentatives au test officiel.`,
    sections: [
      {
        title: "Action suggérée",
        body: "Communiquez avec l'allié, puis réinitialisez ses essais depuis le tableau de bord si une nouvelle tentative est appropriée."
      }
    ],
    action: { label: "Ouvrir le suivi des alliés", href: absoluteUrl(params.frontendUrl, "/admin") }
  });
}

export function buildPasswordResetEmail(params: { resetUrl: string; frontendUrl: string }): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Sécurité du compte",
    title: "Réinitialisation de votre mot de passe",
    intro: "Une demande de réinitialisation de mot de passe a été faite pour votre compte FAB.",
    sections: [
      {
        title: "Durée de validité",
        body: "Ce lien est valide pendant 1 heure."
      },
      {
        title: "Vous n'avez rien demandé ?",
        body: "Vous pouvez ignorer ce courriel. Votre mot de passe actuel restera inchangé."
      }
    ],
    action: { label: "Réinitialiser mon mot de passe", href: params.resetUrl }
  });
}

export function buildAllyAdminStatusEmail(params: {
  displayName: string;
  verificationStatus?: string | null;
  publishStatus?: string | null;
  onboardingState?: string | null;
  frontendUrl: string;
}): string {
  const approved = params.verificationStatus === "VERIFIED" && params.publishStatus === "PUBLISHED";
  const rejected = params.verificationStatus === "REJECTED";
  const verificationStatus = statusLabel(ALLY_VERIFICATION_STATUS_LABELS, params.verificationStatus);
  const publishStatus = statusLabel(ALLY_PUBLISH_STATUS_LABELS, params.publishStatus);
  const onboardingState = statusLabel(ALLY_ONBOARDING_STATUS_LABELS, params.onboardingState);
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: approved ? "Profil allié approuvé" : rejected ? "Candidature allié révisée" : "Profil allié mis à jour",
    title: approved
      ? "Votre profil allié est approuvé"
      : rejected
        ? "Votre candidature ne peut pas être approuvée pour le moment"
        : "Votre profil allié a été mis à jour par l'équipe FAB",
    intro: approved
      ? `Bonjour ${params.displayName}, bonne nouvelle : votre profil allié est approuvé et peut maintenant être visible aux familles selon son statut de publication.`
      : rejected
        ? `Bonjour ${params.displayName}, après révision, votre candidature allié ne peut pas être approuvée pour le moment.`
        : `Bonjour ${params.displayName}, l'équipe FAB a mis à jour les statuts administratifs de votre profil allié.`,
    sections: [
      {
        title: "Statut de vérification",
        body: verificationStatus
      },
      {
        title: "Statut de publication",
        body: publishStatus
      },
      {
        title: "État du parcours",
        body: onboardingState
      }
    ],
    action: { label: "Voir mon profil", href: absoluteUrl(params.frontendUrl, "/me") },
    note: rejected
      ? "Pour toute question ou correction à apporter, contactez l'équipe FAB."
      : "Ces statuts contrôlent la visibilité de votre profil et les prochaines étapes de validation."
  });
}

const ALLY_VERIFICATION_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Brouillon",
  PENDING_VERIFICATION: "En attente de vérification",
  VERIFIED: "Vérifié",
  REJECTED: "Refusé"
};

const ALLY_PUBLISH_STATUS_LABELS: Record<string, string> = {
  HIDDEN: "Non publié",
  PUBLISHED: "Publié",
  SUSPENDED: "Suspendu"
};

const ALLY_ONBOARDING_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Brouillon",
  PENDING_PAYMENT: "Paiement en attente",
  PENDING_VERIFICATION: "En attente de vérification",
  VERIFIED: "Vérifié",
  PUBLISHED: "Publié",
  SUSPENDED: "Suspendu"
};

function statusLabel(labels: Record<string, string>, value?: string | null): string {
  if (!value) return "Inchangé";
  return labels[value] ?? value;
}

export function buildTeamNewAllyEmail(params: {
  displayName: string;
  email: string;
  allyTypeLabel: string;
  city: string;
  frontendUrl: string;
}): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Nouvelle candidature allié",
    title: "Un nouvel allié attend une approbation",
    intro: "Une nouvelle candidature allié vient d'être soumise sur FAB.",
    sections: [
      { title: "Nom", body: params.displayName },
      { title: "Courriel", body: params.email },
      { title: "Type d'allié", body: params.allyTypeLabel },
      { title: "Ville", body: params.city }
    ],
    action: { label: "Ouvrir l'administration", href: absoluteUrl(params.frontendUrl, "/admin") },
    note: "Vérifiez la candidature, les déclarations et les documents requis avant publication."
  });
}

export function buildTeamNewFamilyEmail(params: {
  displayName: string;
  email: string;
  city: string;
  frontendUrl: string;
}): string {
  return buildFabEmail({
    frontendUrl: params.frontendUrl,
    eyebrow: "Nouvelle famille inscrite",
    title: "Une nouvelle famille d'accueil s'est inscrite",
    intro: "Un nouveau compte famille vient d'être créé sur FAB.",
    sections: [
      { title: "Nom", body: params.displayName },
      { title: "Courriel", body: params.email },
      { title: "Ville", body: params.city }
    ],
    action: { label: "Ouvrir l'administration", href: absoluteUrl(params.frontendUrl, "/admin") },
    note: "Vous pouvez suivre cette inscription depuis l'onglet familles de l'administration."
  });
}
