import assert from 'node:assert/strict';
import {
  normalizeEmployeRole,
  getEmployeRoleLabel,
  isGerantRole,
  isCaissierRole,
} from '../src/lib/accord';
import { EmployeeSchema } from '../src/lib/serverValidation';
import {
  checkCaissePourDepense,
  isAchatMarchandiseRecord,
  isWithinLast24Hours,
  isInCurrentMonthLome,
} from '../src/lib/caisse';
import {
  buildInventaireReport,
  canUserViewInventaireFinances,
  createInventairePdfDocument,
} from '../src/lib/inventaire';
import type { CurrentUser, Produit, Vente, Depense } from '../src/lib/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`✅ [PASS] ${name}`);
}

console.log('=== TEST 6ème MODIFICATION : Achat de Marchandise + Liste 24h + Rôle Gérant ===');

// 1. Rôle Gérant / Gérante + legacy fallback
test('normalizeEmployeRole mappe gerant/gérant/Gérante -> gerant et legacy -> vendeur', () => {
  assert.equal(normalizeEmployeRole('gerant'), 'gerant');
  assert.equal(normalizeEmployeRole('gérant'), 'gerant');
  assert.equal(normalizeEmployeRole('Gérante'), 'gerant');
  assert.equal(normalizeEmployeRole('GERANTE'), 'gerant');
  assert.equal(normalizeEmployeRole('caissier'), 'caissier');
  assert.equal(normalizeEmployeRole('Caissière'), 'caissier');
  assert.equal(normalizeEmployeRole(null), 'vendeur');
  assert.equal(normalizeEmployeRole(undefined), 'vendeur');
  assert.equal(normalizeEmployeRole(''), 'vendeur');
  assert.equal(normalizeEmployeRole('inconnu'), 'vendeur');
});

test('getEmployeRoleLabel et helpers isGerantRole/isCaissierRole', () => {
  assert.equal(getEmployeRoleLabel('gerant', 'homme'), 'Gérant');
  assert.equal(getEmployeRoleLabel('gerant', 'femme'), 'Gérante');
  assert.equal(isGerantRole('gerant'), true);
  assert.equal(isGerantRole('Gérante'), true);
  assert.equal(isGerantRole('caissier'), false);
  assert.equal(isGerantRole('vendeur'), false);
  assert.equal(isCaissierRole('gerant'), false);
});

test('EmployeeSchema accepte gerant avec autoriser_negociation=false par défaut', () => {
  const parsed = EmployeeSchema.parse({
    patron_id: 'btq_123',
    nom: 'Kofi',
    role: 'gerant',
    genre: 'homme',
    code_pin: '1234',
  });
  assert.equal(parsed.role, 'gerant');
  assert.equal(parsed.autoriser_negociation, false);
});

test('Gérant ne voit pas les finances Inventaire (bénéfices / prix d’achat Patron)', () => {
  const gerant: CurrentUser = {
    id: 'emp_g1',
    nom: 'Kofi',
    role: 'gerant',
    genre: 'homme',
    autoriser_negociation: false,
  };
  const patron: CurrentUser = {
    id: 'pat_1',
    nom: 'Amina',
    role: 'patron',
    genre: 'femme',
  };
  assert.equal(canUserViewInventaireFinances(gerant), false);
  assert.equal(canUserViewInventaireFinances(patron), true);
});

// 2. Achat de Marchandise (règle caisse, séparation dépenses simples, bilan, PDF)
test('Achat de Marchandise bloque si montant > solde et déduit proprement sinon', () => {
  const blocked = checkCaissePourDepense(10000, 20000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.nouveauSolde, 10000);
  assert.equal(blocked.manque, 10000);
  assert.ok(blocked.message?.includes('Caisse insuffisante'));

  const exact = checkCaissePourDepense(10000, 10000);
  assert.equal(exact.allowed, true);
  assert.equal(exact.nouveauSolde, 0);
});

test('isAchatMarchandiseRecord distingue achat_marchandise des dépenses simples', () => {
  assert.equal(isAchatMarchandiseRecord({ type: 'achat_marchandise' }), true);
  assert.equal(isAchatMarchandiseRecord({ type: ' ACHAT_MARCHANDISE ' }), true);
  assert.equal(isAchatMarchandiseRecord({ type: 'Loyer' }), false);
  assert.equal(isAchatMarchandiseRecord({ type: 'Transport' }), false);
  assert.equal(isAchatMarchandiseRecord({ type: 'Achat sacs plastique' }), false);
});

test('Bilan Inventaire + PDF séparent Achat de Marchandise des dépenses simples et du bénéfice/perte', () => {
  const now = new Date('2026-12-19T12:00:00.000Z');
  const currentUser: CurrentUser = {
    id: 'btq_a',
    nom: 'Amina',
    role: 'patron',
    genre: 'femme',
  };
  const products: Produit[] = [
    {
      id: 'p1',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Riz 25kg',
      photo_url: '',
      categorie: 'Alimentation',
      prix_achat: 10000,
      prix_vente: 15000,
      stock_qte: 5,
      seuil_alerte: 2,
      created_at: now.toISOString(),
    },
  ];
  const ventes: Vente[] = [
    {
      id: 'v1',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      produit_id: 'p1',
      produit_nom: 'Riz 25kg',
      qte: 2,
      montant_total: 30000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'btq_a',
      vendu_par_nom: 'Amina',
      vendu_par_genre: 'femme',
      date: now.toISOString(),
      status: 'active',
      synced: true,
    },
  ];
  const depenses: Depense[] = [
    {
      id: 'd1',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      type: 'Transport',
      montant: 5000,
      cree_par: 'Amina',
      date: now.toISOString(),
      synced: true,
    },
    {
      id: 'd2',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      type: 'achat_marchandise',
      montant: 20000,
      description: '10 sacs de riz',
      cree_par: 'Amina',
      date: now.toISOString(),
      synced: true,
    },
  ];

  const report = buildInventaireReport({
    boutiqueId: 'btq_a',
    boutiqueNom: 'Boutique A',
    currentUser,
    products,
    ventes,
    depenses,
    periode: 'jour',
    now,
  });

  assert.ok(report.bilan);
  assert.equal(report.bilan.totalVentesDeclarees, 30000);
  assert.equal(report.bilan.totalAchatsDepenses, 5000);
  assert.equal(report.bilan.nbDepenses, 1);
  assert.equal(report.bilan.totalAchatsMarchandise, 20000);
  assert.equal(report.bilan.nbAchatsMarchandise, 1);
  // Bénéfice / Perte = Ventes (30000) - Dépenses simples (5000) = 25000 (exclut achat_marchandise)
  assert.equal(report.bilan.beneficePerte, 25000);

  const { doc, fileName } = createInventairePdfDocument(report, now);
  const pdfOutput = doc.output('datauristring');
  assert.ok(pdfOutput.startsWith('data:application/pdf'));
  assert.ok(fileName.endsWith('.pdf'));
});

// 3. Filtre 24h & total du mois (Africa/Lome)
test('isWithinLast24Hours et isInCurrentMonthLome filtrent correctement', () => {
  const ref = new Date('2026-12-19T12:00:00.000Z');
  const h2Ago = new Date(ref.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const h23Ago = new Date(ref.getTime() - 23 * 60 * 60 * 1000).toISOString();
  const h26Ago = new Date(ref.getTime() - 26 * 60 * 60 * 1000).toISOString();
  const prevMonth = '2026-11-28T12:00:00.000Z';

  assert.equal(isWithinLast24Hours(h2Ago, ref), true);
  assert.equal(isWithinLast24Hours(h23Ago, ref), true);
  assert.equal(isWithinLast24Hours(h26Ago, ref), false);
  assert.equal(isWithinLast24Hours(prevMonth, ref), false);

  assert.equal(isInCurrentMonthLome(h2Ago, ref), true);
  assert.equal(isInCurrentMonthLome(h26Ago, ref), true);
  assert.equal(isInCurrentMonthLome(prevMonth, ref), false);
});

console.log(`\n🎉 TOUS LES TESTS 6ème MODIFICATION ONT RÉUSSI (${passed}/${passed})`);
