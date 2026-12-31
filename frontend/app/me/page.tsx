"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { RequireAuth } from "../../components/require-auth";
import { ResourceDocumentsPanel } from "../../components/resource-documents-panel";
import { TrainingSummaryCard } from "../../components/training-summary-card";
import { FamilyBillingCard } from "../../components/family-billing-card";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api";
import { useAuth } from "../../lib/auth-context";

type MeResponse = {
  id: string;
  email: string;
  emailVerifiedAt?: string | null;
  role: string;
  availableRoles?: string[];
  status: string;
  createdAt?: string;
  updatedAt?: string;
};

type FamilyProfileResponse = {
  id: string;
  userId: string;
  displayName: string;
  postalCode: string;
  city: string;
  region: string;
  bio?: string | null;
  needsTags: string[];
  availability?: unknown;
};

type ResourceProfileResponse = {
  id: string;
  userId: string;
  allyType?: string | null;
  displayName: string;
  postalCode: string;
  city: string;
  region: string;
  streetAddress?: string | null;
  bio?: string | null;
  skillsTags: string[];
  hourlyRate?: string | number | null;
  rateType?: "HOURLY" | "FLAT";
  availability?: unknown;
  verificationStatus: string;
  publishStatus: string;
  onboardingState: string;
  contactEmail?: string | null;
  contactPhone?: string | null;
  questionnaireAnswers?: Record<string, string> | null;
  allyRegistration?: unknown;
  allyDeclarationsAcceptedAt?: string | null;
  backgroundCheckStatus?: string | null;
  serviceDeliveryMode?: "IN_PERSON" | "REMOTE" | "BOTH";
  isInternalTest?: boolean;
};

type FormSnapshot = {
  displayName: string;
  postalCode: string;
  city: string;
  region: string;
  streetAddress: string;
  bio: string;
  tagsCsv: string;
  hourlyRate: string;
  contactEmail: string;
  contactPhone: string;
  availabilityJson: string;
  backgroundCheckStatus?: string;
};

type FamilyAvailability = {
  weekdays: boolean;
  evenings: boolean;
  weekends: boolean;
  urgent: boolean;
};

type ResourceAvailability = {
  weekdays: boolean;
  evenings: boolean;
  weekends: boolean;
  flexible: boolean;
  serviceRadius: string;
  maxChildren: string;
  nightlyRate: string;
  dailyRate: string;
};

type FieldErrors = Partial<
  Record<
    | "displayName"
    | "postalCode"
    | "city"
    | "region"
    | "availabilityJson"
    | "hourlyRate"
    | "contactEmail",
    string
  >
>;

const VERIFICATION_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Brouillon",
  PENDING_VERIFICATION: "Vérification en cours",
  VERIFIED: "Vérifié",
  REJECTED: "Refusé"
};
const PUBLISH_STATUS_LABELS: Record<string, string> = {
  HIDDEN: "Non publié",
  PUBLISHED: "Publié",
  SUSPENDED: "Suspendu"
};

function resourceModerationMessage(profile: ResourceProfileResponse): string {
  if (profile.verificationStatus === "PENDING_VERIFICATION" && profile.publishStatus === "HIDDEN") {
    return "Vérification en cours — votre profil n'est pas encore publié.";
  }
  const verification = VERIFICATION_STATUS_LABELS[profile.verificationStatus] ?? profile.verificationStatus;
  const publication = PUBLISH_STATUS_LABELS[profile.publishStatus] ?? profile.publishStatus;
  return `Vérification : ${verification} — publication : ${publication}.`;
}

export default function MePage() {
  const router = useRouter();
  const { accessToken, logout } = useAuth();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [profile, setProfile] = useState<FamilyProfileResponse | ResourceProfileResponse | null>(null);
  const [initialSnapshot, setInitialSnapshot] = useState<FormSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const [displayName, setDisplayName] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [city, setCity] = useState("");
  const [region, setRegion] = useState("");
  const [bio, setBio] = useState("");
  const [tagsCsv, setTagsCsv] = useState("");
  const [hourlyRate, setHourlyRate] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [availabilityJson, setAvailabilityJson] = useState("");
  const [streetAddress, setStreetAddress] = useState("");
  const [backgroundCheckStatus, setBackgroundCheckStatus] = useState<string>("NOT_REQUESTED");

  const backgroundCheckDirty =
    initialSnapshot?.backgroundCheckStatus !== undefined &&
    backgroundCheckStatus !== (initialSnapshot.backgroundCheckStatus ?? "NOT_REQUESTED");
  const isDirty = Boolean(
    initialSnapshot &&
      (displayName !== initialSnapshot.displayName ||
        postalCode !== initialSnapshot.postalCode ||
        city !== initialSnapshot.city ||
        region !== initialSnapshot.region ||
        bio !== initialSnapshot.bio ||
        tagsCsv !== initialSnapshot.tagsCsv ||
        hourlyRate !== initialSnapshot.hourlyRate ||
        contactEmail !== initialSnapshot.contactEmail ||
        contactPhone !== initialSnapshot.contactPhone ||
        streetAddress !== initialSnapshot.streetAddress ||
        availabilityJson !== initialSnapshot.availabilityJson ||
        backgroundCheckDirty)
  );

  useEffect(() => {
    if (!isDirty) {
      return;
    }
    const warningMessage = "Vous avez des modifications non enregistrées. Quitter cette page ?";

    const handleRefreshShortcut = (event: KeyboardEvent) => {
      const isF5 = event.key === "F5";
      const isRefreshCombo = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r";
      if (!isF5 && !isRefreshCombo) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const leave = window.confirm(warningMessage);
      if (leave) {
        window.location.reload();
      }
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      (e as unknown as { returnValue: string }).returnValue = warningMessage;
      return warningMessage;
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("keydown", handleRefreshShortcut, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("keydown", handleRefreshShortcut, true);
    };
  }, [isDirty]);

  useEffect(() => {
    if (!isDirty) {
      return;
    }
    const warningMessage = "Vous avez des modifications non enregistrées. Quitter cette page ?";
    const handleDocumentClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor) {
        return;
      }
      if (anchor.target === "_blank") {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) {
        return;
      }
      const nextUrl = new URL(anchor.href, window.location.href);
      const currentUrl = new URL(window.location.href);
      const navigatingAway =
        nextUrl.origin !== currentUrl.origin ||
        nextUrl.pathname !== currentUrl.pathname ||
        nextUrl.search !== currentUrl.search ||
        nextUrl.hash !== currentUrl.hash;

      if (!navigatingAway) {
        return;
      }
      const confirmed = window.confirm(warningMessage);
      if (!confirmed) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    document.addEventListener("click", handleDocumentClick, true);
    return () => {
      document.removeEventListener("click", handleDocumentClick, true);
    };
  }, [isDirty]);

  useEffect(() => {
    (window as { __fabUnsavedChanges?: boolean }).__fabUnsavedChanges = isDirty;
    return () => {
      (window as { __fabUnsavedChanges?: boolean }).__fabUnsavedChanges = false;
    };
  }, [isDirty]);

  const handleLogout = async () => {
    setLoggingOut(true);
    await logout();
    setLoggingOut(false);
  };

  const handleDeleteAccount = async () => {
    if (
      !accessToken ||
      !window.confirm(
        "Êtes-vous sûr de vouloir supprimer définitivement votre compte ? Cette action est irréversible (profil, messages, abonnement). Vous serez déconnecté."
      )
    ) {
      return;
    }
    setDeletingAccount(true);
    setError(null);
    try {
      await apiDelete("/auth/me", { token: accessToken });
      await logout();
      router.push("/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur lors de la suppression du compte.");
    } finally {
      setDeletingAccount(false);
    }
  };

  useEffect(() => {
    if (!accessToken) {
      setMe(null);
      setProfile(null);
      return;
    }

    const run = async () => {
      setLoading(true);
      setError(null);
      setSuccess(null);
      setFieldErrors({});
      try {
        const meData = await apiGet<MeResponse>("/users/me", { token: accessToken });
        setMe(meData);

        const profileData = await apiGet<FamilyProfileResponse | ResourceProfileResponse | { userRole: "ADMIN" }>(
          "/profiles/me",
          { token: accessToken }
        );

        if ("userRole" in profileData) {
          setProfile(null);
          return;
        }

        setProfile(profileData);
        const nextSnapshot: FormSnapshot = {
          displayName: profileData.displayName ?? "",
          postalCode: profileData.postalCode ?? "",
          city: profileData.city ?? "",
          region: profileData.region ?? "",
          streetAddress: "",
          bio: (profileData.bio as string | null | undefined) ?? "",
          tagsCsv: "",
          hourlyRate: "",
          contactEmail: "",
          contactPhone: "",
          availabilityJson: profileData.availability ? JSON.stringify(profileData.availability, null, 2) : ""
        };

        if (meData.role === "FAMILY") {
          const family = profileData as FamilyProfileResponse;
          nextSnapshot.tagsCsv = family.needsTags?.join(", ") ?? "";
          nextSnapshot.availabilityJson = serializeFamilyAvailability(parseFamilyAvailability(family.availability));
        } else if (meData.role === "RESOURCE") {
          const resource = profileData as ResourceProfileResponse;
          nextSnapshot.tagsCsv = resource.skillsTags?.join(", ") ?? "";
          nextSnapshot.hourlyRate = resource.hourlyRate ? String(resource.hourlyRate) : "";
          nextSnapshot.contactEmail = resource.contactEmail ?? "";
          nextSnapshot.contactPhone = resource.contactPhone ?? "";
          nextSnapshot.streetAddress = resource.streetAddress ?? "";
          nextSnapshot.availabilityJson = serializeResourceAvailability(parseResourceAvailability(resource.availability));
          nextSnapshot.backgroundCheckStatus = resource.backgroundCheckStatus ?? "NOT_REQUESTED";
        }
        applySnapshot(nextSnapshot);
        setInitialSnapshot(nextSnapshot);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Erreur inconnue");
      } finally {
        setLoading(false);
      }
    };

    void run();
  }, [accessToken]);

  const handleRestore = () => {
    if (!initialSnapshot) {
      return;
    }
    applySnapshot(initialSnapshot);
    setFieldErrors({});
    setError(null);
    setSuccess(null);
  };

  const saveFamilyProfile = async () => {
    if (!accessToken) {
      return;
    }
    const validation = validateCommonFields({
      displayName,
      postalCode,
      city,
      region,
      availabilityJson
    });
    if (Object.keys(validation).length > 0) {
      setFieldErrors(validation);
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    setFieldErrors({});
    try {
      await apiPatch("/profiles/family/me", {
        token: accessToken,
        body: {
          displayName,
          postalCode: normalizePostal(postalCode),
          city,
          region,
          bio: bio || undefined,
          needsTags: toTags(tagsCsv),
          availability: parseAvailabilityOrThrow(availabilityJson)
        }
      });
      setSuccess("Profil famille mis à jour.");
      const refreshed = await apiGet<FamilyProfileResponse>("/profiles/me", { token: accessToken });
      setProfile(refreshed);
      const updatedSnapshot: FormSnapshot = {
          displayName,
          postalCode,
          city,
          region,
          streetAddress: "",
          bio,
          tagsCsv,
          hourlyRate: "",
          contactEmail: "",
          contactPhone: "",
          availabilityJson
      };
      setInitialSnapshot(updatedSnapshot);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur inconnue");
    } finally {
      setSaving(false);
    }
  };

  const saveResourceProfile = async () => {
    if (!accessToken) {
      return;
    }
    const validation = {
      ...validateCommonFields({
        displayName,
        postalCode,
        city,
        region,
        availabilityJson
      }),
      ...validateResourceFields({ contactEmail })
    };
    if (Object.keys(validation).length > 0) {
      setFieldErrors(validation);
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    setFieldErrors({});
    try {
      await apiPatch("/profiles/resource/me", {
        token: accessToken,
        body: {
          displayName,
          postalCode: normalizePostal(postalCode),
          city,
          region,
          streetAddress: streetAddress.trim() || undefined,
          bio: bio || undefined,
          contactEmail: contactEmail || undefined,
          contactPhone: contactPhone || undefined,
          availability: parseAvailabilityOrThrow(availabilityJson),
          backgroundCheckStatus
        }
      });
      setSuccess("Profil allié mis à jour.");
      const refreshed = await apiGet<ResourceProfileResponse>("/profiles/me", { token: accessToken });
      setProfile(refreshed);
      const updatedSnapshot: FormSnapshot = {
        displayName,
        postalCode,
        city,
        region,
        streetAddress,
        bio,
        tagsCsv,
        hourlyRate,
        contactEmail,
        contactPhone,
        availabilityJson,
        backgroundCheckStatus
      };
      setInitialSnapshot(updatedSnapshot);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur inconnue");
    } finally {
      setSaving(false);
    }
  };

  const resendEmailVerification = async () => {
    if (!accessToken) return;
    setResendingVerification(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await apiPost<{ message: string }>("/auth/resend-email-verification", {
        token: accessToken
      });
      setSuccess(response.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Le lien de vérification n'a pas pu être envoyé.");
    } finally {
      setResendingVerification(false);
    }
  };

  const familyAvailability = parseFamilyAvailability(availabilityJson);
  const updateFamilyAvailability = (key: keyof FamilyAvailability, checked: boolean) => {
    setAvailabilityJson(serializeFamilyAvailability({ ...familyAvailability, [key]: checked }));
    setFieldErrors((prev) => ({ ...prev, availabilityJson: undefined }));
  };
  const resourceAvailability = parseResourceAvailability(availabilityJson);
  const updateResourceAvailability = (next: Partial<ResourceAvailability>) => {
    setAvailabilityJson(serializeResourceAvailability({ ...resourceAvailability, ...next }));
    setFieldErrors((prev) => ({ ...prev, availabilityJson: undefined }));
  };

  return (
    <main className="relative isolate overflow-hidden px-4 pb-16 pt-8 sm:px-6 lg:px-8">
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              "radial-gradient(980px 420px at -10% -8%, rgba(242,157,82,0.18), transparent), radial-gradient(760px 360px at 108% 4%, rgba(118,106,204,0.24), transparent), linear-gradient(180deg, #130e2d 0%, #100c26 60%, #0d0a1f 100%)",
          }}
          aria-hidden
        />
      </div>

      <div className="mx-auto max-w-3xl space-y-4">
        <section className="rounded-[24px] border border-white/20 bg-gradient-to-r from-[#22184f]/85 via-[#261d57]/78 to-[#2e2462]/74 p-6 text-white shadow-[0_20px_52px_-38px_rgba(8,6,26,0.95)]">
          <h1 className="text-2xl font-semibold sm:text-3xl">Mon profil</h1>
          <p className="mt-2 text-sm text-[#ebe6ff] sm:text-base">
            Mettez à jour vos informations pour mieux connecter familles et alliés.
          </p>
        </section>

        <RequireAuth>
          <Button
            variant="secondary"
            onClick={handleLogout}
            disabled={loggingOut}
            className="!rounded-xl !border !border-[#5a527f] !bg-[#1b153d] !px-4 !py-2 !text-sm !text-[#ece8ff] hover:!bg-[#241c4d]"
          >
            {loggingOut ? "Déconnexion…" : "Se déconnecter"}
          </Button>

        {loading ? <Alert tone="info">Chargement du profil…</Alert> : null}
        {isDirty ? (
          <Alert tone="info">
            Vous avez des modifications non enregistrées. Pensez à enregistrer avant de quitter la page.
          </Alert>
        ) : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        {success ? <Alert tone="info">{success}</Alert> : null}
        {me ? (
          <Card className="space-y-3 border-[#4e4771] bg-[#171134]/75 backdrop-blur-sm">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Adresse de connexion</p>
              <p className="mt-1 break-all text-sm text-slate-300">
                <strong className="text-white">{me.email}</strong>{" "}
                <span className={me.emailVerifiedAt ? "text-emerald-300" : "text-amber-200"}>
                  — {me.emailVerifiedAt ? "confirmée" : "à confirmer"}
                </span>
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {me.role === "RESOURCE"
                  ? "Cette adresse sert à vous connecter et à recevoir les messages liés à votre compte et à votre formation."
                  : "Cette adresse sert à vous connecter et à recevoir les communications liées à votre compte."}
              </p>
              {!me.emailVerifiedAt ? (
                <Button type="button" variant="secondary" className="mt-3" disabled={resendingVerification} onClick={() => void resendEmailVerification()}>
                  {resendingVerification ? "Envoi…" : "Renvoyer le lien de vérification"}
                </Button>
              ) : null}
            </div>
            <p className="text-sm text-slate-400">
              Espace actif : {me.role === "ADMIN" ? "Administrateur" : me.role === "FAMILY" ? "Famille" : me.role === "RESOURCE" ? "Allié" : me.role}
            </p>
            {process.env.NEXT_PUBLIC_DEMO_MODE !== "true" && me.role === "FAMILY" && !me.availableRoles?.includes("RESOURCE") ? (
              <Link href="/onboarding/resource" className="inline-flex text-sm font-medium text-[#b9ccff] underline">Devenir allié avec ce compte</Link>
            ) : null}
            {me.role === "RESOURCE" && !me.availableRoles?.includes("FAMILY") ? (
              <Link href="/onboarding/family" className="inline-flex text-sm font-medium text-[#b9ccff] underline">Ajouter un espace Famille à ce compte</Link>
            ) : null}
          </Card>
        ) : null}

        {me?.role === "ADMIN" ? <Alert tone="info">Le rôle administrateur n&apos;a pas de profil éditable dans cette version.</Alert> : null}

        {me?.role === "RESOURCE" ? <TrainingSummaryCard /> : null}

        {me?.role === "FAMILY" ? <FamilyBillingCard /> : null}

        {me?.role === "FAMILY" ? (
          <Card className="space-y-5 border-[#4e4771] bg-[#171134]/75 backdrop-blur-sm">
            <div>
              <h2 className="text-lg font-medium">Informations de la famille</h2>
              <p className="mt-1 text-sm text-slate-400">
                Ces informations nous aident à vous proposer des alliés pertinents dans votre secteur.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1 sm:col-span-2">
                <span className="text-sm font-medium text-slate-200">Nom affiché</span>
                <Input
                  placeholder="Ex. Famille Bouchard"
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.displayName} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Code postal</span>
                <Input
                  placeholder="Ex. H2X 1Y4"
                  value={postalCode}
                  onChange={(e) => {
                    setPostalCode(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, postalCode: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.postalCode} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Ville</span>
                <Input
                  placeholder="Ex. Montréal"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, city: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.city} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Province ou région</span>
                <Input
                  placeholder="Ex. QC"
                  value={region}
                  onChange={(e) => {
                    setRegion(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, region: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.region} />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="text-sm font-medium text-slate-200">Présentation</span>
                <textarea
                  className="min-h-24 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/50 focus:outline-none focus:ring-1 focus:ring-cyan-500/50"
                  placeholder="Quelques mots sur votre famille, vos besoins ou votre contexte."
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="text-sm font-medium text-slate-200">Besoins principaux</span>
                <Input
                  placeholder="Ex. répit, transport, aide aux devoirs"
                  value={tagsCsv}
                  onChange={(e) => setTagsCsv(e.target.value)}
                />
                <p className="text-xs text-slate-500">Séparez les besoins par des virgules.</p>
              </label>
            </div>

            <fieldset className="space-y-3 rounded-xl border border-[#4f476f] bg-[#0f0b24]/60 p-4">
              <legend className="px-1 text-sm font-medium text-slate-200">Disponibilité recherchée</legend>
              <p className="text-sm text-slate-400">Choisissez les moments où un soutien serait le plus utile.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <FamilyAvailabilityOption
                  label="En semaine"
                  checked={familyAvailability.weekdays}
                  onChange={(checked) => updateFamilyAvailability("weekdays", checked)}
                />
                <FamilyAvailabilityOption
                  label="En soirée"
                  checked={familyAvailability.evenings}
                  onChange={(checked) => updateFamilyAvailability("evenings", checked)}
                />
                <FamilyAvailabilityOption
                  label="Fin de semaine"
                  checked={familyAvailability.weekends}
                  onChange={(checked) => updateFamilyAvailability("weekends", checked)}
                />
                <FamilyAvailabilityOption
                  label="Besoin ponctuel ou urgent"
                  checked={familyAvailability.urgent}
                  onChange={(checked) => updateFamilyAvailability("urgent", checked)}
                />
              </div>
            </fieldset>

            <div className="flex flex-wrap gap-2">
              <Button onClick={saveFamilyProfile} disabled={saving} className="!rounded-xl !bg-[#3567b7] !font-semibold hover:!bg-[#2f5da6]">
                {saving ? "Enregistrement…" : "Enregistrer mes informations"}
              </Button>
              <Button
                variant="secondary"
                onClick={handleRestore}
                disabled={saving || !isDirty}
                className="!rounded-xl !bg-[#262148] !text-[#ece8ff] hover:!bg-[#30295a]"
              >
                Restaurer
              </Button>
            </div>
          </Card>
        ) : null}

        {me?.role === "RESOURCE" ? (
          <Card className="space-y-5 border-[#4e4771] bg-[#171134]/75 backdrop-blur-sm">
            <div>
              <h2 className="text-lg font-medium">Informations de l'allié</h2>
              <p className="mt-1 text-sm text-slate-400">
                Ces informations aident les familles à comprendre votre offre et à vous contacter.
              </p>
            </div>
            {(profile as ResourceProfileResponse | null)?.isInternalTest ? (
              <Alert tone="info">
                Profil de test interne : vous pouvez tester tout le parcours, mais ce profil ne peut pas être validé ni publié tant que ce statut est actif.
              </Alert>
            ) : null}
            {(profile as ResourceProfileResponse | null)?.allyType === "AUTRES" ? (
              <p className="text-sm text-slate-300">
                <strong>Mode de prestation du tutorat :</strong>{" "}
                {(profile as ResourceProfileResponse).serviceDeliveryMode === "REMOTE"
                  ? "À distance"
                  : (profile as ResourceProfileResponse).serviceDeliveryMode === "BOTH"
                    ? "En personne et à distance"
                    : "En personne"}
              </p>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1 sm:col-span-2">
                <span className="text-sm font-medium text-slate-200">Nom affiché</span>
                <Input
                  placeholder="Ex. Alex Tremblay"
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.displayName} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Code postal</span>
                <Input
                  placeholder="Ex. H2X 1Y4"
                  value={postalCode}
                  onChange={(e) => {
                    setPostalCode(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, postalCode: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.postalCode} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Ville</span>
                <Input
                  placeholder="Ex. Montréal"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, city: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.city} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Province ou région</span>
                <Input
                  placeholder="Ex. QC"
                  value={region}
                  onChange={(e) => {
                    setRegion(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, region: undefined }));
                  }}
                />
                <FieldError error={fieldErrors.region} />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium text-slate-200">Adresse postale</span>
                <Input
                  placeholder="Adresse utilisée pour la validation interne"
                  value={streetAddress}
                  onChange={(e) => setStreetAddress(e.target.value)}
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="text-sm font-medium text-slate-200">Présentation</span>
                <textarea
                  className="min-h-24 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/50 focus:outline-none focus:ring-1 focus:ring-cyan-500/50"
                  placeholder="Décrivez votre approche, votre expérience et le type de soutien offert."
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                />
              </label>
            </div>

            <fieldset className="space-y-4 rounded-xl border border-[#4f476f] bg-[#0f0b24]/60 p-4">
              <legend className="px-1 text-sm font-medium text-slate-200">Services et tarifs</legend>
              <div className="space-y-3">
                <div>
                  <p className="text-sm font-medium text-slate-200">Services déclarés</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {toTags(tagsCsv)?.map((tag) => (
                      <span key={tag} className="rounded-full border border-[#5d5782] bg-[#1a1535] px-3 py-1 text-sm text-slate-200">
                        {tag}
                      </span>
                    )) ?? <span className="text-sm text-slate-400">Aucun service déclaré.</span>}
                  </div>
                </div>
                <div>
                  <p className="text-sm font-medium text-slate-200">
                    {(profile as ResourceProfileResponse | null)?.rateType === "FLAT" ? "Tarif forfaitaire suggéré" : "Tarif horaire suggéré"}
                  </p>
                  <p className="mt-1 text-sm text-slate-300">
                    {hourlyRate
                      ? `${hourlyRate} $${(profile as ResourceProfileResponse | null)?.rateType === "FLAT" ? " forfaitaire" : " / heure"}`
                      : "Non précisé"}
                  </p>
                </div>
                <p className="text-xs text-slate-400">
                  Pour modifier ces renseignements structurés, utilisez le formulaire complet de candidature plus bas.
                </p>
              </div>
            </fieldset>

            <fieldset className="space-y-4 rounded-xl border border-[#4f476f] bg-[#0f0b24]/60 p-4">
              <legend className="px-1 text-sm font-medium text-slate-200">Coordonnées</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-sm font-medium text-slate-200">Courriel de contact</span>
                  <Input
                    placeholder="nom@exemple.com"
                    type="email"
                    value={contactEmail}
                    onChange={(e) => {
                      setContactEmail(e.target.value);
                      setFieldErrors((prev) => ({ ...prev, contactEmail: undefined }));
                    }}
                  />
                  <FieldError error={fieldErrors.contactEmail} />
                  <p className="text-xs text-slate-500">Visible seulement aux familles abonnées, après l&apos;approbation et la publication de votre profil. Cette adresse ne change pas votre adresse de connexion.</p>
                </label>

                <label className="space-y-1">
                  <span className="text-sm font-medium text-slate-200">Téléphone de contact</span>
                  <Input
                    placeholder="Ex. 514-555-1234"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                  />
                  <p className="text-xs text-slate-500">Visible seulement aux familles abonnées, après l&apos;approbation et la publication de votre profil.</p>
                </label>
              </div>
            </fieldset>

            <fieldset className="space-y-4 rounded-xl border border-[#4f476f] bg-[#0f0b24]/60 p-4">
              <legend className="px-1 text-sm font-medium text-slate-200">Disponibilité</legend>
              <p className="text-sm text-slate-400">Indiquez les moments où vous êtes généralement disponible.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <ResourceAvailabilityOption
                  label="En semaine"
                  checked={resourceAvailability.weekdays}
                  onChange={(checked) => updateResourceAvailability({ weekdays: checked })}
                />
                <ResourceAvailabilityOption
                  label="En soirée"
                  checked={resourceAvailability.evenings}
                  onChange={(checked) => updateResourceAvailability({ evenings: checked })}
                />
                <ResourceAvailabilityOption
                  label="Fin de semaine"
                  checked={resourceAvailability.weekends}
                  onChange={(checked) => updateResourceAvailability({ weekends: checked })}
                />
                <ResourceAvailabilityOption
                  label="Horaire flexible"
                  checked={resourceAvailability.flexible}
                  onChange={(checked) => updateResourceAvailability({ flexible: checked })}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-sm font-medium text-slate-200">Rayon de service</span>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-cyan-500/50 focus:outline-none focus:ring-1 focus:ring-cyan-500/50"
                    value={resourceAvailability.serviceRadius}
                    onChange={(e) => updateResourceAvailability({ serviceRadius: e.target.value })}
                  >
                    <option value="">Non précisé</option>
                    <option value="10">10 km</option>
                    <option value="25">25 km</option>
                    <option value="50">50 km</option>
                    <option value="more">Plus de 50 km</option>
                  </select>
                </label>
                {(profile as ResourceProfileResponse | null)?.allyType === "GARDIENS" ? (
                  <label className="space-y-1">
                    <span className="text-sm font-medium text-slate-200">Nombre maximum d&apos;enfants</span>
                    <Input
                      placeholder="Ex. 2"
                      value={resourceAvailability.maxChildren}
                      onChange={(e) => updateResourceAvailability({ maxChildren: e.target.value })}
                    />
                  </label>
                ) : null}
              </div>
            </fieldset>
            {(profile as ResourceProfileResponse | null)?.verificationStatus ? (
              <Alert tone="info">
                {resourceModerationMessage(profile as ResourceProfileResponse)}
              </Alert>
            ) : null}
            <h3 className="text-base font-medium pt-2 border-t border-slate-700 mt-2">Vérification d&apos;antécédents judiciaires</h3>
            <p className="text-sm text-slate-400">
              Pour être validé comme allié, une attestation de vérification des antécédents est requise. Dès qu&apos;elle sera
              disponible, vous pourrez la téléverser ci-dessous, ainsi que votre preuve RCR si vous avez déclaré une
              certification valide. Les références professionnelles pourront être vérifiées ultérieurement.
            </p>
            <ResourceDocumentsPanel token={accessToken} compact />
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={backgroundCheckStatus === "REQUESTED"}
                onChange={(e) =>
                  setBackgroundCheckStatus(e.target.checked ? "REQUESTED" : "NOT_REQUESTED")
                }
                className="rounded border-slate-600 bg-slate-800 text-cyan-500"
              />
              <span className="text-sm text-slate-300">
                Je m&apos;engage à fournir une attestation valide de vérification d&apos;antécédents judiciaires avant la validation de mon profil.
              </span>
            </label>
            <h3 className="text-base font-medium pt-2 border-t border-slate-700 mt-2">Candidature allié (formulaire officiel)</h3>
            <p className="text-sm text-slate-400">
              Les compétences, l&apos;offre de service et les déclarations légales sont enregistrées via le formulaire
              aligné sur la documentation FAB. Pour les modifier, ouvrez l&apos;assistant complet (toutes les sections
              devront être validées à nouveau).
            </p>
            <Link
              href="/me/ally-candidature"
              className="inline-flex rounded-xl border border-[#6f8fe2]/45 bg-[#1d1840] px-4 py-2 text-sm font-medium text-[#b9ccff] no-underline hover:bg-[#292358] hover:text-[#d4dfff]"
            >
              Mettre à jour ma candidature d&apos;allié
            </Link>
            <div className="flex flex-wrap gap-2">
              <Button onClick={saveResourceProfile} disabled={saving} className="!rounded-xl !bg-[#3567b7] !font-semibold hover:!bg-[#2f5da6]">
                {saving ? "Enregistrement…" : "Enregistrer le profil allié"}
              </Button>
              <Button
                variant="secondary"
                onClick={handleRestore}
                disabled={saving || !isDirty}
                className="!rounded-xl !bg-[#262148] !text-[#ece8ff] hover:!bg-[#30295a]"
              >
                Restaurer
              </Button>
            </div>
          </Card>
        ) : null}

        <Card className="mt-6 border-[#6f4561] bg-[#24112e]/80 pt-4 backdrop-blur-sm">
          <h2 className="text-lg font-medium text-slate-200">Supprimer mon compte</h2>
          <p className="mt-1 text-sm text-slate-400">
            La suppression est définitive : profil, messages et abonnement seront supprimés. Cette action est irréversible.
          </p>
          <Button
            type="button"
            variant="secondary"
            className="mt-3 border-rose-500/50 text-rose-300 hover:bg-rose-950/50 hover:text-rose-200"
            onClick={handleDeleteAccount}
            disabled={deletingAccount}
          >
            {deletingAccount ? "Suppression…" : "Supprimer mon compte"}
          </Button>
        </Card>
      </RequireAuth>
      </div>
    </main>
  );

  function applySnapshot(snapshot: FormSnapshot) {
    setDisplayName(snapshot.displayName);
    setPostalCode(snapshot.postalCode);
    setCity(snapshot.city);
    setRegion(snapshot.region);
    setStreetAddress(snapshot.streetAddress);
    setBio(snapshot.bio);
    setTagsCsv(snapshot.tagsCsv);
    setHourlyRate(snapshot.hourlyRate);
    setContactEmail(snapshot.contactEmail);
    setContactPhone(snapshot.contactPhone);
    setAvailabilityJson(snapshot.availabilityJson);
    setBackgroundCheckStatus(snapshot.backgroundCheckStatus ?? "NOT_REQUESTED");
  }
}

function toTags(value: string): string[] | undefined {
  const tags = value
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  return tags.length > 0 ? tags : undefined;
}

function normalizePostal(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

function parseAvailabilityOrThrow(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error("Le champ disponibilité doit contenir un JSON valide.");
  }
}

function parseFamilyAvailability(value: unknown): FamilyAvailability {
  const availability: FamilyAvailability = {
    weekdays: false,
    evenings: false,
    weekends: false,
    urgent: false
  };
  if (!value) {
    return availability;
  }

  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return availability;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return availability;
  }

  const record = parsed as Record<string, unknown>;
  return {
    weekdays: Boolean(record.weekdays ?? record.weekday ?? record.semaine),
    evenings: Boolean(record.evenings ?? record.evening ?? record.soir),
    weekends: Boolean(record.weekends ?? record.weekend ?? record.finSemaine),
    urgent: Boolean(record.urgent ?? record.emergency ?? record.urgence)
  };
}

function serializeFamilyAvailability(value: FamilyAvailability): string {
  const payload = {
    weekdays: value.weekdays,
    evenings: value.evenings,
    weekends: value.weekends,
    urgent: value.urgent
  };
  const hasSelection = Object.values(payload).some(Boolean);
  return hasSelection ? JSON.stringify(payload) : "";
}

function parseResourceAvailability(value: unknown): ResourceAvailability {
  const availability: ResourceAvailability = {
    weekdays: false,
    evenings: false,
    weekends: false,
    flexible: false,
    serviceRadius: "",
    maxChildren: "",
    nightlyRate: "",
    dailyRate: ""
  };
  if (!value) {
    return availability;
  }

  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return availability;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return availability;
  }

  const record = parsed as Record<string, unknown>;
  return {
    weekdays: Boolean(record.semaine ?? record.weekdays ?? record.dispoSemaine),
    evenings: Boolean(record.soir ?? record.evenings ?? record.dispoSoir),
    weekends: Boolean(record.finDeSemaine ?? record.weekends ?? record.dispoWeekend),
    flexible: Boolean(record.flexible ?? record.dispoFlexible),
    serviceRadius: record.rayonKm != null ? String(record.rayonKm) : record.serviceRadius != null ? String(record.serviceRadius) : "",
    maxChildren: record.maxEnfants != null ? String(record.maxEnfants) : record.maxChildren != null ? String(record.maxChildren) : "",
    nightlyRate: record.tarifParNuit != null ? String(record.tarifParNuit) : "",
    dailyRate: record.tarifParJour != null ? String(record.tarifParJour) : ""
  };
}

function serializeResourceAvailability(value: ResourceAvailability): string {
  const payload = {
    semaine: value.weekdays,
    soir: value.evenings,
    finDeSemaine: value.weekends,
    flexible: value.flexible,
    rayonKm: value.serviceRadius || undefined,
    maxEnfants: value.maxChildren.trim() || undefined,
    tarifParNuit: value.nightlyRate.trim() || undefined,
    tarifParJour: value.dailyRate.trim() || undefined
  };
  const hasSelection =
    payload.semaine ||
    payload.soir ||
    payload.finDeSemaine ||
    payload.flexible ||
    Boolean(payload.rayonKm) ||
    Boolean(payload.maxEnfants) ||
    Boolean(payload.tarifParNuit) ||
    Boolean(payload.tarifParJour);
  return hasSelection ? JSON.stringify(payload) : "";
}

function validateCommonFields(input: {
  displayName: string;
  postalCode: string;
  city: string;
  region: string;
  availabilityJson: string;
}): FieldErrors {
  const errors: FieldErrors = {};
  if (input.displayName.trim().length < 2) {
    errors.displayName = "Le nom affiché doit contenir au moins 2 caractères.";
  }
  if (!isValidCanadianPostalCode(input.postalCode)) {
    errors.postalCode = "Code postal invalide (ex: G1R4P5 ou G1R 4P5).";
  }
  if (input.city.trim().length < 2) {
    errors.city = "La ville est requise.";
  }
  if (input.region.trim().length < 2) {
    errors.region = "La région est requise.";
  }
  if (input.availabilityJson.trim()) {
    try {
      JSON.parse(input.availabilityJson.trim());
    } catch {
      errors.availabilityJson = "La disponibilité doit être un JSON valide.";
    }
  }
  return errors;
}

function validateResourceFields(input: { contactEmail: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (input.contactEmail.trim()) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(input.contactEmail.trim())) {
      errors.contactEmail = "Courriel de contact invalide.";
    }
  }
  return errors;
}

function isValidCanadianPostalCode(value: string): boolean {
  const normalized = value.replace(/\s+/g, "").toUpperCase();
  return /^[ABCEGHJ-NPRSTVXY][0-9][ABCEGHJ-NPRSTV-Z][0-9][ABCEGHJ-NPRSTV-Z][0-9]$/.test(normalized);
}

function FieldError({ error }: { error?: string }) {
  if (!error) {
    return null;
  }
  return <p className="text-sm text-rose-300">{error}</p>;
}

function FamilyAvailabilityOption({
  label,
  checked,
  onChange
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-3 rounded-lg border border-[#4f476f] bg-[#151033] px-3 py-2 text-sm text-slate-200">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-cyan-600"
      />
      <span>{label}</span>
    </label>
  );
}

function ResourceAvailabilityOption({
  label,
  checked,
  onChange
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-3 rounded-lg border border-[#4f476f] bg-[#151033] px-3 py-2 text-sm text-slate-200">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-cyan-600"
      />
      <span>{label}</span>
    </label>
  );
}
