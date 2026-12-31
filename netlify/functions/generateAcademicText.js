// ══════════════════════════════════════════════════════════════════════════════
// StatAnalyse Pro — Génération Discussion / Conclusion (server-side)
// Construit le prompt côté serveur (invisible dans le code client) et fusionne
// la vérification/déduction de chimis avec l'appel IA en une seule opération
// atomique — plus de round-trip séparé et non lié comme avant avec useAICredit.js.
// ══════════════════════════════════════════════════════════════════════════════

const admin = require('firebase-admin');
const _secRL = require('./_security');
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();

const MS_30_DAYS = 30 * 24 * 60 * 60 * 1000;
const FREE_MONTHLY_CREDITS = 10;
const TEXT_COST = 5; // même coût que l'ancien actionType 'discussion' (Discussion ET Conclusion)

// Netlify plan FREE = 10s d'exécution max (hard kill par la plateforme, sans
// réponse JSON possible passé ce délai — donc aucun remboursement de chimis
// possible non plus). Cette fonction essaie jusqu'à 6 providers en SÉQUENCE
// dans UNE SEULE invocation : avec un timeout fixe de 12s par provider,
// le pire cas (6×12s = 72s) dépassait massivement la limite Netlify, ce qui
// causait des échecs d'interprétation silencieux malgré une cascade "en place".
// On utilise donc un budget de temps global : chaque tentative reçoit le temps
// qu'il reste, plafonné, et on arrête la cascade dès qu'il ne reste plus assez
// de marge pour tenter un autre fournisseur.
const HARD_DEADLINE_MS = (parseInt(process.env.AI_TIMEOUT_MS, 10) || 8000) + 1000;      // marge de sécurité sous la limite Netlify (auth + Firestore + réponse finale)
const { cappedCascade } = require('./_aiProviders');

exports.handler = async (event) => {
const _origin = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  const _allowed = [process.env.SITE_ORIGIN, process.env.URL, process.env.DEPLOY_URL, process.env.DEPLOY_PRIME_URL,
    'https://stat-analyse-pro.netlify.app','https://pstat-pro-all.netlify.app','https://statanalyse-pro.netlify.app','https://noria-education.pages.dev','https://noria-statistique.pages.dev','https://noria-statistique.netlify.app']
    .filter(Boolean).join(',').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
  const _originNorm = _origin.replace(/\/$/, '');
  const _allow = (_originNorm && _allowed.includes(_originNorm)) ? _originNorm : (_allowed[0] || 'https://pstat-pro-all.netlify.app');
  // Même origine (pas de header Origin) ou origine autorisée
  if (_originNorm && !_allowed.includes(_originNorm)) {
    return { statusCode: 403, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': _allow }, body: JSON.stringify({ error: 'Origine non autorisée. Ajoutez votre domaine dans SITE_ORIGIN (Netlify env).' }) };
  }


  try {
    return await handleRequest(event, _allow);
  } catch (fatalErr) {
    // Filet de sécurité absolu : quoi qu'il arrive, on renvoie du JSON valide
    // avec un message exploitable, jamais un crash brut sans body.
    console.error('generateAcademicText fatal error:', fatalErr);
    return {
      statusCode: 500,
      headers: {
        'Access-Control-Allow-Origin': _allow,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ error: 'Erreur serveur inattendue. Réessayez dans un instant.' }),
    };
  }
};

async function handleRequest(event, allowOrigin) {
  const _t0 = Date.now(); // départ du budget de temps global (voir HARD_DEADLINE_MS)
  const headers = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Méthode non autorisée' }) };
  }

  // ── AUTH ─────────────────────────────────────────────────────────────────
  const authHeader = event.headers.authorization || event.headers.Authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: 'Non authentifié — token manquant' }) };
  }
  let uid;
  try {
    uid = (await admin.auth().verifyIdToken(authHeader.split('Bearer ')[1], true)).uid;
  } catch (e) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: 'Token invalide ou expiré' }) };
  }
  if (!(await _secRL.rateLimitDurable('ai:' + uid, { limit: 40, windowMs: 60000 }))) {
    return { statusCode: 429, headers, body: JSON.stringify({ error: 'Trop de requêtes, réessayez dans une minute.' }) };
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: 'JSON invalide' }) }; }

  const { textType } = body; // 'discussion' | 'conclusion'
  if (textType !== 'discussion' && textType !== 'conclusion') {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'textType invalide (discussion|conclusion attendu)' }) };
  }
  if (!body.results || typeof body.results !== 'string') {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'results manquant' }) };
  }

  // ── MUR PAYANT (avec 1 essai gratuit à vie) : discussion/conclusion de
  // mémoire est la fonctionnalité à plus forte valeur (public "mémoire/thèse")
  // — jamais financée par les chimis gratuits récurrents (mensuels, quêtes,
  // parrainage), pour ne pas saborder la conversion. On autorise UNE SEULE
  // génération gratuite à vie (jamais renouvelée) pour laisser goûter la
  // qualité avant d'exiger un forfait payant.
  let usingFreeTrial = false;
  try {
    const gateSnap = await db.collection('users').doc(uid).get();
    const gateData = gateSnap.exists ? gateSnap.data() : {};
    const hasPaidPlan = gateData.plan && gateData.plan !== 'gratuit';
    const notExpired = !gateData.planExpiry || new Date(gateData.planExpiry).getTime() >= Date.now();
    const planOk = hasPaidPlan && notExpired;
    const trialAlreadyUsed = !!gateData.academicTextTrialUsed;
    if (!planOk) {
      if (trialAlreadyUsed) {
        return {
          statusCode: 402,
          headers,
          body: JSON.stringify({
            error: 'plan_required',
            message: 'Vous avez déjà utilisé votre essai gratuit de génération. La suite nécessite un forfait payant actif (Standard, Professionnel ou Premium).',
          }),
        };
      }
      usingFreeTrial = true;
    }
  } catch (gateErr) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Erreur lors de la vérification du forfait.' }) };
  }

  // ── CONSTRUCTION DU PROMPT (server-side, invisible côté client) ────────────
  const prompt = textType === 'discussion' ? buildDiscussionPrompt(body) : buildConclusionPrompt(body);

  // ── CRÉDITS : débit ATOMIQUE via le module partagé (essai gratuit à vie inclus, restauré en cas d'échec IA) ──
  const _credits = require('./_aiCredits');
  let dr;
  try {
    dr = await _credits.debit(uid, {
      cost: TEXT_COST, actionType: textType, purpose: 'direct', minPlan: 'standard',
      allowTrial: true, trialField: 'academicTextTrialUsed', planRequiredStatus: 402,
    });
  } catch (txErr) {
    console.error('generateAcademicText — débit', txErr);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Erreur lors de la vérification des chimis.' }) };
  }
  if (!dr.ok) {
    if (dr.code === 'plan_expired') return { statusCode: 402, headers, body: JSON.stringify({ error: 'plan_expired', message: 'Votre abonnement a expiré.' }) };
    if (dr.code === 'insufficient') return { statusCode: 402, headers, body: JSON.stringify({ error: 'insufficient', credits: String(dr.credits) }) };
    if (dr.code === 'plan_required') return { statusCode: 402, headers, body: JSON.stringify({ error: 'plan_required', message: dr.message }) };
    return { statusCode: dr.status >= 400 && dr.status < 500 ? dr.status : 500, headers, body: JSON.stringify({ error: 'Erreur lors de la vérification des chimis.' }) };
  }
  const chargeId = dr.chargeId;

  // ── APPEL IA : interprétations — DeepSeek, puis Groq, puis les secours ──────
  let text = null, lastError = null;
  try {
    const out = await cappedCascade(prompt, {
      order: ['deepseek', 'groq', 'gemini', 'cerebras', 'mistral', 'claude'],
      budgetMs: HARD_DEADLINE_MS - (Date.now() - _t0),
      caps: [5500, 3000], // DeepSeek laisse toujours du temps à Groq
      maxTokens: 2048,
    });
    text = out.value;
    console.log('generateAcademicText — fournisseur :', out.provider);
  } catch (e) { lastError = e; }

  if (!text) {
    // Rembourser les chimis si l'IA a échoué partout — l'utilisateur ne doit
    // pas payer pour un service qui n'a rien produit.
    await _credits.failAndRefund(uid, chargeId, 'ai_failed');
    // Détail complet (noms des fournisseurs IA inclus) uniquement dans les logs
    // serveur Netlify — jamais renvoyé au client, pour ne pas exposer notre
    // architecture multi-fournisseurs.
    console.error('generateAcademicText — cascade IA entièrement échouée :', lastError?.message || 'erreur inconnue');
    return { statusCode: 502, headers, body: JSON.stringify({ error: 'Service de rédaction IA temporairement indisponible. Vos chimis ont été remboursés — réessayez dans un instant.', credits: 'remboursé' }) };
  }

  await _credits.recordResult(uid, chargeId, true, { direct: true });
  return { statusCode: 200, headers, body: JSON.stringify({ text }) };
}

// ── CONSTRUCTION DES PROMPTS (portage exact depuis le client) ────────────────
function buildDiscussionPrompt(b) {
  const { theme, objectif, results, paras = 4, wMin = 300, wMax = 400, profile = 'master', structureLabel = '', hasRefs, refStyle, references } = b;
  const themeCtx = theme ? `Thème : "${theme}".` : 'Étude statistique générale.';
  const objectifCtx = objectif ? `Objectif principal de l'étude : "${objectif}".` : '';
  const profileLabel = { master: 'Mémoire de Master (normes CAMES/Afrique francophone)', article: 'Article scientifique international (IMRaD)', rapport: 'Rapport court praticien' }[profile] || 'Mémoire';

  const refsList = Array.isArray(references) ? references : [];
  const refsBlock = hasRefs && refsList.length ? `\n\nRÉFÉRENCES DISPONIBLES (citations réelles fournies — à utiliser, ne pas en inventer d'autres) :\n${refsList.join('\n')}` : '';
  const citationRule = hasRefs && refsList.length
    ? (refStyle === 'apa'
        ? `6. Pour la littérature : cite UNIQUEMENT les références fournies ci-dessus, au format APA dans le texte, ex. « (Diallo, 2023) ». N'invente AUCUNE autre référence.`
        : `6. Pour la littérature : cite UNIQUEMENT les références fournies ci-dessus, au format Vancouver dans le texte, ex. « [1] », « [2] », en te basant sur leur numéro. N'invente AUCUNE autre référence.`)
    : `6. Pour la littérature : formules comme « Des résultats similaires ont été observés dans des contextes comparables... » — SANS inventer d'auteurs, d'années ou de revues.`;

  return `Tu es un chercheur expert en biostatistiques et en rédaction académique. Rédige une DISCUSSION SCIENTIFIQUE rigoureuse en français académique pour un ${profileLabel}.

${themeCtx}
${objectifCtx}

RÉSULTATS DE L'ÉTUDE (priorité aux lignes ✅ SIGNIFICATIF) :
${String(results).substring(0, 6000)}
${refsBlock}

CONSIGNES STRICTES — RESPECTE-LES TOUTES SANS EXCEPTION :
${objectifCtx ? `0. Structure ta discussion de façon à répondre explicitement à l'objectif principal énoncé ci-dessus, comme le ferait un chercheur expérimenté qui referme la boucle entre objectif et résultats.\n` : ''}1. Exactement ${paras} paragraphe${paras > 1 ? 's' : ''} selon cette structure : ${structureLabel}
2. Sépare CHAQUE paragraphe par une ligne complètement vide (un saut de ligne double). Ne jamais enchaîner deux paragraphes sur la même ligne ou sans ligne vide entre eux.
3. LONGUEUR TOTALE : MINIMUM ${wMin} mots et MAXIMUM ${wMax} mots. NE DÉPASSE PAS ${wMax} MOTS. Compte tes mots avant de terminer.
4. Chaque argument DOIT citer les chiffres réels de l'étude. NE PAS inventer de données.
5. OBLIGATOIRE : pour chaque résultat statistique cité (Chi², t-test, ANOVA, corrélation, régression), mentionne systématiquement la p-value exacte (ex. « p = 0,013 » ou « p < 0,001 ») ET la force d'association quand elle est disponible dans les résultats fournis (V de Cramér, r/ρ, g de Hedges, η², R²). Ne te contente jamais de dire qu'un résultat est « significatif » sans donner sa p-value.
${citationRule}
7. AUCUN titre, AUCUN sous-titre, AUCUN numéro dans le texte — texte fluide uniquement.
8. AUCUN markdown : ni **, ni ##, ni *, ni tirets.
9. Commence directement par le premier paragraphe.`.trim();
}

function buildConclusionPrompt(b) {
  const { theme, results, discussionText = '', paras = 3, wMin = 200, wMax = 250, recoCount = 5, recoTarget = 'auto', profile = 'master', structureLabel = '' } = b;
  const themeCtx = theme ? `Thème : "${theme}".` : 'Étude statistique.';
  const profileLabel = { master: 'Mémoire de Master (CAMES)', article: 'Article scientifique (IMRaD)', rapport: 'Rapport court' }[profile] || 'Mémoire';
  const targetLabel = { auto: 'selon le thème de l\'étude', decideurs: 'décideurs et gestionnaires', praticiens: 'praticiens et cliniciens', chercheurs: 'chercheurs et académiques', politiques: 'acteurs des politiques publiques' }[recoTarget] || 'selon le thème';

  return `Tu es un chercheur expert. Rédige en français académique une CONCLUSION et des RECOMMANDATIONS pour un ${profileLabel}.

${themeCtx}

RÉSULTATS CLÉS :
${String(results).substring(0, 4000)}

${discussionText ? 'ÉLÉMENTS DE DISCUSSION :\n' + String(discussionText).substring(0, 1200) : ''}

CONSIGNES STRICTES — RESPECTE-LES TOUTES SANS EXCEPTION :
1. Structure : ${structureLabel}
2. Exactement ${paras} paragraphe${paras > 1 ? 's' : ''} de conclusion (texte fluide).
3. LONGUEUR PARAGRAPHES : MINIMUM ${wMin} mots et MAXIMUM ${wMax} mots au total. NE DÉPASSE PAS ${wMax} MOTS. Compte tes mots.
4. Après les paragraphes de conclusion, écris sur une ligne seule le mot RECOMMANDATIONS, puis exactement ${recoCount} recommandations numérotées (1. 2. 3…), concrètes, directement issues des résultats, adressées aux ${targetLabel}. Les recommandations doivent être clairement séparées de la conclusion.
5. AUCUN autre titre ni sous-titre — texte fluide pour les paragraphes de conclusion (seule la ligne RECOMMANDATIONS est autorisée).
6. AUCUN markdown : ni **, ni ##, ni *.
7. Commence directement sans introduction du type "Voici la conclusion...".`.trim();
}
