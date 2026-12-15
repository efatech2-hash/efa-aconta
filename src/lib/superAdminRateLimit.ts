import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPER_ADMIN_MAX_ATTEMPTS = 3;
export const SUPER_ADMIN_LOCK_DURATION_MS = 5 * 60 * 1000; // 5 minutes
export const SUPER_ADMIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // Fenêtre de suivi des tentatives (15 min)

export interface SuperAdminAttemptRow {
  id?: string;
  email: string;
  ip_address: string | null;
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
    return cleaned || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function normalizeAttemptEmail(email?: string | null): string {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

export function normalizeAttemptIp(ip?: string | null): string {
  if (typeof ip !== 'string') return '';
  const cleaned = ip.trim();
  if (!cleaned || cleaned.toLowerCase() === 'null' || cleaned.toLowerCase() === 'undefined') {
    return '';
  }
  return cleaned;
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

function deduplicateRows(rows: SuperAdminAttemptRow[]): SuperAdminAttemptRow[] {
  const seen = new Set<string>();
  const out: SuperAdminAttemptRow[] = [];
  for (const row of rows) {
    const key = row.id || `${row.email}|${row.ip_address ?? ''}|${row.last_attempt_at}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(row);
    }
  }
  return out;
}

export function createMemoryAttemptStore(rows: SuperAdminAttemptRow[] = memoryFallbackRows): AttemptStoreAdapter {
  return {
    async findMatching(email: string, ip: string) {
      const cleanEmail = normalizeAttemptEmail(email);
      const cleanIp = normalizeAttemptIp(ip);
      return rows
        .filter((r) => (cleanEmail && r.email === cleanEmail) || (cleanIp && r.ip_address === cleanIp))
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
      const cleanEmail = normalizeAttemptEmail(email);
      const cleanIp = normalizeAttemptIp(ip);
      for (const r of rows) {
        if ((cleanEmail && r.email === cleanEmail) || (cleanIp && r.ip_address === cleanIp)) {
          Object.assign(r, patch);
        }
      }
    },
  };
}

export function createSupabaseAttemptStore(client: SupabaseClient): AttemptStoreAdapter {
  const cols = 'id, email, ip_address, attempts, last_attempt_at, locked_until, created_at';

  return {
    async findMatching(email: string, ip: string) {
      const cleanEmail = normalizeAttemptEmail(email);
      const cleanIp = normalizeAttemptIp(ip);
      const queries: PromiseLike<{ data: any[] | null; error: any }>[] = [];

      if (cleanEmail) {
        queries.push(
          client.from('super_admin_login_attempts').select(cols).eq('email', cleanEmail)
        );
      }
      if (cleanIp && cleanIp !== 'unknown') {
        queries.push(
          client.from('super_admin_login_attempts').select(cols).eq('ip_address', cleanIp)
        );
      }

      if (queries.length === 0) return [];

      const results = await Promise.all(queries);
      const collected: SuperAdminAttemptRow[] = [];

      for (const res of results) {
        if (res.error) {
          throw new Error(res.error.message || 'Supabase select error');
        }
        if (Array.isArray(res.data)) {
          collected.push(...(res.data as SuperAdminAttemptRow[]));
        }
      }

      return deduplicateRows(collected);
    },
    async insertRow(row: SuperAdminAttemptRow) {
      const { error } = await client.from('super_admin_login_attempts').insert([
        {
          email: normalizeAttemptEmail(row.email),
          ip_address: normalizeAttemptIp(row.ip_address) || null,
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
      const cleanEmail = normalizeAttemptEmail(email);
      const cleanIp = normalizeAttemptIp(ip);
      const updates: PromiseLike<{ error: any }>[] = [];

      if (cleanEmail) {
        updates.push(
          client.from('super_admin_login_attempts').update(patch).eq('email', cleanEmail)
        );
      }
      if (cleanIp && cleanIp !== 'unknown') {
        updates.push(
          client.from('super_admin_login_attempts').update(patch).eq('ip_address', cleanIp)
        );
      }

      if (updates.length === 0) return;

      const results = await Promise.all(updates);
      for (const res of results) {
        if (res.error) {
          throw new Error(res.error.message || 'Supabase updateMatching error');
        }
      }
    },
  };
}

export function getAdminSupabaseClient(): SupabaseClient | null {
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
    console.error('[SuperAdminRateLimit] Impossible d’initialiser le client Supabase:', err?.message || err);
    return null;
  }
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
  try {
    const primary = await resolveDefaultStore();
    return await fn(primary);
  } catch (err: any) {
    console.warn('[SuperAdminRateLimit] Erreur Supabase (repli mémoire locale):', err?.message || err);
    return fn(createMemoryAttemptStore());
  }
}

/**
 * 1. Vérifier AVANT la vérification du mot de passe si l'email OU l'IP est bloqué (locked_until > now)
 */
export async function checkSuperAdminLockStatus(
  email?: string | null,
  ip?: string | null,
  options?: { store?: AttemptStoreAdapter; nowMs?: number }
): Promise<SuperAdminRateLimitCheckResult> {
  const cleanEmail = normalizeAttemptEmail(email);
  const cleanIp = normalizeAttemptIp(ip);
  const nowMs = options?.nowMs ?? Date.now();

  if (!cleanEmail && !cleanIp) {
    return {
      locked: false,
      remainingSeconds: 0,
      remainingMinutes: 0,
      lockedUntil: null,
    };
  }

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

    if (expiredIds.length > 0) {
      await Promise.all(
        expiredIds.map((id) =>
          store.updateById(id, { attempts: 0, locked_until: null }).catch(() => undefined)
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
  email?: string | null,
  ip?: string | null,
  options?: { store?: AttemptStoreAdapter; nowMs?: number }
): Promise<SuperAdminFailureResult> {
  const cleanEmail = normalizeAttemptEmail(email);
  const cleanIp = normalizeAttemptIp(ip);
  const storedIp = cleanIp || null;
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  return withResilientStore(options?.store, async (store) => {
    const rows = await store.findMatching(cleanEmail, cleanIp);

    let maxRecentAttempts = 0;
    let exactRow: SuperAdminAttemptRow | undefined;

    for (const row of rows) {
      const rowIp = normalizeAttemptIp(row.ip_address);
      if (row.email === cleanEmail && rowIp === cleanIp) {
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
          ip_address: storedIp,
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
        ip_address: storedIp,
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
  email?: string | null,
  ip?: string | null,
  options?: { store?: AttemptStoreAdapter; nowMs?: number }
): Promise<void> {
  const cleanEmail = normalizeAttemptEmail(email);
  const cleanIp = normalizeAttemptIp(ip);
  const nowIso = new Date(options?.nowMs ?? Date.now()).toISOString();

  if (!cleanEmail && !cleanIp) return;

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
