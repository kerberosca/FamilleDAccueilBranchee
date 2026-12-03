"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { RequireAuth } from "../../../components/require-auth";
import { Alert } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { apiGet } from "../../../lib/api";
import { useAuth } from "../../../lib/auth-context";
import { getSearchReturn } from "../../../lib/search-return";

type Subscription = { hasPremiumAccess: boolean };
const MAX_ATTEMPTS = 15;
const REQUEST_TIMEOUT_MS = 15_000;

export default function BillingSuccessPage() {
  const { accessToken, isAuthLoading } = useAuth();
  const [confirmation, setConfirmation] = useState<{ token: string; confirmed: boolean } | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returnPath, setReturnPath] = useState<string | null>(null);

  useEffect(() => setReturnPath(getSearchReturn()), []);

  useEffect(() => {
    if (!accessToken || isAuthLoading) return;
    let cancelled = false;
    let timer: number | undefined;
    let requestController: AbortController | undefined;
    let requestTimeout: number | undefined;
    let count = 0;
    setConfirmation(null);
    setAttempts(0);
    setError(null);

    const refresh = async () => {
      setBusy(true);
      const controller = new AbortController();
      requestController = controller;
      requestTimeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const subscription = await apiGet<Subscription>("/billing/family/subscription", {
          token: accessToken,
          cache: "no-store",
          signal: controller.signal
        });
        if (cancelled) return;
        count += 1;
        setAttempts(count);
        const confirmed = subscription.hasPremiumAccess === true;
        setConfirmation({ token: accessToken, confirmed });
        if (!confirmed && count < MAX_ATTEMPTS) timer = window.setTimeout(() => void refresh(), 2000);
      } catch {
        if (cancelled) return;
        setError(controller.signal.aborted
          ? "La vérification prend trop de temps. Réessayez dans quelques instants."
          : "La confirmation n'a pas pu être vérifiée. Réessayez dans quelques instants.");
      } finally {
        if (requestTimeout !== undefined) window.clearTimeout(requestTimeout);
        requestController = undefined;
        if (!cancelled) setBusy(false);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (requestTimeout !== undefined) window.clearTimeout(requestTimeout);
      requestController?.abort();
    };
  }, [accessToken, isAuthLoading, retry]);

  const confirmed = !isAuthLoading && Boolean(accessToken && confirmation?.token === accessToken && confirmation.confirmed);
  return (
    <main className="mx-auto max-w-2xl px-4 py-12">
      <RequireAuth>
        <Card className="space-y-4 border-[#4e4771] bg-[#171134]/90 text-center">
          <h1 className="text-2xl font-semibold text-white">
            {confirmed ? "Abonnement confirmé" : "Confirmation du paiement en cours"}
          </h1>
          {confirmed ? (
            <Alert tone="info">Votre accès premium est maintenant actif.</Alert>
          ) : (
            <p className="text-sm text-slate-300">
              FAB attend la confirmation sécurisée de Stripe. Le retour du navigateur n'active jamais l'abonnement à
              lui seul.
            </p>
          )}
          {error ? <Alert tone="error">{error}</Alert> : null}
          {!confirmed && attempts >= MAX_ATTEMPTS ? (
            <Alert tone="info">La confirmation prend plus de temps que prévu. Vous pouvez l'actualiser ou consulter votre abonnement.</Alert>
          ) : null}
          {!confirmed ? (
            <div>
              <Button disabled={busy} onClick={() => setRetry((value) => value + 1)}>
                {busy ? "Vérification…" : "Actualiser la confirmation"}
              </Button>
            </div>
          ) : null}
          {confirmed && returnPath ? (
            <div>
              <Link className="inline-flex rounded-md bg-cyan-700 px-4 py-2 text-sm font-medium text-white" href={returnPath}>
                Revenir à ma recherche
              </Link>
            </div>
          ) : null}
          <Link className="inline-flex rounded-md bg-cyan-700 px-4 py-2 text-sm font-medium text-white" href="/me">
            Voir mon abonnement
          </Link>
        </Card>
      </RequireAuth>
    </main>
  );
}
