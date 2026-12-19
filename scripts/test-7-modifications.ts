import assert from 'node:assert/strict';
import {
  calculateWorkedDisplay,
  calculateRetardMinutes,
  formatRetardLabel,
  getEmployeePointageState,
  resolvePresenceStatut,
  buildPresenceDisplayRows,
  createPresencesPdfDocument,
  buildIsoFromDateAndTimeLome,
} from '../src/lib/presences';
import { computeNouvelArrivageChanges } from '../src/lib/arrivage';
import type { Employe, Presence, Produit } from '../src/lib/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`✅ [PASS] ${name}`);
}

console.log('=== TEST 7ème MODIFICATION : Pointage Employés + Nouvel Arrivage ===');

// 1. Calcul heures travaillées & retards
test('Heures travaillées : 07h58 -> 18h02 = 10h04', () => {
  const arr = buildIsoFromDateAndTimeLome('2026-12-19', '07:58');
  const dep = buildIsoFromDateAndTimeLome('2026-12-19', '18:02');
  assert.equal(calculateWorkedDisplay(arr, dep), '10h04');
});

test('Retard calculé par rapport à heure_arrivee_normale (défaut 08:00)', () => {
  const onTime = buildIsoFromDateAndTimeLome('2026-12-19', '07:58');
  const late25 = buildIsoFromDateAndTimeLome('2026-12-19', '08:25');
  assert.equal(calculateRetardMinutes(onTime, '08:00'), 0);
  assert.deepEqual(formatRetardLabel(0), { isLate: false, label: "À l'heure" });
  assert.equal(calculateRetardMinutes(late25, '08:00'), 25);
  assert.deepEqual(formatRetardLabel(25), { isLate: true, label: 'Retard 25 min' });
  // Horaire personnalisé 09:00
  const at0850 = buildIsoFromDateAndTimeLome('2026-12-19', '08:50');
  const at0915 = buildIsoFromDateAndTimeLome('2026-12-19', '09:15');
  assert.equal(calculateRetardMinutes(at0850, '09:00'), 0);
  assert.equal(calculateRetardMinutes(at0915, '09:00'), 15);
});

// 2. Logique Arrivée -> Départ -> Lendemain + anti-triche + oubli départ
test('Logique bouton unique : Arrivée -> Départ -> Terminé -> Lendemain Arrivée', () => {
  const day1 = new Date('2026-12-19T08:00:00.000Z');
  const day2 = new Date('2026-12-20T08:00:00.000Z');

  // Matin sans pointage
  const s0 = getEmployeePointageState([], 'btq_1', 'emp_1', day1);
  assert.equal(s0.nextAction, 'arrivee');
  assert.equal(s0.missingPreviousRecord, null);

  // Après arrivée -> devient Départ (impossible de re-cliquer Arrivée)
  const recArr: Presence = {
    id: 'p1',
    patron_id: 'btq_1',
    boutique_id: 'btq_1',
    employe_id: 'emp_1',
    employe_nom: 'Afi',
    date: '2026-12-19',
    heure_arrivee: '2026-12-19T07:58:00.000Z',
    heure_depart: null,
    statut: 'en_boutique',
    corrige_par_patron: false,
  };
  const s1 = getEmployeePointageState([recArr], 'btq_1', 'emp_1', day1);
  assert.equal(s1.nextAction, 'depart');

  // Anti-triche : un autre employé (emp_2) ne voit PAS le pointage d'emp_1
  const sOther = getEmployeePointageState([recArr], 'btq_1', 'emp_2', day1);
  assert.equal(sOther.nextAction, 'arrivee');
  assert.equal(sOther.todayRecord, null);

  // Lendemain si départ oublié -> alerte + statut depart_manquant + peut pointer arrivée du jour
  const sForget = getEmployeePointageState([recArr], 'btq_1', 'emp_1', day2);
  assert.equal(sForget.nextAction, 'arrivee');
  assert.ok(sForget.missingPreviousRecord);
  assert.equal(resolvePresenceStatut(recArr, day2), 'depart_manquant');

  // Après départ -> terminé pour la journée, lendemain repart sur Arrivée
  const recDone: Presence = {
    ...recArr,
    heure_depart: '2026-12-19T18:02:00.000Z',
    heures_travaillees: '10h04',
    statut: 'parti',
  };
  const s2 = getEmployeePointageState([recDone], 'btq_1', 'emp_1', day1);
  assert.equal(s2.nextAction, 'done');
  const sNext = getEmployeePointageState([recDone], 'btq_1', 'emp_1', day2);
  assert.equal(sNext.nextAction, 'arrivee');
  assert.equal(sNext.missingPreviousRecord, null);
});

// 3. Tableau Patron : multi-boutique isolé, filtre 24h/Tout, Corrigé par Patron, Export PDF
test('Tableau Présences isole les boutiques, gère 24h/Tout, retard et export PDF', () => {
  const now = new Date('2026-12-19T12:00:00.000Z');
  const employes: Employe[] = [
    {
      id: 'emp_a',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Afi',
      telephone: '90000001',
      pin_hash: 'h',
      genre: 'femme',
      role: 'vendeur',
      heure_arrivee_normale: '08:00',
      created_at: now.toISOString(),
    },
    {
      id: 'emp_b',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Kossi',
      telephone: '90000002',
      pin_hash: 'h',
      genre: 'homme',
      role: 'caissier',
      heure_arrivee_normale: '08:00',
      created_at: now.toISOString(),
    },
  ];
  const presences: Presence[] = [
    {
      id: 'p_today_a',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      employe_id: 'emp_a',
      employe_nom: 'Afi',
      date: '2026-12-19',
      heure_arrivee: '2026-12-19T08:25:00.000Z',
      heure_depart: null,
      statut: 'en_boutique',
      corrige_par_patron: false,
    },
    {
      id: 'p_yesterday_a',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      employe_id: 'emp_a',
      employe_nom: 'Afi',
      date: '2026-12-18',
      heure_arrivee: '2026-12-18T08:00:00.000Z',
      heure_depart: '2026-12-18T18:00:00.000Z',
      heures_travaillees: '10h00',
      statut: 'parti',
      corrige_par_patron: true,
    },
    // Pointage d'une AUTRE boutique (ne doit JAMAIS apparaître)
    {
      id: 'p_other_store',
      patron_id: 'btq_a',
      boutique_id: 'btq_other',
      employe_id: 'emp_z',
      employe_nom: 'Intruder',
      date: '2026-12-19',
      heure_arrivee: '2026-12-19T08:00:00.000Z',
      statut: 'en_boutique',
      corrige_par_patron: false,
    },
  ];

  // Mode 24h par défaut : aujourd'hui seulement (Afi En boutique + retard 25 min, Kossi Pas encore arrivé)
  const rows24h = buildPresenceDisplayRows({
    boutiqueId: 'btq_a',
    employes,
    presences,
    showAll: false,
    now,
  });
  assert.equal(rows24h.length, 2);
  assert.equal(rows24h.some((r) => r.employeNom === 'Intruder'), false);
  const afiRow = rows24h.find((r) => r.employeId === 'emp_a')!;
  assert.equal(afiRow.statut, 'en_boutique');
  assert.equal(afiRow.retardMinutes, 25);
  const kossiRow = rows24h.find((r) => r.employeId === 'emp_b')!;
  assert.equal(kossiRow.statut, 'pas_encore_arrive');

  // Mode Voir tout : inclut hier avec corrigeParPatron=true, exclut toujours btq_other
  const rowsAll = buildPresenceDisplayRows({
    boutiqueId: 'btq_a',
    employes,
    presences,
    showAll: true,
    now,
  });
  assert.equal(rowsAll.length, 3);
  assert.equal(rowsAll.some((r) => r.employeNom === 'Intruder'), false);
  assert.equal(rowsAll.some((r) => r.date === '2026-12-18' && r.corrigeParPatron), true);

  const { doc, fileName } = createPresencesPdfDocument({
    boutiqueNom: 'Boutique Alpha',
    rows: rowsAll,
    periodeLabel: 'Historique complet',
    exportedAt: now,
  });
  assert.ok(doc.output('datauristring').startsWith('data:application/pdf'));
  assert.ok(fileName.endsWith('.pdf'));
});

// 4. Nouvel Arrivage (calcul auto, décimales, prix marché, ignore 0 inchangé)
test('Nouvel Arrivage : +10 riz (5->15), +5 huile (12->17), décimal, ignore 0 inchangé', () => {
  const baseDate = '2026-12-19T12:00:00.000Z';
  const products: Produit[] = [
    {
      id: 'p_riz',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Riz 25kg',
      photo_url: '',
      prix_achat: 8000,
      prix_vente: 9500,
      stock_qte: 5,
      seuil_alerte: 2,
      created_at: baseDate,
    },
    {
      id: 'p_huile',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Huile 5L',
      photo_url: '',
      prix_achat: 4000,
      prix_vente: 5000,
      stock_qte: 12,
      seuil_alerte: 3,
      created_at: baseDate,
    },
    {
      id: 'p_sucre',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Sucre 1kg',
      photo_url: '',
      prix_achat: 700,
      prix_vente: 900,
      stock_qte: 8,
      seuil_alerte: 2,
      created_at: baseDate,
    },
    {
      id: 'p_tissu',
      patron_id: 'btq_a',
      boutique_id: 'btq_a',
      nom: 'Tissu Wax',
      photo_url: '',
      prix_achat: 3000,
      prix_vente: 4500,
      stock_qte: 2.25,
      seuil_alerte: 1,
      created_at: baseDate,
    },
  ];

  const changes = computeNouvelArrivageChanges(products, {
    p_riz: { qtyAdded: '10', prixAchat: '8000', prixVente: '9500' },
    p_huile: { qtyAdded: '5', prixAchat: '4200', prixVente: '5200' },
    p_sucre: { qtyAdded: '0', prixAchat: '700', prixVente: '900' }, // doit être ignoré
    p_tissu: { qtyAdded: '0,5', prixAchat: '3000', prixVente: '4500' }, // décimal
  });

  assert.equal(changes.length, 3);
  const riz = changes.find((c) => c.product.id === 'p_riz')!;
  assert.equal(riz.newStock, 15);
  assert.equal(riz.prixAchatChanged, false);

  const huile = changes.find((c) => c.product.id === 'p_huile')!;
  assert.equal(huile.newStock, 17);
  assert.equal(huile.newPrixAchat, 4200);
  assert.equal(huile.newPrixVente, 5200);

  const tissu = changes.find((c) => c.product.id === 'p_tissu')!;
  assert.equal(tissu.newStock, 2.75);

  assert.equal(changes.some((c) => c.product.id === 'p_sucre'), false);
});

console.log(`\n🎉 TOUS LES TESTS 7ème MODIFICATION ONT RÉUSSI (${passed}/${passed})`);
