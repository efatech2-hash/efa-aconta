import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeTopSellingProducts, filterVentesByPeriod, formatDateInLome } from '../src/lib/topSelling';
import { getOptimizedProductImageUrl, DEFAULT_PRODUCT_IMAGE } from '../src/lib/imageUtils';
import type { Produit, Vente } from '../src/lib/types';

function makeProd(id: string, nom: string, photo_url = ''): Produit {
  return {
    id,
    patron_id: 'btq_1',
    boutique_id: 'btq_1',
    nom,
    photo_url,
    categorie: 'Mode',
    prix_achat: 1000,
    prix_vente: 2000,
    stock_qte: 10,
    seuil_alerte: 2,
    created_at: '2026-12-01T00:00:00.000Z',
  };
}

function makeVente(
  id: string,
  produit_id: string,
  produit_nom: string,
  qte: number,
  montant_total: number,
  date: string,
  opts?: Partial<Vente> & { type?: string }
): Vente {
  return {
    id,
    ticket_id: id,
    patron_id: 'btq_1',
    boutique_id: 'btq_1',
    produit_id,
    produit_nom,
    qte,
    montant_total,
    est_credit: false,
    reste_a_payer: 0,
    status: 'active',
    vendu_par_id: 'u1',
    vendu_par_nom: 'Patron',
    vendu_par_genre: 'femme',
    date,
    synced: true,
    ...opts,
  };
}

async function runTests() {
  console.log('🧪 Running Missions 1, 2 & 3 tests...');

  // --- MISSION 1 : Legal checkbox & modals ---
  const welcomeSrc = fs.readFileSync('src/components/WelcomeAuthScreen.tsx', 'utf8');
  assert.ok(
    welcomeSrc.includes("J&apos;accepte les") &&
      welcomeSrc.includes("Conditions d&apos;utilisation") &&
      welcomeSrc.includes('Politique de confidentialité') &&
      welcomeSrc.includes('text-blue-600 underline'),
    'WelcomeAuthScreen must display exact legal checkbox text with blue underlined modal links'
  );
  assert.ok(
    welcomeSrc.includes('disabled={!acceptedLegal || isLoading}'),
    'Create account submit button must stay disabled until legal checkbox is checked'
  );
  assert.ok(
    welcomeSrc.includes("setOpenLegalModal('conditions')") &&
      welcomeSrc.includes("setOpenLegalModal('confidentialite')"),
    'Legal links must open their respective modals'
  );

  const settingsSrc = fs.readFileSync('src/components/SettingsModal.tsx', 'utf8');
  assert.ok(
    settingsSrc.includes("Conditions d&apos;utilisation") &&
      settingsSrc.includes('Politique de confidentialité') &&
      settingsSrc.includes("setOpenLegalModal('conditions')") &&
      settingsSrc.includes("setOpenLegalModal('confidentialite')"),
    'SettingsModal must include both legal rows opening the same modals'
  );

  const legalSrc = fs.readFileSync('src/components/LegalModals.tsx', 'utf8');
  assert.ok(
    legalSrc.includes('YESSOUFOU malik') &&
      legalSrc.includes('1. Présentation') &&
      legalSrc.includes('5. Paiements et Abonnement') &&
      legalSrc.includes('8. Suspension du compte') &&
      legalSrc.includes('10. Contact') &&
      legalSrc.includes('efatech2@gmail.com / (+228) 96100972') &&
      legalSrc.includes('Dernière mise à jour : 10/12/2026') &&
      legalSrc.includes('1. Qui sommes-nous ?') &&
      legalSrc.includes('2. Quelles données nous collectons ?') &&
      legalSrc.includes('5. Sécurité de tes données') &&
      legalSrc.includes('7. Tes droits') &&
      legalSrc.includes('Fermer'),
    'LegalModals must include verbatim Conditions and Confidentialite sections 1 to 10 and Fermer button'
  );

  // --- MISSION 2 : Optimization & Image Utils ---
  assert.equal(getOptimizedProductImageUrl('', 320), DEFAULT_PRODUCT_IMAGE);
  assert.equal(
    getOptimizedProductImageUrl('https://images.unsplash.com/photo-123?auto=format&fit=crop&w=1080&q=80', 320),
    'https://images.unsplash.com/photo-123?auto=format&fit=crop&w=320&q=70'
  );
  assert.equal(
    getOptimizedProductImageUrl('https://example.supabase.co/storage/v1/object/public/efa-photos/a.jpg', 320),
    'https://example.supabase.co/storage/v1/object/public/efa-photos/a.jpg'
  );

  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  const vendreSrc = fs.readFileSync('src/components/VendreScreen.tsx', 'utf8');
  const stockSrc = fs.readFileSync('src/components/StockScreen.tsx', 'utf8');
  assert.ok(appSrc.includes('lastRemoteSyncRef') && appSrc.includes('Promise.allSettled'), 'App.tsx must use parallel queries + short TTL sync cache');
  assert.ok(vendreSrc.includes('React.memo') && vendreSrc.includes('loading="lazy"') && vendreSrc.includes('VENDRE_PAGE_SIZE'), 'VendreScreen must use memoized tiles, lazy images, and progressive pagination');
  assert.ok(stockSrc.includes('React.memo') && stockSrc.includes('loading="lazy"') && stockSrc.includes('stockFetchCache'), 'StockScreen must use memoized cards, lazy images, and fetch cache');

  // --- MISSION 3 : Articles les plus vendus ---
  const monArgentSrc = fs.readFileSync('src/components/MonArgentScreen.tsx', 'utf8');
  assert.ok(
    monArgentSrc.includes('Articles les plus vendus') &&
      monArgentSrc.includes("Aujourd'hui") &&
      monArgentSrc.includes('Cette semaine') &&
      monArgentSrc.includes('Ce mois') &&
      monArgentSrc.includes('Aucune vente pour le moment') &&
      monArgentSrc.includes('canViewBeneficesAndAmounts'),
    'MonArgentScreen must display Articles les plus vendus section, filters, empty state, and role visibility checks'
  );

  // Date reference: Wednesday 2026-12-09T14:00:00Z in Africa/Lome (Monday = 2026-12-07, Sunday = 2026-12-13)
  const nowRef = new Date('2026-12-09T14:00:00.000Z');
  assert.equal(formatDateInLome(nowRef), '2026-12-09');

  const prods: Produit[] = [
    makeProd('p1', 'Robe Wax', 'https://example.com/p1.jpg'),
    makeProd('p2', 'Chemise Lin', 'https://example.com/p2.jpg'),
    makeProd('p3', 'Sac Cuir', 'https://example.com/p3.jpg'),
    makeProd('p4', 'Sandales', 'https://example.com/p4.jpg'),
    makeProd('p5', 'Chapeau', 'https://example.com/p5.jpg'),
    makeProd('p6', 'Ceinture', 'https://example.com/p6.jpg'),
  ];

  const ventes: Vente[] = [
    // Today (2026-12-09)
    makeVente('v1', 'p1', 'Robe Wax', 5, 25000, '2026-12-09T10:00:00.000Z'),
    makeVente('v2', 'p1', 'Robe Wax', 3, 15000, '2026-12-09T11:00:00.000Z'), // p1 today = 8
    makeVente('v3', 'p2', 'Chemise Lin', 10, 30000, '2026-12-09T09:00:00.000Z'), // p2 today = 10
    makeVente('v4', 'p3', 'Sac Cuir', 2, 12000, '2026-12-09T08:00:00.000Z'),
    makeVente('v5', 'p4', 'Sandales', 4, 8000, '2026-12-09T08:30:00.000Z'),
    makeVente('v6', 'p5', 'Chapeau', 1, 2000, '2026-12-09T07:00:00.000Z'),
    makeVente('v7', 'p6', 'Ceinture', 1, 1500, '2026-12-09T06:00:00.000Z'), // tie qty=1, lower montant -> dropped from top 5
    // Deleted sale must be ignored
    makeVente('v_del', 'p6', 'Ceinture', 50, 75000, '2026-12-09T12:00:00.000Z', { status: 'supprimée' }),
    makeVente('v_del2', 'p6', 'Ceinture', 50, 75000, '2026-12-09T12:05:00.000Z', { is_deleted: true }),
    // Non-product expense / repayment transactions must be ignored
    makeVente('v_dep', 'depense', 'Dépense: Charbon', 1, 5000, '2026-12-09T12:10:00.000Z', { type: 'depense' }),
    makeVente('v_remb', 'remboursement_credit', 'Remboursement crédit', 1, 10000, '2026-12-09T12:15:00.000Z', { type: 'remboursement_credit' }),
    // Earlier this week (Monday 2026-12-07)
    makeVente('v_week', 'p3', 'Sac Cuir', 20, 120000, '2026-12-07T15:00:00.000Z'),
    // Earlier this month (2026-12-02, outside week)
    makeVente('v_month', 'p4', 'Sandales', 30, 60000, '2026-12-02T15:00:00.000Z'),
    // Previous month (must be excluded from all 3 filters)
    makeVente('v_prev', 'p6', 'Ceinture', 100, 150000, '2026-11-28T15:00:00.000Z'),
  ];

  // Empty list -> []
  assert.deepEqual(computeTopSellingProducts([], prods, 'today', 5, nowRef), []);

  // Today -> Top 5 sorted descending by qte then montant
  const topToday = computeTopSellingProducts(ventes, prods, 'today', 5, nowRef);
  assert.equal(topToday.length, 5);
  assert.deepEqual(
    topToday.map((i) => ({ id: i.produit_id, qte: i.totalQte, montant: i.totalMontant })),
    [
      { id: 'p2', qte: 10, montant: 30000 },
      { id: 'p1', qte: 8, montant: 40000 },
      { id: 'p4', qte: 4, montant: 8000 },
      { id: 'p3', qte: 2, montant: 12000 },
      { id: 'p5', qte: 1, montant: 2000 }, // Chapeau (2000) beats Ceinture (1500)
    ]
  );
  assert.equal(topToday[0].photo_url, 'https://example.com/p2.jpg');

  // Week -> p3 jumps to #1 with 22
  const topWeek = computeTopSellingProducts(ventes, prods, 'week', 5, nowRef);
  assert.equal(topWeek[0].produit_id, 'p3');
  assert.equal(topWeek[0].totalQte, 22);
  assert.equal(topWeek[0].totalMontant, 132000);

  // Month -> p4 jumps to #1 with 34; p6 never includes November sales
  const topMonth = computeTopSellingProducts(ventes, prods, 'month', 5, nowRef);
  assert.equal(topMonth[0].produit_id, 'p4');
  assert.equal(topMonth[0].totalQte, 34);
  assert.equal(filterVentesByPeriod(ventes, 'month', nowRef).some((v) => v.id === 'v_prev'), false);

  console.log('✅ ALL MISSIONS 1, 2 & 3 TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('❌ Test failure:', err);
  process.exit(1);
});
