/* StatAnalyse Pro — moteur statistique publication (serveur)
 * Les calculs sont déterministes et exécutés côté serveur. Le navigateur ne
 * produit plus les p-values du mode « publication ».
 *
 * Révision 2 : correction de l'audit §2 (QR/ANCOVA, Dunn, DeLong, Wilcoxon,
 * Cox/Breslow, Kruskal-Wallis, logistique, taille d'échantillon, ACP,
 * fiabilité, précision des lois), complexités O(n log n), hygiène du handler.
 */
const admin = require('firebase-admin');
const sec=require('./_security');
if (!admin.apps.length) {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) });
}

const MAX_BODY_BYTES = 5500000;      // < limite 6 Mo des fonctions Netlify
const MAX_ROWS = 50000;
const MAX_CELLS = 1000000;           // lignes × colonnes transmises
const MAX_PREDICTORS = 40;
const MAX_GROUPS = 200;

function responseHeaders(origin=''){ return sec.securityHeaders(origin); }
const bad = msg => { const e=new Error(msg); e.status=400; return e; };
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const NUM_RE=/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const num = v => {
  if(typeof v==='number')return Number.isFinite(v)?v:null;
  if(v===null||v===undefined)return null;
  const s=String(v).trim().replace(',','.');
  if(!NUM_RE.test(s))return null;
  const x=parseFloat(s);return Number.isFinite(x)?x:null;
};
const mean = a => a.length?a.reduce((s,x)=>s+x,0)/a.length:NaN;
const variance = a => { if(a.length<2)return NaN; const m=mean(a); return a.reduce((s,x)=>s+(x-m)**2,0)/(a.length-1); };
const sd = a => Math.sqrt(variance(a));
const fmt = x => Number.isFinite(x) ? (Math.abs(x)<0.00005?'0.0000':x.toFixed(4)) : '—';
const pFmt = x => Number.isFinite(x) ? (x<0.0001?'<0.0001':x.toFixed(4)) : '—';
const cleanStr = v => String(v ?? '').trim();
const cmpLevel=(a,b)=>{const x=num(a),y=num(b);if(x!==null&&y!==null&&x!==y)return x-y;return a<b?-1:a>b?1:0;};

/* ---------- Fonctions spéciales (précision ~1e-14) ---------- */
function logGamma(z){
  const co=[0.9999999999998099,676.5203681218851,-1259.1392167224028,771.3234287776531,-176.6150291621406,12.507343278686905,-0.13857109526572012,9.984369578019572e-6,1.5056327351493116e-7],g=7;
  if(z<0.5)return Math.log(Math.PI)-Math.log(Math.sin(Math.PI*z))-logGamma(1-z);
  const zz=z-1;let x=co[0];for(let i=1;i<co.length;i++)x+=co[i]/(zz+i);
  const t=zz+g+0.5;return .5*Math.log(2*Math.PI)+(zz+.5)*Math.log(t)-t+Math.log(x);
}
/* Q(a,x) = Γ(a,x)/Γ(a) : série pour x<a+1, fraction continue (Lentz) sinon. */
function gammaQ(a,x){
  if(!(a>0)||Number.isNaN(x))return NaN;
  if(x<=0)return 1;
  if(!Number.isFinite(x))return 0;
  const lg=logGamma(a);
  if(x<a+1){
    let ap=a,sum=1/a,del=sum;
    for(let n=1;n<=100000;n++){ap++;del*=x/ap;sum+=del;if(Math.abs(del)<Math.abs(sum)*1e-17)break;}
    return Math.max(0,Math.min(1,1-sum*Math.exp(-x+a*Math.log(x)-lg)));
  }
  const FP=1e-300;let b=x+1-a,c=1/FP,d=1/b,h=d;
  for(let i=1;i<=100000;i++){
    const an=-i*(i-a);b+=2;d=an*d+b;if(Math.abs(d)<FP)d=FP;c=b+an/c;if(Math.abs(c)<FP)c=FP;d=1/d;
    const del=d*c;h*=del;if(Math.abs(del-1)<1e-16)break;
  }
  return Math.max(0,Math.min(1,Math.exp(-x+a*Math.log(x)-lg)*h));
}
const chiP=(x,df)=>{if(!(x>0))return 1;return gammaQ(df/2,x/2);};
/* p bilatérale normale = erfc(|z|/√2) = Q(1/2, z²/2) : précision relative ~1e-14 y compris pour p<1e-300 */
const normalP = z => {if(Number.isNaN(z))return NaN;if(!Number.isFinite(z))return 0;return gammaQ(.5,z*z/2);};
const normCDF = z => {const p=normalP(z);return z<0?.5*p:1-.5*p;};
const erf = x => (x<0?-1:1)*(1-normalP(Math.abs(x)*Math.SQRT2));  // erf(x)=sign(x)·(1−erfc(|x|))
const betacf=(a,b,x)=>{const MAX=10000,EPS=1e-16,FPMIN=1e-300;let qab=a+b,qap=a+1,qam=a-1,c=1,d=1-qab*x/qap;if(Math.abs(d)<FPMIN)d=FPMIN;d=1/d;let h=d;for(let m=1;m<=MAX;m++){let m2=2*m,aa=m*(b-m)*x/((qam+m2)*(a+m2));d=1+aa*d;if(Math.abs(d)<FPMIN)d=FPMIN;c=1+aa/c;if(Math.abs(c)<FPMIN)c=FPMIN;d=1/d;h*=d*c;aa=-(a+m)*(qab+m)*x/((a+m2)*(qap+m2));d=1+aa*d;if(Math.abs(d)<FPMIN)d=FPMIN;c=1+aa/c;if(Math.abs(c)<FPMIN)c=FPMIN;d=1/d;const del=d*c;h*=del;if(Math.abs(del-1)<EPS)break;}return h;};
const betaInc=(a,b,x)=>{if(x<=0)return 0;if(x>=1)return 1;const bt=Math.exp(logGamma(a+b)-logGamma(a)-logGamma(b)+a*Math.log(x)+b*Math.log(1-x));return x<(a+1)/(a+b+2)?bt*betacf(a,b,x)/a:1-bt*betacf(b,a,1-x)/b;};
const tP=(t,df)=>{if(!Number.isFinite(t))return Number.isNaN(t)?NaN:0;const x=df/(df+t*t);return Math.max(0,Math.min(1,betaInc(df/2,.5,x)));};
const fP=(f,df1,df2)=>{if(!(f>0))return 1;const x=df2/(df2+df1*f);return Math.max(0,Math.min(1,betaInc(df2/2,df1/2,x)));};
const normInv=q=>{let lo=-40,hi=40;for(let i=0;i<120;i++){const m=(lo+hi)/2;if(normCDF(m)<q)lo=m;else hi=m;}return (lo+hi)/2;};
/* quantile t bilatéral : t tel que P(|T|>t)=alpha */
function tQuantile(alpha,df){
  let lo=0,hi=1;while(tP(hi,df)>alpha&&hi<1e12)hi*=2;
  for(let i=0;i<200;i++){const m=(lo+hi)/2;if(tP(m,df)>alpha)lo=m;else hi=m;}
  return (lo+hi)/2;
}
const Z975=1.959963984540054;

/* ---------- Algèbre linéaire ---------- */
function transpose(A){return A[0].map((_,j)=>A.map(r=>r[j]));}
function mm(A,B){const Bt=transpose(B);return A.map(r=>Bt.map(c=>r.reduce((s,x,i)=>s+x*c[i],0)));}
function mv(A,v){return A.map(r=>r.reduce((s,x,i)=>s+x*v[i],0));}
function dot(a,b){let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s;}
/* Moindres carrés par QR de Householder (v normalisé, H = I - 2 v vᵀ / vᵀv). null si rang déficient. */
function qrSolve(A,y){
  const m=A.length,n=A[0].length;
  if(m<n)return null;
  const Q=A.map(r=>Float64Array.from(r)),qty=Float64Array.from(y),R=Array.from({length:n},()=>Array(n).fill(0));
  const norm0=Array(n).fill(0);for(let j=0;j<n;j++){let s=0;for(let i=0;i<m;i++)s=Math.hypot(s,Q[i][j]);norm0[j]=s;}
  for(let k=0;k<n;k++){
    let norm=0;for(let i=k;i<m;i++)norm=Math.hypot(norm,Q[i][k]);
    if(!(norm>1e-10*norm0[k])||norm===0)return null;
    const alpha=Q[k][k]>0?-norm:norm;
    const v=new Float64Array(m-k);v[0]=Q[k][k]-alpha;for(let i=k+1;i<m;i++)v[i-k]=Q[i][k];
    let vtv=0;for(let i=0;i<v.length;i++)vtv+=v[i]*v[i];
    if(vtv>0){
      for(let j=k+1;j<n;j++){let s=0;for(let i=k;i<m;i++)s+=v[i-k]*Q[i][j];const f=2*s/vtv;for(let i=k;i<m;i++)Q[i][j]-=f*v[i-k];}
      let s=0;for(let i=k;i<m;i++)s+=v[i-k]*qty[i];const f=2*s/vtv;for(let i=k;i<m;i++)qty[i]-=f*v[i-k];
    }
    R[k][k]=alpha;for(let j=k+1;j<n;j++)R[k][j]=Q[k][j];
  }
  const b=Array(n).fill(0);
  for(let i=n-1;i>=0;i--){let s=qty[i];for(let j=i+1;j<n;j++)s-=R[i][j]*b[j];b[i]=s/R[i][i];}
  return {b,R};
}
function invUpper(R){const n=R.length,I=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>i===j?1:0));for(let col=0;col<n;col++)for(let i=n-1;i>=0;i--){let s=I[i][col];for(let j=i+1;j<n;j++)s-=R[i][j]*I[j][col];I[i][col]=s/R[i][i];}return I;}
function ols(X,y){
  if(!X.length||X.length<=X[0].length)return null;
  const fit=qrSolve(X,y);if(!fit)return null;
  const b=fit.b,yh=mv(X,b),res=y.map((v,i)=>v-yh[i]),n=y.length,p=b.length,sse=dot(res,res),df=n-p,mse=sse/df;
  const Rinv=invUpper(fit.R),cov=mm(Rinv,transpose(Rinv)).map(r=>r.map(v=>v*mse));
  return {b,res,n,p,sse,df,mse,cov,yh};
}
function maxAbs(A){let m=0;for(const r of A)for(const v of r)m=Math.max(m,Math.abs(v));return m;}
function solveSym(A,b){
  const n=A.length,M=A.map(r=>r.slice()),v=b.slice(),tol=1e-13*Math.max(maxAbs(A),1e-300);
  for(let k=0;k<n;k++){let p=k;for(let i=k+1;i<n;i++)if(Math.abs(M[i][k])>Math.abs(M[p][k]))p=i;if(!(Math.abs(M[p][k])>tol))return null;[M[k],M[p]]=[M[p],M[k]];[v[k],v[p]]=[v[p],v[k]];for(let i=k+1;i<n;i++){const q=M[i][k]/M[k][k];for(let j=k;j<n;j++)M[i][j]-=q*M[k][j];v[i]-=q*v[k];}}
  const x=Array(n).fill(0);for(let i=n-1;i>=0;i--){let s=v[i];for(let j=i+1;j<n;j++)s-=M[i][j]*x[j];x[i]=s/M[i][i];}return x;
}
function matInverse(A){
  const n=A.length,M=A.map(r=>r.slice()),I=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>i===j?1:0)),tol=1e-13*Math.max(maxAbs(A),1e-300);
  for(let k=0;k<n;k++){let p=k;for(let i=k+1;i<n;i++)if(Math.abs(M[i][k])>Math.abs(M[p][k]))p=i;if(!(Math.abs(M[p][k])>tol))return null;[M[k],M[p]]=[M[p],M[k]];[I[k],I[p]]=[I[p],I[k]];const q=M[k][k];for(let j=0;j<n;j++){M[k][j]/=q;I[k][j]/=q;}for(let i=0;i<n;i++)if(i!==k){const f=M[i][k];for(let j=0;j<n;j++){M[i][j]-=f*M[k][j];I[i][j]-=f*I[k][j];}}}
  return I;
}
function jacobiSym(A){const n=A.length,M=A.map(r=>r.slice()),V=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>i===j?1:0));for(let it=0;it<100*n*n;it++){let p=0,q=1,max=0;for(let i=0;i<n;i++)for(let j=i+1;j<n;j++)if(Math.abs(M[i][j])>max){max=Math.abs(M[i][j]);p=i;q=j;}if(max<1e-13)break;const phi=.5*Math.atan2(2*M[p][q],M[q][q]-M[p][p]),c=Math.cos(phi),s=Math.sin(phi);for(let i=0;i<n;i++){const mip=M[i][p],miq=M[i][q];M[i][p]=c*mip-s*miq;M[i][q]=s*mip+c*miq;}for(let j=0;j<n;j++){const mpj=M[p][j],mqj=M[q][j];M[p][j]=c*mpj-s*mqj;M[q][j]=s*mpj+c*mqj;}for(let i=0;i<n;i++){const vip=V[i][p],viq=V[i][q];V[i][p]=c*vip-s*viq;V[i][q]=s*vip+c*viq;}}return M.map((r,i)=>({value:r[i],vector:V.map(row=>row[i])})).sort((a,b)=>b.value-a.value);}

/* ---------- Rangs et ex æquo ---------- */
function ranks(a){const s=a.map((v,i)=>({v,i})).sort((x,y)=>x.v-y.v),r=Array(a.length);for(let i=0;i<s.length;){let j=i+1;while(j<s.length&&s[j].v===s[i].v)j++;const rr=(i+j+1)/2;for(let k=i;k<j;k++)r[s[k].i]=rr;i=j;}return r;}
/* Σ(t³−t) sur les groupes d'ex æquo */
function tieSum(a){const s=Float64Array.from(a).sort();let sum=0;for(let i=0;i<s.length;){let j=i+1;while(j<s.length&&s[j]===s[i])j++;const t=j-i;if(t>1)sum+=t*t*t-t;i=j;}return sum;}
const roundDiff = v => Number(v.toPrecision(12));  // évite 0.3-0.1 !== 0.2

function header(title,sub){return `<h3>${title}</h3><p style="color:var(--muted)">${sub}</p><div style="font-size:.72rem;color:var(--muted);margin-top:8px">🔬 Moteur publication serveur · calcul déterministe · résultats non simulés côté navigateur.</div>`;}
function rowsFor(DATA, cols){return DATA.map(r=>cols.map(c=>num(r[c])));}
/* Valeurs numériques par groupe (groupes sans valeur numérique écartés), ordre trié. */
function groupedValues(DATA,y,g){
  const map=new Map();
  DATA.forEach(r=>{const v=num(r[y]),gg=cleanStr(r[g]);if(v!==null&&gg){if(!map.has(gg))map.set(gg,[]);map.get(gg).push(v);}});
  const groups=[...map.keys()].sort(cmpLevel);
  if(groups.length>MAX_GROUPS)throw bad(`Trop de groupes (maximum ${MAX_GROUPS}).`);
  return {groups,map};
}
/* Modalités d'une cible binaire ; classe positive déterministe (paramètre explicite sinon 2e modalité triée). */
function binaryLevels(values,positiveParam){
  const levels=[...new Set(values)].sort(cmpLevel);
  if(levels.length!==2)throw bad('La variable cible doit avoir exactement 2 modalités (observations complètes).');
  let positive=levels[1];
  const pp=cleanStr(positiveParam);
  if(pp){if(!levels.includes(pp))throw bad('La classe positive demandée n’existe pas dans les données.');positive=pp;}
  return {levels,positive,reference:levels.find(l=>l!==positive)};
}

/* ---------- Taille d'échantillon ---------- */
function sampleSizeV40(b){
  const alpha=Number(b.alpha),power=Number(b.power),effect=Number(b.effect);
  let mode=b.mode||'means';if(mode==='props')mode='proportions';
  if(!(alpha>0&&alpha<1&&power>0&&power<1&&effect>0))throw bad('Paramètres invalides.');
  const sided=Number(b.sided)===1?1:2,zA=normInv(1-alpha/sided),zB=normInv(power);
  let n,desc,groups=2,sdv=null;
  if(mode==='means'){
    sdv=b.sd!==undefined&&b.sd!==null&&b.sd!==''?Number(b.sd):1;
    if(!(sdv>0))throw bad('Écart-type invalide.');
    n=2*((zA+zB)*sdv/effect)**2;desc='2 moyennes indépendantes ('+(b.sd?`δ = ${effect}, σ = ${sdv}`:`d de Cohen = ${effect}`)+')';
  }else if(mode==='proportions'){
    const p1=Number(b.p1??0.5),p2=Number(b.p2??(p1-effect));
    if(!(p1>0&&p1<1&&p2>0&&p2<1&&p1!==p2))throw bad('p1/p2 invalides (la différence absolue doit laisser p2 entre 0 et 1).');
    const ph=(p1+p2)/2,dlt=Math.abs(p1-p2);
    n=((zA*Math.sqrt(2*ph*(1-ph))+zB*Math.sqrt(p1*(1-p1)+p2*(1-p2)))**2)/dlt**2;
    if(b.continuity)n=n/4*(1+Math.sqrt(1+4/(n*dlt)))**2;   // correction de continuité de Fleiss
    desc=`2 proportions indépendantes (p1 = ${fmt(p1)}, p2 = ${fmt(p2)})${b.continuity?' · correction de continuité':''}`;
  }else if(mode==='correlation'){
    const r=Math.abs(effect);if(!(r<1))throw bad('Corrélation attendue entre 0 et 1.');
    n=3+((zA+zB)/Math.atanh(r))**2;desc='corrélation de Pearson';groups=1;
  }else if(mode==='oneprop'){
    const p0=Number(b.p0??0.5),p1=Number(b.p1??effect);
    if(!(p0>0&&p0<1&&p1>0&&p1<1&&p0!==p1))throw bad('p0/p1 invalides.');
    n=((zA*Math.sqrt(p0*(1-p0))+zB*Math.sqrt(p1*(1-p1)))/(p1-p0))**2;desc='1 proportion';groups=1;
  }else throw bad('Mode non pris en charge.');
  const pop=Number(b.population);
  if(Number.isFinite(pop)&&pop>0){n=n/(1+(n-1)/pop);}   // population finie
  const attr=Number(b.attrition||0),nper=Math.ceil(n),loss=Math.max(0,Math.min(.95,Number.isFinite(attr)?attr:0)),nperAdj=Math.ceil(n/(1-loss));
  const unit=groups===2?'par groupe':'';
  const total=nper*groups,totalAdj=nperAdj*groups;
  return {html:header('📐 Taille d’échantillon',`${desc} · α = ${alpha} (${sided===1?'unilatéral':'bilatéral'}) · puissance = ${power}`)+`<p><b>${nper} sujets ${unit||'au total'}</b>${groups===2?` — soit <b>${total} sujets au total</b> (${groups} groupes)`:''} avant attrition.</p><p>Avec attrition de ${fmt(100*loss)} % : <b>${nperAdj}</b> ${unit||'au total'}${groups===2?` (<b>${totalAdj}</b> au total)`:''}.</p>`,
    stats:{n_required:nper,n_with_attrition:nperAdj,n_per_group:groups===2?nper:null,n_total:total,n_per_group_with_attrition:groups===2?nperAdj:null,n_total_with_attrition:totalAdj,groups,n_required_unit:groups===2?'per_group':'total',alpha,power,effect,mode,sided}};
}

/* ---------- Régression logistique ---------- */
function designCategorical(DATA,yName,xNames,positiveParam){
  if(xNames.length>MAX_PREDICTORS)throw bad('Trop de variables explicatives.');
  const missing=v=>v===null||v===undefined||String(v).trim()==='';
  const isNumeric={};
  xNames.forEach(n=>{const vals=DATA.map(r=>r[n]).filter(v=>!missing(v));if(!vals.length)throw bad(`Variable « ${n} » sans valeur.`);isNumeric[n]=vals.every(v=>num(v)!==null);});
  // lignes complètes : y renseigné ET tous les prédicteurs renseignés (catégoriel manquant => ligne écartée)
  const raw=[];
  DATA.forEach(r=>{const ys=cleanStr(r[yName]);if(!ys)return;const xs=[];for(const n of xNames){const v=r[n];if(missing(v))return;if(isNumeric[n])xs.push(num(v));else xs.push(cleanStr(v));}raw.push({ys,xs});});
  const bl=binaryLevels(raw.map(o=>o.ys),positiveParam);
  const levels={},cols=[];
  xNames.forEach((n,j)=>{
    if(isNumeric[n]){levels[n]=null;cols.push({name:n,idx:j,level:null});}
    else{const lv=[...new Set(raw.map(o=>o.xs[j]))].sort(cmpLevel);if(lv.length<2)throw bad(`Variable « ${n} » constante après exclusion des valeurs manquantes.`);levels[n]=lv;lv.slice(1).forEach(l=>cols.push({name:`${n}=${l}`,idx:j,level:l}));}
  });
  const rows=raw.map(o=>({y:o.ys===bl.positive?1:0,x:[1,...cols.map(c=>c.level===null?o.xs[c.idx]:(o.xs[c.idx]===c.level?1:0))]}));
  return {rows,positive:bl.positive,reference:bl.reference,cols,levels};
}
function logisticV40(b){
  const xNames=Array.isArray(b.x)?b.x:[];
  if(!xNames.length)throw bad('Sélectionnez au moins une variable X.');
  const DATA=b.data||[],d=designCategorical(DATA,b.y,xNames,b.positive),rows=d.rows,p=rows[0]?.x.length||0;
  if(rows.length<Math.max(20,p*5))throw bad(`Observations complètes insuffisantes (n=${rows.length}).`);
  const n=rows.length,sig=e=>1/(1+Math.exp(-Math.max(-35,Math.min(35,e))));
  const loglik=beta=>{let ll=0;for(const o of rows){const eta=Math.max(-35,Math.min(35,dot(o.x,beta)));ll+=o.y?-Math.log1p(Math.exp(-eta)):-Math.log1p(Math.exp(eta));}return ll;};
  let beta=Array(p).fill(0),ll=loglik(beta),conv=false,iters=0;
  for(let it=0;it<60;it++){
    iters=it+1;
    const H=Array.from({length:p},()=>Array(p).fill(0)),g=Array(p).fill(0);
    for(const o of rows){const pr=sig(dot(o.x,beta)),w=Math.max(pr*(1-pr),1e-12),e=o.y-pr;for(let j=0;j<p;j++){g[j]+=o.x[j]*e;const wj=w*o.x[j];for(let k=j;k<p;k++)H[j][k]+=wj*o.x[k];}}
    for(let j=0;j<p;j++)for(let k=0;k<j;k++)H[j][k]=H[k][j];
    const step=solveSym(H,g);if(!step)throw bad('Matrice singulière : variables explicatives redondantes ou séparation quasi complète.');
    let t=1,nb,nll,h=0;
    for(;h<40;h++){nb=beta.map((v,j)=>v+t*step[j]);nll=loglik(nb);if(nll>=ll-1e-12)break;t/=2;}   // demi-pas si la vraisemblance baisse
    if(h===40)break;
    let mx=0;for(let j=0;j<p;j++)mx=Math.max(mx,Math.abs(t*step[j]));
    const dll=nll-ll;beta=nb;ll=nll;
    if(mx<1e-9||Math.abs(dll)<1e-12*(Math.abs(ll)+1)){conv=true;break;}
  }
  if(!conv)throw bad('La régression logistique n’a pas convergé. Vérifiez la séparation complète, les valeurs extrêmes et la colinéarité.');
  if(rows.every(o=>(o.y===1&&dot(o.x,beta)>0)||(o.y===0&&dot(o.x,beta)<0)))throw bad('Séparation complète détectée : le maximum de vraisemblance n’existe pas.');
  const H=Array.from({length:p},()=>Array(p).fill(0));
  for(const o of rows){const pr=sig(dot(o.x,beta)),w=Math.max(pr*(1-pr),1e-12);for(let j=0;j<p;j++)for(let k=0;k<p;k++)H[j][k]+=w*o.x[j]*o.x[k];}
  const cov=matInverse(H);if(!cov)throw bad('Matrice de variance singulière.');
  const dev=-2*ll,m=mean(rows.map(o=>o.y)),dev0=-2*n*(m*Math.log(m)+(1-m)*Math.log(1-m));
  const mkCoef=(name,idx)=>{const se=Math.sqrt(Math.max(0,cov[idx][idx])),z=se>0?beta[idx]/se:NaN;return{name,beta:beta[idx],OR:Math.exp(beta[idx]),SE:se,z,CI95:[Math.exp(beta[idx]-Z975*se),Math.exp(beta[idx]+Z975*se)],p:normalP(z)};};
  const coef=d.cols.map((c,j)=>mkCoef(c.name,j+1)),intercept=mkCoef('Constante',0);
  const k=p,AIC=dev+2*k,BIC=dev+k*Math.log(n),pseudo=dev0>0?1-dev/dev0:NaN,lr=Math.max(0,dev0-dev),pGlobal=chiP(lr,Math.max(1,k-1));
  const html=header('📈 Régression logistique — V40',`n = ${n} · événement positif (Y=1) = <b>${esc(d.positive)}</b> · référence = ${esc(d.reference)} · itérations = ${iters}`)+`<div style="overflow:auto"><table><tr><th>Variable</th><th>β</th><th>OR</th><th>IC95%</th><th>p</th></tr>${coef.map(o=>`<tr><td>${esc(o.name)}</td><td>${fmt(o.beta)}</td><td>${fmt(o.OR)}</td><td>[${fmt(o.CI95[0])}; ${fmt(o.CI95[1])}]</td><td><b>${pFmt(o.p)}</b></td></tr>`).join('')}</table></div><p>Déviance = ${fmt(dev)} · AIC = ${fmt(AIC)} · BIC = ${fmt(BIC)} · pseudo-R² McFadden = ${fmt(pseudo)} · test global p = <b>${pFmt(pGlobal)}</b>.</p><p style="color:var(--muted)">Lignes avec valeur manquante (y compris catégorielle) exclues. Les modalités catégorielles sont comparées à la première modalité triée. IC de Wald.</p>`;
  return {html,stats:{n,complete_n:n,missing:DATA.length-n,positive:d.positive,reference_outcome:d.reference,positive_class_rule:cleanStr(b.positive)?'explicit':'second level in sorted order',levels:d.levels,coefficients:coef,intercept,AIC,BIC,deviance:dev,null_deviance:dev0,pseudo_R2_McFadden:pseudo,global_LR:lr,global_p:pGlobal,converged:conv,iterations:iters}};
}

/* ---------- ANCOVA ---------- */
function ancova(b){
  const DATA=b.data||[],y=b.y,g=b.group,c=b.cov,rows=[];
  DATA.forEach(r=>{const yy=num(r[y]),cc=num(r[c]),gg=cleanStr(r[g]);if(yy!==null&&cc!==null&&gg)rows.push({y:yy,g:gg,c:cc});});
  const groups=[...new Set(rows.map(o=>o.g))].sort(cmpLevel);
  if(groups.length<2)throw bad('Il faut au moins 2 groupes (observations complètes).');
  if(groups.length>MAX_GROUPS)throw bad('Trop de groupes.');
  const base=groups[0],X=rows.map(o=>[1,...groups.slice(1).map(z=>o.g===z?1:0),o.c]),Y=rows.map(o=>o.y),fit=ols(X,Y);
  if(!fit)throw bad('ANCOVA impossible : matrice singulière ou effectif insuffisant.');
  const tq=tQuantile(.05,fit.df),coefs=[];
  let html=header('⚖️ ANCOVA',`Y = <b>${esc(y)}</b> · facteur = <b>${esc(g)}</b> (référence = ${esc(base)}) · covariable = <b>${esc(c)}</b> · n = ${rows.length}`)+`<div style="overflow:auto"><table><tr><th>Effet</th><th>β</th><th>SE</th><th>t</th><th>p</th><th>IC95%</th></tr>`;
  for(let j=1;j<fit.b.length;j++){
    const se=Math.sqrt(Math.max(fit.cov[j][j],0)),t=se>0?fit.b[j]/se:NaN,lab=j<groups.length?`${groups[j]} vs ${base}`:`Covariable ${c}`,lo=fit.b[j]-tq*se,hi=fit.b[j]+tq*se,pv=tP(t,fit.df);
    coefs.push({name:lab,beta:fit.b[j],se,t,df:fit.df,p:pv,ci95:[lo,hi]});
    html+=`<tr><td>${esc(lab)}</td><td>${fmt(fit.b[j])}</td><td>${fmt(se)}</td><td>${fmt(t)}</td><td>${pFmt(pv)}</td><td>${fmt(lo)}–${fmt(hi)}</td></tr>`;
  }
  html+=`</table></div><p style="color:var(--muted)">IC95% fondés sur le quantile t(${fit.df}) = ${fmt(tq)}.</p>`;
  const X0=rows.map(o=>[1,o.c]),f0=ols(X0,Y),q=groups.length-1;let omni=null;
  if(f0&&q>0){const df1=q,df2=fit.df,F=((f0.sse-fit.sse)/df1)/(fit.sse/df2),pv=fP(F,df1,df2);omni={F,df1,df2,p:pv};html+=`<p><b>Test omnibus du facteur :</b> F(${df1}, ${df2}) = ${fmt(F)}, p = <b>${pFmt(pv)}</b>.</p>`;}
  const my=mean(Y),sst=Y.reduce((s,v)=>s+(v-my)**2,0),r2=sst>0?1-fit.sse/sst:NaN;
  html+='<p style="color:var(--muted)">L’ANCOVA suppose notamment une relation linéaire, une homogénéité des pentes et des résidus compatibles avec le modèle.</p>';
  return {html,stats:{n:rows.length,reference_group:base,groups,coefficients:coefs,intercept:fit.b[0],omnibus_F:omni,df_residual:fit.df,sse:fit.sse,R2:r2,t_quantile_975:tq}};
}

/* ---------- Fiabilité et ACP ---------- */
function reliabilityV40(b){
  const DATA=b.data||[],names=Array.isArray(b.items)?b.items:[];
  if(names.length<2)throw bad('Sélectionnez au moins 2 items.');
  if(names.length>MAX_PREDICTORS)throw bad('Trop d’items.');
  const rows=rowsFor(DATA,names).filter(a=>a.every(v=>v!==null));
  if(rows.length<3)throw bad('Données insuffisantes (au moins 3 observations complètes).');
  const k=names.length,vars=names.map((_,j)=>variance(rows.map(r=>r[j]))),tot=rows.map(r=>r.reduce((s,v)=>s+v,0)),vt=variance(tot);
  if(!(vt>0))throw bad('Variance du score total nulle : alpha non défini.');
  const alpha=k/(k-1)*(1-vars.reduce((s,v)=>s+v,0)/vt);
  let alphaStd=null;
  const sds=names.map((_,j)=>Math.sqrt(vars[j]));
  if(sds.every(s=>s>0)){
    const Z=names.map((_,j)=>{const a=rows.map(r=>r[j]),m=mean(a);return a.map(v=>(v-m)/sds[j]);}),zt=Z[0].map((_,i)=>Z.reduce((s,a)=>s+a[i],0)),vzt=variance(zt);
    if(vzt>0)alphaStd=k/(k-1)*(1-k/vzt);   // chaque item standardisé a une variance 1
  }
  const zeroVar=names.filter((_,j)=>!(vars[j]>0));
  return {html:header('🔐 Fiabilité interne — V40',`Items = ${k} · N = ${rows.length}`)+`<p>α de Cronbach = <b>${fmt(alpha)}</b> · α standardisé = <b>${alphaStd===null?'—':fmt(alphaStd)}</b>.</p>${zeroVar.length?`<p style="color:var(--muted)">Items à variance nulle : ${zeroVar.map(esc).join(', ')} (α standardisé non défini).</p>`:''}<p>Pour une publication, l’alpha ne suffit pas à démontrer l’unidimensionnalité.</p>`,stats:{n:rows.length,k,alpha,alpha_standardized:alphaStd,item_variances:vars,zero_variance_items:zeroVar}};
}
function pcaV40(b){
  const DATA=b.data||[],names=Array.isArray(b.items)?b.items:[];
  if(names.length<2)throw bad('Sélectionnez au moins 2 variables.');
  if(names.length>MAX_PREDICTORS)throw bad('Trop de variables.');
  const rows=rowsFor(DATA,names).filter(a=>a.every(v=>v!==null));
  if(rows.length<3)throw bad('Données insuffisantes pour ACP.');
  const n=rows.length,Z=names.map((_,j)=>{const a=rows.map(r=>r[j]),m=mean(a),s=sd(a);if(!(s>0))throw bad(`Variance nulle : ${names[j]}.`);return a.map(v=>(v-m)/s);});
  const C=names.map((_,i)=>names.map((_,j)=>{let s=0;for(let r=0;r<n;r++)s+=Z[i][r]*Z[j][r];return s/(n-1);}));   // n−1 partout : diag = 1, trace = p
  const eig=jacobiSym(C),total=eig.reduce((s,e)=>s+e.value,0);
  const explained=eig.map(e=>Math.max(0,e.value)/total);let cum=0;const cumul=explained.map(v=>(cum+=v));
  const loadings=eig.map(e=>names.map((_,j)=>e.vector[j]*Math.sqrt(Math.max(0,e.value))));
  const rowsHtml=eig.map((e,i)=>`<tr><td>PC${i+1}</td><td>${fmt(e.value)}</td><td>${fmt(explained[i]*100)} %</td><td>${fmt(cumul[i]*100)} %</td></tr>`).join('');
  return {html:header('🧭 ACP — V40',`N = ${n} · variables = ${names.length}`)+`<div style="overflow:auto"><table><tr><th>Composante</th><th>Valeur propre</th><th>Variance expliquée</th><th>Cumul</th></tr>${rowsHtml}</table></div><p>ACP sur la matrice de corrélations (somme des valeurs propres = ${fmt(total)} = nombre de variables). Les loadings sont disponibles dans la sortie structurée.</p>`,stats:{n,variables:names,eigenvalues:eig.map(e=>e.value),explained_variance:explained,cumulative_explained:cumul,eigenvalue_sum:total,loadings}};
}

/* ---------- Survie : Kaplan-Meier, log-rank ---------- */
function survival(b){
  const DATA=b.data||[],tn=b.time,en=b.event,gn=b.group||null;
  const rows=DATA.map(r=>({t:num(r[tn]),e:num(r[en]),g:gn?cleanStr(r[gn]):'Tous'})).filter(o=>o.t!==null&&(o.e===0||o.e===1)&&o.g);
  if(!rows.length)throw bad('Aucune observation de survie valide.');
  const groups=[...new Set(rows.map(o=>o.g))].sort(cmpLevel);
  if(groups.length>MAX_GROUPS)throw bad('Trop de groupes.');
  const by=new Map(groups.map(g=>[g,[]]));rows.forEach(o=>by.get(o.g).push(o));
  const km=g=>{const a=by.get(g).slice().sort((x,y)=>x.t-y.t);let at=a.length,S=1,med=null,events=0,last=null;for(let i=0;i<a.length;){const t=a[i].t;let d=0,c=0,j=i;while(j<a.length&&a[j].t===t){a[j].e===1?d++:c++;j++;}if(d){S*=1-d/at;events+=d;if(med===null&&S<=.5)med=t;last=S;}at-=d+c;i=j;}return{n:a.length,med,events,S:last===null?1:last};};
  let html=header('⏳ Analyse de survie — Kaplan-Meier',`Temps = <b>${esc(tn)}</b> · événement = <b>${esc(en)}</b>`)+`<div style="overflow:auto"><table><tr><th>Groupe</th><th>n</th><th>Événements</th><th>Médiane</th><th>Survie finale</th></tr>`;
  const kmOut=[];
  groups.forEach(g=>{const r=km(g);kmOut.push({group:g,n:r.n,events:r.events,median:r.med,final_survival:r.S});html+=`<tr><td>${esc(g)}</td><td>${r.n}</td><td>${r.events}</td><td>${r.med??'Non atteinte'}</td><td>${fmt(r.S*100)} %</td></tr>`;});
  html+='</table></div>';
  let logrank=null;
  if(groups.length===2){
    const [g1,g2]=groups,a=rows.slice().sort((x,y)=>x.t-y.t);
    let r1=by.get(g1).length,r2=by.get(g2).length,O1=0,E1=0,V=0;
    for(let i=0;i<a.length;){
      const t=a[i].t;let d1=0,d2=0,c1=0,c2=0,j=i;
      while(j<a.length&&a[j].t===t){if(a[j].g===g1){a[j].e===1?d1++:c1++;}else{a[j].e===1?d2++:c2++;}j++;}
      const d=d1+d2,R=r1+r2;
      if(R>1&&d>0){O1+=d1;E1+=d*r1/R;V+=d*r1*r2*(R-d)/(R*R*(R-1));}
      r1-=d1+c1;r2-=d2+c2;i=j;
    }
    const chi=V>0?(O1-E1)**2/V:0;logrank={chi2:chi,df:1,p:chiP(chi,1),observed_1:O1,expected_1:E1,variance:V,group_1:g1,group_2:g2};
    html+=`<p><b>Test du log-rank :</b> χ²(1) = ${fmt(chi)}, p = <b>${pFmt(logrank.p)}</b>.</p>`;
  }else if(groups.length>2)html+='<p style="color:var(--muted)">Le test du log-rank n’est fourni que pour 2 groupes.</p>';
  html+='<p style="color:var(--muted)">La gestion des ex æquo et de la censure suit la construction de Kaplan-Meier. Pour une analyse ajustée, compléter par un modèle de Cox et vérifier les hypothèses.</p>';
  return {html,stats:{n:rows.length,groups:kmOut,logrank}};
}

/* ---------- Tests non paramétriques ---------- */
function nonparam(b){
  const test=b.test,DATA=b.data||[];
  if(test==='mw'){
    const {groups,map}=groupedValues(DATA,b.y,b.group);
    if(groups.length!==2)throw bad('Mann-Whitney nécessite exactement 2 groupes.');
    const a=map.get(groups[0]),bb=map.get(groups[1]);
    if(a.length<2||bb.length<2)throw bad('Données insuffisantes.');
    const all=a.concat(bb),rs=ranks(all),n1=a.length,n2=bb.length,N=n1+n2,R1=rs.slice(0,n1).reduce((s,v)=>s+v,0),U=R1-n1*(n1+1)/2,mu=n1*n2/2;
    const varU=n1*n2/12*((N+1)-tieSum(all)/(N*(N-1))),dd=U-mu,cc=Math.sign(dd)*Math.min(.5,Math.abs(dd)),z=varU>0?(dd-cc)/Math.sqrt(varU):0,p=varU>0?normalP(z):1;
    return {html:header('🧪 Mann-Whitney',`${esc(groups[0])}: n=${n1} · ${esc(groups[1])}: n=${n2}`)+`<p>U = <b>${fmt(U)}</b> · z = ${fmt(z)} · p = <b>${pFmt(p)}</b>.</p><p style="color:var(--muted)">Correction de continuité et correction des ex æquo appliquées à l’approximation normale.</p>`,stats:{U,z,p,n1,n2,groups}};
  }
  if(test==='kw'){
    const {groups,map}=groupedValues(DATA,b.y,b.group);
    if(groups.length<3)throw bad('Kruskal-Wallis nécessite au moins 3 groupes.');
    const vals=[],gi=[];groups.forEach((g,k)=>map.get(g).forEach(v=>{vals.push(v);gi.push(k);}));
    const N=vals.length,rs=ranks(vals),sums=Array(groups.length).fill(0);rs.forEach((r,i)=>sums[gi[i]]+=r);
    let H=0;groups.forEach((g,k)=>{H+=sums[k]*sums[k]/map.get(g).length;});H=12/(N*(N+1))*H-3*(N+1);
    const corr=1-tieSum(vals)/(N*N*N-N);if(!(corr>0))throw bad('Toutes les valeurs sont identiques : test non défini.');
    H/=corr;const df=groups.length-1,p=chiP(H,df);
    return {html:header('🧪 Kruskal-Wallis',`k = ${groups.length} · N = ${N}`)+`<p>H corrigé = <b>${fmt(H)}</b> · ddl = ${df} · p = <b>${pFmt(p)}</b>.</p><p style="color:var(--muted)">Correction des ex æquo appliquée. Si le test est significatif, effectuer des comparaisons post-hoc avec correction de multiplicité.</p>`,stats:{H,df,p,N,k:groups.length,groups}};
  }
  const d=[];DATA.forEach(r=>{const x=num(r[b.y]),z=num(r[b.y2]);if(x!==null&&z!==null)d.push(roundDiff(x-z));});
  const nz=d.filter(v=>v!==0),n=nz.length,nZero=d.length-n;
  if(n<5)throw bad('Données appariées insuffisantes.');
  const absd=nz.map(Math.abs),rs=ranks(absd),Wp=nz.reduce((s,v,i)=>s+(v>0?rs[i]:0),0),Wm=n*(n+1)/2-Wp,mu=n*(n+1)/4;
  const varW=n*(n+1)*(2*n+1)/24-tieSum(absd)/48,dd=Wp-mu,cc=Math.sign(dd)*Math.min(.5,Math.abs(dd)),z=varW>0?(dd-cc)/Math.sqrt(varW):0,p=varW>0?normalP(z):1;
  return {html:header('🧪 Wilcoxon apparié',`Paires non nulles = ${n}${nZero?` (${nZero} différence(s) nulle(s) écartée(s))`:''}`)+`<p>W+ = <b>${fmt(Wp)}</b> · z = ${fmt(z)} · p = <b>${pFmt(p)}</b>.</p><p style="color:var(--muted)">Approximation normale avec correction de continuité et correction des ex æquo (variance − Σ(t³−t)/48). Pour petits échantillons, préférer la distribution exacte.</p>`,stats:{W_plus:Wp,W_minus:Wm,z,p,n,n_zero_differences:nZero,method:'asymptotic'}};
}

function combinations(n,k){
  if(k<0||k>n)return 0;k=Math.min(k,n-k);let r=1;
  for(let i=1;i<=k;i++) r=r*(n-k+i)/i;
  return r;
}
function mwExactP(n1,n2,U){
  if(n1>30||n2>30)return null;
  const N=n1+n2, max=n1*n2, target=Math.round(U);
  if(Math.abs(U-target)>1e-9)return null;
  let dp=Array.from({length:n1+1},()=>Array(max+1).fill(0)); dp[0][0]=1;
  for(let i=0;i<N;i++){
    const ndp=Array.from({length:n1+1},()=>Array(max+1).fill(0));
    for(let a=0;a<=Math.min(i,n1);a++) for(let u=0;u<=max;u++){
      const c=dp[a][u]; if(!c)continue;
      ndp[a][u]+=c;
      if(a<n1) ndp[a+1][u+(i-a)]+=c;
    }
    dp=ndp;
  }
  const row=dp[n1], total=combinations(N,n1);
  let le=0;for(let u=0;u<=max;u++){if(u<=target)le+=row[u];}
  const left=le/total, right=1-(target>0?row.slice(0,target).reduce((s,c)=>s+c,0):0)/total;
  return Math.min(1,2*Math.min(left,right));
}
function wilcoxonExactP(absDiffs, signs){
  const n=absDiffs.length;
  if(n>30)return null;
  const ranks0=absDiffs.map((v,i)=>({v,i})).sort((a,b)=>a.v-b.v);
  for(let i=1;i<ranks0.length;i++) if(ranks0[i].v===ranks0[i-1].v)return null;
  const rankByOriginal=Array(n);ranks0.forEach((o,i)=>rankByOriginal[o.i]=i+1); const rk=rankByOriginal,total=n*(n+1)/2;
  let W=0; for(let i=0;i<n;i++)if(signs[i]>0)W+=rk[i];
  const dp=Array(total+1).fill(0);dp[0]=1;
  for(const r of rk)for(let s=total;s>=r;s--)dp[s]+=dp[s-r];
  let lo=0;for(let s=0;s<=Math.round(W);s++)lo+=dp[s];
  const all=2**n, left=lo/all, right=1-(Math.round(W)>0?dp.slice(0,Math.round(W)).reduce((a,c)=>a+c,0):0)/all;
  return Math.min(1,2*Math.min(left,right));
}
function rankSumEffect(U,n1,n2){return 1-(2*U)/(n1*n2);}
function holmAdjust(pvals){
  const indexed=pvals.map((p,i)=>({p:Math.max(0,Math.min(1,p)),i})).sort((a,b)=>a.p-b.p);
  const out=Array(pvals.length).fill(1);let prev=0;
  indexed.forEach((o,j)=>{const adj=Math.min(1,Math.max(prev,(indexed.length-j)*o.p));out[o.i]=adj;prev=adj;});
  return out;
}
function bhAdjust(pvals){
  const indexed=pvals.map((p,i)=>({p:Math.max(0,Math.min(1,p)),i})).sort((a,b)=>a.p-b.p);
  const out=Array(pvals.length).fill(1);let prev=1;
  for(let j=indexed.length-1;j>=0;j--){const adj=Math.min(prev,indexed[j].p*indexed.length/(j+1));out[indexed[j].i]=adj;prev=adj;}
  return out;
}
function multipleTesting(b){
  if(!Array.isArray(b.pvalues)||b.pvalues.length>10000)throw bad('Liste de p-values invalide.');
  const p=b.pvalues.map(Number).filter(Number.isFinite);
  if(!p.length)throw bad('Aucune p-value valide.');
  const method=['bonferroni','bh','holm'].includes(b.methodName)?b.methodName:'holm', adj=method==='bonferroni'?p.map(x=>Math.min(1,x*p.length)):method==='bh'?bhAdjust(p):holmAdjust(p);
  return {html:header('🧮 Correction de multiplicité',`m = ${p.length}`)+`<p>Méthode : <b>${esc(method)}</b></p><div style="overflow:auto"><table><tr><th>p brute</th><th>p ajustée</th></tr>${p.map((x,i)=>`<tr><td>${pFmt(x)}</td><td><b>${pFmt(adj[i])}</b></td></tr>`).join('')}</table></div>`,stats:{p_raw:p,p_adjusted:adj,method}};
}
/* Dunn : z = (R̄A − R̄B)/√[(N(N+1)/12 − Σ(t³−t)/(12(N−1)))(1/nA+1/nB)], p bilatérale normale, ajustement de Holm. */
function dunnPosthoc(b){
  const {groups,map}=groupedValues(b.data||[],b.y,b.group);
  if(groups.length<3)throw bad('Dunn nécessite au moins 3 groupes.');
  const vals=[],gi=[];groups.forEach((g,k)=>map.get(g).forEach(v=>{vals.push(v);gi.push(k);}));
  const N=vals.length,rs=ranks(vals),sums=Array(groups.length).fill(0);rs.forEach((r,i)=>sums[gi[i]]+=r);
  const ns=groups.map(g=>map.get(g).length),meanR=sums.map((s,k)=>s/ns[k]);
  const sigma2=N*(N+1)/12-tieSum(vals)/(12*(N-1));
  if(!(sigma2>0))throw bad('Toutes les valeurs sont identiques : test non défini.');
  const pairs=[],raw=[],zs=[];
  for(let i=0;i<groups.length;i++)for(let j=i+1;j<groups.length;j++){
    const z=(meanR[i]-meanR[j])/Math.sqrt(sigma2*(1/ns[i]+1/ns[j]));
    pairs.push([groups[i],groups[j]]);zs.push(z);raw.push(normalP(z));
  }
  const adj=holmAdjust(raw),bonf=raw.map(p=>Math.min(1,p*raw.length));
  const rowsH=pairs.map((q,i)=>`<tr><td>${esc(q[0])} vs ${esc(q[1])}</td><td>${fmt(zs[i])}</td><td>${pFmt(raw[i])}</td><td><b>${pFmt(adj[i])}</b></td></tr>`).join('');
  return {html:header('🔎 Dunn post-hoc',`k = ${groups.length} · N = ${N}`)+`<div style="overflow:auto"><table><tr><th>Comparaison</th><th>z</th><th>p brute</th><th>p Holm</th></tr>${rowsH}</table></div><p style="color:var(--muted)">z de Dunn avec correction des ex æquo ; p bilatérales ajustées par la méthode de Holm.</p>`,stats:{comparisons:pairs.map((q,i)=>({groups:q,z:zs[i],mean_rank_diff:meanR[groups.indexOf(q[0])]-meanR[groups.indexOf(q[1])],p:raw[i],p_adjusted:adj[i],p_bonferroni:bonf[i]})),mean_ranks:Object.fromEntries(groups.map((g,k)=>[g,meanR[k]])),method:'Dunn + Holm',adjustment:'holm'}};
}

/* ---------- ROC / DeLong (O(n log n), rangs) ---------- */
function rocDeLong(scores,labels){
  const idxPos=[],idxNeg=[];labels.forEach((l,i)=>(l===1?idxPos:idxNeg).push(i));
  const m=idxPos.length,n=idxNeg.length;
  const rAll=ranks(scores),rPos=ranks(idxPos.map(i=>scores[i])),rNeg=ranks(idxNeg.map(i=>scores[i]));
  // composantes structurelles : V10_i = (rang global − rang parmi les positifs)/n ; V01_j = 1 − (rang global − rang parmi les négatifs)/m
  const v10=idxPos.map((i,k)=>(rAll[i]-rPos[k])/n),v01=idxNeg.map((i,k)=>1-(rAll[i]-rNeg[k])/m);
  const auc=mean(v10),s10=variance(v10),s01=variance(v01);
  const se=Math.sqrt(Math.max(0,s10/m+s01/n));
  let z=NaN,p=NaN;
  if(se>0){z=(auc-.5)/se;p=normalP(z);}else if(Math.abs(auc-.5)<1e-15){z=0;p=1;}
  const ci=[Math.max(0,auc-Z975*se),Math.min(1,auc+Z975*se)];
  return {auc,se,z,p,ci95:ci};
}
function rocDeLongMethod(b){
  const DATA=b.data||[],y=b.y,x=b.x,raw=[];
  DATA.forEach(r=>{const s=num(r[x]),yy=cleanStr(r[y]);if(s!==null&&yy)raw.push({s,y:yy});});
  const bl=binaryLevels(raw.map(o=>o.y),b.positive);
  const scores=raw.map(o=>o.s),labels=raw.map(o=>o.y===bl.positive?1:0);
  const P=labels.filter(v=>v===1).length,N=labels.length-P;if(P<2||N<2)throw bad('Au moins 2 positifs et 2 négatifs.');
  const d=rocDeLong(scores,labels);
  // seuil de Youden (score >= seuil => positif), balayage O(n log n)
  const ord=scores.map((s,i)=>i).sort((a,c)=>scores[c]-scores[a]);let tp=0,fp=0,best={j:-Infinity,thr:null,sens:0,spec:0};
  for(let i=0;i<ord.length;){const t=scores[ord[i]];let k=i;while(k<ord.length&&scores[ord[k]]===t){labels[ord[k]]?tp++:fp++;k++;}const se=tp/P,sp=1-fp/N,j=se+sp-1;if(j>best.j)best={j,thr:t,sens:se,spec:sp};i=k;}
  return {html:header('🎯 ROC — DeLong',`n = ${scores.length} · positifs = ${P} · négatifs = ${N} · classe positive = <b>${esc(bl.positive)}</b> (score élevé ⇒ positif)`)+`<p>AUC = <b>${fmt(d.auc)}</b> · SE = ${fmt(d.se)} · IC95% = [${fmt(d.ci95[0])}; ${fmt(d.ci95[1])}] · z = ${fmt(d.z)} · p(AUC=0,5) = <b>${pFmt(d.p)}</b>.</p><p>Seuil de Youden = <b>${fmt(best.thr)}</b> · sensibilité = <b>${fmt(100*best.sens)} %</b> · spécificité = <b>${fmt(100*best.spec)} %</b>.</p>`,stats:{auc:d.auc,se:d.se,z:d.z,ci95:d.ci95,p:d.p,positives:P,negatives:N,positive:bl.positive,reference_outcome:bl.reference,youden:{threshold:best.thr,sensitivity:best.sens,specificity:best.spec,J:best.j},method:'DeLong'}};
}

/* ---------- Cox PH (Breslow), O(n log n + iter·n·p²) ---------- */
function coxEval(ctx,beta,wantDeriv){
  const {n,p,T,E,X,ord}=ctx;
  let S0=0,ll=0;const S1=new Float64Array(p),S2=new Float64Array(p*p),score=new Float64Array(p),info=new Float64Array(p*p),sumX=new Float64Array(p);
  for(let i=0;i<n;){
    const t=T[ord[i]];let j=i,d=0,sumEta=0;sumX.fill(0);
    while(j<n&&T[ord[j]]===t){
      const k=ord[j],o=k*p;let eta=0;for(let a=0;a<p;a++)eta+=X[o+a]*beta[a];
      eta=Math.max(-30,Math.min(30,eta));const w=Math.exp(eta);S0+=w;
      for(let a=0;a<p;a++){const xa=X[o+a];S1[a]+=w*xa;if(wantDeriv){for(let c=a;c<p;c++)S2[a*p+c]+=w*xa*X[o+c];}}
      if(E[k]){d++;sumEta+=eta;for(let a=0;a<p;a++)sumX[a]+=X[o+a];}
      j++;
    }
    if(d){
      ll+=sumEta-d*Math.log(S0);
      if(wantDeriv){for(let a=0;a<p;a++){score[a]+=sumX[a]-d*S1[a]/S0;for(let c=a;c<p;c++)info[a*p+c]+=d*(S2[a*p+c]/S0-S1[a]*S1[c]/(S0*S0));}}
    }
    i=j;
  }
  if(!wantDeriv)return {ll};
  const I=Array.from({length:p},(_,a)=>Array.from({length:p},(_,c)=>a<=c?info[a*p+c]:info[c*p+a]));
  return {ll,score:Array.from(score),info:I};
}
function coxPH(b){
  const DATA=b.data||[],time=b.time,event=b.event,xNames=Array.isArray(b.x)?b.x:[];
  if(!xNames.length)throw bad('Sélectionnez au moins une covariable.');
  if(xNames.length>MAX_PREDICTORS)throw bad('Trop de covariables.');
  const rows=DATA.map(r=>({t:num(r[time]),e:num(r[event]),x:xNames.map(n=>num(r[n]))})).filter(o=>o.t!==null&&(o.e===0||o.e===1)&&o.x.every(v=>v!==null));
  const p=xNames.length,n=rows.length,events=rows.filter(o=>o.e===1).length;
  if(n<Math.max(20,5*p)||events<5)throw bad('Échantillon ou nombre d’événements insuffisant pour Cox.');
  const T=new Float64Array(n),E=new Uint8Array(n),X=new Float64Array(n*p),mu=Array(p).fill(0);
  rows.forEach(o=>o.x.forEach((v,a)=>mu[a]+=v/n));
  rows.forEach((o,i)=>{T[i]=o.t;E[i]=o.e;for(let a=0;a<p;a++)X[i*p+a]=o.x[a]-mu[a];});   // centrage : la vraisemblance partielle est invariante
  const ord=Array.from({length:n},(_,i)=>i).sort((a,c)=>T[c]-T[a]),ctx={n,p,T,E,X,ord};
  let beta=Array(p).fill(0),cur=coxEval(ctx,beta,true);const ll0=cur.ll;let conv=false,iters=0;
  for(let it=0;it<50;it++){
    iters=it+1;
    const step=solveSym(cur.info,cur.score);if(!step)throw bad('Matrice Cox singulière : covariables redondantes ou constantes.');
    let t=1,nb,nxt,h=0;
    for(;h<40;h++){nb=beta.map((v,a)=>v+t*step[a]);nxt=coxEval(ctx,nb,false);if(nxt.ll>=cur.ll-1e-10)break;t/=2;}   // demi-pas
    if(h===40)break;
    const full=coxEval(ctx,nb,true);let mx=0;for(let a=0;a<p;a++)mx=Math.max(mx,Math.abs(t*step[a]));
    const dll=full.ll-cur.ll;beta=nb;cur=full;
    if(mx<1e-9||Math.abs(dll)<1e-11*(Math.abs(cur.ll)+1)){conv=true;break;}
  }
  if(!conv)throw bad('Le modèle de Cox n’a pas convergé.');
  const cov=matInverse(cur.info);if(!cov)throw bad('Information de Cox singulière.');
  const out=xNames.map((nm,j)=>{const se=Math.sqrt(Math.max(0,cov[j][j])),z=se>0?beta[j]/se:NaN;return{name:nm,beta:beta[j],HR:Math.exp(beta[j]),se,z,p:normalP(z),ci95:[Math.exp(beta[j]-Z975*se),Math.exp(beta[j]+Z975*se)]};});
  const lr=Math.max(0,2*(cur.ll-ll0)),pLR=chiP(lr,p);
  return {html:header('⏱️ Régression de Cox',`N = ${n} · événements = ${events}`)+`<div style="overflow:auto"><table><tr><th>Variable</th><th>β</th><th>HR</th><th>IC95%</th><th>p</th></tr>${out.map(o=>`<tr><td>${esc(o.name)}</td><td>${fmt(o.beta)}</td><td>${fmt(o.HR)}</td><td>[${fmt(o.ci95[0])}; ${fmt(o.ci95[1])}]</td><td><b>${pFmt(o.p)}</b></td></tr>`).join('')}</table></div><p>Test du rapport de vraisemblance global : χ²(${p}) = ${fmt(lr)}, p = <b>${pFmt(pLR)}</b>.</p><p style="color:var(--muted)">Méthode de Breslow pour les ex æquo (information multipliée par le nombre d’événements à chaque instant). Vérifier l’hypothèse des risques proportionnels avant publication.</p>`,stats:{n,events,coefficients:out,converged:true,iterations:iters,ties:'Breslow',loglik:cur.ll,loglik_null:ll0,lr_test:{chi2:lr,df:p,p:pLR}}};
}

/* ---------- Variantes exactes ---------- */
function nonparamExact(b,type){
  const DATA=b.data||[];
  if(type==='mw'){
    const {groups,map}=groupedValues(DATA,b.y,b.group);if(groups.length!==2)throw bad('Mann-Whitney exact nécessite 2 groupes.');
    const a=map.get(groups[0]),bb=map.get(groups[1]);
    if(a.length<2||bb.length<2)throw bad('Données insuffisantes.');
    const all=a.concat(bb);if(new Set(all).size!==all.length)throw bad('Ex æquo détectés : utilisez Mann-Whitney asymptotique ou une méthode exacte spécialisée.');
    const rs=ranks(all),R=rs.slice(0,a.length).reduce((s,v)=>s+v,0),U=R-a.length*(a.length+1)/2,p=mwExactP(a.length,bb.length,U);
    if(p===null)throw bad('Distribution exacte disponible jusqu’à 30 sujets par groupe.');
    return {html:header('🧪 Mann-Whitney exact',`${esc(groups[0])}: n=${a.length} · ${esc(groups[1])}: n=${bb.length}`)+`<p>U = <b>${fmt(U)}</b> · p exacte = <b>${pFmt(p)}</b>.</p>`,stats:{U,p_exact:p,n1:a.length,n2:bb.length,effect_rank_biserial:rankSumEffect(U,a.length,bb.length)}};
  }
  const d=[],sg=[];DATA.forEach(r=>{const x=num(r[b.y]),z=num(r[b.y2]);if(x!==null&&z!==null){const df=roundDiff(x-z);if(df!==0){d.push(Math.abs(df));sg.push(Math.sign(df));}}});
  if(d.length<5)throw bad('Au moins 5 paires non nulles.');
  const p=wilcoxonExactP(d,sg);if(p===null)throw bad('Wilcoxon exact disponible seulement sans ex æquo et jusqu’à 30 paires.');
  const rb=d.map((v,i)=>({v,i})).sort((a,c)=>a.v-c.v),ranksBy=Array(d.length);rb.forEach((o,i)=>ranksBy[o.i]=i+1);const Wp=sg.reduce((s,v,i)=>s+(v>0?ranksBy[i]:0),0);
  return {html:header('🧪 Wilcoxon exact',`Paires non nulles = ${d.length}`)+`<p>W+ = <b>${fmt(Wp)}</b> · p exacte = <b>${pFmt(p)}</b>.</p>`,stats:{W_plus:Wp,p_exact:p,n:d.length}};
}
function nonparamPublication(b){
  // Seules les modalités ayant au moins 2 observations quantitatives exploitables sont considérées.
  if(b.test==='auto' || b.auto===true || b.test==='mw'){
    const {groups:all,map}=groupedValues(b.data||[],b.y,b.group);
    const groups=all.filter(g=>map.get(g).length>=2);
    if(groups.length>=3){
      const r=nonparam({...b,test:'kw'});
      r.html=String(r.html||'').replace('🧪 Kruskal-Wallis','🎯 Kruskal-Wallis — sélection automatique');
      r.stats=Object.assign({},r.stats,{auto_selected_test:'kw',usable_groups:groups.length});
      return r;
    }
    if((b.test==='auto'||b.auto===true) && groups.length===2){
      const r=nonparamExact({...b,test:'mw'},'mw');
      r.html=String(r.html||'').replace('🧪 Mann-Whitney exact','🎯 Mann-Whitney — sélection automatique');
      r.stats=Object.assign({},r.stats,{auto_selected_test:'mw',usable_groups:2});
      return r;
    }
    if(b.test==='mw' && groups.length!==2){
      throw bad(groups.length<2?'Données insuffisantes : au moins 2 groupes avec 2 observations quantitatives sont nécessaires.':'Mann-Whitney nécessite exactement 2 groupes exploitables.');
    }
  }
  if(b.test==='wilcox'){try{return nonparamExact(b,'wilcoxon')}catch(e){/* repli asymptotique, étiqueté comme tel */}}
  return nonparam(b);
}

exports._test={mwExactP,wilcoxonExactP,rocDeLong,holmAdjust,bhAdjust,coxPH,sampleSizeV40,logisticV40,ancova,dunnPosthoc,nonparam,survival,pcaV40,reliabilityV40,qrSolve,ols,normalP,normCDF,normInv,tP,fP,chiP,tQuantile,erf};

/* ---------- Handler ---------- */
const METHODS={samplesize:sampleSizeV40,logistic:logisticV40,ancova,reliability:reliabilityV40,pca:pcaV40,roc:rocDeLongMethod,roc_delong:rocDeLongMethod,survival,cox:coxPH,nonparam:nonparamPublication,mw_exact:b=>nonparamExact(b,'mw'),wilcoxon_exact:b=>nonparamExact(b,'wilcoxon'),dunn:dunnPosthoc,multiple:multipleTesting};
const NO_DATA=['multiple','samplesize'];
const NAME_FIELDS=['y','y2','group','cov','time','event','test','methodName','mode','positive'];
function validateRequest(b){
  if(typeof b.method!=='string'||!Object.prototype.hasOwnProperty.call(METHODS,b.method))throw bad('Méthode statistique non prise en charge.');
  for(const f of NAME_FIELDS)if(b[f]!==undefined&&b[f]!==null&&!['string','number','boolean'].includes(typeof b[f]))throw bad(`Paramètre « ${f} » invalide.`);
  for(const f of ['x','items'])if(b[f]!==undefined&&b[f]!==null){if(!Array.isArray(b[f])||b[f].length>MAX_PREDICTORS||b[f].some(v=>typeof v!=='string'||v.length>200))throw bad(`Paramètre « ${f} » invalide.`);}
  if(NO_DATA.includes(b.method)){if(b.data===undefined||b.data===null)b.data=[];}
  if(!Array.isArray(b.data))throw bad('Jeu de données absent.');
  if(b.data.length>MAX_ROWS)throw bad(`Jeu de données trop volumineux (maximum ${MAX_ROWS.toLocaleString('fr-FR')} lignes).`);
  let cells=0;
  for(const r of b.data){if(r===null||typeof r!=='object'||Array.isArray(r))throw bad('Format de ligne invalide.');cells+=Object.keys(r).length;if(cells>MAX_CELLS)throw bad('Jeu de données trop volumineux (lignes × colonnes).');}
}
exports.handler = async event => {
  let origin='';try{origin=sec.assertOrigin(event)}catch(x){return {statusCode:x.status||403,headers:sec.securityHeaders(sec.originOf(event)),body:JSON.stringify({error:'Origine non autorisée'})}}
  if(event.httpMethod==='OPTIONS')return sec.preflight(event);
  const H=responseHeaders(origin);
  if(event.httpMethod!=='POST')return {statusCode:405,headers:H,body:JSON.stringify({error:'Méthode non autorisée'})};
  if(!sec.rateLimit(sec.clientIp(event),{limit:60,windowMs:60000}))return {statusCode:429,headers:H,body:JSON.stringify({error:'Trop de requêtes — réessayez dans une minute.'})};
  let decoded;
  try{await sec.verifyAppCheck(event);decoded=await sec.verifyAuth(event);}
  catch(e){const pe=sec.publicError(e,'Authentification invalide');return {statusCode:pe.status===500?401:pe.status,headers:H,body:JSON.stringify({error:pe.message})};}
  const uid=sec.safeId(decoded&&decoded.uid)||'anon';
  if(!(await sec.rateLimitDurable('adv_'+uid,{limit:20,windowMs:60000})))return {statusCode:429,headers:H,body:JSON.stringify({error:'Trop de calculs — réessayez dans une minute.'})};
  try{
    const b=sec.body(event,MAX_BODY_BYTES);
    validateRequest(b);
    const r=METHODS[b.method](b);
    const stats=Object.assign({method:b.method,engine:'server-publication-v40',engine_revision:2,n_initial:Array.isArray(b.data)&&!NO_DATA.includes(b.method)?b.data.length:null},r.stats||{});
    return {statusCode:200,headers:H,body:JSON.stringify({ok:true,engine:'server-publication-v40',html:r.html,stats})};
  }catch(e){
    console.error('advancedStats:',e);
    const pe=sec.publicError(e,'Erreur statistique serveur.');
    return {statusCode:pe.status,headers:H,body:JSON.stringify({ok:false,error:pe.message})};
  }
};
