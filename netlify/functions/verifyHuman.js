'use strict';
// Vérification anti-robot (Cloudflare Turnstile) avant la création d'un compte par e-mail.
//
// Variables Netlify :
//   TURNSTILE_SITE_KEY      (publique)  clé du site Turnstile
//   TURNSTILE_SECRET        (secrète)   tant qu'elle est absente, la vérification est désactivée
//   VERIFY_PROOF_SECRET     (secrète)   >= 16 caractères aléatoires : active la PREUVE signée (voir ci-dessous).
//                                       Absente = aucune preuve émise (comportement historique).
//
// Politique de panne :
//   - Cloudflare répond explicitement « échec »  -> REFUSÉ (400), fail CLOSED.
//   - Cloudflare injoignable / erreur interne / 5xx / délai dépassé -> on laisse passer les vrais
//     utilisateurs (fail OPEN, journalisé) MAIS sans preuve signée et avec une limite durable
//     par IP beaucoup plus stricte (5 passages « dégradés » / 10 min).
//
// PREUVE SIGNÉE : sur succès, la réponse contient en plus { proof, proofExp } :
//   proof = "v1.<expMs>.<nonce>.<ipTag>.<hmac>"  (HMAC-SHA256, validité 10 min, liée à l'IP).
// Un autre endpoint (ex. un futur registerReferral / création de profil côté serveur) peut exiger
// cette preuve :   const { verifyProof } = require('./verifyHuman');
//                  const r = await verifyProof(b.proof, { ip: S.clientIp(event), consume: true });
//                  if (!r.ok) -> refuser.     (consume:true la rend à usage unique via Firestore `_proofs`)
// POST { action:'check', proof } renvoie { ok:boolean } (usage de test ; pas de consommation).
// Rien ne lie encore l'inscription Firebase (côté navigateur) à ce contrôle : seule une fonction
// serveur de création de profil qui exige la preuve le ferait vraiment.
const crypto = require('crypto');
const S = require('./_security');

const PROOF_TTL_MS = 10 * 60 * 1000;

function proofSecret() {
  const s = String(process.env.VERIFY_PROOF_SECRET || '');
  return s.length >= 16 ? s : '';
}
function ipTag(ip) {
  return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 16);
}
function sign(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}
function issueProof(ip) {
  const secret = proofSecret();
  if (!secret) return null;
  const exp = Date.now() + PROOF_TTL_MS;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = 'v1.' + exp + '.' + nonce + '.' + ipTag(ip);
  return { proof: payload + '.' + sign(payload, secret), proofExp: exp };
}
/**
 * Vérifie une preuve émise par ce module. opts.ip : exige la même IP ; opts.consume : usage unique (Firestore).
 * Retourne { ok:boolean, reason? }. Désactivé (ok:false, reason:'disabled') si VERIFY_PROOF_SECRET est absente.
 */
async function verifyProof(proof, opts) {
  opts = opts || {};
  const secret = proofSecret();
  if (!secret) return { ok: false, reason: 'disabled' };
  const parts = String(proof || '').split('.');
  if (parts.length !== 5 || parts[0] !== 'v1' || String(proof).length > 300) return { ok: false, reason: 'format' };
  const [v, exp, nonce, tag, mac] = parts;
  if (!/^[a-f0-9]{64}$/.test(mac) || !/^\d{10,16}$/.test(exp)) return { ok: false, reason: 'format' };
  const expected = sign([v, exp, nonce, tag].join('.'), secret);
  let good = false;
  try {
    const a = Buffer.from(mac, 'hex'), b = Buffer.from(expected, 'hex');
    good = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_e) { good = false; }
  if (!good) return { ok: false, reason: 'signature' };
  if (!(Number(exp) > Date.now())) return { ok: false, reason: 'expired' };
  if (opts.ip && ipTag(opts.ip) !== tag) return { ok: false, reason: 'ip' };
  if (opts.consume) {
    try {
      const admin = require('firebase-admin');
      if (!admin.apps.length) return { ok: false, reason: 'unavailable' };
      const ref = admin.firestore().collection('_proofs').doc(nonce.replace(/[^a-f0-9]/g, '').slice(0, 40));
      const used = await admin.firestore().runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (s.exists) return true;
        tx.set(ref, { usedAt: Date.now(), expireAt: admin.firestore.Timestamp.fromMillis(Number(exp) + PROOF_TTL_MS) });
        return false;
      });
      if (used) return { ok: false, reason: 'used' };
    } catch (e) {
      console.error('verifyProof consume:', e && e.message);
      return { ok: false, reason: 'unavailable' };
    }
  }
  return { ok: true };
}

async function handler(event) {
  const headers = S.securityHeaders(S.originOf(event));
  if (event.httpMethod === 'OPTIONS') return S.preflight(event);
  try { S.assertOrigin(event); }
  catch (e) { const p = S.publicError(e, 'Origine non autorisée'); return { statusCode: p.status === 500 ? 403 : p.status, headers, body: JSON.stringify({ error: p.message }) }; }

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
  catch (e) { const p = S.publicError(e, 'Requête invalide'); return { statusCode: p.status, headers, body: JSON.stringify({ error: p.message }) }; }

  const ip = S.clientIp(event);

  if (b.action === 'check') {
    const r = await verifyProof(b.proof, { ip });
    return { statusCode: 200, headers, body: JSON.stringify({ ok: r.ok }) };
  }

  if (!secret) return { statusCode: 200, headers, body: JSON.stringify({ ok: true, skipped: true }) };

  const token = typeof b.token === 'string' ? b.token : '';
  if (!token || token.length > 2048) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Jeton de vérification manquant.' }) };
  }
  // Limite par IP : durable (Firestore, tient entre les instances). IP inconnue = bucket partagé, plafond relevé.
  const unknown = !ip || ip === 'unknown';
  if (!(await S.rateLimitDurable('vh:' + ip, { limit: unknown ? 200 : 20, windowMs: 10 * 60 * 1000 }))) {
    return { statusCode: 429, headers, body: JSON.stringify({ error: 'Trop de tentatives, réessayez dans quelques minutes.' }) };
  }
  try {
    const params = new URLSearchParams({ secret, response: token });
    if (!unknown) params.set('remoteip', ip);
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 6000);
    let res, j;
    try {
      res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: params, signal: ctl.signal });
      j = await res.json();
    } finally { clearTimeout(to); }
    const codes = Array.isArray(j && j['error-codes']) ? j['error-codes'] : [];
    if (!res.ok || !j || (!j.success && codes.includes('internal-error'))) throw new Error('upstream status ' + res.status);
    if (!j.success) {
      // Échec explicite de Cloudflare : on refuse (fail closed).
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Vérification anti-robot refusée. Réessayez.' }) };
    }
    const out = { ok: true };
    const p = issueProof(ip);
    if (p) Object.assign(out, p);
    return { statusCode: 200, headers, body: JSON.stringify(out) };
  } catch (e) {
    // Panne du service de vérification : on ne bloque pas les vrais utilisateurs, mais
    // sans preuve signée et avec une limite durable très stricte par IP.
    console.warn('verifyHuman: service injoignable:', e && e.message);
    if (!(await S.rateLimitDurable('vhdeg:' + ip, { limit: unknown ? 50 : 5, windowMs: 10 * 60 * 1000 }))) {
      return { statusCode: 429, headers, body: JSON.stringify({ error: 'Trop de tentatives, réessayez dans quelques minutes.' }) };
    }
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true, skipped: 'upstream' }) };
  }
}

exports.handler = handler;
exports.verifyProof = verifyProof;
