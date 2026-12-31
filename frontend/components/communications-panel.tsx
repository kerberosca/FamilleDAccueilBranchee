"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPatch, apiPost } from "../lib/api";
import { exportContacts, ImportRow, parseContacts } from "../lib/communications-csv";
import { Input } from "./ui/input";
import { Button } from "./ui/button";

type Message = { subject: string; title: string; body: string };
type Campaign = Message & {
  id?: string;
  group?: string;
  button?: string;
  link?: string;
  photo?: string;
  status?: string;
  error?: string;
  scheduledAt?: string;
  recipients?: number;
  stats?: Record<string, number>;
};
type Rule = Message & { key: string; delays: number[]; enabled: boolean };
type Subscriber = {
  id: string;
  email: string;
  firstName: string;
  active: boolean;
  groups: string[];
  sources: string[];
  welcomedAt?: string;
};
type Dashboard = {
  campaigns: Campaign[];
  rules: Rule[];
  subscribers: Subscriber[];
  mode: string;
  newsletterEnabled: boolean;
  clientDeliveryPaused: boolean;
  testEmail: string | null;
};
type History = {
  id: string;
  key: string;
  status: string;
  scheduledFor: string;
  sentAt?: string;
  simulated: boolean;
  displayName?: string;
};
type Capacity = { used: number; added: number; limit: number; warning: boolean; exceeds: boolean };
type ImportSummary = {
  added: number;
  retained: number;
  duplicates: number;
  excluded: number;
  capacity: Capacity | null;
};
type Run = (fn: () => Promise<string>, reload?: boolean) => Promise<void>;

const labels: Record<string, string> = {
  DRAFT: "Candidature en cours",
  TRAINING: "Formation des alliés",
  FAMILY: "Profil famille",
  DOCUMENTS: "Pièces manquantes",
  WELCOME: "Bienvenue à l’infolettre"
};
const status: Record<string, string> = {
  DRAFT: "Brouillon",
  SCHEDULED: "Programmé",
  ACCEPTED: "Accepté par Resend",
  PENDING: "En attente",
  PROCESSING: "En cours",
  FAILED: "À vérifier",
  SKIPPED: "Annulé",
  SENT: "Envoyé"
};
const empty = { subject: "", title: "", body: "" };
const field = "w-full rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-slate-100";
const box = "min-w-0 rounded-xl border border-slate-700 bg-slate-900/60 p-4";
const tabs = ["Infolettres", "Abonnés", "Automatisations", "Historique"];
const date = (value?: string) => (value ? new Date(value).toLocaleString("fr-CA") : "—");
const errorText = (error: unknown) => (error instanceof Error ? error.message : "Opération impossible.");
const isPhoto = (url?: string) => url && /^https:\/\//i.test(url);

function MessageFields({ value, change }: { value: Message; change: (v: Message) => void }) {
  return (
    <>
      <label className="block">
        Objet du courriel
        <Input
          required
          maxLength={160}
          value={value.subject}
          onChange={(e) => change({ ...value, subject: e.target.value })}
        />
      </label>
      <label className="block">
        Titre
        <Input
          required
          maxLength={180}
          value={value.title}
          onChange={(e) => change({ ...value, title: e.target.value })}
        />
      </label>
      <label className="block">
        Texte
        <textarea
          className={field}
          rows={6}
          required
          maxLength={12000}
          value={value.body}
          onChange={(e) => change({ ...value, body: e.target.value })}
        />
      </label>
    </>
  );
}

function Preview({ message, rule }: { message: Campaign; rule?: string }) {
  return (
    <div className="min-w-0">
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-widest text-slate-300">Aperçu</h4>
      <div className="overflow-hidden rounded-2xl bg-white text-[#211a3e] [overflow-wrap:anywhere]">
        <div className="flex items-center gap-3 bg-[#080817] px-5 py-4">
          <strong className="text-xl text-white">FAB</strong>
          <span className="text-sm text-cyan-200">Famille d’accueil branchée</span>
        </div>
        <div className="space-y-4 p-6">
          <div className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
            {rule ? labels[rule] : "L’infolettre FAB"}
          </div>
          <h4 className="text-2xl font-bold leading-tight">{message.title || "Votre titre"}</h4>
          <p className="whitespace-pre-wrap leading-6 text-slate-700">
            {message.body || "Votre message apparaîtra ici."}
          </p>
          {isPhoto(message.photo) && (
            <img
              src={message.photo}
              alt="Photo de l’édition"
              referrerPolicy="no-referrer"
              className="max-h-64 w-full rounded-xl object-contain"
            />
          )}
          {rule === "TRAINING" && <p>Progression personnalisée à l’envoi</p>}
          {(message.button || (rule && rule !== "WELCOME")) && (
            <span className="inline-block rounded-xl bg-[#3368bd] px-4 py-3 font-semibold text-white">
              {message.button || "Reprendre ma démarche"}
            </span>
          )}
        </div>
        <div className="bg-[#f4f0fb] p-5 text-xs text-slate-600">
          {!rule || rule === "WELCOME"
            ? "Forméduc · Coordonnées et lien de désabonnement"
            : "FAB · Message lié à votre démarche"}
        </div>
      </div>
    </div>
  );
}

export function CommunicationsPanel({ token }: { token: string }) {
  const [data, setData] = useState<Dashboard>();
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<History[]>([]);
  const [capacity, setCapacity] = useState<Capacity>();
  const load = useCallback(async () => {
    const result = await apiGet<Dashboard>("/communications", { token, cache: "no-store" });
    setData(result);
    if (tab === 3)
      setHistory(
        (await apiGet<{ items: History[] }>("/reminders/admin/history", { token, cache: "no-store" })).items
      );
  }, [token, tab]);
  useEffect(() => {
    void load().catch((e) => setError(errorText(e)));
  }, [load]);
  const run: Run = async (fn, reload = true) => {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const message = await fn();
      if (reload) await load();
      setFeedback(message);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const active = data?.subscribers.filter((s) => s.active).length || 0;
  return (
    <section className="min-w-0 space-y-5 rounded-2xl border border-slate-700 bg-slate-950 p-4 text-sm text-slate-100 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">Communications</h2>
          {data && (
            <p className="mt-1 text-slate-300">
              {active} abonnés actifs · {data.campaigns.length} éditions ·{" "}
              {data.rules.filter((r) => r.enabled).length} règles activées
            </p>
          )}
        </div>
        <Button disabled={busy} variant="secondary" onClick={() => run(async () => "Données actualisées.")}>
          Actualiser
        </Button>
      </div>
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-y border-slate-800 py-3">
          <div>
            <p className="font-semibold text-cyan-200">
              {data.clientDeliveryPaused
                ? "Envois en pause"
                : !data.newsletterEnabled
                  ? "Diffusion désactivée"
                  : data.mode === "log"
                    ? "Simulation uniquement"
                    : data.mode === "allowlist"
                      ? "Essais restreints"
                      : "Envoi réel"}
            </p>
            {data.clientDeliveryPaused && (
              <p role="status" className="my-2 max-w-xl text-amber-200">
                Les infolettres, relances et avis automatiques attendent le feu vert. Seuls les courriels de
                confirmation d’adresse et de récupération de compte peuvent partir.
              </p>
            )}
            <p className={capacity?.warning || active >= 800 ? "text-amber-200" : "text-slate-300"}>
              {capacity
                ? capacity.used + " contacts Resend sur " + capacity.limit + " · " + capacity.added + " à ajouter"
                : "Seuil d’alerte à 800 contacts, désabonnés compris."}
              {capacity?.exceeds && " Capacité insuffisante."}
            </p>
          </div>
          <Button
            disabled={busy}
            variant="secondary"
            onClick={() =>
              run(async () => {
                setCapacity(await apiGet<Capacity>("/communications/capacity", { token }));
                return "Capacité vérifiée.";
              }, false)
            }
          >
            Vérifier la capacité
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {tabs.map((t, i) => (
          <Button
            key={t}
            variant={tab === i ? "primary" : "secondary"}
            aria-pressed={tab === i}
            onClick={() => {
              setTab(i);
              setFeedback("");
              setError("");
            }}
          >
            {t}
          </Button>
        ))}
      </div>
      <p role="status" className={error ? "text-rose-300" : "text-emerald-200"}>
        {error || feedback}
      </p>
      {data ? (
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <div hidden={tab !== 0}>
            <Editions data={data} token={token} run={run} />
          </div>
          <div hidden={tab !== 1}>
            <Subscribers data={data} token={token} run={run} />
          </div>
          <div hidden={tab !== 2}>
            <Rules data={data} token={token} run={run} />
          </div>
          {tab === 3 && (
            <div className={box}>
              <h3 className="text-lg font-semibold">Dernières relances</h3>
              {!history.length && <p>Aucune relance enregistrée.</p>}
              {history.map((h) => (
                <div
                  className="flex flex-wrap justify-between gap-2 border-b border-slate-700 py-3"
                  key={h.key + h.id}
                >
                  <span>
                    {labels[h.key] || h.key} · {h.displayName || "Dossier FAB"}
                  </span>
                  <span>
                    {h.simulated ? "Simulation" : status[h.status] || h.status} ·{" "}
                    {date(h.sentAt || h.scheduledFor)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </fieldset>
      ) : (
        !error && <p>Chargement…</p>
      )}
    </section>
  );
}

type Props = { data: Dashboard; token: string; run: Run };
function Rules({ data, token, run }: Props) {
  const [rule, set] = useState(data.rules[0]);
  const [days, setDays] = useState(rule.delays.join(", "));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        {data.rules.map((r) => (
          <Button
            key={r.key}
            variant={rule.key === r.key ? "primary" : "secondary"}
            onClick={() => {
              set(r);
              setDays(r.delays.join(", "));
            }}
          >
            {labels[r.key]} · {r.enabled ? "Actif" : "En pause"}
          </Button>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <form
          className="min-w-0 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (!/^\s*\d+(\s*,\s*\d+)*\s*$/.test(days))
                throw new Error("Inscrivez les jours séparés par des virgules.");
              const { subject, title, body, enabled } = rule;
              await apiPatch("/communications/rules/" + rule.key, {
                token,
                body: { subject, title, body, enabled, delays: days.split(",").map(Number) }
              });
              return "Automatisation enregistrée.";
            });
          }}
        >
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={rule.enabled}
              onChange={(e) => set({ ...rule, enabled: e.target.checked })}
            />
            Activer cette automatisation
          </label>
          <MessageFields value={rule} change={(v) => set({ ...rule, ...v })} />
          <label className="block">
            Délais en jours
            <Input value={days} required onChange={(e) => setDays(e.target.value)} />
          </label>
          <p className="text-xs text-slate-300">
            {rule.key === "TRAINING"
              ? "Trois jours de rappel en ordre croissant, aux prochaines activations et réactivations uniquement. Les commandes individuelles restent dans Parcours alliés."
              : rule.key === "DRAFT"
                ? "Jusqu’à trois rappels avant 30 jours, à partir de la dernière modification."
                : rule.key === "DOCUMENTS"
                  ? "Jusqu’à trois délais croissants séparés par des virgules."
                  : "Un seul délai. Indiquez 0 pour un envoi dès le prochain traitement."}
          </p>
          <Button>Enregistrer la règle</Button>
        </form>
        <Preview rule={rule.key} message={rule} />
      </div>
    </div>
  );
}

function Editions({ data, token, run }: Props) {
  const [draft, set] = useState<Campaign>(empty);
  const [at, setAt] = useState("");
  const [dirty, setDirty] = useState(false);
  const groups = Array.from(new Set(data.subscribers.flatMap((r) => r.groups)));
  const selected = data.subscribers.filter((s) => s.active && (!draft.group || s.groups.includes(draft.group)));
  const ready =
    !data.clientDeliveryPaused &&
    data.newsletterEnabled &&
    data.mode !== "log" &&
    selected.length > 0 &&
    (data.mode === "live" || selected.every((s) => s.email === data.testEmail));
  function edit(update: Partial<Campaign>) {
    set({ ...draft, ...update });
    setDirty(true);
  }
  function open(c: Campaign) {
    if (dirty && !window.confirm("Abandonner les modifications non enregistrées ?")) return;
    set(c);
    setDirty(false);
    setAt("");
  }
  const base = "/communications/campaigns";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xl font-semibold">{draft.id ? "Modifier l’édition" : "Nouvelle édition"}</h3>
        <Button variant="secondary" onClick={() => open(empty)}>
          Nouvelle édition
        </Button>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <form
          className="min-w-0 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const { subject, title, body, photo, button, link, group } = draft;
              const options = {
                token,
                body: {
                  subject,
                  title,
                  body,
                  photo: photo || undefined,
                  button: button || undefined,
                  link: link || undefined,
                  group: group || undefined
                }
              };
              set(
                draft.id
                  ? await apiPatch<Campaign>(base + "/" + draft.id, options)
                  : await apiPost<Campaign>(base, options)
              );
              setDirty(false);
              return "Brouillon enregistré.";
            });
          }}
        >
          <MessageFields value={draft} change={edit} />
          <label className="block">
            Photo (adresse HTTPS)
            <Input type="url" value={draft.photo || ""} onChange={(e) => edit({ photo: e.target.value })} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              Texte du bouton
              <Input
                value={draft.button || ""}
                required={!!draft.link}
                maxLength={60}
                onChange={(e) => edit({ button: e.target.value })}
              />
            </label>
            <label>
              Lien HTTPS
              <Input
                type="url"
                value={draft.link || ""}
                required={!!draft.button}
                onChange={(e) => edit({ link: e.target.value })}
              />
            </label>
          </div>
          <label className="block">
            Destinataires
            <select className={field} value={draft.group || ""} onChange={(e) => edit({ group: e.target.value })}>
              <option value="">Tous les abonnés actifs</option>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
          </label>
          <Button>Enregistrer le brouillon</Button>
        </form>
        <div className="min-w-0 space-y-4">
          <Preview message={draft} />
          <div className={box}>
            <p className="mb-3 font-semibold">
              {selected.length} {selected.length === 1 ? "destinataire admissible" : "destinataires admissibles"}{" "}
              dans FAB
            </p>
            <Button
              disabled={!draft.id || dirty || !data.testEmail || !data.newsletterEnabled || data.clientDeliveryPaused}
              variant="secondary"
              onClick={() =>
                run(async () => {
                  const test = await apiPost<{ accepted: boolean }>(base + "/" + draft.id + "/test", { token });
                  return test.accepted
                    ? "Essai accepté par le fournisseur. Vérifiez la boîte de réception."
                    : "Envoi simulé, aucun courriel expédié.";
                }, false)
              }
            >
              Envoyer un essai
            </Button>
            <p className="mt-1 text-xs text-slate-300">{data.testEmail || "Boîte d’essai à configurer"}</p>
            <label className="my-4 block">
              Date et heure locales (facultatif)
              <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
            </label>
            {(!draft.id || dirty) && <p className="mb-2 text-xs">Enregistrez les modifications avant l’envoi.</p>}
            <Button
              disabled={!draft.id || dirty || !ready}
              onClick={() => {
                if (
                  !window.confirm(
                    (at ? "Programmer le " + date(at) : "Envoyer dès le prochain traitement") +
                      " « " +
                      draft.subject +
                      " » au groupe " +
                      (draft.group || "de tous les abonnés") +
                      " (" +
                      selected.length +
                      " destinataires actuellement) ?"
                  )
                )
                  return;
                void run(async () => {
                  await apiPost(base + "/" + draft.id + "/schedule", {
                    token,
                    body: { confirmed: true, at: at ? new Date(at).toISOString() : undefined }
                  });
                  open(empty);
                  return "Diffusion programmée. Les désabonnements seront vérifiés avant l’envoi.";
                });
              }}
            >
              {at ? "Programmer la diffusion" : "Confirmer la diffusion"}
            </Button>
          </div>
        </div>
      </div>
      <h3 className="text-lg font-semibold">Éditions et résultats</h3>
      {!data.campaigns.length && <p>Aucune édition enregistrée.</p>}
      {data.campaigns.map((c) => (
        <div className={box} key={c.id}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 break-words">
              <strong>{c.subject}</strong>
              <p className="text-slate-300">
                {status[c.status || ""]} · {c.group || "Tous les abonnés"} · {date(c.scheduledAt)}
              </p>
              {c.error && <p className="text-amber-200">{c.error}</p>}
            </div>
            {c.status === "DRAFT" ? (
              <Button variant="secondary" onClick={() => open(c)}>
                Modifier
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => open({ ...c, id: undefined, status: "DRAFT" })}>
                Dupliquer
              </Button>
            )}
            {["SCHEDULED", "FAILED"].includes(c.status || "") && (
              <Button
                variant="secondary"
                onClick={() =>
                  run(async () => {
                    await apiPost(base + "/" + c.id + "/cancel", { token });
                    return "Édition remise en brouillon.";
                  })
                }
              >
                Revenir au brouillon
              </Button>
            )}
          </div>
          {c.status === "ACCEPTED" && (
            <div className="mt-4 flex flex-wrap gap-4 text-xs text-slate-300">
              <span>Destinataires · {c.recipients}</span>
              {Object.entries({
                "email.delivered": "Livrés",
                "email.bounced": "Rebonds",
                "email.failed": "Échecs",
                "email.opened": "Ouvertures",
                "email.clicked": "Clics",
                "email.unsubscribed": "Retraits"
              }).map(([key, label]) => (
                <span key={key}>
                  {label} · {c.stats?.[key] ?? "—"}
                </span>
              ))}
              <p>— Aucune donnée reçue pour cette mesure.</p>
              <Button
                variant="secondary"
                onClick={() =>
                  run(async () => {
                    const result = await apiPost<{ total: number }>(base + "/" + c.id + "/withdrawals", { token });
                    return result.total + " retraits confirmés pour cette diffusion.";
                  })
                }
              >
                Vérifier les retraits
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Subscribers({ data, token, run }: Props) {
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [summary, setSummary] = useState<ImportSummary>();
  const [page, setPage] = useState(0);
  const matches = data.subscribers.filter((s) =>
    [s.firstName, s.email, ...s.sources, ...s.groups].some((v) => v.toLowerCase().includes(filter.toLowerCase()))
  );
  const size = 20;
  const upload = (confirm: boolean, contacts: ImportRow[]) =>
    run(async () => {
      const report = await apiPost<ImportSummary>("/communications/subscribers/import", {
        token,
        body: { confirm, contacts }
      });
      setSummary(report);
      setRows(confirm ? [] : contacts);
      return confirm
        ? "Import terminé, aucun message de bienvenue déclenché."
        : "Vérifiez les résultats avant de confirmer.";
    }, confirm);
  return (
    <div className="space-y-4">
      <details className={box}>
        <summary className="cursor-pointer font-semibold">Importer les contacts FAB</summary>
        <div className="mt-3 space-y-2 text-slate-300">
          <p>CSV UTF-8, 1 000 lignes maximum. Rapprochez les retraits et les adresses invalides avant l’import.</p>
          <code className="break-all text-cyan-200">email,prenom,source,statut,consentement</code>
          <p>
            Source site ou congres. Statuts confirmed, unsubscribed, invalid, test ou unknown. Une date de
            consentement vérifiée au format AAAA-MM-JJ est requise pour chaque contact confirmé.
          </p>
          <input
            className="max-w-full"
            type="file"
            accept=".csv,text/csv"
            aria-label="Fichier CSV"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              setRows([]);
              setSummary(undefined);
              if (!file) return;
              try {
                const contacts = parseContacts(await file.text());
                await upload(false, contacts);
              } catch (err) {
                await run(async () => {
                  throw err;
                }, false);
              }
            }}
          />
          {summary && (
            <div>
              <p>
                {summary.added} ajouts · {summary.retained} déjà inscrits · {summary.excluded} exclusions ·{" "}
                {summary.duplicates} doublons
              </p>
              {!summary.capacity && (
                <p className="text-amber-200">
                  Capacité Resend non vérifiée. L’import enregistre les données dans FAB uniquement.
                </p>
              )}
              {summary.capacity?.warning && (
                <p className="text-amber-200">
                  Après synchronisation, {summary.capacity.used + summary.capacity.added} contacts sur{" "}
                  {summary.capacity.limit}.
                </p>
              )}
              {!!rows.length && <Button onClick={() => upload(true, rows)}>Confirmer l’import dans FAB</Button>}
            </div>
          )}
        </div>
      </details>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1">
          Rechercher un nom, un courriel ou un groupe
          <Input
            value={filter}
            onChange={(e) => {
              setPage(0);
              setFilter(e.target.value);
            }}
          />
        </label>
        <Button variant="secondary" disabled={!matches.length} onClick={() => exportContacts(matches)}>
          Exporter en CSV ({matches.length})
        </Button>
      </div>
      {!matches.length && <p>Aucun abonné trouvé.</p>}
      {matches.slice(page * size, (page + 1) * size).map((s) => (
        <div
          key={s.id}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 py-3"
        >
          <div className="min-w-0 break-words">
            <p className="font-semibold">
              {s.firstName} · {s.email}
            </p>
            <p className="text-slate-300">
              {s.active ? "Actif" : "Retiré"} · {s.sources.join(", ")} {s.welcomedAt && "· Bienvenue envoyée"}
            </p>
          </div>
          <form
            className="flex min-w-0 flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get("groups") || "");
              void run(async () => {
                await apiPatch("/communications/subscribers/" + s.id + "/groups", {
                  token,
                  body: {
                    groups: value
                      .split(",")
                      .map((g) => g.trim())
                      .filter(Boolean)
                  }
                });
                return "Groupes enregistrés.";
              });
            }}
          >
            <Input
              className="max-w-56"
              name="groups"
              aria-label={"Groupes de " + s.email}
              placeholder="Groupes, séparés par virgule"
              defaultValue={s.groups.join(", ")}
            />
            <Button variant="secondary">Enregistrer</Button>
            {s.active && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  if (window.confirm("Désabonner " + s.email + " de l’infolettre ?"))
                    void run(async () => {
                      await apiPost("/communications/subscribers/" + s.id + "/unsubscribe", { token });
                      return "Retrait enregistré.";
                    });
                }}
              >
                Désabonner
              </Button>
            )}
          </form>
        </div>
      ))}
      {matches.length > size && (
        <div className="flex items-center justify-between">
          <Button disabled={!page} onClick={() => setPage(page - 1)}>
            Précédent
          </Button>
          <span>
            {page + 1} / {Math.ceil(matches.length / size)}
          </span>
          <Button disabled={(page + 1) * size >= matches.length} onClick={() => setPage(page + 1)}>
            Suivant
          </Button>
        </div>
      )}
    </div>
  );
}
