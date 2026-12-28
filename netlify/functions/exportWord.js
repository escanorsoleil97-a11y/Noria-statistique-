// Word de « Proposer » : forfait et quota vérifiés ici, document fabriqué par le serveur.
const admin = require('firebase-admin');
const crypto = require('crypto');
const docx = require('docx');
const pricing = require('./_pricing');
const sec = require('./_security');
if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });

const QUOTA = { standard: 1, avance: 2, professionnel: 4, premium: 10, institution: 2 };
const VERSIONS = 10; // contenus différents par projet (retélécharger le même ne compte pas)
const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);
const words = blocks => [...new Set(blocks.filter(b => b.t === 'cap').flatMap(b => String(b.text).toLowerCase().replace(/^(tableau|figure) \d+ ?:/, '').match(/[a-zà-ÿ]{4,}/g) || []))].slice(0, 200);
const alike = (a, b) => { const s = new Set(b), n = a.filter(x => s.has(x)).length; return n / (a.length + b.length - n || 1) >= 0.5; };

const periodOf = (plan, data) => `${plan}|${JSON.stringify(data.planExpiry || '')}`;

// Même présentation qu'à l'écran : en-tête coloré, lignes alternées, p < 0,05 en rouge.
function table(all, st, size) {
  const rows = all.slice(0, 200).map(r => r.slice(0, 12).map(String));
  const hex = (v, d) => /^#[0-9a-f]{6}$/i.test(v || '') ? v.slice(1) : d;
  const head = hex(st.head, '1F4E79'), text = hex(st.text, 'FFFFFF');
  const lens = rows[0].map((_, j) => Math.min(30, Math.max(6, ...rows.map(r => (r[j] || '').length))));
  const total = lens.reduce((a, b) => a + b, 0), widths = lens.map(n => Math.floor(9000 * n / total));
  const sig = (h, v) => /^p( ajusté)?$/i.test(h) && (v.startsWith('<') || (/^0,\d+$/.test(v) && +v.replace(',', '.') < 0.05));
  const edge = { style: 'single', size: 4, color: 'C7D2E5' };
  return new docx.Table({ width: { size: widths.reduce((a, b) => a + b, 0), type: docx.WidthType.DXA }, columnWidths: widths, rows: rows.map((r, i) => new docx.TableRow({ tableHeader: !i, cantSplit: true, children: r.map((c, j) => new docx.TableCell({
    width: { size: widths[j], type: docx.WidthType.DXA }, borders: { top: edge, bottom: edge, left: edge, right: edge }, margins: { top: 60, bottom: 60, left: 100, right: 100 },
    shading: { fill: !i ? head : i % 2 ? 'FFFFFF' : 'EEF3FA', type: 'clear', color: 'auto' },
    children: [new docx.Paragraph({ alignment: j ? 'center' : 'left', spacing: { line: 240 }, children: [new docx.TextRun({ text: c, bold: !i, size: (size - 1) * 2, color: !i ? text : sig(rows[0][j] || '', c) ? 'C00000' : '111111' })] })]
  })) })) });
}

function build(blocks, st = {}) {
  const font = ['Times New Roman', 'Arial', 'Calibri'].includes(st.font) ? st.font : 'Times New Roman';
  const size = [11, 12, 13, 14].includes(st.size) ? st.size : 12, line = [1, 1.15, 1.5, 2].includes(st.line) ? st.line : 1.5;
  const H = { h1: docx.HeadingLevel.TITLE, h2: docx.HeadingLevel.HEADING_1, h3: docx.HeadingLevel.HEADING_2 };
  const color = /^#[0-9a-f]{6}$/i.test(st.color || '') ? st.color.slice(1) : '111111';
  const children = blocks.map(b => {
    if (b.t === 'table') return table(b.rows, st, size);
    if (b.t === 'img') return new docx.Paragraph({ alignment: 'center', children: [new docx.ImageRun({ data: Buffer.from(String(b.data).split(',')[1] || '', 'base64'), transformation: { width: Math.min(b.w || 450, 450), height: Math.round((b.h || 300) * Math.min(1, 450 / (b.w || 450))) } })] });
    return new docx.Paragraph({ heading: H[b.t], alignment: b.t === 'cap' || b.t === 'h1' ? 'center' : b.t === 'p' ? 'both' : 'left', keepNext: b.t === 'cap', spacing: { before: 120, after: 120 }, indent: b.t === 'ref' ? { left: 720, hanging: 720 } : undefined, children: [new docx.TextRun({ text: String(b.text || ''), bold: b.t === 'cap' || !!H[b.t], color: H[b.t] ? color : '111111' })] });
  });
  return docx.Packer.toBuffer(new docx.Document({ styles: { default: { document: { run: { font, size: size * 2 }, paragraph: { spacing: { line: Math.round(line * 240) } } } } }, sections: [{ children }] }));
}

exports.handler = async event => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Méthode refusée.' });
  if ((event.body || '').length > 4e6) return reply(413, { error: 'Document trop lourd : décochez des figures.' });
  let uid, blocks, decoded, style, status;
  try {
    decoded = await admin.auth().verifyIdToken((event.headers.authorization || '').replace('Bearer ', ''), true);
    uid = decoded.uid;
    ({ blocks, style, status } = JSON.parse(event.body));
    if (!status && (!Array.isArray(blocks) || !blocks.length || blocks.length > 600)) throw new Error();
  } catch (e) { return reply(uid ? 400 : 401, { error: uid ? 'Document illisible.' : 'Reconnectez-vous.' }); }

  try {
    if (status) { // lecture seule : projets restants, rien n'est décompté
      if (sec.isAdmin(decoded)) return reply(200, { unlimited: true });
      const db = admin.firestore();
      const [u, w] = await Promise.all([db.collection('users').doc(uid).get(), db.collection('wordProjects').doc(uid).get()]);
      const data = u.data() || {}, plan = String(data.plan || 'gratuit'), saved = w.data() || {};
      const quota = pricing.isPlanActive(data, Date.now()) ? QUOTA[plan] || 0 : 0;
      const used = saved.period === periodOf(plan, data) ? (saved.projects || []).length : 0;
      return reply(200, { quota, remaining: Math.max(0, quota - used) });
    }
    const file = await build(blocks, style || {}); // avant de décompter : un échec ne coûte rien
    if (sec.isAdmin(decoded)) return reply(200, { file: file.toString('base64'), v: 2 }); // admin : illimité
    const db = admin.firestore(), ref = db.collection('wordProjects').doc(uid), now = Date.now();
    const key = words(blocks), version = hash(JSON.stringify(blocks.filter(b => b.t !== 'img')));
    const refused = await db.runTransaction(async tx => {
      const [u, w] = await Promise.all([tx.get(db.collection('users').doc(uid)), tx.get(ref)]);
      const data = u.data() || {}, plan = String(data.plan || 'gratuit');
      const quota = QUOTA[plan];
      if (!quota || !pricing.isPlanActive(data, now)) return 'Le Word est inclus à partir du forfait Standard.';
      const saved = w.data() || {}, period = periodOf(plan, data);
      const projects = saved.period === period ? saved.projects || [] : [];
      let p = projects.find(x => alike(key, x.key));
      if (!p) {
        if (projects.length >= quota) return `Votre forfait comprend ${quota} projet(s), déjà utilisé(s).`;
        projects.push(p = { key, versions: [] });
      }
      if (!p.versions.includes(version)) {
        if (p.versions.length >= VERSIONS) return 'Nombre maximal de versions atteint pour ce projet. Contactez l’assistance.';
        p.versions.push(version);
      }
      tx.set(ref, { period, projects });
      return null;
    });
    if (refused) return reply(403, { error: refused });
    return reply(200, { file: file.toString('base64'), v: 2 });
  } catch (e) {
    console.error('exportWord', e.message);
    return reply(500, { error: 'Le Word n’a pas pu être créé. Réessayez.' });
  }
};
