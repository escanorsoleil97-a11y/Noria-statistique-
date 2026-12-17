// ══════════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — Soumission d'une réponse à un questionnaire
// (endpoint public, appelé depuis repondre.html à la fin du formulaire).
//
// C'est la SEULE écriture autorisée dans /responses (règle Firestore : create false).
// Tout se joue dans UNE transaction Firestore :
//   1. la tentative existe, correspond au questionnaire, n'est pas utilisée, pas
//      expirée (expiresAt) et dans son minuteur (deadline) ;
//   2. le questionnaire existe, est ouvert (isVisible), avant sa date de clôture
//      (closesAt), et maxResponses n'est pas atteint (compteur transactionnel
//      `responseCount` du questionnaire, rempli paresseusement s'il manque) ;
//   3. le plafond de tentatives par IP (maxAttempts) n'est pas atteint ;
//   puis, atomiquement : réponse écrite, tentative marquée « utilisée », compteur de
//   tentatives +1, responseCount +1. Si l'écriture échoue, RIEN n'est consommé.
//
// Les réponses sont validées contre la définition du questionnaire (_qclean.validateAnswers).
// ══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const admin = require('firebase-admin');
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();
const sec = require('./_security');
const qc = require('./_qclean');

const ATTEMPT_ID_RE = /^[a-f0-9]{48}$/; // crypto.randomBytes(24).toString('hex')
const COUNTER_TTL_MS = 90 * 86400000;   // TTL conseillé sur questionnaire_attempt_counters.expireAt

function reply(statusCode, headers, obj) { return { statusCode, headers, body: JSON.stringify(obj) }; }
function terr(status, message, code) { return qc.httpError(status, message, code); }

/** Identifiant de réponse triable chronologiquement (pagination stable de manageResponse). */
function responseId() {
  return Date.now().toString(36).padStart(9, '0') + crypto.randomBytes(6).toString('hex');
}

exports.handler = async (event) => {
  let origin = '';
  try {
    origin = sec.assertOrigin(event);
  } catch (e) {
    return reply(e.status || 403, sec.securityHeaders(sec.originOf(event)), { error: e.message });
  }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);

  const headers = sec.securityHeaders(origin);
  if (event.httpMethod !== 'POST') return reply(405, headers, { error: 'Méthode non autorisée' });

  const ip = sec.clientIp(event);
  if (!sec.rateLimit('qsub:' + ip, { limit: 120, windowMs: 60000 })) {
    return reply(429, headers, { error: 'Trop de requêtes, réessayez dans une minute.', code: 'rate_limited' });
  }

  try {
    await sec.verifyAppCheck(event);
  } catch (e) {
    return reply(e.status || 401, headers, { error: e.message || 'Vérification échouée' });
  }

  let body;
  try { body = sec.body(event, qc.MAX_ANSWERS_BYTES + 2000); } catch (e) { return reply(e.status || 400, headers, { error: e.message || 'JSON invalide' }); }

  const qid = sec.safeId(body.qid, 64);
  if (!qid) return reply(400, headers, { error: 'qid invalide' });
  const attemptId = body.attemptId;
  if (typeof attemptId !== 'string' || !ATTEMPT_ID_RE.test(attemptId)) {
    return reply(400, headers, { error: 'attemptId invalide' });
  }
  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return reply(400, headers, { error: 'data invalide' });
  }

  // Plafond par questionnaire ET par IP (durable).
  const rlKey = crypto.createHash('sha256').update(`${qid}:${ip}`).digest('hex').slice(0, 40);
  if (!(await sec.rateLimitDurable('qsub_' + rlKey, { limit: 60, windowMs: 60000 }))) {
    return reply(429, headers, { error: 'Trop de requêtes, réessayez dans une minute.', code: 'rate_limited' });
  }

  try {
    const qRef = db.collection('questionnaires').doc(qid);
    const attemptRef = db.collection('attempts').doc(attemptId);

    // Lecture préalable (hors transaction) : définition des questions pour valider les réponses
    // + amorçage du compteur responseCount si le plafond est actif et que le champ manque.
    const qPre = await qRef.get();
    if (!qPre.exists) return reply(404, headers, { error: 'Questionnaire introuvable.', code: 'not_found' });
    const qPreData = qPre.data();
    const vars = qc.parseStoredVariables(qPreData.variables);
    let validated;
    try { validated = qc.validateAnswers(vars, data); }
    catch (e) { return reply(e.status || 400, headers, { error: e.message, code: e.code || 'invalid_answer' }); }

    let backfill = null;
    const preMax = Number.isInteger(qPreData.settings && qPreData.settings.maxResponses) ? qPreData.settings.maxResponses : 0;
    if (preMax > 0 && !Number.isInteger(qPreData.responseCount)) {
      try { backfill = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', qid)); }
      catch (e) { console.warn('submitAttempt count:', e && e.message); backfill = 0; }
    }

    const respRef = db.collection('responses').doc(responseId());

    await db.runTransaction(async (tx) => {
      // ── LECTURES (toutes avant les écritures) ───────────────────────────
      const aSnap = await tx.get(attemptRef);
      const qSnap = await tx.get(qRef);
      if (!aSnap.exists) throw terr(404, 'Tentative introuvable ou expirée.', 'attempt_not_found');
      const a = aSnap.data();
      if (a.qid !== qid) throw terr(400, 'Tentative invalide pour ce questionnaire.', 'attempt_invalid');
      if (a.used) throw terr(409, 'Cette tentative a déjà été soumise.', 'attempt_used');
      const now = Date.now();
      if (Number(a.expiresAt) && now > Number(a.expiresAt)) throw terr(410, 'Cette tentative a expiré. Rechargez la page.', 'attempt_expired');
      if (a.deadline && now > a.deadline) throw terr(410, 'Le temps imparti est écoulé.', 'time_up');

      if (!qSnap.exists) throw terr(404, 'Questionnaire introuvable.', 'not_found');
      const q = qSnap.data();
      const st = q.settings || {};
      if (st.isVisible === false) throw terr(403, "Ce questionnaire n'est plus disponible.", 'closed');
      if (st.closesAt) {
        const closeTs = Date.parse(st.closesAt);
        if (!isNaN(closeTs) && now > closeTs) throw terr(403, 'La date limite de ce questionnaire est dépassée.', 'deadline');
      }
      const maxResponses = Number.isInteger(st.maxResponses) ? st.maxResponses : 0;
      const hasCounter = Number.isInteger(q.responseCount);
      let current = hasCounter ? q.responseCount : (backfill === null ? 0 : backfill);
      if (maxResponses > 0 && current >= maxResponses) {
        throw terr(403, 'Le nombre maximum de réponses est atteint pour ce questionnaire.', 'full');
      }
      const maxAttempts = Number.isInteger(st.maxAttempts) ? st.maxAttempts : 0;
      let counterRef = null, used = 0;
      if (maxAttempts > 0 && a.ipHash) {
        counterRef = db.collection('questionnaire_attempt_counters').doc(`${qid}_${a.ipHash}`);
        const cSnap = await tx.get(counterRef);
        used = cSnap.exists ? (Number(cSnap.data().count) || 0) : 0;
        if (used >= maxAttempts) throw terr(403, 'Nombre maximum de tentatives atteint pour ce questionnaire.', 'max_attempts');
      }

      // ── ÉCRITURES (atomiques) ───────────────────────────────────────────
      tx.set(respRef, {
        questionnaire_id: qid,
        owner_uid: q.owner_uid || a.ownerUid || null,
        data: validated.json,
        created_at: new Date(now).toISOString(),
        attemptId,
      });
      tx.update(attemptRef, { used: true, usedAt: now, responseId: respRef.id });
      if (counterRef) {
        tx.set(counterRef, {
          count: used + 1, qid, updatedAt: now,
          expireAt: admin.firestore.Timestamp.fromMillis(now + COUNTER_TTL_MS),
        }, { merge: true });
      }
      // Le compteur n'est tenu que s'il existe déjà ou si un plafond est actif (évite un document « chaud » inutile).
      if (hasCounter || maxResponses > 0) tx.update(qRef, { responseCount: current + 1 });
    });

    return reply(200, headers, { ok: true });
  } catch (e) {
    const aborted = e && (e.code === 10 || /ABORTED|contention/i.test(String(e.message || '')));
    if (aborted) return reply(503, headers, { error: 'Serveur très sollicité, réessayez dans un instant.', code: 'busy' });
    if (e && e.status && e.status < 500) {
      const out = { error: e.message };
      if (typeof e.code === 'string') out.code = e.code;
      return reply(e.status, headers, out);
    }
    console.error('submitAttempt:', e && e.message);
    const pe = sec.publicError(e, 'Erreur serveur.');
    return reply(pe.status, headers, { error: pe.message });
  }
};
