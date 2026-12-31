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
  // Texte blanc ou noir selon la couleur choisie.
  const colors = () => {
    const get = (k, d) => { try { const v = root.localStorage.getItem(k); return /^#[0-9a-f]{6}$/i.test(v) ? v : d; } catch (e) { return d; } };
    const head = get('noriaTableColor', '#1f4e79'), bar = get('noriaFigureColor', '#1f4e79'), n = parseInt(head.slice(1), 16);
    return { head, bar, text: (n >> 16) * 0.299 + (n >> 8 & 255) * 0.587 + (n & 255) * 0.114 > 150 ? '#111111' : '#ffffff' };
  };
  if (typeof module !== 'undefined') module.exports = { shortName, synthesis, heading_, logistic, clean, chiP, chi2, kruskal, oddsRatio, rank, fisher, spearman };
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
  // Étude d’un « niveau » (accès, connaissances…) : on propose un score avant toute variable unique.
  async function proposeScore(out, context) {
    out.innerHTML = '<b>Votre étude demande un score.</b><br>Une seule question ne suffit pas à mesurer ce niveau.<div id="mtScores">⏳ Noria cherche les questions à additionner…</div><div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn btn-secondary" id="mtPick">Choisir les questions moi-même</button><button type="button" class="btn btn-secondary" id="mtKnow">Il y a des bonnes réponses</button><button type="button" class="btn btn-secondary" id="mtNot">Ce n’est pas un score</button></div>';
    $('mtPick').onclick = () => root.noriaPrepareScore([], 'attitudes');
    $('mtKnow').onclick = () => root.noriaStartScore();
    $('mtNot').onclick = () => { notScore = true; root.proposeNoriaTargets(); };
    const box = $('mtScores');
    try {
      let questions = root.noriaQuestions(context);
      while (JSON.stringify(questions).length > 8000) questions = questions.slice(0, -1);
      const res = await fetch('/.netlify/functions/scoreSheet', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: JSON.stringify({ theme: val('noriaStudyTheme').slice(0, 300), objectives: val('noriaSpecificObjectives').slice(0, 800), variables: questions }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.scores || !d.scores.length) throw new Error();
      box.innerHTML = d.scores.map((x, i) => `<p><b>${esc(x.nom)}</b><br>${x.questions.map(q => esc(shortName(q))).join('<br>')}<br><button type="button" class="btn btn-primary" data-score="${i}">Vérifier ce score</button></p>`).join('');
      box.querySelectorAll('[data-score]').forEach(b => { b.onclick = () => { const x = d.scores[+b.dataset.score]; root.noriaPrepareScore(x.questions, x.type, x.nom, x.negatives, x.corrige); }; });
    } catch (e) { box.textContent = 'Pas de proposition automatique : choisissez les questions vous-même.'; }
  }

  root.proposeNoriaTargets = async () => {
    const out = $('noriaTargetProposal');
    if (typeof DATA === 'undefined' || !DATA.length) { out.textContent = 'Importez d’abord votre fichier.'; return; }
    const context = ['noriaStudyTheme', 'noriaGeneralObjective', 'noriaSpecificObjectives'].map(val).join(' ');
    if (!notScore && wantsScore(context) && !Object.values(root.__noriaScores || {}).length && root.noriaQuestions && root.noriaQuestions().length > 1 && window.auth && window.auth.currentUser) return proposeScore(out, context);
    out.textContent = '⏳ Noria cherche la variable à étudier…';
    try {
      const d = await suggest('biv'), vd = d.variable_dependante;
      const why = esc(d.justification || ''), notes = (d.avertissements || []).map(n => `<br>⚠️ ${esc(n)}`).join('');
      if (!vd) {
        out.innerHTML = `<b>${d.statut === 'aucune' ? 'Noria n’a pas trouvé la bonne variable dans votre fichier.' : 'Noria ne peut pas proposer pour le moment.'}</b><br>${why}<br>Choisissez vous-même dans « Variable à étudier » ci-dessous, ou demandez à votre encadreur.`;
        return;
      }
      out.innerHTML = `<b>Voulez-vous étudier : ${esc(shortName(vd))} ?</b><br>${why}${notes}${d.confiance !== 'elevee' ? '<br>⚠️ Noria n’est pas sûr : vérifiez avec votre encadreur.' : ''}<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn btn-primary" id="mtYes">Oui, c’est ça</button><button type="button" class="btn btn-secondary" id="mtNo">Non, je choisis moi-même</button></div>`;
      $('mtYes').onclick = () => {
        const y = $('nmaY');
        if (!y || ![...y.options].some(o => o.value === vd)) { out.textContent = 'Cette variable n’est plus dans votre fichier. Recommencez.'; return; }
        y.value = vd; window.NORIA_VD = vd; y.dispatchEvent(new Event('change', { bubbles: true }));
        out.innerHTML = `✅ Variable à étudier : <b>${esc(shortName(vd))}</b>. Cliquez sur « Valider le cadrage et continuer ».`;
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
  const TD = 'border:1px solid #c7d2e5;padding:4px 7px;color:#111;vertical-align:top;overflow-wrap:break-word;';
  // L'aperçu reprend les largeurs de colonnes, la police et la largeur de page (601 px = A4 sans marges) de l'export Word.
  const isSig = (h, v) => /^p( ajusté)?$/i.test(String(h)) && (String(v).startsWith('<') || (/^0,\d+$/.test(String(v)) && +String(v).replace(',', '.') < 0.05));
  const table = (head, rows) => {
    const widths = columnWidths([head, ...rows]), total = widths.reduce((a, b) => a + b, 0);
    const align = j => `text-align:${j ? 'center' : 'left'}`;
    return `<table style="border-collapse:collapse;table-layout:fixed;width:601px;font:10pt 'Times New Roman',serif"><colgroup>${widths.map(w => `<col style="width:${(100 * w / total).toFixed(2)}%">`).join('')}</colgroup><tr>${head.map((h, j) => `<th style="${TD}${align(j)};background:${colors().head};color:${colors().text}">${esc(h)}</th>`).join('')}</tr>${rows.map((r, i) => `<tr>${r.map((c, j) => `<td${isSig(head[j], c) ? ' class="sig"' : ''} style="${TD}${align(j)};background:${i % 2 ? '#eef3fa' : '#fff'}${isSig(head[j], c) ? ';color:#c00000' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
  };

  // ---------- références, discussion et conclusion ----------
  const uniqueRefs = list => { const seen = new Set(); return list.map(r => r.replace(/^\s*(\[?\d+\]?[.)]\s*|[-•]\s*)/, '').trim()).filter(r => { const doi = /10\.\d{4,9}\/\S+/.exec(r), k = doi ? doi[0].replace(/[.,;]+$/, '').toLowerCase() : r.toLowerCase().replace(/\W+/g, ''); if (!r || seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.localeCompare(b, 'fr')); };
  // Intervalles (et OR qui les précèdent) cités par l'IA mais absents des tableaux.
  const wrongNumbers = (text, results) => {
    const re = /(?:(\d+[.,]\d+)[^\d\[\]]{0,25})?\[\s*(\d+[.,]\d+)\s*[–—-]\s*(\d+[.,]\d+)\s*\]/g, n = v => v.replace('.', ',');
    const pairs = new Set(), triples = new Set();
    for (const m of results.matchAll(re)) { pairs.add(`${n(m[2])}-${n(m[3])}`); if (m[1]) triples.add(`${n(m[1])}|${n(m[2])}-${n(m[3])}`); }
    return [...text.matchAll(re)].filter(m => { const p = `${n(m[2])}-${n(m[3])}`; return !pairs.has(p) || (m[1] && !triples.has(`${n(m[1])}|${p}`)); }).map(m => m[0]);
  };
  const wantsScore = text => /\bscores?\b|niveaux? (global )?(de |des |d['’])(connaissances?|pratiques?|attitudes?|acc[èe]s|satisfaction)|(évaluer|mesurer|déterminer) les (connaissances|attitudes|pratiques)/i.test(text);
  let notScore = false;
  const extractRefs = text => {
    const lines = String(text || '').split('\n').map(l => l.trim());
    let start = -1;
    lines.forEach((l, i) => { if (/^([\divx]+[.)]?\s*)?(r[ée]f[ée]rences?( bibliographiques?)?|bibliographie)\s*:?$/i.test(l)) start = i; });
    if (start < 0) return [];
    const out = [];
    for (const l of lines.slice(start + 1)) { if (/^([\divx]+[.)]?\s*)?annexes?\b/i.test(l)) break; if (l.length > 25) out.push(l); }
    return out.slice(0, 60);
  };
  const refList = () => (($('plRefs') || {}).value || '').split('\n').map(l => l.trim()).filter(l => l && !/^#|^(références|bibliographie)( bibliographiques)?\s*:?$/i.test(l));
  async function quotaUI() {
    try {
      const res = await fetch('/.netlify/functions/exportWord', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: '{"status":true}' });
      const d = await res.json(), m = $('plQuota');
      if (!res.ok || !m) return;
      m.textContent = d.unlimited ? '' : d.quota ? `Il vous reste ${d.remaining} nouveau(x) projet(s) sur ${d.quota}.` : 'Votre compte n’inclut pas le Word actuellement.';
    } catch (e) { /* le compteur est facultatif : le serveur vérifie au téléchargement */ }
  }
  function refsUI() {
    if ($('plRefs') || !$('plGo')) return;
    const known = (root._discReferences && root._discReferences.length ? root._discReferences : extractRefs(root.__noriaDocText));
    $('plGo').insertAdjacentHTML('beforebegin', `<style>@keyframes plIn{0%{transform:translateX(-8px);opacity:0}100%{transform:none;opacity:1}}@media (prefers-reduced-motion:reduce){#plRefMsg{animation:none!important}}</style><div style="margin:12px 0"><p id="plRefMsg" role="status" style="padding:10px;border-radius:8px;font-weight:600;animation:plIn .5s ease-out 1"></p><label for="plRefs">Vos références (une par ligne). Vérifiez-les : elles seront citées telles quelles.</label><textarea id="plRefs" rows="4" style="width:100%">${esc(known.join('\n'))}</textarea></div>`);
    const sheets = Object.values(root.__noriaScores || {}).length || !root.noriaScoreSheet ? [] : root.noriaScoreSheet();
    const card = s => {
      const box = document.createElement('div');
      box.style.cssText = 'border:1px solid #93c5fd;border-radius:8px;padding:10px;margin:12px 0';
      box.innerHTML = `<b>Score possible : ${esc(s.type)}</b><p>Variables (décochez celles à retirer) :</p>${s.cols.map(c => `<label style="display:block"><input type="checkbox" data-q value="${esc(c)}" checked style="width:auto"> ${esc(c)}</label>`).join('')}<p>Barème proposé : ${esc(s.scale)}. Notez à l’envers les questions négatives.</p><p></p><label>Seuil « bon » (score égal ou supérieur), selon votre protocole. Vide : pas de classes. <input type="text" inputmode="decimal" placeholder="ex. 70%" value="${esc(s.cut || '')}" style="width:90px"></label>${s.faults.length ? `<p>Fautes probables : ${esc(s.faults.map(f => f.text).join(', '))}</p>` : ''}<label style="display:block">Utiliser <select data-use><option value="class">Score classé (oui / non) : facteurs associés, OR</option><option value="num">Score (nombre) : décrire et comparer</option></select></label><button type="button">Préparer ce score</button>`;
      box.querySelector('button').onclick = () => {
        const cols = [...box.querySelectorAll('[data-q]:checked')].map(e => e.value), use = box.querySelector('[data-use]').value, cut = box.querySelector('input[type=text]').value.trim();
        if (cols.length < 2) return alert('Gardez au moins deux variables.');
        if (use === 'class' && !cut) return alert('Indiquez le seuil (protocole ou encadreur), ou choisissez « Score (nombre) ».');
        root.__noriaPrefer = use; root.__noriaCut = use === 'class' ? cut : '';
        root.noriaPrepareScore(cols, /^connaissances/.test(s.type) ? 'connaissances' : s.type, s.nom, s.inv, s.key);
      };
      $('plGo').before(box);
    };
    sheets.forEach(card);
    if (root.noriaQuestions && !Object.values(root.__noriaScores || {}).length) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Aide de l’IA pour le score (gratuit)';
      $('plGo').before(b);
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'Analyse en cours…';
        try {
          const body = JSON.stringify({ theme: val('noriaStudyTheme').slice(0, 300), objectives: val('noriaSpecificObjectives').slice(0, 800), variables: root.noriaQuestions() });
          // Réponse mémorisée : pas de nouvel appel tant que le thème et les questions ne changent pas.
          let h = 0; for (const c of body) h = (h * 31 + c.charCodeAt(0)) | 0;
          const key = `noriaScoreIA:${h}:${body.length}`; let d = null;
          try { d = JSON.parse(localStorage.getItem(key)); } catch (e) {}
          if (!d) {
            const res = await fetch('/.netlify/functions/scoreSheet', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body });
            d = await res.json().catch(() => ({}));
            if (!res.ok || !d.scores) throw new Error(d.error || `erreur ${res.status}`);
            try { localStorage.setItem(key, JSON.stringify(d)); } catch (e) {}
          }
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
  const toHtml = t => clean_(t).split('\n').map(l => l.trim()).filter((l, i) => l && !(i < 2 && /^#*\s*(discussion|conclusion( et recommandations)?)\s*:?$/i.test(l))).map(l => /^#+\s/.test(l) ? `<h3>${esc(l.replace(/^#+\s*/, ''))}</h3>` : `<p>${esc(l)}</p>`).join('');
  async function writeSections(token, level, refs) {
    const doc = $('plDoc'), blocks = [...doc.querySelectorAll('.bl')];
    const textOf = b => [b.querySelector('.cap'), ...b.querySelectorAll('tr'), b.querySelector('.it')].filter(Boolean).map(e => e.tagName === 'TR' ? [...e.cells].map(c => c.textContent).join(' | ') : e.textContent).join('\n');
    const results = [...blocks.filter(b => /Synthèse|ajustée/.test(b.textContent)), ...blocks.filter(b => !/Synthèse|ajustée/.test(b.textContent))].map(textOf).join('\n\n');
    const theme = val('noriaStudyTheme');
    const [profile, dp, dmin, dmax, cp, cmin, cmax, reco] = { bts: ['bts', 3, 200, 300, 2, 150, 250, 3], licence: ['licence', 4, 350, 500, 3, 200, 300, 4], doctorat: ['doctorat', 7, 800, 1100, 5, 500, 700, 6] }[level] || ['master', 6, 600, 900, 4, 300, 450, 5];
    refs = uniqueRefs(refs);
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
    const wrong = wrongNumbers(`${discussion}\n${conclusion}`, results);
    if (refs.length) doc.insertAdjacentHTML('beforeend', `<h2>Références bibliographiques</h2>${refs.map((r, i) => `<p class="ref" style="padding-left:1.27cm;text-indent:-1.27cm">${i + 1}. ${esc(r)}</p>`).join('')}`);
    return wrong;
  }
  root.__plExtractRefs = extractRefs; root.__plWants = wantsScore; root.__plCheck = wrongNumbers; root.__plRefs = uniqueRefs;

  const FIGS = { bts: [3, 0, 'BTS'], licence: [4, 1, 'Licence'], master: [5, 2, 'Master'], doctorat: [6, 3, 'Doctorat'] };
  // Nom de colonne sans son numéro de question : « 3. Niveau d’instruction » → « Niveau d’instruction ».
  function shortName(n) { return String(n).replace(/^\s*(?:Q\s*)?\d{1,3}\s*[.):\-]\s+/i, '').trim() || String(n); }
  function stripNumbers(doc, names) {
    const map = names.map(n => [n, shortName(n)]).filter(([a, b]) => a !== b).sort((a, b) => b[0].length - a[0].length);
    const fix = t => map.reduce((x, [a, b]) => x.split(a).join(b), t);
    const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) node.nodeValue = fix(node.nodeValue);
    doc.querySelectorAll('[data-d]').forEach(el => el.setAttribute('data-d', fix(el.getAttribute('data-d'))));
  }
  // Synthèse courte : les facteurs les plus nets seulement, le détail reste dans le tableau.
  function synthesis(res, dv) {
    const sig = res.filter(r => !r.weak && r.p < .05).sort((a, b) => a.p - b.p);
    if (!sig.length) return `montre qu’aucun des ${res.length} facteurs étudiés n’est significativement associé à ${dv}`;
    const names = sig.slice(0, 5).map(r => `« ${shortName(r.f)} »`).join(', ');
    return `montre que ${sig.length} des ${res.length} facteurs étudiés ${sig.length > 1 ? 'sont significativement associés' : 'est significativement associé'} à ${dv}, ${sig.length > 5 ? 'notamment' : 'à savoir'} ${names}`;
  }
  function document_(dv, factors, titles, level, objs) {
    const bts = level === 'bts', long = level === 'master' || level === 'doctorat';
    let n = 0, fig = 0, h2 = 0, h3 = 0, html = '';
    const num = name => COLS.find(c => c.name === name).type === 'num';
    const part = t => { h3 = 0; html += `<h2 contenteditable="true">${++h2}. ${esc(t)}</h2>`; };
    const sub = t => { html += `<h3 contenteditable="true">${h2}.${++h3}. ${esc(t)}</h3>`; };
    const sentence = (kind, k, text) => `<p><span class="it" contenteditable="true">${kind} ${k} ${esc(text)}</span></p>`;
    const add = (title, head, rows, text) => { n++; html += `<div class="bl">${sentence('Le tableau', n, text)}<p class="cap"><b>Tableau ${n} : ${esc(title)}</b></p>${table(head, rows)}</div>`; };
    const figure = (title, rows, text) => {
      // 2 modalités : anneau ; modalités ordonnées : barres verticales ; sinon barres horizontales triées.
      const ordered = rows.length <= 6 && rows.every(r => /\d|^(aucun|primaire|secondaire|sup[ée]rieur|faible|moyen|bon|[ée]lev[ée]|jamais|rarement|parfois|souvent|toujours|tout à fait|pas du tout|pas d|d['’]accord|ni d)/i.test(String(r[0])));
      // Secteurs : 2 ou 3 modalités. Libellés longs : barres horizontales (ordre conservé si ordonnées).
      const long = rows.some(r => String(r[0]).length > 18), kind = rows.length === 2 || (rows.length === 3 && !ordered) ? 'pie' : ordered && !long ? 'col' : 'bar';
      const shown = kind === 'bar' && !ordered ? [...rows].sort((a, b) => b[1] - a[1]) : rows;
      const c = document.createElement('canvas');
      c.width = 600; c.height = kind === 'pie' ? 240 : kind === 'col' ? 300 : 44 * rows.length + 12;
      const g = c.getContext('2d'), max = Math.max(...rows.map(r => r[1])), label = r => `${r[1]} (${r[2]} %)`;
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.font = '15px Arial';
      const paint = (i, fn) => { g.fillStyle = colors().bar; g.globalAlpha = i % 2 ? 0.55 : 1; fn(); g.globalAlpha = 1; };
      if (kind === 'pie') {
        const total = rows.reduce((a, r) => a + r[1], 0); let from = -Math.PI / 2;
        rows.forEach((r, i) => { const to = from + 2 * Math.PI * r[1] / total; paint(i, () => { g.beginPath(); g.arc(130, 120, 100, from, to); g.arc(130, 120, 55, to, from, true); g.fill(); g.fillRect(270, 85 + 40 * i, 18, 18); }); g.fillStyle = '#111'; g.fillText(`${String(r[0]).slice(0, 22)} : ${label(r)}`, 298, 100 + 40 * i); from = to; });
      } else if (kind === 'col') {
        const step = 600 / rows.length; g.textAlign = 'center';
        rows.forEach((r, i) => { const v = 220 * r[1] / max, x = step * i + step / 2; paint(i, () => g.fillRect(x - step * 0.3, 260 - v, step * 0.6, v)); g.fillStyle = '#111'; g.fillText(label(r), x, 253 - v, step - 4); g.fillText(String(r[0]), x, 282, step - 4); });
      } else shown.forEach((r, i) => { const w = 270 * r[1] / max, y = 10 + 44 * i; paint(i, () => g.fillRect(200, y, w, 28)); g.fillStyle = '#111'; g.fillText(String(r[0]).slice(0, 24), 8, y + 19); g.fillText(label(r), 206 + w, y + 19); });
      html += `<div class="bl" data-d="${esc(rows.map(r => r.join(' | ')).join(' ; '))}"><p><img width="600" height="${c.height}" src="${c.toDataURL('image/png')}" alt=""></p><p class="cap"><b>Figure ${++fig} : ${esc(title)}</b></p>${sentence('La figure', fig, text)}</div>`;
    };
    const histogram = name => {
      const x = col(name).map(v => noriaParseNum(v)).filter(isFinite), lo = Math.min(...x), hi = Math.max(...x);
      if (x.length < 10 || hi === lo) return false;
      const w = (hi - lo) / 6, f1 = v => fr(v, Number.isInteger(w) ? 0 : 1);
      const rows = [0, 1, 2, 3, 4, 5].map(i => { const k = x.filter(v => Math.min(5, Math.floor((v - lo) / w)) === i).length; return [`${f1(lo + i * w)}-${f1(lo + (i + 1) * w)}`, k, fr(100 * k / x.length)]; });
      figure(`Distribution de ${name}`, rows, `montre la distribution de ${name} sur ${x.length} observations (de ${fr(lo)} à ${fr(hi)}).`);
      return true;
    };
    const grouped = (title, names, table, text) => {
      const c = document.createElement('canvas'); c.width = 600; c.height = 310;
      const g = c.getContext('2d'), step = 600 / table.length, bw = step * 0.8 / names.length;
      g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 310); g.font = '13px Arial';
      const paint = (j, fn) => { g.fillStyle = colors().bar; g.globalAlpha = 1 - j * 0.25; fn(); g.globalAlpha = 1; };
      names.forEach((n, j) => { paint(j, () => g.fillRect(10 + j * 145, 8, 14, 14)); g.fillStyle = '#111'; g.textAlign = 'left'; g.fillText(n, 30 + j * 145, 20, 115); });
      g.textAlign = 'center';
      table.forEach((r, i) => { const counts = names.map((n, j) => parseInt(r[j + 1], 10)), total = counts.reduce((a, b) => a + b, 0);
        counts.forEach((k, j) => { const pc = total ? 100 * k / total : 0, x = step * i + step * 0.1 + bw * j, v = 2.1 * pc; paint(j, () => g.fillRect(x, 270 - v, bw - 2, v)); g.fillStyle = '#111'; g.fillText(`${Math.round(pc)} %`, x + bw / 2, 264 - v, bw); });
        g.fillText(String(r[0]), step * i + step / 2, 292, step - 4); });
      html += `<div class="bl" data-d="${esc(table.map(r => r.slice(0, names.length + 1).join(' | ')).join(' ; '))}"><p><img width="600" height="310" src="${c.toDataURL('image/png')}" alt=""></p><p class="cap"><b>Figure ${++fig} : ${esc(title)}</b></p>${sentence('La figure', fig, text)}</div>`;
    };
    const freq = name => { const x = col(name).filter(v => v !== null); return { total: x.length, rows: levels(name).map(l => { const k = x.filter(v => v === l).length; return [l, k, fr(100 * k / x.length)]; }) }; };
    const stats = name => { const x = col(name).map(v => noriaParseNum(v)).filter(isFinite), m = x.reduce((a, b) => a + b, 0) / x.length; return { n: x.length, m, sd: Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1)), min: Math.min(...x), max: Math.max(...x) }; };
    const main = rows => { const k = Math.max(...rows.map(r => r[1])), t = rows.filter(r => r[1] === k); return t.length > 1 ? `des effectifs égaux pour ${t.map(r => `« ${r[0]} »`).join(' et ')} (${t[0][2]} % chacun)` : `une prédominance de « ${t[0][0]} » (${t[0][2]} %)`; };
    // Une variable = un tableau OU une figure, jamais les deux.
    const picked = [...document.querySelectorAll('.plFig')].filter(e => e.checked).map(e => e.value);
    let descFigs = 0;
    const wantFig = (name, f) => f.rows.length >= 2 && (document.querySelector('.plFig') ? picked.includes(name) : descFigs++ < (FIGS[level] || FIGS.master)[0]);
    // Questions ayant les mêmes réponses : un seul tableau.
    const section = (names, title) => {
      const groups = new Map();
      names.forEach(v => { const L = num(v) ? [] : levels(v), k = L.length >= 2 && L.length <= 5 ? [...L].map(plain).sort().join('|') : `#${v}`; groups.set(k, [...(groups.get(k) || []), v]); });
      groups.forEach(g => {
        if (g.length < 2) return describe(g[0]);
        const L = levels(g[0]), all = g.map(v => ({ v, f: freq(v) }));
        sub(`${title} : réponses « ${L.join(' / ')} »`);
        add(`${title} (${L.join(' / ')})`, ['Question', 'Effectif', ...L.map(l => `${l} n (%)`)], all.map(({ v, f }) => [v, f.total, ...L.map(l => { const r = f.rows.find(x => plain(x[0]) === plain(l)); return r ? `${r[1]} (${r[2]})` : '0'; })]), `montre, pour chaque question, ${all.map(({ v, f }) => `${v} : ${main(f.rows)}`).join(' ; ')}.`);
        all.forEach(({ v, f }) => { if (picked.includes(v) && wantFig(v, f)) figure(`Répartition selon ${v}`, f.rows, `montre ${main(f.rows)}.`); });
      });
    };
    const describe = name => {
      sub(name);
      if (num(name)) { if (picked.includes(name) && histogram(name)) return; const q = stats(name); add(`Description de ${name}`, ['Effectif', 'Moyenne ± écart-type', 'Minimum', 'Maximum'], [[q.n, `${fr(q.m)} ± ${fr(q.sd)}`, fr(q.min), fr(q.max)]], `indique une moyenne de ${fr(q.m)} ± ${fr(q.sd)}.`); return; }
      const f = freq(name);
      if (wantFig(name, f)) figure(`Répartition selon ${name}`, f.rows, `montre ${main(f.rows)}.`);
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
    const test = f => {
      const a = col(f), b = col(dv), pairs = a.map((v, i) => [v, b[i]]).filter(q => q[0] !== null && q[1] !== null);
      if (num(f) && num(dv)) {
        const xy = pairs.map(q => q.map(v => noriaParseNum(v))).filter(q => q.every(isFinite));
        if (xy.length < 4) return null;
        const c = spearman(xy.map(q => q[0]), xy.map(q => q[1]));
        const force = Math.abs(c.rho) < .1 ? 'très faible' : Math.abs(c.rho) < .3 ? 'faible' : Math.abs(c.rho) < .5 ? 'modérée' : 'forte';
        return isFinite(c.rho) ? { f, p: c.p, name: 'Spearman', mes: `rho = ${fr(c.rho, 2)}`, says: c.p < .05 ? ` La corrélation est ${force} (rho = ${fr(c.rho, 2)}) : ${dv} tend à ${c.rho > 0 ? 'augmenter' : 'diminuer'} quand ${f} augmente.` : ` rho = ${fr(c.rho, 2)}.`, head: ['Effectif', 'rho', 'p'], rows: [[c.n, fr(c.rho, 2), pv(c.p)]] } : null;
      }
      if (num(f) || num(dv)) {
        const gi = num(dv) ? 0 : 1, g = gi ? dv : f;
        const groups = levels(g).map(l => ({ l, x: pairs.filter(q => q[gi] === l).map(q => noriaParseNum(q[1 - gi])).filter(isFinite).sort((u, v) => u - v) })).filter(o => o.x.length);
        if (groups.length < 2 || groups.length > 8) return null;
        const q = (x, k) => { const h = (x.length - 1) * k, i = Math.floor(h); return x[i] + (h - i) * ((x[i + 1] ?? x[i]) - x[i]); };
        const p = kruskal(groups.map(o => o.x));
        const meds = groups.map(o => `${o.l} : ${fr(q(o.x, .5))}`).join(' ; ');
        return isFinite(p) ? { f, p, name: groups.length === 2 ? 'Mann-Whitney' : 'Kruskal-Wallis', mes: `Médianes : ${meds}`, says: ` Médianes de ${num(dv) ? dv : f} selon ${g} : ${meds}.`, head: ['Groupe', 'Effectif', 'Médiane [Q1 - Q3]'], rows: groups.map(o => [o.l, o.x.length, `${fr(q(o.x, .5))} [${fr(q(o.x, .25))} - ${fr(q(o.x, .75))}]`]) } : null;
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
      let mes = '-', says = '';
      if (D.length > 2 && !weak) {
        const R = t.map(r => r.reduce((a, b) => a + b, 0)), C = t[0].map((_, j) => t.reduce((a, r) => a + r[j], 0)), N = R.reduce((a, b) => a + b, 0);
        const chi = t.reduce((a, r, i) => a + r.reduce((u, o, j) => { const e = R[i] * C[j] / N; return u + (e ? (o - e) ** 2 / e : 0); }, 0), 0);
        const v = fr(Math.sqrt(chi / (N * (Math.min(R.length, C.length) - 1))), 2);
        mes = `V de Cramér = ${v}`; says = ` V de Cramér = ${v}.`;
      }
      return { f, p, weak, name, mes, says, extra, ors, head, rows };
    };
    const verdict = r => r.weak ? 'comporte des effectifs trop faibles pour conclure.' : `${r.p < .05 ? 'montre une association statistiquement significative' : 'ne montre pas d’association significative'} (${r.name}, p ${r.p < .001 ? '' : '= '}${pv(r.p)}).${r.says || ''}`;
    const all = factors, targets = (objs || []).map(o => o.v);
    factors = factors.filter(f => !targets.includes(f));
    const soc = factors.filter(f => socio.test(plain(f))), others = factors.filter(f => !soc.includes(f));
    const heads = [...new Set(others.map(f => titles[f]))];
    html += `<h1>${esc(val('noriaStudyTheme') || 'Résultats de l’étude')}</h1>`;
    if (level === 'doctorat') { part('Analyse statistique'); html += '<p contenteditable="true">Les variables qualitatives sont décrites par leurs effectifs et pourcentages, les variables quantitatives par la moyenne et l’écart-type. Les associations sont étudiées par le Khi-deux ou le test exact de Fisher, les tests de Mann-Whitney ou de Kruskal-Wallis et la corrélation de Spearman. Le seuil de signification est de 5 %.</p>'; }
    if (soc.length) { part('Caractéristiques des participants'); const drawn = soc.filter(v => picked.includes(v) && (num(v) ? histogram(v) : freq(v).rows.length >= 2 && (figure(`Répartition selon ${v}`, freq(v).rows, `montre ${main(freq(v).rows)}.`), true))); const rest = soc.filter(v => !drawn.includes(v)); if (rest.length) profile(rest); }
    if (heads.length) { part('Description des variables étudiées'); heads.forEach(h => { sub(h); const k = h3, mark = html.length; section(others.filter(f => titles[f] === h), h); h3 = k; html = html.slice(0, mark) + html.slice(mark).replace(/<h3[^>]*>[\s\S]*?<\/h3>/g, ''); }); }
    const block = (title, factors, links) => {
    part(title);
    const f = freq(dv);
    if (num(dv)) { const q = stats(dv); add(`Description de ${dv}`, ['Effectif', 'Moyenne ± écart-type'], [[q.n, `${fr(q.m)} ± ${fr(q.sd)}`]], `indique une moyenne de ${fr(q.m)} ± ${fr(q.sd)}.`); histogram(dv); }
    else figure(`Répartition selon ${dv}`, f.rows, `montre ${main(f.rows)}.`);
    const res = links ? factors.map(test).filter(Boolean) : [];
    if (!res.length) return;
    part(`Facteurs associés à la variable « ${dv} »`);
    const hasOR = res.some(r => r.ors && r.ors.length), ref = D => hasOR ? ` L’OR brut porte sur la réponse « ${D} ».${res.some(r => (r.ors || []).some(o => o.join(' ').includes('*'))) ? ' * : case nulle corrigée (0,5).' : ''}` : '';
    const verdict_ = r => r.weak ? 'Effectifs insuffisants' : r.p < .05 ? 'Significatif' : 'Non significatif';
    const recapTable = () => add(`Synthèse des associations avec ${dv}`, hasOR ? ['Facteur', 'Comparaison', 'OR brut', 'IC 95 %', 'p'] : ['Facteur', 'Mesure', 'p'], hasOR
      ? res.flatMap(r => (r.ors && r.ors.length ? r.ors : [['-', '-', '-']]).map((o, i) => [i ? '' : r.f, ...o, i ? '' : r.weak ? '-' : pv(r.p)]))
      : res.map(r => [r.f, r.mes || '-', r.weak ? '-' : pv(r.p)]), `${synthesis(res, dv)}.${ref(levels(dv).find(d => /^(oui|yes)$/.test(plain(d))) || levels(dv)[1])}`);
    const recap = () => {
      recapTable();
      if (!hasOR) html += `<p><i>Tests utilisés : ${esc([...new Set(res.map(r => r.name))].map(n => `${n} (${res.filter(r => r.name === n).map(r => r.f).join(', ')})`).join(' ; '))}.</i></p>`;
    };
    if (bts) recap();
    else { const top2 = res.filter(x => !x.weak && x.p < .05 && x.rows && x.rows.length <= 4).sort((a, b) => a.p - b.p).slice(0, (FIGS[level] || FIGS.master)[1]); res.forEach(r => { sub(`${r.f} et ${dv}`); add(`${dv} selon ${r.f}`, r.head, r.rows, verdict(r) + (r.extra || '')); const names = (r.head || []).filter(t => / n \(%\)$/.test(t)).map(t => t.replace(/ n \(%\)$/, '')); if (top2.includes(r) && names.length >= 2 && names.length <= 4 && r.rows.length <= 4) grouped(`${dv} selon ${r.f}`, names, r.rows, `compare les pourcentages de ${dv} selon ${r.f}.`); }); if (long) { sub('Synthèse'); recap(); } }
      adjusted(factors);
    };
    // Analyse ajustée : seulement si la variable est en deux classes et les effectifs suffisants.
    const adjusted = factors => {
      part(`Analyse ajustée des facteurs associés à « ${dv} »`);
      const no = why => { html += `<p>Cette analyse n’a pas été faite : ${esc(why)} Montrez ce point à votre encadreur.</p>`; };
      const D = levels(dv);
      if (num(dv) || D.length !== 2) return no('Noria ne la fait pour l’instant que pour une variable à deux réponses (oui/non).');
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
      if (terms.length && !small) return no('aucune personne n’a répondu à toutes les questions choisies, ou un groupe est vide. Gardez 5 à 7 facteurs et retirez les questions posées seulement à certains répondants.');
      if (!terms.length || small < 10 * terms.length) return no(`trop peu de personnes pour analyser ces facteurs ensemble (${small} dans le plus petit groupe, au moins ${10 * terms.length} recommandées).`);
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

  // Largeur de chaque colonne (en twips) selon son contenu ; le total remplit la page A4 (9026).
  // Sans ces largeurs, Word mobile, WPS et Google Docs écrasent les colonnes.
  function columnWidths(rows, page = 9026) {
    const n = Math.max(...rows.map(r => r.length));
    const size = k => k * 105 + 240;
    const cols = Array.from({ length: n }, (_, j) => {
      const texts = rows.map(r => String(r[j] ?? ''));
      const min = size(Math.min(16, Math.max(3, ...texts.flatMap(t => t.split(/\s+/)).map(w => w.length))));
      return { min, want: Math.max(min, size(Math.min(40, Math.max(...texts.map(t => t.length))))) };
    });
    const min = cols.reduce((a, c) => a + c.min, 0), extra = cols.reduce((a, c) => a + c.want - c.min, 0);
    const out = cols.map(c => Math.floor(min >= page ? page * c.min / min : extra > page - min ? c.min + (page - min) * (c.want - c.min) / extra : page * c.want / (min + extra)));
    out[n - 1] += page - out.reduce((a, b) => a + b, 0);
    return out;
  }
  if (typeof module !== 'undefined') module.exports.columnWidths = columnWidths;

  // Un seul style pour l'aperçu et le fichier Word : page blanche, Times New Roman, titres à la couleur des tableaux.
  const titleColor = () => colors().text === '#111111' ? '#111111' : colors().head;
  const previewStyle = () => `<style>
#plDoc{background:#fff;color:#111;width:601px;padding:16px;font:11pt/1.2 'Times New Roman',serif;text-align:left}
#plDoc h1,#plDoc h2,#plDoc h3{font-family:'Times New Roman',serif !important;font-weight:700 !important;letter-spacing:0 !important;color:${titleColor()} !important;line-height:1.2;margin:6pt 0}
#plDoc h1{font-size:18pt !important;text-align:center}
#plDoc h2{font-size:14pt !important}
#plDoc h3{font-size:12pt !important}
#plDoc p{color:#111;margin:6pt 0;font-size:11pt;text-align:justify}
#plDoc p.cap{text-align:center}
#plDoc table{font-size:10pt;margin-bottom:12pt}
#plDoc th,#plDoc td{font-size:10pt;letter-spacing:0;line-height:1.15;border:1px solid #c7d2e5;text-transform:none}
#plDoc img{display:block;margin:0 auto;width:480px;height:auto;max-width:none}
</style>`;

  // Convertit l'aperçu en vrai fichier .docx
  function toDocx(d, rootEl) {
    const out = [], line = { style: 'single', size: 4, color: 'C7D2E5' };
    const walk = el => {
      const tag = el.tagName;
      if (tag === 'DIV') return [...el.children].forEach(walk);
      if (tag === 'TABLE') {
        const grid = [...el.querySelectorAll('tr')].map(r => [...r.children]), widths = columnWidths(grid.map(r => r.map(c => c.textContent)));
        out.push(new d.Table({ width: { size: widths.reduce((a, b) => a + b, 0), type: d.WidthType.DXA }, columnWidths: widths, layout: d.TableLayoutType.FIXED, rows: grid.map((r, i) => new d.TableRow({ tableHeader: i === 0, cantSplit: true, children: r.map((c, j) => new d.TableCell({ width: { size: widths[j], type: d.WidthType.DXA }, shading: { fill: i === 0 ? colors().head.slice(1) : i % 2 ? 'FFFFFF' : 'EEF3FA', type: 'clear', color: 'auto' }, borders: { top: line, bottom: line, left: line, right: line }, margins: { top: 60, bottom: 60, left: 100, right: 100 }, children: [new d.Paragraph({ spacing: { line: 240 }, keepNext: grid.length <= 30 && i < grid.length - 1, alignment: j ? 'center' : 'left', children: [new d.TextRun({ text: c.textContent, bold: i === 0, color: i === 0 ? colors().text.slice(1) : c.classList.contains('sig') ? 'C00000' : '111111', size: 20 })] })] })) })) }), new d.Paragraph(''));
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
      out.push(new d.Paragraph({ heading, alignment: cap || tag === 'H1' ? 'center' : tag === 'P' ? 'both' : 'left', indent: el.getAttribute('class') === 'ref' ? { left: 720, hanging: 720 } : undefined, keepNext: cap, spacing: { before: 120, after: 120 }, children: [new d.TextRun({ text: el.textContent, bold: cap || !!heading })] }));
    };
    [...rootEl.children].forEach(walk);
    const pref = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const font = pref('noriaWordFont') || 'Times New Roman', size = (+pref('noriaWordSize') || 11) * 2, spacing = Math.round((+pref('noriaWordLine') || 1) * 240), color = titleColor().slice(1), title = size => ({ run: { font, size, bold: true, color } });
    return new d.Document({ styles: { default: { document: { run: { font, size, color: '111111' }, paragraph: { spacing: { line: spacing } } }, title: title(36), heading1: title(28), heading2: title(24) } }, sections: [{ children: out }] });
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
      <p>Variables et grands titres (modifiables) :</p>${usable.map(v => `<div style="display:flex;gap:6px"><label style="flex:1"><input type="checkbox" class="plVar" value="${esc(v.name)}" style="width:auto"> ${esc(v.name)}</label><label title="Garder en figure"><input type="checkbox" class="plFig" value="${esc(v.name)}" style="width:auto"> Figure</label><input class="plHead" value="${esc(head(v.name))}" style="flex:1"></div>`).join('')}
      <button class="btn btn-primary" id="plTitles">Proposer les titres avec l’IA (3 chimis)</button> <button class="btn btn-primary" id="plGo">Produire les résultats</button><p id="plMsg"></p><div id="plOut"></div>`;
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
    // Précoche les figures selon le niveau (maximums, pas des quotas).
    $('plMode').insertAdjacentHTML('afterend', '<p id="plFigInfo" style="font-size:.9em"></p>');
    const preFig = () => {
      const [max, cmp, name] = FIGS[$('plMode').value] || FIGS.master;
      $('plFigInfo').textContent = `${name} : jusqu’à ${max} figures descriptives, ${cmp} comparaison(s) et la figure de la variable dépendante. Cochez « Figure » pour choisir ; suivez le guide de votre école.`;
      if (figTouched) return warnFig();
      document.querySelectorAll('.plFig').forEach(e => { e.checked = false; });
      [...document.querySelectorAll('.plFig')].map(e => { const x = DATA.map(r => r[e.value]).filter(v => !noriaIsMissing(v)), c = {}; x.forEach(v => c[v] = (c[v] || 0) + 1); const n = Object.values(c); return { e, score: n.length >= 2 && n.length <= 5 && x.length > DATA.length * .7 ? -n.reduce((a, k) => a + k / x.length * Math.log(k / x.length), 0) / Math.log(n.length) : 0 }; }).filter(o => o.score).sort((a, b) => b.score - a.score).slice(0, max).forEach(o => o.e.checked = true);
    };
    let figTouched = false;
    const warnFig = () => {
      const max = (FIGS[$('plMode').value] || FIGS.master)[0], k = document.querySelectorAll('.plFig:checked').length;
      if (k > max) $('plFigInfo').textContent += ` ⚠️ ${k} figures cochées : toutes seront produites, au-delà des ${max} conseillées.`;
    };
    document.querySelectorAll('.plFig').forEach(e => e.addEventListener('change', () => {
      figTouched = true;
      // Une figure cochée inclut automatiquement la variable.
      const v = [...document.querySelectorAll('.plVar')].find(x => x.value === e.value);
      if (e.checked && v && !v.checked) v.click();
      preFig();
    }));
    $('plMode').addEventListener('change', preFig); preFig();
    // Reprend le dernier score créé comme variable dépendante (classe d'abord).
    const made = Object.values(root.__noriaScores || {}).pop(), target = made && (root.__noriaPrefer === 'num' ? [made.score] : [made.level, `${made.score} (classe)`, made.score]).find(x => x && [...$('plDv').options].some(o => o.value === x));
    if (target) {
      $('plDv').value = target; $('plDv').onchange();
      $('plDv').insertAdjacentHTML('afterend', `<p style="padding:8px;border-radius:8px;background:#dcfce7;color:#166534">Score créé, choisi comme variable dépendante : <b>${esc(target)}</b>. Vous pouvez en choisir une autre.</p>`);
    }
    $('plAI').insertAdjacentHTML('afterend', '<p style="font-size:.9em">La discussion, la conclusion et les recommandations sont rédigées seulement avec « Avec IA (chimis) ».</p>');
    $('plGo').insertAdjacentHTML('beforebegin', '<p style="padding:10px;border-radius:8px;background:#eff6ff;color:#1e3a8a">Word inclus dès Standard. Projets par an : Standard 1, Avancé 2, Professionnel 4, Premium 10 (Institution : 2 par compte). Jusqu’à 10 versions par projet. L’écran reste accessible sans ce droit.<br><b id="plQuota" role="status"></b></p>');
    quotaUI();
    refsUI();
    // Une seule réponse : le score retenu, ou le score à créer, sinon la proposition de l'IA.
    const hideAI = () => { if ($('plSuggest')) $('plSuggest').style.display = 'none'; if ($('plAdvice')) $('plAdvice').textContent = ''; };
    const showAI = () => { if ($('plSuggest')) $('plSuggest').style.display = ''; };
    const asked = wantsScore(['noriaStudyTheme', 'noriaGeneralObjective', 'noriaSpecificObjectives'].map(val).join(' '));
    const needScore = !made && !notScore && (asked || (root.noriaScoreSheet && root.noriaScoreSheet().length > 0));
    if (target) hideAI();
    else if (needScore) {
      hideAI();
      const any = root.noriaQuestions && root.noriaQuestions().length > 1;
      $('plDv').insertAdjacentHTML('afterend', `<div id="plNeed" style="padding:10px;border-radius:8px;background:#fef3c7;color:#92400e"><b>Créez d’abord le score.</b><p>${any ? 'Validez la fiche « Score possible » plus bas, ou cochez vous-même les questions.' : 'Aucune question de votre base ne semble permettre de le construire : vérifiez votre fichier.'}</p>${any ? '<button type="button" id="plKnow">Il y a des bonnes réponses</button> <button type="button" id="plView">Avis ou fréquences</button> ' : ''}<button type="button" id="plNoScore">Ce n’est pas un score</button></div>`);
      if (any) { $('plKnow').onclick = () => root.noriaStartScore(); $('plView').onclick = () => root.noriaPrepareScore([], 'attitudes'); }
      $('plNoScore').onclick = () => { notScore = true; $('plNeed').remove(); showAI(); };
    }
    $('plGo').onclick = async () => {
      const level = $('plMode').value, mode = level === 'master' || level === 'doctorat' ? 'detail' : 'court', dv = $('plDv').value, useAI = !!$('plAI').value;
      const picks = [...document.querySelectorAll('.plObj')], types = [...document.querySelectorAll('.plType')];
      const chosenObjs = picks.map((e, k) => ({ text: e.dataset.t, v: e.value, links: types[k].value === 'links' })).filter(o => o.v);
      const objs = chosenObjs.length ? picks.map((e, k) => ({ text: e.dataset.t, v: e.value, links: types[k].value === 'links' })).filter(o => o.v || typed.includes(o.text)) : null, skipped = objs ? picks.filter((e, k) => !e.value && (typed.includes(e.dataset.t) || types[k].value === 'links')).map(e => e.dataset.t) : [];
      if (skipped.length && !confirm(`Ces objectifs n’ont pas de colonne et ne seront pas traités : ${skipped.join(' ; ')}. Continuer ?`)) return;
      if ($('plNeed') && !chosenObjs.length && !confirm('Votre étude semble demander un score, pas encore créé. Continuer avec une seule variable ?')) return;
      if (!objs && !dv) return alert('Choisissez d’abord la variable dépendante.');
      const factors = boxes.filter(i => i.checked && (objs || i.value !== dv)).map(i => i.value);
      const heads = [...document.querySelectorAll('.plHead')];
      const titles = Object.fromEntries(boxes.map((i, k) => [i.value, heads[k].value.trim() || 'Variables étudiées']));
      const left = COLS.map(v => v.name).filter(v => !(objs ? objs.some(o => o.v === v) : v === dv) && !factors.includes(v)).map(v => [v, usable.some(u => u.name === v) ? 'Non cochée' : 'Identifiant, texte libre ou plus de 8 modalités']);
      $('plOut').innerHTML = `<button class="btn btn-secondary" id="plDl">Télécharger pour Word</button>${previewStyle()}<div style="overflow-x:auto"><div id="plDoc">${document_(dv, factors, titles, level, objs)}</div></div>`;
      stripNumbers($('plDoc'), COLS.map(c => c.name));
      const html = () => $('plDoc').innerHTML.replace(/ contenteditable="true"/g, '');
      $('plDl').onclick = async () => {
        $('plDl').disabled = true;
        try {
          const blocks = [], walk = el => {
            if (el.tagName === 'TABLE') return blocks.push({ t: 'table', rows: [...el.rows].map(r => [...r.cells].map(c => c.textContent)), red: [...el.rows].flatMap((r, i) => [...r.cells].flatMap((c, j) => c.classList.contains('sig') ? [`${i}:${j}`] : [])) });
            if (el.tagName === 'IMG') return blocks.push({ t: 'img', data: el.getAttribute('src'), w: +el.getAttribute('width'), h: +el.getAttribute('height') });
            if (el.querySelector('table, img, p, h2, h3')) return [...el.children].forEach(walk);
            const c = el.getAttribute('class');
            blocks.push({ t: c === 'cap' || c === 'ref' ? c : ({ H1: 'h1', H2: 'h2', H3: 'h3' })[el.tagName] || 'p', text: el.textContent });
          };
          [...$('plDoc').children].forEach(walk);
          const res = await fetch('/.netlify/functions/exportWord', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await window.auth.currentUser.getIdToken() }, body: JSON.stringify({ blocks, style: (k => ({ color: titleColor(), head: colors().head, text: colors().text, font: k('noriaWordFont') || 'Times New Roman', size: +(k('noriaWordSize') || 11), line: +(k('noriaWordLine') || 1) }))(k => { try { return localStorage.getItem(k); } catch (e) { return null; } }) }) });
          const d = await res.json().catch(() => ({}));
          if (!res.ok || !d.file) throw new Error(d.error || `erreur ${res.status}`);
          quotaUI();
          const a = document.createElement('a');
          // Fonction serveur à jour (v: 2) : son fichier est utilisé. Sinon le navigateur met en forme.
          if (d.v === 2) a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(d.file), c => c.charCodeAt(0))], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
          else {
            if (window.noriaLoadExportLibs) await window.noriaLoadExportLibs();
            const lib = getDocxLib();
            if (!lib) throw new Error('bibliothèque Word non chargée, vérifiez la connexion');
            a.href = URL.createObjectURL(await lib.Packer.toBlob(toDocx(lib, $('plDoc'))));
          }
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
      const tooMany = size > 12;
      if (!confirm(`La rédaction IA des résultats coûte ${tooMany ? 0 : calls * rate} chimis. La discussion et la conclusion seront débitées en plus par le serveur (et peuvent exiger un forfait). Continuer ?`)) return;
      $('plGo').disabled = true;
      let done = 0, error = '';
      try {
        const token = await window.auth.currentUser.getIdToken();
        for (let k = 0; !tooMany && k < blocks.length; k += size) {
          $('plMsg').textContent = `Rédaction de la partie ${k / size + 1} sur ${calls}…`;
          const items = blocks.slice(k, k + size).map((el, i) => ({ id: k + i, text: 'Grand titre : ' + heading(el) + '\n' + el.querySelector('b').textContent + '\n' + (el.getAttribute('data-d') || '') + '\n' + [...el.querySelectorAll('tr')].map(r => [...r.cells].map(x => x.textContent).join(' | ')).join('\n') + '\n' + el.querySelector('.it').textContent }));
          const res = await fetch('/.netlify/functions/writeResults', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ mode, level, theme: val('noriaStudyTheme'), items }) });
          if (!res.ok) { error = (await res.json().catch(() => ({}))).error || `Erreur serveur ${res.status}`; continue; }
          (await res.json()).items.forEach(x => { const it = blocks[x.id].querySelector('.it'), ref = (it.textContent.match(/tableau (\d+)/i) || [])[1];
            // Le texte de l’IA remplace la phrase automatique (plus de récitation en double).
            it.textContent = !ref || new RegExp(`tableau\\s+${ref}\\b`, 'i').test(x.text) ? x.text : `${x.text} (tableau ${ref})`; done++; });
        }
      } catch (e) { error = e.message; }
      $('plMsg').textContent = (error ? `Problème : ${error} ` : '') + `${done} texte(s) rédigé(s) par l’IA sur ${blocks.length}. ${done < blocks.length ? 'Les autres gardent la phrase automatique. ' : ''}Relisez avant d’exporter.`;
      const summary = (tooMany ? 'Trop de tableaux pour rédiger chaque interprétation : les phrases automatiques sont gardées. ' : '') + $('plMsg').textContent;
      $('plDl').disabled = true;
      try {
        $('plMsg').textContent = 'Rédaction de la discussion et de la conclusion…';
        const wrong = await writeSections(await window.auth.currentUser.getIdToken(), level, refList());
        $('plMsg').textContent = summary + ' Discussion et conclusion ajoutées.' + (wrong.length ? ` ⚠️ Chiffres absents des tableaux, à corriger : ${wrong.join(' ; ')}` : '');
      } catch (e) { $('plMsg').textContent = `${summary} Discussion ou conclusion non rédigée : ${e.message}`; }
      $('plDl').disabled = false;
      $('plGo').disabled = false;
    };
  };
})(typeof window !== 'undefined' ? window : {});
