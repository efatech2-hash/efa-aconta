import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isProductEnMagasin,
  filterProductsForVendre,
  filterProductsForStock,
  computeLigneTotal,
  computeFournisseurTotals,
  validateFournisseurInput,
  validateFournisseurLigneInput,
  validateRemboursement,
} from '../src/lib/fournisseurs';
import { TABLE_FIELD_WHITELIST } from '../src/lib/securityWhitelist';
import { PLAN_CONFIGS, getLimites } from '../src/lib/checkLimits';
import type { Produit } from '../src/lib/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

// =========================================================================
// PARTIE 1 : FOURNISSEURS — CALCULS, VALIDATION & INDÉPENDANCE
// =========================================================================
test('Fournisseur: validation nom & numero', () => {
  assert.equal(validateFournisseurInput('', '90001122').valid, false);
  assert.equal(validateFournisseurInput('   ', '90001122').valid, false);
  const ok = validateFournisseurInput(' Grossiste Lomé ', ' +228 90 00 11 22 ');
  assert.equal(ok.valid, true);
  assert.equal(ok.nom, 'Grossiste Lomé');
  assert.equal(ok.telephone, '+228 90 00 11 22');
});

test('Fournisseur: 1ère ligne 20 × 10 000 = 200 000', () => {
  assert.equal(computeLigneTotal(20, 10000), 200000);
  const v = validateFournisseurLigneInput('Riz 25kg', '20', '10000');
  assert.equal(v.valid, true);
  assert.equal(computeLigneTotal(v.quantite, v.prix_unitaire), 200000);
  assert.equal(validateFournisseurLigneInput('', '2', '500').valid, false);
  assert.equal(validateFournisseurLigneInput('Huile', '0', '500').valid, false);
  assert.equal(validateFournisseurLigneInput('Huile', '2', '-10').valid, false);
  assert.equal(validateFournisseurLigneInput('Huile', 'abc', '500').valid, false);
});

test('Fournisseur: 2 lignes + remboursement 80 000 -> reste exact & jamais négatif', () => {
  const lignes = [
    { quantite: 20, prix_unitaire: 10000 },
    { quantite: 5, prix_unitaire: 6000 },
  ];
  const remboursements = [{ montant: 80000 }];

  const totals = computeFournisseurTotals(lignes, remboursements);
  assert.equal(totals.totalDu, 230000);
  assert.equal(totals.dejaRembourse, 80000);
  assert.equal(totals.resteAPayer, 150000);

  // Remboursement bloqué si > reste, <= 0 ou NaN
  assert.equal(validateRemboursement('150001', totals.resteAPayer).valid, false);
  assert.equal(validateRemboursement('0', totals.resteAPayer).valid, false);
  assert.equal(validateRemboursement('-5000', totals.resteAPayer).valid, false);
  assert.equal(validateRemboursement('abc', totals.resteAPayer).valid, false);
  assert.equal(validateRemboursement('150000', totals.resteAPayer).valid, true);

  // Ajuster quantité de la ligne 1 (20 -> 10) recalcule totalDu et reste
  const adjustedLignes = [{ quantite: 10, prix_unitaire: 10000 }, lignes[1]];
  const adjusted = computeFournisseurTotals(adjustedLignes, remboursements);
  assert.equal(adjusted.totalDu, 130000);
  assert.equal(adjusted.resteAPayer, 50000);

  // Même si déjà remboursé > totalDu après baisse de quantité, resteAPayer >= 0 (jamais négatif ni NaN)
  const over = computeFournisseurTotals([{ quantite: 2, prix_unitaire: 10000 }], remboursements);
  assert.equal(over.resteAPayer, 0);
  assert.equal(Number.isNaN(over.resteAPayer), false);
});

test('Fournisseur: 2 fournisseurs restent strictement séparés', () => {
  const allLignes = [
    { fournisseur_id: 'f1', quantite: 10, prix_unitaire: 5000 },
    { fournisseur_id: 'f2', quantite: 4, prix_unitaire: 12000 },
  ];
  const t1 = computeFournisseurTotals(allLignes.filter((l) => l.fournisseur_id === 'f1'), []);
  const t2 = computeFournisseurTotals(allLignes.filter((l) => l.fournisseur_id === 'f2'), []);
  assert.equal(t1.resteAPayer, 50000);
  assert.equal(t2.resteAPayer, 48000);
});

test('Fournisseur: indépendance totale (ne touche pas stock, ventes, dépenses, crédits)', () => {
  const fournisseurSrc = read('src/lib/fournisseurs.ts');
  const screenSrc = read('src/components/FournisseursScreen.tsx');
  for (const forbidden of ['db.produits', 'db.ventes', 'db.depenses', 'db.credits', 'db.transactions']) {
    assert.equal(fournisseurSrc.includes(forbidden), false, `src/lib/fournisseurs.ts ne doit pas toucher ${forbidden}`);
    assert.equal(screenSrc.includes(forbidden), false, `FournisseursScreen.tsx ne doit pas toucher ${forbidden}`);
  }
});

// =========================================================================
// PARTIE 2 : METTRE EN MAGASIN & QUOTAS
// =========================================================================
const baseProd = (overrides: Partial<Produit>): Produit => ({
  id: 'p-' + Math.random().toString(36).slice(2, 6),
  boutique_id: 'b1',
  patron_id: 'b1',
  nom: 'Article',
  prix_achat: 1000,
  prix_vente: 2000,
  stock_qte: 10,
  seuil_alerte: 5,
  categorie: 'Divers',
  photo_url: '',
  created_at: '2026-12-25T09:00:00Z',
  ...overrides,
});

test('Mettre en magasin: produits existants (undefined/null/false) restent en Boutique & visibles dans Vendre', () => {
  const pOld = baseProd({ id: 'old', nom: 'Savon ancien' });
  const pBoutique = baseProd({ id: 'btq', nom: 'Riz boutique', en_magasin: false });
  const pMagasin = baseProd({ id: 'mag', nom: 'Pagnes réserve', en_magasin: true });

  assert.equal(isProductEnMagasin(pOld), false);
  assert.equal(isProductEnMagasin(pBoutique), false);
  assert.equal(isProductEnMagasin(pMagasin), true);

  const vendre = filterProductsForVendre([pOld, pBoutique, pMagasin]);
  assert.deepEqual(
    vendre.map((p) => p.id),
    ['old', 'btq']
  );

  const allStock = filterProductsForStock([pOld, pBoutique, pMagasin], 'tous', '');
  assert.deepEqual(allStock.counts, { tous: 3, boutique: 2, magasin: 1 });
  assert.equal(allStock.items.length, 3);

  const onlyMagasin = filterProductsForStock([pOld, pBoutique, pMagasin], 'magasin', '');
  assert.deepEqual(
    onlyMagasin.items.map((p) => p.id),
    ['mag']
  );

  const searchMagasin = filterProductsForStock([pOld, pBoutique, pMagasin], 'magasin', 'pagne');
  assert.equal(searchMagasin.items.length, 1);

  const searchBoutiqueMiss = filterProductsForStock([pOld, pBoutique, pMagasin], 'boutique', 'pagne');
  assert.equal(searchBoutiqueMiss.items.length, 0);
});

test('Mettre en magasin: déplacer magasin <-> boutique ne change pas le nombre total de produits', () => {
  const initial: Produit[] = [
    baseProd({ id: '1', nom: 'A', en_magasin: false }),
    baseProd({ id: '2', nom: 'B', en_magasin: true }),
  ];
  const movedToBoutique = initial.map((p) => (p.id === '2' ? { ...p, en_magasin: false } : p));
  assert.equal(movedToBoutique.length, 2);
  assert.equal(filterProductsForVendre(movedToBoutique).length, 2);

  const movedToMagasin = movedToBoutique.map((p) => (p.id === '1' ? { ...p, en_magasin: true } : p));
  assert.equal(movedToMagasin.length, 2);
  assert.equal(filterProductsForVendre(movedToMagasin).length, 1);
});

test('Quotas à jour (7 / 150 / 400 / 1000) et Micro Pro inchangé', () => {
  assert.equal(getLimites('essai').maxArticles, 7);
  assert.equal(getLimites('populaire').maxArticles, 150);
  assert.equal(getLimites('populaire_avance').maxArticles, 400);
  assert.equal(getLimites('pro').maxArticles, 1000);
  assert.equal(PLAN_CONFIGS.trial.hasVocal, false);
  assert.equal(PLAN_CONFIGS.free.hasVocal, false);
  assert.equal(PLAN_CONFIGS.populaire.hasVocal, false);
  assert.equal(PLAN_CONFIGS.populaire_avance.hasVocal, false);
  assert.equal(PLAN_CONFIGS.pro.hasVocal, true);
});

// =========================================================================
// SÉCURITÉ, WHITELIST, UI & MIGRATION SQL
// =========================================================================
test('Security whitelist: Patron & Gérant autorisés, Caissier & Vendeur refusés sur Fournisseurs', () => {
  for (const tbl of ['fournisseurs', 'fournisseur_lignes', 'fournisseur_remboursements'] as const) {
    assert.ok((TABLE_FIELD_WHITELIST[tbl].patron?.length ?? 0) > 0, `${tbl} patron autorisé`);
    assert.ok((TABLE_FIELD_WHITELIST[tbl].gerant?.length ?? 0) > 0, `${tbl} gerant autorisé`);
    assert.deepEqual(TABLE_FIELD_WHITELIST[tbl].caissier ?? [], [], `${tbl} caissier refusé`);
    assert.deepEqual(TABLE_FIELD_WHITELIST[tbl].vendeur ?? [], [], `${tbl} vendeur refusé`);
  }
  assert.ok(TABLE_FIELD_WHITELIST.produits.patron?.includes('en_magasin'));
  assert.ok(TABLE_FIELD_WHITELIST.produits.gerant?.includes('en_magasin'));
  assert.equal(TABLE_FIELD_WHITELIST.produits.caissier?.includes('en_magasin') ?? false, false);
  assert.equal(TABLE_FIELD_WHITELIST.produits.vendeur?.includes('en_magasin') ?? false, false);
});

test('Vérification statique UI Stock / AjouterStock / Vendre', () => {
  const stockSrc = read('src/components/StockScreen.tsx');
  assert.ok(stockSrc.includes('Fournisseurs'), 'Bouton Fournisseurs présent dans Stock');
  assert.ok(stockSrc.includes('Mettre en magasin'), 'Bouton Mettre en magasin présent dans Stock');
  assert.ok(stockSrc.includes('Mettre en boutique'), 'Bouton Mettre en boutique présent sur carte En magasin');
  assert.ok(stockSrc.includes('Remettre en magasin'), 'Bouton Remettre en magasin présent en édition');
  assert.ok(stockSrc.includes('Rester en magasin'), 'Bouton Rester en magasin présent en édition');
  assert.ok(stockSrc.includes('En magasin ('), 'Filtre En magasin présent');
  assert.ok(stockSrc.includes('items: filteredStockProducts'), 'Utilise items retourné par filterProductsForStock');

  const addSrc = read('src/components/AjouterStockScreen.tsx');
  assert.ok(addSrc.includes('Mettre en magasin'), 'Bouton Mettre en magasin présent dans AjouterStockScreen');
  assert.ok(addSrc.includes('checkCanAddProduct(patron)'), 'Quota vérifié pour les deux boutons');

  const vendreSrc = read('src/components/VendreScreen.tsx');
  assert.ok(vendreSrc.includes('!Boolean(p.en_magasin)'), 'Vendre filtre les produits en_magasin');
  assert.ok(vendreSrc.includes('if (Boolean(prod.en_magasin))'), 'handleAddToCart bloque les produits en_magasin');
  assert.ok(vendreSrc.includes('boutiqueProducts.length === 0'), 'Empty state basé sur boutiqueProducts');
});

test('Migration SQL 20261225_000008_fournisseurs_and_magasin.sql sûre & idempotente', () => {
  const sql = read('supabase/migrations/20261225_000008_fournisseurs_and_magasin.sql');
  assert.ok(sql.includes('en_magasin BOOLEAN NOT NULL DEFAULT FALSE'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.fournisseurs'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.fournisseur_lignes'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.fournisseur_remboursements'));
  assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('efa_lock_fournisseur_boutique_id'));
  assert.equal(/ALTER\s+TABLE\s+public\.subscriptions/i.test(sql), false, 'Ne doit jamais modifier public.subscriptions');
  assert.ok(sql.includes("NOTIFY pgrst, 'reload schema'"));
});

console.log(`\nALL ${passed} MODIFICATION 11 TESTS PASSED`);
