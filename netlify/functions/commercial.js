'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — Gestion commerciale (Business / Pharmacie / Centre de santé / École / District)
//
// Espaces (paramètre `instance`) :
//   '1' (défaut) = Pharmacie — chemin HISTORIQUE commercial/{uid}/… (données existantes intactes)
//   '0' = Gestion commerciale générique (Business) — commercial/{uid}/spaces/inst0  (base DISTINCTE)
//   '2','3','4' = Centre de santé / École / Hôpital de district — commercial/{uid}/spaces/inst{n}
// Accès : mêmes conditions que le front (cf. _qspaces.js) sinon 403 { code:'space_required' }.
// ══════════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');
if (!admin.apps.length) {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error('FIREBASE_SERVICE_ACCOUNT manquant');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
}
const db = admin.firestore();
const sec = require('./_security');
const { requireSpace, SPACE_OF_INSTANCE } = require('./_qspaces');
const ALLOWED = new Set(['profile','clients','products','sales','expenses','tasks','invoices','dashboard','stockAdjust','importBatch']);
const LIMITS = { clients:1000, products:1000, sales:2000, expenses:2000, tasks:1000, invoices:2000 };
// Champ de tri (décroissant) AVANT limit — sinon l'échantillon serait arbitraire.
const ORDER_FIELD = { clients:'createdAt', products:'createdAt', sales:'date', expenses:'date', tasks:'createdAt', invoices:'date' };
const INSTANCES = ['0','1','2','3','4'];
const IMPORT_MAX_ROWS = 500;     // lignes par requête
const COMMIT_MAX = 400;          // opérations par commit Firestore (plafond dur : 500)
const DASH_CAP = 10000;          // lignes maximum lues par agrégat du tableau de bord
function headers(origin){return sec.securityHeaders(origin);}
function out(status,body,origin){return {statusCode:status,headers:headers(origin),body:JSON.stringify(body)}}
function fail(e,origin){
  const pe=sec.publicError(e);
  const body={error:pe.message};
  if(pe.status<500&&e){if(typeof e.code==='string')body.code=e.code;if(e.space)body.space=e.space}
  return out(pe.status,body,origin);
}
function herr(status,message,code){const e=new Error(message);e.status=status;if(code)e.code=code;return e}
function cleanString(v,max=300){return typeof v==='string'?v.trim().slice(0,max):''}
function num(v, fallback=0){const n=Number(v);return Number.isFinite(n)?n:fallback}
function dateIso(v){const d=v?new Date(v):new Date(); return isNaN(d)?new Date().toISOString():d.toISOString()}
function normInstance(v){
  if(v===undefined||v===null||v==='')return '1';
  const s=String(v);
  if(!INSTANCES.includes(s))throw herr(400,'Instance invalide');
  return s;
}
// '1' = chemin historique ; '0','2','3','4' = commercial/{uid}/spaces/inst{n}
function ownerBase(uid,instance){const inst=INSTANCES.includes(String(instance))?String(instance):'1';return inst==='1'?db.collection('commercial').doc(uid):db.collection('commercial').doc(uid).collection('spaces').doc('inst'+inst)}
function ownerRef(uid,col,id,instance){return ownerBase(uid,instance).collection(col).doc(id)}
function docData(s){return {id:s.id,...s.data()}}
function cap(v){return Math.max(0,Math.min(10000000,num(v)))}
function normKey(s){return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'')}
function mapLabel(v,dict){if(!v)return'Non renseigné';const k=normKey(v);return dict[k]||String(v).trim().slice(0,60)}

async function list(uid,col,limit=200,instance){
  const n=Math.max(1,Math.min(Math.floor(Number(limit))||200,LIMITS[col]||200));
  const snap=await ownerBase(uid,instance).collection(col).orderBy(ORDER_FIELD[col]||'createdAt','desc').limit(n).get();
  return snap.docs.map(docData);
}
/** Lecture paginée (tri décroissant, curseur = dernier document) bornée par `capRows`. */
async function fetchPaged(baseQuery,orderField,capRows,fields){
  const rows=[]; let last=null, more=false;
  while(rows.length<capRows){
    const size=Math.min(1000,capRows-rows.length);
    let q=baseQuery.orderBy(orderField,'desc'); if(last)q=q.startAfter(last);
    if(fields)q=q.select(...fields);
    const snap=await q.limit(size).get();
    snap.docs.forEach(d=>rows.push(docData(d)));
    if(snap.size<size){more=false;break}
    last=snap.docs[snap.docs.length-1]; more=true;
  }
  return {rows,truncated:more&&rows.length>=capRows};
}

// ── Schémas (liste blanche de champs par collection ; createdAt/ownerUid toujours côté serveur) ──
const S=(max)=>v=>cleanString(v,max);
const INTCAP=v=>Math.floor(cap(v));
const DATE_NOW=v=>dateIso(v);
const DATE_OPT=v=>v?dateIso(v):'';
const ENUM=(vals,def)=>v=>{const x=String(v==null?'':v).toLowerCase();return vals.includes(x)?x:def};
const SCHEMA={
  clients:{required:['name'],fields:{name:S(160),phone:S(50),email:S(180),address:S(220),city:S(100),notes:S(1000),sexe:S(10),trancheAge:S(20),anneeScolaire:S(20),classe:S(100),etablissement:S(160)}},
  products:{required:['name'],fields:{name:S(160),sku:S(80),category:S(100),price:cap,purchasePrice:cap,stock:INTCAP,minStock:INTCAP,expiryDate:DATE_OPT,supplier:S(160),forme:S(60),dosage:S(60),numeroLot:S(80),niveau:S(100),etablissement:S(160)}},
  expenses:{required:['label'],fields:{label:S(180),amount:cap,category:S(80),date:DATE_NOW,supplier:S(160),paymentMethod:S(60),status:S(60)}},
  tasks:{required:['title'],fields:{title:S(180),status:ENUM(['todo','done'],'todo'),dueDate:DATE_NOW,clientId:S(100)}},
  invoices:{required:[],fields:{number:S(80),clientId:S(100),amount:cap,amountHT:cap,vat:cap,amountTTC:cap,status:ENUM(['draft','sent','paid','cancelled'],'draft'),date:DATE_NOW,dueDate:DATE_OPT}}
};
const REQ_MSG={name:'Nom requis',label:'Libellé requis',title:'Tâche requise'};
const REQ_MSG_COL={clients:'Nom client requis',products:'Nom produit requis'};
// Les ventes forment un JOURNAL : seules ces annotations sont modifiables après coup.
const SALE_ANNOTATIONS={status:S(60),note:S(500)};
// Pharmacie / modules : champs de vente acceptés à la création
const SALE_FIELDS={clientId:S(100),paymentMethod:S(60),typeActivite:S(80),typeFrais:S(80),anneeScolaire:S(20),status:S(60)};

async function save(uid,col,payload,id,instance){
  payload=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:{};
  if(col==='sales'){
    if(!id)throw herr(400,'Les ventes se créent avec produit et quantité.');
    // Journal financier append-only : annotation (statut / note) uniquement.
    const keys=Object.keys(payload).filter(k=>k!=='id');
    if(!keys.length||keys.some(k=>!(k in SALE_ANNOTATIONS)))throw herr(409,'Les ventes sont conservées comme journal financier : seules les annotations (statut, note) sont modifiables. Utilisez une correction/annulation.','sale_immutable');
    const ref=ownerRef(uid,'sales',id,instance);const old=await ref.get();if(!old.exists)throw herr(404,'Élément introuvable');
    const patch={ownerUid:uid,updatedAt:admin.firestore.FieldValue.serverTimestamp()};
    keys.forEach(k=>{patch[k]=SALE_ANNOTATIONS[k](payload[k])});
    await ref.set(patch,{merge:true});return docData(await ref.get());
  }
  const sch=SCHEMA[col];
  if(!sch)throw herr(400,'Collection interdite');
  const data={ownerUid:uid,updatedAt:admin.firestore.FieldValue.serverTimestamp()};
  for(const [k,fn] of Object.entries(sch.fields)){
    if(id&&!Object.prototype.hasOwnProperty.call(payload,k))continue; // mise à jour partielle : champs absents conservés
    data[k]=fn(payload[k]);
  }
  for(const k of sch.required){
    if((!id||Object.prototype.hasOwnProperty.call(payload,k))&&!data[k])throw herr(400,REQ_MSG_COL[col]||REQ_MSG[k]||'Champ requis');
  }
  if(id){const ref=ownerRef(uid,col,id,instance);const old=await ref.get();if(!old.exists)throw herr(404,'Élément introuvable');await ref.set(data,{merge:true});return docData(await ref.get())}
  data.createdAt=admin.firestore.FieldValue.serverTimestamp();const ref=await ownerBase(uid,instance).collection(col).add(data);return docData(await ref.get());
}

// Création d'une vente : stock décrémenté dans la MÊME transaction (journal append-only).
async function createSale(uid,payload,instance){
  payload=payload&&typeof payload==='object'?payload:{};
  const productId=sec.safeId(payload.productId,120), qty=Math.floor(cap(payload.quantity));
  if(!productId||qty<1)throw herr(400,'Produit et quantité requis');
  const pRef=ownerRef(uid,'products',productId,instance);
  const sRef=ownerRef(uid,'sales',db.collection('_').doc().id,instance);
  const result=await db.runTransaction(async tx=>{
    const ps=await tx.get(pRef);
    if(!ps.exists)throw herr(404,'Produit introuvable','product_not_found');
    const p=ps.data();
    if(num(p.stock)<qty)throw herr(400,`Stock insuffisant (${num(p.stock)} disponible)`,'stock_insufficient');
    const requestedUnitPrice=num(payload.unitPrice,0);
    const unitPrice=requestedUnitPrice>0?requestedUnitPrice:num(p.price);
    const discount=cap(payload.discount);
    const sale={ownerUid:uid,productId,quantity:qty,unitPrice,discount,total:Math.max(0,qty*unitPrice-discount),date:dateIso(payload.date),createdAt:admin.firestore.FieldValue.serverTimestamp(),updatedAt:admin.firestore.FieldValue.serverTimestamp()};
    for(const [k,fn] of Object.entries(SALE_FIELDS)){const v=fn(payload[k]);if(v!==''||k!=='status')sale[k]=v}
    tx.set(sRef,sale);
    tx.update(pRef,{stock:Math.floor(num(p.stock)-qty),updatedAt:admin.firestore.FieldValue.serverTimestamp()});
    return {remaining:Math.floor(num(p.stock)-qty)};
  });
  return {item:docData(await sRef.get()),stockRemaining:result.remaining};
}

const sid=v=>{const x=cleanString(v,120);return /^[A-Za-z0-9_-]{1,120}$/.test(x)?x:null};
/**
 * Import par lots : CRÉATION SEULE (un identifiant existant est refusé, jamais écrasé).
 * Ventes importées : journal historique — le stock n'est PAS modifié (le stock s'importe
 * avec la feuille Produits ; rejouer des ventes passées sur le stock actuel le fausserait).
 * Plusieurs commits de ≤ COMMIT_MAX opérations ; renvoie le compte réellement importé.
 */
async function importBatch(uid,col,rows,instance){
  const allowed=['clients','products','sales','expenses','invoices','tasks'];
  if(!allowed.includes(col)||!Array.isArray(rows)||rows.length>IMPORT_MAX_ROWS) throw herr(400,'Import invalide : maximum '+IMPORT_MAX_ROWS+' lignes par envoi.');
  const isBlankRow=raw=>raw&&typeof raw==='object'&&Object.values(raw).every(v=>v===null||v===undefined||String(v).trim()==='');
  const normalized=[]; const errors=[];
  rows.forEach((raw,index)=>{
    if(isBlankRow(raw)) return; // Les lignes vides du modèle sont normales et ne doivent jamais bloquer l'import.
    try{
      const p={}; const src=raw&&typeof raw==='object'?raw:{};
      const safeId=sid;
      if(col==='clients'){
        p.name=cleanString(src.name,160); p.phone=cleanString(src.phone,50); p.email=cleanString(src.email,180); p.address=cleanString(src.address,220); p.city=cleanString(src.city,100); p.notes=cleanString(src.notes,1000); p.sexe=cleanString(src.sexe,10); p.trancheAge=cleanString(src.trancheAge,20); p.anneeScolaire=cleanString(src.anneeScolaire,20); p.classe=cleanString(src.classe,100); p.etablissement=cleanString(src.etablissement,160);
        if(!p.name) throw Error('Nom client requis'); p.id=safeId(src.id);
      } else if(col==='products'){
        p.name=cleanString(src.name,160); p.sku=cleanString(src.sku,80); p.category=cleanString(src.category,100); p.price=cap(src.price); p.purchasePrice=cap(src.purchasePrice); p.stock=Math.floor(cap(src.stock)); p.minStock=Math.floor(cap(src.minStock)); p.expiryDate=src.expiryDate?dateIso(src.expiryDate):''; p.supplier=cleanString(src.supplier,160); p.forme=cleanString(src.forme,60); p.dosage=cleanString(src.dosage,60); p.numeroLot=cleanString(src.numeroLot,80); p.niveau=cleanString(src.niveau,100); p.etablissement=cleanString(src.etablissement,160);
        if(!p.name) throw Error('Nom produit requis'); p.id=safeId(src.id);
      } else if(col==='sales'){
        p.productId=cleanString(src.productId,120); p.clientId=cleanString(src.clientId,100); p.quantity=Math.floor(cap(src.quantity)); p.unitPrice=cap(src.unitPrice); p.discount=cap(src.discount); p.paymentMethod=cleanString(src.paymentMethod,60); p.typeActivite=cleanString(src.typeActivite,80); p.typeFrais=cleanString(src.typeFrais,80); p.anneeScolaire=cleanString(src.anneeScolaire,20); p.status=cleanString(src.status,60); p.date=dateIso(src.date);
        if(!p.productId||p.quantity<1) throw Error('Produit ID et Quantité requis'); p.total=Math.max(0,p.quantity*p.unitPrice-p.discount); p.id=safeId(src.id);
      } else if(col==='expenses'){
        p.label=cleanString(src.label,180); p.category=cleanString(src.category,80); p.amount=cap(src.amount); p.paymentMethod=cleanString(src.paymentMethod,60); p.supplier=cleanString(src.supplier,160); p.status=cleanString(src.status,60); p.date=dateIso(src.date);
        if(!p.label) throw Error('Libellé requis'); p.id=safeId(src.id);
      } else if(col==='tasks'){
        p.title=cleanString(src.title,180); p.clientId=cleanString(src.clientId,100); p.dueDate=src.dueDate?dateIso(src.dueDate):dateIso(''); p.status=['todo','done'].includes(String(src.status).toLowerCase())?String(src.status).toLowerCase():'todo';
        if(!p.title) throw Error('Titre de tâche requis'); p.id=safeId(src.id);
      } else if(col==='invoices'){
        p.number=cleanString(src.number,80); p.clientId=cleanString(src.clientId,100); p.amount=cap(src.amount||src.amountTTC||src.amountHT); p.amountHT=cap(src.amountHT); p.vat=cap(src.vat); p.amountTTC=cap(src.amountTTC); p.date=dateIso(src.date); p.dueDate=src.dueDate?dateIso(src.dueDate):''; p.status=['draft','sent','paid','cancelled'].includes(String(src.status).toLowerCase())?String(src.status).toLowerCase():'draft';
        if(!p.number) throw Error('Numéro de facture requis'); p.id=safeId(src.id);
      }
      normalized.push({p,index});
    }catch(e){ errors.push({row:index+1,error:e.message||'Ligne invalide'}); }
  });
  if(!normalized.length) return {imported:0,skipped:errors.length,errors:errors.slice(0,20),stockEffect:false};
  // Identifiants : doublons dans le fichier et documents déjà existants refusés (création seule).
  const plan=[]; const seen=new Set();
  for(const {p,index} of normalized){
    const id=p.id||db.collection('_').doc().id; delete p.id;
    if(seen.has(id)){errors.push({row:index+1,error:'Identifiant en double dans le fichier'});continue}
    seen.add(id); plan.push({id,p,index,explicit:id!==undefined&&!!(arguments.length&&true)});
  }
  const explicitRows=normalized.filter(n=>n.p.id===undefined);
  void explicitRows;
  const refs=plan.map(x=>ownerRef(uid,col,x.id,instance));
  const existing=new Set();
  for(let i=0;i<refs.length;i+=300){
    const snaps=await db.getAll(...refs.slice(i,i+300));
    snaps.forEach(s=>{if(s.exists)existing.add(s.id)});
  }
  const toWrite=[];
  plan.forEach((x,i)=>{ if(existing.has(x.id)) errors.push({row:x.index+1,error:'Identifiant déjà existant : ligne ignorée (import en création seule)'}); else toWrite.push({x,ref:refs[i]}); });
  let imported=0;
  for(let i=0;i<toWrite.length;i+=COMMIT_MAX){
    const batch=db.batch();
    toWrite.slice(i,i+COMMIT_MAX).forEach(({x,ref})=>{ batch.create(ref,{...x.p,ownerUid:uid,createdAt:admin.firestore.FieldValue.serverTimestamp(),updatedAt:admin.firestore.FieldValue.serverTimestamp()}); });
    await batch.commit();
    imported+=Math.min(COMMIT_MAX,toWrite.length-i);
  }
  errors.sort((a,b)=>a.row-b.row);
  return {imported,skipped:errors.length,errors:errors.slice(0,20),stockEffect:false};
}
async function remove(uid,col,id,instance){if(!LIMITS[col]||!id)throw herr(400,'Suppression invalide');const ref=ownerRef(uid,col,id,instance);const s=await ref.get();if(!s.exists)throw herr(404,'Élément introuvable');await ref.delete();return {id}}

/** Tableau de bord : agrégats calculés sur des requêtes par plage de dates (6 derniers mois), pas sur un échantillon arbitraire. */
async function loadDashboardData(uid,instance){
  const base=ownerBase(uid,instance);
  const nowD=new Date();
  const windowStart=new Date(nowD.getFullYear(),nowD.getMonth()-5,1).toISOString();
  const [clients,products,sales,expenses,tasks,invoices,recent]=await Promise.all([
    fetchPaged(base.collection('clients'),'createdAt',LIMITS.clients,['name','classe','sexe','trancheAge','etablissement','createdAt']),
    fetchPaged(base.collection('products'),'createdAt',LIMITS.products,['name','sku','price','stock','minStock','expiryDate','supplier','etablissement','createdAt']),
    fetchPaged(base.collection('sales').where('date','>=',windowStart),'date',DASH_CAP,['date','productId','clientId','quantity','total','paymentMethod','typeActivite','typeFrais','anneeScolaire']),
    fetchPaged(base.collection('expenses').where('date','>=',windowStart),'date',DASH_CAP,['date','amount','category','supplier','paymentMethod']),
    fetchPaged(base.collection('tasks'),'createdAt',LIMITS.tasks),
    fetchPaged(base.collection('invoices'),'date',LIMITS.invoices,['date','status','amount','clientId']),
    base.collection('sales').orderBy('date','desc').limit(10).get()
  ]);
  return {clients:clients.rows,products:products.rows,sales:sales.rows,expenses:expenses.rows,tasks:tasks.rows,invoices:invoices.rows,recentSales:recent.docs.map(docData),
    truncated:!!(clients.truncated||products.truncated||sales.truncated||expenses.truncated||tasks.truncated||invoices.truncated)};
}
function buildDashboard(instance,clients,products,sales,expenses,tasks,invoices,recentSales,truncated){
      const now=Date.now(), month=new Date();month.setDate(1);month.setHours(0,0,0,0);
      const salesMonth=sales.filter(x=>new Date(x.date||0)>=month.getTime());
      const expensesMonth=expenses.filter(x=>new Date(x.date||0)>=month.getTime());
      const ca=salesMonth.reduce((s,x)=>s+num(x.total),0), dep=expensesMonth.reduce((s,x)=>s+num(x.amount),0);
      const stockValue=products.reduce((s,x)=>s+num(x.stock)*num(x.price),0), lowStock=products.filter(x=>num(x.stock)<=num(x.minStock)).length;
      const months=[]; const nowD=new Date();
      for(let i=5;i>=0;i--){const d=new Date(nowD.getFullYear(),nowD.getMonth()-i,1);months.push({key:`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`,label:d.toLocaleDateString('fr-FR',{month:'short',year:'2-digit'}),sales:0,expenses:0});}
      const monthMap=new Map(months.map(m=>[m.key,m]));
      sales.forEach(x=>{const d=new Date(x.date||0);const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;if(monthMap.has(k))monthMap.get(k).sales+=num(x.total)});
      expenses.forEach(x=>{const d=new Date(x.date||0);const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;if(monthMap.has(k))monthMap.get(k).expenses+=num(x.amount)});
      const by=(arr,key,val)=>arr.reduce((m,x)=>{const k=String(x[key]||'Non classé').slice(0,60);m[k]=(m[k]||0)+num(x[val]);return m},{});
      const salesByProduct=by(sales,'productId','total');
      const expensesByCategory=by(expenses,'category','amount');
      const invoiceStatus=by(invoices,'status','amount');
      const stockByProduct=products.reduce((m,x)=>{m[String(x.name||x.sku||x.id||'Produit').slice(0,60)]=num(x.stock);return m},{});
      const PAY_DICT={especes:'Espèces',cash:'Espèces',mobile_money:'Mobile Money',momo:'Mobile Money',orange_money:'Mobile Money',om:'Mobile Money',mtn_momo:'Mobile Money',mtn:'Mobile Money',virement:'Virement',cheque:'Chèque'};
      const paymentLabel=v=>mapLabel(v,PAY_DICT);
      const SEXE_DICT={m:'Masculin',masculin:'Masculin',homme:'Masculin',garcon:'Masculin',f:'Féminin',feminin:'Féminin',femme:'Féminin',fille:'Féminin'};
      const sexeLabel=v=>mapLabel(v,SEXE_DICT);
      const AGE_DICT={'0_5':'0-5 ans','0_5_ans':'0-5 ans','0_5ans':'0-5 ans','6_14':'6-14 ans','6_14_ans':'6-14 ans','6_14ans':'6-14 ans','15_24':'15-24 ans','15_24_ans':'15-24 ans','15_24ans':'15-24 ans','25_59':'25-59 ans','25_59_ans':'25-59 ans','25_59ans':'25-59 ans','60':'60 ans et plus','60_plus':'60 ans et plus','60_ans_et_plus':'60 ans et plus','60ansetplus':'60 ans et plus'};
      const ageLabel=v=>mapLabel(v,AGE_DICT);
      const bySexe=arr=>arr.reduce((m,x)=>{if(!x.sexe)return m;const k=sexeLabel(x.sexe);m[k]=(m[k]||0)+1;return m},{});
      const byAge=arr=>arr.reduce((m,x)=>{if(!x.trancheAge)return m;const k=ageLabel(x.trancheAge);m[k]=(m[k]||0)+1;return m},{});
      const byPayment=(arr,val)=>arr.reduce((m,x)=>{const k=paymentLabel(x.paymentMethod);m[k]=(m[k]||0)+num(x[val]);return m},{});
      const salesByPaymentMethod=byPayment(sales,'total');
      const expensesByPaymentMethod=byPayment(expenses,'amount');
      let pharma;
      if(instance==='1'){
        const nameOf=id=>{const p=products.find(x=>x.id===id);return p?String(p.name||p.sku||id).slice(0,60):String(id||'—').slice(0,60)};
        const qtyByProduct=sales.reduce((m,x)=>{const k=x.productId||'—';m[k]=(m[k]||0)+num(x.quantity);return m},{});
        const topProducts=Object.entries(qtyByProduct).map(([id,qty])=>({name:nameOf(id),qty,revenue:sales.filter(x=>x.productId===id).reduce((s,x)=>s+num(x.total),0)})).sort((a,b)=>b.qty-a.qty).slice(0,10);
        const stockStatus={normal:0,faible:0,rupture:0};
        products.forEach(x=>{const st=num(x.stock);if(st<=0)stockStatus.rupture++;else if(st<=num(x.minStock))stockStatus.faible++;else stockStatus.normal++;});
        const peremptions={expire:0,j30:0,j60:0,j90:0,plus90:0,sansDate:0};
        products.forEach(x=>{if(!x.expiryDate){peremptions.sansDate++;return}const days=Math.floor((new Date(x.expiryDate).getTime()-now)/86400000);if(days<0)peremptions.expire++;else if(days<=30)peremptions.j30++;else if(days<=60)peremptions.j60++;else if(days<=90)peremptions.j90++;else peremptions.plus90++;});
        const supplierAmount=expenses.reduce((m,x)=>{const k=String(x.supplier||x.category||'Non renseigné').slice(0,60);m[k]=(m[k]||0)+num(x.amount);return m},{});
        const topSuppliers=Object.entries(supplierAmount).map(([name,amount])=>({name,amount})).sort((a,b)=>b.amount-a.amount).slice(0,10);
        const rotation=products.map(x=>{const sold=num(qtyByProduct[x.id]||0);const stock=Math.max(1,num(x.stock));return {name:String(x.name||x.sku||x.id).slice(0,60),ratio:+(sold/stock).toFixed(2)}}).sort((a,b)=>b.ratio-a.ratio).slice(0,10);
        pharma={topProducts,stockStatus,peremptions,topSuppliers,rotation,sortiesByPeriod:months};
      }
      let sante;
      if(instance==='2'){
        const nameOfProduct=id=>{const p=products.find(x=>x.id===id);return p?String(p.name||p.sku||id).slice(0,60):String(id||'—').slice(0,60)};
        const nameOfClient=id=>{const c=clients.find(x=>x.id===id);return c?String(c.name||id).slice(0,60):String(id||'—').slice(0,60)};
        const qtyByMotif=sales.reduce((m,x)=>{const k=x.productId||'—';m[k]=(m[k]||0)+num(x.quantity||1);return m},{});
        const topPathologies=Object.entries(qtyByMotif).map(([id,qty])=>({name:nameOfProduct(id),qty,revenue:sales.filter(x=>x.productId===id).reduce((s,x)=>s+num(x.total),0)})).sort((a,b)=>b.qty-a.qty).slice(0,10);
        const countByPatient=sales.reduce((m,x)=>{const k=x.clientId||'—';if(!m[k])m[k]={count:0,amount:0};m[k].count++;m[k].amount+=num(x.total);return m},{});
        const topPatients=Object.entries(countByPatient).filter(([id])=>id!=='—').map(([id,v])=>({name:nameOfClient(id),count:v.count,amount:v.amount})).sort((a,b)=>b.count-a.count).slice(0,10);
        const stockStatus={normal:0,faible:0,rupture:0};
        products.forEach(x=>{const st=num(x.stock);if(st<=0)stockStatus.rupture++;else if(st<=num(x.minStock))stockStatus.faible++;else stockStatus.normal++;});
        const supplierAmount=expenses.reduce((m,x)=>{const k=String(x.supplier||x.category||'Non renseigné').slice(0,60);m[k]=(m[k]||0)+num(x.amount);return m},{});
        const topSuppliers=Object.entries(supplierAmount).map(([name,amount])=>({name,amount})).sort((a,b)=>b.amount-a.amount).slice(0,10);
        const overdueMs=30*86400000;
        const facturationRetard=invoices.filter(x=>x.status!=='paid'&&x.status!=='cancelled'&&x.date&&(now-new Date(x.date).getTime())>overdueMs).length;
        const patientsByPeriod=months.map(m=>({...m}));
        const consultationsByPeriod=months.map(m=>({...m}));
        const monthKeyMap=new Map(patientsByPeriod.map(m=>[m.key,{patients:new Set(),consultations:0}]));
        sales.forEach(x=>{const d=new Date(x.date||0);const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;const b=monthKeyMap.get(k);if(!b)return;if(x.clientId)b.patients.add(x.clientId);b.consultations++;});
        patientsByPeriod.forEach(m=>{m.patients=monthKeyMap.get(m.key)?.patients.size||0});
        consultationsByPeriod.forEach(m=>{m.consultations=monthKeyMap.get(m.key)?.consultations||0});
        const ACT_DICT={consultation:'Consultation',vaccination:'Vaccination',sante_maternelle:'Santé maternelle',urgence:'Urgence',suivi_chronique:'Suivi chronique'};
        const activiteLabel=v=>mapLabel(v,ACT_DICT);
        const actMap=sales.reduce((m,x)=>{const k=activiteLabel(x.typeActivite);if(!m[k])m[k]={count:0,montant:0};m[k].count+=num(x.quantity||1);m[k].montant+=num(x.total);return m},{});
        const activiteParType=Object.entries(actMap).map(([type,v])=>({type,...v})).sort((a,b)=>b.count-a.count);
        const patientsParSexe=Object.entries(bySexe(clients)).map(([sexe,count])=>({sexe,count})).sort((a,b)=>b.count-a.count);
        const patientsParTrancheAge=Object.entries(byAge(clients)).map(([trancheAge,count])=>({trancheAge,count})).sort((a,b)=>b.count-a.count);
        sante={topPathologies,topPatients,stockStatus,topSuppliers,facturationRetard,patientsByPeriod,consultationsByPeriod,activiteParType,patientsParSexe,patientsParTrancheAge};
      }
      let ecole;
      if(instance==='3'){
        const classeOf=c=>String(c.classe||'Non renseignée').slice(0,60);
        const effMap=clients.reduce((m,c)=>{const k=classeOf(c);m[k]=(m[k]||0)+1;return m},{});
        const effectifsParClasse=Object.entries(effMap).map(([classe,effectif])=>({classe,effectif})).sort((a,b)=>b.effectif-a.effectif);
        const toDateSafe=v=>{if(!v)return null;if(typeof v.toDate==='function')return v.toDate();const d=new Date(v);return isNaN(d)?null:d};
        const inscriptionsByPeriod=months.map(m=>({...m}));
        const inscMap=new Map(inscriptionsByPeriod.map(m=>[m.key,0]));
        clients.forEach(c=>{const d=toDateSafe(c.createdAt);if(!d)return;const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;if(inscMap.has(k))inscMap.set(k,inscMap.get(k)+1)});
        inscriptionsByPeriod.forEach(m=>{m.inscriptions=inscMap.get(m.key)||0});
        const clientClasse=new Map(clients.map(c=>[c.id,classeOf(c)]));
        const fraisMap=sales.reduce((m,x)=>{const k=clientClasse.get(x.clientId)||'Non renseignée';m[k]=(m[k]||0)+num(x.total);return m},{});
        const fraisEncaissesParClasse=Object.entries(fraisMap).map(([classe,montant])=>({classe,montant})).sort((a,b)=>b.montant-a.montant);
        const impMap=invoices.filter(x=>x.status!=='paid'&&x.status!=='cancelled').reduce((m,x)=>{const k=clientClasse.get(x.clientId)||'Non renseignée';m[k]=(m[k]||0)+num(x.amount);return m},{});
        const impayesParClasse=Object.entries(impMap).map(([classe,montant])=>({classe,montant})).sort((a,b)=>b.montant-a.montant);
        const FRAIS_DICT={inscription:'Inscription',scolarite:'Scolarité',cantine:'Cantine',transport:'Transport',uniforme:'Uniforme'};
        const typeFraisLabel=v=>mapLabel(v,FRAIS_DICT);
        const typeFraisMap=sales.reduce((m,x)=>{const k=typeFraisLabel(x.typeFrais);m[k]=(m[k]||0)+num(x.total);return m},{});
        const fraisEncaissesParType=Object.entries(typeFraisMap).map(([type,montant])=>({type,montant})).sort((a,b)=>b.montant-a.montant);
        const effectifsParSexe=Object.entries(bySexe(clients)).map(([sexe,effectif])=>({sexe,effectif})).sort((a,b)=>b.effectif-a.effectif);
        const anneeMap=sales.reduce((m,x)=>{const k=cleanString(x.anneeScolaire,20)||'Non renseignée';m[k]=(m[k]||0)+num(x.total);return m},{});
        const fraisEncaissesParAnnee=Object.entries(anneeMap).map(([annee,montant])=>({annee,montant})).sort((a,b)=>a.annee.localeCompare(b.annee));
        ecole={effectifsParClasse,inscriptionsByPeriod,fraisEncaissesParClasse,impayesParClasse,fraisEncaissesParType,effectifsParSexe,fraisEncaissesParAnnee,totalImpayes:Object.values(impMap).reduce((a,b)=>a+b,0)};
      }
      let district;
      if(instance==='4'){
        const etabOfClient=c=>String(c.etablissement||'Non renseigné').slice(0,60);
        const nameOfProduct=id=>{const p=products.find(x=>x.id===id);return p?String(p.name||p.sku||id).slice(0,60):String(id||'—').slice(0,60)};
        const clientEtab=new Map(clients.map(c=>[c.id,etabOfClient(c)]));
        const patMap=clients.reduce((m,c)=>{const k=etabOfClient(c);m[k]=(m[k]||0)+1;return m},{});
        const patientsParEtablissement=Object.entries(patMap).map(([etablissement,patients])=>({etablissement,patients})).sort((a,b)=>b.patients-a.patients);
        const actMap=sales.reduce((m,x)=>{const k=clientEtab.get(x.clientId)||'Non renseigné';if(!m[k])m[k]={consultations:0,recettes:0};m[k].consultations+=num(x.quantity||1);m[k].recettes+=num(x.total);return m},{});
        const activiteParEtablissement=Object.entries(actMap).map(([etablissement,v])=>({etablissement,...v})).sort((a,b)=>b.consultations-a.consultations);
        const stockMap=products.reduce((m,p)=>{const k=String(p.etablissement||'Non renseigné').slice(0,60);m[k]=(m[k]||0)+num(p.stock);return m},{});
        const stockParEtablissement=Object.entries(stockMap).map(([etablissement,stock])=>({etablissement,stock})).sort((a,b)=>b.stock-a.stock);
        const qtyByMotif=sales.reduce((m,x)=>{const k=x.productId||'—';m[k]=(m[k]||0)+num(x.quantity||1);return m},{});
        const topPathologies=Object.entries(qtyByMotif).map(([id,qty])=>({name:nameOfProduct(id),qty})).sort((a,b)=>b.qty-a.qty).slice(0,10);
        const patientsByPeriod=months.map(m=>({...m}));
        const consultationsByPeriod=months.map(m=>({...m}));
        const monthKeyMap=new Map(patientsByPeriod.map(m=>[m.key,{patients:new Set(),consultations:0}]));
        sales.forEach(x=>{const d=new Date(x.date||0);const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;const b=monthKeyMap.get(k);if(!b)return;if(x.clientId)b.patients.add(x.clientId);b.consultations++});
        patientsByPeriod.forEach(m=>{m.patients=monthKeyMap.get(m.key)?.patients.size||0});
        consultationsByPeriod.forEach(m=>{m.consultations=monthKeyMap.get(m.key)?.consultations||0});
        const ACT_DICT={consultation:'Consultation',vaccination:'Vaccination',sante_maternelle:'Santé maternelle',urgence:'Urgence',suivi_chronique:'Suivi chronique'};
        const activiteLabel=v=>mapLabel(v,ACT_DICT);
        const actTypeMap=sales.reduce((m,x)=>{const k=activiteLabel(x.typeActivite);if(!m[k])m[k]={count:0,montant:0};m[k].count+=num(x.quantity||1);m[k].montant+=num(x.total);return m},{});
        const activiteParType=Object.entries(actTypeMap).map(([type,v])=>({type,...v})).sort((a,b)=>b.count-a.count);
        const patientsParSexe=Object.entries(bySexe(clients)).map(([sexe,count])=>({sexe,count})).sort((a,b)=>b.count-a.count);
        const patientsParTrancheAge=Object.entries(byAge(clients)).map(([trancheAge,count])=>({trancheAge,count})).sort((a,b)=>b.count-a.count);
        district={patientsParEtablissement,activiteParEtablissement,stockParEtablissement,topPathologies,patientsByPeriod,consultationsByPeriod,activiteParType,patientsParSexe,patientsParTrancheAge};
      }
      return {ok:true,stats:{clients:clients.length,products:products.length,caMonth:ca,expensesMonth:dep,marginMonth:ca-dep,stockValue,lowStock,pendingTasks:tasks.filter(x=>x.status!=='done').length,unpaidInvoices:invoices.filter(x=>x.status!=='paid'&&x.status!=='cancelled').length,truncated:!!truncated},charts:{months,salesByProduct,expensesByCategory,invoiceStatus,stockByProduct,salesByPaymentMethod,expensesByPaymentMethod},pharma,sante,ecole,district,recent:{sales:recentSales,tasks:tasks.slice().sort((a,b)=>new Date(a.dueDate||0)-new Date(b.dueDate||0)).slice(0,10)}};
}

exports.handler=async(event)=>{
  let origin='';
  try{origin=sec.assertOrigin(event)}catch(e){return out(e.status||403,{error:e.message},sec.originOf(event))}
  if(event.httpMethod==='OPTIONS')return sec.preflight(event);
  if(event.httpMethod!=='POST')return out(405,{error:'Méthode non autorisée'},origin);
  if(!sec.rateLimit('comm:'+sec.clientIp(event),{limit:90,windowMs:60000}))return out(429,{error:'Trop de requêtes, réessayez dans une minute'},origin);
  try{
    await sec.verifyAppCheck(event); const decoded=await sec.verifyAuth(event); const uid=decoded.uid;
    let body; try{body=sec.body(event,250000)}catch(e){return out(e.status||400,{error:e.message},origin)}
    const action=cleanString(body.action,30);if(!ALLOWED.has(action))return out(400,{error:'Action non autorisée'},origin);
    if(!sec.rateLimit('commu:'+uid,{limit:120,windowMs:60000}))return out(429,{error:'Trop de requêtes, réessayez dans une minute'},origin);
    const instance=normInstance(body.instance);
    await requireSpace(db,uid,decoded,SPACE_OF_INSTANCE[instance]);

    if(action==='profile'){
      const base=ownerBase(uid,instance).collection('meta').doc('profile');
      if(body.mode==='get'){const s=await base.get();return out(200,{ok:true,profile:s.exists?s.data():{currency:'FCFA',sector:'Commerce'}},origin)}
      const src=(body.payload&&typeof body.payload==='object'?body.payload:null)||(body.profile&&typeof body.profile==='object'?body.profile:{});
      const p={companyName:cleanString(src.companyName,180),sector:cleanString(src.sector,120),currency:cleanString(src.currency,20)||'FCFA',objective:cleanString(src.objective,1000),updatedAt:admin.firestore.FieldValue.serverTimestamp()};
      if(!p.companyName)return out(400,{error:'Nom de l’entreprise requis'},origin);
      await base.set(p,{merge:true});return out(200,{ok:true,profile:(await base.get()).data()},origin);
    }
    if(action==='dashboard'){
      const d=await loadDashboardData(uid,instance);
      return out(200,buildDashboard(instance,d.clients,d.products,d.sales,d.expenses,d.tasks,d.invoices,d.recentSales,d.truncated),origin);
    }
    if(action==='importBatch'){
      if(body.mode!=='save')return out(400,{error:'Mode import invalide'},origin);
      const imp=body.payload&&typeof body.payload==='object'?body.payload:{}, col=cleanString(imp.collection,30), rows=Array.isArray(imp.rows)?imp.rows:[];
      const result=await importBatch(uid,col,rows,instance);
      return out(200,{ok:true,...result},origin);
    }
    if(action==='stockAdjust'){
      if(body.mode!=='adjust')return out(400,{error:'Opération stock invalide'},origin);
      const productId=sec.safeId(body.productId,120), delta=Math.trunc(num(body.delta,0)), reason=cleanString(body.reason,240);
      if(!productId||!delta||!reason||Math.abs(delta)>10000000)return out(400,{error:'Produit, variation et motif requis'},origin);
      const pRef=ownerRef(uid,'products',productId,instance);
      const result=await db.runTransaction(async tx=>{const ps=await tx.get(pRef);if(!ps.exists)throw herr(404,'Produit introuvable','product_not_found');const p=ps.data(),next=Math.trunc(num(p.stock)+delta);if(next<0)throw herr(400,'Stock final négatif interdit','stock_negative');tx.update(pRef,{stock:next,updatedAt:admin.firestore.FieldValue.serverTimestamp()});const lRef=ownerRef(uid,'stockMovements',db.collection('_').doc().id,instance);tx.set(lRef,{ownerUid:uid,productId,delta,reason,createdAt:admin.firestore.FieldValue.serverTimestamp()});return {stock:next};});
      return out(200,{ok:true,stock:result.stock},origin);
    }
    if(['clients','products','sales','expenses','tasks','invoices'].includes(action)){
      if(body.mode==='list')return out(200,{ok:true,items:await list(uid,action,Number(body.limit)||200,instance)},origin);
      if(body.mode==='delete'){if(action==='sales')return out(409,{error:'Les ventes sont conservées comme journal financier. Utilisez une correction/annulation plutôt qu’une suppression.',code:'sale_immutable'},origin);const id=sec.safeId(body.id,120);if(!id)return out(400,{error:'Identifiant invalide'},origin);return out(200,{ok:true,deleted:await remove(uid,action,id,instance)},origin);}
      if(body.mode==='save'){
        const rawId=cleanString(body.id,120);const id=rawId?sec.safeId(rawId,120):null;
        if(rawId&&!id)return out(400,{error:'Identifiant invalide'},origin);
        if(action==='sales'&&!id){const r=await createSale(uid,body.payload,instance);return out(200,{ok:true,item:r.item,stockRemaining:r.stockRemaining},origin);}
        return out(200,{ok:true,item:await save(uid,action,body.payload,id,instance)},origin);
      }
    }
    return out(400,{error:'Requête commerciale invalide'},origin);
  }catch(e){console.error('[commercial]',e&&e.message);return fail(e,origin);}
};
