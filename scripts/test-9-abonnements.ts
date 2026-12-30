import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAN_CONFIGS,
  canAddAppareil,
  canAddArticle,
  canAddEmploye,
  getArticleLimitInfo,
  getLimites,
  getVendeurLimitInfo,
} from '../src/lib/checkLimits';
import { DEVICE_LIMITS } from '../src/lib/deviceAuth';
import {
  POPULAIRE_AVANCE_MAX_ARTICLES,
  POPULAIRE_AVANCE_MAX_BOUTIQUES,
  POPULAIRE_AVANCE_MAX_EMPLOYEES,
  PRO_MAX_ARTICLES,
  PRO_MAX_BOUTIQUES,
  PRO_MAX_EMPLOYEES,
} from '../src/lib/mesBoutiques';
import { PLAN_LIMITS as PRODUCT_PLAN_LIMITS } from '../src/lib/productStorage';
import {
  DEFAULT_SUBSCRIPTION_TARIFS,
  formatTarifFcfa,
  getDailyPriceDisplay,
  sanitizeTarifsRow,
  validateTarifsInput,
} from '../src/lib/tarifs';
import type { Patron } from '../src/lib/types';

function makePatron(subscription_status: Patron['subscription_status']): Patron {
  const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  return {
    id: `patron_${subscription_status}`,
    nom: 'Test Patron',
    nom_boutique: 'Boutique Test',
    pin_code: '1234',
    pin_hash: 'test_hash',
    genre: 'homme',
    role: 'patron',
    abonnement_expire: future,
    telephone: '+22890000000',
    subscription_status,
    current_plan: subscription_status,
    subscription_end_date: future,
    fin_abonnement: future,
    created_at: new Date().toISOString(),
  };
}

function readRepo(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

console.log('=== TEST MODIFICATION 9 + NOUVELLE GRILLE TARIFAIRE & POPULAIRE AVANCÉ ===');

// 1. Gratuit / Essai INCHANGÉ
const essai = getLimites('essai');
assert.equal(essai.maxArticles, 7);
assert.equal(essai.maxVendeurs, 1);
assert.equal(essai.maxAppareils, 1);
assert.equal(essai.maxBoutiques, 1);
assert.equal(PLAN_CONFIGS.trial.maxArticles, 7);
assert.equal(PLAN_CONFIGS.trial.maxEmployes, 1);
assert.equal(PLAN_CONFIGS.trial.maxAppareils, 1);
assert.equal(PLAN_CONFIGS.free.maxArticles, 7);
assert.equal(PLAN_CONFIGS.free.maxEmployes, 1);
assert.equal(PLAN_CONFIGS.free.maxAppareils, 1);
assert.equal(PRODUCT_PLAN_LIMITS.gratuit, 7);

// 2. Populaire : 150 articles, 5 employés PIN, 5 appareils, 1 boutique
const pop = getLimites('populaire');
assert.equal(pop.maxArticles, 150);
assert.equal(pop.maxVendeurs, 5);
assert.equal(pop.maxAppareils, 5);
assert.equal(pop.maxBoutiques, 1);
assert.equal(PLAN_CONFIGS.populaire.maxArticles, 150);
assert.equal(PLAN_CONFIGS.populaire.maxEmployes, 5);
assert.equal(PLAN_CONFIGS.populaire.maxAppareils, 5);
assert.equal(PLAN_CONFIGS.populaire.maxBoutiques, 1);
assert.equal(DEVICE_LIMITS.populaire, 5);
assert.equal(PRODUCT_PLAN_LIMITS.payant, 150);

// 3. Populaire Avancé : 400 articles total, 7 employés PIN total, 6 appareils, 2 boutiques max
const popAv = getLimites('populaire_avance');
assert.equal(popAv.maxArticles, 400);
assert.equal(popAv.maxVendeurs, 7);
assert.equal(popAv.maxAppareils, 6);
assert.equal(popAv.maxBoutiques, 2);
assert.equal(PLAN_CONFIGS.populaire_avance.maxArticles, 400);
assert.equal(PLAN_CONFIGS.populaire_avance.maxEmployes, 7);
assert.equal(PLAN_CONFIGS.populaire_avance.maxAppareils, 6);
assert.equal(PLAN_CONFIGS.populaire_avance.maxBoutiques, 2);
assert.equal(PLAN_CONFIGS.populaire_avance.hasVocal, false);
assert.equal(DEVICE_LIMITS.populaire_avance, 6);
assert.equal(POPULAIRE_AVANCE_MAX_ARTICLES, 400);
assert.equal(POPULAIRE_AVANCE_MAX_EMPLOYEES, 7);
assert.equal(POPULAIRE_AVANCE_MAX_BOUTIQUES, 2);
assert.equal(getLimites('populaire_avance').maxArticles, 400);

// 4. Boutique Pro Premium : 1000 articles total, 15 employés PIN total, 10 appareils, 4 boutiques max
const pro = getLimites('pro');
assert.equal(pro.maxArticles, 1000);
assert.equal(pro.maxVendeurs, 15);
assert.equal(pro.maxAppareils, 10);
assert.equal(pro.maxBoutiques, 4);
assert.equal(PLAN_CONFIGS.pro.maxArticles, 1000);
assert.equal(PLAN_CONFIGS.pro.maxEmployes, 15);
assert.equal(PLAN_CONFIGS.pro.maxAppareils, 10);
assert.equal(PLAN_CONFIGS.pro.maxBoutiques, 4);
assert.equal(PLAN_CONFIGS.pro.hasVocal, true);
assert.equal(DEVICE_LIMITS.pro, 10);
assert.equal(PRO_MAX_ARTICLES, 1000);
assert.equal(PRO_MAX_EMPLOYEES, 15);
assert.equal(PRO_MAX_BOUTIQUES, 4);
assert.equal(PRODUCT_PLAN_LIMITS.pro, 1000);

// 5. Vérifications fonctionnelles articles / employés / appareils + messages clairs
const patronPop = makePatron('populaire');
const patronPopAv = makePatron('populaire_avance');
const patronPro = makePatron('pro');
const patronTrial = makePatron('trial');

// Populaire articles
assert.equal(canAddArticle(patronPop, 100), true, 'Populaire doit autoriser 101e article');
assert.equal(canAddArticle(patronPop, 149), true, 'Populaire doit autoriser 150e article');
assert.equal(canAddArticle(patronPop, 150), false, 'Populaire doit bloquer au 151e article');
const popArtBlocked = getArticleLimitInfo(patronPop, 150);
assert.equal(popArtBlocked.allowed, false);
assert.ok(popArtBlocked.message.includes('150 articles'));
assert.ok(popArtBlocked.message.includes('Populaire Avancé'));
assert.ok(popArtBlocked.message.includes('1 000'));

// Populaire Avancé articles
assert.equal(canAddArticle(patronPopAv, 399), true, 'Populaire Avancé doit autoriser 400e article');
assert.equal(canAddArticle(patronPopAv, 400), false, 'Populaire Avancé doit bloquer au 401e article');
const popAvArtBlocked = getArticleLimitInfo(patronPopAv, 400);
assert.equal(popAvArtBlocked.allowed, false);
assert.ok(popAvArtBlocked.message.includes('400 articles'));
assert.ok(popAvArtBlocked.message.includes('1 000'));

// Pro articles
assert.equal(canAddArticle(patronPro, 600), true, 'Pro doit autoriser 601e article');
assert.equal(canAddArticle(patronPro, 999), true, 'Pro doit autoriser 1000e article');
assert.equal(canAddArticle(patronPro, 1000), false, 'Pro doit bloquer au 1001e article');
const proArtBlocked = getArticleLimitInfo(patronPro, 1000);
assert.equal(proArtBlocked.allowed, false);
assert.ok(proArtBlocked.message.includes('1 000 articles'));

// Populaire employés
assert.equal(canAddEmploye(patronPop, 4), true, 'Populaire doit autoriser 5e employé');
assert.equal(canAddEmploye(patronPop, 5), false, 'Populaire doit bloquer au 6e employé');
const popEmpBlocked = getVendeurLimitInfo(patronPop, 5);
assert.equal(popEmpBlocked.allowed, false);
assert.ok(popEmpBlocked.message.includes('5 employés'));
assert.ok(!/vendeurs/i.test(popEmpBlocked.message));

// Populaire Avancé employés
assert.equal(canAddEmploye(patronPopAv, 6), true, 'Populaire Avancé doit autoriser 7e employé');
assert.equal(canAddEmploye(patronPopAv, 7), false, 'Populaire Avancé doit bloquer au 8e employé');
const popAvEmpBlocked = getVendeurLimitInfo(patronPopAv, 7);
assert.equal(popAvEmpBlocked.allowed, false);
assert.ok(popAvEmpBlocked.message.includes('7 employés'));

// Pro employés
assert.equal(canAddEmploye(patronPro, 10), true, 'Pro doit autoriser 11e employé');
assert.equal(canAddEmploye(patronPro, 14), true, 'Pro doit autoriser 15e employé');
assert.equal(canAddEmploye(patronPro, 15), false, 'Pro doit bloquer au 16e employé');
const proEmpBlocked = getVendeurLimitInfo(patronPro, 15);
assert.equal(proEmpBlocked.allowed, false);
assert.ok(proEmpBlocked.message.includes('15 employés'));

// Appareils
assert.equal(canAddAppareil(patronTrial, 0), true);
assert.equal(canAddAppareil(patronTrial, 1), false);
assert.equal(canAddAppareil(patronPop, 4), true);
assert.equal(canAddAppareil(patronPop, 5), false);
assert.equal(canAddAppareil(patronPopAv, 5), true);
assert.equal(canAddAppareil(patronPopAv, 6), false);
assert.equal(canAddAppareil(patronPro, 9), true);
assert.equal(canAddAppareil(patronPro, 10), false);

// 6. Tarifs par défaut (6 clés) + validation + anti-NaN / anti-0F + équivalent / jour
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

const validUpdate = validateTarifsInput(
  {
    populaire_mensuel: '2000',
    populaire_annuel: '16500',
    populaire_avance_mensuel: '3500',
    populaire_avance_annuel: '33000',
    pro_mensuel: '6100',
    pro_annuel: '73000',
  },
  DEFAULT_SUBSCRIPTION_TARIFS
);
assert.equal(validUpdate.valid, true);
assert.equal(validUpdate.warnings.length, 0);
assert.equal(validUpdate.tarifs.populaire_mensuel, 2000);
assert.equal(validUpdate.tarifs.populaire_avance_mensuel, 3500);

const invalidUpdate = validateTarifsInput(
  {
    populaire_mensuel: '',
    populaire_annuel: '0',
    populaire_avance_mensuel: '-500',
    populaire_avance_annuel: 'abc',
    pro_mensuel: 'NaN',
    pro_annuel: '0',
  },
  DEFAULT_SUBSCRIPTION_TARIFS
);
assert.equal(invalidUpdate.valid, false);
assert.equal(invalidUpdate.warnings.length, 6);
assert.deepEqual(invalidUpdate.tarifs, DEFAULT_SUBSCRIPTION_TARIFS);

const sanitized = sanitizeTarifsRow({
  populaire_mensuel: 0,
  populaire_annuel: NaN,
  populaire_avance_mensuel: -100,
  populaire_avance_annuel: '',
  pro_mensuel: 'invalid',
  pro_annuel: null,
});
assert.deepEqual(sanitized, {
  ...DEFAULT_SUBSCRIPTION_TARIFS,
  updated_at: null,
});
assert.match(formatTarifFcfa(1500), /1[\s\u00a0\u202f]500 F/);

// 7. Vérifications statiques : pas d'anciennes limites + sécurité RBAC / RLS
const uiFiles = [
  'src/components/SubscriptionModal.tsx',
  'src/components/MonAbonnementScreen.tsx',
  'src/components/MonAbonnementModal.tsx',
  'src/components/DeviceLimitModal.tsx',
  'src/components/EmployesScreen.tsx',
  'src/components/AjouterStockScreen.tsx',
  'src/components/StockScreen.tsx',
  'server.ts',
];

for (const file of uiFiles) {
  const content = readRepo(file);
  assert.equal(/100 articles max/i.test(content), false, `Ancienne limite 100 articles trouvée dans ${file}`);
  assert.equal(/300 articles max/i.test(content), false, `Ancienne limite 300 articles trouvée dans ${file}`);
  assert.equal(/limite de 100 articles/i.test(content), false, `Ancien message 100 articles trouvé dans ${file}`);
  assert.equal(/limite de 300 articles/i.test(content), false, `Ancien message 300 articles trouvé dans ${file}`);
  assert.equal(/limite de 3 vendeurs/i.test(content), false, `Ancien message 3 vendeurs trouvé dans ${file}`);
  assert.equal(/limite de 10 vendeurs/i.test(content), false, `Ancien message 10 vendeurs trouvé dans ${file}`);
  assert.equal(/limite de 3 appareils/i.test(content), false, `Ancien message 3 appareils trouvé dans ${file}`);
  assert.equal(/limite de 5 appareils connectés de l'abonnement Pro/i.test(content), false, `Ancien message 5 appareils Pro trouvé dans ${file}`);
}

const superAdmin = readRepo('src/components/SuperAdminScreen.tsx');
assert.ok(superAdmin.includes('Modifier les tarifs des abonnements'));
assert.ok(superAdmin.includes('Tarifs mis à jour.'));
assert.ok(superAdmin.includes("adminFetch('/api/admin/tarifs'"));

const apiAdmin = readRepo('api/admin/tarifs.ts');
assert.ok(apiAdmin.includes("decoded.role === 'super_admin'"));
assert.ok(apiAdmin.includes('SUPABASE_SERVICE_ROLE_KEY'));

const serverTs = readRepo('server.ts');
assert.ok(serverTs.includes("app.put('/api/admin/tarifs', requireAdminAuth"));
assert.ok(serverTs.includes("app.get('/api/tarifs'"));

const sql = readRepo('supabase/migrations/20261230_000010_new_pricing_and_populaire_avance.sql');
assert.equal(/ALTER TABLE\s+public\.subscriptions\s+(ALTER|ADD) COLUMN/i.test(sql), false, 'Aucun ALTER/ADD COLUMN sur public.subscriptions ne doit exister');
assert.ok(sql.includes('ADD COLUMN populaire_avance_mensuel'));
assert.ok(sql.includes('ADD COLUMN populaire_avance_annuel'));
assert.ok(sql.includes('ADD COLUMN pro_mensuel'));
assert.ok(sql.includes('ADD COLUMN pro_annuel'));
assert.ok(sql.includes('information_schema.columns'));
assert.ok(sql.includes('to_regprocedure'));
assert.ok(sql.includes("NOTIFY pgrst, 'reload schema'"));

console.log('✅ TOUS LES TESTS DE LA MODIFICATION 9 + NOUVELLE GRILLE SONT PASSÉS AVEC SUCCÈS !');
