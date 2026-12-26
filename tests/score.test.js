const assert = require('assert');
const { scoreRow, classify } = require('../public/score.js');
const one = { col: 'q1', good: ['Oui'] }, many = { col: 'q2', multi: true, good: ['a', 'b'], options: ['a', 'b', 'c'] };
assert.deepStrictEqual(scoreRow([one, many], { q1: 'oui', q2: 'B; a' }, false, true), { score: 2, max: 2 });
assert.deepStrictEqual(scoreRow([one, many], { q1: 'Je ne sais pas', q2: 'a;b;c' }, false, true), { score: 0, max: 2 });
assert.deepStrictEqual(scoreRow([many], { q2: 'a' }, true, true), { score: 2, max: 3 });
assert.strictEqual(scoreRow([one, many], { q1: '', q2: 'a' }, false, false).score, null);
assert.deepStrictEqual(scoreRow([{ ...one, group: 'G' }, { col: 'x', good: ['Non'], group: 'G' }], { q1: 'Oui', x: 'Oui' }, false, true), { score: 0, max: 1 });
assert.strictEqual(classify('imc', '25'), 'Surpoids');
assert.strictEqual(classify('gly', '7', 'mmol'), 'Évocatrice de diabète');
assert.strictEqual(classify('hdl', '0,45', 'gl', 'f'), 'Bas');
assert.strictEqual(classify('hdl', '0,45', 'gl', ''), null);
assert.strictEqual(classify('ct', '190', 'gl'), null);
console.log('score : OK');
const { byCuts, gridScore } = require('../public/score.js');
assert.strictEqual(byCuts('11', [11], ['Anémie', 'Normal']), 'Normal');
assert.strictEqual(gridScore(['a', 'b'], { a: 'Toujours', b: 'Toujours' }, { toujours: 2, jamais: 0 }, ['b']), 2);
assert.strictEqual(gridScore(['a'], { a: '' }, { toujours: 2 }, []), null);
console.log('nouvelles règles : OK');
const { clean } = require('../public/plan.js');
const meta = { S: { score: 'S', level: 'N', cols: ['Q1', 'Q2'] } };
assert.deepStrictEqual(clean('N', ['Age', 'S', 'Q1', 'N'], meta), ['Age']);
assert.deepStrictEqual(clean('Prise', ['Age', 'S', 'Q1', 'N'], meta), ['Age', 'N']);
assert.deepStrictEqual(clean('Prise', ['Q1', 'Q2'], meta), ['Q1', 'Q2']);
console.log('exclusions : OK');

// Choix de la figure
{
  const assert = require('assert');
  const { chartPlan, bins } = require('../public/plan.js');
  const rows = (...l) => l.map((x, i) => [x, i + 1, '0']);
  assert.strictEqual(chartPlan(rows('Non', 'Oui')).kind, 'donut');
  const age = chartPlan(rows('31 et plus', '< 20 ans', '20-30 ans'));
  assert.deepStrictEqual([age.kind, age.rows.map(r => r[0])], ['columns', ['< 20 ans', '20-30 ans', '31 et plus']]);
  assert.deepStrictEqual(chartPlan(rows('Supérieur', 'Aucun', 'Primaire')).rows.map(r => r[0]), ['Aucun', 'Primaire', 'Supérieur']);
  const radio = chartPlan(rows('Radio', 'Famille', 'Affiche'));
  assert.deepStrictEqual([radio.kind, radio.rows[0][0]], ['bars', 'Affiche']);
  const x = [18, 19, 22, 25.5, 31, 40, 64];
  assert.strictEqual(bins(x).reduce((a, b) => a + b.n, 0), x.length);
  console.log('figures : OK');
}

// Réponses écrites de plusieurs façons
{
  const assert = require('assert');
  const { variants } = require('../public/plan.js');
  assert.deepStrictEqual(variants(['oui', 'Oui', 'OUI', 'Non', 'non']).map, { oui: 'Oui', Oui: 'Oui', OUI: 'Oui', Non: 'Non', non: 'Non' });
  assert.strictEqual(variants(['Oui', 'Non', 'Oui']), null);
  console.log('variantes : OK');
}
