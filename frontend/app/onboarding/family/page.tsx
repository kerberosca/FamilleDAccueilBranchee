"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { Alert } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { PasswordStrength } from "../../../components/ui/password-strength";
import { ApiError, apiPost } from "../../../lib/api";
import { useAuth } from "../../../lib/auth-context";
import { useFamilyReadiness } from "../../../lib/family-readiness";

type RegisterResponse = {
  accessToken: string;
  refreshToken?: string;
  user: { id: string; role: string; email: string };
};

export default function FamilyOnboardingPage() {
  const { accessToken, isAuthLoading, setTokens } = useAuth();
  const { isOpen } = useFamilyReadiness();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [postalCode, setPostalCode] = useState("H2X1Y4");
  const [city, setCity] = useState("Montreal");
  const [region, setRegion] = useState("QC");
  const [bio, setBio] = useState("");
  const [tags, setTags] = useState("");
  const [acceptPolicy, setAcceptPolicy] = useState(false);
  const [loadingRegister, setLoadingRegister] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [existingAccount, setExistingAccount] = useState(false);
  const [existingPassword, setExistingPassword] = useState("");

  const familyBody = { role: "FAMILY", displayName, postalCode, city, region,
    bio: bio || undefined, tags: toTags(tags) };

  const attachFamily = async (token: string) => {
    const response = await apiPost<RegisterResponse>("/auth/roles", { token, body: familyBody });
    setTokens(response.accessToken, response.refreshToken ?? null);
    setExistingAccount(false);
    setSuccess("Votre espace Famille a été ajouté à votre compte FAB.");
  };

  const onRegister = async (event: FormEvent) => {
    event.preventDefault();
    if (!acceptPolicy) {
      setError(
        "Vous devez accepter la Politique de confidentialité et le traitement de vos données pour vous inscrire."
      );
      return;
    }
    setError(null);
    setSuccess(null);
    setLoadingRegister(true);

    try {
      if (accessToken) {
        await attachFamily(accessToken);
        return;
      }
      const response = await apiPost<RegisterResponse>("/auth/register", {
        body: {
          email,
          password,
          ...familyBody,
        },
      });
      setTokens(response.accessToken, response.refreshToken ?? null);
      setSuccess(
        isOpen
          ? "Votre compte famille est créé. Un courriel de confirmation vous a été envoyé. Confirmez votre adresse, puis consultez l'offre dans votre profil."
          : "Votre compte préparatoire est créé. Un courriel de confirmation vous a été envoyé. Vous pouvez maintenant compléter votre profil et consulter un aperçu des alliés. Aucun paiement n'est possible pour le moment."
      );
    } catch (e) {
      if (e instanceof ApiError && e.statusCode === 409 && !accessToken) {
        setExistingAccount(true);
        setError("Ce courriel possède déjà un compte FAB. Connectez-vous ci-dessous pour y ajouter votre espace Famille; les données du formulaire sont conservées.");
      } else {
        setError(e instanceof Error ? e.message : "Erreur inconnue");
      }
    } finally {
      setLoadingRegister(false);
    }
  };

  const connectExisting = async (event: FormEvent) => {
    event.preventDefault();
    setLoadingRegister(true);
    setError(null);
    try {
      const login = await apiPost<RegisterResponse>("/auth/login", { body: { email, password: existingPassword } });
      if (login.user.email.toLowerCase() !== email.trim().toLowerCase()) {
        throw new Error("Connectez-vous avec l'adresse indiquée dans le formulaire.");
      }
      await attachFamily(login.accessToken);
      setExistingPassword("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connexion impossible.");
    } finally {
      setLoadingRegister(false);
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
          <h1 className="text-2xl font-semibold sm:text-3xl">{accessToken ? "Ajouter un espace Famille" : "Inscription famille"}</h1>
          <p className="mt-2 text-sm text-[#ebe6ff] sm:text-base">
            {isOpen
              ? "Créez votre espace puis choisissez votre abonnement pour contacter les alliés."
              : "Créez votre compte préparatoire et découvrez les alliés disponibles dans votre secteur."}
          </p>
        </section>

        {!isOpen ? (
          <Alert tone="info">
            Vous pouvez créer votre compte, confirmer votre courriel, compléter votre profil et consulter un aperçu
            des alliés. Les abonnements, les coordonnées et la messagerie seront accessibles prochainement. Aucun
            paiement n'est possible pour le moment.
          </Alert>
        ) : null}

        <p className="text-sm text-slate-200">
          Vos données seront enregistrées pour la mise en relation. Vous pourrez supprimer votre compte depuis « Mon
          profil ». Consultez notre{" "}
          <Link href="/confidentialite" className="font-medium text-[#b9ccff] underline hover:text-[#d3dfff]">
            Politique de confidentialité
          </Link>
          .
        </p>

        <Card className="border-[#4e4771] bg-[#171134]/75 backdrop-blur-sm">
          <form className="grid gap-3" onSubmit={onRegister}>
            <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={acceptPolicy}
                onChange={(e) => setAcceptPolicy(e.target.checked)}
                className="mt-0.5 rounded border-[#5e567f] bg-[#0f0b24] text-[#6f8fe2]"
              />
              <span>
                J’ai lu la Politique de confidentialité et j’accepte le traitement de mes données pour la mise en
                relation.
              </span>
            </label>

            {!accessToken ? <><Input
              placeholder="Courriel"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              required
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Input
              placeholder="Mot de passe (8 caractères min., majuscule, chiffre, caractère spécial)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              required
              minLength={8}
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <PasswordStrength password={password} />
            </> : <p className="text-sm text-slate-300">Cet espace sera associé à votre compte FAB connecté.</p>}
            <Input
              placeholder="Nom affiché"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Input
              placeholder="Code postal"
              value={postalCode}
              onChange={(e) => setPostalCode(e.target.value)}
              required
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Input
              placeholder="Ville"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              required
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Input
              placeholder="Région"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              required
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Input
              placeholder="Biographie (optionnel)"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Input
              placeholder="Étiquettes, séparées par des virgules (optionnel)"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              className="!border-[#4f476f] !bg-[#0f0b24] !text-white placeholder:!text-[#8b84ad] focus:!border-[#6f8fe2] focus:!ring-[#6f8fe2]/35"
            />
            <Button
              type="submit"
              disabled={loadingRegister || !acceptPolicy}
              className="!rounded-xl !bg-[#3567b7] !font-semibold hover:!bg-[#2f5da6]"
            >
              {loadingRegister ? "Envoi…" : accessToken ? "Ajouter mon espace Famille" : "Créer mon compte famille"}
            </Button>
          </form>
        </Card>

        {existingAccount && !success ? (
          <Card className="space-y-3 border-[#4e4771] bg-[#171134]/75">
            <h2 className="text-lg font-semibold text-white">Ajouter cet espace à votre compte existant</h2>
            <form onSubmit={connectExisting} className="grid gap-3">
              <p className="text-sm text-slate-300">Compte : {email}</p>
              <Input type="password" value={existingPassword} onChange={(event) => setExistingPassword(event.target.value)} placeholder="Mot de passe actuel" required />
              <Button type="submit" disabled={loadingRegister}>{loadingRegister ? "Connexion…" : "Se connecter et ajouter l’espace Famille"}</Button>
            </form>
          </Card>
        ) : null}

        <Card className="space-y-2 border-[#4e4771] bg-[#171134]/75 backdrop-blur-sm">
          <p className="text-sm text-slate-300">
            {isOpen
              ? "Étape suivante : confirmez votre courriel. L'offre et le paiement sécurisé seront ensuite présentés dans votre profil."
              : "Étape suivante : confirmez votre courriel, puis complétez les informations de votre famille dans votre profil."}
          </p>
          <Link
            href="/me"
            aria-disabled={!accessToken}
            className={`inline-flex rounded-xl bg-[#3567b7] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2f5da6] ${!accessToken ? "pointer-events-none opacity-50" : ""}`}
          >
            Continuer vers mon profil
          </Link>
        </Card>

        {success ? <Alert tone="info">{success}</Alert> : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
      </div>
    </main>
  );
}

function toTags(value: string): string[] | undefined {
  const tags = value
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  return tags.length > 0 ? tags : undefined;
}
