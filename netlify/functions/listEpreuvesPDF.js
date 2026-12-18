// ══════════════════════════════════════════════════════════════════════════════
// Noria — listEpreuvesPDF : liste PUBLIQUE (métadonnées seulement) des épreuves.
// Le client ne lit plus la collection `epreuvesPDF` : elle contient publicId,
// resourceType, version… (références Cloudinary). Seul le serveur la lit et
// ne renvoie que les champs nécessaires à l'affichage. Le contenu du PDF reste
// servi par lireEpreuvePDF (débit de chimis + URL signée côté serveur).
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}

const sec = require('./_security');

// Liste blanche : tout autre champ du document reste privé.
const FIELDS = ['titre', 'niveau', 'matiere', 'categorie', 'specialisation', 'sequence'];
const MAX_ITEMS = 500;

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (x) { return out(403, { ok: false, error: 'Origine non autorisée.' }, sec.originOf(event)); }

  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') {
    return out(405, { ok: false, error: 'Méthode non autorisée' }, origin);
  }

  try {
    await sec.verifyAppCheck(event);
    const decoded = await sec.verifyAuth(event);

    if (!(await sec.rateLimitDurable('epr:' + decoded.uid, { limit: 30, windowMs: 60000 }))) {
      return out(429, { ok: false, error: 'ratelimit' }, origin);
    }

    const snap = await admin.firestore().collection('epreuvesPDF')
      .where('active', '==', true).limit(MAX_ITEMS).get();

    const epreuves = snap.docs.map((d) => {
      const data = d.data() || {};
      const item = { id: d.id };
      FIELDS.forEach((f) => {
        if (typeof data[f] === 'string') item[f] = data[f].slice(0, 200);
      });
      return item;
    });

    return out(200, { ok: true, epreuves }, origin);
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur');
    if (pe.status >= 500) console.error('listEpreuvesPDF error:', e);
    return out(pe.status, { ok: false, error: pe.message }, origin);
  }
};

function out(statusCode, body, origin) {
  return { statusCode, headers: sec.securityHeaders(origin), body: JSON.stringify(body) };
}
