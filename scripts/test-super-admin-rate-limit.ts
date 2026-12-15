/**
 * TESTS RATE LIMIT + ANTI BRUTE FORCE LOGIN SUPER ADMIN (TESTS 1 À 6)
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import handler from '../api/admin/login';
import {
  clearMemorySuperAdminAttempts,
  createMemoryAttemptStore,
  checkSuperAdminLockStatus,
  recordSuperAdminFailedAttempt,
  resetSuperAdminAttempts,
  type SuperAdminAttemptRow,
} from '../src/lib/superAdminRateLimit';
import { verifyUserPinForBoutique } from '../src/lib/security';
import { SuperAdminScreen } from '../src/components/SuperAdminScreen';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ ÉCHEC: ${msg}`);
    throw new Error(msg);
  }
  console.log(`  ✅ ${msg}`);
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res: any = {
    setHeader: (k: string, v: string) => {
      headers[k.toLowerCase()] = String(v);
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (payload: any) => {
      body = payload;
      return res;
    },
    end: () => res,
    getResult: () => ({ statusCode, body, headers }),
  };
  return res;
}

async function runTests() {
  console.log('\n======================================================');
  console.log('🔐 TEST RATE LIMIT SUPER ADMIN (3 ESSAIS -> 5 MIN)');
  console.log('======================================================\n');

  process.env.SUPER_ADMIN_EMAIL = 'admin@efa-test.com';
  process.env.SUPER_ADMIN_PASSWORD = 'CorrectSuperSecret!99';
  process.env.JWT_SECRET = 'test_jwt_secret_for_rate_limit_unit_suite';
  delete process.env.VITE_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  // TEST 5 : Bon mot de passe du 1er coup -> entrée normale
  console.log('--- TEST 5 : Bon mot de passe du 1er coup ---');
  clearMemorySuperAdminAttempts();
  {
    const res = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.10' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      res
    );
    const out = res.getResult();
    assert(out.statusCode === 200 && out.body?.success === true && Boolean(out.body?.token), 'Connexion réussie du 1er coup avec bon mot de passe');
  }

  // TESTS 1, 2, 3 : 1er faux -> 2 restants, 2e faux -> 1 restant, 3e faux -> bloqué 5 min même avec bon mdp
  console.log('\n--- TESTS 1, 2, 3 : 3 tentatives fausses puis blocage 5 min ---');
  clearMemorySuperAdminAttempts();
  {
    // Test 1
    const r1 = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: { email: 'admin@efa-test.com', password: 'wrong1' },
      },
      r1
    );
    const o1 = r1.getResult();
    assert(
      o1.statusCode === 401 &&
        o1.body?.attemptsLeft === 2 &&
        String(o1.body?.error).includes('Il vous reste 2 tentatives'),
      'Test 1 : 1er faux -> "Il vous reste 2 tentatives"'
    );

    // Test 2
    const r2 = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: { email: 'admin@efa-test.com', password: 'wrong2' },
      },
      r2
    );
    const o2 = r2.getResult();
    assert(
      o2.statusCode === 401 &&
        o2.body?.attemptsLeft === 1 &&
        String(o2.body?.error).includes('Il vous reste 1 tentative'),
      'Test 2 : 2ème faux -> "Il vous reste 1 tentative"'
    );

    // Test 3a (3ème faux -> blocage)
    const r3 = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: { email: 'admin@efa-test.com', password: 'wrong3' },
      },
      r3
    );
    const o3 = r3.getResult();
    assert(
      o3.statusCode === 429 &&
        o3.body?.locked === true &&
        String(o3.body?.error).includes('Trop de tentatives, réessayez dans 5 minutes'),
      'Test 3a : 3ème faux -> bloqué 5 minutes (HTTP 429)'
    );

    // Test 3b (même avec BON mot de passe juste après -> refusé sans valider)
    const r3b = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      r3b
    );
    const o3b = r3b.getResult();
    assert(
      o3b.statusCode === 429 &&
        o3b.body?.locked === true &&
        !o3b.body?.token &&
        String(o3b.body?.error).includes('Il reste'),
      'Test 3b : bloqué pendant 5 min, même le bon mot de passe est refusé'
    );
  }

  // TEST 4 : Après 5 min, le vrai admin peut se reconnecter et réinitialiser attempts/locked_until
  console.log('\n--- TEST 4 : Déblocage automatique après 5 min & déblocage IP/email ---');
  {
    const rows: SuperAdminAttemptRow[] = [];
    const store = createMemoryAttemptStore(rows);
    const t0 = Date.now();

    const f1 = await recordSuperAdminFailedAttempt('admin@efa-test.com', '198.51.100.7', { store, nowMs: t0 });
    assert(!f1.locked && f1.attempts === 1 && f1.attemptsLeft === 2, 'Tentative 1 enregistrée (attempts=1)');

    // Robot change d'email sur la même IP !
    const f2 = await recordSuperAdminFailedAttempt('bot-other@spam.com', '198.51.100.7', { store, nowMs: t0 + 1000 });
    assert(!f2.locked && f2.attempts === 2 && f2.attemptsLeft === 1, 'Tentative 2 même IP autre email comptabilisée (attempts=2)');

    const f3 = await recordSuperAdminFailedAttempt('bot-third@spam.com', '198.51.100.7', { store, nowMs: t0 + 2000 });
    assert(f3.locked && f3.attempts === 0, 'Tentative 3 même IP -> verrouillée 5 min et attempts remis à 0');

    // Encore bloqué à +4m50s
    const duringLock = await checkSuperAdminLockStatus('admin@efa-test.com', '198.51.100.7', {
      store,
      nowMs: t0 + 2000 + 290_000,
    });
    assert(duringLock.locked && duringLock.remainingMinutes === 1, 'Toujours bloqué à 4m50s ("Il reste 1 min")');

    // Débloqué après 5 min (+5m01s)
    const after5Min = await checkSuperAdminLockStatus('admin@efa-test.com', '198.51.100.7', {
      store,
      nowMs: t0 + 2000 + 301_000,
    });
    assert(!after5Min.locked, 'Test 4 : après 5 minutes, locked=false, reconnexion autorisée');

    await resetSuperAdminAttempts('admin@efa-test.com', '198.51.100.7', { store, nowMs: t0 + 2000 + 302_000 });
    assert(
      rows.every((r) => r.attempts === 0 && r.locked_until === null),
      'Après reconnexion réussie, attempts=0 et locked_until=null'
    );
  }

  // TEST 6 : Login client/employé/boutique NON affecté + rendu UI préservé
  console.log('\n--- TEST 6 : Login client/boutique non affecté & UI ---');
  {
    const empCheck = await verifyUserPinForBoutique({
      pin: '4567',
      role: 'vendeuse',
      userId: 'emp_1',
      activeBoutiqueId: 'btq_1',
      mainPatronId: 'btq_1',
      employeRecord: {
        id: 'emp_1',
        boutique_id: 'btq_1',
        patron_id: 'btq_1',
        pin_code: '4567',
        code_pin: '4567',
        status: 'active',
        is_active: true,
      },
    });
    assert(empCheck.matched === true, 'Test 6 : Le login boutique / client fonctionne normalement sans blocage Super Admin');

    const mockStorage: Record<string, string> = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k in mockStorage ? mockStorage[k] : null),
      setItem: (k: string, v: string) => { mockStorage[k] = String(v); },
      removeItem: (k: string) => { delete mockStorage[k]; },
      clear: () => {},
    };
    const html = renderToStaticMarkup(React.createElement(SuperAdminScreen, {}));
    assert(html.includes('CONNEXION SUPER ADMIN'), 'Design bouton CONNEXION SUPER ADMIN conservé');
    assert(html.includes('3 tentatives max, blocage 5 min.'), 'Texte discret "3 tentatives max, blocage 5 min." affiché');
  }

  console.log('\n🎉 TOUS LES TESTS RATE LIMIT SUPER ADMIN (1 À 6) ONT RÉUSSI !\n');
}

runTests().catch((err) => {
  console.error('❌ Échec tests rate limit:', err);
  process.exit(1);
});
