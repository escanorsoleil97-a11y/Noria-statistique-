'use strict';
// ══════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — qcm.js
// Déplace côté serveur : correction/score/tentatives des QCM (Priorité 1)
// et toute la gestion admin de la banque d'épreuves (Priorité 2).
// Les questions envoyées au client (action "list") ne contiennent JAMAIS
// le champ "answer" ni "explication" — seule "submit" les utilise, côté
// serveur, pour corriger.
// ══════════════════════════════════════════════════════════════════════════
const admin = require('firebase-admin');
if (!admin.apps.length) {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error('FIREBASE_SERVICE_ACCOUNT manquant');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
}
const db = admin.firestore();
const sec = require('./_security');

const ALLOWED = new Set(['list','start','submit','admin.list','admin.get','admin.save','admin.delete','admin.toggleActive']);

const GRACE_SEC = 10; // tolérance réseau/horloge sur la date limite serveur
function headers(origin){return sec.securityHeaders(origin);}
function out(status,body,origin){return {statusCode:status,headers:headers(origin),body:JSON.stringify(body)}}
function fail(e,origin){
  const pe=sec.publicError(e);
  const body={error:pe.message};
  if(pe.status<500&&e&&typeof e.code==='string')body.code=e.code;
  return out(pe.status,body,origin);
}
function cleanString(v,max=300){return typeof v==='string'?v.trim().slice(0,max):''}
function num(v,fallback=0){const n=Number(v);return Number.isFinite(n)?n:fallback}
function httpError(status,message,code){const e=new Error(message);e.status=status;if(code)e.code=code;return e}

// Source de vérité unique de l'admin : claim `admin` du jeton OU UID listé (sec.isAdmin).
function requireAdmin(decoded){
  if(!sec.isAdmin(decoded)) throw httpError(403,'Accès refusé');
}

// Ne renvoie jamais answer/explication au client avant correction.
function stripAnswers(ep){
  return {
    id:ep.id, titre:ep.titre||'', niveau:ep.niveau||'', matiere:ep.matiere||'',
    dureeMaxSec:ep.dureeMaxSec||null, tentatives:ep.tentatives||0, scoreMoyen:ep.scoreMoyen||0,
    questions:(ep.questions||[]).map(q=>({q:q.q||'', choices:Array.isArray(q.choices)?q.choices:[]}))
  };
}

function validateQuestions(raw){
  if(!Array.isArray(raw)||!raw.length||raw.length>100) throw Object.assign(new Error('Le questionnaire doit contenir entre 1 et 100 questions.'),{status:400});
  return raw.map((q,i)=>{
    const qText=cleanString(q?.q,600);
    const choices=Array.isArray(q?.choices)?q.choices.map(c=>cleanString(c,300)).filter(Boolean):[];
    const answer=Math.trunc(num(q?.answer,-1));
    const explication=cleanString(q?.explication,600);
    if(!qText) throw Object.assign(new Error(`Question ${i+1} : texte requis.`),{status:400});
    if(choices.length<2||choices.length>8) throw Object.assign(new Error(`Question ${i+1} : entre 2 et 8 choix requis.`),{status:400});
    if(answer<0||answer>=choices.length) throw Object.assign(new Error(`Question ${i+1} : index de bonne réponse invalide.`),{status:400});
    return {q:qText,choices,answer,explication};
  });
}

const ATTEMPT_TTL_MS = 30 * 86400000; // TTL Firestore conseillé sur etudiantTentatives.expireAt

exports.handler=async(event)=>{
  let origin='';
  try{origin=sec.assertOrigin(event)}catch(e){return out(e.status||403,{error:e.message},sec.originOf(event))}
  if(event.httpMethod==='OPTIONS')return sec.preflight(event);
  if(event.httpMethod!=='POST')return out(405,{error:'Méthode non autorisée'},origin);
  if(!sec.rateLimit(sec.clientIp(event),{limit:60,windowMs:60000}))return out(429,{error:'Trop de requêtes, réessayez dans une minute'},origin);
  try{
    await sec.verifyAppCheck(event);
    const decoded=await sec.verifyAuth(event);
    const uid=decoded.uid;
    let body; try{body=sec.body(event,300000)}catch(e){return out(e.status||400,{error:e.message},origin)}
    const action=cleanString(body.action,30); if(!ALLOWED.has(action))return out(400,{error:'Action non autorisée'},origin);

    // ── Étudiant : liste des épreuves actives, sans réponses ────────────────
    if(action==='list'){
      const snap=await db.collection('banqueEpreuves').where('active','==',true).get();
      const items=snap.docs.map(d=>stripAnswers({id:d.id,...d.data()}));
      return out(200,{ok:true,items},origin);
    }

    // ── Étudiant : démarrage chronométré d'une épreuve (horloge SERVEUR) ────
    if(action==='start'||action==='submit'){
      if(!(await sec.rateLimitDurable('qcm_'+uid,{limit:30,windowMs:60000})))return out(429,{error:'Trop de requêtes, réessayez dans une minute'},origin);
    }
    if(action==='start'){
      const epreuveId=sec.safeId(body.epreuveId,120);
      if(!epreuveId) return out(400,{error:'epreuveId invalide'},origin);
      const epSnap=await db.collection('banqueEpreuves').doc(epreuveId).get();
      if(!epSnap.exists||epSnap.data().active!==true) return out(404,{error:'Épreuve introuvable'},origin);
      const ep=epSnap.data();
      if(!Array.isArray(ep.questions)||!ep.questions.length) return out(400,{error:'Épreuve vide'},origin);
      const dureeMaxSec=Number(ep.dureeMaxSec)>0?Math.trunc(Number(ep.dureeMaxSec)):null;
      const attemptId=uid+'_'+epreuveId;
      const ref=db.collection('etudiantTentatives').doc(attemptId);
      const r=await db.runTransaction(async tx=>{
        const s=await tx.get(ref); const now=Date.now();
        if(s.exists){
          const a=s.data();
          // Reprise : une tentative non soumise et encore dans le temps garde son départ initial (recharger la page ne remet pas le chrono à zéro).
          if(a.uid===uid&&!a.submitted&&Number.isFinite(a.startedAtMs)&&(a.dureeMaxSec==null||now<=a.startedAtMs+(a.dureeMaxSec+GRACE_SEC)*1000))
            return {startedAt:a.startedAtMs,dureeMaxSec:a.dureeMaxSec==null?null:a.dureeMaxSec,resumed:true};
        }
        tx.set(ref,{uid,epreuveId,startedAtMs:now,serverStartedAt:admin.firestore.FieldValue.serverTimestamp(),dureeMaxSec,submitted:false,expireAt:admin.firestore.Timestamp.fromMillis(now+ATTEMPT_TTL_MS)});
        return {startedAt:now,dureeMaxSec,resumed:false};
      });
      return out(200,{ok:true,attemptId,dureeMaxSec:r.dureeMaxSec,startedAt:r.startedAt,resumed:r.resumed},origin);
    }

    // ── Étudiant : correction + score, calculés et enregistrés côté serveur ─
    if(action==='submit'){
      const epreuveId=sec.safeId(body.epreuveId,120);
      const reponses=Array.isArray(body.reponses)?body.reponses:[];
      if(!epreuveId) return out(400,{error:'epreuveId requis'},origin);
      const attemptIn=typeof body.attemptId==='string'?body.attemptId:'';
      const epRef=db.collection('banqueEpreuves').doc(epreuveId);
      const attRef=db.collection('etudiantTentatives').doc(uid+'_'+epreuveId);
      const resultRef=db.collection('etudiantResultats').doc();
      const res=await db.runTransaction(async tx=>{
        const fresh=await tx.get(epRef);
        if(!fresh.exists||fresh.data().active!==true) throw httpError(404,'Épreuve introuvable');
        const ep=fresh.data();
        const questions=Array.isArray(ep.questions)?ep.questions:[];
        if(!questions.length) throw httpError(400,'Épreuve vide');
        const attSnap=await tx.get(attRef);
        const prev=await tx.get(db.collection('etudiantResultats').where('uid','==',uid).where('epreuveId','==',epreuveId).limit(1));
        const now=Date.now();
        const a=attSnap.exists?attSnap.data():null;
        const attemptValid=!!a&&attemptIn===attRef.id&&a.uid===uid;
        const usable=attemptValid&&!a.submitted;
        const hasPrev=!prev.empty;
        let late=false, firstAttempt=false, durationSec=null;
        if(usable){
          durationSec=Math.max(0,Math.round((now-a.startedAtMs)/1000));
          late=Number(a.dureeMaxSec)>0&&now>a.startedAtMs+(a.dureeMaxSec+GRACE_SEC)*1000;
          firstAttempt=!late&&!hasPrev;
        }else{
          // Sans tentative valide : acceptée, mais jamais « première » pour une épreuve chronométrée.
          firstAttempt=!hasPrev&&!(attemptValid&&a.submitted)&&!(Number(ep.dureeMaxSec)>0);
        }
        let bonnes=0;
        const correction=questions.map((q,i)=>{
          const given=Number.isInteger(reponses[i])?reponses[i]:null;
          const ok=given===q.answer;
          if(ok)bonnes++;
          return {given,correctIndex:q.answer,correct:ok,explication:q.explication||''};
        });
        const total=questions.length;
        const pct=Math.round(bonnes/total*100);
        if(firstAttempt){
          const d=ep;
          const nouvTentatives=(d.tentatives||0)+1;
          const nouvMoy=Math.round(((d.scoreMoyen||0)*(d.tentatives||0)+pct)/nouvTentatives);
          tx.update(epRef,{tentatives:nouvTentatives,scoreMoyen:nouvMoy});
        }
        if(attSnap.exists&&usable) tx.update(attRef,{submitted:true,submittedAtMs:now,late});
        tx.set(resultRef,{uid,epreuveId,epreuveTitre:ep.titre||'',score:pct,bonnes,total,firstAttempt,late,attemptId:usable?attRef.id:null,durationSec,createdAt:admin.firestore.FieldValue.serverTimestamp()});
        return {pct,bonnes,total,correction,firstAttempt,late};
      });
      return out(200,{ok:true,score:res.pct,bonnes:res.bonnes,total:res.total,correction:res.correction,firstAttempt:res.firstAttempt,late:res.late},origin);
    }

    // ── Admin : toutes les actions ci-dessous exigent l'admin (sec.isAdmin) ──
    requireAdmin(decoded);

    if(action==='admin.list'){
      const snap=await db.collection('banqueEpreuves').get();
      return out(200,{ok:true,items:snap.docs.map(d=>({id:d.id,...d.data()}))},origin);
    }
    if(action==='admin.get'){
      const id=sec.safeId(body.id,120); if(!id)return out(400,{error:'id requis'},origin);
      const s=await db.collection('banqueEpreuves').doc(id).get();
      if(!s.exists)return out(404,{error:'Épreuve introuvable'},origin);
      return out(200,{ok:true,item:{id:s.id,...s.data()}},origin);
    }
    if(action==='admin.save'){
      const rawId=cleanString(body.id,120);
      const id=rawId?sec.safeId(rawId,120):null;
      if(rawId&&!id)return out(400,{error:'id invalide'},origin);
      const titre=cleanString(body.titre,200); if(!titre)return out(400,{error:'Titre requis'},origin);
      const niveau=cleanString(body.niveau,80), matiere=cleanString(body.matiere,120);
      const active=body.active!==false;
      const dureeMin=Math.max(0,Math.min(600,Math.trunc(num(body.dureeMin,0))));
      const dureeMaxSec=dureeMin>0?dureeMin*60:null;
      let questions; try{questions=validateQuestions(body.questions)}catch(e){return out(e.status||400,{error:e.message},origin)}
      const data={titre,niveau,matiere,questions,active,dureeMaxSec,updatedAt:admin.firestore.FieldValue.serverTimestamp()};
      if(id){
        const ref=db.collection('banqueEpreuves').doc(id);
        const old=await ref.get(); if(!old.exists)return out(404,{error:'Épreuve introuvable'},origin);
        await ref.set(data,{merge:true});
        return out(200,{ok:true,id},origin);
      }
      data.createdAt=admin.firestore.FieldValue.serverTimestamp(); data.tentatives=0; data.scoreMoyen=0;
      const ref=await db.collection('banqueEpreuves').add(data);
      return out(200,{ok:true,id:ref.id},origin);
    }
    if(action==='admin.delete'){
      const id=sec.safeId(body.id,120); if(!id)return out(400,{error:'id requis'},origin);
      await db.collection('banqueEpreuves').doc(id).delete();
      return out(200,{ok:true},origin);
    }
    if(action==='admin.toggleActive'){
      const id=sec.safeId(body.id,120); if(!id)return out(400,{error:'id requis'},origin);
      const ref=db.collection('banqueEpreuves').doc(id);
      const s=await ref.get(); if(!s.exists)return out(404,{error:'Épreuve introuvable'},origin);
      await ref.set({active:body.active!==false},{merge:true});
      return out(200,{ok:true},origin);
    }
    return out(400,{error:'Requête invalide'},origin);
  }catch(e){console.error('[qcm]',e&&e.message);return fail(e,origin);}
};
