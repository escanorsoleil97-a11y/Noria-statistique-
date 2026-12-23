// ══════════════════════════════════════════════════════════════════════════════
// Noria — finalizeSignup : complète le profil d'un compte NEUF avec les champs que les
// règles Firestore interdisent au client (code de parrainage, parrain).
//
//   POST {referral?: 'ABC123', profil?: 'etudiant'}  → {ok, referralCode, sponsored}
//
// Avant ce correctif, le client écrivait referralCode / referredByUid / lastFreeCreditAt dans
// users/{uid} : les règles (liste blanche hasOnly) refusaient toute l'écriture, donc l'inscription
// par e-mail échouait et le parrainage n'était jamais enregistré.
//
// Règles de sécurité :
//   - le parrain est cherché côté serveur par son referralCode ; jamais soi-même, jamais suspendu ;
//   - le rattachement n'est possible que pour un compte créé il y a moins de 48 h (date Firebase Auth) ;
//   - le champ referredBy n'est écrit qu'une seule fois ;
//   - comme recordConsent : on ne CRÉE jamais le profil ici (409 retry s'il n'existe pas encore).
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}

const sec = require('./_security');

const NEW_ACCOUNT_MAX_AGE_MS = 48 * 3600 * 1000;
const CODE_RE = /^[A-Z0-9]{6}$/;

function out(statusCode, body, origin) {
  return { statusCode, headers: sec.securityHeaders(origin), body: JSON.stringify(body) };
}

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (_x) { return out(403, { ok: false, error: 'Origine non autorisée.' }, sec.originOf(event)); }

  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  if (event.httpMethod !== 'POST') return out(405, { ok: false, error: 'Méthode non autorisée' }, origin);

  try {
    await sec.verifyAppCheck(event);
    const decoded = await sec.verifyAuth(event);
    const uid = decoded.uid;

    if (!(await sec.rateLimitDurable('fsignup:' + uid, { limit: 20, windowMs: 10 * 60 * 1000 }))) {
      return out(429, { ok: false, error: 'Trop de requêtes.' }, origin);
    }

    const body = sec.body(event, 2000);
    const referral = String(body.referral || '').trim().toUpperCase();
    const profil = /^[A-Za-z0-9_ -]{1,40}$/.test(String(body.profil || '')) ? String(body.profil) : '';
    const db = admin.firestore();
    const userRef = db.collection('users').doc(uid);

    const authUser = await admin.auth().getUser(uid);
    const createdMs = Date.parse(authUser.metadata && authUser.metadata.creationTime);
    const isNew = Number.isFinite(createdMs) && Date.now() - createdMs <= NEW_ACCOUNT_MAX_AGE_MS;

    // Recherche du parrain AVANT la transaction (les requêtes ne sont pas permises après une écriture).
    let sponsor = null;
    if (isNew && CODE_RE.test(referral)) {
      const q = await db.collection('users').where('referralCode', '==', referral).limit(1).get();
      if (!q.empty && q.docs[0].id !== uid && !q.docs[0].data().suspended) sponsor = { uid: q.docs[0].id, code: referral };
    }

    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) return { retry: true };
      const u = snap.data() || {};
      const upd = {};
      const code = u.referralCode || uid.substring(0, 6).toUpperCase();
      if (!u.referralCode) upd.referralCode = code;
      if (!u.profil && profil) upd.profil = profil; // profil déclaré à l'inscription (autorisé tant qu'il est vide)
      let sponsored = !!u.referredByUid;
      if (sponsor && !u.referredBy && !u.referredByUid && !u.referralBonusGiven) {
        upd.referredBy = sponsor.code;
        upd.referredByUid = sponsor.uid;
        sponsored = true;
      }
      if (Object.keys(upd).length) tx.update(userRef, upd);
      return { referralCode: code, sponsored };
    });

    if (result.retry) return out(409, { ok: false, error: 'profile_pending', retry: true }, origin);
    return out(200, { ok: true, referralCode: result.referralCode, sponsored: result.sponsored }, origin);
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur');
    if (pe.status >= 500) console.error('finalizeSignup error:', e);
    return out(pe.status, { ok: false, error: pe.message }, origin);
  }
};
