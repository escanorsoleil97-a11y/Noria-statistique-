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

  const table = (head, rows) => `<table border="1" cellpadding="4" style="border-collapse:collapse;width:100%"><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

  function document_(dv, factors) {
    let n = 0, fig = 0, html = '';
    const found = [], note = (f, test, p) => found.push([f, test, pv(p), p < .05 ? 'Association significative' : 'Non significative']);
    const figure = (name, rows) => {
      const c = document.createElement('canvas');
      c.width = 600; c.height = 40 * rows.length + 10;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.font = '14px Arial';
      rows.forEach((r, i) => { const w = 300 * r[1] / Math.max(...rows.map(o => o[1])), y = 10 + 40 * i; g.fillStyle = '#2563eb'; g.fillRect(200, y, w, 26); g.fillStyle = '#000'; g.fillText(String(r[0]).slice(0, 25), 5, y + 18); g.fillText(`${r[2]} %`, 206 + w, y + 18); });
      html += `<p><img width="600" height="${c.height}" src="${c.toDataURL('image/png')}" alt="Figure ${++fig}"></p><p><b>Figure ${fig} : Répartition selon ${esc(name)}</b></p>`;
    };
    const num = name => COLS.find(c => c.name === name).type === 'num';
    const add = (title, head, rows, text) => { n++; html += `<p><b>Tableau ${n} : ${esc(title)}</b></p>${table(head, rows)}<p><i>Interprétation :</i> Le tableau ${n} ${esc(text)}</p>`; };
    const describe = name => {
      if (num(name)) {
        const x = col(name).map(v => noriaParseNum(v)).filter(isFinite), m = x.reduce((a, b) => a + b, 0) / x.length;
        const sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1));
        add(`Description de ${name}`, ['n', 'Moyenne', 'Écart-type', 'Min', 'Max'], [[x.length, fr(m), fr(sd), fr(Math.min(...x)), fr(Math.max(...x))]], `montre une moyenne de ${fr(m)} ± ${fr(sd)} (n = ${x.length}).`);
      } else {
        const x = col(name).filter(v => v !== null), rows = levels(name).map(l => { const k = x.filter(v => v === l).length; return [l, k, fr(100 * k / x.length)]; });
        const top = rows.slice().sort((a, b) => b[1] - a[1])[0];
        add(`Répartition selon ${name}`, ['Modalité', 'n', '%'], rows, `montre que « ${top[0]} » est la modalité la plus fréquente (${top[2]} %, n = ${x.length}).`);
        if (rows.length >= 2 && rows.length <= 8) figure(name, rows);
      }
    };
    const cross = f => {
      const a = col(f), b = col(dv), pairs = a.map((v, i) => [v, b[i]]).filter(p => p[0] !== null && p[1] !== null);
      if (num(f) && num(dv)) {
        const xy = pairs.map(q => q.map(v => noriaParseNum(v))).filter(q => q.every(isFinite));
        if (xy.length < 4) return '';
        const c = spearman(xy.map(q => q[0]), xy.map(q => q[1]));
        if (!isFinite(c.rho)) return '';
        note(f, 'Spearman', c.p);
        add(`Corrélation entre ${f} et ${dv}`, ['n', 'rho', 'p'], [[c.n, fr(c.rho, 2), pv(c.p)]], `${c.p < .05 ? 'montre une corrélation statistiquement significative' : 'ne montre pas de corrélation significative'}.`);
        return;
      }
      if (num(f) || num(dv)) {
        const [g, y, gi, yi] = num(dv) ? [f, dv, 0, 1] : [dv, f, 1, 0];
        const groups = levels(g).map(l => ({ l, x: pairs.filter(p => p[gi] === l).map(p => noriaParseNum(p[yi])).filter(isFinite).sort((u, v) => u - v) })).filter(o => o.x.length);
        if (groups.length < 2 || groups.length > 8) return '';
        const q = (x, k) => { const h = (x.length - 1) * k, i = Math.floor(h); return x[i] + (h - i) * ((x[i + 1] ?? x[i]) - x[i]); };
        const p = kruskal(groups.map(o => o.x));
        note(f, groups.length === 2 ? 'Mann-Whitney' : 'Kruskal-Wallis', p);
        add(`${y} selon ${g}`, ['Groupe', 'n', 'Médiane', 'Q1 - Q3'], groups.map(o => [o.l, o.x.length, fr(q(o.x, .5)), `${fr(q(o.x, .25))} - ${fr(q(o.x, .75))}`]), `${p < .05 ? 'montre une différence statistiquement significative' : 'ne montre pas de différence significative'} (${groups.length === 2 ? 'Mann-Whitney' : 'Kruskal-Wallis'}, p ${p < .001 ? '' : '= '}${pv(p)}).`);
        return;
      }
      const L = levels(f).filter(l => pairs.some(p => p[0] === l)), D = levels(dv).filter(l => pairs.some(p => p[1] === l));
      if (L.length < 2 || D.length < 2 || L.length > 8 || D.length > 8) return '';
      const t = L.map(l => D.map(d => pairs.filter(p => p[0] === l && p[1] === d).length));
      let { p, weak } = chi2(t), test = 'Khi-deux';
      if (weak && t.length === 2 && D.length === 2) { p = fisher(t); weak = false; test = 'test exact de Fisher'; }
      if (!weak) note(f, test, p);
      let extra = '';
      if (t.length === 2 && D.length === 2) {
        const o = oddsRatio(t);
        extra = ` OR brut de « ${D[0]} » pour « ${L[0]} » contre « ${L[1]} » : ${fr(o.or, 2)} (IC à 95 % : ${fr(o.lo, 2)} - ${fr(o.hi, 2)})${o.fix ? ', avec correction d’une case nulle' : ''}.`;
      }
      const verdict = weak ? 'a des effectifs attendus trop faibles : le Khi-deux n’est pas fiable, regroupez des modalités ou utilisez le test exact.' : `${p < .05 ? 'montre une association statistiquement significative' : 'ne montre pas d’association significative'} (${test}, p ${p < .001 ? '' : '= '}${pv(p)}).`;
      add(`${dv} selon ${f}`, [f, ...D.map(d => `${d} n (%)`)], L.map((l, i) => { const s = t[i].reduce((u, v) => u + v, 0); return [l, ...t[i].map(k => `${k} (${fr(100 * k / s)})`)]; }), verdict + extra);
    };
    html += `<h1>${esc(val('noriaStudyTheme') || 'Résultats de l’étude')}</h1><p>Effectif : ${DATA.length}</p>`;
    const section = (title, names, fn) => { if (!names.length) return; html += `<h2>${esc(title)}</h2>`; names.forEach(x => { const msg = fn(x); if (msg) html += msg; }); };
    const soc = factors.filter(f => socio.test(plain(f)));
    section('Caractéristiques de la population', soc, describe);
    let rest = factors.filter(f => !soc.includes(f));
    (root.__statGroups || []).filter(g => g.containerId === 'descContainer').forEach(g => {
      const names = rest.filter(f => g.keys.includes(f));
      section(g.title, names, describe);
      rest = rest.filter(f => !names.includes(f));
    });
    section('Variables étudiées', rest, describe);
    section('Variable dépendante', [dv], describe);
    section(`Facteurs associés à : ${dv}`, factors, cross);
    if (found.length) add(`Synthèse des associations avec ${dv}`, ['Facteur', 'Test', 'p', 'Résultat'], found, 'résume les croisements. La conclusion sur chaque hypothèse reste à rédiger et valider par l’étudiant.');
    return html;
  }

  const anchor = $('descContainer');
  if (!anchor) return;
  const box = document.createElement('div');
  box.className = 'card';
  box.innerHTML = '<button class="btn btn-primary" id="plOpen" style="width:100%">Proposer mon plan de résultats — gratuit</button><div id="plPanel"></div>';
  anchor.parentElement.insertBefore(box, anchor);
  $('plOpen').onclick = () => {
    if (!DATA.length) return alert('Chargez d’abord vos données.');
    const c = candidates();
    if (!c.length) return alert('Aucune variable exploitable comme variable dépendante.');
    $('plPanel').innerHTML = `<label>Variable dépendante (à valider)</label><select id="plDv">${c.map(v => `<option value="${esc(v.name)}">${esc(v.name)} — ${esc(v.why)}</option>`).join('')}</select>
      <p>Variables à inclure :</p>${COLS.filter(v => !skip.test(plain(v.name)) && (v.type === 'num' || levels(v.name).length <= 8)).map(v => `<label style="display:block"><input type="checkbox" class="plVar" value="${esc(v.name)}" checked style="width:auto"> ${esc(v.name)}</label>`).join('')}
      <button class="btn btn-primary" id="plGo">Produire les résultats</button><div id="plOut"></div>`;
    $('plGo').onclick = () => {
      const dv = $('plDv').value;
      const factors = [...document.querySelectorAll('.plVar:checked')].map(i => i.value).filter(v => v !== dv);
      const html = document_(dv, factors);
      $('plOut').innerHTML = `<button class="btn btn-secondary" id="plDl">Télécharger pour Word</button><div style="overflow-x:auto">${html}</div>`;
      $('plDl').onclick = () => {
        const imgs = [];
        const body = html.replace(/data:image\/png;base64,([^"]+)/g, (_, d) => `file:///C:/fig${imgs.push(d)}.png`);
        const part = (type, loc, enc, data) => `--NORIA\r\nContent-Location: ${loc}\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: ${enc}\r\n\r\n${data}\r\n`;
        const mht = 'MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="NORIA"\r\n\r\n' +
          part('text/html; charset="utf-8"', 'file:///C:/doc.htm', '8bit', `<html><head><meta charset="utf-8"></head><body>${body.replace(/></g, '>\r\n<')}</body></html>`) +
          imgs.map((d, i) => part('image/png', `file:///C:/fig${i + 1}.png`, 'base64', d.match(/.{1,76}/g).join('\r\n'))).join('') + '--NORIA--';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([mht], { type: 'application/msword' }));
        a.download = 'resultats.doc';
        a.click();
      };
    };
  };
})(typeof window !== 'undefined' ? window : {});
