"use client";

import Link from "next/link";
import Script from "next/script";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { Button } from "./ui/button";

const STORAGE_KEY = "fab.hubspot-consent.v1";
const CHANGE = "fab-consent-changed";
const PRIVATE_LINKS = new Set([
  "/verify-email", "/reset-password", "/onboarding/resource/confirm",
  "/infolettre/desabonnement", "/billing/success"
]);
type Choice = "yes" | "no";
let sessionChoice: Choice | null = null;

type HubSpotWindow = Window & {
  _hsp?: { push(command: ["revokeCookieConsent"]): unknown };
  _hsq?: { push(command: ["doNotTrack", { track: boolean }?]): unknown };
};

function readChoice(): Choice | null {
  if (sessionChoice) return sessionChoice;
  try {
    const choice = localStorage.getItem(STORAGE_KEY);
    if (choice === "yes" || choice === "no") return choice;
    // L'ancien bouton « J'ai compris » n'accordait aucune autorisation de mesure.
    if (localStorage.getItem("fab-cookie-notice-seen") === "1") return "no";
  } catch {
    // Un navigateur peut refuser le stockage local. Aucun suivi par défaut.
  }
  return null;
}

function subscribe(notify: () => void) {
  window.addEventListener(CHANGE, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(CHANGE, notify);
    window.removeEventListener("storage", notify);
  };
}

function useChoice() {
  return useSyncExternalStore(subscribe, readChoice, () => undefined);
}

function revoke() {
  const hubspot = window as HubSpotWindow;
  hubspot._hsq?.push(["doNotTrack"]);
  hubspot._hsp?.push(["revokeCookieConsent"]);
}

function choose(choice: Choice) {
  const withdraw = readChoice() === "yes" && choice === "no";
  try {
    localStorage.setItem(STORAGE_KEY, choice);
    sessionChoice = null;
  } catch {
    sessionChoice = choice;
  }
  if (withdraw) {
    // Enlever la balise seule n'arrête pas le code déjà exécuté.
    revoke();
    window.location.reload();
    return;
  }
  window.dispatchEvent(new Event(CHANGE));
}

export function CookieChoices() {
  const choice = useChoice();
  return (
    <div role="group" aria-label="Mes préférences HubSpot" className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" aria-pressed={choice === "no"} onClick={() => choose("no")}>
        Refuser HubSpot
      </Button>
      <Button type="button" variant="secondary" aria-pressed={choice === "yes"} onClick={() => choose("yes")}>
        Autoriser HubSpot
      </Button>
      {choice && <p role="status" className="basis-full text-sm text-slate-300">
        {choice === "yes" ? "HubSpot est autorisé." : "HubSpot est désactivé."}
      </p>}
    </div>
  );
}

export function CookieBanner() {
  const choice = useChoice();
  const pathname = usePathname();
  const previouslyAllowed = useRef(false);
  useEffect(() => {
    if (previouslyAllowed.current && choice !== "yes") revoke();
    previouslyAllowed.current = choice === "yes";
  }, [choice]);

  // Les liens reçus par courriel peuvent contenir un jeton à usage personnel.
  if (PRIVATE_LINKS.has(pathname)) return null;
  if (choice === "yes") {
    return <Script id="hs-script-loader" src="https://js-na2.hs-scripts.com/246205280.js"
      strategy="afterInteractive" referrerPolicy="no-referrer" onReady={() => {
        if (readChoice() !== "yes") return revoke();
        (window as HubSpotWindow)._hsq?.push(["doNotTrack", { track: true }]);
      }} />;
  }
  if (choice !== null || pathname === "/confidentialite") return null;
  return (
    <div
      role="dialog"
      aria-label="Préférences de confidentialité"
      className="fixed bottom-0 left-0 right-0 z-40 max-h-[45vh] overflow-y-auto border-t border-slate-700/80 bg-slate-900/95 px-4 py-3 shadow-lg backdrop-blur-sm"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-300">
          FAB utilise des témoins essentiels à la connexion. Avec votre accord, HubSpot peut aussi mesurer
          vos visites et vos interactions. Votre choix est modifiable à tout moment.{" "}
          <Link href="/confidentialite#cookies" className="text-cyan-400 underline hover:text-cyan-300">
            En savoir plus
          </Link>
        </p>
        <CookieChoices />
      </div>
    </div>
  );
}
