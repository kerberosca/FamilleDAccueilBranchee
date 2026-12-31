"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
require("reflect-metadata");
require("ts-node/register/transpile-only");
const { plainToInstance } = require("class-transformer");
const { validateSync } = require("class-validator");
const { parseContacts } = require("../frontend/lib/communications-csv");
const { ImportDto } = require("../src/modules/communications/communications.dto");
const { run } = require("./preparer-reprise-fab.cjs");

const env = { CYBERIMPACT_API_TOKEN: "simule", FAB_READONLY_DATABASE_URL: "simulation" };
const mockRoot = path.parse(__dirname).root;
const verify = ["--statuts", path.join(mockRoot, "controle-fictif.json")];
const output = [...verify, "--export", path.join(mockRoot, "reprise-fictive.csv")];
const address = id => "fab" + id + "@example.org";
const member = id => ({ email: address(id), firstname: "Exemple", joinedOn: "2020-01-01", consentType: "implied" });
const proof = (id, source = "site", status = "SYNCED", day = 1) => ({
  email: address(id), firstName: 'Lucie, dite "Lulu"', submittedAt: new Date(Date.UTC(2023, 5, day)), source, status
});

// N'utilise ni fournisseur, ni base, ni fichier contenant des coordonnées.
function fixture() {
  const data = {
    groups: { 57: [member(1)], 58: [] }, proofs: [proof(1)], calls: [], files: [],
    statuses: { active: [address(1)], unsubscribed: [], invalid: [], test: [] }
  };
  const mock = {
    async get(url, options) {
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer simule");
      assert.match(url, /^https:\/\/api\.cyberimpact\.com\/groups\/(57|58)\/members\?limit=100(&page=\d+)?$/);
      const request = new URL(url);
      const group = request.pathname.split("/")[2];
      const page = Number(request.searchParams.get("page") ?? 1);
      data.calls.push([group, page]);
      const all = data.groups[group];
      return { ok: true, json: async () => ({
        members: all.slice(100 * (page - 1), 100 * page), page, totalCount: all.length, limit: 100
      }) };
    },
    proofs: async () => data.proofs,
    read: () => JSON.stringify(data.statuses),
    write: (file, csv, options) => data.files.push({ file, csv, options })
  };
  return { data, mock, execute: args => run(args, env, mock) };
}

test("simulation par défaut, aucune adresse dans les totaux et aucune écriture", async () => {
  const { data, execute } = fixture();
  const result = await execute([]);
  assert.equal(result.statutNonVerifie, 1);
  assert.equal(result.admissibles, 0);
  assert.ok(Object.values(result).every(value => Number.isInteger(value)));
  assert.equal((await execute(verify)).admissibles, 1);
  assert.deepEqual(data.files, []);
});

test("rapproche deux provenances, déduplique par adresse et source puis vérifie le vrai lecteur CSV FAB", async () => {
  const { data, execute } = fixture();
  data.groups[57] = [{ ...member(1), email: address(1).toUpperCase() }, member(2)];
  data.groups[58] = [member(1), member(2), member(3)];
  data.proofs = [proof(1), proof(1, "site", "SYNCED", 2), proof(1, "congres", "SYNCED", 3),
    { ...proof(2, "congres"), firstName: "=FORMULE()" }, proof(3, "congres")];
  data.statuses.active.push(address(2), address(3));
  const result = await execute(output);
  assert.equal(result.admissibles, 2);
  assert.equal(result.horsGroupe57, 1);
  assert.equal(result.site, 1);
  assert.equal(result.congres, 2);
  assert.equal(result.lignesCSV, 3);
  assert.equal(data.files.length, 1);
  assert.equal(data.files[0].options.flag, "wx");
  assert.equal(data.files[0].options.mode, 0o600);
  const contacts = parseContacts(data.files[0].csv);
  assert.deepEqual(contacts.map(c => [c.email, c.source, c.status, c.consentAt]), [
    [address(1), "site", "confirmed", "2023-06-02"],
    [address(1), "congres", "confirmed", "2023-06-03"],
    [address(2), "congres", "confirmed", "2023-06-01"]
  ]);
  assert.equal(contacts[0].firstName, proof(1).firstName);
  assert.equal(contacts[2].firstName, "");
  assert.deepEqual(validateSync(plainToInstance(ImportDto, { contacts, confirm: false })), []);
});

test("une exclusion prime sur active, le consentType seul ou une preuve non synchronisée ne suffisent jamais", async () => {
  const { data, execute } = fixture();
  data.groups[57] = Array.from({ length: 11 }, (_, i) => ({ ...member(i), consentType: "express" }));
  data.statuses.active = data.groups[57].map(m => m.email).slice(0, 10);
  data.statuses.unsubscribed = [address(1).toUpperCase()];
  data.statuses.invalid = [address(2)];
  data.statuses.test = [address(3)];
  data.proofs = [proof(0), proof(1), proof(2), proof(3), proof(4, "site", "PENDING"), proof(5, "site", "FAILED"),
    proof(6, "congres"), proof(7, "autre"), { ...proof(8), submittedAt: new Date("2099-12-31") }, proof(10)];
  const result = await execute(output);
  assert.equal(result.typeExpres, 11);
  assert.equal(result.retraits, 1);
  assert.equal(result.invalides, 1);
  assert.equal(result.essais, 1);
  assert.equal(result.sansPreuveConcordante, 6);
  assert.equal(result.statutNonVerifie, 1);
  assert.deepEqual(parseContacts(data.files[0].csv).map(c => c.email), [address(0)]);
});

test("suit les pages des deux groupes et rejette une page incomplète avant tout export", async () => {
  const { data, mock, execute } = fixture();
  data.groups[57] = Array.from({ length: 201 }, (_, i) => member(i));
  data.groups[58] = data.groups[57].slice(0, 101);
  assert.equal((await execute([])).groupe57, 201);
  assert.deepEqual(data.calls, [["57", 1], ["57", 2], ["57", 3], ["58", 1], ["58", 2]]);
  mock.get = async () => ({ ok: true, json: async () => ({ page: 1, totalCount: 4, members: [], limit: 100 }) });
  await assert.rejects(execute(output), /groupe 57/);
  assert.deepEqual(data.files, []);
});

test("refuse l'export sans statuts, avec statuts incomplets, sur chemin relatif ou dans le dépôt", async () => {
  const { data, execute } = fixture();
  await assert.rejects(execute(output.slice(2)), /configuration/);
  await assert.rejects(execute([...verify, "--export", "relatif.csv"]), /export hors dépôt/);
  await assert.rejects(execute([...verify, "--export", path.join(__dirname, "interdit.csv")]), /export hors dépôt/);
  delete data.statuses.test;
  await assert.rejects(execute(output), /statuts vérifiés/);
  assert.deepEqual(data.files, []);
});

const privatePath = path.join(mockRoot, "preuves-fictives.json");
const extractArgs = ["--preuves", privatePath];
const withoutDb = { CYBERIMPACT_API_TOKEN: env.CYBERIMPACT_API_TOKEN };
const extractRow = { id: "c000000000000000000000001", email: address(1), source: "site", status: "SYNCED", submittedAt: "2026-10-20T22:05:30.123Z" };

test("accepte un extrait minimal sans accès à PostgreSQL et applique les mêmes exclusions", async () => {
  const { data, mock } = fixture();
  let reads = 0;
  mock.proofs = async () => { reads++; throw Error(); };
  mock.read = file => "\uFEFF" + JSON.stringify(file === privatePath ? [extractRow] : data.statuses);
  const counts = await run(extractArgs, withoutDb, mock);
  assert.equal(counts.statutNonVerifie, 1);
  assert.equal(counts.admissibles, 0);
  const ready = await run([...extractArgs, ...output], withoutDb, mock);
  assert.equal(ready.admissibles, 1);
  assert.equal(parseContacts(data.files[0].csv)[0].consentAt, "2026-10-20");
  data.statuses.unsubscribed = [address(1)];
  assert.equal((await run([...extractArgs, ...verify], withoutDb, mock)).admissibles, 0);
  assert.equal(reads, 0);
  assert.equal(data.files.length, 1);
});

test("compare l'identifiant Cyberimpact de l'extrait à celui de la fiche active", async () => {
  const { data, mock } = fixture();
  data.groups[57][0].id = 101;
  const args = [...extractArgs, ...verify];
  for (const providerMemberId of ["101", "102"]) {
    mock.read = file => JSON.stringify(file === privatePath ? [{ ...extractRow, providerMemberId }] : data.statuses);
    const counts = await run(args, withoutDb, mock);
    assert.equal(counts.admissibles, providerMemberId === "101" ? 1 : 0);
    assert.equal(counts.identiteAVerifier, providerMemberId === "101" ? 0 : 1);
  }
  assert.deepEqual(data.files, []);
});

test("un extrait ambigu ou incomplet arrête la reprise avant tout appel à Cyberimpact", async () => {
  const { data, mock, execute } = fixture();
  await assert.rejects(execute(extractArgs), /configuration/);
  await assert.rejects(run(["--preuves", path.join(__dirname, "prive.json")], withoutDb, mock), /extrait/);
  for (const changed of [{ ipAddress: "inattendu" }, { providerMemberId: " " }, { providerMemberId: 123 }, { email: null }, { status: "FAILED" },
    { source: "autre" }, { submittedAt: "2026-02-30T12:00:00.000Z" }, { submittedAt: "2026-11-01" }]) {
    mock.read = () => JSON.stringify([{ ...extractRow, ...changed }]);
    await assert.rejects(run(extractArgs, withoutDb, mock), /extrait/);
  }
  assert.deepEqual(data.calls, []);
  assert.deepEqual(data.files, []);
});

test("une référence FAB doit correspondre au courriel, à la source et à une preuve synchronisée, même plus ancienne", async () => {
  const { data, execute } = fixture();
  const ref = n => "c" + String(n).padStart(24, "0");
  const contact = n => ({ ...member(n), note: "Inscription infolettre FAB (site). Preuve de consentement FAB : " + ref(n) + "." });
  data.groups[57] = [contact(1), contact(2), contact(3), contact(4), contact(5), member(6),
    { ...member(7), note: "Preuve de consentement FAB : incomplète" }];
  data.groups[58] = [contact(3)];
  data.statuses.active = data.groups[57].map(m => m.email);
  data.proofs = [
    { ...proof(1), id: ref(1) }, { ...proof(1, "site", "SYNCED", 3), id: ref(11) },
    { ...proof(2), id: ref(4) }, { ...proof(3, "congres"), id: ref(3) },
    { ...proof(4), id: ref(2) }, { ...proof(5, "site", "FAILED"), id: ref(5) },
    { ...proof(5), id: ref(15) }, proof(6), proof(7)
  ];
  const result = await execute(output);
  assert.equal(result.referenceAVerifier, 5);
  assert.equal(result.admissibles, 2);
  assert.deepEqual(parseContacts(data.files[0].csv).map(c => [c.email, c.consentAt]),
    [[address(1), "2023-06-03"], [address(6), "2023-06-01"]]);
});

test("lot fictif de 53 fiches : écarte les deux essais et la fiche sans preuve sans compter deux fois les écarts", async () => {
  const { data, execute } = fixture();
  const group = Array.from({ length: 53 }, (_, i) => ({ ...member(i), id: i + 1 }));
  group[0].email = "interne-fictif@formeducweb.ca";
  group[0].consentType = "express";
  group[1].firstname = "TEST de validation";
  group[1].note = "Inscription infolettre FAB (site). Preuve de consentement FAB : " + "x".repeat(25) + ".";
  group[2].consentType = "express";
  data.groups[57] = group;
  data.groups[58] = group.slice(1, 5);
  data.statuses.active = group.map(row => row.email);
  data.proofs = [
    proof(1), proof(1, "congres"),
    ...group.slice(3).map((row, i) => ({ ...proof(i + 3, i < 2 ? "congres" : "site"), providerMemberId: String(row.id) }))
  ];
  const counts = await execute(output);
  assert.equal(counts.essais, 2);
  assert.equal(counts.sansPreuveConcordante, 1);
  assert.equal(counts.referenceAVerifier, 0);
  assert.equal(counts.admissibles, 50);
  assert.equal(counts.lignesCSV, 50);
  assert.equal(counts.site, 48);
  assert.equal(counts.congres, 2);
  const contacts = parseContacts(data.files[0].csv);
  assert.deepEqual(contacts.map(row => row.email), group.slice(3).map(row => row.email));
});

test("écarte les identifiants fournisseur discordants et les comptes de test même si le fichier les indique actifs", async () => {
  const { data, execute } = fixture();
  data.groups[57] = [{ ...member(1), id: 101 }, { ...member(2), id: 202 },
    { ...member(3), firstname: " Essai interne " }, { ...member(4), email: "essai+fab@example.org" }];
  data.statuses.active = data.groups[57].map(row => row.email);
  data.proofs = [{ ...proof(1), providerMemberId: "101" }, { ...proof(2), providerMemberId: "999" },
    proof(3), { ...proof(4), email: "essai+fab@example.org" }];
  const counts = await execute(output);
  assert.equal(counts.essais, 2);
  assert.equal(counts.identiteAVerifier, 1);
  assert.deepEqual(parseContacts(data.files[0].csv).map(row => row.email), [address(1)]);
});

test("les erreurs n'exposent ni adresse, ni secret, ni réponse brute", async () => {
  const { data, mock, execute } = fixture();
  for (const stage of ["write", "proofs", "get", "read"]) {
    mock[stage] = () => { throw Error("simule " + address(1) + " confidentiel"); };
    await assert.rejects(execute(output), error => !/simule|confidentiel|@example/.test(error.message));
  }
  assert.deepEqual(data.files, []);
});
