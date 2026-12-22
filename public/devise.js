// Bouton FCFA ⇄ CAD des pages légales. Le paiement reste en FCFA.
(function(){
  var cells=[].slice.call(document.querySelectorAll('td')).filter(function(c){return /^[\d\s\u00a0\u202f]+FCFA$/.test(c.textContent.trim())});
  if(!cells.length)return;
  var fcfa=cells.map(function(c){return c.textContent}),taux=410,cad;
  try{cad=!/^Africa\/(Douala|Libreville|Ndjamena|Bangui|Brazzaville|Malabo)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone)}catch(e){cad=true}
  var b=document.createElement('button');b.type='button';b.style.cssText='margin:8px 0;padding:6px 12px;cursor:pointer';
  var t=cells[0].closest('table');t.parentNode.insertBefore(b,t);
  function show(){cells.forEach(function(c,i){var n=parseInt(fcfa[i].replace(/\D/g,''),10);c.textContent=cad?'≈ '+(n/taux).toFixed(2).replace('.',',')+' CAD':fcfa[i]});b.textContent=cad?'Afficher en FCFA':'Afficher en dollars canadiens'}
  b.onclick=function(){cad=!cad;show()};show();
})();
