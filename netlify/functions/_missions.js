'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// Noria — « Mes missions » : grille des packs, statuts et règles (source de
// vérité serveur). Utilisé par missions.js et par _payments.js (paiement).
// Toute modification de prix se fait ICI.
// ═══════════════════════════════════════════════════════════════════════════

// Packs à prix fixe (FCFA, forfait « Gratuit »). Limites visibles pour l'étudiant.
const PACKS = Object.freeze({
  collecte: Object.freeze({
    label: 'Collecte', prixFCFA: 6000, maxVariables: 20, tests: 0, revisions: 1, relances: 1, seance: false,
    resume: 'Lien et QR, suivi de la collecte, 1 relance, export des données, 1 révision',
    collecte: true, analyse: false,
  }),
  analyse: Object.freeze({
    label: 'Analyse seule', prixFCFA: 12000, maxVariables: 20, tests: 3, revisions: 1, relances: 0, seance: false,
    resume: 'Jusqu’à 3 tests, rapport avec discussion, conclusion et recommandations en projet à adapter, 1 révision',
    collecte: false, analyse: true,
  }),
  memoire: Object.freeze({
    label: 'Mémoire', prixFCFA: 22000, maxVariables: 20, tests: 3, revisions: 1, relances: 1, seance: false,
    resume: 'Collecte + Analyse',
    collecte: true, analyse: true,
  }),
});

// Remise du forfait annuel sur le prix du pack (jamais cumulée avec un tarif de lancement).
const REMISE_FORFAIT = Object.freeze({ standard: 0.05, avance: 0.10, professionnel: 0.15, premium: 0.20 });

// Supplément indicatif au-delà de la limite de variables (facturé par l'équipe, pas automatiquement).
const SUPPLEMENT_10_VARIABLES = 3000;
const MAX_VARIABLES_FORM = 80;

// Statuts. Libellé court affiché à l'étudiant.
const STATUTS = Object.freeze({
  attente_paiement: 'En attente de paiement',
  payee: 'Payé',
  formulaire_recu: 'Demande reçue',
  assignee: 'Prise en charge',
  collecte: 'Collecte en cours',
  en_cours: 'En cours',
  livree: 'Livré',
  revision: 'Révision demandée',
  cloturee: 'Clôturée',
});

const CHARTE_VERSION = '2026-12';
const CHARTE = Object.freeze([
  'Je ne remets aucun argent ni cadeau à l’analyste : tout paiement passe par Noria.',
  'Je ne cherche pas à contacter l’analyste en dehors de Noria.',
  'Les données fournies sont réelles et anonymisées ; je n’attends aucune donnée inventée.',
  'Je comprends que la discussion, la conclusion et les recommandations sont des projets à adapter ; je reste responsable de mon travail.',
  'Je donne mes objectifs et mes sources ; l’analyste ne cite aucune référence qu’il n’a pas vérifiée.',
]);

function round100(n) { return Math.round(n / 100) * 100; }

/** Supplément pour un nombre de variables donné (3 000 FCFA par tranche de 10 au-delà de la limite du pack). */
function supplementFor(packKey, nVars) {
  const p = PACKS[packKey];
  if (!p || !Number.isFinite(nVars) || nVars <= p.maxVariables) return 0;
  return Math.ceil((nVars - p.maxVariables) / 10) * SUPPLEMENT_10_VARIABLES;
}

/** Prix à payer : (prix du pack + supplément selon les variables) moins la remise du forfait. */
function priceFor(packKey, plan, nVars) {
  const p = PACKS[packKey];
  if (!p) return null;
  const pct = REMISE_FORFAIT[plan] || 0;
  const supplement = supplementFor(packKey, Number(nVars) || 0);
  const final = Math.max(0, round100((p.prixFCFA + supplement) * (1 - pct)));
  return { base: p.prixFCFA, supplement, remisePct: Math.round(pct * 100), prix: final };
}

// Échanges interdits dans le fil : numéros de téléphone, moyens de paiement, messageries externes.
const CONTACT_RE = /(\+?\d[\d\s.\-]{7,}\d)|\b(whats?app|telegram|momo|mobile\s*money|orange\s*money|mtn|virement|paypal)\b|[a-z0-9._-]+@[a-z0-9-]+\.[a-z]{2,}/i;
// Détection renforcée : on teste aussi une version « aplatie » du texte (sans accents, séparateurs retirés, leetspeak
// ramené en lettres) pour attraper « w.h.a.t.s.a.p.p », « t3l3gram », « m o m o », ou un numéro écrit « 6 9 0-12 . 34 56 ».
const LONG_KEYWORDS_FLAT = /(whatsapp|whatsap|telegram|messenger|instagram|facebook|mobilemoney|orangemoney|paypal|virement|westernunion|moneygram|momo)/;
const SHORT_KEYWORDS_WORD = /(?:^|[^a-z0-9])(momo|mtn|iban|rib)(?:[^a-z0-9]|$)/;
const DIGIT_WORDS = /\b(z[ée]ro|un|deux|trois|quatre|cinq|six|sept|huit|neuf|dix)\b/g;
function flatten(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/@/g, 'a')
    .replace(/[^a-z]/g, '');
}
function looksLikeContactOrMoney(text) {
  const raw = String(text || '');
  if (CONTACT_RE.test(raw)) return true;
  // Numéro dont les chiffres sont séparés par des symboles, espaces ou retours à la ligne.
  if (/(?:\d[\s.\-_\/()·•*,;:|]{0,3}){9,}/.test(raw)) return true;
  const norm = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (SHORT_KEYWORDS_WORD.test(norm)) return true;
  if (LONG_KEYWORDS_FLAT.test(flatten(raw))) return true;
  // Numéro « épelé » en toutes lettres (≥ 6 chiffres-mots dans le message).
  const dw = norm.match(DIGIT_WORDS);
  if (dw && dw.length >= 6) return true;
  return false;
}

module.exports = {
  PACKS, REMISE_FORFAIT, STATUTS, CHARTE, CHARTE_VERSION, SUPPLEMENT_10_VARIABLES, MAX_VARIABLES_FORM,
  priceFor, supplementFor, looksLikeContactOrMoney,
};

// AJOUT — Séance de 20 à 30 minutes (pack Mémoire) : règles affichées à l'étudiant et à l'analyste.
module.exports.SEANCE_DUREE_MIN = 20;
module.exports.SEANCE_DUREE_MAX = 30;
module.exports.SEANCE_REGLES = Object.freeze([
  'Une seule séance de 20 à 30 minutes, incluse dans le pack Mémoire.',
  'Format : audio avec partage d’écran ; la vidéo est facultative.',
  'Le lien est fourni par Noria dans cet espace : aucun numéro de téléphone n’est échangé.',
  'Aucun enregistrement sans l’accord des deux parties ; un résumé écrit est déposé dans le fil après la séance.',
  'Un seul report est possible. En cas de nouvelle absence, la séance est considérée comme utilisée.',
]);
