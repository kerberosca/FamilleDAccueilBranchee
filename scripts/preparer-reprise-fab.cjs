// Rapprochement historique ponctuel en lecture seule. Voir docs/REPRISE_FAB.md.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { isEmail } = require("class-validator");

const normalize = value => typeof value === "string" ? value.trim().toLowerCase() : "";
const usable = email => email.length <= 254 && !/^[=+@-]|[\r\n]/.test(email) && isEmail(email);
const sources = ["site", "congres"];
const statuses = ["active", "test", "invalid", "unsubscribed"];

// Reprise des deux groupes historiques uniquement. Aucun changement du statut chez le fournisseur.
function isInternalOrTest(email, firstName) {
  return /@(formeducweb|familledaccueilbranchee)\.ca$/i.test(email) ||
    /^(test|essai|fabtest)([+._0-9-]|@)/i.test(email) ||
    /^(test|essai)\b/i.test(String(firstName ?? "").trim());
}

function fabReference(note) {
  const text = String(note ?? "").trim();
  if (!text.includes("Preuve de consentement FAB")) return null;
  const found = /^Inscription infolettre FAB \((site|congres)\)\. Preuve de consentement FAB : ([a-zA-Z0-9_-]{20,40})\.$/.exec(text);
  return found ? { source: found[1], id: found[2] } : { malformed: true };
}

async function members(group, token, get) {
  if (![57, 58].includes(group)) throw Error();
  const contacts = new Map();
  let total, page;
  do {
    const suffix = page === undefined ? "" : "&page=" + page;
    const response = await get("https://api.cyberimpact.com/groups/" + group + "/members?limit=100" + suffix, {
      method: "GET", headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      signal: AbortSignal.timeout(15000), redirect: "error"
    });
    if (!response.ok) throw Error();
    const data = await response.json();
    const count = Number(data.totalCount), current = Number(data.page);
    // Refuser un export partiel si les pages changent pendant la lecture.
    if (!Number.isSafeInteger(count) || count < 0 || data.totalCount == null || Number(data.limit) !== 100 ||
        !Number.isSafeInteger(current) || data.page == null || (page === undefined ? ![0, 1].includes(current) : current !== page) ||
        (total !== undefined && count !== total) || !Array.isArray(data.members) ||
        data.members.length !== Math.min(100, count - contacts.size)) throw Error();
    total = count;
    for (const row of data.members) {
      const email = normalize(row.email);
      if (!email || contacts.has(email)) throw Error();
      contacts.set(email, { id: row.id, firstName: row.firstname, consentType: row.consentType, reference: fabReference(row.note) });
    }
    page = current + 1;
  } while (contacts.size < total);
  return contacts;
}

async function readProofs(url) {
  const { PrismaClient } = require("@prisma/client");
  const db = new PrismaClient({ datasourceUrl: url, log: [] });
  try {
    return await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return tx.$queryRaw`
        SELECT id, email, "firstName", source, status, "submittedAt", "providerMemberId"
        FROM "NewsletterConsent"
        WHERE status = 'SYNCED' AND source IN ('site', 'congres')
          AND length(trim("consentText")) > 0 AND length(trim("consentVersion")) > 0
      `;
    });
  } finally {
    await db.$disconnect();
  }
}

// Extrait minimal produit par la requête en lecture seule de docs/REPRISE_FAB.md.
function readExtract(input) {
  if (!Array.isArray(input)) throw Error();
  return input.map(row => {
    const columns = Object.keys(row).sort().join(",");
    if ((columns !== "email,id,source,status,submittedAt" && columns !== "email,id,providerMemberId,source,status,submittedAt") ||
        (row.providerMemberId != null && (typeof row.providerMemberId !== "string" || !row.providerMemberId.trim())) ||
        typeof row.id !== "string" || !/^[a-zA-Z0-9_-]{20,40}$/.test(row.id) ||
        !normalize(row.email) || !sources.includes(row.source) || row.status !== "SYNCED" ||
        typeof row.submittedAt !== "string") throw Error();
    const submittedAt = new Date(row.submittedAt);
    if (submittedAt.toISOString() !== row.submittedAt) throw Error();
    return { ...row, submittedAt };
  });
}

function verifiedStatuses(input) {
  const result = new Map();
  if (input === undefined) return result;
  if (Object.keys(input).some(key => !statuses.includes(key))) throw Error();
  // Une exclusion prime toujours sur l'état actif, même dans un autre groupe.
  for (const key of statuses) {
    if (!Array.isArray(input[key])) throw Error();
    for (const value of input[key]) {
      const email = normalize(value);
      if (!email) throw Error();
      result.set(email, key);
    }
  }
  return result;
}

function reconcile(launch, congress, proofs, verified) {
  const totals = {
    groupe57: launch.size, groupe58: congress.size, horsGroupe57: 0, typeImplicite: 0, typeExpres: 0,
    sansPreuveConcordante: 0, referenceAVerifier: 0, identiteAVerifier: 0, statutNonVerifie: 0, retraits: 0, invalides: 0, essais: 0,
    admissibles: 0, site: 0, congres: 0, lignesCSV: 0
  };
  for (const email of congress.keys()) if (!launch.has(email)) totals.horsGroupe57++;
  const byEmail = new Map();
  const referencesConfirmees = new Set();
  const identitesDiscordantes = new Set();
  const now = Date.now();
  for (const proof of proofs) {
    const email = normalize(proof.email);
    if (!launch.has(email) || proof.status !== "SYNCED" || !sources.includes(proof.source) ||
        (proof.source === "congres" && !congress.has(email)) ||
        !(proof.submittedAt instanceof Date) || !(proof.submittedAt.getTime() <= now)) continue;
    // La note initiale peut viser une preuve valide antérieure à la dernière inscription.
    const { reference: ref, id } = launch.get(email);
    if (proof.providerMemberId != null && (id == null || String(id) !== String(proof.providerMemberId))) {
      identitesDiscordantes.add(email);
    }
    if (ref && !ref.malformed && ref.id === proof.id && ref.source === proof.source) referencesConfirmees.add(email);
    const matching = byEmail.get(email) ?? new Map();
    const previous = matching.get(proof.source);
    if (!previous || proof.submittedAt > previous.submittedAt) matching.set(proof.source, proof);
    byEmail.set(email, matching);
  }

  const rows = [];
  for (const [email, member] of launch) {
    if (member.consentType === "implied") totals.typeImplicite++;
    if (member.consentType === "express") totals.typeExpres++;
    const status = verified.get(email);
    if (status === "unsubscribed") { totals.retraits++; continue; }
    if (status === "invalid" || !usable(email)) { totals.invalides++; continue; }
    if (status === "test" || isInternalOrTest(email, member.firstName)) { totals.essais++; continue; }
    const matching = byEmail.get(email);
    if (!matching) { totals.sansPreuveConcordante++; continue; }
    if (identitesDiscordantes.has(email)) { totals.identiteAVerifier++; continue; }
    if (member.reference && !referencesConfirmees.has(email)) { totals.referenceAVerifier++; continue; }
    if (status !== "active") { totals.statutNonVerifie++; continue; }
    totals.admissibles++;
    // Conserver les provenances réellement prouvées. Le groupe 57 seul ne prouve pas « site ».
    for (const proof of [...matching.values()].sort((a, b) => a.submittedAt - b.submittedAt)) {
      const name = String(proof.firstName || member.firstName || "").replace(/[\r\n\t]+/g, " ").trim();
      const firstName = /^[=+@-]/.test(name) || name.length > 80 ? "" : name;
      rows.push([email, firstName, proof.source, "confirmed", proof.submittedAt.toISOString().slice(0, 10)]);
      totals[proof.source]++;
    }
  }
  totals.lignesCSV = rows.length;
  return { totals, rows };
}

function outsideRepository(file, extension) {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== extension) throw Error();
  let dir = fs.realpathSync(path.dirname(file));
  const destination = path.join(dir, path.basename(file));
  for (;;) {
    if (dir === path.resolve(__dirname, "..") || fs.existsSync(path.join(dir, ".git"))) throw Error();
    if (dir === path.dirname(dir)) return destination;
    dir = path.dirname(dir);
  }
}

function exportCsv(file, rows, write) {
  if (!rows.length || rows.length > 1000) throw Error();
  const destination = outsideRepository(file, ".csv");
  const quote = value => '"' + value.replace(/"/g, '""') + '"';
  const lines = ["email,prenom,source,statut,consentement", ...rows.map(row => row.map(quote).join(","))];
  write(destination, "\uFEFF" + lines.join("\r\n") + "\r\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
}

async function run(args, env, { get = fetch, proofs = readProofs, write = fs.writeFileSync, read = fs.readFileSync } = {}) {
  let stage = "arguments ou configuration";
  try {
    const { values } = parseArgs({ args, options: {
      statuts: { type: "string" }, export: { type: "string" }, preuves: { type: "string" }
    } });
    const token = env.CYBERIMPACT_API_TOKEN, url = env.FAB_READONLY_DATABASE_URL;
    if (!token || (values.preuves === undefined ? !url : !values.preuves || url) ||
        (values.export !== undefined && (!values.export || !values.statuts))) throw Error();
    const json = file => JSON.parse(read(outsideRepository(file, ".json"), "utf8").replace(/^\uFEFF/, ""));
    stage = "lecture de l’extrait des preuves FAB hors dépôt";
    const extract = values.preuves === undefined ? null : readExtract(json(values.preuves));
    stage = "lecture des statuts vérifiés hors dépôt";
    const verified = verifiedStatuses(values.statuts === undefined ? undefined : json(values.statuts));
    stage = "lecture ou pagination du groupe 57";
    const launch = await members(57, token, get);
    stage = "lecture ou pagination du groupe 58";
    const congress = await members(58, token, get);
    stage = "lecture des preuves FAB";
    const result = reconcile(launch, congress, extract ?? await proofs(url), verified);
    if (values.export) {
      stage = "export hors dépôt dans un fichier neuf de 1 à 1 000 lignes";
      exportCsv(values.export, result.rows, write);
    }
    return result.totals;
  } catch {
    throw new Error("Reprise interrompue pendant la phase « " + stage + " ».");
  }
}

if (require.main === module) {
  run(process.argv.slice(2), process.env)
    .then(totals => console.log(JSON.stringify(totals)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { run };
