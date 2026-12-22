import assert from 'node:assert/strict';
import {
  computePrixCalculatrice,
  computeConteneurShare,
  computeChargesMarge,
  getChargesStorageKey,
  loadSavedChargesMois,
  saveChargesMois,
  EMPTY_CHARGES_MOIS_FORM,
} from '../src/lib/prixCalculatrice';

console.log('=== TEST MODIFICATION 8 BIS : MODE CONTENEUR + MA MARGE VA PAYER QUOI ? ===');

// 1. Test Conteneur complet
{
  const ct = computeConteneurShare({
    totalAchatConteneur: 1000000,
    totalDouane: 300000,
    totalTransport: 200000,
    totalAutresFrais: 100000,
    valeurMonProduit: 50000,
    nbPiecesMonProduit: 500,
  });
  assert.equal(ct.canCompute, true);
  assert.equal(ct.valeurDepasseTotal, false);
  assert.equal(ct.totalChargesConteneur, 600000);
  assert.equal(ct.coefficient, 1.6);
  assert.equal(ct.partDouane, 15000);
  assert.equal(ct.partTransport, 10000);
  assert.equal(ct.partAutresFrais, 5000);
  assert.equal(ct.achatUnitaire, 100);
  assert.equal(ct.douaneUnitaire, 30);
  assert.equal(ct.transportUnitaire, 20);
  assert.equal(ct.autresFraisUnitaire, 10);
  assert.equal(ct.coutUnitaireEstime, 160);

  // Application dans la calculatrice simple + Marge 40F => Prix vente 200F
  const simple = computePrixCalculatrice({
    prixAchat: ct.achatUnitaire,
    douane: ct.douaneUnitaire,
    transport: ct.transportUnitaire,
    taxes: ct.taxesUnitaire,
    manutention: ct.manutentionUnitaire,
    stockage: ct.stockageUnitaire,
    autresFrais: ct.autresFraisUnitaire,
    marge: 40,
    margeMode: 'montant',
  });
  assert.equal(simple.coutTotalReel, 160);
  assert.equal(simple.prixVenteConseille, 200);
  assert.equal(simple.margeReelle, 40);
}
console.log('OK - Test Conteneur complet (coeff 1,6, vrai coût 160F, marge 40F -> vente 200F)');

// 2. Test Conteneur 7 champs charges (exemple coeff 1,7)
{
  const ct = computeConteneurShare({
    totalAchatConteneur: '1000000',
    totalDouane: '300000',
    totalTransport: '200000',
    totalTaxes: '50000',
    totalManutention: '50000',
    totalStockage: '50000',
    totalAutresFrais: '50000',
    valeurMonProduit: '50000',
    nbPiecesMonProduit: '500',
  });
  assert.equal(ct.totalChargesConteneur, 700000);
  assert.equal(ct.coefficient, 1.7);
  assert.equal(ct.douaneUnitaire, 30);
  assert.equal(ct.transportUnitaire, 20);
  assert.equal(ct.taxesUnitaire, 5);
  assert.equal(ct.manutentionUnitaire, 5);
  assert.equal(ct.stockageUnitaire, 5);
  assert.equal(ct.autresFraisUnitaire, 5);
  assert.equal(ct.coutUnitaireEstime, 170);
}
console.log('OK - Test Conteneur avec toutes les charges (coeff 1,7, vrai coût 170F)');

// 3. Test Conteneur partiel (sans Transport ni Taxes)
{
  const ct = computeConteneurShare({
    totalAchatConteneur: 1000000,
    totalDouane: 300000,
    valeurMonProduit: 50000,
    nbPiecesMonProduit: 500,
  });
  assert.equal(ct.canCompute, true);
  assert.equal(ct.douaneUnitaire, 30);
  assert.equal(ct.transportUnitaire, 0);
  assert.equal(ct.taxesUnitaire, 0);
  assert.equal(Number.isFinite(ct.coutUnitaireEstime), true);
  assert.equal(ct.coutUnitaireEstime, 130);
}
console.log('OK - Test Conteneur partiel (ne plante pas sur champs vides)');

// 4. Test Conteneur erreurs / division par zéro / dépassement valeur
{
  const zeroPieces = computeConteneurShare({
    totalAchatConteneur: 1000000,
    totalDouane: 300000,
    valeurMonProduit: 50000,
    nbPiecesMonProduit: 0,
  });
  assert.equal(zeroPieces.canCompute, false);
  assert.equal(Number.isNaN(zeroPieces.douaneUnitaire), false);
  assert.equal(Number.isFinite(zeroPieces.douaneUnitaire), true);

  const videPieces = computeConteneurShare({
    totalAchatConteneur: 1000000,
    nbPiecesMonProduit: '',
  });
  assert.equal(videPieces.canCompute, false);

  const zeroTotal = computeConteneurShare({
    totalAchatConteneur: 0,
    totalDouane: 300000,
    valeurMonProduit: 50000,
    nbPiecesMonProduit: 500,
  });
  assert.equal(zeroTotal.canCompute, false);
  assert.equal(zeroTotal.coefficient, 0);
  assert.equal(Number.isNaN(zeroTotal.douaneUnitaire), false);

  const tropGrand = computeConteneurShare({
    totalAchatConteneur: 100000,
    valeurMonProduit: 150000,
    nbPiecesMonProduit: 10,
  });
  assert.equal(tropGrand.valeurDepasseTotal, true);
}
console.log('OK - Test Conteneur erreurs (0 / vide / valeur > total, zéro NaN/Infinity)');

// 5. Test Calcul simple sans Conteneur (inchangé)
{
  const s1 = computePrixCalculatrice({
    prixAchat: 8000,
    transport: 500,
    marge: 1500,
    margeMode: 'montant',
  });
  assert.equal(s1.coutTotalReel, 8500);
  assert.equal(s1.prixVenteConseille, 10000);
  assert.equal(s1.margeReelle, 1500);

  const s2 = computePrixCalculatrice({
    prixAchat: 8000,
    transport: 500,
    marge: 1300,
    margeMode: 'montant',
  });
  assert.equal(s2.coutTotalReel, 8500);
  assert.equal(s2.prixVenteConseille, 9800);
  assert.equal(s2.margeReelle, 1300);
}
console.log('OK - Test Calcul simple inchangé');

// 6. Test Marge charges (240 000 / 1 000 000 = 24%)
{
  const m = computeChargesMarge({
    loyerBoutique: 50000,
    loyerMaison: 30000,
    salaires: 40000,
    electriciteEau: 20000,
    transportFamille: 100000,
    autresCharges: 0,
    ventesPrevues: 1000000,
    coutTotalReel: 1000,
    margeReelle: 150, // 15%
  });
  assert.equal(m.status, 'ready');
  assert.equal(m.totalChargesMois, 240000);
  assert.equal(m.margeMinPct, 24);
  assert.equal(m.margeProduitPct, 15);
  assert.equal(m.comparaison, 'below');
  assert.equal(m.gainSur100Pieces, 15000);
}
console.log('OK - Test Marge alerte (15% < 24% -> below, gain 100 pièces = 15 000F)');

// 7. Test Marge OK (35% >= 24%)
{
  const m = computeChargesMarge({
    loyerBoutique: 50000,
    loyerMaison: 30000,
    salaires: 40000,
    electriciteEau: 20000,
    transportFamille: 100000,
    ventesPrevues: 1000000,
    coutTotalReel: 1000,
    margeReelle: 350, // 35%
  });
  assert.equal(m.status, 'ready');
  assert.equal(m.margeMinPct, 24);
  assert.equal(m.margeProduitPct, 35);
  assert.equal(m.comparaison, 'ok');
  assert.equal(m.gainSur100Pieces, 35000);
}
console.log('OK - Test Marge OK (35% >= 24% -> ok, gain 100 pièces = 35 000F)');

// 8. Test Marge sans charges / sans ventes prévues
{
  const noCharges = computeChargesMarge({
    coutTotalReel: 1000,
    margeReelle: 200,
  });
  assert.equal(noCharges.status, 'no_charges');
  assert.equal(noCharges.margeMinPct, null);
  assert.equal(noCharges.comparaison, 'none');

  const noVentes = computeChargesMarge({
    loyerBoutique: 50000,
    ventesPrevues: 0,
    coutTotalReel: 1000,
    margeReelle: 200,
  });
  assert.equal(noVentes.status, 'no_ventes');
  assert.equal(noVentes.totalChargesMois, 50000);
  assert.equal(noVentes.margeMinPct, null);
}
console.log('OK - Test Marge sans charges / ventes prévues = 0 (zéro blocage, zéro NaN)');

// 9. Test persistance localStorage isolée par boutique (safe en environnement Node sans window)
{
  assert.equal(getChargesStorageKey('btq_A'), 'efa_calc_charges_btq_A');
  assert.equal(getChargesStorageKey('btq_B'), 'efa_calc_charges_btq_B');
  assert.deepEqual(loadSavedChargesMois('btq_A'), EMPTY_CHARGES_MOIS_FORM);
  saveChargesMois('btq_A', { ...EMPTY_CHARGES_MOIS_FORM, loyerBoutique: '50000' }); // no throw
}
console.log('OK - Clés localStorage isolées par boutique et fallback sûr');

console.log('=== TOUS LES TESTS MODIFICATION 8 BIS ONT RÉUSSI ===');
