/**
 * TESTS DOUBLE AUTHENTIFICATION 2FA GOOGLE AUTHENTICATOR SUPER ADMIN (TESTS 1 À 7)
 */
import fs from 'fs';
import path from 'path';
import speakeasy from 'speakeasy';
import loginHandler, { clearMemoryAdminLoginAttempts } from '../api/admin/login';
import twoFaHandler, { clearMemoryAdmin2faState } from '../api/admin/2fa';
import boutiquesHandler from '../api/admin/boutiques';
import { verifyUserPinForBoutique } from '../src/lib/security';
import {
  clearMemorySuperAdmin2fa,
  encrypt2faSecret,
  decrypt2faSecret,
  hashBackupCode,
  verifyBackupCodeHash,
} from '../src/lib/superAdmin2fa';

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
  console.log('🔐 TEST 2FA GOOGLE AUTHENTICATOR SUPER ADMIN (TESTS 1 À 7)');
  console.log('======================================================\n');

  const twoFaSource = fs.readFileSync(path.join(process.cwd(), 'api/admin/2fa.ts'), 'utf8');
  assert(!/from\s+['"]\.\.?\//.test(twoFaSource), 'api/admin/2fa.ts est 100% autonome (aucun import relatif ESM)');

  process.env.SUPER_ADMIN_EMAIL = 'admin@efa-test.com';
  process.env.SUPER_ADMIN_PASSWORD = 'CorrectSuperSecret!99';
  process.env.JWT_SECRET = 'test_jwt_secret_for_2fa_unit_suite';
  process.env.TWO_FACTOR_ENCRYPTION_KEY = 'test_aes_key_for_2fa_unit_suite';
  delete process.env.VITE_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  clearMemoryAdminLoginAttempts();
  clearMemoryAdmin2faState();
  clearMemorySuperAdmin2fa();

  // TEST SÉCURITÉ CHIFFREMENT & HASHING
  console.log('--- SÉCURITÉ : Chiffrement AES-256-GCM & Hash Codes de Secours ---');
  {
    const enc = encrypt2faSecret('JBSWY3DPEHPK3PXP');
    assert(enc.startsWith('v1:') && !enc.includes('JBSWY3DPEHPK3PXP'), 'Secret TOTP chiffré (jamais en clair)');
    assert(decrypt2faSecret(enc) === 'JBSWY3DPEHPK3PXP', 'Déchiffrement AES-256-GCM exact');
    const h = hashBackupCode('ABCD-EFGH');
    assert(h.startsWith('scrypt:') && !h.includes('ABCD'), 'Code de secours hashé via scrypt');
    assert(verifyBackupCodeHash('abcd-efgh', h) && !verifyBackupCodeHash('ZZZZ-ZZZZ', h), 'Vérification hash code de secours ok');
  }

  // TEST 7 : Avant activation 2FA -> Email + Mot de passe entrent directement
  console.log('\n--- TEST 7 : 2FA non activée -> entrée directe Email + Mot de passe ---');
  let adminToken = '';
  {
    const rLogin = createMockRes();
    await loginHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      rLogin
    );
    const o = rLogin.getResult();
    assert(
      o.statusCode === 200 && o.body?.success === true && o.body?.requires2FA === false && Boolean(o.body?.token),
      'Test 7 : Sans 2FA active, connexion directe réussie sans demander de code'
    );
    adminToken = o.body.token;
  }

  // TEST 1 : Setup + Activation 2FA avec QR Code & secret + 8 codes de secours
  console.log('\n--- TEST 1 : Activation 2FA + QR Code + 8 codes de secours ---');
  let totpSecret = '';
  let backupCodes: string[] = [];
  {
    const rSetup = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
        body: { action: 'setup' },
      },
      rSetup
    );
    const oSetup = rSetup.getResult();
    assert(
      oSetup.statusCode === 200 &&
        Boolean(oSetup.body?.secret) &&
        String(oSetup.body?.qrCodeDataUrl).startsWith('data:image/png;base64,'),
      'Setup génère QR Code + secret manuel'
    );
    totpSecret = oSetup.body.secret;

    const validCode = speakeasy.totp({ secret: totpSecret, encoding: 'base32' });
    const rEnable = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
        body: { action: 'enable', code: validCode },
      },
      rEnable
    );
    const oEnable = rEnable.getResult();
    assert(
      oEnable.statusCode === 200 &&
        oEnable.body?.enabled === true &&
        Array.isArray(oEnable.body?.backupCodes) &&
        oEnable.body.backupCodes.length === 8,
      'Test 1 : Code TOTP valide -> 2FA activée et 8 codes de secours générés'
    );
    backupCodes = oEnable.body.backupCodes;

    // Vérifier que GET /api/admin/2fa ne renvoie JAMAIS le secret ni les codes
    const rStatus = createMockRes();
    await twoFaHandler(
      {
        method: 'GET',
        headers: { authorization: `Bearer ${adminToken}` },
      },
      rStatus
    );
    const oStatus = rStatus.getResult();
    assert(
      oStatus.statusCode === 200 &&
        oStatus.body?.enabled === true &&
        oStatus.body?.backupCodesCount === 8 &&
        !JSON.stringify(oStatus.body).includes(totpSecret),
      'Sécurité : statut 2FA ne renvoie jamais le secret après activation'
    );
  }

  // TEST 2 : Déconnexion -> reconnexion Email + MDP bons -> demande code 6 chiffres (tempToken ne donne pas accès au dashboard)
  console.log('\n--- TEST 2 : Reconnexion avec 2FA active -> demande code 6 chiffres ---');
  let tempToken = '';
  {
    const rLogin2 = createMockRes();
    await loginHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      rLogin2
    );
    const o2 = rLogin2.getResult();
    assert(
      o2.statusCode === 200 &&
        o2.body?.requires2FA === true &&
        Boolean(o2.body?.tempToken) &&
        !o2.body?.token &&
        !JSON.stringify(o2.body).includes(totpSecret),
      'Test 2 : Login Étape 1 retourne requires2FA=true et tempToken (sans token dashboard ni secret)'
    );
    tempToken = o2.body.tempToken;

    // Vérifier que tempToken est REFUSÉ sur /api/admin/boutiques
    const rBoutiques = createMockRes();
    await boutiquesHandler(
      {
        method: 'GET',
        headers: { authorization: `Bearer ${tempToken}` },
      },
      rBoutiques
    );
    assert(rBoutiques.getResult().statusCode === 401, 'Sécurité : tempToken refusé sur les routes dashboard');
  }

  // TEST 3 : Bon code Google Authenticator -> entrée réussie
  console.log('\n--- TEST 3 : Bon code Google Authenticator -> entrée réussie ---');
  {
    const code = speakeasy.totp({ secret: totpSecret, encoding: 'base32' });
    const rVerify = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        body: { action: 'verify-login', tempToken, code },
      },
      rVerify
    );
    const oVerify = rVerify.getResult();
    assert(
      oVerify.statusCode === 200 && oVerify.body?.success === true && Boolean(oVerify.body?.token),
      'Test 3 : Bon code 6 chiffres -> token dashboard complet délivré'
    );
  }

  // TEST 4 : Faux code 3 fois -> bloqué 5 minutes
  console.log('\n--- TEST 4 : Faux code 3 fois -> blocage 5 min ---');
  {
    const rL = createMockRes();
    await loginHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.77' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      rL
    );
    const t2 = rL.getResult().body.tempToken;

    for (let i = 1; i <= 2; i++) {
      const rBad = createMockRes();
      await twoFaHandler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.77' },
          body: { action: 'verify-login', tempToken: t2, code: '000000' },
        },
        rBad
      );
      assert(rBad.getResult().statusCode === 401, `Faux code 2FA #${i} refusé (reste ${3 - i})`);
    }

    const rBad3 = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.77' },
        body: { action: 'verify-login', tempToken: t2, code: '000000' },
      },
      rBad3
    );
    assert(
      rBad3.getResult().statusCode === 429 && rBad3.getResult().body?.locked === true,
      'Test 4a : 3ème faux code 2FA -> bloqué 5 minutes (HTTP 429)'
    );

    const goodCodeDuringLock = speakeasy.totp({ secret: totpSecret, encoding: 'base32' });
    const rGoodLocked = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.77' },
        body: { action: 'verify-login', tempToken: t2, code: goodCodeDuringLock },
      },
      rGoodLocked
    );
    assert(
      rGoodLocked.getResult().statusCode === 429 && !rGoodLocked.getResult().body?.token,
      'Test 4b : Pendant le blocage 5 min, même le bon code 2FA est refusé'
    );
  }

  // TEST 5 : Code de secours -> entrée OK, et supprimé (ne marche plus une 2ème fois)
  console.log('\n--- TEST 5 : Code de secours usage unique ---');
  {
    clearMemoryAdmin2faState(); // Effacer uniquement le rate limit sans toucher 2FA? Wait: re-seed 2FA cleanly via setup+enable
    // Re-seed 2FA state for clean IP test
    const rLoginInit = createMockRes();
    await loginHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      rLoginInit
    );
    const tokInit = rLoginInit.getResult().body.token;
    const rSetup2 = createMockRes();
    await twoFaHandler(
      { method: 'POST', headers: { authorization: `Bearer ${tokInit}` }, body: { action: 'setup' } },
      rSetup2
    );
    const sec2 = rSetup2.getResult().body.secret;
    const rEn2 = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${tokInit}` },
        body: { action: 'enable', code: speakeasy.totp({ secret: sec2, encoding: 'base32' }) },
      },
      rEn2
    );
    const freshBackupCodes: string[] = rEn2.getResult().body.backupCodes;
    const firstBackup = freshBackupCodes[0];

    const rStep1 = createMockRes();
    await loginHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      rStep1
    );
    const tt = rStep1.getResult().body.tempToken;

    const rBackup1 = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        body: { action: 'verify-login', tempToken: tt, code: firstBackup, useBackupCode: true },
      },
      rBackup1
    );
    const oB1 = rBackup1.getResult();
    assert(
      oB1.statusCode === 200 &&
        oB1.body?.usedBackupCode === true &&
        oB1.body?.backupCodesRemaining === 7 &&
        Boolean(oB1.body?.token),
      'Test 5a : Code de secours valide -> entrée autorisée, reste 7 codes'
    );

    // Réutiliser le même code de secours -> refusé !
    const rStep1b = createMockRes();
    await loginHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        body: { email: 'admin@efa-test.com', password: 'CorrectSuperSecret!99' },
      },
      rStep1b
    );
    const tt2 = rStep1b.getResult().body.tempToken;
    const rBackup2 = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        body: { action: 'verify-login', tempToken: tt2, code: firstBackup, useBackupCode: true },
      },
      rBackup2
    );
    assert(
      rBackup2.getResult().statusCode === 401 && !rBackup2.getResult().body?.token,
      'Test 5b : Réutilisation du même code de secours refusée (usage unique)'
    );

    // Désactivation 2FA demande mot de passe + code 2FA actuel
    const rBadDisable = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${oB1.body.token}` },
        body: { action: 'disable', password: 'WrongPassword', code: speakeasy.totp({ secret: sec2, encoding: 'base32' }) },
      },
      rBadDisable
    );
    assert(rBadDisable.getResult().statusCode === 401, 'Désactivation 2FA refusée avec mauvais mot de passe');

    const rOkDisable = createMockRes();
    await twoFaHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${oB1.body.token}` },
        body: {
          action: 'disable',
          password: 'CorrectSuperSecret!99',
          code: speakeasy.totp({ secret: sec2, encoding: 'base32' }),
        },
      },
      rOkDisable
    );
    assert(rOkDisable.getResult().statusCode === 200 && rOkDisable.getResult().body?.enabled === false, 'Désactivation 2FA réussie avec mot de passe + code 2FA');
  }

  // TEST 6 : Login boutiques / patrons / employés NON affecté
  console.log('\n--- TEST 6 : Login boutiques / patrons / employés PAS de 2FA ---');
  {
    const patronCheck = await verifyUserPinForBoutique({
      pin: '1234',
      role: 'patron',
      userId: 'btq_1',
      activeBoutiqueId: 'btq_1',
      mainPatronId: 'btq_1',
      patronPinCode: '1234',
    });
    const empCheck = await verifyUserPinForBoutique({
      pin: '4567',
      role: 'vendeuse',
      userId: 'emp_1',
      activeBoutiqueId: 'btq_1',
      mainPatronId: 'btq_1',
      employeRecord: { id: 'emp_1', boutique_id: 'btq_1', patron_id: 'btq_1', pin_code: '4567', code_pin: '4567', status: 'active', is_active: true },
    });
    assert(patronCheck.matched && empCheck.matched, 'Test 6 : Patrons et employés entrent normalement sans 2FA');
  }

  console.log('\n🎉 TOUS LES TESTS 2FA SUPER ADMIN (1 À 7) ONT RÉUSSI !\n');
}

runTests().catch((err) => {
  console.error('❌ Échec tests 2FA:', err);
  process.exit(1);
});
