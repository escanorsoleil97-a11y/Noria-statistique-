// ══════════════════════════════════════════════════════════════════════════════
// Noria — useAICredit : DÉBIT des chimis avant une action IA qui passe par /proxy.
// Le coût, le forfait minimum et le plafond de prompt sont décidés ICI, côté
// serveur (voir _aiCredits.resolveAction). La réponse contient un `chargeId`
// (= ancien `refundToken`) que le front doit renvoyer au proxy à CHAQUE appel
// (y compris les reprises `cont`) et à l'action `refund`.
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');

// Init Admin SDK une seule fois
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const sec = require('./_security');
const credits = require('./_aiCredits');

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (x) { return out(403, { error: 'Origine non autorisée.' }, sec.originOf(event)); }

  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  if (event.httpMethod !== 'POST') return out(405, { error: 'Méthode non autorisée' }, origin);

  try {
    await sec.verifyAppCheck(event);
    const decoded = await sec.verifyAuth(event);
    const uid = decoded.uid;

    let body;
    try { body = sec.body(event, 4000); }
    catch (x) { return out(x.status || 400, { error: x.message }, origin); }

    if (!(await sec.rateLimitDurable('debit:' + uid, { limit: 20, windowMs: 60000 }))) {
      return out(429, { error: 'ratelimit', code: 'ratelimit', message: 'Trop de requêtes — attendez quelques secondes' }, origin);
    }

    // ── Remboursement : lié au jeton de débit (chargeId) ─────────────────────
    if (body.action === 'refund') {
      const r = await credits.refundCharge(uid, body.chargeId || body.token, {});
      if (!r.ok) { const f = credits.failBody(r); return out(f.status, { ok: false, refunded: 0, ...f.body }, origin); }
      return out(200, { ok: r.refunded > 0, refunded: r.refunded }, origin);
    }

    // ── Coût / forfait / plafond : TOUJOURS décidés par le serveur ───────────
    const act = credits.resolveAction(body);
    if (!act) return out(400, { error: 'actionType invalide', code: 'bad_action' }, origin);

    const r = await credits.debit(uid, {
      cost: act.cost, actionType: act.actionType, minPlan: act.minPlan, purpose: 'proxy',
      maxProxyCalls: act.maxProxyCalls, maxPromptChars: act.maxPromptChars, minGapMs: 3000,
    });
    if (!r.ok) { const f = credits.failBody(r); return out(f.status, f.body, origin); }

    return out(200, {
      ok: true, creditsRestants: r.creditsRestants,
      chargeId: r.chargeId, refundToken: r.chargeId,      // refundToken : alias de compatibilité
      cost: act.cost, actionType: act.actionType, expiresAt: r.expiresAt,
      maxProxyCalls: act.maxProxyCalls, maxPromptChars: act.maxPromptChars,
    }, origin);
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur');
    if (pe.status >= 500) console.error('useAICredit error:', e);
    return out(pe.status, { error: pe.message }, origin);
  }
};

function out(statusCode, body, origin) {
  return { statusCode, headers: sec.securityHeaders(origin), body: JSON.stringify(body) };
}
