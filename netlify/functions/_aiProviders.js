'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — appels aux fournisseurs IA (partagé par proxy, generateAcademicText,
// suggestVariable…). Un SEUL endroit pour : clés, modèles autorisés, en-têtes
// d'authentification, annulation réelle (AbortController) et erreurs.
//
//  • Le modèle n'est JAMAIS libre : liste fermée par fournisseur (resolveModel).
//  • Clé Gemini dans l'en-tête x-goog-api-key (jamais dans l'URL), modèle encodé.
//  • Chaque requête réseau reçoit le `signal` d'UNE échéance globale (deadline()).
//  • Les messages d'erreur détaillés restent côté serveur (journaux).
// ══════════════════════════════════════════════════════════════════════════════

const KEY_PREFIXES = {
  cerebras:   ['CEREBRAS_KEY', 'CEREBRAS_API_KEY'],
  groq:       ['GROQ_KEY', 'GROQ_API_KEY'],
  gemini:     ['GEMINI_KEY', 'GEMINI_API_KEY'],
  mistral:    ['MISTRAL_KEY', 'MISTRAL_API_KEY'],
  deepseek:   ['DEEPSEEK_KEY', 'DEEPSEEK_API_KEY'],
  claude:     ['CLAUDE_KEY'],
  openrouter: ['OPENROUTER_KEY'],
};
const PROVIDER_ORDER = ['deepseek', 'groq', 'gemini', 'cerebras', 'mistral', 'claude'];
const ALL_PROVIDERS = Object.keys(KEY_PREFIXES);

// Scanne les variables d'env « PREFIXE_n » (n illimité, ordre numérique) + « PREFIXE » (liste à virgules).
function collectKeys(...prefixes) {
  const found = [];
  for (const prefix of prefixes) {
    const numbered = [];
    const re = new RegExp(`^${prefix}_(\\d+)$`);
    for (const [envName, value] of Object.entries(process.env)) {
      if (!value) continue;
      const m = envName.match(re);
      if (m) numbered.push([parseInt(m[1], 10), value]);
    }
    numbered.sort((a, b) => a[0] - b[0]);
    for (const [, value] of numbered) found.push(value);
    if (process.env[prefix]) found.push(...String(process.env[prefix]).split(',').map(s => s.trim()).filter(Boolean));
  }
  return found;
}
function providerKeys(p) { return collectKeys(...(KEY_PREFIXES[p] || [])); }
function isProviderConfigured(p) { return providerKeys(p).length > 0; }

// ── Modèles ───────────────────────────────────────────────────────────────────
function claudeFallbackModel() { return process.env.CLAUDE_FALLBACK_MODEL || 'claude-haiku-5-5'; }
function defaultModel(p) {
  switch (p) {
    case 'cerebras':   return 'openai/gpt-oss-120b';
    case 'groq':       return 'openai/gpt-oss-120b';
    case 'gemini':     return 'gemini-3.5-flash';
    case 'mistral':    return 'mistral-small-latest';
    case 'deepseek':   return process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';
    case 'claude':     return claudeFallbackModel();
    case 'openrouter': return 'mistralai/mistral-7b-instruct';
    default:           return '';
  }
}
// Modèles que le client a le droit de demander (en plus du défaut). Le modèle
// `claude-sonnet-4-6` est celui qu'envoie aujourd'hui l'interface (Aide IA protocole, thèmes).
const EXTRA_ALLOWED = {
  claude: ['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-haiku-5-5'],
};
// PROXY_MODEL_ALLOWLIST : "modele1,fournisseur:modele2,…" (un modèle sans préfixe vaut pour tout fournisseur).
function envAllowed(p) {
  const out = [];
  for (const raw of String(process.env.PROXY_MODEL_ALLOWLIST || '').split(',')) {
    const s = raw.trim(); if (!s) continue;
    const i = s.indexOf(':');
    if (i > 0 && ALL_PROVIDERS.includes(s.slice(0, i))) { if (s.slice(0, i) === p) out.push(s.slice(i + 1)); }
    else out.push(s);
  }
  return out;
}
function allowedModels(p) { return [...new Set([defaultModel(p), ...(EXTRA_ALLOWED[p] || []), ...envAllowed(p)].filter(Boolean))]; }
/** Renvoie {ok:true, model} ; `requested` absent ⇒ modèle par défaut ; sinon il DOIT être dans la liste fermée. */
function resolveModel(p, requested) {
  if (requested === undefined || requested === null || requested === '') return { ok: true, model: defaultModel(p) };
  if (typeof requested !== 'string' || requested.length > 120) return { ok: false };
  return allowedModels(p).includes(requested) ? { ok: true, model: requested } : { ok: false };
}

// ── Échéance globale (une par requête) ───────────────────────────────────────
function deadline(ms) {
  const ctrl = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => ctrl.abort(), ms);
  if (timer.unref) timer.unref();
  return {
    signal: ctrl.signal,
    remaining: () => Math.max(0, ms - (Date.now() - t0)),
    elapsed: () => Date.now() - t0,
    cancel: () => clearTimeout(timer),
    abort: () => ctrl.abort(),
  };
}
function isTimeout(err) { return !!err && (err.name === 'AbortError' || err.code === 'timeout' || /^TIMEOUT/.test(String(err.message || ''))); }
function timeoutError() { const e = new Error('TIMEOUT'); e.code = 'timeout'; return e; }

/** Classe une erreur fournisseur : timeout | balance | rate_limit | provider. */
function errCode(err) {
  const m = String((err && err.message) || '');
  if (isTimeout(err)) return 'timeout';
  if ((err && err.status === 402) || /insufficient balance/i.test(m)) return 'balance';
  if ((err && err.status === 429) || /rate.?limit|quota|too many|resource.?exhausted/i.test(m)) return 'rate_limit';
  return 'provider';
}

async function readJson(res, label) {
  let json = null;
  try { json = await res.json(); } catch (e) { if (e && e.name === 'AbortError') throw e; json = null; }
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || (typeof json.error === 'string' ? json.error : ''))) || `Erreur ${label}`;
    const e = new Error(String(msg).slice(0, 300)); e.status = res.status; throw e;
  }
  return json || {};
}

// Essaie chaque clé dans l'ordre ; s'arrête dès que l'échéance est atteinte.
async function tryKeysInOrder(keys, callFn, signal) {
  if (!keys.length) throw new Error('NO_KEY');
  let lastErr;
  for (const key of keys) {
    if (signal && signal.aborted) throw timeoutError();
    try { return await callFn(key); }
    catch (err) { lastErr = err; if (isTimeout(err) || (signal && signal.aborted)) throw timeoutError(); }
  }
  throw lastErr;
}

const OPENAI_COMPAT = {
  cerebras:   { url: 'https://api.cerebras.ai/v1/chat/completions', label: 'Cerebras' },
  groq:       { url: 'https://api.groq.com/openai/v1/chat/completions', label: 'Groq' },
  mistral:    { url: 'https://api.mistral.ai/v1/chat/completions', label: 'Mistral' },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', label: 'OpenRouter' },
  deepseek:   { url: 'https://api.deepseek.com/chat/completions', label: 'DeepSeek' },
};

// DeepSeek en streaming : si l'échéance « douce » est atteinte, on renvoie le texte
// déjà généré (opts.truncated = true) et le client demande la suite.
async function streamDeepSeek(key, prompt, model, maxTok, softDeadlineMs, opts, signal) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const killer = setTimeout(() => ctrl.abort(), Math.max(500, softDeadlineMs));
  let out = '';
  try {
    const res = await fetch(OPENAI_COMPAT.deepseek.url, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTok, stream: true, thinking: { type: 'disabled' } }),
    });
    if (!res.ok) {
      let msg = 'Erreur DeepSeek';
      try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) {}
      const e = new Error(String(msg).slice(0, 300)); e.status = res.status; throw e;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', finish = null;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const j = JSON.parse(data); const c = j.choices && j.choices[0];
          if (c) { if (c.delta && c.delta.content) out += c.delta.content; if (c.finish_reason) finish = c.finish_reason; }
        } catch (_) {}
      }
    }
    if (finish === 'length') opts.truncated = true;
    if (!out) throw new Error('Réponse vide DeepSeek');
    return out;
  } catch (err) {
    if (out && (err.name === 'AbortError' || /abort/i.test(err.message || ''))) { opts.truncated = true; return out; }
    if (err && err.name === 'AbortError') throw timeoutError();
    throw err;
  } finally { clearTimeout(killer); if (signal) signal.removeEventListener('abort', onAbort); }
}

/**
 * Appelle UN fournisseur (toutes ses clés, dans l'ordre).
 * o: { model, maxTokens, signal, stream (DeepSeek), softDeadlineMs, opts }
 */
async function callProvider(provider, prompt, o = {}) {
  const signal = o.signal;
  const model = o.model || defaultModel(provider);
  const maxTokens = o.maxTokens || 2048;
  const keys = providerKeys(provider);
  if (!keys.length) throw new Error(`NO_KEY_${provider}`);

  if (provider === 'deepseek' && o.stream) {
    const maxTok = Math.min(4096, Math.max(256, parseInt(o.maxTokens, 10) || 2048));
    const order = keys.length > 1 ? keys : [keys[0], keys[0]];
    let lastErr;
    for (const key of order) {
      if (signal && signal.aborted) throw timeoutError();
      if (o.softDeadlineMs !== undefined && o.softDeadlineMs < 500) break;
      try { return await streamDeepSeek(key, prompt, model, maxTok, o.softDeadlineMs === undefined ? 8000 : o.softDeadlineMs, o.opts || {}, signal); }
      catch (err) {
        lastErr = err;
        if (isTimeout(err)) throw timeoutError();
        if (keys.length === 1 && [400, 401, 402, 422].includes(err.status)) break;
        if (err.status !== 401 && err.status !== 402) await new Promise(r => setTimeout(r, 400));
      }
    }
    throw lastErr || new Error('Erreur DeepSeek');
  }

  if (OPENAI_COMPAT[provider]) {
    const cfg = OPENAI_COMPAT[provider];
    return tryKeysInOrder(keys, async (key) => {
      const headers = { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' };
      if (provider === 'openrouter') { headers['HTTP-Referer'] = 'https://statanalyse.pro'; headers['X-Title'] = 'Noria Education'; }
      const body = { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens };
      if (provider === 'deepseek') body.thinking = { type: 'disabled' };
      const res = await fetch(cfg.url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      const json = await readJson(res, cfg.label);
      const t = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      if (!t) throw new Error(`Réponse vide ${cfg.label}`);
      return t;
    }, signal);
  }

  if (provider === 'gemini') {
    return tryKeysInOrder(keys, async (key) => {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens } }),
      });
      const json = await readJson(res, 'Gemini');
      const parts = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
      const t = Array.isArray(parts) ? parts.map(p => (p && p.text) || '').join('') : '';
      if (!t) throw new Error('Réponse vide Gemini');
      return t;
    }, signal);
  }

  if (provider === 'claude') {
    return tryKeysInOrder(keys, async (key) => {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal,
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
      });
      const json = await readJson(res, 'Claude');
      const t = Array.isArray(json.content) ? json.content.map(c => (c && c.text) || '').join('') : '';
      if (!t) throw new Error('Réponse vide Claude');
      return t;
    }, signal);
  }

  throw new Error(`Provider inconnu : ${provider}`);
}

/** Cascade DeepSeek → Groq → Gemini → Cerebras → Mistral → Claude sous UNE échéance. */
async function cascade(prompt, o = {}) {
  const order = o.order || PROVIDER_ORDER;
  const dl = o.deadline;
  const attempts = [];
  let lastErr = null;
  for (const p of order) {
    if (!isProviderConfigured(p)) continue;
    if (dl && (dl.signal.aborted || dl.remaining() < (o.minAttemptMs || 900))) break;
    try {
      const text = await callProvider(p, prompt, { signal: dl && dl.signal, maxTokens: o.maxTokens });
      if (text) return { text, provider: p };
    } catch (e) {
      lastErr = e; attempts.push(`${p}: ${String(e && e.message || e).slice(0, 160)}`);
      if (isTimeout(e)) break;
    }
  }
  const err = new Error(attempts.join(' | ') || 'Aucun fournisseur IA disponible');
  err.cause2 = lastErr;
  err.code = lastErr && isTimeout(lastErr) ? 'timeout' : 'provider';
  throw err;
}

/**
 * Cascade avec un plafond de temps PAR fournisseur, pour qu'un fournisseur lent
 * ne consomme pas tout le budget. Chaque tentative est réellement annulée.
 * o: { order, budgetMs, caps: [ms du 1er, ms des suivants], maxTokens, accept(texte) }
 * accept renvoie la valeur exploitable, ou null/exception pour passer au suivant.
 */
async function cappedCascade(prompt, o) {
  let queue = o.order.filter(isProviderConfigured);
  if (queue.length === 1) queue = [queue[0], queue[0]]; // un seul fournisseur : une seconde tentative
  const t0 = Date.now();
  const errors = [];
  for (let i = 0; i < queue.length; i++) {
    const left = o.budgetMs - (Date.now() - t0);
    if (left < 900) break;
    const hasOther = queue.slice(i + 1).some(p => p !== queue[i]);
    const cap = o.caps[i === 0 ? 0 : 1];
    const dl = deadline(hasOther ? Math.min(left, cap) : left);
    let guard;
    try {
      // La course protège aussi si un appel ignore le signal d'annulation.
      const text = await Promise.race([
        callProvider(queue[i], prompt, { signal: dl.signal, maxTokens: o.maxTokens }),
        new Promise((_, no) => { guard = setTimeout(() => no(timeoutError()), dl.remaining()); }),
      ]);
      const value = o.accept ? o.accept(text) : text;
      if (value === null || value === undefined || value === '') throw new Error('réponse inexploitable');
      return { value, provider: queue[i] };
    } catch (e) {
      errors.push(`${queue[i]}: ${String(e && e.message || e).slice(0, 160)}`);
    } finally { clearTimeout(guard); dl.abort(); dl.cancel(); }
  }
  throw new Error(errors.join(' | ') || 'Aucun fournisseur IA disponible');
}

module.exports = {
  cappedCascade,
  KEY_PREFIXES, PROVIDER_ORDER, ALL_PROVIDERS, collectKeys, providerKeys, isProviderConfigured,
  defaultModel, allowedModels, resolveModel, claudeFallbackModel,
  deadline, isTimeout, timeoutError, errCode, callProvider, cascade,
};
