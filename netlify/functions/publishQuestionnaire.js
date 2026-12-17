// ══════════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — Publication d'un questionnaire (server-side)
// Sépare les données publiques (questionnaires/{qid}, lisibles par les
// répondants) du token admin (questionnaire_admin/{qid}, jamais exposé côté
// client — collection bloquée en lecture/écriture directe par les règles
// Firestore, uniquement accessible via l'Admin SDK ici).
//
// Garde-fous : origine fermée (sec.assertOrigin), débit durable par utilisateur,
// quota global de questionnaires par utilisateur (QUOTA_MAX, défaut 200,
// variable MAX_QUESTIONNAIRES_PER_USER), nettoyage des questions partagé avec
// « republish » (_qclean.cleanVariables).
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();
const sec = require('./_security');
const qc = require('./_qclean');

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (e) { return { statusCode: e.status || 403, headers: sec.securityHeaders(sec.originOf(event)), body: JSON.stringify({ error: 'Origine non autorisée.' }) }; }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  const headers = sec.securityHeaders(origin);
  const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Méthode non autorisée' });

  if (!sec.rateLimit('pub:' + sec.clientIp(event), { limit: 60, windowMs: 60000 })) {
    return reply(429, { error: 'Trop de requêtes, réessayez dans une minute.' });
  }

  let uid;
  try { uid = (await sec.verifyAuth(event)).uid; }
  catch (e) { return reply(e.status || 401, { error: e.message || 'Session invalide ou expirée.' }); }

  let body;
  try { body = sec.body(event, 600000); }
  catch (e) { return reply(e.status || 400, { error: e.message || 'JSON invalide' }); }

  if (!(await sec.rateLimitDurable('qpub:' + uid, { limit: 10, windowMs: 60000 }))) {
    return reply(429, { error: 'Trop de publications, réessayez dans une minute.' });
  }

  const title = body.title;
  if (typeof title !== 'string' || !title.trim() || title.length > 500) {
    return reply(400, { error: 'Titre invalide.' });
  }
  let lim;
  try { lim = qc.parseLimits(body, false); }
  catch (e) { return reply(e.status || 400, { error: e.message }); }
  let cleaned;
  try { cleaned = qc.cleanVariables(body.variables); }
  catch (e) { return reply(e.status || 400, { error: e.message }); }

  try {
    // Quota global par utilisateur
    const owned = await qc.countDocs(db.collection('questionnaire_admin').where('owner_uid', '==', uid));
    if (owned >= qc.QUOTA_MAX) {
      return reply(403, { error: 'Limite de ' + qc.QUOTA_MAX + ' questionnaires atteinte. Supprimez-en avant d’en publier un nouveau.', code: 'quota' });
    }

    const qid = db.collection('questionnaires').doc().id;
    const adminToken = require('crypto').randomBytes(15).toString('hex');
    const createdAt = new Date().toISOString();
    const s = lim.settings;
    const settings = {
      maxAttempts: s.maxAttempts || 0,
      timeLimitSeconds: s.timeLimitSeconds || 0,
      isVisible: body.isVisible !== false,
      closesAt: s.closesAt || '',
      maxResponses: s.maxResponses || 0,
    };
    const doc = {
      qid, title: title.trim(), variables: cleaned.json,
      description: lim.top.description || '', closedMessage: lim.top.closedMessage || '',
      created_at: createdAt, owner_uid: uid, settings,
    };
    if (settings.maxResponses > 0) doc.responseCount = 0; // compteur transactionnel (cf. submitAttempt)

    await db.collection('questionnaires').doc(qid).set(doc);
    await db.collection('questionnaire_admin').doc(qid).set({
      admin_token: adminToken, owner_uid: uid, created_at: createdAt,
    });

    return reply(200, { ok: true, qid, adminToken });
  } catch (e) {
    console.error('publishQuestionnaire:', e && e.message);
    const pe = sec.publicError(e, 'Erreur serveur.');
    return reply(pe.status, { error: pe.message });
  }
};
