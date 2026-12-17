// ══════════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — Gestion des bases de données sauvegardées (server-side)
// Actions : save | list | load | update | delete
// Toujours gaté par le token Firebase de l'utilisateur — chacun ne voit/modifie
// que ses propres bases. Aucun accès direct client à Firestore pour cette
// collection (règle : allow read, write: if false).
//
// Limite Firestore : 1 Mio par document. Les bases dont dataJSON+colsJSON dépasse
// ~900 Ko sont découpées de façon transparente en sous-documents
//   savedDatabases/{id}/chunks/{n}   (≤ 800 Ko chacun, découpe sur des frontières de lignes)
// et le document principal porte { chunked:true, nChunks, colsJSON }. « load » gère les
// deux formats (ancien document unique ET découpé). Les écritures sont atomiques (WriteBatch).
// Quotas par utilisateur : MAX_DATABASES bases, MAX_TOTAL_ROWS lignes au total.
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();
const sec = require('./_security');

const MAX_ROWS = 20000;            // lignes par base
const MAX_COLS = 2000;             // colonnes par base
const MAX_NAME_LEN = 120;
const MAX_DATABASES = 50;          // bases par utilisateur
const MAX_TOTAL_ROWS = 500000;     // lignes cumulées par utilisateur
const SINGLE_DOC_MAX = 900000;     // octets : au-delà → découpage
const CHUNK_MAX = 800000;          // octets par sous-document
const COLS_MAX = 300000;           // octets : colsJSON doit tenir dans le document principal

const bytes = (s) => Buffer.byteLength(s, 'utf8');

/** Découpe les lignes en groupes dont le JSON fait ≤ CHUNK_MAX octets (frontières de lignes uniquement). */
function chunkRows(rows) {
  const chunks = [];
  let cur = [], curBytes = 2;
  for (const row of rows) {
    const rj = JSON.stringify(row);
    const rb = bytes(rj) + 1;
    if (rb + 2 > CHUNK_MAX) { const e = new Error('Une ligne est trop volumineuse pour être enregistrée.'); e.status = 413; throw e; }
    if (cur.length && curBytes + rb > CHUNK_MAX) { chunks.push(cur); cur = []; curBytes = 2; }
    cur.push(row); curBytes += rb;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/** Prépare l'écriture : { main (champs du document principal), chunks (tableaux JSON de lignes) }. */
function prepare(data, cols) {
  const colsJSON = JSON.stringify(cols);
  if (bytes(colsJSON) > COLS_MAX) { const e = new Error('Trop de colonnes ou noms de colonnes trop volumineux.'); e.status = 413; throw e; }
  const dataJSON = JSON.stringify(data);
  const base = { colsJSON, nbLignes: data.length, nbVariables: cols.length };
  if (bytes(dataJSON) + bytes(colsJSON) <= SINGLE_DOC_MAX) {
    return { main: { ...base, dataJSON, chunked: false, nChunks: 0 }, chunks: [] };
  }
  const groups = chunkRows(data);
  return {
    main: { ...base, dataJSON: '', chunked: true, nChunks: groups.length },
    chunks: groups.map((g) => JSON.stringify(g)),
  };
}

async function deleteChunks(ref, from, to) {
  for (let i = from; i < to; i++) await ref.collection('chunks').doc(String(i)).delete();
}

/** Reconstruit { data, cols } depuis un document (ancien format ou découpé). */
async function assemble(ref, d) {
  const cols = JSON.parse(d.colsJSON || '[]');
  if (!d.chunked) return { data: JSON.parse(d.dataJSON || '[]'), cols };
  const n = Number(d.nChunks) || 0;
  const snaps = await Promise.all(Array.from({ length: n }, (_, i) => ref.collection('chunks').doc(String(i)).get()));
  const data = [];
  for (const s of snaps) {
    if (!s.exists) { const e = new Error('Base corrompue ou incomplète.'); e.status = 500; throw e; }
    const part = JSON.parse(s.data().rowsJSON || '[]');
    for (const row of part) data.push(row);
  }
  return { data, cols };
}

function fail(e, headers) {
  const pe = sec.publicError(e, 'Erreur serveur.');
  const out = { error: pe.message };
  if (pe.status < 500 && e && typeof e.code === 'string') out.code = e.code;
  return { statusCode: pe.status, headers, body: JSON.stringify(out) };
}

exports.handler = async (event) => {
  let origin = '';
  try {
    origin = sec.assertOrigin(event);
  } catch (e) {
    return { statusCode: e.status || 403, headers: sec.securityHeaders(sec.originOf(event)), body: JSON.stringify({ error: e.message }) };
  }
  if (event.httpMethod === 'OPTIONS') return sec.preflight(event);

  const headers = sec.securityHeaders(origin);
  const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Méthode non autorisée' });

  if (!sec.rateLimit('mdb:' + sec.clientIp(event), { limit: 60, windowMs: 60000 })) {
    return reply(429, { error: 'Trop de requêtes, réessayez dans une minute.' });
  }

  let uid;
  try {
    await sec.verifyAppCheck(event);
    uid = (await sec.verifyAuth(event)).uid;
  } catch (e) {
    return reply(e.status || 401, { error: e.message || 'Authentification invalide' });
  }

  let body;
  try { body = sec.body(event, 3000000); } catch (e) { return reply(e.status || 400, { error: e.message || 'JSON invalide' }); }
  const { action } = body;
  const col = db.collection('savedDatabases');

  const checkPayload = (data, cols) => {
    if (!Array.isArray(data) || !Array.isArray(cols)) return 'data/cols invalides';
    if (data.length > MAX_ROWS) return `Trop de lignes (max ${MAX_ROWS}).`;
    if (cols.length > MAX_COLS) return `Trop de colonnes (max ${MAX_COLS}).`;
    return null;
  };
  /** Bases existantes de l'utilisateur (champs légers uniquement). */
  const mine = async () => (await col.where('uid', '==', uid).select('nbLignes', 'name', 'updatedAt', 'nbVariables').limit(500).get()).docs;

  try {
    if (action === 'save') {
      const { name, data, cols } = body;
      const bad = checkPayload(data, cols);
      if (bad) return reply(400, { error: bad });
      const safeName = String(name || 'Base sans nom').substring(0, MAX_NAME_LEN);
      const existing = await mine();
      if (existing.length >= MAX_DATABASES) {
        return reply(403, { error: `Limite de ${MAX_DATABASES} bases sauvegardées atteinte. Supprimez-en avant d'en enregistrer une nouvelle.`, code: 'quota' });
      }
      const totalRows = existing.reduce((s, d) => s + (Number(d.data().nbLignes) || 0), 0);
      if (totalRows + data.length > MAX_TOTAL_ROWS) {
        return reply(403, { error: `Quota de lignes dépassé (${MAX_TOTAL_ROWS} lignes au total).`, code: 'quota' });
      }
      const p = prepare(data, cols);
      const ref = col.doc();
      const now = Date.now();
      const batch = db.batch();
      p.chunks.forEach((rowsJSON, i) => batch.set(ref.collection('chunks').doc(String(i)), { i, rowsJSON, uid }));
      batch.set(ref, { uid, name: safeName, ...p.main, createdAt: now, updatedAt: now });
      await batch.commit();
      return reply(200, { id: ref.id });
    }

    if (action === 'list') {
      const docs = await mine();
      const items = docs
        .map(d => { const x = d.data(); return { id: d.id, name: x.name, nbLignes: x.nbLignes, nbVariables: x.nbVariables, updatedAt: x.updatedAt }; })
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return reply(200, { items });
    }

    if (action === 'load' || action === 'update' || action === 'delete') {
      const id = sec.safeId(body.id, 128);
      if (!id) return reply(400, { error: 'id manquant' });
      const ref = col.doc(id);
      const doc = await ref.get();
      if (!doc.exists || doc.data().uid !== uid) return reply(404, { error: 'Base introuvable.' });
      const d = doc.data();

      if (action === 'load') {
        const { data, cols } = await assemble(ref, d);
        return reply(200, { name: d.name, data, cols });
      }

      if (action === 'update') {
        const { name, data, cols } = body;
        const bad = checkPayload(data, cols);
        if (bad) return reply(400, { error: bad });
        const others = (await mine()).filter(x => x.id !== id);
        const totalRows = others.reduce((s, x) => s + (Number(x.data().nbLignes) || 0), 0);
        if (totalRows + data.length > MAX_TOTAL_ROWS) {
          return reply(403, { error: `Quota de lignes dépassé (${MAX_TOTAL_ROWS} lignes au total).`, code: 'quota' });
        }
        const p = prepare(data, cols);
        const oldN = d.chunked ? (Number(d.nChunks) || 0) : 0;
        const upd = { ...p.main, updatedAt: Date.now() };
        if (name) upd.name = String(name).substring(0, MAX_NAME_LEN);
        const batch = db.batch();
        p.chunks.forEach((rowsJSON, i) => batch.set(ref.collection('chunks').doc(String(i)), { i, rowsJSON, uid }));
        for (let i = p.chunks.length; i < oldN; i++) batch.delete(ref.collection('chunks').doc(String(i)));
        batch.update(ref, upd);
        await batch.commit();
        return reply(200, { ok: true });
      }

      // delete
      const oldN = d.chunked ? (Number(d.nChunks) || 0) : 0;
      await deleteChunks(ref, 0, oldN);
      await ref.delete();
      return reply(200, { ok: true });
    }

    return reply(400, { error: 'action invalide (save|list|load|update|delete)' });
  } catch (e) {
    console.error('manageDatabase:', e && e.message);
    return fail(e, headers);
  }
};
