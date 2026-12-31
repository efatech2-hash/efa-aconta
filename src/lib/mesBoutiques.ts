import { db } from './db';
import { supabase } from './supabase';
import { queueSyncItem } from './sync';
import { isSubscriptionExpired, classifyPlanString, getLimites, getEffectivePlanSync } from './checkLimits';
import { verifyPin } from './security';
import type { Patron, Produit, Employe } from './types';
import { boutiqueToPatron, getActiveBoutiqueId } from './deviceAuth';
import { ensurePatronExistsInSupabase } from './supabaseHelper';

export { getActiveBoutiqueId };

export const POPULAIRE_AVANCE_MAX_ARTICLES = 400;
export const POPULAIRE_AVANCE_MAX_EMPLOYEES = 7;
export const POPULAIRE_AVANCE_MAX_BOUTIQUES = 2;

export const PRO_MAX_ARTICLES = 1000;
export const PRO_MAX_EMPLOYEES = 15;
export const PRO_MAX_BOUTIQUES = 4;

/**
 * Vérifie si le patron a un abonnement Populaire Avancé actif (2 boutiques, pas de micro)
 */
export function isPopulaireAvanceActive(patron?: Patron | null): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;
  return getEffectivePlanSync(patron) === 'populaire_avance';
}

/**
 * Vérifie si le patron a droit au multi-boutique (Populaire Avancé = 2 max, Boutique Pro Premium = 4 max)
 */
export function canUseMultiBoutique(patron?: Patron | null): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;
  const plan = getEffectivePlanSync(patron);
  return plan === 'populaire_avance' || plan === 'pro';
}

/**
 * Vérifie si le patron a un abonnement Boutique Pro Premium actif (micro vocal + 4 boutiques)
 * RÈGLE CRITIQUE : exclut STRICTEMENT Populaire et Populaire Avancé (pas de micro en Avancé).
 */
export function isProActive(patron?: Patron | null): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;

  const plan = (patron.subscription_status || patron.current_plan || '').toLowerCase();
  const forfait = (patron.forfait || '').toLowerCase();
  const statut = (patron.statut || '').toLowerCase();

  if (
    plan.includes('populaire') ||
    forfait.includes('populaire') ||
    plan.includes('avance') ||
    forfait.includes('avance') ||
    plan.includes('prolonge') ||
    forfait.includes('prolonge') ||
    forfait.includes('16500') ||
    forfait.includes('33000')
  ) {
    return false;
  }

  return (
    patron.isProActive === true ||
    patron.isSubOfPro === true ||
    plan === 'pro' ||
    plan.startsWith('pro_') ||
    (forfait.includes('pro') && !forfait.includes('prolonge')) ||
    (statut.includes('pro') && !statut.includes('prolonge'))
  );
}

/**
 * Vérifie si le patron ou l'une de ses boutiques est PRO (ancien ou nouveau tarif).
 * Règle d'or : si une boutique du patron est PRO, TOUTES ses boutiques sont PRO.
 * Ne confond jamais Populaire ni Populaire Avancé avec PRO.
 */
export async function isPatronGloballyPro(patron?: Patron | null): Promise<boolean> {
  if (!patron) return false;
  if (isProActive(patron)) return true;

  try {
    const mainStoreId = getMainStoreId(patron);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orFilter = `id.eq.${mainStoreId},patron_id.eq.${mainStoreId}`;
      const { data: btqs } = await supabase
        .from('boutiques')
        .select('id, plan, status, statut, last_payment_amount')
        .or(orFilter);

      if (btqs && btqs.length > 0) {
        const found = btqs.some((b) => classifyPlanString(b.plan, b.last_payment_amount) === 'pro');
        if (found) {
          patron.isProActive = true;
          patron.subscription_status = 'pro';
          return true;
        }
      }
    }
  } catch (err) {
    console.warn('[isPatronGloballyPro] Erreur:', err);
  }

  return false;
}

/**
 * Récupère l'ID de la boutique principale propriétaire
 */
export function getMainStoreId(patron: Patron): string {
  return patron.parentId || patron.ownerId || (patron as any).patron_id || patron.id;
}

/**
 * Trie de façon déterministe les boutiques d'un même propriétaire :
 * 1) Boutique principale en premier (id === mainStoreId ou type MAIN / sans parentId)
 * 2) Puis sous-boutiques par date de création la plus ancienne (created_at croissant)
 * 3) Puis par id pour stabilité totale
 */
export function sortOwnerStoresDeterministically(
  stores: Patron[],
  mainStoreId?: string
): Patron[] {
  return [...stores].sort((a, b) => {
    const aIsMain = mainStoreId
      ? a.id === mainStoreId
      : a.type === 'MAIN' || (!a.parentId && (!(a as any).patron_id || (a as any).patron_id === a.id));
    const bIsMain = mainStoreId
      ? b.id === mainStoreId
      : b.type === 'MAIN' || (!b.parentId && (!(b as any).patron_id || (b as any).patron_id === b.id));
    if (aIsMain !== bIsMain) return aIsMain ? -1 : 1;

    const rawDateA = a.created_at || a.date_inscription || '';
    const rawDateB = b.created_at || b.date_inscription || '';
    const tA = rawDateA ? new Date(rawDateA).getTime() : Number.MAX_SAFE_INTEGER;
    const tB = rawDateB ? new Date(rawDateB).getTime() : Number.MAX_SAFE_INTEGER;
    const safeA = Number.isFinite(tA) ? tA : Number.MAX_SAFE_INTEGER;
    const safeB = Number.isFinite(tB) ? tB : Number.MAX_SAFE_INTEGER;
    if (safeA !== safeB) return safeA - safeB;

    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

/**
 * Applique la limite de boutiques du forfait actif SANS JAMAIS SUPPRIMER DE DONNÉES.
 * En cas de descente de forfait (ex: Pro 4 -> Populaire Avancé 2, ou -> Populaire/Essai 1) :
 * - `allowedStores` contient uniquement la boutique principale + les plus anciennes autorisées.
 * - `hiddenStores` contient les boutiques en surplus (masquées et bloquées, données 100% conservées).
 */
export function partitionStoresByPlanLimit(
  stores: Patron[],
  maxBoutiques: number,
  mainStoreId?: string
): { allowedStores: Patron[]; hiddenStores: Patron[]; sortedStores: Patron[] } {
  const sortedStores = sortOwnerStoresDeterministically(stores, mainStoreId);
  const effectiveMax = Math.max(1, Number.isFinite(maxBoutiques) ? Math.floor(maxBoutiques) : 1);
  return {
    allowedStores: sortedStores.slice(0, effectiveMax),
    hiddenStores: sortedStores.slice(effectiveMax),
    sortedStores,
  };
}

/**
 * Vérifie si une boutique précise fait partie des boutiques autorisées par le forfait actif.
 */
export function isStoreAllowedByPlan(
  storeId: string,
  allStores: Patron[],
  maxBoutiques: number,
  mainStoreId?: string
): boolean {
  if (!storeId) return false;
  if (mainStoreId && storeId === mainStoreId) return true;
  if (!allStores || allStores.length === 0) return true;
  const { allowedStores } = partitionStoresByPlanLimit(allStores, maxBoutiques, mainStoreId);
  return allowedStores.some((s) => s.id === storeId);
}

/**
 * Récupère toutes les boutiques d'un propriétaire (Principale + Sous-boutiques)
 * Filtrage STRICT par id / patron_id (JAMAIS par téléphone ou nom).
 * Tri déterministe : Principale en premier, puis plus anciennes sous-boutiques.
 */
export async function getOwnerStores(ownerOrAnyStoreId: string): Promise<Patron[]> {
  try {
    let all = await db.patrons.toArray();
    // Si l'ID passé est une sous-boutique, on retrouve l'ID de la boutique principale (parent)
    const target = all.find((p) => p.id === ownerOrAnyStoreId);
    let mainStoreId = target?.parentId || target?.ownerId || (target as any)?.patron_id || ownerOrAnyStoreId;

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        // Vérifie la vraie fiche Supabase de l'ID demandé si ce n'est pas déjà un ID principal certain
        if (ownerOrAnyStoreId && (ownerOrAnyStoreId.startsWith('btq_sub_') || mainStoreId !== ownerOrAnyStoreId)) {
          const { data: selfRow } = await supabase
            .from('boutiques')
            .select('id, patron_id')
            .eq('id', ownerOrAnyStoreId)
            .maybeSingle();
          if (selfRow?.id) {
            mainStoreId =
              selfRow.patron_id && selfRow.patron_id !== selfRow.id
                ? selfRow.patron_id
                : selfRow.id;
          }
        }
        const { data: remoteBtqs } = await supabase
          .from('boutiques')
          .select('*')
          .or(`id.eq.${mainStoreId},patron_id.eq.${mainStoreId}`);

        if (remoteBtqs && remoteBtqs.length > 0) {
          for (const b of remoteBtqs) {
            // Garde-fou strict : n'accepte que les lignes appartenant explicitement à mainStoreId
            if (b.id !== mainStoreId && b.patron_id !== mainStoreId) continue;
            const mapped = boutiqueToPatron(b);
            const isSub = b.id !== mainStoreId;
            mapped.type = isSub ? 'SUB' : 'MAIN';
            mapped.parentId = isSub ? mainStoreId : null;
            mapped.ownerId = mainStoreId;
            mapped.patron_id = mainStoreId;
            const bEff = classifyPlanString(b.plan, b.last_payment_amount);
            mapped.isProActive = bEff === 'pro';
            mapped.maxBoutiques = getLimites(bEff).maxBoutiques;
            await db.patrons.put(mapped);
          }
          all = await db.patrons.toArray();
        }
      } catch (e) {
        console.warn('[MesBoutiques] Erreur fetch remote stores:', e);
      }
    }

    const stores = all.filter(
      (p) =>
        p.id === mainStoreId ||
        p.parentId === mainStoreId ||
        p.ownerId === mainStoreId ||
        (p as any).patron_id === mainStoreId
    );

    const sortedStores = sortOwnerStoresDeterministically(stores, mainStoreId);
    const mainStore = sortedStores.find((s) => s.id === mainStoreId) || sortedStores[0];
    const ownerPlan = mainStore ? getEffectivePlanSync(mainStore) : 'essai';
    const ownerMaxBoutiques = getLimites(ownerPlan).maxBoutiques;
    const ownerIsPro = ownerPlan === 'pro';

    return sortedStores.map((s) => ({
      ...s,
      type: s.id !== mainStoreId ? ('SUB' as const) : ('MAIN' as const),
      parentId: s.id !== mainStoreId ? mainStoreId : null,
      ownerId: mainStoreId,
      patron_id: mainStoreId,
      maxBoutiques: ownerMaxBoutiques,
      isProActive: ownerIsPro,
    }));
  } catch (err) {
    console.warn('[MesBoutiques] Erreur lecture stores:', err);
    return [];
  }
}

/**
 * RÈGLE D'OR : Calcule le total d'articles actifs (non supprimés) par patron_id, TOUTES boutiques réunies (400 Avancé / 1000 Pro)
 */
export async function getTotalArticleCount(ownerOrAnyStoreId: string): Promise<number> {
  try {
    const stores = await getOwnerStores(ownerOrAnyStoreId);
    const mainStore = stores.find((s) => s.type === 'MAIN') || stores[0];
    const mainPatronId = mainStore ? getMainStoreId(mainStore) : ownerOrAnyStoreId;
    const storeIds = Array.from(new Set([mainPatronId, ownerOrAnyStoreId, ...stores.map((s) => s.id)]));

    const allProducts = await db.produits.toArray();
    const localActive = allProducts.filter(
      (p) =>
        p.status !== 'deleted' &&
        p.is_deleted !== true &&
        (p.patron_id === mainPatronId ||
          storeIds.includes(p.patron_id || '') ||
          storeIds.includes(p.boutique_id || ''))
    );

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orClauses = [
        `patron_id.eq.${mainPatronId}`,
        ...storeIds.map((id) => `boutique_id.eq.${id}`),
        ...storeIds.filter((id) => id !== mainPatronId).map((id) => `patron_id.eq.${id}`),
      ];
      const { data: rows, error } = await supabase
        .from('produits')
        .select('id, status, is_deleted')
        .or(orClauses.join(','));

      if (!error && Array.isArray(rows)) {
        const activeIds = new Set<string>(
          rows
            .filter((p: any) => p.status !== 'deleted' && p.is_deleted !== true)
            .map((p: any) => String(p.id))
        );
        for (const lp of localActive) {
          if (lp.synced === false) {
            activeIds.add(String(lp.id));
          }
        }
        return activeIds.size;
      }
    }

    return new Set(localActive.map((p) => String(p.id))).size;
  } catch (err) {
    console.warn('[MesBoutiques] Erreur count articles:', err);
    return 0;
  }
}

/**
 * Vérifie si on peut ajouter un article pour Pro (<= 1000 actifs au total TOUTES boutiques du patron réunies)
 */
export async function canAddArticlePro(
  ownerOrAnyStoreId: string
): Promise<{ allowed: boolean; currentTotal: number; max: number; message?: string }> {
  const currentTotal = await getTotalArticleCount(ownerOrAnyStoreId);
  const allowed = currentTotal < PRO_MAX_ARTICLES;

  return {
    allowed,
    currentTotal,
    max: PRO_MAX_ARTICLES,
    message: allowed
      ? undefined
      : `Limite atteinte (${PRO_MAX_ARTICLES} articles au total pour l'abonnement Boutique Pro Premium).`,
  };
}

/**
 * Calcule le total d'employés actifs toutes boutiques réunies (<= 15) par patron_id
 */
export async function getTotalEmployeeCount(ownerOrAnyStoreId: string): Promise<number> {
  try {
    const stores = await getOwnerStores(ownerOrAnyStoreId);
    const mainStore = stores.find((s) => s.type === 'MAIN') || stores[0];
    const mainPatronId = mainStore ? getMainStoreId(mainStore) : ownerOrAnyStoreId;
    const storeIds = Array.from(new Set([mainPatronId, ownerOrAnyStoreId, ...stores.map((s) => s.id)]));

    const allEmployes = await db.employes.toArray();
    const localActive = allEmployes.filter(
      (e) =>
        e.status !== 'deleted' &&
        e.is_deleted !== true &&
        (e.patron_id === mainPatronId ||
          storeIds.includes(e.patron_id || '') ||
          storeIds.includes(e.boutique_id || ''))
    );

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orClauses = [
        `patron_id.eq.${mainPatronId}`,
        ...storeIds.map((id) => `boutique_id.eq.${id}`),
        ...storeIds.filter((id) => id !== mainPatronId).map((id) => `patron_id.eq.${id}`),
      ];
      const { data: rows, error } = await supabase
        .from('employes')
        .select('id, status, is_deleted')
        .or(orClauses.join(','));

      if (!error && Array.isArray(rows)) {
        const activeIds = new Set<string>(
          rows
            .filter((e: any) => e.status !== 'deleted' && e.is_deleted !== true)
            .map((e: any) => String(e.id))
        );
        for (const le of localActive) {
          if ((le as any).synced === false) {
            activeIds.add(String(le.id));
          }
        }
        return activeIds.size;
      }
    }

    return new Set(localActive.map((e) => String(e.id))).size;
  } catch (err) {
    console.warn('[MesBoutiques] Erreur count employes:', err);
    return 0;
  }
}

/**
 * Vérifie si on peut ajouter un employé pour Pro (<= 15 au total sur toutes les boutiques du patron)
 */
export async function canAddEmployeePro(
  ownerOrAnyStoreId: string
): Promise<{ allowed: boolean; currentTotal: number; max: number; message?: string }> {
  const currentTotal = await getTotalEmployeeCount(ownerOrAnyStoreId);
  const allowed = currentTotal < PRO_MAX_EMPLOYEES;

  return {
    allowed,
    currentTotal,
    max: PRO_MAX_EMPLOYEES,
    message: allowed
      ? undefined
      : `Limite atteinte (${PRO_MAX_EMPLOYEES} employés au total pour l'abonnement Boutique Pro Premium).`,
  };
}

/**
 * CRÉATION D'UNE SOUS-BOUTIQUE
 * - Essai / Populaire : 1 boutique max (refusée avec message clair)
 * - Populaire Avancé : 2 boutiques max (3e refusée avec proposition Boutique Pro Premium)
 * - Boutique Pro Premium : 4 boutiques max (5e refusée avec message clair)
 */
export async function createSubBoutique({
  mainPatron,
  nom,
}: {
  mainPatron: Patron;
  nom?: string;
}): Promise<{ success: boolean; boutique?: Patron; error?: string }> {
  try {
    const mainStoreId = getMainStoreId(mainPatron);
    const currentStores = await getOwnerStores(mainStoreId);
    const ownerPlan = getEffectivePlanSync(mainPatron);
    const ownerLimits = getLimites(ownerPlan);
    const maxAllowed = ownerLimits.maxBoutiques;

    if (ownerPlan === 'essai' || ownerPlan === 'populaire') {
      return {
        success: false,
        error:
          "Votre forfait actuel (1 boutique max) ne permet pas d'ouvrir une 2e boutique. Passez à Populaire Avancé (2 boutiques) ou Boutique Pro Premium (4 boutiques).",
      };
    }

    if (currentStores.length >= maxAllowed) {
      return {
        success: false,
        error:
          ownerPlan === 'populaire_avance'
            ? `Limite de ${maxAllowed} boutiques atteinte pour Populaire Avancé. Passez à Boutique Pro Premium pour ouvrir jusqu'à ${PRO_MAX_BOUTIQUES} boutiques.`
            : `Limite de ${maxAllowed} boutiques atteinte pour votre forfait Boutique Pro Premium.`,
      };
    }

    const inheritedPlan = ownerPlan === 'pro' ? 'pro' : 'populaire_avance';
    const isProPlan = inheritedPlan === 'pro';

    const nextIndex = currentStores.length + 1;
    const finalNom = (nom || `Boutique ${nextIndex}`).trim();

    const subId =
      'btq_sub_' +
      Date.now().toString(36) +
      '_' +
      Math.random().toString(36).substring(2, 6);

    const nowIso = new Date().toISOString();
    const subSubEnd = mainPatron.subscription_end_date || mainPatron.fin_abonnement || (mainPatron as any).subscription_end || nowIso;
    const isAnnual = Boolean((mainPatron as any).has_paid_annuel);

    // 1. Synchronisation obligatoire avec Supabase table 'boutiques'
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      await ensurePatronExistsInSupabase(mainStoreId, mainPatron);

      const { error: insertErr } = await supabase.from('boutiques').insert({
        id: subId,
        nom_boutique: finalNom,
        nom: finalNom,
        proprietaire: mainPatron.nom || 'Patron',
        patron_id: mainStoreId,
        email: mainPatron.email || '',
        telephone: mainPatron.telephone || '',
        whatsapp_number: (mainPatron as any).whatsapp_number || mainPatron.telephone || '',
        whatsapp: (mainPatron as any).whatsapp || (mainPatron as any).whatsapp_number || mainPatron.telephone || '',
        pin_code: mainPatron.pin_code || mainPatron.code_pin || '',
        referral_code: null,
        referred_by_code: null,
        referred_by: null,
        plan: inheritedPlan,
        status: 'active',
        is_active: true,
        has_paid_annuel: false,
        subscription_end_date: subSubEnd,
        subscription_end: subSubEnd,
        last_payment_amount: 0,
        solde: 0,
        created_at: nowIso,
        updated_at: nowIso,
      });

      if (insertErr) {
        console.error('[MesBoutiques] Erreur Supabase création sous-boutique:', insertErr);
        return {
          success: false,
          error: `Échec création sur Supabase: ${insertErr.message}`,
        };
      }

      try {
        await supabase.from('patrons').upsert({
          id: subId,
          nom: mainPatron.nom,
          nom_boutique: finalNom,
          pin_hash: mainPatron.pin_hash,
          pin_code: mainPatron.pin_code || mainPatron.code_pin,
          code_pin: mainPatron.pin_code || mainPatron.code_pin,
          telephone: mainPatron.telephone || '',
          subscription_status: inheritedPlan,
          solde: 0,
          referred_by: null,
          date_inscription: mainPatron.date_inscription || mainPatron.created_at || nowIso,
          is_active: true,
          created_at: nowIso,
        } as any, { onConflict: 'id' });
      } catch {}
    }

    const subPatron: Patron = {
      ...mainPatron,
      id: subId,
      nom_boutique: finalNom,
      parentId: mainStoreId,
      ownerId: mainStoreId,
      patron_id: mainStoreId,
      type: 'SUB',
      subscription_status: inheritedPlan,
      current_plan: inheritedPlan,
      isProActive: isProPlan,
      has_paid_annuel: isAnnual,
      subscription_end_date: subSubEnd,
      abonnement_expire: subSubEnd,
      maxBoutiques: maxAllowed,
      created_at: nowIso,
    };

    // 2. Sauvegarde locale dans Dexie seulement après succès
    await db.patrons.put(subPatron);
    await queueSyncItem('patrons', 'insert', subId, subPatron);

    return { success: true, boutique: subPatron };
  } catch (err: any) {
    console.error('[MesBoutiques] Erreur createSubBoutique:', err);
    return { success: false, error: err?.message || 'Erreur lors de la création' };
  }
}

/**
 * SUPPRESSION D'UNE SOUS-BOUTIQUE
 */
export async function deleteSubBoutique(
  subStoreId: string,
  mainStoreId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    if (subStoreId === mainStoreId) {
      return { success: false, error: 'Impossible de supprimer la boutique principale.' };
    }

    // Supprimer de Dexie
    await db.patrons.delete(subStoreId);
    await db.produits.where('patron_id').equals(subStoreId).delete();
    await db.employes.where('patron_id').equals(subStoreId).delete();
    await db.ventes.where('patron_id').equals(subStoreId).delete();
    await db.depenses.where('patron_id').equals(subStoreId).delete();
    await db.credits.where('patron_id').equals(subStoreId).delete();

    // Si l'appareil était verrouillé sur cette boutique, on déverrouille
    const devId = typeof window !== 'undefined' ? localStorage.getItem('deviceStoreId') : null;
    if (devId === subStoreId) {
      clearDeviceStore();
    }

    try {
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        await supabase.from('boutiques').delete().eq('id', subStoreId);
        await supabase.from('patrons').delete().eq('id', subStoreId);
      }
    } catch {}

    await queueSyncItem('patrons', 'delete', subStoreId, {});

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur suppression' };
  }
}

/**
 * GESTION DU VERROUILLAGE D'APPAREIL (LocalStorage)
 */
export function getDeviceStoreInfo(): {
  storeId: string | null;
  storeName: string | null;
  isLocked: boolean;
} {
  if (typeof window === 'undefined' && typeof localStorage === 'undefined') {
    return { storeId: null, storeName: null, isLocked: false };
  }
  const storeId = typeof localStorage !== 'undefined' ? localStorage.getItem('deviceStoreId') : null;
  const storeName = typeof localStorage !== 'undefined' ? localStorage.getItem('deviceStoreName') : null;
  return {
    storeId,
    storeName,
    isLocked: Boolean(storeId),
  };
}

export function setDeviceStore(storeId: string, storeName: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem('deviceStoreId', storeId);
  localStorage.setItem('deviceStoreName', storeName);
}

export function clearDeviceStore(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem('deviceStoreId');
  localStorage.removeItem('deviceStoreName');
}

/**
 * Vérification du code PIN patron pour déverrouiller ou changer de boutique
 */
export async function verifyPatronPin(enteredPin: string, patron: Patron): Promise<boolean> {
  const cleanPin = enteredPin.trim();
  const clearPin = (patron.pin_code || patron.code_pin || '').trim();

  if (clearPin && cleanPin === clearPin) return true;
  if (patron.pin_hash) {
    const ok = await verifyPin(cleanPin, patron.pin_hash);
    if (ok) return true;
  }
  return false;
}
