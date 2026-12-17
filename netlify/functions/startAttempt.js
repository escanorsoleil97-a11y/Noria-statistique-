// ══════════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — Démarrage d'une tentative de réponse à un questionnaire
// (endpoint public, appelé depuis repondre.html — aucun compte requis).
//
// Rôle : vérifier que le questionnaire existe, est ouvert (isVisible, closesAt,
// maxResponses), vérifier le plafond de tentatives (settings.maxAttempts, par
// empreinte d'IP puisqu'il n'y a pas de compte côté répondant), calculer la date
// limite (settings.timeLimitSeconds) et émettre un jeton d'attempt.
//
// IMPORTANT : démarrer N'ENTRAÎNE AUCUNE consommation de tentative. Le compteur
// `questionnaire_attempt_counters` n'est incrémenté que par submitAttempt, dans la
// MÊME transaction que l'écriture de la réponse (recharger la page, ou un échec
// d'envoi, ne brûle donc jamais une tentative).
//
// Champs d'une tentative (collection `attempts`) :
//   qid, ownerUid, ipHash, createdAt (ms), deadline (ms|null, minuteur),
//   expiresAt (ms, défaut +24 h), expireAt (Timestamp Firestore — politique TTL à
//   activer sur `attempts.expireAt`), used (bool).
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

const ATTEMPT_TTL_MS = 24 * 3600 * 1000;   // validité par défaut d'une tentative
const ATTEMPT_ID_RE = /^[a-f0-9]{48}$/;

function reply(statusCode, headers, obj) { return { statusCode, headers, body: JSON.stringify(obj) }; }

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
  // Garde-fou mémoire (large : une classe entière peut partager la même IP publique).
  if (!sec.rateLimit('qs:' + ip, { limit: 240, windowMs: 60000 })) {
    return reply(429, headers, { error: 'Trop de requêtes, réessayez dans une minute.', code: 'rate_limited' });
  }

  // Endpoint public : pas d'authentification Firebase. App Check est obligatoire
  // quand REQUIRE_APP_CHECK=true (sinon l'appel passe, comme avant).
  try {
    await sec.verifyAppCheck(event);
  } catch (e) {
    return reply(e.status || 401, headers, { error: e.message || 'Vérification échouée' });
  }

  let body;
  try { body = sec.body(event, 2000); } catch (e) { return reply(e.status || 400, headers, { error: e.message || 'JSON invalide' }); }

  const qid = sec.safeId(body.qid, 64);
  if (!qid) return reply(400, headers, { error: 'qid invalide' });
  const resumeId = (typeof body.attemptId === 'string' && ATTEMPT_ID_RE.test(body.attemptId)) ? body.attemptId : '';

  // Plafond par questionnaire ET par IP (durable : tient entre instances).
  const ipHash = crypto.createHash('sha256').update(`${qid}:${ip}`).digest('hex');
  if (!(await sec.rateLimitDurable('qstart_' + ipHash.slice(0, 40), { limit: 120, windowMs: 60000 }))) {
    return reply(429, headers, { error: 'Trop de requêtes, réessayez dans une minute.', code: 'rate_limited' });
  }

  try {
    const qSnap = await db.collection('questionnaires').doc(qid).get();
    if (!qSnap.exists) return reply(404, headers, { error: 'Questionnaire introuvable ou expiré.', code: 'not_found' });
    const qData = qSnap.data();
    const settings = qData.settings || {};
    if (settings.isVisible === false) {
      return reply(403, headers, { error: "Ce questionnaire n'est plus disponible.", code: 'closed' });
    }
    if (settings.closesAt) {
      const closeTs = Date.parse(settings.closesAt);
      if (!isNaN(closeTs) && Date.now() > closeTs) {
        return reply(403, headers, { error: 'La date limite de ce questionnaire est dépassée.', code: 'deadline' });
      }
    }
    const maxResponses = Number.isInteger(settings.maxResponses) ? settings.maxResponses : 0; // 0 = illimité
    if (maxResponses > 0) {
      let n = Number.isInteger(qData.responseCount) ? qData.responseCount : null;
      if (n === null) {
        try { n = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', qid)); }
        catch (e) { console.warn('startAttempt count:', e && e.message); n = 0; }
      }
      if (n >= maxResponses) {
        return reply(403, headers, { error: 'Le nombre maximum de réponses est atteint pour ce questionnaire.', code: 'full' });
      }
    }

    const maxAttempts = Number.isInteger(settings.maxAttempts) ? settings.maxAttempts : 0; // 0 = illimité
    const timeLimitSeconds = Number.isInteger(settings.timeLimitSeconds) ? settings.timeLimitSeconds : 0; // 0 = pas de délai

    // Tentatives déjà CONSOMMÉES (comptées à la soumission) — simple lecture, aucune écriture ici.
    let remainingAttempts = null;
    if (maxAttempts > 0) {
      const cSnap = await db.collection('questionnaire_attempt_counters').doc(`${qid}_${ipHash}`).get();
      const used = cSnap.exists ? (Number(cSnap.data().count) || 0) : 0;
      if (used >= maxAttempts) {
        return reply(403, headers, { error: 'Nombre maximum de tentatives atteint pour ce questionnaire.', code: 'max_attempts' });
      }
      remainingAttempts = maxAttempts - used - 1;
    }

    const now = Date.now();

    // Reprise (rechargement de page) : le navigateur rend son attemptId ; une tentative
    // encore valide et non utilisée est renvoyée TELLE QUELLE (même minuteur, rien n'est consommé).
    if (resumeId) {
      const aSnap = await db.collection('attempts').doc(resumeId).get();
      if (aSnap.exists) {
        const a = aSnap.data();
        const alive = a.qid === qid && !a.used && Number(a.expiresAt) > now && !(a.deadline && now > a.deadline);
        if (alive) {
          return reply(200, headers, { ok: true, attemptId: resumeId, deadline: a.deadline || null, remainingAttempts, expiresAt: a.expiresAt, resumed: true });
        }
      }
    }

    const deadline = timeLimitSeconds > 0 ? now + timeLimitSeconds * 1000 : null;
    const expiresAt = now + ATTEMPT_TTL_MS;
    const attemptId = crypto.randomBytes(24).toString('hex');

    await db.collection('attempts').doc(attemptId).set({
      qid,
      ownerUid: qData.owner_uid || null,
      ipHash,
      createdAt: now,
      deadline,
      expiresAt,
      expireAt: admin.firestore.Timestamp.fromMillis(expiresAt), // TTL Firestore
      used: false,
    });

    return reply(200, headers, { ok: true, attemptId, deadline, remainingAttempts, expiresAt });
  } catch (e) {
    console.error('startAttempt:', e && e.message);
    const pe = sec.publicError(e, 'Erreur serveur.');
    return reply(pe.status, headers, { error: pe.message });
  }
};
