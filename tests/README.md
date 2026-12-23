# Tests automatiques

- `npm run test:server` : fonctions Netlify avec Firestore/Cloudinary simulés (aucun réseau, aucune dépendance en plus).
- `npm run test:stats` : calculs statistiques, import et verrous de forfaits dans un vrai Chrome. Chaque résultat est comparé à un calcul indépendant écrit dans le test.
  - Une seule fois : `npm install --no-save puppeteer-core` (volontairement absent de `package.json` pour ne pas toucher au déploiement).
  - Chrome : variable `CHROME_PATH` si Chrome n'est pas à l'emplacement habituel.
  - `NORIA_ROOT=<dossier>` : tester une autre copie du dossier `public/`.
- `npm test` : les deux.

À lancer avant chaque déploiement. Quand vous corrigez un bug de calcul, ajoutez le cas ici.
Les fichiers de `tests/data/` sont des jeux d'essai (CSV avec accents Windows-1252, valeurs NA, données logistiques).
