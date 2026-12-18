'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — outils partagés des questionnaires publics (publish / republish /
// setLimits / submitAttempt / manageResponse).
//   • cleanVariables   : nettoyage UNIQUE de la définition des questions
//   • validateAnswers  : validation serveur des réponses d'un répondant
//   • parseLimits      : réglages (fermeture, plafonds, minuteur, messages)
//   • neutral          : neutralisation des débuts de balise HTML (XSS stocké)
//   • countDocs        : comptage (agrégation count() ou repli)
//   • QUOTA_MAX        : plafond global de questionnaires par utilisateur
// Aucun accès réseau ni Firestore direct ici (sauf countDocs sur une requête fournie).
// ══════════════════════════════════════════════════════════════════════════════

const TYPES = ['text', 'number', 'list', 'radio', 'checkbox', 'date', 'scale'];
const CHOICE_TYPES = ['list', 'radio', 'checkbox'];
const MAX_VARS = 200;
const MAX_NAME_LEN = 200;
const MAX_OPTIONS = 100;
const MAX_OPTION_LEN = 200;
const MAX_VARIABLES_BYTES = 500000;
const MAX_ANSWER_CHARS = 2000;      // ≈ 2 Ko de texte par valeur
const MAX_ANSWERS_BYTES = 500000;   // taille totale (octets UTF-8) d'une réponse
const QUOTA_MAX = Math.max(1, parseInt(process.env.MAX_QUESTIONNAIRES_PER_USER, 10) || 200);

function httpError(status, message, code) {
  const e = new Error(message);
  e.status = status;
  if (code) e.code = code;
  return e;
}

/** Début de balise HTML (<a, </x, <!, <?) → chevron pleine chasse ＜ ; « <5 ans » reste inchangé. */
function neutral(v) {
  if (typeof v === 'string') return v.replace(/<(?=[A-Za-z\/!?])/g, '＜');
  if (Array.isArray(v)) return v.map(neutral);
  return v;
}

/** Définition des questions : accepte un tableau ou une chaîne JSON. Renvoie { list, json }. */
function cleanVariables(input) {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (_e) { throw httpError(400, 'Questions invalides.'); }
  }
  if (raw === undefined || raw === null) raw = [];
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_VARS) {
    throw httpError(400, 'Le questionnaire doit contenir entre 1 et ' + MAX_VARS + ' questions.');
  }
  const seen = new Set();
  const list = [];
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue;
    const name = String(v.name == null ? '' : v.name).trim().slice(0, MAX_NAME_LEN);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw httpError(400, 'Question en double : « ' + name + ' ». Renommez-la, sinon les réponses se mélangent.');
    }
    seen.add(key);
    const type = TYPES.includes(v.type) ? v.type : 'text';
    const out = { name, type, required: v.required !== false, options: [] };
    const section = String(v.section == null ? '' : v.section).replace(/[<>]/g, '').trim().slice(0, 80);
    if (section) out.section = section;
    if (CHOICE_TYPES.includes(type)) {
      if (!Array.isArray(v.options)) {
        throw httpError(400, '« ' + name + ' » : les options de réponse doivent être une liste.');
      }
      const opts = [...new Set(v.options
        .filter((o) => typeof o === 'string' || typeof o === 'number')
        .map((o) => String(o).trim().slice(0, MAX_OPTION_LEN))
        .filter(Boolean))].slice(0, MAX_OPTIONS);
      if (opts.length < 2) {
        throw httpError(400, '« ' + name + ' » : ajoutez au moins 2 options de réponse.');
      }
      out.options = opts;
    }
    if (type === 'scale') {
      const m = parseInt(v.scaleMax, 10);
      out.scaleMax = (m >= 3 && m <= 10) ? m : 5;
      out.minLabel = String(v.minLabel || '').trim().slice(0, 40);
      out.maxLabel = String(v.maxLabel || '').trim().slice(0, 40);
    }
    list.push(out);
  }
  if (!list.length) throw httpError(400, 'Aucune question valide (nom manquant).');
  const json = JSON.stringify(list);
  if (Buffer.byteLength(json, 'utf8') > MAX_VARIABLES_BYTES) throw httpError(413, 'Variables trop volumineuses.');
  return { list, json };
}

/** Définition stockée (chaîne JSON) → tableau défensif. */
function parseStoredVariables(str) {
  let arr = str;
  if (typeof arr === 'string') { try { arr = JSON.parse(arr); } catch (_e) { arr = []; } }
  return Array.isArray(arr) ? arr.filter((v) => v && typeof v === 'object' && String(v.name || '').trim()) : [];
}

function isValidDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function answerError(name, msg) {
  return httpError(400, '« ' + String(name).slice(0, 80) + ' » : ' + msg, 'invalid_answer');
}

function emptyValue(v) {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

/**
 * Valide et normalise les réponses.
 *  - clés limitées aux noms de questions (les autres sont ignorées)
 *  - types forcés (nombre → chaîne numérique, échelle → entier 1..scaleMax, date AAAA-MM-JJ)
 *  - liste/radio/cases : appartenance aux options ; cases → tableau (l'ancienne chaîne « a, b » est acceptée)
 *  - questions obligatoires exigées ; chaînes ≤ 2000 caractères ; taille totale en octets UTF-8
 * Renvoie { data, json }.
 */
function validateAnswers(vars, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw httpError(400, 'data invalide');
  const out = Object.create(null);
  for (const v of vars) {
    const name = String(v.name);
    const type = TYPES.includes(v.type) ? v.type : 'text';
    const required = v.required !== false;
    const options = Array.isArray(v.options) ? v.options.map(String) : [];
    let val = Object.prototype.hasOwnProperty.call(data, name) ? data[name] : undefined;

    if (type === 'checkbox') {
      let arr;
      if (emptyValue(val)) arr = [];
      else if (Array.isArray(val)) arr = val;
      else if (typeof val === 'string') {
        const s = val.trim();
        if (options.includes(s)) arr = [s];
        else {
          const parts = s.split(', ').map((x) => x.trim()).filter(Boolean);
          if (options.length && !parts.every((p) => options.includes(p))) throw answerError(name, 'choix non reconnu.');
          arr = parts;
        }
      } else throw answerError(name, 'réponse invalide.');
      const seen = new Set();
      const clean = [];
      for (const item of arr) {
        if (typeof item !== 'string' && typeof item !== 'number') throw answerError(name, 'réponse invalide.');
        const s = String(item).trim();
        if (!s) continue;
        if (s.length > MAX_ANSWER_CHARS) throw answerError(name, 'réponse trop longue.');
        if (options.length && !options.includes(s)) throw answerError(name, 'choix non reconnu.');
        if (!seen.has(s)) { seen.add(s); clean.push(s); }
      }
      if (clean.length > Math.max(MAX_OPTIONS, options.length)) throw answerError(name, 'trop de choix.');
      if (required && !clean.length) throw answerError(name, 'réponse obligatoire.');
      out[name] = clean.map(neutral);
      continue;
    }

    if (Array.isArray(val)) throw answerError(name, 'réponse invalide.');
    if (val !== undefined && val !== null && typeof val !== 'string' && typeof val !== 'number') throw answerError(name, 'réponse invalide.');
    let s = (val === undefined || val === null) ? '' : String(val).trim();
    if (s.length > MAX_ANSWER_CHARS) throw answerError(name, 'réponse trop longue (' + MAX_ANSWER_CHARS + ' caractères maximum).');
    if (!s) {
      if (required) throw answerError(name, 'réponse obligatoire.');
      out[name] = '';
      continue;
    }
    if (type === 'number') {
      const norm = s.replace(',', '.');
      if (norm.length > 40 || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(norm) || !Number.isFinite(Number(norm))) {
        throw answerError(name, 'un nombre est attendu.');
      }
      s = norm;
    } else if (type === 'date') {
      if (!isValidDate(s)) throw answerError(name, 'date invalide (AAAA-MM-JJ).');
    } else if (type === 'scale') {
      const max = (parseInt(v.scaleMax, 10) >= 3 && parseInt(v.scaleMax, 10) <= 10) ? parseInt(v.scaleMax, 10) : 5;
      const n = Number(s);
      if (!Number.isInteger(n) || n < 1 || n > max) throw answerError(name, 'valeur hors échelle (1 à ' + max + ').');
      s = String(n);
    } else if (type === 'list' || type === 'radio') {
      if (options.length && !options.includes(s)) throw answerError(name, 'choix non reconnu.');
    }
    out[name] = neutral(s);
  }
  const json = JSON.stringify(out);
  if (Buffer.byteLength(json, 'utf8') > MAX_ANSWERS_BYTES) throw httpError(413, 'Réponse trop volumineuse.', 'too_large');
  return { data: out, json };
}

/** Format historique (consommé par l'analyse du front) : les tableaux deviennent « a, b ». */
function answersToLegacy(obj) {
  const out = {};
  for (const k of Object.keys(obj || {})) out[k] = Array.isArray(obj[k]) ? obj[k].join(', ') : obj[k];
  return out;
}
/** Sérialisation JSON d'une réponse stockée → JSON au format historique. */
function legacyJson(str) {
  try {
    const o = JSON.parse(str || '{}');
    if (!o || typeof o !== 'object' || Array.isArray(o)) return str;
    let has = false;
    for (const k of Object.keys(o)) if (Array.isArray(o[k])) { has = true; break; }
    return has ? JSON.stringify(answersToLegacy(o)) : str;
  } catch (_e) { return str; }
}

/**
 * Réglages d'un questionnaire. `strict` : valeur invalide → 400 (setLimits) ;
 * sinon repli silencieux (publication, comportement historique).
 * Ne renvoie que les clés présentes dans `body`.
 */
function parseLimits(body, strict) {
  const settings = {};
  const top = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  const intIn = (k, min, max, label) => {
    const raw = body[k];
    const n = (raw === '' || raw === null) ? 0 : Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      if (strict) throw httpError(400, label + ' invalide (' + min + ' à ' + max + ').');
      return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : 0;
    }
    return n;
  };
  if (has('closesAt')) {
    if (!body.closesAt) settings.closesAt = '';
    else {
      const t = Date.parse(body.closesAt);
      if (isNaN(t)) throw httpError(400, strict ? 'Date limite invalide.' : 'Date de clôture invalide.');
      settings.closesAt = new Date(t).toISOString();
    }
  }
  if (has('maxResponses')) settings.maxResponses = intIn('maxResponses', 0, 100000, 'Nombre maximum de réponses');
  if (has('maxAttempts')) settings.maxAttempts = intIn('maxAttempts', 0, 100, 'Nombre maximum de tentatives');
  if (has('timeLimitSeconds')) settings.timeLimitSeconds = intIn('timeLimitSeconds', 0, 7200, 'Durée limite');
  if (has('description')) top.description = typeof body.description === 'string' ? body.description.trim().slice(0, 1000) : '';
  if (has('closedMessage')) top.closedMessage = typeof body.closedMessage === 'string' ? body.closedMessage.trim().slice(0, 300) : '';
  return { settings, top };
}

/** Nombre de documents d'une requête (agrégation count(), repli sur une lecture bornée). */
async function countDocs(query, cap = 100000) {
  if (query && typeof query.count === 'function') {
    const c = await query.count().get();
    return c.data().count;
  }
  const s = await query.select().limit(cap).get();
  return s.size;
}

module.exports = {
  TYPES, MAX_VARS, MAX_ANSWER_CHARS, MAX_ANSWERS_BYTES, QUOTA_MAX,
  httpError, neutral, cleanVariables, parseStoredVariables, validateAnswers,
  answersToLegacy, legacyJson, parseLimits, countDocs,
};
