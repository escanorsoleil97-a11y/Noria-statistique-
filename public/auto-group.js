(function () {
  const COST = 3, $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const val = id => (($(id) || {}).value || '').trim();
  const skip = /^(id|n°|num[ée]ro|code|nom|pr[ée]nom|t[ée]l|e-?mail|horodat|timestamp|date de saisie)(\b|_|$)/i;
  const socio = /(^|\b|_)([aâ]ge|sexe|genre|profession|niveau d.[ée]tude|niveau d.instruction|situation matrimoniale|statut matrimonial|r[ée]sidence|quartier|anciennet[ée]|religion)/i;
  let list = [], plan = [];

  function variables() {
    const done = new Set((window.__statGroups || []).filter(g => !/^grp_auto_/.test(g.id)).flatMap(g => g.keys));
    const box = $('descContainer');
    return Array.from(box.querySelectorAll('.card[data-col]')).filter(c => !done.has(getCardKey('descContainer', c))).map(c => {
      const name = c.getAttribute('data-col');
      const opts = c.getAttribute('data-type') === 'num' ? [] : [...new Set(DATA.map(r => String(r[name] ?? '').trim()).filter(Boolean))];
      // Texte libre : ses réponses ne sont jamais envoyées à l'IA.
      return { name, key: getCardKey('descContainer', c), options: opts.length <= 8 ? opts : [] };
    }).filter(v => !skip.test(v.name));
  }

  function localGroups() {
    const g = {}, add = (t, i) => (g[t] = g[t] || []).push(i);
    list.forEach((v, i) => {
      const s = window.noriaSectionOf ? noriaSectionOf(v.name) : '';
      if (s) add(s, i);
      else if (socio.test(v.name)) add('Caractéristiques sociodémographiques', i);
      else if (v.options.length > 1) add('Réponses ' + v.options.slice().sort().join(' / ') + ' (titre à préciser)', i);
    });
    return Object.entries(g).filter(e => e[1].length > 1).map(([title, ids]) => ({ title, ids }));
  }

  function preview(groups, note) {
    plan = groups;
    const where = i => plan.findIndex(g => g.ids.includes(i));
    $('agPanel').innerHTML = `<p><b>Aperçu à vérifier.</b> ${esc(note)}</p>` +
      plan.map((g, n) => `<input data-t="${n}" value="${esc(g.title)}" style="margin:3px 0" aria-label="Titre ${n + 1}">`).join('') +
      list.map((v, i) => `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:4px 0"><span style="flex:1">${esc(v.name)}</span><select data-v="${i}" style="width:auto;max-width:60%"><option value="-1">Seule</option>${plan.map((g, n) => `<option value="${n}"${where(i) === n ? ' selected' : ''}>${n + 1}. ${esc(g.title)}</option>`).join('')}</select></div>`).join('') +
      `<button class="btn btn-primary" id="agApply">Appliquer</button> <button class="btn btn-secondary" id="agClose">Fermer</button>`;
    $('agApply').onclick = apply;
    $('agClose').onclick = () => { $('agPanel').innerHTML = ''; };
  }

  function reset() {
    window.__statGroups = (window.__statGroups || []).filter(g => !/^grp_auto_/.test(g.id));
  }

  function apply() {
    const p = $('agPanel');
    const made = plan.map((g, n) => ({
      id: 'grp_auto_' + n, containerId: 'descContainer',
      title: p.querySelector(`[data-t="${n}"]`).value.trim() || g.title,
      keys: list.filter((v, i) => p.querySelector(`[data-v="${i}"]`).value === String(n)).map(v => v.key)
    })).filter(g => g.keys.length > 1);
    reset();
    p.innerHTML = '';
    renderDescriptive();
    made.forEach(g => { window.__statGroups.push(g); if (!$(g.id)) applyStatGroup(g); });
  }

  async function run(useAI) {
    if (!DATA.length) return alert('Chargez d’abord vos données.');
    if (!$('descContainer').querySelector('.card')) renderDescriptive();
    list = variables();
    if (list.length < 2) return alert('Il faut au moins 2 variables libres.');
    if (!useAI) return preview(localGroups(), 'Règles automatiques, sans IA (gratuit).');
    if (!confirm(`Utiliser l’IA coûte ${COST} chimis. Continuer ?`)) return;
    const btn = $('agAI');
    btn.disabled = true;
    $('agPanel').textContent = 'L’IA classe vos variables…';
    try {
      const token = await window.auth.currentUser.getIdToken();
      const res = await fetch('/.netlify/functions/autoGroup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          theme: val('noriaStudyTheme'),
          objectives: val('noriaGeneralObjective') + ' ' + val('noriaSpecificObjectives'),
          variables: list.map(v => ({ name: v.name, options: v.options }))
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      preview(data.groups, 'Titres proposés par l’IA.');
    } catch (e) {
      preview(localGroups(), (e.message || 'IA indisponible.') + ' Voici la proposition gratuite.');
    } finally { btn.disabled = false; }
  }

  const box = $('descContainer');
  if (!box) return;
  const bar = document.createElement('div');
  bar.className = 'card';
  bar.innerHTML = `<details id="agTheme"><summary><b>Thème de l’étude</b></summary><div></div></details>
    <details><summary>Regrouper (facultatif)</summary><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
    <button class="btn btn-primary" id="agAI">Regrouper avec l’IA (${COST} chimis)</button>
    <button class="btn btn-secondary" id="agFree">Regrouper sans IA (gratuit)</button>
    <button class="btn btn-secondary" id="agUndo">Annuler le regroupement</button></div></details><div id="agPanel"></div>`;
  box.parentElement.insertBefore(bar, box);
  $('agTheme').ontoggle = () => {
    $('agTheme').lastElementChild.innerHTML = [['Thème', 'noriaStudyTheme'], ['Objectif général', 'noriaGeneralObjective'], ['Objectifs spécifiques', 'noriaSpecificObjectives']]
      .map(([l, id]) => `<p><b>${l} :</b> ${esc(val(id) || 'non renseigné')}</p>`).join('') + `<p><b>Effectif :</b> ${DATA.length}</p>`;
  };
  $('agAI').onclick = () => run(true);
  $('agFree').onclick = () => run(false);
  $('agUndo').onclick = () => { reset(); $('agPanel').innerHTML = ''; if (DATA.length) renderDescriptive(); };
})();
