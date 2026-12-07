# Déploiement Noria Statistique

## Netlify

Le projet est déjà structuré pour Netlify : le dossier publié est la racine `Noria_Education`, les fonctions sont dans `netlify/functions` et `netlify.toml` contient la configuration. Depuis ce dossier, exécuter `npm install` puis `npx netlify deploy --prod --dir=. --functions=netlify/functions` après authentification avec `netlify login` et association du site. Les variables Firebase, Cloudinary et les fournisseurs IA doivent être définies dans Netlify avant la publication.

## Cloudflare Pages

`wrangler.toml` est fourni pour la partie statique. Cloudflare Pages peut servir les fichiers statiques, mais les fonctions Netlify ne sont pas automatiquement exécutées par Cloudflare Pages. Pour un fonctionnement complet (Firebase sécurisé, publication et réponses), conservez Netlify comme backend ou migrez séparément chaque fonction vers `functions/` Cloudflare Workers/Pages. Ne pas basculer le DNS vers Cloudflare seul sans ce backend.

## Android / APK

La PWA est installable depuis Chrome avec « Ajouter à l’écran d’accueil ». Aucun SDK Android, `adb` ou `gradle` n’est disponible dans cet environnement ; un APK signé ne peut donc pas être produit ici sans keystore et environnement Android. La voie recommandée est Capacitor : `npm install @capacitor/core @capacitor/cli @capacitor/android`, `npx cap init`, `npx cap add android`, puis `npx cap sync android` et `./gradlew assembleRelease` sur une machine Android/CI configurée.
