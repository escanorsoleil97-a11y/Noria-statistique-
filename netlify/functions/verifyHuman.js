'use strict';
// Vérification anti-robot (Cloudflare Turnstile) avant la création d'un compte par e-mail.
// Variables Netlify : TURNSTILE_SITE_KEY (publique) et TURNSTILE_SECRET (secrète).
// Tant que TURNSTILE_SECRET est absente, la vérification est désactivée (rien ne change pour les utilisateurs).
const S = require('./_security');

const _hits = new Map(); // limite par IP : 20 vérifications / 10 min (mémoire de l'instance)
function tooMany(ip) {
  const now = Date.now(), win = 10 * 60 * 1000;
  const arr = (_hits.get(ip) || []).filter((t) => now - t < win);
  if (arr.length >= 20) return true;
  arr.push(now); _hits.set(ip, arr);
  if (_hits.size > 5000) for (const [k, v] of _hits) if (!v.length || now - v[v.length - 1] > win) _hits.delete(k);
  return false;
}

exports.handler = async (event) => {
  const headers = S.securityHeaders(S.originOf(event));
  if (event.httpMethod === 'OPTIONS') return S.preflight(event);
  try { S.assertOrigin(event); }
  catch (e) { return { statusCode: e.status || 403, headers, body: JSON.stringify({ error: e.message }) }; }

  const siteKey = process.env.TURNSTILE_SITE_KEY || '';
  const secret = process.env.TURNSTILE_SECRET || '';

  // Configuration publique : la clé du site n'est renvoyée que si le secret est aussi configuré
  if (event.httpMethod === 'GET') {
    return { statusCode: 200, headers, body: JSON.stringify({ siteKey: (siteKey && secret) ? siteKey : '' }) };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Méthode non autorisée' }) };
  }
  let b;
  try { b = S.body(event, 4000); }
  catch (e) { return { statusCode: e.status || 400, headers, body: JSON.stringify({ error: e.message }) }; }
  if (!secret) return { statusCode: 200, headers, body: JSON.stringify({ ok: true, skipped: true }) };

  const token = String(b.token || '');
  if (!token || token.length > 2048) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Jeton de vérification manquant.' }) };
  }
  const ip = S.clientIp(event);
  if (tooMany(ip)) {
    return { statusCode: 429, headers, body: JSON.stringify({ error: 'Trop de tentatives, réessayez dans quelques minutes.' }) };
  }
  try {
    const params = new URLSearchParams({ secret, response: token });
    if (ip && ip !== 'unknown') params.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: params });
    const j = await res.json();
    if (!j.success) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Vérification anti-robot refusée. Réessayez.' }) };
    }
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    // Panne du service de vérification : on ne bloque pas les vrais utilisateurs.
    console.warn('verifyHuman: service injoignable:', e && e.message);
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true, skipped: 'upstream' }) };
  }
};
