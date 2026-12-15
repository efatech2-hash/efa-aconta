import crypto from 'crypto';
import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const BACKUP_CODE_COUNT = 8;
const BACKUP_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface SuperAdminRecord {
  id?: string;
  email: string;
  two_factor_secret: string | null;
  two_factor_enabled: boolean;
  two_factor_backup_codes: string[];
  updated_at?: string;
  created_at?: string;
}

export interface SuperAdmin2faStore {
  getByEmail(email: string): Promise<SuperAdminRecord | null>;
  upsertByEmail(record: SuperAdminRecord): Promise<void>;
}

const memoryAdminRecords = new Map<string, SuperAdminRecord>();

export function clearMemorySuperAdmin2fa(): void {
  memoryAdminRecords.clear();
}

export function normalizeAdminEmail(email?: string | null): string {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function getEphemeral2faKey(): Buffer {
  const g = globalThis as { __efaEphemeral2faKey?: Buffer };
  if (!g.__efaEphemeral2faKey) {
    g.__efaEphemeral2faKey = crypto.randomBytes(32);
  }
  return g.__efaEphemeral2faKey;
}

function getEncryptionKey(): Buffer {
  const rawSecret = (
    process.env.TWO_FACTOR_ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    ''
  ).trim();
  if (rawSecret) {
    return crypto.createHash('sha256').update(`efa_2fa_aes:${rawSecret}`).digest();
  }
  const adminEmail = normalizeAdminEmail(process.env.SUPER_ADMIN_EMAIL || '');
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

export function encrypt2faSecret(plaintextSecret: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decrypt2faSecret(encryptedValue: string): string {
  const parts = String(encryptedValue || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Format de secret 2FA invalide');
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function normalizeBackupCode(code: string): string {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function generateBackupCodes(count: number = BACKUP_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let chars = '';
    for (let j = 0; j < 8; j++) {
      chars += BACKUP_CHARSET[bytes[j] % BACKUP_CHARSET.length];
    }
    codes.push(`${chars.slice(0, 4)}-${chars.slice(4, 8)}`);
  }
  return codes;
}

export function hashBackupCode(plainCode: string): string {
  const normalized = normalizeBackupCode(plainCode);
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(normalized, salt, 32).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyBackupCodeHash(plainCode: string, storedHash: string): boolean {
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

export function verifyTotpToken(secretBase32: string, token: string): boolean {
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

function getServiceSupabaseClient(): SupabaseClient | null {
  try {
    const supabaseUrl = (
      process.env.VITE_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://ebqhujxkliutkkhgsekd.supabase.co'
    ).trim();
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!supabaseUrl || !serviceKey || serviceKey.startsWith('dummy_') || serviceKey.startsWith('invalid_')) {
      return null;
    }
    return createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch {
    return null;
  }
}

export function createMemory2faStore(map: Map<string, SuperAdminRecord> = memoryAdminRecords): SuperAdmin2faStore {
  return {
    async getByEmail(email: string) {
      const clean = normalizeAdminEmail(email);
      const found = map.get(clean);
      return found ? { ...found, two_factor_backup_codes: [...found.two_factor_backup_codes] } : null;
    },
    async upsertByEmail(record: SuperAdminRecord) {
      const clean = normalizeAdminEmail(record.email);
      map.set(clean, {
        ...record,
        email: clean,
        two_factor_backup_codes: [...(record.two_factor_backup_codes || [])],
        updated_at: new Date().toISOString(),
      });
    },
  };
}

export function createSupabase2faStore(client: SupabaseClient): SuperAdmin2faStore {
  return {
    async getByEmail(email: string) {
      const clean = normalizeAdminEmail(email);
      const { data, error } = await client
        .from('super_admin')
        .select('id, email, two_factor_secret, two_factor_enabled, two_factor_backup_codes, created_at, updated_at')
        .eq('email', clean)
        .maybeSingle();
      if (error) {
        throw new Error(error.message || 'Erreur lecture super_admin');
      }
      if (!data) return null;
      return {
        id: data.id,
        email: data.email,
        two_factor_secret: data.two_factor_secret ?? null,
        two_factor_enabled: Boolean(data.two_factor_enabled),
        two_factor_backup_codes: Array.isArray(data.two_factor_backup_codes) ? data.two_factor_backup_codes : [],
        created_at: data.created_at,
        updated_at: data.updated_at,
      };
    },
    async upsertByEmail(record: SuperAdminRecord) {
      const clean = normalizeAdminEmail(record.email);
      const { error } = await client
        .from('super_admin')
        .upsert(
          {
            email: clean,
            two_factor_secret: record.two_factor_secret,
            two_factor_enabled: Boolean(record.two_factor_enabled),
            two_factor_backup_codes: record.two_factor_backup_codes || [],
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'email' }
        );
      if (error) {
        throw new Error(error.message || 'Erreur écriture super_admin');
      }
    },
  };
}

async function with2faStore<T>(
  store: SuperAdmin2faStore | undefined,
  fn: (s: SuperAdmin2faStore) => Promise<T>
): Promise<T> {
  if (store) return fn(store);
  const sb = getServiceSupabaseClient();
  if (!sb) return fn(createMemory2faStore());
  try {
    return await fn(createSupabase2faStore(sb));
  } catch (err: any) {
    console.warn('[SuperAdmin2FA] Repli mémoire suite erreur Supabase:', err?.message || err);
    return fn(createMemory2faStore());
  }
}

export async function getAdmin2faStatus(
  email: string,
  options?: { store?: SuperAdmin2faStore }
): Promise<{ enabled: boolean; backupCodesCount: number }> {
  const cleanEmail = normalizeAdminEmail(email);
  if (!cleanEmail) return { enabled: false, backupCodesCount: 0 };

  return with2faStore(options?.store, async (store) => {
    const rec = await store.getByEmail(cleanEmail);
    if (!rec) return { enabled: false, backupCodesCount: 0 };
    return {
      enabled: Boolean(rec.two_factor_enabled && rec.two_factor_secret),
      backupCodesCount: Array.isArray(rec.two_factor_backup_codes) ? rec.two_factor_backup_codes.length : 0,
    };
  });
}

export async function setupAdmin2fa(
  email: string,
  options?: { store?: SuperAdmin2faStore }
): Promise<{ secret: string; qrCodeDataUrl: string }> {
  const cleanEmail = normalizeAdminEmail(email);
  if (!cleanEmail) throw new Error('Email Super Admin requis');

  const secretObj = speakeasy.generateSecret({
    name: `EFA ACONTA (${cleanEmail})`,
    issuer: 'EFA ACONTA',
    length: 20,
  });

  const otpauthUrl =
    secretObj.otpauth_url ||
    speakeasy.otpauthURL({
      secret: secretObj.base32,
      label: encodeURIComponent(`EFA ACONTA (${cleanEmail})`),
      issuer: 'EFA ACONTA',
      encoding: 'base32',
    });

  const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, { width: 220, margin: 2 });
  const encryptedSecret = encrypt2faSecret(secretObj.base32);

  await with2faStore(options?.store, async (store) => {
    const existing = await store.getByEmail(cleanEmail);
    if (existing?.two_factor_enabled) {
      throw new Error('La double authentification est déjà activée');
    }
    await store.upsertByEmail({
      email: cleanEmail,
      two_factor_secret: encryptedSecret,
      two_factor_enabled: false,
      two_factor_backup_codes: [],
    });
  });

  return {
    secret: secretObj.base32,
    qrCodeDataUrl,
  };
}

export async function enableAdmin2fa(
  email: string,
  code: string,
  options?: { store?: SuperAdmin2faStore }
): Promise<{ enabled: boolean; backupCodes: string[] }> {
  const cleanEmail = normalizeAdminEmail(email);
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('Entrez un code à 6 chiffres valide');
  }

  return with2faStore(options?.store, async (store) => {
    const existing = await store.getByEmail(cleanEmail);
    if (!existing || !existing.two_factor_secret) {
      throw new Error('Veuillez d’abord démarrer la configuration 2FA');
    }
    if (existing.two_factor_enabled) {
      throw new Error('La double authentification est déjà activée');
    }

    const secretBase32 = decrypt2faSecret(existing.two_factor_secret);
    const isValid = verifyTotpToken(secretBase32, cleanCode);
    if (!isValid) {
      throw new Error('Code à 6 chiffres invalide. Vérifiez votre application Authenticator.');
    }

    const plainBackupCodes = generateBackupCodes(BACKUP_CODE_COUNT);
    const hashedBackupCodes = plainBackupCodes.map((c) => hashBackupCode(c));

    await store.upsertByEmail({
      email: cleanEmail,
      two_factor_secret: existing.two_factor_secret,
      two_factor_enabled: true,
      two_factor_backup_codes: hashedBackupCodes,
    });

    return {
      enabled: true,
      backupCodes: plainBackupCodes,
    };
  });
}

export async function disableAdmin2fa(
  email: string,
  code: string,
  options?: { store?: SuperAdmin2faStore }
): Promise<{ enabled: boolean }> {
  const cleanEmail = normalizeAdminEmail(email);
  const cleanInput = String(code || '').trim();

  return with2faStore(options?.store, async (store) => {
    const existing = await store.getByEmail(cleanEmail);
    if (!existing || !existing.two_factor_enabled || !existing.two_factor_secret) {
      throw new Error('La double authentification n’est pas activée');
    }

    const secretBase32 = decrypt2faSecret(existing.two_factor_secret);
    const isTotpValid = verifyTotpToken(secretBase32, cleanInput);
    const isBackupValid =
      !isTotpValid &&
      (existing.two_factor_backup_codes || []).some((h) => verifyBackupCodeHash(cleanInput, h));

    if (!isTotpValid && !isBackupValid) {
      throw new Error('Code 2FA invalide. Désactivation refusée.');
    }

    await store.upsertByEmail({
      email: cleanEmail,
      two_factor_secret: null,
      two_factor_enabled: false,
      two_factor_backup_codes: [],
    });

    return { enabled: false };
  });
}

export async function verifyAdmin2faChallenge(
  email: string,
  code: string,
  useBackupCode: boolean = false,
  options?: { store?: SuperAdmin2faStore }
): Promise<{ valid: boolean; usedBackupCode: boolean; backupCodesRemaining: number }> {
  const cleanEmail = normalizeAdminEmail(email);
  const cleanInput = String(code || '').trim();

  return with2faStore(options?.store, async (store) => {
    const existing = await store.getByEmail(cleanEmail);
    if (!existing || !existing.two_factor_enabled || !existing.two_factor_secret) {
      return { valid: false, usedBackupCode: false, backupCodesRemaining: 0 };
    }

    const backupHashes = Array.isArray(existing.two_factor_backup_codes)
      ? [...existing.two_factor_backup_codes]
      : [];

    if (useBackupCode) {
      const matchIndex = backupHashes.findIndex((h) => verifyBackupCodeHash(cleanInput, h));
      if (matchIndex === -1) {
        return { valid: false, usedBackupCode: false, backupCodesRemaining: backupHashes.length };
      }
      backupHashes.splice(matchIndex, 1);
      await store.upsertByEmail({
        email: cleanEmail,
        two_factor_secret: existing.two_factor_secret,
        two_factor_enabled: true,
        two_factor_backup_codes: backupHashes,
      });
      return {
        valid: true,
        usedBackupCode: true,
        backupCodesRemaining: backupHashes.length,
      };
    }

    const secretBase32 = decrypt2faSecret(existing.two_factor_secret);
    const valid = verifyTotpToken(secretBase32, cleanInput);
    return {
      valid,
      usedBackupCode: false,
      backupCodesRemaining: backupHashes.length,
    };
  });
}
