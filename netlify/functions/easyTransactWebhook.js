'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — réception des webhooks EasyTransact.
// URL à déclarer dans EasyTransact (Paramètres > Profil > Configuration Webhook) :
//   https://<votre-site>/.netlify/functions/easyTransactWebhook
//
// Principe : le webhook n'est qu'un SIGNAL. On n'utilise de son contenu que la
// référence ; l'état réel est toujours relu auprès de l'API EasyTransact avant
// toute activation. Un webhook falsifié ne peut donc rien débloquer.
//
// Compte EasyTransact partagé avec une autre application : un seul webhook est
// possible par compte. Si EASYTRANSACT_FORWARD_URL est défini, tout webhook dont
// la référence n'appartient pas à Noria est retransmis tel quel (corps brut et
// en-têtes de signature) à cette URL — UNIQUEMENT s'il porte un en-tête de signature
// et, quand EASYTRANSACT_WEBHOOK_SECRET est défini, que cette signature est valide.
// EASYTRANSACT_FORWARD_UNSIGNED=1 autorise explicitement la retransmission de webhooks non signés
// (déconseillé : n'importe qui pourrait alors faire relayer des requêtes vers l'autre application).
// Un webhook ne change JAMAIS à lui seul un statut : l'état est relu auprès de l'API EasyTransact.
// ══════════════════════════════════════════════════════════════════════════════
const pay = require('./_payments');
const et = require('./_easytransact');
const sec = require('./_security');

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const reply = (statusCode, body) => ({ statusCode, headers: JSON_HEADERS, body: JSON.stringify(body) });

function rawBodyOf(event) {
  const b = event.body || '';
  return event.isBase64Encoded ? Buffer.from(b, 'base64') : Buffer.from(String(b), 'utf8');
}

function parsePayload(raw, contentType) {
  const text = raw.toString('utf8');
  if (/application\/x-www-form-urlencoded/i.test(contentType || '')) {
    const o = {};
    for (const [k, v] of new URLSearchParams(text)) if (!['__proto__', 'constructor', 'prototype'].includes(k)) o[k] = v;
    return o;
  }
  try {
    const o = JSON.parse(text);
    return o && typeof o === 'object' ? o : {};
  } catch (_) { return {}; }
}

/** Cherche notre référence (vendor_reference) dans le corps, à n'importe quel niveau raisonnable. */
function findReferences(obj) {
  const keys = ['vendor_reference', 'vendorReference', 'merchant_reference', 'external_reference', 'reference', 'order_reference'];
  const found = [];
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 3) return;
    for (const k of keys) if (typeof o[k] === 'string' && o[k].length <= 120) found.push(o[k].trim());
    for (const v of Object.values(o)) if (v && typeof v === 'object') visit(v, depth + 1);
  };
  visit(obj, 0);
  return [...new Set(found)];
}

const SIG_HEADERS = ['x-signature', 'x-easytransact-signature', 'x-webhook-signature', 'signature'];
function hasSignatureHeader(headers) {
  for (const [k, v] of Object.entries(headers || {})) {
    if (SIG_HEADERS.includes(String(k).toLowerCase()) && String(v || '').trim()) return true;
  }
  return false;
}

async function forward(raw, headers, url) {
  const h = { 'Content-Type': headers['content-type'] || headers['Content-Type'] || 'application/json', 'X-Noria-Forwarded': '1' };
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (lk.startsWith('x-signature') || lk === 'x-timestamp' || lk.startsWith('x-easytransact') || lk === 'x-webhook-signature' || lk === 'signature') h[k] = v;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(url, { method: 'POST', headers: h, body: raw, signal: ctrl.signal });
    return r.status;
  } finally { clearTimeout(timer); }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'GET') return reply(200, { ok: true, service: 'noria-easytransact-webhook' });
  if (event.httpMethod !== 'POST') return reply(405, { ok: false });

  const ip = sec.clientIp(event);
  if (!sec.rateLimit(ip + ':etwh', { limit: 300, windowMs: 60000 })) return reply(429, { ok: false });

  const raw = rawBodyOf(event);
  if (raw.length > 100000) return reply(413, { ok: false });
  const headers = event.headers || {};
  const payload = parsePayload(raw, headers['content-type'] || headers['Content-Type']);
  const sig = et.verifySignature(raw, headers);
  const refs = findReferences(payload);

  let db;
  try { db = pay.getDb(); } catch (e) { console.error('[webhook] Firestore indisponible', e); return reply(503, { ok: false }); }

  // Retrouver une intention Noria correspondant à l'une des références reçues.
  let ourRef = null;
  for (const r of refs) {
    if (!pay.isValidRef(r)) continue;
    const s = await db.collection(pay.COLL).doc(r).get();
    if (s.exists) { ourRef = r; break; }
  }

  if (!ourRef) {
    const fwd = String(process.env.EASYTRANSACT_FORWARD_URL || '').trim();
    const alreadyForwarded = String(headers['x-noria-forwarded'] || headers['X-Noria-Forwarded'] || '') === '1';
    if (fwd && /^https:\/\//i.test(fwd) && !alreadyForwarded) { // garde-fou anti-boucle
      const unsignedOk = process.env.EASYTRANSACT_FORWARD_UNSIGNED === '1';
      const signed = hasSignatureHeader(headers) && (!sig.checked || sig.valid);
      if (!signed && !unsignedOk) {
        if (sig.checked && !sig.valid && hasSignatureHeader(headers)) return reply(401, { ok: false });
        return reply(200, { ok: true, ignored: true }); // non signé : jamais retransmis
      }
      try {
        const st = await forward(raw, headers, fwd);
        console.log('[webhook] retransmis à l\'autre application, HTTP', st);
        // Le code de l'autre application est renvoyé pour qu'EasyTransact réessaie si elle a échoué.
        return reply(st >= 200 && st < 300 ? 200 : 502, { ok: st >= 200 && st < 300, forwarded: true });
      } catch (e) {
        console.error('[webhook] retransmission impossible :', e.message);
        return reply(502, { ok: false, forwarded: false });
      }
    }
    // Référence étrangère et pas de retransmission : on acquitte pour éviter des renvois inutiles.
    return reply(200, { ok: true, ignored: true });
  }

  const strict = process.env.EASYTRANSACT_WEBHOOK_STRICT === '1';
  if (sig.checked && !sig.valid) {
    console.warn('[webhook] signature non reconnue pour', ourRef, '(' + sig.reason + ')' + (strict ? ' : rejeté' : ' : vérification via l\'API'));
    if (strict) return reply(401, { ok: false });
  }
  try {
    await db.collection(pay.COLL).doc(ourRef).set({
      lastWebhookAt: new Date().toISOString(),
      lastWebhookSignature: sig.checked ? (sig.valid ? 'valid:' + sig.reason : 'invalid:' + sig.reason) : 'not_checked',
      lastWebhookStatus: String((payload && (payload.status || (payload.data && payload.data.status))) || '').slice(0, 40),
    }, { merge: true });
    const view = await pay.reconcile(db, ourRef, { source: 'webhook' });
    if (view && view.apiError) return reply(503, { ok: false, retry: true }); // EasyTransact réessaiera
    return reply(200, { ok: true, status: view ? view.status : 'unknown' });
  } catch (e) {
    console.error('[webhook] traitement', ourRef, e);
    return reply(500, { ok: false });
  }
};
