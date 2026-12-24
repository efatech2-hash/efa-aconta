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
  PRO_MAX_ARTICLES,
  PRO_MAX_BOUTIQUES,
  PRO_MAX_EMPLOYEES,
} from '../src/lib/mesBoutiques';
import { PLAN_LIMITS as PRODUCT_PLAN_LIMITS } from '../src/lib/productStorage';
import {
  DEFAULT_SUBSCRIPTION_TARIFS,
  formatTarifFcfa,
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

console.log('=== TEST MODIFICATION 9 : LIMITES POPULAIRE / PRO + TARIFS ADMIN ===');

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

// 2. Populaire élargi : 150 articles, 7 vendeurs, 5 appareils, 1 boutique
const pop = getLimites('populaire');
assert.equal(pop.maxArticles, 150);
assert.equal(pop.maxVendeurs, 7);
assert.equal(pop.maxAppareils, 5);
assert.equal(pop.maxBoutiques, 1);
assert.equal(PLAN_CONFIGS.populaire.maxArticles, 150);
assert.equal(PLAN_CONFIGS.populaire.maxEmployes, 7);
assert.equal(PLAN_CONFIGS.populaire.maxAppareils, 5);
assert.equal(PLAN_CONFIGS.populaire.maxBoutiques, 1);
assert.equal(DEVICE_LIMITS.populaire, 5);
assert.equal(PRODUCT_PLAN_LIMITS.payant, 150);

// 3. Boutique Pro élargi : 600 articles, 15 vendeurs, 10 appareils, 3 boutiques
const pro = getLimites('pro');
assert.equal(pro.maxArticles, 600);
assert.equal(pro.maxVendeurs, 15);
assert.equal(pro.maxAppareils, 10);
assert.equal(pro.maxBoutiques, 3);
assert.equal(PLAN_CONFIGS.pro.maxArticles, 600);
assert.equal(PLAN_CONFIGS.pro.maxEmployes, 15);
assert.equal(PLAN_CONFIGS.pro.maxAppareils, 10);
assert.equal(PLAN_CONFIGS.pro.maxBoutiques, 3);
assert.equal(DEVICE_LIMITS.pro, 10);
assert.equal(PRO_MAX_ARTICLES, 600);
assert.equal(PRO_MAX_EMPLOYEES, 15);
assert.equal(PRO_MAX_BOUTIQUES, 3);
assert.equal(PRODUCT_PLAN_LIMITS.pro, 600);

// 4. Vérifications fonctionnelles articles / vendeurs / appareils + messages exacts
const patronPop = makePatron('populaire');
const patronPro = makePatron('pro');
const patronTrial = makePatron('trial');

// Populaire articles
assert.equal(canAddArticle(patronPop, 100), true, 'Populaire doit autoriser 101e article');
assert.equal(canAddArticle(patronPop, 149), true, 'Populaire doit autoriser 150e article');
assert.equal(canAddArticle(patronPop, 150), false, 'Populaire doit bloquer au 151e article');
const popArtBlocked = getArticleLimitInfo(patronPop, 150);
assert.equal(popArtBlocked.allowed, false);
assert.equal(
  popArtBlocked.message,
  "Tu as atteint la limite de 150 articles de l'abonnement Populaire. Passe en Pro pour aller jusqu'à 600 articles."
);

// Pro articles
assert.equal(canAddArticle(patronPro, 300), true, 'Pro doit autoriser 301e article');
assert.equal(canAddArticle(patronPro, 599), true, 'Pro doit autoriser 600e article');
assert.equal(canAddArticle(patronPro, 600), false, 'Pro doit bloquer au 601e article');
const proArtBlocked = getArticleLimitInfo(patronPro, 600);
assert.equal(proArtBlocked.allowed, false);
assert.equal(proArtBlocked.message, "Tu as atteint la limite de 600 articles de l'abonnement Pro.");

// Populaire vendeurs
assert.equal(canAddEmploye(patronPop, 3), true, 'Populaire doit autoriser 4e vendeur');
assert.equal(canAddEmploye(patronPop, 6), true, 'Populaire doit autoriser 7e vendeur');
assert.equal(canAddEmploye(patronPop, 7), false, 'Populaire doit bloquer au 8e vendeur');
const popEmpBlocked = getVendeurLimitInfo(patronPop, 7);
assert.equal(popEmpBlocked.allowed, false);
assert.equal(popEmpBlocked.message, "Tu as atteint la limite de 7 vendeurs de l'abonnement Populaire.");

// Pro vendeurs
assert.equal(canAddEmploye(patronPro, 10), true, 'Pro doit autoriser 11e vendeur');
assert.equal(canAddEmploye(patronPro, 14), true, 'Pro doit autoriser 15e vendeur');
assert.equal(canAddEmploye(patronPro, 15), false, 'Pro doit bloquer au 16e vendeur');
const proEmpBlocked = getVendeurLimitInfo(patronPro, 15);
assert.equal(proEmpBlocked.allowed, false);
assert.equal(proEmpBlocked.message, "Tu as atteint la limite de 15 vendeurs de l'abonnement Pro.");

// Appareils
assert.equal(canAddAppareil(patronTrial, 0), true);
assert.equal(canAddAppareil(patronTrial, 1), false);
assert.equal(canAddAppareil(patronPop, 4), true);
assert.equal(canAddAppareil(patronPop, 5), false);
assert.equal(canAddAppareil(patronPro, 9), true);
assert.equal(canAddAppareil(patronPro, 10), false);

// 5. Tarifs par défaut + validation + anti-NaN / anti-0F
assert.deepEqual(DEFAULT_SUBSCRIPTION_TARIFS, {
  populaire_mensuel: 1500,
  populaire_annuel: 16500,
  pro_3mois: 25000,
  pro_6mois: 50000,
  pro_1an: 90000,
});

const validUpdate = validateTarifsInput(
  {
    populaire_mensuel: '2000',
    populaire_annuel: '16500',
    pro_3mois: '25000',
    pro_6mois: '50000',
    pro_1an: '90000',
  },
  DEFAULT_SUBSCRIPTION_TARIFS
);
assert.equal(validUpdate.valid, true);
assert.equal(validUpdate.warnings.length, 0);
assert.equal(validUpdate.tarifs.populaire_mensuel, 2000);

const revertUpdate = validateTarifsInput(
  {
    populaire_mensuel: '1500',
    populaire_annuel: '16500',
    pro_3mois: '25000',
    pro_6mois: '50000',
    pro_1an: '90000',
  },
  validUpdate.tarifs
);
assert.equal(revertUpdate.valid, true);
assert.equal(revertUpdate.tarifs.populaire_mensuel, 1500);

const invalidUpdate = validateTarifsInput(
  {
    populaire_mensuel: '',
    populaire_annuel: '0',
    pro_3mois: '-500',
    pro_6mois: 'abc',
    pro_1an: 'NaN',
  },
  DEFAULT_SUBSCRIPTION_TARIFS
);
assert.equal(invalidUpdate.valid, false);
assert.equal(invalidUpdate.warnings.length, 5);
assert.equal(invalidUpdate.tarifs.populaire_mensuel, 1500);
assert.equal(invalidUpdate.tarifs.populaire_annuel, 16500);
assert.equal(invalidUpdate.tarifs.pro_3mois, 25000);
assert.equal(invalidUpdate.tarifs.pro_6mois, 50000);
assert.equal(invalidUpdate.tarifs.pro_1an, 90000);

const sanitized = sanitizeTarifsRow({
  populaire_mensuel: 0,
  populaire_annuel: NaN,
  pro_3mois: -100,
  pro_6mois: '',
  pro_1an: 'invalid',
});
assert.equal(sanitized.populaire_mensuel, 1500);
assert.equal(sanitized.populaire_annuel, 16500);
assert.equal(sanitized.pro_3mois, 25000);
assert.equal(sanitized.pro_6mois, 50000);
assert.equal(sanitized.pro_1an, 90000);
assert.match(formatTarifFcfa(1500), /1[\s\u00a0\u202f]500 F/);

// 6. Vérifications statiques : pas d'anciennes limites + sécurité RBAC / RLS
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

const sql = readRepo('supabase/migrations/20261224_000007_limits_and_tarifs.sql');
assert.equal(/ALTER TABLE\s+public\.subscriptions/i.test(sql), false, 'Aucun ALTER TABLE sur public.subscriptions ne doit rester');
assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.subscription_tarifs'));
assert.ok(sql.includes("to_regprocedure('public.resolve_patron_root_id(text,text)') IS NOT NULL"));
assert.ok(sql.includes("to_regprocedure('public.get_patron_effective_plan(text)') IS NOT NULL"));
assert.ok(sql.includes('FROM information_schema.columns'));
assert.ok(sql.includes("WHEN 'pro' THEN 600"));
assert.ok(sql.includes("WHEN 'populaire' THEN 150"));
assert.ok(sql.includes("WHEN 'pro' THEN 15"));
assert.ok(sql.includes("WHEN 'populaire' THEN 7"));
assert.ok(sql.includes('REVOKE ALL ON TABLE public.subscription_tarifs FROM anon, authenticated;'));
assert.ok(sql.includes('GRANT SELECT ON TABLE public.subscription_tarifs TO anon, authenticated;'));
assert.ok(sql.includes('GRANT ALL ON TABLE public.subscription_tarifs TO service_role;'));

console.log('✅ TOUS LES TESTS DE LA MODIFICATION 9 SONT PASSÉS AVEC SUCCÈS !');
