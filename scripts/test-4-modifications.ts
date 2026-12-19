import assert from 'node:assert/strict';
import {
  parseDecimalInput,
  round2,
  formatQtyFr,
  formatMontantExactFr,
  getEffectiveUnitPrice,
  normalizeEmployeRole,
  getEmployeRoleLabel,
  isCaissierRole,
} from '../src/lib/accord';
import {
  ProductSchema,
  SaleSchema,
  EmployeeSchema,
} from '../src/lib/serverValidation';
import {
  buildInventaireReport,
  formatFcfaSafe,
  createInventairePdfDocument,
} from '../src/lib/inventaire';
import { computeTopSellingProducts } from '../src/lib/topSelling';
import type { Produit, Vente, CurrentUser } from '../src/lib/types';

function normalizeSpaces(str: string): string {
  return str.replace(/[\u00a0\u202f]/g, ' ');
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  OK - ${name}`);
}

console.log('=== TEST SUITE: 4 MODIFICATIONS CLIENTS EFA ACONTA ===');

// MODIFICATION 1 — Quantités décimales & calcul exact au prorata
test('parseDecimalInput gère virgule et point', () => {
  assert.equal(parseDecimalInput('0,25'), 0.25);
  assert.equal(parseDecimalInput('0.5'), 0.5);
  assert.equal(parseDecimalInput('1,5'), 1.5);
  assert.equal(parseDecimalInput('10'), 10);
  assert.equal(Number.isNaN(parseDecimalInput('')), true);
});

test('formatQtyFr formate proprement les entiers et décimales', () => {
  assert.equal(formatQtyFr(10), '10');
  assert.equal(formatQtyFr(9.5), '9,5');
  assert.equal(formatQtyFr(0.25), '0,25');
  assert.equal(formatQtyFr(0.3), '0,3');
  assert.equal(formatQtyFr(1.5), '1,5');
  assert.equal(formatQtyFr(0.1 + 0.2), '0,3');
});

test('formatMontantExactFr ne tronque pas les décimales', () => {
  assert.equal(normalizeSpaces(formatMontantExactFr(5000)), '5 000');
  assert.equal(normalizeSpaces(formatMontantExactFr(10250)), '10 250');
  assert.equal(normalizeSpaces(formatMontantExactFr(10000.5)), '10 000,5');
  assert.equal(normalizeSpaces(formatMontantExactFr(125.75)), '125,75');
});

test('Calcul exact au prorata (vente 0,5 / 1,5 / 0,25 et entière)', () => {
  const prixVente = 10000;
  const prixAchat = 8000;
  const stockInitial = 10;

  // Vente 0,5
  const q1 = 0.5;
  const enc1 = round2(prixVente * q1);
  const ben1 = round2(enc1 - prixAchat * q1);
  const stk1 = round2(stockInitial - q1);
  assert.equal(enc1, 5000);
  assert.equal(ben1, 1000);
  assert.equal(stk1, 9.5);
  assert.equal(formatQtyFr(stk1), '9,5');

  // Vente 1,5
  const q2 = 1.5;
  const enc2 = round2(prixVente * q2);
  const ben2 = round2(enc2 - prixAchat * q2);
  const stk2 = round2(stockInitial - q2);
  assert.equal(enc2, 15000);
  assert.equal(ben2, 3000);
  assert.equal(stk2, 8.5);
  assert.equal(formatQtyFr(stk2), '8,5');

  // Vente 0,25
  const q3 = 0.25;
  const enc3 = round2(prixVente * q3);
  const ben3 = round2(enc3 - prixAchat * q3);
  const stk3 = round2(stockInitial - q3);
  assert.equal(enc3, 2500);
  assert.equal(ben3, 500);
  assert.equal(stk3, 9.75);

  // Vente entière classique (rétrocompatibilité)
  const q4 = 2;
  assert.equal(round2(prixVente * q4), 20000);
  assert.equal(round2(prixVente * q4 - prixAchat * q4), 4000);
  assert.equal(round2(stockInitial - q4), 8);
});

test('Blocage stock insuffisant avec message exact en français', () => {
  const avail = 0.3;
  const requested = 0.5;
  assert.equal(avail + 1e-9 < requested, true);
  const msg = `Stock insuffisant, il reste ${formatQtyFr(avail)}`;
  assert.equal(msg, 'Stock insuffisant, il reste 0,3');
});

// MODIFICATION 2 — Rôles Caissier / Vendeur / Gérant & rétrocompatibilité
test('Libellés automatiques Genre + Rôle (avec Gérant ajouté en Mod 6)', () => {
  assert.equal(getEmployeRoleLabel('caissier', 'homme'), 'Caissier');
  assert.equal(getEmployeRoleLabel('caissier', 'femme'), 'Caissière');
  assert.equal(getEmployeRoleLabel('vendeur', 'homme'), 'Vendeur');
  assert.equal(getEmployeRoleLabel('vendeur', 'femme'), 'Vendeuse');
  assert.equal(getEmployeRoleLabel('vendeuse', 'femme'), 'Vendeuse');
  assert.equal(getEmployeRoleLabel('gerant', 'homme'), 'Gérant');
  assert.equal(getEmployeRoleLabel('gerant', 'femme'), 'Gérante');

  // Anciens employés sans rôle ou rôle inconnu -> vendeur
  assert.equal(normalizeEmployeRole(null), 'vendeur');
  assert.equal(normalizeEmployeRole(''), 'vendeur');
  assert.equal(normalizeEmployeRole(undefined), 'vendeur');
  assert.equal(normalizeEmployeRole('inconnu'), 'vendeur');
  assert.equal(normalizeEmployeRole('gerant'), 'gerant');

  assert.equal(isCaissierRole('caissier'), true);
  assert.equal(isCaissierRole('Caissière'), true);
  assert.equal(isCaissierRole('vendeur'), false);
});

test('EmployeeSchema accepte caissier/gerant et rejette un rôle inconnu (autoriser_negociation=false par défaut)', () => {
  const okCaissier = EmployeeSchema.safeParse({
    patron_id: 'pat_1',
    nom: 'Kossi',
    role: 'caissier',
    genre: 'homme',
    code_pin: '1234',
  });
  assert.equal(okCaissier.success, true);
  if (okCaissier.success) {
    assert.equal(okCaissier.data.autoriser_negociation, false);
  }

  const okGerant = EmployeeSchema.safeParse({
    patron_id: 'pat_1',
    nom: 'Test',
    role: 'gerant',
    genre: 'homme',
    code_pin: '1234',
  });
  assert.equal(okGerant.success, true);

  const rejectUnknown = EmployeeSchema.safeParse({
    patron_id: 'pat_1',
    nom: 'Test',
    role: 'superadmin',
    genre: 'homme',
    code_pin: '1234',
  });
  assert.equal(rejectUnknown.success, false);
});

// MODIFICATION 3 — Catégorie obligatoire vide + Prix de gros automatique
test('ProductSchema exige categorie non vide et accepte stock décimal + prix de gros', () => {
  const missingCat = ProductSchema.safeParse({
    patron_id: 'pat_1',
    nom: 'Savon',
    categorie: '',
    prix_achat: 100,
    prix_vente: 200,
    stock_qte: 10.5,
  });
  assert.equal(missingCat.success, false);

  const validProd = ProductSchema.safeParse({
    patron_id: 'pat_1',
    nom: 'Boisson Carton',
    categorie: 'Boisson',
    prix_achat: 2000,
    prix_vente: 2500,
    stock_qte: 10.25,
    seuil_gros: 5,
    prix_gros: 2450,
  });
  assert.equal(validProd.success, true);
});

test('SaleSchema accepte quantités décimales positives et rejette 0', () => {
  assert.equal(
    SaleSchema.safeParse({
      patron_id: 'pat_1',
      produit_id: 'p1',
      produit_nom: 'Riz',
      qte: 0.25,
      montant_total: 2500,
    }).success,
    true
  );
  assert.equal(
    SaleSchema.safeParse({
      patron_id: 'pat_1',
      produit_id: 'p1',
      produit_nom: 'Riz',
      qte: 0,
      montant_total: 0,
    }).success,
    false
  );
});

test('Prix de gros automatique dès que la quantité atteint seuil_gros', () => {
  const p = { prix_vente: 2500, seuil_gros: 5, prix_gros: 2450 };

  const under = getEffectiveUnitPrice(p, 4);
  assert.equal(under.isWholesale, false);
  assert.equal(under.unitPrice, 2500);

  const atThreshold = getEffectiveUnitPrice(p, 5);
  assert.equal(atThreshold.isWholesale, true);
  assert.equal(atThreshold.unitPrice, 2450);
  // Appliqué sur TOUTES les unités
  assert.equal(round2(atThreshold.unitPrice * 5), 12250);
  // Bénéfice calculé sur prix_gros (prix_achat = 2000)
  assert.equal(round2(atThreshold.unitPrice * 5 - 2000 * 5), 2250);

  const above = getEffectiveUnitPrice(p, 6.5);
  assert.equal(above.isWholesale, true);
  assert.equal(above.unitPrice, 2450);
  assert.equal(round2(above.unitPrice * 6.5), 15925);

  const noWholesale = getEffectiveUnitPrice({ prix_vente: 2500, seuil_gros: null, prix_gros: null }, 10);
  assert.equal(noWholesale.isWholesale, false);
  assert.equal(noWholesale.unitPrice, 2500);
});

// INVENTAIRE & PDF — Quantités et valeurs décimales
test('Inventaire & PDF conservent les décimales exactes', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  const patronUser: CurrentUser = {
    id: 'pat_1',
    nom: 'Patron Test',
    role: 'patron',
    genre: 'homme',
  };
  const products: Produit[] = [
    {
      id: 'p1',
      boutique_id: 'btq_1',
      patron_id: 'pat_1',
      nom: 'Carton Huile',
      photo_url: '',
      prix_achat: 8000,
      prix_vente: 10000,
      stock_qte: 9.5,
      seuil_alerte: 2,
      categorie: 'Alimentation',
      created_at: now.toISOString(),
    },
    {
      id: 'p2',
      boutique_id: 'btq_1',
      patron_id: 'pat_1',
      nom: 'Sac Riz',
      photo_url: '',
      prix_achat: 700,
      prix_vente: 1000,
      stock_qte: 10.25,
      seuil_alerte: 2,
      categorie: 'Alimentation',
      created_at: now.toISOString(),
    },
  ];
  const ventes: Vente[] = [
    {
      id: 'v1',
      ticket_id: 't1',
      patron_id: 'pat_1',
      boutique_id: 'btq_1',
      produit_id: 'p1',
      produit_nom: 'Carton Huile',
      qte: 0.5,
      montant_total: 5000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'pat_1',
      vendu_par_nom: 'Patron Test',
      date: now.toISOString(),
      synced: true,
    },
  ];

  const report = buildInventaireReport({
    boutiqueId: 'btq_1',
    boutiqueNom: 'Boutique Centrale',
    currentUser: patronUser,
    products,
    ventes,
    depenses: [],
    periode: 'jour',
    now,
  });

  const oil = report.items.find((i) => i.id === 'p1');
  const rice = report.items.find((i) => i.id === 'p2');
  assert.equal(oil?.stockTheorique, 9.5);
  assert.equal(oil?.valeurStockTheorique, 95000);
  assert.equal(rice?.stockTheorique, 10.25);
  assert.equal(rice?.valeurStockTheorique, 10250);
  assert.equal(report.valeurTotaleStock, 105250);
  assert.equal(report.bilan?.totalVentesDeclarees, 5000);

  assert.equal(formatFcfaSafe(10000.5), '10 000,5 F CFA');
  assert.equal(formatFcfaSafe(95000), '95 000 F CFA');

  const { doc, fileName } = createInventairePdfDocument(report, now);
  assert.ok(fileName.endsWith('.pdf'));
  const output = doc.output('arraybuffer');
  assert.ok(output.byteLength > 500);

  // Top selling sans erreur flottante (0.1 + 0.2 = 0.3)
  const top = computeTopSellingProducts(
    [
      { ...ventes[0], id: 'vx1', qte: 0.1, montant_total: 1000 },
      { ...ventes[0], id: 'vx2', qte: 0.2, montant_total: 2000 },
    ],
    products,
    'today',
    5,
    now
  );
  assert.equal(top[0]?.totalQte, 0.3);
  assert.equal(top[0]?.totalMontant, 3000);
});

console.log(`\nTous les tests ont réussi (${passed} / ${passed}).`);
