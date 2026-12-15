/**
 * TESTS RATE LIMIT + ANTI BRUTE FORCE LOGIN SUPER ADMIN (CAS 1, CAS 2 & ROBUSTESSE)
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import handler, { clearMemoryAdminLoginAttempts } from '../api/admin/login';
import {
  clearMemorySuperAdminAttempts,
  createMemoryAttemptStore,
  checkSuperAdminLockStatus,
  recordSuperAdminFailedAttempt,
  resetSuperAdminAttempts,
  extractClientIp,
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
  console.log('🔐 TEST RATE LIMIT SUPER ADMIN (CAS 1, CAS 2 & ROBUSTESSE)');
  console.log('======================================================\n');

  // 0. Vérifier que api/admin/login.ts n'a AUCUN import relatif fragile (ESM Vercel)
  const loginApiSource = fs.readFileSync(path.join(process.cwd(), 'api/admin/login.ts'), 'utf8');
  assert(!/from\s+['"]\.\.?\//.test(loginApiSource), 'api/admin/login.ts est 100% autonome (aucun import relatif ESM fragile)');

  process.env.SUPER_ADMIN_EMAIL = 'admin@efa-test.com';
  process.env.SUPER_ADMIN_PASSWORD = 'CorrectSuperSecret!99';
  process.env.JWT_SECRET = 'test_jwt_secret_for_rate_limit_unit_suite';
  delete process.env.VITE_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  // CAS 1 : Bon email + bon mot de passe = connexion réussie (y compris majuscules + IP null/undefined)
  console.log('--- CAS 1 : Bon email + bon mot de passe = connexion réussie ---');
  clearMemoryAdminLoginAttempts();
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
    assert(out.statusCode === 200 && out.body?.success === true && Boolean(out.body?.token), 'Cas 1a : Connexion réussie du 1er coup');

    // Majuscules + espaces + aucune IP (ip_address null/undefined)
    const resUpperNoIp = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: {},
        body: { email: '  ADMIN@EFA-TEST.COM ', password: 'CorrectSuperSecret!99' },
      },
      resUpperNoIp
    );
    const outUpper = resUpperNoIp.getResult();
    assert(
      outUpper.statusCode === 200 && outUpper.body?.success === true && Boolean(outUpper.body?.token),
      'Cas 1b : Email en majuscules normalisé + ip_address absente gérée sans erreur'
    );

    // Email vide -> HTTP 400 propre
    const resEmpty = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: {},
        body: { email: '   ', password: 'CorrectSuperSecret!99' },
      },
      resEmpty
    );
    assert(resEmpty.getResult().statusCode === 400, 'Cas 1c : Email vide retourne 400 sans planter');
  }

  // CAS 2 : Mauvais mot de passe 3 fois -> blocage 5 min, même avec bon mdp
  console.log('\n--- CAS 2 : Mauvais mot de passe 3 fois -> blocage 5 min ---');
  clearMemoryAdminLoginAttempts();
  {
    const r1 = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: { email: 'ADMIN@efa-test.com', password: 'wrong1' },
      },
      r1
    );
    const o1 = r1.getResult();
    assert(
      o1.statusCode === 401 &&
        o1.body?.attemptsLeft === 2 &&
        String(o1.body?.error).includes('Il vous reste 2 tentatives'),
      'Cas 2a : 1er faux -> "Il vous reste 2 tentatives"'
    );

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
      'Cas 2b : 2ème faux -> "Il vous reste 1 tentative"'
    );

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
      'Cas 2c : 3ème faux -> bloqué 5 minutes (HTTP 429)'
    );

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
      'Cas 2d : pendant le blocage 5 min, même le bon mot de passe est refusé'
    );
  }

  // CAS 2 (suite) : Déblocage après 5 min + IPv6 + IP null/undefined
  console.log('\n--- CAS 2 (suite) : Déblocage après 5 min & robustesse IP null/IPv6 ---');
  {
    const rows: SuperAdminAttemptRow[] = [];
    const store = createMemoryAttemptStore(rows);
    const t0 = Date.now();

    assert(extractClientIp(null) === 'unknown', 'extractClientIp(null) ne plante pas');
    const nullIpCheck = await checkSuperAdminLockStatus('ADMIN@EFA-TEST.COM', null, { store, nowMs: t0 });
    assert(!nullIpCheck.locked, 'checkSuperAdminLockStatus avec ip_address=null ne plante pas');

    const f1 = await recordSuperAdminFailedAttempt('ADMIN@EFA-TEST.COM', '2001:db8::1', { store, nowMs: t0 });
    assert(!f1.locked && f1.attempts === 1 && f1.attemptsLeft === 2, 'Tentative 1 IPv6 enregistrée en minuscule');

    const f2 = await recordSuperAdminFailedAttempt('bot-other@spam.com', '2001:db8::1', { store, nowMs: t0 + 1000 });
    assert(!f2.locked && f2.attempts === 2 && f2.attemptsLeft === 1, 'Tentative 2 même IP autre email comptabilisée');

    const f3 = await recordSuperAdminFailedAttempt('bot-third@spam.com', '2001:db8::1', { store, nowMs: t0 + 2000 });
    assert(f3.locked && f3.attempts === 0, 'Tentative 3 même IP -> verrouillée 5 min');

    const duringLock = await checkSuperAdminLockStatus('admin@efa-test.com', '2001:db8::1', {
      store,
      nowMs: t0 + 2000 + 290_000,
    });
    assert(duringLock.locked && duringLock.remainingMinutes === 1, 'Toujours bloqué à 4m50s');

    const after5Min = await checkSuperAdminLockStatus('admin@efa-test.com', '2001:db8::1', {
      store,
      nowMs: t0 + 2000 + 301_000,
    });
    assert(!after5Min.locked, 'Après 5 minutes, locked=false, reconnexion autorisée');

    await resetSuperAdminAttempts('ADMIN@EFA-TEST.COM', '2001:db8::1', { store, nowMs: t0 + 2000 + 302_000 });
    assert(rows.every((r) => r.attempts === 0 && r.locked_until === null), 'Compteur réinitialisé après succès');
  }

  // ROBUSTESSE : Si Supabase échoue (clé invalide / erreur RLS / table indisponible), le login ne plante JAMAIS
  console.log('\n--- ROBUSTESSE : Repli si requête Supabase échoue ---');
  {
    clearMemoryAdminLoginAttempts();
    process.env.VITE_SUPABASE_ANON_KEY = 'invalid_key_triggering_401_from_supabase';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'invalid_service_role_key_triggering_401';
    const resFallback = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.44' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      resFallback
    );
    const outFallback = resFallback.getResult();
    assert(
      outFallback.statusCode === 200 && outFallback.body?.success === true && Boolean(outFallback.body?.token),
      'Même si la requête Supabase échoue (ex: mauvaise clé), le login valide réussit sans bloquer'
    );
    delete process.env.VITE_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }

  // Login client/boutique NON affecté + UI préservée
  console.log('\n--- BOUTIQUE / CLIENT & UI ---');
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
    assert(empCheck.matched === true, 'Le login boutique / client fonctionne normalement sans blocage Super Admin');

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

  console.log('\n🎉 TOUS LES TESTS RATE LIMIT SUPER ADMIN ONT RÉUSSI !\n');
}

runTests().catch((err) => {
  console.error('❌ Échec tests rate limit:', err);
  process.exit(1);
});
