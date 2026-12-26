(function (root) {
  // ---------- calculs purs ----------
  const lg = z => { if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lg(1 - z); z -= 1; const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -0.000005395239384953]; let s = 1.000000000190015; c.forEach((v, i) => s += v / (z + i + 1)); const t = z + 5.5; return Math.log(2.5066282746310005 * s) + (z + 0.5) * Math.log(t) - t; };
  function chiP(x, df) {
    if (!(x > 0)) return 1;
    const a = df / 2, h = x / 2;
    if (h < a + 1) { let s = 1 / a, d = s; for (let n = 1; n < 500; n++) { d *= h / (a + n); s += d; } return 1 - s * Math.exp(-h + a * Math.log(h) - lg(a)); }
    let b = h + 1 - a, c = 1e300, d = 1 / b, f = d;
    for (let i = 1; i < 500; i++) { const an = -i * (i - a); b += 2; d = 1 / (an * d + b); c = b + an / c; f *= d * c; }
    return f * Math.exp(-h + a * Math.log(h) - lg(a));
  }
  function chi2(t) {
    const R = t.map(r => r.reduce((a, b) => a + b, 0)), C = t[0].map((_, j) => t.reduce((a, r) => a + r[j], 0)), N = R.reduce((a, b) => a + b, 0);
    let x = 0, low = 0;
    t.forEach((r, i) => r.forEach((o, j) => { const e = R[i] * C[j] / N; x += (o - e) ** 2 / e; if (e < 5) low++; }));
    return { p: chiP(x, (R.length - 1) * (C.length - 1)), weak: low > 0.2 * R.length * C.length };
  }
  function ranks(v) {
    const o = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]), r = [];
    let ties = 0;
    for (let i = 0; i < o.length;) { let j = i; while (j < o.length && o[j][0] === o[i][0]) j++; for (let k = i; k < j; k++) r[o[k][1]] = (i + j + 1) / 2; ties += (j - i) ** 3 - (j - i); i = j; }
    return { r, ties };
  }
  function kruskal(groups) {
    const all = groups.flat(), n = all.length, { r, ties } = ranks(all);
    let k = 0, h = 0;
    groups.forEach(g => { const s = r.slice(k, k += g.length).reduce((a, b) => a + b, 0); h += s * s / g.length; });
    h = (12 / (n * (n + 1)) * h - 3 * (n + 1)) / (1 - ties / (n ** 3 - n));
    return chiP(h, groups.length - 1);
  }
  // OR de la 1re ligne contre la 2e, pour la 1re colonne (correction 0,5 si case nulle)
  function oddsRatio(t) {
    let [a, b, c, d] = [t[0][0], t[0][1], t[1][0], t[1][1]];
    const fix = [a, b, c, d].includes(0);
    if (fix) { a += .5; b += .5; c += .5; d += .5; }
    const or = a * d / (b * c), se = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    return { or, lo: Math.exp(Math.log(or) - 1.96 * se), hi: Math.exp(Math.log(or) + 1.96 * se), fix };
  }
  // Fisher exact bilatéral (2×2)
  function fisher(t) {
    const [a, b] = t[0], [c, d] = t[1], r = a + b, k = a + c, n = a + b + c + d;
    const C = (x, y) => lg(x + 1) - lg(y + 1) - lg(x - y + 1);
    const P = x => Math.exp(C(r, x) + C(n - r, k - x) - C(n, k));
    const obs = P(a);
    let p = 0;
    for (let x = Math.max(0, k - (n - r)); x <= Math.min(r, k); x++) if (P(x) <= obs * 1.0000001) p += P(x);
    return Math.min(1, p);
  }
  // Spearman, p bilatérale par la loi de Student (intégration numérique)
  function spearman(x, y) {
    const a = ranks(x).r, b = ranks(y).r, n = x.length, m = (n + 1) / 2;
    let u = 0, v = 0, w = 0;
    a.forEach((q, i) => { u += (q - m) * (b[i] - m); v += (q - m) ** 2; w += (b[i] - m) ** 2; });
    const rho = u / Math.sqrt(v * w), df = n - 2;
    if (Math.abs(rho) >= 1) return { rho, p: 0, n };
    const lim = Math.atan(Math.abs(rho) * Math.sqrt(df / (1 - rho * rho)) / Math.sqrt(df));
    const f = z => Math.cos(z) ** (df - 1), h = lim / 400;
    let area = f(0) + f(lim);
    for (let i = 1; i < 400; i++) area += f(i * h) * (i % 2 ? 4 : 2);
    const k = Math.exp(lg((df + 1) / 2) - lg(df / 2)) / Math.sqrt(Math.PI);
    return { rho, p: Math.max(0, 1 - 2 * k * area * h / 3), n };
  }
  // Classement fixe des candidates : mêmes données et même thème = même réponse.
  const plain = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const skip = /^(id|n°|numero|code|nom|prenom|tel|e-?mail|horodat|timestamp|date)(\b|_|$)/;
  const socio = /(^|\b|_)(age|sexe|genre|profession|niveau d|situation|statut|residence|quartier|anciennete|religion)/;
  function rank(vars, text) {
    const words = [...new Set(plain(text).match(/[a-z]{4,}/g) || [])].map(w => w.slice(0, 6));
    return vars.filter(v => v.levels >= 2 && !skip.test(plain(v.name)) && !(v.type === 'cat' && v.levels > 8)).map(v => {
      const name = plain(v.name), hit = words.filter(w => name.includes(w));
      const first = hit.length ? Math.min(...hit.map(w => plain(text).indexOf(w))) : Infinity;
      const s = hit.length * 10 + (v.levels === 2 ? 3 : 0) - (socio.test(name) ? 20 : 0);
      return { name: v.name, s, first, why: (hit.length ? 'reprend des mots du thème ou de l’objectif' : 'aucun mot commun avec le thème : à vérifier') + (v.levels === 2 ? ', 2 modalités' : '') };
    }).sort((a, b) => b.s - a.s || a.first - b.first || a.name.localeCompare(b.name));
  }
  if (typeof module !== 'undefined') module.exports = { chiP, chi2, kruskal, oddsRatio, rank, fisher, spearman };
  if (!root.document) return;

  // ---------- écran ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const val = id => (($(id) || {}).value || '').trim();
  const fr = (n, d = 1) => n.toFixed(d).replace('.', ',');
  const pv = p => p < 0.001 ? '< 0,001' : fr(p, 3);
  const miss = v => noriaIsMissing(v);
  const col = n => DATA.map(r => miss(r[n]) ? null : String(r[n]).trim());
  const levels = n => { const l = [...new Set(col(n).filter(v => v !== null))]; const o = (root.__classOrder || {})[n]; return l.sort((a, b) => o ? o.indexOf(a) - o.indexOf(b) : a.localeCompare(b, 'fr', { numeric: true })); };
  const candidates = () => rank(COLS.map(c => ({ name: c.name, type: c.type, levels: levels(c.name).length })), val('noriaStudyTheme') + ' ' + val('noriaGeneralObjective'));

  // Le bouton d'assistance du bivarié et de la régression utilise le même classement.
  root.aiChoixVariableDependante = ctx => {
    const best = DATA.length && candidates()[0];
    if (!best) return alert('Chargez des données avec au moins une variable exploitable.');
    const sel = $(ctx === 'biv' ? 'rowVarSelect' : 'regDepVar');
    if (sel && confirm(`Variable dépendante proposée : ${best.name}\n(${best.why}).\nL’utiliser ?`)) { sel.value = best.name; sel.dispatchEvent(new Event('change')); }
  };

  const signed = () => !!(window.auth && window.auth.currentUser);
  const heading = el => { while (el && el.tagName !== 'H2') el = el.previousElementSibling; return el ? el.textContent : ''; };
  const TD = 'border:1px solid #c7d2e5;padding:5px 8px;color:#111;';
  const table = (head, rows) => `<table style="border-collapse:collapse;width:100%"><tr>${head.map(h => `<th style="${TD}background:#1f4e79;color:#fff">${esc(h)}</th>`).join('')}</tr>${rows.map((r, i) => `<tr>${r.map((c, j) => `<td style="${TD}background:${i % 2 ? '#eef3fa' : '#fff'};text-align:${j ? 'center' : 'left'}">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

  function document_(dvs, factors, titles, level, goal, roster) {
    roster = roster || [];
    const bts = level === 'bts', long = level === 'master' || level === 'doctorat';
    let n = 0, fig = 0, h2 = 0, h3 = 0, html = '';
    const num = name => COLS.find(c => c.name === name).type === 'num';
    const part = t => { h3 = 0; html += `<h2>${++h2}. ${esc(t)}</h2>`; };
    const sub = t => { html += `<h3>${h2}.${++h3}. ${esc(t)}</h3>`; };
    const sentence = (kind, k, text) => `<p><span class="it" contenteditable="true">${kind} ${k} ${esc(text)}</span></p>`;
    const add = (title, head, rows, text) => { n++; html += `<div class="bl">${sentence('Le tableau', n, text)}<p class="cap"><b>Tableau ${n} : ${esc(title)}</b></p>${table(head, rows)}</div>`; };
    const figure = (title, rows, text) => {
      const c = document.createElement('canvas');
      c.width = 600; c.height = 44 * rows.length + 12;
      const g = c.getContext('2d'), max = Math.max(...rows.map(r => r[1]));
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.font = '15px Arial';
      rows.forEach((r, i) => { const w = 270 * r[1] / max, y = 10 + 44 * i; g.fillStyle = i % 2 ? '#5b9bd5' : '#1f4e79'; g.fillRect(200, y, w, 28); g.fillStyle = '#111'; g.fillText(String(r[0]).slice(0, 24), 8, y + 19); g.fillText(`${r[1]} (${r[2]} %)`, 206 + w, y + 19); });
      html += `<div class="bl" data-d="${esc(rows.map(r => r.join(' | ')).join(' ; '))}"><p><img width="600" height="${c.height}" src="${c.toDataURL('image/png')}" alt=""></p><p class="cap"><b>Figure ${++fig} : ${esc(title)}</b></p>${sentence('La figure', fig, text)}</div>`;
    };
    const freq = name => { const x = col(name).filter(v => v !== null); return { total: x.length, rows: levels(name).map(l => { const k = x.filter(v => v === l).length; return [l, k, fr(100 * k / x.length)]; }) }; };
    const stats = name => { const x = col(name).map(v => noriaParseNum(v)).filter(isFinite), m = x.reduce((a, b) => a + b, 0) / x.length; return { n: x.length, m, sd: Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1)), min: Math.min(...x), max: Math.max(...x) }; };
    const main = rows => { const k = Math.max(...rows.map(r => r[1])), t = rows.filter(r => r[1] === k); return t.length > 1 ? `des effectifs égaux pour ${t.map(r => `« ${r[0]} »`).join(' et ')} (${t[0][2]} % chacun)` : `une prédominance de « ${t[0][0]} » (${t[0][2]} %)`; };
    // Une variable = un tableau OU une figure, jamais les deux.
    const describe = name => {
      sub(name);
      if (num(name)) { const q = stats(name); add(`Description de ${name}`, ['Effectif', 'Moyenne ± écart-type', 'Minimum', 'Maximum'], [[q.n, `${fr(q.m)} ± ${fr(q.sd)}`, fr(q.min), fr(q.max)]], `indique une moyenne de ${fr(q.m)} ± ${fr(q.sd)}.`); return; }
      const f = freq(name);
      if (f.rows.length >= 2 && f.rows.length <= 4) figure(`Répartition selon ${name}`, f.rows, `montre ${main(f.rows)}.`);
      else add(`Répartition selon ${name}`, ['Modalité', 'Effectif', 'Pourcentage'], f.rows.concat([['Total', f.total, '100,0']]), `montre ${main(f.rows)}.`);
    };
    // Un seul tableau récapitulatif pour les caractéristiques de la population.
    const profile = names => {
      const rows = [], msg = [];
      names.forEach(v => {
        if (num(v)) { const q = stats(v); rows.push([v, 'Moyenne ± écart-type', `${fr(q.m)} ± ${fr(q.sd)}`, '-']); msg.push(`${v} : moyenne ${fr(q.m)}`); return; }
        const f = freq(v); f.rows.forEach((r, i) => rows.push([i ? '' : v, r[0], r[1], r[2]]));
        const top = f.rows.slice().sort((a, b) => b[1] - a[1])[0]; msg.push(`${v} : « ${top[0]} » (${top[2]} %)`);
      });
      add('Caractéristiques de la population', ['Variable', 'Modalité', 'Effectif', '%'], rows, `présente le profil des ${DATA.length} participants. ${msg.join(' ; ')}.`);
    };
    // Croisement d'un facteur avec la variable dépendante
    const test = (f, dv) => {
      const a = col(f), b = col(dv), pairs = a.map((v, i) => [v, b[i]]).filter(q => q[0] !== null && q[1] !== null);
      if (num(f) && num(dv)) {
        const xy = pairs.map(q => q.map(v => noriaParseNum(v))).filter(q => q.every(isFinite));
        if (xy.length < 4) return null;
        const c = spearman(xy.map(q => q[0]), xy.map(q => q[1]));
        return isFinite(c.rho) ? { f, p: c.p, name: 'Spearman', head: ['Effectif', 'rho', 'p'], rows: [[c.n, fr(c.rho, 2), pv(c.p)]] } : null;
      }
      if (num(f) || num(dv)) {
        const gi = num(dv) ? 0 : 1, g = gi ? dv : f;
        const groups = levels(g).map(l => ({ l, x: pairs.filter(q => q[gi] === l).map(q => noriaParseNum(q[1 - gi])).filter(isFinite).sort((u, v) => u - v) })).filter(o => o.x.length);
        if (groups.length < 2 || groups.length > 8) return null;
        const q = (x, k) => { const h = (x.length - 1) * k, i = Math.floor(h); return x[i] + (h - i) * ((x[i + 1] ?? x[i]) - x[i]); };
        const p = kruskal(groups.map(o => o.x));
        return isFinite(p) ? { f, p, name: groups.length === 2 ? 'Mann-Whitney' : 'Kruskal-Wallis', head: ['Groupe', 'Effectif', 'Médiane [Q1 - Q3]'], rows: groups.map(o => [o.l, o.x.length, `${fr(q(o.x, .5))} [${fr(q(o.x, .25))} - ${fr(q(o.x, .75))}]`]) } : null;
      }
      const L = levels(f).filter(l => pairs.some(q => q[0] === l)), D = levels(dv).filter(l => pairs.some(q => q[1] === l));
      if (L.length < 2 || D.length < 2 || L.length > 8 || D.length > 8) return null;
      const t = L.map(l => D.map(d => pairs.filter(q => q[0] === l && q[1] === d).length));
      let { p, weak } = chi2(t), name = 'Khi-deux', extra = '';
      if (weak && L.length === 2 && D.length === 2) { p = fisher(t); weak = false; name = 'Fisher'; }
      if (L.length === 2 && D.length === 2) { const o = oddsRatio(t); extra = ` OR brut de « ${D[0]} » pour « ${L[0]} » contre « ${L[1]} » : ${fr(o.or, 2)} [${fr(o.lo, 2)} - ${fr(o.hi, 2)}]${o.fix ? ' (case nulle corrigée)' : ''}.`; }
      return { f, p, weak, name, extra, head: [f, ...D.map(d => `${d} n (%)`)], rows: L.map((l, i) => { const s = t[i].reduce((u, v) => u + v, 0); return [l, ...t[i].map(k => `${k} (${fr(100 * k / s)})`)]; }) };
    };
    const verdict = r => r.weak ? 'comporte des effectifs trop faibles pour conclure.' : `${r.p < .05 ? 'montre une association statistiquement significative' : 'ne montre pas d’association significative'} (${r.name}, p ${r.p < .001 ? '' : '= '}${pv(r.p)}).`;
    const shown = goal === 'compare' ? [...new Set([...roster.filter(f => socio.test(plain(f))), ...factors])] : factors;
    const soc = shown.filter(f => socio.test(plain(f))), others = shown.filter(f => !soc.includes(f));
    const heads = [...new Set(others.map(f => titles[f]))];
    html += `<h1>${esc(val('noriaStudyTheme') || 'Résultats de l’étude')}</h1>`;
    if (level === 'doctorat') { part('Analyse statistique'); html += '<p contenteditable="true">Les variables qualitatives sont décrites par leurs effectifs et pourcentages, les variables quantitatives par la moyenne et l’écart-type. Les associations sont étudiées par le Khi-deux ou le test exact de Fisher, les tests de Mann-Whitney ou de Kruskal-Wallis et la corrélation de Spearman. Le seuil de signification est de 5 %.</p>'; }
    if (soc.length) { part('Caractéristiques de la population'); profile(soc); }
    if (heads.length) { part('Résultats descriptifs'); heads.forEach(h => { const l = others.filter(f => titles[f] === h); if (bts) { sub(h); l.forEach(v => { const k = h3; describe(v); h3 = k; html = html.replace(`<h3>${h2}.${k + 1}. ${esc(v)}</h3>`, ''); }); } else l.forEach(describe); }); }
    if (dvs.length) {
      part(goal === 'describe' ? 'Variables étudiées' : 'Résultats principaux');
      dvs.forEach(describe);
    }
    if (goal === 'describe' || !factors.length) return html;
    if (goal === 'compare') {
      const g = factors[0], G = levels(g), res = [];
      part(`Comparaison selon ${g}`);
      const rows = [];
      dvs.forEach(dv => {
        const r = test(g, dv);
        if (!r) return;
        const p = r.weak ? 'Effectifs faibles' : pv(r.p);
        res.push({ dv, r });
        const v = col(dv), x = col(g);
        if (num(dv)) {
          rows.push([`${dv} : médiane`, ...G.map(l => { const a = v.filter((y, i) => x[i] === l && y !== null).map(y => noriaParseNum(y)).filter(isFinite).sort((m, n) => m - n); if (!a.length) return '-'; const q = k => { const h = (a.length - 1) * k, i = Math.floor(h); return a[i] + (h - i) * ((a[i + 1] ?? a[i]) - a[i]); }; return `${fr(q(.5), 2)} [${fr(q(.25), 2)} - ${fr(q(.75), 2)}]`; }), p]);
        } else levels(dv).forEach((m, k) => rows.push([`${dv} : ${m}`, ...G.map(l => { const t = v.filter((y, i) => x[i] === l && y !== null), c = t.filter(y => y === m).length; return t.length ? `${c} (${fr(100 * c / t.length)} %)` : '-'; }), k ? '' : p]));
      });
      const sig = res.filter(o => !o.r.weak && o.r.p < .05).map(o => o.dv);
      if (rows.length) add(`Comparaison selon ${g}`, ['Paramètre', ...G, 'p'], rows, `compare les résultats selon ${g}. ${sig.length ? `Une différence statistiquement significative est observée pour : ${sig.join(', ')}.` : 'Aucune différence significative n’est observée.'}`);
      return html;
    }
    part('Facteurs associés');
    dvs.forEach(dv => {
      const res = factors.map(f => test(f, dv)).filter(Boolean);
      if (!res.length) return;
      const sig = res.filter(r => !r.weak && r.p < .05).map(r => r.f);
      if (bts) add(`Facteurs associés à ${dv}`, ['Facteur', 'Test', 'p', 'Conclusion'], res.map(r => [r.f, r.name, r.weak ? '-' : pv(r.p), r.weak ? 'Effectifs insuffisants' : r.p < .05 ? 'Significatif' : 'Non significatif']), `montre les associations avec ${dv} : ${sig.join(', ') || 'aucune association significative'}.`);
      else res.forEach(r => { sub(`${r.f} et ${dv}`); add(`${dv} selon ${r.f}`, r.head, r.rows, verdict(r) + (r.extra || '')); });
    });
    return html;
  }

  // Convertit l'aperçu en vrai fichier .docx
  function toDocx(d, rootEl) {
    const out = [], line = { style: 'single', size: 4, color: 'C7D2E5' };
    const walk = el => {
      const tag = el.tagName;
      if (tag === 'DIV') return [...el.children].forEach(walk);
      if (tag === 'TABLE') {
        out.push(new d.Table({ width: { size: 100, type: d.WidthType.PERCENTAGE }, rows: [...el.querySelectorAll('tr')].map((r, i) => new d.TableRow({ tableHeader: i === 0, cantSplit: true, children: [...r.children].map((c, j) => new d.TableCell({ shading: { fill: i === 0 ? '1F4E79' : i % 2 ? 'FFFFFF' : 'EEF3FA', type: 'clear', color: 'auto' }, borders: { top: line, bottom: line, left: line, right: line }, margins: { top: 60, bottom: 60, left: 100, right: 100 }, children: [new d.Paragraph({ alignment: j ? 'center' : 'left', children: [new d.TextRun({ text: c.textContent, bold: i === 0, color: i === 0 ? 'FFFFFF' : '111111', size: 20 })] })] })) })) }), new d.Paragraph(''));
        return;
      }
      const img = el.querySelector('img');
      if (img) {
        const data = Uint8Array.from(atob(img.getAttribute('src').split(',')[1]), c => c.charCodeAt(0));
        out.push(new d.Paragraph({ alignment: 'center', keepNext: true, children: [new d.ImageRun({ type: 'png', data, transformation: { width: 480, height: Math.round(Number(img.getAttribute('height') || 300) * 0.8) } })] }));
        return;
      }
      const cap = el.getAttribute('class') === 'cap';
      const heading = { H1: d.HeadingLevel.TITLE, H2: d.HeadingLevel.HEADING_1, H3: d.HeadingLevel.HEADING_2 }[tag];
      out.push(new d.Paragraph({ heading, alignment: cap || tag === 'H1' ? 'center' : tag === 'P' ? 'both' : 'left', keepNext: cap, spacing: { before: 120, after: 120 }, children: [new d.TextRun({ text: el.textContent, bold: cap })] }));
    };
    [...rootEl.children].forEach(walk);
    return new d.Document({ sections: [{ children: out }] });
  }
  if (typeof module !== 'undefined') module.exports.toDocx = toDocx;

  const anchor = $('descContainer');
  if (!anchor) return;
  const box = document.createElement('div');
  box.className = 'card';
  box.innerHTML = '<button class="btn btn-primary" id="plOpen" style="width:100%">Proposer mon plan de résultats — gratuit</button><div id="plPanel"></div>';
  anchor.parentElement.insertBefore(box, anchor);
  $('plOpen').onclick = () => {
    if (!DATA.length) return alert('Chargez d’abord vos données.');
    const usable = COLS.filter(v => !skip.test(plain(v.name)) && (v.type === 'num' || levels(v.name).length <= 8));
    const text = plain(val('noriaStudyTheme') + ' ' + val('noriaGeneralObjective') + ' ' + val('noriaSpecificObjectives'));
    const key = n => plain(n).replace(/[^a-z]/g, '').replace(/s$/, '');
    const twins = [];
    usable.forEach((v, i) => usable.slice(i + 1).forEach(o => { if (key(o.name) === key(v.name)) twins.push([v.name, o.name]); }));
    const said = n => { const k = key(n); return (k.length > 2 && text.includes(k)) || plain(n).replace(/valeur|total/g, ' ').split(/[^a-z]+/).some(w => w.length > 4 && text.includes(w.slice(0, 6))); };
    const after = text.split(/relation avec|en fonction de|association entre/).slice(1).join(' ');
    // La variable citée en premier après « en relation avec » l'emporte.
    const at = v => { const p = [after.indexOf(key(v.name)), key(v.name) === 'imc' ? after.indexOf('masse corporelle') : -1].filter(x => x >= 0 && key(v.name).length > 2); return p.length ? Math.min(...p) : Infinity; };
    const guess = usable.filter(v => v.type === 'cat' && at(v) < Infinity).sort((a, b) => at(a) - at(b))[0];
    const isNum = n => COLS.find(c => c.name === n).type === 'num';
    const found = usable.filter(v => said(v.name) && !socio.test(plain(v.name)) && !/^(imc|poid|taille)/.test(key(v.name)) && (v.type === 'num' || !usable.some(o => o.type === 'num' && key(o.name) === key(v.name)))).map(v => v.name);
    // Deux colonnes numériques proches : on demande, on ne devine pas.
    const doubt = twins.filter(t => t.every(n => found.includes(n) && isNum(n)));
    const sure = found.filter(n => !doubt.some(t => t.includes(n)));
    const goal0 = !found.length ? '' : guess ? 'compare' : /facteur|determinant|influenc|associ/.test(text) ? 'factors' : 'describe';
    const names = sure.concat(doubt.map(t => t.join(' ou '))).join(', ');
    const question = !goal0 ? 'Je n’ai pas compris votre thème. Ouvrez « Modifier » et répondez aux questions.' : goal0 === 'compare' ? `Voulez-vous voir si ${names} changent selon ${guess.name} ?` : goal0 === 'factors' ? `Voulez-vous chercher ce qui est lié à ${names} ?` : `Voulez-vous décrire ${names} et les autres variables ?`;
    const boxes_ = (cls, on) => usable.map(v => `<label style="display:inline-block;margin:2px 10px 2px 0"><input type="checkbox" class="${cls}" value="${esc(v.name)}" style="width:auto"${on.includes(v.name) ? ' checked' : ''}> ${esc(v.name)}</label>`).join('');
    $('plPanel').innerHTML = `<p><b>${esc(question)}</b></p>
      ${doubt.map((t, i) => `<p>Quelle colonne utiliser ? <select class="plPick" style="width:auto"><option value="">— Choisir —</option>${t.map(n => `<option>${esc(n)}</option>`).join('')}</select></p>`).join('')}
      <label>Niveau</label><select id="plMode"><option value="bts">BTS — très court</option><option value="licence">Licence — court</option><option value="master">Master — détaillé</option><option value="doctorat">Doctorat — complet</option></select>
      <button class="btn btn-primary" id="plGo">Oui, produire</button>
      <details id="plEdit"${goal0 ? '' : ' open'}><summary>Modifier</summary>
        <p><b>Que voulez-vous faire ?</b></p><select id="plGoal"><option value="">Je ne sais pas</option><option value="describe">Décrire seulement</option><option value="compare">Comparer des groupes</option><option value="factors">Chercher les liens</option></select>
        <p><b>Résultats à étudier</b></p>${boxes_('plDv', sure)}
        <p><b>Comparer selon</b> (si vous comparez des groupes)</p><select id="plBy"><option value="">— Choisir —</option>${usable.filter(v => v.type === 'cat').map(v => `<option${guess && v.name === guess.name ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
        <p><b>Colonnes à ignorer</b></p>${boxes_('plSkip', [])}
        <details><summary>Grands titres</summary>${usable.map(v => `<div>${esc(v.name)} <input class="plHead" data-v="${esc(v.name)}" value="${esc((root.noriaSectionOf && noriaSectionOf(v.name)) || 'Autres variables')}"></div>`).join('')}<button class="btn btn-secondary" id="plTitles">Proposer les titres avec l’IA (3 chimis)</button></details>
        <label>Rédaction</label><select id="plAI"><option value="">Sans IA (gratuit)</option><option value="1">Avec IA (chimis)</option></select>
      </details>
      ${twins.length ? `<details><summary>Colonnes qui se ressemblent (${twins.length})</summary>${twins.map((t, i) => `<div>${esc(t[0])} / ${esc(t[1])} <button class="btn btn-secondary plMerge" data-i="${i}">Fusionner</button> ${t.map(n => `<button class="btn btn-secondary plHide" data-v="${esc(n)}">Ignorer ${esc(n)}</button>`).join(' ')}</div>`).join('')}</details>` : ''}
      <p id="plMsg"></p><div id="plOut"></div>`;
    $('plGoal').value = goal0;
    const checked = cls => [...document.querySelectorAll('.' + cls)].filter(i => i.checked).map(i => i.value);
    document.querySelectorAll('.plHide').forEach(btn => { btn.onclick = () => {
      const n = btn.getAttribute('data-v');
      document.querySelectorAll('.plSkip').forEach(i => { if (i.value === n) i.checked = true; });
      btn.textContent = `${n} ignorée`;
    }; });
    document.querySelectorAll('.plMerge').forEach(btn => { btn.onclick = () => {
      const [a, b] = twins[Number(btn.getAttribute('data-i'))], x = col(a), y = col(b);
      const bad = x.filter((u, i) => u !== null && y[i] !== null && u !== y[i] && noriaParseNum(u) !== noriaParseNum(y[i])).length;
      if (bad) return alert(`Fusion impossible : ${bad} valeurs différentes. Ignorez l’une des deux colonnes.`);
      const name = `${a}_fusion`;
      if (COLS.some(c => c.name === name)) return;
      DATA.forEach((r, i) => { r[name] = x[i] ?? y[i] ?? ''; });
      COLS.push({ name, type: COLS.find(c => c.name === a).type });
      initDataUI();
      $('plOpen').onclick();
    }; });
    $('plTitles').onclick = async () => {
      const list = usable.map(v => v.name);
      if (!confirm('Les titres par IA coûtent 3 chimis. Continuer ?')) return;
      try {
        const res = await fetch('/.netlify/functions/autoGroup', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: JSON.stringify({ theme: val('noriaStudyTheme'), objectives: text, variables: list.map(n => ({ name: n, options: isNum(n) ? [] : levels(n) })) }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        const heads = [...document.querySelectorAll('.plHead')];
        data.groups.forEach(g => g.ids.forEach(i => heads.forEach(h => { if (h.getAttribute('data-v') === list[i]) h.value = g.title; })));
        $('plMsg').textContent = 'Titres proposés : vérifiez-les.';
      } catch (e) { $('plMsg').textContent = 'Titres non proposés : ' + e.message; }
    };
    $('plGo').onclick = async () => {
      const level = $('plMode').value, goal = $('plGoal').value, by = $('plBy').value, mode = level === 'master' || level === 'doctorat' ? 'detail' : 'court', useAI = !!$('plAI').value;
      const ignored = checked('plSkip'), picks = [...document.querySelectorAll('.plPick')].map(i => i.value);
      if (!goal) { $('plEdit').open = true; return alert('Ouvrez « Modifier » et dites ce que vous voulez faire.'); }
      if (picks.some((v, i) => !v && !doubt[i].some(n => ignored.includes(n) || checked('plDv').includes(n)))) return alert('Choisissez la colonne à utiliser.');
      const dvs = [...new Set(checked('plDv').concat(picks.filter(Boolean)))].filter(n => !ignored.includes(n) && (goal !== 'compare' || n !== by));
      if (goal !== 'describe' && !dvs.length) { $('plEdit').open = true; return alert('Cochez au moins un résultat à étudier.'); }
      if (goal === 'compare' && !by) { $('plEdit').open = true; return alert('Choisissez « Comparer selon ».'); }
      // La colonne non retenue d'un doute n'entre pas dans le document.
      const other = doubt.flat().filter(n => !dvs.includes(n));
      const rest = usable.map(v => v.name).filter(n => !dvs.includes(n) && !ignored.includes(n) && !other.includes(n) && !(goal === 'compare' && n === by));
      const factors = goal === 'compare' ? [by] : rest;
      const titles = Object.fromEntries(usable.map(v => [v.name, 'Autres variables']));
      document.querySelectorAll('.plHead').forEach(h => { titles[h.getAttribute('data-v')] = h.value.trim() || 'Autres variables'; });
      const left = ignored.concat(other).map(n => [n]);
      $('plOut').innerHTML = `<button class="btn btn-secondary" id="plDl">Télécharger pour Word</button><div id="plDoc" style="overflow-x:auto">${goal === 'compare' ? document_(dvs, factors, titles, level, goal, rest) : document_(dvs, rest, titles, level, goal)}</div>`;
      const html = () => $('plDoc').innerHTML.replace(/ contenteditable="true"/g, '');
      $('plDl').onclick = async () => {
        $('plDl').disabled = true;
        try {
          if (window.noriaLoadExportLibs) await window.noriaLoadExportLibs();
          const d = getDocxLib();
          if (!d) throw new Error('bibliothèque Word non chargée, vérifiez la connexion');
          const a = document.createElement('a');
          a.href = URL.createObjectURL(await d.Packer.toBlob(toDocx(d, $('plDoc'))));
          a.download = 'resultats.docx';
          a.click();
        } catch (e) { $('plMsg').textContent = 'Export Word impossible : ' + e.message; }
        $('plDl').disabled = false;
      };
      $('plMsg').textContent = left.length ? `Non incluses : ${left.map(l => l[0]).join(', ')}.` : '';
      if (!useAI) return;
      if (!signed()) { $('plMsg').textContent = 'Connectez-vous pour utiliser l’IA.'; return; }
      const blocks = [...$('plDoc').querySelectorAll('.bl')];
      const parts = Math.min(mode === 'detail' ? 6 : 5, blocks.length), rate = mode === 'detail' ? 2 : 1, size = Math.ceil(blocks.length / parts);
      const calls = Math.ceil(blocks.length / size);
      if (size > 12) { $('plMsg').textContent = 'Trop de tableaux pour l’IA : décochez des variables.'; return; }
      if (!confirm(`La rédaction IA coûte ${calls * rate} chimis. Continuer ?`)) return;
      $('plGo').disabled = true;
      let done = 0, error = '';
      try {
        const token = await window.auth.currentUser.getIdToken();
        for (let k = 0; k < blocks.length; k += size) {
          $('plMsg').textContent = `Rédaction de la partie ${k / size + 1} sur ${calls}…`;
          const items = blocks.slice(k, k + size).map((el, i) => ({ id: k + i, text: 'Grand titre : ' + heading(el) + '\n' + el.querySelector('b').textContent + '\n' + (el.getAttribute('data-d') || '') + '\n' + [...el.querySelectorAll('tr')].map(r => [...r.cells].map(x => x.textContent).join(' | ')).join('\n') + '\n' + el.querySelector('.it').textContent }));
          const res = await fetch('/.netlify/functions/writeResults', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ mode, level, theme: val('noriaStudyTheme'), items }) });
          if (!res.ok) { error = (await res.json().catch(() => ({}))).error || `Erreur serveur ${res.status}`; continue; }
          (await res.json()).items.forEach(x => { blocks[x.id].querySelector('.it').textContent += ' ' + x.text; done++; });
        }
      } catch (e) { error = e.message; }
      $('plMsg').textContent = (error ? `Problème : ${error} ` : '') + `${done} texte(s) rédigé(s) par l’IA sur ${blocks.length}. Les autres gardent la phrase automatique. Relisez avant d’exporter.`;
      $('plGo').disabled = false;
    };
  };
})(typeof window !== 'undefined' ? window : {});
