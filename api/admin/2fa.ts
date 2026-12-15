import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const MAX_ATTEMPTS = 3;
const LOCK_DURATION_MS = 5 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const BACKUP_CODE_COUNT = 8;
const BACKUP_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface AttemptRow {
  id?: string;
  email: string;
  ip_address: string | null;
  attempts: number;
  last_attempt_at: string;
  locked_until: string | null;
}

interface Admin2faRow {
  id?: string;
  email: string;
  two_factor_secret: string | null;
  two_factor_enabled: boolean;
  two_factor_backup_codes: string[];
}

const memoryAttemptRows: AttemptRow[] = [];
const memoryAdmin2faMap: Map<string, Admin2faRow> =
  ((globalThis as any).__efaMemory2faMap as Map<string, Admin2faRow>) ||
  ((globalThis as any).__efaMemory2faMap = new Map<string, Admin2faRow>());

export function clearMemoryAdmin2faState(): void {
  memoryAttemptRows.length = 0;
  memoryAdmin2faMap.clear();
}

function normalizeEmail(email?: string | null): string {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function normalizeIp(ip?: string | null): string {
  if (typeof ip !== 'string') return '';
  const cleaned = ip.trim();
  if (!cleaned || cleaned.toLowerCase() === 'null' || cleaned.toLowerCase() === 'undefined') return '';
  return cleaned;
}

function extractClientIp(req: any): string {
  try {
    const headers = req?.headers || {};
    const xff = headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first;
    }
    if (Array.isArray(xff) && xff.length > 0) {
      const first = String(xff[0] ?? '').split(',')[0]?.trim();
      if (first) return first;
    }
    const xRealIp = headers['x-real-ip'] || headers['x-vercel-forwarded-for'];
    if (typeof xRealIp === 'string' && xRealIp.trim()) {
      const first = xRealIp.split(',')[0]?.trim();
      if (first) return first;
    }
    const remote = req?.socket?.remoteAddress || req?.ip || '';
    const cleaned = typeof remote === 'string' ? remote.trim() : String(remote ?? '').trim();
    return cleaned || '';
  } catch {
    return '';
  }
}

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

function getEphemeral2faKey(): Buffer {
  const g = globalThis as { __efaEphemeral2faKey?: Buffer };
  if (!g.__efaEphemeral2faKey) {
    g.__efaEphemeral2faKey = crypto.randomBytes(32);
  }
  return g.__efaEphemeral2faKey;
}

function getEncryptionKey(): Buffer {
  const rawSecret = (process.env.TWO_FACTOR_ENCRYPTION_KEY || process.env.JWT_SECRET || '').trim();
  if (rawSecret) {
    return crypto.createHash('sha256').update(`efa_2fa_aes:${rawSecret}`).digest();
  }
  const adminEmail = normalizeEmail(process.env.SUPER_ADMIN_EMAIL || '');
  const adminPassword = (process.env.SUPER_ADMIN_PASSWORD || '').trim();
  if (adminPassword) {
    return crypto
      .createHmac('sha256', adminPassword)
      .update(`efa_2fa_aes:${adminEmail}`)
      .digest();
  }
  return crypto
    .createHmac('sha256', getEphemeral2faKey())
    .update(`efa_2fa_aes:${adminEmail}`)
    .digest();
}

function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(encryptedValue: string): string {
  const parts = String(encryptedValue || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Format de secret 2FA invalide');
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

function normalizeBackupCode(code: string): string {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function generateBackupCodes(): string[] {
  const codes: string[] = [];
  for (let i = 0; i < BACKUP_CODE_COUNT; i++) {
    const bytes = crypto.randomBytes(8);
    let chars = '';
    for (let j = 0; j < 8; j++) {
      chars += BACKUP_CHARSET[bytes[j] % BACKUP_CHARSET.length];
    }
    codes.push(`${chars.slice(0, 4)}-${chars.slice(4, 8)}`);
  }
  return codes;
}

function hashBackupCode(plainCode: string): string {
  const normalized = normalizeBackupCode(plainCode);
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(normalized, salt, 32).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyBackupCodeHash(plainCode: string, storedHash: string): boolean {
  const normalized = normalizeBackupCode(plainCode);
  if (!normalized) return false;
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(normalized, salt, 32);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function verifyTotp(secretBase32: string, token: string): boolean {
  const cleanCode = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) return false;
  return speakeasy.totp.verify({
    secret: secretBase32,
    encoding: 'base32',
    token: cleanCode,
    window: 1,
    step: 30,
    digits: 6,
  });
}

function getSupabaseServiceClient(): SupabaseClient | null {
  try {
    const url = (
      process.env.VITE_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://ebqhujxkliutkkhgsekd.supabase.co'
    ).trim();
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!url || !serviceKey || serviceKey.startsWith('dummy_') || serviceKey.startsWith('invalid_')) return null;
    return createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch {
    return null;
  }
}

function getSupabaseRateLimitClient(): SupabaseClient | null {
  try {
    const url = (
      process.env.VITE_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://ebqhujxkliutkkhgsekd.supabase.co'
    ).trim();
    const key = (
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      ''
    ).trim();
    if (!url || !key || key.startsWith('dummy_') || key.startsWith('invalid_')) return null;
    return createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch {
    return null;
  }
}

async function getAdmin2faRecord(email: string): Promise<Admin2faRow | null> {
  const clean = normalizeEmail(email);
  const sb = getSupabaseServiceClient();
  if (sb) {
    try {
      const { data, error } = await sb
        .from('super_admin')
        .select('id, email, two_factor_secret, two_factor_enabled, two_factor_backup_codes')
        .eq('email', clean)
        .maybeSingle();
      if (!error) {
        if (!data) return null;
        return {
          id: data.id,
          email: data.email,
          two_factor_secret: data.two_factor_secret ?? null,
          two_factor_enabled: Boolean(data.two_factor_enabled),
          two_factor_backup_codes: Array.isArray(data.two_factor_backup_codes) ? data.two_factor_backup_codes : [],
        };
      }
      console.warn('[API Admin 2FA] Lecture Supabase échouée (repli mémoire):', error.message);
    } catch (e: any) {
      console.warn('[API Admin 2FA] Exception lecture Supabase (repli mémoire):', e?.message || e);
    }
  }
  const mem = memoryAdmin2faMap.get(clean);
  return mem ? { ...mem, two_factor_backup_codes: [...mem.two_factor_backup_codes] } : null;
}

async function upsertAdmin2faRecord(record: Admin2faRow): Promise<void> {
  const clean = normalizeEmail(record.email);
  const normalizedRec: Admin2faRow = {
    email: clean,
    two_factor_secret: record.two_factor_secret,
    two_factor_enabled: Boolean(record.two_factor_enabled),
    two_factor_backup_codes: [...(record.two_factor_backup_codes || [])],
  };

  const sb = getSupabaseServiceClient();
  if (sb) {
    try {
      const { error } = await sb
        .from('super_admin')
        .upsert(
          {
            ...normalizedRec,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'email' }
        );
      if (!error) return;
      console.warn('[API Admin 2FA] Écriture Supabase échouée (repli mémoire):', error.message);
    } catch (e: any) {
      console.warn('[API Admin 2FA] Exception écriture Supabase (repli mémoire):', e?.message || e);
    }
  }
  memoryAdmin2faMap.set(clean, normalizedRec);
}

// ==============================================================================
// RATE LIMIT POUR L'ÉTAPE 2FA (3 TENTATIVES -> BLOCAGE 5 MINUTES)
// ==============================================================================
function deduplicateAttemptRows(rows: AttemptRow[]): AttemptRow[] {
  const seen = new Set<string>();
  const out: AttemptRow[] = [];
  for (const r of rows) {
    const k = r.id || `${r.email}|${r.ip_address ?? ''}|${r.last_attempt_at}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(r);
    }
  }
  return out;
}

async function findAttempts(email: string, ip: string): Promise<{ rows: AttemptRow[]; useMemory: boolean }> {
  const sb = getSupabaseRateLimitClient();
  if (sb) {
    try {
      const cols = 'id, email, ip_address, attempts, last_attempt_at, locked_until';
      const queries: PromiseLike<{ data: any[] | null; error: any }>[] = [];
      if (email) queries.push(sb.from('super_admin_login_attempts').select(cols).eq('email', email));
      if (ip && ip !== 'unknown') queries.push(sb.from('super_admin_login_attempts').select(cols).eq('ip_address', ip));
      if (queries.length === 0) return { rows: [], useMemory: false };
      const results = await Promise.all(queries);
      const collected: AttemptRow[] = [];
      for (const r of results) {
        if (r.error) throw new Error(r.error.message);
        if (Array.isArray(r.data)) collected.push(...(r.data as AttemptRow[]));
      }
      return { rows: deduplicateAttemptRows(collected), useMemory: false };
    } catch (err: any) {
      console.warn('[API Admin 2FA] Rate-limit Supabase fallback mémoire:', err?.message || err);
    }
  }
  return {
    rows: memoryAttemptRows
      .filter((r) => (email && r.email === email) || (ip && r.ip_address === ip))
      .map((r) => ({ ...r })),
    useMemory: true,
  };
}

async function check2faLock(email: string, ip: string) {
  const nowMs = Date.now();
  const { rows, useMemory } = await findAttempts(email, ip);
  const sb = useMemory ? null : getSupabaseRateLimitClient();

  let maxLockedMs = 0;
  for (const row of rows) {
    if (row.locked_until) {
      const ms = new Date(row.locked_until).getTime();
      if (!isNaN(ms)) {
        if (ms > nowMs) {
          if (ms > maxLockedMs) maxLockedMs = ms;
        } else if (row.id && sb) {
          await sb.from('super_admin_login_attempts').update({ attempts: 0, locked_until: null }).eq('id', row.id);
        } else if (row.id) {
          const t = memoryAttemptRows.find((r) => r.id === row.id);
          if (t) {
            t.attempts = 0;
            t.locked_until = null;
          }
        }
      }
    }
  }

  if (maxLockedMs > nowMs) {
    const remainingMs = maxLockedMs - nowMs;
    const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
    return {
      locked: true,
      remainingSeconds,
      remainingMinutes,
      lockedUntil: new Date(maxLockedMs).toISOString(),
      message: `Trop de tentatives, réessayez dans 5 minutes. Il reste ${remainingMinutes} min.`,
    };
  }
  return { locked: false, remainingSeconds: 0, remainingMinutes: 0, lockedUntil: null as string | null, message: '' };
}

async function record2faFailure(email: string, ip: string) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const storedIp = ip || null;
  const { rows, useMemory } = await findAttempts(email, ip);
  const sb = useMemory ? null : getSupabaseRateLimitClient();

  let maxRecent = 0;
  let exactRow: AttemptRow | undefined;
  for (const row of rows) {
    if (row.email === email && normalizeIp(row.ip_address) === ip) exactRow = row;
    const lockMs = row.locked_until ? new Date(row.locked_until).getTime() : 0;
    const lastMs = row.last_attempt_at ? new Date(row.last_attempt_at).getTime() : 0;
    if (!(lockMs > 0 && lockMs <= nowMs) && !isNaN(lastMs) && nowMs - lastMs <= ATTEMPT_WINDOW_MS) {
      const c = Number(row.attempts) || 0;
      if (c > maxRecent) maxRecent = c;
    }
  }

  const nextAttempts = maxRecent + 1;
  if (nextAttempts >= MAX_ATTEMPTS) {
    const lockedUntilIso = new Date(nowMs + LOCK_DURATION_MS).toISOString();
    if (sb) {
      if (email) await sb.from('super_admin_login_attempts').update({ attempts: 0, locked_until: null }).eq('email', email);
      if (ip && ip !== 'unknown') await sb.from('super_admin_login_attempts').update({ attempts: 0, locked_until: null }).eq('ip_address', ip);
      if (exactRow?.id) {
        await sb.from('super_admin_login_attempts').update({ attempts: 0, last_attempt_at: nowIso, locked_until: lockedUntilIso }).eq('id', exactRow.id);
      } else {
        await sb.from('super_admin_login_attempts').insert([{ email, ip_address: storedIp, attempts: 0, last_attempt_at: nowIso, locked_until: lockedUntilIso }]);
      }
    } else {
      for (const r of memoryAttemptRows) {
        if ((email && r.email === email) || (ip && r.ip_address === ip)) {
          r.attempts = 0;
          r.locked_until = null;
        }
      }
      if (exactRow?.id) {
        const t = memoryAttemptRows.find((r) => r.id === exactRow!.id);
        if (t) {
          t.attempts = 0;
          t.last_attempt_at = nowIso;
          t.locked_until = lockedUntilIso;
        }
      } else {
        memoryAttemptRows.push({
          id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          email,
          ip_address: storedIp,
          attempts: 0,
          last_attempt_at: nowIso,
          locked_until: lockedUntilIso,
        });
      }
    }
    return {
      locked: true,
      attemptsLeft: 0,
      remainingSeconds: Math.ceil(LOCK_DURATION_MS / 1000),
      remainingMinutes: Math.ceil(LOCK_DURATION_MS / 60000),
      lockedUntil: lockedUntilIso,
      message: 'Trop de tentatives, réessayez dans 5 minutes. Il reste 5 min.',
    };
  }

  if (sb) {
    if (exactRow?.id) {
      await sb.from('super_admin_login_attempts').update({ attempts: nextAttempts, last_attempt_at: nowIso, locked_until: null }).eq('id', exactRow.id);
    } else {
      await sb.from('super_admin_login_attempts').insert([{ email, ip_address: storedIp, attempts: nextAttempts, last_attempt_at: nowIso, locked_until: null }]);
    }
  } else {
    if (exactRow?.id) {
      const t = memoryAttemptRows.find((r) => r.id === exactRow!.id);
      if (t) {
        t.attempts = nextAttempts;
        t.last_attempt_at = nowIso;
        t.locked_until = null;
      }
    } else {
      memoryAttemptRows.push({
        id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        email,
        ip_address: storedIp,
        attempts: nextAttempts,
        last_attempt_at: nowIso,
        locked_until: null,
      });
    }
  }

  const left = Math.max(1, MAX_ATTEMPTS - nextAttempts);
  return {
    locked: false,
    attemptsLeft: left,
    remainingSeconds: 0,
    remainingMinutes: 0,
    lockedUntil: null as string | null,
    message: `Code invalide. Il vous reste ${left} ${left === 1 ? 'tentative' : 'tentatives'} avant blocage 5 min.`,
  };
}

async function reset2faAttempts(email: string, ip: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const { useMemory } = await findAttempts(email, ip);
  const sb = useMemory ? null : getSupabaseRateLimitClient();
  if (sb) {
    if (email) await sb.from('super_admin_login_attempts').update({ attempts: 0, locked_until: null, last_attempt_at: nowIso }).eq('email', email);
    if (ip && ip !== 'unknown') await sb.from('super_admin_login_attempts').update({ attempts: 0, locked_until: null, last_attempt_at: nowIso }).eq('ip_address', ip);
  } else {
    for (const r of memoryAttemptRows) {
      if ((email && r.email === email) || (ip && r.ip_address === ip)) {
        r.attempts = 0;
        r.locked_until = null;
        r.last_attempt_at = nowIso;
      }
    }
  }
}

function extractBearerToken(req: any): string {
  const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
  const xAdminToken = typeof req.headers?.['x-admin-token'] === 'string' ? req.headers['x-admin-token'] : '';
  return (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : xAdminToken).trim();
}

function verifyJwtRole(token: string, expectedRole: 'super_admin' | 'super_admin_2fa_pending'): { email: string } | null {
  const secret = resolveAdminJwtSecret();
  if (!token || !secret) return null;
  try {
    const decoded: any = jwt.verify(token, secret);
    if (decoded && decoded.role === expectedRole && typeof decoded.email === 'string') {
      return { email: normalizeEmail(decoded.email) };
    }
    return null;
  } catch {
    return null;
  }
}

function parseBody(req: any): any {
  if (!req?.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body;
}

export default async function handler(req: any, res: any) {
  try {
    const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');

    if (req.method === 'OPTIONS') return res.status(200).end();

    const expectedEmail = normalizeEmail(process.env.SUPER_ADMIN_EMAIL || '');
    if (!expectedEmail) {
      return res.status(500).json({ success: false, error: 'Configuration serveur incomplète' });
    }

    // GET /api/admin/2fa -> statut 2FA (jamais le secret ni les codes de secours)
    if (req.method === 'GET') {
      const auth = verifyJwtRole(extractBearerToken(req), 'super_admin');
      if (!auth) {
        return res.status(401).json({ success: false, error: 'Authentification Super Admin requise' });
      }
      const rec = await getAdmin2faRecord(auth.email || expectedEmail);
      return res.status(200).json({
        success: true,
        enabled: Boolean(rec?.two_factor_enabled && rec?.two_factor_secret),
        backupCodesCount: Array.isArray(rec?.two_factor_backup_codes) ? rec!.two_factor_backup_codes.length : 0,
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const body = parseBody(req);
    const action = typeof body.action === 'string' ? body.action.trim() : '';

    // =========================================================================
    // ACTION 1 : VERIFY-LOGIN (ÉTAPE 2 CONNEXION SUPER ADMIN)
    // =========================================================================
    if (action === 'verify-login') {
      const tempToken = typeof body.tempToken === 'string' ? body.tempToken.trim() : extractBearerToken(req);
      const pending = verifyJwtRole(tempToken, 'super_admin_2fa_pending');
      if (!pending) {
        return res.status(401).json({
          success: false,
          error: 'Session de vérification 2FA expirée. Veuillez vous reconnecter.',
        });
      }

      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const useBackupCode = Boolean(body.useBackupCode);
      const clientIp = normalizeIp(extractClientIp(req));
      const cleanEmail = pending.email || expectedEmail;

      if (!code) {
        return res.status(400).json({ success: false, error: 'Code de vérification requis' });
      }

      try {
        const lockCheck = await check2faLock(cleanEmail, clientIp);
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
      } catch (lockErr: any) {
        console.error('[API Admin 2FA] Erreur check lock:', lockErr?.message || lockErr);
      }

      const rec = await getAdmin2faRecord(cleanEmail);
      if (!rec || !rec.two_factor_enabled || !rec.two_factor_secret) {
        return res.status(400).json({ success: false, error: '2FA non activée sur ce compte' });
      }

      let valid = false;
      let usedBackupCode = false;
      let backupCodesRemaining = rec.two_factor_backup_codes.length;

      if (useBackupCode) {
        const idx = rec.two_factor_backup_codes.findIndex((h) => verifyBackupCodeHash(code, h));
        if (idx !== -1) {
          const updatedCodes = [...rec.two_factor_backup_codes];
          updatedCodes.splice(idx, 1);
          await upsertAdmin2faRecord({
            email: cleanEmail,
            two_factor_secret: rec.two_factor_secret,
            two_factor_enabled: true,
            two_factor_backup_codes: updatedCodes,
          });
          valid = true;
          usedBackupCode = true;
          backupCodesRemaining = updatedCodes.length;
        }
      } else {
        const secretBase32 = decryptSecret(rec.two_factor_secret);
        valid = verifyTotp(secretBase32, code);
      }

      if (valid) {
        const secret = resolveAdminJwtSecret();
        if (!secret) {
          return res.status(500).json({ success: false, error: 'Configuration JWT serveur incomplète' });
        }
        try {
          await reset2faAttempts(cleanEmail, clientIp);
        } catch {}
        const token = jwt.sign({ email: cleanEmail, role: 'super_admin' }, secret, { expiresIn: '8h' });
        return res.status(200).json({
          success: true,
          token,
          usedBackupCode,
          backupCodesRemaining,
        });
      }

      try {
        const failRes = await record2faFailure(cleanEmail, clientIp);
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
      } catch {
        return res.status(401).json({ success: false, locked: false, error: 'Code de vérification invalide.' });
      }
    }

    // =========================================================================
    // ACTIONS AUTHENTIFIÉES (SETUP / ENABLE / DISABLE)
    // =========================================================================
    const auth = verifyJwtRole(extractBearerToken(req), 'super_admin');
    if (!auth) {
      return res.status(401).json({ success: false, error: 'Authentification Super Admin requise' });
    }
    const adminEmail = auth.email || expectedEmail;

    if (action === 'setup') {
      const existing = await getAdmin2faRecord(adminEmail);
      if (existing?.two_factor_enabled) {
        return res.status(400).json({ success: false, error: 'La double authentification est déjà activée.' });
      }

      const secretObj = speakeasy.generateSecret({
        name: `EFA ACONTA (${adminEmail})`,
        issuer: 'EFA ACONTA',
        length: 20,
      });
      const otpauthUrl =
        secretObj.otpauth_url ||
        speakeasy.otpauthURL({
          secret: secretObj.base32,
          label: encodeURIComponent(`EFA ACONTA (${adminEmail})`),
          issuer: 'EFA ACONTA',
          encoding: 'base32',
        });

      const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, { width: 220, margin: 2 });
      const encrypted = encryptSecret(secretObj.base32);

      await upsertAdmin2faRecord({
        email: adminEmail,
        two_factor_secret: encrypted,
        two_factor_enabled: false,
        two_factor_backup_codes: [],
      });

      return res.status(200).json({
        success: true,
        secret: secretObj.base32,
        qrCodeDataUrl,
      });
    }

    if (action === 'enable') {
      const code = typeof body.code === 'string' ? body.code.replace(/\s+/g, '') : '';
      if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ success: false, error: 'Entrez un code à 6 chiffres valide.' });
      }

      const existing = await getAdmin2faRecord(adminEmail);
      if (!existing || !existing.two_factor_secret) {
        return res.status(400).json({ success: false, error: 'Veuillez d’abord lancer la configuration 2FA.' });
      }
      if (existing.two_factor_enabled) {
        return res.status(400).json({ success: false, error: 'La double authentification est déjà activée.' });
      }

      const secretBase32 = decryptSecret(existing.two_factor_secret);
      if (!verifyTotp(secretBase32, code)) {
        return res.status(400).json({
          success: false,
          error: 'Code à 6 chiffres incorrect. Vérifiez Google Authenticator.',
        });
      }

      const plainBackupCodes = generateBackupCodes();
      const hashedBackupCodes = plainBackupCodes.map((c) => hashBackupCode(c));

      await upsertAdmin2faRecord({
        email: adminEmail,
        two_factor_secret: existing.two_factor_secret,
        two_factor_enabled: true,
        two_factor_backup_codes: hashedBackupCodes,
      });

      return res.status(200).json({
        success: true,
        enabled: true,
        backupCodes: plainBackupCodes,
      });
    }

    if (action === 'disable') {
      const password = typeof body.password === 'string' ? body.password : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const expectedPassword = process.env.SUPER_ADMIN_PASSWORD || '';

      if (!password || !code) {
        return res.status(400).json({
          success: false,
          error: 'Mot de passe et code 2FA actuel requis pour désactiver.',
        });
      }

      if (!safeCompare(password, expectedPassword)) {
        return res.status(401).json({ success: false, error: 'Mot de passe Super Admin incorrect.' });
      }

      const existing = await getAdmin2faRecord(adminEmail);
      if (!existing || !existing.two_factor_enabled || !existing.two_factor_secret) {
        return res.status(400).json({ success: false, error: 'La double authentification n’est pas activée.' });
      }

      const secretBase32 = decryptSecret(existing.two_factor_secret);
      const isTotpOk = verifyTotp(secretBase32, code);
      const isBackupOk =
        !isTotpOk && existing.two_factor_backup_codes.some((h) => verifyBackupCodeHash(code, h));

      if (!isTotpOk && !isBackupOk) {
        return res.status(401).json({ success: false, error: 'Code 2FA actuel invalide.' });
      }

      await upsertAdmin2faRecord({
        email: adminEmail,
        two_factor_secret: null,
        two_factor_enabled: false,
        two_factor_backup_codes: [],
      });

      return res.status(200).json({
        success: true,
        enabled: false,
      });
    }

    return res.status(400).json({ success: false, error: 'Action 2FA inconnue' });
  } catch (err: any) {
    console.error('[API Admin 2FA] Erreur:', err?.message || err);
    return res.status(500).json({ success: false, error: 'Erreur serveur 2FA.' });
  }
}
