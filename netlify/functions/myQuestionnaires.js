// ══════════════════════════════════════════════════════════════════════════════
// Noria Statistique — « Mes questionnaires publiés » (server-side)
//   action "list"      : TOUS les questionnaires publiés par l'utilisateur (lien répondant,
//                        token admin, nombre de réponses), triés du plus récent au plus ancien,
//                        avec curseur : { limit?, cursor? } → { items, nextCursor }.
//   action "republish" : met à jour titre / questions (nettoyées comme à la publication,
//                        réglages d'échelle conservés) en gardant le même lien et le même token.
//   action "setVisible", "setLimits" (closesAt, maxResponses, maxAttempts, timeLimitSeconds,
//                        description, closedMessage), "duplicate", "delete".
// Le token admin n'est jamais exposé publiquement : il n'est renvoyé qu'au
// propriétaire authentifié (owner_uid), via l'Admin SDK.
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();
const sec = require('./_security');
const qc = require('./_qclean');

const MAX_PAGE = 100;               // éléments par page de « list »
const DELETE_BUDGET_MS = 7000;      // temps maximal d'une suppression avant de rendre la main (partial)
const BATCH = 400;

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (e) { return { statusCode: e.status || 403, headers: sec.securityHeaders(sec.originOf(event)), body: JSON.stringify({ error: 'Origine non autorisée.' }) }; }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  const headers = sec.securityHeaders(origin);
  const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Méthode non autorisée' });

  if (!sec.rateLimit('myq:' + sec.clientIp(event), { limit: 120, windowMs: 60000 })) {
    return reply(429, { error: 'Trop de requêtes, réessayez dans une minute.' });
  }

  let uid;
  try { uid = (await sec.verifyAuth(event)).uid; }
  catch (e) { return reply(e.status || 401, { error: e.message || 'Session invalide ou expirée.' }); }

  let body;
  try { body = sec.body(event, 700000); }
  catch (e) { return reply(e.status || 400, { error: e.message || 'JSON invalide' }); }

  const action = typeof body.action === 'string' ? body.action : '';
  // Anti-abus : actions qui modifient/suppriment limitées par utilisateur
  if (['delete', 'setVisible', 'republish', 'duplicate', 'setLimits'].includes(action)) {
    if (!(await sec.rateLimitDurable('qmut:' + uid, { limit: 20, windowMs: 60000 }))) {
      return reply(429, { error: 'Trop de requêtes, réessayez dans une minute.' });
    }
  }

  const nowIso = () => new Date().toISOString();
  async function ownedQid() {
    const qid = sec.safeId(body.qid, 100);
    if (!qid) return { err: reply(400, { error: 'qid invalide.' }) };
    const own = await db.collection('questionnaire_admin').doc(qid).get();
    if (!own.exists || own.data().owner_uid !== uid) return { err: reply(403, { error: 'Ce questionnaire ne vous appartient pas.' }) };
    return { qid };
  }

  async function deleteWhere(colName, field, value, deadline) {
    let total = 0;
    for (;;) {
      if (Date.now() > deadline) return { total, done: false };
      const snap = await db.collection(colName).where(field, '==', value).limit(BATCH).get();
      if (snap.empty) return { total, done: true };
      const batch = db.batch();
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
      total += snap.size;
      if (snap.size < BATCH) return { total, done: true };
    }
  }
  async function deleteCounters(qid, deadline) {
    for (;;) {
      if (Date.now() > deadline) return false;
      const snap = await db.collection('questionnaire_attempt_counters')
        .where(admin.firestore.FieldPath.documentId(), '>=', qid + '_')
        .where(admin.firestore.FieldPath.documentId(), '<', qid + '_').limit(BATCH).get();
      if (snap.empty) return true;
      const batch = db.batch();
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
      if (snap.size < BATCH) return true;
    }
  }

  try {
    // ── LISTE (tri AVANT limite, curseur) ─────────────────────────────────
    // Index Firestore requis : questionnaire_admin (owner_uid ASC, created_at DESC).
    if (action === 'list') {
      const limit = Math.min(MAX_PAGE, Math.max(1, parseInt(body.limit, 10) || MAX_PAGE));
      let q = db.collection('questionnaire_admin').where('owner_uid', '==', uid).orderBy('created_at', 'desc');
      if (body.cursor !== undefined && body.cursor !== null && body.cursor !== '') {
        const cid = sec.safeId(body.cursor, 100);
        if (!cid) return reply(400, { error: 'cursor invalide.' });
        const cSnap = await db.collection('questionnaire_admin').doc(cid).get();
        if (!cSnap.exists || cSnap.data().owner_uid !== uid) return reply(400, { error: 'cursor invalide.' });
        q = q.startAfter(cSnap);
      }
      const adminSnap = await q.limit(limit).get();
      const rows = adminSnap.docs.map(d => ({ qid: d.id, adminToken: d.data().admin_token, createdAt: d.data().created_at || '' }));
      const items = await Promise.all(rows.map(async (r) => {
        let title = 'Questionnaire', nVars = 0, visible = true, closesAt = '', maxResponses = 0, responses = null;
        let qd;
        try {
          const qs = await db.collection('questionnaires').doc(r.qid).get();
          if (!qs.exists) return null; // questionnaire supprimé
          qd = qs.data();
        } catch (e) { qd = null; }
        if (qd) {
          title = qd.title || title;
          nVars = qc.parseStoredVariables(qd.variables).length;
          const st = qd.settings || {};
          visible = st.isVisible !== false;
          closesAt = st.closesAt || '';
          maxResponses = Number.isInteger(st.maxResponses) ? st.maxResponses : 0;
          if (Number.isInteger(qd.responseCount)) responses = qd.responseCount;
        }
        if (responses === null) {
          try { responses = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', r.qid), 5000); }
          catch (e) { responses = null; }
        }
        return { qid: r.qid, adminToken: r.adminToken, createdAt: r.createdAt, title, nVars, visible, closesAt, maxResponses, responses };
      }));
      const nextCursor = adminSnap.size === limit ? adminSnap.docs[adminSnap.size - 1].id : null;
      return reply(200, { ok: true, items: items.filter(Boolean), nextCursor });
    }

    // ── AJOUT : questionnaire lié à une mission non clôturée = verrouillé pour l'étudiant ──
    // Concerne republier (variables/titre), ouvrir/fermer, limites et suppression : le service payé
    // et les données de l'analyste restent cohérents jusqu'à la clôture de la mission.
    if (['republish', 'setVisible', 'setLimits', 'delete'].includes(action)) {
      const lqid = sec.safeId(body.qid, 100);
      if (lqid) {
        const la = await db.collection('questionnaire_admin').doc(lqid).get();
        const lmid = la.exists && la.data().owner_uid === uid ? sec.safeId(la.data().mission_id, 40) : null;
        if (lmid) {
          const lm = await db.collection('missions').doc(lmid).get();
          if (lm.exists && lm.data().status !== 'cloturee') {
            return reply(409, { error: 'Ce questionnaire est lié à une mission en cours : il est verrouillé jusqu’à la clôture de la mission. Écrivez à l’analyste dans « Mes missions » pour toute modification.', code: 'mission_locked' });
          }
        }
      }
    }

    // ── REPUBLIER (même lien, même token) ─────────────────────────────────
    if (action === 'republish') {
      const o = await ownedQid(); if (o.err) return o.err;
      const patch = { updated_at: nowIso() };
      let n = 0;
      if (body.title !== undefined) {
        if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 500) return reply(400, { error: 'Titre invalide.' });
        patch.title = body.title.trim(); n++;
      }
      if (body.variables !== undefined) {
        let cleaned;
        try { cleaned = qc.cleanVariables(body.variables); }
        catch (e) { return reply(e.status || 400, { error: e.message }); }
        patch.variables = cleaned.json; n++;
      }
      let lim;
      try { lim = qc.parseLimits({ description: body.description, closedMessage: body.closedMessage }, true); }
      catch (e) { return reply(e.status || 400, { error: e.message }); }
      Object.assign(patch, lim.top); n += Object.keys(lim.top).length;
      if (!n) return reply(400, { error: 'Rien à mettre à jour.' });
      await db.collection('questionnaires').doc(o.qid).update(patch);
      return reply(200, { ok: true, qid: o.qid });
    }

    // ── OUVRIR / FERMER les réponses (propriétaire uniquement) ───────────
    if (action === 'setVisible') {
      const o = await ownedQid(); if (o.err) return o.err;
      if (typeof body.visible !== 'boolean') return reply(400, { error: 'visible (booléen) requis.' });
      await db.collection('questionnaires').doc(o.qid).update({ 'settings.isVisible': body.visible, updated_at: nowIso() });
      return reply(200, { ok: true, qid: o.qid, visible: body.visible });
    }

    // ── LIMITES : clôture, plafonds, minuteur, textes ─────────────────────
    // Appliquées côté serveur par startAttempt / submitAttempt. Seules les clés PRÉSENTES sont modifiées
    // (le front historique envoie toujours closesAt + maxResponses).
    if (action === 'setLimits') {
      const o = await ownedQid(); if (o.err) return o.err;
      let lim;
      try { lim = qc.parseLimits(body, true); }
      catch (e) { return reply(e.status || 400, { error: e.message }); }
      const upd = { updated_at: nowIso() };
      for (const [k, v] of Object.entries(lim.settings)) upd['settings.' + k] = v;
      Object.assign(upd, lim.top);
      if (Object.keys(upd).length === 1) return reply(400, { error: 'Aucun réglage à mettre à jour.' });
      if (lim.settings.maxResponses > 0) {
        // Active le compteur transactionnel : amorçage avec le nombre réel de réponses.
        try { upd.responseCount = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', o.qid)); } catch (e) { /* amorçage paresseux dans submitAttempt */ }
      }
      await db.collection('questionnaires').doc(o.qid).update(upd);
      const out = { ok: true, qid: o.qid };
      for (const [k, v] of Object.entries(lim.settings)) out[k] = v;
      Object.assign(out, lim.top);
      return reply(200, out);
    }

    // ── DUPLIQUER (nouveau lien + nouveau token, sans les réponses) ───────
    if (action === 'duplicate') {
      const o = await ownedQid(); if (o.err) return o.err;
      const src = await db.collection('questionnaires').doc(o.qid).get();
      if (!src.exists) return reply(404, { error: 'Questionnaire introuvable.' });
      const owned = await qc.countDocs(db.collection('questionnaire_admin').where('owner_uid', '==', uid));
      if (owned >= qc.QUOTA_MAX) return reply(403, { error: 'Limite de ' + qc.QUOTA_MAX + ' questionnaires atteinte. Supprimez-en avant de dupliquer.', code: 'quota' });
      const sd = src.data();
      const newQid = db.collection('questionnaires').doc().id;
      const adminToken = require('crypto').randomBytes(15).toString('hex');
      const createdAt = nowIso();
      const baseTitle = String(sd.title || 'Questionnaire').replace(/ \(copie\)$/, '');
      const settings = Object.assign({}, sd.settings || {}, { isVisible: true, closesAt: '', maxResponses: 0 });
      await db.collection('questionnaires').doc(newQid).set({
        qid: newQid, title: (baseTitle + ' (copie)').slice(0, 500), variables: sd.variables || '[]', description: sd.description || '', closedMessage: sd.closedMessage || '',
        created_at: createdAt, owner_uid: uid, settings,
      });
      await db.collection('questionnaire_admin').doc(newQid).set({ admin_token: adminToken, owner_uid: uid, created_at: createdAt });
      return reply(200, { ok: true, qid: newQid, adminToken });
    }

    // ── SUPPRIMER : même purge complète qu'adminAction.purgeQuestionnaire ──
    // (questionnaire fermé → réponses → tentatives → compteurs → questionnaire → token admin → balayage final).
    // Par lots avec budget de temps : si le budget est dépassé on renvoie { partial:true, remaining }
    // et le jeton admin est CONSERVÉ — rappeler « delete » pour continuer.
    if (action === 'delete') {
      const o = await ownedQid(); if (o.err) return o.err;
      if (body.confirm !== true) return reply(400, { error: 'Confirmation requise.' });
      const qid = o.qid;
      const deadline = Date.now() + DELETE_BUDGET_MS;
      // 1) Fermer d'abord (plus aucune nouvelle réponse : submitAttempt re-vérifie isVisible)
      try { await db.collection('questionnaires').doc(qid).update({ 'settings.isVisible': false }); } catch (e) { /* ignore */ }
      // 2) Réponses, 3) tentatives, 4) compteurs
      const rs = await deleteWhere('responses', 'questionnaire_id', qid, deadline);
      let deleted = rs.total, done = rs.done;
      if (done) { const as = await deleteWhere('attempts', 'qid', qid, deadline); done = as.done; }
      if (done) done = await deleteCounters(qid, deadline);
      if (!done) {
        let remaining = null;
        try { remaining = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', qid)); } catch (e) { /* ignore */ }
        return reply(200, { ok: true, qid, partial: true, remaining, deletedResponses: deleted });
      }
      // 5) Questionnaire puis token admin, 6) balayage final (réponse envoyée pendant la suppression)
      await db.collection('questionnaires').doc(qid).delete();
      await db.collection('questionnaire_admin').doc(qid).delete();
      const sweep = await deleteWhere('responses', 'questionnaire_id', qid, Date.now() + DELETE_BUDGET_MS);
      deleted += sweep.total;
      return reply(200, { ok: true, qid, deletedResponses: deleted });
    }

    return reply(400, { error: 'action invalide (list|republish|setVisible|setLimits|duplicate|delete)' });
  } catch (e) {
    console.error('myQuestionnaires:', e && e.message);
    const pe = sec.publicError(e, 'Erreur serveur.');
    return reply(pe.status, { error: pe.message });
  }
};
