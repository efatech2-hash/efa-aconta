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

    console.log('[Ambassadeur] RPC reward_referral_bonus retour complet:', {
      target_filleul_id: mainFilleulId,
      data,
      error,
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

    console.log('[Ambassadeur] RPC unlock_pending_referral_bonuses retour complet:', {
      p_parrain_id: mainParrainId,
      data,
      error,
    });

    if (error) {
      console.error('[Ambassadeur] Erreur RPC unlock_pending_referral_bonuses:', error);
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

    if (error) {
      console.warn('[Ambassadeur] Note lecture referrals:', error.message);
    }

    const byFilleul = new Map<string, CentralReferralRow>();
    if (!error && Array.isArray(data)) {
      for (const r of data as CentralReferralRow[]) {
        const key = r.filleul_id || r.id;
        if (!key) continue;
        byFilleul.set(key, { ...r });
      }
    }

    try {
      const { data: parrData, error: parrErr } = await supabase
        .from('parrainage')
        .select('*')
        .order('date_inscription', { ascending: false });

      if (parrErr) {
        console.warn('[Ambassadeur] Note lecture parrainage:', parrErr.message);
      }

      if (Array.isArray(parrData)) {
        for (const p of parrData) {
          const fid = p.filleul_id || p.boutique_id || p.id;
          if (!fid) continue;
          const pStatus: CentralReferralRow['status'] =
            p.status === 'valide' || p.status === 'paid'
              ? 'paid'
              : p.status === 'en_attente_parrain'
              ? 'awaiting_parrain_annual'
              : 'pending';
          const existing = byFilleul.get(fid);
          if (!existing) {
            byFilleul.set(fid, {
              id: p.id,
              parrain_id: p.parrain_id,
              filleul_id: fid,
              parrain_code: p.lien_code,
              filleul_nom: p.filleul_nom || 'Filleul',
              filleul_plan: 'essai',
              status: pStatus,
              reward_given: pStatus === 'paid',
              created_at: p.date_inscription || new Date().toISOString(),
              reward_date: p.date_abo_1an,
            });
          } else if (pStatus === 'paid' && existing.status !== 'paid') {
            existing.status = 'paid';
            existing.reward_given = true;
            existing.reward_date = existing.reward_date || p.date_abo_1an;
          } else if (pStatus === 'awaiting_parrain_annual' && existing.status === 'pending') {
            existing.status = 'awaiting_parrain_annual';
          }
        }
      }
    } catch {}

    const rows = Array.from(byFilleul.values());
    const filleulIds = rows.map((r) => r.filleul_id).filter(Boolean);

    if (filleulIds.length > 0) {
      try {
        const [{ data: liveBtqs }, { data: livePats }] = await Promise.all([
          supabase
            .from('boutiques')
            .select('id, nom_boutique, plan, last_payment_amount, has_paid_annuel, referral_bonus_given')
            .in('id', filleulIds),
          supabase
            .from('patrons')
            .select('id, nom_boutique, subscription_status, has_paid_annuel, referral_bonus_given')
            .in('id', filleulIds),
        ]);

        const btqMap = new Map<string, any>();
        (liveBtqs || []).forEach((b: any) => btqMap.set(b.id, b));
        const patMap = new Map<string, any>();
        (livePats || []).forEach((p: any) => patMap.set(p.id, p));

        for (const row of rows) {
          const btq = btqMap.get(row.filleul_id);
          const pat = patMap.get(row.filleul_id);
          if (!btq && !pat) continue;
          const livePlan = btq?.plan || pat?.subscription_status || row.filleul_plan || 'essai';
          const merged = {
            id: row.filleul_id,
            nom_boutique: btq?.nom_boutique || pat?.nom_boutique || row.filleul_nom,
            plan: livePlan,
            forfait: livePlan,
            last_payment_amount: Number(btq?.last_payment_amount) || 0,
            has_paid_annuel: Boolean(btq?.has_paid_annuel || pat?.has_paid_annuel || row.status === 'awaiting_parrain_annual' || row.reward_given),
            referral_bonus_given: Boolean(row.reward_given || row.status === 'paid' || btq?.referral_bonus_given || pat?.referral_bonus_given),
          };
          const classified = classifyFilleul(merged);
          row.filleul_nom = merged.nom_boutique || row.filleul_nom;
          row.filleul_plan = classified.plan;
          if (classified.isBonusAwarded) {
            row.status = 'paid';
            row.reward_given = true;
          } else if (classified.isPendingAnnualReward) {
            row.status = 'awaiting_parrain_annual';
          }
        }
      } catch (enrichErr) {
        console.warn('[Ambassadeur] Erreur enrichissement live getReferralsListCentral:', enrichErr);
      }
    }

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
/**
 * Fusionne les métadonnées issues de `parrainage`/`referrals` avec le forfait RÉEL ACTUEL
 * présent dans `boutiques`/`patrons` afin de ne jamais rester figé sur "Essai".
 */
export function buildMergedFilleulInfo(params: {
  id: string;
  referralMeta?: {
    nom?: string;
    nom_boutique?: string;
    telephone?: string;
    created_at?: string;
    plan?: string;
    isRewarded?: boolean;
    isPendingAnnual?: boolean;
  };
  liveBoutique?: any;
  livePatron?: any;
}): FilleulInfo {
  const { id, referralMeta, liveBoutique, livePatron } = params;
  const btq = liveBoutique || null;
  const pat = livePatron || null;

  const livePlan = (btq?.plan || pat?.plan || pat?.forfait || pat?.subscription_status || '').toString().trim();
  const fallbackPlan = referralMeta?.plan || 'essai';
  const effectivePlan = livePlan || fallbackPlan;
  const effectiveAmount = Math.max(
    Number(btq?.last_payment_amount) || 0,
    Number(pat?.last_payment_amount) || 0,
    Number(pat?.prix) || 0
  );

  const isBonusAwarded = Boolean(
    referralMeta?.isRewarded ||
      btq?.referral_bonus_given === true ||
      pat?.referral_bonus_given === true
  );
  const hasPaidAnnual = Boolean(
    btq?.has_paid_annuel === true ||
      pat?.has_paid_annuel === true ||
      referralMeta?.isPendingAnnual === true ||
      isAnnualPlan(effectivePlan, effectiveAmount)
  );

  return classifyFilleul({
    id,
    proprietaire: btq?.proprietaire || pat?.nom || referralMeta?.nom || 'Commerçante',
    nom: pat?.nom || btq?.proprietaire || referralMeta?.nom || 'Commerçante',
    nom_boutique: btq?.nom_boutique || pat?.nom_boutique || referralMeta?.nom_boutique || 'Boutique',
    telephone: btq?.telephone || btq?.whatsapp_number || pat?.telephone || referralMeta?.telephone || '',
    created_at: btq?.created_at || pat?.created_at || referralMeta?.created_at,
    plan: effectivePlan,
    forfait: effectivePlan,
    last_payment_amount: effectiveAmount,
    referral_bonus_given: isBonusAwarded,
    has_paid_annuel: hasPaidAnnual,
  });
}

/**
 * Récupère la liste des filleuls d'un parrain donné depuis Supabase
 * en enrichissant TOUJOURS chaque filleul avec son forfait RÉEL ACTUEL dans `boutiques`/`patrons`.
 */
export async function getFilleulsForParrain(
  referralCode?: string | null,
  parrainId?: string | null
): Promise<FilleulInfo[]> {
  if (!referralCode && !parrainId) return [];
  const code = (referralCode || '').trim().toUpperCase();

  type MetaEntry = {
    nom?: string;
    nom_boutique?: string;
    telephone?: string;
    created_at?: string;
    plan?: string;
    isRewarded?: boolean;
    isPendingAnnual?: boolean;
  };
  const metaMap = new Map<string, MetaEntry>();
  const btqMap = new Map<string, any>();
  const patMap = new Map<string, any>();

  const ensureMeta = (fid: string): MetaEntry => {
    let entry = metaMap.get(fid);
    if (!entry) {
      entry = {};
      metaMap.set(fid, entry);
    }
    return entry;
  };

  // 1. Collecter les liens depuis la table "parrainage"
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
          if (!fid || String(fid).startsWith('btq_sub_')) continue;
          if (parrainId && fid === parrainId) continue;
          const m = ensureMeta(fid);
          m.nom = m.nom || p.filleul_nom || 'Commerçante';
          m.nom_boutique = m.nom_boutique || p.filleul_nom || 'Boutique';
          m.telephone = m.telephone || p.filleul_phone || '';
          m.created_at = m.created_at || p.date_inscription || p.date_parrainage || p.created_at;
          if (p.status === 'valide' || p.status === 'paid') m.isRewarded = true;
          if (p.status === 'en_attente_parrain') m.isPendingAnnual = true;
        }
      }
    }
  } catch (e) {}

  // 2. Collecter les liens depuis la table centrale "referrals"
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
          const fid = r.filleul_id;
          if (!fid || String(fid).startsWith('btq_sub_')) continue;
          if (parrainId && fid === parrainId) continue;
          const m = ensureMeta(fid);
          m.nom = m.nom || r.filleul_nom || 'Commerçante';
          m.nom_boutique = m.nom_boutique || r.filleul_nom || 'Boutique';
          m.created_at = m.created_at || r.created_at;
          m.plan = m.plan || r.filleul_plan;
          if (r.status === 'paid' || r.reward_given === true) m.isRewarded = true;
          if (r.status === 'awaiting_parrain_annual') m.isPendingAnnual = true;
        }
      }
    } catch (e) {}
  }

  // 3. Collecter depuis la table centrale "boutiques" (forfait réel actuel)
  if (code) {
    try {
      const { data: btqs, error: btqErr } = await supabase
        .from('boutiques')
        .select('*')
        .or(`referred_by_code.eq.${code},referred_by.eq.${code}`);

      if (!btqErr && Array.isArray(btqs)) {
        for (const b of btqs) {
          if (!b?.id || String(b.id).startsWith('btq_sub_')) continue;
          if (parrainId && b.id === parrainId) continue;
          btqMap.set(b.id, b);
          ensureMeta(b.id);
        }
      }
    } catch (e) {}
  }

  // 4. Collecter depuis la table "patrons" (forfait réel actuel)
  if (code) {
    try {
      const { data: patrons, error: patErr } = await supabase
        .from('patrons')
        .select('*')
        .eq('referred_by', code);

      if (!patErr && Array.isArray(patrons)) {
        for (const p of patrons) {
          if (!p?.id || String(p.id).startsWith('btq_sub_')) continue;
          if (parrainId && p.id === parrainId) continue;
          patMap.set(p.id, p);
          ensureMeta(p.id);
        }
      }
    } catch (e) {}
  }

  // 5. CRITIQUE : Pour TOUS les filleuls connus via parrainage/referrals,
  //    aller lire leur état LIVE dans boutiques & patrons (ne jamais rester figé sur "Essai" !)
  const missingBtqIds = Array.from(metaMap.keys()).filter((id) => !btqMap.has(id));
  const missingPatIds = Array.from(metaMap.keys()).filter((id) => !patMap.has(id));

  await Promise.all([
    missingBtqIds.length > 0
      ? (async () => {
          try {
            const { data, error } = await supabase
              .from('boutiques')
              .select('id, proprietaire, nom_boutique, telephone, whatsapp_number, created_at, plan, last_payment_amount, has_paid_annuel, referral_bonus_given')
              .in('id', missingBtqIds);
            if (error) {
              console.warn('[Ambassadeur] Erreur lecture live boutiques filleuls:', error);
            } else if (Array.isArray(data)) {
              for (const b of data) btqMap.set(b.id, b);
            }
          } catch (err) {
            console.warn('[Ambassadeur] Exception lecture live boutiques filleuls:', err);
          }
        })()
      : Promise.resolve(),
    missingPatIds.length > 0
      ? (async () => {
          try {
            const { data, error } = await supabase
              .from('patrons')
              .select('id, nom, nom_boutique, telephone, created_at, subscription_status, has_paid_annuel, referral_bonus_given')
              .in('id', missingPatIds);
            if (error) {
              console.warn('[Ambassadeur] Erreur lecture live patrons filleuls:', error);
            } else if (Array.isArray(data)) {
              for (const p of data) patMap.set(p.id, p);
            }
          } catch (err) {
            console.warn('[Ambassadeur] Exception lecture live patrons filleuls:', err);
          }
        })()
      : Promise.resolve(),
  ]);

  const results: FilleulInfo[] = [];
  for (const [fid, referralMeta] of metaMap.entries()) {
    results.push(
      buildMergedFilleulInfo({
        id: fid,
        referralMeta,
        liveBoutique: btqMap.get(fid),
        livePatron: patMap.get(fid),
      })
    );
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
