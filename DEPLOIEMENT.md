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

## Après chaque déploiement
Ouvrir https://noria-statistique.pages.dev/firestore.rules et /netlify/functions/proxy.js : ils doivent afficher une erreur 404.
