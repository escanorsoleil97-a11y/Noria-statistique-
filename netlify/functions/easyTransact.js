'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — API de paiement en ligne (EasyTransact) appelée par le site.
//
// POST /.netlify/functions/easyTransact  { action, ... }
//   config                         public   → { enabled, packs, pricing:{plans,packs,institution}, promo:{prices,bonuses},
//                                              manual:{mtn,orange,whatsapp,note} } (clés manual : seulement si renseignées)
//   quote   { product, ... }       connecté (ou jeton d'upgrade) → montant calculé côté serveur
//   create  { product, ... }       connecté (ou jeton d'upgrade) → { ref, url } : redirection vers EasyTransact
//   status  { ref }                public   → état du paiement (la référence, aléatoire, fait office de secret)
//   mine                           connecté → rattrape les paiements ouverts + historique
//
// product : plan { plan: standard|avance|professionnel|premium|institution|renewal, nbComptes? }
//           credits { pack: mini|standard_credits|gros }
//           upgrade { token, plan }        (lien d'upgrade généré par l'admin, sans connexion)
//           group   { campaignId }         (campagne de groupe)
//           mission { missionId }          (pack « Mes missions » créé via missions.js, action create)
// ══════════════════════════════════════════════════════════════════════════════
const sec = require('./_security');
const pay = require('./_payments');
const et = require('./_easytransact');
const pricing = require('./_pricing');

function respond(statusCode, headers, body) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

/** Origine utilisée pour les URL de retour : jamais fournie librement par le client. */
function returnOrigin(event) {
  const allowed = sec.allowedOrigins().map((o) => o.replace(/\/$/, ''));
  const o = String(sec.originOf(event) || '').replace(/\/$/, '');
  const ok = (x) => /^https:\/\//i.test(x) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(x);
  if (o && allowed.includes(o) && ok(o)) return o;
  const forced = String(process.env.EASYTRANSACT_RETURN_ORIGIN || '').trim().replace(/\/$/, '');
  if (forced && ok(forced)) return forced;
  const site = String(process.env.URL || '').trim().replace(/\/$/, '');
  if (site && ok(site)) return site;
  return allowed.find(ok) || '';
}

/** Coordonnées du paiement manuel (variables d'environnement ; seules les clés non vides sont renvoyées). */
function manualPayInfo() {
  const out = {};
  const map = { mtn: 'MANUAL_PAY_MTN', orange: 'MANUAL_PAY_ORANGE', whatsapp: 'MANUAL_PAY_WHATSAPP', note: 'MANUAL_PAY_NOTE' };
  for (const [k, envName] of Object.entries(map)) {
    const v = String(process.env[envName] || '').replace(/[<>]/g, '').trim().slice(0, k === 'note' ? 300 : 40);
    if (v) out[k] = v;
  }
  return out;
}

async function optionalAuth(event) {
  const h = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  if (!h) return null;
  return sec.verifyAuth(event);
}

exports.handler = async (event) => {
  let headers;
  try {
    const origin = sec.assertOrigin(event);
    headers = sec.securityHeaders(origin);
  } catch (e) {
    return respond(403, sec.securityHeaders(''), { ok: false, error: 'Origine non autorisée' });
  }
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };

  const ip = sec.clientIp(event);
  try {
    if (event.httpMethod === 'GET') {
      return respond(200, headers, { ok: true, enabled: et.isConfigured() });
    }
    if (event.httpMethod !== 'POST') return respond(405, headers, { ok: false, error: 'Méthode non autorisée' });
    if (!sec.rateLimit(ip + ':et', { limit: 120, windowMs: 60000 })) return respond(429, headers, { ok: false, error: 'Trop de requêtes, patientez une minute.' });

    const body = sec.body(event, 20000);
    const action = String(body.action || '');
    const db = pay.getDb();

    if (action === 'config') {
      const promos = await pay.loadPromos(db);
      return respond(200, headers, {
        ok: true,
        enabled: et.isConfigured(),
        packs: pricing.CREDIT_PACKS,
        pricing: { plans: pricing.PLAN_CONFIG, packs: pricing.CREDIT_PACKS, institution: pricing.INSTITUTION },
        promo: promos,
        manual: manualPayInfo(),
      });
    }

    if (action === 'status') {
      const ref = String(body.ref || '');
      if (!pay.isValidRef(ref)) return respond(400, headers, { ok: false, error: 'Référence de paiement invalide.' });
      if (!sec.rateLimit(ip + ':ets', { limit: 60, windowMs: 60000 })) return respond(429, headers, { ok: false, error: 'Trop de vérifications, patientez.' });
      const view = await pay.reconcile(db, ref, { source: 'user' });
      if (!view) return respond(404, headers, { ok: false, error: 'Paiement introuvable.' });
      return respond(200, headers, { ok: true, payment: view });
    }

    if (action === 'mine') {
      const decoded = await sec.verifyAuth(event);
      if (!(await sec.rateLimitDurable('etm:' + decoded.uid, { limit: 20, windowMs: 60000 }))) return respond(429, headers, { ok: false, error: 'Trop de requêtes.' });
      const r = await pay.sweepUser(db, decoded.uid);
      return respond(200, headers, Object.assign({ ok: true }, r));
    }

    if (action === 'quote' || action === 'create') {
      const input = {
        product: String(body.product || ''),
        plan: body.plan != null ? String(body.plan).slice(0, 40) : undefined,
        nbComptes: body.nbComptes,
        pack: body.pack != null ? String(body.pack).slice(0, 40) : undefined,
        token: body.token != null ? String(body.token).slice(0, 100) : undefined,
        campaignId: body.campaignId != null ? String(body.campaignId).slice(0, 60) : undefined,
        missionId: body.missionId != null ? String(body.missionId).slice(0, 40) : undefined,
      };
      const decoded = await optionalAuth(event);
      if (!decoded && input.product !== 'upgrade') return respond(401, headers, { ok: false, error: 'Connectez-vous pour payer en ligne.', code: 'auth_required' });
      const uid = decoded ? decoded.uid : null;

      if (action === 'quote') {
        let userData = null;
        if (uid) { const s = await db.collection('users').doc(uid).get(); userData = s.exists ? s.data() : {}; }
        const o = await pay.buildOrder(db, { uid, userData, input });
        return respond(200, headers, { ok: true, amount: o.amount, currency: 'XAF', label: o.label, kind: o.kind, credits: o.credits, enabled: et.isConfigured() });
      }

      const rlKey = 'etc:' + (uid || ('ip_' + ip));
      if (!(await sec.rateLimitDurable(rlKey, { limit: 6, windowMs: 10 * 60 * 1000 }))) {
        return respond(429, headers, { ok: false, error: 'Trop de tentatives de paiement. Réessayez dans quelques minutes.' });
      }
      const origin = returnOrigin(event);
      const r = await pay.createCheckout(db, { uid, email: decoded && decoded.email, input, origin });
      return respond(200, headers, { ok: true, ref: r.ref, url: r.url, amount: r.amount, label: r.label, reused: r.reused });
    }

    return respond(400, headers, { ok: false, error: 'Action inconnue.' });
  } catch (e) {
    const st = e && Number.isInteger(e.status) && e.status >= 400 && e.status < 600 ? e.status : 500;
    if (st >= 500) console.error('[easyTransact]', e);
    return respond(st, headers, { ok: false, error: st === 500 ? 'Erreur serveur. Réessayez dans un instant.' : e.message, code: e.code || null });
  }
};
