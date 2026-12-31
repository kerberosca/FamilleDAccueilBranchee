# Préparer la reprise des abonnés historiques de FAB

Le script [preparer-reprise-fab.cjs](../scripts/preparer-reprise-fab.cjs) rapproche les deux groupes historiques FAB du journal des inscriptions. Il lit les groupes 57 et 58 par requêtes GET de 100 membres et consulte uniquement les preuves `SYNCED` de `NewsletterConsent`. Il ne met à jour ni la base ni Cyberimpact. Il n’appelle pas Resend et ne déclenche aucun courriel.

## 1. Vérifier les totaux

Depuis la racine du projet, utiliser les dépendances et le client Prisma généré de FAB. Fournir par l’environnement du processus `CYBERIMPACT_API_TOKEN` et `FAB_READONLY_DATABASE_URL`, cette dernière avec un compte PostgreSQL limité à la lecture du journal FAB. Garder les secrets hors du dépôt et des arguments de commande.

```sh
node scripts/preparer-reprise-fab.cjs
```

Cette simulation consulte les sources configurées. Elle affiche uniquement des compteurs et ne crée aucun fichier. Sans contrôle des statuts, aucun contact ne sera admissible. Pour tester entièrement hors ligne avec des données fictives, utiliser `node --test scripts/preparer-reprise-fab.test.cjs`.

- `groupe57` représente la liste de lancement. Le groupe 58 du congrès en est un sous-ensemble. Ne pas additionner ces deux totaux. Examiner tout écart `horsGroupe57` avant la reprise. Les adresses présentes uniquement dans le groupe 58 sont écartées.
- `typeImplicite` et `typeExpres` décrivent le classement Cyberimpact du groupe 57. Ni ce classement, ni la date d’entrée `joinedOn`, ni l’adhésion à un groupe ne prouvent le consentement à FAB.
- `sansPreuveConcordante` compte les membres sans preuve synchronisée pour leur provenance. Une preuve `site` exige le groupe 57. Une preuve `congres` exige les deux groupes. Les preuves futures, `PENDING` et `FAILED` ne sont pas retenues. L’adresse d’un autre groupe Forméduc ne peut pas être ajoutée par ce script.
- `referenceAVerifier` regroupe les adresses possédant une preuve mais dont la référence FAB dans la note Cyberimpact est incomplète ou ne correspond à aucune inscription synchronisée de la même adresse et de la même provenance. La reprise les écarte jusqu’à examen. Une référence initiale valide peut précéder une réinscription. L’absence de note est normale pour de nombreux contacts déjà connus lors de leur inscription.
- `identiteAVerifier` compte les fiches écartées lorsque l’identifiant Cyberimpact d’une preuve ne correspond pas à celui du groupe de lancement. Contrôler séparément les preuves dépourvues d’identifiant.
- `essais` inclut les fiches classées `test`, les deux domaines internes de FAB et Forméduc, les adresses portant un préfixe d’essai et les prénoms commençant par le mot « test » ou « essai ». Ce filtrage est limité à la reprise historique.
- `statutNonVerifie` compte les adresses avec preuve concordante qui attendent la confirmation du statut actif. Les retraits, adresses invalides et essais identifiés sont décomptés séparément et en priorité.

En cas de page manquante, de doublon dans un même groupe ou de total instable pendant la lecture, le traitement s’arrête. Vérifier la source et reprendre la simulation.

### Utiliser un extrait du journal sans connexion du lab au serveur

Si le lab ne dispose pas d’un accès PostgreSQL en lecture seule, une personne autorisée peut fournir le résultat JSON de cette requête. Les horodatages du journal FAB sont enregistrés en UTC. Conserver uniquement la valeur JSON dans un fichier UTF-8 privé hors du dépôt. Elle contient des adresses personnelles et des identifiants internes de preuve. Ne pas la joindre à une discussion ou à une demande de modification.

```sql
BEGIN READ ONLY;
SELECT coalesce(json_agg(p), '[]'::json)
FROM (
  SELECT id, email, "providerMemberId", source, status,
         to_char("submittedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "submittedAt"
  FROM "NewsletterConsent"
  WHERE status = 'SYNCED' AND source IN ('site', 'congres')
    AND length(trim("consentText")) > 0 AND length(trim("consentVersion")) > 0
) p;
ROLLBACK;
```

Utiliser `CYBERIMPACT_API_TOKEN` pour la lecture des groupes et laisser `FAB_READONLY_DATABASE_URL` absent du processus. Le script refuse les deux sources de preuves simultanées, les colonnes supplémentaires, les statuts autres que `SYNCED` et les dates sans précision à la milliseconde en UTC. Le prénom provient du groupe de lancement. Les anciens extraits sans `providerMemberId` restent lisibles pour la simulation. Pour le transfert, utiliser un extrait actualisé avec cette colonne afin de vérifier les identifiants.

```sh
node scripts/preparer-reprise-fab.cjs --preuves /dossier-prive/fab/preuves.json
```

Dans les commandes suivantes, conserver l’option `--preuves` si la vérification utilise cet extrait. Obtenir un extrait à jour avant la reprise finale.

## 2. Rapprocher les statuts vérifiés

Obtenir un relevé à jour des abonnements actifs, désabonnements et adresses invalides, puis identifier les comptes d’essai. Utiliser uniquement les adresses FAB. Ne jamais constituer la liste active en recopiant les groupes ou le journal de consentement. Laisser une adresse incertaine hors de la liste active.

Conserver les quatre listes dans un fichier JSON UTF-8, dans un dossier privé hors de tout dépôt Git. Exemple fictif pour le format attendu.

```json
{
  "active": ["membre@example.org"],
  "unsubscribed": ["retrait@example.org"],
  "invalid": [],
  "test": ["essai@example.org"]
}
```

Les quatre clés sont obligatoires. Une adresse de test, invalide ou retirée est toujours exclue, même si elle figure dans `active`. La comparaison ignore la casse et les espaces périphériques.

```sh
node scripts/preparer-reprise-fab.cjs --statuts /dossier-prive/fab/statuts.json
```

Contrôler `admissibles` pour le nombre de personnes distinctes et `lignesCSV` pour le nombre de provenances à importer. Le total des lignes correspond à `site` plus `congres`. Une même personne peut avoir deux preuves de provenances différentes.

## 3. Exporter sur demande

Utiliser des chemins absolus adaptés à la machine. Le répertoire de sortie doit déjà exister et être réservé à l’équipe autorisée. Le script refuse d’écraser un fichier ou d’écrire dans un dépôt Git.

```sh
node scripts/preparer-reprise-fab.cjs --statuts /dossier-prive/fab/statuts.json --export /dossier-prive/fab/reprise.csv
```

Le CSV UTF-8 porte l’en-tête `email,prenom,source,statut,consentement`. Chaque ligne `confirmed` correspond à une adresse active contrôlée et à la plus récente preuve FAB admissible de cette provenance. La date est celle du dépôt de la preuve en UTC. Le statut ne garantit pas une confirmation par double opt-in. Les exclusions restent hors du fichier. L’export est refusé si le résultat est vide ou dépasse les 1 000 lignes acceptées par l’importateur. Au-delà, répartir les adresses actives vérifiées en lots distincts et conserver toutes les listes d’exclusion dans chaque lot.

L’import reste une opération séparée. Dans **Communications → Abonnés → Importer les contacts FAB**, vérifier l’aperçu, les doublons de provenance et les retraits récents avant toute confirmation. Le CSV ne traite pas les retraits de personnes déjà inscrites dans la nouvelle liste. Les reporter séparément avant la diffusion. Conserver le journal de consentement d’origine et retirer les fichiers de travail selon les règles de conservation de l’équipe.
