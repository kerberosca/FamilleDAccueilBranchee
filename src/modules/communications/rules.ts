export type Rule = {
  key: string;
  enabled: boolean;
  subject: string;
  title: string;
  body: string;
  delays: number[];
};

export const defaultRules: Record<string, Rule> = {
  TRAINING: {
    key: "TRAINING",
    enabled: true,
    delays: [3, 7, 14],
    subject: "Votre formation d’allié FAB",
    title: "Poursuivez votre formation",
    body: "Reprenez votre formation à votre rythme. Votre progression est enregistrée."
  },
  DRAFT: {
    key: "DRAFT",
    enabled: false,
    delays: [2, 7],
    subject: "Votre candidature chez FAB",
    title: "Votre candidature vous attend",
    body: "Reprenez votre candidature à la dernière étape enregistrée. Le brouillon est conservé 30 jours après votre dernière modification."
  },
  DOCUMENTS: {
    key: "DOCUMENTS",
    enabled: false,
    delays: [7, 14],
    subject: "Un suivi pour votre dossier FAB",
    title: "Complétez votre dossier",
    body: "Consultez votre espace privé pour voir les pièces qui restent à fournir."
  },
  FAMILY: {
    key: "FAMILY",
    enabled: false,
    delays: [7],
    subject: "Vos besoins sur FAB",
    title: "Précisez ce qui vous aiderait",
    body: "Vous pouvez ajouter un besoin ou une disponibilité à votre profil pour aider les alliés à mieux vous connaître. Ces renseignements sont facultatifs."
  },
  WELCOME: {
    key: "WELCOME",
    enabled: true,
    delays: [0],
    subject: "Bienvenue à l’infolettre de FAB",
    title: "Merci de votre inscription",
    body: "Vous recevrez les nouvelles de Famille d’accueil branchée et les prochaines étapes du lancement."
  }
};
