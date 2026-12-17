'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — client de l'API EasyTransact (Easy Transact Gateway API v1).
//
// Endpoints utilisés (documentation partenaire) :
//   POST {BASE}/api/v1/partner/transactions/checkout-link/   → lien de paiement hébergé
//   GET  {BASE}/api/v1/partner/transactions/status/          → état d'une transaction
//
// La documentation ne précise pas tout (URL de base, schéma d'authentification,
// champ contenant le lien, paramètres de « status », algorithme de signature).
// Chaque point est donc CONFIGURABLE, avec des essais contrôlés et sûrs :
//   - un essai d'authentification qui échoue (401/403) ne crée rien chez EasyTransact ;
//   - le mode qui fonctionne est mémorisé (mémoire + Firestore config/easytransactRuntime).
// La validation d'un paiement repose TOUJOURS sur l'API « status » (jamais sur le
// navigateur ni sur le seul contenu d'un webhook).
// ══════════════════════════════════════════════════════════════════════════════
const crypto = require('crypto');

const AUTH_MODES = ['bearer_key', 'bearer_secret', 'basic', 'key_secret_headers'];
const SUCCESS_STATUSES = new Set(['SUCCESS', 'SUCCESSFUL', 'SUCCEEDED', 'COMPLETED', 'COMPLETE', 'PAID']);
const PENDING_STATUSES = new Set(['INITIATED', 'PENDING', 'PROCESSING', 'CREATED', 'IN_PROGRESS']);
const FAILED_STATUSES = new Set(['FAILED', 'TIMEOUT', 'EXPIRED', 'CANCELLED', 'CANCELED', 'REJECTED', 'DECLINED']);
const REVERSED_STATUSES = new Set(['REVERSED', 'REFUNDED']);

function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === null ? fallback : String(v).trim();
}

function config() {
  let base = env('EASYTRANSACT_BASE_URL').replace(/\/+$/, '');
  // Tolère une URL de base saisie avec le chemin de l'API.
  base = base.replace(/\/api\/v1(\/partner)?$/i, '');
  const apiKey = env('EASYTRANSACT_API_KEY');
  const apiSecret = env('EASYTRANSACT_API_SECRET');
  const mode = env('EASYTRANSACT_AUTH_MODE', 'auto').toLowerCase();
  const serviceCodes = env('EASYTRANSACT_SERVICE_CODE', 'DEPOSIT,CASH_IN')
    .split(',').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]{1,50}$/.test(s));
  const statusParams = env('EASYTRANSACT_STATUS_PARAMS', 'vendor_reference,reference')
    .split(',').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_]{1,40}$/.test(s));
  return {
    base,
    apiKey,
    apiSecret,
    mode: AUTH_MODES.includes(mode) ? mode : 'auto',
    serviceCodes: serviceCodes.length ? serviceCodes : ['DEPOSIT'],
    statusParams: statusParams.length ? statusParams : ['vendor_reference'],
    currency: (env('EASYTRANSACT_CURRENCY', 'XAF').toUpperCase().match(/^[A-Z]{3}$/) || ['XAF'])[0],
    timeoutMs: Math.min(9000, Math.max(2000, parseInt(env('EASYTRANSACT_TIMEOUT_MS', '7000'), 10) || 7000)),
    linkExpiresMin: Math.min(1440, Math.max(10, parseInt(env('EASYTRANSACT_LINK_EXPIRES_MIN', '60'), 10) || 60)),
  };
}

function isConfigured() {
  const c = config();
  return !!(c.base && /^https:\/\//i.test(c.base) && c.apiKey);
}

// ── Mémorisation du mode d'authentification / code de service qui fonctionnent ──
let _runtime = null; // { authMode, serviceCode }
let _runtimeLoaded = false;
async function loadRuntime(db) {
  if (_runtimeLoaded) return _runtime || {};
  if (!db) { _runtimeLoaded = true; return _runtime || {}; }
  // Lecture bornée : un démarrage à froid de Firestore ne doit pas consommer le délai de l'appel EasyTransact.
  let timer;
  try {
    const s = await Promise.race([
      db.collection('config').doc('easytransactRuntime').get(),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('lecture > 1500 ms')), 1500); }),
    ]);
    if (s && s.exists) _runtime = Object.assign({}, s.data() || {}, _runtime || {});
    _runtimeLoaded = true;
  } catch (e) {
    console.warn('[easytransact] runtime non lu (nouvel essai au prochain appel) :', e.message);
  } finally { clearTimeout(timer); }
  return _runtime || {};
}
async function saveRuntime(db, patch) {
  _runtime = Object.assign({}, _runtime || {}, patch);
  try {
    if (db) await db.collection('config').doc('easytransactRuntime').set(Object.assign({}, patch, { updatedAt: new Date().toISOString() }), { merge: true });
  } catch (e) { console.warn('[easytransact] runtime non enregistré :', e.message); }
}

function authHeaders(mode, c) {
  switch (mode) {
    case 'bearer_secret':
      return c.apiSecret ? { Authorization: 'Bearer ' + c.apiSecret } : null;
    case 'basic':
      return c.apiSecret ? { Authorization: 'Basic ' + Buffer.from(c.apiKey + ':' + c.apiSecret).toString('base64') } : null;
    case 'key_secret_headers':
      return c.apiSecret ? { 'X-API-Key': c.apiKey, 'X-API-Secret': c.apiSecret } : null;
    case 'bearer_key':
    default:
      return { Authorization: 'Bearer ' + c.apiKey };
  }
}

function orderedModes(c, remembered) {
  if (c.mode !== 'auto') return [c.mode];
  const list = remembered && AUTH_MODES.includes(remembered) ? [remembered] : [];
  for (const m of AUTH_MODES) if (!list.includes(m)) list.push(m);
  return list;
}

async function httpRequest(method, url, headers, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}, headers),
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
    return { status: res.status, ok: res.ok, json, text: text.slice(0, 2000) };
  } catch (e) {
    const err = new Error(e && e.name === 'AbortError' ? 'EasyTransact : délai dépassé' : 'EasyTransact injoignable : ' + (e && e.message));
    err.code = e && e.name === 'AbortError' ? 'timeout' : 'network';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Appel authentifié. En mode « auto », essaie chaque schéma d'authentification
 * tant que la réponse est 401/403 (aucune opération n'est alors effectuée côté
 * EasyTransact), puis mémorise le schéma accepté.
 */
async function apiCall(db, method, path, body, { deadline } = {}) {
  const c = config();
  if (!isConfigured()) {
    const e = new Error('Paiement en ligne non configuré (EASYTRANSACT_BASE_URL / EASYTRANSACT_API_KEY).');
    e.code = 'not_configured';
    throw e;
  }
  const rt = await loadRuntime(db);
  const modes = orderedModes(c, rt.authMode);
  let last = null;
  let attempted = 0;
  let skippedForTime = false;
  for (const mode of modes) {
    const h = authHeaders(mode, c);
    if (!h) continue;
    const remaining = deadline ? deadline - Date.now() : c.timeoutMs;
    if (remaining < 1200) { skippedForTime = true; break; }
    attempted++;
    const r = await httpRequest(method, c.base + path, h, body, Math.min(c.timeoutMs, remaining));
    last = r;
    if (r.status === 401 || r.status === 403) continue; // schéma refusé : rien n'a été créé, on essaie le suivant
    if (rt.authMode !== mode && r.status < 500) await saveRuntime(db, { authMode: mode });
    return r;
  }
  if (!last && attempted === 0 && skippedForTime) {
    const t = new Error('EasyTransact : délai dépassé avant l\'envoi de la requête.');
    t.code = 'timeout';
    throw t;
  }
  const e = new Error(last ? 'EasyTransact a refusé l\'authentification (HTTP ' + last.status + '). Vérifiez la clé API, le secret et EASYTRANSACT_AUTH_MODE.' : 'Aucun schéma d\'authentification utilisable (secret manquant ?).');
  e.code = 'auth';
  e.http = last && last.status;
  throw e;
}

// ── Lecture défensive des réponses ───────────────────────────────────────────
function unwrap(json) {
  if (!json || typeof json !== 'object') return json;
  for (const k of ['data', 'result', 'transaction', 'payload']) {
    if (json[k] && typeof json[k] === 'object' && !Array.isArray(json[k])) return json[k];
  }
  return json;
}

/** Cherche l'URL de paiement dans la réponse, quel que soit le nom du champ. */
function findCheckoutUrl(json) {
  const preferred = ['checkout_url', 'checkoutUrl', 'payment_url', 'paymentUrl', 'checkout_link', 'checkoutLink',
    'payment_link', 'paymentLink', 'link', 'url', 'redirect_url', 'redirectUrl', 'pay_url', 'hosted_url'];
  const isUrl = (v) => typeof v === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(v.trim());
  const visit = (obj, depth) => {
    if (!obj || typeof obj !== 'object' || depth > 3) return null;
    for (const k of preferred) if (isUrl(obj[k])) return obj[k].trim();
    for (const [k, v] of Object.entries(obj)) {
      if (isUrl(v) && /(checkout|pay|link|redirect)/i.test(k) && !/(success|cancel|fail|callback|webhook|logo|image)/i.test(k)) return v.trim();
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') { const f = visit(v, depth + 1); if (f) return f; }
    }
    return null;
  };
  return visit(json, 0);
}

/**
 * Identifiant de la transaction côté EasyTransact, s'il est fourni.
 * Uniquement des clés explicites : jamais un `id`, `code`, `number`, `token` ou `uuid`
 * générique, qui pourrait désigner autre chose (service, client, page…).
 */
function findProviderRef(json) {
  const o = unwrap(json) || {};
  for (const k of ['reference', 'order_reference', 'order_id', 'orderId', 'transaction_reference', 'transaction_id',
    'transactionId', 'checkout_id']) {
    const v = o[k];
    if ((typeof v === 'string' && v.length >= 4 && v.length <= 120 && /^[A-Za-z0-9_.:-]+$/.test(v)) || (typeof v === 'number' && Number.isFinite(v) && v > 0)) return String(v);
  }
  return null;
}

function errorMessage(r) {
  const j = r && r.json;
  if (j && typeof j === 'object') {
    for (const k of ['detail', 'message', 'error', 'errors', 'non_field_errors']) {
      if (j[k]) return typeof j[k] === 'string' ? j[k] : JSON.stringify(j[k]).slice(0, 300);
    }
    return JSON.stringify(j).slice(0, 300);
  }
  return (r && r.text) || '';
}

/**
 * Crée un lien de paiement hébergé. Essaie les codes de service configurés
 * (DEPOSIT puis CASH_IN par défaut) si EasyTransact rejette le code.
 */
async function createCheckoutLink(db, { amount, description, vendorReference, successUrl, cancelUrl, expiresInMinutes }) {
  const c = config();
  const rt = await loadRuntime(db);
  const deadline = Date.now() + Math.min(9000, c.timeoutMs + 1500);
  const codes = rt.serviceCode && c.serviceCodes.includes(rt.serviceCode)
    ? [rt.serviceCode, ...c.serviceCodes.filter((s) => s !== rt.serviceCode)]
    : c.serviceCodes;
  let last = null;
  for (const serviceCode of codes) {
    const payload = {
      amount: String(Math.round(amount)),
      currency_code: c.currency,
      service_code: serviceCode,
      description: String(description || '').slice(0, 255) || 'Paiement Noria',
      vendor_reference: vendorReference,
      success_url: successUrl,
      cancel_url: cancelUrl,
      expires_in_minutes: expiresInMinutes || c.linkExpiresMin,
    };
    const r = await apiCall(db, 'POST', '/api/v1/partner/transactions/checkout-link/', payload, { deadline });
    last = r;
    if (r.ok) {
      const url = findCheckoutUrl(r.json);
      if (rt.serviceCode !== serviceCode) await saveRuntime(db, { serviceCode });
      if (!url) {
        const keys = r.json && typeof r.json === 'object' ? Object.keys(unwrap(r.json) || {}).join(',') : typeof r.json;
        console.error('[easytransact] checkout-link sans URL. Champs reçus :', keys);
        const e = new Error('EasyTransact n\'a pas renvoyé de lien de paiement.');
        e.code = 'no_url';
        throw e;
      }
      return { url, providerRef: findProviderRef(r.json), serviceCode };
    }
    const msg = errorMessage(r);
    // Code de service refusé : on essaie le suivant ; toute autre erreur est définitive.
    if (r.status === 400 && /service/i.test(msg) && codes.indexOf(serviceCode) < codes.length - 1) continue;
    const e = new Error('EasyTransact a refusé la création du lien (HTTP ' + r.status + ')' + (msg ? ' : ' + msg : ''));
    e.code = r.status >= 500 ? 'provider_down' : 'rejected';
    e.http = r.status;
    throw e;
  }
  const e = new Error('EasyTransact a refusé la création du lien' + (last ? ' (HTTP ' + last.status + ')' : ''));
  e.code = 'rejected';
  throw e;
}

function normalizeTx(t) {
  if (!t || typeof t !== 'object') return null;
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };
  return {
    status: String(t.status || t.state || t.transaction_status || '').toUpperCase().trim(),
    amount: num(t.amount),
    totalAmount: num(t.total_amount),
    fees: num(t.fees),
    currency: t.currency_code || t.currency ? String(t.currency_code || t.currency).toUpperCase() : null,
    vendorReference: t.vendor_reference != null ? String(t.vendor_reference) : null,
    serviceCode: t.service_code != null ? String(t.service_code).toUpperCase() : null,
    providerTxId: t.provider_transaction_id != null ? String(t.provider_transaction_id) : null,
    operatorId: t.operator_id != null ? String(t.operator_id) : null,
    senderNumber: t.sender_number != null ? String(t.sender_number) : null,
    completedAt: t.completed_at || null,
    date: t.date || null,
    ids: ['reference', 'order_reference', 'order_id', 'transaction_reference', 'transaction_id', 'id', 'uuid', 'token']
      .map((k) => (t[k] != null ? String(t[k]) : null)).filter(Boolean),
  };
}

/** Extrait la transaction correspondant à notre référence d'une réponse (objet, liste, page). */
function pickTransaction(json, ref, providerRef) {
  const candidates = [];
  const push = (x) => { if (x && typeof x === 'object' && !Array.isArray(x)) candidates.push(x); };
  if (Array.isArray(json)) json.forEach(push);
  else if (json && typeof json === 'object') {
    for (const k of ['results', 'data', 'transactions', 'items']) {
      if (Array.isArray(json[k])) json[k].forEach(push);
    }
    push(unwrap(json));
    push(json);
  }
  for (const c of candidates) {
    const t = normalizeTx(c);
    if (!t || !t.status) continue;
    if (t.vendorReference && t.vendorReference === ref) return t;
    if (t.vendorReference && t.vendorReference !== ref) continue; // transaction d'une autre commande
    if (providerRef && t.ids.includes(String(providerRef))) return t;
  }
  return null;
}

/**
 * Transaction unique renvoyée SANS référence exploitable : impossible de prouver
 * qu'elle est la nôtre. Elle n'est jamais acceptée automatiquement, seulement
 * signalée à l'administrateur.
 */
function ambiguousTransaction(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (['results', 'data', 'transactions', 'items'].some((k) => Array.isArray(json[k]))) return null;
  const t = normalizeTx(unwrap(json));
  return t && t.status && !t.vendorReference ? t : null;
}

/**
 * État d'une transaction. Essaie les paramètres de requête configurés.
 * Renvoie { found:true, tx } | { found:false }. Lève une erreur si l'API est indisponible.
 */
async function getTransactionStatus(db, ref, providerRef, { maxMs } = {}) {
  const c = config();
  await loadRuntime(db);
  const deadline = Date.now() + Math.min(maxMs || 9000, 9000, c.timeoutMs + 1500);
  const attempts = [];
  for (const p of c.statusParams) {
    attempts.push(p + '=' + encodeURIComponent(ref));
    if (providerRef && p !== 'vendor_reference') attempts.push(p + '=' + encodeURIComponent(providerRef));
  }
  let sawSuccessfulCall = false;
  let lastErr = null;
  let ambiguous = null;
  for (const qs of [...new Set(attempts)]) {
    if (deadline - Date.now() < 1200) break;
    let r;
    try { r = await apiCall(db, 'GET', '/api/v1/partner/transactions/status/?' + qs, null, { deadline }); }
    catch (e) { lastErr = e; if (e.code === 'auth' || e.code === 'not_configured') throw e; continue; }
    if (r.ok) {
      sawSuccessfulCall = true;
      const tx = pickTransaction(r.json, ref, providerRef);
      if (tx) return { found: true, tx };
      ambiguous = ambiguous || ambiguousTransaction(r.json);
      continue;
    }
    if (r.status === 404 || r.status === 400) { sawSuccessfulCall = true; continue; }
    lastErr = Object.assign(new Error('EasyTransact status HTTP ' + r.status + ' : ' + errorMessage(r)), { code: 'provider_down', http: r.status });
  }
  if (sawSuccessfulCall) return { found: false, ambiguous };
  throw lastErr || Object.assign(new Error('EasyTransact status indisponible'), { code: 'provider_down' });
}

function classify(status) {
  const s = String(status || '').toUpperCase();
  if (SUCCESS_STATUSES.has(s)) return 'success';
  if (REVERSED_STATUSES.has(s)) return 'reversed';
  if (FAILED_STATUSES.has(s)) return 'failed';
  if (PENDING_STATUSES.has(s)) return 'pending';
  return 'unknown';
}

// ── Signature des webhooks (en-tête X-Signature) ─────────────────────────────
// L'algorithme exact n'est pas documenté : on accepte les formes usuelles
// (HMAC-SHA256/512 du corps brut, en hexadécimal ou base64, préfixe « sha256= »,
// ou format « t=…,v1=… » signé sur « t.corps »). Comparaison à temps constant.
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function verifySignature(rawBody, headers) {
  const secret = env('EASYTRANSACT_WEBHOOK_SECRET');
  if (!secret) return { checked: false, valid: false, reason: 'no_secret' };
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) h[String(k).toLowerCase()] = String(v);
  const header = h['x-signature'] || h['x-easytransact-signature'] || h['x-webhook-signature'] || h['signature'] || '';
  if (!header) return { checked: true, valid: false, reason: 'no_header' };
  const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
  const provided = [];
  let timestamp = h['x-timestamp'] || h['x-signature-timestamp'] || null;
  for (const part of header.split(',')) {
    const p = part.trim();
    const m = /^([A-Za-z0-9_-]+)=(.+)$/.exec(p);
    if (m && m[1].toLowerCase() === 't') { timestamp = m[2]; continue; }
    provided.push(m ? m[2].trim() : p);
  }
  const payloads = [raw];
  if (timestamp) payloads.push(Buffer.concat([Buffer.from(String(timestamp) + '.'), raw]));
  for (const algo of ['sha256', 'sha512', 'sha1']) {
    for (const data of payloads) {
      const mac = crypto.createHmac(algo, secret).update(data).digest();
      const forms = [mac.toString('hex'), mac.toString('base64'), mac.toString('base64url')];
      for (const p of provided) {
        for (const f of forms) {
          if (safeEqual(p, f) || safeEqual(p.toLowerCase(), f)) return { checked: true, valid: true, reason: algo + (data === raw ? '' : '+ts') };
        }
      }
    }
  }
  return { checked: true, valid: false, reason: 'mismatch' };
}

module.exports = {
  config, isConfigured, createCheckoutLink, getTransactionStatus, classify, verifySignature,
  _internal: { findCheckoutUrl, findProviderRef, pickTransaction, normalizeTx, unwrap },
};
