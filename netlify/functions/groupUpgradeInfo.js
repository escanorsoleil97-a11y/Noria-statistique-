const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
// Libellés affichés sur la page de campagne (le prix réel est celui de la campagne : priceFCFA).
const PLANS = { standard: { label: '🥉 Standard — 100 chimis', credits: 100 }, avance: { label: '🆕 Avancé — 250 chimis', credits: 250 }, professionnel: { label: '🥈 Professionnel — 500 chimis', credits: 500 }, premium: { label: '🥇 Premium — 2 000 chimis', credits: 2000 } };
const SEC = require('./_security');
let HEADERS = SEC.securityHeaders('');
function out(statusCode, body) { return { statusCode, headers: HEADERS, body: JSON.stringify(body) }; }
async function currentUser(event) { try { return await SEC.verifyAuth(event); } catch (_) { throw new Error('Connexion requise'); } }
exports.handler = async event => {
  HEADERS = SEC.securityHeaders(SEC.originOf(event));
  if (event.httpMethod === 'OPTIONS') return SEC.preflight(event);
  try {
    try { SEC.assertOrigin(event); } catch (_) { return out(403, { error: 'Origine non autorisée' }); }
    let rawId = event.queryStringParameters?.campagne;
    if (!rawId && event.httpMethod === 'POST') { try { rawId = JSON.parse(event.body || '{}').campaignId; } catch (_) { return out(400, { error: 'Requête invalide' }); } }
    const id = SEC.safeId(rawId, 64);
    if (!id) return out(400, { error: 'Campagne manquante ou invalide' });
    if (!(await SEC.rateLimitDurable('gup_' + SEC.clientIp(event), { limit: 60, windowMs: 60000 }))) return out(429, { error: 'Trop de requêtes. Réessayez dans un instant.' });
    const campaignRef = db.collection('groupCampaigns').doc(id); const campaignSnap = await campaignRef.get();
    if (!campaignSnap.exists) return out(404, { error: 'Campagne introuvable' });
    const c = campaignSnap.data(); const expired = c.expiresAt && new Date(c.expiresAt).getTime() < Date.now(); const taken = (c.usedPlaces || 0) + (c.reservedPlaces || 0);
    if (event.httpMethod === 'GET') return out(200, { ok: true, campaign: { id, name: c.name, targetPlan: c.targetPlan, planLabel: PLANS[c.targetPlan]?.label || c.targetPlan, priceFCFA: c.priceFCFA, maxPlaces: c.maxPlaces, usedPlaces: taken, remainingPlaces: Math.max(0, (c.maxPlaces || 0) - taken), expiresAt: c.expiresAt, expired, status: c.status || 'active' } });
    if (event.httpMethod !== 'POST') return out(405, { error: 'Méthode non autorisée' });
    const decoded = await currentUser(event); const uid = decoded.uid; const userSnap = await db.collection('users').doc(uid).get();
    if (!userSnap.exists) return out(404, { error: 'Compte utilisateur introuvable' });
    if (expired || c.status !== 'active') return out(410, { error: 'Cette campagne est expirée ou fermée' });
    const requestId = id + '_' + uid; const reqRef = db.collection('groupUpgradeRequests').doc(requestId); const existing = await reqRef.get();
    if (existing.exists && ['pending', 'waitlist', 'confirmed'].includes(existing.data().status)) return out(409, { error: existing.data().status === 'confirmed' ? 'Votre upgrade est déjà confirmé' : 'Votre demande est déjà enregistrée', request: existing.data() });
    const dataBase = { id: requestId, campaignId: id, uid, email: decoded.email || userSnap.data().email || '', targetPlan: c.targetPlan, priceFCFA: c.priceFCFA, requestedAt: new Date().toISOString() };
    let placeStatus = 'waitlist';
    await db.runTransaction(async tx => {
      const latest = await tx.get(campaignRef); if (!latest.exists) throw new Error('Campagne introuvable');
      const fresh = latest.data(); const freshTaken = (fresh.usedPlaces || 0) + (fresh.reservedPlaces || 0);
      placeStatus = freshTaken < (fresh.maxPlaces || 0) ? 'pending' : 'waitlist';
      tx.set(reqRef, { ...dataBase, status: placeStatus });
      if (placeStatus === 'pending') tx.update(campaignRef, { reservedPlaces: admin.firestore.FieldValue.increment(1), updatedAt: new Date().toISOString() });
    });
    return out(200, { ok: true, status: placeStatus, msg: placeStatus === 'pending' ? 'Place réservée. Attendez la confirmation de l’administrateur après vérification du paiement.' : 'Quota atteint : vous êtes inscrit en liste d’attente. L’administrateur pourra augmenter le quota ou vous traiter en priorité.' });
  } catch (e) {
    if (e.message === 'Connexion requise' || (e && typeof e.code === 'string' && e.code.startsWith('auth/'))) return out(401, { error: 'Connexion requise' });
    if (e.message === 'Campagne introuvable') return out(404, { error: e.message });
    console.error('groupUpgradeInfo error:', e);
    return out(500, { error: 'Erreur serveur. Réessayez dans un instant.' });
  }
};
