#!/usr/bin/env node
/* Vérifie qu'il ne reste aucun champ à renseigner dans les pages légales.
 *   npm run check:legal            → affiche le détail (code retour 0)
 *   npm run check:legal -- --strict → code retour 1 s'il reste des champs (à utiliser avant la mise en ligne)
 */
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const FILES = ['cgu-cgv.html', 'confidentialite.html', 'remboursement.html', 'mentions-legales.html'];
const RE = /<mark class="ph">\s*\[(À COMPLÉTER|À CONFIRMER|À VALIDER)[^\]]*\]\s*<\/mark>/g;
const strict = process.argv.includes('--strict');

let total = 0;
const todo = { 'À COMPLÉTER': 0, 'À CONFIRMER': 0, 'À VALIDER': 0 };
for (const f of FILES) {
  const p = path.join(PUBLIC, f);
  if (!fs.existsSync(p)) { console.log('✗ fichier manquant :', f); total += 1; continue; }
  const html = fs.readFileSync(p, 'utf8');
  const found = [...html.matchAll(RE)];
  found.forEach((m) => { todo[m[1]] += 1; });
  total += found.length;
  console.log((found.length ? '⚠ ' : '✓ ') + f + ' — ' + found.length + ' champ(s) restant(s)');
  found.slice(0, 40).forEach((m) => console.log('    ' + m[0].replace(/<[^>]+>/g, '').slice(0, 110)));
}
console.log('\nRésumé : ' + todo['À COMPLÉTER'] + ' à compléter, ' + todo['À CONFIRMER'] + ' à confirmer, ' + todo['À VALIDER'] + ' à faire valider.');
if (total && strict) { console.error('✗ Documents légaux incomplets : ne pas mettre en ligne.'); process.exit(1); }
if (!total) console.log('✓ Aucun champ restant.');
