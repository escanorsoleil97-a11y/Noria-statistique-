'use strict';
/**
 * Tests serveur sans réseau : Firestore et Cloudinary sont simulés en mémoire.
 * Vérifie notamment l'atomicité des quotas (studentHelp) et des quêtes (growth), le contrôle d'origine
 * et le refus des fichiers qui n'appartiennent pas à l'utilisateur.
 * Lancer : npm run test:server
 */
const Module=require('module');const path=require('path');
const FN=path.resolve(__dirname,'..','netlify','functions')+path.sep;
// ---- fake Firestore ----
const store=new Map();let idc=0;
const clone=o=>o===undefined?undefined:JSON.parse(JSON.stringify(o,(k,v)=>v&&v.__inc!==undefined?{__inc:v.__inc}:v));
function applyUpdate(base,upd){const o=base?{...base}:{};for(const [k,v] of Object.entries(upd)){if(v&&v.__inc!==undefined)o[k]=(o[k]||0)+v.__inc;else o[k]=clone(v)}return o}
class Snap{constructor(id,d){this.id=id;this._d=d}get exists(){return this._d!==undefined}data(){return clone(this._d)}}
class Ref{constructor(col,id){this.col=col;this.id=id;this.k=col+'/'+id}async get(){return new Snap(this.id,store.get(this.k))}async set(d,o){store.set(this.k,o&&o.merge?applyUpdate(store.get(this.k),d):clone(d))}async update(u){store.set(this.k,applyUpdate(store.get(this.k),u))}async delete(){store.delete(this.k)}}
class Col{constructor(n){this.n=n;this.f=[]}doc(id){return new Ref(this.n,id||('auto'+(++idc)))}async add(d){const r=this.doc();await r.set(d);return r}where(a,b,c){const q=new Col(this.n);q.f=[...this.f,[a,c]];return q}limit(){return this}orderBy(){return this}async get(){const docs=[];for(const [k,v] of store){if(!k.startsWith(this.n+'/'))continue;if(this.f.every(([a,c])=>v[a]===c))docs.push(new Snap(k.slice(this.n.length+1),v))}return{docs,size:docs.length,empty:!docs.length,forEach:fn=>docs.forEach(fn)}}}
let txLock=Promise.resolve();
const fs={collection:n=>new Col(n),runTransaction:async fn=>{const prev=txLock;let rel;txLock=new Promise(r=>rel=r);await prev;try{const writes=[];const tx={get:async r=>r.get?r.get():r,set:(r,d,o)=>writes.push(()=>r.set(d,o)),update:(r,u)=>writes.push(()=>r.update(u))};const res=await fn(tx);for(const w of writes)await w();return res}finally{rel()}}};
const fakeAdmin={apps:[1],initializeApp(){},credential:{cert:()=>({})},firestore:Object.assign(()=>fs,{FieldValue:{increment:n=>({__inc:n})},Timestamp:{fromMillis:n=>n}}),auth:()=>({verifyIdToken:async t=>{const [uid,ver,adm]=t.split('.');return{uid,email:uid+'@x.test',email_verified:ver!=='unv',admin:adm==='adm'}}})};
const origLoad=Module._load;
const cloudRes=new Map();
const fakeCloud={v2:{config(){},utils:{api_sign_request:(p,s)=>'sig:'+Object.keys(p).sort().join(',')},api:{resource:async(id,o)=>{const r=cloudRes.get(id);if(!r)throw new Error('nf');return r},delete_resources_by_prefix:async()=>({})},uploader:{destroy:async(id,o)=>{cloudRes.set('destroyed:'+id,o);return{}}}}};
Module._load=function(req,par,main){if(req==='firebase-admin')return fakeAdmin;if(req==='cloudinary')return fakeCloud;return origLoad.apply(this,arguments)};
process.env.FIREBASE_SERVICE_ACCOUNT='{}';process.env.CLOUDINARY_CLOUD_NAME='c';process.env.CLOUDINARY_API_KEY='k';process.env.CLOUDINARY_API_SECRET='s';
const mk=(tok,body,origin)=>({httpMethod:'POST',headers:{authorization:'Bearer '+tok.padEnd(24,'x'),...(origin?{origin}:{})},body:JSON.stringify(body)});
// token format uid|ver|adm ; padEnd adds x → uid parse: use ids with separators
const T=(uid,ver='ok',adm='')=>uid+'.'+ver+'.'+adm;
(async()=>{
 const R=[];const ok=(n,c,x)=>R.push((c?'PASS ':'FAIL ')+n+(x?' '+x:''));
 const sh=require(FN+'studentHelp.js');const gr=require(FN+'growth.js');
 const S=(await import('crypto'));
 store.set('users/u1',{plan:'premium',credits:5});
 store.set('settings/studentHelp',{enabled:true});
 // origin
 let r=await sh.handler(mk(T('u1'),{action:'status'},'https://evil.example'));ok('origine étrangère refusée',r.statusCode===403,r.statusCode);
 r=await sh.handler({httpMethod:'POST',headers:{},body:'{"action":"status"}'});ok('sans jeton → 401',r.statusCode===401,r.statusCode);
 r=await sh.handler({httpMethod:'POST',headers:{},body:'{bad'});ok('JSON invalide → pas de fuite',r.statusCode>=400&&!/Unexpected|JSON/.test(r.body),r.body);
 r=await sh.handler(mk(T('u1'),{action:'signUpload'}));const j=JSON.parse(r.body);ok('signUpload signe allowed_formats',r.statusCode===200&&/allowed_formats/.test(j.signature)&&j.allowedFormats.includes('pdf'),r.body.slice(0,160));
 // limite premium=3 ; create 5 en parallèle
 const pid='studentHelp/u1/help_1_aa';cloudRes.set(pid,{bytes:1000,format:'pdf'});
 const rs=await Promise.all([1,2,3,4,5].map(i=>sh.handler(mk(T('u1'),{action:'create',title:'t'+i,prompt:'p',fileName:'a.pdf',fileSize:1000,publicId:pid,resourceType:'raw'}))));
 const codes=rs.map(x=>x.statusCode).sort().join(',');ok('quota atomique : 3 acceptées / 2 refusées en parallèle',codes==='200,200,200,429,429',codes);
 ok('compteur = 3',store.get('studentHelpQuota/u1_'+new Date().toISOString().slice(0,7)).count===3);
 store.set('users/u2',{plan:'premium'});
 r=await sh.handler(mk(T('u2'),{action:'create',title:'t',prompt:'p',fileName:'a.pdf',publicId:pid}));ok('publicId d’un autre utilisateur refusé',r.statusCode===400,r.statusCode+' '+r.body);
 cloudRes.set('studentHelp/u2/big',{bytes:20*1024*1024,format:'pdf'});
 r=await sh.handler(mk(T('u2'),{action:'create',title:'t',prompt:'p',fileName:'a.pdf',fileSize:100,publicId:'studentHelp/u2/big'}));ok('fichier réel > 15 Mo refusé + supprimé',r.statusCode===400&&cloudRes.has('destroyed:studentHelp/u2/big'),r.body);
 cloudRes.set('studentHelp/u2/exe',{bytes:10,format:'exe'});
 r=await sh.handler(mk(T('u2'),{action:'create',title:'t',prompt:'p',fileName:'a.pdf',fileSize:100,publicId:'studentHelp/u2/exe'}));ok('format réel interdit refusé',r.statusCode===400,r.body);
 r=await sh.handler(mk(T('u2'),{action:'create',title:'t',prompt:'p',fileName:'../../x',publicId:'studentHelp/u2/../u1/z'}));ok('traversée refusée',r.statusCode===400,r.body);
 // growth
 store.set('users/g1',{credits:0,weekActionLog:Array.from({length:10},()=>({ts:Date.now()}))});store.set('users/g2',{credits:0,weekActionLog:[]});
 store.set('config/chimiBudget',{capChimis:5,monthKey:new Date().toISOString().slice(0,7),spent:0});
 const gc=(uid,qid,ver)=>gr.handler(mk(T(uid,ver),{action:'claimQuest',questId:qid}));
 r=await gc('g1','usage3','unv');ok('e-mail non vérifié → 403',r.statusCode===403,r.body);
 const par=await Promise.all([gc('g1','usage3'),gc('g1','usage3'),gc('g1','usage3')]);
 ok('3 clics parallèles : une seule réclamation',par.filter(x=>x.statusCode===200).length===1,par.map(x=>x.statusCode).join(','));
 ok('crédit unique (3)',store.get('users/g1').credits===3,store.get('users/g1').credits);
 ok('budget consommé une fois (3)',store.get('config/chimiBudget').spent===3,store.get('config/chimiBudget').spent);
 r=await gc('g1','usage8');ok('budget épuisé (3+5>5) → 429 sans consommer',r.statusCode===429&&store.get('config/chimiBudget').spent===3&&store.get('users/g1').credits===3,r.statusCode+' '+store.get('config/chimiBudget').spent);
 r=await gc('g2','connexion');ok('quête connexion (1) dans le budget',r.statusCode===200&&store.get('config/chimiBudget').spent===4,r.statusCode);
 console.log(R.join('\n'));const nf=R.filter(x=>x.startsWith('FAIL')).length;console.log('\n'+(R.length-nf)+' réussis, '+nf+' échoués');process.exit(nf?1:0)})().catch(e=>{console.log('CRASH',e);process.exit(1)});
