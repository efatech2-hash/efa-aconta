import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeSanteFinanciere,
  generateSanteFinancierePdf,
  buildSanteFinanciereShareText,
} from '../src/lib/santeFinanciere.ts';
import {
  findProductByBarcode,
  extractTicketIdFromScan,
  normalizeBarcode,
} from '../src/lib/barcode.ts';
import {
  buildSaleReceiptData,
  generateSaleTicketPDFWithQR,
  generateSaleInvoicePDF,
  buildPrintableSaleHtml,
  buildReceiptShareMessage,
  escapeHtml,
  findSaleByTicketId,
  generateReceiptQrDataUrl,
} from '../src/lib/receiptPdf.ts';
import { getHistoriquePeriodStartIso } from '../src/lib/historique.ts';
import type { Depense, Produit, Vente } from '../src/lib/types.ts';

async function main() {
  console.log('=== TEST SUITE 13 : SANTÉ FINANCIÈRE + HISTORIQUE LONG + SCAN + QR + FACTURE + IMPRESSION ===');

  const now = new Date('2026-12-30T12:00:00.000Z');
  const todayIso = '2026-12-30T10:00:00.000Z';
  const oldIso = '2026-12-10T10:00:00.000Z';

  // ------------------------------------------------------------------
  // 1. Santé financière : exemple exact de l'utilisateur
  //    vendu 30000, marge 12000, dépenses 2000, achats 5000
  //    => bénéfice net = 5000, argent en caisse = 23000
  // ------------------------------------------------------------------
  const products: Produit[] = [
    {
      id: 'p1',
      boutique_id: 'btq-A',
      patron_id: 'btq-A',
      nom: 'Riz 5kg',
      photo_url: '',
      prix_achat: 1800,
      prix_vente: 3000,
      stock_qte: 10,
      seuil_alerte: 2,
      code_barre: '6194001111111',
      created_at: oldIso,
    },
    {
      id: 'p2',
      boutique_id: 'btq-A',
      patron_id: 'btq-A',
      nom: 'Huile sans coût',
      photo_url: '',
      prix_achat: 0,
      prix_vente: 1500,
      stock_qte: 4,
      seuil_alerte: 1,
      code_barre: '6194002222222',
      created_at: oldIso,
    },
    {
      id: 'p-other',
      boutique_id: 'btq-B',
      patron_id: 'btq-B',
      nom: 'Produit Boutique B',
      photo_url: '',
      prix_achat: 500,
      prix_vente: 1000,
      stock_qte: 50,
      seuil_alerte: 5,
      code_barre: '9999999999999',
      created_at: oldIso,
    },
  ];

  const ventes: Vente[] = [
    {
      id: 'v1',
      ticket_id: 'tck-1001',
      boutique_id: 'btq-A',
      patron_id: 'btq-A',
      produit_id: 'p1',
      produit_nom: 'Riz 5kg',
      qte: 10,
      montant_total: 30000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'emp-1',
      vendu_par_nom: 'Kofi',
      date: todayIso,
      status: 'active',
      synced: true,
    },
    {
      id: 'v-other',
      ticket_id: 'tck-9999',
      boutique_id: 'btq-B',
      patron_id: 'btq-B',
      produit_id: 'p-other',
      produit_nom: 'Produit Boutique B',
      qte: 1,
      montant_total: 50000,
      est_credit: false,
      reste_a_payer: 0,
      vendu_par_id: 'emp-b',
      vendu_par_nom: 'Yao',
      date: todayIso,
      status: 'active',
      synced: true,
    },
  ];

  const depenses: Depense[] = [
    {
      id: 'd1',
      boutique_id: 'btq-A',
      patron_id: 'btq-A',
      type: 'transport',
      montant: 2000,
      cree_par: 'Patron',
      date: todayIso,
      synced: true,
    },
    {
      id: 'd2',
      boutique_id: 'btq-A',
      patron_id: 'btq-A',
      type: 'achat_marchandise',
      montant: 5000,
      cree_par: 'Patron',
      date: todayIso,
      synced: true,
    },
  ];

  const reportJour = computeSanteFinanciere({
    products,
    ventes,
    depenses,
    periode: 'jour',
    boutiqueId: 'btq-A',
    now,
  });

  assert.equal(reportJour.jAiVendu, 30000, 'jAiVendu doit être 30000');
  assert.equal(reportJour.maMarge, 12000, 'maMarge doit être 12000');
  assert.equal(reportJour.depenses, 2000, 'depenses doit être 2000');
  assert.equal(reportJour.achatsMarchandise, 5000, 'achatsMarchandise doit être 5000');
  assert.equal(reportJour.beneficeNet, 5000, 'beneficeNet doit être 5000 (12000 - 2000 - 5000)');
  assert.equal(reportJour.argentEnCaisse, 23000, 'argentEnCaisse doit être 23000 (30000 - 2000 - 5000)');

  // Stock actuel indépendant de la période (10*3000 + 4*1500 = 36000)
  const report12m = computeSanteFinanciere({
    products,
    ventes,
    depenses,
    periode: '12mois',
    boutiqueId: 'btq-A',
    now,
  });
  assert.equal(reportJour.stockActuelValeur, 36000);
  assert.equal(report12m.stockActuelValeur, reportJour.stockActuelValeur, 'Stock actuel identique quelle que soit la période');

  // Article sans coût -> coût = 0 et apparaît dans articlesSansCout
  const reportMissingCost = computeSanteFinanciere({
    products,
    ventes: [
      {
        id: 'v-nocost',
        ticket_id: 'tck-nocost',
        boutique_id: 'btq-A',
        patron_id: 'btq-A',
        produit_id: 'p2',
        produit_nom: 'Huile sans coût',
        qte: 2,
        montant_total: 3000,
        est_credit: false,
        reste_a_payer: 0,
        vendu_par_id: 'emp-1',
        vendu_par_nom: 'Kofi',
        date: todayIso,
        status: 'active',
        synced: true,
      },
    ],
    depenses: [],
    periode: 'jour',
    boutiqueId: 'btq-A',
    now,
  });
  assert.equal(reportMissingCost.maMarge, 3000);
  assert.deepEqual(reportMissingCost.articlesSansCout, ['Huile sans coût']);

  // PDF + texte partage WhatsApp Santé financière
  const santePdf = generateSanteFinancierePdf(reportJour, 'Boutique Lomé');
  const santePdfOut = santePdf.pdfDoc.output('arraybuffer');
  const santeMagic = Buffer.from(santePdfOut).subarray(0, 4).toString('ascii');
  assert.equal(santeMagic, '%PDF', 'PDF Santé financière invalide');
  const shareText = buildSanteFinanciereShareText(reportJour, 'Boutique Lomé');
  assert.ok(shareText.includes('30') && shareText.includes('5'));
  console.log('✓ 1. Santé financière : maths exactes (30000/12000/2000/5000 => 5000 & 23000), coût=0, stock indépendant, PDF %PDF');

  // ------------------------------------------------------------------
  // 2. Historique des actions > 24h (aucune suppression auto)
  // ------------------------------------------------------------------
  const histSource = fs.readFileSync('src/lib/historique.ts', 'utf8');
  assert.ok(!histSource.includes('.delete().lt('), 'historique.ts ne doit plus supprimer après 24h dans Supabase');
  assert.ok(!histSource.includes('.below(cutoff24h).delete()'), 'historique.ts ne doit plus supprimer après 24h dans Dexie');
  assert.equal(getHistoriquePeriodStartIso('all', now), null);
  assert.ok(getHistoriquePeriodStartIso('today', now)?.startsWith('2026-12-30T00:00:00'));
  assert.ok(getHistoriquePeriodStartIso('12months', now)?.startsWith('2025-12-30T00:00:00'));

  const sqlMig = fs.readFileSync('supabase/migrations/20261230_000009_barcode_and_long_history.sql', 'utf8');
  assert.ok(!sqlMig.toLowerCase().includes('alter table public.subscriptions'), 'La migration ne doit pas toucher public.subscriptions');
  assert.ok(sqlMig.includes('code_barre'), 'La migration doit ajouter code_barre');
  assert.ok(sqlMig.includes('clean_old_historique'), 'La migration doit désactiver clean_old_historique');
  assert.ok(sqlMig.includes("NOTIFY pgrst, 'reload schema'"));

  const histUiSource = fs.readFileSync('src/components/HistoriqueScreen.tsx', 'utf8');
  assert.ok(histUiSource.includes("useState<HistoriquePeriod>('today')"), "HistoriqueScreen doit s'ouvrir sur Aujourd'hui par défaut");
  assert.ok(histUiSource.includes('Charger plus'));

  const monArgentSource = fs.readFileSync('src/components/MonArgentScreen.tsx', 'utf8');
  assert.ok(monArgentSource.includes('activeVentesToday'), 'Mon Argent > Transactions doit rester filtré sur 24h');
  console.log('✓ 2. Historique long > 24h, période défaut today, Charger plus, Mon Argent 24h intact');

  // ------------------------------------------------------------------
  // 3. Scan code-barres & isolation boutique
  // ------------------------------------------------------------------
  assert.equal(normalizeBarcode('  619 400 111  '), '619400111');
  const foundProd = findProductByBarcode(
    products.filter((p) => p.boutique_id === 'btq-A'),
    '6194001111111'
  );
  assert.equal(foundProd?.id, 'p1');
  assert.equal(
    findProductByBarcode(
      products.filter((p) => p.boutique_id === 'btq-A'),
      '9999999999999'
    ),
    undefined,
    'Un produit Boutique B ne doit jamais remonter dans Boutique A'
  );
  assert.equal(extractTicketIdFromScan('FAC-tck-1001'), 'tck-1001');
  assert.equal(extractTicketIdFromScan('tck-1001'), 'tck-1001');
  assert.equal(extractTicketIdFromScan('   '), null);
  console.log('✓ 3. Scan code-barres / QR : normalisation, inconnu, isolation boutique');

  // ------------------------------------------------------------------
  // 4. Anti-double-clic (useRef mutex) présent sur tous les formulaires critiques
  // ------------------------------------------------------------------
  assert.ok(monArgentSource.includes('depenseLockRef.current'));
  assert.ok(monArgentSource.includes('achatLockRef.current'));
  assert.ok(monArgentSource.includes('apportLockRef.current'));
  assert.ok(monArgentSource.includes('rembLockRef.current'));
  assert.ok(fs.readFileSync('src/components/VendreScreen.tsx', 'utf8').includes('saleLockRef.current'));
  assert.ok(fs.readFileSync('src/components/StockScreen.tsx', 'utf8').includes('saveLockRef.current'));
  assert.ok(fs.readFileSync('src/components/AjouterStockScreen.tsx', 'utf8').includes('saveLockRef.current'));
  assert.ok(fs.readFileSync('src/components/NouvelArrivageModal.tsx', 'utf8').includes('savingRef.current'));
  console.log('✓ 4. Anti-double-clic (useRef) vérifié sur tous les écrans critiques');

  // ------------------------------------------------------------------
  // 5. QR code reçu + isolation stricte par boutique et rôle
  // ------------------------------------------------------------------
  const qrDataUrl = await generateReceiptQrDataUrl('tck-1001');
  assert.ok(qrDataUrl && qrDataUrl.startsWith('data:image/png;base64,'), 'QR code DataURL invalide');

  const patronA = { id: 'btq-A', role: 'patron' as const };
  const vendeurA1 = { id: 'emp-1', role: 'vendeur' as const };
  const vendeurA2 = { id: 'emp-2', role: 'vendeur' as const };

  assert.equal(findSaleByTicketId('tck-1001', ventes, patronA, 'btq-A')?.id, 'v1');
  assert.equal(findSaleByTicketId('tck-1001', ventes, vendeurA1, 'btq-A')?.id, 'v1');
  assert.equal(findSaleByTicketId('tck-1001', ventes, vendeurA2, 'btq-A'), null, 'Un vendeur ne doit pas voir la vente d’un collègue');
  assert.equal(findSaleByTicketId('tck-9999', ventes, patronA, 'btq-A'), null, 'Un QR d’une autre boutique ne doit JAMAIS fuiter');
  console.log('✓ 5. QR code reçu généré + isolation boutique & rôle stricte');

  // ------------------------------------------------------------------
  // 6. Ticket 58mm / 80mm + Facture A4 PDF
  // ------------------------------------------------------------------
  const receiptData = buildSaleReceiptData(ventes[0], {
    nomBoutique: 'Boutique <EFA> & Co',
    boutiqueAdresse: 'Lomé, Tokoin',
    boutiqueTelephone: '+228 90 00 00 00',
    allSales: ventes,
    sellerRoleLabel: 'Vendeur',
  });
  const pdf80 = await generateSaleTicketPDFWithQR(receiptData, 80);
  const pdf58 = await generateSaleTicketPDFWithQR(receiptData, 58);
  const pdfA4 = await generateSaleInvoicePDF(receiptData);
  assert.equal(Buffer.from(pdf80.pdfDoc.output('arraybuffer')).subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(Buffer.from(pdf58.pdfDoc.output('arraybuffer')).subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(Buffer.from(pdfA4.pdfDoc.output('arraybuffer')).subarray(0, 4).toString('ascii'), '%PDF');
  assert.ok(pdfA4.fileName.startsWith('Facture-'));
  console.log('✓ 6. Ticket 58mm, Ticket 80mm et Facture A4 générés (%PDF valides)');

  // ------------------------------------------------------------------
  // 7. Impression directe HTML échappé (XSS safe) + partage WhatsApp
  // ------------------------------------------------------------------
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  const htmlA4 = buildPrintableSaleHtml(receiptData, 'a4', qrDataUrl);
  const html58 = buildPrintableSaleHtml(receiptData, '58mm', qrDataUrl);
  const html80 = buildPrintableSaleHtml(receiptData, '80mm', qrDataUrl);
  assert.ok(htmlA4.includes('Boutique &lt;EFA&gt; &amp; Co'));
  assert.ok(!htmlA4.includes('Boutique <EFA> & Co'));
  assert.ok(html58.includes('size: 58mm auto'));
  assert.ok(html80.includes('size: 80mm auto'));
  assert.ok(htmlA4.includes('data:image/png;base64,'));
  const waMsg = buildReceiptShareMessage(receiptData, 'facture');
  assert.ok(waMsg.includes('FACTURE') && waMsg.includes('tck-1001'));
  console.log('✓ 7. Impression directe 58mm/80mm/A4 sécurisée XSS + message WhatsApp OK');

  console.log('\n🎉 TOUS LES TESTS SUITE 13 ONT RÉUSSI !');
}

main().catch((err) => {
  console.error('❌ ÉCHEC TEST SUITE 13:', err);
  process.exit(1);
});
