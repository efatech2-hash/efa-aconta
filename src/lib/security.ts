/**
 * EFA ACONTA - MODULE DE SÉCURITÉ FORTERESSE
 * Gestion du hachage de PIN (bcrypt), anti-brute force,
 * désinfection XSS, vérification stricte des magic bytes et masquage des secrets.
 */
import bcrypt from 'bcryptjs';

const FAILED_ATTEMPTS_KEY_PREFIX = 'efa_pin_failed_attempts_';
const LOCK_UNTIL_KEY_PREFIX = 'efa_pin_lock_until_';
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCK_DURATION_MS = 5 * 60 * 1000; // 5 minutes par Boutique + Employé
export const PIN_LOCKOUT_MESSAGE = "Trop d'essais. Attendez 5 minutes et réessayez.";

const MAX_ATTEMPTS = PIN_MAX_ATTEMPTS;
const LOCK_DURATION_MS = PIN_LOCK_DURATION_MS;

// Mémoire tampon (utile en test Node ou si localStorage est indisponible)
const memoryBruteForceStore = new Map<string, { attempts: number; lockUntil: number }>();

function hasBrowserStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function getPinScopeKey(boutiqueId?: string, userId?: string): string {
  const b = (boutiqueId || '').trim();
  const u = (userId || '').trim();
  if (!b && !u) return 'global';
  return `${b || 'unknown'}__${u || 'unknown'}`;
}

function readScopeEntry(scopeKey: string): { attempts: number; lockUntil: number } {
  if (hasBrowserStorage()) {
    try {
      const attempts = parseInt(window.localStorage.getItem(`${FAILED_ATTEMPTS_KEY_PREFIX}${scopeKey}`) || '0', 10) || 0;
      const lockUntil = parseInt(window.localStorage.getItem(`${LOCK_UNTIL_KEY_PREFIX}${scopeKey}`) || '0', 10) || 0;
      return { attempts, lockUntil };
    } catch {
      return memoryBruteForceStore.get(scopeKey) || { attempts: 0, lockUntil: 0 };
    }
  }
  return memoryBruteForceStore.get(scopeKey) || { attempts: 0, lockUntil: 0 };
}

function writeScopeEntry(scopeKey: string, attempts: number, lockUntil: number): void {
  if (hasBrowserStorage()) {
    try {
      window.localStorage.setItem(`${FAILED_ATTEMPTS_KEY_PREFIX}${scopeKey}`, attempts.toString());
      if (lockUntil > 0) {
        window.localStorage.setItem(`${LOCK_UNTIL_KEY_PREFIX}${scopeKey}`, lockUntil.toString());
      } else {
        window.localStorage.removeItem(`${LOCK_UNTIL_KEY_PREFIX}${scopeKey}`);
      }
      return;
    } catch {
      // fallback mémoire
    }
  }
  memoryBruteForceStore.set(scopeKey, { attempts, lockUntil });
}

function removeScopeEntry(scopeKey: string): void {
  if (hasBrowserStorage()) {
    try {
      window.localStorage.removeItem(`${FAILED_ATTEMPTS_KEY_PREFIX}${scopeKey}`);
      window.localStorage.removeItem(`${LOCK_UNTIL_KEY_PREFIX}${scopeKey}`);
    } catch {
      // ignore
    }
  }
  memoryBruteForceStore.delete(scopeKey);
}

// 1. HACHAGE ET VÉRIFICATION DE CODE PIN (BCRYPT)
export async function hashPin(pin: string): Promise<string> {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(pin, salt);
}

export async function verifyPin(pin: string, hash: string): Promise<boolean> {
  if (!hash) return false;
  // Si c'est encore un PIN en clair non migré (ex: 4 chiffres)
  if (hash.length === 4 && /^\d{4}$/.test(hash)) {
    return pin === hash;
  }
  return bcrypt.compare(pin, hash);
}

export interface StrictPinVerificationInput {
  pin: string;
  role: 'patron' | 'vendeuse';
  userId: string;
  activeBoutiqueId: string;
  mainPatronId: string;
  patronPinCode?: string;
  patronCodePin?: string;
  patronPinHash?: string;
  employeRecord?: {
    id: string;
    boutique_id?: string | null;
    patron_id?: string | null;
    pin_code?: string | null;
    code_pin?: string | null;
    pin_hash?: string | null;
    status?: string | null;
    is_active?: boolean | null;
    is_blocked?: boolean | null;
    is_deleted?: boolean | null;
  } | null;
}

export async function verifyUserPinForBoutique(
  input: StrictPinVerificationInput
): Promise<{ matched: boolean; reason?: 'blocked_or_deleted' | 'wrong_boutique' | 'invalid_pin' }> {
  const cleanPin = (input.pin || '').trim();
  if (!/^\d{4}$/.test(cleanPin)) {
    return { matched: false, reason: 'invalid_pin' };
  }

  if (input.role === 'patron') {
    const rawPatronPin = (input.patronCodePin || input.patronPinCode || '').trim();
    if (rawPatronPin && cleanPin === rawPatronPin) {
      return { matched: true };
    }
    if (input.patronPinHash) {
      const ok = await verifyPin(cleanPin, input.patronPinHash);
      if (ok) return { matched: true };
    }
    return { matched: false, reason: 'invalid_pin' };
  }

  // RÈGLE STRICTE EMPLOYÉ : Un Employé = UN SEUL code PIN (le sien uniquement).
  // Vérifié strictement avec employe_id + boutique_id + patron_id.
  // Aucun override par le code PIN du Patron ni par celui d'un autre employé.
  const emp = input.employeRecord;
  if (!emp || emp.id !== input.userId) {
    return { matched: false, reason: 'blocked_or_deleted' };
  }

  const isBlockedOrDeleted =
    emp.is_blocked === true ||
    emp.is_deleted === true ||
    emp.is_active === false ||
    emp.status === 'blocked' ||
    emp.status === 'bloqué' ||
    emp.status === 'deleted';
  if (isBlockedOrDeleted) {
    return { matched: false, reason: 'blocked_or_deleted' };
  }

  const belongsToBoutique = emp.boutique_id
    ? emp.boutique_id === input.activeBoutiqueId
    : emp.patron_id === input.mainPatronId || emp.patron_id === input.activeBoutiqueId;
  const belongsToPatron =
    !emp.patron_id ||
    emp.patron_id === input.mainPatronId ||
    emp.patron_id === input.activeBoutiqueId;

  if (!belongsToBoutique || !belongsToPatron) {
    return { matched: false, reason: 'wrong_boutique' };
  }

  const empRawCode = (emp.code_pin || emp.pin_code || '').trim();
  const empPinHash = (emp.pin_hash || '').trim();

  if (empRawCode && cleanPin === empRawCode) {
    return { matched: true };
  }
  if (empPinHash) {
    const ok = await verifyPin(cleanPin, empPinHash);
    if (ok) return { matched: true };
  }

  return { matched: false, reason: 'invalid_pin' };
}

// 2. GESTION DU VERROUILLAGE ANTI-BRUTE FORCE PAR BOUTIQUE + EMPLOYÉ (5 essais → 5 minutes)
export function checkBruteForceStatus(
  boutiqueId?: string,
  userId?: string,
  nowMs: number = Date.now()
): {
  isLocked: boolean;
  remainingSeconds: number;
  attemptsLeft: number;
  failedAttempts: number;
} {
  const scopeKey = getPinScopeKey(boutiqueId, userId);
  const { attempts, lockUntil } = readScopeEntry(scopeKey);

  if (lockUntil > nowMs) {
    const remainingSeconds = Math.ceil((lockUntil - nowMs) / 1000);
    return {
      isLocked: true,
      remainingSeconds,
      attemptsLeft: 0,
      failedAttempts: attempts,
    };
  }

  if (lockUntil > 0 && lockUntil <= nowMs) {
    removeScopeEntry(scopeKey);
    return {
      isLocked: false,
      remainingSeconds: 0,
      attemptsLeft: MAX_ATTEMPTS,
      failedAttempts: 0,
    };
  }

  return {
    isLocked: false,
    remainingSeconds: 0,
    attemptsLeft: Math.max(0, MAX_ATTEMPTS - attempts),
    failedAttempts: attempts,
  };
}

export function registerFailedAttempt(
  boutiqueId?: string,
  userId?: string,
  nowMs: number = Date.now()
): {
  isLocked: boolean;
  remainingSeconds: number;
  attemptsLeft: number;
  failedAttempts: number;
} {
  const scopeKey = getPinScopeKey(boutiqueId, userId);
  const status = checkBruteForceStatus(boutiqueId, userId, nowMs);
  if (status.isLocked) {
    return status;
  }

  const current = status.failedAttempts + 1;

  if (current >= MAX_ATTEMPTS) {
    const lockUntil = nowMs + LOCK_DURATION_MS;
    writeScopeEntry(scopeKey, current, lockUntil);
    return {
      isLocked: true,
      remainingSeconds: Math.ceil(LOCK_DURATION_MS / 1000),
      attemptsLeft: 0,
      failedAttempts: current,
    };
  }

  writeScopeEntry(scopeKey, current, 0);
  return {
    isLocked: false,
    remainingSeconds: 0,
    attemptsLeft: Math.max(0, MAX_ATTEMPTS - current),
    failedAttempts: current,
  };
}

export function resetFailedAttempts(boutiqueId?: string, userId?: string): void {
  const scopeKey = getPinScopeKey(boutiqueId, userId);
  removeScopeEntry(scopeKey);
}

export function clearAllBruteForceState(): void {
  memoryBruteForceStore.clear();
  if (hasBrowserStorage()) {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && (k.startsWith(FAILED_ATTEMPTS_KEY_PREFIX) || k.startsWith(LOCK_UNTIL_KEY_PREFIX))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) window.localStorage.removeItem(k);
    } catch {
      // ignore
    }
  }
}

// 3. DÉSINFECTION XSS ET ÉCHAPPEMENT HTML
export function escapeHtml(str: string): string {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function sanitizeInput(input: string): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .trim();
}

// 4. VÉRIFICATION STRICTE DES TYPES MIME ET MAGIC BYTES RÉELS
export interface FileValidationResult {
  valid: boolean;
  error?: string;
  detectedType?: string;
}

const FORBIDDEN_EXTENSIONS = [
  '.exe', '.bat', '.cmd', '.sh', '.php', '.phtml', '.js', '.mjs',
  '.ts', '.jsx', '.tsx', '.py', '.rb', '.pl', '.vbs', '.scr',
  '.jar', '.msi', '.com', '.htm', '.html', '.svg', '.apk'
];

export async function validateImageFile(file: File): Promise<FileValidationResult> {
  if (!file) {
    return { valid: false, error: 'Fichier absent' };
  }

  const lowerName = file.name.toLowerCase();
  for (const ext of FORBIDDEN_EXTENSIONS) {
    if (lowerName.endsWith(ext)) {
      return { valid: false, error: `Type de fichier interdit : extension ${ext} non autorisée` };
    }
  }

  if (file.size > 10 * 1024 * 1024) {
    return { valid: false, error: 'Fichier trop lourd (maximum 10 Mo)' };
  }

  try {
    const slice = file.slice(0, 16);
    const buffer = await slice.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    const isJpeg = bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
    const isPng =
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4E &&
      bytes[3] === 0x47;
    const isWebp =
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
    const isGif =
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38;

    if (isWebp) return { valid: true, detectedType: 'image/webp' };
    if (isJpeg) return { valid: true, detectedType: 'image/jpeg' };
    if (isPng) return { valid: true, detectedType: 'image/png' };
    if (isGif) return { valid: true, detectedType: 'image/gif' };

    return {
      valid: false,
      error: 'Format binaire non reconnu. Seuls les formats WebP, JPEG et PNG sont acceptés.'
    };
  } catch (err: any) {
    return { valid: false, error: `Erreur lors de l'analyse du fichier: ${err.message}` };
  }
}

// 5. MASQUAGE DES DONNÉES SENSIBLES POUR LES LOGS
export function maskSensitiveData(data: Record<string, any>): Record<string, any> {
  const sensitiveKeys = ['pin', 'pin_code', 'code_pin', 'password', 'token', 'key', 'secret'];
  const sanitized = { ...data };

  for (const k of Object.keys(sanitized)) {
    const lower = k.toLowerCase();
    if (sensitiveKeys.some(sk => lower.includes(sk))) {
      sanitized[k] = '********';
    }
  }

  return sanitized;
}
