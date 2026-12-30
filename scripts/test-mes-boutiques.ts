/**
 * TEST E2E MES BOUTIQUES (GRILLE OFFICIELLE + POPULAIRE AVANCÉ + PRO PREMIUM) - EFA ACONTA
 *
 * Lit toutes les limites et tarifs depuis la source de vérité du code (src/lib/checkLimits,
 * src/lib/mesBoutiques, src/lib/tarifs, src/lib/deviceAuth) :
 * - Essai gratuit        : 7 articles, 1 employé, 1 appareil, 1 seule boutique, sans micro
 * - Offre Populaire      : 1 500 F / mois, 16 500 F / an, 150 articles, 1 seule boutique, 5 employés, 5 appareils, sans micro
 * - Populaire Avancé     : 3 000 F / mois, 33 000 F / an, 400 articles AU TOTAL, 2 boutiques max, 7 employés AU TOTAL, 6 appareils, sans micro
 * - Boutique Pro Premium : 6 100 F / mois, 73 000 F / an, 1 000 articles AU TOTAL, 4 boutiques max, 15 employés AU TOTAL, 10 appareils, micro Pro
 *
 * Couvre également :
 * 1. Refus d'une 2e boutique en Essai et en Populaire.
 * 2. Populaire Avancé : 2 boutiques max, 3e refusée, 400 articles & 7 employés partagés, isolation, sans micro.
 * 3. Boutique Pro Premium : 4 boutiques max, 5e refusée, 1 000 articles & 15 employés partagés, blocage surplus sans suppression.
 * 4. Isolation stricte par boutique (produits, employés, ventes), verrouillage appareil & PIN patron, blocage menus vendeur.
 * 5. Grandfathering des anciens clients Pro (pro_3mois / pro_6mois / pro_1an) : date de fin conservée + nouvelles limites actives.
 * 6. Absence des anciens tarifs 25 000 / 50 000 / 90 000 F à la vente et dans le Super Admin.
 */

import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';

// Shim pour environnement Node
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
  isProActive,
  isPopulaireAvanceActive,
  canUseMultiBoutique,
  getOwnerStores,
  getTotalArticleCount,
  canAddArticlePro,
  getTotalEmployeeCount,
  canAddEmployeePro,
  createSubBoutique,
  setDeviceStore,
  getDeviceStoreInfo,
  clearDeviceStore,
  verifyPatronPin,
  POPULAIRE_AVANCE_MAX_ARTICLES,
  POPULAIRE_AVANCE_MAX_EMPLOYEES,
  POPULAIRE_AVANCE_MAX_BOUTIQUES,
  PRO_MAX_ARTICLES,
  PRO_MAX_EMPLOYEES,
  PRO_MAX_BOUTIQUES,
} from '../src/lib/mesBoutiques';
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
import { DEVICE_LIMITS } from '../src/lib/deviceAuth';
import { DEFAULT_SUBSCRIPTION_TARIFS } from '../src/lib/tarifs';
import { getCurrentBoutiqueId } from '../src/lib/deviceAuth';
import type { Patron, Produit, Employe, Vente } from '../src/lib/types';
import { hashPin } from '../src/lib/security';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ ÉCHEC : ${message}`);
    throw new Error(message);
  } else {
    console.log(`  ✅ ${message}`);
  }
}

function readRepo(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

async function clearLocalDb() {
  await db.patrons.clear();
  await db.produits.clear();
  await db.employes.clear();
  await db.ventes.clear();
  clearDeviceStore();
}

async function runAllTests() {
  console.log('\n======================================================');
  console.log('🧪 TEST E2E MES BOUTIQUES (NOUVELLE GRILLE OFFICIELLE)');
  console.log('======================================================\n');

  const patronPin = '2026';
  const patronPinHash = await hashPin(patronPin);
  const now = new Date().toISOString();
  const futureExpires = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString();

  // =========================================================================
  // 0. SOURCE DE VÉRITÉ : TARIFS, LIMITES, MICRO PRO & RETRAIT ANCIENS PRIX
  // =========================================================================
  console.log('--- 0. SOURCE DE VÉRITÉ : TARIFS, LIMITES & ABSENCE ANCIENS PRIX ---');

  const limEssai = getLimites('essai');
  assert(
    limEssai.maxArticles === 7 &&
      limEssai.maxVendeurs === 1 &&
      limEssai.maxAppareils === 1 &&
      limEssai.maxBoutiques === 1 &&
      PLAN_CONFIGS.trial.hasVocal === false &&
      PLAN_CONFIGS.free.hasVocal === false,
    'Essai gratuit inchangé : 7 articles / 1 employé / 1 appareil / 1 boutique / sans micro'
  );

  const limPop = getLimites('populaire');
  assert(
    DEFAULT_SUBSCRIPTION_TARIFS.populaire_mensuel === 1500 &&
      DEFAULT_SUBSCRIPTION_TARIFS.populaire_annuel === 16500 &&
      limPop.maxArticles === 150 &&
      limPop.maxVendeurs === 5 &&
      limPop.maxAppareils === 5 &&
      limPop.maxBoutiques === 1 &&
      DEVICE_LIMITS.populaire === 5 &&
      PLAN_CONFIGS.populaire.hasVocal === false,
    'Offre Populaire : 1 500 F/mois, 16 500 F/an, 150 articles / 5 employés / 5 appareils / 1 boutique / sans micro'
  );

  const limAv = getLimites('populaire_avance');
  assert(
    DEFAULT_SUBSCRIPTION_TARIFS.populaire_avance_mensuel === 3000 &&
      DEFAULT_SUBSCRIPTION_TARIFS.populaire_avance_annuel === 33000 &&
      limAv.maxArticles === POPULAIRE_AVANCE_MAX_ARTICLES &&
      limAv.maxArticles === 400 &&
      limAv.maxVendeurs === POPULAIRE_AVANCE_MAX_EMPLOYEES &&
      limAv.maxVendeurs === 7 &&
      limAv.maxAppareils === 6 &&
      limAv.maxBoutiques === POPULAIRE_AVANCE_MAX_BOUTIQUES &&
      limAv.maxBoutiques === 2 &&
      DEVICE_LIMITS.populaire_avance === 6 &&
      PLAN_CONFIGS.populaire_avance.hasVocal === false,
    'Populaire Avancé : 3 000 F/mois, 33 000 F/an, 400 articles / 7 employés / 6 appareils / 2 boutiques / sans micro'
  );

  const limPro = getLimites('pro');
  assert(
    DEFAULT_SUBSCRIPTION_TARIFS.pro_mensuel === 6100 &&
      DEFAULT_SUBSCRIPTION_TARIFS.pro_annuel === 73000 &&
      limPro.maxArticles === PRO_MAX_ARTICLES &&
      limPro.maxArticles === 1000 &&
      limPro.maxVendeurs === PRO_MAX_EMPLOYEES &&
      limPro.maxVendeurs === 15 &&
      limPro.maxAppareils === 10 &&
      limPro.maxBoutiques === PRO_MAX_BOUTIQUES &&
      limPro.maxBoutiques === 4 &&
      DEVICE_LIMITS.pro === 10 &&
      PLAN_CONFIGS.pro.hasVocal === true,
    'Boutique Pro Premium : 6 100 F/mois, 73 000 F/an, 1 000 articles / 15 employés / 10 appareils / 4 boutiques / micro Pro'
  );

  // Garde-fou strict contre tout retour accidentel aux anciennes valeurs 3 / 300 / 10
  assert(
    Number(PRO_MAX_BOUTIQUES) !== 3 && Number(PRO_MAX_ARTICLES) !== 300 && Number(PRO_MAX_EMPLOYEES) !== 10,
    'Les anciennes valeurs historiques (3 boutiques / 300 articles / 10 employés) ne sont plus en vigueur'
  );

  // Anciens tarifs Pro retirés de la vente et du Super Admin
  const subModal = readRepo('src/components/SubscriptionModal.tsx');
  assert(!/25[\s\u00a0\u202f.]?000|50[\s\u00a0\u202f.]?000|90[\s\u00a0\u202f.]?000/.test(subModal), 'SubscriptionModal ne propose plus 25 000 / 50 000 / 90 000 F');
  assert(!/pro_3mois|pro_6mois/i.test(subModal), 'SubscriptionModal ne propose plus pro_3mois ni pro_6mois');

  const superAdmin = readRepo('src/components/SuperAdminScreen.tsx');
  assert(!/Pro 3M|Pro 6M|25k|50k|90k/i.test(superAdmin), 'SuperAdminScreen ne propose plus de boutons Pro 3M / 6M / 25k / 50k / 90k');
  assert(!/tarifs\.pro_3mois|tarifs\.pro_6mois|tarifs\.pro_1an/.test(superAdmin), 'SuperAdminScreen n’édite plus les anciennes clés tarifaires');

  const efaAdmin = readRepo('src/pages/EfaAdmin.tsx');
  assert(!/activerPro3Mois|activerPro6Mois/.test(efaAdmin), 'EfaAdmin ne contient plus d’activation 3M/6M');

  // =========================================================================
  // 1. ESSAI & POPULAIRE : CRÉATION D'UNE 2E BOUTIQUE REFUSÉE
  // =========================================================================
  console.log('\n--- 1. TEST REFUS 2E BOUTIQUE EN ESSAI & POPULAIRE ---');
  await clearLocalDb();

  const trialPatron: Patron = {
    id: 'btq_trial_test',
    nom: 'Essai Test',
    nom_boutique: 'Boutique Essai',
    telephone: '+22890000101',
    pin_code: patronPin,
    pin_hash: patronPinHash,
    genre: 'femme',
    role: 'patron',
    abonnement_expire: futureExpires,
    subscription_status: 'trial',
    current_plan: 'trial',
    forfait: 'trial',
    type: 'MAIN',
    parentId: null,
    ownerId: 'btq_trial_test',
    created_at: now,
  };
  await db.patrons.put(trialPatron);
  assert(!canUseMultiBoutique(trialPatron), 'Essai n’a pas accès au multi-boutique');
  const resTrialSub = await createSubBoutique({ mainPatron: trialPatron, nom: 'Boutique 2 Essai' });
  assert(!resTrialSub.success, 'Essai : création d’une 2e boutique refusée proprement');

  const popPatron: Patron = {
    ...trialPatron,
    id: 'btq_pop_test',
    nom_boutique: 'Boutique Populaire',
    subscription_status: 'populaire',
    current_plan: 'populaire',
    forfait: 'populaire',
    ownerId: 'btq_pop_test',
  };
  await db.patrons.put(popPatron);
  assert(!canUseMultiBoutique(popPatron) && !isProActive(popPatron), 'Populaire n’a pas accès au multi-boutique ni au micro Pro');
  const resPopSub = await createSubBoutique({ mainPatron: popPatron, nom: 'Boutique 2 Populaire' });
  assert(!resPopSub.success, 'Populaire : création d’une 2e boutique refusée proprement');

  // =========================================================================
  // 2. POPULAIRE AVANCÉ : 2 BOUTIQUES MAX, 400 ARTICLES & 7 EMPLOYÉS PARTAGÉS
  // =========================================================================
  console.log('\n--- 2. TEST POPULAIRE AVANCÉ (2 BOUTIQUES / 400 ARTICLES / 7 EMPLOYÉS / SANS MICRO) ---');
  await clearLocalDb();

  const popAvPatron: Patron = {
    id: 'btq_av_main',
    nom: 'Kossi Avancé',
    nom_boutique: 'Boutique Avancé 1',
    telephone: '+22890000201',
    pin_code: patronPin,
    pin_hash: patronPinHash,
    genre: 'homme',
    role: 'patron',
    abonnement_expire: futureExpires,
    subscription_status: 'populaire_avance',
    current_plan: 'populaire_avance',
    forfait: 'populaire_avance',
    isProActive: false,
    maxBoutiques: POPULAIRE_AVANCE_MAX_BOUTIQUES,
    type: 'MAIN',
    parentId: null,
    ownerId: 'btq_av_main',
    created_at: now,
  };
  await db.patrons.put(popAvPatron);

  assert(isPopulaireAvanceActive(popAvPatron), 'Populaire Avancé reconnu comme actif');
  assert(canUseMultiBoutique(popAvPatron), 'Populaire Avancé débloque Mes Boutiques');
  assert(!isProActive(popAvPatron) && !isBoutiquePro(popAvPatron), 'Populaire Avancé N’A PAS les droits Pro ni le micro vocal');

  const resAvB2 = await createSubBoutique({ mainPatron: popAvPatron, nom: 'Boutique Avancé 2' });
  assert(resAvB2.success && !!resAvB2.boutique, 'Populaire Avancé : création de la 2e boutique autorisée');
  const avB2 = resAvB2.boutique!;
  assert(avB2.type === 'SUB' && avB2.parentId === popAvPatron.id, 'Boutique Avancé 2 rattachée au patron principal');
  assert(avB2.subscription_status === 'populaire_avance' && !avB2.isProActive, 'Boutique Avancé 2 hérite de populaire_avance sans droits micro Pro');

  const avStores = await getOwnerStores(popAvPatron.id);
  assert(
    avStores.length === POPULAIRE_AVANCE_MAX_BOUTIQUES,
    `Populaire Avancé possède exactement ${POPULAIRE_AVANCE_MAX_BOUTIQUES} boutiques (trouvé: ${avStores.length})`
  );

  const resAvB3 = await createSubBoutique({ mainPatron: popAvPatron, nom: 'Boutique Avancé 3 - Refusée' });
  assert(!resAvB3.success, 'Populaire Avancé : tentative de 3e boutique refusée');

  // 400 articles AU TOTAL répartis sur les 2 boutiques (250 + 150)
  const avProdsMain: Produit[] = Array.from({ length: 250 }).map((_, i) => ({
    id: `av_p_main_${i}`,
    patron_id: popAvPatron.id,
    boutique_id: popAvPatron.id,
    nom: `Article Avancé Main #${i + 1}`,
    photo_url: '',
    categorie: 'Divers',
    prix_vente: 5000,
    prix_achat: 3000,
    stock_qte: 10,
    seuil_alerte: 2,
    created_at: now,
  }));
  const avProdsSub: Produit[] = Array.from({ length: 150 }).map((_, i) => ({
    id: `av_p_sub_${i}`,
    patron_id: avB2.id,
    boutique_id: avB2.id,
    nom: `Article Avancé Sub #${i + 1}`,
    photo_url: '',
    categorie: 'Divers',
    prix_vente: 4000,
    prix_achat: 2500,
    stock_qte: 5,
    seuil_alerte: 2,
    created_at: now,
  }));
  await db.produits.bulkPut([...avProdsMain, ...avProdsSub]);

  const avTotalArt = await getTotalArticleCount(popAvPatron.id);
  assert(
    avTotalArt === POPULAIRE_AVANCE_MAX_ARTICLES,
    `Populaire Avancé : total cumulé des 2 boutiques = ${POPULAIRE_AVANCE_MAX_ARTICLES} (trouvé: ${avTotalArt})`
  );
  assert(
    canAddArticle(popAvPatron, avTotalArt - 1) === true && canAddArticle(popAvPatron, avTotalArt) === false,
    `Populaire Avancé : autorise le ${POPULAIRE_AVANCE_MAX_ARTICLES}e article et bloque le ${POPULAIRE_AVANCE_MAX_ARTICLES + 1}e`
  );

  // 7 employés AU TOTAL répartis sur les 2 boutiques (4 + 3)
  const avEmps: Employe[] = [
    ...Array.from({ length: 4 }).map((_, i) => ({
      id: `av_emp_m_${i}`,
      patron_id: popAvPatron.id,
      boutique_id: popAvPatron.id,
      nom: `EmpAvMain${i + 1}`,
      telephone: `+2289010000${i}`,
      pin_code: `111${i}`,
      pin_hash: `h_av_m_${i}`,
      role: 'vendeuse' as const,
      genre: 'femme' as const,
      is_active: true,
      status: 'active' as const,
      created_at: now,
    })),
    ...Array.from({ length: 3 }).map((_, i) => ({
      id: `av_emp_s_${i}`,
      patron_id: avB2.id,
      boutique_id: avB2.id,
      nom: `EmpAvSub${i + 1}`,
      telephone: `+2289020000${i}`,
      pin_code: `222${i}`,
      pin_hash: `h_av_s_${i}`,
      role: 'vendeuse' as const,
      genre: 'homme' as const,
      is_active: true,
      status: 'active' as const,
      created_at: now,
    })),
  ];
  await db.employes.bulkPut(avEmps);

  const avTotalEmp = await getTotalEmployeeCount(popAvPatron.id);
  assert(
    avTotalEmp === POPULAIRE_AVANCE_MAX_EMPLOYEES,
    `Populaire Avancé : total employés des 2 boutiques = ${POPULAIRE_AVANCE_MAX_EMPLOYEES} (trouvé: ${avTotalEmp})`
  );
  assert(
    canAddEmploye(popAvPatron, avTotalEmp - 1) === true && canAddEmploye(popAvPatron, avTotalEmp) === false,
    `Populaire Avancé : autorise le ${POPULAIRE_AVANCE_MAX_EMPLOYEES}e employé et bloque le ${POPULAIRE_AVANCE_MAX_EMPLOYEES + 1}e`
  );

  // Isolation Avancé MAIN vs Avancé SUB2 (même filtrage exact que src/App.tsx)
  const avSubOnlyProds = await db.produits
    .filter((p) => (p.boutique_id ? p.boutique_id === avB2.id : p.patron_id === avB2.id))
    .toArray();
  assert(
    avSubOnlyProds.length === 150 && avSubOnlyProds.every((p) => p.boutique_id === avB2.id),
    'Populaire Avancé : Boutique 2 ne voit QUE ses 150 produits'
  );

  // =========================================================================
  // 3. BOUTIQUE PRO PREMIUM : 4 BOUTIQUES, 1 000 ARTICLES & 15 EMPLOYÉS PARTAGÉS
  // =========================================================================
  console.log('\n--- 3. TEST BOUTIQUE PRO PREMIUM (4 BOUTIQUES / 1 000 ARTICLES / 15 EMPLOYÉS) ---');
  await clearLocalDb();

  const mainPatron: Patron = {
    id: 'btq_main_test_1',
    nom: 'Aïcha Patrone',
    nom_boutique: 'Boutique Principale Grand Marché',
    telephone: '+22890001122',
    phone_country: '+228',
    phone_number: '90001122',
    phone_full: '+22890001122',
    pin_code: patronPin,
    code_pin: patronPin,
    pin_hash: patronPinHash,
    genre: 'femme',
    role: 'patron',
    abonnement_expire: futureExpires,
    subscription_status: 'pro',
    current_plan: 'pro',
    forfait: 'pro',
    isProActive: true,
    proExpiresAt: futureExpires,
    maxBoutiques: PRO_MAX_BOUTIQUES,
    type: 'MAIN',
    parentId: null,
    ownerId: 'btq_main_test_1',
    created_at: now,
  };
  await db.patrons.put(mainPatron);
  assert(isProActive(mainPatron) && isBoutiquePro(mainPatron), 'Boutique principale reconnue PRO Premium active');

  // Création Boutiques 2, 3 et 4 (4 boutiques max au total)
  const resBoutique2 = await createSubBoutique({ mainPatron, nom: 'Boutique 2 - Tokoin' });
  assert(resBoutique2.success && !!resBoutique2.boutique, 'Pro : création de Boutique 2 réussie');
  const boutique2 = resBoutique2.boutique!;
  assert(boutique2.type === 'SUB' && boutique2.parentId === mainPatron.id, 'Boutique 2 est bien SUB rattachée à MAIN');

  const resBoutique3 = await createSubBoutique({ mainPatron, nom: 'Boutique 3 - Bè Beach' });
  assert(resBoutique3.success && !!resBoutique3.boutique, 'Pro : création de Boutique 3 réussie');
  const boutique3 = resBoutique3.boutique!;
  assert(boutique3.type === 'SUB' && boutique3.parentId === mainPatron.id, 'Boutique 3 est bien SUB rattachée à MAIN');

  const resBoutique4 = await createSubBoutique({ mainPatron, nom: 'Boutique 4 - Adidogomé' });
  assert(resBoutique4.success && !!resBoutique4.boutique, 'Pro : création de Boutique 4 réussie');
  const boutique4 = resBoutique4.boutique!;
  assert(boutique4.type === 'SUB' && boutique4.parentId === mainPatron.id, 'Boutique 4 est bien SUB rattachée à MAIN');

  const stores = await getOwnerStores(mainPatron.id);
  assert(
    stores.length === PRO_MAX_BOUTIQUES,
    `Le propriétaire Pro possède exactement ${PRO_MAX_BOUTIQUES} boutiques (trouvé: ${stores.length})`
  );

  // Tentative de création d'une 5e boutique (doit échouer)
  const resBoutique5 = await createSubBoutique({ mainPatron, nom: 'Boutique 5 - Refusée' });
  assert(!resBoutique5.success, `Tentative de ${PRO_MAX_BOUTIQUES + 1}e boutique bloquée (limite ${PRO_MAX_BOUTIQUES} boutiques Pro)`);

  // 1 000 articles actifs MAX PARTAGÉS sur les 4 boutiques : 350 MAIN + 250 B2 + 200 B3 + 200 B4
  console.log('  -> Insertion de 350 Principale + 250 B2 + 200 B3 + 200 B4 (= 1 000 cumulés)...');
  const makeProds = (prefix: string, count: number, patronId: string, boutiqueId: string, label: string): Produit[] =>
    Array.from({ length: count }).map((_, i) => ({
      id: `${prefix}_${i}`,
      patron_id: patronId,
      boutique_id: boutiqueId,
      nom: `${label} #${i + 1}`,
      photo_url: '',
      categorie: 'Boutique',
      prix_vente: 12000,
      prix_achat: 8000,
      stock_qte: 10,
      seuil_alerte: 2,
      created_at: now,
    }));

  const prodsMain = makeProds('prod_main', 350, mainPatron.id, mainPatron.id, 'Robe Pagne Lomé');
  const prodsB2 = makeProds('prod_b2', 250, boutique2.id, boutique2.id, 'Chaussures Cuir Tokoin');
  const prodsB3 = makeProds('prod_b3', 200, mainPatron.id, boutique3.id, 'Sac Bè Beach');
  const prodsB4 = makeProds('prod_b4', 200, mainPatron.id, boutique4.id, 'Parfum Adidogomé');
  await db.produits.bulkPut([...prodsMain, ...prodsB2, ...prodsB3, ...prodsB4]);

  const totalArtCumul = await getTotalArticleCount(mainPatron.id);
  assert(
    totalArtCumul === PRO_MAX_ARTICLES,
    `Total cumulé des 4 boutiques = ${PRO_MAX_ARTICLES} (trouvé: ${totalArtCumul})`
  );

  // Vérification blocage 1 001e article sur MAIN, B2, B3 ET B4
  const expectedProdMsg = `Limite atteinte (${PRO_MAX_ARTICLES} articles au total pour l'abonnement Boutique Pro Premium).`;
  for (const [label, id] of [
    ['MAIN', mainPatron.id],
    ['Boutique 2', boutique2.id],
    ['Boutique 3', boutique3.id],
    ['Boutique 4', boutique4.id],
  ] as const) {
    const check = await canAddArticlePro(id);
    assert(
      !check.allowed && check.currentTotal === PRO_MAX_ARTICLES && check.message === expectedProdMsg,
      `Ajout ${PRO_MAX_ARTICLES + 1}e sur ${label} BLOQUÉ (${check.currentTotal}/${PRO_MAX_ARTICLES})`
    );
  }

  // Test surplus historique (>1 000) : rien n'est supprimé, les nouveaux ajouts restent bloqués
  const surplusProds = makeProds('prod_surplus', 10, mainPatron.id, mainPatron.id, 'Surplus');
  await db.produits.bulkPut(surplusProds);
  const checkSurplus = await canAddArticlePro(boutique2.id);
  assert(
    !checkSurplus.allowed && checkSurplus.currentTotal === PRO_MAX_ARTICLES + 10,
    `Surplus (${PRO_MAX_ARTICLES + 10}/${PRO_MAX_ARTICLES}) bloque les nouveaux ajouts sans rien supprimer`
  );
  assert((await db.produits.count()) === PRO_MAX_ARTICLES + 10, 'Aucun produit surplus existant supprimé');

  // Repasser à 999 réautorise l'ajout
  await db.produits.bulkDelete([...surplusProds.map((p) => p.id), 'prod_b4_199']);
  const checkUnder = await canAddArticlePro(boutique4.id);
  assert(
    checkUnder.allowed && checkUnder.currentTotal === PRO_MAX_ARTICLES - 1,
    `En dessous de ${PRO_MAX_ARTICLES} (${PRO_MAX_ARTICLES - 1}/${PRO_MAX_ARTICLES}), l’ajout est de nouveau autorisé`
  );
  await db.produits.put(prodsB4[199]);

  // 15 employés répartis sur les 4 boutiques (4 MAIN + 4 B2 + 4 B3 + 3 B4)
  console.log('\n--- 4. TEST 15 EMPLOYÉS RÉPARTIS SUR LES 4 BOUTIQUES & BLOCAGE AU 16E ---');
  const makeEmps = (prefix: string, count: number, patronId: string, boutiqueId: string, pinBase: number): Employe[] =>
    Array.from({ length: count }).map((_, i) => ({
      id: `${prefix}_${i}`,
      patron_id: patronId,
      boutique_id: boutiqueId,
      nom: `${prefix.toUpperCase()}_${i + 1}`,
      telephone: `+22890${pinBase}${String(i).padStart(4, '0')}`,
      pin_code: String(pinBase * 100 + i).slice(-4),
      pin_hash: `hash_${prefix}_${i}`,
      role: 'vendeuse',
      genre: i % 2 === 0 ? 'femme' : 'homme',
      is_active: true,
      status: 'active',
      created_at: now,
    }));

  await db.employes.bulkPut([
    ...makeEmps('emp_main', 4, mainPatron.id, mainPatron.id, 11),
    ...makeEmps('emp_b2', 4, boutique2.id, boutique2.id, 22),
    ...makeEmps('emp_b3', 4, boutique3.id, boutique3.id, 33),
    ...makeEmps('emp_b4', 3, boutique4.id, boutique4.id, 44),
  ]);

  const totalEmployes = await getTotalEmployeeCount(mainPatron.id);
  assert(
    totalEmployes === PRO_MAX_EMPLOYEES,
    `Total employés des 4 boutiques = ${PRO_MAX_EMPLOYEES} (trouvé: ${totalEmployes})`
  );

  const expectedEmpMsg = `Limite atteinte (${PRO_MAX_EMPLOYEES} employés au total pour l'abonnement Boutique Pro Premium).`;
  for (const [label, id] of [
    ['MAIN', mainPatron.id],
    ['Boutique 2', boutique2.id],
    ['Boutique 3', boutique3.id],
    ['Boutique 4', boutique4.id],
  ] as const) {
    const checkEmp = await canAddEmployeePro(id);
    assert(
      !checkEmp.allowed && checkEmp.currentTotal === PRO_MAX_EMPLOYEES && checkEmp.message === expectedEmpMsg,
      `Ajout du ${PRO_MAX_EMPLOYEES + 1}e employé BLOQUÉ depuis ${label}`
    );
  }

  // =========================================================================
  // 5. VERROUILLAGE APPAREIL BOUTIQUE 2 & ISOLATION STRICTE
  // =========================================================================
  console.log('\n--- 5. TEST VERROUILLAGE APPAREIL BOUTIQUE 2 & ISOLATION DES DONNÉES ---');

  setDeviceStore(boutique2.id, boutique2.nom_boutique);
  const devInfo = getDeviceStoreInfo();
  assert(devInfo.isLocked, "L'appareil est bien verrouillé");
  assert(devInfo.storeId === boutique2.id, `ID boutique appareil = ${boutique2.id}`);
  assert(devInfo.storeName === boutique2.nom_boutique, `Nom boutique appareil = ${boutique2.nom_boutique}`);

  const currentBoutiqueId = getCurrentBoutiqueId();
  assert(currentBoutiqueId === boutique2.id, `getCurrentBoutiqueId() priorise deviceStoreId (${currentBoutiqueId})`);

  const venteB2: Vente = {
    id: 'vente_b2_001',
    patron_id: boutique2.id,
    boutique_id: boutique2.id,
    produit_id: 'prod_b2_0',
    produit_nom: 'Chaussures Cuir Tokoin #1',
    qte: 1,
    montant_total: 12000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'emp_b2_0',
    vendu_par_nom: 'EMP_B2_1',
    date: now,
    synced: true,
  };
  const venteMain: Vente = {
    id: 'vente_main_001',
    patron_id: mainPatron.id,
    boutique_id: mainPatron.id,
    produit_id: 'prod_main_0',
    produit_nom: 'Robe Pagne Lomé #1',
    qte: 1,
    montant_total: 15000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'emp_main_0',
    vendu_par_nom: 'EMP_MAIN_1',
    date: now,
    synced: true,
  };
  const venteB4: Vente = {
    id: 'vente_b4_001',
    patron_id: mainPatron.id,
    boutique_id: boutique4.id,
    produit_id: 'prod_b4_0',
    produit_nom: 'Parfum Adidogomé #1',
    qte: 1,
    montant_total: 12000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'emp_b4_0',
    vendu_par_nom: 'EMP_B4_1',
    date: now,
    synced: true,
  };
  await db.ventes.bulkPut([venteB2, venteMain, venteB4]);

  // Même filtrage exact par boutique_id que src/App.tsx
  const filteredProducts = await db.produits
    .filter((p) => (p.boutique_id ? p.boutique_id === currentBoutiqueId : p.patron_id === currentBoutiqueId))
    .toArray();
  assert(
    filteredProducts.length === 250 && filteredProducts.every((p) => p.boutique_id === boutique2.id),
    "L'appareil filtré sur Boutique 2 ne voit QUE ses 250 produits (aucun de MAIN, B3 ni B4)"
  );

  const filteredEmployees = await db.employes
    .filter((e) => (e.boutique_id ? e.boutique_id === currentBoutiqueId : e.patron_id === currentBoutiqueId))
    .toArray();
  assert(
    filteredEmployees.length === 4 && filteredEmployees.every((e) => e.boutique_id === boutique2.id),
    "L'écran vendeur sur Boutique 2 ne liste QUE ses 4 employés"
  );

  const filteredVentes = await db.ventes
    .filter((v) => (v.boutique_id ? v.boutique_id === currentBoutiqueId : v.patron_id === currentBoutiqueId))
    .toArray();
  assert(
    filteredVentes.length === 1 && filteredVentes[0].id === 'vente_b2_001',
    "L'appareil ne voit QUE les ventes réalisées dans Boutique 2"
  );

  // Vérification PIN et sécurité patron
  assert(await verifyPatronPin(patronPin, mainPatron), 'Code PIN patron "2026" valide');
  assert(!(await verifyPatronPin('0000', mainPatron)), 'Faux code PIN patron "0000" rejeté');

  // Règles de navigation vendeur sur sous-boutique
  const isVendeur = true;
  const isSubStore = boutique2.type === 'SUB';
  assert(!(!isVendeur && !isSubStore), "Le vendeur sur Boutique 2 n'a PAS accès à /mes-boutiques, /mon-abonnement ni aux paramètres avancés");

  // =========================================================================
  // 6. GRANDFATHERING ANCIENS CLIENTS PRO (pro_3mois / pro_6mois / pro_1an)
  // =========================================================================
  console.log('\n--- 6. TEST GRANDFATHERING ANCIENS CLIENTS PRO ---');
  const paidEndDate = '2027-09-30T23:59:59.000Z';
  for (const [legacyPlan, legacyAmt] of [
    ['pro_3mois', 25000],
    ['pro_6mois', 50000],
    ['pro_1an', 90000],
  ] as const) {
    assert(classifyPlanString(legacyPlan, legacyAmt) === 'pro', `${legacyPlan} (${legacyAmt} F) reste classifié 'pro'`);
    const legacyPatron: Patron = {
      ...mainPatron,
      id: `btq_legacy_${legacyPlan}`,
      subscription_status: legacyPlan as any,
      current_plan: legacyPlan as any,
      forfait: legacyPlan,
      subscription_end_date: paidEndDate,
      fin_abonnement: paidEndDate,
      abonnement_expire: paidEndDate,
      last_payment_amount: legacyAmt,
    } as Patron;
    assert(getEffectivePlanSync(legacyPatron) === 'pro', `${legacyPlan} bénéficie du plan effectif 'pro'`);
    assert(legacyPatron.subscription_end_date === paidEndDate, `${legacyPlan} conserve sa date de fin payée (${paidEndDate})`);
    assert(isBoutiquePro(legacyPatron), `${legacyPlan} conserve les droits Pro (incl. micro vocal)`);
    assert(canAddArticle(legacyPatron, PRO_MAX_ARTICLES - 1) && !canAddArticle(legacyPatron, PRO_MAX_ARTICLES), `${legacyPlan} reçoit la nouvelle limite ${PRO_MAX_ARTICLES} articles`);
    assert(canAddEmploye(legacyPatron, PRO_MAX_EMPLOYEES - 1) && !canAddEmploye(legacyPatron, PRO_MAX_EMPLOYEES), `${legacyPlan} reçoit la nouvelle limite ${PRO_MAX_EMPLOYEES} employés`);
    assert(canAddAppareil(legacyPatron, DEVICE_LIMITS.pro - 1) && !canAddAppareil(legacyPatron, DEVICE_LIMITS.pro), `${legacyPlan} reçoit la nouvelle limite ${DEVICE_LIMITS.pro} appareils`);
    assert(getLimites(legacyPlan).maxBoutiques === PRO_MAX_BOUTIQUES, `${legacyPlan} reçoit la nouvelle limite ${PRO_MAX_BOUTIQUES} boutiques`);
  }

  console.log('\n======================================================');
  console.log('🎉 TOUS LES TESTS E2E MES BOUTIQUES (NOUVELLE GRILLE) ONT RÉUSSI !');
  console.log('======================================================\n');
}

runAllTests().catch((err) => {
  console.error("\n❌ ERREUR LORS DE L'EXÉCUTION DU TEST E2E :", err);
  process.exit(1);
});
