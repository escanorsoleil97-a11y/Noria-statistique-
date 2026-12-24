(function(){
'use strict';
var $=function(i){return document.getElementById(i)};
var esc=function(s){return String(s).replace(/[&<>"']/g,function(c){return '&#'+c.charCodeAt(0)+';'})};
var res=null;
function miss(v){return typeof noriaIsMissing==='function'?noriaIsMissing(v):v==null||String(v).trim()===''}
function num(v){return typeof noriaParseNum==='function'?noriaParseNum(v):parseFloat(String(v).replace(',','.'))}
function isNum(c){var v=DATA.map(function(r){return r[c]}).filter(function(x){return !miss(x)});return v.length>0&&v.every(function(x){return !isNaN(num(x))})&&new Set(v.map(String)).size>10}
function fmt(n){return String(Math.round(n*100)/100).replace('.',',')}
function coder(c,mode,txt){
  if(!isNum(c))return {f:function(v){return String(v).trim()},ordre:null};
  var v=DATA.map(function(r){return r[c]}).filter(function(x){return !miss(x)}).map(num).sort(function(a,b){return a-b});
  function q(p){var h=(v.length-1)*p,l=Math.floor(h);return v[l]+(h-l)*((v[l+1]===undefined?v[l]:v[l+1])-v[l])}
  var b=mode==='med'?[q(.5)]:mode==='age'?[25,45,60]:mode==='imc'?[18.5,25,30]:mode==='perso'?String(txt).split(';').map(function(x){return parseFloat(x.replace(',','.'))}).filter(isFinite):[q(.25),q(.5),q(.75)];
  b=b.filter(function(x,i){return b.indexOf(x)===i}).sort(function(a,z){return a-z});
  if(!b.length)throw new Error('Indiquez les bornes, par exemple : 18;30;45');
  var lab=b.map(function(x,i){return i?'['+fmt(b[i-1])+' ; '+fmt(x)+'[':'< '+fmt(x)});lab.push('≥ '+fmt(b[b.length-1]));
  return {f:function(x){var n=num(x),i=0;while(i<b.length&&n>=b[i])i++;return lab[i]},ordre:lab};
}
function lg(x){var c=[76.18009172947146,-86.50532032941677,24.01409824083091,-1.231739572450155,.001208650973866179,-.000005395239384953],y=x,t=x+5.5,s=1.000000000190015;t-=(x+.5)*Math.log(t);for(var j=0;j<6;j++)s+=c[j]/++y;return -t+Math.log(2.5066282746310005*s/x)}
function pchi(x,k){var a=k/2;x/=2;if(x<=0)return 1;var i,s,t,g=lg(a);
  if(x<a+1){t=s=1/a;for(i=1;i<500;i++){t*=x/(a+i);s+=t}return 1-s*Math.exp(-x+a*Math.log(x)-g)}
  var b=x+1-a,c=1e300,d=1/b,h=d;for(i=1;i<500;i++){var an=-i*(i-a);b+=2;d=an*d+b;if(Math.abs(d)<1e-300)d=1e-300;c=b+an/c;if(Math.abs(c)<1e-300)c=1e-300;d=1/d;h*=d*c}
  return Math.exp(-x+a*Math.log(x)-g)*h}
function fisher(t){var a=t[0][0],r=a+t[0][1],s=t[1][0]+t[1][1],c=a+t[1][0],n=r+s;
  function C(n,k){return lg(n+1)-lg(k+1)-lg(n-k+1)}
  function P(x){return Math.exp(C(r,x)+C(s,c-x)-C(n,c))}
  var o=P(a),p=0;for(var x=Math.max(0,c-s);x<=Math.min(r,c);x++){var y=P(x);if(y<=o*(1+1e-7))p+=y}return Math.min(1,p)}
function tester(t){
  var R=t.map(function(l){return l.reduce(function(a,b){return a+b},0)}),C=t[0].map(function(_,j){return t.reduce(function(a,l){return a+l[j]},0)}),N=R.reduce(function(a,b){return a+b},0),x=0,faible=0;
  t.forEach(function(l,i){l.forEach(function(o,j){var e=R[i]*C[j]/N;if(e<5)faible++;x+=(o-e)*(o-e)/e})});
  var deux=t.length===2&&C.length===2,f=deux&&faible>0,p=f?fisher(t):pchi(x,(t.length-1)*(C.length-1));
  var alerte=!f&&faible/(t.length*C.length)>.2;
  return {R:R,C:C,N:N,p:p,nom:f?'Test exact de Fisher':'Test du Khi² = '+fmt(x),alerte:alerte}
}
function calculer(){
  var a=$('csA').value,b=$('csB').value;
  if(!a||!b||a===b)throw new Error('Choisissez deux variables différentes.');
  var A=coder(a,$('csMA').value,$('csTA').value),B=coder(b,$('csMB').value,$('csTB').value);
  var P=DATA.filter(function(r){return !miss(r[a])&&!miss(r[b])}).map(function(r){return [A.f(r[a]),B.f(r[b])]});
  function cats(i,o){var s=Array.from(new Set(P.map(function(p){return p[i]})));return o?o.filter(function(x){return s.indexOf(x)>-1}):s.sort()}
  var L=cats(0,A.ordre),K=cats(1,B.ordre);
  if(L.length<2||K.length<2)throw new Error('Chaque variable doit avoir au moins deux catégories.');
  if(L.length>10||K.length>10)throw new Error('Trop de catégories (10 au maximum). Regroupez-les d’abord avec « Recoder ».');
  var t=L.map(function(l){return K.map(function(k){return P.filter(function(p){return p[0]===l&&p[1]===k}).length})});
  var s=tester(t),pc=function(n,d){return n+' ('+fmt(d?100*n/d:0)+' %)'};
  var rows=[[a+' \\ '+b].concat(K,['Total'])];
  L.forEach(function(l,i){rows.push([l].concat(t[i].map(function(n){return pc(n,s.R[i])}),[pc(s.R[i],s.R[i])]))});
  rows.push(['Total'].concat(s.C.map(function(n){return pc(n,s.N)}),[pc(s.N,s.N)]));
  var ptxt=s.p<.001?'p < 0,001':'p = '+s.p.toFixed(3).replace('.',',');
  var phrase=s.nom+' ; '+ptxt+'. '+(s.alerte?'Effectifs trop faibles : regroupez des catégories avant de conclure.':s.p<.05?'Lien significatif entre les deux variables (seuil 5 %).':'Pas de lien significatif démontré (seuil 5 %).');
  return {a:a,b:b,L:L,K:K,t:t,rows:rows,phrase:phrase,titre:'Répartition de « '+b+' » selon « '+a+' » (N = '+s.N+')'};
}
var X=function(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')};
function col(i){return String.fromCharCode(66+i)}
function chartXml(r){
  var n=r.L.length,pts=function(a,tag){return '<c:'+tag+'Cache>'+(tag==='num'?'<c:formatCode>General</c:formatCode>':'')+'<c:ptCount val="'+a.length+'"/>'+a.map(function(v,i){return '<c:pt idx="'+i+'"><c:v>'+X(v)+'</c:v></c:pt>'}).join('')+'</c:'+tag+'Cache>'};
  var ref=function(tag,f,a){return '<c:'+tag+'Ref><c:f>Sheet1!'+f+'</c:f>'+pts(a,tag)+'</c:'+tag+'Ref>'};
  var clr=['1F5EE0','00A88F','F2A93B','8C5BD6','D9534F','5B6B7A','2E8B57','C2577A','7A8F2A','3AA0C9'];
  var ser=r.K.map(function(k,j){return '<c:ser><c:idx val="'+j+'"/><c:order val="'+j+'"/><c:tx>'+ref('str','$'+col(j)+'$1',[k])+'</c:tx><c:spPr><a:solidFill><a:srgbClr val="'+clr[j]+'"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/><c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls><c:cat>'+ref('str','$A$2:$A$'+(n+1),r.L)+'</c:cat><c:val>'+ref('num','$'+col(j)+'$2:$'+col(j)+'$'+(n+1),r.t.map(function(l){return l[j]}))+'</c:val></c:ser>'}).join('');
  var titre=function(t){return '<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>'+X(t)+'</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>'};
  var axe=function(tag,id,cross,pos,t){return '<c:'+tag+'><c:axId val="'+id+'"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="'+pos+'"/>'+titre(t)+'<c:crossAx val="'+cross+'"/></c:'+tag+'>'};
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:chart>'+titre(r.titre)+'<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>'+ser+'<c:axId val="1"/><c:axId val="2"/></c:barChart>'+axe('catAx',1,2,'b',r.a)+axe('valAx',2,1,'l','Effectif')+'</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>';
}
async function word(r){
  if(!window.JSZip)await new Promise(function(ok,ko){var s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';s.onload=ok;s.onerror=function(){ko(new Error('Connexion nécessaire pour créer le Word.'))};document.head.appendChild(s)});
  var wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([[r.a].concat(r.K)].concat(r.L.map(function(l,i){return [l].concat(r.t[i])}))),'Sheet1');
  var p=function(t,b){return '<w:p><w:r>'+(b?'<w:rPr><w:b/></w:rPr>':'')+'<w:t xml:space="preserve">'+X(t)+'</w:t></w:r></w:p>'};
  var bd=['top','left','bottom','right','insideH','insideV'].map(function(s){return '<w:'+s+' w:val="single" w:sz="4" w:color="777777"/>'}).join('');
  var tbl='<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>'+bd+'</w:tblBorders></w:tblPr><w:tblGrid>'+r.rows[0].map(function(){return '<w:gridCol/>'}).join('')+'</w:tblGrid>'+r.rows.map(function(l,i){return '<w:tr>'+l.map(function(c){return '<w:tc><w:tcPr/>'+p(c,!i)+'</w:tc>'}).join('')+'</w:tr>'}).join('')+'</w:tbl>';
  var g='';
  if($('csG').checked)g='<w:p><w:r><w:drawing><wp:inline><wp:extent cx="5760000" cy="3240000"/><wp:docPr id="1" name="Graphique 1"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  var z=new JSZip(),H='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',RT='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  var rels=function(t,target){return H+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+(t?'<Relationship Id="rId1" Type="'+RT+t+'" Target="'+target+'"/>':'')+'</Relationships>'};
  var ct='application/vnd.openxmlformats-officedocument.';
  z.file('[Content_Types].xml',H+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="xlsx" ContentType="'+ct+'spreadsheetml.sheet"/><Override PartName="/word/document.xml" ContentType="'+ct+'wordprocessingml.document.main+xml"/>'+(g?'<Override PartName="/word/charts/chart1.xml" ContentType="'+ct+'drawingml.chart+xml"/>':'')+'</Types>');
  z.file('_rels/.rels',rels('officeDocument','word/document.xml'));
  z.file('word/document.xml',H+'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="'+RT.slice(0,-1)+'" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>'+p('Tableau : '+r.titre,1)+tbl+p(r.phrase)+p('Pourcentages en ligne.')+g+'<w:sectPr/></w:body></w:document>');
  if(g){z.file('word/_rels/document.xml.rels',rels('chart','charts/chart1.xml'));z.file('word/charts/chart1.xml',chartXml(r));z.file('word/charts/_rels/chart1.xml.rels',rels('package','../embeddings/data.xlsx'));z.file('word/embeddings/data.xlsx',XLSX.write(wb,{type:'array',bookType:'xlsx'}))}
  return z.generateAsync({type:'blob',mimeType:ct+'wordprocessingml.document'});
}
function monter(){
  var tab=$('tab-cross');if(!tab||$('csCard'))return;
  var modes='<option value="quart">Quartiles (4 classes)</option><option value="med">Médiane (2 classes)</option><option value="age">Tranches d’âge</option><option value="imc">IMC (OMS, adultes)</option><option value="perso">Mes bornes</option>';
  var bloc=function(k,t){return '<div style="margin-bottom:10px"><label>'+t+'</label><select id="cs'+k+'" style="width:100%"></select><div id="csW'+k+'" hidden><small>Variable numérique : choisissez les classes</small><select id="csM'+k+'" style="width:100%">'+modes+'</select><input id="csT'+k+'" placeholder="Mes bornes : 18;30;45" style="width:100%" hidden></div></div>'};
  var d=document.createElement('div');d.className='card';d.id='csCard';
  d.innerHTML='<div class="card-title">Croisement simple</div>'+bloc('A','1. Première variable')+bloc('B','2. Deuxième variable')+'<button type="button" class="btn btn-primary" id="csGo">Voir le tableau</button><div id="csOut" style="margin-top:12px"></div>';
  tab.insertBefore(d,tab.firstChild);
  var sig='';
  function remplir(){var c=typeof COLS!=='undefined'?COLS:[],s=JSON.stringify(c);if(s===sig)return;sig=s;['A','B'].forEach(function(k){$('cs'+k).innerHTML='<option value="">Choisir…</option>'+c.map(function(x){return '<option value="'+esc(x)+'">'+esc(x)+'</option>'}).join('')});$('csOut').innerHTML=''}
  remplir();setInterval(remplir,1500);
  d.addEventListener('change',function(e){['A','B'].forEach(function(k){$('csW'+k).hidden=!($('cs'+k).value&&isNum($('cs'+k).value));$('csT'+k).hidden=$('csM'+k).value!=='perso'});if(e.target.id!=='csG'){$('csOut').innerHTML='';res=null}});
  $('csGo').onclick=function(){
    try{res=calculer()}catch(e){$('csOut').textContent=e.message;return}
    $('csOut').innerHTML='<p><b>'+esc(res.titre)+'</b></p><div style="overflow-x:auto"><table>'+res.rows.map(function(l,i){return '<tr>'+l.map(function(c){var g=i?'td':'th';return '<'+g+'>'+esc(c)+'</'+g+'>'}).join('')+'</tr>'}).join('')+'</table></div><p>'+esc(res.phrase)+'</p><p><small>Pourcentages en ligne.</small></p><label><input type="checkbox" id="csG"> Ajouter un graphique modifiable</label><br><button type="button" class="btn btn-primary" id="csW">Télécharger Word</button>';
    $('csW').onclick=async function(){try{var u=URL.createObjectURL(await word(res)),l=document.createElement('a');l.href=u;l.download='croisement.docx';l.click();setTimeout(function(){URL.revokeObjectURL(u)},5000)}catch(e){alert(e.message)}};
  };
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',monter);else monter();
})();
