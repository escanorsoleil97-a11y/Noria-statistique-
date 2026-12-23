'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// Noria — « Mes missions » (service humain à prix fixe).
//
// POST /.netlify/functions/missions  { action, ... }   (toujours connecté)
//
// ÉTUDIANT
//   catalog                          packs + prix pour mon forfait + charte
//   create        { pack }           crée une mission « en attente de paiement » (puis easyTransact create, product:"mission")
//   mine                             mes missions + notifications
//   signUpload    { id }             signature Cloudinary pour joindre mon fichier (Word, Excel, CSV, PDF ≤ 15 Mo)
//   submitForm    { id, theme, objectifs, hypotheses, fichier?, variables[], charte:true }
//   messages      { id }             fil de discussion
//   postMessage   { id, text }
//   relance       { id }             demande de relance (1 incluse, packs avec collecte)
//   exportData    { id }             données collectées (Collecte / Mémoire)
//   requestRevision { id, note }     1 révision incluse
//   download      { id, index }      lien de téléchargement temporaire d'un livrable
//   markRead                         marque mes notifications comme lues
// ANALYSTE (admin ou compte actif dans la collection `analystes`)
//   queue                            file d'attente (non assignées + les miennes)
//   claim         { id }             prendre la mission
//   setStatus     { id, status, qid? }   en_cours | collecte (qid requis) | livree (≥ 1 livrable)
//   signDeliverable { id }  /  addDeliverable { id, name, publicId, resourceType, format, bytes }
//   downloadInput { id }             fichier fourni par l'étudiant
// ADMIN
//   setAnalyst    { uid, active }  /  listAnalysts  /  close { id }
//
// Tous les paiements passent par Noria (EasyTransact) ; aucune adresse e-mail ni
// numéro de l'analyste n'est jamais envoyé à l'étudiant (et inversement).
// ═══════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const sec = require('./_security');
const qc = require('./_qclean');
const pricing = require('./_pricing');
const M = require('./_missions');
const MC = require('./_missionsConfig');
const CLOUDINARY = require('cloudinary').v2;
CLOUDINARY.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });

const COLL = 'missions';
const MAX_FILE = 15 * 1024 * 1024;
const IN_EXT = ['docx', 'doc', 'xlsx', 'xls', 'csv', 'pdf'];
const nowIso = () => new Date().toISOString();
const clip = (v, n) => String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, n);
/** Variables envoyées par l'étudiant : nom, section, type, modalités (nettoyés). */
function cleanVars(raw) {
  const out = [], seen = new Set();
  for (const v of (Array.isArray(raw) ? raw : []).slice(0, M.MAX_VARIABLES_FORM)) {
    const name = clip(v && v.name, 200); if (!name) continue;
    const k = name.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    const o = { name, section: clip(v && v.section, 80) };
    const t = String(v && v.type || '');
    if (['text', 'number', 'list', 'radio', 'checkbox', 'date', 'scale'].includes(t)) o.type = t;
    if (Array.isArray(v && v.options)) o.options = v.options.map((x) => clip(x, 120)).filter(Boolean).slice(0, 30);
    out.push(o);
  }
  return out;
}
function fail(status, message, code) { const e = new Error(message); e.status = status; if (code) e.code = code; return e; }
/** AJOUT : alerte admin (onglet « Alertes ») quand le filtre de la charte bloque un message. Le texte n'est JAMAIS copié ; une alerte par mission, auteur et heure. */
async function alertCharte(missionId, uid, role, text, where) {
  try {
    const t = String(text || ''), kinds = [];
    if (/[a-z0-9._-]+@[a-z0-9-]+\.[a-z]{2,}/i.test(t)) kinds.push('e-mail');
    if (/\+?\d[\d\s.\-]{7,}\d/.test(t)) kinds.push('numéro');
    if (/\b(whats?app|telegram)\b/i.test(t)) kinds.push('messagerie externe');
    if (/\b(momo|mobile\s*money|orange\s*money|mtn|virement|paypal)\b/i.test(t)) kinds.push('paiement');
    const hour = nowIso().slice(0, 13).replace(/[-T]/g, '');
    const email = (await emailsOf([uid]))[uid] || null;
    await db.collection('alerts').doc('charte_' + missionId + '_' + uid + '_' + hour).set({
      type: 'charte_blocked', uid, email,
      detail: 'Mission ' + missionId + ' (' + (role === 'owner' ? 'étudiant' : 'analyste') + ', ' + where + ') : contenu bloqué par la charte — ' + (kinds.join(', ') || 'motif inconnu'),
      createdAt: nowIso(), count: admin.firestore.FieldValue.increment(1),
    }, { merge: true });
  } catch (e) { console.warn('[missions] alerte charte non écrite :', e.message); }
}

// ── Notifications : dans l'application + copie e-mail (Resend, si configuré) ──
async function sendMailCopy(uid, subject, text) {
  const key = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM;
  if (!key || !from) return;
  try {
    const u = await admin.auth().getUser(uid);
    if (!u.email) return;
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ from, to: [u.email], subject, text: text + '\n\n— Noria Statistique (ne répondez pas à ce message : tout se passe dans l’application, carte « Mes missions »).' }),
    });
    clearTimeout(t);
  } catch (e) { console.warn('[missions] e-mail non envoyé :', e.message); }
}
async function notify(uid, missionId, text) {
  if (!uid) return;
  try {
    await db.collection('mission_notifications').add({ uid, missionId, text: clip(text, 300), read: false, createdAt: nowIso() });
    await sendMailCopy(uid, 'Noria — votre mission', text);
  } catch (e) { console.warn('[missions] notification :', e.message); }
}

async function isAnalyst(decoded) {
  if (sec.isAdmin(decoded)) return true;
  const s = await db.collection('analystes').doc(decoded.uid).get();
  return s.exists && s.data().active === true;
}

/** Packs autorisés pour l'analyste (champ optionnel `packs` du document analystes/{uid}). null = tous (admin ou champ absent). */
async function analystPacks(decoded) {
  if (sec.isAdmin(decoded)) return null;
  const s = await db.collection('analystes').doc(decoded.uid).get();
  const p = s.exists && s.data().packs;
  return Array.isArray(p) && p.length ? p.map(String) : null;
}

/** { uid: email } pour une liste d'UID (lecture groupée, champ email seulement). */
async function emailsOf(uids) {
  const list = [...new Set((uids || []).filter(Boolean))].slice(0, 200);
  const out = {};
  if (!list.length) return out;
  const snaps = await db.getAll(...list.map((u) => db.collection('users').doc(u)), { fieldMask: ['email'] });
  snaps.forEach((x) => { if (x.exists) out[x.id] = x.data().email || ''; });
  return out;
}

async function loadMission(id) {
  const sid = sec.safeId(id, 40);
  if (!sid) throw fail(400, 'Mission invalide.');
  const ref = db.collection(COLL).doc(sid);
  const s = await ref.get();
  if (!s.exists) throw fail(404, 'Mission introuvable.');
  return { ref, id: sid, m: s.data() };
}
/** Rôle de l'appelant sur la mission : 'owner' | 'analyst' (assigné ou admin) | null. */
async function roleOn(decoded, m) {
  if (m.uid === decoded.uid) return 'owner';
  if (sec.isAdmin(decoded)) return 'analyst';
  if (m.analystUid === decoded.uid && (await isAnalyst(decoded))) return 'analyst';
  return null;
}

/** Vue pour l'étudiant : jamais d'identité d'analyste. */
function studentView(id, m, extra) {
  const pack = M.PACKS[m.pack] || {};
  return Object.assign({
    id, pack: m.pack, packLabel: pack.label || m.pack, resume: pack.resume || '',
    status: m.status, statusLabel: M.STATUTS[m.status] || m.status,
    prix: m.prix, base: m.base, remisePct: m.remisePct, supplementPaid: m.supplementFCFA || 0, nVars: m.nVars || 0, quoteVars: m.status === 'payee' ? (m.quoteVars || []) : undefined,
    createdAt: m.createdAt, paidAt: m.paidAt || null, deliveredAt: m.deliveredAt || null,
    form: m.form ? {
      theme: m.form.theme, objectifs: m.form.objectifs, hypotheses: m.form.hypotheses,
      fichier: m.form.fichier ? { name: m.form.fichier.name } : null,
      variables: m.form.variables, nVariables: (m.form.variables || []).length, supplementFCFA: m.form.supplementFCFA || 0,
    } : null,
    hasAnalyst: !!m.analystUid,
    collect: m.collect ? { link: m.collect.link, qid: m.collect.qid } : null,
    relancesUsed: m.relancesUsed || 0, relancesMax: pack.relances || 0,
    revisionsUsed: m.revisionsUsed || 0, revisionsMax: pack.revisions || 0,
    seance: !!pack.seance,
    deliverables: (m.deliverables || []).map((d, i) => ({ index: i, name: d.name, at: d.at })),
    canExport: !!(m.collect && m.collect.qid),
  }, extra || {});
}

async function responseCount(qid) {
  try {
    const q = db.collection('responses').where('questionnaire_id', '==', qid);
    const c = await q.count().get();
    return c.data().count;
  } catch (e) { return null; }
}

function signedUpload(folder, baseId, fileName) {
  // Fichiers « raw » : Cloudinary n'ajoute pas l'extension lui-même, elle doit faire partie du public_id.
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  const publicId = /\.[a-z0-9]{2,5}$/i.test(String(fileName || '')) && CHAT_EXT.concat('mp4', 'mov', 'webm').includes(ext) ? baseId + '.' + ext : baseId;
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder, public_id: publicId, timestamp, type: 'authenticated' };
  const signature = CLOUDINARY.utils.api_sign_request(params, process.env.CLOUDINARY_API_SECRET);
  return { cloudName: process.env.CLOUDINARY_CLOUD_NAME, apiKey: process.env.CLOUDINARY_API_KEY, timestamp, folder, publicId, type: 'authenticated', signature };
}
function privateUrl(file) {
  return CLOUDINARY.url(file.publicId, { resource_type: file.resourceType || 'raw', type: 'authenticated', sign_url: true, secure: true, attachment: true, expires_at: Math.floor(Date.now() / 1000) + 600 });
}
// Le fichier envoyé doit se trouver dans le dossier attendu (empêche de pointer vers le fichier d'un autre).
// Alias stable et anonyme d'un étudiant pour l'espace équipe (aucune identité, aucun e-mail).
function studentAlias(uid) { return 'Étudiant ' + require('crypto').createHash('sha256').update(String(uid || '')).digest('hex').slice(0, 4).toUpperCase(); }
const CHAT_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'txt', 'png', 'jpg', 'jpeg'];
const DONE_STATUSES = ['livree', 'cloturee'];
const ACTIVE_STATUSES = ['formulaire_recu', 'assignee', 'en_cours', 'collecte', 'revision'];
function fileInFolder(publicId, folder) { return typeof publicId === 'string' && publicId.startsWith(folder + '/') && /^[A-Za-z0-9_\-\/]+(\.[a-z0-9]{2,5})?$/.test(publicId); }

// AJOUT — Validation manuelle d'un paiement (administrateur uniquement).
// Éligible : « en attente de paiement », ou statut mal saisi sur une mission qui n'a pas encore avancé.
function paiementAValider(m) {
  const st = m.status;
  if (st === 'attente_paiement') return true;
  if (Object.prototype.hasOwnProperty.call(M.STATUTS, st)) return false;
  if (m.analystUid || m.submittedAt || m.form || (m.deliverables || []).length) return false;
  const net = String(st || '').normalize('NFD').toLowerCase().replace(/[^a-z]/g, '');
  return !/annul|rembours|refus|clotur|livr|cancel|refund/.test(net);
}


exports.handler = async (event) => {
  let origin;
  try { origin = sec.assertOrigin(event); }
  catch (e) { return { statusCode: 403, headers: sec.securityHeaders(sec.originOf(event)), body: JSON.stringify({ ok: false, error: 'Origine non autorisée.' }) }; }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);
  const headers = sec.securityHeaders(origin);
  const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
  if (event.httpMethod !== 'POST') return reply(405, { ok: false, error: 'Méthode non autorisée.' });
  if (!sec.rateLimit('mis:' + sec.clientIp(event), { limit: 120, windowMs: 60000 })) return reply(429, { ok: false, error: 'Trop de requêtes, patientez une minute.' });

  try {
    const decoded = await sec.verifyAuth(event);
    const uid = decoded.uid;
    const body = sec.body(event, 60000);
    const action = String(body.action || '');
    if (!(await sec.rateLimitDurable('mis:' + uid, { limit: 60, windowMs: 60000 }))) return reply(429, { ok: false, error: 'Trop de requêtes, patientez.' });

    const userSnap = await db.collection('users').doc(uid).get();
    const userData = userSnap.exists ? userSnap.data() : {};
    if (userData.suspended) throw fail(403, 'Votre compte est suspendu. Contactez le support.');
    const plan = pricing.effectivePlan(userData);

    // ═════════════════ ÉTUDIANT ═════════════════
    if (action === 'catalog') {
      const packs = Object.keys(M.PACKS).map((k) => Object.assign({ key: k, label: M.PACKS[k].label, resume: M.PACKS[k].resume, maxVariables: M.PACKS[k].maxVariables, seance: M.PACKS[k].seance }, M.priceFor(k, plan)));
      const st = await MC.state(db);
      const isAdm = sec.isAdmin(decoded);
      return reply(200, {
        ok: true, plan, packs, charte: M.CHARTE, supplement10: M.SUPPLEMENT_10_VARIABLES,
        enabled: st.cfg.enabled, coachVisible: st.cfg.coachVisible, full: st.cfg.enabled && st.full, open: st.open || isAdm,
        options: { video: st.cfg.memoireVideo, pptx: st.cfg.memoirePptx },
        isAdmin: isAdm,
        isAnalyst: isAdm || (await isAnalyst(decoded)),
        config: isAdm ? Object.assign({}, st.cfg, { active: st.active }) : undefined,
      });
    }

    if (action === 'create') {
      const pack = String(body.pack || '');
      if (!M.PACKS[pack]) throw fail(400, 'Pack inconnu.');
      if (!sec.isAdmin(decoded)) {
        const st = await MC.state(db);
        if (!st.cfg.enabled) throw fail(403, 'Le service Missions est fermé pour le moment.');
        if (st.full) throw fail(409, 'Capacité atteinte : l’équipe traite déjà le maximum de missions. Réessayez dans quelques jours.');
      }
      const quoteVars = cleanVars(body.variables);
      if (!quoteVars.length) throw fail(400, 'Importez ou saisissez vos variables : le prix en dépend.');
      if (!(await sec.rateLimitDurable('miscreate:' + uid, { limit: 8, windowMs: 10 * 60 * 1000 }))) throw fail(429, 'Trop de demandes, réessayez dans quelques minutes.');
      const open = await db.collection(COLL).where('uid', '==', uid).where('status', '==', 'attente_paiement').limit(10).get();
      const pr = M.priceFor(pack, plan, quoteVars.length);
      const same = open.docs.find((d) => d.data().pack === pack);
      if (same) {
        await same.ref.update({ plan, base: pr.base, supplementFCFA: pr.supplement, remisePct: pr.remisePct, prix: pr.prix, nVars: quoteVars.length, quoteVars, updatedAt: nowIso() });
        return reply(200, { ok: true, id: same.id, reused: true, prix: pr.prix, supplementFCFA: pr.supplement });
      }
      if (open.size >= 3) throw fail(409, 'Vous avez déjà 3 missions en attente de paiement. Payez-en une ou attendez son expiration.');
      const ref = db.collection(COLL).doc();
      await ref.set({
        uid, pack, plan, base: pr.base, supplementFCFA: pr.supplement, nVars: quoteVars.length, quoteVars, remisePct: pr.remisePct, prix: pr.prix,
        status: 'attente_paiement', createdAt: nowIso(), updatedAt: nowIso(),
        revisionsUsed: 0, relancesUsed: 0, deliverables: [],
      });
      return reply(200, { ok: true, id: ref.id, prix: pr.prix, supplementFCFA: pr.supplement });
    }

    if (action === 'mine') {
      const snap = await db.collection(COLL).where('uid', '==', uid).limit(60).get();
      const items = [];
      const docs = snap.docs.sort((x, y) => String(y.data().createdAt).localeCompare(String(x.data().createdAt))).slice(0, 30);
      for (const d of docs) {
        const m = d.data();
        const extra = {};
        if (m.collect && m.collect.qid && m.status === 'collecte') extra.responses = await responseCount(m.collect.qid);
        items.push(studentView(d.id, m, extra));
      }
      const ns = await db.collection('mission_notifications').where('uid', '==', uid).limit(60).get();
      const notifs = ns.docs.map((d) => ({ id: d.id, ...d.data() })).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 20);
      return reply(200, { ok: true, items, notifs, unread: notifs.filter((n) => !n.read).length });
    }

    if (action === 'markRead') {
      const ns = await db.collection('mission_notifications').where('uid', '==', uid).where('read', '==', false).limit(50).get();
      const b = db.batch(); ns.docs.forEach((d) => b.update(d.ref, { read: true })); await b.commit();
      return reply(200, { ok: true });
    }

    if (action === 'signUpload') {
      const { id, m } = await loadMission(body.id);
      if (m.uid !== uid) throw fail(403, 'Accès refusé.');
      if (m.status !== 'payee') throw fail(409, 'Le fichier se joint après le paiement, avant l’envoi du formulaire.');
      return reply(200, { ok: true, ...signedUpload('missionsIn/' + id, 'in_' + Date.now(), body.name) });
    }

    if (action === 'submitForm') {
      const { ref, id, m } = await loadMission(body.id);
      if (m.uid !== uid) throw fail(403, 'Accès refusé.');
      if (m.status !== 'payee') throw fail(409, m.status === 'attente_paiement' ? 'Payez d’abord la mission.' : 'Le formulaire a déjà été envoyé.');
      if (body.charte !== true) throw fail(400, 'Vous devez accepter la charte.');
      const theme = clip(body.theme, 300), objectifs = clip(body.objectifs, 2000), hypotheses = clip(body.hypotheses, 2000);
      if (theme.length < 5 || objectifs.length < 10) throw fail(400, 'Le thème et les objectifs sont obligatoires.');
      const raw = Array.isArray(body.variables) ? body.variables : [];
      if (raw.length < 1) throw fail(400, 'La liste des variables est vide : importez votre questionnaire ou saisissez-les.');
      if (raw.length > M.MAX_VARIABLES_FORM) throw fail(400, 'Plus de ' + M.MAX_VARIABLES_FORM + ' variables : contactez l’administration pour un devis.');
      const variables = cleanVars(raw);
      if (!variables.length) throw fail(400, 'Aucune variable valide.');
      let fichier = null;
      if (body.fichier && body.fichier.publicId) {
        const f = body.fichier;
        if (!fileInFolder(f.publicId, 'missionsIn/' + id)) throw fail(400, 'Fichier invalide.');
        const name = clip(f.name, 160), ext = name.split('.').pop().toLowerCase();
        if (!IN_EXT.includes(ext)) throw fail(400, 'Format de fichier non autorisé.');
        if (Number(f.bytes) > MAX_FILE) throw fail(400, 'Fichier limité à 15 Mo.');
        fichier = { name, publicId: f.publicId, resourceType: 'raw', format: ext, bytes: Number(f.bytes) || 0 };
      }
      // Supplément encore dû = supplément selon les variables finales − supplément déjà payé à la commande.
      const supplementFCFA = Math.max(0, M.supplementFor(m.pack, variables.length) - (m.supplementFCFA || 0));
      let options = null;
      if (m.pack === 'memoire' && body.options && typeof body.options === 'object') {
        const cfg = await MC.getConfig(db);
        options = { video: body.options.video === true && cfg.memoireVideo, pptx: body.options.pptx === true && cfg.memoirePptx };
      }
      await ref.update({
        status: 'formulaire_recu', updatedAt: nowIso(), submittedAt: nowIso(),
        form: { theme, objectifs, hypotheses, fichier, variables, supplementFCFA, options, charte: { accepted: true, version: M.CHARTE_VERSION, at: nowIso() } },
      });
      await db.collection(COLL).doc(id).collection('messages').add({ from: 'system', text: 'Demande envoyée. Une personne de l’équipe va la prendre en charge.', at: nowIso() });
      return reply(200, { ok: true, status: 'formulaire_recu', supplementFCFA });
    }

    if (action === 'messages' || action === 'postMessage' || action === 'signMessageFile' || action === 'downloadMessageFile') {
      const { ref, id, m } = await loadMission(body.id);
      const role = await roleOn(decoded, m);
      if (!role) throw fail(403, 'Accès refusé.');
      const threadOpen = !['attente_paiement', 'payee', 'cloturee'].includes(m.status);
      if (action === 'messages') {
        const s = await ref.collection('messages').limit(400).get();
        const items = s.docs.sort((x, y) => String(x.data().at).localeCompare(String(y.data().at))).map((d) => {
          const x = d.data();
          return { id: d.id, from: x.from, text: x.text, at: x.at, file: x.file ? { name: x.file.name, bytes: x.file.bytes || 0 } : undefined };
        });
        return reply(200, { ok: true, items, me: role, open: threadOpen, status: m.status, statusLabel: M.STATUTS[m.status] || m.status });
      }
      if (action === 'downloadMessageFile') {
        const mid = sec.safeId(body.messageId, 60);
        if (!mid) throw fail(400, 'Message invalide.');
        const ms = await ref.collection('messages').doc(mid).get();
        const f = ms.exists && ms.data().file;
        if (!f || !fileInFolder(f.publicId, 'missionsChat/' + id)) throw fail(404, 'Fichier introuvable.');
        return reply(200, { ok: true, url: privateUrl(f), name: f.name });
      }
      if (!threadOpen) throw fail(409, 'Le fil de discussion n’est pas ouvert pour cette mission.');
      if (action === 'signMessageFile') {
        if (!(await sec.rateLimitDurable('msgfile:' + uid, { limit: 10, windowMs: 10 * 60 * 1000 }))) throw fail(429, 'Trop d’envois de fichiers, patientez.');
        return reply(200, { ok: true, ...signedUpload('missionsChat/' + id, 'c_' + Date.now() + '_' + require('crypto').randomBytes(3).toString('hex'), body.name) });
      }
      const text = clip(body.text, 2000);
      let file = null;
      if (body.file && typeof body.file === 'object') {
        const fp = String(body.file.publicId || '');
        if (!fileInFolder(fp, 'missionsChat/' + id)) throw fail(400, 'Fichier invalide.');
        const fname = clip(body.file.name, 160);
        const fext = String(fname.split('.').pop() || '').toLowerCase();
        if (!fname || !CHAT_EXT.includes(fext)) throw fail(400, 'Format de fichier non autorisé (PDF, Word, Excel, CSV, PowerPoint, texte, image).');
        const fbytes = Number(body.file.bytes) || 0;
        if (fbytes > MAX_FILE) throw fail(400, 'Fichier limité à 15 Mo.');
        file = { name: fname, publicId: fp, resourceType: 'raw', format: fext, bytes: fbytes };
      }
      if (!text && !file) throw fail(400, 'Message vide.');
      if (text && M.looksLikeContactOrMoney(text)) await alertCharte(id, uid, role, text, 'fil');
      if (text && M.looksLikeContactOrMoney(text)) throw fail(400, 'Rappel de la charte : pas de numéro, d’e-mail, de messagerie externe ni d’argent dans le fil. Tout passe par Noria.', 'charte');
      if (!(await sec.rateLimitDurable('msg:' + uid, { limit: 20, windowMs: 60000 }))) throw fail(429, 'Trop de messages, patientez.');
      await ref.collection('messages').add(Object.assign({ from: role === 'owner' ? 'student' : 'analyst', uid, text, at: nowIso() }, file ? { file } : {}));
      await ref.update({ lastMessageAt: nowIso(), lastMessageFrom: role });
      if (role === 'owner') { if (m.analystUid) await notify(m.analystUid, id, 'Nouveau message d’un étudiant sur une mission.'); }
      else await notify(m.uid, id, 'Nouveau message de l’équipe sur votre mission « ' + clip(m.form && m.form.theme, 60) + ' ».');
      return reply(200, { ok: true });
    }

    if (action === 'relance') {
      const { ref, id, m } = await loadMission(body.id);
      if (m.uid !== uid) throw fail(403, 'Accès refusé.');
      const pack = M.PACKS[m.pack];
      if (!pack.collecte || m.status !== 'collecte') throw fail(409, 'La relance n’est possible que pendant la collecte.');
      if ((m.relancesUsed || 0) >= pack.relances) throw fail(409, 'Relance déjà utilisée.');
      await ref.update({ relancesUsed: admin.firestore.FieldValue.increment(1), relanceRequestedAt: nowIso(), updatedAt: nowIso() });
      await ref.collection('messages').add({ from: 'system', text: 'Relance demandée par l’étudiant. L’équipe la publie sous 24 h.', at: nowIso() });
      if (m.analystUid) await notify(m.analystUid, id, 'Relance demandée sur une mission en collecte.');
      return reply(200, { ok: true });
    }

    if (action === 'exportData') {
      const { m } = await loadMission(body.id);
      if (m.uid !== uid) throw fail(403, 'Accès refusé.');
      if (!m.collect || !m.collect.qid) throw fail(409, 'Aucune collecte liée à cette mission.');
      const s = await db.collection('responses').where('questionnaire_id', '==', m.collect.qid).limit(5000).get();
      const rows = s.docs.map((d) => {
        const x = d.data(); let data = x.data;
        if (typeof data === 'string') { try { data = JSON.parse(data); } catch (_e) { data = { reponse: data }; } }
        return Object.assign({ date: x.created_at || '' }, data && typeof data === 'object' ? data : {});
      });
      return reply(200, { ok: true, rows, count: rows.length });
    }

    if (action === 'requestRevision') {
      const { ref, id, m } = await loadMission(body.id);
      if (m.uid !== uid) throw fail(403, 'Accès refusé.');
      const pack = M.PACKS[m.pack];
      if (m.status !== 'livree') throw fail(409, 'La révision se demande une fois la mission livrée.');
      if ((m.revisionsUsed || 0) >= pack.revisions) throw fail(409, 'Révision incluse déjà utilisée.');
      const note = clip(body.note, 1500);
      if (note.length < 10) throw fail(400, 'Expliquez ce qu’il faut corriger (10 caractères minimum).');
      if (M.looksLikeContactOrMoney(note)) await alertCharte(id, uid, 'owner', note, 'révision');
      if (M.looksLikeContactOrMoney(note)) throw fail(400, 'Rappel de la charte : pas de numéro, d’e-mail ni d’argent dans le message.', 'charte');
      await ref.update({ status: 'revision', revisionsUsed: admin.firestore.FieldValue.increment(1), updatedAt: nowIso() });
      await ref.collection('messages').add({ from: 'student', uid, text: 'Demande de révision : ' + note, at: nowIso() });
      if (m.analystUid) await notify(m.analystUid, id, 'Révision demandée sur une mission livrée.');
      return reply(200, { ok: true, status: 'revision' });
    }

    if (action === 'download') {
      const { m } = await loadMission(body.id);
      const role = await roleOn(decoded, m);
      if (!role) throw fail(403, 'Accès refusé.');
      const d = (m.deliverables || [])[Number(body.index)];
      if (!d) throw fail(404, 'Fichier introuvable.');
      if (role === 'owner' && !['livree', 'revision', 'cloturee'].includes(m.status)) throw fail(409, 'Livrable pas encore disponible.');
      return reply(200, { ok: true, url: privateUrl(d), name: d.name });
    }

    // ── AJOUT : données collectées pour l'analyste de la mission ──────────────────────────────
    // Réponses du questionnaire lié (m.collect.qid) SANS jeton admin et SANS identité des répondants.
    // Réservé à l'analyste assigné ou à l'admin ; pagination par curseur (réponse Netlify ≈ 6 Mo max).
    if (action === 'analystData') {
      const { id, m } = await loadMission(body.id);
      const role = await roleOn(decoded, m);
      if (role !== 'analyst') throw fail(403, 'Accès réservé à l’analyste de cette mission.');
      if (m.status === 'cloturee' && !sec.isAdmin(decoded)) throw fail(409, 'Mission clôturée : données non disponibles.');
      const aqid = m.collect && m.collect.qid ? sec.safeId(m.collect.qid, 100) : null;
      if (!aqid) throw fail(409, 'Aucune collecte liée à cette mission.');
      if (!(await sec.rateLimitDurable('adata:' + uid, { limit: 30, windowMs: 60000 }))) throw fail(429, 'Trop de requêtes, patientez.');
      const aLimit = Math.min(1000, Math.max(1, parseInt(body.limit, 10) || 1000));
      const aCursor = (body.startAfter !== undefined && body.startAfter !== null && body.startAfter !== '') ? sec.safeId(body.startAfter, 150) : null;
      if (body.startAfter && !aCursor) throw fail(400, 'startAfter invalide.');
      const aOut = { ok: true, qid: aqid };
      if (!aCursor) {
        const qs = await db.collection('questionnaires').doc(aqid).get();
        if (!qs.exists) throw fail(404, 'Questionnaire introuvable.');
        aOut.title = qs.data().title;
        aOut.variables = qs.data().variables;
        try { aOut.total = await qc.countDocs(db.collection('responses').where('questionnaire_id', '==', aqid)); } catch (_e) { aOut.total = null; }
        // Journal d'accès (qui, quand, quelle mission) : aucune donnée de répondant n'y est copiée.
        try { await db.collection('mission_data_access').add({ missionId: id, analystUid: uid, qid: aqid, at: nowIso() }); }
        catch (e) { console.warn('[missions] journal d’accès non écrit :', e.message); }
      }
      let aq = db.collection('responses').where('questionnaire_id', '==', aqid).orderBy(admin.firestore.FieldPath.documentId());
      if (aCursor) aq = aq.startAfter(aCursor);
      const aSnap = await aq.select('data', 'created_at').limit(aLimit).get();
      const aRows = [];
      let aBytes = 0, aLast = null, aCut = false;
      for (const d of aSnap.docs) {
        const r = d.data();
        const item = { _id: d.id, data: qc.legacyJson(r.data), created_at: r.created_at };
        const sz = Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (aRows.length && aBytes + sz > 4500000) { aCut = true; break; }
        aBytes += sz;
        aRows.push(item);
        aLast = d.id;
      }
      aOut.responses = aRows;
      aOut.nextCursor = (aCut || aSnap.size === aLimit) ? aLast : null;
      return reply(200, aOut);
    }

    // ── AJOUT : séance de 20 à 30 minutes (pack Mémoire) ───────────────────────────────────────────
    // État dans missions/{id}.seanceInfo : aucune → proposee → confirmee → realisee
    //                                      confirmee → a_replanifier (1 report) → proposee … | perdue (2e absence)
    // Étudiant : seanceStatus, seanceChoose, seanceReport. Analyste (assigné ou admin) : seancePropose, seanceLink, seanceAbsent, seanceDone.
    if (['seanceStatus', 'seancePropose', 'seanceChoose', 'seanceLink', 'seanceReport', 'seanceAbsent', 'seanceDone'].includes(action)) {
      const { ref, id, m } = await loadMission(body.id);
      const role = await roleOn(decoded, m);
      if (!role) throw fail(403, 'Accès refusé.');
      const spack = M.PACKS[m.pack] || {};
      const sinfo = m.seanceInfo || { status: 'aucune', reports: 0 };
      const sview = (x, enabled) => ({
        ok: true, enabled: !!enabled, role, status: x.status || 'aucune', slots: x.slots || [], chosen: x.chosen || null,
        link: (role === 'analyst' || x.status === 'confirmee') ? (x.link || '') : '', reports: x.reports || 0,
        summaryAt: x.summaryAt || null, missionStatus: m.status, dureeMin: M.SEANCE_DUREE_MIN || 20, dureeMax: M.SEANCE_DUREE_MAX || 30, rules: M.SEANCE_REGLES || [],
      });
      if (action === 'seanceStatus') return reply(200, sview(sinfo, spack.seance));
      if (!spack.seance) throw fail(409, 'Ce pack n’inclut pas de séance.');
      if (!['assignee', 'collecte', 'en_cours', 'livree', 'revision'].includes(m.status)) throw fail(409, 'La séance n’est pas disponible à ce stade de la mission.');
      if (!(await sec.rateLimitDurable('seance:' + uid, { limit: 30, windowMs: 60000 }))) throw fail(429, 'Trop de requêtes, patientez.');
      const needRole = (r) => { if (role !== r) throw fail(403, r === 'analyst' ? 'Action réservée à l’analyste de la mission.' : 'Action réservée à l’étudiant.'); };
      const HOUR = 3600 * 1000;
      const mutate = (fn) => db.runTransaction(async (t) => {
        const snap = await t.get(ref);
        const cur = (snap.exists && snap.data().seanceInfo) || { status: 'aucune', reports: 0 };
        if (['realisee', 'perdue'].includes(cur.status)) throw fail(409, 'La séance est déjà terminée.');
        const out = fn(cur, t);
        t.update(ref, Object.assign({ seanceInfo: out.next, updatedAt: nowIso() }, out.extra || {}));
        return out.next;
      });
      const studentTxt = 'Mission « ' + clip(m.form && m.form.theme, 60) + ' » : ';

      if (action === 'seancePropose') {
        needRole('analyst');
        const raw = Array.isArray(body.slots) ? body.slots.slice(0, 3) : [];
        const slots = [...new Set(raw.map((x) => { const d = new Date(String(x)); return isNaN(d) ? null : d.toISOString(); }).filter(Boolean))].sort();
        if (!slots.length) throw fail(400, 'Proposez de 1 à 3 créneaux valides.');
        const now = Date.now();
        if (slots.some((x) => Date.parse(x) < now + HOUR || Date.parse(x) > now + 45 * 24 * HOUR)) throw fail(400, 'Chaque créneau doit être dans plus d’une heure et dans les 45 jours.');
        const next = await mutate((cur) => ({ next: Object.assign({}, cur, { status: 'proposee', slots, chosen: null, proposedAt: nowIso() }) }));
        await notify(m.uid, id, studentTxt + 'des créneaux sont proposés pour votre séance de 20 à 30 minutes. Ouvrez « Mes missions » pour en choisir un.');
        return reply(200, sview(next, true));
      }
      if (action === 'seanceChoose') {
        needRole('owner');
        const idx = parseInt(body.index, 10);
        const next = await mutate((cur) => {
          if (cur.status !== 'proposee') throw fail(409, 'Aucun créneau à choisir pour le moment.');
          const chosen = (cur.slots || [])[idx];
          if (!chosen) throw fail(400, 'Créneau invalide.');
          if (Date.parse(chosen) < Date.now() + HOUR) throw fail(409, 'Ce créneau est trop proche ou dépassé : demandez de nouveaux créneaux dans le fil.');
          return { next: Object.assign({}, cur, { status: 'confirmee', chosen, confirmedAt: nowIso() }) };
        });
        if (m.analystUid) await notify(m.analystUid, id, 'Séance confirmée par l’étudiant : ajoutez le lien de la séance.');
        return reply(200, sview(next, true));
      }
      if (action === 'seanceLink') {
        needRole('analyst');
        let u; try { u = new URL(String(body.url || '').trim()); } catch (_e) { throw fail(400, 'Lien invalide.'); }
        const hosts = String(process.env.SEANCE_LINK_HOSTS || 'meet.google.com,meet.jit.si,8x8.vc,zoom.us,teams.microsoft.com,teams.live.com').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        const hn = u.hostname.toLowerCase();
        if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 300 || !hosts.some((h) => hn === h || hn.endsWith('.' + h))) {
          throw fail(400, 'Lien non autorisé : utilisez un lien Google Meet, Jitsi, Zoom ou Teams (https).');
        }
        const url = u.href;
        const next = await mutate((cur) => {
          if (cur.status !== 'confirmee') throw fail(409, 'Le lien se dépose une fois le créneau confirmé par l’étudiant.');
          return { next: Object.assign({}, cur, { link: url, linkAt: nowIso() }) };
        });
        await notify(m.uid, id, studentTxt + 'le lien de votre séance est disponible dans « Mes missions ».');
        return reply(200, sview(next, true));
      }
      if (action === 'seanceReport') {
        needRole('owner');
        const next = await mutate((cur) => {
          if (!['proposee', 'confirmee'].includes(cur.status)) throw fail(409, 'Aucune séance à reporter.');
          if ((cur.reports || 0) >= 1) throw fail(409, 'Le report a déjà été utilisé : la séance ne peut plus être reportée.');
          if (cur.status === 'confirmee' && cur.chosen && Date.parse(cur.chosen) - Date.now() < 2 * HOUR) throw fail(409, 'Trop tard pour reporter : prévenez l’analyste dans le fil.');
          return { next: { status: 'a_replanifier', reports: (cur.reports || 0) + 1, slots: [], chosen: null, link: '', reportedAt: nowIso() } };
        });
        if (m.analystUid) await notify(m.analystUid, id, 'L’étudiant demande le report (unique) de la séance : proposez de nouveaux créneaux.');
        return reply(200, sview(next, true));
      }
      if (action === 'seanceAbsent') {
        needRole('analyst');
        const next = await mutate((cur) => {
          if (cur.status !== 'confirmee' || !cur.chosen) throw fail(409, 'Aucune séance confirmée.');
          if (Date.now() < Date.parse(cur.chosen) + 10 * 60 * 1000) throw fail(409, 'L’absence ne peut être constatée que 10 minutes après l’heure prévue.');
          const reports = (cur.reports || 0) + 1;
          return { next: reports > 1
            ? Object.assign({}, cur, { status: 'perdue', reports, absentAt: nowIso(), link: '' })
            : { status: 'a_replanifier', reports, slots: [], chosen: null, link: '', absentAt: nowIso() } };
        });
        await notify(m.uid, id, studentTxt + (next.status === 'perdue'
          ? 'vous étiez absent(e) à la séance, qui est désormais considérée comme utilisée.'
          : 'vous étiez absent(e) à la séance : elle est reportée une seule fois, de nouveaux créneaux vont être proposés.'));
        return reply(200, sview(next, true));
      }
      if (action === 'seanceDone') {
        needRole('analyst');
        const summary = clip(body.summary, 2000);
        if (summary.length < 30) throw fail(400, 'Résumé trop court : indiquez les points clés et les corrections demandées (30 caractères minimum).');
        if (M.looksLikeContactOrMoney(summary)) {
          await alertCharte(id, uid, 'analyst', summary, 'séance');
          throw fail(400, 'Rappel de la charte : pas de numéro, d’e-mail, de messagerie externe ni d’argent dans le résumé.', 'charte');
        }
        const next = await mutate((cur, t) => {
          if (cur.status !== 'confirmee' || !cur.chosen) throw fail(409, 'Aucune séance confirmée.');
          if (Date.now() < Date.parse(cur.chosen) - 15 * 60 * 1000) throw fail(409, 'La séance n’a pas encore eu lieu.');
          t.set(ref.collection('messages').doc(), { from: 'analyst', uid, text: 'Résumé de la séance : ' + summary, at: nowIso() });
          return { next: Object.assign({}, cur, { status: 'realisee', doneAt: nowIso(), summaryAt: nowIso() }), extra: { lastMessageAt: nowIso(), lastMessageFrom: role } };
        });
        await notify(m.uid, id, studentTxt + 'la séance est terminée ; le résumé est dans le fil de discussion.');
        return reply(200, sview(next, true));
      }
    }

    // ═════════════════ ANALYSTE / ADMIN ═════════════════
    const analyst = ['queue', 'claim', 'setStatus', 'signDeliverable', 'addDeliverable', 'downloadInput', 'publishFromMission'].includes(action);
    if (analyst) {
      if (!(await isAnalyst(decoded))) throw fail(403, 'Accès réservé à l’équipe Noria.');

      if (action === 'queue') {
        const scope = ['actifs', 'termines', 'tous'].includes(body.scope) ? body.scope : 'actifs';
        const statuses = scope === 'actifs' ? ACTIVE_STATUSES : scope === 'termines' ? DONE_STATUSES : ACTIVE_STATUSES.concat(DONE_STATUSES);
        const s = await db.collection(COLL).where('status', 'in', statuses).limit(200).get();
        const admin_ = sec.isAdmin(decoded);
        const allowedPacks = await analystPacks(decoded);
        const items = s.docs.map((d) => ({ id: d.id, ...d.data() }))
          .filter((m) => !allowedPacks || allowedPacks.includes(m.pack))
          .filter((m) => admin_ || (DONE_STATUSES.includes(m.status) ? m.analystUid === uid : (!m.analystUid || m.analystUid === uid)))
          .sort((a, b) => String(a.submittedAt || a.createdAt).localeCompare(String(b.submittedAt || b.createdAt)))
          .map((m) => ({
            id: m.id, pack: m.pack, packLabel: (M.PACKS[m.pack] || {}).label, status: m.status, statusLabel: M.STATUTS[m.status],
            mine: m.analystUid === uid, taken: !!m.analystUid, theme: m.form && m.form.theme, objectifs: m.form && m.form.objectifs,
            hypotheses: m.form && m.form.hypotheses, variables: (m.form && m.form.variables) || [], hasFile: !!(m.form && m.form.fichier),
            fileName: m.form && m.form.fichier && m.form.fichier.name, options: (m.form && m.form.options) || null, supplementFCFA: (m.form && m.form.supplementFCFA) || 0,
            collect: m.collect || null, relanceRequestedAt: m.relanceRequestedAt || null,
            deliverables: (m.deliverables || []).map((x, i) => ({ index: i, name: x.name })),
            submittedAt: m.submittedAt || null, revisionsUsed: m.revisionsUsed || 0,
            student: studentAlias(m.uid), finished: DONE_STATUSES.includes(m.status),
            lastMessageAt: m.lastMessageAt || null, lastMessageFrom: m.lastMessageFrom || null,
            awaitingReply: m.lastMessageFrom === 'owner', threadOpen: m.status !== 'cloturee',
          }));
        return reply(200, { ok: true, items });
      }

      const { ref, id, m } = await loadMission(body.id);

      if (action === 'claim') {
        const allowedPacks = await analystPacks(decoded);
        if (allowedPacks && !allowedPacks.includes(m.pack)) throw fail(403, 'Ce pack ne fait pas partie de vos missions.');
        await db.runTransaction(async (t) => {
          const s = await t.get(ref); const x = s.data();
          if (x.analystUid && x.analystUid !== uid) throw fail(409, 'Mission déjà prise en charge.');
          if (!['formulaire_recu', 'assignee'].includes(x.status)) throw fail(409, 'Cette mission n’est plus à prendre.');
          t.update(ref, { analystUid: uid, status: 'assignee', assignedAt: nowIso(), updatedAt: nowIso() });
        });
        await notify(m.uid, id, 'Votre mission « ' + clip(m.form && m.form.theme, 60) + ' » est prise en charge.');
        return reply(200, { ok: true });
      }

      const mine = m.analystUid === uid || sec.isAdmin(decoded);
      if (!mine) throw fail(403, 'Cette mission n’est pas la vôtre.');

      if (action === 'downloadInput') {
        if (!m.form || !m.form.fichier) throw fail(404, 'Aucun fichier joint.');
        return reply(200, { ok: true, url: privateUrl(m.form.fichier), name: m.form.fichier.name });
      }

      if (action === 'publishFromMission') {
        // Crée et publie le questionnaire à partir de la demande validée par l'étudiant (variables + sections).
        if (!M.PACKS[m.pack].collecte) throw fail(409, 'Ce pack n’a pas de collecte.');
        if (!['assignee', 'en_cours', 'revision'].includes(m.status)) throw fail(409, 'Prenez d’abord la mission en charge.');
        if (m.collect && m.collect.qid) throw fail(409, 'Un questionnaire est déjà lié à cette mission.');
        const vars = (m.form && m.form.variables) || [];
        if (!vars.length) throw fail(409, 'Aucune variable dans la demande.');
        let converted = 0;
        const list = vars.map((v) => {
          const o = { name: v.name, type: v.type || 'text', options: v.options || [], required: true, section: v.section || '' };
          if (['list', 'radio', 'checkbox'].includes(o.type) && o.options.length < 2) { o.type = 'text'; o.options = []; converted++; }
          return o;
        });
        const cleaned = qc.cleanVariables(list);
        const qid = db.collection('questionnaires').doc().id;
        const createdAt = nowIso();
        const title = clip((m.form && m.form.theme) || 'Questionnaire', 200);
        await db.collection('questionnaires').doc(qid).set({
          qid, title, variables: cleaned.json, description: '', closedMessage: '', created_at: createdAt,
          owner_uid: m.uid, settings: { maxAttempts: 0, timeLimitSeconds: 0, isVisible: true, closesAt: '', maxResponses: 0 },
        });
        await db.collection('questionnaire_admin').doc(qid).set({ admin_token: require('crypto').randomBytes(15).toString('hex'), owner_uid: m.uid, created_at: createdAt, mission_id: id });
        const link = '/repondre.html?q=' + qid; // relatif : le client le complète avec le domaine public (Cloudflare ou Netlify)
        await ref.update({ collect: { qid, link }, status: 'collecte', updatedAt: nowIso() });
        await notify(m.uid, id, 'Votre questionnaire est publié : la collecte commence. Ouvrez « Mes missions » pour le lien et le QR code.');
        return reply(200, { ok: true, qid, link, nVariables: cleaned.list.length, sections: [...new Set(cleaned.list.map((v) => v.section).filter(Boolean))].length, convertedToText: converted });
      }

      if (action === 'signDeliverable') {
        return reply(200, { ok: true, ...signedUpload('missionsOut/' + id, 'out_' + Date.now(), body.name) });
      }

      if (action === 'addDeliverable') {
        const publicId = String(body.publicId || '');
        if (!fileInFolder(publicId, 'missionsOut/' + id)) throw fail(400, 'Fichier invalide.');
        const name = clip(body.name, 160);
        if (!name) throw fail(400, 'Nom du fichier requis.');
        const d = { name, publicId, resourceType: String(body.resourceType || 'raw') === 'image' ? 'image' : 'raw', format: clip(body.format, 10).toLowerCase(), bytes: Number(body.bytes) || 0, at: nowIso() };
        await ref.update({ deliverables: admin.firestore.FieldValue.arrayUnion(d), updatedAt: nowIso() });
        return reply(200, { ok: true });
      }

      if (action === 'setStatus') {
        const st = String(body.status || '');
        const upd = { status: st, updatedAt: nowIso() };
        if (!['en_cours', 'collecte', 'livree'].includes(st)) throw fail(400, 'Statut invalide.');
        if (['attente_paiement', 'payee', 'formulaire_recu', 'cloturee'].includes(m.status)) throw fail(409, 'Prenez d’abord la mission en charge.');
        if (st === 'collecte') {
          if (!M.PACKS[m.pack].collecte) throw fail(409, 'Ce pack n’a pas de collecte.');
          const qid = sec.safeId(body.qid, 100);
          if (!qid) throw fail(400, 'Identifiant du questionnaire requis.');
          const q = await db.collection('questionnaires').doc(qid).get();
          if (!q.exists) throw fail(404, 'Questionnaire introuvable.');
          upd.collect = { qid, link: '/repondre.html?q=' + qid };
        }
        if (st === 'livree') {
          if (!(m.deliverables || []).length) throw fail(409, 'Ajoutez au moins un fichier livrable avant de livrer.');
          upd.deliveredAt = nowIso();
        }
        await ref.update(upd);
        const label = M.STATUTS[st];
        await notify(m.uid, id, 'Mission « ' + clip(m.form && m.form.theme, 60) + ' » : ' + label + '.');
        return reply(200, { ok: true, status: st });
      }
    }

    // ═════════════════ ADMIN ═════════════════
    if (['setAnalyst', 'listAnalysts', 'listAll', 'close', 'getConfig', 'setConfig', 'listPaymentPending', 'validatePayment'].includes(action)) {
      if (!sec.isAdmin(decoded)) throw fail(403, 'Accès administrateur requis.');
      if (action === 'setAnalyst') {
        let a = sec.safeId(body.uid, 128);
        if (!a && body.email) {
          const em = String(body.email).trim().toLowerCase().slice(0, 200);
          try { a = (await admin.auth().getUserByEmail(em)).uid; }
          catch (x) { throw fail(404, 'Aucun compte Noria avec cet e-mail : la personne doit d’abord créer son compte.'); }
        }
        if (!a) throw fail(400, 'Identifiant ou e-mail requis.');
        const upd = { active: body.active !== false, updatedAt: nowIso(), updatedBy: uid };
        if (Array.isArray(body.packs)) upd.packs = body.packs.map(String).filter((k) => M.PACKS[k]);
        await db.collection('analystes').doc(a).set(upd, { merge: true });
        return reply(200, { ok: true, uid: a, active: upd.active });
      }
      if (action === 'getConfig') {
        const st = await MC.state(db);
        return reply(200, { ok: true, config: Object.assign({}, st.cfg, { active: st.active }) });
      }
      if (action === 'setConfig') {
        const cfg = await MC.saveConfig(db, body.config, uid);
        const active = await MC.activeCount(db);
        return reply(200, { ok: true, config: Object.assign({}, cfg, { active }) });
      }
      if (action === 'listAnalysts') {
        const s = await db.collection('analystes').limit(100).get();
        const emails = await emailsOf(s.docs.map((d) => d.id));
        return reply(200, { ok: true, items: s.docs.map((d) => ({ uid: d.id, email: emails[d.id] || '', ...d.data() })) });
      }
      if (action === 'listAll') {
        const s = await db.collection(COLL).orderBy('createdAt', 'desc').limit(100).get();
        const emails = await emailsOf(s.docs.map((d) => d.data().uid));
        return reply(200, { ok: true, items: s.docs.map((d) => {
          const m = d.data();
          return {
            id: d.id, pack: m.pack, packLabel: (M.PACKS[m.pack] || {}).label || m.pack, status: m.status, prix: m.prix || 0,
            theme: (m.form && m.form.theme) || '', email: emails[m.uid] || m.uid || '', createdAt: m.createdAt || '',
            analystUid: m.analystUid || null, options: (m.form && m.form.options) || null,
          };
        }) });
      }
      if (action === 'listPaymentPending') {
        const s = await db.collection(COLL).limit(1000).get();
        const docs = s.docs.filter((d) => paiementAValider(d.data()))
          .sort((x, y) => String(y.data().createdAt || '').localeCompare(String(x.data().createdAt || '')));
        const emails = await emailsOf(docs.map((d) => d.data().uid));
        return reply(200, { ok: true, items: docs.map((d) => {
          const m = d.data();
          return {
            id: d.id, packLabel: (M.PACKS[m.pack] || {}).label || m.pack, prix: m.prix || 0, email: emails[m.uid] || m.uid || '',
            createdAt: m.createdAt || '', status: String(m.status || ''), malSaisi: m.status !== 'attente_paiement',
          };
        }) });
      }
      if (action === 'validatePayment') {
        const id = sec.safeId(body.id, 100);
        if (!id) throw fail(400, 'Mission invalide.');
        const ref = db.collection(COLL).doc(id);
        const m = await db.runTransaction(async (t) => {
          const snap = await t.get(ref);
          if (!snap.exists) throw fail(404, 'Mission introuvable.');
          const cur = snap.data();
          if (!paiementAValider(cur)) throw fail(409, 'Cette mission est déjà payée ou a déjà avancé.');
          const iso = nowIso();
          t.update(ref, {
            status: 'payee', paidAt: cur.paidAt || iso, updatedAt: iso,
            manualPayment: { by: uid, email: decoded.email || '', at: iso, previousStatus: String(cur.status || '') },
          });
          return cur;
        });
        if (m.uid) await notify(m.uid, id, 'Paiement reçu : ouvrez « Mes missions » pour envoyer votre demande.');
        return reply(200, { ok: true, status: 'payee' });
      }
      if (action === 'close') {
        const { ref, id, m } = await loadMission(body.id);
        await ref.update({ status: 'cloturee', closedAt: nowIso(), updatedAt: nowIso(), purgeFilesAfter: new Date(Date.now() + 7 * 86400000).toISOString() });
        await notify(m.uid, id, 'Votre mission est clôturée. Vos fichiers restent disponibles 7 jours.');
        return reply(200, { ok: true });
      }
    }

    throw fail(400, 'Action inconnue.');
  } catch (e) {
    const pe = sec.publicError(e, 'Erreur serveur. Réessayez dans un instant.');
    if (pe.status >= 500) console.error('[missions]', e);
    return reply(pe.status, { ok: false, error: pe.message, code: (e && e.code) || null });
  }
};
