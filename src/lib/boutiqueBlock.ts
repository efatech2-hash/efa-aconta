/**
 * EFA ACONTA - CONTRÔLE DE BLOCAGE BOUTIQUE SUPER ADMIN
 * Source de vérité unique pour détecter et afficher un blocage administratif.
 *
 * RÈGLES CRITIQUES :
 * - Ne bloque JAMAIS une boutique active (seul un blocage explicite is_active === false
 *   ou status/statut in ['bloque', 'bloqué', 'blocked', 'suspended'] déclenche le blocage).
 * - Distinct de l'Anti Brute Force PIN (5 essais = bloqué 5 min).
 * - Ne supprime aucune donnée et ne modifie aucun abonnement / PIN.
 * - Mode hors-ligne : en cas d'absence de réseau, retourne offline: true sans bloquer
 *   agressivement un commerçant actif en mauvaise connexion.
 */

export const EFA_SUPPORT_PHONE = '+228 96 10 09 72';
export const EFA_SUPPORT_WHATSAPP_DIGITS = '22896100972';

export const BOUTIQUE_BLOCKED_MESSAGE =
  `Cette boutique est temporairement bloquée. Contactez EFA ACONTA au ${EFA_SUPPORT_PHONE} pour régulariser.`;

const BLOCKED_STATUS_VALUES = new Set(['bloque', 'bloqué', 'blocked', 'suspended']);

export interface BoutiqueBlockableRecord {
  is_active?: boolean | null;
  status?: string | null;
  statut?: string | null;
}

/**
 * Retourne true UNIQUEMENT si la boutique est explicitement bloquée par le Super Admin.
 */
export function isBoutiqueBlockedRecord(record?: BoutiqueBlockableRecord | null): boolean {
  if (!record || typeof record !== 'object') return false;
  if (record.is_active === false) return true;

  const rawStatus = typeof record.status === 'string' ? record.status.toLowerCase().trim() : '';
  if (rawStatus && BLOCKED_STATUS_VALUES.has(rawStatus)) return true;

  const rawStatut = typeof record.statut === 'string' ? record.statut.toLowerCase().trim() : '';
  if (rawStatut && BLOCKED_STATUS_VALUES.has(rawStatut)) return true;

  return false;
}

/**
 * Vérifie en ligne si une boutique précise (jamais ses boutiques sœurs) est bloquée.
 * En cas d'erreur réseau ou d'absence de connexion, ne bloque pas abusivement (offline: true).
 */
export async function checkBoutiqueBlockedRemote(
  boutiqueId: string,
  client: any,
  isOnlineNow?: boolean
): Promise<{ blocked: boolean; offline?: boolean; error?: string }> {
  const cleanId = String(boutiqueId || '').trim();
  if (!cleanId) return { blocked: false };

  const online =
    typeof isOnlineNow === 'boolean'
      ? isOnlineNow
      : typeof navigator !== 'undefined'
      ? navigator.onLine
      : true;

  if (!online) {
    return { blocked: false, offline: true };
  }

  try {
    const { data: bRow, error: bErr } = await client
      .from('boutiques')
      .select('id, is_active, status')
      .eq('id', cleanId)
      .limit(1)
      .maybeSingle();

    if (bErr) {
      return { blocked: false, offline: true, error: bErr.message };
    }

    if (bRow) {
      return { blocked: isBoutiqueBlockedRecord(bRow) };
    }

    const { data: pRow, error: pErr } = await client
      .from('patrons')
      .select('id, is_active')
      .eq('id', cleanId)
      .limit(1)
      .maybeSingle();

    if (pErr) {
      return { blocked: false, offline: true, error: pErr.message };
    }

    if (pRow) {
      return { blocked: isBoutiqueBlockedRecord(pRow) };
    }

    return { blocked: false };
  } catch (err: any) {
    return { blocked: false, offline: true, error: err?.message || 'Erreur réseau' };
  }
}
