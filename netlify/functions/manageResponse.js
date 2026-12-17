// StatAnalyse Pro — administration serveur des réponses d’un questionnaire.
// Toutes les opérations sensibles passent par l’Admin SDK et un token privé
// conservé dans questionnaire_admin, jamais dans un document public.
//
// Actions :
//   list   { adminToken, limit?(≤1000), startAfter?, format? }
//          → { ok, qid, responses:[{_id,data,created_at,updatedAt}], nextCursor|null,
//              (1re page seulement) title, variables, total }
//          Pagination par curseur (identifiant de la dernière réponse). Sans curseur : 1re page.
//          Les réponses « cases à cocher » sont renvoyées au format historique « a, b »
//          sauf si format:'array' (tableaux JSON).
//   update { adminToken, responseId, data }
//   delete { adminToken, responseId }

const crypto = require('crypto');
const admin = require('firebase-admin');
if (!admin.apps.length) {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT manquant');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) });
}
const db = admin.firestore();
const sec = require('./_security');
const qc = require('./_qclean');

const MAX_LIMIT = 1000;
const PAGE_BYTES_BUDGET = 4500000; // la réponse Netlify est plafonnée à ~6 Mo

function timingEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function resolveQidFromToken(adminToken) {
  const snap = await db.collection('questionnaire_admin')
    .where('admin_token', '==', adminToken)
    .limit(1)
    .get();
  if (snap.empty) return null;
  // Comparaison à temps constant (en plus de la recherche par égalité côté Firestore)
  return timingEqual(snap.docs[0].data().admin_token, adminToken) ? snap.docs[0].id : null;
}

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (e) { return { statusCode: e.status || 403, headers: sec.securityHeaders(sec.originOf(event)), body: JSON.stringify({ error: 'Origine non autorisée.' }) }; }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  const headers = sec.securityHeaders(origin);
  const response = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
  if (event.httpMethod !== 'POST') return response(405, { error: 'Méthode non autorisée' });

  // Anti-bruteforce du token admin : plafond par IP (durable, échec ouvert)
  if (!(await sec.rateLimitDurable('mr:' + sec.clientIp(event), { limit: 60, windowMs: 60000 }))) {
    return response(429, { error: 'Trop de requêtes, réessayez dans une minute.' });
  }

  let body;
  try { body = sec.body(event, 600000); }
  catch (e) { return response(e.status || 400, { error: e.message || 'JSON invalide' }); }

  const action = body.action;
  const adminToken = body.adminToken;
  const responseId = body.responseId;
  const data = body.data;

  if (!['list', 'update', 'delete'].includes(action)) {
    return response(400, { error: 'action invalide (list|update|delete)' });
  }
  if (typeof adminToken !== 'string' || adminToken.length < 16 || adminToken.length > 256) {
    return response(401, { error: 'Token admin invalide' });
  }

  try {
    const qid = await resolveQidFromToken(adminToken);
    if (!qid) return response(403, { error: 'Token admin invalide.' });

    if (action === 'list') {
      const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(body.limit, 10) || MAX_LIMIT));
      const arrays = body.format === 'array';
      const cursor = (body.startAfter !== undefined && body.startAfter !== null && body.startAfter !== '') ? sec.safeId(body.startAfter, 150) : null;
      if (body.startAfter && !cursor) return response(400, { error: 'startAfter invalide' });
      const first = !cursor;

      const out = { ok: true, qid };
      if (first) {
        const qSnap = await db.collection('questionnaires').doc(qid).get();
        if (!qSnap.exists) return response(404, { error: 'Questionnaire introuvable.' });
        const qData = qSnap.data();
        out.title = qData.title;
        out.variables = qData.variables;
        try { out.total = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', qid)); } catch (_e) { out.total = null; }
      }

      // Ordre par identifiant de document (chronologique pour les réponses récentes) : aucun index composite requis.
      let q = db.collection('responses').where('questionnaire_id', '==', qid)
        .orderBy(admin.firestore.FieldPath.documentId());
      if (cursor) q = q.startAfter(cursor);
      q = q.select('data', 'created_at', 'updatedAt').limit(limit);
      const snap = await q.get();
      const responses = [];
      let bytes = 0, lastId = null, cut = false;
      for (const d of snap.docs) {
        const r = d.data();
        const item = { _id: d.id, data: arrays ? r.data : qc.legacyJson(r.data), created_at: r.created_at };
        if (r.updatedAt !== undefined) item.updatedAt = r.updatedAt;
        const sz = Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (responses.length && bytes + sz > PAGE_BYTES_BUDGET) { cut = true; break; }
        bytes += sz;
        responses.push(item);
        lastId = d.id;
      }
      out.responses = responses;
      out.nextCursor = (cut || snap.size === limit) ? lastId : null;
      return response(200, out);
    }

    if (typeof responseId !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(responseId)) {
      return response(400, { error: 'responseId invalide' });
    }
    const respRef = db.collection('responses').doc(responseId);

    if (action === 'update') {
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return response(400, { error: 'data invalide' });
      }
      const respDoc = await respRef.get();
      if (!respDoc.exists || respDoc.data().questionnaire_id !== qid) {
        return response(404, { error: "Cette réponse n'appartient pas à ce questionnaire." });
      }
      // Clés limitées aux questions du questionnaire ; valeurs neutralisées comme à la soumission.
      const qSnap = await db.collection('questionnaires').doc(qid).get();
      const names = qSnap.exists ? qc.parseStoredVariables(qSnap.data().variables).map(v => String(v.name)) : Object.keys(data);
      const clean = {};
      for (const name of names) {
        if (!Object.prototype.hasOwnProperty.call(data, name)) continue;
        const v = data[name];
        if (Array.isArray(v)) clean[name] = v.filter(x => typeof x === 'string' || typeof x === 'number').map(x => qc.neutral(String(x)));
        else if (typeof v === 'string') clean[name] = qc.neutral(v);
        else if (typeof v === 'number' && Number.isFinite(v)) clean[name] = String(v);
        else if (v === null || v === undefined) clean[name] = '';
      }
      const serialized = JSON.stringify(clean);
      if (Buffer.byteLength(serialized, 'utf8') > qc.MAX_ANSWERS_BYTES) return response(413, { error: 'data trop volumineuse' });
      await respRef.update({ data: serialized, updatedAt: Date.now() });
      return response(200, { ok: true });
    }

    // delete : suppression + décrément transactionnel du compteur responseCount (s'il existe)
    const qRef = db.collection('questionnaires').doc(qid);
    const found = await db.runTransaction(async (tx) => {
      const rd = await tx.get(respRef);
      if (!rd.exists || rd.data().questionnaire_id !== qid) return false;
      const qs = await tx.get(qRef);
      tx.delete(respRef);
      if (qs.exists && Number.isInteger(qs.data().responseCount) && qs.data().responseCount > 0) {
        tx.update(qRef, { responseCount: qs.data().responseCount - 1 });
      }
      return true;
    });
    if (!found) return response(404, { error: "Cette réponse n'appartient pas à ce questionnaire." });
    return response(200, { ok: true });
  } catch (e) {
    console.error('manageResponse:', e && e.message);
    const pe = sec.publicError(e, 'Erreur serveur.');
    return response(pe.status, { error: pe.message });
  }
};
