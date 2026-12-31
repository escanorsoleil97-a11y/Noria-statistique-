// Répartition des fournisseurs IA et plafonds de temps (aucun réseau).
const path = require('path');
for (const k of ['DEEPSEEK', 'GROQ', 'GEMINI']) process.env[k + '_KEY'] = 'test';
const { cappedCascade } = require(path.join(__dirname, '..', 'netlify', 'functions', '_aiProviders.js'));
const host = u => u.includes('googleapis') ? 'gemini' : u.includes('groq') ? 'groq' : 'deepseek';
let seen = [], slow = null, urls = [];
global.fetch = (url, opt) => new Promise((ok, no) => {
  const p = host(url); seen.push(p); urls.push(url);
  const body = p === 'gemini' ? { candidates: [{ content: { parts: [{ text: p }] } }] } : { choices: [{ message: { content: p } }] };
  const t = setTimeout(() => ok({ ok: true, json: async () => body }), p === slow ? 5000 : 5);
  opt.signal.addEventListener('abort', () => { clearTimeout(t); no(Object.assign(new Error('abort'), { name: 'AbortError' })); });
});
let ko = 0;
const check = (l, v) => { console.log((v ? 'PASS ' : 'FAIL ') + l); if (!v) ko++; };
const run = (order, s) => { seen = []; slow = s; return cappedCascade('x', { order, budgetMs: 3000, caps: [1000, 1000] }); };
(async () => {
  const V = ['gemini', 'groq', 'deepseek'], I = ['deepseek', 'groq', 'gemini'];
  check('variables : Gemini d’abord', (await run(V)).provider === 'gemini');
  check('variables : Gemini lent → Groq', (await run(V, 'gemini')).provider === 'groq');
  check('interprétations : DeepSeek d’abord', (await run(I)).provider === 'deepseek');
  check('interprétations : DeepSeek lent → Groq', (await run(I, 'deepseek')).provider === 'groq');
  check('clé Gemini absente de l’URL', urls.every(u => !u.includes('key=')));
  process.exit(ko ? 1 : 0);
})();
