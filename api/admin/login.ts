import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import {
  extractClientIp,
  checkSuperAdminLockStatus,
  recordSuperAdminFailedAttempt,
  resetSuperAdminAttempts,
} from '../../src/lib/superAdminRateLimit';

function safeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolveAdminJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  if (configured) return configured;
  const adminEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim();
  const adminPassword = (process.env.SUPER_ADMIN_PASSWORD || '').trim();
  if (!adminEmail || !adminPassword) return '';
  return crypto.createHmac('sha256', adminPassword).update(`efa_admin_jwt:${adminEmail}`).digest('hex');
}

export default async function handler(req: any, res: any) {
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const expectedEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
  const expectedPassword = process.env.SUPER_ADMIN_PASSWORD || '';
  if (!expectedEmail || !expectedPassword) {
    return res.status(500).json({ error: 'Configuration serveur incomplète' });
  }

  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return res.status(400).json({ error: 'Email et mot de passe requis' });
  }

  const cleanEmail = email.trim().toLowerCase();
  const clientIp = extractClientIp(req);

  // 1. Vérifier d'abord si l'email OU l'IP est bloqué (locked_until > now)
  const lockCheck = await checkSuperAdminLockStatus(cleanEmail, clientIp);
  if (lockCheck.locked) {
    res.setHeader('Retry-After', String(lockCheck.remainingSeconds));
    return res.status(429).json({
      success: false,
      locked: true,
      lockedUntil: lockCheck.lockedUntil,
      remainingSeconds: lockCheck.remainingSeconds,
      remainingMinutes: lockCheck.remainingMinutes,
      error: lockCheck.message,
    });
  }

  // 2. Vérifier les identifiants Super Admin
  const isEmailValid = safeCompare(cleanEmail, expectedEmail);
  const isPasswordValid = safeCompare(password, expectedPassword);

  if (isEmailValid && isPasswordValid) {
    const secret = resolveAdminJwtSecret();
    if (!secret) {
      return res.status(500).json({ error: 'Configuration JWT serveur incomplète' });
    }
    await resetSuperAdminAttempts(cleanEmail, clientIp);
    const token = jwt.sign({ email: expectedEmail, role: 'super_admin' }, secret, { expiresIn: '8h' });
    return res.status(200).json({ token, success: true });
  }

  // 3. Mot de passe / email faux : attempts + 1, blocage 5 min si >= 3
  const failRes = await recordSuperAdminFailedAttempt(cleanEmail, clientIp);
  if (failRes.locked) {
    res.setHeader('Retry-After', String(failRes.remainingSeconds));
    return res.status(429).json({
      success: false,
      locked: true,
      lockedUntil: failRes.lockedUntil,
      remainingSeconds: failRes.remainingSeconds,
      remainingMinutes: failRes.remainingMinutes,
      attemptsLeft: 0,
      error: failRes.message,
    });
  }

  return res.status(401).json({
    success: false,
    locked: false,
    attemptsLeft: failRes.attemptsLeft,
    error: failRes.message,
  });
}


