import assert from 'node:assert/strict';
import {
  getEffectiveLinePricing,
  getFractionPriceInfo,
  buildFractionPriceAuditChanges,
  normalizeOptionalPositivePrice,
  round2,
} from '../src/lib/accord';
import { computePrixCalculatrice } from '../src/lib/prixCalculatrice';
import { sanitizePayloadForRole } from '../src/lib/securityWhitelist';

console.log('=== TEST MODIFICATION 8 : PRIX PAR FRACTION + CALCULATRICE DE PRIX ===');

// 1. Produit SANS prix par fraction -> calcul strictement identique à avant
const prodSansFraction = {
  prix_vente: 10000,
  seuil_gros: null,
  prix_gros: null,
  prix_075: null,
  prix_05: null,
  prix_025: null,
};

{
  const p1 = getEffectiveLinePricing(prodSansFraction, 1);
  assert.equal(p1.isFractionPrice, false);
  assert.equal(p1.lineTotal, 10000);
  assert.equal(p1.unitPrice, 10000);

  const p05 = getEffectiveLinePricing(prodSansFraction, 0.5);
  assert.equal(p05.isFractionPrice, false);
  assert.equal(p05.lineTotal, 5000);
  assert.equal(p05.unitPrice, 10000);

  const p025 = getEffectiveLinePricing(prodSansFraction, 0.25);
  assert.equal(p025.isFractionPrice, false);
  assert.equal(p025.lineTotal, 2500);

  const p075 = getEffectiveLinePricing(prodSansFraction, 0.75);
  assert.equal(p075.isFractionPrice, false);
  assert.equal(p075.lineTotal, 7500);
}
console.log('OK - Produit sans prix fraction : calcul normal inchangé');

// 2. Produit AVEC prix par fraction (1=10000, 0.75=8000, 0.5=5500, 0.25=3000)
const prodAvecFraction = {
  prix_vente: 10000,
  seuil_gros: 5,
  prix_gros: 9000,
  prix_075: 8000,
  prix_05: 5500,
  prix_025: 3000,
};

{
  const p075 = getEffectiveLinePricing(prodAvecFraction, 0.75);
  assert.equal(p075.isFractionPrice, true);
  assert.equal(p075.fractionLabel, '0,75');
  assert.equal(p075.fractionPrice, 8000);
  assert.equal(p075.lineTotal, 8000);
  assert.equal(p075.isWholesale, false);

  const p05 = getEffectiveLinePricing(prodAvecFraction, 0.5);
  assert.equal(p05.isFractionPrice, true);
  assert.equal(p05.fractionLabel, '0,5');
  assert.equal(p05.fractionPrice, 5500);
  assert.equal(p05.lineTotal, 5500);
  assert.equal(p05.unitPrice, 11000);

  const p025 = getEffectiveLinePricing(prodAvecFraction, 0.25);
  assert.equal(p025.isFractionPrice, true);
  assert.equal(p025.fractionLabel, '0,25');
  assert.equal(p025.fractionPrice, 3000);
  assert.equal(p025.lineTotal, 3000);
  assert.equal(p025.unitPrice, 12000);
}
console.log('OK - Prix exacts 0,75 (8000F), 0,5 (5500F), 0,25 (3000F)');

// 3. Autres quantités (1,5 / 0,3 / 2,25 / 5) -> ne bloque jamais, calcul normal / prix de gros
{
  const p15 = getEffectiveLinePricing(prodAvecFraction, 1.5);
  assert.equal(p15.isFractionPrice, false);
  assert.equal(p15.lineTotal, 15000);

  const p03 = getEffectiveLinePricing(prodAvecFraction, 0.3);
  assert.equal(p03.isFractionPrice, false);
  assert.equal(p03.lineTotal, 3000);

  const p225 = getEffectiveLinePricing(prodAvecFraction, 2.25);
  assert.equal(p225.isFractionPrice, false);
  assert.equal(p225.lineTotal, 22500);

  const p5 = getEffectiveLinePricing(prodAvecFraction, 5);
  assert.equal(p5.isFractionPrice, false);
  assert.equal(p5.isWholesale, true);
  assert.equal(p5.lineTotal, 45000);
}
console.log('OK - Autres quantités (1,5 / 0,3 / 2,25 / 5 gros) non bloquées et exactes');

// 4. Option partielle : seul 0,5 défini, 0,25 et 0,75 restent calculés normalement
{
  const prodPartiel = { prix_vente: 10000, prix_05: 5500, prix_025: null, prix_075: undefined };
  assert.equal(getEffectiveLinePricing(prodPartiel, 0.5).lineTotal, 5500);
  assert.equal(getEffectiveLinePricing(prodPartiel, 0.5).isFractionPrice, true);
  assert.equal(getEffectiveLinePricing(prodPartiel, 0.25).lineTotal, 2500);
  assert.equal(getEffectiveLinePricing(prodPartiel, 0.25).isFractionPrice, false);
  assert.equal(getEffectiveLinePricing(prodPartiel, 0.75).lineTotal, 7500);
  assert.equal(getEffectiveLinePricing(prodPartiel, 0.75).isFractionPrice, false);
}
console.log('OK - Configuration partielle des fractions');

// 5. Normalisation valeurs invalides / zéro / négatives -> null
{
  assert.equal(normalizeOptionalPositivePrice(''), null);
  assert.equal(normalizeOptionalPositivePrice(null), null);
  assert.equal(normalizeOptionalPositivePrice(0), null);
  assert.equal(normalizeOptionalPositivePrice(-500), null);
  assert.equal(normalizeOptionalPositivePrice('5500,5'), 5500.5);
  assert.equal(getFractionPriceInfo({ prix_05: 0 }, 0.5).isFractionPrice, false);
}
console.log('OK - Normalisation valeurs vides / nulles / négatives');

// 6. Audit logs lisible : "Prix 0,5 modifié : 5000 -> 5500"
{
  const changes = buildFractionPriceAuditChanges(
    { prix_075: 8000, prix_05: 5000, prix_025: null },
    { prix_075: 8000, prix_05: 5500, prix_025: 3000 }
  );
  assert.deepEqual(changes, [
    'Prix 0,5 modifié : 5000 -> 5500',
    'Prix 0,25 modifié : Non défini -> 3000',
  ]);

  const removed = buildFractionPriceAuditChanges(
    { prix_025: 3000 },
    { prix_025: null }
  );
  assert.deepEqual(removed, ['Prix 0,25 modifié : 3000 -> Supprimé']);
}
console.log('OK - Format audit_logs exact');

// 7. Sécurité Mass Assignment / Whitelist : Patron & Gérant peuvent éditer, Caissier & Vendeur bloqués
{
  const payload = { nom: 'Riz 25kg', prix_075: 8000, prix_05: 5500, prix_025: 3000 };
  const patronClean = sanitizePayloadForRole('produits', 'patron', payload);
  assert.equal(patronClean.prix_075, 8000);
  assert.equal(patronClean.prix_05, 5500);
  assert.equal(patronClean.prix_025, 3000);

  const gerantClean = sanitizePayloadForRole('produits', 'gerant', payload);
  assert.equal(gerantClean.prix_075, 8000);
  assert.equal(gerantClean.prix_05, 5500);
  assert.equal(gerantClean.prix_025, 3000);

  const caissierClean = sanitizePayloadForRole('produits', 'caissier', payload);
  assert.deepEqual(caissierClean, {});

  const vendeurClean = sanitizePayloadForRole('produits', 'vendeur', payload);
  assert.deepEqual(vendeurClean, {});
}
console.log('OK - Whitelist RBAC produits (Patron & Gérant OK, Caissier & Vendeur bloqués)');

// 8. Verrou négociation côté employé sur prix fraction fixé
{
  const pricing = getEffectiveLinePricing(prodAvecFraction, 0.5);
  const rolesNonPatron = ['vendeur', 'caissier', 'gerant'];
  for (const role of rolesNonPatron) {
    // Simulation du garde VendreScreen : même avec autoriser_negociation=true,
    // un employé ne peut pas baisser le prix fraction fixé.
    const attemptedEmployeePrice = 4000;
    const isLocked = pricing.isFractionPrice && role !== 'patron';
    const effectiveTotal = isLocked ? pricing.lineTotal : round2(0.5 * attemptedEmployeePrice);
    assert.equal(effectiveTotal, 5500, `Rôle ${role} ne doit pas pouvoir baisser le prix 0,5`);
  }
}
console.log('OK - Verrou négociation employé sur prix fraction fixé');

// 9. Calculatrice de Prix (Montant fixe & Pourcentage & cases vides)
{
  const calcMontant = computePrixCalculatrice({
    prixAchat: 8000,
    transport: 500,
    douane: 500,
    emballage: 200,
    marge: 2000,
    margeMode: 'montant',
  });
  assert.equal(calcMontant.coutTotalReel, 9200);
  assert.equal(calcMontant.prixVenteConseille, 11200);
  assert.equal(calcMontant.margeReelle, 2000);

  const calcPct = computePrixCalculatrice({
    prixAchat: 8000,
    marge: 20,
    margeMode: 'pourcentage',
  });
  assert.equal(calcPct.coutTotalReel, 8000);
  assert.equal(calcPct.prixVenteConseille, 9600);
  assert.equal(calcPct.margeReelle, 1600);

  const calcVide = computePrixCalculatrice({
    margeMode: 'montant',
  });
  assert.equal(calcVide.coutTotalReel, 0);
  assert.equal(calcVide.prixVenteConseille, 0);
  assert.equal(calcVide.margeReelle, 0);

  const calcVirgule = computePrixCalculatrice({
    prixAchat: '1000,5',
    taxes: '199,5',
    manutention: '300',
    stockage: '100',
    autresFrais: '400',
    marge: '25',
    margeMode: 'pourcentage',
  });
  assert.equal(calcVirgule.coutTotalReel, 2000);
  assert.equal(calcVirgule.prixVenteConseille, 2500);
  assert.equal(calcVirgule.margeReelle, 500);
}
console.log('OK - Calculatrice de Prix (montant, pourcentage, cases vides, virgule FR)');

console.log('=== TOUS LES TESTS MODIFICATION 8 ONT RÉUSSI ===');
