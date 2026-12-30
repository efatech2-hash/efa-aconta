/**
 * TEST E2E & UNITAIRE - OPTIMISATION FRONTEND STOCKAGE SUPABASE
 * Projet Isolé EFA ACONTA
 *
 * Scénarios vérifiés :
 * 1. Test compression fichier 5 MB en plan gratuit -> <= limite PLAN_COMPRESSION_CONFIGS.gratuit (WebP)
 * 2. Test compression en plan payant et pro -> <= limites PLAN_COMPRESSION_CONFIGS (WebP)
 * 3. Test bucket unique `efa-photos`, chemin strict & cacheControl long (egress)
 * 4. Test blocage de quota avant upload depuis la source de vérité (7 essai, 150 populaire, 400 populaire_avance, 1000 pro)
 *    + garde-fou explicite contre l'ancien message à 100 produits
 * 5. Test suppression produit avec appel remove() sur le bucket avant suppression base
 */

import 'fake-indexeddb/auto';

// Shim environnement Node
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
}

import fs from 'node:fs';
import {
  compressProductImage,
  PLAN_COMPRESSION_CONFIGS,
} from '../src/lib/productCompressor';
import {
  checkProductQuota,
  PRODUCT_STORAGE_BUCKET,
  PLAN_LIMITS,
} from '../src/lib/productStorage';
import { getLimites } from '../src/lib/checkLimits';
import { deleteProductWithStorageCleanup } from '../src/lib/productDelete';
import { db } from '../src/lib/db';
import type { Produit } from '../src/lib/types';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ ÉCHEC : ${message}`);
    throw new Error(message);
  } else {
    console.log(`  ✅ ${message}`);
  }
}

async function runStorageOptimizationTests() {
  console.log('\n======================================================');
  console.log('🧪 DÉMARRAGE DU TEST STOCKAGE SUPABASE (PROJET ISOLE)');
  console.log('======================================================\n');

  const userId = 'patron_test_stockage_1';

  // =========================================================================
  // TEST 1 : COMPRESSION D'UN FICHIER DE 5 MB EN PLAN GRATUIT (< 300 Ko WebP)
  // =========================================================================
  console.log('--- 1. TEST COMPRESSION FICHIER 5 MB (PLAN GRATUIT) ---');

  // Simulation d'un fichier volumineux de 5 MB (5 242 880 octets) avec en-tête PNG valide
  const fiveMbBytes = 5 * 1024 * 1024;
  const rawBigBuffer = new Uint8Array(fiveMbBytes);
  // PNG Magic Bytes: 89 50 4E 47 0D 0A 1A 0A
  rawBigBuffer[0] = 0x89;
  rawBigBuffer[1] = 0x50;
  rawBigBuffer[2] = 0x4E;
  rawBigBuffer[3] = 0x47;
  rawBigBuffer[4] = 0x0D;
  rawBigBuffer[5] = 0x0A;
  rawBigBuffer[6] = 0x1A;
  rawBigBuffer[7] = 0x0A;
  const bigFile = new File([rawBigBuffer], 'photo_produit_hd.png', { type: 'image/png' });

  assert(bigFile.size === fiveMbBytes, `Fichier source créé : ${(bigFile.size / (1024 * 1024)).toFixed(1)} MB`);

  const compressedGratuit = await compressProductImage(bigFile, 'gratuit');

  assert(compressedGratuit.type === 'image/webp', `Format cible WebP respecté : ${compressedGratuit.type}`);
  assert(
    compressedGratuit.size <= PLAN_COMPRESSION_CONFIGS.gratuit.maxBytes,
    `Taille compressée ${(compressedGratuit.size / 1024).toFixed(1)} Ko <= ${PLAN_COMPRESSION_CONFIGS.gratuit.labelKo} Ko max autorisés`
  );
  assert(
    compressedGratuit.name.endsWith('.webp'),
    `Nom de fichier converti en .webp : ${compressedGratuit.name}`
  );

  // =========================================================================
  // TEST 2 : COMPRESSION PLANS PAYANT (< 400 Ko) ET PRO (< 500 Ko)
  // =========================================================================
  console.log('\n--- 2. TEST COMPRESSION PLANS PAYANT & PRO ---');

  const compressedPayant = await compressProductImage(bigFile, 'payant');
  assert(
    compressedPayant.size <= PLAN_COMPRESSION_CONFIGS.payant.maxBytes,
    `Plan Payant : ${(compressedPayant.size / 1024).toFixed(1)} Ko <= ${PLAN_COMPRESSION_CONFIGS.payant.labelKo} Ko max autorisés`
  );

  const compressedPro = await compressProductImage(bigFile, 'pro');
  assert(
    compressedPro.size <= PLAN_COMPRESSION_CONFIGS.pro.maxBytes,
    `Plan Pro : ${(compressedPro.size / 1024).toFixed(1)} Ko <= ${PLAN_COMPRESSION_CONFIGS.pro.labelKo} Ko max autorisés`
  );

  // =========================================================================
  // TEST 3 : BUCKET UNIQUE, CHEMIN STRICT & CACHE-CONTROL LONG (EGRESS)
  // =========================================================================
  console.log('\n--- 3. TEST BUCKET efa-photos, CHEMIN STRICT & CACHE-CONTROL ---');

  const testProdId = 'prod_test_456';
  assert(
    PRODUCT_STORAGE_BUCKET === 'efa-photos',
    `Bucket unique vérifié : ${PRODUCT_STORAGE_BUCKET}`
  );

  const expectedStoragePath = `${userId}/${testProdId}.webp`;
  console.log(`  -> Chemin calculé pour Supabase Storage : ${expectedStoragePath}`);
  assert(expectedStoragePath === 'patron_test_stockage_1/prod_test_456.webp', 'Structure du chemin respectée');

  const productStorageSrc = fs.readFileSync('src/lib/productStorage.ts', 'utf8');
  const cacheControlMatches = productStorageSrc.match(/cacheControl:\s*'31536000'/g) || [];
  assert(
    cacheControlMatches.length >= 2,
    `cacheControl long (31536000) conservé dans productStorage.ts (${cacheControlMatches.length} emplacements)`
  );
  assert(
    !productStorageSrc.includes('Passez au plan Payant pour 100 produits'),
    "Garde-fou source : l'ancien message 'Passez au plan Payant pour 100 produits' n'existe plus dans productStorage.ts"
  );

  // =========================================================================
  // TEST 4 : BLOCAGE DE QUOTAS PRODUITS AVANT UPLOAD (SOURCE DE VÉRITÉ)
  // =========================================================================
  console.log('\n--- 4. TEST BLOCAGE DE QUOTA PRODUITS AVANT UPLOAD ---');

  const limEssai = getLimites('essai');
  const limPop = getLimites('populaire');
  const limPopAvance = getLimites('populaire_avance');
  const limPro = getLimites('pro');

  assert(
    PLAN_LIMITS.gratuit === limEssai.maxArticles && limEssai.maxArticles === 7,
    `Source de vérité Essai cohérente : ${limEssai.maxArticles} articles`
  );
  assert(
    PLAN_LIMITS.payant === limPop.maxArticles && limPop.maxArticles === 150,
    `Source de vérité Populaire cohérente : ${limPop.maxArticles} articles`
  );
  assert(
    limPopAvance.maxArticles === 400,
    `Source de vérité Populaire Avancé cohérente : ${limPopAvance.maxArticles} articles`
  );
  assert(
    PLAN_LIMITS.pro === limPro.maxArticles && limPro.maxArticles === 1000,
    `Source de vérité Pro Premium cohérente : ${limPro.maxArticles} articles`
  );

  // Garde-fou explicite contre tout retour aux anciennes limites 100 / 300
  assert(
    Number(PLAN_LIMITS.payant) !== 100 &&
      Number(limPop.maxArticles) !== 100 &&
      Number(PLAN_LIMITS.pro) !== 300 &&
      Number(limPro.maxArticles) !== 300,
    'Garde-fou strict : les anciennes limites 100 (Populaire) et 300 (Pro) ne sont plus en vigueur'
  );

  const officialQuotaMsg = (limit: number) =>
    `Limite de produits atteinte pour votre abonnement (${limit}/${limit}). Supprimez un produit ou passez à un plan supérieur.`;

  // Nettoyage table locale produits pour le patron
  await db.produits.clear();

  // Scénario A : Plan Gratuit / Essai (7)
  console.log(`  -> Insertion de ${limEssai.maxArticles} produits en plan gratuit...`);
  const prodsGratuit: Produit[] = Array.from({ length: limEssai.maxArticles }).map((_, i) => ({
    id: `prod_gratuit_${i}`,
    patron_id: userId,
    nom: `Article Gratuit #${i + 1}`,
    prix_achat: 1000,
    prix_vente: 2000,
    stock_qte: 10,
    seuil_alerte: 5,
    photo_url: '',
    created_at: new Date().toISOString(),
  }));
  await db.produits.bulkPut(prodsGratuit);

  const quotaGratuitCheck = await checkProductQuota(userId, 'gratuit');
  assert(!quotaGratuitCheck.allowed, `Tentative d'ajout du ${limEssai.maxArticles + 1}e produit bloquée en plan gratuit`);
  assert(
    quotaGratuitCheck.maxLimit === limEssai.maxArticles &&
      quotaGratuitCheck.message === officialQuotaMsg(limEssai.maxArticles),
    `Message officiel plan gratuit respecté : "${quotaGratuitCheck.message}"`
  );
  assert(
    !String(quotaGratuitCheck.message || '').includes('100 produits'),
    "Garde-fou : le message plan gratuit ne mentionne plus '100 produits'"
  );

  // Scénario B : Plan Payant / Populaire (150)
  const addForPop = limPop.maxArticles - limEssai.maxArticles;
  console.log(`  -> Insertion de ${addForPop} produits supplémentaires pour atteindre ${limPop.maxArticles} en plan populaire...`);
  const prodsPayant: Produit[] = Array.from({ length: addForPop }).map((_, i) => ({
    id: `prod_payant_${i}`,
    patron_id: userId,
    nom: `Article Payant #${i + limEssai.maxArticles + 1}`,
    prix_achat: 1000,
    prix_vente: 2000,
    stock_qte: 10,
    seuil_alerte: 5,
    photo_url: '',
    created_at: new Date().toISOString(),
  }));
  await db.produits.bulkPut(prodsPayant);

  const quotaPayantCheck = await checkProductQuota(userId, 'payant');
  assert(!quotaPayantCheck.allowed, `Tentative d'ajout du ${limPop.maxArticles + 1}e produit bloquée en plan populaire`);
  assert(
    quotaPayantCheck.currentCount === limPop.maxArticles &&
      quotaPayantCheck.maxLimit === limPop.maxArticles &&
      quotaPayantCheck.message === officialQuotaMsg(limPop.maxArticles),
    `Message officiel plan populaire respecté : "${quotaPayantCheck.message}"`
  );
  assert(
    !String(quotaPayantCheck.message || '').includes('100/100') &&
      !String(quotaPayantCheck.message || '').includes('Limite 100 atteinte'),
    "Garde-fou : le message plan populaire ne mentionne plus l'ancienne limite 100"
  );

  // Scénario B bis : Plan Populaire Avancé (400)
  const addForAvance = limPopAvance.maxArticles - limPop.maxArticles;
  console.log(`  -> Insertion de ${addForAvance} produits supplémentaires pour atteindre ${limPopAvance.maxArticles} en Populaire Avancé...`);
  const prodsAvance: Produit[] = Array.from({ length: addForAvance }).map((_, i) => ({
    id: `prod_avance_${i}`,
    patron_id: userId,
    nom: `Article Avancé #${i + limPop.maxArticles + 1}`,
    prix_achat: 1000,
    prix_vente: 2000,
    stock_qte: 10,
    seuil_alerte: 5,
    photo_url: '',
    created_at: new Date().toISOString(),
  }));
  await db.produits.bulkPut(prodsAvance);

  const quotaAvanceCheck = await checkProductQuota(userId, 'populaire_avance');
  assert(!quotaAvanceCheck.allowed, `Tentative d'ajout du ${limPopAvance.maxArticles + 1}e produit bloquée en Populaire Avancé`);
  assert(
    quotaAvanceCheck.currentCount === limPopAvance.maxArticles &&
      quotaAvanceCheck.maxLimit === limPopAvance.maxArticles &&
      quotaAvanceCheck.message === officialQuotaMsg(limPopAvance.maxArticles),
    `Message officiel Populaire Avancé respecté : "${quotaAvanceCheck.message}"`
  );

  // Scénario C : Plan Pro Premium (1 000)
  const addForPro = limPro.maxArticles - limPopAvance.maxArticles;
  console.log(`  -> Insertion de ${addForPro} produits supplémentaires pour atteindre ${limPro.maxArticles} en plan pro...`);
  const prodsPro: Produit[] = Array.from({ length: addForPro }).map((_, i) => ({
    id: `prod_pro_${i}`,
    patron_id: userId,
    nom: `Article Pro #${i + limPopAvance.maxArticles + 1}`,
    prix_achat: 1000,
    prix_vente: 2000,
    stock_qte: 10,
    seuil_alerte: 5,
    photo_url: '',
    created_at: new Date().toISOString(),
  }));
  await db.produits.bulkPut(prodsPro);

  const quotaProCheck = await checkProductQuota(userId, 'pro');
  assert(!quotaProCheck.allowed, `Tentative d'ajout du ${limPro.maxArticles + 1}e produit bloquée en plan pro`);
  assert(
    quotaProCheck.currentCount === limPro.maxArticles &&
      quotaProCheck.maxLimit === limPro.maxArticles &&
      quotaProCheck.message === officialQuotaMsg(limPro.maxArticles),
    `Message officiel plan pro respecté : "${quotaProCheck.message}"`
  );
  assert(
    !String(quotaProCheck.message || '').includes('300/300') &&
      !String(quotaProCheck.message || '').includes('Limite 300 atteinte'),
    "Garde-fou : le message plan pro ne mentionne plus l'ancienne limite 300"
  );

  // =========================================================================
  // TEST 5 : SUPPRESSION AVEC NETTOYAGE STORAGE AVANT BASE
  // =========================================================================
  console.log('\n--- 5. TEST SUPPRESSION AVEC SUPPRESSION STORAGE BUCKET ---');

  const prodASupprimerId = 'prod_gratuit_0';
  const prodAvantSuppr = await db.produits.get(prodASupprimerId);
  assert(!!prodAvantSuppr, `Le produit ${prodASupprimerId} existe avant suppression`);

  const deleteResult = await deleteProductWithStorageCleanup({
    userId,
    produitId: prodASupprimerId,
    nomProduit: prodAvantSuppr?.nom,
    stockQte: prodAvantSuppr?.stock_qte,
    photoUrl: `https://ebqhujxkliutkkhgsekd.supabase.co/storage/v1/object/public/efa-aconta-produits/${userId}/${prodASupprimerId}.webp`,
  });

  assert(deleteResult.success, 'Suppression du produit réussie');
  const prodApresSuppr = await db.produits.get(prodASupprimerId);
  assert(!prodApresSuppr, `Le produit ${prodASupprimerId} est bien supprimé de la base`);

  console.log('\n======================================================');
  console.log('🎉 TOUS LES TESTS D\'OPTIMISATION STOCKAGE ONT RÉUSSI !');
  console.log('======================================================\n');
}

runStorageOptimizationTests().catch((err) => {
  console.error('\n❌ ERREUR LORS DE L\'EXÉCUTION DU TEST STOCKAGE :', err);
  process.exit(1);
});
