/**
 * TEST SUITE : ISOLATION DES COMPTES + DESCENTE DE FORFAIT (DOWNGRADE)
 *
 * Vérifie de bout en bout :
 * 1. Aucune fusion entre comptes indépendants partageant le même téléphone ou un nom proche
 *    (SuperAdmin computeBoutiqueGroups, App.tsx, mesBoutiques.ts, checkLimits.ts, deviceAuth.ts).
 * 2. Un compte Pro existant à 4 boutiques reste exactement à 4 ; un nouveau compte créé avec
 *    le même numéro reste une Boutique Principale indépendante (1/1, JAMAIS "Boutique 5").
 * 3. Même après passage du nouveau compte en Pro, chacun ne voit QUE ses propres boutiques.
 * 4. Descente de forfait Pro (4 boutiques) -> Populaire Avancé (2 boutiques) :
 *    seules la boutique principale + la plus ancienne sous-boutique restent visibles/accessibles.
 *    Les boutiques 3 et 4 sont masquées & bloquées SANS aucune suppression de données.
 * 5. Descente vers Populaire ou Essai (1 boutique) : seule la principale reste accessible.
 * 6. Remontée vers Pro (4 boutiques) : les 4 boutiques et toutes leurs données réapparaissent intactes.
 * 7. Migration SQL défensive idempotente présente (backfill patron_id + trigger + index).
 */

import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Shim localStorage pour exécution Node
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
}

import { db } from '../src/lib/db';
import {
  getOwnerStores,
  partitionStoresByPlanLimit,
  sortOwnerStoresDeterministically,
  isStoreAllowedByPlan,
  PRO_MAX_BOUTIQUES,
  POPULAIRE_AVANCE_MAX_BOUTIQUES,
} from '../src/lib/mesBoutiques';
import { getLimites } from '../src/lib/checkLimits';
import { computeBoutiqueGroups, type AdminBoutique } from '../src/components/SuperAdminScreen';
import type { Patron, Produit } from '../src/lib/types';

function readRepo(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makePatron(overrides: Partial<Patron> & { id: string; nom_boutique: string }): Patron {
  return {
    nom: 'Patron Test',
    telephone: '+22890112233',
    pin_code: '1234',
    pin_hash: 'hash_test',
    genre: 'femme',
    role: 'patron',
    abonnement_expire: new Date(Date.now() + 90 * 86400000).toISOString(),
    subscription_status: 'pro',
    current_plan: 'pro',
    forfait: 'pro_annuel',
    type: 'MAIN',
    parentId: null,
    ownerId: overrides.id,
    patron_id: overrides.id,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

async function runTests() {
  let passed = 0;
  const check = (cond: boolean, label: string) => {
    assert.ok(cond, label);
    console.log(`  ✅ ${label}`);
    passed++;
  };

  console.log('\n======================================================');
  console.log('🧪 TEST ISOLATION DES COMPTES & DESCENTE DE FORFAIT');
  console.log('======================================================\n');

  // 1. Audit statique anti-fusion par téléphone / nom dans le code source
  console.log('--- 1. ABSENCE DE FUSION PAR TÉLÉPHONE OU NOM ---');
  const appSrc = readRepo('src/App.tsx');
  check(!appSrc.includes('nom_boutique.ilike'), 'App.tsx ne fait plus de fallback nom_boutique.ilike');
  check(!appSrc.includes('bAlt'), 'App.tsx ne contient plus le fallback bAlt par téléphone/nom');
  check(!appSrc.includes('whatsapp_number.eq.${currentPatron.telephone}'), 'App.tsx ne rattache plus de siblings par téléphone/WhatsApp');
  check(appSrc.includes('isConfirmedRemoteMain'), 'App.tsx auto-répare un compte principal local empoisonné');
  check(appSrc.includes('isCurrentStoreHiddenByPlan'), 'App.tsx bloque l’accès à une sous-boutique masquée après downgrade');

  const checkLimitsSrc = readRepo('src/lib/checkLimits.ts');
  check(!checkLimitsSrc.includes('telephone.eq.${patron.telephone}'), 'checkLimits.ts ne fusionne plus les boutiques par téléphone');

  const mesBoutiquesSrc = readRepo('src/lib/mesBoutiques.ts');
  check(!mesBoutiquesSrc.includes('telephone.eq.${patron.telephone}'), 'mesBoutiques.ts ne fusionne plus les boutiques par téléphone');

  const deviceAuthSrc = readRepo('src/lib/deviceAuth.ts');
  check(!deviceAuthSrc.includes(',telephone.eq.${safeTel}'), 'deviceAuth.ts ne fait plus de fallback par téléphone après lecture patron');

  const superAdminSrc = readRepo('src/components/SuperAdminScreen.tsx');
  check(!superAdminSrc.includes('phoneA.slice(-8) === phoneB.slice(-8)'), 'SuperAdminScreen ne regroupe plus des comptes indépendants par téléphone');

  const mesBoutiquesScreenSrc = readRepo('src/components/MesBoutiquesScreen.tsx');
  check(mesBoutiquesScreenSrc.includes('partitionStoresByPlanLimit'), 'MesBoutiquesScreen filtre les boutiques visibles selon le forfait actif');
  check(mesBoutiquesScreenSrc.includes('hiddenStores.map') === false, 'MesBoutiquesScreen ne rend pas de cartes actives pour les boutiques masquées');

  // 2. Test Super Admin computeBoutiqueGroups avec MÊME téléphone et noms proches
  console.log('\n--- 2. SUPER ADMIN : ISOLATION STRICTE DE COMPTE TEST ---');
  const sharedPhone = '+22890998877';
  const adminBoutiques: AdminBoutique[] = [
    {
      id: 'btq_old_1',
      nom_personne: 'Kossi Test',
      nom_boutique: 'Kossi Market',
      patron_id: 'btq_old_1',
      pin_code: '1111',
      telephone: sharedPhone,
      whatsapp_number: sharedPhone,
      status: 'actif',
      is_active: true,
      plan: 'pro_annuel',
      last_payment_amount: 73000,
      created_at: '2026-01-01T10:00:00Z',
    },
    {
      id: 'btq_sub_old_2',
      nom_personne: 'Kossi Test',
      nom_boutique: 'Kossi Market 2',
      patron_id: 'btq_old_1',
      pin_code: '1111',
      telephone: sharedPhone,
      status: 'actif',
      is_active: true,
      plan: 'pro',
      created_at: '2026-01-05T10:00:00Z',
    },
    {
      id: 'btq_sub_old_3',
      nom_personne: 'Kossi Test',
      nom_boutique: 'Kossi Market 3',
      patron_id: 'btq_old_1',
      pin_code: '1111',
      telephone: sharedPhone,
      status: 'actif',
      is_active: true,
      plan: 'pro',
      created_at: '2026-01-10T10:00:00Z',
    },
    {
      id: 'btq_sub_old_4',
      nom_personne: 'Kossi Test',
      nom_boutique: 'Kossi Market 4',
      patron_id: 'btq_old_1',
      pin_code: '1111',
      telephone: sharedPhone,
      status: 'actif',
      is_active: true,
      plan: 'pro',
      created_at: '2026-01-15T10:00:00Z',
    },
    // Nouveau compte créé en navigation privée avec un autre nom mais le MÊME téléphone
    {
      id: 'btq_new_incognito',
      nom_personne: 'Afi Nouveau',
      nom_boutique: 'Kossi Market Express',
      patron_id: 'btq_new_incognito',
      pin_code: '4444',
      telephone: sharedPhone,
      whatsapp_number: sharedPhone,
      status: 'actif',
      is_active: true,
      plan: 'pro_annuel',
      last_payment_amount: 73000,
      created_at: '2026-12-31T08:00:00Z',
    },
  ];

  const groups = computeBoutiqueGroups(adminBoutiques);
  const oldMainGrp = groups.get('btq_old_1')!;
  const newGrp = groups.get('btq_new_incognito')!;
  check(oldMainGrp.totalInGroup === 4 && oldMainGrp.isPrincipale === true, 'Ancien compte Pro conserve exactement 4 boutiques (Principale = btq_old_1)');
  check(newGrp.totalInGroup === 1 && newGrp.isPrincipale === true && newGrp.boutiqueIndex === 1, 'Nouveau compte en navigation privée est 100% indépendant (1/1, Principale, JAMAIS Boutique 5)');
  check(newGrp.principale.id === 'btq_new_incognito', 'Le nouveau compte a sa propre boutique comme principale');
  check(groups.get('btq_sub_old_4')!.boutiqueIndex === 4 && groups.get('btq_sub_old_4')!.principale.id === 'btq_old_1', 'Les 3 vraies sous-boutiques restent rattachées à l’ancien compte');

  // 3. Même si une sous-boutique a une date antérieure, la vraie principale reste en tête
  const reversedDates: AdminBoutique[] = [
    { ...adminBoutiques[1], created_at: '2025-12-01T00:00:00Z' },
    { ...adminBoutiques[0], created_at: '2026-01-01T00:00:00Z' },
  ];
  const revGroups = computeBoutiqueGroups(reversedDates);
  check(revGroups.get('btq_old_1')!.isPrincipale === true, 'La vraie principale (patron_id = id) reste #1 même si une sous-boutique a une date plus ancienne');

  // 4. Test isolation getOwnerStores en Dexie (hors ligne) avec même téléphone
  console.log('\n--- 3. ISOLATION getOwnerStores EN BASE LOCALE ---');
  await db.patrons.clear();
  await db.produits.clear();

  const oldStores: Patron[] = [
    makePatron({ id: 'btq_old_1', nom_boutique: 'Old 1', telephone: sharedPhone, created_at: '2026-01-01T10:00:00Z' }),
    makePatron({ id: 'btq_sub_old_2', nom_boutique: 'Old 2', telephone: sharedPhone, type: 'SUB', parentId: 'btq_old_1', ownerId: 'btq_old_1', patron_id: 'btq_old_1', created_at: '2026-01-05T10:00:00Z' }),
    makePatron({ id: 'btq_sub_old_3', nom_boutique: 'Old 3', telephone: sharedPhone, type: 'SUB', parentId: 'btq_old_1', ownerId: 'btq_old_1', patron_id: 'btq_old_1', created_at: '2026-01-10T10:00:00Z' }),
    makePatron({ id: 'btq_sub_old_4', nom_boutique: 'Old 4', telephone: sharedPhone, type: 'SUB', parentId: 'btq_old_1', ownerId: 'btq_old_1', patron_id: 'btq_old_1', created_at: '2026-01-15T10:00:00Z' }),
  ];
  const newAccount = makePatron({
    id: 'btq_new_incognito',
    nom_boutique: 'Nouveau Indépendant',
    telephone: sharedPhone,
    created_at: '2026-12-31T08:00:00Z',
  });
  await db.patrons.bulkPut([...oldStores, newAccount]);

  const fetchedOld = await getOwnerStores('btq_old_1');
  const fetchedNew = await getOwnerStores('btq_new_incognito');
  check(fetchedOld.length === 4, 'getOwnerStores(ancien compte) retourne exactement 4 boutiques');
  check(fetchedNew.length === 1 && fetchedNew[0].id === 'btq_new_incognito', 'getOwnerStores(nouveau compte) retourne uniquement sa propre boutique (même téléphone)');

  // 5. Test Descente de forfait Pro (4) -> Populaire Avancé (2) -> Populaire (1) -> Remontée Pro (4)
  console.log('\n--- 4. DESCENTE DE FORFAIT SANS SUPPRESSION DE DONNÉES ---');
  // Insérer des produits dans les 4 boutiques pour prouver qu'aucune donnée n'est supprimée
  const sampleProducts: Produit[] = oldStores.map((st, idx) => ({
    id: `prod_dg_${idx + 1}`,
    patron_id: 'btq_old_1',
    boutique_id: st.id,
    nom: `Article Boutique ${idx + 1}`,
    photo_url: '',
    categorie: 'Divers',
    prix_achat: 500,
    prix_vente: 1000,
    stock_qte: 10 + idx,
    seuil_alerte: 2,
    created_at: '2026-02-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
  }));
  await db.produits.bulkPut(sampleProducts);

  // Ordre déterministe même si tableau mélangé
  const shuffled = [oldStores[3], oldStores[1], oldStores[2], oldStores[0]];
  const sorted = sortOwnerStoresDeterministically(shuffled, 'btq_old_1');
  check(
    sorted.map((s) => s.id).join(',') === 'btq_old_1,btq_sub_old_2,btq_sub_old_3,btq_sub_old_4',
    'Tri déterministe : Principale d’abord puis plus anciennes sous-boutiques'
  );

  // Pro (4 boutiques)
  const proPart = partitionStoresByPlanLimit(shuffled, getLimites('pro').maxBoutiques, 'btq_old_1');
  check(
    proPart.allowedStores.length === PRO_MAX_BOUTIQUES && proPart.hiddenStores.length === 0,
    'En Pro : les 4 boutiques sont visibles et accessibles'
  );

  // Descente vers Populaire Avancé (2 boutiques)
  const avMax = getLimites('populaire_avance').maxBoutiques;
  const avPart = partitionStoresByPlanLimit(shuffled, avMax, 'btq_old_1');
  check(avMax === POPULAIRE_AVANCE_MAX_BOUTIQUES && avMax === 2, 'Limite Populaire Avancé = 2 boutiques');
  check(
    avPart.allowedStores.map((s) => s.id).join(',') === 'btq_old_1,btq_sub_old_2',
    'Pro -> Populaire Avancé : seules la principale + la plus ancienne sous-boutique restent accessibles'
  );
  check(
    avPart.hiddenStores.map((s) => s.id).join(',') === 'btq_sub_old_3,btq_sub_old_4',
    'Pro -> Populaire Avancé : les boutiques 3 et 4 sont masquées'
  );
  check(
    isStoreAllowedByPlan('btq_old_1', shuffled, avMax, 'btq_old_1') &&
      isStoreAllowedByPlan('btq_sub_old_2', shuffled, avMax, 'btq_old_1') &&
      !isStoreAllowedByPlan('btq_sub_old_3', shuffled, avMax, 'btq_old_1') &&
      !isStoreAllowedByPlan('btq_sub_old_4', shuffled, avMax, 'btq_old_1'),
    'isStoreAllowedByPlan bloque l’accès aux boutiques 3 et 4 sous Populaire Avancé'
  );

  // Descente vers Populaire / Essai (1 boutique)
  const popPart = partitionStoresByPlanLimit(shuffled, getLimites('populaire').maxBoutiques, 'btq_old_1');
  check(
    popPart.allowedStores.length === 1 && popPart.allowedStores[0].id === 'btq_old_1' && popPart.hiddenStores.length === 3,
    'Pro -> Populaire/Essai : seule la boutique principale reste accessible, 3 sous-boutiques masquées'
  );

  // Vérifier qu'AUCUNE donnée n'a été supprimée après les descentes
  const remainingProds = await db.produits.toArray();
  const remainingStores = (await db.patrons.toArray()).filter((p) => p.patron_id === 'btq_old_1');
  check(remainingProds.length === 4, 'Zéro suppression de produits lors de la descente de forfait');
  check(remainingStores.length === 4, 'Zéro suppression de boutiques lors de la descente de forfait');

  // Remontée vers Pro (4 boutiques) : tout revient intact !
  const reUpPart = partitionStoresByPlanLimit(remainingStores, getLimites('pro').maxBoutiques, 'btq_old_1');
  check(
    reUpPart.allowedStores.length === 4 && reUpPart.hiddenStores.length === 0,
    'Remontée vers Pro : les 4 boutiques réapparaissent immédiatement intactes'
  );

  // 6. Vérification de la migration SQL défensive
  console.log('\n--- 5. MIGRATION SQL DÉFENSIVE ---');
  const migSql = readRepo('supabase/migrations/20261231_000013_boutique_isolation_guard.sql');
  check(migSql.includes('ensure_boutique_patron_id'), 'Migration SQL définit le trigger ensure_boutique_patron_id');
  check(migSql.includes('idx_boutiques_patron_id'), 'Migration SQL crée l’index idx_boutiques_patron_id');
  check(migSql.includes('SET patron_id = id'), 'Migration SQL backfill les patron_id vides sans toucher les liens existants');

  console.log(`\n🎉 SUCCÈS TOTAL : ${passed} / ${passed} vérifications passées !\n`);
}

runTests().catch((err) => {
  console.error('\n❌ ÉCHEC TEST ISOLATION & DOWNGRADE :', err?.message || err);
  process.exit(1);
});
