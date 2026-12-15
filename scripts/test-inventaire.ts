import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildInventaireReport,
  createInventairePdfDocument,
  formatFcfaSafe,
  getPeriodeBounds,
} from '../src/lib/inventaire';
import type { CurrentUser, Depense, Produit, Vente } from '../src/lib/types';

console.log('=== TEST SUITE : INVENTAIRE & BILAN (100% ISOLÉ PAR BOUTIQUE) ===');

// Date de référence fixe : Mercredi 16 Décembre 2026 à 12:00 UTC (Lomé)
const NOW = new Date('2026-12-16T12:00:00.000Z');

// 1. Vérification des bornes de période (Jour / Semaine / Mois)
{
  const jour = getPeriodeBounds('jour', NOW);
  assert.equal(jour.startStr, '2026-12-16');
  assert.equal(jour.endStr, '2026-12-16');
  assert.equal(jour.label, 'Jour (16/12/2026)');

  const semaine = getPeriodeBounds('semaine', NOW);
  // 2026-12-16 est mercredi -> lundi 14/12/2026 au dimanche 20/12/2026
  assert.equal(semaine.startStr, '2026-12-14');
  assert.equal(semaine.endStr, '2026-12-20');

  const mois = getPeriodeBounds('mois', NOW);
  assert.equal(mois.startStr, '2026-12-01');
  assert.equal(mois.endStr, '2026-12-31');
  console.log('✓ Périodes Jour / Semaine / Mois exactes');
}

// Jeu de données mixte volontairement mélangé (Boutique A + Boutique B) pour prouver 0 fuite inter-boutiques
const mixedProducts: Produit[] = [
  // Boutique A
  {
    id: 'p-a-1',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    nom: 'Zara Sac Cuir',
    photo_url: 'https://example.com/sac.jpg',
    prix_achat: 6000,
    prix_vente: 10000,
    stock_qte: 3, // Stock faible (<= 5)
    seuil_alerte: 5,
    created_at: '2026-12-01T10:00:00Z',
  },
  {
    id: 'p-a-2',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    nom: 'Chemise Wax',
    photo_url: 'https://example.com/chemise.jpg',
    prix_achat: 3000,
    prix_vente: 5000,
    stock_qte: 0, // Rupture
    seuil_alerte: 5,
    created_at: '2026-12-01T10:00:00Z',
  },
  {
    id: 'p-a-3',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    nom: 'Robe Satin',
    photo_url: '',
    prix_achat: 8000,
    prix_vente: 12000,
    stock_qte: 10, // OK
    seuil_alerte: 5,
    created_at: '2026-12-01T10:00:00Z',
  },
  {
    id: 'p-a-del',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    nom: 'Article Supprimé Alpha',
    photo_url: '',
    prix_achat: 1000,
    prix_vente: 2000,
    stock_qte: 50,
    seuil_alerte: 5,
    status: 'deleted',
    is_deleted: true,
    created_at: '2026-12-01T10:00:00Z',
  },
  // Boutique B (totalement indépendante)
  {
    id: 'p-b-1',
    boutique_id: 'btq-beta',
    patron_id: 'btq-alpha', // Même propriétaire Pro multi-boutique!
    nom: 'Produit Exclusif Beta',
    photo_url: '',
    prix_achat: 15000,
    prix_vente: 25000,
    stock_qte: 20,
    seuil_alerte: 5,
    created_at: '2026-12-01T10:00:00Z',
  },
];

const mixedVentes: Vente[] = [
  // Boutique A - Aujourd'hui (16/12)
  {
    id: 'v-a-today',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    produit_id: 'p-a-3',
    produit_nom: 'Robe Satin',
    qte: 2,
    montant_total: 24000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'btq-alpha',
    vendu_par_nom: 'Patron Alpha',
    date: '2026-12-16T09:30:00.000Z',
    synced: true,
  },
  // Boutique A - Vente supprimée (doit être exclue)
  {
    id: 'v-a-deleted',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    produit_id: 'p-a-3',
    produit_nom: 'Robe Satin',
    qte: 1,
    montant_total: 99999,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'btq-alpha',
    vendu_par_nom: 'Patron Alpha',
    date: '2026-12-16T10:00:00.000Z',
    status: 'supprimée',
    is_deleted: true,
    synced: true,
  },
  // Boutique A - Cette semaine (Lundi 14/12)
  {
    id: 'v-a-week',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    produit_id: 'p-a-2',
    produit_nom: 'Chemise Wax',
    qte: 3,
    montant_total: 15000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'btq-alpha',
    vendu_par_nom: 'Patron Alpha',
    date: '2026-12-14T14:00:00.000Z',
    synced: true,
  },
  // Boutique A - Ce mois (02/12)
  {
    id: 'v-a-month',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    produit_id: 'p-a-1',
    produit_nom: 'Zara Sac Cuir',
    qte: 1,
    montant_total: 10000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'btq-alpha',
    vendu_par_nom: 'Patron Alpha',
    date: '2026-12-02T11:00:00.000Z',
    synced: true,
  },
  // Boutique A - Mois précédent (25/11 - exclu)
  {
    id: 'v-a-old',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    produit_id: 'p-a-1',
    produit_nom: 'Zara Sac Cuir',
    qte: 1,
    montant_total: 500000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'btq-alpha',
    vendu_par_nom: 'Patron Alpha',
    date: '2026-11-25T11:00:00.000Z',
    synced: true,
  },
  // Boutique B - Aujourd'hui (NE DOIT JAMAIS APPARAÎTRE DANS BOUTIQUE A)
  {
    id: 'v-b-today',
    boutique_id: 'btq-beta',
    patron_id: 'btq-alpha',
    produit_id: 'p-b-1',
    produit_nom: 'Produit Exclusif Beta',
    qte: 4,
    montant_total: 100000,
    est_credit: false,
    reste_a_payer: 0,
    vendu_par_id: 'btq-beta',
    vendu_par_nom: 'Patron Beta',
    date: '2026-12-16T08:00:00.000Z',
    synced: true,
  },
];

const mixedDepenses: Depense[] = [
  // Boutique A - Aujourd'hui
  {
    id: 'd-a-today',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    type: 'Transport',
    montant: 4000,
    cree_par: 'Patron Alpha',
    date: '2026-12-16T08:30:00.000Z',
    synced: true,
  },
  // Boutique A - Semaine (Mardi 15/12)
  {
    id: 'd-a-week',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    type: 'Achat marchandise',
    montant: 20000,
    cree_par: 'Patron Alpha',
    date: '2026-12-15T16:00:00.000Z',
    synced: true,
  },
  // Boutique A - Mois (03/12)
  {
    id: 'd-a-month',
    boutique_id: 'btq-alpha',
    patron_id: 'btq-alpha',
    type: 'Loyer',
    montant: 30000,
    cree_par: 'Patron Alpha',
    date: '2026-12-03T10:00:00.000Z',
    synced: true,
  },
  // Boutique B - Aujourd'hui (NE DOIT JAMAIS APPARAÎTRE DANS BOUTIQUE A)
  {
    id: 'd-b-today',
    boutique_id: 'btq-beta',
    patron_id: 'btq-alpha',
    type: 'Transport Beta',
    montant: 15000,
    cree_par: 'Patron Beta',
    date: '2026-12-16T07:00:00.000Z',
    synced: true,
  },
];

const patronUser: CurrentUser = {
  id: 'btq-alpha',
  nom: 'Koffi',
  role: 'patron',
  genre: 'homme',
};

const unauthorizedEmployee: CurrentUser = {
  id: 'emp-1',
  nom: 'Afi',
  role: 'vendeuse',
  genre: 'femme',
};

// 2. Test Patron sur Boutique A : Jour / Semaine / Mois + Isolation stricte
{
  const repJour = buildInventaireReport({
    boutiqueId: 'btq-alpha',
    boutiqueNom: 'Boutique Alpha',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'jour',
    now: NOW,
  });

  // Tri alphabétique : Chemise Wax, Robe Satin, Zara Sac Cuir (supprimé exclu + Boutique B exclu)
  assert.deepEqual(
    repJour.items.map((i) => i.nom),
    ['Chemise Wax', 'Robe Satin', 'Zara Sac Cuir']
  );
  assert.equal(repJour.items[0].statut, 'rupture');
  assert.equal(repJour.items[1].statut, 'ok');
  assert.equal(repJour.items[2].statut, 'faible');

  // KPIs Boutique A uniquement : (0*5000) + (10*12000) + (3*10000) = 150000
  assert.equal(repJour.totalProduits, 3);
  assert.equal(repJour.valeurTotaleStock, 150000);
  assert.equal(repJour.nbProduitsRupture, 1);

  // Bilan Jour Boutique A : ventes=24000, achats=4000, benefice=20000
  assert.ok(repJour.bilan);
  assert.equal(repJour.bilan.totalVentesDeclarees, 24000);
  assert.equal(repJour.bilan.totalAchatsDepenses, 4000);
  assert.equal(repJour.bilan.beneficePerte, 20000);

  // Semaine Boutique A : ventes=24000+15000=39000, achats=4000+20000=24000, benefice=15000
  const repSemaine = buildInventaireReport({
    boutiqueId: 'btq-alpha',
    boutiqueNom: 'Boutique Alpha',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'semaine',
    now: NOW,
  });
  assert.equal(repSemaine.bilan?.totalVentesDeclarees, 39000);
  assert.equal(repSemaine.bilan?.totalAchatsDepenses, 24000);
  assert.equal(repSemaine.bilan?.beneficePerte, 15000);

  // Mois Boutique A : ventes=24000+15000+10000=49000, achats=4000+20000+30000=54000, perte=-5000
  const repMois = buildInventaireReport({
    boutiqueId: 'btq-alpha',
    boutiqueNom: 'Boutique Alpha',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'mois',
    now: NOW,
  });
  assert.equal(repMois.bilan?.totalVentesDeclarees, 49000);
  assert.equal(repMois.bilan?.totalAchatsDepenses, 54000);
  assert.equal(repMois.bilan?.beneficePerte, -5000);
  console.log('✓ Calculs Jour / Semaine / Mois et isolation Boutique Alpha vérifiés');
}

// 3. Test Boutique B indépendante (0 donnée de Boutique Alpha)
{
  const repBeta = buildInventaireReport({
    boutiqueId: 'btq-beta',
    boutiqueNom: 'Boutique Beta',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'jour',
    now: NOW,
  });

  assert.deepEqual(
    repBeta.items.map((i) => i.nom),
    ['Produit Exclusif Beta']
  );
  assert.equal(repBeta.valeurTotaleStock, 20 * 25000);
  assert.equal(repBeta.bilan?.totalVentesDeclarees, 100000);
  assert.equal(repBeta.bilan?.totalAchatsDepenses, 15000);
  assert.equal(repBeta.bilan?.beneficePerte, 85000);
  console.log('✓ Isolation 100% indépendante Boutique Beta vérifiée');
}

// 4. Test Règles de Rôle : Employé non autorisé ne voit ni prix ni valeur ni bénéfices ni PDF Bilan
{
  const repEmp = buildInventaireReport({
    boutiqueId: 'btq-alpha',
    boutiqueNom: 'Boutique Alpha',
    currentUser: unauthorizedEmployee,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'jour',
    now: NOW,
  });

  assert.equal(repEmp.canViewFinances, false);
  assert.equal(repEmp.valeurTotaleStock, null);
  assert.equal(repEmp.bilan, null);
  assert.equal(repEmp.items.length, 3);
  for (const row of repEmp.items) {
    assert.equal(row.prixVente, null);
    assert.equal(row.valeurStockTheorique, null);
    assert.ok(typeof row.nom === 'string' && typeof row.stockTheorique === 'number');
  }
  assert.throws(() => createInventairePdfDocument(repEmp, NOW), /Accès refusé/);
  console.log('✓ Restrictions Employé (noms + quantités uniquement, 0 prix/bénéfices/PDF) vérifiées');
}

// 5. Test Génération PDF : 1 boutique par PDF, footer EFA Aconta - EFA TECHNOLOGIE, 0 mélange
{
  const repAlpha = buildInventaireReport({
    boutiqueId: 'btq-alpha',
    boutiqueNom: 'Boutique Alpha',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'jour',
    now: NOW,
  });
  const pdfAlpha = createInventairePdfDocument(repAlpha, NOW);
  const rawAlpha = Buffer.from(pdfAlpha.doc.output('arraybuffer')).toString('latin1');
  assert.ok(rawAlpha.startsWith('%PDF-'));
  assert.ok(rawAlpha.includes('Boutique Alpha'));
  assert.ok(rawAlpha.includes('Chemise Wax'));
  assert.ok(rawAlpha.includes('EFA Aconta - EFA TECHNOLOGIE'));
  assert.ok(!rawAlpha.includes('Boutique Beta'), 'Boutique Beta ne doit JAMAIS apparaître dans le PDF Alpha');
  assert.ok(!rawAlpha.includes('Produit Exclusif Beta'), 'Produit Beta ne doit JAMAIS apparaître dans le PDF Alpha');

  const repBeta = buildInventaireReport({
    boutiqueId: 'btq-beta',
    boutiqueNom: 'Boutique Beta',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'jour',
    now: NOW,
  });
  const pdfBeta = createInventairePdfDocument(repBeta, NOW);
  const rawBeta = Buffer.from(pdfBeta.doc.output('arraybuffer')).toString('latin1');
  assert.ok(rawBeta.includes('Boutique Beta'));
  assert.ok(rawBeta.includes('Produit Exclusif Beta'));
  assert.ok(!rawBeta.includes('Boutique Alpha'), 'Boutique Alpha ne doit JAMAIS apparaître dans le PDF Beta');
  assert.ok(!rawBeta.includes('Chemise Wax'), 'Produit Alpha ne doit JAMAIS apparaître dans le PDF Beta');

  assert.equal(formatFcfaSafe(150000), '150 000 F CFA');
  assert.equal(formatFcfaSafe(-5000), '-5 000 F CFA');
  console.log('✓ PDF mono-boutique validé (0 mélange entre Alpha et Beta + footer présent)');
}

// 6. Test état vide : Aucune donnée pour cette période
{
  const repEmpty = buildInventaireReport({
    boutiqueId: 'btq-vide',
    boutiqueNom: 'Boutique Vide',
    currentUser: patronUser,
    products: mixedProducts,
    ventes: mixedVentes,
    depenses: mixedDepenses,
    periode: 'jour',
    now: NOW,
  });
  assert.equal(repEmpty.items.length, 0);
  assert.equal(repEmpty.hasPeriodData, false);
  assert.equal(repEmpty.isCompletelyEmpty, true);
  console.log('✓ État vide (aucune donnée pour cette période) vérifié');
}

// 7. Vérification statique de conformité UI (lecture seule, pas d'entrée menu principal, pas de photo, libellés requis)
{
  const invCode = fs.readFileSync(path.resolve('src/components/InventaireView.tsx'), 'utf8');
  const histCode = fs.readFileSync(path.resolve('src/components/HistoriqueScreen.tsx'), 'utf8');
  const homeCode = fs.readFileSync(path.resolve('src/components/HomeScreen.tsx'), 'utf8');
  const headerCode = fs.readFileSync(path.resolve('src/components/HeaderNav.tsx'), 'utf8');

  // Pas de modification de stock ni de multi-boutiques dans InventaireView
  assert.ok(!/Corriger|Ajuster|Modifier quantit|Toutes les boutiques/i.test(invCode), 'Bouton interdit ou multi-boutiques détecté dans InventaireView');
  assert.ok(!/<img\b/i.test(invCode), 'Aucune photo produit ne doit être rendue dans InventaireView');
  assert.ok(invCode.includes('Aucune donnée pour cette période'));
  assert.ok(invCode.includes('Télécharger le Bilan PDF'));
  assert.ok(invCode.includes('Si votre stock physique est inférieur au stock théorique, vérifiez les ventes non déclarées.'));

  // Bouton Inventaire présent dans HistoriqueScreen, absent des menus principaux
  assert.ok(histCode.includes('Inventaire'));
  assert.ok(!homeCode.includes('Inventaire'));
  assert.ok(!headerCode.includes('Inventaire'));
  console.log('✓ Contrôle statique UI (lecture seule, sans photos, sans entrée menu principal) validé');
}

console.log('=== TOUS LES TESTS INVENTAIRE SONT PASSÉS AVEC SUCCÈS ===');
