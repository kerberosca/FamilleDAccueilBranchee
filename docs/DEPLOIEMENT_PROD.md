# Déploiement production VPS

Procédure unique pour mettre `familledaccueilbranchee.ca` à jour sans écraser la configuration de production.

## Règles

- Utiliser uniquement `docker-compose.prod.yml` en production.
- Ne pas utiliser `docker compose up` sans `-f docker-compose.prod.yml` sur le VPS.
- Garder `.env` local au VPS. Il ne doit pas être versionné.
- Si un fichier suivi par Git est modifié localement sur le VPS, le stasher avant le pull.
- Utiliser le compte `linuxuser` et l'accès Plink/Pageant documenté par GestionVPS; ne pas ouvrir une session directe comme `root`.
- Déclencher et valider une sauvegarde GestionVPS avant toute construction ou migration.

## Exposition réseau et Caddy

Les ports applicatifs ne doivent jamais être publiés sur l'interface publique du VPS. Le fichier
`docker-compose.prod.yml` les rend accessibles uniquement depuis la boucle locale :

- API : `127.0.0.1:3000` vers le port `3000` du conteneur;
- frontend : `127.0.0.1:3002` vers le port `3002` du conteneur.

Dans `/etc/caddy/Caddyfile`, conserver les matchers et les routes existants, mais utiliser ces
upstreams explicites :

- routes API : `127.0.0.1:3000`;
- frontend : `127.0.0.1:3002`.

Ne pas remplacer `127.0.0.1` par l'adresse publique, `0.0.0.0` ou un mapping Docker sans adresse.
Après toute modification de Caddy, valider puis recharger sa configuration :

```bash
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

## Variables `.env` minimales

```bash
NODE_ENV=production
NEXT_PUBLIC_API_URL=https://familledaccueilbranchee.ca/api/v1
CORS_ORIGINS=https://familledaccueilbranchee.ca,https://www.familledaccueilbranchee.ca
APP_FRONTEND_URL=https://familledaccueilbranchee.ca
DEV_BYPASS_AUTH=false
NEXT_PUBLIC_DEV_BYPASS_AUTH=false
EMAIL_DELIVERY_MODE=live
CLIENT_EMAILS_GO_LIVE_AT=
ALLY_TRAINING_ENABLED=true
ALLY_TRAINING_EMAILS_ENABLED=false
ALLY_TRAINING_EMAILS_START_AT=
NEWSLETTER_ENABLED=false
RESEND_MARKETING_API_KEY=
RESEND_WEBHOOK_SECRET=
NEWSLETTER_TEST_EMAIL=
NEWSLETTER_SENDER_ADDRESS=
NEWSLETTER_FORM_SECRET=
NEWSLETTER_TRUST_PROXY=true
```

`ALLY_TRAINING_EMAILS_ENABLED=false` laisse la formation accessible, mais bloque uniquement ses courriels. Une date ISO valide dans `ALLY_TRAINING_EMAILS_START_AT` est également obligatoire avant toute activation.

Suivre [la procédure Communications](COMMUNICATIONS.md) et le [rapprochement historique](REPRISE_FAB.md) avant toute activation. Les migrations `20261230000000_fab_communications` et `20261230000100_newsletter_consent_status` conservent le journal et permettent les deux nouveaux statuts. Laisser `NEWSLETTER_ENABLED=false` tant que les preuves, les exclusions, le domaine, le webhook et la capacité de Resend ne sont pas vérifiés. Activer `NEWSLETTER_TRUST_PROXY` uniquement derrière Caddy avec les ports applicatifs sur la boucle locale.

## Deux autorisations distinctes pour le site et les envois

1. **Avant la mise en ligne du site**, obtenir l’accord pour la publication. Laisser `CLIENT_EMAILS_GO_LIVE_AT=` vide dans le fichier du VPS et vérifier qu’aucune variable du shell ne la remplace. Garder les paiements réels et les campagnes fermés. Vérifier les envois déjà programmés chez les fournisseurs externes. La pause FAB ne les révoque pas.
2. **Après le déploiement**, vérifier que **Administration → Communications** affiche **Envois en pause** et que les boutons de diffusion et d’essai sont désactivés. Contrôler les liens de vérification et de récupération uniquement sur une boîte d’essai autorisée. Ces demandes restent disponibles. Les avis automatiques, infolettres, relances et transmissions vers n8n restent suspendus. Le traitement des événements signés entrants et des désabonnements continue suivant la configuration de chaque module.
3. **Au feu vert distinct pour les envois**, examiner les prochaines échéances, les exclusions, le mode de livraison, les règles actives et les services externes. Reporter l’heure UTC effective de l’accord, au format `AAAA-MM-JJTHH:mm:ssZ`, dans `CLIENT_EMAILS_GO_LIVE_AT` sur le VPS. Recréer uniquement l’API avec la configuration approuvée. Un simple redémarrage conserve les anciennes variables. Vérifier les contrôles de santé, l’état du module et les premières demandes. Les réglages propres à chaque service restent en vigueur. Une date vide, invalide ou future au démarrage laisse les envois en pause.
4. **Pour suspendre à nouveau**, vider la variable, recréer l’API et vérifier l’état affiché. À la reprise, utiliser l’heure du nouvel accord pour écarter les échéances passées. Les éditions échues sans envoi reviennent en brouillon lors du traitement. Examiner séparément les envois déjà en cours ou au résultat inconnu.

## Déploiement

Pour le parcours famille et Home Nanny, consulter `docs/FAMILLES-HOME-NANNY.md`. Garder
`HOME_NANNY_ENABLED=false` tant que les coordonnées officielles ne sont pas confirmées.
La livraison de ces écrans ne doit pas ouvrir Stripe : conserver la facturation fermée
jusqu'à la configuration et à la validation prévues dans `docs/STRIPE_SANDBOX.md`.

```bash
cd ~/fab

git status
git fetch origin main
git pull --ff-only origin main

bash scripts/backup-db.sh
bash scripts/deploy-vps.sh
docker compose -f docker-compose.prod.yml ps
```

Pour une mise à jour des seules applications sur une base déjà saine, utiliser `bash scripts/deploy-vps.sh --applications-only <SHA-validé>` à la place de la commande de déploiement ordinaire. Indiquer les 40 caractères du commit validé. Le script vérifie la révision et la sauvegarde, construit les services successivement et conserve le conteneur de base de données.

Le script refuse de construire ou migrer sans attestation récente, signée et vérifiée hors site. Il construit les images, exécute `prisma migrate deploy` dans un conteneur ponctuel, puis démarre la nouvelle API.

## Vérifications

```bash
curl -i http://localhost:3000/api/v1/health
curl -i https://familledaccueilbranchee.ca/api/v1/health

curl -i -X OPTIONS https://familledaccueilbranchee.ca/api/v1/auth/login \
  -H "Origin: https://familledaccueilbranchee.ca" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: content-type"
```

Le header CORS doit inclure :

```text
access-control-allow-origin: https://familledaccueilbranchee.ca
```

## Diagnostic si le menu Dev apparaît

Vérifier que le frontend a été buildé en production :

```bash
docker compose -f docker-compose.prod.yml exec frontend printenv NODE_ENV
docker compose -f docker-compose.prod.yml exec frontend printenv NEXT_PUBLIC_DEV_BYPASS_AUTH
```

Si `NEXT_PUBLIC_DEV_BYPASS_AUTH=true`, corriger `.env`, puis reconstruire le frontend sans cache :

```bash
docker compose -f docker-compose.prod.yml build --no-cache frontend
docker compose -f docker-compose.prod.yml up -d frontend
```

## Diagnostic login ou recherche en erreur 500

```bash
docker compose -f docker-compose.prod.yml logs --tail=120 api
docker compose -f docker-compose.prod.yml logs --tail=120 frontend
```

Après un déploiement de la formation avec les relances en pause, vérifier également que les journaux de formation restent `PENDING`, avec `providerMessageId` vide. Le tableau de bord d'administration doit afficher « Relances par courriel : en pause ».

Pour tester le login sans navigateur :

```bash
curl -i -X POST https://familledaccueilbranchee.ca/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -H "Origin: https://familledaccueilbranchee.ca" \
  --data '{"email":"info@formeducweb.ca","password":"MOT_DE_PASSE"}'
```

## Image système de l’API

L’API utilise Node 22.24.0 sur Debian 12 (`node:22.24.0-bookworm-slim`) dans les étapes de construction et d’exécution. Le build Linux a constaté un téléchargement OpenSSL en erreur 404 avec l’ancienne base Debian 11. Prisma est généré dans l’image cible pour utiliser le moteur OpenSSL approprié. Les versions de Node et de Next.js suivent la maintenance du serveur du 20 décembre 2026.
