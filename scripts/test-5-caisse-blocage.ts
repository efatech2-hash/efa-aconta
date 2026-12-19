import assert from 'node:assert/strict';
import {
  checkCaissePourDepense,
  isApportPatronRecord,
  isNonSaleTransaction,
} from '../src/lib/caisse';
import {
  buildInventaireReport,
  createInventairePdfDocument,
} from '../src/lib/inventaire';
import { computeTopSellingProducts } from '../src/lib/topSelling';
import type { CurrentUser, Depense, Produit, Vente } from '../src/lib/types';

function normSpaces(s: string): string {
  return s.replace(/[\u00a0\u202f]/g, ' ');
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  OK - ${name}`);
}

console.log('=== TEST SUITE : 5EME MODIFICATION (BLOCAGE CAISSE + APPORT PATRON) ===');

test('Caisse 10 000F, dépense 11 000F => bloqué, solde reste 10 000F', () => {
  const res = checkCaissePourDepense(10000, 11000);
  assert.equal(res.allowed, false);
  assert.equal(res.soldeActuel, 10000);
  assert.equal(res.depenseDemandee, 11000);
  assert.equal(res.manque, 1000);
  assert.equal(res.nouveauSolde, 10000);
  assert.ok(res.message);
  const msg = normSpaces(res.message!);
  assert.ok(msg.includes('Caisse insuffisante.'));
  assert.ok(msg.includes('Solde actuel : 10 000F'));
  assert.ok(msg.includes('Dépense demandée : 11 000F'));
  assert.ok(msg.includes('Il manque : 1 000F'));
  assert.ok(msg.includes("Réduisez la dépense ou ajoutez de l'argent dans la caisse."));
});

test('Caisse 10 000F, dépense 10 000F => passe, solde devient 0F', () => {
  const res = checkCaissePourDepense(10000, 10000);
  assert.equal(res.allowed, true);
  assert.equal(res.manque, 0);
  assert.equal(res.nouveauSolde, 0);
});

test('Caisse 10 000F -> bloquée à 11 000F -> Apport Patron +1 000F -> 11 000F -> dépense 11 000F => 0F', () => {
  let solde = 10000;
  const blocked = checkCaissePourDepense(solde, 11000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.nouveauSolde, 10000);

  // Apport Patron +1 000F
  solde = solde + 1000;
  assert.equal(solde, 11000);

  // Maintenant la dépense de 11 000F passe et laisse 0F
  const ok = checkCaissePourDepense(solde, 11000);
  assert.equal(ok.allowed, true);
  assert.equal(ok.nouveauSolde, 0);
  solde = ok.nouveauSolde;
  assert.equal(solde, 0);
});

test('Dépense décimale 10 000,5F sur caisse 10 000F => bloquée (manque 0,5F)', () => {
  const res = checkCaissePourDepense(10000, 10000.5);
  assert.equal(res.allowed, false);
  assert.equal(res.manque, 0.5);
  assert.ok(normSpaces(res.message!).includes('Il manque : 0,5F'));
});

test('Dépense <= 0 ou solde négatif initial sont sécurisés', () => {
  assert.equal(checkCaissePourDepense(5000, 0).allowed, false);
  assert.equal(checkCaissePourDepense(5000, -100).allowed, false);
  const resNeg = checkCaissePourDepense(-500, 100);
  assert.equal(resNeg.allowed, false);
  assert.equal(resNeg.soldeActuel, 0);
});

test('Apport Patron identifié comme entrée, exclu des ventes, du bénéfice et du Top 5', () => {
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
      boutique_id: 'btq_a',
      patron_id: 'pat_1',
      nom: 'Sucre',
      photo_url: '',
      prix_achat: 500,
      prix_vente: 1000,
      stock_qte: 10,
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
      boutique_id: 'btq_a',
      produit_id: 'p1',
      produit_nom: 'Sucre',
      qte: 10,
      montant_total: 10000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'pat_1',
      vendu_par_nom: 'Patron Test',
      date: now.toISOString(),
      synced: true,
    },
    {
      id: 'app_1',
      ticket_id: 'app_1',
      patron_id: 'pat_1',
      boutique_id: 'btq_a',
      produit_id: 'apport_patron',
      produit_nom: 'Apport Patron : Appoint caisse',
      qte: 1,
      montant_total: 1000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'pat_1',
      vendu_par_nom: 'Patron Test',
      date: now.toISOString(),
      type: 'apport_patron',
      synced: true,
    },
    // Apport d'une autre boutique (ne doit JAMAIS apparaître dans btq_a)
    {
      id: 'app_b',
      ticket_id: 'app_b',
      patron_id: 'pat_1',
      boutique_id: 'btq_b',
      produit_id: 'apport_patron',
      produit_nom: 'Apport Patron Beta',
      qte: 1,
      montant_total: 50000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'pat_1',
      vendu_par_nom: 'Patron Test',
      date: now.toISOString(),
      type: 'apport_patron',
      synced: true,
    },
  ];
  const depenses: Depense[] = [
    {
      id: 'd1',
      boutique_id: 'btq_a',
      patron_id: 'pat_1',
      type: 'Achat urgence',
      montant: 11000,
      cree_par: 'Patron Test',
      date: now.toISOString(),
      synced: true,
    },
  ];

  assert.equal(isApportPatronRecord(ventes[1]), true);
  assert.equal(isApportPatronRecord(ventes[0]), false);
  assert.equal(isNonSaleTransaction(ventes[1]), true);

  // Top 5 ne contient QUE Sucre (pas Apport Patron)
  const top = computeTopSellingProducts(ventes, products, 'today', 5, now);
  assert.equal(top.length, 1);
  assert.equal(top[0].produit_nom, 'Sucre');

  // Inventaire Bilan : Apport Patron compté en entrée (1 000F), PAS en vente (10 000F)
  const report = buildInventaireReport({
    boutiqueId: 'btq_a',
    boutiqueNom: 'Boutique Alpha',
    currentUser: patronUser,
    products,
    ventes,
    depenses,
    periode: 'jour',
    now,
  });

  assert.equal(report.bilan?.totalVentesDeclarees, 10000);
  assert.equal(report.bilan?.nbVentes, 1);
  assert.equal(report.bilan?.totalApportsPatron, 1000);
  assert.equal(report.bilan?.nbApportsPatron, 1);
  assert.equal(report.bilan?.totalAchatsDepenses, 11000);
  // Bénéfice = Ventes (10 000) - Achats (11 000) = -1 000 (Apport Patron n'est pas un profit)
  assert.equal(report.bilan?.beneficePerte, -1000);

  // PDF généré proprement avec la ligne Apports Patron
  const { doc } = createInventairePdfDocument(report, now);
  const bytes = doc.output('arraybuffer');
  assert.ok(bytes.byteLength > 500);
});

console.log(`\nTous les tests Caisse / Apport Patron ont réussi (${passed} / ${passed}).`);
