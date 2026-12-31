"use client";

import Link from "next/link";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { Alert } from "./ui/alert";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Input } from "./ui/input";
import { PasswordStrength } from "./ui/password-strength";
import { apiPost } from "../lib/api";
import {
  ALLY_REGISTRATION_VERSION,
  AllyRegistrationPayload,
  emptyAllyRegistration,
  parseAllyRegistrationFromApi
} from "../lib/ally-registration";

export type AllyType = "MENAGE" | "GARDIENS" | "AUTRES";

export type AllyRegisterSubmitPayload = {
  email: string;
  password: string;
  displayName: string;
  postalCode: string;
  city: string;
  region: string;
  allyType: AllyType;
  contactPhone: string;
  acceptPolicy: boolean;
  allyRegistration: AllyRegistrationPayload;
};

type DraftAnswers = Omit<AllyRegisterSubmitPayload, "email" | "password" | "allyType"> & { allyType: AllyType | null };

export type AllyDraft = { step: number; payload: DraftAnswers; remindersAllowed: boolean; updatedAt: string };

type Props = {
  mode: "register" | "add" | "update";
  /** Inscription : appelé à la dernière étape. */
  onRegister?: (payload: AllyRegisterSubmitPayload) => Promise<void>;
  onAdd?: (payload: Omit<AllyRegisterSubmitPayload, "email" | "password">, draftUpdatedAt?: string) => Promise<void>;
  accountEmail?: string;
  draft?: AllyDraft | null;
  onSaveDraft?: (data: Omit<AllyDraft, "updatedAt"> & { expectedUpdatedAt?: string }) => Promise<{ updatedAt: string }>;
  onDiscardDraft?: () => Promise<void>;
  /** Mise à jour profil existant */
  onUpdate?: (payload: {
    allyRegistration: AllyRegistrationPayload;
    allyType: AllyType;
    contactPhone: string;
    displayName: string;
    postalCode: string;
    city: string;
    region: string;
  }) => Promise<void>;
  initialRegistration?: unknown;
  initialDisplayName?: string;
  initialPostalCode?: string;
  initialCity?: string;
  initialRegion?: string;
  initialContactPhone?: string;
  initialAllyType?: AllyType | null;
};

const ALLY_TYPE_LABELS: Record<AllyType, string> = {
  GARDIENS: "Gardien compétent",
  MENAGE: "Entretien Ménage",
  AUTRES: "Tutorat"
};

const ALLY_OPTIONS: { value: AllyType; label: string }[] = [
  { value: "GARDIENS", label: ALLY_TYPE_LABELS.GARDIENS },
  { value: "MENAGE", label: ALLY_TYPE_LABELS.MENAGE },
  { value: "AUTRES", label: ALLY_TYPE_LABELS.AUTRES }
];

const onlyDigits = (value: string) => value.replace(/\D/g, "");

const sanitizeDecimal = (value: string) => {
  const cleaned = value.replace(/[^\d.,]/g, "").replace(",", ".");
  const [integer = "", ...decimalParts] = cleaned.split(".");
  const decimal = decimalParts.join("");
  return decimalParts.length > 0 ? `${integer}.${decimal.slice(0, 2)}` : integer;
};

const isPositiveInteger = (value: string) => /^[1-9]\d*$/.test(value.trim());

const isPositiveDecimal = (value: string) => {
  const normalized = value.trim().replace(",", ".");
  return /^(?:[1-9]\d*|0)(?:\.\d{1,2})?$/.test(normalized) && Number(normalized) > 0;
};

const SERVICE_OPTIONS: Record<AllyType, { intro: string; labels: Record<"repitSoiree" | "repitNuit" | "repitWeekend" | "repitUrgence", string> }> = {
  GARDIENS: {
    intro:
      "Choisissez les types de répit que vous pouvez offrir. Ces choix décrivent aussi les moments où vous êtes disponible lorsqu'ils se recoupent.",
    labels: {
      repitSoiree: "Répit en soirée",
      repitNuit: "Répit de nuit",
      repitWeekend: "Répit de fin de semaine",
      repitUrgence: "Urgence ou dépannage ponctuel"
    }
  },
  MENAGE: {
    intro: "Choisissez les services d'aide à la maison que vous pouvez offrir.",
    labels: {
      repitSoiree: "Entretien ménager régulier",
      repitNuit: "Préparation de repas ou courses",
      repitWeekend: "Grand ménage ou remise en ordre",
      repitUrgence: "Aide ponctuelle ou dépannage"
    }
  },
  AUTRES: {
    intro: "Choisissez les services de tutorat ou d'accompagnement que vous pouvez offrir.",
    labels: {
      repitSoiree: "Aide aux devoirs",
      repitNuit: "Tutorat scolaire",
      repitWeekend: "Accompagnement éducatif",
      repitUrgence: "Soutien ponctuel avant examen ou remise"
    }
  }
};

const STEP_LABELS_REGISTER = [
  "Bienvenue",
  "Compte",
  "Type & lieu",
  "Informations générales",
  "Compétences",
  "Offre de service",
  "Engagement",
  "Récapitulatif"
];

export function AllyOnboardingWizard({
  mode,
  onRegister,
  onAdd,
  accountEmail,
  draft,
  onSaveDraft,
  onDiscardDraft,
  onUpdate,
  initialRegistration = draft?.payload.allyRegistration,
  initialDisplayName = draft?.payload.displayName ?? "",
  initialPostalCode = draft?.payload.postalCode ?? "",
  initialCity = draft?.payload.city ?? "",
  initialRegion = draft?.payload.region ?? "QC",
  initialContactPhone = draft?.payload.contactPhone ?? "",
  initialAllyType = draft?.payload.allyType ?? null
}: Props) {
  const isRegister = mode !== "update";
  const isAdd = mode === "add";
  const [step, setStep] = useState(draft?.step ?? (isAdd ? 1 : 0));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState("");
  const [remindersAllowed, setRemindersAllowed] = useState(draft?.remindersAllowed ?? false);
  const [lastSave, setLastSave] = useState(draft ? { step: draft.step, updatedAt: draft.updatedAt } : null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acceptPolicy, setAcceptPolicy] = useState(draft?.payload.acceptPolicy ?? false);
  const [allyType, setAllyType] = useState<AllyType | null>(initialAllyType);
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [postalCode, setPostalCode] = useState(initialPostalCode);
  const [city, setCity] = useState(initialCity);
  const [region, setRegion] = useState(initialRegion);
  const [contactPhone, setContactPhone] = useState(initialContactPhone);

  const [reg, setReg] = useState<AllyRegistrationPayload>(() => {
    const parsed = parseAllyRegistrationFromApi(initialRegistration);
    return parsed ?? emptyAllyRegistration();
  });

  const maxStep = isRegister ? 7 : 5;
  const selectedAllyType = allyType ?? "GARDIENS";
  const isChildCareOffer = selectedAllyType === "GARDIENS";
  const isTutoringOffer = selectedAllyType === "AUTRES";

  useEffect(() => {
    if (isRegister && step === 3 && !reg.section1.sectorServiced.trim() && city.trim()) {
      setReg((r) => ({ ...r, section1: { ...r.section1, sectorServiced: city.trim() } }));
    }
  }, [isRegister, step, city, reg.section1.sectorServiced]);

  async function requestConfirmation() {
    setLoading(true);
    setError(null);
    try {
      await apiPost("/auth/ally-draft/invite", { body: { email: email.trim() } });
      setSentTo(email.trim());
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Envoi impossible. Réessayez.");
    } finally {
      setLoading(false);
    }
  }

  async function moveTo(nextStep: number, optIn = remindersAllowed) {
    setError(null);
    if (onSaveDraft && nextStep >= 1 && acceptPolicy) {
      setRemindersAllowed(optIn);
      setLoading(true);
      try {
        const { updatedAt } = await onSaveDraft({
          step: nextStep, remindersAllowed: optIn, expectedUpdatedAt: lastSave?.updatedAt,
          payload: { allyType, displayName, postalCode, city, region, contactPhone, acceptPolicy, allyRegistration: reg }
        });
        setLastSave({ step: nextStep, updatedAt });
      } catch (err) {
        setRemindersAllowed(remindersAllowed);
        setError(`Sauvegarde impossible. Vos réponses restent dans ce formulaire. ${err instanceof Error ? err.message : "Réessayez."}`);
        return;
      } finally {
        setLoading(false);
      }
    }
    setRemindersAllowed(optIn);
    setStep(nextStep);
  }

  async function discardDraft() {
    if (!onDiscardDraft || !window.confirm("Supprimer votre brouillon et arrêter ses rappels ? Votre compte sera conservé.")) return;
    setLoading(true);
    try {
      await onDiscardDraft();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de supprimer le brouillon. Réessayez.");
    } finally {
      setLoading(false);
    }
  }

  const goNext = () => void moveTo(Math.min(maxStep, step + 1));
  const goBack = () => void moveTo(Math.max(0, step - 1));

  const validateStep = (): string | null => {
    if (!isRegister) {
      if (step === 0) {
        if (!displayName.trim()) return "Nom complet requis.";
        if (!postalCode.trim()) return "Code postal requis.";
        if (!city.trim()) return "Ville requise.";
        if (!region.trim()) return "Région requise.";
        if (!allyType) return "Type d'allié requis.";
      }
      if (step === 1) {
        if (!reg.section1.streetAddress.trim()) return "Adresse requise.";
        if (!reg.section1.sectorServiced.trim()) return "Ville / secteur desservi requis.";
        if (!reg.section1.contactEmail.trim()) return "Courriel de contact requis.";
        if (!contactPhone.trim()) return "Téléphone requis.";
        if (!reg.section1.age18Confirmed) return "Confirmez avoir 18 ans ou plus.";
      }
    } else {
      if (step === 1) {
        if (!isAdd && !email.trim()) return "Courriel requis.";
        if (!isAdd && password.length < 8) return "Mot de passe trop court.";
        if (!acceptPolicy) return "Vous devez accepter la politique de confidentialité.";
      }
      if (step === 2) {
        if (!allyType) return "Choisissez un type d'allié.";
        if (!displayName.trim()) return "Nom complet requis.";
        if (!postalCode.trim()) return "Code postal requis.";
        if (!city.trim()) return "Ville requise.";
        if (!region.trim()) return "Région requise.";
      }
      if (step === 3) {
        if (!reg.section1.streetAddress.trim()) return "Adresse requise.";
        if (!reg.section1.sectorServiced.trim()) return "Secteur desservi requis.";
        if (!reg.section1.contactEmail.trim()) return "Courriel de contact requis.";
        if (!contactPhone.trim()) return "Téléphone requis.";
        if (!reg.section1.age18Confirmed) return "Confirmez avoir 18 ans ou plus.";
      }
    }

    const sec2Step = isRegister ? 4 : 2;
    const sec3Step = isRegister ? 5 : 3;
    const sec4Step = isRegister ? 6 : 4;

    if (step === sec2Step) {
      if (reg.section2.approachChildren.trim().length < 10) {
        return "Décrivez votre approche (au moins 10 caractères).";
      }
    }
    if (step === sec3Step) {
      const repitAny =
        reg.section3.repitSoiree ||
        reg.section3.repitNuit ||
        reg.section3.repitWeekend ||
        reg.section3.repitUrgence;
      if (!repitAny) return "Cochez au moins une modalité de service.";
      const ageAny = reg.section3.age0_5 || reg.section3.age6_12 || reg.section3.age12p;
      if (isChildCareOffer && !ageAny) return "Cochez au moins une tranche d'âge.";
      if (isChildCareOffer && !reg.section3.maxChildren.trim()) return "Nombre maximal d'enfants requis.";
      if (isChildCareOffer && !isPositiveInteger(reg.section3.maxChildren)) {
        return "Le nombre maximal d'enfants doit être un nombre entier positif.";
      }
      if (!reg.section3.hourlyRateSuggested.trim()) return "Tarif suggéré requis.";
      if (!isPositiveDecimal(reg.section3.hourlyRateSuggested)) {
        return "Le tarif suggéré doit être un montant numérique positif.";
      }
      if (
        isChildCareOffer &&
        (reg.section3.repitNuit || reg.section3.repitWeekend) &&
        reg.section3.nightlyRateSuggested?.trim() &&
        !isPositiveDecimal(reg.section3.nightlyRateSuggested)
      ) {
        return "Le tarif par nuit suggéré doit être un montant numérique positif.";
      }
      if (
        isChildCareOffer &&
        reg.section3.repitWeekend &&
        reg.section3.dailyRateSuggested?.trim() &&
        !isPositiveDecimal(reg.section3.dailyRateSuggested)
      ) {
        return "Le tarif par jour suggéré doit être un montant numérique positif.";
      }
    }
    if (step === sec4Step) {
      const s4 = reg.section4;
      if (
        !s4.canProvideBackgroundCheck ||
        !s4.canProvideTwoRefs ||
        !s4.declNoBan ||
        !s4.declNoInvestigation ||
        !s4.declFalseStatement ||
        !s4.declInfoAccurate ||
        !s4.declIntermediary ||
        !s4.declFinancialDirect ||
        !s4.declProfileVisible
      ) {
        return "Toutes les cases obligatoires de la section Engagement doivent être cochées.";
      }
      if (reg.section2.rcrValid === "yes" && !s4.canProvideRcrProof) {
        return "Confirmez que vous pouvez fournir une preuve de certification RCR.";
      }
    }
    return null;
  };

  const handleNext = () => {
    const v = validateStep();
    if (v) {
      setError(v);
      return;
    }
    goNext();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const v = validateStep();
    if (v) {
      setError(v);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const payloadReg = { ...reg, version: ALLY_REGISTRATION_VERSION };
      if (isAdd && onAdd) {
        await onAdd({
          displayName: displayName.trim(), postalCode: postalCode.trim(), city: city.trim(), region: region.trim(),
          allyType: allyType!, contactPhone: contactPhone.trim(), acceptPolicy, allyRegistration: payloadReg
        }, lastSave?.updatedAt);
      } else if (isRegister && onRegister) {
        await onRegister({
          email: email.trim(),
          password,
          displayName: displayName.trim(),
          postalCode: postalCode.trim(),
          city: city.trim(),
          region: region.trim(),
          allyType: allyType!,
          contactPhone: contactPhone.trim(),
          acceptPolicy,
          allyRegistration: payloadReg
        });
      } else if (onUpdate) {
        await onUpdate({
          allyRegistration: payloadReg,
          allyType: allyType!,
          contactPhone: contactPhone.trim(),
          displayName: displayName.trim(),
          postalCode: postalCode.trim(),
          city: city.trim(),
          region: region.trim()
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur");
    } finally {
      setLoading(false);
    }
  };

  const progressLabel = isRegister
    ? STEP_LABELS_REGISTER[step] ?? ""
    : ["Informations générales", "Compétences", "Offre", "Engagement", "Récap"][step] ?? "";

  const serviceLabels = (
    ["repitSoiree", "repitNuit", "repitWeekend", "repitUrgence"] as const
  )
    .filter((key) => reg.section3[key])
    .map((key) => SERVICE_OPTIONS[selectedAllyType].labels[key]);
  const experienceLabels = [
    reg.section2.experienceParticularNeeds ? "Enfants à besoins particuliers" : null,
    reg.section2.experienceFoster ? "Enfants placés en famille d'accueil" : null,
    reg.section2.experienceTrauma ? "Enfants ayant vécu des traumas" : null,
    reg.section2.experienceOtherText?.trim() || null
  ].filter((value): value is string => Boolean(value));
  const availabilityLabels = [
    reg.section3.dispoSemaine ? "En semaine, de jour" : null,
    reg.section3.dispoSoir ? "En soirée" : null,
    reg.section3.dispoWeekend ? "Fin de semaine" : null,
    reg.section3.dispoFlexible ? "Horaire flexible" : null
  ].filter((value): value is string => Boolean(value));
  const ageLabels = [
    reg.section3.age0_5 ? "0-5 ans" : null,
    reg.section3.age6_12 ? "6-12 ans" : null,
    reg.section3.age12p ? "12 ans et +" : null
  ].filter((value): value is string => Boolean(value));
  const rcrLabels = { yes: "Valide", no: "Non", in_progress: "En cours" } as const;
  const experienceDurationLabels = {
    lt1: "Moins d'un an",
    "1_3": "1 à 3 ans",
    "3_5": "3 à 5 ans",
    "5p": "5 ans et +"
  } as const;
  const editSteps = {
    account: 1,
    identity: isRegister ? 2 : 0,
    contact: isRegister ? 3 : 1,
    skills: isRegister ? 4 : 2,
    offer: isRegister ? 5 : 3,
    engagement: isRegister ? 6 : 4
  };

  const chk = (checked: boolean, onChange: (v: boolean) => void, disabled = false) => (
    <input
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-1 rounded border-[#5e567f] bg-[#0f0b24] text-[#6f8fe2] disabled:opacity-50"
    />
  );

  return (
    <fieldset className="min-w-0 space-y-4" disabled={loading} aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-400">
        <span>
          Étape {step + 1} / {maxStep + 1} - {progressLabel}
        </span>
        <div className="h-1 flex-1 min-w-[120px] max-w-xs overflow-hidden rounded-full bg-[#262148]">
          <div
            className="h-full bg-[#3567b7] transition-all"
            style={{ width: `${((step + 1) / (maxStep + 1)) * 100}%` }}
          />
        </div>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}

      {onSaveDraft && (
        <section className="space-y-2 rounded-xl border border-cyan-400/25 bg-cyan-400/5 px-4 py-3 text-sm text-slate-200">
          <p className="font-medium text-cyan-200" role="status">
            {loading ? "Enregistrement…" : lastSave
              ? `Étape ${lastSave.step + 1} enregistrée le ${new Date(lastSave.updatedAt).toLocaleString("fr-CA")}`
              : "Sauvegarde automatique à chaque changement d’étape"}
          </p>
          <p>Reconnectez-vous pour reprendre votre candidature sur un autre appareil. Le brouillon est supprimé après 30 jours sans modification.</p>
          <label className="flex items-start gap-2">
            {chk(remindersAllowed, (checked) => lastSave ? void moveTo(step, checked) : setRemindersAllowed(checked))}
            <span>J’accepte de recevoir des rappels par courriel pour terminer cette candidature. Ce choix est facultatif et indépendant de l’infolettre.</span>
          </label>
          {lastSave && <button type="button" className="text-xs text-slate-300 underline" onClick={discardDraft}>Supprimer mon brouillon</button>}
        </section>
      )}

      {/* Step 0 register only: intro */}
      {isRegister && step === 0 ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Devenir allié(e) FAB</h2>
          <p className="text-sm text-slate-300">
            FAB met en relation les familles d&apos;accueil et les alliés. Les ententes financières se font directement
            entre vous et la famille. Ce parcours reprend le{" "}
            <Link href="/formulaire-allie" className="text-[#b9ccff] underline">
              formulaire officiel de candidature
            </Link>
            .
          </p>
          <p className="text-sm text-slate-400">
            Prévoyez environ 10 minutes. Vous pouvez revenir en arrière à tout moment.
          </p>
          <div className="rounded-xl border border-[#4e4771] bg-[#100c29]/70 p-3 text-sm text-slate-300">
            <p className="font-medium text-white">À préparer pour la prochaine étape</p>
            <p className="mt-1">
              Vous pouvez créer votre compte même si vous n&apos;avez pas encore demandé ou reçu votre attestation d&apos;antécédents.
              Après l&apos;inscription, vous pourrez téléverser les documents dès qu&apos;ils seront disponibles, ici ou depuis Mon profil :
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-400">
              <li>une attestation de vérification des antécédents;</li>
              <li>votre preuve RCR si vous déclarez une certification valide;</li>
              <li>vos références professionnelles pourront être vérifiées ultérieurement.</li>
            </ul>
          </div>
          <Button type="button" onClick={goNext}>
            Commencer
          </Button>
          {!isAdd && <Link className="ml-3 inline-block text-sm text-[#b9ccff] underline" href="/login?next=%2Fonboarding%2Fresource">Reprendre ma candidature</Link>}
        </Card>
      ) : null}

      {/* Register step 1: account */}
      {isRegister && step === 1 ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Votre compte</h2>
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-300">
            {chk(acceptPolicy, setAcceptPolicy, Boolean(lastSave))}
            <span>
              J&apos;ai lu la{" "}
              <Link href="/confidentialite" target="_blank" rel="noreferrer" className="text-[#b9ccff] underline">
                Politique de confidentialité
              </Link>{" "}
              et j&apos;accepte le traitement de mes données.
            </span>
          </label>
          {isAdd ? <p className="break-words text-sm text-slate-300">Adresse de connexion de votre compte FAB — {accountEmail}</p> : <><label htmlFor="login-email" className="space-y-1 text-sm text-slate-300">
            <span className="font-medium">Adresse de connexion</span>
            <Input id="login-email" type="email" placeholder="nom@exemple.com" value={email} onChange={(e) => { setEmail(e.target.value); setSentTo(""); }} required />
            <span className="block text-xs text-slate-500">
              Un lien de vérification sera envoyé à cette adresse. Elle servira à vous connecter et à recevoir les communications liées à votre compte et à votre formation.
            </span>
          </label>
          <div className="space-y-2 rounded-xl border border-[#4e4771] bg-[#100c29]/70 p-3 text-sm text-slate-200">
            <h3 className="font-semibold text-white">Sauvegarder ma candidature à chaque étape</h3>
            <p>Confirmez votre adresse maintenant. Le lien vous permettra de choisir votre mot de passe et de retrouver votre brouillon pendant 30 jours après la dernière modification.</p>
            <Button type="button" disabled={!email.trim() || !acceptPolicy} onClick={requestConfirmation}>
              {sentTo ? "Renvoyer le lien" : "Recevoir le lien de confirmation"}
            </Button>
            {sentTo && <p role="status" className="break-words text-cyan-200">Consultez {sentTo} pour poursuivre. Le dernier lien reste valide 24 heures.</p>}
            <Link href="/login?next=%2Fonboarding%2Fresource" className="block text-[#b9ccff] underline">J’ai déjà un compte FAB</Link>
          </div>
          <h3 className="pt-2 text-sm font-medium text-slate-200">Ou continuer sans sauvegarde</h3>
          <p className="text-xs text-slate-300">Choisissez votre mot de passe ci-dessous pour remplir la candidature en une seule fois.</p>
          <Input
            type="password"
            placeholder="Mot de passe (8 car., majuscule, chiffre, spécial)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            required
          />
          <PasswordStrength password={password} />
          </>}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="button" onClick={handleNext}>
              Suivant
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Register step 2 / Update step 0: type + location */}
      {((isRegister && step === 2) || (!isRegister && step === 0)) ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Type d&apos;allié et localisation</h2>
          <p className="text-sm text-slate-400">Choisissez le type qui correspond le mieux à votre offre.</p>
          <div className="flex flex-wrap gap-2">
            {ALLY_OPTIONS.map(({ value, label }) => (
              <Button
                key={value}
                type="button"
                variant={allyType === value ? "primary" : "secondary"}
                onClick={() => {
                  setAllyType(value);
                  if (value !== "MENAGE") {
                    setReg((current) => ({
                      ...current,
                      section3: {
                        ...current.section3,
                        rateType: "HOURLY",
                        serviceDeliveryMode: value === "AUTRES" ? current.section3.serviceDeliveryMode : "IN_PERSON"
                      }
                    }));
                  }
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <Input placeholder="Nom complet" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
          <Input placeholder="Code postal" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} required />
          <Input placeholder="Ville" value={city} onChange={(e) => setCity(e.target.value)} required />
          <Input placeholder="Région (ex: QC)" value={region} onChange={(e) => setRegion(e.target.value)} required />
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="button" onClick={handleNext}>
              Suivant
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Section 1 suite: register step 3 / update step 1 */}
      {((isRegister && step === 3) || (!isRegister && step === 1)) ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Section 1 - Informations générales</h2>
          <Input
            placeholder="Ville / secteur desservi"
            value={reg.section1.sectorServiced}
            onChange={(e) => setReg((r) => ({ ...r, section1: { ...r.section1, sectorServiced: e.target.value } }))}
          />
          <p className="text-xs text-slate-500">Souvent identique à votre ville ; précisez si vous couvrez un secteur particulier.</p>
          <Input
            placeholder="Adresse postale complète"
            value={reg.section1.streetAddress}
            onChange={(e) => setReg((r) => ({ ...r, section1: { ...r.section1, streetAddress: e.target.value } }))}
          />
          <label htmlFor="contact-phone" className="space-y-1 text-sm text-slate-300">
            <span className="font-medium">Téléphone de contact</span>
            <Input
              id="contact-phone"
              type="tel"
              placeholder="Téléphone de contact"
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
            />
            <span className="block text-xs text-slate-500">
              Visible seulement aux familles abonnées après l&apos;approbation et la publication de votre profil.
            </span>
          </label>
          <div className="rounded-xl border border-[#4e4771] bg-[#100c29]/70 p-3 text-xs text-slate-400">
            <p className="font-medium text-slate-200">Confidentialité de vos renseignements</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>Nom, ville, code postal, services, tarifs et présentation : visibles sur votre profil publié.</li>
              <li>Téléphone et courriel de contact : visibles seulement aux familles abonnées.</li>
              <li>Adresse postale complète : réservée à la validation interne de FAB.</li>
            </ul>
          </div>
          <label htmlFor="public-contact-email" className="space-y-1 text-sm text-slate-300">
            <span className="font-medium">Courriel de contact</span>
            <Input
              id="public-contact-email"
              type="email"
              placeholder="contact@exemple.com"
              value={reg.section1.contactEmail}
              onChange={(e) => setReg((r) => ({ ...r, section1: { ...r.section1, contactEmail: e.target.value } }))}
            />
            <span className="block text-xs text-slate-500">
              Visible seulement aux familles abonnées après l&apos;approbation et la publication de votre profil. Cette adresse peut être différente de votre adresse de connexion.
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-300">
            {chk(reg.section1.age18Confirmed, (v) => setReg((r) => ({ ...r, section1: { ...r.section1, age18Confirmed: v } })))}
            <span>Je confirme avoir 18 ans ou plus.</span>
          </label>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="button" onClick={handleNext}>
              Suivant
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Section 2 */}
      {((isRegister && step === 4) || (!isRegister && step === 2)) ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Section 2 - Vos compétences</h2>
          <div className="space-y-2">
            <label htmlFor="rcr-status" className="text-sm text-slate-300">
              Avez-vous une certification RCR / premiers secours de niveau C valide?
            </label>
            <select
              id="rcr-status"
              className="w-full rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100"
              value={reg.section2.rcrValid}
              onChange={(e) => {
                const rcrValid = e.target.value as AllyRegistrationPayload["section2"]["rcrValid"];
                setReg((r) => ({
                  ...r,
                  section2: {
                    ...r.section2,
                    rcrValid,
                    rcrExpiry: rcrValid === "yes" ? r.section2.rcrExpiry : undefined
                  },
                  section4: {
                    ...r.section4,
                    canProvideRcrProof: rcrValid === "yes" ? r.section4.canProvideRcrProof : false
                  }
                }));
              }}
            >
              <option value="yes">Oui</option>
              <option value="in_progress">En cours</option>
              <option value="no">Non</option>
            </select>
          </div>
          {reg.section2.rcrValid === "yes" ? (
            <div className="space-y-2">
              <label htmlFor="rcr-expiry" className="text-sm text-slate-300">
                Date d&apos;expiration de la certification RCR
              </label>
              <Input
                id="rcr-expiry"
                type="date"
                value={reg.section2.rcrExpiry ?? ""}
                onChange={(e) => setReg((r) => ({ ...r, section2: { ...r.section2, rcrExpiry: e.target.value } }))}
              />
            </div>
          ) : null}
          <div className="space-y-2">
            <p className="text-sm text-slate-300">Expérience avec des enfants</p>
            <select
              className="w-full rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100"
              value={reg.section2.experienceChildren}
              onChange={(e) =>
                setReg((r) => ({
                  ...r,
                  section2: {
                    ...r.section2,
                    experienceChildren: e.target.value as AllyRegistrationPayload["section2"]["experienceChildren"]
                  }
                }))
              }
            >
              <option value="lt1">Moins d&apos;un an</option>
              <option value="1_3">1 à 3 ans</option>
              <option value="3_5">3 à 5 ans</option>
              <option value="5p">5 ans et +</option>
            </select>
          </div>
          <div className="space-y-2 text-sm text-slate-300">
            <p>Expériences spécifiques</p>
            <label className="flex items-center gap-2">
              {chk(reg.section2.experienceParticularNeeds, (v) =>
                setReg((r) => ({ ...r, section2: { ...r.section2, experienceParticularNeeds: v } }))
              )}
              Enfants à besoins particuliers
            </label>
            <label className="flex items-center gap-2">
              {chk(reg.section2.experienceFoster, (v) =>
                setReg((r) => ({ ...r, section2: { ...r.section2, experienceFoster: v } }))
              )}
              Enfants placés en famille d&apos;accueil
            </label>
            <label className="flex items-center gap-2">
              {chk(reg.section2.experienceTrauma, (v) =>
                setReg((r) => ({ ...r, section2: { ...r.section2, experienceTrauma: v } }))
              )}
              Enfants ayant vécu des traumas
            </label>
            <Input
              placeholder="Autre (précisez)"
              value={reg.section2.experienceOtherText ?? ""}
              onChange={(e) => setReg((r) => ({ ...r, section2: { ...r.section2, experienceOtherText: e.target.value } }))}
            />
          </div>
          <div>
            <p className="mb-1 text-sm text-slate-300">Votre approche avec les enfants</p>
            <textarea
              className="min-h-24 w-full rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100"
              value={reg.section2.approachChildren}
              onChange={(e) => setReg((r) => ({ ...r, section2: { ...r.section2, approachChildren: e.target.value } }))}
              placeholder="Décrivez brièvement votre approche..."
            />
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="button" onClick={handleNext}>
              Suivant
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Section 3 */}
      {((isRegister && step === 5) || (!isRegister && step === 3)) ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Section 3 - Votre offre de service</h2>
          <p className="text-sm text-slate-400">{SERVICE_OPTIONS[selectedAllyType].intro}</p>
          {isTutoringOffer ? (
            <label htmlFor="service-delivery-mode" className="block space-y-1">
              <span className="text-sm font-medium text-slate-200">Mode de prestation du tutorat</span>
              <select
                id="service-delivery-mode"
                className="w-full rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100"
                value={reg.section3.serviceDeliveryMode}
                onChange={(event) =>
                  setReg((current) => ({
                    ...current,
                    section3: {
                      ...current.section3,
                      serviceDeliveryMode: event.target.value as AllyRegistrationPayload["section3"]["serviceDeliveryMode"]
                    }
                  }))
                }
              >
                <option value="IN_PERSON">En personne</option>
                <option value="REMOTE">À distance</option>
                <option value="BOTH">En personne et à distance</option>
              </select>
              <span className="block text-xs text-slate-500">
                Le tutorat à distance pourra être trouvé par les familles partout au Québec.
              </span>
            </label>
          ) : null}
          <div className="grid gap-2 text-sm text-slate-300 sm:grid-cols-2">
            <label className="flex items-center gap-2">
              {chk(reg.section3.repitSoiree, (v) =>
                setReg((r) => ({ ...r, section3: { ...r.section3, repitSoiree: v, dispoSoir: v } }))
              )}
              {SERVICE_OPTIONS[selectedAllyType].labels.repitSoiree}
            </label>
            <label className="flex items-center gap-2">
              {chk(reg.section3.repitNuit, (v) =>
                setReg((r) => ({
                  ...r,
                  section3: {
                    ...r.section3,
                    repitNuit: v,
                    nightlyRateSuggested:
                      v || r.section3.repitWeekend ? r.section3.nightlyRateSuggested : undefined
                  }
                }))
              )}
              {SERVICE_OPTIONS[selectedAllyType].labels.repitNuit}
            </label>
            <label className="flex items-center gap-2">
              {chk(reg.section3.repitWeekend, (v) =>
                setReg((r) => ({
                  ...r,
                  section3: {
                    ...r.section3,
                    repitWeekend: v,
                    dispoWeekend: v,
                    nightlyRateSuggested:
                      v || r.section3.repitNuit ? r.section3.nightlyRateSuggested : undefined,
                    dailyRateSuggested: v ? r.section3.dailyRateSuggested : undefined
                  }
                }))
              )}
              {SERVICE_OPTIONS[selectedAllyType].labels.repitWeekend}
            </label>
            <label className="flex items-center gap-2">
              {chk(reg.section3.repitUrgence, (v) =>
                setReg((r) => ({ ...r, section3: { ...r.section3, repitUrgence: v } }))
              )}
              {SERVICE_OPTIONS[selectedAllyType].labels.repitUrgence}
            </label>
          </div>
          {isChildCareOffer ? (
            <>
              <p className="text-sm text-slate-400">Âges acceptés</p>
              <div className="flex flex-wrap gap-3 text-sm text-slate-300">
                <label className="flex items-center gap-2">
                  {chk(reg.section3.age0_5, (v) => setReg((r) => ({ ...r, section3: { ...r.section3, age0_5: v } })))}
                  0-5 ans
                </label>
                <label className="flex items-center gap-2">
                  {chk(reg.section3.age6_12, (v) => setReg((r) => ({ ...r, section3: { ...r.section3, age6_12: v } })))}
                  6-12 ans
                </label>
                <label className="flex items-center gap-2">
                  {chk(reg.section3.age12p, (v) => setReg((r) => ({ ...r, section3: { ...r.section3, age12p: v } })))}
                  12 ans et +
                </label>
              </div>
              <Input
                placeholder="Nombre maximal d'enfants à la fois"
                inputMode="numeric"
                pattern="[0-9]*"
                value={reg.section3.maxChildren}
                onChange={(e) => setReg((r) => ({ ...r, section3: { ...r.section3, maxChildren: onlyDigits(e.target.value) } }))}
              />
            </>
          ) : null}
          {!isTutoringOffer || reg.section3.serviceDeliveryMode !== "REMOTE" ? (
            <div className="space-y-2">
              <p className="text-sm text-slate-300">Secteur desservi (distance)</p>
              <select
                className="w-full rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100"
                value={reg.section3.serviceRadius}
                onChange={(e) =>
                  setReg((r) => ({
                    ...r,
                    section3: { ...r.section3, serviceRadius: e.target.value as AllyRegistrationPayload["section3"]["serviceRadius"] }
                  }))
                }
              >
                <option value="10">10 km</option>
                <option value="25">25 km</option>
                <option value="50">50 km</option>
                <option value="more">Plus</option>
              </select>
            </div>
          ) : (
            <p className="rounded-lg border border-[#4f476f] bg-[#0f0b24]/50 p-3 text-sm text-slate-300">
              Votre offre à distance sera présentée aux familles partout au Québec.
            </p>
          )}
          <div className="space-y-3 rounded-lg border border-[#4f476f] bg-[#0f0b24]/50 p-3">
            <div>
              <p className="text-sm font-medium text-slate-200">Vos tarifs suggérés</p>
              <p className="text-xs text-slate-400">
                Choisissez le mode de tarification qui correspond au service. L&apos;entente finale se fait directement
                avec la famille.
              </p>
            </div>
            {selectedAllyType === "MENAGE" ? (
              <label className="block space-y-1">
                <span className="text-sm text-slate-300">Type de tarif</span>
                <select
                  className="w-full rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100"
                  value={reg.section3.rateType}
                  onChange={(event) =>
                    setReg((current) => ({
                      ...current,
                      section3: {
                        ...current.section3,
                        rateType: event.target.value === "FLAT" ? "FLAT" : "HOURLY"
                      }
                    }))
                  }
                >
                  <option value="HOURLY">Tarif horaire</option>
                  <option value="FLAT">Tarif forfaitaire</option>
                </select>
              </label>
            ) : null}
            <label htmlFor="hourly-rate" className="block space-y-1">
              <span className="text-sm text-slate-300">
                {selectedAllyType === "MENAGE" && reg.section3.rateType === "FLAT"
                  ? "Montant forfaitaire suggéré ($)"
                  : "Tarif horaire suggéré ($/h)"}
              </span>
              <Input
                id="hourly-rate"
                inputMode="decimal"
                value={reg.section3.hourlyRateSuggested}
                onChange={(e) =>
                  setReg((r) => ({
                    ...r,
                    section3: { ...r.section3, hourlyRateSuggested: sanitizeDecimal(e.target.value) }
                  }))
                }
              />
            </label>
            {isChildCareOffer && (reg.section3.repitNuit || reg.section3.repitWeekend) ? (
              <label htmlFor="nightly-rate" className="block space-y-1">
                <span className="text-sm text-slate-300">Tarif par nuit suggéré ($) — optionnel</span>
                <Input
                  id="nightly-rate"
                  inputMode="decimal"
                  value={reg.section3.nightlyRateSuggested ?? ""}
                  onChange={(e) =>
                    setReg((r) => ({
                      ...r,
                      section3: { ...r.section3, nightlyRateSuggested: sanitizeDecimal(e.target.value) }
                    }))
                  }
                />
              </label>
            ) : null}
            {isChildCareOffer && reg.section3.repitWeekend ? (
              <label htmlFor="daily-rate" className="block space-y-1">
                <span className="text-sm text-slate-300">Tarif par jour suggéré ($) — optionnel</span>
                <Input
                  id="daily-rate"
                  inputMode="decimal"
                  value={reg.section3.dailyRateSuggested ?? ""}
                  onChange={(e) =>
                    setReg((r) => ({
                      ...r,
                      section3: { ...r.section3, dailyRateSuggested: sanitizeDecimal(e.target.value) }
                    }))
                  }
                />
              </label>
            ) : null}
          </div>
          <p className="text-sm text-slate-400">Autres disponibilités utiles</p>
          <div className="grid gap-2 text-sm text-slate-300 sm:grid-cols-2">
            {[
              ["dispoSemaine", "Disponible en semaine, de jour"],
              ["dispoFlexible", "Horaire flexible"]
            ].map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                {chk(reg.section3[key as keyof typeof reg.section3] as boolean, (v) =>
                  setReg((r) => ({ ...r, section3: { ...r.section3, [key]: v } }))
                )}
                {label}
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="button" onClick={handleNext}>
              Suivant
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Section 4 */}
      {((isRegister && step === 6) || (!isRegister && step === 4)) ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Section 4 - Documents et engagements requis</h2>
          <p className="text-sm text-slate-400">
            Ces engagements et déclarations sont obligatoires pour soumettre votre candidature.{" "}
            {isRegister
              ? "Vous pouvez vous inscrire même si vous n'avez pas encore demandé ou reçu votre attestation d'antécédents. Après la création du compte, vous pourrez la téléverser dès qu'elle sera disponible, ici ou depuis Mon profil."
              : "Vous pouvez mettre à jour votre candidature même si vous n'avez pas encore demandé ou reçu votre attestation d'antécédents. Vous pourrez la téléverser dès qu'elle sera disponible depuis Mon profil."}{" "}
            La preuve RCR est également requise si vous déclarez une certification valide. Les références professionnelles pourront être vérifiées ensuite par l&apos;équipe FAB.
          </p>
          <p className="text-xs font-medium text-amber-200">* Obligatoire</p>
          <label className="flex items-start gap-2 text-sm text-slate-300">
            {chk(reg.section4.canProvideBackgroundCheck, (v) =>
              setReg((r) => ({ ...r, section4: { ...r.section4, canProvideBackgroundCheck: v } }))
            )}
            <span>
              Je m&apos;engage à fournir une attestation valide de vérification d&apos;antécédents judiciaires avant la validation de mon profil. *
              <a
                href="https://request.idqc.ca/"
                target="_blank"
                rel="noreferrer"
                className="block text-xs text-[#b9ccff] underline hover:text-white"
              >
                Lien suggéré pour demander une attestation de vérification de casier judiciaire
              </a>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-slate-300">
            {chk(reg.section4.canProvideTwoRefs, (v) =>
              setReg((r) => ({ ...r, section4: { ...r.section4, canProvideTwoRefs: v } }))
            )}
            Deux références professionnelles *
          </label>
          <label className="flex items-start gap-2 text-sm text-slate-300">
            {chk(reg.section4.canProvideRcrProof, (v) =>
              setReg((r) => ({ ...r, section4: { ...r.section4, canProvideRcrProof: v } })),
              reg.section2.rcrValid !== "yes"
            )}
            <span>
              Preuve de certification RCR {reg.section2.rcrValid === "yes" ? "*" : ""}
              {reg.section2.rcrValid !== "yes" ? (
                <span className="block text-xs text-slate-500">Disponible seulement si la certification RCR est valide.</span>
              ) : null}
            </span>
          </label>
          <p className="pt-2 text-sm font-medium text-white">Déclarations obligatoires</p>
          {(
            [
              ["declNoBan", "Je déclare ne faire l'objet d'aucune interdiction légale me limitant auprès d'enfants."],
              ["declNoInvestigation", "Je déclare ne pas être sous enquête criminelle ou mesure m'empêchant d'offrir des services auprès de mineurs."],
              ["declFalseStatement", "Je comprends qu'une fausse déclaration peut entraîner le refus ou la suspension de mon profil sur FAB."],
              ["declInfoAccurate", "Je confirme que les informations fournies sont exactes."],
              ["declIntermediary", "Je comprends que la plateforme agit uniquement comme intermédiaire de mise en relation."],
              ["declFinancialDirect", "Je comprends que l'entente financière se fait directement entre moi et la famille."],
              ["declProfileVisible", "J'accepte que mon profil soit visible aux familles d'accueil membres."]
            ] as const
          ).map(([key, text]) => (
            <label key={key} className="flex items-start gap-2 text-sm text-slate-300">
              {chk(reg.section4[key], (v) => setReg((r) => ({ ...r, section4: { ...r.section4, [key]: v } })))}
              <span>{text}</span>
            </label>
          ))}
          <div className="flex gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="button" onClick={handleNext}>
              Suivant
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Recap */}
      {((isRegister && step === 7) || (!isRegister && step === 5)) ? (
        <Card className="space-y-3 p-4">
          <h2 className="text-lg font-semibold text-white">Récapitulatif</h2>
          <p className="text-sm text-slate-400">
            Vérifiez l&apos;ensemble de votre candidature avant de l&apos;envoyer. Utilisez « Modifier » pour retourner directement à une section.
          </p>
          {isRegister ? (
            <RecapSection title="Compte FAB" onEdit={() => void moveTo(editSteps.account)}>
              <p><strong>Adresse de connexion :</strong> {accountEmail ?? email}</p>
              <p className="text-xs text-slate-400">Cette adresse sert à vous connecter et à recevoir les communications liées à votre compte et à votre formation.</p>
            </RecapSection>
          ) : null}

          <RecapSection title="Identité et localisation" onEdit={() => void moveTo(editSteps.identity)}>
            <p><strong>Nom :</strong> {displayName}</p>
            <p><strong>Type d&apos;allié :</strong> {allyType ? ALLY_TYPE_LABELS[allyType] : "Non précisé"}</p>
            <p><strong>Localité :</strong> {city}, {region} — {postalCode}</p>
          </RecapSection>

          <RecapSection title="Coordonnées et secteur" onEdit={() => void moveTo(editSteps.contact)}>
            <p><strong>Adresse postale :</strong> {reg.section1.streetAddress}</p>
            <p><strong>Secteur desservi :</strong> {reg.section1.sectorServiced}</p>
            <p><strong>Téléphone de contact :</strong> {contactPhone}</p>
            <p><strong>Courriel de contact :</strong> {reg.section1.contactEmail}</p>
            <p className="text-xs text-slate-400">Le téléphone et le courriel de contact sont visibles seulement aux familles abonnées après la publication. L&apos;adresse postale complète demeure privée.</p>
          </RecapSection>

          <RecapSection title="Compétences" onEdit={() => void moveTo(editSteps.skills)}>
            <p>
              <strong>Certification RCR / premiers secours :</strong> {rcrLabels[reg.section2.rcrValid]}
              {reg.section2.rcrExpiry ? ` — expiration ${reg.section2.rcrExpiry}` : ""}
            </p>
            <p><strong>Expérience avec des enfants :</strong> {experienceDurationLabels[reg.section2.experienceChildren]}</p>
            <p><strong>Expériences particulières :</strong> {experienceLabels.join(", ") || "Aucune précisée"}</p>
            <p><strong>Approche :</strong> {reg.section2.approachChildren}</p>
          </RecapSection>

          <RecapSection title="Services, disponibilité et tarifs" onEdit={() => void moveTo(editSteps.offer)}>
            <p><strong>Services :</strong> {serviceLabels.join(", ") || "Aucun"}</p>
            {isTutoringOffer ? (
              <p>
                <strong>Mode de prestation :</strong>{" "}
                {reg.section3.serviceDeliveryMode === "REMOTE"
                  ? "À distance"
                  : reg.section3.serviceDeliveryMode === "BOTH"
                    ? "En personne et à distance"
                    : "En personne"}
              </p>
            ) : null}
            {isChildCareOffer ? <p><strong>Âges acceptés :</strong> {ageLabels.join(", ") || "Aucun"}</p> : null}
            {isChildCareOffer ? <p><strong>Nombre maximal d&apos;enfants :</strong> {reg.section3.maxChildren}</p> : null}
            {!isTutoringOffer || reg.section3.serviceDeliveryMode !== "REMOTE" ? (
              <p><strong>Rayon de service :</strong> {reg.section3.serviceRadius === "more" ? "Plus de 50 km" : `${reg.section3.serviceRadius} km`}</p>
            ) : null}
            <p><strong>Disponibilités :</strong> {availabilityLabels.join(", ") || "Aucune précisée"}</p>
            <p>
              <strong>{reg.section3.rateType === "FLAT" ? "Tarif forfaitaire suggéré" : "Tarif horaire suggéré"} :</strong>{" "}
              {reg.section3.hourlyRateSuggested} ${reg.section3.rateType === "FLAT" ? " forfaitaire" : " / heure"}
            </p>
            {isChildCareOffer && reg.section3.nightlyRateSuggested ? <p><strong>Tarif par nuit :</strong> {reg.section3.nightlyRateSuggested} $</p> : null}
            {isChildCareOffer && reg.section3.dailyRateSuggested ? <p><strong>Tarif par jour :</strong> {reg.section3.dailyRateSuggested} $</p> : null}
          </RecapSection>

          <RecapSection title="Documents et engagements" onEdit={() => void moveTo(editSteps.engagement)}>
            <p>Engagement à fournir l&apos;attestation : accepté</p>
            <p>Deux références professionnelles : confirmées</p>
            <p>Déclarations obligatoires : acceptées</p>
            {reg.section2.rcrValid === "yes" ? <p>Preuve de certification RCR : confirmée</p> : null}
          </RecapSection>
          <form onSubmit={handleSubmit} className="flex gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={goBack}>
              Retour
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? "Envoi..." : isAdd ? "Ajouter mon espace allié" : isRegister ? "Créer mon compte allié" : "Enregistrer les modifications"}
            </Button>
          </form>
        </Card>
      ) : null}

    </fieldset>
  );
}

function RecapSection({
  title,
  onEdit,
  children
}: {
  title: string;
  onEdit: () => void;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-[#4f476f] bg-[#0f0b24]/55 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="font-medium text-white">{title}</h3>
        <button type="button" className="text-sm font-medium text-[#b9ccff] underline hover:text-white" onClick={onEdit}>
          Modifier
        </button>
      </div>
      <div className="space-y-1 text-sm text-slate-300">{children}</div>
    </section>
  );
}

