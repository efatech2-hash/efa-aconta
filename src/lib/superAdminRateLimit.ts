import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPER_ADMIN_MAX_ATTEMPTS = 3;
export const SUPER_ADMIN_LOCK_DURATION_MS = 5 * 60 * 1000; // 5 minutes
export const SUPER_ADMIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // Fenêtre de suivi des tentatives (15 min)

export interface SuperAdminAttemptRow {
  id?: string;
  email: string;
  ip_address: string;
  attempts: number;
  last_attempt_at: string;
  locked_until: string | null;
  created_at?: string;
}

export interface SuperAdminRateLimitCheckResult {
  locked: boolean;
  remainingSeconds: number;
  remainingMinutes: number;
  lockedUntil: string | null;
  message?: string;
}

export interface SuperAdminFailureResult {
  locked: boolean;
  attempts: number;
  attemptsLeft: number;
  remainingSeconds: number;
  remainingMinutes: number;
  lockedUntil: string | null;
  message: string;
}

export interface AttemptStoreAdapter {
  findMatching(email: string, ip: string): Promise<SuperAdminAttemptRow[]>;
  insertRow(row: SuperAdminAttemptRow): Promise<void>;
  updateById(id: string, patch: Partial<SuperAdminAttemptRow>): Promise<void>;
  updateMatching(email: string, ip: string, patch: Partial<SuperAdminAttemptRow>): Promise<void>;
}

const memoryFallbackRows: SuperAdminAttemptRow[] = [];

export function clearMemorySuperAdminAttempts(): void {
  memoryFallbackRows.length = 0;
}

export function extractClientIp(req: any): string {
  const headers = req?.headers || {};
  const xff = headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  if (Array.isArray(xff) && xff.length > 0) {
    return String(xff[0]).split(',')[0].trim();
  }
  const xRealIp = headers['x-real-ip'] || headers['x-vercel-forwarded-for'];
  if (typeof xRealIp === 'string' && xRealIp.trim()) {
    return xRealIp.split(',')[0].trim();
  }
  const remote = req?.socket?.remoteAddress || req?.ip || '127.0.0.1';
  return String(remote).trim() || '127.0.0.1';
}

export function normalizeAttemptEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function formatLockMessage(remainingMinutes: number): string {
  const mins = Math.max(1, remainingMinutes);
  return `Trop de tentatives, réessayez dans 5 minutes. Il reste ${mins} min.`;
}

export function formatAttemptsLeftMessage(attemptsLeft: number): string {
  const left = Math.max(1, attemptsLeft);
  const label = left === 1 ? 'tentative' : 'tentatives';
  return `Mot de passe incorrect. Il vous reste ${left} ${label} avant blocage 5 min.`;
}

function sanitizeFilterValue(val: string): string {
  return val.replace(/[,()\\"'\r\n\s]/g, '').trim();
}

export function createMemoryAttemptStore(rows: SuperAdminAttemptRow[] = memoryFallbackRows): AttemptStoreAdapter {
  return {
    async findMatching(email: string, ip: string) {
      return rows
        .filter((r) => (email && r.email === email) || (ip && r.ip_address === ip))
        .map((r) => ({ ...r }));
    },
    async insertRow(row: SuperAdminAttemptRow) {
      rows.push({
        ...row,
        id: row.id || `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        created_at: row.created_at || new Date().toISOString(),
      });
    },
    async updateById(id: string, patch: Partial<SuperAdminAttemptRow>) {
      const target = rows.find((r) => r.id === id);
      if (target) Object.assign(target, patch);
    },
    async updateMatching(email: string, ip: string, patch: Partial<SuperAdminAttemptRow>) {
      for (const r of rows) {
        if ((email && r.email === email) || (ip && r.ip_address === ip)) {
          Object.assign(r, patch);
        }
      }
    },
  };
}

export function createSupabaseAttemptStore(client: SupabaseClient): AttemptStoreAdapter {
  return {
    async findMatching(email: string, ip: string) {
      const cleanEmail = sanitizeFilterValue(email);
      const cleanIp = sanitizeFilterValue(ip);
      const clauses = [
        cleanEmail ? `email.eq.${cleanEmail}` : '',
        cleanIp ? `ip_address.eq.${cleanIp}` : '',
      ].filter(Boolean);

      if (clauses.length === 0) return [];

      const { data, error } = await client
        .from('super_admin_login_attempts')
        .select('id, email, ip_address, attempts, last_attempt_at, locked_until, created_at')
        .or(clauses.join(','));

      if (error) {
        throw new Error(error.message || 'Supabase select error');
      }
      return (data || []) as SuperAdminAttemptRow[];
    },
    async insertRow(row: SuperAdminAttemptRow) {
      const { error } = await client.from('super_admin_login_attempts').insert([
        {
          email: row.email,
          ip_address: row.ip_address,
          attempts: row.attempts,
          last_attempt_at: row.last_attempt_at,
          locked_until: row.locked_until,
        },
      ]);
      if (error) {
        throw new Error(error.message || 'Supabase insert error');
      }
    },
    async updateById(id: string, patch: Partial<SuperAdminAttemptRow>) {
      const { error } = await client
        .from('super_admin_login_attempts')
        .update(patch)
        .eq('id', id);
      if (error) {
        throw new Error(error.message || 'Supabase update error');
      }
    },
    async updateMatching(email: string, ip: string, patch: Partial<SuperAdminAttemptRow>) {
      const cleanEmail = sanitizeFilterValue(email);
      const cleanIp = sanitizeFilterValue(ip);
      const clauses = [
        cleanEmail ? `email.eq.${cleanEmail}` : '',
        cleanIp ? `ip_address.eq.${cleanIp}` : '',
      ].filter(Boolean);

      if (clauses.length === 0) return;

      const { error } = await client
        .from('super_admin_login_attempts')
        .update(patch)
        .or(clauses.join(','));
      if (error) {
        throw new Error(error.message || 'Supabase updateMatching error');
      }
    },
  };
}

export function getAdminSupabaseClient(): SupabaseClient | null {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || 'https://ebqhujxkliutkkhgsekd.supabase.co').trim();
  const supabaseKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!supabaseUrl || !supabaseKey || supabaseKey.startsWith('dummy_')) {
    return null;
  }
  return createClient(supabaseUrl, supabaseKey);
}

async function resolveDefaultStore(): Promise<AttemptStoreAdapter> {
  const sb = getAdminSupabaseClient();
  if (!sb) return createMemoryAttemptStore();
  return createSupabaseAttemptStore(sb);
}

async function withResilientStore<T>(
  store: AttemptStoreAdapter | undefined,
  fn: (s: AttemptStoreAdapter) => Promise<T>
): Promise<T> {
  if (store) return fn(store);
  const primary = await resolveDefaultStore();
  try {
    return await fn(primary);
  } catch (err) {
    console.warn('[SuperAdminRateLimit] Repli mémoire locale suite erreur Supabase:', (err as any)?.message || err);
    return fn(createMemoryAttemptStore());
  }
}

/**
 * 1. Vérifier AVANT la vérification du mot de passe si l'email OU l'IP est bloqué (locked_until > now)
 */
export async function checkSuperAdminLockStatus(
  email: string,
  ip: string,
  options?: { store?: AttemptStoreAdapter; nowMs?: number }
): Promise<SuperAdminRateLimitCheckResult> {
  const cleanEmail = normalizeAttemptEmail(email);
  const cleanIp = String(ip || '127.0.0.1').trim();
  const nowMs = options?.nowMs ?? Date.now();

  return withResilientStore(options?.store, async (store) => {
    const rows = await store.findMatching(cleanEmail, cleanIp);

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

    // Nettoyage des blocages expirés (> 5 min) pour permettre une reconnexion propre
    if (expiredIds.length > 0) {
      await Promise.all(
        expiredIds.map((id) =>
          store.updateById(id, { attempts: 0, locked_until: null })
        )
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
      lockedUntil: null,
    };
  });
}

/**
 * 2. Enregistrer une tentative échouée pour (email + IP)
 * - attempts = attempts + 1, last_attempt_at = now()
 * - Si attempts >= 3 -> locked_until = now() + 5 min, attempts = 0 après blocage
 */
export async function recordSuperAdminFailedAttempt(
  email: string,
  ip: string,
  options?: { store?: AttemptStoreAdapter; nowMs?: number }
): Promise<SuperAdminFailureResult> {
  const cleanEmail = normalizeAttemptEmail(email);
  const cleanIp = String(ip || '127.0.0.1').trim();
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  return withResilientStore(options?.store, async (store) => {
    const rows = await store.findMatching(cleanEmail, cleanIp);

    let maxRecentAttempts = 0;
    let exactRow: SuperAdminAttemptRow | undefined;

    for (const row of rows) {
      if (row.email === cleanEmail && row.ip_address === cleanIp) {
        exactRow = row;
      }
      const lockMs = row.locked_until ? new Date(row.locked_until).getTime() : 0;
      const lastMs = row.last_attempt_at ? new Date(row.last_attempt_at).getTime() : 0;
      const isLockExpired = lockMs > 0 && lockMs <= nowMs;
      const isWithinWindow = !isNaN(lastMs) && nowMs - lastMs <= SUPER_ADMIN_ATTEMPT_WINDOW_MS;

      if (!isLockExpired && isWithinWindow) {
        const count = Number(row.attempts) || 0;
        if (count > maxRecentAttempts) {
          maxRecentAttempts = count;
        }
      }
    }

    const nextAttempts = maxRecentAttempts + 1;

    if (nextAttempts >= SUPER_ADMIN_MAX_ATTEMPTS) {
      const lockedUntilIso = new Date(nowMs + SUPER_ADMIN_LOCK_DURATION_MS).toISOString();

      // Réinitialiser les compteurs partiels de cette IP/email et poser locked_until = now + 5 min, attempts = 0
      if (rows.length > 0) {
        await store.updateMatching(cleanEmail, cleanIp, {
          attempts: 0,
          locked_until: null,
        });
      }

      if (exactRow?.id) {
        await store.updateById(exactRow.id, {
          attempts: 0,
          last_attempt_at: nowIso,
          locked_until: lockedUntilIso,
        });
      } else {
        await store.insertRow({
          email: cleanEmail,
          ip_address: cleanIp,
          attempts: 0,
          last_attempt_at: nowIso,
          locked_until: lockedUntilIso,
        });
      }

      const remainingMinutes = Math.ceil(SUPER_ADMIN_LOCK_DURATION_MS / 60000);
      return {
        locked: true,
        attempts: 0,
        attemptsLeft: 0,
        remainingSeconds: Math.ceil(SUPER_ADMIN_LOCK_DURATION_MS / 1000),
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
        email: cleanEmail,
        ip_address: cleanIp,
        attempts: nextAttempts,
        last_attempt_at: nowIso,
        locked_until: null,
      });
    }

    const attemptsLeft = Math.max(1, SUPER_ADMIN_MAX_ATTEMPTS - nextAttempts);
    return {
      locked: false,
      attempts: nextAttempts,
      attemptsLeft,
      remainingSeconds: 0,
      remainingMinutes: 0,
      lockedUntil: null,
      message: formatAttemptsLeftMessage(attemptsLeft),
    };
  });
}

/**
 * 3. Connexion réussie : remettre attempts = 0, locked_until = null
 */
export async function resetSuperAdminAttempts(
  email: string,
  ip: string,
  options?: { store?: AttemptStoreAdapter; nowMs?: number }
): Promise<void> {
  const cleanEmail = normalizeAttemptEmail(email);
  const cleanIp = String(ip || '127.0.0.1').trim();
  const nowIso = new Date(options?.nowMs ?? Date.now()).toISOString();

  await withResilientStore(options?.store, async (store) => {
    const rows = await store.findMatching(cleanEmail, cleanIp);
    if (rows.length > 0) {
      await store.updateMatching(cleanEmail, cleanIp, {
        attempts: 0,
        locked_until: null,
        last_attempt_at: nowIso,
      });
    }
  });
}
