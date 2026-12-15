import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const MAX_ATTEMPTS = 3;
const LOCK_DURATION_MS = 5 * 60 * 1000; // 5 minutes
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

interface AttemptRow {
  id?: string;
  email: string;
  ip_address: string | null;
  attempts: number;
  last_attempt_at: string;
  locked_until: string | null;
  created_at?: string;
}

const memoryFallbackRows: AttemptRow[] = [];

export function clearMemoryAdminLoginAttempts(): void {
  memoryFallbackRows.length = 0;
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

function normalizeEmail(email?: string | null): string {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function normalizeIp(ip?: string | null): string {
  if (typeof ip !== 'string') return '';
  const cleaned = ip.trim();
  if (!cleaned || cleaned.toLowerCase() === 'null' || cleaned.toLowerCase() === 'undefined') {
    return '';
  }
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

function formatLockMessage(remainingMinutes: number): string {
  const mins = Math.max(1, remainingMinutes);
  return `Trop de tentatives, réessayez dans 5 minutes. Il reste ${mins} min.`;
}

function formatAttemptsLeftMessage(attemptsLeft: number): string {
  const left = Math.max(1, attemptsLeft);
  const label = left === 1 ? 'tentative' : 'tentatives';
  return `Mot de passe incorrect. Il vous reste ${left} ${label} avant blocage 5 min.`;
}

function getSupabaseServerClient(): SupabaseClient | null {
  try {
    const supabaseUrl = (
      process.env.VITE_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://ebqhujxkliutkkhgsekd.supabase.co'
    ).trim();
    const supabaseKey = (
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      ''
    ).trim();
    if (!supabaseUrl || !supabaseKey || supabaseKey.startsWith('dummy_')) {
      return null;
    }
    return createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  } catch (err: any) {
    console.error('[API Admin Login] Erreur init client Supabase:', err?.message || err);
    return null;
  }
}

function deduplicateRows(rows: AttemptRow[]): AttemptRow[] {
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

interface StoreOps {
  findMatching(email: string, ip: string): Promise<AttemptRow[]>;
  insertRow(row: AttemptRow): Promise<void>;
  updateById(id: string, patch: Partial<AttemptRow>): Promise<void>;
  updateMatching(email: string, ip: string, patch: Partial<AttemptRow>): Promise<void>;
}

function createMemoryStore(): StoreOps {
  return {
    async findMatching(email: string, ip: string) {
      return memoryFallbackRows
        .filter((r) => (email && r.email === email) || (ip && r.ip_address === ip))
        .map((r) => ({ ...r }));
    },
    async insertRow(row: AttemptRow) {
      memoryFallbackRows.push({
        ...row,
        id: row.id || `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        created_at: row.created_at || new Date().toISOString(),
      });
    },
    async updateById(id: string, patch: Partial<AttemptRow>) {
      const target = memoryFallbackRows.find((r) => r.id === id);
      if (target) Object.assign(target, patch);
    },
    async updateMatching(email: string, ip: string, patch: Partial<AttemptRow>) {
      for (const r of memoryFallbackRows) {
        if ((email && r.email === email) || (ip && r.ip_address === ip)) {
          Object.assign(r, patch);
        }
      }
    },
  };
}

function createSupabaseStore(client: SupabaseClient): StoreOps {
  const cols = 'id, email, ip_address, attempts, last_attempt_at, locked_until, created_at';
  return {
    async findMatching(email: string, ip: string) {
      const queries: PromiseLike<{ data: any[] | null; error: any }>[] = [];
      if (email) {
        queries.push(client.from('super_admin_login_attempts').select(cols).eq('email', email));
      }
      if (ip && ip !== 'unknown') {
        queries.push(client.from('super_admin_login_attempts').select(cols).eq('ip_address', ip));
      }
      if (queries.length === 0) return [];
      const results = await Promise.all(queries);
      const collected: AttemptRow[] = [];
      for (const res of results) {
        if (res.error) throw new Error(res.error.message || 'Supabase select error');
        if (Array.isArray(res.data)) collected.push(...(res.data as AttemptRow[]));
      }
      return deduplicateRows(collected);
    },
    async insertRow(row: AttemptRow) {
      const { error } = await client.from('super_admin_login_attempts').insert([
        {
          email: normalizeEmail(row.email),
          ip_address: normalizeIp(row.ip_address) || null,
          attempts: row.attempts,
          last_attempt_at: row.last_attempt_at,
          locked_until: row.locked_until,
        },
      ]);
      if (error) throw new Error(error.message || 'Supabase insert error');
    },
    async updateById(id: string, patch: Partial<AttemptRow>) {
      const { error } = await client.from('super_admin_login_attempts').update(patch).eq('id', id);
      if (error) throw new Error(error.message || 'Supabase update error');
    },
    async updateMatching(email: string, ip: string, patch: Partial<AttemptRow>) {
      const updates: PromiseLike<{ error: any }>[] = [];
      if (email) {
        updates.push(client.from('super_admin_login_attempts').update(patch).eq('email', email));
      }
      if (ip && ip !== 'unknown') {
        updates.push(client.from('super_admin_login_attempts').update(patch).eq('ip_address', ip));
      }
      if (updates.length === 0) return;
      const results = await Promise.all(updates);
      for (const res of results) {
        if (res.error) throw new Error(res.error.message || 'Supabase updateMatching error');
      }
    },
  };
}

async function runWithStore<T>(fn: (store: StoreOps) => Promise<T>): Promise<T> {
  const sb = getSupabaseServerClient();
  if (!sb) return fn(createMemoryStore());
  try {
    return await fn(createSupabaseStore(sb));
  } catch (err: any) {
    console.error('[API Admin Login] Erreur requête super_admin_login_attempts (fallback mémoire):', err?.message || err);
    return fn(createMemoryStore());
  }
}

async function checkLockStatus(email: string, ip: string) {
  const nowMs = Date.now();
  return runWithStore(async (store) => {
    const rows = await store.findMatching(email, ip);
    let maxLockedUntilMs = 0;
    const expiredIds: string[] = [];

    for (const row of rows) {
      if (row.locked_until) {
        const lockMs = new Date(row.locked_until).getTime();
        if (!isNaN(lockMs)) {
          if (lockMs > nowMs) {
            if (lockMs > maxLockedUntilMs) maxLockedUntilMs = lockMs;
          } else if (row.id) {
            expiredIds.push(row.id);
          }
        }
      }
    }

    if (expiredIds.length > 0) {
      await Promise.all(
        expiredIds.map((id) => store.updateById(id, { attempts: 0, locked_until: null }).catch(() => undefined))
      );
    }

    if (maxLockedUntilMs > nowMs) {
      const remainingMs = maxLockedUntilMs - nowMs;
      const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
      const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
      return {
        locked: true,
        remainingSeconds,
        remainingMinutes,
        lockedUntil: new Date(maxLockedUntilMs).toISOString(),
        message: formatLockMessage(remainingMinutes),
      };
    }

    return {
      locked: false,
      remainingSeconds: 0,
      remainingMinutes: 0,
      lockedUntil: null as string | null,
      message: '',
    };
  });
}

async function recordFailedAttempt(email: string, ip: string) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const storedIp = ip || null;

  return runWithStore(async (store) => {
    const rows = await store.findMatching(email, ip);
    let maxRecentAttempts = 0;
    let exactRow: AttemptRow | undefined;

    for (const row of rows) {
      if (row.email === email && normalizeIp(row.ip_address) === ip) {
        exactRow = row;
      }
      const lockMs = row.locked_until ? new Date(row.locked_until).getTime() : 0;
      const lastMs = row.last_attempt_at ? new Date(row.last_attempt_at).getTime() : 0;
      const isLockExpired = lockMs > 0 && lockMs <= nowMs;
      const isWithinWindow = !isNaN(lastMs) && nowMs - lastMs <= ATTEMPT_WINDOW_MS;

      if (!isLockExpired && isWithinWindow) {
        const count = Number(row.attempts) || 0;
        if (count > maxRecentAttempts) maxRecentAttempts = count;
      }
    }

    const nextAttempts = maxRecentAttempts + 1;

    if (nextAttempts >= MAX_ATTEMPTS) {
      const lockedUntilIso = new Date(nowMs + LOCK_DURATION_MS).toISOString();
      if (rows.length > 0) {
        await store.updateMatching(email, ip, { attempts: 0, locked_until: null });
      }
      if (exactRow?.id) {
        await store.updateById(exactRow.id, {
          attempts: 0,
          last_attempt_at: nowIso,
          locked_until: lockedUntilIso,
        });
      } else {
        await store.insertRow({
          email,
          ip_address: storedIp,
          attempts: 0,
          last_attempt_at: nowIso,
          locked_until: lockedUntilIso,
        });
      }
      const remainingMinutes = Math.ceil(LOCK_DURATION_MS / 60000);
      return {
        locked: true,
        attemptsLeft: 0,
        remainingSeconds: Math.ceil(LOCK_DURATION_MS / 1000),
        remainingMinutes,
        lockedUntil: lockedUntilIso,
        message: formatLockMessage(remainingMinutes),
      };
    }

    if (exactRow?.id) {
      await store.updateById(exactRow.id, {
        attempts: nextAttempts,
        last_attempt_at: nowIso,
        locked_until: null,
      });
    } else {
      await store.insertRow({
        email,
        ip_address: storedIp,
        attempts: nextAttempts,
        last_attempt_at: nowIso,
        locked_until: null,
      });
    }

    const attemptsLeft = Math.max(1, MAX_ATTEMPTS - nextAttempts);
    return {
      locked: false,
      attemptsLeft,
      remainingSeconds: 0,
      remainingMinutes: 0,
      lockedUntil: null as string | null,
      message: formatAttemptsLeftMessage(attemptsLeft),
    };
  });
}

async function resetAttempts(email: string, ip: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await runWithStore(async (store) => {
    const rows = await store.findMatching(email, ip);
    if (rows.length > 0) {
      await store.updateMatching(email, ip, {
        attempts: 0,
        locked_until: null,
        last_attempt_at: nowIso,
      });
    }
  });
}

function parseRequestBody(req: any): { email?: any; password?: any } {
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
    res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const expectedEmail = normalizeEmail(process.env.SUPER_ADMIN_EMAIL || '');
    const expectedPassword = process.env.SUPER_ADMIN_PASSWORD || '';
    if (!expectedEmail || !expectedPassword) {
      return res.status(500).json({ success: false, error: 'Configuration serveur incomplète' });
    }

    const { email, password } = parseRequestBody(req);
    const cleanEmail = normalizeEmail(email);
    const passwordStr = typeof password === 'string' ? password : '';

    if (!cleanEmail || !passwordStr) {
      return res.status(400).json({ success: false, error: 'Email et mot de passe requis' });
    }

    const clientIp = normalizeIp(extractClientIp(req));

    // 1. Vérifier si email OU IP est bloqué (try/catch de sécurité : ne bloque jamais le login sur erreur technique)
    try {
      const lockCheck = await checkLockStatus(cleanEmail, clientIp);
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
      console.error('[API Admin Login] Échec vérification blocage (poursuite du login):', lockErr?.message || lockErr);
    }

    // 2. Vérifier les identifiants Super Admin
    const isEmailValid = safeCompare(cleanEmail, expectedEmail);
    const isPasswordValid = safeCompare(passwordStr, expectedPassword);

    if (isEmailValid && isPasswordValid) {
      const secret = resolveAdminJwtSecret();
      if (!secret) {
        return res.status(500).json({ success: false, error: 'Configuration JWT serveur incomplète' });
      }
      try {
        await resetAttempts(cleanEmail, clientIp);
      } catch (resetErr: any) {
        console.error('[API Admin Login] Erreur reset compteur après succès:', resetErr?.message || resetErr);
      }

      // Vérifier si la 2FA est activée pour ce Super Admin (jamais exposer le secret au frontend)
      let is2faEnabled = false;
      try {
        const url = (
          process.env.VITE_SUPABASE_URL ||
          process.env.SUPABASE_URL ||
          'https://ebqhujxkliutkkhgsekd.supabase.co'
        ).trim();
        const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
        if (url && serviceKey && !serviceKey.startsWith('dummy_') && !serviceKey.startsWith('invalid_')) {
          const sbService = createClient(url, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          const { data: adminRow, error: adminErr } = await sbService
            .from('super_admin')
            .select('two_factor_enabled, two_factor_secret')
            .eq('email', expectedEmail)
            .maybeSingle();
          if (!adminErr && adminRow) {
            is2faEnabled = Boolean(adminRow.two_factor_enabled && adminRow.two_factor_secret);
          }
        } else {
          const memMap = (globalThis as any).__efaMemory2faMap as Map<string, any> | undefined;
          const memRow = memMap?.get(expectedEmail);
          if (memRow) {
            is2faEnabled = Boolean(memRow.two_factor_enabled && memRow.two_factor_secret);
          }
        }
      } catch (twoFaErr: any) {
        console.error('[API Admin Login] Vérification statut 2FA échouée (poursuite):', twoFaErr?.message || twoFaErr);
      }

      if (is2faEnabled) {
        const tempToken = jwt.sign(
          { email: expectedEmail, role: 'super_admin_2fa_pending' },
          secret,
          { expiresIn: '5m' }
        );
        return res.status(200).json({
          success: true,
          requires2FA: true,
          tempToken,
        });
      }

      const token = jwt.sign({ email: expectedEmail, role: 'super_admin' }, secret, { expiresIn: '8h' });
      return res.status(200).json({ token, success: true, requires2FA: false });
    }

    // 3. Identifiants faux : incrémenter attempts avec try/catch de sécurité
    try {
      const failRes = await recordFailedAttempt(cleanEmail, clientIp);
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
    } catch (recordErr: any) {
      console.error('[API Admin Login] Erreur enregistrement tentative échouée:', recordErr?.message || recordErr);
      return res.status(401).json({
        success: false,
        locked: false,
        error: 'Email ou mot de passe incorrect. Accès refusé.',
      });
    }
  } catch (fatalErr: any) {
    console.error('[API Admin Login] Erreur critique handler:', fatalErr?.message || fatalErr);
    return res.status(500).json({
      success: false,
      error: 'Erreur interne lors de la vérification des identifiants.',
    });
  }
}
