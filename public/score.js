// Créer un score de connaissances ou classer des mesures. Calcul local, sans IA.
(function (root) {
  const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/’/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  const empty = v => ['', 'na', 'n/a', '#n/a', 'nan', 'null', 'undefined'].includes(norm(v));
  const parts = v => String(v).split(/[;|,\n]/).map(norm).filter(Boolean);
  const num = v => { const t = String(v ?? '').replace(/\s/g, '').replace(',', '.'); return /^\d+(\.\d+)?$/.test(t) ? +t : NaN; };

  // cols : [{col, group, multi, good:[], options:[]}]. Même "group" = une seule question.
  function scoreRow(cols, row, perItem, blankZero) {
    if (cols.every(c => empty(row[c.col])) || (!blankZero && cols.some(c => empty(row[c.col])))) return { score: null };
    const q = {}; let max = 0, score = 0;
    cols.forEach(c => {
      const blank = empty(row[c.col]), good = c.good.map(norm);
      const got = blank ? [] : c.multi ? parts(row[c.col]) : [norm(row[c.col])];
      let marks;
      if (!c.multi) marks = [!blank && good.includes(got[0])];
      else if (perItem) marks = [...new Set(c.options.map(norm).concat(good))].map(o => !blank && got.includes(o) === good.includes(o));
      else marks = [!blank && good.length === new Set(got).size && good.every(g => got.includes(g))];
      if (perItem) { max += marks.length; score += marks.filter(Boolean).length; }
      else (q[c.group || c.col] = q[c.group || c.col] || []).push(marks[0]);
    });
    if (!perItem) Object.values(q).forEach(m => { max++; if (m.every(Boolean)) score++; });
    return { score, max };
  }

  // Valeurs en g/L, IMC en kg/m². "ok" = bornes plausibles.
  const M = {
    imc: { label: 'IMC', src: 'OMS adultes : <18,5 maigreur ; <25 normal ; <30 surpoids ; sinon obésité', ok: [10, 80], f: v => v < 18.5 ? 'Maigreur' : v < 25 ? 'Normal' : v < 30 ? 'Surpoids' : 'Obésité' },
    gly: { label: 'Glycémie à jeun', re: /glyc(?!.*(hba|glyquee|glycee))/, src: 'g/L : <0,70 basse ; <1,10 normale ; <1,26 intermédiaire ; ≥1,26 à confirmer (OMS)', ok: [0.2, 7], k: 0.1802, f: v => v < 0.7 ? 'Basse' : v < 1.1 ? 'Normale' : v < 1.26 ? 'Intermédiaire' : 'Évocatrice de diabète' },
    ct: { label: 'Cholestérol total', re: /^(?!.*(hdl|ldl)).*(cholest|^ct$)/, src: 'élevé si ≥2,00 g/L (NCEP)', ok: [0.5, 8], k: 0.3867, f: v => v >= 2 ? 'Élevé' : 'Normal' },
    ldl: { label: 'LDL', re: /ldl/, src: 'élevé si ≥1,60 g/L (NCEP)', ok: [0.1, 6], k: 0.3867, f: v => v >= 1.6 ? 'Élevé' : 'Normal' },
    hdl: { label: 'HDL', re: /hdl/, src: 'bas si <0,40 (homme) ou <0,50 g/L (femme) (syndrome métabolique)', ok: [0.05, 2], k: 0.3867, f: (v, s) => s ? (v < (s === 'f' ? 0.5 : 0.4) ? 'Bas' : 'Normal') : null },
    tg: { label: 'Triglycérides', re: /triglyc|^tg$/, src: 'élevés si ≥1,50 g/L (NCEP)', ok: [0.1, 30], k: 0.8857, f: v => v >= 1.5 ? 'Élevés' : 'Normaux' }
  };
  function classify(id, raw, unit, sex) {
    let v = num(raw); if (isNaN(v)) return null;
    if (unit === 'mgdl') v /= 100; if (unit === 'mmol') v *= M[id].k;
    return v < M[id].ok[0] || v > M[id].ok[1] ? null : M[id].f(v, sex);
  }
  const sexOf = v => /^(f|femme|feminin)$/.test(norm(v)) ? 'f' : /^(h|m|homme|masculin)$/.test(norm(v)) ? 'm' : '';

  const byCuts = (raw, cuts, names) => { const v = num(raw); return isNaN(v) ? '' : names[cuts.filter(c => v >= c).length]; };
  // Grille : points par réponse ; question inversée = max + min - points. Une réponse absente ou inconnue : pas de score.
  function gridScore(cols, row, points, inverted) {
    const all = Object.values(points), flip = Math.max(...all) + Math.min(...all); let t = 0;
    for (const c of cols) { const k = norm(row[c]); if (!(k in points)) return null; t += inverted.includes(c) ? flip - points[k] : points[k]; }
    return t;
  }
  if (typeof module !== 'undefined') module.exports = { scoreRow, classify, sexOf, byCuts, gridScore };
  if (!root.document) return;

  const anchor = document.querySelector('#tab-method .noria-theme-card');
  if (!anchor) return;
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `<div class="card-title">Préparer vos variables</div>
    <details><summary>J’ai un protocole, un corrigé ou un questionnaire</summary><p>Collez ici les passages utiles. Ils restent sur votre appareil. Vérifiez qu’ils concernent bien votre étude.</p><textarea id="sc_doc" rows="4"></textarea></details>
    <div id="scBody"></div>`;
  anchor.after(card);
  const $ = id => document.getElementById(id), box = $('scBody'), all = s => [...box.querySelectorAll(s)];
  const h = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const options = (name, multi) => [...new Map(DATA.filter(r => !empty(r[name])).flatMap(r => multi ? String(r[name]).split(/[;|,\n]/) : [String(r[name])]).map(x => [norm(x), x.trim()]).filter(e => e[0])).values()];
  const pick = (id, re) => `<select id="${id}"><option value="">Choisir une colonne</option>${COLS.map(c => `<option${re && re.test(norm(c.name)) ? ' selected' : ''}>${h(c.name)}</option>`).join('')}</select>`;
  const boxes = (list, on) => list.map(x => `<label style="display:block"><input type="checkbox" value="${h(x)}"${on.includes(x) ? ' checked' : ''}> ${h(x)}</label>`).join('');
  const checked = sel => all(sel + ' input:checked').map(e => e.value);
  function add(name, values) {
    if (COLS.some(c => c.name === name) && !confirm(`La colonne « ${name} » existe déjà. La remplacer ?`)) return false;
    DATA.forEach((r, i) => r[name] = values[i] ?? '');
    const col = { name, type: detectType(name) }, i = COLS.findIndex(c => c.name === name);
    i < 0 ? COLS.push(col) : COLS[i] = col;
    initDataUI(); return true;
  }
  const remember = (S, kind, level) => {
    const cut = root.__noriaCut;
    let limit = NaN;
    if (cut !== undefined && cut !== '') {
      const pct = /^\s*(\d+(?:[.,]\d+)?)\s*%\s*$/.exec(cut), pts = Object.values(S.p || {}), lo = kind === 'grille' ? Math.min(...pts) : 0, hi = kind === 'grille' ? Math.max(...pts) : 1;
      limit = pct ? S.q.length * (lo + parseFloat(pct[1].replace(',', '.')) / 100 * (hi - lo)) : Number(String(cut).replace(',', '.'));
    }
    if (!isNaN(limit)) {
      const name = `Bon ${S.name}`;
      if (add(name, DATA.map(r => r[S.name] === '' || r[S.name] == null ? '' : +r[S.name] >= limit - 1e-9 ? 'oui' : 'non'))) level = name;
      root.__noriaCut = '';
    }
    return (root.__noriaScores = root.__noriaScores || {})[S.name] = { kind, score: S.name, level, cols: S.q.slice() };
  };
  let fromPlan = false;
  root.noriaStartScore = () => { fromPlan = true; showTab('method'); choose({ q: [], a: {} }); card.scrollIntoView(); };
  root.noriaStartMeasures = () => { fromPlan = true; showTab('method'); measures(); card.scrollIntoView(); };
  // Une étape à l’écran, avec Retour et Suivant.
  function step(title, html, next, back, label = 'Suivant') {
    box.innerHTML = `<h3>${h(title)}</h3>${html}<p id="sc_msg" role="status"></p>${back ? `<button class="btn btn-secondary" id="sc_back">${title.startsWith('C’est ajouté') ? 'Classer une autre mesure' : 'Retour'}</button> ` : ''}${next ? `<button class="btn btn-primary" id="sc_next">${label}</button>` : ''}`;
    if (back) $('sc_back').onclick = back;
    if (next) $('sc_next').onclick = next;
  }
  const say = t => { $('sc_msg').textContent = t; };
  const done = text => step('C’est ajouté à votre base', `<p>${h(text)}</p>`, fromPlan ? () => { fromPlan = false; home(); showTab('desc'); $('plOpen').click(); } : home, fromPlan ? () => measures() : null, fromPlan ? 'Revenir à mon plan' : 'Préparer autre chose');
  function preview(name, values, extra, back, text) {
    step('Est-ce correct ?', values.slice(0, 3).map((v, i) => `<p>Participant ${i + 1} : <b>${v === null || v === '' ? 'non calculé' : h(v)}</b></p>`).join('') + `<p>${values.filter(v => v === null || v === '').length} non calculé(s) sur ${DATA.length}.</p>`,
      () => { if (add(name, values)) { extra && extra(); done(text); } }, back, 'Oui, ajouter');
  }

  function home() {
    step('Que voulez-vous préparer ?', ['Noter des connaissances (bonne ou mauvaise réponse)', 'Noter des attitudes ou des pratiques (Toujours, Parfois…)', 'Classer une mesure (poids, tension, analyse…)'].map((t, i) => `<button class="btn btn-secondary" data-go="${i}" style="display:block;width:100%;margin-bottom:8px">${t}</button>`).join(''));
    all('[data-go]').forEach(b => b.onclick = () => (typeof DATA === 'undefined' || !DATA.length) ? alert('Importez d’abord votre base.') : [() => choose({ q: [], a: {} }), () => grid({ q: [], p: {}, inv: [] }), measures][b.dataset.go]());
  }
  const usable = () => COLS.map(c => c.name).filter(n => !/^(id|n°|numero|code|nom|prenom|tel|date|age|sexe|genre|profession|niveau|situation|residence|quartier|religion|score|instruction|revenu|poids|taille)/.test(norm(n)) && options(n, true).length <= 15);

  // ---------- connaissances ----------
  function choose(S) {
    step('Quelles questions testent ce que la personne sait ?', `<div id="sc_q">${boxes(usable(), S.q)}</div><label>Nom du score</label><input id="sc_name" value="${h(S.name || 'Score connaissances')}">`,
      () => { S.q = checked('#sc_q'); S.name = $('sc_name').value.trim(); S.q.length && S.name ? question(S, 0) : say('Cochez au moins une question et donnez un nom.'); }, home);
    $('sc_q').insertAdjacentHTML('beforebegin', '<p>Cochez seulement les questions qui ont une bonne réponse. Ne cochez pas ce que la personne a fait.</p>');
  }
  function question(S, i) {
    if (i >= S.q.length) return rules(S);
    const col = S.q[i], a = S.a[col] = S.a[col] || { good: [], multi: DATA.some(r => /[;|]/.test(String(r[col]))) || (DATA.some(r => String(r[col]).includes(',')) && options(col, true).length < options(col).length), group: '' };
    step(`Question ${i + 1} sur ${S.q.length} : quelle réponse est juste ?`, `<p><b>${h(col)}</b></p><div id="sc_o">${boxes([...new Set(options(col, a.multi).concat(a.good))], a.good)}</div>
      <input id="sc_other" placeholder="La bonne réponse n’est pas dans la liste">
      <label style="display:block"><input type="checkbox" id="sc_multi"${a.multi ? ' checked' : ''}> Une case contient plusieurs réponses</label>
      <details><summary>Cette question occupe plusieurs colonnes</summary><input id="sc_group" placeholder="Même nom pour ces colonnes, ex. Q3" value="${h(a.group)}"></details>
      <p><button class="btn btn-secondary" id="sc_idk">Je ne sais pas</button></p>`,
      () => { const o = $('sc_other').value.trim(); a.good = checked('#sc_o').concat(o ? [o] : []); a.group = $('sc_group').value.trim(); a.idk = false; a.good.length ? question(S, i + 1) : say('Cochez la bonne réponse, ou appuyez sur « Je ne sais pas ».'); },
      () => i ? question(S, i - 1) : choose(S));
    $('sc_multi').onchange = () => { a.multi = $('sc_multi').checked; a.good = []; question(S, i); };
    $('sc_idk').onclick = () => { a.idk = true; a.good = []; question(S, i + 1); };
  }
  function rules(S) {
    const back = () => question(S, S.q.length - 1), ask = S.q.filter(c => S.a[c].idk);
    if (ask.length) return step('À demander à votre encadreur', `<p>Cherchez la bonne réponse dans votre protocole ou votre corrigé. Sans elle, le score serait faux.</p><ul>${ask.map(c => `<li>${h(c)}</li>`).join('')}</ul>`, null, back);
    step('Dernières précisions', `<label>Si une réponse manque</label><select id="sc_blank"><option value="1">elle vaut 0</option><option value="">la personne n’a pas de note</option></select>
      <p>Votre protocole classe-t-il les notes ? Sinon, laissez vide.</p><input id="sc_mid" type="number" placeholder="« Moyen » à partir de ? points"><input id="sc_high" type="number" placeholder="« Bon » à partir de ? points">
      ${S.q.some(c => S.a[c].multi) ? '<label><input type="checkbox" id="sc_per"> Mon protocole compte chaque proposition séparément</label>' : ''}`,
      () => {
        const per = !!($('sc_per') || {}).checked, blank = !!$('sc_blank').value;
        const cols = S.q.map(c => ({ col: c, multi: S.a[c].multi, good: S.a[c].good, group: S.a[c].group, options: options(c, S.a[c].multi) }));
        const res = DATA.map(r => scoreRow(cols, r, per, blank)), max = (res.find(r => r.score !== null) || {}).max;
        if (!max) return say('Aucune réponse exploitable.');
        const m = $('sc_mid').value, g = $('sc_high').value, levels = +m > 0 && +g > +m && +g <= max;
        if ((m || g) && !levels) return say(`Donnez deux nombres croissants, au maximum ${max}.`);
        const values = res.map(r => r.score);
        preview(S.name, values, () => { const level = levels && add('Niveau ' + S.name, values.map(v => v === null ? '' : byCuts(v, [+m, +g], ['Faible', 'Moyen', 'Bon']))) ? 'Niveau ' + S.name : ''; remember(S, 'connaissances', level); }, () => rules(S),
          `À écrire dans la méthodologie : chaque ${per ? 'proposition correctement traitée' : 'question entièrement juste'} valait 1 point, sur ${max} points. ${blank ? 'Une réponse manquante valait 0.' : 'Une réponse manquante empêchait le calcul de la note.'}${levels ? ` Niveau moyen à partir de ${m} points, bon à partir de ${g}.` : ''}`);
      }, back);
  }

  const dist = (a, b) => { const d = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } } return d[b.length]; };
  // Fautes probables : réponse rare, à une ou deux lettres d'une réponse fréquente.
  const typos = cols => {
    const count = new Map(), label = new Map();
    cols.forEach(c => DATA.forEach(r => { if (empty(r[c])) return; const k = norm(r[c]); count.set(k, (count.get(k) || 0) + 1); label.set(k, label.get(k) || String(r[c]).trim()); }));
    return [...count].flatMap(([k, n]) => { const best = [...count].filter(([o, m]) => o !== k && m >= 5 * n && k.length >= 8 && dist(k, o) <= 2)[0]; return best ? [{ k, to: best[0], text: label.get(k), toText: label.get(best[0]) }] : []; });
  };
  const SCALES = [
    { type: 'connaissances possibles, à vérifier', re: /^(vrai|faux|ne sait pas|je ne sais pas)$/, scale: 'Bonne réponse 1, sinon 0 (corrigé à fournir par vous)' },
    { type: 'attitudes (avis, sans bonne réponse)', re: /d.?acc/, scale: 'Tout à fait d’accord 4, D’accord 3, Ni l’un ni l’autre 2, Pas d’accord 1, Pas du tout d’accord 0' },
    { type: 'pratiques (fréquence des gestes)', re: /^(toujours|souvent|parfois|rarement|jamais)$/, scale: 'Toujours en haut, Jamais à 0' }
  ];
  function sheet() {
    return SCALES.map(s => {
      const cols = usable().filter(c => { const v = DATA.filter(r => !empty(r[c])).map(r => norm(r[c])); return v.length && v.filter(x => s.re.test(x)).length >= .9 * v.length; });
      return cols.length > 1 ? { ...s, cols, faults: typos(cols) } : null;
    }).filter(Boolean);
  }
  root.noriaScoreSheet = () => sheet();
  root.noriaPrepareScore = (cols, type, name, inv, key) => {
    fromPlan = true; showTab('method');
    if (type === 'connaissances') choose({ q: cols, a: Object.fromEntries(Object.entries(key || {}).map(([c, v]) => [c, { good: [v], multi: false, group: '' }])) }); else grid({ q: cols, a: {}, p: {}, inv: inv || [], name: name || 'Score' });
    card.scrollIntoView();
  };
  // context (thème, objectifs) : les questions qui en reprennent les mots passent avant la limite de 30.
  root.noriaQuestions = context => [...usable()].sort((a, b) => hits(b, context) - hits(a, context)).map(n => { const o = options(n, true); return { n, o: o.map(x => x.slice(0, 60)), m: o.length < options(n).length }; }).filter(v => v.o.length > 1 && v.o.length <= 12).slice(0, 30);

  const hits = (name, context) => context ? [...new Set(norm(context).split(/[^a-z]+/).filter(w => w.length > 4))].filter(w => norm(name).includes(w.slice(0, 5))).length : 0;
  // ---------- attitudes et pratiques ----------
  function grid(S) {
    step('Quelles questions se notent ensemble ?', `<p>Choisissez des questions avec les mêmes réponses possibles.</p><div id="sc_q">${boxes(usable(), S.q)}</div><label>Nom du score</label><input id="sc_name" value="${h(S.name || 'Score pratiques')}">`,
      () => { S.q = checked('#sc_q'); S.name = $('sc_name').value.trim(); S.q.length && S.name ? points(S) : say('Cochez au moins une question et donnez un nom.'); }, home);
  }
  function points(S) {
    const found = typos(S.q);
    if (found.length && !S.merge) return step('Fautes de saisie probables', `<p>Cochez pour compter la première réponse comme la seconde. Vos données ne changent pas.</p>${found.map(f => `<label style="display:block"><input type="checkbox" data-t="${h(f.k)}" checked> « ${h(f.text)} » = « ${h(f.toText)} »</label>`).join('')}`,
      () => { const ok = all('[data-t]').filter(e => e.checked).map(e => e.dataset.t); S.merge = found.filter(f => ok.includes(f.k)); points(S); }, () => grid(S));
    const merged = new Set((S.merge || []).map(f => f.k));
    const opts = [...new Map(S.q.flatMap(c => options(c)).map(o => [norm(o), o])).values()].filter(o => !merged.has(norm(o)));
    if (opts.length > 7) return step('Réponses trop différentes', `<p>Décochez la question dont les réponses ne ressemblent pas aux autres :</p>${S.q.map(c => `<p><b>${h(c)}</b> : ${h(options(c).slice(0, 6).join(', '))}</p>`).join('')}`, null, () => grid(S));
    step('Combien de points vaut chaque réponse ?', `<p>Exemple : Toujours 2, Parfois 1, Jamais 0. Suivez votre protocole.</p>${opts.map(o => `<label>${h(o)}</label><input type="number" data-p="${h(norm(o))}" value="${S.p[norm(o)] ?? ''}">`).join('')}
      <p>Cochez les questions où « Toujours » (ou l’accord) est une mauvaise chose :</p><div id="sc_inv">${boxes(S.q, S.inv)}</div>`,
      () => {
        if (all('[data-p]').some(e => e.value === '')) return say('Donnez des points à chaque réponse. Si vous ne savez pas, consultez votre protocole ou votre encadreur.');
        S.p = Object.fromEntries(all('[data-p]').map(e => [e.dataset.p, +e.value])); S.inv = checked('#sc_inv'); (S.merge || []).forEach(f => { S.p[f.k] = S.p[f.to]; });
        preview(S.name, DATA.map(r => gridScore(S.q, r, S.p, S.inv)), () => remember(S, 'grille', ''), () => points(S), `Méthodologie : points par réponse : ${opts.map(o => `${o} = ${S.p[norm(o)]}`).join(', ')}.${S.inv.length ? ' Questions inversées : ' + S.inv.join(', ') + '.' : ''} Une réponse manquante empêchait le calcul de la note.`);
      }, () => grid(S));
  }

  // ---------- mesures ----------
  const units = '<label>Unité écrite sur vos résultats</label><select id="sc_u"><option value="">Je ne sais pas</option><option value="gl">g/L</option><option value="mgdl">mg/dL</option><option value="mmol">mmol/L</option></select>';
  const lip = {};
  function measures() {
    const list = [['other', 'Autre mesure'], ...Object.entries(M).map(([id, m]) => [id, m.label])];
    step('Quelle mesure voulez-vous classer ?', list.map(([id, l]) => `<button class="btn btn-secondary" data-m="${id}" style="margin:0 6px 6px 0">${l}</button>`).join(''), null, home);
    all('[data-m]').forEach(b => b.onclick = () => b.dataset.m === 'other' ? custom() : known(b.dataset.m));
  }
  function custom() {
    step('Complétez avec les valeurs de votre protocole', `${pick('sc_c')}<input id="sc_a" placeholder="Premier seuil, ex. 11"><input id="sc_l0" placeholder="En dessous, on dit…"><input id="sc_l1" placeholder="À partir de ce seuil, on dit…">
      <details><summary>J’ai un deuxième seuil</summary><input id="sc_b" placeholder="Deuxième seuil"><input id="sc_l2" placeholder="À partir de ce seuil, on dit…"></details>`,
      () => {
        const v = id => $(id).value.trim(), c = v('sc_c'), a = num(v('sc_a')), two = v('sc_b') !== '', b = num(v('sc_b'));
        const names = [v('sc_l0'), v('sc_l1')].concat(two ? [v('sc_l2')] : []);
        if (!c || isNaN(a) || names.some(x => !x) || (two && !(b > a))) return say('Remplissez la colonne, les seuils (croissants) et les noms. Sans seuil, consultez votre protocole.');
        const cuts = two ? [a, b] : [a];
        preview(c + ' (classe)', DATA.map(r => byCuts(r[c], cuts, names)), null, custom, `Méthodologie : ${c} classée ainsi : « ${names[0]} » sous ${a}, « ${names[1]} » à partir de ${a}${two ? `, « ${names[2]} » à partir de ${b}` : ''}.`);
      }, measures);
  }
  function known(id) {
    const m = M[id];
    step(m.label, `<p>Seuils proposés : ${h(m.src)}. Utilisez « Autre mesure » si votre protocole en a d’autres.</p>` + (id === 'imc'
      ? `<label>Poids (kg)</label>${pick('sc_w', /poids/)}<label>Taille</label>${pick('sc_t', /^(?!.*tour).*taille/)}<select id="sc_tu"><option value="">La taille est écrite en…</option><option value="cm">cm (ex. 170)</option><option value="m">m (ex. 1,70)</option></select>`
      : pick('sc_c', m.re) + units + (id === 'hdl' ? '<label>Sexe</label>' + pick('sc_sex', /^(sexe|genre)/) : '')),
      () => {
        let values;
        if (id === 'imc') {
          const w = $('sc_w').value, t = $('sc_t').value, u = $('sc_tu').value, age = (COLS.find(c => /^age/.test(norm(c.name))) || {}).name;
          if (!w || !t || !u) return say('Indiquez le poids, la taille et son unité.');
          values = DATA.map(r => { const p = num(r[w]), s = num(r[t]) / (u === 'cm' ? 100 : 1); return !(p >= 25 && p <= 300 && s >= 1.2 && s <= 2.3) || (age && num(r[age]) < 18) ? '' : classify('imc', (p / s / s).toFixed(1)); });
        } else {
          const c = $('sc_c').value, u = $('sc_u').value, x = $('sc_sex');
          if (!c || !u || (x && !x.value)) return say('L’unité est écrite sur la fiche du laboratoire. Demandez-la avant de continuer.');
          values = DATA.map(r => classify(id, r[c], u, x ? sexOf(r[x.value]) : '') || '');
        }
        preview(m.label + ' (classe)', values, ['ct', 'ldl', 'hdl', 'tg'].includes(id) && (() => {
          lip[id] = values; const l = Object.values(lip);
          if (l.length > 1) add('Anomalie lipidique', DATA.map((r, i) => l.some(v => ['Élevé', 'Élevés', 'Bas'].includes(v[i])) ? 'Oui' : l.every(v => v[i]) ? 'Non' : ''));
        }), () => known(id), `Méthodologie : ${m.label}, ${m.src}.`);
      }, measures);
  }
  home();
  $('fileInput')?.addEventListener('change', () => { for (const k in lip) delete lip[k]; root.__noriaScores = {}; fromPlan = false; $('sc_doc').value = ''; home(); });
})(typeof window !== 'undefined' ? window : globalThis);
