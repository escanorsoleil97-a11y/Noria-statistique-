// ══════════════════════════════════════════════════════════════════════════════
// Noria — recordConsent : preuve d'acceptation des CGU/CGV et de la politique
// de confidentialité, écrite côté serveur (le client ne peut pas la falsifier :
// les règles Firestore n'autorisent pas le client à écrire `consent`).
//
//   POST {action:'status'}                      → {ok, current, accepted, acceptedVersion}
//   POST {action:'accept', v, src}              → enregistre {v, at (heure serveur), src}
//
// Le document users/{uid} est créé par le client à l'inscription. On ne le crée
// JAMAIS ici (update, pas set) : sinon la règle de création côté client
// échouerait. Si le profil n'existe pas encore, on répond 409 {retry:true}.
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}

const sec = require('./_security');

// Version courante des documents légaux (cgu-cgv.html, confidentialite.html).
// À modifier ici ET dans index.html (LEGAL_VERSION) à chaque changement de fond :
// les utilisateurs verront alors l'avis « conditions mises à jour ».
const CURRENT_VERSION = '2026-12';
const SOURCES = ['signup', 'google', 'banner'];

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (x) { return out(403, { ok: false, error: 'Origine non autorisée.' }, sec.originOf(event)); }

  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  if (event.httpMethod !== 'POST') return out(405, { ok: false, error: 'Méthode non autorisée' }, origin);

  try {
    await sec.verifyAppCheck(event);
    const decoded = await sec.verifyAuth(event);
    const uid = decoded.uid;

    if (!(await sec.rateLimitDurable('consent:' + uid, { limit: 20, windowMs: 10 * 60 * 1000 }))) {
      return out(429, { ok: false, error: 'ratelimit' }, origin);
    }

    let body = {};
    try { body = JSON.parse(event.body || '{}'); } catch (_) { body = {}; }
    if (typeof body !== 'object' || body === null) body = {};

    const ref = admin.firestore().collection('users').doc(uid);
    const snap = await ref.get();

    if (body.action === 'status') {
      const acc = snap.exists && snap.data() && snap.data().consent;
      const v = acc && typeof acc.v === 'string' ? acc.v : null;
      return out(200, { ok: true, current: CURRENT_VERSION, accepted: v === CURRENT_VERSION, acceptedVersion: v, profileReady: snap.exists }, origin);
    }

    if (body.action === 'accept') {
      if (String(body.v) !== CURRENT_VERSION) {
        return out(409, { ok: false, error: 'version_obsolete', current: CURRENT_VERSION }, origin);
      }
      if (!snap.exists) return out(409, { ok: false, error: 'profile_pending', retry: true }, origin);
      // Déjà accepté pour cette version : rien à écrire (évite la croissance sans fin de consentHistory).
      if (snap.data() && snap.data().consent && snap.data().consent.v === CURRENT_VERSION) return out(200, { ok: true, current: CURRENT_VERSION, already: true }, origin);
      const src = SOURCES.includes(body.src) ? body.src : 'signup';
      const rec = { v: CURRENT_VERSION, at: new Date().toISOString(), src };
      await ref.update({
        consent: rec,
        consentHistory: admin.firestore.FieldValue.arrayUnion(rec),
      });
      return out(200, { ok: true, current: CURRENT_VERSION }, origin);
    }

    return out(400, { ok: false, error: 'Action inconnue.' }, origin);
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur');
    if (pe.status >= 500) console.error('recordConsent error:', e);
    return out(pe.status, { ok: false, error: pe.message }, origin);
  }
};

function out(statusCode, body, origin) {
  return { statusCode, headers: sec.securityHeaders(origin), body: JSON.stringify(body) };
}
