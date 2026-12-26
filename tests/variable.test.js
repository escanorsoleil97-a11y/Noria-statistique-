// Choix de la variable dépendante : fonction serveur avec IA simulée (aucun réseau).
const Module = require('module');
const path = require('path');
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'firebase-admin') return { apps: [1], firestore: () => ({}), auth: () => ({ verifyIdToken: async () => ({ uid: 'u1' }) }) };
  if (req === './_security') return { rateLimitDurable: async () => true };
  return load.call(this, req, ...rest);
};
process.env.DEEPSEEK_KEY = 'test';
let answers = [], prompts = [];
global.fetch = async (url, opt) => {
  const a = answers.shift();
  if (a === undefined) return { ok: false, json: async () => ({ error: { message: 'panne' } }) };
  prompts.push(JSON.parse(opt.body).messages[0].content);
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(a) } }] }) };
};
const { handler } = require(path.join(__dirname, '..', 'netlify', 'functions', 'suggestVariable.js'));

const names = ['Automédication', 'Femmes enceintes suivies en CPN', 'Score', 'Matricule'];
const vars = ['1. "Automédication" [qualitative] — 2 modalités, 0.0% manquants',
  '2. "Femmes enceintes suivies en CPN" [qualitative] — 2 modalités, 0.0% manquants',
  '3. "Score" [quantitative] — valeurs numériques, 55.0% manquants',
  '4. "Matricule" [qualitative] — 200 modalités, 0.0% manquants'].join('\n');
let ko = 0;
const check = (label, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + label); if (!ok) ko++; };
const call = async (list, context = 'biv') => {
  answers = list; prompts = [];
  const r = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer x' }, body: JSON.stringify({
    theme: "Facteurs associés à l'automédication chez les femmes enceintes", generalObjective: 'OBJ-GENERAL', specificObjectives: 'OBJ-SPECIFIQUE',
    context, needType: 'any', varsExactes: vars, variableNames: names }) });
  return JSON.parse(r.body);
};
const prop = (vd, extra) => Object.assign({ variable_dependante: vd, confiance: 'elevee', justification: 'j', variables_independantes_suggerees: [] }, extra);

(async () => {
  let d = await call([prop('Automédication', { variables_independantes_suggerees: ['Matricule', 'Score', 'Inconnue', 'Automédication'] })]);
  check('proposition valide conservée', d.statut === 'proposee' && d.variable_dependante === 'Automédication');
  check('VI nettoyées', JSON.stringify(d.variables_independantes_suggerees) === '["Score"]');
  check('objectifs transmis à l’IA', prompts[0].includes('OBJ-GENERAL') && prompts[0].includes('OBJ-SPECIFIQUE'));
  d = await call([]);
  check('IA en panne : aucune variable imposée', d.statut === 'indisponible' && d.variable_dependante === null);
  d = await call([prop(null)]);
  check('aucune variable adaptée : pas de substitut', d.statut === 'aucune' && d.variable_dependante === null);
  d = await call([prop('Inventée'), prop('Automédication')]);
  check('nom inexact : seconde tentative', d.variable_dependante === 'Automédication');
  d = await call([prop('Inventée'), prop('Inventée')]);
  check('nom inexact deux fois : rien', d.variable_dependante === null);
  d = await call([prop('Matricule')]);
  check('identifiant écarté', d.variable_dependante === null);
  d = await call([prop('Score')], 'reg');
  check('données manquantes : signalées, pas de remplacement', d.variable_dependante === 'Score' && d.avertissements.some(a => a.includes('55')));
  d = await call([prop('Automédication', { confiance: '?' })]);
  check('confiance non affirmée = faible', d.confiance === 'faible');
  process.exit(ko ? 1 : 0);
})();
