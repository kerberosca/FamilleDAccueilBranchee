"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { AllyDraft, AllyOnboardingWizard, AllyRegisterSubmitPayload } from "../../../components/ally-onboarding-wizard";
import { ResourceDocumentsPanel } from "../../../components/resource-documents-panel";
import { Alert } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { apiDelete, ApiError, apiGet, apiPatch, apiPost } from "../../../lib/api";
import { useAuth } from "../../../lib/auth-context";
import { getSessionInfo } from "../../../lib/jwt-role";

type RegisterResponse = {
  accessToken: string;
  refreshToken?: string;
  user: { id: string; role: string; email: string };
};

export default function ResourceOnboardingPage() {
  const { accessToken, isAuthLoading, setTokens } = useAuth();
  const [success, setSuccess] = useState<string | null>(null);
  const [documentToken, setDocumentToken] = useState<string | null>(null);
  const [pending, setPending] = useState<AllyRegisterSubmitPayload | null>(null);
  const [existingPassword, setExistingPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const addAllySpace = async (p: Omit<AllyRegisterSubmitPayload, "email" | "password">, token: string, draftUpdatedAt?: string) => {
    const response = await apiPost<RegisterResponse>("/auth/roles", {
      token,
      body: { role: "RESOURCE", allyType: p.allyType, displayName: p.displayName,
        postalCode: p.postalCode, city: p.city, region: p.region,
        contactPhone: p.contactPhone, allyRegistration: p.allyRegistration, draftUpdatedAt }
    });
    setTokens(response.accessToken, response.refreshToken ?? null);
    setDocumentToken(response.accessToken);
    setPending(null);
    setSuccess("Candidature ajoutée à votre compte. Votre profil allié est en attente de validation.");
  };

  const handleRegister = async (p: AllyRegisterSubmitPayload) => {
    try {
      const response = await apiPost<RegisterResponse>("/auth/register", {
        body: {
          email: p.email, password: p.password, role: "RESOURCE", allyType: p.allyType,
          displayName: p.displayName, postalCode: p.postalCode, city: p.city, region: p.region,
          contactPhone: p.contactPhone, allyRegistration: p.allyRegistration
        }
      });
      setTokens(response.accessToken, response.refreshToken ?? null);
      setDocumentToken(response.accessToken);
      setSuccess("Candidature enregistrée. Votre profil est en attente de validation. Vous pouvez ensuite le modifier dans Mon profil.");
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 409) {
        setPending(p);
        throw new Error("Ce courriel possède déjà un compte FAB. Connectez-vous ci-dessous avec votre mot de passe actuel pour y ajouter votre candidature; vos réponses sont conservées.");
      }
      throw error;
    }
  };

  const connectExisting = async (event: FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    setConnecting(true);
    setLoginError(null);
    try {
      const login = await apiPost<RegisterResponse>("/auth/login", { body: { email: pending.email, password: existingPassword } });
      if (login.user.email.toLowerCase() !== pending.email.toLowerCase()) {
        throw new Error("Connectez-vous avec l'adresse utilisée dans la candidature.");
      }
      const { email: _email, password: _password, ...allyData } = pending;
      await addAllySpace(allyData, login.accessToken);
      setExistingPassword("");
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Connexion impossible.");
    } finally {
      setConnecting(false);
    }
  };

  if (isAuthLoading) {
    return <main className="mx-auto max-w-3xl px-4 py-12"><Alert tone="info">Vérification de votre compte…</Alert></main>;
  }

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
          <h1 className="text-2xl font-semibold sm:text-3xl">{accessToken ? "Devenir allié — ajouter un espace" : "Devenir allié — inscription"}</h1>
          <p className="mt-2 text-sm text-[#ebe6ff] sm:text-base">
            Choisissez votre type d’allié : gardien compétent, entretien ménager ou tutorat.
          </p>
          <p className="mt-2 text-sm text-[#ebe6ff]">
            Voir la référence:{" "}
            <Link href="/formulaire-allie" className="font-medium text-[#b9ccff] underline hover:text-[#d3dfff]">
              formulaire de candidature FAB
            </Link>
            .
          </p>
        </section>

        {pending && !success ? (
          <form onSubmit={connectExisting} className="space-y-3 rounded-xl border border-[#4e4771] bg-[#171134] p-4">
            <h2 className="text-lg font-semibold text-white">Ajouter cette candidature à votre compte</h2>
            <p className="text-sm text-slate-300">Connectez-vous avec {pending.email}. Votre candidature remplie est conservée.</p>
            <Input type="password" value={existingPassword} onChange={(event) => setExistingPassword(event.target.value)} placeholder="Mot de passe actuel" required />
            {loginError ? <Alert tone="error">{loginError}</Alert> : null}
            <Button type="submit" disabled={connecting}>{connecting ? "Connexion…" : "Se connecter et ajouter l’espace allié"}</Button>
          </form>
        ) : null}
        {success ? (
          <div className="space-y-4">
            <Alert tone="info">
              {success} Votre profil n&apos;est pas publié. Ajoutez les documents requis dès qu&apos;ils seront disponibles, ici ou plus tard depuis Mon profil.{" "}
              <Link href="/me" className="font-medium text-[#b9ccff] underline hover:text-[#d3dfff]">
                Ouvrir mon profil
              </Link>
            </Alert>
            <ResourceDocumentsPanel token={documentToken} />
          </div>
        ) : accessToken ? (
          <AccountApplication key={getSessionInfo(accessToken)?.sub ?? accessToken} token={accessToken}
            submit={(answers, stamp) => addAllySpace(answers, accessToken, stamp)} />
        ) : <AllyOnboardingWizard mode="register" onRegister={handleRegister} />}
      </div>
    </main>
  );
}

type DraftResponse = { email: string; confirmed: boolean; submitted: boolean; draft: AllyDraft | null };

function AccountApplication({ token, submit }: {
  token: string;
  submit: (answers: Omit<AllyRegisterSubmitPayload, "email" | "password">, stamp?: string) => Promise<void>;
}) {
  const [account, setAccount] = useState<DraftResponse | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (account) return;
    const controller = new AbortController();
    setError("");
    void apiGet<DraftResponse>("/auth/ally-draft", { token, cache: "no-store", signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setAccount(response); })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Chargement impossible.");
      });
    return () => controller.abort();
  }, [token, reload, account]);

  const resend = async () => {
    try {
      await apiPost("/auth/resend-email-verification", { token });
      setNotice("Consultez votre boîte de réception puis revenez ici pour activer la sauvegarde.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Envoi impossible. Réessayez.");
    }
  };
  const refreshConfirmation = async () => {
    try {
      const current = await apiGet<DraftResponse>("/auth/ally-draft", { token, cache: "no-store" });
      if (!current.confirmed && !current.submitted) {
        setNotice("Votre adresse n’est pas encore confirmée. Ouvrez le lien reçu, puis réessayez.");
        return;
      }
      if (current.draft && !window.confirm("Un brouillon existe déjà. Remplacer vos réponses actuelles par la version enregistrée ?")) return;
      // Garder le formulaire monté si la confirmation arrive en cours de saisie.
      setAccount(current);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Vérification impossible. Réessayez.");
    }
  };
  if (!account) return error ? (
    <div className="space-y-3">
      <Alert tone="error">{error}</Alert>
      <Button onClick={() => setReload((n) => n + 1)}>Réessayer</Button>
    </div>
  ) : <Alert tone="info">Recherche de votre brouillon…</Alert>;
  if (account.submitted) return (
    <Alert tone="info">
      Vous avez déjà un espace Allié. <Link href="/me" className="underline">Ouvrir mon profil</Link>
    </Alert>
  );
  return (
    <>
      {!account.confirmed && (
        <section className="space-y-2 rounded-xl border border-[#4e4771] bg-[#171134] p-4 text-sm text-slate-200">
          <p>Confirmez votre adresse de connexion avant de commencer pour enregistrer vos réponses. Sinon, vous devrez tout remplir en une seule fois.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={resend}>Renvoyer le lien</Button>
            <Button type="button" variant="secondary" onClick={refreshConfirmation}>J’ai confirmé mon courriel</Button>
          </div>
          {notice && <p role="status">{notice}</p>}
        </section>
      )}
      <AllyOnboardingWizard
        key={account.draft?.updatedAt ?? "new"}
        mode="add" onAdd={submit} accountEmail={account.email} draft={account.draft}
        onSaveDraft={account.confirmed ? (body) => apiPatch("/auth/ally-draft", { token, body }) : undefined}
        onDiscardDraft={async () => {
          await apiDelete("/auth/ally-draft", { token });
          setAccount(null);
        }}
      />
    </>
  );
}
