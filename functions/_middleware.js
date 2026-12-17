// Cloudflare Pages Function : transmet /.netlify/functions/* vers Netlify côté serveur.
// Le navigateur ne contacte donc plus jamais *.netlify.app (utile quand ce domaine est bloqué).
//
// Quel site Netlify est appelé ? (par ordre de priorité)
//   1. la variable Cloudflare API_ORIGIN (Pages > Settings > Variables), ex. https://noria-statistique.netlify.app
//   2. le même nom de projet que le site Pages : noria-statistique.pages.dev -> noria-statistique.netlify.app
//   3. à défaut : DEFAULT_API_ORIGIN
// Diagnostic : https://VOTRE-SITE.pages.dev/.netlify/functions/_gateway?key=<GATEWAY_SECRET>
//   - GATEWAY_SECRET défini : détail visible seulement avec ?key=<GATEWAY_SECRET> ; sinon {ok:true}.
//   - GATEWAY_SECRET absent : détail visible uniquement sur un hostname *.pages.dev ; sinon {ok:true}.
// Proxy Firebase Auth : /__/auth/* et /__/firebase/* sont relayés vers https://<FIREBASE_PROJECT_ID>.firebaseapp.com
//   (variable Cloudflare optionnelle FIREBASE_PROJECT_ID, défaut noria-statistique). NB : public/_routes.json doit
//   inclure "/__/auth/*" et "/__/firebase/*" pour que cette fonction soit appelée.
const DEFAULT_FIREBASE_PROJECT = 'noria-statistique';
const DEFAULT_API_ORIGIN = 'https://noria-statistique.netlify.app';

function resolveApiOrigin(env, hostname) {
  const fromEnv = String((env && env.API_ORIGIN) || '').trim().replace(/\/$/, '');
  if (fromEnv) return { origin: fromEnv, source: 'API_ORIGIN (variable Cloudflare)' };
  const m = /(?:^|\.)([a-z0-9-]+)\.pages\.dev$/i.exec(hostname || '');
  if (m) return { origin: 'https://' + m[1].toLowerCase() + '.netlify.app', source: 'même nom de projet que ' + m[1] + '.pages.dev' };
  return { origin: DEFAULT_API_ORIGIN, source: 'valeur par défaut' };
}

// Fichiers internes qui ne doivent JAMAIS être servis au public (code des fonctions, règles, configuration).
// Cloudflare Pages ignore netlify.toml : sans ce filet, ils seraient téléchargeables.
const BLOCKED_PATHS = /^\/(netlify\/|functions\/|scripts\/|node_modules\/|\.env|\.git|\.netlify(?!\/functions\/)|firestore\.rules$|package(-lock)?\.json$|netlify\.toml$|_middleware\.js$|_routes\.json$|_headers$|_redirects$|DEPLOIEMENT\.md$|AUDIT_NORIA\.md$|easyTransact\.txt$|[^/]+\.md$)/i;

function timingSafeEq(a, b) {
  a = String(a || ''); b = String(b || '');
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch (_e) {}
  path = path.replace(/\/{2,}/g, '/');
  if (BLOCKED_PATHS.test(path)) {
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  // Proxy Firebase Auth (signInWithRedirect avec authDomain = ce site) : équivalent Cloudflare du rewrite netlify.toml.
  if (path.startsWith('/__/auth/') || path.startsWith('/__/firebase/')) {
    const m0 = context.request.method;
    if (m0 !== 'GET' && m0 !== 'HEAD' && m0 !== 'POST') return new Response('Method not allowed', { status: 405 });
    const proj = String((context.env && context.env.FIREBASE_PROJECT_ID) || DEFAULT_FIREBASE_PROJECT).trim();
    if (!/^[a-z0-9-]{4,40}$/i.test(proj)) return new Response('Bad gateway', { status: 502 });
    const fh = new Headers(context.request.headers);
    fh.delete('host'); fh.delete('cookie'); fh.delete('x-noria-gw'); fh.delete('x-forwarded-for');
    try {
      const fr = await fetch('https://' + proj + '.firebaseapp.com' + url.pathname + url.search, {
        method: m0, headers: fh, body: m0 === 'POST' ? context.request.body : undefined, redirect: 'manual',
      });
      return new Response(fr.body, { status: fr.status, statusText: fr.statusText, headers: new Headers(fr.headers) });
    } catch (_e) {
      return new Response('Bad gateway', { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
  }
  if (!url.pathname.startsWith('/.netlify/functions/')) return context.next();

  const { origin: apiOrigin, source } = resolveApiOrigin(context.env, url.hostname);

  // Page de diagnostic : réservée à celui qui connaît GATEWAY_SECRET (ou, sans secret, aux hostnames *.pages.dev).
  if (url.pathname === '/.netlify/functions/_gateway') {
    const secret = String((context.env && context.env.GATEWAY_SECRET) || '');
    const allowed = secret
      ? timingSafeEq(url.searchParams.get('key'), secret)
      : /\.pages\.dev$/i.test(url.hostname);
    const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
    if (!allowed) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: jsonHeaders });
    let upstream = 'non testé';
    try {
      const r = await fetch(apiOrigin + '/.netlify/functions/proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"providers"}' });
      const t = await r.text();
      upstream = 'HTTP ' + r.status + ' — ' + t.slice(0, 160);
    } catch (e) { upstream = 'injoignable : ' + (e && e.message || e); }
    return new Response(JSON.stringify({ ok: true, site: url.origin, cibleNetlify: apiOrigin, choisiPar: source, reponseDeLaCible: upstream }, null, 2), { status: 200, headers: jsonHeaders });
  }

  const target = apiOrigin + url.pathname + url.search;
  const headers = new Headers(context.request.headers);
  headers.delete('host');
  const ip = context.request.headers.get('CF-Connecting-IP');
  if (ip) headers.set('x-forwarded-for', ip);
  // Preuve que x-forwarded-for vient bien de cette passerelle (voir clientIp dans _security.js).
  // Définir GATEWAY_SECRET avec la même valeur côté Cloudflare et côté Netlify.
  headers.delete('x-noria-gw');
  if (context.env && context.env.GATEWAY_SECRET) headers.set('x-noria-gw', String(context.env.GATEWAY_SECRET));

  const method = context.request.method;
  const hasBody = method !== 'GET' && method !== 'HEAD';
  try {
    const res = await fetch(target, {
      method,
      headers,
      body: hasBody ? context.request.body : undefined,
      redirect: 'manual',
    });
    const out = new Headers(res.headers);
    // (l'origine du backend n'est plus divulguée dans chaque réponse)
    // Une page HTML renvoyée à la place d'un JSON signifie presque toujours : mauvais site Netlify ciblé.
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status === 404 && ct.includes('text/html')) {
      return new Response(JSON.stringify({ error: 'Fonction introuvable (404) sur le site Netlify ciblé. Vérifiez la variable API_ORIGIN de Cloudflare (voir /.netlify/functions/_gateway?key=...).' }), {
        status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Passerelle Netlify injoignable.' }), {
      status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
}
