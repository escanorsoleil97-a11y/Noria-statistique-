(function (root) {
  const fmt = n => String(Math.round(n * 1000) / 1000).replace('.', ',');
  // Calcul pur : renvoie les classes et l'indice de classe d'une valeur.
  function build(nums, amp, start, bounds) {
    const int = nums.every(Number.isInteger) && (bounds || [amp, start]).every(Number.isInteger);
    const label = (a, b) => int ? (b - 1 === a ? fmt(a) : `${fmt(a)}-${fmt(b - 1)}`) : `[${fmt(a)}-${fmt(b)}[`;
    let edges = bounds;
    if (!edges) {
      const max = Math.max(...nums);
      if (!(amp > 0) || !isFinite(start) || (max - start) / amp > 100) return null;
      edges = [];
      for (let i = 0; start + i * amp <= max; i++) edges.push(start + i * amp);
      edges.push(start + edges.length * amp);
    }
    if (!edges.length) return null;
    const labels = [];
    const low = bounds || nums.some(v => v < edges[0]);
    if (low) labels.push(`Moins de ${fmt(edges[0])}`);
    for (let i = 0; i < edges.length - 1; i++) labels.push(label(edges[i], edges[i + 1]));
    if (bounds) labels.push(`${fmt(edges[edges.length - 1])} et plus`);
    const index = v => { const k = edges.filter(e => v >= e).length; return low ? k : k - 1; };
    return { labels, index };
  }
  if (typeof module !== 'undefined') module.exports = { build };
  if (!root.document) return;

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  root.__classOrder = {};
  root.__classRules = {};
  // Les classes gardent leur ordre naturel au lieu d'être triées par effectif.
  root.noriaClassSort = (entries, name) => {
    const o = root.__classOrder[name];
    return entries.sort((a, b) => o ? o.indexOf(a[0]) - o.indexOf(b[0]) : b[1] - a[1]);
  };
  const num = v => noriaIsMissing(v) ? NaN : noriaParseNum(v);
  let res = null, last = null;

  const anchor = document.querySelector('button[onclick="openRecodeModal()"]');
  if (!anchor) return;
  const box = document.createElement('div');
  box.innerHTML = `<button class="btn btn-primary" id="clOpen" style="width:100%;margin-top:8px">Créer des classes (âge, revenu…) — gratuit</button><div id="clPanel"></div>`;
  anchor.after(box);

  $('clOpen').onclick = () => {
    if (!DATA.length) return alert('Chargez d’abord vos données.');
    const cols = COLS.filter(c => c.type === 'num');
    if (!cols.length) return alert('Aucune variable numérique à découper.');
    $('clPanel').innerHTML = `<label>Variable</label><select id="clVar">${cols.map(c => `<option>${esc(c.name)}</option>`).join('')}</select>
      <label>Type de classes</label><select id="clType"><option value="5">Tranches de 5</option><option value="10">Tranches de 10</option><option value="a">Autre amplitude</option><option value="b">Mes bornes</option></select>
      <div id="clOpt"></div><div id="clPrev"></div>`;
    $('clVar').onchange = $('clType').onchange = options;
    options();
  };

  function options() {
    const t = $('clType').value;
    const min = Math.min(...DATA.map(r => num(r[$('clVar').value])).filter(isFinite));
    const amp = Number(t) || 5;
    $('clOpt').innerHTML = t === 'b'
      ? `<label>Début de chaque nouvelle classe, séparé par des points-virgules</label><input id="clBounds" value="18; 36">`
      : `<label>Amplitude</label><input id="clAmp" type="number" value="${amp}"><label>Départ</label><input id="clStart" type="number" value="${Math.floor(min / amp) * amp}">`;
    $('clOpt').querySelectorAll('input').forEach(i => i.oninput = preview);
    preview();
  }

  function preview() {
    const name = $('clVar').value, all = DATA.map(r => num(r[name])), ok = all.filter(isFinite);
    const bounds = $('clBounds') && $('clBounds').value.split(';').map(x => x.trim()).filter(Boolean).map(x => Number(x.replace(',', '.'))).sort((a, b) => a - b);
    res = ok.length && (!bounds || bounds.every(isFinite)) ? build(ok, Number(($('clAmp') || {}).value), parseFloat(($('clStart') || {}).value), bounds && [...new Set(bounds)]) : null;
    if (!res) { $('clPrev').textContent = 'Vérifiez l’amplitude, le départ ou les bornes.'; return; }
    const n = res.labels.map(() => 0);
    ok.forEach(v => n[res.index(v)]++);
    $('clPrev').innerHTML = `<p><b>${all.length} lignes, ${ok.length} classées, ${all.length - ok.length} manquantes ou non numériques.</b></p>` +
      (res.labels.length > 10 ? '<p>⚠️ Plus de 10 classes : augmentez l’amplitude.</p>' : '') +
      `<table class="desc-table"><tr><th>Classe (modifiable)</th><th>n</th><th>%</th></tr>${res.labels.map((l, i) => `<tr><td><input class="clLab" value="${esc(l)}"></td><td>${n[i]}</td><td>${(100 * n[i] / ok.length).toFixed(1)}</td></tr>`).join('')}</table>
      <p>Même nom sur deux classes = elles fusionnent. La variable d’origine est conservée pour la moyenne.</p>
      <label>Nom de la nouvelle variable</label><input id="clName" value="${esc(name)}_classes">
      <button class="btn btn-primary" id="clOk">Valider</button>`;
    $('clOk').onclick = create;
  }

  function create() {
    const source = $('clVar').value, name = $('clName').value.trim();
    if (!name || COLS.some(c => c.name === name)) return alert('Choisissez un nom nouveau.');
    const labels = [...document.querySelectorAll('.clLab')].map((i, k) => i.value.trim() || res.labels[k]);
    DATA.forEach(r => { const v = num(r[source]); r[name] = isFinite(v) ? labels[res.index(v)] : ''; });
    COLS.push({ name, type: 'cat' });
    root.__classOrder[name] = [...new Set(labels)];
    root.__classRules[name] = { source, labels };
    last = name;
    initDataUI();
    $('clPanel').innerHTML = `<p>Variable <b>${esc(name)}</b> créée à partir de ${esc(source)}.</p><button class="btn btn-secondary" id="clUndo">Annuler</button>`;
    $('clUndo').onclick = () => {
      const i = COLS.findIndex(c => c.name === last);
      if (i >= 0) COLS.splice(i, 1);
      DATA.forEach(r => delete r[last]);
      delete root.__classOrder[last];
      initDataUI();
      renderDescriptive();
      $('clPanel').textContent = 'Variable supprimée.';
    };
    renderDescriptive();
  }
})(typeof window !== 'undefined' ? window : {});
