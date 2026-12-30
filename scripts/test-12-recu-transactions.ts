import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  canDownloadSaleReceipt,
  buildSaleReceiptData,
  generateSaleTicketPDF,
} from '../src/lib/receiptPdf';
import { PLAN_CONFIGS } from '../src/lib/checkLimits';
import type { Vente, Credit, CurrentUser } from '../src/lib/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

const patronUser: CurrentUser = { id: 'btq_1', nom: 'Awa Patronne', role: 'patron', genre: 'femme' };
const gerantUser: CurrentUser = { id: 'emp_g1', nom: 'Kossi Gérant', role: 'gerant', genre: 'homme' };
const caissierUser: CurrentUser = { id: 'emp_c1', nom: 'Ama Caissière', role: 'caissier', genre: 'femme' };
const vendeurA: CurrentUser = { id: 'emp_v1', nom: 'Yao Vendeur', role: 'vendeur', genre: 'homme' };
const vendeurB: CurrentUser = { id: 'emp_v2', nom: 'Sika Vendeuse', role: 'vendeur', genre: 'femme' };

const baseSale = (overrides: Partial<Vente> = {}): Vente => ({
  id: 'vte_1',
  ticket_id: 'tck_100',
  boutique_id: 'btq_1',
  patron_id: 'btq_1',
  produit_id: 'prod_1',
  produit_nom: 'Pagne Wax',
  qte: 2,
  montant_total: 8000, // Prix ajusté 4 000 F au lieu de 5 000 F au stock
  client_nom: 'Client Comptant',
  est_credit: false,
  reste_a_payer: 0,
  vendu_par_id: 'btq_1',
  employee_id: null,
  vendu_par_nom: 'Awa Patronne',
  vendu_par_genre: 'femme',
  date: '2026-12-25T14:30:00.000Z',
  status: 'active',
  is_deleted: false,
  synced: true,
  ...overrides,
});

// =========================================================================
// 1. VENTE COMPTANT + RABAIS + PDF VALIDE IDENTIQUE
// =========================================================================
test('Test Patron: vente comptant + rabais -> reçu PDF identique avec prix ajusté', () => {
  const sale = baseSale();
  const data = buildSaleReceiptData(sale, {
    nomBoutique: 'Boutique Étoile',
    sellerRoleLabel: 'Patronne',
  });

  assert.equal(data.ticketId, 'tck_100');
  assert.equal(data.nomBoutique, 'Boutique Étoile');
  assert.equal(data.estCredit, false);
  assert.equal(data.total, 8000);
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].prix_unitaire_negocie, 4000); // Prix ajusté conservé, jamais prix stock

  const { pdfDoc, fileName } = generateSaleTicketPDF(data);
  assert.equal(fileName, 'Ticket-tck_100.pdf');
  const rawPdf = pdfDoc.output();
  assert.ok(rawPdf.startsWith('%PDF'), 'Doit produire un vrai PDF');
  assert.ok(rawPdf.includes('TICKET DE CAISSE OFFICIEL'));
  assert.ok(rawPdf.includes('tck_100'));
  assert.ok(rawPdf.includes('4 000') || rawPdf.includes('4000') || rawPdf.includes('4\u00a0000') || rawPdf.includes('4\u202f000'));
  assert.ok(rawPdf.includes('COMPTANT'));
  assert.ok(rawPdf.includes('PAY'));
  assert.ok(rawPdf.includes('EFA ACONTA'), 'Contient le footer EFA ACONTA');
});

// =========================================================================
// 2. VENTE À CRÉDIT : PAYÉ, RESTE, CLIENT
// =========================================================================
test('Test Crédit: affiche montant payé, reste à payer et nom du client', () => {
  const creditSale = baseSale({
    id: 'vte_credit_1',
    ticket_id: 'tck_credit_1',
    montant_total: 13000,
    qte: 1,
    est_credit: true,
    reste_a_payer: 3000,
    client_nom: 'Mme Koffi',
  });
  const data = buildSaleReceiptData(creditSale, {
    nomBoutique: 'Boutique Étoile',
    sellerRoleLabel: 'Patronne',
  });
  assert.equal(data.estCredit, true);
  assert.equal(data.total, 13000);
  assert.equal(data.montantPaye, 10000);
  assert.equal(data.resteAPayer, 3000);
  assert.equal(data.clientNom, 'Mme Koffi');

  const { pdfDoc } = generateSaleTicketPDF(data);
  const rawPdf = pdfDoc.output();
  assert.ok(rawPdf.includes('Mme Koffi'));
  assert.ok(rawPdf.includes('VENTE'));
  assert.ok(rawPdf.includes('Montant pay'));
  assert.ok(rawPdf.includes('Reste'));
});

test('Test Crédit: fallback sur table credits uniquement si reste_a_payer manquant sur ancienne vente', () => {
  const oldCreditSale = baseSale({
    id: 'vte_old_cred',
    ticket_id: 'tck_old_cred',
    montant_total: 20000,
    qte: 2,
    est_credit: true,
    reste_a_payer: undefined as unknown as number,
    client_nom: 'Ali',
  });
  const credits: Credit[] = [
    {
      id: 'vte_old_cred',
      boutique_id: 'btq_1',
      patron_id: 'btq_1',
      client_nom: 'Ali',
      montant_total: 20000,
      montant_initial: 20000,
      montant_paye: 5000,
      reste_a_payer: 15000,
      dernier_paiement: '2026-12-25T10:00:00.000Z',
      synced: true,
    },
  ];
  const data = buildSaleReceiptData(oldCreditSale, { credits });
  assert.equal(data.montantPaye, 5000);
  assert.equal(data.resteAPayer, 15000);
});

// =========================================================================
// 3. MULTI-ARTICLES + PRIX FRACTION + RABAIS
// =========================================================================
test('Test Multi-articles: items sauvegardés conservent fraction et rabais exacts', () => {
  const multiSale = baseSale({
    id: 'vte_m1',
    ticket_id: 'tck_multi',
    montant_total: 12000,
    items: [
      {
        id: 'i1',
        produit_id: 'p1',
        produit_nom: 'Tissu Hollandais',
        qte: 0.75,
        prix_unitaire_negocie: 10666.67,
        sous_total: 8000,
        isFractionPrice: true,
      } as any,
      {
        id: 'i2',
        produit_id: 'p2',
        produit_nom: 'Savon',
        qte: 2,
        prix_unitaire_negocie: 2000,
        sous_total: 4000,
      },
    ],
  });
  const data = buildSaleReceiptData(multiSale);
  assert.equal(data.items.length, 2);
  assert.equal(data.items[0].isFractionPrice, true);
  assert.equal(data.items[0].sous_total, 8000);
  assert.equal(data.items[1].prix_unitaire_negocie, 2000);
  assert.equal(data.total, 12000);

  const { pdfDoc } = generateSaleTicketPDF(data);
  const rawPdf = pdfDoc.output();
  assert.ok(rawPdf.includes('prix fixe'));
  assert.ok(rawPdf.includes('Savon'));
});

test('Test Multi-articles: regroupement par ticket_id isolé par boutique', () => {
  const row1 = baseSale({ id: 'r1', ticket_id: 'tck_grp', produit_nom: 'Riz', qte: 2, montant_total: 6000 });
  const row2 = baseSale({ id: 'r2', ticket_id: 'tck_grp', produit_nom: 'Huile', qte: 1, montant_total: 3500 });
  const otherStore = baseSale({ id: 'r3', boutique_id: 'btq_2', patron_id: 'btq_2', ticket_id: 'tck_grp', produit_nom: 'INTRUS', qte: 1, montant_total: 99999 });

  const data = buildSaleReceiptData(row1, { allSales: [row1, row2, otherStore] });
  assert.equal(data.items.length, 2);
  assert.equal(data.total, 9500);
  assert.equal(data.items.some((i) => i.produit_nom === 'INTRUS'), false);
});

// =========================================================================
// 4. ANCIENNE TRANSACTION INCOMPLÈTE : ZÉRO CRASH, ZÉRO NaN, ZÉRO FAUX 0 F
// =========================================================================
test('Test Données incomplètes: aucun NaN, aucune erreur, aucun faux 0 F', () => {
  const incomplete = baseSale({
    produit_nom: 'Ancien article',
    qte: 0,
    montant_total: undefined as unknown as number,
    client_nom: '',
    date: 'date-invalide',
  });
  const data = buildSaleReceiptData(incomplete);
  assert.equal(data.total, null);
  assert.equal(data.items[0].prix_unitaire_negocie, null);
  assert.equal(data.items[0].sous_total, null);

  const { pdfDoc } = generateSaleTicketPDF(data);
  const rawPdf = pdfDoc.output();
  assert.ok(rawPdf.startsWith('%PDF'));
  assert.equal(rawPdf.includes('NaN'), false);
  assert.equal(rawPdf.includes('0 F CFA'), false);
});

// =========================================================================
// 5. CONTRÔLE D'ACCÈS STRICT PAR RÔLE & BOUTIQUE
// =========================================================================
test('Test Rôles: Patron / Gérant / Caissier vs Vendeur vs autre boutique', () => {
  const salePatron = baseSale({ vendu_par_id: 'btq_1', employee_id: null });
  const saleVendeurA = baseSale({ vendu_par_id: 'emp_v1', employee_id: 'emp_v1', vendu_par_nom: 'Yao Vendeur' });
  const saleVendeurB = baseSale({ vendu_par_id: 'emp_v2', employee_id: 'emp_v2', vendu_par_nom: 'Sika Vendeuse' });
  const saleOtherBtq = baseSale({ boutique_id: 'btq_2', patron_id: 'btq_2' });
  const saleDeleted = baseSale({ status: 'supprimée' });
  const saleApport = baseSale({ type: 'apport_patron', produit_nom: 'Apport Patron' });

  // Patron, Gérant, Caissier : toutes ventes actives de leur boutique uniquement
  for (const u of [patronUser, gerantUser, caissierUser]) {
    assert.equal(canDownloadSaleReceipt(u, salePatron, 'btq_1'), true);
    assert.equal(canDownloadSaleReceipt(u, saleVendeurA, 'btq_1'), true);
    assert.equal(canDownloadSaleReceipt(u, saleOtherBtq, 'btq_1'), false);
    assert.equal(canDownloadSaleReceipt(u, saleDeleted, 'btq_1'), false);
    assert.equal(canDownloadSaleReceipt(u, saleApport, 'btq_1'), false);
  }

  // Vendeur A : UNIQUEMENT ses propres ventes dans sa boutique
  assert.equal(canDownloadSaleReceipt(vendeurA, saleVendeurA, 'btq_1'), true);
  assert.equal(canDownloadSaleReceipt(vendeurA, salePatron, 'btq_1'), false);
  assert.equal(canDownloadSaleReceipt(vendeurA, saleVendeurB, 'btq_1'), false);
  assert.equal(canDownloadSaleReceipt(vendeurA, { ...saleVendeurA, boutique_id: 'btq_2' }, 'btq_1'), false);
  assert.equal(canDownloadSaleReceipt(vendeurA, { ...saleVendeurA, status: 'supprimée' }, 'btq_1'), false);
});

// =========================================================================
// 6. VÉRIFICATIONS STATIQUES UI, SÉPARATION BOUTONS, 24H & MICRO PRO
// =========================================================================
test('Test UI MonArgentScreen: reçu gauche, suppression droite (Patron seul), 24h inchangé', () => {
  const src = read('src/components/MonArgentScreen.tsx');
  assert.ok(src.includes('buildSaleReceiptData') && src.includes('ReceiptActionModal'), 'Utilise buildSaleReceiptData + ReceiptActionModal');
  assert.ok(src.includes('canDownloadSaleReceipt(currentUser, v, activeBoutiqueId)'), 'Garde rôle/boutique présent');

  const downloadIdx = src.indexOf('aria-label="Ticket / Facture / Imprimer"');
  const deleteIdx = src.indexOf('aria-label="Annuler/Supprimer cette vente"');
  assert.ok(downloadIdx > 0 && deleteIdx > downloadIdx, 'Bouton téléchargement placé à GAUCHE du bouton suppression');
  assert.ok(src.includes('gap-4 pl-1'), 'Espace clair anti-fausse-touche entre téléchargement et suppression');
  assert.ok(src.includes("{currentUser.role === 'patron' && (\n                        <button"), 'Suppression strictement réservée au Patron');
  assert.ok(src.includes('activeVentes.filter((v) => isDateToday(v.date))'), 'Filtre 24h Transactions inchangé');
  assert.ok(src.includes('!isApportPatronRecord(v)'), 'Apport Patron exclu des reçus de vente');
});

test('Test UI MesVentesScreen & App.tsx: Vendeur télécharge ses propres ventes sans suppression ni Mon Argent', () => {
  const mesVentesSrc = read('src/components/MesVentesScreen.tsx');
  assert.ok(mesVentesSrc.includes('buildSaleReceiptData') && mesVentesSrc.includes('ReceiptActionModal'));
  assert.ok(mesVentesSrc.includes('canDownloadSaleReceipt(currentUser, v, activeBoutiqueId)'));
  assert.equal(mesVentesSrc.includes('Trash2'), false, 'Aucun bouton suppression dans MesVentesScreen');

  const appSrc = read('src/App.tsx');
  assert.ok(
    appSrc.includes("activeTab === 'mon-argent' && currentUser && (currentUser.role === 'patron' || isGerantRole(currentUser.role) || isCaissierRole(currentUser.role))"),
    'Vendeur toujours bloqué de Mon Argent'
  );
  assert.ok(appSrc.includes('nomBoutique={patron.nom_boutique}'), 'Nom boutique transmis à MesVentesScreen');
});

test('Test VendreScreen & Micro Pro inchangés', () => {
  const vendreSrc = read('src/components/VendreScreen.tsx');
  assert.ok(vendreSrc.includes('generateSaleTicketPDF'), 'VendreScreen réutilise le même template PDF unique');
  assert.equal(PLAN_CONFIGS.trial.hasVocal, false);
  assert.equal(PLAN_CONFIGS.free.hasVocal, false);
  assert.equal(PLAN_CONFIGS.populaire.hasVocal, false);
  assert.equal(PLAN_CONFIGS.pro.hasVocal, true);
});

console.log(`\nALL ${passed} MODIFICATION 12 TESTS PASSED`);
