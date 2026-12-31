import { supabase } from './supabase';
import { db } from './db';
import type { ReferralLogRecord } from './types';
import { safeSupabaseWrite, resolveMainPatronId } from './supabaseHelper';

/**
 * Génère un code de parrainage unique, propre et mémorisable
 * Format : EFA-XXXXX (ex: EFA-X7Y2Z)
 */
export function generateReferralCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans 0/O 1/I pour lisibilité
  let randomPart = '';
  for (let i = 0; i < 5; i++) {
    randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `EFA-${randomPart}`;
}

/**
 * Plans annuels strictement éligibles au bonus Ambassadeur +2 MOIS (+60 jours)
 */
export const ELIGIBLE_ANNUAL_PLANS = [
  'populaire_annuel',
  'populaire_avance_annuel',
  'pro_annuel',
  'boutique_pro_annuel',
  'suite_annuel',
];

/**
 * Vérifie si un forfait/montant correspond à une souscription ANNUELLE
 */
export function isAnnualPlan(plan?: string | null, amount?: number | null, durationDays?: number | null): boolean {
  if (!plan) return false;
  const p = plan.toLowerCase().trim();
  if (
    p.includes('6mois') ||
    p.includes('prolonge') ||
    p.includes('30j') ||
    p.includes('mensuel') ||
    amount === 50000 ||
    amount === 1500 ||
    amount === 3000 ||
    amount === 6100
  ) {
    return false;
  }
  if (ELIGIBLE_ANNUAL_PLANS.includes(p)) return true;
  if ((p === 'populaire' || p === 'populaire_avance' || p === 'pro') && durationDays && durationDays >= 365) return true;
  if (
    amount &&
    (amount === 16500 ||
      amount === 33000 ||
      amount === 73000 ||
      amount === 90000 ||
      (amount >= 16500 && (p.includes('annuel') || (durationDays && durationDays >= 360))))
  ) {
    return true;
  }
  return false;
}

export interface ReferralBonusResult {
  success: boolean;
  pending?: boolean;
  alreadyRewarded?: boolean;
  reason?: string;
  parrainNom?: string;
  parrainCode?: string;
  bonusDays?: number;
  preservedPlan?: string;
  parrainNewEnd?: string;
}

export interface UnlockPendingReferralsResult {
  success: boolean;
  unlockedCount: number;
  totalBonusDays: number;
  unlockedFilleuls: string[];
  reason?: string;
}

export interface PreservedParrainBonusPlan {
  newEndIso: string;
  preservedPlan: string;
  preservedSubStatus: 'trial' | 'populaire' | 'populaire_avance' | 'pro';
  isPro: boolean;
  isPopulaire: boolean;
  isPopulaireAvance?: boolean;
  baseEndIso: string;
}

/**
 * Calcule la nouvelle date (+60j) et PRÉSERVE strictement le forfait actif du parrain
 * (POPULAIRE reste POPULAIRE, PRO reste PRO — ne jamais repasser en essai 21j).
 */
export function computePreservedParrainBonusUpdate(params: {
  boutiquesRow?: Record<string, any> | null;
  patronsRow?: Record<string, any> | null;
  now?: Date;
}): PreservedParrainBonusPlan {
  const { boutiquesRow, patronsRow } = params;
  const now = params.now || new Date();

  const candidateEnds = [
    boutiquesRow?.subscription_end_date,
    boutiquesRow?.subscription_end,
    boutiquesRow?.fin_abonnement,
    patronsRow?.subscription_end_date,
    patronsRow?.subscription_end,
    patronsRow?.fin_abonnement,
    patronsRow?.abonnement_expire,
  ];

  let baseDate = now;
  for (const rawEnd of candidateEnds) {
    if (!rawEnd) continue;
    const d = new Date(rawEnd);
    if (!isNaN(d.getTime()) && d > baseDate) {
      baseDate = d;
    }
  }

  const newEnd = new Date(baseDate.getTime() + 60 * 24 * 60 * 60 * 1000);

  const planCandidates = [
    boutiquesRow?.plan,
    boutiquesRow?.forfait,
    patronsRow?.plan,
    patronsRow?.forfait,
    patronsRow?.subscription_status,
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);

  const rawMatchedPaid = planCandidates.find((p) => {
    const low = p.toLowerCase();
    return low !== 'essai' && low !== 'trial' && low !== 'expired';
  });

  const amountCandidates = [
    Number(boutiquesRow?.last_payment_amount) || 0,
    Number(patronsRow?.last_payment_amount) || 0,
  ];
  const maxAmt = Math.max(...amountCandidates, 0);

  const rawLower = (rawMatchedPaid || planCandidates[0] || '').toLowerCase();

  const isPopulaireAvance =
    rawLower.includes('populaire_avance') ||
    rawLower.includes('pop_avance') ||
    rawLower.includes('avance') ||
    rawLower.includes('avancé') ||
    rawLower.includes('33000') ||
    ((maxAmt === 33000 || maxAmt === 3000) && !rawLower.includes('pro'));

  let isPopulaire =
    !isPopulaireAvance &&
    (rawLower.includes('populaire') ||
      rawLower.includes('16500') ||
      rawLower.includes('prolonge') ||
      (maxAmt === 16500 && !rawLower.includes('pro')));

  let isPro =
    !isPopulaireAvance &&
    !isPopulaire &&
    (rawLower === 'pro' ||
      rawLower.startsWith('pro_') ||
      (rawLower.includes('pro') && !rawLower.includes('prolonge')) ||
      boutiquesRow?.isProActive === true ||
      patronsRow?.isProActive === true ||
      maxAmt >= 50000 ||
      maxAmt === 73000 ||
      maxAmt === 6100);

  if (!isPopulaireAvance && (rawLower.startsWith('pro_') || rawLower === 'pro')) {
    isPro = true;
    isPopulaire = false;
  }

  let preservedPlan = 'essai';
  let preservedSubStatus: 'trial' | 'populaire' | 'populaire_avance' | 'pro' = 'trial';

  if (isPopulaireAvance) {
    preservedPlan = 'populaire_avance';
    preservedSubStatus = 'populaire_avance';
  } else if (isPopulaire) {
    preservedPlan = rawMatchedPaid && rawMatchedPaid.toLowerCase().includes('populaire') ? rawMatchedPaid : 'populaire';
    preservedSubStatus = 'populaire';
  } else if (isPro) {
    preservedPlan = rawMatchedPaid && rawMatchedPaid.toLowerCase().includes('pro') && !rawMatchedPaid.toLowerCase().includes('prolonge')
      ? rawMatchedPaid
      : 'pro';
    preservedSubStatus = 'pro';
  }

  return {
    baseEndIso: baseDate.toISOString(),
    newEndIso: newEnd.toISOString(),
    preservedPlan,
    preservedSubStatus,
    isPro,
    isPopulaire,
    isPopulaireAvance,
  };
}

export interface CentralReferralRow {
  id: string;
  parrain_id: string;
  filleul_id: string;
  status: 'pending' | 'awaiting_parrain_annual' | 'paid';
  reward_given: boolean;
  parrain_code?: string;
  filleul_code?: string;
  parrain_nom?: string;
  filleul_nom?: string;
  filleul_plan?: string;
  reward_date?: string | null;
  created_at: string;
}

/**
 * FONCTION UNIQUE checkAndGiveReferralBonus(filleul)
 * Délègue STRICTEMENT au RPC atomique Postgres `reward_referral_bonus(target_filleul_id)`
 * (verrou FOR UPDATE, index UNIQUE filleul_id, Règle 1 Option A mise en attente si parrain
 * non abonné 1 an, préservation exacte du forfait du parrain dont populaire_avance,
 * +60 jours au parrain seul, 1 seule récompense à vie par filleul, 1 seul niveau).
 */
export async function checkAndGiveReferralBonus(filleul: {
  id: string;
  nom_boutique?: string;
  nom_personne?: string;
  nom?: string;
  plan?: string;
  forfait?: string;
  last_payment_amount?: number;
  prix?: number;
  duration_days?: number;
  referral_bonus_given?: boolean;
  referred_by?: string | null;
}): Promise<ReferralBonusResult> {
  try {
    // 0. RÈGLE PARRAINAGE : Uniquement pour le PATRON PRINCIPAL (jamais pour les boutiques secondaires btq_sub_...)
    if (!filleul.id || filleul.id.startsWith('btq_sub_')) {
      return { success: false, reason: 'Les boutiques secondaires ne déclenchent pas de bonus parrainage' };
    }

    const mainFilleulId = await resolveMainPatronId(filleul.id);
    if (!mainFilleulId || mainFilleulId !== filleul.id || mainFilleulId.startsWith('btq_sub_')) {
      return { success: false, reason: 'Le bonus parrainage ne s’applique qu’au patron principal (une seule fois)' };
    }

    // 1. Si le filleul a déjà déclenché son bonus, sortie immédiate
    if (filleul.referral_bonus_given === true) {
      return { success: false, alreadyRewarded: true, reason: 'Bonus déjà donné pour ce patron filleul' };
    }

    // 2. Seuls les plans ANNUELS (Populaire 1 an, Populaire Avancé 1 an, Pro 1 an) déclenchent
    const filleulPlan = filleul.plan || filleul.forfait || '';
    const paymentAmount = filleul.last_payment_amount || filleul.prix || 0;
    if (filleulPlan && !isAnnualPlan(filleulPlan, paymentAmount, filleul.duration_days)) {
      return {
        success: false,
        reason: `Plan ${filleulPlan} non éligible - Seul le paiement de 1 AN donne droit au bonus +60 jours au parrain`,
      };
    }

    // 3. Appel UNIQUE au RPC atomique Postgres (source de vérité unique)
    const { data, error } = await supabase.rpc('reward_referral_bonus', {
      target_filleul_id: mainFilleulId,
    });

    if (error) {
      console.error('[Ambassadeur] Erreur RPC reward_referral_bonus:', error);
      return { success: false, reason: error.message || 'Erreur RPC reward_referral_bonus' };
    }

    const res: any = typeof data === 'string' ? JSON.parse(data) : (data || {});

    if (res.success === true) {
      // Synchroniser le cache Dexie local si le parrain est présent sur cet appareil
      if (res.parrain_id && res.parrain_new_end) {
        try {
          const localParrain = await db.patrons.get(res.parrain_id);
          if (localParrain) {
            const subStatus = res.preserved_sub_status || localParrain.subscription_status;
            await db.patrons.update(res.parrain_id, {
              subscription_end_date: res.parrain_new_end,
              abonnement_expire: res.parrain_new_end,
              fin_abonnement: res.parrain_new_end,
              subscription_status: subStatus,
              current_plan: subStatus,
              forfait: res.preserved_plan || localParrain.forfait,
              isProActive: subStatus === 'pro',
              statut: 'ACTIF',
            });
          }
        } catch {}
      }

      return {
        success: true,
        pending: false,
        alreadyRewarded: false,
        parrainNom: res.parrain_nom || 'Parrain',
        parrainCode: res.parrain_code || undefined,
        bonusDays: Number(res.bonus_days) || 60,
        preservedPlan: res.preserved_plan || undefined,
        parrainNewEnd: res.parrain_new_end || undefined,
      };
    }

    return {
      success: false,
      pending: Boolean(res.pending),
      alreadyRewarded: Boolean(res.already_rewarded),
      parrainNom: res.parrain_nom || undefined,
      parrainCode: res.parrain_code || undefined,
      reason: res.reason || res.error || 'Bonus parrainage non déclenché',
    };
  } catch (error: any) {
    console.error('[Ambassadeur] Erreur checkAndGiveReferralBonus:', error);
    return { success: false, reason: error?.message || 'Erreur inattendue' };
  }
}

/**
 * Débloque automatiquement les récompenses en attente (Option A) dès qu'un parrain
 * passe lui-même en abonnement 1 AN payé (Populaire 1 an, Populaire Avancé 1 an, Pro 1 an).
 */
export async function unlockPendingReferralBonuses(parrainId: string): Promise<UnlockPendingReferralsResult> {
  try {
    if (!parrainId || parrainId.startsWith('btq_sub_')) {
      return { success: false, unlockedCount: 0, totalBonusDays: 0, unlockedFilleuls: [] };
    }
    const mainParrainId = await resolveMainPatronId(parrainId);
    if (!mainParrainId || mainParrainId.startsWith('btq_sub_')) {
      return { success: false, unlockedCount: 0, totalBonusDays: 0, unlockedFilleuls: [] };
    }

    const { data, error } = await supabase.rpc('unlock_pending_referral_bonuses', {
      p_parrain_id: mainParrainId,
    });

    if (error) {
      console.warn('[Ambassadeur] Erreur RPC unlock_pending_referral_bonuses:', error);
      return {
        success: false,
        unlockedCount: 0,
        totalBonusDays: 0,
        unlockedFilleuls: [],
        reason: error.message,
      };
    }

    const res: any = typeof data === 'string' ? JSON.parse(data) : (data || {});
    return {
      success: Boolean(res.success),
      unlockedCount: Number(res.unlocked_count) || 0,
      totalBonusDays: Number(res.total_bonus_days) || 0,
      unlockedFilleuls: Array.isArray(res.unlocked_filleuls) ? res.unlocked_filleuls : [],
      reason: res.reason,
    };
  } catch (err: any) {
    console.warn('[Ambassadeur] Exception unlockPendingReferralBonuses:', err);
    return {
      success: false,
      unlockedCount: 0,
      totalBonusDays: 0,
      unlockedFilleuls: [],
      reason: err?.message,
    };
  }
}

/**
 * Récupère le nombre total de parrainages validés (payés 1 an, bonus accordé)
 * 100% Supabase
 */
export async function getTotalAnnualReferralsCount(): Promise<number> {
  try {
    const { count, error } = await supabase
      .from('referrals')
      .select('*', { count: 'exact', head: true })
      .or('status.eq.paid,reward_given.eq.true');

    if (!error && typeof count === 'number') {
      return count;
    }
  } catch (e) {}

  try {
    const { count } = await supabase
      .from('boutiques')
      .select('*', { count: 'exact', head: true })
      .eq('has_paid_annuel', true);
    if (typeof count === 'number' && count > 0) return count;
  } catch (e) {}

  return 0;
}

/**
 * Récupère tous les enregistrements de parrainage pour le Super Admin
 * 100% Supabase
 */
export async function getReferralsListCentral(): Promise<CentralReferralRow[]> {
  try {
    const { data, error } = await supabase
      .from('referrals')
      .select('*')
      .order('created_at', { ascending: false });

    const rows: CentralReferralRow[] = (!error && Array.isArray(data)) ? [...data] : [];
    const seenIds = new Set(rows.map((r) => r.id));

    try {
      const { data: parrData } = await supabase
        .from('parrainage')
        .select('*')
        .order('date_inscription', { ascending: false });

      if (Array.isArray(parrData)) {
        for (const p of parrData) {
          if (!seenIds.has(p.id)) {
            rows.push({
              id: p.id,
              parrain_id: p.parrain_id,
              filleul_id: p.filleul_id || p.id,
              parrain_code: p.lien_code,
              filleul_nom: p.filleul_nom || 'Filleul',
              status: p.status === 'valide' ? 'paid' : p.status === 'en_attente_parrain' ? 'awaiting_parrain_annual' : 'pending',
              reward_given: p.status === 'valide',
              created_at: p.date_inscription || new Date().toISOString(),
              reward_date: p.date_abo_1an,
            });
            seenIds.add(p.id);
          }
        }
      }
    } catch {}

    return rows;
  } catch (e) {
    console.warn('[Ambassadeur] Erreur lecture referrals:', e);
  }
  return [];
}

export interface FilleulInfo {
  id: string;
  nom: string;
  nom_boutique: string;
  telephone?: string;
  created_at?: string;
  plan: string;
  statutText:
    | 'Essai'
    | 'Payé 30j (non éligible)'
    | 'Payé 6 mois (non éligible)'
    | 'Payé 1 AN (En attente du parrain ⏳)'
    | 'Payé 1 AN (Bonus +60j donné ✅)';
  isBonusAwarded: boolean;
  isPendingAnnualReward?: boolean;
}

/**
 * Récupère la liste des filleuls d'un parrain donné depuis Supabase
 * 100% Supabase (Zéro localStorage)
 */
export async function getFilleulsForParrain(
  referralCode?: string | null,
  parrainId?: string | null
): Promise<FilleulInfo[]> {
  if (!referralCode && !parrainId) return [];
  const code = (referralCode || '').trim().toUpperCase();

  const results: FilleulInfo[] = [];
  const visitedIds = new Set<string>();

  // 1. Chercher dans la table "parrainage" (date_inscription, parrain_id, filleul_id, boutique_id)
  try {
    const cond = [
      parrainId ? `parrain_id.eq.${parrainId}` : null,
      code ? `lien_code.eq.${code}` : null,
    ].filter(Boolean).join(',');

    if (cond) {
      const { data: parrData, error: parrErr } = await supabase
        .from('parrainage')
        .select('*')
        .or(cond);

      if (!parrErr && Array.isArray(parrData)) {
        for (const p of parrData) {
          const fid = p.filleul_id || p.boutique_id || p.id;
          if (!fid || visitedIds.has(fid)) continue;
          // Ignorer anciennes auto-lignes erronées (id === 'parr_' + parrainId)
          if (parrainId && fid === parrainId) continue;
          visitedIds.add(fid);
          const isBonus = p.status === 'valide' || p.status === 'paid';
          const isPendingAnnual = !isBonus && p.status === 'en_attente_parrain';
          results.push({
            id: fid,
            nom: p.filleul_nom || 'Commerçante',
            nom_boutique: p.filleul_nom || 'Boutique',
            telephone: p.filleul_phone || '',
            created_at: p.date_inscription || p.date_parrainage || p.created_at,
            plan: isBonus ? 'annuel' : isPendingAnnual ? 'annuel_attente' : 'essai',
            statutText: isBonus
              ? 'Payé 1 AN (Bonus +60j donné ✅)'
              : isPendingAnnual
              ? 'Payé 1 AN (En attente du parrain ⏳)'
              : 'Essai',
            isBonusAwarded: isBonus,
            isPendingAnnualReward: isPendingAnnual,
          });
        }
      }
    }
  } catch (e) {}

  // 2. Chercher dans la table centrale "referrals"
  if (code || parrainId) {
    try {
      const refCond = [
        code ? `parrain_code.eq.${code}` : null,
        parrainId ? `parrain_id.eq.${parrainId}` : null,
        code ? `parrain_id.eq.${code}` : null,
      ].filter(Boolean).join(',');

      const { data: refData, error: refErr } = await supabase
        .from('referrals')
        .select('*')
        .or(refCond);

      if (!refErr && Array.isArray(refData)) {
        for (const r of refData) {
          if (!r.filleul_id || visitedIds.has(r.filleul_id)) continue;
          visitedIds.add(r.filleul_id);
          const isBonus = r.status === 'paid' || r.reward_given === true;
          const isPendingAnnual = !isBonus && r.status === 'awaiting_parrain_annual';
          results.push({
            id: r.filleul_id,
            nom: r.filleul_nom || 'Commerçante',
            nom_boutique: r.filleul_nom || 'Boutique',
            telephone: '',
            created_at: r.created_at,
            plan: r.filleul_plan || 'essai',
            statutText: isBonus
              ? 'Payé 1 AN (Bonus +60j donné ✅)'
              : isPendingAnnual
              ? 'Payé 1 AN (En attente du parrain ⏳)'
              : 'Essai',
            isBonusAwarded: isBonus,
            isPendingAnnualReward: isPendingAnnual,
          });
        }
      }
    } catch (e) {}
  }

  // 3. Chercher dans la table centrale "boutiques"
  if (code) {
    try {
      const { data: btqs, error: btqErr } = await supabase
        .from('boutiques')
        .select('*')
        .or(`referred_by_code.eq.${code},referred_by.eq.${code}`);

      if (!btqErr && Array.isArray(btqs)) {
        for (const b of btqs) {
          if (!visitedIds.has(b.id)) {
            visitedIds.add(b.id);
            results.push(classifyFilleul(b));
          }
        }
      }
    } catch (e) {}
  }

  // 4. Compléter avec "patrons" (referred_by)
  if (code) {
    try {
      const { data: patrons, error: patErr } = await supabase
        .from('patrons')
        .select('*')
        .eq('referred_by', code);

      if (!patErr && Array.isArray(patrons)) {
        for (const p of patrons) {
          if (!visitedIds.has(p.id)) {
            visitedIds.add(p.id);
            results.push(classifyFilleul(p));
          }
        }
      }
    } catch (e) {}
  }

  return results;
}

export function classifyFilleul(p: any): FilleulInfo {
  const plan = (p.plan || p.forfait || 'essai').toLowerCase();
  const amount = Number(p.last_payment_amount) || Number(p.prix) || 0;
  const bonusGiven = p.referral_bonus_given === true;
  const hasPaidAnnual = p.has_paid_annuel === true || isAnnualPlan(plan, amount);

  let statutText: FilleulInfo['statutText'] = 'Essai';

  if (bonusGiven) {
    statutText = 'Payé 1 AN (Bonus +60j donné ✅)';
  } else if (hasPaidAnnual) {
    statutText = 'Payé 1 AN (En attente du parrain ⏳)';
  } else if (plan === 'pro_6mois' || plan.includes('6mois') || amount === 50000) {
    statutText = 'Payé 6 mois (non éligible)';
  } else if (
    plan.includes('mensuel') ||
    plan === 'mensuel_30j' ||
    plan === 'prolonge' ||
    amount === 1500 ||
    amount === 3000 ||
    amount === 6100
  ) {
    statutText = 'Payé 30j (non éligible)';
  } else {
    statutText = 'Essai';
  }

  return {
    id: p.id,
    nom: p.proprietaire || p.nom || 'Commerçante',
    nom_boutique: p.nom_boutique || p.nom_affichage || 'Boutique',
    telephone: p.telephone || p.phone_full || '',
    created_at: p.created_at,
    plan,
    statutText,
    isBonusAwarded: bonusGiven,
    isPendingAnnualReward: !bonusGiven && hasPaidAnnual,
  };
}
