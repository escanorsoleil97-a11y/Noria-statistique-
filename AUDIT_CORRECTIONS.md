
## Nouvelles fonctionnalités ajoutées

- Après l’envoi réussi d’une réponse, la page affiche « Créez votre questionnaire gratuitement ».
- Le paramètre `?src=` est conservé côté navigateur et réutilisé dans le lien de conversion, avec `respondant` comme source par défaut.
- Le premier usage est guidé par trois écrans : objectif, variables, publication/partage. Le dernier écran ouvre directement le constructeur de questionnaire et préremplit le thème avec l’objectif saisi.
- Le pont Cloudflare Pages → backend Netlify existant est conservé. `wrangler.toml` et `DEPLOYMENT.md` expliquent la publication et les limites de chaque plateforme.
- Un APK signé n’est pas inclus : aucun SDK Android, keystore ou outil Gradle n’est disponible dans l’environnement de travail. La PWA reste installable comme application depuis Chrome.
