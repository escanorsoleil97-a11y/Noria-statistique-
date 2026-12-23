'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — paiements en ligne (EasyTransact) : logique métier partagée.
//
// Cycle de vie d'une intention de paiement (collection `paymentIntents/{ref}`) :
//   creating → pending → paid                (succès, produit activé une seule fois)
//                      → failed | expired    (échec / lien expiré, réservation libérée)
//                      → review              (incohérence : montant, devise, transaction ambiguë…)
//   paid → reversed                          (remboursement / annulation après coup : alerte admin)
//   creating → create_failed                 (EasyTransact n'a pas créé le lien)
//   expired | create_failed                  re-vérifiés auprès de l'API pendant 72 h (paiement tardif)
//   rejected | reversed                      TERMINAUX : ni webhook, ni tâche planifiée, ni navigateur ne les
//                                            rouvrent (seul l'admin, avec reopen=true, peut revérifier un « rejected »)
//
// Règles de sécurité :
//   - le PRIX est toujours calculé côté serveur (jamais transmis par le navigateur) ;
//   - un produit n'est activé que si l'API EasyTransact « status » confirme SUCCESS,
//     pour NOTRE référence, avec un montant ≥ au montant attendu et la bonne devise ;
//   - l'activation est une transaction Firestore idempotente (intention déjà « paid » = rien à faire) ;
//   - les traitements annexes (parrainage, commission ambassadeur, journal) sont
//     idempotents et rejoués par la tâche planifiée tant qu'ils n'ont pas abouti.
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');
const crypto = require('crypto');
const pricing = require('./_pricing');
const missionsLib = require('./_missions');
const missionsCfg = require('./_missionsConfig');
const secLib = require('./_security');
const et = require('./_easytransact');

function getDb() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
  return admin.firestore();
}
const inc = (n) => admin.firestore.FieldValue.increment(n);

const COLL = 'paymentIntents';
const REF_RE = /^[A-Z0-9]{2,10}-\d{8}-[a-f0-9]{20}$/;
const TOKEN_RE = /^[a-f0-9]{48}$/;
const CAMPAIGN_RE = /^[a-f0-9]{20}$/;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const OPEN_STATUSES = ['creating', 'pending'];
const FINAL_FAIL_STATUSES = ['failed', 'expired', 'cancelled', 'create_failed', 'rejected'];
const RECHECKABLE = ['expired', 'create_failed'];       // re-vérifiés (paiement tardif) pendant RECHECK_WINDOW_MS
const RECHECK_WINDOW_MS = 72 * 3600 * 1000;
const MANUAL_TTL_MS = (Math.min(168, Math.max(1, parseInt(process.env.GROUP_MANUAL_TTL_HOURS || '48', 10) || 48))) * 3600 * 1000;
const LEGACY_MANUAL_TTL_MS = 7 * 24 * 3600 * 1000;      // demandes manuelles antérieures au TTL : 7 jours de grâce
const LINK_GRACE_MS = 20 * 60 * 1000;      // délai après expiration du lien avant de conclure « expiré »
const CHECK_THROTTLE_MS = 4000;            // pas plus d'un appel à l'API par intention toutes les 4 s
const DAY_MS = 24 * 3600 * 1000;

function httpError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}
function nowIso() { return new Date().toISOString(); }
function refPrefix() {
  const p = String(process.env.EASYTRANSACT_REF_PREFIX || 'NOR').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  return p.length >= 2 ? p : 'NOR';
}
function newRef() {
  const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return refPrefix() + '-' + ymd + '-' + crypto.randomBytes(10).toString('hex');
}
function isValidRef(ref) { return typeof ref === 'string' && REF_RE.test(ref); }
function minAmount() {
  const n = parseInt(process.env.EASYTRANSACT_MIN_AMOUNT || '100', 10);
  return Number.isFinite(n) && n > 0 ? n : 100;
}
function cleanText(v, max = 300) {
  return String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// ── Alertes administrateur (onglet « Alertes » du tableau de bord) ───────────
async function addAlert(db, type, it, detail) {
  try {
    const id = type + '_' + (it && it.ref ? it.ref : crypto.randomBytes(6).toString('hex'));
    await db.collection('alerts').doc(id).set({
      type,
      uid: (it && it.uid) || null,
      email: (it && it.email) || null,
      paymentRef: (it && it.ref) || null,
      detail: cleanText(detail, 400),
      createdAt: nowIso(),
    }, { merge: true });
  } catch (e) { console.error('[payments] alerte non enregistrée :', e.message); }
}

// ── Promotions éventuelles (config/promotions) ───────────────────────────────
/** { prices: {plan: prix}, bonuses: {plan: texte} } — uniquement les promotions ACTIVES. */
async function loadPromos(db) {
  const out = { prices: {}, bonuses: {} };
  try {
    const s = await db.collection('config').doc('promotions').get();
    const p = s.exists ? s.data() : null;
    if (p && p.active && p.plans) {
      for (const plan of Object.keys(p.plans)) {
        if (!p.plans[plan]) continue;
        const v = p.promoPrices && p.promoPrices[plan];
        if (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) out.prices[plan] = Math.round(Number(v));
        const b = p.promoBonuses && p.promoBonuses[plan];
        if (typeof b === 'string' && b.trim()) out.bonuses[plan] = cleanText(b, 200);
      }
    }
  } catch (e) { console.warn('[payments] promotions illisibles, prix catalogue :', e.message); }
  return out;
}

/**
 * Construit la commande À PARTIR DES SEULES DONNÉES SERVEUR.
 * input : { product, plan?, nbComptes?, pack?, token?, campaignId? }
 * Renvoie { beneficiaryUid, product, plan, nbComptes, pack, campaignId, linkToken, amount, credits, label, kind, key }.
 */
async function buildOrder(db, { uid, userData, input }) {
  const product = String((input && input.product) || '').trim();
  const now = Date.now();
  const u = userData || {};
  const current = pricing.effectivePlan(u, now);
  const promos = (product === 'plan' || product === 'upgrade') ? await loadPromos(db) : { prices: {}, bonuses: {} };

  if (product === 'plan') {
    if (!uid) throw httpError(401, 'auth_required', 'Connectez-vous pour acheter un forfait.');
    let plan = String(input.plan || '').trim();
    let renewal = false;
    if (plan === 'renewal') {
      renewal = true;
      plan = String(u.plan || 'gratuit');
      if (plan !== 'institution' && !pricing.isPaidIndividualPlan(plan)) {
        throw httpError(400, 'nothing_to_renew', pricing.ESTABLISHMENT_PLANS.includes(plan)
          ? 'Le renouvellement d\'un forfait établissement se fait avec l\'administration.'
          : 'Vous n\'avez pas de forfait payant à renouveler : choisissez un forfait.');
      }
    }
    if (pricing.ESTABLISHMENT_PLANS.includes(current) && current !== plan) {
      throw httpError(409, 'establishment_plan', 'Votre compte dispose d\'un forfait établissement actif. Contactez l\'administration pour le modifier.');
    }
    if (plan === 'institution') {
      let n = parseInt(input.nbComptes, 10);
      if (renewal && !Number.isInteger(n)) n = parseInt(u.institutionNbComptes, 10);
      const ppc = pricing.institutionPricePerAccount(n, promos.prices.institution);
      if (!ppc) throw httpError(400, 'bad_accounts', 'Nombre de comptes invalide : minimum ' + pricing.INSTITUTION.minComptes + ', maximum ' + pricing.INSTITUTION.maxComptes + '.');
      return {
        beneficiaryUid: uid, product, plan, nbComptes: n,
        amount: n * ppc, credits: n * pricing.INSTITUTION.creditsParCompte,
        promo: ppc !== pricing.institutionPricePerAccount(n), promoBonus: promos.bonuses.institution || null,
        label: 'Forfait Institution — ' + n + ' comptes (1 an)',
        kind: current === 'institution' ? 'renewal' : 'new',
        key: ['plan', plan, n].join('|'),
      };
    }
    const cfg = pricing.PLAN_CONFIG[plan];
    if (!cfg) throw httpError(400, 'bad_plan', 'Forfait inconnu.');
    if (pricing.isPaidIndividualPlan(current) && pricing.planRank(plan) < pricing.planRank(current)) {
      throw httpError(409, 'downgrade', 'Votre forfait ' + pricing.PLAN_CONFIG[current].label + ' est encore actif : choisissez ce forfait (renouvellement) ou un palier supérieur.');
    }
    const promo = promos.prices[plan] != null ? promos.prices[plan] : null;
    const amount = promo != null ? promo : cfg.prixFCFA;
    return {
      beneficiaryUid: uid, product, plan, nbComptes: null,
      amount, credits: cfg.credits, promo: promo != null, promoBonus: promos.bonuses[plan] || null,
      label: 'Forfait ' + cfg.label + ' (1 an)',
      kind: current === plan ? 'renewal' : (current === 'gratuit' ? 'new' : 'upgrade'),
      key: ['plan', plan, amount].join('|'),
    };
  }

  if (product === 'credits') {
    if (!uid) throw httpError(401, 'auth_required', 'Connectez-vous pour acheter des chimis.');
    const pack = String(input.pack || '').trim();
    const p = pricing.CREDIT_PACKS[pack];
    if (!p) throw httpError(400, 'bad_pack', 'Pack de chimis inconnu.');
    if (current === 'gratuit') throw httpError(403, 'plan_required', 'Les chimis additionnels nécessitent un forfait payant actif (Standard, Avancé, Professionnel ou Premium).');
    return {
      beneficiaryUid: uid, product, pack, plan: null, nbComptes: null,
      amount: p.prixFCFA, credits: p.credits,
      label: p.label + ' — ' + p.credits + ' chimis', kind: 'credits',
      key: ['credits', pack].join('|'),
    };
  }

  if (product === 'upgrade') {
    const token = String(input.token || '').trim();
    if (!TOKEN_RE.test(token)) throw httpError(400, 'bad_token', 'Lien d\'upgrade invalide.');
    const linkSnap = await db.collection('upgradeLinks').doc(token).get();
    if (!linkSnap.exists) throw httpError(404, 'link_unknown', 'Lien d\'upgrade inconnu.');
    const link = linkSnap.data();
    if (link.used) throw httpError(410, 'link_used', 'Ce lien d\'upgrade a déjà été utilisé.');
    if (!link.expiresAt || new Date(link.expiresAt).getTime() < now) throw httpError(410, 'link_expired', 'Ce lien d\'upgrade a expiré. Demandez-en un nouveau.');
    if (!UID_RE.test(String(link.uid || ''))) throw httpError(400, 'link_invalid', 'Lien d\'upgrade invalide.');
    const targetSnap = await db.collection('users').doc(link.uid).get();
    if (!targetSnap.exists) throw httpError(404, 'user_unknown', 'Compte introuvable.');
    const target = targetSnap.data() || {};
    if (target.suspended) throw httpError(403, 'suspended', 'Ce compte est suspendu.');
    const { options } = pricing.upgradeOptions(target, now, promos.prices);
    const opt = options.find((o) => o.plan === String(input.plan || ''));
    if (!opt) throw httpError(400, 'bad_plan', 'Ce palier n\'est pas disponible avec ce lien.');
    return {
      beneficiaryUid: link.uid, beneficiaryEmail: target.email || '', product, plan: opt.plan, nbComptes: null,
      linkToken: token, amount: opt.prixDiff, credits: opt.credits, promo: promos.prices[opt.plan] != null,
      label: 'Upgrade vers ' + opt.label, kind: 'upgrade',
      key: ['upgrade', token, opt.plan].join('|'),
    };
  }

  if (product === 'group') {
    if (!uid) throw httpError(401, 'auth_required', 'Connectez-vous pour rejoindre la campagne.');
    const campaignId = String(input.campaignId || '').trim();
    if (!CAMPAIGN_RE.test(campaignId)) throw httpError(400, 'bad_campaign', 'Campagne invalide.');
    const cs = await db.collection('groupCampaigns').doc(campaignId).get();
    if (!cs.exists) throw httpError(404, 'campaign_unknown', 'Campagne introuvable.');
    const c = cs.data();
    if (c.status !== 'active' || (c.expiresAt && new Date(c.expiresAt).getTime() < now)) throw httpError(410, 'campaign_closed', 'Cette campagne est expirée ou fermée.');
    const cfg = pricing.PLAN_CONFIG[c.targetPlan];
    if (!cfg) throw httpError(400, 'campaign_plan', 'Palier de campagne invalide.');
    if (pricing.ESTABLISHMENT_PLANS.includes(current)) throw httpError(409, 'establishment_plan', 'Votre compte dispose d\'un forfait établissement actif.');
    if (pricing.isPaidIndividualPlan(current) && pricing.planRank(c.targetPlan) < pricing.planRank(current)) {
      throw httpError(409, 'downgrade', 'Votre forfait actuel est supérieur à celui de la campagne.');
    }
    const amount = parseInt(c.priceFCFA, 10);
    if (!Number.isInteger(amount) || amount <= 0) throw httpError(400, 'campaign_free', 'Cette campagne ne se paie pas en ligne. Contactez l\'administration.');
    return {
      beneficiaryUid: uid, product, plan: c.targetPlan, nbComptes: null, campaignId,
      amount, credits: cfg.credits,
      label: 'Campagne « ' + cleanText(c.name, 80) + ' » — ' + cfg.label, kind: 'group',
      key: ['group', campaignId, c.targetPlan, amount].join('|'),
    };
  }

  if (product === 'mission') {
    if (!uid) throw httpError(401, 'auth_required', 'Connectez-vous pour payer une mission.');
    const missionId = String(input.missionId || '').trim();
    if (!/^[A-Za-z0-9]{10,40}$/.test(missionId)) throw httpError(400, 'bad_mission', 'Mission invalide.');
    const ms = await db.collection('missions').doc(missionId).get();
    if (!ms.exists || ms.data().uid !== uid) throw httpError(404, 'mission_unknown', 'Mission introuvable.');
    const m = ms.data();
    if (m.status !== 'attente_paiement') throw httpError(409, 'mission_state', 'Cette mission est déjà payée ou clôturée.');
    if (!secLib.adminUids().has(uid)) {
      const st = await missionsCfg.state(db);
      if (!st.cfg.enabled) throw httpError(403, 'missions_closed', 'Le service Missions est fermé pour le moment.');
      if (st.full) throw httpError(409, 'missions_full', 'Capacité atteinte : réessayez dans quelques jours.');
    }
    const pr = missionsLib.priceFor(m.pack, current, m.nVars);
    if (!pr) throw httpError(400, 'bad_pack', 'Pack inconnu.');
    return {
      beneficiaryUid: uid, product, plan: null, nbComptes: null, pack: m.pack, missionId,
      amount: pr.prix, credits: 0,
      label: 'Mission ' + missionsLib.PACKS[m.pack].label, kind: 'mission',
      key: ['mission', missionId, pr.prix].join('|'),
    };
  }

  throw httpError(400, 'bad_product', 'Produit inconnu.');
}

// ── Vue publique d'une intention (aucune donnée personnelle) ──────────────────
function publicView(it, extra) {
  if (!it) return null;
  const msg = {
    creating: 'Création du lien de paiement…',
    pending: 'Paiement en attente de confirmation par l\'opérateur.',
    paid: 'Paiement confirmé : votre achat est activé.',
    failed: 'Le paiement a échoué ou a été annulé. Aucun montant n\'a été validé.',
    expired: 'Le lien de paiement a expiré sans paiement confirmé.',
    cancelled: 'Paiement annulé.',
    create_failed: 'Le lien de paiement n\'a pas pu être créé.',
    review: 'Paiement reçu : vérification manuelle en cours (sous 24 h). Vous n\'avez rien à refaire.',
    reversed: 'Ce paiement a été annulé ou remboursé par l\'opérateur.',
    rejected: 'Paiement refusé après vérification.',
  };
  return Object.assign({
    ref: it.ref,
    status: it.status,
    message: msg[it.status] || 'Statut : ' + it.status,
    product: it.product,
    label: it.label,
    amount: it.amount,
    currency: it.currency || 'XAF',
    createdAt: it.createdAt || null,
    paidAt: it.paidAt || null,
    returnPath: it.returnPath || '/',
    grant: it.status === 'paid' ? (it.grant || null) : null,
  }, extra || {});
}

/**
 * Crée l'intention puis le lien de paiement EasyTransact.
 * Réutilise un lien encore valide pour la même commande (double clic, retour arrière).
 */
async function createCheckout(db, { uid, email, input, origin }) {
  if (!et.isConfigured()) throw httpError(503, 'not_configured', 'Le paiement en ligne n\'est pas encore disponible. Utilisez le paiement manuel.');
  if (!origin) throw httpError(400, 'bad_origin', 'Origine du site inconnue.');

  let userData = null;
  if (uid) {
    const us = await db.collection('users').doc(uid).get();
    userData = us.exists ? us.data() : {};
    if (userData.suspended) throw httpError(403, 'suspended', 'Votre compte est suspendu. Contactez le support.');
  }
  const order = await buildOrder(db, { uid, userData, input });
  if (order.amount < minAmount()) throw httpError(400, 'amount_too_low', 'Montant trop faible pour un paiement en ligne. Contactez l\'administration.');

  // Réutilisation d'un lien valide pour exactement la même commande.
  const now = Date.now();
  const existing = await db.collection(COLL).where('uid', '==', order.beneficiaryUid).limit(40).get();
  for (const d of existing.docs) {
    const it = d.data();
    if (it.status === 'pending' && it.orderKey === order.key && it.checkoutUrl && it.amount === order.amount
      && it.linkExpiresAt && new Date(it.linkExpiresAt).getTime() - now > 3 * 60 * 1000) {
      return { reused: true, ref: it.ref, url: it.checkoutUrl, amount: it.amount, label: it.label };
    }
  }

  const ref = newRef();
  const c = et.config();
  const returnPath = order.product === 'group' ? '/upgrade-groupe.html?campagne=' + order.campaignId : (order.product === 'mission' ? '/?missions=1' : '/');
  const intentRef = db.collection(COLL).doc(ref);
  const base = {
    ref,
    provider: 'easytransact',
    uid: order.beneficiaryUid,
    payerUid: uid || null,
    email: (order.beneficiaryEmail || (userData && userData.email) || email || '').toString().slice(0, 254),
    product: order.product,
    plan: order.plan || null,
    nbComptes: order.nbComptes || null,
    pack: order.pack || null,
    campaignId: order.campaignId || null,
    missionId: order.missionId || null,
    linkToken: order.linkToken || null,
    amount: order.amount,
    currency: c.currency,
    credits: order.credits || 0,
    label: order.label,
    kind: order.kind,
    promo: !!order.promo,
    promoBonus: order.promoBonus || null,
    orderKey: order.key,
    returnPath,
    status: 'creating',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    checkCount: 0,
    postDone: false,
  };
  await intentRef.create(base);

  // Campagne de groupe : réserver une place AVANT d'envoyer l'utilisateur payer.
  let reservedByPayment = false;
  if (order.product === 'group') {
    try {
      reservedByPayment = await reserveGroupPlace(db, ref, base, c.linkExpiresMin * 60 * 1000);
    } catch (e) {
      await intentRef.update({ status: 'create_failed', error: cleanText(e.message), updatedAt: nowIso() });
      throw e;
    }
  }

  const successUrl = origin + '/paiement.html?ref=' + encodeURIComponent(ref) + '&r=ok';
  const cancelUrl = origin + '/paiement.html?ref=' + encodeURIComponent(ref) + '&r=cancel';
  try {
    const link = await et.createCheckoutLink(db, {
      amount: order.amount,
      description: 'Noria Statistique - ' + order.label,
      vendorReference: ref,
      successUrl,
      cancelUrl,
      expiresInMinutes: c.linkExpiresMin,
    });
    const linkExpiresAt = new Date(Date.now() + c.linkExpiresMin * 60 * 1000).toISOString();
    await intentRef.update({
      status: 'pending',
      checkoutUrl: link.url,
      providerRef: link.providerRef || null,
      serviceCode: link.serviceCode,
      linkExpiresAt,
      reservedByPayment,
      updatedAt: nowIso(),
    });
    return { reused: false, ref, url: link.url, amount: order.amount, label: order.label };
  } catch (e) {
    console.error('[payments] création du lien impossible', ref, e.code, e.message);
    await markFinal(db, ref, 'create_failed', { error: cleanText(e.message) }, { reservedByPaymentOverride: reservedByPayment });
    if (e.code === 'auth' || e.code === 'not_configured') throw httpError(503, 'provider_config', 'Le paiement en ligne est momentanément indisponible (configuration). Utilisez le paiement manuel ou réessayez plus tard.');
    if (e.code === 'timeout' || e.code === 'network' || e.code === 'provider_down') throw httpError(502, 'provider_down', 'Le service de paiement ne répond pas. Réessayez dans quelques minutes.');
    throw httpError(502, 'provider_rejected', 'Le service de paiement a refusé la demande. Réessayez ou utilisez le paiement manuel.');
  }
}

// ── Campagnes de groupe : réservation / libération de place ─────────────────
// Une demande « pending » occupe UNE place (campaign.reservedPlaces). Elle a un propriétaire :
//   reservedBy = 'payment' : réservée par un paiement en ligne (libérée si CE paiement échoue)
//   reservedBy = 'manual'  : réservation « j'ai payé autrement » (TTL reservedUntil, libérée par la tâche planifiée)
// Quand un nouveau paiement reprend une demande déjà « pending » :
//   - si elle appartenait à un paiement précédent → la propriété passe au nouveau paiement (return true) ;
//   - si elle était manuelle → elle reste manuelle (return false) : un échec du paiement ne la libère pas.
function isManualHold(r) {
  return !!r && (r.reservedBy === 'manual' || (!r.reservedBy && r.paymentMode !== 'online' && !r.paymentRef));
}
async function reserveGroupPlace(db, ref, it, linkTtlMs) {
  const campaignRef = db.collection('groupCampaigns').doc(it.campaignId);
  const reqRef = db.collection('groupUpgradeRequests').doc(it.campaignId + '_' + it.uid);
  return db.runTransaction(async (tx) => {
    const [cs, rs] = await Promise.all([tx.get(campaignRef), tx.get(reqRef)]);
    if (!cs.exists) throw httpError(404, 'campaign_unknown', 'Campagne introuvable.');
    const c = cs.data();
    if (c.status !== 'active' || (c.expiresAt && new Date(c.expiresAt).getTime() < Date.now())) throw httpError(410, 'campaign_closed', 'Cette campagne est expirée ou fermée.');
    const req = rs.exists ? rs.data() : null;
    if (req && req.status === 'confirmed') throw httpError(409, 'already_confirmed', 'Votre upgrade de campagne est déjà confirmé.');
    if (req && req.status === 'pending') {
      const manual = isManualHold(req);
      const upd = { paymentRef: ref, paymentMode: 'online', updatedAt: nowIso() };
      if (manual) {
        // La réservation manuelle reste manuelle ; on la garde le temps du paiement en cours.
        const until = Math.max(req.reservedUntil ? Date.parse(req.reservedUntil) || 0 : 0, Date.now() + (linkTtlMs || 3600000) + LINK_GRACE_MS);
        upd.reservedBy = 'manual';
        upd.reservedUntil = new Date(until).toISOString();
        upd.manualPaymentMode = req.paymentMode || 'manual';
      } else {
        upd.reservedBy = 'payment';
      }
      tx.update(reqRef, upd);
      return !manual; // propriété de la place portée par CE paiement
    }
    const taken = (c.usedPlaces || 0) + (c.reservedPlaces || 0);
    if (taken >= (c.maxPlaces || 0)) throw httpError(409, 'campaign_full', 'Toutes les places sont prises : inscrivez-vous en liste d\'attente (paiement manuel).');
    tx.set(reqRef, {
      id: reqRef.id, campaignId: it.campaignId, uid: it.uid, email: it.email || '',
      targetPlan: it.plan, priceFCFA: it.amount, requestedAt: (req && req.requestedAt) || nowIso(),
      status: 'pending', paymentRef: ref, paymentMode: 'online', reservedBy: 'payment', reservedUntil: null, updatedAt: nowIso(),
    }, { merge: true });
    tx.update(campaignRef, { reservedPlaces: inc(1), updatedAt: nowIso() });
    return true;
  });
}

/**
 * Passe l'intention dans un état final d'échec (jamais si elle est déjà payée / remboursée / refusée
 * par l'admin) et libère la place de campagne réservée par CE paiement.
 */
async function markFinal(db, ref, status, fields, { reservedByPaymentOverride } = {}) {
  const intentRef = db.collection(COLL).doc(ref);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(intentRef);
    if (!s.exists) return null;
    const it = s.data();
    if (it.status === 'paid' || it.status === 'reversed') return it;
    if (it.status === 'rejected' && status !== 'rejected') return it; // décision admin : jamais écrasée
    const reserved = reservedByPaymentOverride != null ? reservedByPaymentOverride : it.reservedByPayment;
    let reqRef = null, campaignRef = null, rs = null, cs = null;
    if (it.product === 'group' && it.campaignId && !it.reservationReleased) {
      reqRef = db.collection('groupUpgradeRequests').doc(it.campaignId + '_' + it.uid);
      campaignRef = db.collection('groupCampaigns').doc(it.campaignId);
      [rs, cs] = await Promise.all([tx.get(reqRef), tx.get(campaignRef)]);
    }
    const update = Object.assign({ status, updatedAt: nowIso(), closedAt: nowIso() }, fields || {});
    if (rs && rs.exists && rs.data().status === 'pending' && rs.data().paymentRef === ref) {
      const r = rs.data();
      if (reserved && r.reservedBy !== 'manual') {
        tx.update(reqRef, { status: 'payment_failed', updatedAt: nowIso() });
        if (cs && cs.exists) tx.update(campaignRef, { reservedPlaces: Math.max(0, (cs.data().reservedPlaces || 0) - 1), updatedAt: nowIso() });
        update.reservationReleased = true;
      } else if (r.reservedBy === 'manual' || isManualHold(r)) {
        // Réservation manuelle reprise par ce paiement : on la rend à son propriétaire d'origine.
        tx.update(reqRef, { paymentRef: null, paymentMode: r.manualPaymentMode || 'manual', updatedAt: nowIso() });
      }
    }
    tx.update(intentRef, update);
    return Object.assign({}, it, update);
  });
}

// ── Vérifications du paiement confirmé par l'API ─────────────────────────────
/**
 * Règles strictes :
 *  - montant : champ `amount` UNIQUEMENT. `total_amount` n'est accepté que s'il vaut exactement
 *    attendu + frais (champ `fees` présent) : c'est alors le montant payé frais inclus ;
 *  - devise reconnue OU référence vendeur identique à la nôtre (au moins l'une des deux) ;
 *  - jamais une opération de retrait ni une référence vendeur différente.
 */
function validateTx(tx, it) {
  const problems = [];
  const expected = Number(it.amount);
  let paid = tx.amount;
  if (paid == null && tx.totalAmount != null && tx.fees != null && Math.abs(tx.totalAmount - tx.fees - expected) < 0.5) paid = tx.totalAmount - tx.fees;
  if (paid == null) problems.push('montant non communiqué (ou incohérent) par EasyTransact');
  else if (paid + 0.5 < expected) problems.push('montant payé ' + paid + ' < attendu ' + it.amount);
  if (tx.currency) {
    if (!['XAF', 'XOF', 'FCFA'].includes(tx.currency)) problems.push('devise ' + tx.currency);
  } else if (tx.vendorReference !== it.ref) {
    problems.push('ni devise ni référence vendeur communiquées');
  }
  if (tx.serviceCode && /(WITHDRAW|CASH_OUT|PAYOUT)/.test(tx.serviceCode)) problems.push('opération de retrait (' + tx.serviceCode + ')');
  if (tx.vendorReference && tx.vendorReference !== it.ref) problems.push('référence différente');
  return problems;
}

function addDaysIso(ms, days) { return new Date(ms + days * DAY_MS).toISOString(); }

/**
 * ACTIVATION D'UN FORFAIT — logique UNIQUE (paiement en ligne, campagne de groupe, chemins admin).
 * `u` = données utilisateur LUES dans la transaction. Renvoie { out, grant, kept, downgrade }.
 *
 * Options :
 *  - nbComptes          : obligatoire pour « institution » (5..5000) ; stock = nbComptes × 2 000.
 *  - creditsMode        : 'add' (achat / renouvellement : les chimis s'AJOUTENT au solde, jamais d'écrasement)
 *                         'max' (upgrade différentiel, attribution admin : solde = max(solde actuel, stock du palier))
 *                         → aucun chemin ne diminue le solde de chimis.
 *  - keepExpiryOnUpgrade: upgrade / attribution à un palier supérieur : l'expiration en cours est CONSERVÉE.
 *  - allowDowngrade     : lever explicitement la protection (override admin).
 *  - strictEstablishment: (défaut true) un compte établissement actif ne change jamais de forfait par un achat.
 * Expiration : même forfait actif → la durée s'ajoute ; forfait expiré / gratuit → maintenant + durée ;
 * sinon max(maintenant + durée, expiration actuelle) (ou expiration conservée pour un upgrade).
 */
function activationUpdates(u, plan, o = {}) {
  const now = o.now || Date.now();
  const creditsMode = o.creditsMode === 'max' ? 'max' : 'add';
  const grant = { credits: 0, plan: null, planExpiry: null, note: null };
  const active = pricing.isPlanActive(u, now);
  const curPlan = String(u.plan || 'gratuit');
  const curExp = u.planExpiry ? new Date(u.planExpiry).getTime() : NaN;
  const curCredits = Number(u.credits) || 0;

  if (plan === 'gratuit') {
    if (active && !o.allowDowngrade) return { out: {}, grant: Object.assign(grant, { note: 'plan_kept' }), kept: true, downgrade: true };
    return { out: { plan: 'gratuit', planExpiry: null }, grant: Object.assign(grant, { plan: 'gratuit' }), kept: false, downgrade: active };
  }
  const stock = pricing.planStock(plan, o.nbComptes);
  if (stock == null) throw httpError(400, 'bad_plan', plan === 'institution' ? 'Nombre de comptes invalide (5 à 5 000).' : 'Forfait inconnu.');
  const duree = pricing.planDuration(plan);
  const curEst = active && pricing.ESTABLISHMENT_PLANS.includes(curPlan);
  const strictEst = o.strictEstablishment !== false;
  const wouldDowngrade = active && curPlan !== plan && (
    (curEst && (strictEst || !pricing.ESTABLISHMENT_PLANS.includes(plan)))
    || (pricing.isPaidIndividualPlan(curPlan) && pricing.isPaidIndividualPlan(plan) && pricing.planRank(plan) < pricing.planRank(curPlan))
  );
  if (wouldDowngrade && !o.allowDowngrade) {
    // Forfait actif supérieur / établissement : on le conserve. Pour un achat, les chimis payés sont tout de même crédités.
    grant.note = 'plan_kept';
    const out = {};
    if (creditsMode === 'add') { out.credits = inc(stock); grant.credits = stock; }
    return { out, grant, kept: true, downgrade: true };
  }
  const sameActive = active && curPlan === plan && Number.isFinite(curExp);
  let exp;
  if (sameActive) exp = curExp + duree * DAY_MS;
  else if (o.keepExpiryOnUpgrade && active && Number.isFinite(curExp) && curExp > now) exp = curExp;
  else exp = Math.max(now + duree * DAY_MS, active && Number.isFinite(curExp) ? curExp : 0);
  const out = {
    plan,
    planExpiry: new Date(exp).toISOString(),
    credits: creditsMode === 'max' ? Math.max(curCredits, stock) : inc(stock),
  };
  if (plan === 'institution') out.institutionNbComptes = o.nbComptes;
  grant.plan = plan;
  grant.planExpiry = out.planExpiry;
  grant.credits = creditsMode === 'max' ? Math.max(0, stock - curCredits) : stock;
  if (o.keepExpiryOnUpgrade && !sameActive && active && Number.isFinite(curExp) && curExp > now) grant.note = 'upgrade';
  return { out, grant, kept: false, downgrade: !!wouldDowngrade };
}
/** Compatibilité : ancien nom (achat : crédit additif). */
function planUpdates(u, plan, nbComptes, now) {
  const r = activationUpdates(u, plan, { nbComptes, now, creditsMode: 'add' });
  return { out: r.out, grant: r.grant };
}

/**
 * Activation idempotente (transaction) : forfait / chimis / upgrade / campagne.
 * `by` = 'easytransact' (automatique) ou 'admin:<uid>' (validation manuelle).
 */
async function fulfill(db, ref, tx, { by = 'easytransact', paidAmount, override } = {}) {
  const intentRef = db.collection(COLL).doc(ref);
  const result = await db.runTransaction(async (t) => {
    const s = await t.get(intentRef);
    if (!s.exists) throw new Error('Intention introuvable');
    const it = s.data();
    if (it.status === 'paid') return { already: true, it };
    if (it.status === 'reversed') throw httpError(409, 'reversed', 'Ce paiement a été remboursé : impossible de l\'activer.');
    if (!UID_RE.test(String(it.uid || ''))) throw new Error('Bénéficiaire invalide');

    // 1) Toutes les lectures d'abord (règle des transactions Firestore).
    const userRef = db.collection('users').doc(it.uid);
    const us = await t.get(userRef);
    const u = us.exists ? us.data() : {};
    let campaignRef = null, reqRef = null, cs = null, rs = null, linkRef = null, ls = null;
    if (it.product === 'group') {
      campaignRef = db.collection('groupCampaigns').doc(it.campaignId);
      reqRef = db.collection('groupUpgradeRequests').doc(it.campaignId + '_' + it.uid);
      [cs, rs] = await Promise.all([t.get(campaignRef), t.get(reqRef)]);
    }
    if (it.product === 'upgrade' && it.linkToken) {
      linkRef = db.collection('upgradeLinks').doc(it.linkToken);
      ls = await t.get(linkRef);
    }
    let missionRef = null, missionSnap = null;
    if (it.product === 'mission' && it.missionId) {
      missionRef = db.collection('missions').doc(it.missionId);
      missionSnap = await t.get(missionRef);
    }

    // 2) Calcul des mises à jour.
    const now = Date.now();
    const iso = nowIso();
    let userUpdate = { updatedAt: iso, updatedBy: by === 'easytransact' ? 'easytransact' : 'admin_payment', lastPaymentAt: iso, lastPaymentRef: ref };
    let grant = { credits: 0, plan: null, planExpiry: null, note: null };
    const alerts = [];

    if (it.product === 'plan' || it.product === 'group') {
      const r = activationUpdates(u, it.plan, { nbComptes: it.nbComptes, now, creditsMode: 'add' });
      Object.assign(userUpdate, r.out);
      grant = r.grant;
      if (grant.note === 'plan_kept') alerts.push(['payment_review', 'Forfait supérieur déjà actif : ' + it.plan + ' payé, forfait conservé, ' + grant.credits + ' chimis crédités.']);
    } else if (it.product === 'credits') {
      userUpdate.credits = inc(Number(it.credits) || 0);
      grant = { credits: Number(it.credits) || 0, plan: null, planExpiry: null, note: null };
    } else if (it.product === 'upgrade') {
      const cfg = pricing.PLAN_CONFIG[it.plan];
      if (!cfg) throw new Error('Palier invalide');
      const curRank = pricing.planRank(pricing.effectivePlan(u, now));
      if (pricing.ESTABLISHMENT_PLANS.includes(pricing.effectivePlan(u, now)) || curRank >= pricing.planRank(it.plan)) {
        // Palier déjà atteint entre-temps : on crédite les chimis (additif), sans rétrograder.
        userUpdate.credits = inc(cfg.credits);
        grant = { credits: cfg.credits, plan: null, planExpiry: null, note: 'plan_kept' };
        alerts.push(['payment_review', 'Upgrade payé alors que le palier ' + it.plan + ' (ou supérieur) était déjà actif : chimis crédités.']);
      } else {
        // Règle de l'upgrade : solde = max(solde actuel, stock du nouveau palier) — jamais de baisse —,
        // expiration conservée (ou 1 an si le forfait précédent n'était plus actif / sans date).
        const r = activationUpdates(u, it.plan, { now, creditsMode: 'max', keepExpiryOnUpgrade: true });
        Object.assign(userUpdate, r.out);
        grant = Object.assign({}, r.grant, { note: 'upgrade' });
      }
      if (ls && ls.exists) t.update(linkRef, { used: true, usedAt: iso, usedBy: 'easytransact', paymentRef: ref });
    }

    if (it.product === 'mission') {
      grant = { credits: 0, plan: null, planExpiry: null, note: 'mission' };
      if (!missionSnap || !missionSnap.exists) {
        alerts.push(['payment_review', 'Mission payée mais introuvable (' + it.missionId + ') : à traiter manuellement.']);
      } else if (missionSnap.data().status === 'attente_paiement') {
        // Garde anti-sous-paiement : le devis de la mission a pu être modifié (plus de variables) entre la création
        // de la commande et son règlement. On recalcule le prix actuel ; si le montant payé est inférieur, la mission
        // n'est PAS validée automatiquement et l'administrateur est alerté.
        const md = missionSnap.data();
        const due = missionsLib.priceFor(md.pack, pricing.effectivePlan(u, now), md.nVars);
        if (due && Number(it.amount) < Number(due.prix)) {
          alerts.push(['payment_review', 'Mission ' + it.missionId + ' : montant payé (' + it.amount + ') inférieur au prix actuel (' + due.prix + ') — devis modifié après la commande. Mission non validée automatiquement.']);
        } else {
          t.update(missionRef, { status: 'payee', paidAt: iso, paymentRef: ref, updatedAt: iso });
        }
      }
    }

    if (it.promoBonus) {
      grant.promoBonus = it.promoBonus;
      alerts.push(['promo_bonus', 'Cadeau promotionnel à remettre manuellement : « ' + it.promoBonus + ' » (achat ' + it.label + ').']);
    }

    if (it.product === 'group' && cs && cs.exists) {
      const c = cs.data();
      const req = rs && rs.exists ? rs.data() : null;
      if (req && req.status === 'confirmed') {
        alerts.push(['payment_duplicate', 'Campagne déjà confirmée pour ce compte : paiement en double possible (remboursement à étudier).']);
      } else {
        const campUpdate = { usedPlaces: inc(1), updatedAt: iso };
        // Une demande « pending » occupe une place réservée (manuelle ou par un paiement) : elle devient une place utilisée.
        if (req && req.status === 'pending') campUpdate.reservedPlaces = Math.max(0, (c.reservedPlaces || 0) - 1);
        if ((c.usedPlaces || 0) + 1 > (c.maxPlaces || 0)) alerts.push(['payment_review', 'Campagne ' + it.campaignId + ' : quota dépassé par un paiement confirmé.']);
        t.update(campaignRef, campUpdate);
        t.set(reqRef, {
          id: reqRef.id, campaignId: it.campaignId, uid: it.uid, email: it.email || '',
          targetPlan: it.plan, priceFCFA: it.amount, status: 'confirmed',
          confirmedAt: iso, confirmedBy: by, paymentRef: ref, paymentMode: 'online', reservedUntil: null,
        }, { merge: true });
      }
    }

    // 3) Écritures.
    t.set(userRef, userUpdate, { merge: true });
    const providerAmount = tx ? (tx.amount != null ? tx.amount : (tx.totalAmount != null && tx.fees != null ? tx.totalAmount - tx.fees : null)) : (paidAmount != null ? paidAmount : null);
    t.update(intentRef, {
      status: 'paid',
      paidAt: iso,
      updatedAt: iso,
      fulfilledBy: by,
      grant,
      providerStatus: tx ? tx.status : 'MANUAL',
      providerAmount,
      providerFees: tx ? tx.fees : null,
      providerCurrency: tx ? tx.currency : null,
      providerTxId: tx ? tx.providerTxId : null,
      operatorId: tx ? tx.operatorId : null,
      completedAt: tx ? tx.completedAt : null,
      postDone: false,
      ...(override ? { adminOverride: cleanText(override, 300) } : {}),
    });
    t.set(db.collection('transactions').doc('et_' + ref), {
      uid: it.uid, plan: it.plan || null, product: it.product, provider: 'easytransact', status: 'done',
      paymentRef: ref, montantAttendu: it.amount, montantVerifie: providerAmount,
      nbComptes: it.nbComptes || null, processedAt: iso, by,
    });
    // Liste lisible des personnes qui ont payé (consultable dans la console Firebase).
    const quand = new Date(now);
    t.set(db.collection('clients_payants').doc(ref), {
      gmail: u.email || it.email || '',
      uid: it.uid,
      date: quand.toLocaleDateString('fr-FR', { timeZone: 'Africa/Douala', day: '2-digit', month: '2-digit', year: 'numeric' }),
      heure: quand.toLocaleTimeString('fr-FR', { timeZone: 'Africa/Douala', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
      paidAt: iso,
      montantFCFA: providerAmount != null ? providerAmount : it.amount,
      produit: it.product, forfait: it.plan || null,
      reference: ref, validePar: by,
    });
    return { already: false, it: Object.assign({}, it, { status: 'paid', paidAt: iso, grant, providerAmount }), alerts };
  });

  if (!result.already) {
    for (const [type, detail] of result.alerts || []) await addAlert(db, type, result.it, detail);
  }
  if (!result.already && result.it && result.it.product === 'mission') {
    try {
      await db.collection('mission_notifications').add({ uid: result.it.uid, missionId: result.it.missionId, text: 'Paiement reçu : ouvrez « Mes missions » pour envoyer votre demande.', read: false, createdAt: nowIso() });
    } catch (e) { console.warn('[payments] notification mission :', e.message); }
  }
  await postProcess(db, ref);
  return result;
}

// ── Traitements annexes (idempotents, rejoués tant que postDone = false) ─────
/**
 * Bonus de parrainage « code parrain ». Exige un parrain RÉEL : `referredByUid` doit désigner un
 * compte existant, différent du filleul, dont le referralCode correspond à `referredBy`.
 * (Le champ referredBy seul — modifiable par un client avant le verrouillage des règles — ne suffit plus.)
 */
async function referralBonus(db, uid, plan) {
  const bonus = pricing.REFERRAL_BONUS[plan];
  if (!bonus) return 'no_bonus_for_plan';
  const userRef = db.collection('users').doc(uid);
  return db.runTransaction(async (t) => {
    const us = await t.get(userRef);
    if (!us.exists) return 'no_user';
    const u = us.data();
    if (!u.referredBy || u.referralBonusGiven) return 'not_applicable';
    if (!u.referredByUid) return 'no_sponsor_uid';
    if (u.referredByUid === uid || !UID_RE.test(String(u.referredByUid))) return 'invalid_sponsor';
    const parrainRef = db.collection('users').doc(u.referredByUid);
    const ps = await t.get(parrainRef);
    if (!ps.exists || ps.data().referralCode !== u.referredBy || ps.data().suspended) return 'invalid_sponsor';
    t.update(userRef, { credits: inc(bonus.filleul), referralBonusGiven: true });
    t.update(parrainRef, {
      referralEarnings: inc(bonus.parrain),
      referralCount: inc(1),
      credits: inc(Math.floor(bonus.parrain / 1000)),
    });
    return 'granted';
  });
}

const AMB_PLAN_KEYS = ['standard', 'avance', 'professionnel', 'premium'];
async function ambassadorProgram(db) {
  const num = (v, min, max, fb) => { const n = Number(v); return v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n >= min && n <= max ? n : fb; };
  let d = {};
  try { const s = await db.collection('config').doc('ambassadorProgram').get(); d = s.exists ? s.data() : {}; } catch (_) {}
  const ch = d.activationChimis || {};
  const act = {};
  AMB_PLAN_KEYS.forEach((k) => { act[k] = Math.round(num(ch[k], 0, 5000, 0)); });
  const rateBase = num(d.rateBase, 0, 0.5, 0.15);
  return {
    rateFirstMonth: num(d.rateFirstMonth, 0, 0.5, 0.20),
    firstMonthDays: Math.round(num(d.firstMonthDays, 0, 365, 30)),
    rateBase,
    // Campagnes de groupe : taux dédié (rateGroup) s'il est défini dans config/ambassadorProgram, sinon rateBase.
    rateGroup: num(d.rateGroup, 0, 0.5, rateBase),
    activationChimis: act,
  };
}

const isAlreadyExists = (e) => !!e && (e.code === 6 || /ALREADY_EXISTS/i.test(String(e.message)));

/**
 * Commission ambassadeur — logique commune au paiement en ligne et à la confirmation admin d'une campagne.
 * Idempotente : l'identifiant de la commission est déterministe (`commissionId`) et créé avec create().
 * Renvoie { result, id?, amount?, ambassadorUid?, rate?, already? } ; `result` est un texte court.
 */
async function commissionCore(db, o) {
  const amount = Math.round(Number(o.amount) || 0);
  if (!amount || !o.plan) return { result: 'no_amount_or_plan' };
  const studentRef = db.collection('users').doc(o.uid);
  const ss = await studentRef.get();
  const student = ss.exists ? ss.data() : {};
  const refCode = student.ambassadorRef;
  if (!refCode) return { result: 'no_code' }; // Règle F4 : pas de code au moment du paiement = pas de commission.
  const aq = await db.collection('ambassadors').where('code', '==', refCode).limit(1).get();
  if (aq.empty) return { result: 'unknown_code' };
  const ambDoc = aq.docs[0];
  const ambUid = ambDoc.id;
  const amb = ambDoc.data();
  const aus = await db.collection('users').doc(ambUid).get();
  const ambUser = aus.exists ? aus.data() : {};
  const normEmail = (v) => String(v || '').trim().toLowerCase();
  const normPhone = (v) => String(v || '').replace(/[^0-9]/g, '');
  const phone = (x) => normPhone(x.phone || x.telephone || x.tel);
  const same = ambUid === o.uid
    || (normEmail(ambUser.email) && normEmail(ambUser.email) === normEmail(student.email))
    || (phone(ambUser) && phone(ambUser) === phone(student));
  if (same) return { result: 'self_referral' };
  if (amb.status !== 'active') return { result: 'inactive_code' };

  const prog = await ambassadorProgram(db);
  let rate;
  if (o.product === 'group') rate = prog.rateGroup;
  else if (typeof amb.customRate === 'number' && amb.customRate >= 0 && amb.customRate <= 0.5) rate = amb.customRate;
  else {
    const act = amb.activatedAt ? new Date(amb.activatedAt).getTime() : NaN;
    rate = Number.isFinite(act) && Date.now() - act <= prog.firstMonthDays * DAY_MS ? prog.rateFirstMonth : prog.rateBase;
  }
  const commissionAmount = Math.round(amount * rate);

  // Signalement anti-abus : ≥ 3 filleuls payants distincts le même jour (sans bloquer).
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const recent = await db.collection('ambassador_commissions').where('ambassador_id', '==', ambUid).limit(300).get();
  const distinct = new Set(recent.docs.map((d) => d.data()).filter((c) => (c.created_at || '') >= todayStart.toISOString()).map((c) => c.referred_user_id));
  distinct.add(o.uid);
  const flagged = distinct.size >= 3;

  const iso = nowIso();
  const source = o.source || (o.product === 'group' ? 'groupe' : 'easytransact');
  let already = false;
  try {
    await db.collection('ambassador_commissions').doc(o.commissionId).create({
      ambassador_id: ambUid, referred_user_id: o.uid, plan: o.plan,
      gross_amount: amount, net_amount: amount, rate, commission_amount: commissionAmount,
      status: 'due', flagged_for_review: flagged,
      source, ...(o.ref ? { payment_ref: o.ref } : {}),
      ...(o.campaignId ? { campaignId: o.campaignId } : {}),
      created_at: iso,
    });
  } catch (e) {
    if (!isAlreadyExists(e)) throw e;
    already = true;
  }
  await db.collection('ambassador_events').doc(o.eventKey + '_paid').set({
    code: refCode, type: 'paid', referred_user_id: o.uid, plan: o.plan,
    amount, net_amount: amount, source, ...(o.ref ? { payment_ref: o.ref } : {}), created_at: iso,
  }, { merge: true });

  // Chimis offerts au filleul à l'activation (une seule fois par compte ; pas pour les campagnes de groupe).
  let activationChimis = 0;
  if (o.product !== 'group') {
    const bonus = (prog.activationChimis && prog.activationChimis[String(o.plan).toLowerCase()]) || 0;
    if (bonus > 0) {
      const granted = await db.runTransaction(async (t) => {
        const s = await t.get(studentRef);
        if (!s.exists || s.data().ambassadorActivationBonusAt) return false;
        t.set(studentRef, { credits: inc(bonus), ambassadorActivationBonusAt: iso, ambassadorActivationBonus: bonus }, { merge: true });
        return true;
      });
      if (granted) {
        activationChimis = bonus;
        await db.collection('ambassador_events').doc(o.eventKey + '_activation').set({
          code: refCode, type: 'activation_chimis', referred_user_id: o.uid, plan: o.plan, chimis: bonus, created_at: iso,
        }, { merge: true });
      }
    }
  }
  if (amb.level === 'eclaireur') await db.collection('ambassadors').doc(ambUid).set({ level: 'ambassadeur' }, { merge: true });
  return { result: 'commission_' + commissionAmount, id: o.commissionId, amount: commissionAmount, ambassadorUid: ambUid, rate, already, activationChimis, flagged };
}

/** Commission d'un paiement en ligne. */
async function ambassadorCommission(db, it) {
  const amount = Math.round(Number(it.providerAmount != null ? Math.min(it.providerAmount, it.amount) : it.amount) || 0);
  const r = await commissionCore(db, {
    uid: it.uid, plan: it.plan, amount, product: it.product, campaignId: it.campaignId,
    commissionId: 'et_' + it.ref, eventKey: 'et_' + it.ref, ref: it.ref,
  });
  return r.result;
}

async function postProcess(db, ref) {
  const intentRef = db.collection(COLL).doc(ref);
  const s = await intentRef.get();
  if (!s.exists) return;
  const it = s.data();
  if (it.status !== 'paid' || it.postDone) return;
  const steps = Object.assign({}, it.postSteps || {});
  const errors = [];
  const run = async (name, fn) => {
    if (steps[name]) return;
    try { steps[name] = String(await fn() || 'ok'); }
    catch (e) { errors.push(name + ': ' + e.message); console.error('[payments] postProcess', ref, name, e); }
  };
  if (it.product === 'plan') await run('referral', () => referralBonus(db, it.uid, it.plan));
  if (['plan', 'upgrade', 'group'].includes(it.product)) await run('ambassador', () => ambassadorCommission(db, it));
  if (['upgrade', 'group'].includes(it.product)) {
    await run('journal', async () => {
      await db.collection('upgrades').doc('et_' + ref).set({
        uid: it.uid, email: it.email || '', nouveauPlan: it.plan, montant: it.amount,
        ...(it.campaignId ? { campaignId: it.campaignId } : {}),
        source: 'easytransact', paymentRef: ref, appliedAt: it.paidAt || nowIso(),
      }, { merge: true });
      return 'ok';
    });
  }
  await intentRef.update({
    postSteps: steps,
    postDone: errors.length === 0,
    postError: errors.length ? cleanText(errors.join(' | '), 500) : null,
    updatedAt: nowIso(),
  });
}

/**
 * Rapprochement d'une intention avec EasyTransact (source de vérité).
 * options.force  : ignore la limitation de fréquence et revérifie les états finaux d'échec.
 * options.reopen : (admin uniquement, avec force) revérifie un paiement « rejected » ; seul un SUCCESS
 *                  validé par l'API peut alors l'activer. Un « reversed » n'est JAMAIS rouvert.
 * options.maxMs  : budget de temps pour l'appel à l'API (tâche planifiée).
 * Un webhook n'est qu'un signal : le statut ne change qu'après relecture de l'API.
 */
async function reconcile(db, ref, { force = false, source = 'poll', reopen = false, maxMs } = {}) {
  if (!isValidRef(ref)) return null;
  const intentRef = db.collection(COLL).doc(ref);
  const s = await intentRef.get();
  if (!s.exists) return null;
  let it = s.data();
  const now = Date.now();
  const age = now - new Date(it.createdAt).getTime();

  // États terminaux : décision admin (rejected) ou remboursement constaté (reversed).
  if (it.status === 'reversed') return publicView(it);
  const reopening = it.status === 'rejected' && reopen && force && source === 'admin';
  if (it.status === 'rejected' && !reopening) return publicView(it);

  if (it.status === 'paid') {
    if (!it.postDone) await postProcess(db, ref);
    if (source !== 'webhook' && !force) return publicView(it);
  }
  if (it.status === 'creating') {
    if (age > 5 * 60 * 1000) {
      it = (await markFinal(db, ref, 'create_failed', { error: 'Création interrompue' })) || it;
    }
    return publicView(it);
  }
  const recheckable = RECHECKABLE.includes(it.status);
  if (recheckable && age > RECHECK_WINDOW_MS && !force) return publicView(it);
  if (!force && source !== 'webhook') {
    if (['failed', 'cancelled', 'review'].includes(it.status)) return publicView(it);
    const gap = recheckable ? 60 * 1000 : CHECK_THROTTLE_MS;
    if (it.lastCheckAt && now - new Date(it.lastCheckAt).getTime() < gap) return publicView(it);
  }

  let res;
  try {
    res = await et.getTransactionStatus(db, ref, it.providerRef, { maxMs });
  } catch (e) {
    const errFields = { lastCheckAt: nowIso(), lastCheckError: cleanText(e.message), checkCount: inc(1) };
    const since = it.apiErrorSince || nowIso();
    errFields.apiErrorSince = since;
    if (OPEN_STATUSES.includes(it.status) && now - new Date(since).getTime() > RECHECK_WINDOW_MS) {
      // API injoignable depuis plus de 72 h : on ne laisse pas l'intention ouverte indéfiniment.
      await intentRef.update(Object.assign(errFields, { status: 'review', reviewReason: 'API EasyTransact injoignable depuis plus de 72 h' }));
      await addAlert(db, 'payment_review', it, 'Paiement ' + ref + ' : API EasyTransact injoignable depuis plus de 72 h. Vérifiez manuellement dans le tableau de bord EasyTransact.');
      return publicView(Object.assign({}, it, { status: 'review' }), { apiError: true });
    }
    await intentRef.update(errFields);
    return publicView(it, { apiError: true });
  }
  const checkFields = { lastCheckAt: nowIso(), lastCheckError: null, apiErrorSince: null, checkCount: inc(1) };

  if (!res.found) {
    const linkExp = it.linkExpiresAt ? new Date(it.linkExpiresAt).getTime() : new Date(it.createdAt).getTime() + 60 * 60 * 1000;
    if (OPEN_STATUSES.includes(it.status) && res.ambiguous && et.classify(res.ambiguous.status) === 'success') {
      await intentRef.update(Object.assign({}, checkFields, { status: 'review', reviewReason: 'Transaction renvoyée sans référence (montant ' + res.ambiguous.amount + ')', providerStatus: res.ambiguous.status }));
      await addAlert(db, 'payment_review', it, 'Paiement ' + ref + ' : EasyTransact renvoie une transaction réussie sans référence. Vérifiez dans le tableau de bord EasyTransact puis validez ou refusez.');
      return publicView(Object.assign({}, it, { status: 'review' }));
    }
    if (OPEN_STATUSES.includes(it.status) && now > linkExp + LINK_GRACE_MS) {
      it = (await markFinal(db, ref, 'expired', Object.assign({}, checkFields, { providerStatus: 'NOT_FOUND' }))) || it;
      return publicView(it);
    }
    await intentRef.update(Object.assign({}, checkFields, { providerStatus: 'NOT_FOUND' }));
    return publicView(it);
  }

  const tx = res.tx;
  const cls = et.classify(tx.status);
  checkFields.providerStatus = tx.status;

  if (cls === 'success') {
    if (it.status === 'paid') { await intentRef.update(checkFields); return publicView(it); }
    const problems = validateTx(tx, it);
    if (problems.length) {
      await intentRef.update(Object.assign({}, checkFields, { status: 'review', reviewReason: cleanText(problems.join(' ; ')), providerAmount: tx.amount, providerCurrency: tx.currency }));
      await addAlert(db, 'payment_review', it, 'Paiement ' + ref + ' à vérifier : ' + problems.join(' ; '));
      return publicView(Object.assign({}, it, { status: 'review' }));
    }
    await intentRef.update(checkFields);
    if (recheckable || reopening) await addAlert(db, 'payment_late', it, 'Paiement ' + ref + ' confirmé par l\'opérateur après le statut « ' + it.status + ' » : achat activé.');
    const r = await fulfill(db, ref, tx, { by: 'easytransact' });
    return publicView(r.it);
  }

  // Un « rejected » rouvert par l'admin ne change que sur un SUCCESS validé.
  if (reopening) { await intentRef.update(checkFields); return publicView(it); }

  if (cls === 'reversed') {
    if (it.status === 'paid') {
      await intentRef.update(Object.assign({}, checkFields, { status: 'reversed', reversedAt: nowIso() }));
      await addAlert(db, 'payment_reversed', it, 'Paiement ' + ref + ' (' + it.amount + ' XAF) annulé/remboursé par l\'opérateur APRÈS activation. Retirez manuellement l\'avantage si nécessaire.');
      return publicView(Object.assign({}, it, { status: 'reversed' }));
    }
    if (FINAL_FAIL_STATUSES.includes(it.status)) { await intentRef.update(checkFields); return publicView(it); }
    it = (await markFinal(db, ref, 'failed', checkFields)) || it;
    return publicView(it);
  }

  if (cls === 'failed') {
    if (it.status === 'paid') {
      await intentRef.update(checkFields);
      await addAlert(db, 'payment_review', it, 'Paiement ' + ref + ' activé mais EasyTransact indique maintenant ' + tx.status + '.');
      return publicView(it);
    }
    if (FINAL_FAIL_STATUSES.includes(it.status)) { await intentRef.update(checkFields); return publicView(it); }
    it = (await markFinal(db, ref, 'failed', checkFields)) || it;
    return publicView(it);
  }

  // pending / inconnu : on attend. Au-delà de 72 h sans issue, on passe en revue manuelle.
  if (OPEN_STATUSES.includes(it.status) && age > RECHECK_WINDOW_MS) {
    await intentRef.update(Object.assign({}, checkFields, { status: 'review', reviewReason: 'Statut ' + tx.status + ' depuis plus de 72 h' }));
    await addAlert(db, 'payment_review', it, 'Paiement ' + ref + ' bloqué au statut ' + tx.status + ' depuis plus de 72 h.');
    return publicView(Object.assign({}, it, { status: 'review' }));
  }
  await intentRef.update(checkFields);
  return publicView(it);
}

/** Paiements de l'utilisateur : rapproche ceux encore ouverts (rattrapage après fermeture d'onglet). */
async function sweepUser(db, uid) {
  const snap = await db.collection(COLL).where('uid', '==', uid).limit(50).get();
  const now = Date.now();
  const items = snap.docs.map((d) => d.data()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const newlyPaid = [];
  let checked = 0;
  for (const it of items) {
    const age = now - new Date(it.createdAt).getTime();
    if ((OPEN_STATUSES.includes(it.status) || RECHECKABLE.includes(it.status)) && age < RECHECK_WINDOW_MS && checked < 3) {
      checked++;
      const v = await reconcile(db, it.ref, { source: 'user' });
      if (v && v.status === 'paid') newlyPaid.push(v);
    } else if (it.status === 'paid' && !it.postDone) {
      await postProcess(db, it.ref);
    }
  }
  const fresh = await db.collection(COLL).where('uid', '==', uid).limit(50).get();
  const history = fresh.docs.map((d) => d.data())
    .filter((it) => it.status !== 'creating')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 15)
    .map((it) => publicView(it));
  return { newlyPaid, history };
}

/**
 * Libère les réservations MANUELLES de campagne dont le délai (reservedUntil, 48 h par défaut) est dépassé.
 * Les demandes antérieures à l'introduction du TTL (sans reservedUntil) sont libérées après 7 jours.
 */
async function releaseExpiredManualReservations(db, { max = 50, now = Date.now() } = {}) {
  const snap = await db.collection('groupUpgradeRequests').where('status', '==', 'pending').limit(300).get();
  let released = 0;
  for (const d of snap.docs) {
    if (released >= max) break;
    const r = d.data();
    if (!isManualHold(r)) continue;
    const until = r.reservedUntil ? Date.parse(r.reservedUntil) : Date.parse(r.requestedAt || '') + LEGACY_MANUAL_TTL_MS;
    if (!Number.isFinite(until) || until >= now) continue;
    const reqRef = db.collection('groupUpgradeRequests').doc(d.id);
    const campaignRef = db.collection('groupCampaigns').doc(r.campaignId);
    const ok = await db.runTransaction(async (t) => {
      const [rs, cs] = await Promise.all([t.get(reqRef), t.get(campaignRef)]);
      if (!rs.exists) return false;
      const cur = rs.data();
      if (cur.status !== 'pending' || !isManualHold(cur)) return false;
      const u2 = cur.reservedUntil ? Date.parse(cur.reservedUntil) : Date.parse(cur.requestedAt || '') + LEGACY_MANUAL_TTL_MS;
      if (!Number.isFinite(u2) || u2 >= now) return false;
      t.update(reqRef, { status: 'expired', releasedAt: nowIso(), releaseReason: 'manual_ttl', updatedAt: nowIso() });
      if (cs.exists) t.update(campaignRef, { reservedPlaces: Math.max(0, (cs.data().reservedPlaces || 0) - 1), updatedAt: nowIso() });
      return true;
    });
    if (ok) released++;
  }
  return released;
}

/** Tâche planifiée : rapproche les paiements ouverts, relance les traitements annexes, libère les réservations expirées. */
async function sweepAll(db, { budgetMs = 15000, perCallMs = 6000, max = 40 } = {}) {
  const start = Date.now();
  const stats = { checked: 0, paid: 0, failed: 0, post: 0, errors: 0, released: 0, rechecked: 0 };
  try { stats.released = await releaseExpiredManualReservations(db, { max: 50 }); }
  catch (e) { stats.errors++; console.error('[payments] libération des réservations manuelles', e); }

  const [pending, creating, expired, createFailed, postTodo] = await Promise.all([
    db.collection(COLL).where('status', '==', 'pending').limit(200).get(),
    db.collection(COLL).where('status', '==', 'creating').limit(50).get(),
    db.collection(COLL).where('status', '==', 'expired').limit(100).get(),
    db.collection(COLL).where('status', '==', 'create_failed').limit(50).get(),
    db.collection(COLL).where('status', '==', 'paid').where('postDone', '==', false).limit(50).get(),
  ]);
  const byCheck = (a, b) => String(a.lastCheckAt || '').localeCompare(String(b.lastCheckAt || ''));
  const open = [...creating.docs, ...pending.docs].map((d) => d.data()).sort(byCheck);
  // Paiements tardifs : expirés / création échouée, jusqu'à 72 h (10 min d'écart d'abord, 1 h après 3 h).
  const late = [...expired.docs, ...createFailed.docs].map((d) => d.data()).filter((it) => {
    const age = Date.now() - new Date(it.createdAt).getTime();
    if (!(age < RECHECK_WINDOW_MS)) return false;
    const gap = age < 3 * 3600 * 1000 ? 9 * 60 * 1000 : 55 * 60 * 1000;
    return !it.lastCheckAt || Date.now() - new Date(it.lastCheckAt).getTime() >= gap;
  }).sort(byCheck);
  for (const it of [...open, ...late]) {
    if (Date.now() - start + perCallMs > budgetMs || stats.checked >= max) break;
    if (Date.now() - new Date(it.createdAt).getTime() < 90 * 1000) continue; // laisser le navigateur finir
    stats.checked++;
    const wasLate = RECHECKABLE.includes(it.status);
    if (wasLate) stats.rechecked++;
    try {
      const v = await reconcile(db, it.ref, { source: 'cron', maxMs: perCallMs });
      if (v && v.status === 'paid') stats.paid++;
      if (v && FINAL_FAIL_STATUSES.includes(v.status) && !wasLate) stats.failed++;
    } catch (e) { stats.errors++; console.error('[payments] sweep', it.ref, e); }
  }
  for (const d of postTodo.docs) {
    if (Date.now() - start > budgetMs) break;
    try { await postProcess(db, d.id); stats.post++; } catch (e) { stats.errors++; }
  }
  return stats;
}

module.exports = {
  getDb, httpError, isValidRef, publicView, createCheckout, reconcile, fulfill, markFinal,
  postProcess, sweepUser, sweepAll, addAlert, buildOrder, loadPromos, activationUpdates,
  commissionCore, ambassadorProgram, releaseExpiredManualReservations, isManualHold, MANUAL_TTL_MS, COLL,
  _internal: { planUpdates, validateTx },
};
