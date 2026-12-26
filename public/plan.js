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
  const socio = /(^|\b|_)(age|sexe|genre|profession|niveau d|instruction|revenu|situation|statut|residence|quartier|anciennete|religion)/;
  function rank(vars, text) {
    const words = [...new Set(plain(text).match(/[a-z]{4,}/g) || [])].map(w => w.slice(0, 6));
    return vars.filter(v => v.levels >= 2 && !skip.test(plain(v.name)) && !(v.type === 'cat' && v.levels > 8)).map(v => {
      const name = plain(v.name), hit = words.filter(w => name.includes(w));
      const first = hit.length ? Math.min(...hit.map(w => plain(text).indexOf(w))) : Infinity;
      const s = hit.length * 10 + (v.levels === 2 ? 3 : 0) - (socio.test(name) ? 20 : 0);
      return { name: v.name, s, first, why: (hit.length ? 'reprend des mots du thème ou de l’objectif' : 'aucun mot commun avec le thème : à vérifier') + (v.levels === 2 ? ', 2 modalités' : '') };
    }).sort((a, b) => b.s - a.s || a.first - b.first || a.name.localeCompare(b.name));
  }
  // Un score et ses questions ne s'expliquent pas entre eux ; sinon on garde le niveau, à défaut le score.
  function clean(dv, factors, meta) {
    let out = factors.filter(f => f !== dv);
    Object.values(meta || {}).forEach(m => {
      const family = [m.score, m.level, ...m.cols].filter(Boolean);
      if (family.includes(dv)) out = out.filter(f => !family.includes(f));
      else { const keep = [m.level, m.score].find(x => x && out.includes(x)); if (keep) out = out.filter(f => f === keep || !family.includes(f)); }
    });
    return out;
  }
  // Régression logistique (Newton). null = modèle impossible ou instable.
  function logistic(X, y) {
    const k = X[0].length; let b = Array(k).fill(0);
    for (let it = 0; it < 30; it++) {
      const g = Array(k).fill(0), H = Array.from({ length: k }, (_, i) => Array.from({ length: 2 * k }, (_, j) => j === k + i ? 1 : 0));
      X.forEach((x, n) => {
        const m = 1 / (1 + Math.exp(-x.reduce((t, v, i) => t + v * b[i], 0)));
        for (let i = 0; i < k; i++) { g[i] += x[i] * (y[n] - m); for (let j = 0; j < k; j++) H[i][j] += x[i] * x[j] * m * (1 - m); }
      });
      for (let i = 0; i < k; i++) {
        let r = i; for (let q = i + 1; q < k; q++) if (Math.abs(H[q][i]) > Math.abs(H[r][i])) r = q;
        [H[i], H[r]] = [H[r], H[i]];
        const d = H[i][i]; if (!(Math.abs(d) > 1e-9)) return null;
        H[i] = H[i].map(v => v / d);
        for (let q = 0; q < k; q++) if (q !== i) { const f = H[q][i]; H[q] = H[q].map((v, j) => v - f * H[i][j]); }
      }
      const V = H.map(r => r.slice(k)), step = V.map(r => r.reduce((t, v, j) => t + v * g[j], 0));
      b = b.map((v, i) => v + step[i]);
      if (Math.max(...step.map(Math.abs)) < 1e-7) return V.some((r, i) => !(r[i] > 0 && r[i] < 100)) ? null : { b, se: V.map((r, i) => Math.sqrt(r[i])) };
    }
    return null;
  }
  // « Évaluer les connaissances » devient « Évaluation des connaissances ».
  const NOUNS = { evaluer: 'Évaluation', determiner: 'Détermination', identifier: 'Identification', decrire: 'Description', comparer: 'Comparaison', analyser: 'Analyse', mesurer: 'Mesure', estimer: 'Estimation', rechercher: 'Recherche', etudier: 'Étude', explorer: 'Exploration', apprecier: 'Appréciation' };
  function heading_(text) {
    const t = String(text).trim().replace(/[.;:]+$/, ''), m = t.match(/^(\S+)\s+(les?|la|l[’'])\s*(.+)$/i);
    const noun = m && NOUNS[m[1].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()];
    if (!noun) return t;
    const art = m[2].toLowerCase(), de = art === 'les' ? 'des ' : art === 'le' ? 'du ' : art === 'la' ? 'de la ' : 'de l’';
    return `${noun} ${de}${m[3]}`;
  }
  // ---------- choix de la figure ----------
  const SCALES = [
    ['tres faible', 'faible', 'bas', 'moyen', 'modere', 'eleve', 'tres eleve'],
    ['tres mauvais', 'mauvais', 'insuffisant', 'faible', 'passable', 'moyen', 'assez bon', 'bon', 'tres bon', 'excellent'],
    ['jamais', 'rarement', 'parfois', 'souvent', 'toujours'],
    ['pas du tout d\'accord', 'pas d\'accord', 'neutre', 'd\'accord', 'tout a fait d\'accord'],
    ['aucun', 'non scolarise', 'primaire', 'secondaire', 'superieur', 'universitaire'],
    ['leger', 'modere', 'severe'],
    ['maigreur', 'normal', 'surpoids', 'obesite']
  ];
  // Position d'une classe numérique (« < 20 ans », « 20-30 », « 31 et plus »), null sinon.
  function bandKey(label) {
    const t = plain(label).trim().replace(/,(\d)/g, '.$1');
    let m;
    if ((m = t.match(/^(?:<=?|≤|moins de|inferieur a)\s*(\d+(?:\.\d+)?)/))) return +m[1] - 0.5;
    if ((m = t.match(/^(?:>=?|≥|plus de|superieur a)\s*(\d+(?:\.\d+)?)/))) return +m[1] + 0.5;
    if ((m = t.match(/^(\d+(?:\.\d+)?)\s*(?:ans|mois)?\s*(?:\+|et plus|ou plus)/))) return +m[1] + 0.5;
    if ((m = t.match(/^[\[\]]?\s*(\d+(?:\.\d+)?)\s*(?:ans|mois)?\s*(?:$|-|–|a\s|;|enfants?$|fois$)/))) return +m[1];
    return null;
  }
  // Dans une série de tranches, « Gratuit » ou « à pied » valent zéro ; les non-réponses vont à la fin.
  function bandKeys(labels) {
    const keys = labels.map(l => { const t = plain(l).trim(); return /^(gratuit|rien|pieton|a pied|0 fcfa)$/.test(t) ? -1 : /^(refus|ne sait pas|nsp|non precise|sans reponse)$/.test(t) ? 1e12 : bandKey(l); });
    return keys.every(k => k !== null) && keys.filter(k => k >= 0 && k < 1e12).length >= 2 ? keys : null;
  }
  // rows = [[modalité, effectif, %]] ; order = ordre imposé (classes calculées par Noria).
  function chartPlan(rows, order) {
    let sorted = null;
    if (order) sorted = [...rows].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    else if (bandKeys(rows.map(r => r[0]))) { const k = bandKeys(rows.map(r => r[0])); sorted = rows.map((r, i) => [r, k[i]]).sort((a, b) => a[1] - b[1]).map(q => q[0]); }
    else {
      const word = r => plain(r[0]).replace(/’/g, "'").trim();
      const scale = SCALES.find(sc => rows.every(r => sc.includes(word(r))));
      if (scale) sorted = [...rows].sort((a, b) => scale.indexOf(word(a)) - scale.indexOf(word(b)));
    }
    if (rows.length === 2) return { kind: 'donut', rows: sorted || rows };
    if (sorted) return { kind: rows.length <= 5 ? 'columns' : 'bars', rows: sorted };
    return { kind: 'bars', rows: [...rows].sort((a, b) => b[1] - a[1]) };
  }
  // Classes d'un histogramme : une par valeur entière si l'étendue est petite, sinon largeur « ronde ».
  function bins(x) {
    const min = Math.min(...x), max = Math.max(...x), txt = v => String(Math.round(v * 1000) / 1000).replace('.', ',');
    if (x.every(Number.isInteger) && max - min <= 12) return Array.from({ length: max - min + 1 }, (_, i) => ({ label: String(min + i), n: x.filter(v => v === min + i).length }));
    const raw = (max - min || 1) / Math.min(10, Math.ceil(Math.log2(x.length) + 1)), p = 10 ** Math.floor(Math.log10(raw));
    let w = [1, 2, 5, 10].find(k => k * p >= raw) * p;
    if (x.every(Number.isInteger)) w = Math.max(1, Math.round(w));
    const start = Math.floor(min / w) * w, count = Math.max(1, Math.ceil((max - start) / w - 1e-9));
    const out = Array.from({ length: count }, (_, i) => ({ label: `${txt(start + i * w)}-${txt(start + (i + 1) * w)}`, n: 0 }));
    x.forEach(v => out[Math.min(count - 1, Math.floor((v - start) / w + 1e-9))].n++);
    return out;
  }
  // Mélange la couleur choisie avec du blanc (une seule teinte par figure).
  const tint = (hex, k) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.substr(i, 2), 16) * (1 - k) + 255 * k).toString(16).padStart(2, '0')).join('');

  // Réponses écrites de plusieurs façons (oui, Oui, OUI) : table « écriture → forme retenue », null si rien à réunir.
  function variants(values) {
    const groups = {};
    values.forEach(v => { const k = String(v).trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr'); const g = groups[k] || (groups[k] = {}); g[v] = (g[v] || 0) + 1; });
    const map = {}, found = [];
    Object.entries(groups).forEach(([k, g]) => {
      const forms = Object.keys(g).sort((a, b) => g[b] - g[a]);
      if (forms.length < 2) return;
      const keep = k === 'oui' ? 'Oui' : k === 'non' ? 'Non' : forms[0];
      forms.forEach(f => { map[f] = keep; });
      found.push(`${forms.map(f => `« ${f} » (${g[f]})`).join(', ')} → « ${keep} »`);
    });
    return found.length ? { map, found } : null;
  }

  // Texte blanc ou noir selon la couleur choisie.
  const colors = () => {
    const get = (k, d) => { try { const v = root.localStorage.getItem(k); return /^#[0-9a-f]{6}$/i.test(v) ? v : d; } catch (e) { return d; } };
    const head = get('noriaTableColor', '#1f4e79'), bar = get('noriaFigureColor', '#1f4e79'), n = parseInt(head.slice(1), 16);
    return { head, bar, text: (n >> 16) * 0.299 + (n >> 8 & 255) * 0.587 + (n & 255) * 0.114 > 150 ? '#111111' : '#ffffff' };
  };
  if (typeof module !== 'undefined') module.exports = { variants, chartPlan, bandKey, bins, heading_, logistic, clean, chiP, chi2, kruskal, oddsRatio, rank, fisher, spearman };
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
  // ---------- assistance au choix de la variable dépendante ----------
  // L'IA propose, le serveur vérifie, l'utilisateur valide. Rien n'est appliqué
  // ni présélectionné sans son accord ; aucun choix par mots-clés.
  const missingPct = n => DATA.length ? Math.round(1000 * col(n).filter(v => v === null).length / DATA.length) / 10 : 0;
  async function suggest(context) {
    if (!(window.auth && window.auth.currentUser)) throw new Error('Connectez-vous pour utiliser l’assistance IA. Vous pouvez aussi choisir la variable vous-même.');
    if (!val('noriaStudyTheme') && !val('study_theme')) throw new Error('Renseignez d’abord le thème de l’étude.');
    const varsExactes = COLS.map((c, i) => `${i + 1}. "${c.name}" [${c.type === 'num' ? 'quantitative' : 'qualitative'}] — ${c.type === 'num' ? 'valeurs numériques' : levels(c.name).length + ' modalités'}, ${missingPct(c.name).toFixed(1)}% manquants`).join('\n');
    const res = await fetch('/.netlify/functions/suggestVariable', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: JSON.stringify({ theme: val('noriaStudyTheme') || val('study_theme'), generalObjective: val('noriaGeneralObjective'), specificObjectives: val('noriaSpecificObjectives'), context, needType: 'any', varsExactes, variableNames: COLS.map(c => c.name) }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || 'Assistance IA indisponible. Choisissez la variable vous-même.');
    return data;
  }
  // Texte de la proposition (tout ce qui vient de l'IA ou des données est échappé)
  const explain = d => {
    const title = d.variable_dependante ? `Proposition à valider : ${d.variable_dependante}` : d.statut === 'aucune' ? 'Aucune variable de votre base ne semble mesurer le phénomène étudié' : 'Pas de proposition';
    const notes = (d.avertissements || []).concat(d.variable_dependante && d.confiance !== 'elevee' ? ['Proposition incertaine : vérifiez-la avec votre encadreur.'] : []);
    return `<strong>${esc(title)}</strong><br>${esc(d.justification || '')}${notes.map(n => `<br>⚠️ ${esc(n)}`).join('')}`;
  };

  root.aiChoixVariableDependante = async ctx => {
    if (typeof DATA === 'undefined' || !DATA.length) return alert('Chargez d’abord vos données.');
    const biv = ctx === 'biv', id = s => $((biv ? 'aiChoixBiv' : 'aiChoixReg') + s);
    const btn = $(biv ? 'btnAideChoixBiv' : 'btnAideChoixReg'), sel = $(biv ? 'rowVarSelect' : 'regDepVar');
    const bloc = $(biv ? 'aiChoixBlocBiv' : 'aiChoixBlocReg'), text = id('Justif'), pill = id('VD'), list = id('VI');
    bloc.style.display = 'block'; pill.style.display = 'none'; list.innerHTML = '';
    text.innerHTML = '⏳ L’IA lit le thème, les objectifs et les variables…';
    if (btn) btn.disabled = true;
    try {
      const d = await suggest(biv ? 'biv' : 'reg'), vd = d.variable_dependante, vis = d.variables_independantes_suggerees || [];
      text.innerHTML = explain(d);
      if (vd) {
        list.innerHTML = vis.map(v => `<span class="vi-tag">${esc(v)}</span>`).join('') + '<div style="margin-top:8px"><button type="button" class="btn btn-primary noriaUseVD">✅ Utiliser cette variable</button></div>';
        list.querySelector('.noriaUseVD').onclick = ev => {
          if (![...sel.options].some(o => o.value === vd)) return alert('Cette variable n’est plus dans la liste. Relancez l’assistance.');
          window.NORIA_VD = vd; sel.value = vd; sel.dispatchEvent(new Event('change', { bubbles: true }));
          ev.target.textContent = 'Variable appliquée';
          ev.target.disabled = true;
          if (vis.length) setTimeout(() => document.querySelectorAll((biv ? '#colVarList' : '#regIndepVarList') + ' input[type="checkbox"]').forEach(cb => { cb.checked = cb.value !== vd && vis.includes(cb.value); }), 300);
        };
      }
    } catch (e) { text.textContent = e.message; }
    if (btn) btn.disabled = false;
  };

  // Onglet Méthodologie : même principe (l'IA propose, l'étudiant valide), en mots simples.
  root.proposeNoriaTargets = async () => {
    const out = $('noriaTargetProposal');
    if (typeof DATA === 'undefined' || !DATA.length) { out.textContent = 'Importez d’abord votre fichier.'; return; }
    out.textContent = '⏳ Noria cherche la variable à étudier…';
    try {
      const d = await suggest('biv'), vd = d.variable_dependante;
      const why = esc(d.justification || ''), notes = (d.avertissements || []).map(n => `<br>⚠️ ${esc(n)}`).join('');
      if (!vd) {
        out.innerHTML = `<b>${d.statut === 'aucune' ? 'Noria n’a pas trouvé la bonne variable dans votre fichier.' : 'Noria ne peut pas proposer pour le moment.'}</b><br>${why}<br>Choisissez vous-même dans « Variable à étudier » ci-dessous, ou demandez à votre encadreur.`;
        return;
      }
      out.innerHTML = `<b>Voulez-vous étudier : ${esc(vd)} ?</b><br>${why}${notes}${d.confiance !== 'elevee' ? '<br>⚠️ Noria n’est pas sûr : vérifiez avec votre encadreur.' : ''}<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn btn-primary" id="mtYes">Oui, c’est ça</button><button type="button" class="btn btn-secondary" id="mtNo">Non, je choisis moi-même</button></div>`;
      $('mtYes').onclick = () => {
        const y = $('nmaY');
        if (!y || ![...y.options].some(o => o.value === vd)) { out.textContent = 'Cette variable n’est plus dans votre fichier. Recommencez.'; return; }
        y.value = vd; window.NORIA_VD = vd; y.dispatchEvent(new Event('change', { bubbles: true }));
        out.innerHTML = `✅ Variable à étudier : <b>${esc(vd)}</b>. Cliquez sur « Valider le cadrage et continuer ».`;
      };
      $('mtNo').onclick = () => { out.textContent = 'D’accord. Choisissez dans « Variable à étudier » ci-dessous.'; if ($('nmaY')) $('nmaY').focus(); };
    } catch (e) { out.textContent = e.message; }
  };

  // Aucune analyse tant que la variable à étudier n'est pas choisie.
  [['runBivariateAnalyses', 'rowVarSelect'], ['runRegression', 'regDepVar']].forEach(([fn, id]) => {
    const run = root[fn];
    if (typeof run !== 'function') return;
    root[fn] = function () {
      const sel = $(id);
      if (sel && sel.options.length && !sel.value) { alert('Choisissez d’abord la variable à étudier.'); sel.focus(); return; }
      return run.apply(this, arguments);
    };
  });

  const signed = () => !!(window.auth && window.auth.currentUser);
  const heading = el => { while (el && el.tagName !== 'H2') el = el.previousElementSibling; return el ? el.textContent : ''; };
  const TD = 'border:1px solid #c7d2e5;padding:5px 8px;color:#111;';
  const table = (head, rows) => `<table style="border-collapse:collapse;width:100%"><tr>${head.map(h => `<th style="${TD}background:${colors().head};color:${colors().text}">${esc(h)}</th>`).join('')}</tr>${rows.map((r, i) => `<tr>${r.map((c, j) => `<td style="${TD}background:${i % 2 ? '#eef3fa' : '#fff'};text-align:${j ? 'center' : 'left'}">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

  // ---------- références, discussion et conclusion ----------
  const extractRefs = text => {
    const lines = String(text || '').split('\n').map(l => l.trim());
    let start = -1;
    lines.forEach((l, i) => { if (/^([\divx]+[.)]?\s*)?(r[ée]f[ée]rences?( bibliographiques?)?|bibliographie)\s*:?$/i.test(l)) start = i; });
    if (start < 0) return [];
    const out = [];
    for (const l of lines.slice(start + 1)) { if (/^([\divx]+[.)]?\s*)?annexes?\b/i.test(l)) break; if (l.length > 25) out.push(l); }
    return out.slice(0, 60);
  };
  const refList = () => (($('plRefs') || {}).value || '').split('\n').map(l => l.trim()).filter(Boolean);
  function refsUI() {
    if ($('plRefs') || !$('plGo')) return;
    const known = (root._discReferences && root._discReferences.length ? root._discReferences : extractRefs(root.__noriaDocText));
    $('plGo').insertAdjacentHTML('beforebegin', `<style>@keyframes plIn{0%{transform:translateX(-8px);opacity:0}100%{transform:none;opacity:1}}@media (prefers-reduced-motion:reduce){#plRefMsg{animation:none!important}}</style><div style="margin:12px 0"><p id="plRefMsg" role="status" style="padding:10px;border-radius:8px;font-weight:600;animation:plIn .5s ease-out 1"></p><label for="plRefs">Vos références (une par ligne). Vérifiez-les : elles seront citées telles quelles.</label><textarea id="plRefs" rows="4" style="width:100%">${esc(known.join('\n'))}</textarea></div>`);
    const sheets = Object.values(root.__noriaScores || {}).length || !root.noriaScoreSheet ? [] : root.noriaScoreSheet();
    const card = s => {
      const box = document.createElement('div');
      box.style.cssText = 'border:1px solid #93c5fd;border-radius:8px;padding:10px;margin:12px 0';
      box.innerHTML = `<b>Score possible : ${esc(s.type)}</b><p>Questions : ${esc(s.cols.join(' ; '))}</p><p>Barème proposé : ${esc(s.scale)}. Notez à l’envers les questions négatives.</p><p></p><label>Seuil « bon » (score égal ou supérieur), selon votre protocole. Vide : pas de classes. <input type="text" inputmode="decimal" placeholder="ex. 70%" value="${esc(s.cut || '')}" style="width:90px"></label>${s.faults.length ? `<p>Fautes probables : ${esc(s.faults.map(f => f.text).join(', '))}</p>` : ''}<button type="button">Préparer ce score</button>`;
      box.querySelector('button').onclick = () => { root.__noriaCut = box.querySelector('input').value; root.noriaPrepareScore(s.cols, /^connaissances/.test(s.type) ? 'connaissances' : s.type, s.nom, s.inv, s.key); };
      $('plGo').before(box);
    };
    sheets.forEach(card);
    if (root.noriaQuestions && !Object.values(root.__noriaScores || {}).length) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Aide de l’IA pour le score (gratuit)';
      $('plGo').before(b);
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'Analyse en cours…';
        try {
          const res = await fetch('/.netlify/functions/scoreSheet', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: JSON.stringify({ theme: val('noriaStudyTheme'), objectives: val('noriaSpecificObjectives'), variables: root.noriaQuestions() }) });
          const d = await res.json().catch(() => ({}));
          if (!res.ok || !d.scores) throw new Error(d.error || `erreur ${res.status}`);
          d.scores.forEach(x => card({ type: x.type, nom: x.nom, cols: x.questions, inv: x.negatives, key: x.corrige, cut: x.seuil ? `${x.seuil}%` : '', faults: [], scale: `${x.raison} Barème à confirmer.${Object.keys(x.corrige || {}).length ? ' Corrigé proposé par l’IA : vérifiez chaque question.' : ''}${x.seuil ? ' Seuil proposé par l’IA, à confirmer avec votre protocole.' : ''}` }));
          b.textContent = d.scores.length ? 'Propositions de l’IA affichées : à vérifier' : 'L’IA ne propose aucun score';
        } catch (e) { b.disabled = false; b.textContent = `IA indisponible (${e.message}). Réessayer`; }
      };
    }
    const show = () => { const n = refList().length, m = $('plRefMsg'); m.textContent = n ? `${n} référence(s) prête(s).` : 'Aucune référence : la discussion sera rédigée sans citations. Collez-les ci-dessous ou continuez sans.'; m.style.background = n ? '#dcfce7' : '#fee2e2'; m.style.color = n ? '#166534' : '#991b1b';
      const bad = refList().filter(r => !/\((19|20)\d\d[a-z]?\)|\(s\. ?d\.\)/.test(r) || /^\(/.test(r));
      if (bad.length) { m.textContent += ` À compléter (auteur ou année) : ${bad.map(r => r.slice(0, 40)).join(' ; ')}`; m.style.background = '#fee2e2'; m.style.color = '#991b1b'; } };
    $('plRefs').oninput = show; show();
    if (val('noriaSpecificObjectives').split(/[\n.;]+/).filter(t => /associ|facteurs|déterminants|lien|influen/i.test(t)).length > 1) $('plRefMsg').insertAdjacentHTML('beforebegin', '<p style="padding:10px;border-radius:8px;background:#fef3c7;color:#92400e;font-weight:600">Vos objectifs semblent viser plusieurs variables dépendantes : mettez un objectif par ligne et choisissez une colonne pour chacun.</p>');
  }
  const clean_ = t => String(t).replace(/\*\*|__|`/g, '');
  const toHtml = t => clean_(t).split('\n').map(l => l.trim()).filter(Boolean).map(l => /^#+\s/.test(l) ? `<h3>${esc(l.replace(/^#+\s*/, ''))}</h3>` : `<p>${esc(l)}</p>`).join('');
  async function writeSections(token, level, refs) {
    const doc = $('plDoc'), blocks = [...doc.querySelectorAll('.bl')];
    const textOf = b => [b.querySelector('.cap'), ...b.querySelectorAll('tr'), b.querySelector('.it')].filter(Boolean).map(e => e.tagName === 'TR' ? [...e.cells].map(c => c.textContent).join(' | ') : e.textContent).concat(b.getAttribute('data-d') || []).join('\n');
    const results = [...blocks.filter(b => /Synthèse|ajustée/.test(b.textContent)), ...blocks.filter(b => !/Synthèse|ajustée/.test(b.textContent))].map(textOf).join('\n\n');
    const theme = val('noriaStudyTheme');
    const [profile, dp, dmin, dmax, cp, cmin, cmax, reco] = { bts: ['bts', 3, 200, 300, 2, 150, 250, 3], licence: ['licence', 4, 350, 500, 3, 200, 300, 4], doctorat: ['doctorat', 7, 800, 1100, 5, 500, 700, 6] }[level] || ['master', 6, 600, 900, 4, 300, 450, 5];
    refs = [...refs].sort((a, b) => a.localeCompare(b, 'fr'));
    const ask = async body => {
      const res = await fetch('/.netlify/functions/generateAcademicText', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || d.error || !d.text) throw new Error(d.message || d.error || `Erreur serveur ${res.status}`);
      return d.text;
    };
    const discussion = await ask({ textType: 'discussion', theme, objectif: val('noriaGeneralObjective'), results: results.slice(0, 6000), paras: dp, wMin: dmin, wMax: dmax, profile, structureLabel: 'Rappel des résultats clés, comparaison avec la littérature, limites, implications', hasRefs: refs.length > 0, refStyle: 'apa', references: refs });
    doc.insertAdjacentHTML('beforeend', `<h2>Discussion</h2>${toHtml(discussion)}`);
    const conclusion = await ask({ textType: 'conclusion', theme, results: results.slice(0, 4000), discussionText: clean_(discussion).slice(0, 1200), paras: cp, wMin: cmin, wMax: cmax, recoCount: reco, recoTarget: 'auto', profile, structureLabel: 'Synthèse, réponse à la problématique, recommandations numérotées, perspectives' });
    doc.insertAdjacentHTML('beforeend', `<h2>Conclusion et recommandations</h2>${toHtml(conclusion)}`);
    if (refs.length) doc.insertAdjacentHTML('beforeend', `<h2>Références bibliographiques</h2>${refs.map(r => `<p class="ref" style="padding-left:1.27cm;text-indent:-1.27cm">${esc(r)}</p>`).join('')}`);
  }
  root.__plExtractRefs = extractRefs;

  function document_(dv, factors, titles, level, objs) {
    const bts = level === 'bts', long = level === 'master' || level === 'doctorat';
    let n = 0, fig = 0, h2 = 0, h3 = 0, html = '';
    const num = name => COLS.find(c => c.name === name).type === 'num';
    const part = t => { h3 = 0; html += `<h2 contenteditable="true">${++h2}. ${esc(t)}</h2>`; };
    const sub = t => { html += `<h3 contenteditable="true">${h2}.${++h3}. ${esc(t)}</h3>`; };
    const sentence = (kind, k, text) => `<p><span class="it" contenteditable="true">${kind} ${k} ${esc(text)}</span></p>`;
    const add = (title, head, rows, text) => { n++; html += `<div class="bl">${sentence('Le tableau', n, text)}<p class="cap"><b>Tableau ${n} : ${esc(title)}</b></p>${table(head, rows)}</div>`; };
    const canvas = h => {
      const c = document.createElement('canvas');
      c.width = 600; c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, 600, h); g.font = '18px Arial';
      return [c, g];
    };
    // Coupe un libellé en lignes qui tiennent dans la largeur (3 au plus).
    const wrap = (g, text, width) => {
      const out = [''];
      String(text).split(/\s+/).forEach(word => {
        const k = out.length - 1, next = out[k] ? `${out[k]} ${word}` : word;
        if (!out[k] || g.measureText(next).width <= width) out[k] = next; else out.push(word);
      });
      const cut = t => { let u = t; while (u.length > 1 && g.measureText(u + '…').width > width) u = u.slice(0, -1); return u === t ? t : u + '…'; };
      if (out.length > 3) out.splice(2, out.length - 2, out.slice(2).join(' '));
      return out.map(cut);
    };
    const lines = (g, list, x, y) => list.forEach((t, i) => g.fillText(t, x, y + 19 * i));
    const place = (c, title, data, text) => {
      html += `<div class="bl" data-d="${esc(data)}"><p><img width="600" height="${c.height}" src="${c.toDataURL('image/png')}" alt="${esc(title)}"></p><p class="cap"><b>Figure ${++fig} : ${esc(title)}</b></p>${sentence('La figure', fig, text)}</div>`;
    };
    const draw = {
      donut(rows) {
        const [c, g] = canvas(170), total = rows.reduce((a, r) => a + r[1], 0), tones = [colors().bar, tint(colors().bar, 0.6)];
        let a = -Math.PI / 2;
        rows.forEach((r, i) => {
          const b = a + 2 * Math.PI * r[1] / total;
          g.beginPath(); g.arc(130, 85, 80, a, b); g.arc(130, 85, 40, b, a, true); g.closePath();
          g.fillStyle = tones[i]; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); a = b;
          const y = 45 + 55 * i;
          g.fillRect(250, y, 18, 18); g.fillStyle = '#111';
          g.fillText(`${wrap(g, r[0], 180)[0]} : ${r[1]} (${r[2]} %)`, 278, y + 15);
        });
        return c;
      },
      bars(rows) {
        const [c, g] = canvas(36 * rows.length + 8), max = Math.max(...rows.map(r => r[1]));
        rows.forEach((r, i) => {
          const w = 220 * r[1] / max, y = 6 + 36 * i, name = wrap(g, r[0], 230);
          g.fillStyle = colors().bar; g.fillRect(250, y + 5, w, 22);
          g.fillStyle = '#111';
          g.font = `${name.length > 1 ? 15 : 18}px Arial`;
          name.slice(0, 2).forEach((t, k) => g.fillText(t, 8, name.length > 1 ? y + 13 + 16 * k : y + 22));
          g.font = '18px Arial'; g.fillText(`${r[1]} (${r[2]} %)`, 256 + w, y + 22);
        });
        return c;
      },
      // series = [{ name, values: [[effectif, %]] }] ; une série = barres simples, deux = barres groupées.
      columns(labels, series) {
        const [c, g] = canvas(240), max = Math.max(...series.flatMap(q => q.values.map(v => v[0]))), slot = 580 / labels.length, base = 190;
        const tones = [colors().bar, tint(colors().bar, 0.6)], top = series.length > 1 ? 40 : 14;
        const w = Math.min(64, slot * 0.8 / series.length);
        g.textAlign = 'center';
        labels.forEach((label, i) => {
          const mid = 10 + slot * (i + 0.5);
          series.forEach((q, j) => {
            const [n, pct] = q.values[i], h = max ? (base - top - 30) * n / max : 0, x = mid + (j - series.length / 2) * w;
            g.fillStyle = tones[j]; g.fillRect(x + 1, base - h, w - 2, h);
            g.fillStyle = '#111';
            if (pct !== null) { g.font = `${w < 44 ? 12 : 16}px Arial`; g.fillText(String(n), x + w / 2, base - h - 19); g.fillText(`(${pct} %)`, x + w / 2, base - h - 4); }
            else { g.font = '15px Arial'; g.fillText(String(n), x + w / 2, base - h - 5); }
          });
          g.font = `${labels.length > 6 ? 12 : 16}px Arial`; g.fillStyle = '#111';
          lines(g, wrap(g, label, slot - 4), mid, base + 18);
        });
        g.strokeStyle = '#666'; g.lineWidth = 1; g.beginPath(); g.moveTo(10, base); g.lineTo(590, base); g.stroke();
        if (series.length > 1) {
          g.textAlign = 'left'; g.font = '13px Arial';
          series.forEach((q, j) => { const x = 20 + 290 * j; g.fillStyle = tones[j]; g.fillRect(x, 8, 14, 14); g.fillStyle = '#111'; g.fillText(wrap(g, q.name, 250)[0], x + 20, 20); });
        }
        return c;
      }
    };
    // La figure dépend de la variable : 2 modalités, ordonnées ou non.
    const figure = (name, title, rows, text) => {
      const plan = chartPlan(rows, (root.__classOrder || {})[name]);
      const c = plan.kind === 'columns' ? draw.columns(plan.rows.map(r => r[0]), [{ values: plan.rows.map(r => [r[1], r[2]]) }]) : draw[plan.kind](plan.rows);
      place(c, title, plan.rows.map(r => r.join(' | ')).join(' ; '), text);
    };
    const histogram = name => {
      const x = col(name).map(v => noriaParseNum(v)).filter(isFinite);
      if (!x.length) { html += `<p>${esc(name)} : aucune valeur exploitable.</p>`; return; }
      const q = stats(name), h = bins(x);
      place(draw.columns(h.map(b => b.label), [{ values: h.map(b => [b.n, h.length <= 8 ? fr(100 * b.n / x.length) : null]) }]), `Distribution de ${name}`, h.map(b => `${b.label} : ${b.n}`).join(' ; '), `montre une moyenne de ${fr(q.m)} ± ${fr(q.sd)} (minimum ${fr(q.min)}, maximum ${fr(q.max)}, N = ${q.n}).`);
    };
    const freq = name => { const x = col(name).filter(v => v !== null); return { total: x.length, rows: levels(name).map(l => { const k = x.filter(v => v === l).length; return [l, k, fr(100 * k / x.length)]; }) }; };
    const stats = name => { const x = col(name).map(v => noriaParseNum(v)).filter(isFinite), m = x.reduce((a, b) => a + b, 0) / x.length; return { n: x.length, m, sd: Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1)), min: Math.min(...x), max: Math.max(...x) }; };
    const main = rows => { const k = Math.max(...rows.map(r => r[1])), t = rows.filter(r => r[1] === k); return t.length > 1 ? `des effectifs égaux pour ${t.map(r => `« ${r[0]} »`).join(' et ')} (${t[0][2]} % chacun)` : `une prédominance de « ${t[0][0]} » (${t[0][2]} %)`; };
    // Une variable = un tableau OU une figure, jamais les deux.
    const describe = name => {
      sub(name);
      if (num(name)) return histogram(name);
      const f = freq(name);
      if (f.rows.length >= 2 && f.rows.length <= 8) figure(name, `Répartition selon ${name}`, f.rows, `montre ${main(f.rows)} (N = ${f.total}).`);
      else add(`Répartition selon ${name}`, ['Modalité', 'Effectif', 'Pourcentage'], f.rows.concat([['Total', f.total, '100,0']]), `montre ${main(f.rows)}.`);
    };
    // Au moins 3 questions Oui/Non dans une section : un seul tableau au lieu d'un anneau par question.
    const yesNo = v => !num(v) && levels(v).map(l => l.toLocaleLowerCase('fr')).sort().join('|') === 'non|oui';
    const yesNoTable = names => {
      const items = names.map(v => { const f = freq(v), get = w => f.rows.find(r => r[0].toLocaleLowerCase('fr') === w); return { v, total: f.total, yes: get('oui'), no: get('non') }; });
      const share = o => o.yes[1] / o.total, sorted = [...items].sort((a, b) => share(b) - share(a)), hi = sorted[0], lo = sorted[sorted.length - 1];
      add('Réponses aux questions Oui/Non', ['Question', 'N', 'Oui n (%)', 'Non n (%)'], items.map(o => [o.v, o.total, `${o.yes[1]} (${o.yes[2]})`, `${o.no[1]} (${o.no[2]})`]), `regroupe ${items.length} questions. La réponse « Oui » va de ${lo.yes[2]} % (${lo.v}) à ${hi.yes[2]} % (${hi.v}).`);
    };
    // Un seul tableau récapitulatif pour les caractéristiques de la population.
    // Exception : les variables ordonnées (âge, niveau) de 3 à 5 classes sont montrées en barres verticales.
    const profile = names => {
      const ordered = names.filter(v => !num(v) && levels(v).length >= 3 && chartPlan(freq(v).rows, (root.__classOrder || {})[v]).kind === 'columns');
      const rows = [], msg = [];
      names = names.filter(v => !ordered.includes(v));
      names.forEach(v => {
        if (num(v)) { const q = stats(v); rows.push([v, 'Moyenne ± écart-type', `${fr(q.m)} ± ${fr(q.sd)}`, '-']); msg.push(`${v} : moyenne ${fr(q.m)}`); return; }
        const f = freq(v); f.rows.forEach((r, i) => rows.push([i ? '' : v, r[0], r[1], r[2]]));
        const top = f.rows.slice().sort((a, b) => b[1] - a[1])[0]; msg.push(`${v} : « ${top[0]} » (${top[2]} %)`);
      });
      if (rows.length) add('Caractéristiques de la population', ['Variable', 'Modalité', 'Effectif', '%'], rows, `présente le profil des ${DATA.length} participants. ${msg.join(' ; ')}.`);
      ordered.forEach(v => { const f = freq(v); figure(v, `Répartition selon ${v}`, f.rows, `montre ${main(f.rows)} (N = ${f.total}).`); });
    };
    // Croisement d'un facteur avec la variable dépendante
    const test = f => {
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
      const head = [f, ...D.map(d => `${d} n (%)`)];
      const rows = L.map((l, i) => { const s = t[i].reduce((u, v) => u + v, 0); return [l, ...t[i].map(k => `${k} (${fr(100 * k / s)})`)]; });
      let ors = [];
      if (D.length === 2) {
        const e = D.indexOf(D.find(d => /^(oui|yes)$/.test(plain(d))) || D[1]);
        const cells = L.map((l, i) => { if (!i) return 'Réf.'; const o = oddsRatio([[t[i][e], t[i][1 - e]], [t[0][e], t[0][1 - e]]]); return `${fr(o.or, 2)} [${fr(o.lo, 2)} - ${fr(o.hi, 2)}]${o.fix ? ' *' : ''}`; });
        head.push('OR brut [IC 95 %]'); rows.forEach((r, i) => r.push(cells[i]));
        ors = L.slice(1).map((l, i) => { const c = cells[i + 1], k = c.indexOf(' ['); return [`${l} / ${L[0]}`, c.slice(0, k), c.slice(k + 1)]; });
        extra = ` L’OR brut porte sur la réponse « ${D[e]} », avec « ${L[0]} » comme référence.${cells.some(c => c.endsWith('*')) ? ' * : case nulle corrigée (0,5).' : ''}`;
      }
      return { f, p, weak, name, extra, ors, head, rows, L, D, t };
    };
    const verdict = r => r.weak ? 'comporte des effectifs trop faibles pour conclure.' : `${r.p < .05 ? 'montre une association statistiquement significative' : 'ne montre pas d’association significative'} (${r.name}, p ${r.p < .001 ? '' : '= '}${pv(r.p)}).`;
    // Comparaison de deux lieux (aires de santé, sites…) : barres groupées à la place du tableau.
    const compares = r => r.t && r.L.length === 2 && r.D.length <= 5 && /(^|[^a-z])(aires?|districts?|sites?|zones?|villages?|quartiers?|centres?|fosa|formations? sanitaires?|hopital|hopitaux|etablissements?)([^a-z]|$)/.test(plain(r.f));
    const grouped = r => {
      const totals = r.D.map((d, j) => [d, r.t[0][j] + r.t[1][j]]);
      const labels = chartPlan(totals, (root.__classOrder || {})[dv]).rows.map(x => x[0]);
      const series = r.L.map((name, i) => { const s = r.t[i].reduce((a, b) => a + b, 0); return { name: `${name} (n = ${s})`, values: labels.map(d => { const k = r.t[i][r.D.indexOf(d)]; return [k, fr(100 * k / s)]; }) }; });
      const or = (r.ors || []).map(o => ` OR brut ${o[0]} : ${o[1]} ${o[2]}.`).join('');
      place(draw.columns(labels, series), `${dv} selon ${r.f}`, series.map(q => `${q.name} : ${q.values.map((v, k) => `${labels[k]} ${v[0]} (${v[1]} %)`).join(', ')}`).join(' ; '), verdict(r) + or + (r.extra || ''));
    };
    const all = factors, targets = (objs || []).map(o => o.v);
    factors = factors.filter(f => !targets.includes(f));
    const soc = factors.filter(f => socio.test(plain(f))), others = factors.filter(f => !soc.includes(f));
    const heads = [...new Set(others.map(f => titles[f]))];
    html += `<h1>${esc(val('noriaStudyTheme') || 'Résultats de l’étude')}</h1>`;
    if (level === 'doctorat') { part('Analyse statistique'); html += '<p contenteditable="true">Les variables qualitatives sont décrites par leurs effectifs et pourcentages, les variables quantitatives par la moyenne et l’écart-type. Les associations sont étudiées par le Khi-deux ou le test exact de Fisher, les tests de Mann-Whitney ou de Kruskal-Wallis et la corrélation de Spearman. Le seuil de signification est de 5 %.</p>'; }
    if (soc.length) { part('Caractéristiques des participants'); profile(soc); }
    if (heads.length) { part('Description des variables étudiées'); heads.forEach(h => { let l = others.filter(f => titles[f] === h); const yn = l.filter(yesNo), grouped = yn.length >= 3 ? yn : []; l = l.filter(f => !grouped.includes(f)); if (bts) { sub(h); l.forEach(v => { const k = h3; describe(v); h3 = k; html = html.replace(`<h3 contenteditable="true">${h2}.${k + 1}. ${esc(v)}</h3>`, ''); }); } else l.forEach(describe); if (grouped.length) { if (!bts) sub('Questions à réponse Oui ou Non'); yesNoTable(grouped); } }); }
    const block = (title, factors, links) => {
    part(title);
    const f = freq(dv);
    if (num(dv)) histogram(dv);
    else figure(dv, `Répartition selon ${dv}`, f.rows, `montre ${main(f.rows)} (N = ${f.total}).`);
    const res = links ? factors.map(test).filter(Boolean) : [];
    if (!res.length) return;
    part(`Facteurs associés à la variable « ${dv} »`);
    const hasOR = res.some(r => r.ors && r.ors.length), ref = D => hasOR ? ` L’OR brut porte sur la réponse « ${D} ».${res.some(r => (r.ors || []).some(o => o.join(' ').includes('*'))) ? ' * : case nulle corrigée (0,5).' : ''}` : '';
    const verdict_ = r => r.weak ? 'Effectifs insuffisants' : r.p < .05 ? 'Significatif' : 'Non significatif';
    const recap = () => add(`Synthèse des associations avec ${dv}`, hasOR ? ['Facteur', 'Comparaison', 'OR brut', 'IC 95 %', 'p', 'Conclusion'] : ['Facteur', 'Test', 'p', 'Conclusion'], hasOR
      ? res.flatMap(r => (r.ors && r.ors.length ? r.ors : [['-', '-', '-']]).map((o, i) => [i ? '' : r.f, ...o, i ? '' : r.weak ? 'non calculé' : pv(r.p), i ? '' : verdict_(r)]))
      : res.map(r => [r.f, r.name, r.weak ? 'non calculé' : pv(r.p), verdict_(r)]), `résume les croisements : ${res.filter(r => !r.weak && r.p < .05).map(r => r.f).join(', ') || 'aucun facteur'} ${res.filter(r => !r.weak && r.p < .05).length > 1 ? 'sont associés' : res.some(r => !r.weak && r.p < .05) ? 'est associé' : 'n’est associé'} à ${dv}.${ref(levels(dv).find(d => /^(oui|yes)$/.test(plain(d))) || levels(dv)[1])}`);
    if (bts) recap();
    else { res.forEach(r => { sub(`${r.f} et ${dv}`); if (compares(r)) grouped(r); else add(`${dv} selon ${r.f}`, r.head, r.rows, verdict(r) + (r.extra || '')); }); if (long) { sub('Synthèse'); recap(); } }
      adjusted(factors);
    };
    // Analyse ajustée : seulement si la variable est en deux classes et les effectifs suffisants.
    const adjusted = factors => {
      part(`Analyse ajustée des facteurs associés à « ${dv} »`);
      const no = why => { html += `<p>Cette analyse n’a pas été faite : ${esc(why)} Montrez ce point à votre encadreur.</p>`; };
      const D = levels(dv);
      if (num(dv) || D.length !== 2) return no('Noria ne la fait pour l’instant que pour une variable à deux réponses (oui/non).');
      const partial = factors.filter(f => missingPct(f) > 10);
      factors = factors.filter(f => !partial.includes(f));
      if (partial.length) html += `<p>Facteurs écartés de l’analyse ajustée (plus de 10 % sans réponse) : ${esc(partial.join(' ; '))}.</p>`;
      if (factors.length < 2) return no('il faut au moins deux facteurs.');
      const event = D.find(d => /^(oui|yes)$/.test(plain(d))) || D[1];
      const cols = factors.map(col), y0 = col(dv);
      const keep = DATA.map((_, i) => i).filter(i => y0[i] !== null && cols.every((c, j) => c[i] !== null && (!num(factors[j]) || isFinite(noriaParseNum(c[i])))));
      const terms = [];
      factors.forEach((f, j) => {
        if (num(f)) return terms.push({ f, label: `${f} (pour 1 unité de plus)`, x: i => noriaParseNum(cols[j][i]) });
        const L = levels(f).filter(l => keep.some(i => cols[j][i] === l));
        L.slice(1).forEach(l => terms.push({ f, l, ref: L[0], label: `${f} : ${l} (comparé à ${L[0]})`, x: i => cols[j][i] === l ? 1 : 0 }));
      });
      const y = keep.map(i => y0[i] === event ? 1 : 0), events = y.reduce((a, b) => a + b, 0), small = Math.min(events, y.length - events);
      if (!terms.length || small < 10 * terms.length) return no(`il y a trop de facteurs pour l’effectif : ${terms.length} paramètres à estimer, alors que ${small} personnes dans le plus petit groupe en permettent environ ${Math.floor(small / 10)}. Décochez les facteurs les moins utiles à vos objectifs.`);
      const m = logistic(keep.map(i => [1, ...terms.map(t => t.x(i))]), y);
      if (!m) return no('les données ne permettent pas un calcul stable (un groupe très petit ou des facteurs redondants).');
      const out = terms.map((t, k) => { const b = m.b[k + 1], se = m.se[k + 1]; return { ...t, or: Math.exp(b), lo: Math.exp(b - 1.96 * se), hi: Math.exp(b + 1.96 * se), p: chiP((b / se) ** 2, 1) }; });
      const sig = out.filter(o => o.p < .05);
      const text = sig.length ? sig.map(o => `en tenant compte des autres facteurs, ${o.l === undefined ? `une valeur plus élevée de « ${o.f} »` : `« ${o.f} : ${o.l} », comparé à « ${o.ref} »,`} était lié à une réponse « ${event} » ${o.or > 1 ? 'plus' : 'moins'} probable`).join(' ; ') : 'aucun facteur ne reste clairement lié au résultat quand on les analyse ensemble';
      add(`Analyse ajustée de « ${dv} » (réponse étudiée : ${event}, N = ${keep.length})`, ['Facteur', 'OR ajusté', 'IC à 95 %', 'p'], out.map(o => [o.label, fr(o.or, 2), `${fr(o.lo, 2)} - ${fr(o.hi, 2)}`, pv(o.p)]), `montre que ${text}. Il s’agit d’un lien, pas d’une preuve de cause.`);
      if (keep.length < DATA.length) html += `<p>${DATA.length - keep.length} personne(s) avec une réponse manquante ne sont pas comptées dans cette analyse.</p>`;
    };
    if (!objs) block(`Répartition de la variable étudiée : ${dv}`, clean(dv, all, root.__noriaScores), true);
    else objs.forEach((o, i) => { if (!o.v) { part(`Objectif ${i + 1} : ${heading_(o.text)}`); html += '<p>Non traité : aucune colonne n’a été choisie.</p>'; return; } dv = o.v; const others = objs.filter(x => x.links && x.v !== o.v).map(x => x.v); block(`Objectif ${i + 1} : ${heading_(o.text)}`, clean(o.v, all.filter(f => !others.includes(f)), root.__noriaScores), o.links); });
    return html;
  }

  // Convertit l'aperçu en vrai fichier .docx
  function toDocx(d, rootEl) {
    const out = [], line = { style: 'single', size: 4, color: 'C7D2E5' };
    const walk = el => {
      const tag = el.tagName;
      if (tag === 'DIV') return [...el.children].forEach(walk);
      if (tag === 'TABLE') {
        out.push(new d.Table({ width: { size: 100, type: d.WidthType.PERCENTAGE }, rows: [...el.querySelectorAll('tr')].map((r, i) => new d.TableRow({ tableHeader: i === 0, cantSplit: true, children: [...r.children].map((c, j) => new d.TableCell({ shading: { fill: i === 0 ? colors().head.slice(1) : i % 2 ? 'FFFFFF' : 'EEF3FA', type: 'clear', color: 'auto' }, borders: { top: line, bottom: line, left: line, right: line }, margins: { top: 10, bottom: 10, left: 60, right: 60 }, children: [new d.Paragraph({ alignment: j ? 'center' : 'left', children: [new d.TextRun({ text: c.textContent, bold: i === 0, color: i === 0 ? colors().text.slice(1) : '111111', size: 17 })] })] })) })) }), new d.Paragraph(''));
        return;
      }
      const img = el.querySelector('img');
      if (img) {
        const data = Uint8Array.from(atob(img.getAttribute('src').split(',')[1]), c => c.charCodeAt(0));
        out.push(new d.Paragraph({ alignment: 'center', keepNext: true, children: [new d.ImageRun({ type: 'png', data, transformation: { width: 360, height: Math.round(Number(img.getAttribute('height') || 240) * 0.6) } })] }));
        return;
      }
      const cap = el.getAttribute('class') === 'cap';
      const heading = { H1: d.HeadingLevel.TITLE, H2: d.HeadingLevel.HEADING_1, H3: d.HeadingLevel.HEADING_2 }[tag];
      out.push(new d.Paragraph({ heading, alignment: cap || tag === 'H1' ? 'center' : tag === 'P' ? 'both' : 'left', indent: el.getAttribute('class') === 'ref' ? { left: 720, hanging: 720 } : undefined, keepNext: cap || !!heading, spacing: { before: 60, after: 60 }, children: [new d.TextRun({ text: el.textContent, bold: cap })] }));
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
  let skipScore = false, skipMeasures = false, preset = null;
  document.getElementById('fileInput')?.addEventListener('change', () => { skipScore = skipMeasures = false; preset = null; $('plPanel').innerHTML = ''; });
  $('plOpen').onclick = () => {
    if (!DATA.length) return alert('Chargez d’abord vos données.');
    const usable = COLS.filter(v => !skip.test(plain(v.name)) && (v.type === 'num' || levels(v.name).length <= 8));
    const c = usable.filter(v => levels(v.name).length >= 2);
    if (!c.length) return alert('Aucune variable exploitable comme variable dépendante.');
    const asks = /connaiss|savoir/.test(plain(val('noriaStudyTheme') + ' ' + val('noriaGeneralObjective') + ' ' + val('noriaSpecificObjectives')));
    if (asks && !skipScore && root.noriaStartScore && !Object.values(root.__noriaScores || {}).some(m => m.kind === 'connaissances')) {
      $('plPanel').innerHTML = '<p><b>Voulez-vous d’abord noter les réponses ?</b><br>Votre étude parle de connaissances et aucune note n’existe encore.</p><button class="btn btn-primary" id="plYes">Oui</button> <button class="btn btn-secondary" id="plNo">Non, question par question</button> <button class="btn btn-secondary" id="plIdk">Je ne sais pas</button><p id="plHelp"></p>';
      $('plYes').onclick = () => { $('plPanel').innerHTML = ''; root.noriaStartScore(); };
      $('plNo').onclick = () => { skipScore = true; $('plOpen').click(); };
      $('plIdk').onclick = () => { $('plHelp').textContent = 'Exemple : 3 bonnes réponses sur 5 donnent une note de 3/5. Regardez si votre protocole parle de score ou de niveau de connaissances, ou demandez à votre encadreur.'; };
      return;
    }
    const about = plain(val('noriaStudyTheme') + ' ' + val('noriaGeneralObjective') + ' ' + val('noriaSpecificObjectives'));
    if (/imc|masse corporelle|lipid|glyc|cholesterol/.test(about) && !skipMeasures && root.noriaStartMeasures && !COLS.some(v => /\(classe\)$/.test(v.name))) {
      $('plPanel').innerHTML = '<p><b>Préparons d’abord vos mesures ?</b><br>Votre thème parle d’IMC, de lipides ou de glycémie. Aucune n’est encore classée.</p><button class="btn btn-primary" id="plYes">Oui</button> <button class="btn btn-secondary" id="plNo">Non, continuer</button> <button class="btn btn-secondary" id="plIdk">Je ne sais pas</button><p id="plHelp"></p>';
      $('plYes').onclick = () => { $('plPanel').innerHTML = ''; root.noriaStartMeasures(); };
      $('plNo').onclick = () => { skipMeasures = true; $('plOpen').click(); };
      $('plIdk').onclick = () => { $('plHelp').textContent = 'Classer, c’est dire par exemple si chaque personne est en surpoids ou non. Les seuils viennent de votre protocole : demandez à votre encadreur en cas de doute.'; };
      return;
    }
    const auto = (root.__statGroups || []).filter(g => g.containerId === 'descContainer');
    const head = v => (auto.find(g => g.keys.includes(v)) || {}).title || (root.noriaSectionOf && noriaSectionOf(v)) || (socio.test(plain(v)) ? 'Caractéristiques de la population' : 'Variables étudiées');
    const words = (val('noriaStudyTheme') + ' ' + val('noriaGeneralObjective') + ' ' + val('noriaSpecificObjectives'));
    const linked = new Set(rank(usable.map(v => ({ name: v.name, type: v.type, levels: levels(v.name).length })), words).filter(v => isFinite(v.first)).map(v => v.name));
    const linkWords = /facteur|associ|lien|relation|determinant/;
    const typed = val('noriaSpecificObjectives').split('\n').map(t => t.trim()).filter(Boolean);
    const lines = preset ? preset.map(p => p.t) : typed.length ? typed : ['Objectif 1', 'Objectif 2', 'Objectif 3'];
    $('plPanel').innerHTML = `<label>Niveau</label><select id="plMode"><option value="bts">BTS — très court</option><option value="licence">Licence — court</option><option value="master">Master — détaillé</option><option value="doctorat">Doctorat — complet</option></select>
      <label>Rédaction</label><select id="plAI"><option value="">Sans IA (gratuit)</option><option value="1">Avec IA (chimis)</option></select>
      <label>Variable dépendante (à valider)</label><select id="plDv"><option value="">— Choisissez la variable qui mesure le phénomène étudié —</option>${c.map(v => `<option value="${esc(v.name)}">${esc(v.name)}</option>`).join('')}</select>
      <button type="button" class="btn btn-secondary" id="plSuggest">Demander une proposition à l’IA (gratuit)</button><div id="plAdvice"></div><details id="plMulti"><summary>Mon étude a plusieurs objectifs</summary><p>Pour chaque objectif, dites ce que Noria doit faire. Si vous ne savez pas, demandez à votre encadreur.</p>${lines.map(t => `<div style="margin-bottom:8px"><b>${esc(t)}</b><select class="plType"><option value="one"${linkWords.test(plain(t)) ? '' : ' selected'}>Présenter un résultat</option><option value="links"${linkWords.test(plain(t)) ? ' selected' : ''}>Chercher les facteurs liés</option></select><select class="plObj" data-t="${esc(t)}"><option value="">Quelle colonne ?</option>${c.map(v => `<option>${esc(v.name)}</option>`).join('')}</select></div>`).join('')}</details>
      <p>Variables et grands titres (modifiables) :</p>${usable.map(v => `<div style="display:flex;gap:6px"><label style="flex:1"><input type="checkbox" class="plVar" value="${esc(v.name)}" style="width:auto"> ${esc(v.name)}</label><input class="plHead" value="${esc(head(v.name))}" style="flex:1"></div>`).join('')}
      <button class="btn btn-secondary" id="plTitles">Proposer les titres avec l’IA (3 chimis)</button> <button class="btn btn-primary" id="plGo">Produire les résultats</button><p id="plMsg"></p><div id="plOut"></div>`;
    const boxes = [...document.querySelectorAll('.plVar')];
    if (typed.length > 1 || preset) $('plMulti').open = true;
    // Thème sur l'IMC et aucun objectif saisi : proposer les croisements, à confirmer.
    const imc = c.find(v => v.name === 'IMC (classe)');
    const crossed = c.filter(v => /^(Glycémie à jeun \(classe\)|Anomalie lipidique)$/.test(v.name));
    const lipids = crossed.some(v => v.name === 'Anomalie lipidique') ? [] : c.filter(v => /^(Cholestérol total|LDL|HDL|Triglycérides) \(classe\)$/.test(v.name));
    const targets = crossed.concat(lipids);
    if (!typed.length && !preset && imc && targets.length) {
      $('plMulti').insertAdjacentHTML('beforebegin', `<p><b>Voulez-vous comparer selon l’IMC : ${esc(targets.map(v => v.name).join(', '))} ?</b> <button type="button" class="btn btn-primary" id="plCross">Oui, préparer</button></p>`);
      $('plCross').onclick = () => { preset = [{ t: 'Décrire l’IMC', v: imc.name, type: 'one' }, ...targets.map(v => ({ t: `${v.name} selon l’IMC`, v: v.name, type: 'links' }))]; $('plOpen').click(); };
    }
    const tick = () => { const all = ['master', 'doctorat'].includes($('plMode').value) || !linked.size; let k = 0; const max = $('plMode').value === 'bts' ? 5 : 12; boxes.forEach(i => { i.checked = socio.test(plain(i.value)) || (all ? true : linked.has(i.value) && k++ < max); }); };
    $('plMode').onchange = tick;
    tick();
    if (preset) {
      document.querySelectorAll('.plObj').forEach((e, k) => { e.value = preset[k].v; document.querySelectorAll('.plType')[k].value = preset[k].type; });
      boxes.forEach(i => { i.checked = i.value === 'IMC (classe)' || socio.test(plain(i.value)); });
      $('plMode').onchange = () => {};
    }
    $('plDv').onchange = () => { const n = $('plDv').value, m = n ? missingPct(n) : 0; $('plAdvice').textContent = m > 10 ? `⚠️ ${fr(m)} % de valeurs manquantes pour « ${n} ».` : ''; };
    // Reprend la variable que l'étudiant a déjà validée ailleurs (Méthodologie, bivarié, régression).
    const chosen = root.NORIA_VD;
    if (chosen && c.some(v => v.name === chosen)) {
      $('plDv').value = chosen;
      $('plDv').onchange();
      $('plAdvice').textContent = `✅ Variable déjà choisie : ${chosen}. Vous pouvez la changer. ` + $('plAdvice').textContent;
    } else if (chosen) $('plAdvice').textContent = `⚠️ La variable « ${chosen} » ne peut pas être utilisée dans ce plan (trop de modalités, une seule réponse ou colonne d’identification). Vérifiez-la ou choisissez-en une autre.`;
    $('plSuggest').onclick = async () => {
      const out = $('plAdvice');
      $('plSuggest').disabled = true;
      out.textContent = '⏳ Analyse en cours…';
      try {
        const d = await suggest('biv'), vd = d.variable_dependante;
        const listed = vd && c.some(v => v.name === vd);
        out.innerHTML = explain(d) + (listed ? '<br><button type="button" class="btn btn-primary" id="plUse">✅ Utiliser cette variable</button>' : vd ? '<br>⚠️ Cette variable ne peut pas être utilisée telle quelle (trop de modalités ou aucune variation) : regroupez ou vérifiez ses modalités.' : '');
        if (listed) $('plUse').onclick = () => { $('plDv').value = vd; $('plUse').textContent = 'Variable retenue'; $('plUse').disabled = true; };
      } catch (e) { out.textContent = e.message; }
      $('plSuggest').disabled = false;
    };
    $('plTitles').onclick = async () => {
      const names = boxes.filter(i => i.checked).map(i => i.value);
      if (names.length < 2 || !confirm('Les titres par IA coûtent 3 chimis. Continuer ?')) return;
      $('plTitles').disabled = true;
      try {
        const res = await fetch('/.netlify/functions/autoGroup', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: JSON.stringify({ theme: val('noriaStudyTheme'), objectives: words, variables: names.map(n => ({ name: n, options: COLS.find(v => v.name === n).type === 'num' ? [] : levels(n) })) }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        const heads = [...document.querySelectorAll('.plHead')];
        data.groups.forEach(g => g.ids.forEach(i => { heads[boxes.findIndex(b => b.value === names[i])].value = g.title; }));
        $('plMsg').textContent = 'Titres proposés : vérifiez-les.';
      } catch (e) { $('plMsg').textContent = e.message; }
      $('plTitles').disabled = false;
    };
    refsUI();
    $('plGo').onclick = async () => {
      const level = $('plMode').value, mode = level === 'master' || level === 'doctorat' ? 'detail' : 'court', dv = $('plDv').value, useAI = !!$('plAI').value;
      const picks = [...document.querySelectorAll('.plObj')], types = [...document.querySelectorAll('.plType')];
      const chosenObjs = picks.map((e, k) => ({ text: e.dataset.t, v: e.value, links: types[k].value === 'links' })).filter(o => o.v);
      const objs = chosenObjs.length ? picks.map((e, k) => ({ text: e.dataset.t, v: e.value, links: types[k].value === 'links' })).filter(o => o.v || typed.includes(o.text)) : null, skipped = objs ? picks.filter((e, k) => !e.value && (typed.includes(e.dataset.t) || types[k].value === 'links')).map(e => e.dataset.t) : [];
      if (skipped.length && !confirm(`Ces objectifs n’ont pas de colonne et ne seront pas traités : ${skipped.join(' ; ')}. Continuer ?`)) return;
      if (!objs && !dv) return alert('Choisissez d’abord la variable dépendante.');
      const factors = boxes.filter(i => i.checked && (objs || i.value !== dv)).map(i => i.value);
      const heads = [...document.querySelectorAll('.plHead')];
      const titles = Object.fromEntries(boxes.map((i, k) => [i.value, heads[k].value.trim() || 'Variables étudiées']));
      const left = COLS.map(v => v.name).filter(v => !(objs ? objs.some(o => o.v === v) : v === dv) && !factors.includes(v)).map(v => [v, usable.some(u => u.name === v) ? 'Non cochée' : 'Identifiant, texte libre ou plus de 8 modalités']);
      const used = [...new Set([dv, ...factors, ...(objs || []).map(o => o.v)].filter(Boolean))];
      let fixes = used.map(name => ({ name, fix: COLS.find(c => c.name === name).type === 'num' ? null : variants(col(name).filter(v => v !== null)) })).filter(o => o.fix);
      if (fixes.length && !confirm(`Attention : certaines réponses sont écrites de plusieurs façons.\n\n${fixes.map(o => `${o.name} : ${o.fix.found.join(' ; ')}`).join('\n')}\n\nOK : les réunir pour ces résultats (votre fichier n’est pas modifié).\nAnnuler : les compter séparément.`)) fixes = [];
      const saved = DATA.map(r => fixes.map(o => r[o.name]));
      let body;
      try {
        DATA.forEach(r => fixes.forEach(o => { if (!miss(r[o.name])) { const t = String(r[o.name]).trim(); r[o.name] = o.fix.map[t] || t; } }));
        body = document_(dv, factors, titles, level, objs);
      } finally { DATA.forEach((r, i) => fixes.forEach((o, j) => { r[o.name] = saved[i][j]; })); }
      $('plOut').innerHTML = `<button class="btn btn-secondary" id="plDl">Télécharger pour Word</button><div id="plDoc" style="overflow-x:auto">${body}</div>`;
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
      if (!confirm(`La rédaction IA des résultats coûte ${calls * rate} chimis. La discussion et la conclusion seront débitées en plus par le serveur (et peuvent exiger un forfait). Continuer ?`)) return;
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
      const summary = $('plMsg').textContent;
      $('plDl').disabled = true;
      try {
        $('plMsg').textContent = 'Rédaction de la discussion et de la conclusion…';
        await writeSections(await window.auth.currentUser.getIdToken(), level, refList());
        $('plMsg').textContent = summary + ' Discussion et conclusion ajoutées.';
      } catch (e) { $('plMsg').textContent = `${summary} Discussion ou conclusion non rédigée : ${e.message}`; }
      $('plDl').disabled = false;
      $('plGo').disabled = false;
    };
  };
})(typeof window !== 'undefined' ? window : {});
