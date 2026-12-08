# Import documentaire de questionnaires — Noria Statistique

## Fonctionnement
- Nouveau bloc dans l'onglet **Construire & collecter** : import Word `.docx` ou PDF.
- Deux modes : questionnaire destiné aux répondants et fiche de collecte / résultats biologiques.
- Extraction locale dans le navigateur à partir de Mammoth.js (DOCX) ou PDF.js (PDF texte).
- Les colonnes d'une fiche tabulaire sont proposées comme variables ; les questions, cases à cocher et modalités d'un questionnaire sont détectées à partir du texte.
- Une étape de prévisualisation permet de corriger les libellés, types, modalités et caractère obligatoire, puis d'ajouter le tout au constructeur manuel existant.
- Les variables déjà présentes ne sont jamais remplacées. L'import ajoute un lot et déclenche un seul rafraîchissement de l'interface.

## Isolation
- Aucun appel à `callAI`, aux fournisseurs IA, à `useAICredit` ou à une fonction Netlify IA.
- Aucun changement aux fonctions de publication, de tentative, de réponse, aux paiements ou aux règles Firestore.
- Les variables importées utilisent les types déjà connus du formulaire et du serveur : `text`, `number`, `list`, `radio`, `checkbox`, `date`, `scale`.
- La publication reste celle du bouton existant et de `publishQuestionnaire.js`.

## Limites connues à ce stade
- Les PDF doivent contenir du texte sélectionnable. Les PDF scannés / images ne sont pas OCRisés dans cette version : le module signale l'absence de texte au lieu d'inventer des questions.
- Les consignes « Si oui / Si non » sont signalées et conservées dans le texte, mais le formulaire répondant actuel ne sait pas encore exécuter des sauts conditionnels automatiques. Il faut vérifier ces consignes avant publication.
- Les sections sont préfixées dans les libellés pour préserver leur contexte ; elles ne deviennent pas des pages distinctes.
- Une mise en page atypique peut nécessiter une correction manuelle dans l'aperçu.
- L'extraction ne corrige pas les fautes de la source. Les anomalies sont signalées quand elles sont détectables.

## Vérifications effectuées
- Analyse du DOCX « QUESTIONNAIRE DE RECHERCHE DES PARENTS » : 62 champs proposés, dont les modalités du revenu et de la situation matrimoniale correctement regroupées ; les champs date / âge / statut des quatre doses sont séparés.
- Analyse de la table du DOCX « FICHE DE RESULTATS BIOLOGIQUE A REMPLIR » : 12 colonnes détectées (Code à Obs), sans importer les lignes d'exemple comme des variables.
- Vérification syntaxique de `questionnaire-import.js` avec Node.js.
- Les fonctions Netlify existantes et les fichiers de paiement / IA / Firestore n'ont pas été modifiés.
