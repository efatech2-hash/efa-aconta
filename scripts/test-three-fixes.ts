import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeCreditSalePaidAmount } from '../src/lib/supabaseHelper';
import { PROFILE_PHOTOS_BUCKET } from '../src/lib/productStorage';
import { db } from '../src/lib/db';
import {
  getLimites,
  PLAN_CONFIGS,
  isBoutiquePro,
  canAddArticle,
  canAddVendeur,
  getActiveBoutiqueProductsCount,
  getTotalProductsCountByPatron,
  getTotalEmployesCountByPatron,
  checkCanAddProduct,
  checkCanAddEmploye,
  getArticleLimitMessage,
  getEmployeLimitMessage,
  getRemainingTrialDays,
  isSubscriptionExpired,
} from '../src/lib/checkLimits';
import {
  PRO_MAX_ARTICLES,
  PRO_MAX_BOUTIQUES,
  PRO_MAX_EMPLOYEES,
} from '../src/lib/mesBoutiques';
import { checkAndGiveReferralBonus, computePreservedParrainBonusUpdate } from '../src/lib/ambassadeur';
import { atomicDecrementProductStock } from '../src/lib/supabaseHelper';
import { COUNTRY_CODES, formatPhoneWithCountryCode, validatePhoneNumber } from '../src/lib/countryCodes';
import type { Patron } from '../src/lib/types';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
}

async function runTests() {
  console.log('🧪 Running verification checks for all fixes & existing invariants...');

  // 0. Invariants conservés (suppression crédit unique, logs_suppression, efa-photos, EmployeeId, upsertProduitSafely)
  assert.equal(
    computeCreditSalePaidAmount(
      { montant_total: 10000, reste_a_payer: 7000 },
      { montant_total: 10000, montant_paye: 3000, reste_a_payer: 7000 }
    ),
    3000
  );
  assert.equal(PROFILE_PHOTOS_BUCKET, 'efa-photos');

  const monArgentSrc = fs.readFileSync('src/components/MonArgentScreen.tsx', 'utf8');
  assert.ok(
    monArgentSrc.includes(".eq('id', targetCreditId)\n              .eq('boutique_id', currentBtqId)")
  );
  assert.ok(monArgentSrc.includes("'logs_suppression'") && monArgentSrc.includes('client_nom'));

  const addStockSrc = fs.readFileSync('src/components/AjouterStockScreen.tsx', 'utf8');
  assert.ok(addStockSrc.includes('upsertProduitSafely'));

  // 1. FIX 1 : Boutique sans photo (Paramètres, HeaderNav, HomeScreen)
  const settingsSrc = fs.readFileSync('src/components/SettingsModal.tsx', 'utf8');
  assert.equal(
    settingsSrc.includes('Photo de la boutique'),
    false,
    'SettingsModal must NOT have Photo de la boutique field'
  );
  assert.equal(
    settingsSrc.includes('handleSaveBoutiqueBloc'),
    true,
    'SettingsModal must keep handleSaveBoutiqueBloc + Modifier button'
  );
  assert.equal(
    settingsSrc.includes('boutiques.photo_devanture') || settingsSrc.includes('boutiquePhoto'),
    false,
    'SettingsModal must NOT contain boutique photo state or upload'
  );

  const headerSrc = fs.readFileSync('src/components/HeaderNav.tsx', 'utf8');
  assert.equal(
    headerSrc.includes('photo_devanture'),
    false,
    'HeaderNav must NOT fallback to boutique photo_devanture'
  );

  const homeSrc = fs.readFileSync('src/components/HomeScreen.tsx', 'utf8');
  assert.equal(
    homeSrc.includes('boutiquePhotoUrl') || homeSrc.includes('Photo de la boutique'),
    false,
    'HomeScreen must NOT render boutique photo'
  );

  // 2. FIX 2 : Limites exactes + règle dépassement strict + comptage boutique active sans supprimés + date_inscription
  const essaiLim = getLimites('essai');
  assert.deepEqual(
    {
      maxArticles: essaiLim.maxArticles,
      maxVendeurs: essaiLim.maxVendeurs,
      maxAppareils: essaiLim.maxAppareils,
      maxBoutiques: essaiLim.maxBoutiques,
    },
    {
      maxArticles: PLAN_CONFIGS.trial.maxArticles,
      maxVendeurs: PLAN_CONFIGS.trial.maxEmployes,
      maxAppareils: PLAN_CONFIGS.trial.maxAppareils,
      maxBoutiques: PLAN_CONFIGS.trial.maxBoutiques,
    }
  );
  assert.equal(essaiLim.maxArticles, 7);
  assert.equal(essaiLim.maxVendeurs, 1);
  assert.equal(essaiLim.maxAppareils, 1);
  assert.equal(essaiLim.maxBoutiques, 1);
  assert.equal(PLAN_CONFIGS.trial.hasVocal, false, 'Essai must NOT have micro vocal');

  const popLim = getLimites('populaire');
  assert.deepEqual(
    {
      maxArticles: popLim.maxArticles,
      maxVendeurs: popLim.maxVendeurs,
      maxAppareils: popLim.maxAppareils,
      maxBoutiques: popLim.maxBoutiques,
    },
    {
      maxArticles: PLAN_CONFIGS.populaire.maxArticles,
      maxVendeurs: PLAN_CONFIGS.populaire.maxEmployes,
      maxAppareils: PLAN_CONFIGS.populaire.maxAppareils,
      maxBoutiques: PLAN_CONFIGS.populaire.maxBoutiques,
    }
  );
  assert.equal(popLim.maxArticles, 150);
  assert.equal(popLim.maxVendeurs, 5);
  assert.equal(popLim.maxAppareils, 5);
  assert.equal(popLim.maxBoutiques, 1);
  assert.equal(PLAN_CONFIGS.populaire.hasVocal, false, 'Populaire must NOT have micro vocal');

  // Garde-fou strict contre tout retour aux anciennes limites Populaire 100 / 3 / 3
  assert.ok(
    Number(popLim.maxArticles) !== 100 &&
      Number(popLim.maxVendeurs) !== 3 &&
      Number(popLim.maxAppareils) !== 3,
    'Garde-fou strict : les anciennes limites Populaire (100 / 3 / 3) ne doivent plus revenir'
  );

  const popAvanceLim = getLimites('populaire_avance');
  assert.deepEqual(
    {
      maxArticles: popAvanceLim.maxArticles,
      maxVendeurs: popAvanceLim.maxVendeurs,
      maxAppareils: popAvanceLim.maxAppareils,
      maxBoutiques: popAvanceLim.maxBoutiques,
    },
    {
      maxArticles: PLAN_CONFIGS.populaire_avance.maxArticles,
      maxVendeurs: PLAN_CONFIGS.populaire_avance.maxEmployes,
      maxAppareils: PLAN_CONFIGS.populaire_avance.maxAppareils,
      maxBoutiques: PLAN_CONFIGS.populaire_avance.maxBoutiques,
    }
  );
  assert.equal(popAvanceLim.maxArticles, 400);
  assert.equal(popAvanceLim.maxVendeurs, 7);
  assert.equal(popAvanceLim.maxAppareils, 6);
  assert.equal(popAvanceLim.maxBoutiques, 2);
  assert.equal(PLAN_CONFIGS.populaire_avance.hasVocal, false, 'Populaire Avancé must NOT have micro vocal');

  const proLim = getLimites('pro');
  assert.deepEqual(
    {
      maxArticles: proLim.maxArticles,
      maxVendeurs: proLim.maxVendeurs,
      maxAppareils: proLim.maxAppareils,
      maxBoutiques: proLim.maxBoutiques,
    },
    {
      maxArticles: PRO_MAX_ARTICLES,
      maxVendeurs: PRO_MAX_EMPLOYEES,
      maxAppareils: PLAN_CONFIGS.pro.maxAppareils,
      maxBoutiques: PRO_MAX_BOUTIQUES,
    }
  );
  assert.equal(proLim.maxArticles, 1000);
  assert.equal(proLim.maxVendeurs, 15);
  assert.equal(proLim.maxAppareils, 10);
  assert.equal(proLim.maxBoutiques, 4);
  assert.equal(PLAN_CONFIGS.pro.hasVocal, true, 'Boutique Pro Premium MUST have micro vocal');

  // Garde-fou strict contre tout retour aux anciennes limites Pro 300 / 10 / 5 / 3
  assert.ok(
    Number(proLim.maxArticles) !== 300 &&
      Number(proLim.maxVendeurs) !== 10 &&
      Number(proLim.maxBoutiques) !== 3,
    'Garde-fou strict : les anciennes limites Pro (300 / 10 / 3) ne doivent plus revenir'
  );

  // Populaire & Populaire Avancé must NEVER be classified as Pro
  const popPatron: Patron = {
    id: 'btq_pop_1',
    nom: 'Aminata',
    nom_boutique: 'Boutique Pop',
    telephone: '+22890000001',
    pin_code: '1234',
    pin_hash: 'h',
    genre: 'femme',
    role: 'patron',
    abonnement_expire: new Date(Date.now() + 365 * 86400000).toISOString(),
    subscription_status: 'populaire',
    current_plan: 'populaire',
    created_at: new Date().toISOString(),
    date_inscription: new Date().toISOString(),
  };
  assert.equal(isBoutiquePro(popPatron), false, 'Populaire must NOT be treated as Pro');

  const popAvancePatron: Patron = {
    ...popPatron,
    id: 'btq_pop_avance_1',
    subscription_status: 'populaire_avance',
    current_plan: 'populaire_avance',
  };
  assert.equal(isBoutiquePro(popAvancePatron), false, 'Populaire Avancé must NOT be treated as Pro');

  // Strict blocking: 1..7 essai, 1..150 populaire, 1..400 populaire_avance, 1..1000 pro
  const essaiPatron: Patron = {
    ...popPatron,
    id: 'btq_essai_1',
    subscription_status: 'trial',
    current_plan: 'trial',
    date_inscription: new Date(Date.now() - 5 * 86400000).toISOString(),
  };
  assert.equal(canAddArticle(essaiPatron, 6), true, 'Essai: 7th article (count=6) MUST pass');
  assert.equal(canAddArticle(essaiPatron, 7), false, 'Essai: 8th article (count=7) MUST block');
  assert.equal(canAddVendeur(essaiPatron, 0), true, 'Essai: 1st vendeur (count=0) MUST pass');
  assert.equal(canAddVendeur(essaiPatron, 1), false, 'Essai: 2nd vendeur (count=1) MUST block');

  assert.equal(canAddArticle(popPatron, popLim.maxArticles - 1), true, `Populaire: ${popLim.maxArticles}th article MUST pass`);
  assert.equal(canAddArticle(popPatron, popLim.maxArticles), false, `Populaire: ${popLim.maxArticles + 1}st article MUST block`);
  assert.equal(canAddVendeur(popPatron, popLim.maxVendeurs - 1), true, `Populaire: ${popLim.maxVendeurs}th vendeur MUST pass`);
  assert.equal(canAddVendeur(popPatron, popLim.maxVendeurs), false, `Populaire: ${popLim.maxVendeurs + 1}th vendeur MUST block`);

  assert.equal(canAddArticle(popAvancePatron, popAvanceLim.maxArticles - 1), true, `Populaire Avancé: ${popAvanceLim.maxArticles}th article MUST pass`);
  assert.equal(canAddArticle(popAvancePatron, popAvanceLim.maxArticles), false, `Populaire Avancé: ${popAvanceLim.maxArticles + 1}st article MUST block`);
  assert.equal(canAddVendeur(popAvancePatron, popAvanceLim.maxVendeurs - 1), true, `Populaire Avancé: ${popAvanceLim.maxVendeurs}th vendeur MUST pass`);
  assert.equal(canAddVendeur(popAvancePatron, popAvanceLim.maxVendeurs), false, `Populaire Avancé: ${popAvanceLim.maxVendeurs + 1}th vendeur MUST block`);

  const proPatron: Patron = {
    ...popPatron,
    id: 'btq_pro_1',
    subscription_status: 'pro',
    current_plan: 'pro',
    isProActive: true,
  };
  assert.equal(canAddArticle(proPatron, proLim.maxArticles - 1), true, `Pro: ${proLim.maxArticles}th article MUST pass`);
  assert.equal(canAddArticle(proPatron, proLim.maxArticles), false, `Pro: ${proLim.maxArticles + 1}st article MUST block`);
  assert.equal(canAddVendeur(proPatron, proLim.maxVendeurs - 1), true, `Pro: ${proLim.maxVendeurs}th vendeur MUST pass`);
  assert.equal(canAddVendeur(proPatron, proLim.maxVendeurs), false, `Pro: ${proLim.maxVendeurs + 1}th vendeur MUST block`);

  // Trial days calculated strictly from patrons.date_inscription (21 days), NOT secondary boutique created_at
  const subTrialPatron: Patron = {
    ...essaiPatron,
    id: 'btq_sub_should_use_main_date',
    parentId: 'btq_essai_1',
    type: 'SUB',
    date_inscription: new Date(Date.now() - 22 * 86400000).toISOString(), // inscribed 22 days ago => expired!
    created_at: new Date().toISOString(), // sub created today
  };
  assert.equal(getRemainingTrialDays(subTrialPatron), 0, 'Trial must expire after 21d from patrons.date_inscription');
  assert.equal(isSubscriptionExpired(subTrialPatron), true, 'Trial past 21d from date_inscription must be expired');

  // Product counting strictly scoped to active boutique & excluding deleted
  await db.produits.clear();
  localStorage.clear();
  localStorage.setItem('efa_device_boutique', JSON.stringify(essaiPatron));
  await db.produits.bulkPut([
    { id: 'p1', patron_id: essaiPatron.id, boutique_id: essaiPatron.id, nom: 'A1', photo_url: '', categorie: 'Cat', prix_vente: 100, prix_achat: 50, stock_qte: 1, seuil_alerte: 1, created_at: new Date().toISOString() },
    { id: 'p2_del', patron_id: essaiPatron.id, boutique_id: essaiPatron.id, nom: 'A2', photo_url: '', categorie: 'Cat', prix_vente: 100, prix_achat: 50, stock_qte: 1, seuil_alerte: 1, status: 'deleted', created_at: new Date().toISOString() },
    { id: 'p3_isdel', patron_id: essaiPatron.id, boutique_id: essaiPatron.id, nom: 'A3', photo_url: '', categorie: 'Cat', prix_vente: 100, prix_achat: 50, stock_qte: 1, seuil_alerte: 1, is_deleted: true, created_at: new Date().toISOString() },
    { id: 'p4_other', patron_id: essaiPatron.id, boutique_id: 'btq_sub_other', nom: 'A4', photo_url: '', categorie: 'Cat', prix_vente: 100, prix_achat: 50, stock_qte: 1, seuil_alerte: 1, created_at: new Date().toISOString() },
  ]);
  const activeCount = await getActiveBoutiqueProductsCount(essaiPatron);
  assert.equal(activeCount, 1, 'Must count ONLY active non-deleted products of current active boutique');

  // 3. FIX 3 : Parrainage (1 seule fois par patron principal, jamais pour btq_sub_)
  const subBonusAttempt = await checkAndGiveReferralBonus({
    id: 'btq_sub_999',
    plan: 'pro_annuel',
    last_payment_amount: 90000,
    duration_days: 365,
    referred_by: 'EFA-PARR1',
  });
  assert.equal(subBonusAttempt.success, false, 'Secondary boutique btq_sub_ must NEVER grant referral bonus');

  const ambSrc = fs.readFileSync('src/lib/ambassadeur.ts', 'utf8');
  assert.ok(
    ambSrc.includes("mainFilleulId.startsWith('btq_sub_')") &&
      ambSrc.includes("supabase.rpc('reward_referral_bonus'") &&
      ambSrc.includes('mainFilleulId') &&
      ambSrc.includes('filleul.referral_bonus_given === true'),
    'ambassadeur.ts must enforce main patron ID only and delegate deduplication atomically to reward_referral_bonus RPC'
  );

  // 4. FIX 4-POINTS : Inscription Photo Patron + Genre + Indicatifs WhatsApp + Paramètres Boutique Nom+Modifier
  const welcomeSrc = fs.readFileSync('src/components/WelcomeAuthScreen.tsx', 'utf8');
  assert.ok(
    welcomeSrc.includes('Télécharger') &&
      welcomeSrc.includes('Prendre photo') &&
      welcomeSrc.includes('pickPhotoFromGallery') &&
      welcomeSrc.includes('takePhotoFromCamera'),
    'WelcomeAuthScreen must have Photo patron with Télécharger + Prendre photo buttons using employee method'
  );
  assert.ok(
    welcomeSrc.includes('COUNTRY_CODES') && welcomeSrc.includes("'+228'"),
    'WelcomeAuthScreen must render WhatsApp country dropdown defaulting to +228'
  );

  const requiredCodes = ['+228', '+225', '+229', '+233', '+234', '+221', '+33', '+1'];
  for (const code of requiredCodes) {
    assert.ok(
      COUNTRY_CODES.some((c) => c.code === code),
      `COUNTRY_CODES must include ${code}`
    );
  }
  assert.equal(COUNTRY_CODES[0].code, '+228', '+228 must be first/default country code');

  const fmt1 = formatPhoneWithCountryCode('90123456', '+234');
  assert.equal(fmt1.full, '+23490123456');
  assert.equal(fmt1.localDigits, '90123456');
  assert.equal(fmt1.country, '+234');

  const fmt2 = formatPhoneWithCountryCode('+228 90 12 34 56', '+228');
  assert.equal(fmt2.full, '+22890123456');
  assert.equal(fmt2.localDigits, '90123456');
  assert.equal(validatePhoneNumber('90 12 34 56', '+228'), true);

  assert.ok(
    homeSrc.includes("'Bienvenue Patron'") && homeSrc.includes("'Bienvenue Patronne'"),
    'HomeScreen must compute Bienvenue Patron / Bienvenue Patronne dynamically from genre'
  );
  assert.ok(
    headerSrc.includes("'Bienvenue Patron'") && headerSrc.includes("'Bienvenue Patronne'"),
    'HeaderNav must compute Bienvenue Patron / Bienvenue Patronne dynamically from genre'
  );

  const deviceAuthSrc = fs.readFileSync('src/lib/deviceAuth.ts', 'utf8');
  assert.ok(
    deviceAuthSrc.includes('uploadProfilePhoto') &&
      deviceAuthSrc.includes('photo_profil: uploadedPatronPhoto') &&
      deviceAuthSrc.includes('genre: finalGenre'),
    'deviceAuth.ts must upload patron photo and save photo_profil + genre into patrons'
  );

  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(
    appSrc.includes('remotePatron?.genre') && appSrc.includes('freshGenre'),
    'App.tsx loadDatabase must preserve patrons.genre cleanly'
  );

  // 5. NOUVEAUX 4 POINTS : Dashboard footer, Parrain seul +60j, Super Admin sans conversion POPULAIRE->PRO, Connexion responsive
  assert.ok(
    homeSrc.includes('EFA Aconta by') &&
      homeSrc.includes('EFA Technologie') &&
      homeSrc.includes('Donnez mon avis') &&
      homeSrc.includes('https://efa-technologie.vercel.app'),
    'HomeScreen footer must include EFA Aconta by EFA Technologie + Donnez mon avis linking to efa-technologie.vercel.app'
  );

  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  const sqlSrc = fs.readFileSync('supabase/migrations/20261112_000004_referral_parrain_only.sql', 'utf8');
  assert.equal(
    ambSrc.includes('filleulNewEnd') || serverSrc.includes('fNewEnd'),
    false,
    'ambassadeur.ts and server.ts must NEVER extend filleul expiration (+60j is parrain only)'
  );
  const sqlUnifiedRefSrc = fs.readFileSync('supabase/migrations/20261231_000014_referral_atomic_pending_and_unique.sql', 'utf8');
  assert.ok(
    ambSrc.includes(".from('parrainage')") &&
      ambSrc.includes("supabase.rpc('reward_referral_bonus'") &&
      serverSrc.includes("supabase.rpc('reward_referral_bonus'") &&
      sqlUnifiedRefSrc.includes('FROM public.parrainage') &&
      sqlUnifiedRefSrc.includes('WHERE filleul_id = target_filleul_id') &&
      sqlSrc.includes("LIKE 'btq_sub_%'") &&
      sqlUnifiedRefSrc.includes("LIKE 'btq_sub_%'"),
    'Referral bonus must delegate to atomic RPC that verifies parrainage WHERE filleul_id = target_filleul_id and excludes btq_sub_'
  );

  // PROLONGE must NEVER turn Populaire into Pro
  const prolongPatron: Patron = {
    ...popPatron,
    id: 'btq_prolong_1',
    subscription_status: 'populaire',
    current_plan: 'PROLONGE' as any,
    forfait: 'PROLONGE',
  };
  assert.equal(isBoutiquePro(prolongPatron), false, 'PROLONGE forfait must NEVER be classified as Pro');
  const prolongLim = getLimites('PROLONGE');
  assert.equal(prolongLim.plan, 'populaire', 'getLimites(PROLONGE) must resolve to populaire (150/5/5/1)');
  assert.deepEqual(
    {
      maxArticles: prolongLim.maxArticles,
      maxVendeurs: prolongLim.maxVendeurs,
      maxAppareils: prolongLim.maxAppareils,
      maxBoutiques: prolongLim.maxBoutiques,
    },
    { maxArticles: 150, maxVendeurs: 5, maxAppareils: 5, maxBoutiques: 1 }
  );
  assert.equal(serverSrc.includes("forfait: 'PROLONGE'") || fs.readFileSync('src/components/SuperAdminScreen.tsx', 'utf8').includes("plan: 'PROLONGE'") || fs.readFileSync('src/pages/EfaAdmin.tsx', 'utf8').includes("forfait: 'PROLONGE'"), false, 'Prolongation must preserve real plan instead of writing PROLONGE');

  const superAdminSrc = fs.readFileSync('src/components/SuperAdminScreen.tsx', 'utf8');
  assert.ok(
    superAdminSrc.includes("'populaire_mensuel'") &&
      superAdminSrc.includes("'populaire_annuel'") &&
      superAdminSrc.includes("'populaire_avance_mensuel'") &&
      superAdminSrc.includes("'populaire_avance_annuel'") &&
      superAdminSrc.includes("'pro_mensuel'") &&
      superAdminSrc.includes("'pro_annuel'"),
    'SuperAdmin must expose exact new plan keys (populaire, populaire_avance, pro mensuel/annuel)'
  );
  assert.equal(
    /Pro 3M|Pro 6M|25k|50k|90k|50\.000 F|90\.000 F|25\.000 F/i.test(superAdminSrc) ||
      /tarifs\.pro_3mois|tarifs\.pro_6mois|tarifs\.pro_1an/.test(superAdminSrc) ||
      /handleActivateBoutique\([\s\S]{0,200}'pro_(3mois|6mois)'/.test(superAdminSrc),
    false,
    'SuperAdmin must NOT expose legacy Pro 3M/6M activation buttons, old prices, or old tariff keys'
  );
  assert.ok(
    superAdminSrc.includes('PRO PREMIUM (Ancien)'),
    'SuperAdmin must still recognize grandfathered legacy Pro clients for display'
  );

  assert.ok(
    welcomeSrc.includes('min-h-[100dvh]') &&
      welcomeSrc.includes('overflow-x-hidden') &&
      welcomeSrc.includes('lg:grid-cols-12'),
    'WelcomeAuthScreen must have responsive mobile+desktop layout classes'
  );

  // 6. PWA INSTALLABLE + SECTION TÉLÉCHARGEMENT ACCUEIL + TWA PLAY STORE
  const manifest = JSON.parse(fs.readFileSync('public/manifest.json', 'utf8'));
  assert.equal(manifest.name, 'EFA Aconta');
  assert.equal(manifest.short_name, 'EFA Aconta');
  assert.equal(manifest.description, 'Application de gestion pour boutiques, artisans et commerçants');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.theme_color, '#1E3A8A');
  assert.equal(manifest.background_color, '#1E3A8A');

  const iconEntries: Array<{ src: string; sizes: string; purpose?: string }> = manifest.icons || [];
  assert.ok(iconEntries.some((i) => i.sizes === '192x192' && i.purpose === 'any'));
  assert.ok(iconEntries.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
  assert.ok(iconEntries.some((i) => i.sizes === '192x192' && i.purpose === 'maskable'));
  assert.ok(iconEntries.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  for (const i of iconEntries) {
    assert.ok(fs.existsSync(`public${i.src}`), `Icon file missing: public${i.src}`);
  }

  const swSrc = fs.readFileSync('public/sw.js', 'utf8');
  assert.ok(
    swSrc.includes('supabase.co') &&
      swSrc.includes("'/api/'") &&
      swSrc.includes("'/auth/'") &&
      swSrc.includes("req.method !== 'GET'"),
    'sw.js must never intercept Supabase, auth, API, or non-GET requests'
  );

  const assetLinks = JSON.parse(fs.readFileSync('public/.well-known/assetlinks.json', 'utf8'));
  assert.equal(assetLinks[0]?.target?.namespace, 'android_app');
  assert.equal(assetLinks[0]?.target?.package_name, 'com.efa.technologie.aconta');
  assert.ok(assetLinks[0]?.relation?.includes('delegate_permission/common.handle_all_urls'));

  const pwaHookSrc = fs.readFileSync('src/lib/usePWAInstall.ts', 'utf8');
  const pwaBtnSrc = fs.readFileSync('src/components/PWAInstallButton.tsx', 'utf8');
  assert.ok(pwaHookSrc.includes('beforeinstallprompt') && pwaHookSrc.includes('appinstalled'));
  assert.ok(pwaBtnSrc.includes("Installer l'application") && headerSrc.includes('PWAInstallButton'));
  assert.ok(
    welcomeSrc.includes("Télécharger l'application EFA Aconta") &&
      welcomeSrc.includes('Télécharger sur Google Play') &&
      welcomeSrc.includes("Installer l'application Web") &&
      !welcomeSrc.includes('APK direct') &&
      !welcomeSrc.includes('.apk'),
    'WelcomeAuthScreen must display Google Play + Web App download buttons and NEVER direct APK download'
  );

  // 7. BUG 1 : PARRAINAGE PRESERVE PLAN (POPULAIRE 365j+60j=425j / PRO 365j+60j=425j, JAMAIS essai 21j)
  const fixedNow = new Date('2026-01-01T00:00:00.000Z');
  const end365 = new Date(fixedNow.getTime() + 365 * 86400000).toISOString();

  // Cas 1A: Parrain Populaire (365j + 60j = 425j, garde populaire)
  const popBonus = computePreservedParrainBonusUpdate({
    boutiquesRow: { plan: 'populaire', subscription_end_date: end365 },
    patronsRow: { subscription_status: 'populaire', forfait: 'populaire' },
    now: fixedNow,
  });
  const popDays = Math.round((new Date(popBonus.newEndIso).getTime() - fixedNow.getTime()) / 86400000);
  assert.equal(popDays, 425, 'Parrain Populaire 365j + 60j MUST equal 425j');
  assert.equal(popBonus.preservedPlan, 'populaire', 'Parrain Populaire MUST keep plan = populaire');
  assert.equal(popBonus.preservedSubStatus, 'populaire');
  assert.equal(popBonus.isPopulaire, true);
  assert.equal(popBonus.isPro, false);

  // Cas 1B: Parrain Pro (365j + 60j = 425j, garde pro)
  const proBonus = computePreservedParrainBonusUpdate({
    boutiquesRow: { plan: 'pro_annuel', subscription_end_date: end365, last_payment_amount: 90000 },
    patronsRow: { subscription_status: 'pro', forfait: 'pro_annuel' },
    now: fixedNow,
  });
  const proDays = Math.round((new Date(proBonus.newEndIso).getTime() - fixedNow.getTime()) / 86400000);
  assert.equal(proDays, 425, 'Parrain Pro 365j + 60j MUST equal 425j');
  assert.equal(proBonus.preservedPlan, 'pro_annuel', 'Parrain Pro MUST keep its pro plan');
  assert.equal(proBonus.preservedSubStatus, 'pro');
  assert.equal(proBonus.isPro, true);
  assert.equal(proBonus.isPopulaire, false);

  // Cas 1C: Si `boutiques.plan` était vide/`essai` ou `profiles` matché sans `plan`, `patrons` a le vrai forfait `populaire` ou `pro` + date max
  const staleBtqPopBonus = computePreservedParrainBonusUpdate({
    boutiquesRow: { id: 'btq_x', referral_code: 'EFA-12345' }, // parrain venu de profiles ou plan null
    patronsRow: { plan: 'populaire', subscription_status: 'populaire', abonnement_expire: end365 },
    now: fixedNow,
  });
  const staleDays = Math.round((new Date(staleBtqPopBonus.newEndIso).getTime() - fixedNow.getTime()) / 86400000);
  assert.equal(staleDays, 425, 'Must pick max date from patrons.abonnement_expire + 60j = 425j');
  assert.equal(staleBtqPopBonus.preservedPlan, 'populaire', 'Must NEVER reset populaire to essai');
  assert.equal(staleBtqPopBonus.preservedSubStatus, 'populaire');

  const sqlFixSrc = fs.readFileSync('supabase/migrations/20261113_000001_fix_referral_preserve_plan_and_atomic_stock.sql', 'utf8');
  const sqlUnifiedSrc = fs.readFileSync('supabase/migrations/20261231_000014_referral_atomic_pending_and_unique.sql', 'utf8');
  assert.ok(
    sqlFixSrc.includes('p_preserved_plan') &&
      sqlFixSrc.includes('p_preserved_sub_status') &&
      sqlFixSrc.includes('decrement_product_stock') &&
      serverSrc.includes("supabase.rpc('reward_referral_bonus'") &&
      serverSrc.includes("supabase.rpc('unlock_pending_referral_bonuses'") &&
      sqlUnifiedSrc.includes('populaire_avance') &&
      sqlUnifiedSrc.indexOf("p_raw_plan LIKE '%populaire_avance%'") <
        sqlUnifiedSrc.indexOf("p_raw_plan LIKE '%populaire%'"),
    'SQL migrations and server.ts must delegate to atomic referral RPC and preserve populaire_avance before populaire'
  );

  // 8. BUG 2 : CAISSES BOUTIQUES PRO STRICTEMENT INDÉPENDANTES
  const vendreSrc = fs.readFileSync('src/components/VendreScreen.tsx', 'utf8');
  assert.equal(
    vendreSrc.includes('.eq(\'id\', mainPatronId)'),
    false,
    'VendreScreen MUST NEVER update mainPatronId solde during Boutique 2/3 sales'
  );
  assert.equal(
    monArgentSrc.includes('.eq(\'id\', resolvedMainId)'),
    false,
    'MonArgentScreen MUST NEVER update resolvedMainId solde during Boutique 2/3 expenses/repayments'
  );
  assert.ok(
    monArgentSrc.includes('remoteVentes !== null ? remoteVentes : localScopedVentes') &&
      monArgentSrc.includes('remoteCredits !== null ? remoteCredits : localScopedCredits') &&
      monArgentSrc.includes('remoteDepenses !== null ? remoteDepenses : localScopedDepenses'),
    'MonArgentScreen must use remote arrays even when empty ([]) and never fall back to mixed props'
  );
  const mesVentesSrc = fs.readFileSync('src/components/MesVentesScreen.tsx', 'utf8');
  assert.ok(
    mesVentesSrc.includes(".eq('boutique_id', activeBoutiqueId)") &&
      appSrc.includes('boutiqueId={getActiveBoutiqueId(patron)}'),
    'MesVentesScreen must strictly filter sales by active boutique_id'
  );
  const mesBtqSrc = fs.readFileSync('src/lib/mesBoutiques.ts', 'utf8');
  assert.ok(mesBtqSrc.includes('solde: 0'), 'createSubBoutique must initialize new store solde to 0');

  // 9. STOCK ATOMIQUE ANTI DOUBLE-VENTE SIMULTANÉE
  assert.ok(
    vendreSrc.includes('atomicDecrementProductStock') &&
      vendreSrc.includes('restoreProductStock') &&
      appSrc.includes('atomicDecrementProductStock'),
    'Both VendreScreen and App voice sales must reserve stock atomically'
  );

  // Simulation réelle de concurrence : 2 vendeurs vendent en même temps le DERNIER 1 article en stock (CAS fallback)
  let sharedRemoteStock = 1;
  let acontaMirrorStock = 1;
  const mockConcurrentSupabase = {
    from(table: string) {
      let filterId = '';
      let filterStock: number | null = null;
      let pendingUpdate: any = null;
      const chain: any = {
        select() {
          return chain;
        },
        update(vals: any) {
          pendingUpdate = vals;
          return chain;
        },
        eq(col: string, val: any) {
          if (col === 'id') filterId = val;
          if (col === 'stock_qte') filterStock = Number(val);
          return chain;
        },
        async maybeSingle() {
          await new Promise((r) => setTimeout(r, 15)); // Latence réseau simulée pour provoquer la course
          if (table === 'produits' && filterId === 'prod_race_1') {
            return { data: { id: 'prod_race_1', stock_qte: sharedRemoteStock, boutique_id: 'btq_sub_2' }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: any) {
          (async () => {
            if (pendingUpdate && table === 'produits') {
              await new Promise((r) => setTimeout(r, 15));
              if (filterStock === null || sharedRemoteStock === filterStock) {
                sharedRemoteStock = pendingUpdate.stock_qte;
                resolve({ data: [{ id: filterId, stock_qte: sharedRemoteStock }], error: null });
              } else {
                // Conflit CAS détecté : un autre vendeur a déjà pris le stock !
                resolve({ data: [], error: null });
              }
            } else if (pendingUpdate && table === 'aconta_produits') {
              acontaMirrorStock = pendingUpdate.stock_qte;
              resolve({ data: [{ id: filterId, stock_qte: acontaMirrorStock }], error: null });
            } else {
              resolve({ data: [], error: null });
            }
          })();
        },
      };
      return chain;
    },
  };

  await db.produits.put({
    id: 'prod_race_1',
    patron_id: 'btq_main',
    boutique_id: 'btq_sub_2',
    nom: 'Article Dernier',
    photo_url: '',
    prix_achat: 500,
    prix_vente: 1000,
    stock_qte: 1,
    seuil_alerte: 1,
    created_at: new Date().toISOString(),
  });

  const [seller1Res, seller2Res] = await Promise.all([
    atomicDecrementProductStock({
      productId: 'prod_race_1',
      boutiqueId: 'btq_sub_2',
      qty: 1,
      productName: 'Article Dernier',
      client: mockConcurrentSupabase,
    }),
    atomicDecrementProductStock({
      productId: 'prod_race_1',
      boutiqueId: 'btq_sub_2',
      qty: 1,
      productName: 'Article Dernier',
      client: mockConcurrentSupabase,
    }),
  ]);

  const successes = [seller1Res, seller2Res].filter((r) => r.success);
  const failures = [seller1Res, seller2Res].filter((r) => !r.success);
  assert.equal(successes.length, 1, 'Exactly ONE concurrent seller must succeed on last item');
  assert.equal(failures.length, 1, 'Exactly ONE concurrent seller must be rejected');
  assert.equal(sharedRemoteStock, 0, 'Final stock must be 0, never negative or double-sold');
  assert.equal(acontaMirrorStock, 0, 'aconta_produits mirror stock must also be 0');
  assert.equal(failures[0].availableStock, 0, 'Rejected seller must be told availableStock = 0');

  // Test aussi via le chemin RPC Postgres atomique
  let rpcStock = 1;
  const mockRpcSupabase = {
    async rpc(_fn: string, args: { p_qty: number }) {
      if (rpcStock >= args.p_qty) {
        rpcStock -= args.p_qty;
        return { data: { success: true, new_stock: rpcStock }, error: null };
      }
      return { data: { success: false, available_stock: rpcStock, error: 'Stock insuffisant' }, error: null };
    },
  };
  const [rpc1, rpc2] = await Promise.all([
    atomicDecrementProductStock({ productId: 'prod_race_1', boutiqueId: 'btq_sub_2', qty: 1, client: mockRpcSupabase }),
    atomicDecrementProductStock({ productId: 'prod_race_1', boutiqueId: 'btq_sub_2', qty: 1, client: mockRpcSupabase }),
  ]);
  assert.equal([rpc1, rpc2].filter((r) => r.success).length, 1, 'RPC atomic path: only 1 seller succeeds');
  assert.equal([rpc1, rpc2].filter((r) => !r.success).length, 1, 'RPC atomic path: 2nd seller rejected');
  assert.equal(rpcStock, 0);

  // 10. BUG 3 : LIMITES D'ABONNEMENT PARTAGÉES SUR TOUTES LES BOUTIQUES (PAR PATRON_ID, PAS PAR BOUTIQUE)
  await db.patrons.clear();
  await db.produits.clear();
  await db.employes.clear();

  const b3Main: Patron = {
    ...proPatron,
    id: 'btq_bug3_main',
    type: 'MAIN',
    parentId: null,
    ownerId: 'btq_bug3_main',
  };
  const b3Sub2: Patron = {
    ...proPatron,
    id: 'btq_sub_bug3_2',
    type: 'SUB',
    parentId: b3Main.id,
    ownerId: b3Main.id,
    patron_id: b3Main.id,
    isSubOfPro: true,
  };
  const b3Sub3: Patron = {
    ...proPatron,
    id: 'btq_sub_bug3_3',
    type: 'SUB',
    parentId: b3Main.id,
    ownerId: b3Main.id,
    patron_id: b3Main.id,
    isSubOfPro: true,
  };
  const b3Sub4: Patron = {
    ...proPatron,
    id: 'btq_sub_bug3_4',
    type: 'SUB',
    parentId: b3Main.id,
    ownerId: b3Main.id,
    patron_id: b3Main.id,
    isSubOfPro: true,
  };
  await db.patrons.bulkPut([b3Main, b3Sub2, b3Sub3, b3Sub4]);

  // Produits répartis sur 4 boutiques : 300 Main + 250 B2 + 250 B3 + 200 B4 = 1 000 actifs (+ 5 supprimés exclus)
  const makeProd = (id: string, btqId: string, status: 'active' | 'deleted' = 'active') => ({
    id,
    patron_id: b3Main.id,
    boutique_id: btqId,
    nom: id,
    photo_url: '',
    prix_achat: 100,
    prix_vente: 200,
    stock_qte: 5,
    seuil_alerte: 1,
    status,
    is_deleted: status === 'deleted',
    created_at: new Date().toISOString(),
  });
  await db.produits.bulkPut([
    ...Array.from({ length: 300 }, (_, i) => makeProd(`b3_m_${i}`, b3Main.id)),
    ...Array.from({ length: 250 }, (_, i) => makeProd(`b3_2_${i}`, b3Sub2.id)),
    ...Array.from({ length: 250 }, (_, i) => makeProd(`b3_3_${i}`, b3Sub3.id)),
    ...Array.from({ length: 200 }, (_, i) => makeProd(`b3_4_${i}`, b3Sub4.id)),
    ...Array.from({ length: 5 }, (_, i) => makeProd(`b3_del_${i}`, b3Main.id, 'deleted')),
  ]);

  assert.equal(await getTotalProductsCountByPatron(b3Main), PRO_MAX_ARTICLES, `Main must see cumulative total = ${PRO_MAX_ARTICLES}`);
  assert.equal(await getTotalProductsCountByPatron(b3Sub2), PRO_MAX_ARTICLES, `Sub2 must see cumulative total = ${PRO_MAX_ARTICLES}`);
  assert.equal(await getTotalProductsCountByPatron(b3Sub3), PRO_MAX_ARTICLES, `Sub3 must see cumulative total = ${PRO_MAX_ARTICLES}`);
  assert.equal(await getTotalProductsCountByPatron(b3Sub4), PRO_MAX_ARTICLES, `Sub4 must see cumulative total = ${PRO_MAX_ARTICLES}`);

  const checkProdMain = await checkCanAddProduct(b3Main);
  const checkProdSub2 = await checkCanAddProduct(b3Sub2);
  const checkProdSub3 = await checkCanAddProduct(b3Sub3);
  const checkProdSub4 = await checkCanAddProduct(b3Sub4);
  const expectedProdLimitMsg = getArticleLimitMessage('pro');
  assert.ok(
    expectedProdLimitMsg.includes('1 000') && !expectedProdLimitMsg.includes('300'),
    'Source de vérité message article Pro affiche 1 000 (et jamais 300)'
  );
  assert.equal(checkProdMain.allowed, false);
  assert.equal(checkProdSub2.allowed, false);
  assert.equal(checkProdSub3.allowed, false);
  assert.equal(checkProdSub4.allowed, false);
  assert.equal(checkProdSub2.message, expectedProdLimitMsg);

  // Ancien bug : surplus (1 200 produits) -> ne supprime rien, bloque jusqu'à repasser < 1 000
  await db.produits.bulkPut([
    ...Array.from({ length: 200 }, (_, i) => makeProd(`b3_old_surplus_${i}`, i < 100 ? b3Sub2.id : b3Sub3.id)),
  ]);
  const checkGrandfathered = await checkCanAddProduct(b3Main);
  assert.equal(checkGrandfathered.allowed, false, '1200 grandfathered products must block additions');
  assert.equal(checkGrandfathered.currentCount, 1200, 'No existing product should be deleted');
  assert.equal(checkGrandfathered.message, expectedProdLimitMsg);

  // Employés partagés : 4 Main + 4 B2 + 4 B3 + 3 B4 = 15 -> 16ème bloqué sur toutes les boutiques
  const makeEmp = (id: string, btqId: string, status: 'active' | 'deleted' = 'active') => ({
    id,
    patron_id: b3Main.id,
    boutique_id: btqId,
    nom: id,
    telephone: '+22890000000',
    pin_hash: 'h',
    genre: 'femme' as const,
    role: 'vendeuse' as const,
    status,
    is_deleted: status === 'deleted',
    is_active: true,
    created_at: new Date().toISOString(),
  });
  await db.employes.bulkPut([
    ...Array.from({ length: 4 }, (_, i) => makeEmp(`emp_m_${i}`, b3Main.id)),
    ...Array.from({ length: 4 }, (_, i) => makeEmp(`emp_2_${i}`, b3Sub2.id)),
    ...Array.from({ length: 4 }, (_, i) => makeEmp(`emp_3_${i}`, b3Sub3.id)),
    ...Array.from({ length: 3 }, (_, i) => makeEmp(`emp_4_${i}`, b3Sub4.id)),
    makeEmp('emp_del_1', b3Main.id, 'deleted'),
  ]);
  assert.equal(await getTotalEmployesCountByPatron(b3Main), PRO_MAX_EMPLOYEES);
  assert.equal(await getTotalEmployesCountByPatron(b3Sub4), PRO_MAX_EMPLOYEES);

  const checkEmpMain = await checkCanAddEmploye(b3Main);
  const checkEmpSub2 = await checkCanAddEmploye(b3Sub2);
  const checkEmpSub4 = await checkCanAddEmploye(b3Sub4);
  const expectedEmpLimitMsg = getEmployeLimitMessage('pro');
  assert.ok(
    expectedEmpLimitMsg.includes('15') && !expectedEmpLimitMsg.includes('10/10'),
    'Source de vérité message employé Pro affiche 15 (et jamais 10/10)'
  );
  assert.equal(checkEmpMain.allowed, false);
  assert.equal(checkEmpSub2.allowed, false);
  assert.equal(checkEmpSub4.allowed, false);
  assert.equal(checkEmpSub2.message, expectedEmpLimitMsg);

  // Vérifier présence garde vocale App.tsx + migration SQL Supabase
  assert.ok(appSrc.includes('checkCanAddProduct(patron)'), 'App.tsx voice produit must check shared patron quota');
  const sqlBug3Src = fs.readFileSync('supabase/migrations/20261113_000002_enforce_shared_patron_limits.sql', 'utf8');
  assert.ok(
    sqlBug3Src.includes('enforce_shared_patron_product_limit') &&
      sqlBug3Src.includes('enforce_shared_patron_employe_limit') &&
      sqlBug3Src.includes('trg_enforce_shared_patron_product_limit') &&
      sqlBug3Src.includes('trg_enforce_shared_patron_employe_limit'),
    'Supabase triggers must enforce shared patron limits on produits and employes'
  );

  console.log('✅ ALL VERIFICATION & REGRESSION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('❌ Test failure:', err);
  process.exit(1);
});
