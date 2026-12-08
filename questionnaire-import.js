/* Noria Statistique — Import local de questionnaires et fiches de collecte.
 * Extraction déterministe uniquement : aucun appel IA, crédit, paiement ou backend.
 * Les résultats restent en brouillon jusqu'à confirmation explicite.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let draft = [], sourceName = '', warnings = [], sourceKind = 'questionnaire';

  function cleanLine(s) {
    return String(s || '').replace(/\u00a0/g, ' ').replace(/[\t ]+/g, ' ').replace(/\s+$/,'').trim();
  }
  function uniqueOptions(line) {
    const marker = /☐|□|\[\s*\]/.exec(line);
    const prefix = marker ? line.slice(0, marker.index) : '';
    const colon = prefix.lastIndexOf(':');
    const first = colon >= 0 ? cleanLine(prefix.slice(colon + 1)) : '';
    const inlineFirst = first && !/_{2,}|\.{4,}/.test(first) ? first : '';
    const chunks = line.split(/☐|□|\[\s*\]/).slice(1).map(x => cleanLine(x).replace(/\s{2,}/g,' ')).filter(Boolean);
    return [inlineFirst, ...chunks].map(x => x.replace(/[;|]+$/,'').trim()).filter((x,i,a)=>x && a.indexOf(x)===i);
  }
  function inferType(name, options, text) {
    const s = (name + ' ' + (text || '')).toLowerCase();
    if (options.length >= 2) return /plusieurs réponses|plusieurs choix|cochez toutes|et\/ou/.test(s) ? 'checkbox' : 'radio';
    if (/\b(date|\bdu\s+\d|\d{2}\/\d{2})/.test(s)) return 'date';
    if (/\b(âge|age|poids|nombre|revenu|durée|duree|dose|taille|quantité|quantite|cpn)\b/.test(s)) return 'number';
    return 'text';
  }
  function isSection(s) { return /^(SECTION\s+[A-Z0-9]+|FICHE D['’]IDENTIFICATION|REMARQUES|RESULTS?\b)/i.test(s); }
  function isMeta(s) { return /^(annexe\b|th[eè]me\s*:|population cible\s*:|dur[eé]e pr[eé]vue\s*:|enqu[eê]teur\s*:)/i.test(s); }
  function isPrompt(s) {
    return /\?|☐|□|\[\s*\]|_{2,}|\|_{2,}\||\.{4,}|:|\b(date|âge|age|nombre|code|hôpital|hopital|quartier|arrondissement|dose\s*[1-4]|revenu|profession|religion|niveau|secteur|service|type)\b/i.test(s);
  }
  function parseQuestionnaire(lines) {
    const out = []; let section = '', last = null;
    for (let raw of lines) {
      let line = cleanLine(raw).replace(/^\s*[•·▪\-]\s*/, '');
      if (!line) continue;
      if (isSection(line)) { section = line; last = null; continue; }
      if (isMeta(line)) continue;
      // Ligne d'introduction qui annonce les champs des doses : ce n'est pas une réponse autonome.
      if (/^dates?\s*\/\s*âges? aux différentes doses/i.test(line)) continue;
      // Une ligne combinant date, âge et statut d'une dose est séparée en trois champs exploitables.
      const doseMatch = line.match(/^Dose\s*([1-4])\b/i);
      if (doseMatch && /date/i.test(line) && /âge|age/i.test(line)) {
        const n = doseMatch[1], opts = uniqueOptions(line);
        const doseLabel = line.match(/^Dose\s*[1-4]\s*\(([^)]+)\)/i);
        const suffix = doseLabel ? ' (' + doseLabel[1] + ')' : '';
        out.push({name:'Dose ' + n + suffix + ' — Date',type:'date',options:[],required:true,section,sourceText:line,review:false});
        out.push({name:'Dose ' + n + suffix + ' — Âge au moment de la dose',type:'number',options:[],required:true,section,sourceText:line,review:false});
        out.push({name:'Dose ' + n + suffix + ' — Statut',type:opts.length>=2?'radio':'text',options:opts,required:true,section,sourceText:line,review:false});
        last = out[out.length-1];
        continue;
      }
      // Une ligne composée uniquement de modalités complète souvent la question précédente.
      if (/^(☐|□|\[\s*\])/.test(line) && last) {
        const opts = uniqueOptions(line);
        if (opts.length) last.options = [...new Set([...(last.options || []), ...opts])];
        last.sourceText += ' ' + line;
        last.type = inferType(last.name, last.options, last.sourceText);
        continue;
      }
      // Certaines annexes répartissent les modalités après un libellé sans ponctuation.
      if (!isPrompt(line)) continue;
      // Retire seulement la numérotation initiale standard, sans corriger le texte du libellé.
      const display = line.replace(/^\s*(?:Q\s*)?\d{1,3}[.)-]\s*/, '').trim();
      if (!display) continue;
      const opts = uniqueOptions(display);
      const marker = /☐|□|\[\s*\]/.exec(display);
      let name = marker ? display.slice(0, marker.index).trim() : display;
      const colon = name.lastIndexOf(':');
      if (colon >= 0 && opts.length && cleanLine(name.slice(colon + 1)) === opts[0]) name = name.slice(0, colon).trim();
      name = name.replace(/\.{4,}/g, ' ').replace(/_{2,}/g, ' ').replace(/\|\s*\|/g, ' ').replace(/(?:\s*\/\s*){2,}/g, ' ').replace(/\s*[:;]\s*$/, '').replace(/\s+/g, ' ').trim();
      if (!name) name = display;
      const item = { name, type: inferType(name, opts, display), options: opts, required: true, section, sourceText: display, review: false };
      // Si la ligne n'apporte que des options, la fusionner avec la question précédente.
      if (!/[?:]$/.test(name) && opts.length && last && !last.options.length && /:$/.test(last.sourceText)) {
        last.options = opts; last.type = inferType(last.name, opts, display); last.sourceText += ' ' + display; continue;
      }
      out.push(item); last = item;
    }
    // Le libellé d'une section n'est pas stocké comme variable ; les sections sont conservées en préfixe discret.
    out.forEach((v,i) => { if (v.section) v.name = '[' + v.section.replace(/^SECTION\s+/i,'') + '] ' + v.name; });
    return out;
  }
  function tableRowsFromHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return [...doc.querySelectorAll('table')].map(table => [...table.querySelectorAll('tr')].map(tr => [...tr.querySelectorAll('th,td')].map(td => cleanLine(td.textContent))));
  }
  function parseDataSheet(rows) {
    let best = null, bestScore = 0;
    rows.forEach((r, idx) => {
      const cells = r.map(cleanLine).filter(Boolean);
      const unique = new Set(cells.map(x => x.toLowerCase())).size;
      const score = cells.length + unique * .3;
      if (cells.length >= 3 && score > bestScore) { bestScore = score; best = {row:r, index:idx}; }
    });
    if (!best) return [];
    const headers = best.row.map(cleanLine);
    const seen = new Set();
    return headers.map((h,i) => {
      if (!h || /^results?$/i.test(h)) return null;
      let name = h;
      if (seen.has(name.toLowerCase())) name += ' (' + (i+1) + ')';
      seen.add(name.toLowerCase());
      const type = /\b(age|nombre|poids|taille|num[eé]ro)\b/i.test(name) ? 'number' : /date/i.test(name) ? 'date' : 'text';
      return {name, type, options:[], required:true, section:'Fiche de collecte', sourceText:name, review:false};
    }).filter(Boolean);
  }
  async function loadScript(url) {
    await new Promise((resolve,reject)=>{ const s=document.createElement('script'); s.src=url; s.onload=resolve; s.onerror=()=>reject(new Error('Impossible de charger le lecteur de document. Vérifiez votre connexion puis réessayez.')); document.head.appendChild(s); });
  }
  async function extractDocx(file) {
    if (!window.mammoth) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js');
    const buf = await file.arrayBuffer();
    const result = await window.mammoth.convertToHtml({arrayBuffer:buf});
    const doc = new DOMParser().parseFromString(result.value, 'text/html');
    const tables = tableRowsFromHtml(result.value);
    const lines = [];
    [...doc.body.children].forEach(el => {
      if (el.tagName === 'TABLE') {
        [...el.querySelectorAll('tr')].forEach(tr => {
          const row = [...tr.querySelectorAll('th,td')].map(td => cleanLine(td.textContent)).filter(Boolean);
          if (row.length) lines.push(row.join(' | '));
        });
      } else if (/^(P|LI|H1|H2|H3|H4)$/.test(el.tagName)) {
        const value = cleanLine(el.textContent); if (value) lines.push(value);
      }
    });
    return {lines, tables, raw:result.value};
  }
  async function extractPdf(file) {
    if (!window.pdfjsLib) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf=await window.pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise;
    const lines=[];
    for(let p=1;p<=Math.min(pdf.numPages,80);p++){
      const page=await pdf.getPage(p), content=await page.getTextContent();
      const items=content.items||[]; let line='', lastY=null;
      for(const it of items){const y=it.transform&&it.transform[5]; if(lastY!==null&&Math.abs(y-lastY)>3){if(line.trim())lines.push(line.trim());line='';} line+=(it.str||'')+' '; lastY=y;}
      if(line.trim())lines.push(line.trim());
    }
    return {lines,tables:[],raw:''};
  }
  function showStatus(message, bad) { const el=$('noriaDocImportStatus'); if(el){el.style.display='block';el.style.color=bad?'#ff7777':'var(--muted)';el.textContent=message;} }
  function renderDraft() {
    const host=$('noriaDocImportPreview'); if(!host)return;
    if(!draft.length){host.innerHTML='<p>Aucun élément détecté. Vérifiez le type de document ou choisissez un autre fichier.</p>';return;}
    host.innerHTML = `<div style="font-weight:700;margin:8px 0">${draft.length} élément(s) détecté(s) — vérifiez chaque libellé et chaque modalité avant import.</div>` +
      draft.map((v,i)=>`<div class="noria-di-row" data-index="${i}" style="border:1px solid var(--border);border-radius:9px;padding:10px;margin:8px 0;background:var(--surface2)">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:.75rem;color:var(--muted)">#${i+1}</b><input data-field="name" value="${esc(v.name)}" style="flex:1;min-width:180px" aria-label="Libellé question ${i+1}">
        <select data-field="type" aria-label="Type question ${i+1}">${[['text','Texte libre'],['number','Nombre'],['date','Date'],['radio','Choix unique'],['checkbox','Choix multiples'],['list','Liste déroulante'],['scale','Échelle']].map(([k,l])=>`<option value="${k}" ${v.type===k?'selected':''}>${l}</option>`).join('')}</select>
        <label style="font-size:.75rem;white-space:nowrap"><input data-field="required" type="checkbox" ${v.required?'checked':''}> Obligatoire</label>
        <button type="button" class="btn btn-sm" data-action="remove">Retirer</button></div>
        <textarea data-field="options" rows="${Math.max(2,Math.min(5,(v.options||[]).length))}" placeholder="Une modalité par ligne" style="width:100%;margin-top:7px;${['radio','checkbox','list'].includes(v.type)?'':'display:none'}">${esc((v.options||[]).join('\n'))}</textarea>
        <div style="font-size:.7rem;color:var(--muted);margin-top:5px">Source : ${esc(v.sourceText||v.name)} ${v.section?' · '+esc(v.section):''}</div>
      </div>`).join('');
    host.querySelectorAll('.noria-di-row').forEach(row=>{
      const i=Number(row.dataset.index);
      row.querySelectorAll('[data-field]').forEach(el=>el.addEventListener('change',()=>{
        const field=el.dataset.field;
        if(field==='required') draft[i].required=el.checked;
        else if(field==='options') draft[i].options=el.value.split('\n').map(cleanLine).filter(Boolean);
        else if(field==='type'){draft[i].type=el.value;const area=row.querySelector('[data-field="options"]');area.style.display=['radio','checkbox','list'].includes(el.value)?'block':'none';}
        else draft[i][field]=el.value;
      }));
      row.querySelector('[data-action="remove"]').addEventListener('click',()=>{draft.splice(i,1);renderDraft();});
    });
  }
  function validateDraft() {
    const errors=[]; const names=new Set();
    draft.forEach((v,i)=>{
      v.name=cleanLine(v.name);
      if(!v.name) errors.push('Élément '+(i+1)+' : libellé vide.');
      const key=v.name.toLowerCase(); if(names.has(key))errors.push('Libellé en double : '+v.name); names.add(key);
      if(['radio','checkbox','list'].includes(v.type)&&new Set(v.options.map(x=>cleanLine(x)).filter(Boolean)).size<2)errors.push('« '+v.name+' » : il faut au moins deux modalités.');
    });
    return errors;
  }
  async function handleFile(input) {
    const file=input.files&&input.files[0]; if(!file)return;
    try {
      if(file.size>20*1024*1024)throw new Error('Fichier limité à 20 Mo.');
      const ext=file.name.toLowerCase().split('.').pop(); if(!['docx','pdf'].includes(ext))throw new Error('Formats acceptés : Word .docx et PDF. Les anciens .doc doivent être convertis en .docx.');
      sourceName=file.name; sourceKind=$('noriaDocImportKind').value;
      showStatus('Lecture locale de '+file.name+'…',false); $('noriaDocImportPreview').innerHTML=''; draft=[];warnings=[];
      const extracted=ext==='docx'?await extractDocx(file):await extractPdf(file);
      if(ext==='pdf'&&!extracted.lines.join('').trim())throw new Error('Aucun texte détecté dans ce PDF. Il semble scanné : OCR non activé dans cette version. Utilisez un PDF avec texte sélectionnable ou convertissez-le en Word.');
      if(sourceKind==='fiche' && extracted.tables.length){
        const all=extracted.tables.flat();
        const identity=parseQuestionnaire(extracted.lines).filter(v=>/code du participant|h[oô]pital de district|date de l['’]entretien|consentement/i.test(v.name));
        const columns=parseDataSheet(all).filter(v=>!/^code$/i.test(v.name));
        draft=[...identity,...columns];
        if(!draft.length)draft=parseDataSheet(extracted.lines);
      } else draft=parseQuestionnaire(extracted.lines);
      if(!draft.length && extracted.tables.length){draft=parseDataSheet(extracted.tables.flat());warnings.push('Le document ressemble à une fiche tabulaire : les colonnes ont été proposées comme variables.');}
      const textAll=extracted.lines.join(' ');
      if(/si oui|si non|si positif|si n[ée]gatif|sauter la question|passez [àa]/i.test(textAll))warnings.push('Des consignes conditionnelles ont été repérées. Elles sont conservées dans les libellés, mais le questionnaire en ligne actuel ne sait pas encore exécuter automatiquement les sauts conditionnels. Vérifiez ces questions avant publication.');
      if(extracted.lines.some(line => /^\s*\d[A-ZÀ-ÿ]/.test(line)))warnings.push('Une ou plusieurs lignes commencent par un chiffre collé au texte (ex. « 3Si » dans la source). Ce contenu a été conservé sans correction automatique.');
      if(/SECTION\s+[A-Z]/i.test(textAll))warnings.push('Les titres de section sont ajoutés au début des libellés pour conserver le contexte ; ils ne deviennent pas des pages ou des sections indépendantes.');
      if(!draft.length)throw new Error('Aucune question/colonne détectée. Le document peut avoir une mise en page non reconnue.');
      renderDraft();
      $('noriaDocImportWarnings').innerHTML=warnings.map(w=>`<div style="margin:6px 0;color:#e7a83e">⚠️ ${esc(w)}</div>`).join('');
      $('noriaDocImportReview').style.display='block';
      showStatus('Analyse terminée : '+draft.length+' élément(s) proposés. Rien n’a encore été ajouté au questionnaire.',false);
    } catch(e) { showStatus('Erreur : '+e.message,true); $('noriaDocImportReview').style.display='none'; }
    finally { input.value=''; }
  }
  function applyDraft() {
    const errors=validateDraft(); if(errors.length){alert('Corrigez avant import :\n\n'+errors.join('\n'));return;}
    if(typeof window.noriaAddImportedVariables!=='function'){alert('Le constructeur Noria n’est pas disponible. Rechargez la page.');return;}
    if(!confirm('Ajouter '+draft.length+' élément(s) au constructeur existant ? Les variables déjà présentes seront conservées.'))return;
    window.noriaAddImportedVariables(draft.map(v=>({name:v.name,type:v.type,options:v.options||[],required:v.required!==false, ...(v.type==='scale'?{scaleMax:5,minLabel:'',maxLabel:''}:{})})));
    showStatus('Import terminé : '+draft.length+' élément(s) ajoutés au constructeur. Vérifiez puis publiez avec le bouton habituel.',false);
    $('noriaDocImportReview').style.display='none'; draft=[];
  }
  function cancelDraft(){draft=[];$('noriaDocImportReview').style.display='none';$('noriaDocImportPreview').innerHTML='';showStatus('Brouillon abandonné. Aucune variable n’a été modifiée.',false);}
  document.addEventListener('DOMContentLoaded',()=>{
    const input=$('noriaDocImportFile'); if(input)input.addEventListener('change',()=>handleFile(input));
    const apply=$('noriaDocImportApply'); if(apply)apply.addEventListener('click',applyDraft);
    const cancel=$('noriaDocImportCancel'); if(cancel)cancel.addEventListener('click',cancelDraft);
    const mode=$('noriaDocImportKind'); if(mode)mode.addEventListener('change',()=>{draft=[];$('noriaDocImportReview').style.display='none';});
  });
})();
