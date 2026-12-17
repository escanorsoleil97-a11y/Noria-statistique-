// Vérifie la configuration locale (.env) sans jamais afficher de secret.
// Usage : npm run check:env
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', '.env');
if (!fs.existsSync(file)) { console.log('✗ .env introuvable'); process.exit(1); }
const env = {};
for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const EXPECTED_PROJECT = 'noria-statistique';
let ok = true;
const row = (good, label, hint) => { if (!good) ok = false; console.log((good ? '✓ ' : '✗ ') + label + (good || !hint ? '' : '\n    → ' + hint)); };

let sa = null;
try { sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT || ''); } catch (_) {}
row(!!sa, 'FIREBASE_SERVICE_ACCOUNT est un JSON valide', 'collez le JSON complet de la clé, sur une seule ligne');
if (sa) {
  row(sa.project_id === EXPECTED_PROJECT, 'clé de service du projet ' + EXPECTED_PROJECT + ' (actuel : ' + sa.project_id + ')',
    'Firebase > Paramètres du projet > Comptes de service > Générer une nouvelle clé privée (projet ' + EXPECTED_PROJECT + ')');
  row(/BEGIN PRIVATE KEY/.test(sa.private_key || ''), 'clé privée présente dans le JSON');
}
row(/^https:\/\/[a-z0-9.-]+$/i.test(env.EASYTRANSACT_BASE_URL || ''), 'EASYTRANSACT_BASE_URL en https');
row(!!env.EASYTRANSACT_API_KEY, 'EASYTRANSACT_API_KEY renseignée');
row(!!env.EASYTRANSACT_API_SECRET, 'EASYTRANSACT_API_SECRET renseigné');
row(!!env.EASYTRANSACT_WEBHOOK_SECRET, 'EASYTRANSACT_WEBHOOK_SECRET renseigné');
row(!/\s/.test((env.EASYTRANSACT_API_KEY || '') + (env.EASYTRANSACT_API_SECRET || '') + (env.EASYTRANSACT_WEBHOOK_SECRET || '')), 'aucun espace parasite dans les clés EasyTransact');
if ((env.EASYTRANSACT_API_KEY || '').startsWith('sk_live_')) console.log('! clé EasyTransact LIVE : les paiements de test débitent réellement');
console.log(ok ? '\nConfiguration locale prête.' : '\nCorrigez les points ✗ puis relancez netlify dev.');
process.exit(ok ? 0 : 1);
