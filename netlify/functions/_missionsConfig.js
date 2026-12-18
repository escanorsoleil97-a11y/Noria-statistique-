'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// Noria — Réglages admin de « Mes missions » (source de vérité serveur).
// Document Firestore : config/missions  (lecture/écriture réservées à l'Admin SDK).
//   enabled      : service ouvert aux étudiants (false par défaut : l'admin l'active)
//   maxActive    : nombre maximal de missions payées en cours de traitement (anti-saturation)
//   memoireVideo : propose la vidéo offerte (facultative) dans le pack Mémoire
//   memoirePptx  : propose le PowerPoint offert (facultatif) dans le pack Mémoire
//   coachVisible : affiche l'accès « Coach Étudiant » (accueil + menu) aux étudiants
// ═══════════════════════════════════════════════════════════════════════════

/** Statuts qui comptent comme « en cours de traitement » (payée, pas encore livrée ni clôturée). */
const OPEN_STATUSES = ['payee', 'formulaire_recu', 'assignee', 'en_cours', 'collecte', 'revision'];
const DEFAULT_MAX_ACTIVE = 20;
const MAX_ACTIVE_LIMIT = 500;

let _cache = null, _cacheAt = 0;

function clampMax(v) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return DEFAULT_MAX_ACTIVE;
  return Math.min(MAX_ACTIVE_LIMIT, Math.max(1, n));
}

async function getConfig(db, force) {
  if (!force && _cache && Date.now() - _cacheAt < 15000) return _cache;
  const s = await db.collection('config').doc('missions').get();
  const d = s.exists ? s.data() : {};
  _cache = {
    enabled: d.enabled === true,
    maxActive: clampMax(d.maxActive),
    memoireVideo: d.memoireVideo !== false,
    memoirePptx: d.memoirePptx !== false,
    coachVisible: d.coachVisible !== false,
  };
  _cacheAt = Date.now();
  return _cache;
}

async function saveConfig(db, input, byUid) {
  const c = input && typeof input === 'object' ? input : {};
  const next = {
    enabled: c.enabled === true,
    maxActive: clampMax(c.maxActive),
    memoireVideo: c.memoireVideo === true,
    memoirePptx: c.memoirePptx === true,
    coachVisible: c.coachVisible !== false,
    updatedAt: new Date().toISOString(),
    updatedBy: byUid || null,
  };
  await db.collection('config').doc('missions').set(next, { merge: true });
  _cache = null;
  return getConfig(db, true);
}

async function activeCount(db) {
  const s = await db.collection('missions').where('status', 'in', OPEN_STATUSES).select().limit(MAX_ACTIVE_LIMIT + 100).get();
  return s.size;
}

/** { cfg, active, open, full } — « open » = service activé ET capacité non atteinte. */
async function state(db) {
  const cfg = await getConfig(db);
  const active = await activeCount(db);
  const full = active >= cfg.maxActive;
  return { cfg, active, full, open: cfg.enabled && !full };
}

module.exports = { OPEN_STATUSES, getConfig, saveConfig, activeCount, state };
