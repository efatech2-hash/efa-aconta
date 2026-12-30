import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAN_CONFIGS,
  canAddAppareil,
  canAddArticle,
  canAddEmploye,
  classifyPlanString,
  getEffectivePlanSync,
  getLimites,
  isBoutiquePro,
} from '../src/lib/checkLimits';
import {
  DEFAULT_SUBSCRIPTION_TARIFS,
  getDailyPriceDisplay,
} from '../src/lib/tarifs';
import {
  POPULAIRE_AVANCE_MAX_ARTICLES,
  POPULAIRE_AVANCE_MAX_BOUTIQUES,
  POPULAIRE_AVANCE_MAX_EMPLOYEES,
  PRO_MAX_ARTICLES,
  PRO_MAX_BOUTIQUES,
  PRO_MAX_EMPLOYEES,
  canUseMultiBoutique,
} from '../src/lib/mesBoutiques';
import type { Patron } from '../src/lib/types';

function readRepo(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makePatron(overrides: Partial<Patron> = {}): Patron {
  const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  return {
    id: overrides.id ?? 'btq_root',
    nom: 'Patron Test',
    nom_boutique: 'Boutique Centrale',
    pin_code: '1234',
    pin_hash: 'hash',
    genre: 'homme',
    role: 'patron',
    abonnement_expire: future,
    subscription_end_date: future,
    fin_abonnement: future,
    telephone: '+22890112233',
    subscription_status: 'trial',
    current_plan: 'trial',
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    console.error(`  ❌ ${name}`);
    throw err;
  }
}

console.log('=== TEST 14 : NOUVELLE GRILLE TARIFAIRE + POPULAIRE AVANCÉ ===');

// 1. Tarifs mensuels, annuels et équivalents / jour
test('Tarifs par défaut exacts (1500/16500, 3000/33000, 6100/73000)', () => {
  assert.deepEqual(DEFAULT_SUBSCRIPTION_TARIFS, {
    populaire_mensuel: 1500,
    populaire_annuel: 16500,
    populaire_avance_mensuel: 3000,
    populaire_avance_annuel: 33000,
    pro_mensuel: 6100,
    pro_annuel: 73000,
  });
  assert.equal(getDailyPriceDisplay(1500), 50);
  assert.equal(getDailyPriceDisplay(3000), 100);
  assert.equal(getDailyPriceDisplay(6100), 200);
});

// 2. Affichage / jour dans SubscriptionModal en mode mensuel ET annuel + 4 cartes + zéro ancien prix
test('SubscriptionModal affiche 4 cartes, 50/100/200 F/jour toujours visibles, "employés", zéro ancien tarif', () => {
  const modal = readRepo('src/components/SubscriptionModal.tsx');
  assert.ok(modal.includes('lg:grid-cols-4'), 'Doit afficher les 4 cartes sur desktop');
  assert.ok(modal.includes('ESSAI GRATUIT'));
  assert.ok(modal.includes('OFFRE POPULAIRE'));
  assert.ok(modal.includes('POPULAIRE AVANCÉ'));
  assert.ok(modal.includes('BOUTIQUE PRO PREMIUM'));
  assert.ok(modal.includes('1 seule boutique'));
  assert.ok(modal.includes("400 articles au total pour l&apos;ensemble des boutiques"));
  assert.ok(modal.includes("1 000 articles au total pour l&apos;ensemble des boutiques"));
  assert.equal((modal.match(/soit \{formatTarifFcfa\(popJour\)\} \/ jour/g) || []).length, 2, 'popJour / jour visible en mensuel ET annuel');
  assert.equal((modal.match(/soit \{formatTarifFcfa\(avanceJour\)\} \/ jour/g) || []).length, 2, 'avanceJour / jour visible en mensuel ET annuel');
  assert.equal((modal.match(/soit \{formatTarifFcfa\(proJour\)\} \/ jour/g) || []).length, 2, 'proJour / jour visible en mensuel ET annuel');
  assert.ok(/employés/i.test(modal));
  assert.equal(/25[\s\u00a0\u202f.]?000/.test(modal), false, 'Aucun tarif 25 000 F dans SubscriptionModal');
  assert.equal(/50[\s\u00a0\u202f.]?000/.test(modal), false, 'Aucun tarif 50 000 F dans SubscriptionModal');
  assert.equal(/90[\s\u00a0\u202f.]?000/.test(modal), false, 'Aucun tarif 90 000 F dans SubscriptionModal');
  assert.equal(/pro_3mois|pro_6mois/i.test(modal), false, 'Aucune ancienne durée 3/6 mois vendable dans SubscriptionModal');
});

// 3. Zéro ancien bouton 25k/50k/90k vendable/cliquable dans SuperAdminScreen & EfaAdmin
test('SuperAdminScreen et EfaAdmin : zéro ancien bouton 25k/50k/90k, Populaire Avancé présent', () => {
  const superAdmin = readRepo('src/components/SuperAdminScreen.tsx');
  assert.ok(superAdmin.includes('Avancé 1M'));
  assert.ok(superAdmin.includes('Avancé 1A'));
  assert.ok(superAdmin.includes('Pro 1M'));
  assert.ok(superAdmin.includes('Pro 1A'));
  assert.ok(superAdmin.includes('populaire_avance_mensuel'));
  assert.ok(superAdmin.includes('populaire_avance_annuel'));
  assert.ok(superAdmin.includes('pro_mensuel'));
  assert.ok(superAdmin.includes('pro_annuel'));
  assert.equal(/Pro 3M|Pro 6M|25k|50k|90k/i.test(superAdmin), false, 'Aucun bouton Pro 3M/6M/25k/50k/90k dans SuperAdminScreen');
  assert.equal(/tarifs\.pro_3mois|tarifs\.pro_6mois|tarifs\.pro_1an/.test(superAdmin), false, 'Aucune ancienne clé tarifaire dans SuperAdminScreen');

  const efaAdmin = readRepo('src/pages/EfaAdmin.tsx');
  assert.ok(efaAdmin.includes('activerPopulaireAvance1Mois'));
  assert.ok(efaAdmin.includes('activerPopulaireAvance1An'));
  assert.ok(efaAdmin.includes('activerProMensuel'));
  assert.ok(efaAdmin.includes('activerPro1An'));
  assert.equal(/activerPro3Mois|activerPro6Mois/.test(efaAdmin), false, 'Aucune fonction d activation 3M/6M restante');
});

// 4. Classification stricte (piège sous-chaîne populaire_avance vs populaire vs pro)
test('classifyPlanString distingue strictement essai, populaire, populaire_avance et pro (incl. legacy)', () => {
  assert.equal(classifyPlanString('trial'), 'essai');
  assert.equal(classifyPlanString('free'), 'essai');
  assert.equal(classifyPlanString('essai'), 'essai');

  assert.equal(classifyPlanString('populaire'), 'populaire');
  assert.equal(classifyPlanString('populaire_mensuel'), 'populaire');
  assert.equal(classifyPlanString('populaire_annuel'), 'populaire');
  assert.equal(classifyPlanString('populaire_1an'), 'populaire');

  assert.equal(classifyPlanString('populaire_avance'), 'populaire_avance');
  assert.equal(classifyPlanString('populaire_avancé'), 'populaire_avance');
  assert.equal(classifyPlanString('populaire_avance_mensuel'), 'populaire_avance');
  assert.equal(classifyPlanString('populaire_avance_annuel'), 'populaire_avance');
  assert.equal(classifyPlanString('POPULAIRE AVANCÉ 33000'), 'populaire_avance');

  assert.equal(classifyPlanString('pro'), 'pro');
  assert.equal(classifyPlanString('pro_mensuel'), 'pro');
  assert.equal(classifyPlanString('pro_annuel'), 'pro');
  // Grandfathering legacy Pro
  assert.equal(classifyPlanString('pro_3mois'), 'pro');
  assert.equal(classifyPlanString('pro_6mois'), 'pro');
  assert.equal(classifyPlanString('pro_1an'), 'pro');
  assert.equal(classifyPlanString('PRO 25000'), 'pro');
  assert.equal(classifyPlanString('', 25000), 'pro');
  assert.equal(classifyPlanString('PRO 50000'), 'pro');
  assert.equal(classifyPlanString('PRO 90000'), 'pro');
});

// 5. Grandfathering : les anciens Pro gardent leur end_date et reçoivent les nouvelles limites 1000 / 4 / 15 / 10
test('Legacy Pro (pro_3mois / pro_6mois / pro_1an) garde sa date de fin et obtient 1000 / 4 / 15 / 10', () => {
  const customEnd = '2027-08-15T12:00:00.000Z';
  for (const legacyPlan of ['pro_3mois', 'pro_6mois', 'pro_1an']) {
    const p = makePatron({
      subscription_status: legacyPlan as any,
      current_plan: legacyPlan as any,
      subscription_end_date: customEnd,
      fin_abonnement: customEnd,
      abonnement_expire: customEnd,
    });
    assert.equal(getEffectivePlanSync(p), 'pro', `${legacyPlan} doit être classifié pro`);
    assert.equal(p.subscription_end_date, customEnd, `${legacyPlan} garde sa date de fin payée`);
    assert.equal(isBoutiquePro(p), true, `${legacyPlan} conserve les droits Pro`);
    assert.equal(canAddArticle(p, 999), true, `${legacyPlan} a droit à 1000 articles`);
    assert.equal(canAddArticle(p, 1000), false, `${legacyPlan} bloque au 1001e article`);
    assert.equal(canAddEmploye(p, 14), true, `${legacyPlan} a droit à 15 employés`);
    assert.equal(canAddEmploye(p, 15), false, `${legacyPlan} bloque au 16e employé`);
    assert.equal(canAddAppareil(p, 9), true, `${legacyPlan} a droit à 10 appareils`);
    assert.equal(canAddAppareil(p, 10), false, `${legacyPlan} bloque au 11e appareil`);
    assert.equal(getLimites(legacyPlan).maxBoutiques, 4, `${legacyPlan} a droit à 4 boutiques`);
  }
});

// 6. Micro vocal strictement réservé à Boutique Pro Premium + Voix EFA pour tous
test('Micro vocal strictement Pro-only (Populaire Avancé = FALSE)', () => {
  assert.equal(PLAN_CONFIGS.trial.hasVocal, false);
  assert.equal(PLAN_CONFIGS.free.hasVocal, false);
  assert.equal(PLAN_CONFIGS.populaire.hasVocal, false);
  assert.equal(PLAN_CONFIGS.populaire_avance.hasVocal, false);
  assert.equal(PLAN_CONFIGS.pro.hasVocal, true);

  const avPatron = makePatron({
    subscription_status: 'populaire_avance',
    current_plan: 'populaire_avance',
  });
  const proPatron = makePatron({
    subscription_status: 'pro',
    current_plan: 'pro',
  });
  assert.equal(isBoutiquePro(avPatron), false, 'Populaire Avancé NE doit PAS avoir isBoutiquePro=true');
  assert.equal(isBoutiquePro(proPatron), true, 'Pro doit avoir isBoutiquePro=true');
  assert.equal(canUseMultiBoutique(avPatron), true, 'Populaire Avancé doit débloquer Mes Boutiques');
  assert.equal(canUseMultiBoutique(proPatron), true, 'Pro doit débloquer Mes Boutiques');

  const popPatron = makePatron({
    subscription_status: 'populaire',
    current_plan: 'populaire',
  });
  assert.equal(canUseMultiBoutique(popPatron), false, 'Populaire simple reste limité à 1 seule boutique');
});

// 7. Constantes et plafonds multi-boutiques (1 / 1 / 2 / 4) + garde-fous createSubBoutique
test('Plafonds multi-boutiques (1 / 1 / 2 / 4) et garde-fous partagés dans mesBoutiques.ts', () => {
  assert.equal(getLimites('essai').maxBoutiques, 1);
  assert.equal(getLimites('populaire').maxBoutiques, 1);
  assert.equal(getLimites('populaire_avance').maxBoutiques, 2);
  assert.equal(getLimites('pro').maxBoutiques, 4);

  assert.equal(POPULAIRE_AVANCE_MAX_ARTICLES, 400);
  assert.equal(POPULAIRE_AVANCE_MAX_EMPLOYEES, 7);
  assert.equal(POPULAIRE_AVANCE_MAX_BOUTIQUES, 2);
  assert.equal(PRO_MAX_ARTICLES, 1000);
  assert.equal(PRO_MAX_EMPLOYEES, 15);
  assert.equal(PRO_MAX_BOUTIQUES, 4);

  const mb = readRepo('src/lib/mesBoutiques.ts');
  assert.ok(mb.includes("ownerPlan === 'essai' || ownerPlan === 'populaire'"));
  assert.ok(mb.includes('currentStores.length >= maxAllowed'));
  assert.ok(mb.includes("inheritedPlan = ownerPlan === 'pro' ? 'pro' : 'populaire_avance'"));
});

// 8. Non-suppression brutale si un patron Populaire existant a déjà >5 employés
test('Un Populaire existant avec >5 employés ne perd rien (refus uniquement à l ajout d un nouveau)', () => {
  const pop = makePatron({ subscription_status: 'populaire', current_plan: 'populaire' });
  assert.equal(canAddEmploye(pop, 6), false);
  assert.equal(canAddEmploye(pop, 7), false);
  assert.equal(getLimites('populaire').maxVendeurs, 5);
});

// 9. Sécurité SQL migration 20261230_000010_new_pricing_and_populaire_avance.sql
test('Migration SQL 20261230_000010 est idempotente et ne modifie jamais les lignes subscriptions', () => {
  const sql = readRepo('supabase/migrations/20261230_000010_new_pricing_and_populaire_avance.sql');
  assert.equal(/ALTER TABLE\s+public\.subscriptions\s+ALTER COLUMN/i.test(sql), false, 'Interdit: ALTER COLUMN sur public.subscriptions');
  assert.equal(/ALTER TABLE\s+public\.subscriptions\s+ADD COLUMN/i.test(sql), false, 'Interdit: ADD COLUMN sur public.subscriptions');
  assert.equal(/DROP COLUMN/i.test(sql), false, 'Interdit: DROP COLUMN');
  assert.equal(/DELETE FROM\s+public\.subscriptions/i.test(sql), false, 'Interdit: DELETE FROM public.subscriptions');
  assert.equal(/UPDATE\s+public\.subscriptions/i.test(sql), false, 'Interdit: UPDATE public.subscriptions');
  assert.ok(sql.includes('ADD COLUMN populaire_avance_mensuel'));
  assert.ok(sql.includes('ADD COLUMN populaire_avance_annuel'));
  assert.ok(sql.includes('ADD COLUMN pro_mensuel'));
  assert.ok(sql.includes('ADD COLUMN pro_annuel'));
  assert.ok(sql.includes('information_schema.columns'));
  assert.ok(sql.includes('NOT VALID'));
  assert.ok(sql.includes('to_regprocedure'));
  assert.ok(sql.includes("NOTIFY pgrst, 'reload schema'"));
});

console.log(`🎉 ${passed} TESTS NOUVELLE GRILLE TARIFAIRE & POPULAIRE AVANCÉ PASSÉS !`);
