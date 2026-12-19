/**
 * TESTS DE VALIDATION BUG 1 & BUG 2 - EMPLOYÉ MULTI-BOUTIQUE
 * 1. Patron connecté -> bouton "Changer" visible = OK
 * 2. Employé connecté (Principale & Sous-boutique) -> bouton "Changer" invisible = OK
 * 3. Employé tape son propre PIN -> passe = OK
 * 4. Employé tape PIN Patron ou autre Employé -> REFUSÉ + compteur anti-brute force = OK
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HeaderNav } from '../src/components/HeaderNav';
import { VoiceProvider } from '../src/lib/VoiceContext';
import {
  hashPin,
  verifyUserPinForBoutique,
  checkBruteForceStatus,
  registerFailedAttempt,
  resetFailedAttempts,
} from '../src/lib/security';
import type { Patron, CurrentUser } from '../src/lib/types';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ ÉCHEC: ${msg}`);
    throw new Error(msg);
  }
  console.log(`  ✅ ${msg}`);
}

// Mock minimal localStorage/window for Node test runtime
const memStorage: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (k: string) => (k in memStorage ? memStorage[k] : null),
  setItem: (k: string, v: string) => { memStorage[k] = String(v); },
  removeItem: (k: string) => { delete memStorage[k]; },
  clear: () => { for (const k of Object.keys(memStorage)) delete memStorage[k]; },
};
const navMock = { userAgent: 'Mozilla/5.0 (Linux; Android 13)', onLine: true };
(globalThis as any).document = (globalThis as any).document || {
  referrer: '',
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as any).window = (globalThis as any).window || {
  navigator: navMock,
  addEventListener: () => {},
  removeEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
};
if (!(globalThis as any).window.navigator) {
  (globalThis as any).window.navigator = navMock;
}
if (!(globalThis as any).navigator) {
  Object.defineProperty(globalThis, 'navigator', {
    value: navMock,
    configurable: true,
  });
}

async function runTests() {
  console.log('\n======================================================');
  console.log('🧪 TEST BUG 1 & BUG 2 - EMPLOYÉ MULTI-BOUTIQUE');
  console.log('======================================================\n');

  const mainPatron: Patron = {
    id: 'btq_main_1',
    nom: 'Kossi',
    telephone: '+22890000001',
    nom_boutique: 'Boutique Principale',
    pin_hash: await hashPin('9999'),
    pin_code: '9999',
    code_pin: '9999',
    genre: 'homme',
    role: 'patron',
    solde: 50000,
    type: 'MAIN',
    subscription_status: 'pro',
    isProActive: true,
    abonnement_expire: new Date(Date.now() + 365 * 86400000).toISOString(),
    created_at: new Date().toISOString(),
  };

  const subStore: Patron = {
    ...mainPatron,
    id: 'btq_sub_2',
    nom_boutique: 'Boutique 2',
    type: 'SUB',
    parentId: 'btq_main_1',
    ownerId: 'btq_main_1',
    patron_id: 'btq_main_1',
    isSubOfPro: true,
  };

  const patronUser: CurrentUser = {
    id: mainPatron.id,
    nom: mainPatron.nom,
    role: 'patron',
    genre: 'homme',
  };

  const empUser: CurrentUser = {
    id: 'emp_afi_1',
    nom: 'Afi',
    role: 'vendeuse',
    genre: 'femme',
  };

  // TEST 1 : Patron connecté -> bouton "Changer" visible
  console.log('--- TEST 1 : Patron voit le bouton Changer ---');
  const patronMainHtml = renderToStaticMarkup(
    React.createElement(
      VoiceProvider,
      null,
      React.createElement(HeaderNav, {
        patron: mainPatron,
        currentUser: patronUser,
        isOnline: true,
        onOpenLockScreen: () => {},
        onOpenSettings: () => {},
        onLock: () => {},
        onNavigate: () => {},
        activeTab: 'home',
        deviceStoreName: 'Boutique Principale',
        onTriggerChangeDeviceStore: () => {},
      })
    )
  );
  assert(patronMainHtml.includes('Changer la boutique de cet appareil'), 'Patron sur Boutique Principale voit le bouton Changer');

  const patronSubHtml = renderToStaticMarkup(
    React.createElement(
      VoiceProvider,
      null,
      React.createElement(HeaderNav, {
        patron: subStore,
        currentUser: patronUser,
        isOnline: true,
        onOpenLockScreen: () => {},
        onOpenSettings: () => {},
        onLock: () => {},
        onNavigate: () => {},
        activeTab: 'home',
        deviceStoreName: 'Boutique 2',
        onTriggerChangeDeviceStore: () => {},
      })
    )
  );
  assert(patronSubHtml.includes('Changer la boutique de cet appareil'), 'Patron sur Sous-boutique voit le bouton Changer');

  // TEST 2 : Employé connecté -> bouton "Changer" invisible (Principale + Sous-boutique)
  console.log('\n--- TEST 2 : Employé NE voit JAMAIS le bouton Changer ---');
  const empMainHtml = renderToStaticMarkup(
    React.createElement(
      VoiceProvider,
      null,
      React.createElement(HeaderNav, {
        patron: mainPatron,
        currentUser: empUser,
        isOnline: true,
        onOpenLockScreen: () => {},
        onOpenSettings: () => {},
        onLock: () => {},
        onNavigate: () => {},
        activeTab: 'home',
        deviceStoreName: 'Boutique Principale',
        onTriggerChangeDeviceStore: () => {},
      })
    )
  );
  assert(!empMainHtml.includes('Changer la boutique de cet appareil'), 'Employé sur Boutique Principale NE voit PAS le bouton Changer');

  const empSubHtml = renderToStaticMarkup(
    React.createElement(
      VoiceProvider,
      null,
      React.createElement(HeaderNav, {
        patron: subStore,
        currentUser: empUser,
        isOnline: true,
        onOpenLockScreen: () => {},
        onOpenSettings: () => {},
        onLock: () => {},
        onNavigate: () => {},
        activeTab: 'home',
        deviceStoreName: 'Boutique 2',
        onTriggerChangeDeviceStore: () => {},
      })
    )
  );
  assert(!empSubHtml.includes('Changer la boutique de cet appareil'), 'Employé sur Sous-boutique NE voit PAS le bouton Changer');

  // Préparation employés pour TESTS 3 & 4
  const empAfi = {
    id: 'emp_afi_1',
    boutique_id: 'btq_main_1',
    patron_id: 'btq_main_1',
    pin_code: '2468',
    code_pin: '2468',
    pin_hash: await hashPin('2468'),
    status: 'active',
    is_active: true,
  };

  const empKoffi = {
    id: 'emp_koffi_2',
    boutique_id: 'btq_main_1',
    patron_id: 'btq_main_1',
    pin_code: '1357',
    code_pin: '1357',
    pin_hash: await hashPin('1357'),
    status: 'active',
    is_active: true,
  };

  const empBtq2 = {
    id: 'emp_btq2_3',
    boutique_id: 'btq_sub_2',
    patron_id: 'btq_main_1',
    pin_code: '8642',
    code_pin: '8642',
    pin_hash: await hashPin('8642'),
    status: 'active',
    is_active: true,
  };

  // TEST 3 : Employé tape SON PROPRE PIN -> passe
  console.log('\n--- TEST 3 : Employé tape son propre PIN -> passe ---');
  const resOwn = await verifyUserPinForBoutique({
    pin: '2468',
    role: 'vendeuse',
    userId: 'emp_afi_1',
    activeBoutiqueId: 'btq_main_1',
    mainPatronId: 'btq_main_1',
    patronPinCode: mainPatron.pin_code,
    patronCodePin: mainPatron.code_pin,
    patronPinHash: mainPatron.pin_hash,
    employeRecord: empAfi,
  });
  assert(resOwn.matched === true, 'Employé Afi déverrouille avec son propre PIN (2468)');

  const resPatronOwn = await verifyUserPinForBoutique({
    pin: '9999',
    role: 'patron',
    userId: mainPatron.id,
    activeBoutiqueId: 'btq_main_1',
    mainPatronId: 'btq_main_1',
    patronPinCode: mainPatron.pin_code,
    patronCodePin: mainPatron.code_pin,
    patronPinHash: mainPatron.pin_hash,
  });
  assert(resPatronOwn.matched === true, 'Patron déverrouille avec son propre PIN (9999)');

  // TEST 4 : Employé tape PIN Patron ou autre Employé -> REFUSÉ + anti-brute force 5 essais
  console.log('\n--- TEST 4 : Employé tape PIN Patron ou autre Employé -> REFUSÉ ---');
  const resEmpUsesPatronPin = await verifyUserPinForBoutique({
    pin: '9999', // PIN du Patron
    role: 'vendeuse',
    userId: 'emp_afi_1',
    activeBoutiqueId: 'btq_main_1',
    mainPatronId: 'btq_main_1',
    patronPinCode: mainPatron.pin_code,
    patronCodePin: mainPatron.code_pin,
    patronPinHash: mainPatron.pin_hash,
    employeRecord: empAfi,
  });
  assert(resEmpUsesPatronPin.matched === false, 'Employé Afi REFUSÉ quand il tape le PIN du Patron (9999)');

  const resEmpUsesOtherEmpPin = await verifyUserPinForBoutique({
    pin: '1357', // PIN de Koffi
    role: 'vendeuse',
    userId: 'emp_afi_1',
    activeBoutiqueId: 'btq_main_1',
    mainPatronId: 'btq_main_1',
    patronPinCode: mainPatron.pin_code,
    patronCodePin: mainPatron.code_pin,
    patronPinHash: mainPatron.pin_hash,
    employeRecord: empAfi,
  });
  assert(resEmpUsesOtherEmpPin.matched === false, 'Employé Afi REFUSÉ quand il tape le PIN d\'un autre employé (1357)');

  const resCrossBoutique = await verifyUserPinForBoutique({
    pin: '8642', // Bon PIN mais employé d'une autre boutique (btq_sub_2)
    role: 'vendeuse',
    userId: 'emp_btq2_3',
    activeBoutiqueId: 'btq_main_1',
    mainPatronId: 'btq_main_1',
    employeRecord: empBtq2,
  });
  assert(resCrossBoutique.matched === false && resCrossBoutique.reason === 'wrong_boutique', 'Employé de Boutique 2 REFUSÉ sur Boutique Principale');

  // Vérification protection 5 erreurs -> blocage 5 min par Boutique + Employé
  resetFailedAttempts('btq_main_1', 'emp_afi_1');
  let bf = checkBruteForceStatus('btq_main_1', 'emp_afi_1');
  assert(!bf.isLocked && bf.attemptsLeft === 5, 'Compteur brute-force initialisé à 5 essais');
  for (let i = 1; i <= 4; i++) {
    bf = registerFailedAttempt('btq_main_1', 'emp_afi_1');
    assert(!bf.isLocked && bf.attemptsLeft === 5 - i, `Essai ${i}/5 refusé, reste ${5 - i}`);
  }
  bf = registerFailedAttempt('btq_main_1', 'emp_afi_1');
  assert(bf.isLocked && bf.remainingSeconds >= 4 * 60 && bf.remainingSeconds <= 5 * 60, '5ème erreur déclenche le blocage 5 minutes');
  resetFailedAttempts('btq_main_1', 'emp_afi_1');

  console.log('\n🎉 TOUS LES TESTS BUG 1 & BUG 2 ONT RÉUSSI (4/4) !\n');
}

runTests().catch((err) => {
  console.error('❌ Échec suite de tests:', err);
  process.exit(1);
});
