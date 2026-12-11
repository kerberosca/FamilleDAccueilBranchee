# Parcours famille et accompagnement Home Nanny

L'inscription famille est gratuite. La confirmation du courriel est nécessaire avant le paiement. L'abonnement FAB est mensuel, renouvelé automatiquement et annulable dans le portail Stripe; les droits existants restent valables jusqu'à la fin de la période payée.

## Home Nanny après une recherche sans résultat

L'accompagnement est proposé après une recherche réussie dont `totalFound` vaut zéro, pour les services en personne comme pour le tutorat à distance. Une page vide au-delà des résultats ne déclenche pas cette proposition.

Le visiteur peut créer un compte ou se connecter. La famille sans abonnement peut consulter l'offre lorsque les paiements sont ouverts. Lorsque les paiements sont fermés, elle voit un message préparatoire. La famille abonnée voit les coordonnées de Home Nanny, même si les nouveaux paiements sont temporairement fermés. Elle prend contact elle-même; aucune demande n'est envoyée automatiquement au partenaire.

Les services de recrutement Home Nanny sont facturés séparément de l'abonnement FAB.

Le service n'est pas proposé dans les espaces Allié ou Admin, ni sur le site de démonstration. Les droits des comptes d'essai suivent les règles TEST/LIVE existantes; les environnements d'essai doivent utiliser uniquement des coordonnées fictives.

## Configuration côté API

```env
HOME_NANNY_ENABLED=false
HOME_NANNY_CONTACT_EMAIL=
HOME_NANNY_CONTACT_PHONE=
```

Ces valeurs restent dans le `.env` de l'environnement. Aucune coordonnée n'est intégrée au JavaScript public ni à une variable `NEXT_PUBLIC_*`. Pour activer le service, renseigner au moins un courriel ou téléphone valide et passer `HOME_NANNY_ENABLED=true`. Une configuration activée mais invalide bloque le démarrage plutôt que de présenter une offre sans contact.

La réponse de `GET /api/v1/search/resources` ajoute `homeNanny` :

- `null` si le service ne s'applique pas;
- `{ "state": "LOCKED" }` sans coordonnées pour un visiteur ou une famille sans accès;
- `{ "state": "AVAILABLE", "contactEmail": "...", "contactPhone": "..." }` pour une famille autorisée, avec uniquement les coordonnées renseignées.

La réponse personnalisée est servie sans mise en cache. Le navigateur attend la restauration de session et ignore les anciennes réponses après un changement de recherche ou de compte. Seuls les critères de recherche sont conservés dans l'onglet pour permettre le retour après l'abonnement; aucune coordonnée ni jeton n'y est ajouté.

## Offre commerciale à configurer ultérieurement dans Stripe

Tarif confirmé, avec la précision fiscale du 11 décembre 2026 : **59,99 $ CAD par mois, plus taxes** et code promotionnel donnant **10 $ de rabais chaque mois**, soit **49,99 $ CAD par mois, plus taxes** avec le code. Le code est remis personnellement au groupe mentionné dans les échanges; la famille doit le connaître et le saisir dans FAB. Le montant affiché dans FAB reste lu depuis le prix Stripe configuré; il n'est pas codé en dur.

Le rabais mensuel récurrent est confirmé. Configurer la promotion pour le seul produit FAB, avec une durée permanente, puis renseigner le code et son identifiant côté serveur selon `docs/STRIPE_SANDBOX.md`. Les éventuelles limites d'utilisation du code et la configuration de collecte fiscale réelle restent à vérifier avant l'ouverture.

Le compte Stripe, le prix et la fiscalité restent à configurer selon `docs/STRIPE_SANDBOX.md`. Garder `STRIPE_BILLING_MODE=DISABLED` et `STRIPE_CHECKOUT_ENABLED=false` jusque-là. Le courriel officiel Home Nanny fourni dans les échanges se renseigne directement dans la configuration serveur, sans le versionner. Activer le service après validation des contrôles d'accès.

## Vérification et livraison

Vérifier les réponses API pour chaque rôle et état d'abonnement, les recherches locales/distantes, les erreurs et réponses retardées. Sur un frontend construit en production, vérifier le rechargement direct de la recherche, d'une fiche allié et du retour Stripe, ainsi que la confirmation différée et le retour aux critères de recherche.

Pour les tests navigateur de production, construire le frontend avec l'URL API attendue par les mocks, puis exécuter la suite avec `PLAYWRIGHT_PRODUCTION=true` et un `PLAYWRIGHT_PORT` libre. Le serveur de test doit démarrer avec `next start`, sans réutiliser un serveur de développement.

Avant un déploiement, suivre `docs/DEPLOIEMENT_PROD.md`, dont la sauvegarde GestionVPS validée et le garde signé obligatoire. Vérifier ensuite la santé, CORS et le maintien des paiements fermés. La livraison du code ne suffit pas à annoncer l'ouverture des abonnements : le paiement et la réception réelle des courriels doivent être validés avant cette annonce.
