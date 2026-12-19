# Noria Statistique — Dossier de validation juridique (version 2026-12)

> Document de travail pour l'éditeur et son juriste. Il décrit **ce qui a été mis en place**, **ce qui reste à faire**, et **les questions à poser à un avocat / juriste en droit du numérique au Cameroun**. Il ne constitue pas un avis juridique.

## 1. Ce qui est en place dans le code

| Élément | Où | Détail |
|---|---|---|
| CGU/CGV | `public/cgu-cgv.html` | Forfaits, chimis, missions, paiement, IA, questionnaires, parrainage, responsabilité, litiges |
| Politique de confidentialité | `public/confidentialite.html` | Données, bases légales, sous-traitants, transferts, durées, droits, IA, répondants, mineurs |
| Politique de remboursement | `public/remboursement.html` | Cas de remboursement par type d'achat, procédure |
| Mentions légales | `public/mentions-legales.html` | Éditeur, hébergeurs, signalement |
| Case de consentement à l'inscription | `public/index.html` | **Non pré-cochée**, obligatoire pour l'inscription par e-mail **et** Google (verrou sur le bouton Google) |
| Preuve de consentement | `netlify/functions/recordConsent.js` | Écrite par le serveur dans `users/{uid}.consent` (`v`, `at`, `src`) + `consentHistory`. Le client ne peut pas l'écrire (règles Firestore inchangées) |
| Avis « conditions mises à jour » | `public/index.html` (script `legal-consent`) | Bandeau pour les comptes existants tant que `consent.v` ≠ version courante |
| Information et consentement des répondants | `public/repondre.html` | Le questionnaire reste masqué tant que la case n'est pas cochée ; liens confidentialité / mentions |
| Liens légaux | écran de connexion, onglet « Confidentialité », pied de `repondre.html` | |
| Contrôle des champs vides | `npm run check:legal` | Liste les `[À COMPLÉTER / À CONFIRMER / À VALIDER]` ; `-- --strict` refuse (code 1) tant qu'il en reste |

**Versions :** la version courante est `2026-12`. Elle est définie à **deux endroits qui doivent rester identiques** : `CURRENT_VERSION` dans `netlify/functions/recordConsent.js` et `V` dans le script `legal-consent` de `public/index.html`. Pour imposer une nouvelle acceptation après un changement de fond : changer les deux, puis redéployer.

## 2. À faire par l'éditeur AVANT la mise en ligne

1. Renseigner tous les champs en surbrillance jaune (`npm run check:legal` pour la liste). Principaux : raison sociale / forme juridique, RCCM / NIU, adresse, directeur de la publication, e-mails de contact et de contact « données personnelles », ville des tribunaux compétents, entités des prestataires (Cloudinary, e-mail), région de la base Firestore.
2. Arrêter les **décisions commerciales** marquées « À CONFIRMER » : TVA / TTC, délais de livraison des missions, délais de réponse au support, délais et fenêtre de demande de remboursement, frais de prestataire de paiement, politique de remboursement partiel des missions en cours, durées de conservation, délai de suppression pour inactivité.
3. Faire relire l'ensemble par un juriste (section 4).
4. Lancer `npm run check:legal -- --strict` : il doit passer sans erreur.
5. Déployer (aucun changement des règles Firestore n'est nécessaire pour ce lot ; la nouvelle fonction `recordConsent` est déployée avec le site).

## 3. Démarches auprès de l'Autorité de protection des données

À **confirmer avec le juriste** (le nom exact de l'autorité, les formulaires et le décret d'application peuvent avoir évolué) :

- Une **déclaration ou une autorisation préalable** est-elle requise pour : (a) le traitement de **données de santé** (enquêtes de santé publique), (b) les **transferts de données hors du Cameroun** (Google/Firebase, Netlify, Cloudflare, Cloudinary, fournisseurs d'IA, e-mail), (c) les **données de mineurs**, (d) le suivi d'appareils à des fins de lutte contre la fraude ?
- Désignation d'un **délégué à la protection des données** (ou point de contact) ; tenue d'un **registre des traitements** (la cartographie de la section 5 sert de base).
- **Analyse d'impact** pour les traitements de données sensibles à grande échelle (santé, enquêtes).
- Délai et procédure de **notification d'une violation de données** à l'Autorité et aux personnes concernées.
- Procédure de **réclamation** à indiquer aux utilisateurs (coordonnées de l'Autorité à renseigner dans la politique).

## 4. Questions précises pour l'avocat / juriste

1. **Qualification des rôles** : Noria est-il responsable de traitement pour les comptes et paiements, et simple **sous-traitant** de l'auteur d'un questionnaire pour les réponses ? Faut-il un contrat de sous-traitance type dans les CGU ?
2. **Âge et capacité** : à partir de quel âge un utilisateur peut-il s'inscrire seul ? Quelle autorisation parentale / de l'Autorité pour les mineurs ? (les textes laissent des champs « À confirmer »).
3. **Consommation / rétractation** : le droit de rétractation s'applique-t-il aux services numériques activés immédiatement ? Les clauses de non-remboursement sont-elles opposables ?
4. **Missions « Mémoire » et intégrité académique** : le service aide à produire des analyses et des projets de rédaction pour des travaux universitaires. Évaluer le **risque juridique et réputationnel** (règlements d'établissements, fraude aux examens) et la rédaction de la charte et de l'avertissement (« projets à adapter », responsabilité de l'étudiant).
5. **Parrainage et ambassadeurs** : statut des gains (commissions), absence de lien de subordination, fiscalité, règles anti-pyramide.
6. **Limitation de responsabilité** et plafond éventuel (article 16 des CGU).
7. **Cession des livrables** des missions (article 14) et propriété des données.
8. **Contenus IA** : mentions obligatoires éventuelles ; usage de fournisseurs hors du Cameroun.
9. **Durées de conservation** légales (comptabilité, preuves de consentement, journaux de sécurité).
10. **Juridiction compétente** et clause de règlement amiable.

## 5. Cartographie des données (base du registre des traitements)

| Traitement | Données | Finalité / base | Sous-traitants | Localisation | Durée (à fixer) |
|---|---|---|---|---|---|
| Comptes | e-mail, matricule, profil, mode de connexion | Contrat, consentement | Google (Firebase Auth/Firestore) | USA / région à confirmer | Compte actif + délai |
| Preuve de consentement | version, date, source | Obligation de preuve | Google (Firestore) | idem | Relation + prescription |
| Usage / chimis | plan, solde, historique d'actions, jetons | Contrat | Google, Netlify | idem | À fixer |
| Sécurité | appareils récents, limitation de débit, anti-robot | Intérêt légitime | Google (App Check, reCAPTCHA), Cloudflare (Turnstile), Netlify | USA | À fixer |
| Contenus IA | textes / extraits envoyés aux fonctions IA | Contrat | Anthropic, Google, Mistral, DeepSeek, Groq, Cerebras, OpenRouter (selon disponibilité) | USA / UE / Chine | Non stocké par Noria au-delà du traitement *(à vérifier)* |
| Paiements | référence, montant, plan | Contrat, obligations comptables | Notch Pay, Monetbil, EasyTransact, opérateurs | Cameroun / autres | Durée légale |
| Missions | formulaire, fichiers, messages, pièces jointes | Contrat | Google, Cloudinary, Resend | USA / à confirmer | À fixer |
| Questionnaires (réponses) | réponses des répondants | Pour le compte de l'auteur | Google, Netlify, reCAPTCHA | USA | Choisie par l'auteur |
| Parrainage | codes, filleuls, bonus | Contrat | Google | USA | À fixer |

## 6. Écarts connus (non traités par ce lot) — à planifier

| # | Écart | Risque | Recommandation |
|---|---|---|---|
| 1 | **Pas de suppression ni d'export de compte en libre-service** (aucune fonction trouvée) | Droits d'effacement / portabilité traités à la main via le Support | Créer une fonction « supprimer mon compte » et « exporter mes données » ; en attendant, procédure manuelle documentée (section 7) |
| 2 | **Pas de purge automatique** (durées de conservation non appliquées) | Conservation excessive | Tâche planifiée de purge des comptes inactifs, missions closes, journaux |
| 3 | **Consentement du répondant non enregistré côté serveur** (case côté navigateur uniquement) | Preuve limitée | Envoyer un indicateur `consent` avec la soumission et le stocker |
| 4 | **Fournisseur d'IA situé en Chine (DeepSeek)** dans la liste de repli | Transfert sensible, surtout pour des textes de santé | Retirer ou exclure ce fournisseur pour les prompts pouvant contenir des données de santé, ou informer explicitement |
| 5 | **Polices Google et scripts Google** chargés depuis les serveurs de Google | Transfert d'adresses IP | Héberger les polices localement si l'on veut réduire les transferts |
| 6 | **Création du profil côté client avec 10 chimis** | Fraude aux comptes multiples | Création de compte côté serveur avec vérification anti-robot (`verifyHuman`) |
| 7 | **Lecture publique d'un questionnaire** (nécessaire à `repondre.html`) expose le `owner_uid` et la configuration | Faible | Option : fonction serveur publique renvoyant uniquement les champs utiles |
| 8 | **UID admin en dur dans les règles Firestore** | Gestion des accès | Passer entièrement aux *custom claims* admin puis retirer les UID |
| 9 | **Messages de missions** : filtre anti-contact par expression régulière, pas d'analyse des fichiers joints | Fuites de coordonnées possibles | Rappel dans la charte ; contrôle manuel en cas de signalement |

## 7. Procédures internes à adopter

**Demande d'exercice de droits** (accès, rectification, effacement, opposition, portabilité) :
1. Accuser réception sous 3 jours ouvrés ; vérifier l'identité (e-mail du compte, question de sécurité).
2. Rechercher l'utilisateur (Firebase Auth + Firestore : `users`, `aiCharges`, `chimi_ledger`, `missions`, sous-collection `messages`, fichiers Cloudinary `missionsChat/…` et `missions/…`, `paymentIntents`, `transactions`).
3. Exécuter ou refuser avec motif (obligation légale de conservation), consigner la demande et la réponse.
4. Répondre dans le délai annoncé dans la politique.

**Violation de données** : isoler la cause (clés, comptes), évaluer les données touchées, notifier l'Autorité et les personnes concernées dans le délai fixé par la loi (à confirmer), tenir un registre des incidents, révoquer et régénérer les secrets exposés (service account, clés Cloudinary, clés IA, clés de paiement).

**Changement des documents légaux** : modifier les pages ; mettre à jour la date et la version ; synchroniser `CURRENT_VERSION` (serveur) et `V` (client) ; redéployer ; les comptes existants voient l'avis de mise à jour.

## 8. Déploiement de ce lot

1. Remplacer le projet par ce zip (nouveaux fichiers : `public/legal.css`, 4 pages HTML légales, `netlify/functions/recordConsent.js`, `scripts/check-legal.js`).
2. Aucune modification des règles Firestore.
3. Tester : (a) créer un compte avec la case décochée → refus ; (b) cochée → création, puis vérifier `users/{uid}.consent` ; (c) connexion Google : bouton verrouillé tant que la case n'est pas cochée ; (d) ouvrir un compte existant → bandeau « conditions mises à jour » ; (e) ouvrir un questionnaire dans une fenêtre privée → avis d'information puis questionnaire.
4. Avant la mise en ligne : `npm run check:legal -- --strict`.
