# Déploiement — structure du projet

Seul le dossier `public/` est publié sur Internet. Tout le reste (code des fonctions, règles Firestore,
configuration, scripts) reste privé.

    public/            → le site (pages, scripts, icônes, modèles) + _headers + _routes.json
    netlify/functions/ → fonctions serveur Netlify (jamais publiées comme fichiers)
    functions/         → passerelle Cloudflare Pages (/.netlify/functions/* → Netlify)
    firestore.rules    → à coller dans la console Firebase (jamais publié)
    netlify.toml       → configuration Netlify (publish = "public")
    scripts/           → outils (version)

## Cloudflare Pages (une seule fois)
Projet noria-statistique → Settings → Builds → **Build output directory = `public`** (laisser la commande de build vide).
Si le déploiement passe par GitHub Actions / wrangler, remplacer le dossier déployé `.` par `public`.
Le dossier `functions/` reste à la racine du dépôt (obligatoire pour Cloudflare Pages).

## Netlify
`publish = "public"` est déjà dans netlify.toml : rien à changer. Les fonctions sont lues dans `netlify/functions`.

## Variables Netlify utiles
- `ADMIN_UIDS` : identifiants des comptes admin (séparés par des virgules).
- `ADMIN_LEGACY_DISABLED=1` : désactive les anciens comptes admin une fois les nouveaux en place.
- `TURNSTILE_SITE_KEY` et `TURNSTILE_SECRET` : active la vérification anti-robot à l'inscription par e-mail
  (clés à créer dans Cloudflare → Turnstile ; sans ces deux variables, la vérification est désactivée).

## Paiement en ligne EasyTransact

### Fonctionnement
1. L'utilisateur clique sur « Payer maintenant » (forfait, renouvellement, Institution, pack de chimis,
   lien d'upgrade, campagne de groupe). Le **serveur** calcule le prix (`netlify/functions/_pricing.js`).
2. `easyTransact` crée une intention `paymentIntents/{NOR-…}` puis un lien EasyTransact (`checkout-link`)
   et redirige vers la page de paiement hébergée.
3. Retour sur `/paiement.html?ref=…` : la page interroge le serveur, qui **relit l'état auprès de l'API
   EasyTransact** (`transactions/status`). L'achat n'est activé que si le statut est SUCCESS, pour notre
   référence, avec un montant ≥ au prix attendu, en XAF.
4. Filets de sécurité : webhook `easyTransactWebhook`, vérification à chaque connexion de l'utilisateur,
   tâche planifiée `easyTransactReconcile` toutes les 10 minutes (Netlify > Functions > Scheduled).
5. Toute incohérence passe en statut `review` + alerte : admin > onglet **💳 Paiements** (Revérifier /
   Valider / Refuser). Les remboursements constatés après activation créent une alerte `payment_reversed`.

### Mise en service
1. **Régénérez la clé API** dans EasyTransact (la précédente a été affichée en clair) et supprimez l'ancienne.
2. Netlify > Environment variables : `EASYTRANSACT_BASE_URL`, `EASYTRANSACT_API_KEY`,
   `EASYTRANSACT_API_SECRET`, `EASYTRANSACT_WEBHOOK_SECRET` (options : voir `.env.example`).
3. EasyTransact > Whitelist IP : si elle est activée, les fonctions Netlify n'ont pas d'IP fixe → la désactiver
   ou demander à EasyTransact une autorisation adaptée.
4. Webhook (Paramètres > Profil) — **un seul par compte** :
   - compte dédié à Noria : `https://noria-statistique.pages.dev/.netlify/functions/easyTransactWebhook` ;
   - compte partagé avec une autre application : mettez l'URL Noria ci-dessus et
     `EASYTRANSACT_FORWARD_URL` = l'ancienne URL de l'autre application (ses webhooks lui sont retransmis) ;
     ou laissez le webhook tel quel : Noria fonctionne aussi sans webhook (vérification au retour + toutes les 10 min).
5. Les URL de succès/annulation sont envoyées à chaque paiement : inutile de modifier celles du profil.
6. Test : un forfait au prix réel ou une promo à 100 XAF (onglet Promotions), puis vérifier l'onglet Paiements.
   En cas d'échec « authentification », fixer `EASYTRANSACT_AUTH_MODE` ; en cas de lien absent ou de statut
   jamais trouvé, consulter les journaux Netlify de `easyTransact` (les champs reçus y sont listés).
7. Une fois la signature webhook confirmée (colonne Détail : « Webhook … (valid:sha256) »), mettre
   `EASYTRANSACT_WEBHOOK_STRICT=1`.

## Après chaque déploiement
Ouvrir https://noria-statistique.pages.dev/firestore.rules et /netlify/functions/proxy.js : ils doivent afficher une erreur 404.

## « Mes missions » (service humain à prix fixe)

- Fonction : `netlify/functions/missions.js` (règles et prix dans `_missions.js`). Paiement : produit `mission` d'EasyTransact (`_payments.js`).
- Packs : Collecte 6 000 · Analyse seule 12 000 · Mémoire 22 000 FCFA ; remise du forfait 5/10/15/20 % (Standard/Avancé/Professionnel/Premium). Prix recalculé côté serveur.
- **Règles Firestore** : redéployer (`npm run rules:deploy`) — collections `missions`, `mission_notifications`, `analystes` fermées au client.
- **Analystes** : l'admin appelle `missions` avec `{action:"setAnalyst", uid:"<uid>", active:true}` (ou les comptes admin servent d'analystes). L'« Espace équipe » apparaît automatiquement dans la carte pour eux.
- **Collecte** : l'analyste publie le questionnaire (comme d'habitude) puis saisit son identifiant (qid) dans « Collecte ».
- **E-mail de copie (facultatif)** : variables Netlify `RESEND_API_KEY` et `MAIL_FROM`. Sans elles, seules les notifications dans l'application sont envoyées.
- Fichiers : Cloudinary (type `authenticated`, dossiers `missionsIn/` et `missionsOut/`) ; liens de téléchargement temporaires (10 min).

### Prix selon les variables, sections, création en un clic
- **Prix automatique** : l'étudiant importe son questionnaire (ou saisit ses variables) avant de commander ; prix = (pack + 3 000 FCFA par tranche de 10 variables au-delà de 20) − remise du forfait. Le serveur recalcule (`_missions.js` : `priceFor`).
- **Sections** : champ `section` (≤ 80 car.) sur chaque variable (`_qclean.js`). Constructeur : champ « Section » par question + bouton « Sans sections » ; l'IA propose les sections (4e champ), modifiables avant publication. `repondre.html` affiche une section par écran.
- **Analyste** : bouton « ⚡ Créer le questionnaire » (action `publishFromMission`) : publie au nom de l'étudiant, avec variables, types et sections, et lance la collecte.
- **Analyse par section** : quand les données viennent d'un questionnaire avec sections (« Charger les réponses »), un panneau « Sections du questionnaire » apparaît dans Statistiques descriptives : par section « un tableau par variable » ou « tableau unique », ou « un seul tableau pour toutes les sections ». Il s'appuie sur le regroupement existant (`window.__statGroups`). L'export Word reprend les sections : tableau fusionné titré par section, ou titre « Section : … » avant les variables.
- **Word** : l'import détecte les sections d'après les titres (styles Titre/Heading, ou lignes « Section/Partie/Chapitre … »).
- **Limite** : l'analyse par section ne concerne que les statistiques descriptives ; pour les tableaux croisés, l'utilisateur choisit toujours ses variables (y compris de sections différentes).
- **Génération IA des variables** : choix « Sections » dans la fenêtre (automatiques 3 à 6 / nombre fixé / aucune). Les sections restent modifiables dans le constructeur avant publication.

### Données collectées pour l'analyste (action `analystData`)
- `missions.js` › `analystData { id, startAfter?, limit? }` : renvoie titre, variables et réponses du questionnaire lié à la mission (`collect.qid`), **sans jeton admin et sans identité des répondants**. Réservé à l'analyste assigné ou à l'admin ; refusé à l'étudiant et aux autres analystes ; non disponible une fois la mission clôturée (sauf admin). Pagination par curseur (≈ 4,5 Mo par page).
- Interface : bouton « 📥 Charger les réponses » dans « Espace équipe » (à côté de « Collecte »). Il charge les réponses dans l'outil Données ; ensuite « Utiliser pour l'analyse ».
- Journal : chaque premier chargement écrit `mission_data_access/{auto}` { missionId, analystUid, qid, at } (Admin SDK uniquement ; refusé au client par la règle par défaut). Aucune donnée de répondant n'y est copiée. Pas de purge automatique : à planifier avec les durées de conservation.
- Aucun changement des règles Firestore n'est nécessaire.

### Lot 2 — verrou, alerte charte, projet des règles
- **Règles Firestore** : `npm run rules:deploy` vise désormais `--project statanalyse-pro` (avant : `noria-statistique`, qui est le projet de l'autre application Noria Éducation).
- **Verrou** (`myQuestionnaires.js`) : un questionnaire créé pour une mission (`questionnaire_admin.mission_id`) ne peut plus être republié, ouvert/fermé, limité ni supprimé par l'étudiant tant que la mission n'est pas « Clôturée » (réponse 409, code `mission_locked`). La suppression, la republication et les limites redeviennent possibles après la clôture. Les actions `list` et `duplicate` ne sont pas touchées. Limite connue : l'étudiant garde, via son jeton, la modification/suppression de réponses individuelles (`manageResponse`).
- **Alerte charte** (`missions.js`) : quand le filtre refuse un message du fil ou une note de révision, une alerte `charte_blocked` est écrite dans `alerts` (onglet Alertes de l'admin) : mission, auteur, motif (numéro, e-mail, messagerie externe, paiement). Le texte du message n'est jamais copié. Une alerte par mission, auteur et heure, avec compteur `count`. Le message reste refusé comme avant.

### Lot 3 — Séance de 20 à 30 minutes (pack Mémoire)
- **Format** : audio avec partage d'écran, vidéo facultative ; lien fourni par Noria (Meet, Jitsi, Zoom ou Teams) déposé dans l'espace de la mission ; aucun numéro échangé ; pas d'enregistrement sans accord des deux parties ; résumé écrit déposé dans le fil ; un seul report.
- **Serveur** (`missions.js`, nouvelles actions, états dans `missions/{id}.seanceInfo`) : `seanceStatus`, `seancePropose` (analyste : 1 à 3 créneaux, entre 1 h et 45 jours), `seanceChoose` (étudiant), `seanceLink` (analyste ; https uniquement, hôtes autorisés, modifiable par `SEANCE_LINK_HOSTS`), `seanceReport` (étudiant, unique, au moins 2 h avant), `seanceAbsent` (analyste, 10 min après l'heure : 1re absence = report unique, 2e = séance « perdue »), `seanceDone` (analyste : résumé ≥ 30 caractères, filtré par la charte, posté dans le fil). Disponible pour les packs avec `seance: true`, missions assignée / en cours / collecte / livrée / révision. Notifications aux deux parties.
- **Règles** : `M.SEANCE_REGLES`, `SEANCE_DUREE_MIN` (20) et `SEANCE_DUREE_MAX` (30) dans `_missions.js`.
- **Interface** (`index.html`) : côté étudiant, le texte « groupe WhatsApp » est remplacé par le panneau « Voir / planifier » ; côté analyste, bouton « 📅 Séance » sur les missions Mémoire de l'espace équipe. Les heures sont saisies et affichées en heure de Douala (UTC+1).
- **Textes alignés sur « 20 à 30 minutes »** : `PACKS.memoire.resume` (`_missions.js`) et la ligne du tableau des packs de `cgu-cgv.html` — à faire valider avec le dossier juridique. La charte (`CHARTE`, `CHARTE_VERSION`) n'est pas modifiée : elle autorise déjà la séance organisée par Noria, et la version reste donc `2026-12` (aucune nouvelle acceptation demandée).
- La durée n'est pas contrôlée par le code (pas de chronomètre) : elle repose sur l'analyste.

### Complément — liens média à durée courte et migration admin
- **`mediaAccess`** : si la variable Netlify `CLOUDINARY_AUTH_KEY` (clé « Token-based authentication » de Cloudinary, compte avec cette option) est définie, le lien de lecture expire au bout de 4 h (ou à la fin de l'accès de 30 jours s'il est plus proche). Sans cette variable : ancien comportement (URL signée sans expiration côté Cloudinary). La réponse contient `linkExpiresAt` quand l'expiration est active.
- **Retirer les UID admin historiques de `firestore.rules`** (à faire dans cet ordre, sinon vous perdez l'accès admin) : 1) poser le claim `admin` sur chacun de vos comptes admin (action `setAdminClaim` de `adminAction`) ; 2) vous déconnecter puis vous reconnecter pour rafraîchir le jeton ; 3) vérifier que le tableau de bord admin s'ouvre toujours ; 4) seulement alors supprimer la liste d'UID de `isAdmin()` et lancer `npm run rules:deploy`.
- **Verrous d'export** : `exportPowerPoint`, `mwExportWord` et `pwExportWord` revérifient maintenant le forfait dans Firestore (comme `exportCompleteWord`). Limite : le fichier est fabriqué dans le navigateur ; un utilisateur averti peut toujours contourner ce contrôle en modifiant le code de la page. Un verrou infaillible exigerait de générer les exports côté serveur.

## Complément — Phase 2 (sécurité) : ce qui est déjà dans le code et ce que vous devez activer

**Déjà corrigé dans le code (aucune action, mais à déployer)**
- `studentHelp` : formats Cloudinary signés (`allowed_formats`), un `publicId` doit être sous `studentHelp/<uid>/`, taille et format réels vérifiés côté serveur, quota mensuel atomique (collection `studentHelpQuota`), limite de débit, erreurs génériques.
- `growth.claimQuest` : éligibilité + budget + crédit dans une seule transaction ; e-mail vérifié exigé.
- `groupUpgradeInfo`, `rewardClaim`, `quarterLeaderboard`, `studentHelp`, `growth` : en-têtes CORS/sécurité communs, contrôle d'origine, identifiant de campagne validé.
- `ambassador.trackClick` : 30 clics/heure/IP. `recordConsent` : plus d'écriture si la version est déjà acceptée.
- `adminAction.purgeUserData` : suppression Cloudinary en type `authenticated`, limitée au dossier de l'utilisateur.

**À activer par vous (variables Netlify) — rien n'est actif tant que vous ne le faites pas**
1. `EASYTRANSACT_WEBHOOK_SECRET` puis `EASYTRANSACT_WEBHOOK_STRICT=1` : un webhook non signé est alors refusé. Faites d'abord un paiement test ; retour arrière : supprimer `EASYTRANSACT_WEBHOOK_STRICT`.
2. `GATEWAY_SECRET` (même valeur côté Cloudflare `functions/_middleware.js` et Netlify) : fiabilise l'adresse IP utilisée par les limites de débit. Déployer Cloudflare ET Netlify ensemble ; retour arrière : supprimer la variable des deux côtés.
3. `ADMIN_UIDS` / claim admin : voir la procédure de migration plus haut avant de couper les anciens UID.

**Limites connues** : la politique CSP garde `'unsafe-inline'` (le site repose sur des scripts en ligne) ; le retirer demande de découper `index.html`. Captcha d'inscription (`verifyHuman`) : non branché, il faut `TURNSTILE_SECRET` et `VERIFY_PROOF_SECRET`.


## Phase 5 — finitions (2026-12-23)

- **Tarifs / analyses avancées** : la promesse « analyses avancées » a été retirée des cartes Professionnel et Premium et de la fenêtre d'activation. L'onglet est masqué depuis le projet d'origine, `advancedStats.js` ne vérifie aucun forfait et `PLANS_CONFIG` n'a aucune fonctionnalité correspondante. Le code de l'onglet est intact : pour le proposer à nouveau, il faut ajouter une fonctionnalité au forfait, vérifier le forfait côté serveur, faire auditer ses calculs, puis remettre la mention dans les tarifs.
- **Typographie** : plus aucune taille de police inférieure à 12 px (y compris dans le texte généré par JavaScript, `repondre.html`, `paiement.html` et `space_panel_v2.js`).
- **Vouvoiement** : les derniers messages en « tu » de l'interface (alertes, bulles d'état, classement) sont passés au « vous ». Les consignes envoyées à l'IA ne sont volontairement pas touchées.
- **Export Excel** : nom de fichier sans accent cassé (`Rapport_Etude_ete.xlsx` au lieu de `Rapport__tude__t_.xlsx`). L'export est maintenant testé en exécution réelle (`tests/stats.test.js`, section 7).
