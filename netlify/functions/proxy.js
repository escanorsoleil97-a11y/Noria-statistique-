// ══════════════════════════════════════════════════════════════════════════════
// Noria Education — Proxy IA Netlify
// Providers : Cerebras · Groq · Gemini · Mistral · DeepSeek · Claude · OpenRouter
// Variables d'env : voir _aiProviders.js (CEREBRAS_KEY_n / GROQ_KEY_n / GEMINI_KEY_n /
//   MISTRAL_KEY_n / DEEPSEEK_KEY / CLAUDE_KEY / OPENROUTER_KEY_n, + alias *_API_KEY_n).
//
// SÉCURITÉ : le proxy REFUSE toute requête qui n'est pas adossée à un débit valide.
//   1. Le front appelle d'abord useAICredit → reçoit `chargeId`.
//   2. Chaque appel /proxy (y compris les reprises cont:true) envoie ce `chargeId`.
//   3. Le proxy charge aiCharges/{chargeId} en transaction : même uid, non expiré,
//      appels restants, longueur de prompt ≤ plafond, pas de remboursement, un
//      seul appel à la fois ; puis écrit le résultat (succès/échec) SUR ce jeton.
//   Le modèle est choisi par une liste fermée côté serveur (voir _aiProviders).
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();
const sec = require('./_security');
const credits = require('./_aiCredits');
const prov = require('./_aiProviders');

const RATE_IP_MAX  = parseInt(process.env.AI_RATE_IP_MAX, 10)  || 120; // IP d'opérateur partagées (CGNAT) : large
const RATE_UID_MAX = parseInt(process.env.AI_RATE_UID_MAX, 10) || 30;  // vraie protection : par compte
// Netlify plan FREE = 10 s : une SEULE échéance globale par requête, réellement annulée (AbortController).
const PROVIDER_TIMEOUT_MS = parseInt(process.env.AI_TIMEOUT_MS, 10) || 8000;

const ALLOWED_PROVIDERS = new Set(prov.ALL_PROVIDERS);

const out = (statusCode, body, origin) => ({ statusCode, headers: sec.securityHeaders(origin), body: JSON.stringify(body) });

exports.handler = async (event) => {
  let origin = '';
  try { origin = sec.assertOrigin(event); }
  catch (x) { return out(403, { error: 'Origine non autorisée.' }, sec.originOf(event)); }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  if (event.httpMethod !== 'POST') return out(405, { error: 'Méthode non autorisée' }, origin);
  try {
    return await handleRequest(event, origin);
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur inattendue');
    if (pe.status >= 500) console.error('proxy fatal error:', e);
    return out(pe.status, { error: pe.message }, origin);
  }
};

async function handleRequest(event, origin) {
  await sec.verifyAppCheck(event);
  const uid = (await sec.verifyAuth(event)).uid;

  let body;
  try { body = sec.body(event, 200000); }
  catch (x) { return out(x.status || 400, { error: x.message }, origin); }

  // Limites de débit (AUCUNE exemption, y compris pour les reprises cont:true).
  const ip = sec.clientIp(event);
  if (!sec.rateLimit('proxy-ip:' + ip, { limit: RATE_IP_MAX, windowMs: 60000 })
      || !(await sec.rateLimitDurable('proxy:' + uid, { limit: RATE_UID_MAX, windowMs: 60000 }))) {
    return out(429, { error: 'Trop de requêtes — réessayez dans une minute', code: 'rate_limit' }, origin);
  }

  // Liste des fournisseurs configurés (le client saute les autres sans appel réseau).
  if (body.action === 'providers') {
    return out(200, { providers: prov.PROVIDER_ORDER.filter(prov.isProviderConfigured), timeoutMs: PROVIDER_TIMEOUT_MS }, origin);
  }

  const { prompt } = body;
  let provider = body.provider;
  if (typeof prompt !== 'string' || !prompt || typeof provider !== 'string' || !provider) {
    return out(400, { error: 'prompt et provider requis' }, origin);
  }
  if (!ALLOWED_PROVIDERS.has(provider)) return out(400, { error: 'Provider non autorisé' }, origin);
  if (prompt.length > credits.PROMPT_HARD_MAX) return out(400, { error: 'Prompt trop long (max 40 000 caractères)' }, origin);

  // Modèle : liste fermée par fournisseur (le client ne choisit pas librement).
  let rm = prov.resolveModel(provider, body.model);
  if (!rm.ok) return out(400, { error: 'Modèle non autorisé', code: 'model_not_allowed' }, origin);
  let model = rm.model;
  // Fournisseur sans clé : redirigé vers le premier fournisseur configuré (modèle par défaut du nouveau).
  if (!prov.isProviderConfigured(provider)) {
    const alt = prov.PROVIDER_ORDER.find(prov.isProviderConfigured);
    if (!alt) return out(503, { error: 'provider_unavailable', code: 'provider_unavailable' }, origin);
    provider = alt; model = prov.defaultModel(alt);
  }

  // Plafond serveur (même borne que _aiProviders pour Claude) : le client ne choisit pas librement la taille de sortie facturée.
  const maxTokens = Number.isFinite(parseInt(body.maxTokens, 10)) ? Math.min(4096, Math.max(256, parseInt(body.maxTokens, 10))) : undefined;
  const cont = body.cont === true;

  // ── Jeton de débit OBLIGATOIRE ────────────────────────────────────────────
  const rsv = await credits.reserveProxyCall(uid, body.chargeId, { promptLen: prompt.length, cont });
  if (!rsv.ok) return out(rsv.status, { error: rsv.code, code: rsv.code, message: rsv.message }, origin);

  const dl = prov.deadline(PROVIDER_TIMEOUT_MS);
  let ok = false, errCode = '', result = null, opts = { truncated: false };
  try {
    const text = await prov.callProvider(provider, prompt, {
      model, maxTokens, signal: dl.signal, stream: provider === 'deepseek',
      softDeadlineMs: Math.max(1000, PROVIDER_TIMEOUT_MS - 1200 - dl.elapsed()), opts,
    });
    ok = true;
    result = opts.truncated ? { text, truncated: true } : { text };
  } catch (err) {
    errCode = prov.errCode(err);
    console.error(`[proxy] ${provider} (${errCode}):`, err && err.message);
    if (errCode === 'balance') await balanceAlert();
  } finally {
    dl.cancel();
    // Résultat écrit SUR le jeton (inflight remis à zéro dans tous les cas, y compris timeout).
    await credits.recordResult(uid, body.chargeId, ok, { reserved: true, errCode });
  }

  if (ok) return out(200, result, origin);
  if (errCode === 'timeout') return out(504, { error: 'Délai dépassé : le fournisseur IA a mis trop de temps à répondre', code: 'timeout' }, origin);
  if (errCode === 'rate_limit') return out(429, { error: 'Service IA saturé, réessayez dans un instant', code: 'rate_limit' }, origin);
  return out(502, { error: 'Service IA momentanément indisponible', code: errCode || 'provider' }, origin);
}

// Alerte admin si le solde d'un fournisseur est épuisé (1 alerte / 6 h).
async function balanceAlert() {
  try {
    const gref = db.collection('aiHealth').doc('_balance');
    const g = await gref.get();
    const last = g.exists ? (g.data().alertAt || 0) : 0;
    if (Date.now() - last > 6 * 3600 * 1000) {
      await db.collection('alerts').add({ uid: 'system', email: '', type: 'ai_balance',
        detail: 'Solde d’un fournisseur IA épuisé ou insuffisant — recharger le compte API', createdAt: new Date().toISOString() });
      await gref.set({ alertAt: Date.now() }, { merge: true });
    }
  } catch (e) { console.warn('balance alert failed:', e.message); }
}
