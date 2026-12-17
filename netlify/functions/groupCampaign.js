'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — campagnes de groupe (administration) + infos publiques d'une campagne.
//
// Activation d'un membre (confirm) : MÊME logique que le paiement en ligne
// (_payments.activationUpdates, mode achat) — planExpiry toujours renseigné (même forfait actif :
// la durée s'ajoute ; expiré : maintenant + 1 an ; forfait supérieur / établissement conservé),
// chimis AJOUTÉS au solde (jamais écrasés).
// confirm est IDEMPOTENT : la demande est relue dans la transaction, la commission ambassadeur a
// l'identifiant déterministe `grp_<campaignId>_<uid>` (taux : config/ambassadorProgram).
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');
const crypto = require('crypto');
if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const sec = require('./_security');
const pricing = require('./_pricing');
const pay = require('./_payments');

const inc = (n) => admin.firestore.FieldValue.increment(n);
const httpError = pay.httpError;
// Paliers proposables en campagne : forfaits individuels payants de _pricing (prix par défaut = prix catalogue).
const PLANS = Object.fromEntries(Object.entries(pricing.PLAN_CONFIG).map(([k, v]) => [k, {
  label: v.icon + ' ' + v.label + ' — ' + v.credits.toLocaleString('fr-FR') + ' chimis', credits: v.credits, prixFCFA: v.prixFCFA,
}]));

function isoDate(value) { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
const nowIso = () => new Date().toISOString();

exports.handler = async (event) => {
  let headers;
  try { headers = sec.securityHeaders(sec.assertOrigin(event)); }
  catch (_e) { return { statusCode: 403, headers: sec.securityHeaders(''), body: JSON.stringify({ error: 'Origine non autorisée' }) }; }
  const response = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  if (event.httpMethod !== 'POST') return response(405, { error: 'Méthode non autorisée' });
  if (!sec.rateLimit(sec.clientIp(event) + ':gc', { limit: 90, windowMs: 60000 })) return response(429, { error: 'Trop de requêtes, patientez une minute.' });

  try {
    const body = sec.body(event, 50000);
    const action = body.action;

    if (action === 'publicInfo') {
      const id = sec.safeId(body.campaignId);
      if (!id) return response(400, { error: 'Campagne manquante' });
      const snap = await db.collection('groupCampaigns').doc(id).get();
      if (!snap.exists) return response(404, { error: 'Campagne introuvable' });
      const c = snap.data();
      const expired = c.expiresAt && new Date(c.expiresAt).getTime() < Date.now();
      const used = (c.usedPlaces || 0) + (c.reservedPlaces || 0);
      return response(200, { ok: true, campaign: { id, name: c.name, targetPlan: c.targetPlan, planLabel: PLANS[c.targetPlan]?.label || c.targetPlan, priceFCFA: c.priceFCFA, maxPlaces: c.maxPlaces, usedPlaces: used, remainingPlaces: Math.max(0, (c.maxPlaces || 0) - used), expiresAt: c.expiresAt, expired, status: c.status || 'active' } });
    }

    // ── Actions administrateur ────────────────────────────────────────────────
    let decoded;
    try { decoded = await sec.verifyAuth(event); }
    catch (e) { return response(e.status || 401, { error: 'Session invalide ou révoquée' }); }
    if (!sec.isAdmin(decoded)) return response(403, { error: 'Accès refusé' });
    const adminUid = decoded.uid;

    if (action === 'create') {
      const p = body.payload || {};
      const targetPlan = String(p.targetPlan || '').toLowerCase();
      const name = String(p.name || '').replace(/[<>]/g, '').trim().slice(0, 120);
      const maxPlaces = Number.parseInt(p.maxPlaces, 10);
      const profile = String(p.profile || 'student').toLowerCase();
      const permanent = p.permanent === true || p.permanent === 'true';
      const expiresAt = permanent ? null : isoDate(p.expiresAt);
      if (!PLANS[targetPlan]) return response(400, { error: 'Palier invalide' });
      // Prix de la campagne : celui saisi, sinon le prix catalogue du palier (_pricing).
      const rawPrice = p.priceFCFA;
      const priceFCFA = (rawPrice === undefined || rawPrice === null || rawPrice === '') ? PLANS[targetPlan].prixFCFA : Number.parseInt(rawPrice, 10);
      if (!name || !['stats', 'student'].includes(profile) || !Number.isInteger(maxPlaces) || maxPlaces < 1 || maxPlaces > 100000 || !Number.isInteger(priceFCFA) || priceFCFA < 0 || (!permanent && (!expiresAt || new Date(expiresAt).getTime() <= Date.now()))) return response(400, { error: 'Nom, profil, palier, prix, places et date d’expiration valides requis' });
      const id = crypto.randomBytes(10).toString('hex');
      const doc = { id, name, targetPlan, profile, permanent, priceFCFA, maxPlaces, usedPlaces: 0, status: 'active', createdAt: nowIso(), createdBy: adminUid, reservedPlaces: 0, expiresAt };
      if (p.maxManualReservations !== undefined && p.maxManualReservations !== null && p.maxManualReservations !== '') {
        const mm = Number.parseInt(p.maxManualReservations, 10);
        if (!Number.isInteger(mm) || mm < 0 || mm > maxPlaces) return response(400, { error: 'Plafond de réservations manuelles invalide (0 à ' + maxPlaces + ').' });
        doc.maxManualReservations = mm;
      }
      await db.collection('groupCampaigns').doc(id).set(doc);
      return response(200, { ok: true, id, profile, permanent, priceFCFA, url: '/upgrade-groupe.html?campagne=' + id });
    }
    if (action === 'list') {
      const snap = await db.collection('groupCampaigns').orderBy('createdAt', 'desc').limit(100).get();
      const campaigns = snap.docs.map(d => ({ id: d.id, ...d.data(), remainingPlaces: Math.max(0, (d.data().maxPlaces || 0) - (d.data().usedPlaces || 0) - (d.data().reservedPlaces || 0)) }));
      return response(200, { ok: true, campaigns });
    }
    if (action === 'setQuota') {
      const id = sec.safeId(body.campaignId); const maxPlaces = Number.parseInt(body.payload?.maxPlaces, 10);
      if (!id || !Number.isInteger(maxPlaces) || maxPlaces < 1) return response(400, { error: 'Quota invalide' });
      const ref = db.collection('groupCampaigns').doc(id);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || maxPlaces < (snap.data().usedPlaces || 0) + (snap.data().reservedPlaces || 0)) throw httpError(400, 'quota', 'Le quota ne peut pas être inférieur aux places confirmées ou réservées');
        const upd = { maxPlaces, updatedAt: nowIso(), updatedBy: adminUid };
        const mm = body.payload?.maxManualReservations;
        if (mm !== undefined && mm !== null && mm !== '') {
          const n = Number.parseInt(mm, 10);
          if (!Number.isInteger(n) || n < 0 || n > maxPlaces) throw httpError(400, 'quota', 'Plafond de réservations manuelles invalide.');
          upd.maxManualReservations = n;
        }
        tx.update(ref, upd);
      });
      return response(200, { ok: true, msg: 'Quota mis à jour' });
    }
    if (action === 'listRequests') {
      const snap = await db.collection('groupUpgradeRequests').orderBy('requestedAt', 'desc').limit(300).get();
      return response(200, { ok: true, requests: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
    }

    if (action === 'confirm') {
      const requestId = sec.safeId(body.requestId, 200); if (!requestId) return response(400, { error: 'Demande manquante' });
      const reqRef = db.collection('groupUpgradeRequests').doc(requestId);
      const result = await db.runTransaction(async (tx) => {
        // Relecture DANS la transaction : un double clic / deux admins ne confirment jamais deux fois.
        const reqSnap = await tx.get(reqRef);
        if (!reqSnap.exists) throw httpError(404, 'request_unknown', 'Demande introuvable');
        const req = reqSnap.data();
        if (req.status === 'confirmed') return { already: true, req };
        if (!['pending', 'waitlist', 'expired'].includes(req.status)) throw httpError(400, 'request_closed', 'Cette demande a déjà été traitée');
        if (!sec.safeId(req.uid) || !sec.safeId(req.campaignId)) throw httpError(400, 'request_invalid', 'Demande invalide');
        const campaignRef = db.collection('groupCampaigns').doc(req.campaignId);
        const userRef = db.collection('users').doc(req.uid);
        const [campaignSnap, userSnap] = await Promise.all([tx.get(campaignRef), tx.get(userRef)]);
        if (!campaignSnap.exists || !userSnap.exists) throw httpError(404, 'not_found', 'Campagne ou utilisateur introuvable');
        const c = campaignSnap.data(); const u = userSnap.data() || {};
        const holdsPlace = req.status === 'pending';
        const taken = (c.usedPlaces || 0) + (c.reservedPlaces || 0);
        if (!holdsPlace && (c.usedPlaces || 0) >= (c.maxPlaces || 0)) throw httpError(409, 'quota', 'Quota atteint : augmentez le quota avant de confirmer cette demande');
        if (holdsPlace && taken > (c.maxPlaces || 0)) throw httpError(409, 'quota', 'Quota atteint : vérifiez le quota avant de confirmer cette demande');
        if (!PLANS[req.targetPlan]) throw httpError(400, 'plan', 'Palier invalide');
        const now = Date.now();
        const r = pay.activationUpdates(u, req.targetPlan, { now, creditsMode: 'add' });
        tx.update(userRef, Object.assign({}, r.out, { updatedAt: new Date(now).toISOString(), updatedBy: 'admin_group_upgrade' }));
        const campUpd = { usedPlaces: inc(1), updatedAt: nowIso() };
        if (holdsPlace) campUpd.reservedPlaces = Math.max(0, (c.reservedPlaces || 0) - 1);
        tx.update(campaignRef, campUpd);
        tx.update(reqRef, { status: 'confirmed', confirmedAt: nowIso(), confirmedBy: adminUid, reservedUntil: null });
        return { already: false, req, email: u.email || req.email || '', oldPlan: pricing.effectivePlan(u, now), grant: r.grant, kept: r.kept };
      });
      const req = result.req;

      if (!result.already) {
        // Journal : identifiant déterministe → jamais de doublon.
        await db.collection('upgrades').doc('grp_' + req.campaignId + '_' + req.uid).set({
          uid: req.uid, email: result.email, ancienPlan: result.oldPlan, nouveauPlan: req.targetPlan, montant: req.priceFCFA,
          campaignId: req.campaignId, requestId, appliedAt: nowIso(),
        }, { merge: true });
      }

      // Commission ambassadeur : une ligne par membre payant, identifiant déterministe `grp_<campagne>_<uid>`
      // (rejouable sans risque). Une demande réglée EN LIGNE a déjà sa commission (et_<ref>) : rien à faire ici.
      let commissionInfo = null;
      if (!(req.paymentMode === 'online' && req.paymentRef && result.already)) {
        try {
          const id = 'grp_' + req.campaignId + '_' + req.uid;
          const cm = await pay.commissionCore(db, {
            uid: req.uid, plan: req.targetPlan, amount: req.priceFCFA, product: 'group', campaignId: req.campaignId,
            commissionId: id, eventKey: id, ref: null, source: 'groupe',
          });
          if (cm.id) commissionInfo = { id: cm.id, amount: cm.amount, ambassadorUid: cm.ambassadorUid };
        } catch (ambErr) {
          console.error('groupCampaign ambassador commission error:', ambErr);
          // Ne bloque jamais la confirmation de l'upgrade pour une erreur de commission (rejouable : relancer « confirm »).
        }
      }

      return response(200, {
        ok: true, already: !!result.already,
        msg: result.already ? 'Demande déjà confirmée (aucune opération en double).' : (result.kept ? 'Demande confirmée : forfait supérieur conservé, chimis crédités.' : 'Demande confirmée et upgrade appliqué'),
        commission: commissionInfo, grant: result.grant || null,
      });
    }

    if (action === 'reject') {
      const requestId = sec.safeId(body.requestId, 200); if (!requestId) return response(400, { error: 'Demande manquante' });
      const ref = db.collection('groupUpgradeRequests').doc(requestId);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw httpError(404, 'request_unknown', 'Demande introuvable');
        const req = snap.data();
        if (!['pending', 'waitlist', 'expired'].includes(req.status)) throw httpError(400, 'request_closed', 'Cette demande a déjà été traitée');
        let cs = null; const campaignRef = db.collection('groupCampaigns').doc(req.campaignId);
        if (req.status === 'pending') cs = await tx.get(campaignRef);
        if (cs && cs.exists) tx.update(campaignRef, { reservedPlaces: Math.max(0, (cs.data().reservedPlaces || 0) - 1), updatedAt: nowIso() });
        tx.update(ref, { status: 'rejected', rejectedAt: nowIso(), rejectedBy: adminUid, reservedUntil: null });
      });
      return response(200, { ok: true, msg: 'Demande refusée' });
    }
    return response(400, { error: 'Action inconnue' });
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur');
    if (pe.status >= 500) console.error('groupCampaign error:', e);
    return response(pe.status, { error: pe.message });
  }
};
