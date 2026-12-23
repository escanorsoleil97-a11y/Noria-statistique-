'use strict';
/**
 * Tests de non-régression des calculs statistiques et de l'import (navigateur réel).
 * Chaque valeur attendue est recalculée ICI, indépendamment du code de l'application :
 * un bug comme « SD avec n au lieu de n−1 », « médiane fausse », « tTwoSided is not defined »
 * fait échouer ce test.
 *
 * Lancer :  npm install   puis   npm run test:stats
 * Chrome : variable CHROME_PATH, sinon les emplacements habituels (Windows, macOS, Linux).
 */
const http = require('http'), fs = require('fs'), path = require('path');
let puppeteer; try { puppeteer = require('puppeteer-core'); } catch (e) { console.error('puppeteer-core manquant : lancez « npm install »'); process.exit(2); }

const ROOT = process.env.NORIA_ROOT ? path.resolve(process.env.NORIA_ROOT) : path.resolve(__dirname, '..', 'public');
const DATA = f => path.join(__dirname, 'data', f);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
function chrome() {
  const c = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
  const f = c.find(p => fs.existsSync(p)); if (!f) { console.error('Chrome introuvable : définissez CHROME_PATH'); process.exit(2); } return f;
}

// ── Références indépendantes ───────────────────────────────────────────────
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((x, v) => x + (v - m) ** 2, 0) / (a.length - 1)); };
const med = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
function lgam(x) { const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5]; let y = x, t = x + 5.5; t -= (x + .5) * Math.log(t); let s = 1.000000000190015; for (const k of c) s += k / ++y; return -t + Math.log(2.5066282746310005 * s / x); }
function tTwoSidedRef(t, df) { const f = u => Math.exp(lgam((df + 1) / 2) - lgam(df / 2)) / Math.sqrt(df * Math.PI) * Math.pow(1 + u * u / df, -(df + 1) / 2); const a = Math.abs(t), N = 200000, h = a / N; let s = 0; for (let i = 0; i < N; i++) s += f((i + .5) * h) * h; return 1 - 2 * s; }
function solve(M, p) { for (let c = 0; c < p; c++) { let m = c; for (let r = c + 1; r < p; r++) if (Math.abs(M[r][c]) > Math.abs(M[m][c])) m = r;[M[c], M[m]] = [M[m], M[c]]; for (let r = 0; r < p; r++) { if (r === c) continue; const f = M[r][c] / M[c][c]; for (let k = c; k <= p; k++) M[r][k] -= f * M[c][k]; } } return M.map((r, i) => r[p] / r[i]); }
function ols(y, X) { const A = X.map(r => [1, ...r]), p = A[0].length; const M = Array.from({ length: p }, (_, i) => [...Array.from({ length: p }, (_, j) => A.reduce((s, r) => s + r[i] * r[j], 0)), A.reduce((s, r, k) => s + r[i] * y[k], 0)]); const b = solve(M, p); const my = mean(y); let sse = 0, sst = 0; y.forEach((v, k) => { sse += (v - A[k].reduce((q, x, j) => q + x * b[j], 0)) ** 2; sst += (v - my) ** 2; }); return { b, r2: 1 - sse / sst }; }
function logit(y, X) { const n = y.length, A = X.map(r => [1, ...r]), p = A[0].length; let b = Array(p).fill(0); for (let it = 0; it < 100; it++) { const pr = A.map(r => 1 / (1 + Math.exp(-r.reduce((s, v, j) => s + v * b[j], 0)))); const g = Array(p).fill(0), H = Array.from({ length: p }, () => Array(p).fill(0)); for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) { g[j] += A[i][j] * (y[i] - pr[i]); for (let k = 0; k < p; k++) H[j][k] += A[i][j] * pr[i] * (1 - pr[i]) * A[i][k]; } const d = solve(H.map((r, i) => [...r, g[i]]), p); b = b.map((v, i) => v + d[i]); if (Math.max(...d.map(Math.abs)) < 1e-10) break; } return b; }
const parseCsv = (file, sep, latin) => { const t = fs.readFileSync(DATA(file)).toString(latin ? 'latin1' : 'utf8').trim().split(/\r?\n/).map(l => l.split(sep)); return { hd: t[0], rows: t.slice(1) }; };

// ── Mini-framework ─────────────────────────────────────────────────────────
async function section(title, fn) { console.log('\n' + title); try { await fn(); } catch (e) { fail++; failures.push(title + ' — exception : ' + String(e.message).split('\n')[0]); console.log('  FAIL exception : ' + String(e.message).split('\n')[0]); } }
let pass = 0, fail = 0; const failures = [];
function ok(name, cond, detail) { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; failures.push(name); console.log('  FAIL ' + name + (detail !== undefined ? '  → ' + detail : '')); } }
const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

(async () => {
  const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html'; if (p.startsWith('/.netlify/')) { r.writeHead(503); return r.end('{}'); } const f = path.join(ROOT, p); if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end('nf'); } r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
  await new Promise(r => srv.listen(0, r)); const port = srv.address().port;
  const browser = await puppeteer.launch({ executablePath: chrome(), headless: 'new', args: ['--no-sandbox'] });
  async function load(file) {
    const pg = await browser.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('dialog', d => d.dismiss());
    await pg.goto(`http://localhost:${port}/index.html`, { waitUntil: 'domcontentloaded' }); await new Promise(r => setTimeout(r, 3500));
    await pg.evaluate(() => { document.getElementById('authOverlay').style.display = 'none'; document.getElementById('appWrapper').style.display = 'flex'; showTab('data'); });
    const inp = await pg.$('#fileInput'); await inp.uploadFile(DATA(file)); await new Promise(r => setTimeout(r, 2500)); return { pg, errs };
  }
  const regress = (pg, dep, ind) => pg.evaluate((dep, ind) => { showTab('regression'); const dv = document.getElementById('regDepVar'); dv.value = dep; dv.dispatchEvent(new Event('change')); document.querySelectorAll('input[name="regCol"]').forEach(c => c.checked = ind.includes(c.value)); runRegression(); return document.getElementById('regressionResults').innerText.replace(/\s+/g, ' '); }, dep, ind);
  const nums = t => (t.match(/-?\d+\.\d+/g) || []).map(Number);

  await section('[1] Fonctions de base et statistiques descriptives (main60.csv)', async () => {
    const { hd, rows } = parseCsv('main60.csv', ','); const col = n => rows.map(r => parseFloat(r[hd.indexOf(n)])).filter(v => !isNaN(v));
    const { pg, errs } = await load('main60.csv');
    const r = await pg.evaluate(() => ({ fns: ['tTwoSided', 'tCDF', 'fCDF', 'noriaMedian'].map(n => typeof window[n]).join(','), med4: noriaMedian([1, 2, 3, 4]), med3: noriaMedian([1, 2, 3]) }));
    ok('tTwoSided / tCDF / fCDF / noriaMedian définies globalement', r.fns === 'function,function,function,function', r.fns);
    ok('médiane d\'un effectif pair = moyenne des deux valeurs centrales', r.med4 === 2.5 && r.med3 === 2);
    const gF = rows.filter(x => x[hd.indexOf('Sexe')] === 'F').map(x => parseFloat(x[hd.indexOf('Revenu')])).filter(v => !isNaN(v));
    const gM = rows.filter(x => x[hd.indexOf('Sexe')] === 'M').map(x => parseFloat(x[hd.indexOf('Revenu')])).filter(v => !isNaN(v));
    const v1 = sd(gF) ** 2, v2 = sd(gM) ** 2, n1 = gF.length, n2 = gM.length, tw = (mean(gF) - mean(gM)) / Math.sqrt(v1 / n1 + v2 / n2), dfw = (v1 / n1 + v2 / n2) ** 2 / ((v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1));
    const w = await pg.evaluate((a, b) => { const x = welchTtest(a, b); return { t: x.t, df: x.df, p: x.p }; }, gF, gM);
    ok('Welch : t', close(w.t, tw, 1e-9), w.t + ' vs ' + tw); ok('Welch : ddl', close(w.df, dfw, 1e-9)); ok('Welch : p-value (intégration numérique indépendante)', Math.abs(w.p - tTwoSidedRef(tw, dfw)) < 1e-6, w.p + ' vs ' + tTwoSidedRef(tw, dfw));
    const pc = await pg.evaluate(() => pearsonCorr([1, 2, 3, 4, 5, 6], [2, 1, 4, 3, 6, 5]));
    ok('Pearson r = 0,8286 (n=6)', close(pc.r, 0.8285714285714286, 1e-9) && close(pc.p, tTwoSidedRef(pc.t, 4), 1e-5), JSON.stringify(pc));
    const sp = await pg.evaluate(() => spearmanCorr([1, 2, 3, 4, 5], [5, 6, 7, 8, 7]));
    ok('Spearman calculable (pas d\'exception)', typeof sp.rho === 'number' && sp.p >= 0 && sp.p <= 1);
    const dt = await pg.evaluate(async () => { showTab('desc'); const fn = ['renderDescriptive', 'runDescriptive', 'analyzeDescriptive'].find(n => typeof window[n] === 'function'); if (fn) await window[fn](); await new Promise(r => setTimeout(r, 1000)); return (document.getElementById('descContainer') || {}).innerText || ''; });
    const rev = col('Revenu'); const seg = dt.slice(dt.indexOf('Revenu'), dt.indexOf('Revenu') + 800);
    ok('tableau descriptif : écart-type de Revenu (n−1) = ' + sd(rev).toFixed(3), seg.includes(sd(rev).toFixed(3)), seg.slice(0, 200).replace(/\n/g, ' | '));
    ok('tableau descriptif : médiane de Revenu = ' + med(rev).toFixed(2), seg.includes(med(rev).toFixed(2)) || seg.includes(med(rev).toFixed(3)));
    ok('aucune erreur de page', errs.length === 0, errs.join(' | ')); await pg.close();
  });

  await section('[2] Import : encodage, valeurs manquantes, nombres au format texte', async () => {
    const { pg, errs } = await load('latin1_semi.csv');
    const r = await pg.evaluate(() => ({ cols: COLS.map(c => c.name).join('|'), types: COLS.map(c => c.type).join(','), st: (document.getElementById('importStatus') || {}).textContent }));
    ok('CSV Windows-1252 : « Éducation » correctement décodé', /Éducation/.test(r.cols) && !/�/.test(r.cols), r.cols);
    ok('valeurs NA signalées à l\'import', /NA/.test(r.st || ''), r.st);
    await pg.close();
    const m = await load('messy.csv');
    const q = await m.pg.evaluate(() => ({
      rows: DATA.slice(0, 2).map(d => d.Revenu + '/' + d.Taux).join(';'), note: DATA.map(d => d.Note).join(','),
      parse: ['10.0%', '1,000.00 FCFA', '2 300,00', '1.234.567', '12abc', '2024-01-05', '', '-5,5', '1,5'].map(v => noriaParseNum(v)),
    }));
    ok('« 1,000.00 FCFA » → 1200.5 et « 10.0% » → 10', q.rows.startsWith('1200.5/10;2300/12'), q.rows);
    ok('NA / N/A / vide deviennent des valeurs manquantes', q.note.startsWith(',5,6,7,8,,4'), q.note);
    ok('noriaParseNum : cas limites', JSON.stringify(q.parse) === JSON.stringify([10, 1000, 2300, 1234567, null, null, null, -5.5, 1.5]), JSON.stringify(q.parse));
    ok('aucune erreur de page', m.errs.length === 0, m.errs.join(' | ')); await m.pg.close();
  });

  await section('[3] Régression linéaire avec valeurs manquantes (latin1_semi.csv)', async () => {
    const { hd, rows } = parseCsv('latin1_semi.csv', ';', true); const num = v => { v = (v || '').trim(); return !v || /^(na|n\/a)$/i.test(v) ? NaN : parseFloat(v.replace(',', '.')); };
    const cc = rows.map(r => [num(r[hd.indexOf('Revenu')]), num(r[hd.indexOf('Score')]), num(r[hd.indexOf('Poids')])]).filter(r => r.every(v => !isNaN(v)));
    const exp = ols(cc.map(r => r[0]), cc.map(r => [r[1], r[2]]));
    const { pg } = await load('latin1_semi.csv');
    const t = await regress(pg, 'Revenu', ['Score', 'Poids']);
    ok('n = observations complètes (' + cc.length + ')', new RegExp('N = ' + cc.length + '\\b').test(t), t.slice(0, 200));
    ok('β (constante, Score, Poids) = MCO indépendant', exp.b.every(v => t.includes(v.toFixed(4))), exp.b.map(v => v.toFixed(4)).join(' '));
    ok('R² = ' + exp.r2.toFixed(4), t.includes(exp.r2.toFixed(4)));
    ok('pas de NaN affiché', !/NaN/.test(t)); await pg.close();
  });

  await section('[4] Régression logistique (logit.csv)', async () => {
    const { rows } = parseCsv('logit.csv', ','); const y = rows.map(r => +r[0]);
    const b12 = logit(y, rows.map(r => [+r[2], +r[3]]));
    const grp = rows.map(r => r[5]), lv = [...new Set(grp)].sort(); const bg = logit(y, rows.map((r, i) => [+r[2], ...lv.slice(0, -1).map(l => grp[i] === l ? 1 : 0)]));
    const { pg } = await load('logit.csv');
    const t1 = await regress(pg, 'Y', ['X1', 'X2']);
    ok('Y binaire ~ X1 + X2 : coefficients = Newton indépendant', b12.every(v => t1.includes(v.toFixed(4))), b12.map(v => v.toFixed(4)).join(' '));
    const t2 = await regress(pg, 'Y', ['X1', 'Grp']);
    ok('prédicteur catégoriel encodé en indicatrices (réf. = dernière modalité)', bg.every(v => t2.includes(v.toFixed(4))) && /réf\./.test(t2) && !/NaN/.test(t2), t2.slice(300, 700));
    const t3 = await regress(pg, 'Rep', ['X1', 'X2']);
    ok('Y texte Oui/Non codé 0/1 (Oui = 1) avec mention du codage', /« Oui » = 1/.test(t3) && b12.every(v => t3.includes(v.toFixed(4))));
    const t4 = await regress(pg, 'Y', ['X1', 'Sep']);
    ok('séparation parfaite : avertissement affiché', /ne converge pas|séparation/i.test(t4), t4.slice(0, 300)); await pg.close();
  });

  await section('[5] Test exact de Fisher RxC reproductible', async () => {
    const { pg } = await load('main60.csv');
    const f = await pg.evaluate(() => { const t = { a: { x: 3, y: 1, z: 0 }, b: { x: 0, y: 4, z: 2 }, c: { x: 1, y: 0, z: 5 } }, rv = ['a', 'b', 'c'], cv = ['x', 'y', 'z'], rt = { a: 4, b: 6, c: 6 }, ct = { x: 4, y: 5, z: 7 }; return [fisherExactRC(t, rv, cv, rt, ct, 16), fisherExactRC(t, rv, cv, rt, ct, 16)]; });
    ok('deux exécutions donnent exactement la même p-value', f[0] === f[1], f.join(' / '));
    ok('p ≥ 1/(N+1) : jamais exactement 0', f[0] >= 1 / 10001); await pg.close();
  });

  await section('[6] Cohérence forfaits ↔ grille de coûts du serveur', async () => {
    const { pg } = await load('main60.csv');
    const cfg = await pg.evaluate(() => JSON.parse(JSON.stringify(PLANS_CONFIG)));
    const rank = { gratuit: 0, standard: 1, avance: 2, professionnel: 3 }; const rk = p => rank[p] !== undefined ? rank[p] : 3;
    const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'netlify', 'functions', '_aiCredits.js'), 'utf8');
    ok('serveur : détaillé = standard, publication = professionnel', /lvl === 'detaille' \? 'standard' : lvl === 'publication' \? 'professionnel'/.test(srvSrc));
    let bad = [];
    for (const [p, c] of Object.entries(cfg)) {
      const f = new Set(c.features);
      if (f.has('ai_detaille') !== rk(p) >= 1) bad.push(p + ':ai_detaille');
      if (f.has('ai_publication') !== rk(p) >= 3) bad.push(p + ':ai_publication');
      if (!f.has('ai_court') || !f.has('ai_moyen')) bad.push(p + ':court/moyen');
    }
    ok('verrous IA du front = grille du serveur pour tous les forfaits', bad.length === 0, bad.join(' ')); await pg.close();
  });

  await section('[7] Export Excel (exécuté pour de vrai, classeur relu)', async () => {
    const { hd, rows } = parseCsv('main60.csv', ','); const age = rows.map(r => parseFloat(r[hd.indexOf('Age')])).filter(v => !isNaN(v));
    const { pg, errs } = await load('main60.csv');
    const run = tab => pg.evaluate(async tab => {
      window.__x = []; if (!window.__xlStub) { window.__xlStub = 1; XLSX.writeFile = (wb, name) => window.__x.push({ name, wb }); }
      window.__x.length = 0; showTab(tab); await new Promise(r => setTimeout(r, 400));
      const t = document.getElementById('xl_title'); if (t) t.value = 'Étude été';
      await exportCompleteExcel(); await new Promise(r => setTimeout(r, 600));
      const c = window.__x[0]; if (!c) return null;
      const dump = {}; c.wb.SheetNames.forEach(n => dump[n] = XLSX.utils.sheet_to_json(c.wb.Sheets[n], { header: 1, raw: false }));
      return { name: c.name, sheets: c.wb.SheetNames, dump };
    }, tab);
    for (const tab of ['excel', 'data']) {
      const r = await run(tab);
      ok('[' + tab + '] un classeur est produit', !!r);
      if (!r) continue;
      ok('[' + tab + '] feuilles Informations / Données brutes / Descriptif', ['Informations', 'Données brutes', 'Descriptif'].every(n => r.sheets.includes(n)), r.sheets.join(','));
      ok('[' + tab + '] nom de fichier sans accent cassé (Rapport_Etude_ete.xlsx)', r.name === 'Rapport_Etude_ete.xlsx', r.name);
      ok('[' + tab + '] aucune cellule NaN / undefined / Infinity', !/NaN|undefined|Infinity/.test(JSON.stringify(r.dump)));
      ok('[' + tab + '] 60 lignes de données brutes + en-tête', r.dump['Données brutes'].length === 61, r.dump['Données brutes'].length);
      const d = r.dump['Descriptif'], i = d.findIndex(l => l[0] === 'Age');
      const val = lab => { for (let k = i; k < i + 8; k++) if (d[k] && d[k][3] === lab) return parseFloat(String(d[k][4]).replace(',', '.')); return NaN; };
      ok('[' + tab + '] Descriptif : moyenne et écart-type (n−1) de Age', close(val('Moyenne'), mean(age), 1e-3) && close(val('Écart-type'), sd(age), 1e-3), val('Moyenne') + ' / ' + val('Écart-type') + ' vs ' + mean(age).toFixed(3) + ' / ' + sd(age).toFixed(3));
    }
    ok('aucune erreur de page', errs.length === 0, errs.join(' | ')); await pg.close();
  });

  await browser.close(); srv.close();
  console.log(`\n${pass} réussis, ${fail} échoués`); if (fail) { console.log('Échecs :\n - ' + failures.join('\n - ')); process.exit(1); }
})().catch(e => { console.error('CRASH', e); process.exit(1); });
