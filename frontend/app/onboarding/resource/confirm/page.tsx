"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { Alert } from "../../../../components/ui/alert";
import { Button } from "../../../../components/ui/button";
import { Card } from "../../../../components/ui/card";
import { Input } from "../../../../components/ui/input";
import { PasswordStrength } from "../../../../components/ui/password-strength";
import { apiPost } from "../../../../lib/api";
import { useAuth } from "../../../../lib/auth-context";

export default function ConfirmApplicationEmailPage() {
  const { accessToken, isAuthLoading, setTokens, logout } = useAuth();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [acceptPolicy, setAcceptPolicy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function confirm(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (!token) throw new Error("Le lien est incomplet. Demandez un nouveau lien de confirmation.");
      const response = await apiPost<{ accessToken: string }>("/auth/ally-draft/confirm", {
        body: { token, password, acceptPolicy }
      });
      setPassword("");
      setTokens(response.accessToken, null);
      router.replace("/onboarding/resource");
    } catch (err) {
      setError(err instanceof Error ? err.message : "La confirmation a échoué. Réessayez.");
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto max-w-xl px-4 py-12">
      <Card className="space-y-4 border-[#4e4771] bg-[#171134] p-6 text-slate-200">
        <h1 className="text-2xl font-semibold text-white">Confirmer mon adresse de connexion</h1>
        {isAuthLoading || saving ? <p>Vérification du compte…</p> : accessToken ? (
          <>
            <p>Vous êtes déjà connecté. Vous pouvez reprendre votre candidature ou vous déconnecter pour utiliser ce lien.</p>
            <Link className="block text-[#b9ccff] underline" href="/onboarding/resource">Reprendre avec mon compte</Link>
            <Button type="button" variant="secondary" onClick={logout}>Me déconnecter</Button>
          </>
        ) : (
          <form onSubmit={confirm} className="space-y-4">
            <p>Choisissez un mot de passe pour reprendre votre candidature sur n’importe quel appareil. Votre profil d’allié sera créé à la soumission.</p>
            <label className="block space-y-2">
              <span>Mot de passe</span>
              <Input type="password" autoComplete="new-password" required minLength={8} maxLength={72}
                value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            <PasswordStrength password={password} />
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" required checked={acceptPolicy} onChange={(event) => setAcceptPolicy(event.target.checked)} />
              <span>J’ai lu la <Link className="text-[#b9ccff] underline" href="/confidentialite" target="_blank" rel="noreferrer">politique de confidentialité</Link> et j’accepte le traitement de mes données.</span>
            </label>
            {error && <Alert tone="error">{error}</Alert>}
            <Button type="submit">Confirmer et ouvrir ma candidature</Button>
            <Link className="block text-sm text-[#b9ccff] underline" href="/onboarding/resource">Demander un nouveau lien</Link>
            <Link className="block text-sm text-[#b9ccff] underline" href="/login?next=%2Fonboarding%2Fresource">Me connecter à un compte existant</Link>
          </form>
        )}
      </Card>
    </main>
  );
}
