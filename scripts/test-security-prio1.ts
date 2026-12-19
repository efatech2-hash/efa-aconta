/**
 * TESTS SÉCURITÉ PRIORITÉ 1 :
 * - Mission 1 : Mass Assignment / RBAC whitelist par table et par rôle
 * - Mission 3 : Audit Logs non bloquants + format d'heure Lomé + filtre 24h
 * - Mission 4 : Anti Brute Force PIN PAR Boutique + Employé (5 essais -> 5 min)
 */
import {
  sanitizePayloadForRole,
  detectForbiddenFieldsForNonPatron,
} from '../src/lib/securityWhitelist';
import { logAuditEvent, formatAuditHourLome } from '../src/lib/auditLogs';
import {
  checkBruteForceStatus,
  registerFailedAttempt,
  resetFailedAttempts,
  clearAllBruteForceState,
  PIN_LOCK_DURATION_MS,
  PIN_LOCKOUT_MESSAGE,
} from '../src/lib/security';
import { isWithinLast24Hours } from '../src/lib/caisse';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ ÉCHEC: ${msg}`);
    throw new Error(msg);
  }
  console.log(`  ✅ ${msg}`);
}

async function runTests() {
  console.log('\n======================================================');
  console.log('🔐 TEST SÉCURITÉ PRIORITÉ 1 (Missions 1, 3, 4)');
  console.log('======================================================\n');

  // --- MISSION 1 : MASS ASSIGNMENT & RBAC WHITELIST ---
  console.log('--- MISSION 1 : Mass Assignment & RBAC ---');
  const maliciousEmployePayload = {
    nom: 'Kossi',
    role: 'patron',
    boutique_id: 'autre-boutique',
    patron_id: 'autre-patron',
    is_admin: true,
    subscription_status: 'pro',
    autoriser_negociation: true,
  };
  const forbidden = detectForbiddenFieldsForNonPatron('caissier', maliciousEmployePayload);
  assert(
    forbidden.includes('role') &&
      forbidden.includes('boutique_id') &&
      forbidden.includes('patron_id') &&
      forbidden.includes('is_admin') &&
      forbidden.includes('subscription_status') &&
      forbidden.includes('autoriser_negociation'),
    'Détection complète des champs sensibles interdits aux non-Patrons'
  );

  const sanitizedEmp = sanitizePayloadForRole('employes', 'caissier', maliciousEmployePayload);
  assert(Object.keys(sanitizedEmp).length === 0, 'Un Caissier ne peut modifier aucun champ de la table employes');

  const sanitizedGerantStock = sanitizePayloadForRole('produits', 'gerant', {
    nom: 'Sac de riz',
    stock_qte: 12.5,
    prix_vente: 15000,
    boutique_id: 'hack-btq',
    patron_id: 'hack-patron',
  }, 'update');
  assert(
    sanitizedGerantStock.stock_qte === 12.5 &&
      sanitizedGerantStock.prix_vente === 15000 &&
      !('boutique_id' in sanitizedGerantStock) &&
      !('patron_id' in sanitizedGerantStock),
    'Le Gérant peut modifier le stock mais ne peut jamais changer boutique_id ni patron_id'
  );

  const sanitizedPatronEmp = sanitizePayloadForRole('employes', 'patron', {
    nom: 'Afi',
    role: 'caissier',
    autoriser_negociation: true,
    is_admin: true,
  });
  assert(
    sanitizedPatronEmp.role === 'caissier' &&
      sanitizedPatronEmp.autoriser_negociation === true &&
      !('is_admin' in sanitizedPatronEmp),
    'Le Patron gère ses employés mais is_admin reste protégé'
  );

  const sanitizedVendeurVente = sanitizePayloadForRole('ventes', 'vendeur', {
    produit_nom: 'Huile 1L',
    qte: 0.5,
    montant_total: 1000,
    is_admin: true,
    solde: 999999,
  });
  assert(
    sanitizedVenteMatches(sanitizedVendeurVente),
    'Un Vendeur peut toujours enregistrer une vente décimale (0,5) sans champ interdit'
  );

  // --- MISSION 3 : AUDIT LOGS NON BLOQUANTS + FILTRE 24H ---
  console.log('\n--- MISSION 3 : Audit Logs non bloquants ---');
  const hourStr = formatAuditHourLome(new Date('2026-12-19T14:02:00Z'));
  assert(/^\d{2}h\d{2}$/.test(hourStr) && hourStr === '14h02', `Format heure Lomé valide (${hourStr})`);

  // Ne doit jamais lever d'exception même hors navigateur / hors ligne
  let threw = false;
  try {
    logAuditEvent({
      boutique_id: 'btq_test',
      patron_id: 'pat_test',
      employe_id: 'emp_1',
      employe_nom: 'Afi',
      employe_role: 'caissier',
      action: 'pin_faux',
      details: `PIN faux, Boutique Test, Employé Afi, ${hourStr}`,
    });
  } catch {
    threw = true;
  }
  assert(!threw, 'logAuditEvent est non bloquant et ne lève jamais d’exception');

  const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const oldIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  assert(isWithinLast24Hours(recentIso) === true && isWithinLast24Hours(oldIso) === false, 'Filtre 24h du Journal exact');

  // --- MISSION 4 : ANTI BRUTE FORCE PIN (PAR BOUTIQUE + EMPLOYÉ, 5 ESSAIS -> 5 MIN) ---
  console.log('\n--- MISSION 4 : Anti Brute Force PIN par Boutique + Employé ---');
  clearAllBruteForceState();
  assert(PIN_LOCK_DURATION_MS === 5 * 60 * 1000, 'Durée de blocage = 5 minutes exactes');
  assert(
    PIN_LOCKOUT_MESSAGE === "Trop d'essais. Attendez 5 minutes et réessayez.",
    'Message de blocage exact conforme'
  );

  const t0 = 1_700_000_000_000;
  // Essais 1 à 4 : aucun blocage
  for (let i = 1; i <= 4; i++) {
    const st = registerFailedAttempt('btq_A', 'emp_1', t0 + i * 1000);
    assert(!st.isLocked && st.attemptsLeft === 5 - i, `Essai ${i}/5 non bloqué (reste ${5 - i})`);
  }

  // 5ème essai : bloqué 5 minutes
  const st5 = registerFailedAttempt('btq_A', 'emp_1', t0 + 5000);
  assert(st5.isLocked && st5.remainingSeconds === 300, '5ème essai bloque uniquement btq_A/emp_1 pendant 5 min (300s)');

  // 6ème tentative même si le bon PIN est tapé pendant le blocage : toujours refusée
  const st6DuringLock = checkBruteForceStatus('btq_A', 'emp_1', t0 + 60_000);
  assert(st6DuringLock.isLocked && st6DuringLock.remainingSeconds === 245, 'Tentative pendant les 5 min reste bloquée (même bon PIN)');

  // Indépendance stricte : autre employé même boutique NON bloqué
  const otherEmpStatus = checkBruteForceStatus('btq_A', 'emp_2', t0 + 60_000);
  assert(!otherEmpStatus.isLocked && otherEmpStatus.attemptsLeft === 5, 'Un autre employé de la même boutique n’est PAS bloqué');

  // Indépendance stricte : autre boutique NON bloquée
  const otherBtqStatus = checkBruteForceStatus('btq_B', 'emp_1', t0 + 60_000);
  assert(!otherBtqStatus.isLocked && otherBtqStatus.attemptsLeft === 5, 'Une autre boutique n’est PAS bloquée');

  // Réinitialisation automatique après 5 minutes
  const after5Min = checkBruteForceStatus('btq_A', 'emp_1', t0 + 5000 + 5 * 60 * 1000);
  assert(!after5Min.isLocked && after5Min.attemptsLeft === 5, 'Déblocage automatique exact après 5 minutes');

  // Re-blocage puis déblocage manuel par le Patron
  for (let i = 0; i < 5; i++) registerFailedAttempt('btq_A', 'emp_1', t0 + 100_000);
  assert(checkBruteForceStatus('btq_A', 'emp_1', t0 + 101_000).isLocked, 'Re-bloqué après 5 nouvelles erreurs');
  resetFailedAttempts('btq_A', 'emp_1');
  const afterManualUnlock = checkBruteForceStatus('btq_A', 'emp_1', t0 + 101_000);
  assert(!afterManualUnlock.isLocked && afterManualUnlock.attemptsLeft === 5, 'Déblocage manuel Patron fonctionne immédiatement');

  clearAllBruteForceState();
  console.log('\n🎉 TOUS LES TESTS SÉCURITÉ PRIORITÉ 1 ONT RÉUSSI !\n');
}

function sanitizedVenteMatches(obj: Record<string, any>): boolean {
  return (
    obj.produit_nom === 'Huile 1L' &&
    obj.qte === 0.5 &&
    obj.montant_total === 1000 &&
    !('is_admin' in obj) &&
    !('solde' in obj)
  );
}

runTests().catch((err) => {
  console.error('❌ Échec test sécurité priorité 1:', err);
  process.exit(1);
});
