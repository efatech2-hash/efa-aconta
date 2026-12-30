import type { Patron, SubscriptionStatus } from './types';
import { db } from './db';
import { queueSyncItem } from './sync';
import { supabase } from './supabase';
import { getActiveBoutiqueId } from './deviceAuth';

export interface PlanLimits {
  name: string;
  maxArticles: number;
  maxEmployes: number;
  maxAppareils: number;
  maxBoutiques: number;
  hasVocal: boolean;
  hasOfficialInvoice: boolean;
  hasPrioritySupport: boolean;
  hasAdvancedExport: boolean;
}

export type EffectivePlan = 'essai' | 'populaire' | 'populaire_avance' | 'pro';

export interface OfficialPlanLimites {
  plan: EffectivePlan;
  name: string;
  maxArticles: number; // 7, 150, 400, 1000
  maxVendeurs: number; // 1, 5, 7, 15 (alias historique de maxEmployes)
  maxAppareils: number; // 1, 5, 6, 10
  maxBoutiques: number; // 1, 1, 2, 4
}

/**
 * Classifie une chaîne de plan / forfait et un montant historique de manière sûre.
 * RÈGLE CRITIQUE : 'populaire_avance' contient 'populaire', il DOIT toujours être testé AVANT 'populaire'.
 * Les anciens paiements Pro (25 000 / 50 000 / 90 000 F) restent classés 'pro' avec les nouvelles limites supérieures.
 */
export function classifyPlanString(
  rawPlan?: string | null,
  lastPaymentAmount?: number | null
): EffectivePlan {
  const p = (rawPlan || '').toLowerCase().trim();
  const amt = Number(lastPaymentAmount) || 0;

  if (
    p === 'populaire_avance' ||
    p.includes('populaire_avance') ||
    p.includes('pop_avance') ||
    p.includes('avancé') ||
    p.includes('avance') ||
    p.includes('33000') ||
    (amt === 33000 && !p.includes('pro')) ||
    (amt === 3000 && !p.includes('pro'))
  ) {
    return 'populaire_avance';
  }

  if (
    p === 'populaire' ||
    p.includes('populaire') ||
    p.includes('16500') ||
    p === 'payant' ||
    p.includes('prolonge') ||
    (amt === 16500 && !p.includes('pro'))
  ) {
    return 'populaire';
  }

  if (
    p === 'pro' ||
    p.startsWith('pro_') ||
    (p.includes('pro') && !p.includes('prolonge')) ||
    p.includes('50000') ||
    p.includes('90000') ||
    p.includes('73000') ||
    p.includes('6100') ||
    p.includes('6mois') ||
    p === 'suite_annuel' ||
    amt >= 50000 ||
    amt === 25000 ||
    amt === 73000 ||
    amt === 6100
  ) {
    return 'pro';
  }

  return 'essai';
}

/**
 * PLANS OFFICIELS EFA ACONTA - fonction unique getLimites(plan)
 * - ESSAI = 7 articles max, 1 employé max, 1 appareil, 1 boutique, 21 jours depuis date_inscription (INCHANGÉ)
 * - POPULAIRE = 150 articles max, 5 employés max, 5 appareils max, 1 seule boutique
 * - POPULAIRE AVANCÉ = 400 articles au total, 7 employés au total, 6 appareils max, 2 boutiques max
 * - BOUTIQUE PRO PREMIUM = 1 000 articles au total, 15 employés au total, 10 appareils max, 4 boutiques max
 */
export function getLimites(plan?: string | null): OfficialPlanLimites {
  const effective = classifyPlanString(plan);
  if (effective === 'populaire_avance') {
    return {
      plan: 'populaire_avance',
      name: 'Populaire Avancé (3 000 F/mois - 33 000 F/an)',
      maxArticles: 400,
      maxVendeurs: 7,
      maxAppareils: 6,
      maxBoutiques: 2,
    };
  }
  if (effective === 'populaire') {
    return {
      plan: 'populaire',
      name: 'Offre Populaire (1 500 F/mois - 16 500 F/an)',
      maxArticles: 150,
      maxVendeurs: 5,
      maxAppareils: 5,
      maxBoutiques: 1,
    };
  }
  if (effective === 'pro') {
    return {
      plan: 'pro',
      name: 'Boutique Pro Premium (6 100 F/mois - 73 000 F/an)',
      maxArticles: 1000,
      maxVendeurs: 15,
      maxAppareils: 10,
      maxBoutiques: 4,
    };
  }
  // ESSAI 0F/21j par défaut (INCHANGÉ)
  return {
    plan: 'essai',
    name: 'Essai Gratuit 21 Jours (0 F)',
    maxArticles: 7,
    maxVendeurs: 1,
    maxAppareils: 1,
    maxBoutiques: 1,
  };
}

export const PLAN_CONFIGS: Record<SubscriptionStatus, PlanLimits> = {
  trial: {
    name: 'Essai Gratuit 21 Jours',
    maxArticles: 7,
    maxEmployes: 1,
    maxAppareils: 1,
    maxBoutiques: 1,
    hasVocal: false,
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
  },
  free: {
    name: 'Gratuit Limité',
    maxArticles: 7,
    maxEmployes: 1,
    maxAppareils: 1,
    maxBoutiques: 1,
    hasVocal: false,
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
  },
  populaire: {
    name: 'Offre Populaire (1 500 F/mois - 16 500 F/an)',
    maxArticles: 150,
    maxEmployes: 5,
    maxAppareils: 5,
    maxBoutiques: 1,
    hasVocal: false, // BLOQUÉ en Populaire (Réservé Boutique Pro Premium)
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
  },
  populaire_avance: {
    name: 'Populaire Avancé (3 000 F/mois - 33 000 F/an)',
    maxArticles: 400,
    maxEmployes: 7,
    maxAppareils: 6,
    maxBoutiques: 2,
    hasVocal: false, // BLOQUÉ en Populaire Avancé (Réservé Boutique Pro Premium)
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
  },
  pro: {
    name: 'Boutique Pro Premium (6 100 F/mois - 73 000 F/an)',
    maxArticles: 1000,
    maxEmployes: 15,
    maxAppareils: 10,
    maxBoutiques: 4,
    hasVocal: true, // DÉBLOQUÉ uniquement en Boutique Pro Premium
    hasOfficialInvoice: true,
    hasPrioritySupport: true,
    hasAdvancedExport: true,
  },
  expired: {
    name: 'Essai Expiré',
    maxArticles: 0,
    maxEmployes: 0,
    maxAppareils: 0,
    maxBoutiques: 0,
    hasVocal: false,
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
  },
};

/**
 * Vérifie si le patron a l'offre Boutique Pro Premium active (exclut Populaire et Populaire Avancé!)
 */
export function isBoutiquePro(patron?: Patron | null): boolean {
  if (!patron) return false;
  const status = (patron.subscription_status || '').toLowerCase();
  const plan = (patron.current_plan || '').toLowerCase();
  const forfait = (patron.forfait || '').toLowerCase();
  const statut = (patron.statut || '').toLowerCase();
  if (
    status.includes('populaire') ||
    plan.includes('populaire') ||
    forfait.includes('populaire') ||
    status.includes('avance') ||
    plan.includes('avance') ||
    forfait.includes('avance') ||
    status.includes('prolonge') ||
    plan.includes('prolonge') ||
    forfait.includes('prolonge') ||
    forfait.includes('16500') ||
    forfait.includes('33000')
  ) {
    return false;
  }
  return (
    status === 'pro' ||
    status.startsWith('pro_') ||
    plan === 'pro' ||
    plan.startsWith('pro_') ||
    (forfait.includes('pro') && !forfait.includes('prolonge')) ||
    (statut.includes('pro') && !statut.includes('prolonge')) ||
    patron.isProActive === true ||
    patron.isSubOfPro === true
  );
}

/**
 * RÈGLE D'OR : Si une boutique du patron est PRO (nouveau ou ancien tarif 25k/50k/90k/6.1k/73k), TOUTES ses boutiques sont PRO
 * (Ne jamais confondre POPULAIRE 16500 ni POPULAIRE AVANCÉ 33000 avec PRO!)
 */
export async function isPatronOrAnyBoutiquePro(patron?: Patron | null): Promise<boolean> {
  if (!patron) return false;
  if (isBoutiquePro(patron)) return true;

  try {
    const ownerId = patron.parentId || patron.ownerId || (patron as any).patron_id || patron.id;
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orFilter = `id.eq.${ownerId},patron_id.eq.${ownerId}${patron.telephone ? `,telephone.eq.${patron.telephone}` : ''}`;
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
    console.warn('[isPatronOrAnyBoutiquePro] Erreur:', err);
  }
  return false;
}

/**
 * Détermine le forfait effectif du patron ('essai' | 'populaire' | 'populaire_avance' | 'pro')
 */
export async function getEffectivePlan(patron?: Patron | null): Promise<EffectivePlan> {
  if (!patron) return 'essai';
  const rawPlan = patron.subscription_status || patron.current_plan || patron.forfait || '';
  const direct = classifyPlanString(rawPlan, (patron as any).last_payment_amount);
  if (direct === 'populaire_avance') return 'populaire_avance';
  if (direct === 'populaire') return 'populaire';
  const isPro = await isPatronOrAnyBoutiquePro(patron);
  if (isPro) return 'pro';
  return 'essai';
}

/**
 * Retourne le plan effectif de manière synchrone à partir des champs du patron
 */
export function getEffectivePlanSync(patron?: Patron | null): EffectivePlan {
  if (!patron) return 'essai';
  const rawPlan = patron.subscription_status || patron.current_plan || patron.forfait || '';
  const direct = classifyPlanString(rawPlan, (patron as any).last_payment_amount);
  if (direct === 'populaire_avance') return 'populaire_avance';
  if (direct === 'populaire') return 'populaire';
  if (isBoutiquePro(patron) || patron.isProActive === true) return 'pro';
  return 'essai';
}

/**
 * Résout l'ID du patron principal (`ownerId`) et TOUS les IDs de ses boutiques (Principale + Boutique 2 + Boutique 3)
 */
export async function resolvePatronStoreIds(patron: Patron): Promise<{ ownerId: string; storeIds: string[] }> {
  let ownerId = patron.parentId || patron.ownerId || (patron as any).patron_id || patron.id;

  try {
    const localPatrons = await db.patrons.toArray();
    const selfLocal = localPatrons.find((p) => p.id === patron.id);
    if (selfLocal) {
      ownerId = selfLocal.parentId || selfLocal.ownerId || (selfLocal as any).patron_id || ownerId;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine && ownerId.startsWith('btq_sub_')) {
      try {
        const { data: selfRemote } = await supabase
          .from('boutiques')
          .select('id, patron_id')
          .eq('id', ownerId)
          .maybeSingle();
        if (selfRemote?.patron_id) {
          ownerId = selfRemote.patron_id;
        }
      } catch {}
    }

    const idSet = new Set<string>([ownerId, patron.id]);
    for (const lp of localPatrons) {
      if (
        lp.id === ownerId ||
        lp.parentId === ownerId ||
        lp.ownerId === ownerId ||
        (lp as any).patron_id === ownerId
      ) {
        idSet.add(lp.id);
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data: siblingStores } = await supabase
          .from('boutiques')
          .select('id, patron_id')
          .or(`id.eq.${ownerId},patron_id.eq.${ownerId}${patron.telephone ? `,telephone.eq.${patron.telephone}` : ''}`);
        if (Array.isArray(siblingStores)) {
          for (const s of siblingStores) {
            if (s.id) idSet.add(s.id);
          }
        }
      } catch {}
    }

    return { ownerId, storeIds: Array.from(idSet) };
  } catch {
    return { ownerId, storeIds: Array.from(new Set([ownerId, patron.id])) };
  }
}

/**
 * Compte uniquement les produits actifs de la boutique actuellement affichée (pour affichage inventaire local).
 * Pour les limites d'abonnement, utiliser TOUJOURS getTotalProductsCountByPatron(patron).
 */
export async function getActiveBoutiqueProductsCount(patron: Patron): Promise<number> {
  try {
    const activeBoutiqueId = getActiveBoutiqueId(patron) || patron.id;
    const isSub = activeBoutiqueId.startsWith('btq_sub_') || Boolean(patron.parentId);

    const localAll = await db.produits.toArray();
    const localActive = localAll.filter(
      (p) =>
        p.status !== 'deleted' &&
        p.is_deleted !== true &&
        (isSub
          ? p.boutique_id === activeBoutiqueId
          : p.boutique_id
          ? p.boutique_id === activeBoutiqueId
          : p.patron_id === activeBoutiqueId)
    );

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orFilter = isSub
        ? `boutique_id.eq.${activeBoutiqueId}`
        : `boutique_id.eq.${activeBoutiqueId},and(boutique_id.is.null,patron_id.eq.${activeBoutiqueId})`;

      const { data: remoteRows, error } = await supabase
        .from('produits')
        .select('id, status, is_deleted')
        .or(orFilter);

      if (!error && Array.isArray(remoteRows)) {
        const remoteActiveIds = new Set(
          remoteRows
            .filter((r: any) => r.status !== 'deleted' && r.is_deleted !== true)
            .map((r: any) => r.id)
        );
        for (const lp of localActive) {
          if (lp.synced === false) {
            remoteActiveIds.add(lp.id);
          }
        }
        return remoteActiveIds.size;
      }
    }

    return localActive.length;
  } catch (err) {
    console.warn('[getActiveBoutiqueProductsCount] Erreur:', err);
    return 0;
  }
}

/**
 * RÈGLE STRICTE : Les limites de produits sont par PATRON, partagées sur TOUTES ses boutiques.
 * Compte total = COUNT(*) dans produits WHERE patron_id = patron actuel (ou l'une de ses boutiques),
 * toutes boutiques confondues, hors produits supprimés (status = 'deleted' ou is_deleted = true).
 */
export async function getTotalProductsCountByPatron(patron: Patron): Promise<number> {
  try {
    const { ownerId, storeIds } = await resolvePatronStoreIds(patron);
    const localAll = await db.produits.toArray();
    const localActive = localAll.filter(
      (p) =>
        p.status !== 'deleted' &&
        p.is_deleted !== true &&
        (p.patron_id === ownerId ||
          storeIds.includes(p.patron_id || '') ||
          storeIds.includes(p.boutique_id || ''))
    );

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orClauses = [
        `patron_id.eq.${ownerId}`,
        ...storeIds.map((sid) => `boutique_id.eq.${sid}`),
        ...storeIds.filter((sid) => sid !== ownerId).map((sid) => `patron_id.eq.${sid}`),
      ];

      const { data: remoteRows, error } = await supabase
        .from('produits')
        .select('id, status, is_deleted')
        .or(orClauses.join(','));

      if (!error && Array.isArray(remoteRows)) {
        const activeIds = new Set<string>(
          remoteRows
            .filter((r: any) => r.status !== 'deleted' && r.is_deleted !== true)
            .map((r: any) => String(r.id))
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
    console.warn('[getTotalProductsCountByPatron] Erreur:', err);
    return 0;
  }
}

/**
 * Calcule le total d'employés / vendeurs actifs (hors supprimés) par patron_id,
 * toutes boutiques du patron confondues (Principale + Boutique 2 + Boutique 3).
 */
export async function getTotalEmployesCountByPatron(patron: Patron): Promise<number> {
  try {
    const { ownerId, storeIds } = await resolvePatronStoreIds(patron);
    const localAll = await db.employes.toArray();
    const localActive = localAll.filter(
      (e) =>
        e.status !== 'deleted' &&
        e.is_deleted !== true &&
        (e.patron_id === ownerId ||
          storeIds.includes(e.patron_id || '') ||
          storeIds.includes(e.boutique_id || ''))
    );

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const orClauses = [
        `patron_id.eq.${ownerId}`,
        ...storeIds.map((sid) => `boutique_id.eq.${sid}`),
        ...storeIds.filter((sid) => sid !== ownerId).map((sid) => `patron_id.eq.${sid}`),
      ];
      const { data: remoteEmps, error } = await supabase
        .from('employes')
        .select('id, status, is_deleted')
        .or(orClauses.join(','));

      if (!error && Array.isArray(remoteEmps)) {
        const activeIds = new Set<string>(
          remoteEmps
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
    console.warn('[getTotalEmployesCountByPatron] Erreur:', err);
    return 0;
  }
}

export function getArticleLimitMessage(plan: EffectivePlan): string {
  if (plan === 'populaire_avance') {
    return 'Limite atteinte (400 articles au total sur vos 2 boutiques), passez au forfait Boutique Pro Premium (1 000 articles).';
  }
  if (plan === 'populaire') {
    return 'Limite atteinte (150 articles), passez au forfait Populaire Avancé (400 articles) ou Boutique Pro Premium (1 000 articles).';
  }
  if (plan === 'pro') {
    return "Limite atteinte (1 000 articles au total pour l'abonnement Boutique Pro Premium).";
  }
  return 'Limite atteinte - Essai gratuit = 7 articles max. Passez à Populaire (150 articles).';
}

export function getEmployeLimitMessage(plan: EffectivePlan): string {
  if (plan === 'populaire_avance') {
    return 'Limite atteinte (7 employés au total sur vos 2 boutiques), passez au forfait Boutique Pro Premium (15 employés).';
  }
  if (plan === 'populaire') {
    return 'Limite atteinte (5 employés), passez au forfait Populaire Avancé (7 employés) ou Boutique Pro Premium (15 employés).';
  }
  if (plan === 'pro') {
    return "Limite atteinte (15 employés au total pour l'abonnement Boutique Pro Premium).";
  }
  return '1 employé max en essai gratuit. Passez à Populaire (5 employés), Populaire Avancé (7) ou Boutique Pro Premium (15).';
}

/**
 * VÉRIFICATION ASYNCHRONE DU QUOTA PRODUITS PARTAGÉ SUR TOUTES LES BOUTIQUES DU PATRON
 * Bloque dès que totalPatron >= maxArticles (sans jamais supprimer l'existant).
 */
export async function checkCanAddProduct(patron: Patron): Promise<{
  allowed: boolean;
  currentCount: number;
  maxLimit: number;
  plan: EffectivePlan;
  message?: string;
}> {
  const plan = await getEffectivePlan(patron);
  const limites = getLimites(plan);
  const currentCount = await getTotalProductsCountByPatron(patron);
  const allowed = currentCount < limites.maxArticles;

  return {
    allowed,
    currentCount,
    maxLimit: limites.maxArticles,
    plan,
    message: allowed ? undefined : getArticleLimitMessage(plan),
  };
}

/**
 * VÉRIFICATION ASYNCHRONE DU QUOTA EMPLOYÉS TOTAL PAR PATRON_ID (toutes boutiques confondues)
 */
export async function checkCanAddEmploye(patron: Patron): Promise<{
  allowed: boolean;
  currentCount: number;
  maxLimit: number;
  plan: EffectivePlan;
  message?: string;
}> {
  const plan = await getEffectivePlan(patron);
  const limites = getLimites(plan);
  const currentCount = await getTotalEmployesCountByPatron(patron);
  const allowed = currentCount < limites.maxVendeurs;

  return {
    allowed,
    currentCount,
    maxLimit: limites.maxVendeurs,
    plan,
    message: allowed ? undefined : getEmployeLimitMessage(plan),
  };
}

/**
 * Hook utilitaire pour obtenir l'abonnement actif
 */
export function useAbonnement(patron?: Patron | null) {
  const isPro = isBoutiquePro(patron);
  const plan = isPro ? 'pro' : (patron?.subscription_status || 'free');
  return {
    plan,
    isPro,
    canUseVoice: isPro,
  };
}

/**
 * Calcule la date de fin d'essai de 21 jours STRICTEMENT depuis patrons.date_inscription
 * (jamais depuis une boutique secondaire btq_sub_...).
 */
export function getTrialEndDateFromPatron(patron?: Patron | null): Date | null {
  if (!patron) return null;
  if (patron.date_inscription) {
    const start = new Date(patron.date_inscription);
    if (!isNaN(start.getTime())) {
      return new Date(start.getTime() + 21 * 24 * 60 * 60 * 1000);
    }
  }
  const isSub = patron.type === 'SUB' || Boolean(patron.parentId) || Boolean(patron.id?.startsWith('btq_sub_'));
  if (!isSub && (patron.trial_start_date || patron.created_at)) {
    const start = new Date(patron.trial_start_date || patron.created_at);
    if (!isNaN(start.getTime())) {
      return new Date(start.getTime() + 21 * 24 * 60 * 60 * 1000);
    }
  }
  if (patron.trial_end_date) {
    const end = new Date(patron.trial_end_date);
    if (!isNaN(end.getTime())) return end;
  }
  return null;
}

/**
 * Calcule si le patron est actuellement en période d'essai expirée
 */
export function isSubscriptionExpired(patron?: Patron | null): boolean {
  if (!patron) return false;
  // Si le patron est PRO actif
  if (isBoutiquePro(patron) || patron.isProActive === true) {
    const paidEnd = patron.subscription_end_date || patron.fin_abonnement || patron.abonnement_expire;
    if (paidEnd) {
      const end = new Date(paidEnd);
      if (!isNaN(end.getTime())) return new Date() > end;
    }
    return false;
  }
  // Si Populaire ou Populaire Avancé actif
  const status = (patron.subscription_status || patron.current_plan || patron.forfait || '').toLowerCase();
  if (
    status === 'populaire' ||
    status === 'populaire_avance' ||
    status.includes('populaire') ||
    status.includes('avance') ||
    status.includes('prolonge')
  ) {
    const paidEnd = patron.subscription_end_date || patron.fin_abonnement || patron.abonnement_expire;
    if (paidEnd) {
      const end = new Date(paidEnd);
      if (!isNaN(end.getTime())) return new Date() > end;
    }
    return false;
  }

  // Essai gratuit : 21 jours calculés depuis patrons.date_inscription
  const trialEnd = getTrialEndDateFromPatron(patron);
  if (trialEnd) {
    return new Date() > trialEnd;
  }

  if (patron.subscription_status === 'expired') return true;
  return false;
}

/**
 * Nombre de jours restants dans l'essai gratuit (21 jours depuis patrons.date_inscription)
 */
export function getRemainingTrialDays(patron?: Patron | null): number {
  const end = getTrialEndDateFromPatron(patron);
  if (!end) return 0;
  const now = new Date();
  const diffMs = end.getTime() - now.getTime();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

/**
 * Vérifie si le patron peut ajouter un nouvel article (calcul synchrone direct via getLimites)
 */
export function canAddArticle(patron: Patron | null | undefined, currentCount: number): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;
  const plan = getEffectivePlanSync(patron);
  const limites = getLimites(plan);
  return currentCount < limites.maxArticles;
}

/**
 * Informations détaillées sur la limite d'articles
 */
export function getArticleLimitInfo(patron: Patron | null | undefined, currentCount: number) {
  const plan = getEffectivePlanSync(patron);
  const limites = getLimites(plan);
  const max = limites.maxArticles;
  const isTrial = limites.plan === 'essai';
  const allowed = !isSubscriptionExpired(patron) && currentCount < max;
  const remaining = Math.max(0, max - currentCount);
  return {
    allowed,
    max,
    current: currentCount,
    remaining,
    isTrial,
    status: limites.plan,
    message: allowed
      ? `${remaining} articles restants (quota : ${currentCount}/${max})`
      : getArticleLimitMessage(limites.plan),
  };
}

/**
 * Vérifie si le patron peut ajouter un nouvel employé (synchrone via getLimites)
 */
export function canAddEmploye(patron: Patron | null | undefined, currentCount: number): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;
  const plan = getEffectivePlanSync(patron);
  const limites = getLimites(plan);
  return currentCount < limites.maxVendeurs;
}

/**
 * Alias officiel historique pour compatibilité
 */
export const canAddVendeur = canAddEmploye;

/**
 * Informations détaillées sur la limite d'employés
 */
export function getVendeurLimitInfo(patron: Patron | null | undefined, currentCount: number) {
  const plan = getEffectivePlanSync(patron);
  const limites = getLimites(plan);
  const max = limites.maxVendeurs;
  const isTrial = limites.plan === 'essai';
  const allowed = !isSubscriptionExpired(patron) && currentCount < max;
  const remaining = Math.max(0, max - currentCount);
  return {
    allowed,
    max,
    current: currentCount,
    remaining,
    isTrial,
    status: limites.plan,
    message: allowed
      ? `${remaining} employés restants (quota : ${currentCount}/${max})`
      : getEmployeLimitMessage(limites.plan),
  };
}

/**
 * Vérifie si le patron peut connecter un nouvel appareil
 */
export function canAddAppareil(patron: Patron | null | undefined, currentCount: number): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;

  const plan = getEffectivePlanSync(patron);
  const max = getLimites(plan).maxAppareils;
  return currentCount < max;
}

/**
 * Vérifie si le patron peut créer/gérer une nouvelle boutique distincte
 */
export function canAddBoutique(patron: Patron | null | undefined, currentCount: number): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;

  const plan = getEffectivePlanSync(patron);
  const max = getLimites(plan).maxBoutiques;
  return currentCount < max;
}

export type ProFeature =
  | 'multi_boutique'
  | 'official_invoice'
  | 'priority_support'
  | 'advanced_export'
  | 'vocal';

/**
 * Vérifie si le patron a accès à une fonctionnalité Pro donnée
 */
export function hasAccess(patron: Patron | null | undefined, feature: ProFeature): boolean {
  if (!patron) return false;
  if (isSubscriptionExpired(patron)) return false;

  const status: SubscriptionStatus = patron.subscription_status || 'trial';
  const config = PLAN_CONFIGS[status] || PLAN_CONFIGS.trial;

  switch (feature) {
    case 'multi_boutique':
      return config.maxBoutiques > 1;
    case 'official_invoice':
      return config.hasOfficialInvoice;
    case 'priority_support':
      return config.hasPrioritySupport;
    case 'advanced_export':
      return config.hasAdvancedExport;
    case 'vocal':
      return config.hasVocal;
    default:
      return false;
  }
}

/**
 * Enregistre ou actualise l'appareil actuel dans la base locale et distante
 */
export async function registerCurrentDevice(patronId: string): Promise<{ success: boolean; currentCount: number; maxAllowed: number }> {
  try {
    let deviceId = localStorage.getItem('efa_device_id');
    if (!deviceId) {
      deviceId = 'dev_' + Math.random().toString(36).substring(2, 10);
      localStorage.setItem('efa_device_id', deviceId);
    }

    const patron = await db.patrons.get(patronId);
    const plan = patron?.subscription_status || 'trial';
    const config = PLAN_CONFIGS[plan] || PLAN_CONFIGS.trial;
    const maxAllowed = config.maxAppareils;

    const existingDevices = await db.appareils.where('patron_id').equals(patronId).toArray();
    const existing = existingDevices.find((d) => d.device_id === deviceId);

    const now = new Date().toISOString();
    const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'Appareil Web';
    const deviceName = userAgent.includes('Android')
      ? 'Téléphone Android'
      : userAgent.includes('iPhone')
      ? 'Apple iPhone'
      : 'Ordinateur / Caisse';

    if (existing) {
      await db.appareils.update(existing.id, { last_active: now });
      return { success: true, currentCount: existingDevices.length, maxAllowed };
    }

    if (existingDevices.length >= maxAllowed) {
      return { success: false, currentCount: existingDevices.length, maxAllowed };
    }

    const newDevice = {
      id: `device_${patronId}_${deviceId}`,
      patron_id: patronId,
      device_id: deviceId,
      device_name: deviceName,
      last_active: now,
      created_at: now,
    };
    await db.appareils.put(newDevice);
    return { success: true, currentCount: existingDevices.length + 1, maxAllowed };
  } catch (err) {
    console.warn('Erreur registerCurrentDevice:', err);
    return { success: true, currentCount: 1, maxAllowed: 5 };
  }
}

/**
 * Récupère l'usage complet actuel du patron (articles, vendeurs, appareils, boutiques)
 */
export async function getSubscriptionUsage(patron: Patron | null | undefined) {
  if (!patron) return null;

  const effPlan = await getEffectivePlan(patron);
  const isExpired = isSubscriptionExpired(patron);
  const plan: SubscriptionStatus = isExpired
    ? 'expired'
    : effPlan === 'pro'
    ? 'pro'
    : effPlan === 'populaire_avance'
    ? 'populaire_avance'
    : effPlan === 'populaire'
    ? 'populaire'
    : (patron.subscription_status || 'trial');
  const config = PLAN_CONFIGS[plan] || PLAN_CONFIGS.trial;
  const limites = getLimites(effPlan);
  const mainStoreId = patron.parentId || patron.ownerId || (patron as any).patron_id || patron.id;

  const [articlesCount, employesCount, appareilsCount, boutiquesCount] = await Promise.all([
    getTotalProductsCountByPatron(patron),
    getTotalEmployesCountByPatron(patron),
    db.appareils.where('patron_id').equals(mainStoreId).count(),
    db.boutiques.where('patron_id').equals(mainStoreId).count(),
  ]);

  const activeBoutiques = Math.max(1, boutiquesCount);
  const activeAppareils = Math.max(1, appareilsCount);

  return {
    plan,
    planName: config.name,
    expiresAt: patron.subscription_end_date || getTrialEndDateFromPatron(patron)?.toISOString() || patron.trial_end_date,
    isExpired: isSubscriptionExpired(patron),
    articles: {
      used: articlesCount,
      max: limites.maxArticles,
      percent: Math.min(100, Math.round((articlesCount / Math.max(1, limites.maxArticles)) * 100)),
      isLimitReached: articlesCount >= limites.maxArticles,
    },
    employes: {
      used: employesCount,
      max: limites.maxVendeurs,
      percent: Math.min(100, Math.round((employesCount / Math.max(1, limites.maxVendeurs)) * 100)),
      isLimitReached: employesCount >= limites.maxVendeurs,
    },
    appareils: {
      used: activeAppareils,
      max: limites.maxAppareils,
      percent: Math.min(100, Math.round((activeAppareils / Math.max(1, limites.maxAppareils)) * 100)),
      isLimitReached: activeAppareils >= limites.maxAppareils,
    },
    boutiques: {
      used: activeBoutiques,
      max: limites.maxBoutiques,
      percent: Math.min(100, Math.round((activeBoutiques / Math.max(1, limites.maxBoutiques)) * 100)),
      isLimitReached: activeBoutiques >= limites.maxBoutiques,
    },
    features: {
      voix_efa: plan !== 'free' && plan !== 'expired',
      micro_vocal: config.hasVocal,
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: config.hasOfficialInvoice,
      export_comptable_avance: config.hasAdvancedExport,
      support_whatsapp_prioritaire: config.hasPrioritySupport,
      historique_illimite: plan === 'pro',
      sauvegarde_cloud_auto: plan !== 'free',
    },
  };
}

/**
 * Active instantanément un forfait (Populaire ou Pro) en DB locale + distante + synchronise les employés
 */
export async function activateSubscription(
  patron: Patron,
  newPlan: 'populaire' | 'populaire_avance' | 'pro',
  billingCycle: 'mensuel' | 'annuel' = 'mensuel'
): Promise<{ success: boolean; expiresAt: string; message: string }> {
  const daysToAdd = billingCycle === 'annuel' ? 365 : 30;
  const now = new Date();
  const expiresDate = new Date(now.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
  const expiresAt = expiresDate.toISOString();

  const config = PLAN_CONFIGS[newPlan];

  // 1. Mettre à jour l'objet patron en local Dexie
  const isPro = newPlan === 'pro';
  const isMultiStore = newPlan === 'pro' || newPlan === 'populaire_avance';

  await db.patrons.update(patron.id, {
    subscription_status: newPlan,
    current_plan: newPlan,
    subscription_end_date: expiresAt,
    abonnement_expire: expiresAt,
    isProActive: isPro,
    proExpiresAt: isPro ? expiresAt : patron.proExpiresAt,
    maxBoutiques: config.maxBoutiques,
    type: patron.type || 'MAIN',
  });

  // 2. Mettre à jour la table subscriptions en local
  const subRecord = {
    id: `sub_${patron.id}`,
    patron_id: patron.id,
    plan: newPlan,
    status: 'active' as const,
    limit_articles: config.maxArticles,
    limit_vendeurs: config.maxEmployes,
    limit_appareils: config.maxAppareils,
    limit_boutiques: config.maxBoutiques,
    features: {
      voix_efa: true,
      micro_vocal: config.hasVocal,
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: config.hasOfficialInvoice,
      export_comptable_avance: config.hasAdvancedExport,
      support_whatsapp_prioritaire: config.hasPrioritySupport,
      historique_illimite: newPlan === 'pro',
      sauvegarde_cloud_auto: true,
    },
    expires_at: expiresAt,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  };

  await db.subscriptions.put(subRecord);

  // 3. Queue sync
  await queueSyncItem('patrons', 'update', patron.id, {
    subscription_status: newPlan,
    current_plan: newPlan,
    subscription_end_date: expiresAt,
  });

  // 4. Synchroniser tous les employés
  await syncEmployeesSubscription(patron.id, newPlan);

  // 5. Tentative de sync directe avec Supabase table boutiques
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const isAnnual = billingCycle === 'annuel';
      const paymentAmount =
        newPlan === 'pro'
          ? isAnnual
            ? 73000
            : 6100
          : newPlan === 'populaire_avance'
          ? isAnnual
            ? 33000
            : 3000
          : isAnnual
          ? 16500
          : 1500;
      await supabase
        .from('boutiques')
        .update({
          plan: newPlan,
          status: 'active',
          is_active: true,
          has_paid_annuel: isAnnual,
          subscription_end_date: expiresAt,
          subscription_end: expiresAt,
          last_payment_amount: paymentAmount,
          updated_at: now.toISOString(),
        })
        .eq('id', patron.id);

      // Si multi-boutique (Pro ou Populaire Avancé), les sous-boutiques héritent du même plan et expiration
      if (isMultiStore) {
        await supabase
          .from('boutiques')
          .update({
            plan: newPlan,
            status: 'active',
            is_active: true,
            has_paid_annuel: isAnnual,
            subscription_end_date: expiresAt,
            subscription_end: expiresAt,
            updated_at: now.toISOString(),
          })
          .eq('patron_id', patron.id);
      }

      await supabase
        .from('patrons')
        .update({
          subscription_status: newPlan,
          current_plan: newPlan,
          subscription_end_date: expiresAt,
        })
        .eq('id', patron.id);
    }
  } catch (err) {
    console.warn('Sync distant abonnement différé:', err);
  }

  return {
    success: true,
    expiresAt,
    message: `Forfait ${config.name} activé avec succès jusqu'au ${expiresDate.toLocaleDateString('fr-FR')} !`,
  };
}

/**
 * Synchronise le statut de forfait du patron avec tous ses employés
 */
export async function syncEmployeesSubscription(
  patronId: string,
  plan: SubscriptionStatus
): Promise<void> {
  try {
    const employes = await db.employes.toArray();
    for (const emp of employes) {
      if (emp.subscription_status !== plan) {
        await db.employes.update(emp.id, { subscription_status: plan });
        await queueSyncItem('employes', 'update', emp.id, { subscription_status: plan });
      }
    }
  } catch (err) {
    console.warn('Erreur lors de la synchronisation du forfait des employés:', err);
  }
}


