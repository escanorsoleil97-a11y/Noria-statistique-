'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — grille tarifaire UNIQUE (source de vérité côté serveur).
// Utilisée par le paiement en ligne (EasyTransact), les liens d'upgrade et
// l'administration. Les prix sont ceux affichés sur la page « Abonnement ».
// Toute modification de prix se fait ICI (et dans l'affichage de index.html).
// ══════════════════════════════════════════════════════════════════════════════

const PLAN_CONFIG = Object.freeze({
  standard:      Object.freeze({ label: 'Standard',      icon: '🥉', credits: 100,  prixFCFA: 10000, dureeJours: 365 }),
  avance:        Object.freeze({ label: 'Avancé',        icon: '🆕', credits: 250,  prixFCFA: 18000, dureeJours: 365 }),
  professionnel: Object.freeze({ label: 'Professionnel', icon: '🥈', credits: 500,  prixFCFA: 25000, dureeJours: 365 }),
  premium:       Object.freeze({ label: 'Premium',       icon: '🥇', credits: 2000, prixFCFA: 50000, dureeJours: 365 }),
});

// Ordre des paliers individuels (du plus bas au plus haut).
const PLAN_ORDER = Object.freeze(['gratuit', 'standard', 'avance', 'professionnel', 'premium']);

// Forfaits « établissement » : attribués par l'administration, jamais achetés
// en ligne comme forfait individuel. Un compte établissement actif ne peut pas
// être rétrogradé par un achat individuel.
const ESTABLISHMENT_PLANS = Object.freeze(['institution', 'ecole', 'hopital_district', 'centre_sante', 'pharmacie']);

// Stock de chimis des forfaits « établissement » attribués par l'administration
// (l'institution, elle, vaut nbComptes × INSTITUTION.creditsParCompte).
const ESTABLISHMENT_STOCK = Object.freeze({
  ecole: 500, hopital_district: 2000, centre_sante: 500, pharmacie: 500,
});

// Institution : tarif dégressif par compte, 5 comptes minimum, 2 000 chimis/compte.
const INSTITUTION = Object.freeze({
  label: 'Institution',
  icon: '🏛️',
  minComptes: 5,
  maxComptes: 5000,
  creditsParCompte: 2000,
  dureeJours: 365,
  tiers: Object.freeze([
    Object.freeze({ minComptes: 50, prixParCompte: 10000 }),
    Object.freeze({ minComptes: 20, prixParCompte: 14000 }),
    Object.freeze({ minComptes: 5,  prixParCompte: 18000 }),
  ]),
});

// Packs de chimis additionnels (réservés aux forfaits payants actifs).
const CREDIT_PACKS = Object.freeze({
  mini:             Object.freeze({ label: 'Pack Mini',     credits: 50,  prixFCFA: 2500 }),
  standard_credits: Object.freeze({ label: 'Pack Standard', credits: 150, prixFCFA: 6000 }),
  gros:             Object.freeze({ label: 'Pack Gros',     credits: 400, prixFCFA: 14000 }),
});

/**
 * Prix par compte Institution. `promoParCompte` (optionnel) est un prix promotionnel PAR COMPTE :
 * il n'est appliqué que s'il est inférieur au tarif dégressif (une promo ne renchérit jamais).
 */
function institutionPricePerAccount(nbComptes, promoParCompte) {
  const n = Number(nbComptes);
  if (!Number.isInteger(n) || n < INSTITUTION.minComptes || n > INSTITUTION.maxComptes) return null;
  let ppc = null;
  for (const tier of INSTITUTION.tiers) if (n >= tier.minComptes) { ppc = tier.prixParCompte; break; }
  if (ppc == null) return null;
  const promo = Number(promoParCompte);
  if (promoParCompte != null && promoParCompte !== '' && Number.isFinite(promo) && promo >= 0 && promo < ppc) return Math.round(promo);
  return ppc;
}

/** Stock de chimis attribué à l'activation d'un forfait (null si inconnu). */
function planStock(plan, nbComptes) {
  if (plan === 'institution') {
    const n = Number(nbComptes);
    return Number.isInteger(n) && n >= INSTITUTION.minComptes && n <= INSTITUTION.maxComptes ? n * INSTITUTION.creditsParCompte : null;
  }
  if (PLAN_CONFIG[plan]) return PLAN_CONFIG[plan].credits;
  if (ESTABLISHMENT_STOCK[plan] != null) return ESTABLISHMENT_STOCK[plan];
  return null;
}

/** Durée (jours) d'un forfait. */
function planDuration(plan) {
  if (plan === 'institution') return INSTITUTION.dureeJours;
  return (PLAN_CONFIG[plan] && PLAN_CONFIG[plan].dureeJours) || 365;
}

function planRank(plan) {
  const i = PLAN_ORDER.indexOf(String(plan || 'gratuit'));
  return i < 0 ? -1 : i;
}

function isPaidIndividualPlan(plan) {
  return Object.prototype.hasOwnProperty.call(PLAN_CONFIG, String(plan || ''));
}

/** Un forfait payant est « actif » s'il n'est pas gratuit et que son expiration est future (ou absente). */
function isPlanActive(userData, now = Date.now()) {
  const plan = String((userData && userData.plan) || 'gratuit');
  if (plan === 'gratuit') return false;
  const exp = userData && userData.planExpiry ? new Date(userData.planExpiry).getTime() : NaN;
  if (!userData || !userData.planExpiry) return true; // forfait sans date (attribué par l'admin) : considéré actif
  return Number.isFinite(exp) && exp > now;
}

/** Plan effectivement en vigueur : un forfait expiré vaut « gratuit ». */
function effectivePlan(userData, now = Date.now()) {
  return isPlanActive(userData, now) ? String(userData.plan) : 'gratuit';
}

/**
 * Options d'upgrade (lien admin) : paliers individuels strictement supérieurs
 * au palier effectif, au prix DIFFÉRENTIEL plein.
 * RÈGLE PROMO : prixDiff = (prix de la cible, promotionnel s'il y en a une active
 * dans `promoPrices`, sinon catalogue) − (prix CATALOGUE du palier actuel), jamais < 0.
 * Un palier dont le différentiel est nul n'est pas proposé.
 */
function upgradeOptions(userData, now = Date.now(), promoPrices) {
  const current = effectivePlan(userData, now);
  if (ESTABLISHMENT_PLANS.includes(current)) return { current, options: [] };
  const currentIdx = planRank(current);
  const currentPrix = (PLAN_CONFIG[current] && PLAN_CONFIG[current].prixFCFA) || 0;
  const options = PLAN_ORDER
    .filter((p, idx) => p !== 'gratuit' && idx > currentIdx)
    .map((p) => ({
      plan: p,
      label: PLAN_CONFIG[p].label,
      credits: PLAN_CONFIG[p].credits,
      prixDiff: Math.max(0, ((promoPrices && Number.isFinite(Number(promoPrices[p])) && promoPrices[p] !== null && Number(promoPrices[p]) >= 0)
        ? Math.round(Number(promoPrices[p])) : PLAN_CONFIG[p].prixFCFA) - currentPrix),
    }))
    .filter((o) => o.prixDiff > 0);
  return { current, options };
}

// Bonus de parrainage (programme « code parrain »). Le bonus parrain vaut ~10 % du prix
// du forfait (1 000 / 1 800 / 2 500 / 5 000) ; le bonus filleul est interpolé entre
// Standard (5) et Professionnel (15) pour Avancé (10).
const REFERRAL_BONUS = Object.freeze({
  standard:      Object.freeze({ parrain: 1000,  filleul: 5 }),
  avance:        Object.freeze({ parrain: 1800,  filleul: 10 }),
  professionnel: Object.freeze({ parrain: 2500,  filleul: 15 }),
  premium:       Object.freeze({ parrain: 5000,  filleul: 50 }),
  institution:   Object.freeze({ parrain: 10000, filleul: 100 }),
});

module.exports = {
  PLAN_CONFIG, PLAN_ORDER, ESTABLISHMENT_PLANS, ESTABLISHMENT_STOCK, INSTITUTION, CREDIT_PACKS, REFERRAL_BONUS,
  institutionPricePerAccount, planStock, planDuration, planRank, isPaidIndividualPlan, isPlanActive, effectivePlan, upgradeOptions,
};
