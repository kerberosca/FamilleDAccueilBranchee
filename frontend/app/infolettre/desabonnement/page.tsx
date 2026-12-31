"use client";

import { useState } from "react";
import { apiPost } from "../../../lib/api";
import { Button } from "../../../components/ui/button";

export default function Unsubscribe() {
  const [state, setState] = useState<"ready" | "busy" | "done" | "error">("ready");
  async function withdraw() {
    setState("busy");
    try {
      await apiPost("/newsletter/unsubscribe", { body: { token: window.location.hash.slice(1) } });
      setState("done");
      window.history.replaceState(null, "", window.location.pathname);
    } catch {
      setState("error");
    }
  }
  return (
    <main className="mx-auto max-w-lg rounded-2xl bg-white p-8 text-slate-900">
      <p className="text-sm font-bold text-cyan-800">Famille d’accueil branchée</p>
      <h1 className="mb-4 mt-2 text-2xl font-semibold">Désabonnement de l’infolettre</h1>
      {state === "done" ? (
        <p role="status">Votre demande de désabonnement a été enregistrée.</p>
      ) : (
        <>
          <p className="mb-5">
            Les messages liés à votre compte et à vos démarches continueront de vous parvenir.
          </p>
          {state === "error" && (
            <p role="alert" className="mb-4 text-red-700">
              Impossible de traiter ce lien. Ouvrez le lien complet du courriel et réessayez.
            </p>
          )}
          <Button disabled={state === "busy"} onClick={withdraw}>
            Confirmer mon désabonnement
          </Button>
        </>
      )}
    </main>
  );
}
