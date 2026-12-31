# Communications dans FAB

Dans **Administration → Communications**, l’équipe dispose de quatre onglets. L’API vérifie le rôle ADMIN sur toutes les commandes de gestion. Les formulaires d’inscription, le lien de retrait et le point de réception des événements signés sont accessibles sans compte.

## Mise en ligne et feu vert des envois

Le lancement du site et celui des envois demandent **deux décisions distinctes**. Dans la configuration de production, laisser `CLIENT_EMAILS_GO_LIVE_AT` vide au premier déploiement. Même en mode `live`, l’administration doit alors afficher **Envois en pause**. Il est possible de préparer les brouillons, de vérifier la capacité et de traiter les désabonnements. Les inscriptions à l’infolettre restent soumises à leur propre réglage.

Seuls les courriels demandés pour confirmer une adresse, commencer une candidature ou récupérer un compte peuvent partir. Les autorisations du fournisseur et la liste de destinataires permise restent applicables. Les avis de bienvenue, de profil, d’équipe et de facturation, les relances, les éditions et leurs essais restent bloqués. Le relais sortant des candidatures vers n8n est suspendu. Les notifications entrantes de Stripe et de Resend restent indépendantes de la pause.

Au feu vert, relever l’heure UTC de la décision. L’opérateur l’inscrit dans `CLIENT_EMAILS_GO_LIVE_AT` et recrée l’API selon la [procédure de déploiement](DEPLOIEMENT_PROD.md). Les autres interrupteurs et autorisations restent applicables. Les éditions échues reviennent en brouillon et nécessitent une nouvelle programmation. Les anciens rappels et avis ne sont pas expédiés en bloc. Les échéances à venir restent à examiner avant le démarrage. Les messages déjà remis à un fournisseur et les automatisations externes préexistantes se vérifient auprès de leur service.

## Préparer la liste

1. Suivre [la procédure de reprise](REPRISE_FAB.md). Utiliser un fichier CSV UTF-8 dont les colonnes sont `email,prenom,source,statut,consentement`. Une ligne par provenance, `site` ou `congres`. Laisser la date vide pour un retrait. Pour un contact `confirmed`, fournir la date vérifiée au format AAAA-MM-JJ. L’import distingue aussi `unsubscribed`, `invalid`, `unknown` et `test`.
2. Dans **Abonnés**, choisir le fichier et examiner les compteurs avant de confirmer. Un seul retrait exclut toutes les lignes d’une même adresse. Aucune importation ne réactive un abonné retiré. Les contacts repris ne reçoivent pas de bienvenue. Le CSV exporté depuis la recherche est un rapport de suivi, sans preuve de consentement.
3. Saisir les groupes souhaités, séparés par des virgules. Les deux formulaires conservent leur provenance sans déduire le rôle de la personne. Un même courriel n’occupe qu’une fiche.
4. Vérifier la capacité du compte avant diffusion. Le contrôle additionne les contacts Resend, y compris ceux qui ont été retirés, et les nouvelles adresses distinctes. L’alerte apparaît à 800 contacts. Une sélection dépassant le plafond de 1 000 contacts bloque la campagne. Vérifier le [forfait Resend](https://resend.com/pricing) avant toute évolution du plafond.

## Préparer une édition

Dans **Infolettres**, rédiger le contenu et choisir éventuellement une photo publiée en HTTPS ainsi qu’un bouton et son lien. Enregistrer le brouillon avant de demander l’essai. Un essai utilise le service de courriel individuel et ne modifie aucune inscription. La diffusion utilise [Resend Broadcasts](https://resend.com/docs/api-reference/broadcasts/create-broadcast) avec le lien de retrait de Resend.

Le compte gratuit de FAB affiche trois segments disponibles au total. Le segment d’origine reste intact. FAB réserve **FAB - Essais** à la boîte d’essai et **FAB - Infolettres** aux éditions réelles. Le premier envoi de chaque mode crée son segment. Les éditions suivantes réutilisent celui du même mode. Conserver la base qui a créé le segment, car FAB vérifie son identifiant dans l’historique. Un segment homonyme inconnu, un brouillon encore lié ou une diffusion en attente interrompt la préparation. En cas de blocage, consulter l’historique et l’état de l’édition précédente chez Resend avant de reprendre.

Une seule édition à la fois peut préparer le groupe de destinataires. Le traitement retire les associations devenues inutiles et ajoute les nouveaux membres, sans effacer de fiche chez Resend. Les groupes internes FAB restent indépendants du nombre de segments du forfait. Le retrait explicite d’une personne s’applique aux infolettres du compte. Le segment d’essai doit rester limité à la seule boîte autorisée.

Le calendrier est tenu par FAB en UTC. La saisie et l’affichage utilisent l’heure locale du navigateur. Un envoi immédiat est pris en charge au prochain passage du traitement, toutes les 30 secondes lorsque le service est actif. Le délai de constitution du segment s’ajoute à ce temps. Le contenu reste modifiable après retour au brouillon tant que le traitement n’a pas commencé.

Avant la diffusion, FAB relit les retraits et les groupes et compare les adresses au contenu du segment. Une divergence arrête le traitement. Si Resend n’a pas confirmé la diffusion, vérifier son historique avec l’identifiant de diffusion avant toute réémission. Une interruption peut laisser un segment ou une édition non expédiée chez Resend. Aucun nouvel envoi automatique après un résultat ambigu.

Les résultats indiquent les événements reçus par édition et par message. Une ouverture ou un clic peut rester sans mesure. Le bouton **Vérifier les retraits** synchronise les désabonnements de l’édition. Les [relevés des destinataires](https://resend.com/docs/api-reference/broadcasts/list-broadcast-recipients) peuvent avoir jusqu’à 15 minutes de retard. Un résultat vide ne justifie aucune réémission. Les changements de préférence transmis à FAB par le fournisseur ne réactivent jamais automatiquement une adresse.

## Configurer les automatismes

| Règle | État initial | Délais proposés |
| --- | --- | --- |
| Bienvenue à l’infolettre | Active si l’infolettre est activée | Prochain traitement |
| Formation | Rappels actifs sous réserve des autorisations de formation existantes | 3, 7 et 14 jours |
| Candidature | En pause | 2 et 7 jours après la dernière modification, avec accord de l’intéressé |
| Pièces | En pause | 7 et 14 jours |
| Profil famille | En pause | 7 jours, une seule invitation si les deux champs sont vides |

Les dates déjà attribuées aux parcours de formation actifs restent en place. Les changements de délai concernent les prochaines activations et réactivations. Les commandes individuelles restent dans **Parcours alliés**. Dans le dossier, **Reçu hors plateforme** et **Dérogation accordée** s’appliquent à une pièce. Une décision de relance ne publie aucun profil.

Les relances des pièces et des familles partent au plus tôt après le délai prévu à partir de la création du profil ou de l’activation de la règle si elle est postérieure. Pour les brouillons, une modification enregistrée décale les rappels en attente. Une fois soumis ou expiré, le brouillon ne doit plus être relancé. Le journal distingue les envois simulés.

## Paramètres du serveur

Conserver les secrets seulement dans la configuration de l’environnement. Le module nécessite les migrations `20261230000000_fab_communications` et `20261230000100_newsletter_consent_status`. Voir [la procédure de production](DEPLOIEMENT_PROD.md) pour le contrôle des sauvegardes, les migrations et les vérifications. Ne pas activer la diffusion ni transférer les contacts en production pendant une revue.

| Paramètre | Utilisation |
| --- | --- |
| `CLIENT_EMAILS_GO_LIVE_AT` | En production, vide tant que le responsable n’a pas donné le feu vert aux envois. Le format attendu est un horodatage UTC terminé par `Z`. |
| `NEWSLETTER_ENABLED` | Désactivé par défaut. Contrôle les formulaires et le traitement des éditions et des bienvenues. |
| `NEWSLETTER_FORM_SECRET` | Secret aléatoire propre aux formulaires, au moins 32 caractères. |
| `EMAIL_DELIVERY_MODE` | Utiliser `log` pour les simulations ou `allowlist` pour la validation de la boîte unique. |
| `NOTIFICATION_EMAIL`, `NEWSLETTER_TEST_EMAIL`, `EMAIL_ALLOWLIST` | Pour les essais, les trois valeurs désignent la seule boîte autorisée. |
| `EMAIL_FROM`, `RESEND_API_KEY` | Expéditeur vérifié et clé d’envoi des courriels individuels. |
| `NEWSLETTER_SENDER_ADDRESS` | Adresse postale de l’expéditeur à faire figurer dans l’infolettre. |
| `RESEND_MARKETING_API_KEY` | Accès aux contacts, segments et diffusions. À défaut, la clé d’envoi est utilisée si elle possède ces droits. |
| `RESEND_WEBHOOK_SECRET` | Secret du point de réception POST `/api/v1/newsletter/resend`. Activer les événements de contacts, de livraison, de rebond, de plainte, d’échec et, selon les préférences, d’ouverture et de clic. |
| `APP_FRONTEND_URL` | Adresse publique en HTTPS du site. Vérifier le chargement de `/images/logo-courriel.png` pour les campagnes et les liens vers l’espace privé. |

Les messages individuels incluent le PNG par identifiant de contenu (CID). Le fichier correspondant est empaqueté dans l’image Linux de l’API. Les [campagnes diffusées](https://resend.com/docs/api-reference/broadcasts/create-broadcast) référencent la copie publique du même PNG. Les deux fichiers doivent rester identiques et lisibles. Le test `test/email-logo.e2e-spec.ts` contrôle l’image et les deux méthodes d’affichage.
