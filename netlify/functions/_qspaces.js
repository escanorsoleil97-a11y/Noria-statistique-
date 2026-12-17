'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — contrôle d'accès SERVEUR aux espaces métier (commercial / pharmacy / bulletins).
// Reprend la règle du front (index.html : isSpaceActivated + EXTRA) :
//   admin  → accès ; users.spaces[espace] === false → bloqué ;
//   users.spaces[espace] === true, OU forfait ∈ {professionnel, premium, institution},
//   OU forfait « établissement » dédié (sante : pharmacie / centre_sante / hopital_district,
//   institution : ecole) → accès.
// Le forfait est l'effectif (un forfait expiré vaut « gratuit », cf. _pricing.effectivePlan).
// ══════════════════════════════════════════════════════════════════════════════
const sec = require('./_security');
const { effectivePlan } = require('./_pricing');

/** Instance « Gestion commerciale » → espace. 0 = Business, 1/2/4 = Santé, 3 = Établissement. */
const SPACE_OF_INSTANCE = Object.freeze({ '0': 'business', '1': 'sante', '2': 'sante', '3': 'institution', '4': 'sante' });
const PLANS_ALL = ['professionnel', 'premium', 'institution'];
const PLANS_EXTRA = { sante: ['pharmacie', 'centre_sante', 'hopital_district'], institution: ['ecole'] };

function spaceError(space) {
  const e = new Error('Cet espace n’est pas activé pour votre compte. Activez un forfait compatible ou contactez l’administration.');
  e.status = 403;
  e.code = 'space_required';
  e.space = space;
  return e;
}

/** Lève une erreur 403 { code:'space_required' } si l'espace n'est pas accessible. */
async function requireSpace(db, uid, decoded, space) {
  if (sec.isAdmin(decoded)) return;
  const snap = await db.collection('users').doc(uid).get();
  const u = snap.exists ? (snap.data() || {}) : {};
  if (String(u.role || '') === 'admin') return;
  const spaces = (u.spaces && typeof u.spaces === 'object') ? u.spaces : {};
  if (typeof spaces[space] === 'boolean') {
    if (spaces[space]) return;
    throw spaceError(space); // bloqué explicitement par l'administration
  }
  const plan = effectivePlan(u);
  if (PLANS_ALL.includes(plan) || (PLANS_EXTRA[space] || []).includes(plan)) return;
  throw spaceError(space);
}

module.exports = { requireSpace, SPACE_OF_INSTANCE, spaceError };
