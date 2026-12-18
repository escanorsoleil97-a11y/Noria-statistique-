'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — logique « chimis IA » UNIQUE (débit, renouvellement gratuit, expiration,
// grilles de coûts, jetons de débit « aiCharges », remboursement, parrainage).
// Utilisée par useAICredit, proxy, generateAcademicText, analyzeDocument,
// searchReferences, lireEpreuvePDF, commercialAI, mediaAccess.
//
// MODÈLE DE SÉCURITÉ
//  • debit() crée, DANS la même transaction que le débit, un document
//    aiCharges/{chargeId} {uid, actionType, cost, expiresAtMs, maxProxyCalls,
//    maxPromptChars, calls, successes, failures, inflight, refunded…}.
//  • Le proxy IA refuse toute requête sans chargeId valide (reserveProxyCall) et
//    écrit le résultat (succès/échec) SUR CE JETON (recordResult).
//  • Le remboursement (refundCharge) est lié à ce jeton : une seule fois, jamais
//    après un succès, seulement si aucun appel n'est en cours.
//  • Les chimis offerts par lien (chimiGrants) sont consommés en premier (par date
//    d'expiration), `remaining` est décrémenté dans la même transaction : à
//    l'expiration on ne reprend que la part NON dépensée.
//  • Une expiration de forfait est PERSISTÉE (la transaction n'est jamais annulée
//    par un throw) ; l'appelant répond ensuite 402 plan_expired.
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const pricing = require('./_pricing');
const sec = require('./_security');

const FREE_MONTHLY_CREDITS = 10;
const MS_30_DAYS = 30 * 24 * 60 * 60 * 1000;
const CHARGE_TTL_MS = 15 * 60 * 1000;          // validité d'un jeton pour le proxy
const REFUND_WINDOW_MS = 60 * 60 * 1000;       // fenêtre de remboursement côté client
const INFLIGHT_STALE_MS = 45 * 1000;           // un appel « en cours » plus vieux est considéré mort
const PROMPT_HARD_MAX = 40000;
const CONT_EXTRA_CHARS = 24000;                // une reprise (cont) contient le prompt + le texte déjà écrit
const MAX_CONT = 5;
const DEFAULT_PROXY_CALLS = 12;                // cascade (≤6 fournisseurs) + reprises (≤5)
const REFERRAL_CHIMI_BONUS = 5;

const ESTAB = new Set(pricing.ESTABLISHMENT_PLANS);
const ANNUAL_STOCK = (() => {
  const s = {};
  for (const [k, v] of Object.entries(pricing.PLAN_CONFIG)) s[k] = v.credits;
  for (const k of pricing.ESTABLISHMENT_PLANS) s[k] = pricing.INSTITUTION.creditsParCompte;
  return Object.freeze(s);
})();

const getDb = () => admin.firestore();
const FV = () => admin.firestore.FieldValue;

/** Rang d'un forfait pour les accès : un forfait « établissement » a tout ; inconnu = gratuit. */
function rankOf(plan) {
  if (ESTAB.has(String(plan))) return 99;
  return Math.max(0, pricing.planRank(plan));
}
const PLAN_LABEL = (p) => (pricing.PLAN_CONFIG[p] && pricing.PLAN_CONFIG[p].label) || p;

// ══════════════════════════════════════════════════════════════════════════════
// GRILLE DES ACTIONS (coût, forfait minimum, plafond de prompt) — décidée par le serveur
// ══════════════════════════════════════════════════════════════════════════════
const LEVEL_COSTS = { court: 1, moyen: 2, detaille: 3, publication: 4 };
const INTERP_CAPS = { court: 16000, moyen: 20000, detaille: 28000, publication: 36000 };
const QUESTION_COSTS = { 10: 2, 15: 3, 20: 5 };
const RESUME_COSTS = {
  cours:     { court: 2, moyen: 3, grand: 5 },
  protocole: { court: 3, moyen: 5, grand: 8 },
  memoire:   { court: 5, moyen: 8, grand: 12 },
};
// Assistant Espace Étudiant : le palier (donc le prix) fixe aussi le plafond de prompt accepté par le proxy.
const ASSISTANT_FILE_TIERS = [
  { max: 4000,     cost: 4, cap: 14000 },
  { max: 10000,    cost: 6, cap: 22000 },
  { max: Infinity, cost: 8, cap: 36000 },
];
// Forfait minimum par fonctionnalité — MIROIR de TAB_LOCK_MAP / PLANS_CONFIG du front :
// discussion/conclusion = standard · protocole = avance · ppt/mémoire = professionnel.
const AI_ACTIONS = ['interpretation', 'powerpoint', 'discussion', 'variables', 'variables_protocole', 'assistant',
  'simulation', 'examen', 'resume', 'protocole_aide', 'theme_suggest', 'memoire_aide', 'memoire_section'];

/**
 * Traduit la demande du client en {actionType, cost, minPlan, maxPromptChars, maxProxyCalls}.
 * Le client ne fournit jamais un montant : seulement des clés d'une table fermée. Renvoie null si inconnu.
 */
function resolveAction(b) {
  const x = b || {};
  const t = x.actionType === undefined || x.actionType === null || x.actionType === '' ? 'interpretation' : String(x.actionType);
  const mk = (cost, cap, minPlan = null, calls = DEFAULT_PROXY_CALLS) => ({ actionType: t, cost, minPlan, maxPromptChars: cap, maxProxyCalls: calls });
  switch (t) {
    case 'powerpoint':          return mk(10, 40000, 'professionnel');
    case 'discussion':          return mk(5, 30000, 'standard');
    case 'variables':           return mk(1, 12000);
    case 'variables_protocole': return mk(3, 24000);
    case 'protocole_aide':      return mk(1, 12000, 'avance');
    case 'theme_suggest':       return mk(1, 6000);
    case 'memoire_aide':        return mk(1, 12000, 'professionnel');
    case 'memoire_section':     return mk(3, 30000, 'professionnel');
    case 'assistant': {
      if (x.hasFile === true) {
        const fc = Math.max(0, Number(x.fileChars) || 0);
        const tier = ASSISTANT_FILE_TIERS.find(z => fc <= z.max) || ASSISTANT_FILE_TIERS[ASSISTANT_FILE_TIERS.length - 1];
        return mk(tier.cost, tier.cap);
      }
      return mk(2, 10000);
    }
    case 'simulation':
    case 'examen': {
      const n = [10, 15, 20].includes(Number(x.count)) ? Number(x.count) : 10;
      return mk(QUESTION_COSTS[n], 20000);
    }
    case 'resume': {
      const rt = RESUME_COSTS[x.resumeType] ? x.resumeType : 'cours';
      const lvl = ['court', 'moyen', 'grand'].includes(x.level) ? x.level : 'moyen';
      return mk(RESUME_COSTS[rt][lvl], 36000);
    }
    case 'interpretation': {
      const lvl = LEVEL_COSTS[x.level] ? x.level : 'court';
      // detaille = Standard (ai_detaille) · publication = Professionnel ; moyen n'est ouvert à aucun forfait côté front, on ne le durcit pas.
      const minPlan = lvl === 'detaille' ? 'standard' : lvl === 'publication' ? 'professionnel' : null;
      return mk(LEVEL_COSTS[lvl], INTERP_CAPS[lvl], minPlan);
    }
    default: return null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// CALCUL PUR D'UNE DÉPENSE (reclaim des lots expirés, renouvellement gratuit, FIFO des lots)
// ══════════════════════════════════════════════════════════════════════════════
/**
 * @param data      document users/{uid}
 * @param grantDocs documents chimiGrants (uid == X, remaining > 0) lus DANS la transaction
 * Renvoie {credits, grantWrites:[[id,{remaining}]], updates, used:[{id,amount}], dirty, insufficient}
 */
function computeSpend(data, grantDocs, cost, now) {
  const plan = String(data.plan || 'gratuit');
  let credits = Number(data.credits ?? 0); if (!Number.isFinite(credits)) credits = 0;
  const grantWrites = [], used = [], updates = {};
  let dirty = false;

  const expired = [], active = [];
  for (const d of grantDocs || []) {
    const g = d.data(); const rem = Number(g.remaining) || 0; if (rem <= 0) continue;
    const exp = new Date(g.expiresAt).getTime();
    (Number.isFinite(exp) && exp < now ? expired : active).push({ id: d.id, rem, exp: Number.isFinite(exp) ? exp : Infinity });
  }
  // Reprise des lots expirés : UNIQUEMENT la part non dépensée (remaining), bornée par le solde.
  for (const g of expired) {
    const take = Math.min(g.rem, Math.max(0, credits));
    if (take > 0) { credits -= take; dirty = true; }
    grantWrites.push([g.id, { remaining: 0 }]);
  }
  // Renouvellement mensuel gratuit : ne JAMAIS écraser un solde plus élevé.
  if (plan === 'gratuit') {
    const lastRenew = data.lastFreeCreditAt ? new Date(data.lastFreeCreditAt).getTime() : 0;
    if (now - lastRenew >= MS_30_DAYS) {
      credits = Math.max(credits, FREE_MONTHLY_CREDITS);
      updates.lastFreeCreditAt = new Date(now).toISOString();
      dirty = true;
    }
  }
  if (credits < cost) return { credits, grantWrites, updates, used, dirty, insufficient: true };

  // Consommation : lots actifs d'abord (expiration la plus proche en premier), puis solde « propre ».
  active.sort((a, b) => a.exp - b.exp);
  let rem = cost;
  for (const g of active) {
    if (rem <= 0) break;
    const take = Math.min(g.rem, rem);
    grantWrites.push([g.id, { remaining: g.rem - take }]);
    used.push({ id: g.id, amount: take });
    rem -= take;
  }
  credits -= cost;
  return { credits, grantWrites, updates, used, dirty: true, insufficient: false };
}

function failBody(r) {
  const body = { error: r.code, code: r.code, message: r.message };
  if (r.credits !== undefined) body.credits = r.credits;
  if (r.required) body.required = r.required;
  return { status: r.status || 500, body };
}

// ══════════════════════════════════════════════════════════════════════════════
// DÉBIT
// ══════════════════════════════════════════════════════════════════════════════
/**
 * o: { cost, actionType, minPlan, purpose:'proxy'|'direct', maxProxyCalls, maxPromptChars,
 *      minGapMs, allowTrial, trialField, planRequiredStatus, planRequiredMessage, noCharge }
 * Renvoie {ok:true, chargeId, creditsRestants, expiresAt…} ou {ok:false, status, code, message…}.
 * Ne lève jamais pour une erreur « métier » ; la rétrogradation d'un forfait expiré est validée.
 */
async function debit(uid, o) {
  const db = getDb();
  const userRef = db.collection('users').doc(uid);
  const chargeRef = o.noCharge ? null : db.collection('aiCharges').doc();
  const cost = o.cost;
  const trialField = o.trialField || 'academicTextTrialUsed';

  const r = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) return { fail: { status: 404, code: 'user_not_found', message: 'Utilisateur introuvable' } };
    const data = snap.data();
    const now = Date.now();

    if (o.minGapMs) {
      const last = data.lastAICallAt ? new Date(data.lastAICallAt).getTime() : 0;
      if (now - last < o.minGapMs) return { fail: { status: 429, code: 'ratelimit', message: 'Trop de requêtes — attendez quelques secondes' } };
    }

    // Expiration : on PERSISTE la rétrogradation (aucun throw) puis on répond plan_expired.
    const plan = String(data.plan || 'gratuit');
    if (plan !== 'gratuit' && !pricing.isPlanActive(data, now)) {
      tx.update(userRef, { plan: 'gratuit', planExpiry: null });
      return { fail: { status: 402, code: 'plan_expired', message: 'Votre abonnement a expiré. Veuillez renouveler.' } };
    }

    // Accès par forfait (miroir du front) — avec essai gratuit à vie optionnel.
    let trial = false;
    if (o.minPlan && rankOf(plan) < rankOf(o.minPlan)) {
      if (o.allowTrial && !data[trialField]) trial = true;
      else return { fail: {
        status: o.planRequiredStatus || 403, code: 'plan_required', required: o.minPlan,
        message: o.planRequiredMessage || `Cette fonctionnalité nécessite le forfait ${PLAN_LABEL(o.minPlan)} ou supérieur.`,
      } };
    }

    // Un seul filtre d'égalité (index automatique) : l'ancienne requête uid == + remaining > 0
    // exigeait un index composite Firestore, et son absence faisait échouer tout le débit (HTTP 500).
    const gSnap = await tx.get(getDb().collection('chimiGrants').where('uid', '==', uid));
    const gDocs = gSnap.docs.filter(d => Number((d.data() || {}).remaining) > 0);
    const sp = computeSpend(data, gDocs, cost, now);
    const applyGrants = () => sp.grantWrites.forEach(([id, upd]) => tx.update(getDb().collection('chimiGrants').doc(id), upd));

    if (sp.insufficient) {
      if (sp.dirty) { applyGrants(); tx.update(userRef, { ...sp.updates, credits: sp.credits }); }
      return { fail: { status: 402, code: 'insufficient', credits: sp.credits, message: 'Chimis insuffisants' } };
    }

    // Alerte comportementale : conso sur 48 h (sans blocage).
    const cutoff48h = now - 48 * 60 * 60 * 1000;
    let usageLog = (Array.isArray(data.usageLog) ? data.usageLog : []).filter(e => e && e.ts >= cutoff48h);
    usageLog.push({ ts: now, cost });
    usageLog = usageLog.slice(-60);
    const usage48h = usageLog.reduce((s, e) => s + (e.cost || 0), 0);
    const stock = ANNUAL_STOCK[plan];
    const shouldAlert = !!stock && usage48h >= stock * 0.4;
    const lastAlertAt = data.lastUsageAlertAt ? new Date(data.lastUsageAlertAt).getTime() : 0;
    const alertNow = shouldAlert && now - lastAlertAt > 24 * 60 * 60 * 1000;

    applyGrants();
    const upd = { ...sp.updates, credits: sp.credits, lastAICallAt: new Date(now).toISOString(), usageLog };
    if (alertNow) upd.lastUsageAlertAt = new Date(now).toISOString();
    if (trial) { upd[trialField] = true; upd[trialField + 'At'] = new Date(now).toISOString(); }
    tx.update(userRef, upd);

    if (chargeRef) {
      tx.set(chargeRef, {
        uid, actionType: o.actionType || '', cost, purpose: o.purpose || 'direct',
        createdAt: now, ts: now, expiresAtMs: now + CHARGE_TTL_MS, expireAt: new Date(now + 7 * 24 * 3600 * 1000),
        maxProxyCalls: o.maxProxyCalls || 0, maxPromptChars: o.maxPromptChars || 0,
        calls: 0, contCalls: 0, successes: 0, failures: 0, inflight: 0, lastCallAt: 0,
        refunded: false, status: 'issued', trial, trialField: trial ? trialField : '',
        grantsUsed: sp.used,
      });
    }
    return { ok: true, creditsRestants: sp.credits, chargeId: chargeRef ? chargeRef.id : '', expiresAt: now + CHARGE_TTL_MS,
      alert: alertNow ? { email: data.email || '', usage48h, stock } : null };
  });

  if (r.fail) return { ok: false, ...r.fail };
  if (r.alert) {
    try {
      await db.collection('alerts').add({ uid, email: r.alert.email, type: 'usage_burst',
        detail: `${r.alert.usage48h}/${r.alert.stock} chimis consommés en 48h`, createdAt: new Date().toISOString() });
    } catch (e) { console.warn('alert write failed:', e.message); }
  }
  return { ok: true, creditsRestants: r.creditsRestants, chargeId: r.chargeId, expiresAt: r.expiresAt };
}

// ══════════════════════════════════════════════════════════════════════════════
// JETON DE DÉBIT ↔ PROXY
// ══════════════════════════════════════════════════════════════════════════════
const bad = (status, code, message) => ({ ok: false, status, code, message });

/** Réserve UN appel fournisseur sur le jeton (budget d'appels, plafond de prompt, un seul appel à la fois). */
async function reserveProxyCall(uid, chargeId, { promptLen, cont }) {
  const id = sec.safeId(chargeId);
  if (!id) return bad(403, 'charge_required', 'Débit préalable requis pour utiliser l’IA.');
  const db = getDb();
  const ref = db.collection('aiCharges').doc(id);
  return db.runTransaction(async (tx) => {
    const c = await tx.get(ref);
    const cd = c.exists ? c.data() : null;
    if (!cd || cd.uid !== uid || cd.purpose !== 'proxy') return bad(403, 'charge_invalid', 'Débit invalide ou introuvable.');
    const now = Date.now();
    if (cd.refunded) return bad(409, 'charge_refunded', 'Ce débit a été remboursé.');
    if (now > cd.expiresAtMs) return bad(410, 'charge_expired', 'Débit expiré — recommencez l’action.');
    if ((cd.calls || 0) >= (cd.maxProxyCalls || 0)) return bad(429, 'charge_exhausted', 'Nombre d’appels autorisés pour ce débit atteint.');
    if ((cd.inflight || 0) > 0 && now - (cd.lastCallAt || 0) < INFLIGHT_STALE_MS) return bad(409, 'charge_busy', 'Un appel est déjà en cours pour ce débit.');
    const cap = cont ? Math.min(PROMPT_HARD_MAX, (cd.maxPromptChars || 0) + CONT_EXTRA_CHARS) : (cd.maxPromptChars || 0);
    if (promptLen > cap) return bad(413, 'prompt_too_long', 'Demande trop volumineuse pour ce débit.');
    if (cont) {
      if (!(cd.successes > 0)) return bad(400, 'cont_invalid', 'Reprise impossible avant une première réponse.');
      if ((cd.contCalls || 0) >= MAX_CONT) return bad(429, 'charge_exhausted', 'Nombre de reprises atteint.');
    } else if ((cd.successes || 0) > 0) {
      return bad(409, 'charge_consumed', 'Ce débit a déjà été utilisé.');
    }
    tx.update(ref, { calls: (cd.calls || 0) + 1, contCalls: (cd.contCalls || 0) + (cont ? 1 : 0), inflight: 1, lastCallAt: now });
    return { ok: true, charge: { actionType: cd.actionType, cost: cd.cost } };
  });
}

/**
 * Enregistre le résultat SUR LE JETON. ok=true au 1er succès déclenche la comptabilité
 * (totalAiActions, journal hebdo pour les quêtes, progression du parrainage).
 * o: { reserved (appel proxy), direct (fonction à appel unique), errCode }
 */
async function recordResult(uid, chargeId, ok, o = {}) {
  const id = sec.safeId(chargeId);
  if (!id) return false;
  const db = getDb();
  const chRef = db.collection('aiCharges').doc(id);
  const uRef = db.collection('users').doc(uid);
  let first = false;
  try {
    await db.runTransaction(async (tx) => {
      first = false;
      const c = await tx.get(chRef);
      const u = ok ? await tx.get(uRef) : null;
      if (!c.exists) return;
      const cd = c.data();
      if (cd.uid !== uid || cd.refunded) return;
      const upd = {};
      if (o.reserved) upd.inflight = 0;
      if (o.direct) upd.calls = (cd.calls || 0) + 1;
      if (ok) {
        upd.successes = (cd.successes || 0) + 1; upd.status = 'succeeded'; upd.lastSuccessAt = Date.now();
        first = !(cd.successes > 0);
      } else {
        upd.failures = (cd.failures || 0) + 1; upd.lastFailCode = String(o.errCode || '').slice(0, 40);
        if (!(cd.successes > 0)) upd.status = 'failed';
      }
      tx.update(chRef, upd);
      if (first && u && u.exists) {
        const ud = u.data(); const now = Date.now();
        const week = (Array.isArray(ud.weekActionLog) ? ud.weekActionLog : []).filter(e => e && e.ts >= now - 7 * 24 * 3600 * 1000);
        week.push({ ts: now });
        tx.update(uRef, { totalAiActions: (ud.totalAiActions || 0) + 1, weekActionLog: week.slice(-200) });
      }
    });
  } catch (e) { console.error('recordResult failed:', e.message); return false; }
  if (ok && first) await payReferral(uid);
  return true;
}

/**
 * Rembourse CE jeton, une seule fois, jamais après un succès.
 * o.internal = la fonction appelante (appel unique) rembourse son propre échec ;
 * sinon (client) : jeton « proxy » uniquement, aucun appel en cours, et soit un échec enregistré, soit aucun appel fait.
 */
async function refundCharge(uid, chargeId, o = {}) {
  const id = sec.safeId(chargeId);
  if (!id) return bad(400, 'token_invalid', 'token invalide');
  const db = getDb();
  const chRef = db.collection('aiCharges').doc(id);
  const uRef = db.collection('users').doc(uid);
  return db.runTransaction(async (tx) => {
    const c = await tx.get(chRef);
    const cd = c.exists ? c.data() : null;
    if (!cd || cd.uid !== uid) return bad(404, 'charge_invalid', 'Débit introuvable.');
    const now = Date.now();
    if (cd.refunded) return bad(409, 'already_refunded', 'Déjà remboursé.');
    if ((cd.successes || 0) > 0) return bad(403, 'not_refundable', 'Ce débit a donné lieu à une réponse : non remboursable.');
    if (!o.internal) {
      if (cd.purpose !== 'proxy') return bad(403, 'not_refundable', 'Débit non remboursable.');
      if (now - (cd.createdAt || 0) > REFUND_WINDOW_MS) return bad(410, 'refund_window', 'Délai de remboursement dépassé.');
      if ((cd.inflight || 0) > 0 && now - (cd.lastCallAt || 0) < INFLIGHT_STALE_MS) return bad(409, 'charge_busy', 'Un appel est en cours.');
      if (!((cd.failures || 0) > 0 || (cd.calls || 0) === 0)) return bad(403, 'not_refundable', 'Aucun échec enregistré pour ce débit.');
    }
    const used = Array.isArray(cd.grantsUsed) ? cd.grantsUsed : [];
    const [uSnap, ...gSnaps] = await Promise.all([tx.get(uRef), ...used.map(g => tx.get(db.collection('chimiGrants').doc(String(g.id))))]);
    let amount = Number(cd.cost) || 0;
    const restores = [];
    used.forEach((g, i) => {
      const s = gSnaps[i]; const part = Number(g.amount) || 0;
      const gd = s && s.exists ? s.data() : null;
      const exp = gd ? new Date(gd.expiresAt).getTime() : NaN;
      if (!gd || (Number.isFinite(exp) && exp < now)) amount -= part;      // lot expiré/supprimé : cette part ne revient pas
      else restores.push([String(g.id), (Number(gd.remaining) || 0) + part]);
    });
    amount = Math.max(0, amount);
    restores.forEach(([gid, rem]) => tx.update(db.collection('chimiGrants').doc(gid), { remaining: rem }));
    if (uSnap.exists) {
      const uu = {};
      if (amount > 0) uu.credits = FV().increment(amount);
      if (cd.trial && cd.trialField) uu[cd.trialField] = false;           // l'essai n'est pas consommé quand l'IA échoue
      if (Object.keys(uu).length) tx.update(uRef, uu);
    }
    const cu = { refunded: true, refundedAt: now, refundAmount: amount, status: 'refunded' };
    if (o.internal) { cu.failures = (cd.failures || 0) + 1; cu.lastFailCode = String(o.reason || 'internal').slice(0, 40); }
    tx.update(chRef, cu);
    return { ok: true, refunded: amount, trialRestored: !!cd.trial };
  });
}

/** Échec d'une fonction à appel unique : remboursement du jeton (best-effort, jamais d'exception). */
async function failAndRefund(uid, chargeId, reason) {
  try { return await refundCharge(uid, chargeId, { internal: true, reason }); }
  catch (e) { console.error('refund failed', uid, chargeId, e.message); return bad(500, 'refund_failed', 'refund failed'); }
}

// ══════════════════════════════════════════════════════════════════════════════
// PARRAINAGE (chimi) — le parrain reçoit 5 chimis quand le filleul atteint 3 actions IA réussies
// ══════════════════════════════════════════════════════════════════════════════
async function payReferral(uid) {
  const db = getDb();
  const uRef = db.collection('users').doc(uid);
  const key = new Date().toISOString().slice(0, 7);
  const budgetRef = db.collection('config').doc('chimiBudget');
  try {
    await db.runTransaction(async (tx) => {
      const cs = await tx.get(uRef);
      if (!cs.exists) return;
      const c = cs.data();
      const refUid = sec.safeId(c.referredByUid);
      if (!refUid || c.referralChimiGranted || (c.totalAiActions || 0) < 3) return;
      if (refUid === uid) { tx.update(uRef, { referralChimiGranted: true, referralChimiBlocked: 'self' }); return; }
      const refRef = db.collection('users').doc(refUid);
      const [rs, bs] = await Promise.all([tx.get(refRef), tx.get(budgetRef)]);
      const rd = rs.exists ? rs.data() : null;
      if (!rd || rd.suspended === true || rd.fraudExcluded === true) {
        tx.update(uRef, { referralChimiGranted: true, referralChimiBlocked: 'referrer_invalid' });
        return;
      }
      const bData = bs.exists ? bs.data() : {};
      const cap = Number.isFinite(bData.capChimis) ? bData.capChimis : 5000;
      const spent = bData.monthKey === key ? (bData.spent || 0) : 0;
      if (spent + REFERRAL_CHIMI_BONUS > cap) return;                       // budget épuisé : on réessaiera plus tard
      tx.set(budgetRef, { capChimis: cap, monthKey: key, spent: spent + REFERRAL_CHIMI_BONUS }, { merge: true });
      tx.update(refRef, { credits: FV().increment(REFERRAL_CHIMI_BONUS), referralActiveCount: FV().increment(1) });
      tx.update(uRef, { referralChimiGranted: true });
      tx.set(db.collection('chimi_ledger').doc(), { uid: refUid, amount: REFERRAL_CHIMI_BONUS, source: 'referral_chimi', referredUid: uid, ts: new Date().toISOString(), monthKey: key });
    });
  } catch (e) { console.warn('referral chimi bonus failed (non-blocking):', e.message); }
}

module.exports = {
  FREE_MONTHLY_CREDITS, MS_30_DAYS, ANNUAL_STOCK, CHARGE_TTL_MS, PROMPT_HARD_MAX, AI_ACTIONS,
  rankOf, resolveAction, computeSpend, failBody, debit, reserveProxyCall, recordResult,
  refundCharge, failAndRefund, payReferral,
};
