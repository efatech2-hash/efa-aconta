import crypto from 'crypto';
import jwt from 'jsonwebtoken';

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

export default function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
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

  const isEmailValid = safeCompare(email.trim().toLowerCase(), expectedEmail);
  const isPasswordValid = safeCompare(password, expectedPassword);

  if (isEmailValid && isPasswordValid) {
    const secret = resolveAdminJwtSecret();
    if (!secret) {
      return res.status(500).json({ error: 'Configuration JWT serveur incomplète' });
    }
    const token = jwt.sign({ email: expectedEmail, role: 'super_admin' }, secret, { expiresIn: '8h' });
    return res.status(200).json({ token, success: true });
  }

  return res.status(401).json({ error: 'Invalid credentials' });
}

