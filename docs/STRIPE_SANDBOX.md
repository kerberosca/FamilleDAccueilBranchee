# Validation Stripe des abonnements famille

La facturation FAB est fermée par défaut. Aucun paiement ne peut être ouvert avec
`STRIPE_BILLING_MODE=DISABLED` ou `STRIPE_CHECKOUT_ENABLED=false`.

## Préparer la sandbox locale

Créer dans Stripe un prix récurrent mensuel en dollars canadiens, sans période
d'essai, puis configurer localement les variables suivantes. Les valeurs secrètes
restent dans `.env` et ne doivent jamais être ajoutées à Git.

```env
STRIPE_BILLING_MODE=TEST
STRIPE_CHECKOUT_ENABLED=true
STRIPE_TAX_MODE=AUTOMATIC
STRIPE_SECRET_KEY=sk_test_...
STRIPE_FAMILY_SUBSCRIPTION_PRICE_ID=price_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

Si Stripe Tax n'est pas configuré dans la sandbox, utiliser temporairement
`STRIPE_TAX_MODE=DISABLED`. En production, `UNCONFIRMED` bloque toujours le
Checkout réel.

Avec `STRIPE_TAX_MODE=AUTOMATIC`, FAB demande une adresse de facturation dans
Checkout et l'enregistre sur son client Stripe avec `customer_update.address=auto`.
Stripe utilise cette adresse pour déterminer le lieu d'imposition. Cette option
est nécessaire dès le premier Checkout lorsque le client Stripe n'a pas encore
d'adresse; les modes sans calcul automatique gardent leur comportement existant.

Le démarrage de l'API vérifie que la clé et le prix appartiennent au mode test,
et que le prix est actif, mensuel et en CAD. Une incohérence empêche le démarrage.

## Code promotionnel réservé à FAB

Configurer facultativement les deux variables serveur suivantes, ensemble :

```env
STRIPE_FAMILY_PROMOTION_CODE=CODE_REMIS_AUX_FAMILLES
STRIPE_FAMILY_PROMOTION_CODE_ID=promo_IDENTIFIANT_DU_MEME_MODE
```

La famille doit connaître et saisir le code dans FAB. Le code configuré et son
identifiant ne sont pas exposés par l'offre publique ni ajoutés au JavaScript du
navigateur. Le serveur vérifie le texte saisi, sans tenir compte de la casse ni
des espaces autour, puis applique uniquement cet identifiant promotionnel au
Checkout. Un code incorrect est refusé avant la création d'une séance Stripe.
Les autres promotions du compte Stripe partagé ne sont pas proposées.

Créer le rabais dans Stripe pour le seul produit famille FAB, en CAD et avec
une durée permanente si le rabais est dû chaque mois. Utiliser le code et
l'identifiant du mode test pour les essais, puis leurs équivalents du mode réel
lors de la préparation LIVE. Les deux valeurs vides désactivent la saisie du code.
Cette intégration utilise les permissions Checkout existantes; elle ne crée ni
ne modifie les coupons du compte.

Deux ouvertures du même Checkout réutilisent la séance en cours. Si le choix du
code change, l'ancienne séance doit être expirée chez Stripe avant d'en créer une
autre. Un paiement déjà terminé ou une réponse réseau ambiguë doit bloquer le
remplacement pour éviter deux paiements concurrents.

Le tarif commercial confirmé le 11 décembre 2026 est de 59,99 CAD par mois,
**plus taxes**, ou 49,99 CAD par mois **plus taxes** avec le rabais de 10 CAD.
Configurer un prix exclusif de taxes. Les essais sans Stripe Tax peuvent rester
en `STRIPE_TAX_MODE=DISABLED`; cela ne valide pas la collecte fiscale du mode réel.
Garder `STRIPE_TAX_MODE=UNCONFIRMED` et les paiements réels fermés tant que la
configuration fiscale Stripe n'est pas vérifiée.

## Acheminer les webhooks locaux

En mode test uniquement, utiliser une clé de test autorisée pour Stripe CLI. Si Stripe indique que `stripecli_session_write` manque, le droit concerné se trouve sous **Debugging Tools**. Toute élévation temporaire requiert un accord. Retirer cette permission à la fin de l’essai et vérifier les droits d’origine. Isoler également les destinations qui pointent vers le site public pendant le test.

```bash
stripe listen --forward-to http://localhost:3000/api/v1/billing/stripe/webhook
```

Fournir au processus local le secret de signature affiché par la CLI. Conserver
le corps HTTP brut. Vérifier les événements traités et les changements de droits
sans resynchronisation manuelle. Arrêter le relais puis rétablir les destinations
de test temporairement suspendues. Chaque destination HTTPS a son propre secret.
Le secret de l’écoute locale reste réservé au lab.

## Autoriser un seul compte

1. Créer ou choisir une famille réservée aux essais.
2. Dans l'administration FAB, afficher les familles puis choisir « Marquer comme
   test interne ».
3. Confirmer que les autres familles restent opérationnelles et non marquées.
4. Ouvrir « Mon profil » avec la famille test et lancer Stripe Checkout.

En mode `TEST`, seule une famille marquée « Test interne » peut payer. En mode
`LIVE`, ces mêmes familles sont systématiquement bloquées.

## Scénarios à vérifier dans Stripe

- paiement accepté et activation après le webhook;
- abandon ou expiration du Checkout sans activation;
- carte refusée sans accès premium;
- authentification 3D Secure;
- consultation des factures et modification de la carte dans le portail;
- annulation en fin de période avec accès conservé jusqu'à cette date;
- premier renouvellement échoué : passage immédiat en retard et blocage premium;
- facture régularisée : réactivation après `invoice.paid`;
- événements rejoués ou reçus dans le désordre sans double effet;
- ancien échec livré après une facture payée, y compris avec la même seconde de
  création : un abonnement que Stripe confirme actif doit conserver son accès;
- code connu accepté, code incorrect refusé, absence de code au tarif normal,
  changement ou retrait du code avec fermeture de l'ancienne séance;
- simulations de renouvellement avec une horloge de test Stripe.

L'état actuel de l'abonnement relu auprès de Stripe fait autorité. Le type ou
l'horodatage d'une ancienne facture ne doit pas remplacer cet état par PAST_DUE.

Les numéros de carte et scénarios maintenus par Stripe sont disponibles dans la
[documentation de test](https://docs.stripe.com/testing). Les horloges de test sont
décrites dans la [documentation Billing](https://docs.stripe.com/billing/testing/test-clocks).

## Passage ultérieur en production

1. Le client confirme le produit, le prix, le portail client, les courriels Stripe,
   la fiscalité et le webhook live.
2. Placer les clés `sk_live_...`, `price_...` et `whsec_...` directement dans le
   `.env` du VPS.
3. Démarrer avec `STRIPE_BILLING_MODE=LIVE` et
   `STRIPE_CHECKOUT_ENABLED=false`.
4. Vérifier le démarrage et la configuration, puis ouvrir les nouveaux paiements
   avec `STRIPE_CHECKOUT_ENABLED=true`.
5. Surveiller la première souscription réelle et sa réception webhook.

## Courriels financiers réservés aux familles FAB

Les réglages de courriels du compte Stripe sont partagés avec Forméduc. Ne pas
les modifier pour activer FAB. L'API FAB utilise son service Resend existant,
avec son expéditeur `EMAIL_FROM`, pour les reçus de paiement, avis d'échec,
annulations programmées ou effectives et remboursements confirmés. Le courriel
contient le lien de la facture officielle Stripe; le PDF reste disponible sur
cette page et dans le portail client.

Garder `FAMILY_BILLING_EMAILS_ENABLED=false` jusqu’aux vérifications. En production,
les avis financiers de FAB restent également suspendus tant que
`CLIENT_EMAILS_GO_LIVE_AT` est vide. Les événements Stripe entrants continuent
d’actualiser les droits quand le mode de facturation est configuré. La clé
dédiée FAB nécessite six ressources : Checkout Sessions, Customer Portal,
Customers et Subscriptions en écriture, Prices et Invoices en lecture. La
lecture Invoices couvre également Invoice Payments pour rattacher un
remboursement à sa facture, puis au prix, à l'abonnement et à la famille FAB.
Aucun droit d'écriture sur les factures, remboursements ou courriels globaux
n'est utilisé.

Sur la seule destination webhook FAB, conserver les sept événements existants
et ajouter `refund.created` et `refund.updated` (neuf événements au total).
N'envoyer un reçu de remboursement que si son paiement est associé sans
ambiguïté à une seule facture FAB payée. Les paiements répartis sur plusieurs
factures ou sans lien vérifiable ne déclenchent pas de courriel automatique.

L'outbox déduplique durablement par environnement et objet métier. Le worker
revérifie la facture, l'abonnement, le destinataire FAB vérifié et les avis
devenus obsolètes avant l'envoi. Il fige le contenu et l'expéditeur au premier
essai et utilise la même clé Resend à chaque reprise. Les reprises cessent au
plus tard 23 heures après la mise en file, avant l'expiration de la garantie
d'idempotence du fournisseur. Les états `FAILED` demandent une vérification;
ne pas remettre aveuglément un ancien envoi ambigu en attente.

Les états `SENT` attestent l'acceptation par le fournisseur, pas la réception
dans la boîte du destinataire. Une simulation ne devient jamais `SENT`.
En TEST, seuls les profils internes et les modes de courriel `log` ou
`allowlist` sont admis. En LIVE, les profils de test sont toujours exclus.

Appliquer la migration additive avant la nouvelle API, après sauvegarde
GestionVPS validée. Ensuite activer le seul flag FAB sur le VPS et recréer
l'API en conservant `STRIPE_CHECKOUT_ENABLED=false` pendant les vérifications.
Les paramètres et envois WordPress/Forméduc restent inchangés.

L'arrêt d'urgence remet seulement `STRIPE_CHECKOUT_ENABLED=false`. Les webhooks,
le portail et les abonnements déjà payés continuent alors de fonctionner.
