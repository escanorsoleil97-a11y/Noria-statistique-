/* Noria — couche « interface plus humaine » (cosmétique uniquement).
 *
 * Remplace les pictogrammes colorés/symboles disparates de l'interface (emoji devant les boutons,
 * glyphes Unicode de tailles différentes dans le menu) par un jeu unique d'icônes au trait.
 * Ne touche JAMAIS : aux données, aux résultats d'analyse, aux zones éditables, aux champs de saisie.
 * Pour revenir en arrière : retirer la balise <script src="/humanize.js"> (et humanize.css) d'index.html.
 */
(function () {
  'use strict';
  if (window.__noriaHumanize) return;
  window.__noriaHumanize = true;

  // ── Icônes (trait 1,75 px, 24×24, héritent de currentColor) ──────────────────────────────
  var P = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    upload: '<path d="M12 16V4m0 0L8 8m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
    bars: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    grid: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
    trend: '<path d="m3 17 6-6 4 4 8-8M15 7h6v6"/>',
    flask: '<path d="M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9V3"/>',
    message: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.5A8 8 0 1 1 21 12z"/>',
    check: '<path d="m5 12 5 5L20 7"/>',
    form: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6"/>',
    inbox: '<path d="m4 13 2-8h12l2 8v6H4zM4 13h5l1 2h4l1-2h5"/>',
    sheet: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M8 13h8M8 17h8M12 11v8"/>',
    present: '<path d="M3 4h18v12H3zM12 16v4M8 20h8"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    pen: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 5v16"/>',
    grad: '<path d="m2 9 10-5 10 5-10 5zM6 11v5c0 1 3 3 6 3s6-2 6-3v-5"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>',
    building: '<path d="M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M2 21h20M8 8h3M8 12h3M8 16h3"/>',
    sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
    headphones: '<path d="M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M9.5 17h5"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    coin: '<circle cx="12" cy="12" r="9"/><path d="M14.5 9.5a3.5 3.5 0 1 0 0 5"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    card: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v5M12 18h.01"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    handshake: '<path d="m11 17 2 2a1.4 1.4 0 0 0 2-2M14 14l2.5 2.5a1.4 1.4 0 0 0 2-2L15 11M3 12l4-4 4 1 3-1 4 3 3 3M3 12l3 3M7 8V5"/>',
    dot: '<circle cx="12" cy="12" r="3"/>'
  };
  function svg(name) {
    return '<svg class="hz-ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" ' +
      'stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      (P[name] || P.dot) + '</svg>';
  }

  var TAB_ICON = {
    hub: 'home', data: 'upload', method: 'compass', desc: 'bars', cross: 'grid', regression: 'trend',
    advanced: 'flask', discussion: 'message', conclusion: 'check', dbbuilder: 'form', reponses: 'inbox',
    excel: 'sheet', ppt: 'present', history: 'clock', protocole: 'pen', memoire: 'book', redaction: 'pen',
    recherche: 'search', etudiant: 'grad', tarifs: 'tag', confidentialite: 'shield', faq: 'help',
    institution: 'building', admin: 'shield', superadmin: 'star', settings: 'sliders', commercial: 'briefcase',
    sante: 'database'
  };

  // Symboles en tête de libellé : emoji + glyphes Unicode décoratifs (PAS les flèches ← → ni « + »).
  var SYM = '(?:[\\p{Extended_Pictographic}\\u200d\\ufe0f\\u20e3]|[\\u2200-\\u22ff\\u2300-\\u23ff\\u25a0-\\u25ff\\u2600-\\u27bf\\u2b00-\\u2bff])';
  var LEAD = new RegExp('^[\\s\\u00a0]*' + SYM + '+[\\s\\u00a0]*', 'u');
  var ANYSYM = new RegExp('^[\\s\\u00a0]*(?:' + SYM + '|[\\s\\u00a0])*$', 'u');

  // Zones où l'on ne touche à rien (données, résultats, exports, saisie).
  var SKIP = '[contenteditable],textarea,input,select,option,script,style,svg,.hz-skip,' +
    '#descContainer,#bivariateResults,#regressionResults,#advResults,[id$="Results"],.card[data-col]';

  function firstTextNode(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue.replace(/[\s\u00a0]/g, '') !== '') return n;
      if (n.nodeType === 1 && n.classList && n.classList.contains('hz-ic')) return null; // déjà fait
      if (n.nodeType === 1 && /^(SPAN|B|STRONG|I|EM)$/.test(n.tagName)) {
        var inner = firstTextNode(n); if (inner) return inner;
        if (n.textContent.replace(/[\s\u00a0]/g, '') !== '') return null;
      }
    }
    return null;
  }
  function hasRealText(el) {
    var t = el.textContent || '';
    return !ANYSYM.test(t) && /[\p{L}\p{N}]/u.test(t);
  }

  // Retire le symbole décoratif au début d'un libellé, s'il reste du vrai texte après.
  function stripLead(el) {
    if (el.closest(SKIP) || el.dataset.hzKeep != null) return;
    var tn = firstTextNode(el);
    if (!tn || !LEAD.test(tn.nodeValue)) return;
    if (!hasRealText(el)) return; // bouton « icône seule » : on le laisse tel quel
    tn.nodeValue = tn.nodeValue.replace(LEAD, '');
  }

  function tabKeyOf(el) {
    var oc = el.getAttribute('onclick') || '';
    var m = oc.match(/showTab\('([a-z-]+)'/) || oc.match(/enterSpace\('([a-z]+)'/);
    return m ? m[1] : '';
  }
  // Éléments verrouillés (forfait) : onclick remplacé → on retrouve l'icône par le libellé.
  var LABEL_ICON = [
    [/discussion/i, 'message'], [/synth[eè]se|conclusion/i, 'check'], [/powerpoint|pr[ée]sentation/i, 'present'],
    [/protocole|m[ée]thodologie &/i, 'pen'], [/r[ée]daction/i, 'book'], [/rapport excel|excel/i, 'sheet'],
    [/historique/i, 'clock'], [/avanc[ée]es/i, 'flask'], [/r[ée]gression/i, 'trend'], [/biva|crois/i, 'grid'],
    [/descriptive/i, 'bars'], [/import/i, 'upload'], [/cadrage/i, 'compass'], [/questionnaire|collecte/i, 'form'],
    [/r[ée]ponses/i, 'inbox'], [/abonnement|tarif/i, 'tag'], [/confidentialit/i, 'shield'], [/aide|faq/i, 'help'],
    [/qcm|banque/i, 'form'], [/assistant/i, 'message'], [/simul/i, 'flask'], [/r[ée]sultats/i, 'bars'], [/audio|vid[ée]o|r[ée]sum/i, 'headphones'],
    [/progression|r[ée]compense/i, 'trophy'], [/qu[êe]tes/i, 'target'], [/aide|sos/i, 'help'], [/infos?\b/i, 'info'], [/r[ée]ponses en direct/i, 'inbox'],
    [/construire/i, 'database'], [/[ée]tablissement/i, 'building'], [/admin/i, 'shield'], [/coach/i, 'grad'], [/recherche/i, 'search']
  ];
  function iconByLabel(label) {
    for (var i = 0; i < LABEL_ICON.length; i++) if (LABEL_ICON[i][0].test(label)) return LABEL_ICON[i][1];
    return '';
  }
  function iconNav(el) {
    if (el.querySelector(':scope > .hz-ic') || el.closest(SKIP)) return;
    var tn = firstTextNode(el);
    var label = (el.textContent || '').trim();
    var key = TAB_ICON[tabKeyOf(el)] || iconByLabel(label);
    if (/mission/i.test(label)) key = 'briefcase';
    if (tn && LEAD.test(tn.nodeValue)) {
      tn.nodeValue = tn.nodeValue.replace(LEAD, '');
    } else if (!key) return;
    el.insertAdjacentHTML('afterbegin', svg(key || 'dot'));
  }
  function iconTile(el) {
    if (el.querySelector('.hz-ic') || el.closest(SKIP)) return;
    var key = TAB_ICON[tabKeyOf(el.closest('[onclick]') || el)] || 'dot';
    var t = el.closest('.ns-tool-card,.ns-bottom-card');
    if (t && /mission|coach/i.test(t.textContent)) key = 'grad';
    el.innerHTML = svg(key).replace('width="18" height="18"', 'width="22" height="22"');
  }

  // Zones de contenu marketing (tarifs…) : emoji retirés partout dans le texte ; ✅/❌ deviennent ✓ / –.
  var EMOJI_ANY = new RegExp('(?:[\\p{Extended_Pictographic}\\u200d\\ufe0f\\u20e3])+', 'gu');
  function scrubText(root) {
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), list = [], n;
    while ((n = w.nextNode())) { if (n.parentElement && !n.parentElement.closest(SKIP) && EMOJI_ANY.test(n.nodeValue)) list.push(n); EMOJI_ANY.lastIndex = 0; }
    list.forEach(function (t) {
      var v = t.nodeValue;
      if (v.indexOf('\u2705') > -1 || v.indexOf('\u274c') > -1) {
        var frag = document.createDocumentFragment();
        v.split(/(\u2705|\u274c)/).forEach(function (part) {
          if (part === '\u2705') { var y = document.createElement('span'); y.className = 'hz-yes'; y.textContent = '\u2713'; frag.appendChild(y); }
          else if (part === '\u274c') { var x = document.createElement('span'); x.className = 'hz-no'; x.textContent = '\u2013'; frag.appendChild(x); }
          else frag.appendChild(document.createTextNode(part.replace(EMOJI_ANY, '').replace(/^\s{2,}/, ' ')));
        });
        t.parentNode.replaceChild(frag, t);
      } else {
        t.nodeValue = v.replace(LEAD, '').replace(EMOJI_ANY, '');
      }
    });
  }

  function iconCard(el) {
    if (el.querySelector('.hz-ic') || el.closest(SKIP)) return;
    var card = el.closest('.sa-choice-card,.hub-card') || el;
    var oc = card.getAttribute('onclick') || '';
    var m = oc.match(/openEtudiantTool\('([a-z]+)'/);
    var map = { banque: 'form', assistant: 'message', simulation: 'flask', historique: 'bars', quetes: 'target', missions: 'briefcase', aide: 'help', infos: 'info', progression: 'trophy', audio: 'headphones' };
    var key = (m && map[m[1]]) || TAB_ICON[tabKeyOf(card)] || iconByLabel(card.textContent || '') || 'dot';
    el.innerHTML = svg(key).replace('width="18" height="18"', 'width="26" height="26"');
  }

  // Fenêtres modales : pictogramme d'en-tête en pastille unique + libellés sans emoji
  var MODAL = '.upgrade-overlay,.modal-overlay,[id$="Modal"],[id^="modal"]';
  var MICON = [[/\u26a1/, 'bolt'], [/\u{1F512}|\u{1F510}/u, 'lock'], [/\u{1F4B3}/u, 'card'], [/\u2705|\u2714|\u{1F389}/u, 'check'],
    [/\u274c|\u26a0|\u{1F6AB}/u, 'alert'], [/\u{1F393}/u, 'grad'], [/\u{1F517}/u, 'link'], [/\u{1F91D}/u, 'handshake'], [/\u{1F3C6}/u, 'trophy']];
  function modalHead(el) {
    if (el.querySelector('.hz-ic') || el.closest(SKIP)) return;
    var t = el.textContent || '', key = 'info', i;
    for (i = 0; i < MICON.length; i++) if (MICON[i][0].test(t)) { key = MICON[i][1]; break; }
    var tone = key === 'check' ? ' is-ok' : key === 'alert' ? ' is-bad' : '';
    el.classList.add('hz-mhead'); if (tone) el.classList.add(tone.trim());
    el.innerHTML = svg(key);
  }
  // Grand pictogramme isolé (emoji de 1,6 rem et plus, sans texte) : pastille d'icône au trait
  function bigGlyph(el) {
    if (el.children.length || el.closest(SKIP) || el.classList.contains('hz-mhead')) return;
    var t = el.textContent || '';
    if (!t.trim() || !ANYSYM.test(t)) return;
    var m = (el.getAttribute('style') || '').match(/font-size:\s*([\d.]+)(rem|px)/);
    if (!m) return;
    var px = parseFloat(m[1]) * (m[2] === 'rem' ? 16 : 1);
    if (px < 25) return;
    modalHead(el);
  }
  function modalTexts(m) {
    var l = m.querySelectorAll('h1,h2,h3,h4,label,.card-title,button,.feature-needed,p,li,summary,strong,b,.noria-pay-manual div,.noria-pay-quote,.noria-pay-msg,div');
    for (var i = 0; i < l.length; i++) stripLead(l[i]);
  }

  function run(root) {
    if (!root || root.nodeType !== 1) return;
    var q = function (sel, fn) {
      if (root.matches && root.matches(sel)) fn(root);
      var l = root.querySelectorAll(sel); for (var i = 0; i < l.length; i++) fn(l[i]);
    };
    q('.tab-content div, .tab-content span', bigGlyph);
    // Fenêtres modales
    q(MODAL, modalTexts);
    q('.upgrade-card > div[style*="font-size:2rem"], .upgrade-card > div[style*="font-size: 2rem"], #paymentIcon', modalHead);
    if (root.closest) { var mm = root.closest(MODAL); if (mm && mm !== root) modalTexts(mm); }
    // Menu latéral
    q('.sidebar .nav-item', iconNav);
    q('.sidebar .sa-bar', function (el) { if (!el.closest(SKIP)) stripLead(el); });
    q('.sidebar .plan-badge', stripLead);
    var zones = root.matches && root.matches('#tab-tarifs') ? [root] : (root.querySelectorAll ? root.querySelectorAll('#tab-tarifs') : []);
    for (var z = 0; z < zones.length; z++) scrubText(zones[z]);
    if (root.closest && root.closest('#tab-tarifs')) scrubText(root);
    q('#accountMenu > .btn', function (el) { if (!el.querySelector(':scope > .hz-ic')) { stripLead(el); el.insertAdjacentHTML('afterbegin', svg('user')); } });
    q('#sa-guide-fab', function (el) { if (!el.querySelector(':scope > .hz-ic')) { stripLead(el); el.insertAdjacentHTML('afterbegin', svg('book')); } });
    // Pastille de solde de chimis
    q('#headerCreditsBadge > span:first-child', function (el) { if (!el.querySelector('.hz-ic')) el.innerHTML = svg('coin').replace('width="18" height="18"', 'width="16" height="16"'); });
    // Tuiles du tableau de bord
    q('.ns-tool-icon', iconTile);
    q('.sa-choice-card .ci, .hub-card > .icon', iconCard);
    q('.ns-bottom-card > span:first-child', iconTile);
    // Boutons, puces d'état, étapes du parcours, titres d'écran
    q('button, .btn, a.btn, .chip, .noria-flow-step, .ns-secondary-action, .ns-primary-action', stripLead);
    q('.main-content > header *, .sa-back-btn, .btn-back, #sa-context-backbar *', function (el) {
      if (el.children.length === 0) stripLead(el);
    });
    q('.tab-content h1, .tab-content h2, .tab-content h3, .tab-content .tab-title, .card-title, summary, .hub-card h3, .sa-choice-card .ct', stripLead);
    // Libellés décoratifs dans le contenu des écrans (jamais dans les tableaux de données ni les zones protégées)
    q('.tab-content div, .tab-content span, .tab-content p, .tab-content label, .tab-content a, .tab-content li, .tab-content b, .tab-content strong, .tab-content small', stripLead);
    // Pastille d'étape du parcours : le texte reste, le pictogramme coloré part
    q('.noria-flow-step *', function (el) { if (el.children.length === 0) stripLead(el); });
  }

  var queue = [], scheduled = false;
  function flush() {
    scheduled = false;
    var q = queue; queue = [];
    for (var i = 0; i < q.length; i++) { try { run(q[i]); } catch (e) { /* cosmétique : ne jamais gêner l'application */ } }
  }
  function enqueue(node) {
    if (!node) return;
    queue.push(node.nodeType === 3 ? node.parentElement : node);
    if (!scheduled) { scheduled = true; (window.requestAnimationFrame || setTimeout)(flush); }
  }

  function start() {
    enqueue(document.body);
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var a = muts[i].addedNodes;
        for (var j = 0; j < a.length; j++) { if (a[j].nodeType === 1 || a[j].nodeType === 3) enqueue(a[j]); }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* ═════════════════════════════════════════════════════════════════════════
   ACCESSIBILITÉ ET TYPOGRAPHIE (Phase 3) — additif, jamais bloquant.
   · éléments cliquables au clavier (rôle bouton, Entrée / Espace)
   · fenêtres modales : role="dialog", focus piégé, Échap, retour du focus
   · étiquettes associées à leur champ, lien d'évitement, point de repère « main »
   · typographie française : espaces insécables avant ? ! : ; » et dans les milliers
   ═════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  var MODAL = '.upgrade-overlay,.modal-overlay,[id$="Modal"],[id^="modal"]';
  var NATIVE = 'a,button,input,select,textarea,summary,label,option';
  var uid = 0;
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

  function visible(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }

  /* 1 — éléments cliquables non natifs */
  function makeKeyboard(root) {
    var list = root.querySelectorAll ? root.querySelectorAll('[onclick]') : [];
    var all = root.matches && root.matches('[onclick]') ? [root] : [];
    for (var i = 0; i < list.length; i++) all.push(list[i]);
    all.forEach(function (el) {
      if (el.matches(NATIVE) || el.hasAttribute('role') || el.hasAttribute('tabindex')) return;
      if (el.matches(MODAL) || el.querySelector(NATIVE)) return;
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
    });
  }
  document.addEventListener('keydown', function (e) {
    var t = e.target;
    if (!t || t.nodeType !== 1) return;
    if ((e.key === 'Enter' || e.key === ' ') && t.getAttribute('role') === 'button' && t.hasAttribute('onclick') && !t.matches(NATIVE)) {
      e.preventDefault(); t.click();
    }
  });

  /* 2 — modales */
  var openStack = [];
  function dialogLabel(m) {
    var h = m.querySelector('h1,h2,h3,.modal-title,[id$="Title"]');
    return (h && h.textContent.trim().slice(0, 80)) || 'Fenêtre';
  }
  function closeBtn(m) {
    var c = m.querySelectorAll('button,[role=button],a');
    for (var i = 0; i < c.length; i++) {
      var oc = c[i].getAttribute('onclick') || '', tx = (c[i].textContent || '').trim();
      if (/close|ferm|dismiss|hide/i.test(oc) || /^(×|✕|✖|fermer|annuler)$/i.test(tx) || c[i].getAttribute('aria-label') === 'Fermer') return c[i];
    }
    return null;
  }
  function syncModal(m) {
    if (!m || m.nodeType !== 1 || !m.matches(MODAL)) return;
    if (m.id === 'authOverlay') return;
    if (!m.hasAttribute('role')) {
      m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
    }
    var shown = visible(m), idx = openStack.indexOf(m);
    if (shown && idx < 0) {
      m.setAttribute('aria-label', dialogLabel(m));
      openStack.push(m); m._hzOpener = document.activeElement;
      var f = m.querySelector(FOCUSABLE);
      if (!f) { m.setAttribute('tabindex', '-1'); f = m; }
      setTimeout(function () { try { f.focus({ preventScroll: true }); } catch (_) {} }, 30);
    } else if (!shown && idx >= 0) {
      openStack.splice(idx, 1);
      var o = m._hzOpener; m._hzOpener = null;
      if (o && o.focus && document.contains(o)) { try { o.focus({ preventScroll: true }); } catch (_) {} }
    }
  }
  document.addEventListener('keydown', function (e) {
    var m = openStack[openStack.length - 1];
    if (!m) return;
    if (!visible(m)) { syncModal(m); return; }
    if (e.key === 'Escape') {
      var b = closeBtn(m); if (b) { e.preventDefault(); b.click(); }
      return;
    }
    if (e.key !== 'Tab') return;
    var f = Array.prototype.filter.call(m.querySelectorAll(FOCUSABLE), visible);
    if (!f.length) { e.preventDefault(); return; }
    var first = f[0], last = f[f.length - 1];
    if (!m.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }, true);

  /* 3 — étiquettes */
  var CTRL = 'input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea';
  function labels(root) {
    var ls = root.querySelectorAll ? root.querySelectorAll('label:not([for])') : [];
    for (var i = 0; i < ls.length; i++) {
      var l = ls[i];
      if (l.querySelector(CTRL)) continue;
      var c = null, n = l.nextElementSibling;
      if (n && n.matches && n.matches(CTRL)) c = n;
      else if (n && n.querySelector && !n.matches('label')) c = n.querySelector(CTRL);
      if (!c && l.parentElement) { var cs = l.parentElement.querySelectorAll(CTRL); if (cs.length === 1) c = cs[0]; }
      if (!c) {
        var g = l.nextElementSibling;
        if (g && g.querySelector && g.querySelector('input[type=checkbox],input[type=radio]') && !g.hasAttribute('aria-labelledby')) {
          if (!l.id) l.id = 'hz-l' + (++uid);
          g.setAttribute('role', 'group'); g.setAttribute('aria-labelledby', l.id);
        }
        continue;
      }
      if (!c.id) c.id = 'hz-f' + (++uid);
      if (!document.querySelector('label[for="' + c.id + '"]')) l.setAttribute('for', c.id);
    }
    var cs2 = root.querySelectorAll ? root.querySelectorAll(CTRL) : [];
    for (var j = 0; j < cs2.length; j++) {
      var c2 = cs2[j];
      if (c2.getAttribute('aria-label') || c2.getAttribute('aria-labelledby') || c2.closest('label')) continue;
      if (c2.id && document.querySelector('label[for="' + c2.id + '"]')) continue;
      var ph = c2.getAttribute('placeholder') || c2.getAttribute('title');
      if (!ph) {
        var pv = c2.previousElementSibling, pt = pv && pv.nodeType === 1 && !pv.matches(CTRL) ? (pv.textContent || '').trim() : '';
        if (pt && pt.length <= 60) ph = pt.replace(/[:：*]\s*$/, '');
        else if (c2.tagName === 'SELECT' && c2.options && c2.options[0]) ph = (c2.options[0].text || '').trim();
        else if (c2.id) ph = c2.id.replace(/[-_]+/g, ' ');
      }
      if (ph) c2.setAttribute('aria-label', ph);
    }
  }

  /* 4 — typographie française */
  var TSKIP = 'script,style,textarea,input,select,option,code,pre,svg,table,[contenteditable],.hz-skip,[id*="Results"],[id^="ai_"],.ai-interpretation,.ai-md,.ai-figure-wrap';
  function typo(root) {
    if (!root || root.nodeType !== 1 || !document.createTreeWalker) return;
    if (root.closest && root.closest(TSKIP)) return;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var p = n.parentElement;
        if (!p || !n.nodeValue || n.nodeValue.length < 3) return NodeFilter.FILTER_REJECT;
        if (!/[ ][?!:;»]|«[ ]|\d [\d]{3}\b/.test(n.nodeValue)) return NodeFilter.FILTER_REJECT;
        return p.closest(TSKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [], n;
    while ((n = w.nextNode())) nodes.push(n);
    nodes.forEach(function (t) {
      var v = t.nodeValue.replace(/ ([?!:;»])/g, '\u00a0$1').replace(/« /g, '«\u00a0').replace(/(\d) (\d{3})(?=\D|$)/g, '$1\u00a0$2');
      if (v !== t.nodeValue) t.nodeValue = v;
    });
  }

  /* 5 — structure de page */
  function structure() {
    var mc = document.querySelector('.main-content');
    if (mc && !mc.id) { mc.id = 'main-content'; mc.setAttribute('tabindex', '-1'); }
    if (!document.querySelector('.skip-link')) {
      var a = document.createElement('a');
      a.className = 'skip-link'; a.href = '#main-content'; a.textContent = 'Aller au contenu principal';
      a.addEventListener('click', function (e) { var t = document.getElementById('main-content'); if (t) { e.preventDefault(); t.focus(); } });
      document.body.insertBefore(a, document.body.firstChild);
    }
    var nav = document.querySelector('.nav-menu');
    if (nav && !nav.getAttribute('aria-label')) nav.setAttribute('aria-label', 'Navigation principale');
  }

  function pass(root) {
    if (!root || root.nodeType !== 1) return;
    try { makeKeyboard(root); } catch (_) {}
    try { labels(root); } catch (_) {}
    try { typo(root); } catch (_) {}
    try {
      if (root.matches && root.matches(MODAL)) syncModal(root);
      var ms = root.querySelectorAll ? root.querySelectorAll(MODAL) : [];
      for (var i = 0; i < ms.length; i++) syncModal(ms[i]);
    } catch (_) {}
  }

  var q = [], sched = false;
  function flush() { sched = false; var l = q; q = []; l.forEach(pass); }
  function enq(n) { if (!n) return; q.push(n); if (!sched) { sched = true; (window.requestAnimationFrame || setTimeout)(flush); } }

  function start() {
    structure();
    enq(document.body);
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        if (m.type === 'attributes') {
          var t = m.target;
          if (t.nodeType === 1 && t.matches && t.matches(MODAL)) enq(t);
          return;
        }
        for (var j = 0; j < m.addedNodes.length; j++) {
          var a = m.addedNodes[j];
          if (a.nodeType === 1) enq(a); else if (a.nodeType === 3 && a.parentElement) enq(a.parentElement);
        }
      });
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
