'use strict';
const admin = require('firebase-admin');

/** Origines autorisées : SITE_ORIGIN + domaines Netlify (jamais fournis par le client). */
function allowedOrigins(){
  const configured=(process.env.SITE_ORIGIN || 'https://stat-analyse-pro.netlify.app,https://pstat-pro-all.netlify.app')
    .split(',').map(s=>s.trim()).filter(Boolean);
  const netlify=[process.env.URL,process.env.DEPLOY_PRIME_URL,process.env.DEPLOY_URL]
    .map(s=>String(s||'').trim().replace(/\/$/,''))
    .filter(s=>/^https:\/\//i.test(s));
  return [...new Set([...configured,'https://noria-education.pages.dev','https://noria-statistique.pages.dev','https://noria-statistique.netlify.app',...netlify])];
}
function originOf(event){return event.headers?.origin || event.headers?.Origin || ''}
function assertOrigin(event){
  const origin=originOf(event);
  // Requêtes same-origin sans header Origin (navigation directe) : OK
  // Requêtes cross-origin : Origin obligatoire et dans la liste fermée
  if(origin && !allowedOrigins().includes(origin)){
    const e=new Error('Origine non autorisée'); e.status=403; throw e;
  }
  return origin;
}
function securityHeaders(origin){
  const allowed=allowedOrigins(); const o=origin && allowed.includes(origin) ? origin : allowed[0];
  return {
    'Content-Type':'application/json',
    'Cache-Control':'no-store, no-cache, must-revalidate, private',
    'Pragma':'no-cache',
    'X-Content-Type-Options':'nosniff',
    'X-Frame-Options':'DENY',
    'Referrer-Policy':'strict-origin-when-cross-origin',
    'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Resource-Policy':'same-origin',
    'Cross-Origin-Opener-Policy':'same-origin-allow-popups',
    'Strict-Transport-Security':'max-age=31536000; includeSubDomains; preload',
    'X-XSS-Protection':'0',
    'Vary':'Origin',
    'Access-Control-Allow-Origin':o,
    'Access-Control-Allow-Headers':'Content-Type, Authorization, X-Firebase-AppCheck, X-Requested-With',
    'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
    'Access-Control-Max-Age':'600'
  };
}

/** Parse JSON avec plafond taille + protection pollution prototype. */
function body(event,max=200000){
  const raw=event.body||'';
  if(typeof raw!=='string'){const e=new Error('Corps de requête invalide');e.status=400;throw e;}
  if(raw.length>max){const e=new Error('Requête trop volumineuse');e.status=413;throw e;}
  // Rejeter les patterns de pollution de prototype évidents avant parse
  if(/"\s*__proto__\s*"\s*:|"\s*constructor\s*"\s*:\s*\{|"\s*prototype\s*"\s*:/.test(raw)){
    const e=new Error('Charge utile non autorisée');e.status=400;throw e;
  }
  let parsed;
  try{parsed=JSON.parse(raw||'{}')}catch(e){const x=new Error('JSON invalide');x.status=400;throw x;}
  if(parsed===null || typeof parsed!=='object' || Array.isArray(parsed)){
    const e=new Error('JSON objet attendu');e.status=400;throw e;
  }
  // Neutraliser __proto__ / constructor même si contournement
  if(Object.prototype.hasOwnProperty.call(parsed,'__proto__')) delete parsed.__proto__;
  if(Object.prototype.hasOwnProperty.call(parsed,'constructor')) delete parsed.constructor;
  if(Object.prototype.hasOwnProperty.call(parsed,'prototype')) delete parsed.prototype;
  return parsed;
}

async function verifyAppCheck(event){
  if(process.env.REQUIRE_APP_CHECK !== 'true') return null;
  const token=event.headers?.['x-firebase-appcheck'] || event.headers?.['X-Firebase-AppCheck'] || '';
  if(!token || token.length<20 || token.length>4096){
    const e=new Error('App Check requis');e.status=401;throw e;
  }
  if(!admin.appCheck){const e=new Error('App Check serveur indisponible');e.status=503;throw e;}
  try{return await admin.appCheck().verifyToken(token)}catch(e){
    const x=new Error('Jeton App Check invalide');x.status=401;throw x;
  }
}

async function verifyAuth(event){
  const h=event.headers?.authorization||event.headers?.Authorization||'';
  if(!h.startsWith('Bearer ')){const e=new Error('Authentification requise');e.status=401;throw e;}
  const token=h.slice(7).trim();
  if(!token || token.length<20 || token.length>4096){
    const e=new Error('Jeton d\'authentification invalide');e.status=401;throw e;
  }
  // Rejeter caractères non JWT basiques
  if(!/^[A-Za-z0-9\-_=.]+\.?[A-Za-z0-9\-_=.]*\.?[A-Za-z0-9\-_=.]*$/.test(token)){
    const e=new Error('Format de jeton invalide');e.status=401;throw e;
  }
  if(!admin.apps.length){const e=new Error('Authentification serveur non configurée');e.status=503;throw e;}
  try{
    // checkRevoked=true : sessions révoquées / mots de passe changés refusés
    return await admin.auth().verifyIdToken(token, true);
  }catch(e){
    const x=new Error('Session Firebase invalide ou révoquée');x.status=401;throw x;
  }
}

/** Rate-limit mémoire par IP (partagé au sein de l'instance tiède). */
const _rateBuckets=new Map();
function rateLimit(ip, {limit=40, windowMs=60000}={}){
  const key=String(ip||'unknown').slice(0,128);
  const now=Date.now();
  let arr=_rateBuckets.get(key)||[];
  arr=arr.filter(t=>now-t<windowMs);
  if(arr.length>=limit) return false;
  arr.push(now);
  _rateBuckets.set(key, arr);
  // Purge occasionnelle pour éviter fuite mémoire
  if(_rateBuckets.size>5000){
    for(const [k,v] of _rateBuckets){
      const f=v.filter(t=>now-t<windowMs);
      if(!f.length) _rateBuckets.delete(k); else _rateBuckets.set(k,f);
    }
  }
  return true;
}
/**
 * Rate-limit DURABLE (Firestore, fenêtre fixe) — par clé (ex: 'ai:'+uid).
 * Contrairement à rateLimit() (mémoire d'une instance), il tient entre les
 * instances et les démarrages à froid. Échec ouvert : une panne Firestore ne
 * bloque jamais un utilisateur légitime. Activez un TTL Firestore sur le champ
 * `expireAt` de la collection `_rate` pour le nettoyage automatique.
 */
async function rateLimitDurable(key,{limit=30,windowMs=60000}={}){
  try{
    if(!admin.apps.length) return true;
    const db=admin.firestore();
    const bucket=Math.floor(Date.now()/windowMs);
    const id=String(key).replace(/[^A-Za-z0-9_-]/g,'_').slice(0,120)+'_'+bucket;
    const ref=db.collection('_rate').doc(id);
    return await db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      const n=snap.exists?(snap.data().n||0):0;
      if(n>=limit) return false;
      tx.set(ref,{n:n+1,expireAt:admin.firestore.Timestamp.fromMillis(Date.now()+windowMs*3)});
      return true;
    });
  }catch(e){console.error('rateLimitDurable:',e.message);return true;}
}
/**
 * IP du client. Avec GATEWAY_SECRET défini (même valeur côté Cloudflare et Netlify),
 * X-Forwarded-For n'est cru que si la passerelle a prouvé qu'elle l'a posé
 * (en-tête x-noria-gw) ; un appel direct à *.netlify.app utilise alors l'IP vue par Netlify.
 * Sans GATEWAY_SECRET : ancien comportement (première valeur de X-Forwarded-For).
 */
function clientIp(event){
  const h=event.headers||{};
  const get=n=>String(h[n]||h[n.replace(/(^|-)([a-z])/g,(m,a,b)=>a+b.toUpperCase())]||'');
  const secret=process.env.GATEWAY_SECRET||'';
  const direct=get('x-nf-client-connection-ip').trim();
  if(secret){
    const given=get('x-noria-gw');
    let ok=false;
    try{
      const a=Buffer.from(given),b=Buffer.from(secret);
      ok=a.length===b.length && require('crypto').timingSafeEqual(a,b);
    }catch(e){ok=false}
    if(!ok) return direct||get('client-ip').trim()||'unknown';
  }
  return get('x-forwarded-for').split(',')[0].trim()||direct||get('client-ip').trim()||'unknown';
}
/** Identifiant sûr pour un chemin Firestore (pas de « / », longueur bornée). */
function safeId(v,max=128){
  const s=typeof v==='string'?v.trim():'';
  return s && s.length<=max && /^[A-Za-z0-9_-]+$/.test(s) ? s : '';
}
/** Réponse d'erreur générique : le détail va dans les journaux, jamais au client. */
function publicError(e,fallback='Erreur serveur'){
  const status=Number.isInteger(e&&e.status)&&e.status>=400&&e.status<600?e.status:500;
  return {status,message:status<500&&e&&e.message?String(e.message):fallback};
}

function preflight(event){return {statusCode:204,headers:securityHeaders(originOf(event)),body:''}}

// Anciens comptes admin : conservés sous forme d'EMPREINTES (SHA-256), jamais en clair dans le code.
// Nouveaux admins : variable Netlify ADMIN_UIDS (identifiants séparés par des virgules).
// ADMIN_LEGACY_DISABLED=1 désactive les anciens comptes (à faire une fois les nouveaux comptes en place).
const LEGACY_ADMIN_HASHES=new Set([
  'd1c223bfa53a2635fe602134b85cbed43558de813ad55ba6b11656ca253c1ed0',
  '66e8045eb810243a8abce203f577a58f599d4b6e14395c94f254d3d032f373af'
]);
function adminUids(){
  const crypto=require('crypto');
  const fromEnv=new Set((process.env.ADMIN_UIDS||'').split(',').map(s=>s.trim()).filter(Boolean));
  const legacyOff=process.env.ADMIN_LEGACY_DISABLED==='1';
  return {
    has(uid){
      const u=String(uid||'');
      if(!u) return false;
      if(fromEnv.has(u)) return true;
      if(legacyOff) return false;
      return LEGACY_ADMIN_HASHES.has(crypto.createHash('sha256').update(u).digest('hex'));
    },
    get size(){return fromEnv.size+(legacyOff?0:LEGACY_ADMIN_HASHES.size)}
  };
}
/** Source de vérité unique de l'admin : claim `admin` du jeton OU UID listé (ADMIN_UIDS / anciens comptes). */
function isAdmin(decoded){
  return !!decoded && (decoded.admin===true || adminUids().has(decoded.uid));
}
module.exports={
  isAdmin,allowedOrigins,originOf,assertOrigin,securityHeaders,body,
  verifyAppCheck,verifyAuth,preflight,rateLimit,rateLimitDurable,clientIp,safeId,publicError,adminUids
};
