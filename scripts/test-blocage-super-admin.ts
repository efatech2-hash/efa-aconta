/**
 * TEST E2E & UNITAIRE - BLOCAGE BOUTIQUE SUPER ADMIN
 * Vérifie que :
 * 1. Une boutique active n'est JAMAIS bloquée.
 * 2. Une boutique bloquée (is_active = false ou status = bloque/blocked/bloqué/suspended)
 *    est refusée à la connexion patron & employé AVANT la vérification du PIN
 *    (sans révéler si le PIN est bon ni déclencher l'Anti Brute Force).
 * 3. Les sessions déjà connectées sont coupées via loadDatabase / Realtime filtré.
 * 4. Le mode hors-ligne ne bloque jamais abusivement une boutique active.
 * 5. Le déblocage restaure tout à l'identique (données, abonnement, date de fin, PIN).
 * 6. Multi-boutique : bloquer Boutique 2 laisse Boutique 1 et Boutique 3 100% accessibles.
 * 7. Protection côté base : migration défensive, Mass Assignment bloqué, écritures bloquées.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
}

import {
  isBoutiqueBlockedRecord,
  checkBoutiqueBlockedRemote,
  BOUTIQUE_BLOCKED_MESSAGE,
  EFA_SUPPORT_PHONE,
} from '../src/lib/boutiqueBlock';
import { boutiqueToPatron, loginBoutique } from '../src/lib/deviceAuth';
import { checkBruteForceStatus } from '../src/lib/security';
import { db } from '../src/lib/db';

async function runTests() {
  console.log('\n======================================================');
  console.log('🧪 TEST BLOCAGE BOUTIQUE SUPER ADMIN');
  console.log('======================================================\n');

  // 1. Détection précise (jamais de faux positif sur une boutique active)
  assert.equal(isBoutiqueBlockedRecord(null), false);
  assert.equal(isBoutiqueBlockedRecord(undefined), false);
  assert.equal(isBoutiqueBlockedRecord({}), false);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'active' }), false);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'actif' }), false);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'trial' }), false);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'populaire' }), false);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'pro' }), false);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, statut: 'ACTIF' }), false);

  assert.equal(isBoutiqueBlockedRecord({ is_active: false }), true);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'bloque' }), true);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'bloqué' }), true);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'blocked' }), true);
  assert.equal(isBoutiqueBlockedRecord({ is_active: true, status: 'suspended' }), true);
  assert.equal(isBoutiqueBlockedRecord({ statut: 'BLOQUE' }), true);
  assert.ok(BOUTIQUE_BLOCKED_MESSAGE.includes(EFA_SUPPORT_PHONE), 'Message officiel contient le contact support');
  console.log('  ✅ Détection boutique active vs bloquée exacte (0 faux positif)');

  // 2. checkBoutiqueBlockedRemote (en ligne / hors-ligne / multi-boutique / fallback patrons)
  const storeRows: Record<string, { id: string; is_active: boolean; status: string }> = {
    btq_main: { id: 'btq_main', is_active: true, status: 'active' },
    btq_sub_2: { id: 'btq_sub_2', is_active: false, status: 'bloque' },
    btq_sub_3: { id: 'btq_sub_3', is_active: true, status: 'active' },
  };
  const patronOnlyRows: Record<string, { id: string; is_active: boolean }> = {
    pat_only_blocked: { id: 'pat_only_blocked', is_active: false },
  };

  const mockSupabase = {
    from(table: string) {
      let targetId = '';
      const chain: any = {
        select() { return chain; },
        eq(col: string, val: string) {
          if (col === 'id') targetId = val;
          return chain;
        },
        limit() { return chain; },
        async maybeSingle() {
          if (table === 'boutiques') return { data: storeRows[targetId] || null, error: null };
          if (table === 'patrons') return { data: patronOnlyRows[targetId] || null, error: null };
          return { data: null, error: null };
        },
      };
      return chain;
    },
  };

  assert.equal((await checkBoutiqueBlockedRemote('btq_main', mockSupabase, true)).blocked, false);
  assert.equal((await checkBoutiqueBlockedRemote('btq_sub_2', mockSupabase, true)).blocked, true);
  assert.equal((await checkBoutiqueBlockedRemote('btq_sub_3', mockSupabase, true)).blocked, false);
  assert.equal((await checkBoutiqueBlockedRemote('pat_only_blocked', mockSupabase, true)).blocked, true);
  console.log('  ✅ Isolation multi-boutique : seule Boutique 2 bloquée (1 et 3 restent actives)');

  // Hors-ligne : ne bloque JAMAIS agressivement une boutique active
  const offlineRes = await checkBoutiqueBlockedRemote('btq_sub_2', mockSupabase, false);
  assert.equal(offlineRes.blocked, false);
  assert.equal(offlineRes.offline, true);

  // Erreur réseau : ne bloque pas abusivement
  const errClient = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        limit() { return this; },
        async maybeSingle() { return { data: null, error: { message: 'Network timeout' } }; },
      };
    },
  };
  const netErrRes = await checkBoutiqueBlockedRemote('btq_main', errClient, true);
  assert.equal(netErrRes.blocked, false);
  assert.equal(netErrRes.offline, true);
  console.log('  ✅ Comportement hors-ligne / erreur réseau sûr (aucun faux blocage)');

  // 3. boutiqueToPatron préserve l'abonnement, solde, PIN lors d'un blocage / déblocage
  const paidEnd = '2027-12-31T23:59:59.000Z';
  const blockedPatron = boutiqueToPatron({
    id: 'btq_test_block',
    nom_boutique: 'Boutique Test',
    nom_patron: 'Koffi',
    pin_code: '4321',
    plan: 'pro',
    status: 'bloque',
    is_active: false,
    subscription_end_date: paidEnd,
    solde: 125000,
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(isBoutiqueBlockedRecord(blockedPatron), true);
  assert.equal(blockedPatron.is_active, false);
  assert.equal(blockedPatron.status, 'bloque');
  assert.equal(blockedPatron.statut, 'BLOQUE');
  assert.equal(blockedPatron.subscription_status, 'pro');
  assert.equal(blockedPatron.subscription_end_date, paidEnd);
  assert.equal(blockedPatron.solde, 125000);
  assert.equal(blockedPatron.pin_code, '4321');

  const unblockedPatron = boutiqueToPatron({
    id: 'btq_test_block',
    nom_boutique: 'Boutique Test',
    nom_patron: 'Koffi',
    pin_code: '4321',
    plan: 'pro',
    status: 'active',
    is_active: true,
    subscription_end_date: paidEnd,
    solde: 125000,
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(isBoutiqueBlockedRecord(unblockedPatron), false);
  assert.equal(unblockedPatron.is_active, true);
  assert.equal(unblockedPatron.status, 'active');
  assert.equal(unblockedPatron.statut, 'ACTIF');
  assert.equal(unblockedPatron.subscription_status, 'pro');
  assert.equal(unblockedPatron.subscription_end_date, paidEnd);
  assert.equal(unblockedPatron.solde, 125000);
  console.log('  ✅ Blocage et déblocage conservent intact : abonnement, date de fin, solde, PIN');

  // 4. Test réel loginBoutique (Dexie fallback) :
  //    - Boutique bloquée refusée avec BON PIN ET MAUVAIS PIN
  //    - Aucune fuite sur la validité du PIN, aucune incrémentation brute-force
  //    - Données produits/ventes conservées en base locale
  await db.patrons.clear();
  await db.produits.clear();
  await db.patrons.put(blockedPatron);
  await db.produits.put({
    id: 'prod_keep_1',
    patron_id: 'btq_test_block',
    boutique_id: 'btq_test_block',
    nom: 'Riz 25kg',
    photo_url: '',
    prix_achat: 10000,
    prix_vente: 12500,
    stock_qte: 10,
    seuil_alerte: 2,
    created_at: new Date().toISOString(),
  });

  const loginRightPin = await loginBoutique({ nomOrSlug: 'Boutique Test', pin: '4321' });
  const loginWrongPin = await loginBoutique({ nomOrSlug: 'Boutique Test', pin: '0000' });
  assert.equal(loginRightPin.success, false);
  assert.equal(loginRightPin.blocked, true);
  assert.equal(loginRightPin.error, BOUTIQUE_BLOCKED_MESSAGE);
  assert.equal(loginWrongPin.success, false);
  assert.equal(loginWrongPin.blocked, true);
  assert.equal(loginWrongPin.error, BOUTIQUE_BLOCKED_MESSAGE);
  assert.equal(checkBruteForceStatus('btq_test_block', 'btq_test_block').failedAttempts, 0);
  assert.equal(await db.produits.count(), 1, 'Aucune donnée supprimée pendant le blocage');
  console.log('  ✅ Connexion refusée avant vérification du PIN (bon ou faux PIN) sans déclencher le brute-force');

  // Déblocage : la connexion remarche immédiatement avec le PIN habituel
  await db.patrons.put(unblockedPatron);
  const loginAfterUnblock = await loginBoutique({ nomOrSlug: 'Boutique Test', pin: '4321' });
  assert.equal(loginAfterUnblock.success, true);
  assert.equal(loginAfterUnblock.boutique?.id, 'btq_test_block');
  assert.equal(await db.produits.count(), 1, 'Produits intacts après déblocage');
  console.log('  ✅ Déblocage : reconnexion immédiate avec PIN habituel et données intactes');

  // 5. Contrôles statiques des écrans, API, Realtime egress et migration SQL
  const deviceAuthSrc = fs.readFileSync('src/lib/deviceAuth.ts', 'utf8');
  assert.equal(
    deviceAuthSrc.includes("status: isStatusActive ? 'active' : 'active'"),
    false,
    "deviceAuth.ts ne doit plus écraser un statut bloqué par 'active'"
  );
  assert.ok(
    deviceAuthSrc.indexOf('if (isBoutiqueBlockedRecord(boutique))') <
      deviceAuthSrc.indexOf('let isPinValid = false'),
    'loginBoutique vérifie le blocage AVANT la vérification du PIN'
  );

  const pinLockSrc = fs.readFileSync('src/components/PinLockScreen.tsx', 'utf8');
  assert.ok(
    pinLockSrc.includes('isBoutiqueBlockedRecord(patron)') &&
      pinLockSrc.includes('checkBoutiqueBlockedRemote(activeBoutiqueId, supabase)'),
    'PinLockScreen bloque patron et employés si la boutique est bloquée'
  );

  const whoModalSrc = fs.readFileSync('src/components/WhoIsSellingModal.tsx', 'utf8');
  assert.ok(
    whoModalSrc.includes('isBoutiqueBlockedRecord(patron)') &&
      whoModalSrc.includes('checkBoutiqueBlockedRemote(activeBoutiqueId, supabase)'),
    'WhoIsSellingModal bloque patron et employés si la boutique est bloquée'
  );

  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(
    appSrc.indexOf('if (isBoutiqueBlockedRecord(patron))') > appSrc.indexOf('if (!patron)') &&
      appSrc.indexOf('if (isBoutiqueBlockedRecord(patron))') < appSrc.indexOf('if (isPinLocked && !getIsPickingPhoto())'),
    'App.tsx affiche l’écran de blocage avant PinLockScreen et toute l’interface métier'
  );
  assert.ok(appSrc.includes("filter: `id=eq.${activeBtqId}`"), 'Realtime boutiques reste filtré par id (egress intact)');
  assert.ok(appSrc.includes('const remoteIsBlocked = isBoutiqueBlockedRecord(bDataRecord);'), 'loadDatabase applique le blocage distant');

  const toggleApiSrc = fs.readFileSync('api/admin/boutiques/toggle-status.ts', 'utf8');
  assert.ok(
    toggleApiSrc.includes('SUPABASE_SERVICE_ROLE_KEY') &&
      toggleApiSrc.includes('verifyAdminRequest') &&
      toggleApiSrc.includes("'boutique_bloquee'") &&
      toggleApiSrc.includes("'boutique_debloquee'"),
    'Route serverless /api/admin/boutiques/toggle-status sécurisée + audit_logs'
  );

  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(
    serverSrc.includes("typeof is_active !== 'boolean'") &&
      serverSrc.includes("'boutique_bloquee'") &&
      serverSrc.includes("'boutique_debloquee'"),
    'server.ts toggle-status valide is_active et journalise dans audit_logs'
  );

  const sqlSrc = fs.readFileSync('supabase/migrations/20261230_000012_super_admin_block_enforcement.sql', 'utf8');
  assert.ok(
    sqlSrc.includes('efa_is_boutique_blocked') &&
      sqlSrc.includes('trg_efa_guard_boutiques_block_fields') &&
      sqlSrc.includes('trg_efa_guard_patrons_block_fields') &&
      sqlSrc.includes('trg_efa_block_writes_when_boutique_blocked') &&
      sqlSrc.includes("COALESCE(auth.role(), '') = 'service_role'"),
    'Migration SQL défensive couvre helper + anti Mass Assignment + blocage écritures'
  );
  assert.equal(/DROP\s+TABLE|TRUNCATE\s+|DELETE\s+FROM/i.test(sqlSrc), false, 'Migration SQL 100% non destructive');
  console.log('  ✅ Écrans, API, audit logs, Realtime filtré et migration SQL vérifiés');

  console.log('\n======================================================');
  console.log('🎉 TOUS LES TESTS DE BLOCAGE SUPER ADMIN ONT RÉUSSI !');
  console.log('======================================================\n');
}

runTests().catch((err) => {
  console.error('\n❌ ÉCHEC TEST BLOCAGE SUPER ADMIN :', err);
  process.exit(1);
});
