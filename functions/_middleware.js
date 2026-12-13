// Cloudflare Pages Function : transmet /.netlify/functions/* vers Netlify côté serveur.
// Le navigateur ne contacte donc plus jamais *.netlify.app (utile quand ce domaine est bloqué).
//
// Quel site Netlify est appelé ? (par ordre de priorité)
//   1. la variable Cloudflare API_ORIGIN (Pages > Settings > Variables), ex. https://noria-statistique.netlify.app
//   2. le même nom de projet que le site Pages : noria-statistique.pages.dev -> noria-statistique.netlify.app
//   3. à défaut : DEFAULT_API_ORIGIN
// Diagnostic : ouvrez  https://VOTRE-SITE.pages.dev/.netlify/functions/_gateway  pour voir la cible réelle.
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
const BLOCKED_PATHS = /^\/(netlify\/|functions\/|scripts\/|firestore\.rules$|package(-lock)?\.json$|netlify\.toml$|_middleware\.js$|_routes\.json$|_headers$|_redirects$)/i;

export async function onRequest(context) {
  const url = new URL(context.request.url);
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch (_e) {}
  path = path.replace(/\/{2,}/g, '/');
  if (BLOCKED_PATHS.test(path)) {
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (!url.pathname.startsWith('/.netlify/functions/')) return context.next();

  const { origin: apiOrigin, source } = resolveApiOrigin(context.env, url.hostname);

  // Page de diagnostic : indique vers quel site Netlify partent les appels et s'il répond.
  if (url.pathname === '/.netlify/functions/_gateway') {
    let upstream = 'non testé';
    try {
      const r = await fetch(apiOrigin + '/.netlify/functions/proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"providers"}' });
      const t = await r.text();
      upstream = 'HTTP ' + r.status + ' — ' + t.slice(0, 160);
    } catch (e) { upstream = 'injoignable : ' + (e && e.message || e); }
    return new Response(JSON.stringify({ site: url.origin, cibleNetlify: apiOrigin, choisiPar: source, reponseDeLaCible: upstream }, null, 2), {
      status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const target = apiOrigin + url.pathname + url.search;
  const headers = new Headers(context.request.headers);
  headers.delete('host');
  const ip = context.request.headers.get('CF-Connecting-IP');
  if (ip) headers.set('x-forwarded-for', ip);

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
    out.set('x-noria-gateway', apiOrigin);
    // Une page HTML renvoyée à la place d'un JSON signifie presque toujours : mauvais site Netlify ciblé.
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status === 404 && ct.includes('text/html')) {
      return new Response(JSON.stringify({ error: 'Fonction introuvable sur ' + apiOrigin + ' (404). Vérifiez la variable API_ORIGIN de Cloudflare : elle doit pointer vers le site Netlify de cette application.' }), {
        status: 502, headers: { 'Content-Type': 'application/json', 'x-noria-gateway': apiOrigin },
      });
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Passerelle Netlify injoignable (' + apiOrigin + ') : ' + (e && e.message || e) }), {
      status: 502, headers: { 'Content-Type': 'application/json', 'x-noria-gateway': apiOrigin },
    });
  }
}
