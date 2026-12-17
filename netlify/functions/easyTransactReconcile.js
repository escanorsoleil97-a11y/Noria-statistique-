'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// Noria — tâche planifiée (Netlify Scheduled Function, toutes les 10 minutes,
// voir netlify.toml). Rattrape les paiements dont le navigateur a été fermé
// avant le retour, ceux dont le webhook n'est pas arrivé, expire les liens
// abandonnés (et libère les places de campagne), et rejoue les traitements
// annexes (parrainage, commission ambassadeur) restés en échec, re-vérifie les liens
// « expirés » jusqu'à 72 h (paiement tardif) et libère les réservations manuelles de
// campagne de groupe dont le délai (48 h) est dépassé.
// Budget : 15 s au total, 6 s maximum par appel à l'API (limite Netlify des fonctions planifiées : 30 s).
// ══════════════════════════════════════════════════════════════════════════════
const pay = require('./_payments');
const et = require('./_easytransact');

exports.handler = async () => {
  if (!et.isConfigured()) return { statusCode: 200, body: JSON.stringify({ ok: true, skipped: 'not_configured' }) };
  try {
    const stats = await pay.sweepAll(pay.getDb(), { budgetMs: 15000, perCallMs: 6000, max: 40 });
    console.log('[easyTransactReconcile]', JSON.stringify(stats));
    return { statusCode: 200, body: JSON.stringify({ ok: true, stats }) };
  } catch (e) {
    console.error('[easyTransactReconcile]', e);
    return { statusCode: 500, body: JSON.stringify({ ok: false }) };
  }
};
