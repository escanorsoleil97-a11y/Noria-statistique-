// ══════════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — adminAction.js
// Actions d'administration sécurisées (côté serveur uniquement)
// Accès : sec.isAdmin(jeton) — claim `admin` OU UID listé (ADMIN_UIDS / anciens comptes).
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const crypto = require('crypto');
const _sec = require('./_security');
const sec = _sec;
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();

// ── Grille de prix : source unique _pricing.js (mêmes prix que la page Abonnement) ──
const _pricing = require('./_pricing');
const _payments = require('./_payments');
const UPGRADE_PLAN_CONFIG = _pricing.PLAN_CONFIG;
const PAY_REF_RE = /^[A-Z0-9]{2,10}-\d{8}-[a-f0-9]{20}$/;

// UIDs admins « de confiance » (protégés contre suspension / suppression). L'accès lui-même
// est décidé par sec.isAdmin(decoded) (claim `admin` ou UID listé).
const ADMIN_UIDS = require('./_security').adminUids();

// ── Plans valides ────────────────────────────────────────────────────────────
const VALID_PLANS = ['gratuit', 'standard', 'avance', 'professionnel', 'premium', 'institution', 'ecole', 'hopital_district', 'centre_sante', 'pharmacie'];

// ── Stock de chimis par défaut : dérivé de _pricing (forfaits payants) ───────
// (gratuit : 10 chimis, jamais appliqués par setPlan ; institution : nbComptes × 2 000.)
const PLAN_CREDITS = Object.assign({ gratuit: 10 },
  Object.fromEntries(Object.entries(_pricing.PLAN_CONFIG).map(([k, v]) => [k, v.credits])),
  _pricing.ESTABLISHMENT_STOCK,
  { institution: _pricing.INSTITUTION.creditsParCompte });
const httpError = _payments.httpError;
const auditAdd = (rec) => db.collection('adminAudit').add(Object.assign({ at: new Date().toISOString() }, rec)).catch((e) => console.error('adminAudit:', e && e.message));


// ══ Suppression DÉFINITIVE : helpers (idempotents, relançables en cas d'échec) ══

// ── Programme ambassadeur : réglages modifiables depuis l'admin (document config/ambassadorProgram) ──
const AMB_PLAN_KEYS = ['standard', 'avance', 'professionnel', 'premium'];
const AMB_PROGRAM_DEFAULTS = { rateFirstMonth: 0.20, firstMonthDays: 30, rateBase: 0.15 };
function ambNum(v, min, max, fallback) { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : fallback; }
function ambProgramFrom(d) {
  d = d || {};
  const ch = d.activationChimis || {};
  const act = {};
  AMB_PLAN_KEYS.forEach((k) => { act[k] = Math.round(ambNum(ch[k], 0, 5000, 0)); });
  return {
    rateFirstMonth: ambNum(d.rateFirstMonth, 0, 0.5, AMB_PROGRAM_DEFAULTS.rateFirstMonth),
    firstMonthDays: Math.round(ambNum(d.firstMonthDays, 0, 365, AMB_PROGRAM_DEFAULTS.firstMonthDays)),
    rateBase: ambNum(d.rateBase, 0, 0.5, AMB_PROGRAM_DEFAULTS.rateBase),
    rateGroup: ambNum(d.rateGroup, 0, 0.5, ambNum(d.rateBase, 0, 0.5, AMB_PROGRAM_DEFAULTS.rateBase)),
    activationChimis: act,
  };
}
async function getAmbProgram() {
  try {
    const s = await db.collection('config').doc('ambassadorProgram').get();
    return ambProgramFrom(s.exists ? s.data() : {});
  } catch (_e) { return ambProgramFrom({}); }
}

const QID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// Supprime tous les documents d'une collection dont `field == value`, par lots.
async function deleteWhere(colName, field, value) {
  let total = 0;
  for (let guard = 0; guard < 2000; guard++) {
    const snap = await db.collection(colName).where(field, '==', value).limit(400).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    total += snap.size;
    if (snap.size < 400) break;
  }
  return total;
}

// Supprime un questionnaire et TOUT ce qui s'y rattache (réponses, tentatives,
// compteurs anti-abus, token admin). Aucune copie ne subsiste.
async function purgeQuestionnaire(qid) {
  // Fermer d'abord : plus aucune nouvelle réponse pendant la suppression
  try { await db.collection('questionnaires').doc(qid).update({ 'settings.isVisible': false }); } catch (_e) {}
  const out = { responses: 0, attempts: 0 };
  out.responses += await deleteWhere('responses', 'questionnaire_id', qid);
  out.attempts  += await deleteWhere('attempts', 'qid', qid);
  // Compteurs de tentatives : ids de la forme `${qid}_${ipHash}`
  for (let guard = 0; guard < 500; guard++) {
    const snap = await db.collection('questionnaire_attempt_counters')
      .where(admin.firestore.FieldPath.documentId(), '>=', qid + '_')
      .where(admin.firestore.FieldPath.documentId(), '<', qid + '_\uf8ff').limit(400).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    if (snap.size < 400) break;
  }
  await db.collection('questionnaires').doc(qid).delete();
  await db.collection('questionnaire_admin').doc(qid).delete();
  // Balayage final (une réponse en cours d'envoi pendant la suppression)
  out.responses += await deleteWhere('responses', 'questionnaire_id', qid);
  return out;
}

// Supprime toutes les données personnelles d'un utilisateur (hors pièces
// comptables : transactions de paiement et commissions ambassadeur, conservées
// pour la comptabilité).
async function purgeUserData(uid) {
  const out = { questionnaires: 0, responses: 0 };
  // 1) Ses questionnaires (+ réponses, tentatives, tokens)
  for (let guard = 0; guard < 500; guard++) {
    const qs = await db.collection('questionnaires').where('owner_uid', '==', uid).limit(50).get();
    if (qs.empty) break;
    for (const q of qs.docs) {
      const r = await purgeQuestionnaire(q.id);
      out.questionnaires++; out.responses += r.responses;
    }
  }
  const tokens = await db.collection('questionnaire_admin').where('owner_uid', '==', uid).limit(500).get();
  for (const t of tokens.docs) { const r = await purgeQuestionnaire(t.id); out.questionnaires++; out.responses += r.responses; }
  out.responses += await deleteWhere('responses', 'owner_uid', uid);
  await deleteWhere('attempts', 'ownerUid', uid);

  // 2) Fichiers Cloudinary des demandes d'aide (best-effort) puis les demandes
  try {
    if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
      const cloudinary = require('cloudinary').v2;
      cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
      const help = await db.collection('studentHelpRequests').where('uid', '==', uid).limit(200).get();
      for (const h of help.docs) {
        const d = h.data();
        // S7 : fichiers stockés en type « authenticated » ; on ne supprime que sous le dossier de CET utilisateur.
        if (d.publicId && String(d.publicId).startsWith('studentHelp/' + uid + '/')) {
          try { await cloudinary.uploader.destroy(String(d.publicId), { resource_type: ['image', 'video', 'raw'].includes(d.resourceType) ? d.resourceType : 'raw', type: 'authenticated', invalidate: true }); } catch (_e) {}
        }
      }
      for (const rt of ['image', 'video', 'raw']) {
        try { await cloudinary.api.delete_resources_by_prefix('studentHelp/' + uid + '/', { resource_type: rt, type: 'authenticated', invalidate: true }); } catch (_e) {}
      }
    }
  } catch (_e) {}

  // 3) Collections rattachées à l'utilisateur par un champ uid
  for (const col of ['savedDatabases', 'history', 'etudiantResultats', 'doc_analysis_logs', 'mediaTransactions',
                     'aiCharges', 'studentHelpRequests', 'studentHelpQuota', 'rewardRequests', 'chimiGrants', 'alerts']) {
    await deleteWhere(col, 'uid', uid);
  }
  await deleteWhere('rewardRequests', 'userId', uid);

  // 4) Espaces Gestion commerciale / Pharmacie / comptes institution (récursif, sous-collections incluses)
  await db.recursiveDelete(db.collection('commercial').doc(uid));
  await db.recursiveDelete(db.collection('pharmacy').doc(uid));
  for (const [col] of [['institution_members'], ['institution_requests'], ['sessions']]) {
    try { await db.collection(col).doc(uid).delete(); } catch (_e) {}
  }
  return out;
}

// Code ambassadeur UNIQUE : tirages successifs jusqu'à ne plus trouver de doublon (codes 2 puis 3 chiffres).
async function uniqueAmbassadorCode(base) {
  for (let i = 0; i < 12; i++) {
    const cand = 'AMB-' + base + (i < 6 ? Math.floor(10 + Math.random() * 90) : Math.floor(100 + Math.random() * 9900));
    const dup = await db.collection('ambassadors').where('code', '==', cand).limit(1).get();
    if (dup.empty) return cand;
  }
  return '';
}

// ── Activation admin d'un forfait : MÊME logique que le paiement en ligne (_payments.activationUpdates) ──
// Garanties : planExpiry toujours renseigné ; jamais de baisse du solde de chimis ; pas de rétrogradation
// silencieuse (allowDowngrade explicite) ; institution = nbComptes × 2 000 (5 à 5 000 comptes).
async function adminActivate(targetUid, plan, o, extraUpdate) {
  const userRef = db.collection('users').doc(targetUid);
  return db.runTransaction(async (t) => {
    const us = await t.get(userRef);
    if (!us.exists) throw httpError(404, 'user_unknown', 'Utilisateur introuvable');
    const u = us.data() || {};
    const now = Date.now();
    const before = { plan: _pricing.effectivePlan(u, now), credits: Number(u.credits) || 0, planExpiry: u.planExpiry || null };
    const r = _payments.activationUpdates(u, plan, Object.assign({ now }, o));
    if (r.kept && !o.keepAllowed) {
      throw httpError(409, 'would_downgrade', 'Ce compte a un forfait « ' + before.plan + ' » encore actif (supérieur ou établissement) : l\'opération le rétrograderait. Relancez avec allowDowngrade=true pour confirmer explicitement.');
    }
    const upd = Object.assign({}, r.out, { updatedAt: new Date(now).toISOString(), updatedBy: o.updatedBy || 'admin' }, extraUpdate || {});
    t.update(userRef, upd);
    return { before, out: r.out, grant: r.grant, user: u, downgrade: r.downgrade };
  });
}

exports.handler = async (event) => {
  let headers;
  try {
    headers = sec.securityHeaders(sec.assertOrigin(event));
  } catch (_e) {
    return { statusCode: 403, headers: sec.securityHeaders(''), body: JSON.stringify({ error: 'Origine non autorisée. Ajoutez votre domaine dans SITE_ORIGIN (Netlify env).' }) };
  }
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  if (event.httpMethod !== 'POST')    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Méthode non autorisée' }) };

  try {
    // ── 1. Vérifier le jeton Firebase (sessions révoquées refusées) ──────────
    let decoded;
    try { decoded = await sec.verifyAuth(event); }
    catch (e) { return { statusCode: e.status || 401, headers, body: JSON.stringify({ error: 'Session invalide ou révoquée' }) }; }
    const callerUid = decoded.uid;

    // ── 2. Vérifier que c'est un admin (source unique : sec.isAdmin) ─────────
    if (!sec.isAdmin(decoded)) {
      return { statusCode: 403, headers, body: JSON.stringify({ error: 'Accès refusé' }) };
    }

    // Anti-abus : plafond d'actions admin par minute (échec ouvert si Firestore indisponible)
    if (!(await _sec.rateLimitDurable('adm:' + callerUid, { limit: 120, windowMs: 60000 }))) {
      return { statusCode: 429, headers, body: JSON.stringify({ error: 'Trop de requêtes, réessayez dans une minute.' }) };
    }

    // ── 3. Parser l'action (taille plafonnée, pollution de prototype rejetée) ─
    const { action, targetUid, payload } = _sec.body(event, 200000);
    if (!action || typeof action !== 'string') return { statusCode: 400, headers, body: JSON.stringify({ error: 'action requise' }) };
    if (targetUid != null && (typeof targetUid !== 'string' || !UID_RE.test(targetUid))) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid invalide' }) };
    }

    // ── 4. Exécuter l'action ─────────────────────────────────────────────────
    switch (action) {

      // Lister tous les utilisateurs (50 max par appel)
      case 'listUsers': {
        const snap = await db.collection('users').limit(200).get();
        const users = snap.docs.map(d => ({
          uid:        d.id,
          email:      d.data().email || '',
          plan:       d.data().plan || 'gratuit',
          credits:    d.data().credits ?? 0,
          createdAt:  d.data().createdAt || '',
          planExpiry: d.data().planExpiry || '',
          suspended:  d.data().suspended || false,
          kickCount:  d.data().kickCount || 0,
          role:       d.data().role || '',
          referralCount: d.data().referralCount || 0,
          profil: d.data().profil || '',
          accessProfile: d.data().accessProfile || '',
          accessCampaignId: d.data().accessCampaignId || '',
          institutionNom: d.data().institutionNom || '',
          institutionNbComptes: d.data().institutionNbComptes ?? '',
          institutionPrixTotal: d.data().institutionPrixTotal ?? '',
          institutionCreditsAn: d.data().institutionCreditsAn ?? '',
          spaces: d.data().spaces || {},
        }));
        // Tri : plus récents en premier
        users.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, users }) };
      }

      // Modifier les informations de profil affichées dans l’application.
      // L’e-mail d’authentification, l’UID et le rôle restent non modifiables ici.
      case 'updateUserInfo': {
        if (!targetUid || !payload || typeof payload !== 'object') {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et informations requises' }) };
        }
        if (ADMIN_UIDS.has(targetUid)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Les informations du compte admin sont protégées' }) };
        }
        const allowed = ['displayName', 'phone', 'matricule', 'accessProfile', 'accessCampaignId', 'planExpiry'];
        const updates = {};
        for (const key of allowed) {
          if (Object.prototype.hasOwnProperty.call(payload, key)) {
            const value = payload[key] == null ? '' : String(payload[key]).trim();
            if (value.length > 200) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Champ trop long : ' + key }) };
            updates[key] = value;
          }
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'planExpiry') && updates.planExpiry) {
          const d = new Date(updates.planExpiry);
          if (Number.isNaN(d.getTime())) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Date d’expiration invalide' }) };
          updates.planExpiry = d.toISOString();
        }
        if (!Object.keys(updates).length) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Aucune information modifiable fournie' }) };
        updates.updatedAt = new Date().toISOString();
        updates.updatedBy = 'admin';
        await db.collection('users').doc(targetUid).update(updates);
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Informations utilisateur mises à jour', updates }) };
      }

      // Changer le plan d'un utilisateur (logique d'activation unique, voir adminActivate).
      // payload : { plan, nbComptes? (institution), allowDowngrade? (true pour rétrograder explicitement), reason? }
      case 'setPlan': {
        if (!targetUid || !payload?.plan) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et plan requis' }) };
        }
        if (!VALID_PLANS.includes(payload.plan)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Plan invalide' }) };
        }
        const allowDowngrade = payload.allowDowngrade === true;
        let nbComptes;
        if (payload.plan === 'institution') {
          nbComptes = parseInt(payload.nbComptes, 10);
          if (!Number.isInteger(nbComptes)) {
            const cur = (await db.collection('users').doc(targetUid).get()).data() || {};
            nbComptes = parseInt(cur.institutionNbComptes, 10);
          }
          if (!_pricing.institutionPricePerAccount(nbComptes)) {
            return { statusCode: 400, headers, body: JSON.stringify({ error: 'Institution : nbComptes requis (' + _pricing.INSTITUTION.minComptes + ' à ' + _pricing.INSTITUTION.maxComptes + ').' }) };
          }
        }
        const r = await adminActivate(targetUid, payload.plan, {
          nbComptes, creditsMode: 'max', keepExpiryOnUpgrade: true, strictEstablishment: false,
          allowDowngrade, keepAllowed: false, updatedBy: 'admin',
        });
        await auditAdd({ action: 'setPlan', by: callerUid, target: targetUid, plan: payload.plan, nbComptes: nbComptes || null, allowDowngrade, reason: String(payload.reason || '').slice(0, 200), before: r.before, planExpiry: r.out.planExpiry || null });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: `Plan mis à jour : ${payload.plan}`, planExpiry: r.out.planExpiry || null, grant: r.grant }) };
      }

      // Activer / bloquer les modes complémentaires d'un compte
      case 'setSpaces': {
        const KEYS = ['business', 'sante', 'institution'];
        if (!targetUid || !payload || typeof payload.spaces !== 'object' || payload.spaces === null) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et spaces requis' }) };
        }
        const spaces = {};
        for (const k of KEYS) spaces[k] = payload.spaces[k] === true;
        await db.collection('users').doc(targetUid).update({
          spaces,
          updatedAt: new Date().toISOString(),
          updatedBy: 'admin',
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, spaces, msg: 'Modes mis à jour' }) };
      }

      // Ajouter des crédits
      case 'addCredits': {
        if (!targetUid || typeof payload?.amount !== 'number') {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et amount requis' }) };
        }
        if (!Number.isInteger(payload.amount) || payload.amount < 0 || payload.amount > 10000) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Montant invalide (0–10 000)' }) };
        }
        await db.collection('users').doc(targetUid).update({
          credits:   admin.firestore.FieldValue.increment(payload.amount),
          updatedAt: new Date().toISOString(),
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: `+${payload.amount} crédits ajoutés` }) };
      }

      // Suspendre / réactiver un compte
      case 'setSuspend': {
        if (!targetUid || typeof payload?.suspended !== 'boolean') {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et suspended requis' }) };
        }
        if (ADMIN_UIDS.has(targetUid)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Impossible de suspendre le compte admin' }) };
        }
        await db.collection('users').doc(targetUid).update({
          suspended:  payload.suspended,
          kickCount:  0,
          updatedAt:  new Date().toISOString(),
          updatedBy:  'admin',
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: payload.suspended ? 'Compte suspendu' : 'Compte réactivé' }) };
      }

      // Réinitialiser le compteur de kicks
      case 'resetKicks': {
        if (!targetUid) return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid requis' }) };
        await db.collection('users').doc(targetUid).update({ kickCount: 0, suspended: false, updatedAt: new Date().toISOString() });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Compteur réinitialisé' }) };
      }

      // Supprimer DÉFINITIVEMENT un utilisateur : toutes ses données, puis son compte de connexion
      case 'deleteUser': {
        if (!targetUid || typeof targetUid !== 'string' || targetUid.length > 128) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid requis' }) };
        }
        if (!payload || payload.confirm !== 'SUPPRIMER') {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Confirmation manquante (tapez SUPPRIMER)' }) };
        }
        if (targetUid === callerUid || ADMIN_UIDS.has(targetUid)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Impossible de supprimer un compte admin' }) };
        }
        const tRef = db.collection('users').doc(targetUid);
        const tSnap = await tRef.get();
        const tData = tSnap.exists ? tSnap.data() : {};
        const tRole = String((tData && tData.role) || '').trim().toLowerCase();
        if (['admin', 'superadmin', 'super_admin'].includes(tRole)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Impossible de supprimer un compte à rôle administrateur' }) };
        }
        // 1) Couper les sessions immédiatement (le jeton ne sera plus accepté : checkRevoked)
        try { await admin.auth().revokeRefreshTokens(targetUid); } catch (_e) {}
        // 2) Supprimer TOUTES les données de la personne (idempotent : en cas d'échec on peut relancer)
        let purged;
        try { purged = await purgeUserData(targetUid); }
        catch (e) {
          console.error('deleteUser purge:', e && e.message);
          return { statusCode: 500, headers, body: JSON.stringify({ error: 'Suppression des données incomplète, réessayez (le compte n\'a pas été supprimé).' }) };
        }
        // 3) Supprimer le compte de connexion (sinon la personne se reconnecterait)
        try {
          await admin.auth().deleteUser(targetUid);
        } catch (e) {
          if (!e || e.code !== 'auth/user-not-found') {
            return { statusCode: 500, headers, body: JSON.stringify({ error: 'Suppression du compte de connexion impossible : ' + (e && e.code || 'erreur') }) };
          }
        }
        // 4) Supprimer la fiche (en dernier : elle permet de relancer si une étape a échoué)
        await tRef.delete();
        // 5) Trace d'audit minimale (collection inaccessible aux clients : règle par défaut = refus)
        try {
          await db.collection('adminAudit').add({
            action: 'deleteUser', by: callerUid, target: targetUid,
            targetEmail: tData.email || null, purged, at: new Date().toISOString(),
          });
        } catch (_e) {}
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Compte et données supprimés définitivement' }) };
      }

      // ── Questionnaires : liste complète (tous propriétaires) ──────────────
      case 'listQuestionnaires': {
        const snap = await db.collection('questionnaires').limit(500).get();
        const owners = {};
        const items = await Promise.all(snap.docs.map(async (d) => {
          const q = d.data();
          let n = null;
          try {
            const rq = db.collection('responses').where('questionnaire_id', '==', d.id);
            if (typeof rq.count === 'function') { n = (await rq.count().get()).data().count; }
            else { n = (await rq.select().limit(5000).get()).size; }
          } catch (_e) { n = null; }
          if (q.owner_uid && !(q.owner_uid in owners)) {
            try { owners[q.owner_uid] = (await db.collection('users').doc(q.owner_uid).get()).data()?.email || ''; }
            catch (_e) { owners[q.owner_uid] = ''; }
          }
          let nVars = 0;
          try { const a = JSON.parse(q.variables || '[]'); nVars = Array.isArray(a) ? a.length : 0; } catch (_e) {}
          return {
            qid: d.id, title: String(q.title || 'Questionnaire').slice(0, 200),
            ownerUid: q.owner_uid || '', ownerEmail: owners[q.owner_uid] || '',
            createdAt: q.created_at || '', nVars, responses: n,
            visible: !(q.settings && q.settings.isVisible === false),
          };
        }));
        items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, items }) };
      }

      // ── Questionnaires : ouvrir / fermer les réponses ─────────────────────
      case 'setQuestionnaireVisible': {
        if (!payload || typeof payload.qid !== 'string' || !QID_RE.test(payload.qid) || typeof payload.visible !== 'boolean') {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'qid et visible requis' }) };
        }
        const qRef = db.collection('questionnaires').doc(payload.qid);
        if (!(await qRef.get()).exists) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Questionnaire introuvable' }) };
        await qRef.update({ 'settings.isVisible': payload.visible, updatedAt: new Date().toISOString() });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: payload.visible ? 'Réponses ouvertes' : 'Réponses fermées' }) };
      }

      // ── Questionnaires : suppression DÉFINITIVE (questionnaire + réponses + tentatives + token) ──
      case 'deleteQuestionnaire': {
        if (!payload || typeof payload.qid !== 'string' || !QID_RE.test(payload.qid)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'qid invalide' }) };
        }
        if (payload.confirm !== 'SUPPRIMER') {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Confirmation manquante (tapez SUPPRIMER)' }) };
        }
        const qSnap = await db.collection('questionnaires').doc(payload.qid).get();
        const qd = qSnap.exists ? qSnap.data() : {};
        const res = await purgeQuestionnaire(payload.qid);
        try {
          await db.collection('adminAudit').add({
            action: 'deleteQuestionnaire', by: callerUid, target: payload.qid,
            title: String(qd.title || '').slice(0, 200), ownerUid: qd.owner_uid || null,
            deletedResponses: res.responses, at: new Date().toISOString(),
          });
        } catch (_e) {}
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Questionnaire supprimé définitivement (' + res.responses + ' réponse(s) effacée(s))', deletedResponses: res.responses }) };
      }

      // Stats globales
      case 'getStats': {
        const snap = await db.collection('users').get();
        const stats = { total: 0, byPlan: {}, suspended: 0, creditsTotal: 0, newThisMonth: 0 };
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);
        snap.docs.forEach(d => {
          const data = d.data();
          stats.total++;
          const plan = data.plan || 'gratuit';
          stats.byPlan[plan] = (stats.byPlan[plan] || 0) + 1;
          if (data.suspended) stats.suspended++;
          stats.creditsTotal += data.credits ?? 0;
          if (data.createdAt && new Date(data.createdAt) >= monthStart) stats.newThisMonth++;
        });
        // Revenus estimés (prix en FCFA)
        // Revenus ESTIMÉS au prix catalogue (grille unique _pricing.js) ; les montants
        // réellement encaissés en ligne sont dans paymentIntents (action listPayments).
        stats.revenusEstimes = Object.entries(_pricing.PLAN_CONFIG).reduce((sum, [plan, cfg]) => {
          return sum + (stats.byPlan[plan] || 0) * cfg.prixFCFA;
        }, 0);
        stats.transactions = [];
        stats.paymentNote = 'Paiements en ligne : onglet « Paiements » (EasyTransact).';

        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, stats }) };
      }

      // ── Créer un membre Institution ──────────────────────────────────────
      // Reçoit : targetUid, payload.nbIndividus, payload.institutionName
      // Barème unique : _pricing.INSTITUTION (5 à 5 000 comptes, 2 000 chimis/compte, dégressif).
      // Activation = achat : les chimis s'AJOUTENT au solde, l'expiration suit les règles de planUpdates.
      case 'createInstitutionMember': {
        if (!targetUid || !payload?.nbIndividus) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et nbIndividus requis' }) };
        }
        const nb = parseInt(payload.nbIndividus, 10);
        const prixParCompte = _pricing.institutionPricePerAccount(nb);
        if (!prixParCompte) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Nombre de comptes invalide : ' + _pricing.INSTITUTION.minComptes + ' à ' + _pricing.INSTITUTION.maxComptes + ' individus.' }) };
        }
        const prixTotal = prixParCompte * nb;
        const creditsTotal = nb * _pricing.INSTITUTION.creditsParCompte;
        const instName = String(payload.institutionName || '').replace(/[<>]/g, '').trim().slice(0, 120);
        const r = await adminActivate(targetUid, 'institution', {
          nbComptes: nb, creditsMode: 'add', strictEstablishment: false, allowDowngrade: false, keepAllowed: false, updatedBy: 'admin',
        }, {
          institutionNom: instName,
          institutionPrixTotal: prixTotal,
          institutionPrixParCompte: prixParCompte,
        });

        // Journaliser dans la collection institutions
        await db.collection('institutions').doc(targetUid).set({
          uid:             targetUid,
          nom:             instName,
          nbComptes:       nb,
          creditsAlloues:  creditsTotal,
          prixTotal:       prixTotal,
          prixParCompte:   prixParCompte,
          activatedAt:     new Date().toISOString(),
          activatedBy:     callerUid,
          planExpiry:      r.out.planExpiry,
        }, { merge: true });
        await auditAdd({ action: 'createInstitutionMember', by: callerUid, target: targetUid, nbComptes: nb, creditsTotal, planExpiry: r.out.planExpiry });

        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({
            ok: true,
            msg: `Institution activée : ${nb} comptes, ${creditsTotal} crédits, ${prixTotal.toLocaleString('fr-FR')} FCFA`,
            details: { nb, creditsTotal, prixTotal, prixParCompte, planExpiry: r.out.planExpiry },
          }),
        };
      }

      // ── Lister les institutions ──────────────────────────────────────────
      case 'listInstitutions': {
        const snap = await db.collection('institutions').get();
        const institutions = [];
        for (const d of snap.docs) {
          const data = d.data();
          // Récupérer l'email depuis users
          let email = '';
          try {
            const uSnap = await db.collection('users').doc(d.id).get();
            email = uSnap.data()?.email || '';
          } catch(_) {}
          institutions.push({ uid: d.id, email, ...data });
        }
        institutions.sort((a, b) => (b.activatedAt > a.activatedAt ? 1 : -1));
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, institutions }) };
      }

      // ── Lister les alertes anti-partage (usage_burst / device_multi) ──────
      case 'listAlerts': {
        const snap = await db.collection('alerts').limit(200).get();
        const alerts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        alerts.sort((a, b) => (b.createdAt || '') > (a.createdAt || '') ? 1 : -1);
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, alerts }) };
      }

      // ── Marquer une alerte comme traitée (suppression du doc) ─────────────
      case 'resolveAlert': {
        if (!payload?.alertId) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'alertId requis' }) };
        }
        await db.collection('alerts').doc(payload.alertId).delete();
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Alerte traitée' }) };
      }

      // ── Générer un lien donnant N chimis expirants (usage unique par défaut) ─
      case 'generateChimiLink': {
        const nbChimis = parseInt(payload?.nbChimis, 10);
        const dureeChimisJours = parseInt(payload?.dureeChimisJours, 10);
        const dureeLienHeures = parseInt(payload?.dureeLienHeures, 10) || 48;
        const maxClaims = Math.min(100000, Math.max(1, parseInt(payload?.maxClaims, 10) || 1));
        const dailyMaxClaims = Math.min(maxClaims, Math.max(0, parseInt(payload?.dailyMaxClaims, 10) || 0));
        if (!nbChimis || nbChimis <= 0) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'nbChimis requis (> 0)' }) };
        }
        if (!dureeChimisJours || dureeChimisJours < 1 || dureeChimisJours > 7) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'dureeChimisJours requis (1 à 7)' }) };
        }
        const token = crypto.randomBytes(16).toString('hex');
        const expiresAt = new Date(Date.now() + dureeLienHeures * 60 * 60 * 1000).toISOString();
        await db.collection('chimiLinks').doc(token).set({
          nbChimis,
          dureeChimisJours,
          maxClaims,
          dailyMaxClaims,
          claims: [],
          claimsByDay: {},
          createdAt: new Date().toISOString(),
          expiresAt,
          createdBy: callerUid,
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, token, expiresAt, maxClaims, dailyMaxClaims }) };
      }

      // ── Générer un lien d'upgrade à usage unique (48h) pour un utilisateur ──
      case 'generateUpgradeLink': {
        if (!targetUid) return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid requis' }) };
        if (!(await db.collection('users').doc(targetUid).get()).exists) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Utilisateur introuvable' }) };
        const token = crypto.randomBytes(24).toString('hex');
        const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
        await db.collection('upgradeLinks').doc(token).set({
          uid: targetUid,
          createdAt: new Date().toISOString(),
          expiresAt,
          used: false,
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, token, expiresAt }) };
      }

      // ── Appliquer un upgrade de palier (après paiement confirmé manuellement) ─
      // Règle : expiration CONSERVÉE (1 an si le forfait n'était plus actif), solde de chimis =
      // max(solde actuel, stock du nouveau palier) — jamais de baisse —, prix plein différentiel.
      // Le palier cible doit être strictement supérieur au palier effectif.
      case 'applyUpgrade': {
        if (!targetUid || !payload?.targetPlan) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid et targetPlan requis' }) };
        }
        if (!UPGRADE_PLAN_CONFIG[payload.targetPlan]) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Palier cible invalide' }) };
        }
        const nouveauConfig = UPGRADE_PLAN_CONFIG[payload.targetPlan];
        const userRef = db.collection('users').doc(targetUid);
        const applied = await db.runTransaction(async (t) => {
          const us = await t.get(userRef);
          if (!us.exists) throw httpError(404, 'user_unknown', 'Utilisateur introuvable');
          const u = us.data() || {};
          const now = Date.now();
          const effective = _pricing.effectivePlan(u, now);
          if (_pricing.ESTABLISHMENT_PLANS.includes(effective) || _pricing.planRank(payload.targetPlan) <= _pricing.planRank(effective)) {
            throw httpError(409, 'not_an_upgrade', 'Le palier cible n\'est pas supérieur au forfait actuel (' + effective + ').');
          }
          const r = _payments.activationUpdates(u, payload.targetPlan, { now, creditsMode: 'max', keepExpiryOnUpgrade: true });
          t.update(userRef, Object.assign({}, r.out, { updatedAt: new Date(now).toISOString(), updatedBy: 'admin_upgrade' }));
          const ancienPrix = (UPGRADE_PLAN_CONFIG[effective] && UPGRADE_PLAN_CONFIG[effective].prixFCFA) || 0;
          return { email: u.email || '', ancienPlan: effective, montant: Math.max(0, nouveauConfig.prixFCFA - ancienPrix), out: r.out };
        });

        await db.collection('upgrades').add({
          uid: targetUid,
          email: applied.email,
          ancienPlan: applied.ancienPlan,
          nouveauPlan: payload.targetPlan,
          montant: applied.montant,
          appliedAt: new Date().toISOString(),
        });

        if (payload.token && /^[a-f0-9]{48}$/.test(String(payload.token))) {
          try { await db.collection('upgradeLinks').doc(payload.token).update({ used: true, usedAt: new Date().toISOString() }); } catch (_) {}
        }
        await auditAdd({ action: 'applyUpgrade', by: callerUid, target: targetUid, from: applied.ancienPlan, to: payload.targetPlan, montant: applied.montant });

        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: `Upgrade appliqué : ${applied.ancienPlan} → ${payload.targetPlan} (${applied.montant} FCFA, expiration ${applied.out.planExpiry ? 'au ' + applied.out.planExpiry.slice(0, 10) : 'conservée'})`, planExpiry: applied.out.planExpiry || null }) };
      }

      // ═══════════════ MODULE AMBASSADEURS ═══════════════

      // Donner / retirer le rôle admin (custom claim `admin`) à un compte existant, par e-mail.
      // Le claim `admin` est reconnu PAR LES RÈGLES FIRESTORE ET PAR LES FONCTIONS (sec.isAdmin) :
      // plus besoin d'ajouter l'UID dans ADMIN_UIDS. Au retrait, les sessions du compte sont révoquées.
      case 'setAdminClaim': {
        const email = String((payload && payload.email) || '').trim().toLowerCase();
        const makeAdmin = !!(payload && payload.admin);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'E-mail invalide.' }) };
        }
        let rec;
        try { rec = await admin.auth().getUserByEmail(email); }
        catch (_e) { return { statusCode: 404, headers, body: JSON.stringify({ error: 'Aucun compte avec cet e-mail.' }) }; }
        if (!makeAdmin && rec.uid === callerUid) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Vous ne pouvez pas retirer votre propre rôle admin.' }) };
        }
        await admin.auth().setCustomUserClaims(rec.uid, Object.assign({}, rec.customClaims || {}, { admin: makeAdmin }));
        if (!makeAdmin) { try { await admin.auth().revokeRefreshTokens(rec.uid); } catch (_e) {} }
        await auditAdd({ action: 'setAdminClaim', admin: makeAdmin, target: rec.uid, by: callerUid });
        const stillByEnv = !makeAdmin && sec.adminUids().has(rec.uid);
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, uid: rec.uid, admin: makeAdmin, note: makeAdmin
          ? 'Le compte doit se reconnecter pour que le rôle soit pris en compte (règles Firestore ET fonctions serveur).'
          : 'Rôle retiré (sessions révoquées).' + (stillByEnv ? ' Attention : cet UID est encore listé dans ADMIN_UIDS / anciens comptes : il reste admin tant qu\'il y figure.' : '') }) };
      }

      // Réglages du programme ambassadeur (taux de commission, chimis d'activation par pack)
      case 'ambassadorGetProgram': {
        const program = await getAmbProgram();
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, program }) };
      }
      case 'ambassadorSetProgram': {
        const p = payload || {};
        const pctFirst = Number(p.rateFirstMonthPct), pctBase = Number(p.rateBasePct), days = Number(p.firstMonthDays);
        if (![pctFirst, pctBase].every((x) => Number.isFinite(x) && x >= 0 && x <= 50) || !Number.isFinite(days) || days < 0 || days > 365) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Pourcentages entre 0 et 50, durée entre 0 et 365 jours.' }) };
        }
        const ch = p.activationChimis || {};
        const act = {};
        for (const k of AMB_PLAN_KEYS) {
          const n = Number(ch[k] == null ? 0 : ch[k]);
          if (!Number.isInteger(n) || n < 0 || n > 5000) {
            return { statusCode: 400, headers, body: JSON.stringify({ error: 'Chimis d\'activation (' + k + ') : entier entre 0 et 5000.' }) };
          }
          act[k] = n;
        }
        const doc = { rateFirstMonth: pctFirst / 100, rateBase: pctBase / 100, firstMonthDays: Math.round(days), activationChimis: act };
        // Taux des campagnes de groupe (optionnel ; sinon = taux de base).
        if (p.rateGroupPct !== undefined && p.rateGroupPct !== null && p.rateGroupPct !== '') {
          const pg = Number(p.rateGroupPct);
          if (!Number.isFinite(pg) || pg < 0 || pg > 50) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Taux de groupe entre 0 et 50 %.' }) };
          doc.rateGroup = pg / 100;
        }
        await db.collection('config').doc('ambassadorProgram').set(Object.assign({}, doc, { updated_at: new Date().toISOString(), updated_by: callerUid }), { merge: true });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, program: ambProgramFrom(doc) }) };
      }

      // Créer directement un ambassadeur actif (sans candidature) à partir de l'e-mail d'un compte existant
      case 'ambassadorCreate': {
        const email = String((payload && payload.email) || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'E-mail invalide.' }) };
        }
        let ambUid;
        try { ambUid = (await admin.auth().getUserByEmail(email)).uid; }
        catch (_e) { return { statusCode: 404, headers, body: JSON.stringify({ error: 'Aucun compte Noria avec cet e-mail : la personne doit d\'abord créer son compte.' }) }; }
        const ambRef = db.collection('ambassadors').doc(ambUid);
        const ambSnap = await ambRef.get();
        const existing = ambSnap.exists ? (ambSnap.data() || {}) : {};
        if (existing.status === 'suspended') {
          return { statusCode: 409, headers, body: JSON.stringify({ error: 'Cet ambassadeur est suspendu : réactivez-le depuis la liste.' }) };
        }
        if (existing.status === 'active' && existing.code) {
          return { statusCode: 200, headers, body: JSON.stringify({ ok: true, code: existing.code, already: true }) };
        }
        const uSnap = await db.collection('users').doc(ambUid).get();
        const u = uSnap.exists ? (uSnap.data() || {}) : {};
        const rawName = u.prenom || u.firstName || u.displayName || email.split('@')[0];
        const base = String(rawName).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase() || 'AMB';
        const code = await uniqueAmbassadorCode(base);
        if (!code) return { statusCode: 500, headers, body: JSON.stringify({ error: 'Impossible de générer un code unique, réessayez.' }) };
        const nowIso = new Date().toISOString();
        await ambRef.set({
          code, status: 'active', level: existing.level || 'eclaireur', activatedAt: nowIso,
          createdBy: 'admin', createdAt: existing.createdAt || nowIso, email,
        }, { merge: true });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, code, created: true }) };
      }

      // Lister les demandes/ambassadeurs (pending + actifs + suspendus)
      case 'ambassadorList': {
        const snap = await db.collection('ambassadors').orderBy('createdAt', 'desc').limit(300).get();
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, ambassadors: list }) };
      }

      // Valider une demande pending → génère un code UNIQUE, passe en active/eclaireur
      case 'ambassadorApprove': {
        if (!targetUid) return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid requis' }) };
        const ambRef = db.collection('ambassadors').doc(targetUid);
        const ambSnap = await ambRef.get();
        if (!ambSnap.exists) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Demande introuvable' }) };
        const ambData = ambSnap.data();
        if (ambData.status === 'active') {
          return { statusCode: 200, headers, body: JSON.stringify({ ok: true, code: ambData.code, msg: 'Déjà actif.' }) };
        }
        const userSnap = await db.collection('users').doc(targetUid).get();
        const userData = userSnap.data() || {};
        const rawPrenom = userData.prenom || userData.firstName || userData.displayName || (userData.email || 'AMB').split('@')[0];
        const prenom = String(rawPrenom).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z]/g, '').toUpperCase().substring(0, 6) || 'AMB';
        const code = await uniqueAmbassadorCode(prenom);
        if (!code) return { statusCode: 500, headers, body: JSON.stringify({ error: 'Impossible de générer un code unique, réessayez.' }) };
        await ambRef.set({
          code, status: 'active', level: 'eclaireur',
          activatedAt: new Date().toISOString(),
        }, { merge: true });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, code }) };
      }

      // Suspendre / réactiver un ambassadeur (motif obligatoire à la suspension)
      case 'ambassadorSuspend': {
        const newStatus = payload?.status === 'active' ? 'active' : 'suspended';
        if (newStatus === 'suspended' && !payload?.reason) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Motif de suspension requis' }) };
        }
        const update = { status: newStatus };
        if (newStatus === 'suspended') {
          update.suspended_at = new Date().toISOString();
          update.suspend_reason = payload.reason;
        }
        await db.collection('ambassadors').doc(targetUid).set(update, { merge: true });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
      }

      // Confirmer un paiement reçu manuellement (Mobile Money hors ligne) :
      // le geste manuel de l'admin déclenche l'event "paid" + crée la ligne de commission due.
      // targetUid = uid de l'ÉTUDIANT qui vient de payer.
      // IDEMPOTENT : la commission a un identifiant déterministe (clé = payload.paymentRef si fourni, sinon
      // étudiant + forfait + montant + jour) → un double clic ne crée jamais deux commissions ; le bonus
      // d'activation est accordé dans une transaction (une seule fois par compte).
      // Refusé si une commission existe déjà pour un paiement EN LIGNE du même forfait (sauf payload.force=true).
      case 'ambassadorConfirmPayment': {
        const { plan, amountPaid } = payload || {};
        const amt = Number(amountPaid);
        const planKey = String(plan || '').toLowerCase().trim();
        if (!targetUid) return { statusCode: 400, headers, body: JSON.stringify({ error: 'targetUid requis' }) };
        if (!planKey || !(_pricing.PLAN_CONFIG[planKey] || planKey === 'institution') || !Number.isInteger(amt) || amt <= 0 || amt > 100000000) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'plan valide et amountPaid (entier > 0) requis' }) };
        }
        const payRef = String(payload.paymentRef || '').trim();
        if (payRef && !/^[A-Za-z0-9_.-]{3,80}$/.test(payRef)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'paymentRef invalide' }) };
        }
        const studentSnap = await db.collection('users').doc(targetUid).get();
        if (!studentSnap.exists) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Étudiant introuvable' }) };

        if (payload.force !== true) {
          const online = await db.collection('ambassador_commissions').where('referred_user_id', '==', targetUid).limit(50).get();
          if (online.docs.some((d) => { const c = d.data(); return c.source === 'easytransact' && c.plan === planKey; })) {
            return { statusCode: 200, headers, body: JSON.stringify({ ok: true, commission: null, msg: 'Une commission existe déjà pour le paiement en ligne de ce forfait — pas de double commission.' }) };
          }
        }
        const key = payRef ? 'man_' + payRef : ['man', targetUid, planKey, amt, new Date().toISOString().slice(0, 10)].join('_');
        const r = await _payments.commissionCore(db, {
          uid: targetUid, plan: planKey, amount: amt, product: 'plan',
          commissionId: key, eventKey: key, ref: payRef || null, source: 'manuel',
        });
        const NO = {
          no_code: 'Aucun code ambassadeur associé — pas de commission.',
          unknown_code: 'Code ambassadeur introuvable.',
          self_referral: '⚠️ Auto-parrainage détecté — commission bloquée.',
          inactive_code: 'Code ambassadeur suspendu — pas de commission.',
          no_amount_or_plan: 'Montant ou forfait invalide.',
        };
        if (NO[r.result]) return { statusCode: 200, headers, body: JSON.stringify({ ok: true, commission: null, msg: NO[r.result] }) };
        await auditAdd({ action: 'ambassadorConfirmPayment', by: callerUid, target: targetUid, plan: planKey, amount: amt, commissionId: r.id, already: !!r.already });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, already: !!r.already, commission: { id: r.id, amount: r.amount, ambassadorUid: r.ambassadorUid, rate: r.rate }, activationChimis: r.activationChimis || 0 }) };
      }

      // Marquer une commission comme payée (Mobile Money) après versement.
      // Applique automatiquement le solde de clawback éventuel (remboursements
      // survenus après un versement précédent) en le déduisant du montant net versé.
      case 'ambassadorMarkCommissionPaid': {
        const { commissionId } = payload || {};
        if (!commissionId) return { statusCode: 400, headers, body: JSON.stringify({ error: 'commissionId requis' }) };
        const commRef = db.collection('ambassador_commissions').doc(commissionId);
        const result = await db.runTransaction(async (tx) => {
          const commSnap = await tx.get(commRef);
          if (!commSnap.exists) throw httpError(404, 'commission_unknown', 'Commission introuvable');
          const comm = commSnap.data();
          if (comm.status !== 'due') throw httpError(409, 'commission_state', `Commission déjà au statut "${comm.status}"`);
          const ambRef = db.collection('ambassadors').doc(comm.ambassador_id);
          const ambSnap = await tx.get(ambRef);
          const clawbackBalance = ambSnap.exists ? (ambSnap.data().clawback_balance || 0) : 0;
          const gross = comm.commission_amount;
          const offset = Math.min(clawbackBalance, gross);
          const netPaid = gross - offset;
          tx.update(commRef, {
            status: 'paid', paid_at: new Date().toISOString(),
            net_paid_amount: netPaid, clawback_offset: offset,
          });
          if (offset > 0) {
            tx.update(ambRef, { clawback_balance: admin.firestore.FieldValue.increment(-offset) });
          }
          return { gross, offset, netPaid, ambassadorId: comm.ambassador_id };
        });
        await db.collection('ambassador_notifications').add({
          ambassador_id: result.ambassadorId,
          message: result.offset > 0
            ? `💰 Versement de ${result.netPaid.toLocaleString('fr-FR')} FCFA effectué (${result.offset.toLocaleString('fr-FR')} FCFA déduits pour un clawback en cours).`
            : `💰 Versement de ${result.netPaid.toLocaleString('fr-FR')} FCFA effectué.`,
          read: false,
          created_at: new Date().toISOString(),
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, ...result }) };
      }

      // Clawback : remboursement d'un forfait constaté APRÈS que la commission
      // correspondante ait déjà été versée. On ne retire pas d'argent déjà
      // envoyé : on crédite un solde négatif sur l'ambassadeur, déduit
      // automatiquement de son ou ses prochains versements (voir ci-dessus).
      case 'ambassadorClawback': {
        const { commissionId, reason } = payload || {};
        if (!commissionId) return { statusCode: 400, headers, body: JSON.stringify({ error: 'commissionId requis' }) };
        const commRef = db.collection('ambassador_commissions').doc(commissionId);
        const result = await db.runTransaction(async (tx) => {
          const commSnap = await tx.get(commRef);
          if (!commSnap.exists) throw httpError(404, 'commission_unknown', 'Commission introuvable');
          const comm = commSnap.data();
          if (comm.status !== 'paid') throw httpError(409, 'commission_state', 'Seule une commission déjà versée ("paid") peut faire l’objet d’un clawback.');
          const ambRef = db.collection('ambassadors').doc(comm.ambassador_id);
          const clawbackAmount = comm.net_paid_amount ?? comm.commission_amount;
          tx.update(commRef, {
            status: 'clawback', clawback_at: new Date().toISOString(),
            clawback_reason: reason || '', clawback_amount: clawbackAmount,
          });
          tx.update(ambRef, { clawback_balance: admin.firestore.FieldValue.increment(clawbackAmount) });
          return { clawbackAmount, ambassadorUid: comm.ambassador_id };
        });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, ...result }) };
      }

      // Lister toutes les commissions (avec email/code ambassadeur joints),
      // optionnellement filtrées par statut (due / paid / clawback).
      case 'ambassadorListCommissions': {
        const statusFilter = payload?.status;
        let q = db.collection('ambassador_commissions').orderBy('created_at', 'desc').limit(300);
        const snap = await q.get();
        let list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        if (statusFilter) list = list.filter(c => c.status === statusFilter);
        const ambIds = [...new Set(list.map(c => c.ambassador_id))];
        const ambMap = {};
        await Promise.all(ambIds.map(async (id) => {
          const s = await db.collection('ambassadors').doc(id).get();
          if (s.exists) ambMap[id] = { email: s.data().email || '', code: s.data().code || '' };
        }));
        list = list.map(c => ({ ...c, ambassador: ambMap[c.ambassador_id] || null }));
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, commissions: list }) };
      }

      // Ouvrir/fermer les candidatures ambassadeur (recrutement par vagues)
      case 'ambassadorSetRecruitment': {
        const { open: isOpen, nextWave } = payload || {};
        await db.collection('config').doc('ambassadorRecruitment').set({
          open: !!isOpen,
          nextWave: nextWave || null,
          updated_at: new Date().toISOString(),
        }, { merge: true });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
      }

      // ═══════════════ PAIEMENTS EN LIGNE (EasyTransact) ═══════════════

      // Liste des derniers paiements (toutes intentions), filtrable par statut.
      case 'listPayments': {
        const status = payload && typeof payload.status === 'string' ? payload.status : '';
        let q = db.collection(_payments.COLL);
        if (status && /^[a-z_]{2,20}$/.test(status)) q = q.where('status', '==', status);
        const snap = await q.limit(300).get();
        const payments = snap.docs.map((d) => {
          const it = d.data();
          return {
            ref: it.ref, status: it.status, uid: it.uid, email: it.email || '', product: it.product,
            plan: it.plan || null, pack: it.pack || null, nbComptes: it.nbComptes || null, label: it.label,
            amount: it.amount, providerAmount: it.providerAmount ?? null, providerStatus: it.providerStatus || null,
            providerRef: it.providerRef || null, createdAt: it.createdAt, paidAt: it.paidAt || null,
            lastCheckAt: it.lastCheckAt || null, lastCheckError: it.lastCheckError || null,
            reviewReason: it.reviewReason || null, postDone: !!it.postDone, postError: it.postError || null,
            lastWebhookAt: it.lastWebhookAt || null, lastWebhookSignature: it.lastWebhookSignature || null,
            fulfilledBy: it.fulfilledBy || null,
          };
        }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 200);
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, payments }) };
      }

      // Revérifier un paiement auprès de l'API EasyTransact (ignore la limitation de fréquence).
      // payload.reopen=true : revérifie aussi un paiement « rejected » (seul un SUCCESS validé l'active).
      case 'recheckPayment': {
        const ref = String(payload?.ref || '');
        if (!PAY_REF_RE.test(ref)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Référence invalide' }) };
        const view = await _payments.reconcile(db, ref, { force: true, source: 'admin', reopen: payload?.reopen === true });
        if (!view) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Paiement introuvable' }) };
        await auditAdd({ action: 'recheckPayment', ref, by: callerUid, reopen: payload?.reopen === true, result: view.status });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, payment: view, msg: 'Statut : ' + view.status + (view.apiError ? ' (API EasyTransact injoignable)' : '') }) };
      }

      // Valider manuellement un paiement (après vérification dans le tableau de bord EasyTransact).
      // Statuts validables : review, expired, failed, create_failed (JAMAIS « pending » : aucune preuve de paiement ;
      // JAMAIS « rejected » / « reversed » : décisions finales). payload : { ref, confirm:'VALIDER', paidAmount,
      // override?: true, reason? }. paidAmount (entier > 0) doit être >= au montant dû, sauf override=true avec un motif.
      case 'approvePayment': {
        const ref = String(payload?.ref || '');
        if (!PAY_REF_RE.test(ref)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Référence invalide' }) };
        if (payload?.confirm !== 'VALIDER') return { statusCode: 400, headers, body: JSON.stringify({ error: 'Confirmation « VALIDER » requise' }) };
        const s = await db.collection(_payments.COLL).doc(ref).get();
        if (!s.exists) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Paiement introuvable' }) };
        const it = s.data();
        const st = it.status;
        if (st === 'paid') return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Déjà activé' }) };
        if (st === 'pending' || st === 'creating') return { statusCode: 400, headers, body: JSON.stringify({ error: 'Paiement encore en attente : aucune preuve de paiement. Utilisez « Revérifier » ou attendez la confirmation de l\'opérateur.' }) };
        if (!['review', 'expired', 'failed', 'create_failed'].includes(st)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Statut non validable : ' + st }) };
        const paidAmount = Number(payload?.paidAmount);
        if (!Number.isFinite(paidAmount) || paidAmount <= 0) return { statusCode: 400, headers, body: JSON.stringify({ error: 'paidAmount (montant réellement reçu) requis' }) };
        const override = payload?.override === true;
        const reason = String(payload?.reason || '').replace(/[<>]/g, '').trim().slice(0, 300);
        if (paidAmount + 0.5 < Number(it.amount)) {
          if (!override || reason.length < 5) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Montant reçu (' + paidAmount + ') inférieur au montant dû (' + it.amount + ') : confirmez avec override=true et un motif (5 caractères min.).' }) };
        }
        await _payments.fulfill(db, ref, null, { by: 'admin:' + callerUid, paidAmount, override: override && paidAmount + 0.5 < Number(it.amount) ? 'override: ' + reason : undefined });
        await auditAdd({ action: 'approvePayment', ref, by: callerUid, previousStatus: st, paidAmount, expected: it.amount, override, reason });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Paiement validé et achat activé' }) };
      }

      // Refuser un paiement (montant incorrect, transaction étrangère…). Libère la place de campagne.
      // Décision FINALE : ni webhook ni tâche planifiée ne la rouvrent.
      case 'rejectPayment': {
        const ref = String(payload?.ref || '');
        if (!PAY_REF_RE.test(ref)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Référence invalide' }) };
        const s = await db.collection(_payments.COLL).doc(ref).get();
        if (!s.exists) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Paiement introuvable' }) };
        if (s.data().status === 'paid') return { statusCode: 400, headers, body: JSON.stringify({ error: 'Paiement déjà activé : retirez l\'avantage manuellement si nécessaire.' }) };
        await _payments.markFinal(db, ref, 'rejected', { rejectedBy: callerUid, rejectReason: String(payload?.reason || '').replace(/[<>]/g, '').slice(0, 300) });
        await auditAdd({ action: 'rejectPayment', ref, by: callerUid });
        return { statusCode: 200, headers, body: JSON.stringify({ ok: true, msg: 'Paiement refusé' }) };
      }

      default:
        return { statusCode: 400, headers, body: JSON.stringify({ error: `Action inconnue : ${action}` }) };
    }

  } catch (e) {
    console.error('adminAction error:', e);
    // Ne jamais renvoyer le détail technique au navigateur (fuite d'information)
    const pe = sec.publicError(e, 'Erreur serveur');
    return { statusCode: pe.status, headers, body: JSON.stringify({ error: pe.message, code: (e && typeof e.code === 'string' && pe.status < 500) ? e.code : undefined }) };
  }
};
