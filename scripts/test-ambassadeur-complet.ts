import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  isAnnualPlan,
  classifyFilleul,
  buildMergedFilleulInfo,
  computePreservedParrainBonusUpdate,
} from '../src/lib/ambassadeur';

console.log('=== TEST SUITE : SYSTÈME AMBASSADEUR COMPLET (POPULAIRE AVANCÉ + OPTION A + ATOMICITÉ) ===');

// ---------------------------------------------------------------------------
// Simulateur fidèle à la machine à états atomique de la migration SQL
// 20261231_000014_referral_atomic_pending_and_unique.sql (verrous + index UNIQUE)
// ---------------------------------------------------------------------------
interface SimBoutique {
  id: string;
  patron_id?: string;
  nom_boutique: string;
  plan: string;
  subscription_status: 'trial' | 'populaire' | 'populaire_avance' | 'pro';
  subscription_end_date: string;
  last_payment_amount: number;
  has_paid_annuel: boolean;
  referral_bonus_given: boolean;
  referral_code?: string;
  referred_by?: string | null;
  bonus_days_earned: number;
  referrals_count: number;
}

interface SimReferralRow {
  id: string;
  parrain_id: string;
  filleul_id: string;
  status: 'pending' | 'awaiting_parrain_annual' | 'paid';
  reward_given: boolean;
  filleul_plan: string;
}

interface SimParrainageRow {
  id: string;
  parrain_id: string;
  filleul_id: string;
  status: 'en_attente' | 'en_attente_parrain' | 'valide';
  mois_gagnes: number;
  date_abo_1an: string | null;
}

function createAtomicReferralSimulator(nowIso: string) {
  const boutiques = new Map<string, SimBoutique>();
  const referrals = new Map<string, SimReferralRow>(); // UNIQUE(filleul_id)
  const parrainage = new Map<string, SimParrainageRow>(); // UNIQUE(filleul_id)
  const locks = new Set<string>();
  let queue: Promise<void> = Promise.resolve();

  function isPatronOnPaidAnnual(id: string): boolean {
    const b = boutiques.get(id);
    if (!b) return false;
    const plan = b.plan.toLowerCase().trim();
    const amt = b.last_payment_amount || 0;
    if (
      plan.includes('mensuel') ||
      plan.includes('30j') ||
      plan.includes('6mois') ||
      plan.includes('3mois') ||
      plan.includes('prolonge') ||
      ['essai', 'trial', 'expired', ''].includes(plan)
    ) {
      if (['', 'essai', 'trial'].includes(plan) && [16500, 33000, 73000, 90000].includes(amt)) return true;
      return false;
    }
    if ([1500, 3000, 6100, 50000].includes(amt) && !plan.includes('annuel')) return false;
    return (
      ['populaire_annuel', 'populaire_avance_annuel', 'pro_annuel', 'boutique_pro_annuel', 'suite_annuel'].includes(plan) ||
      plan.includes('annuel') ||
      [16500, 33000, 73000, 90000].includes(amt) ||
      b.has_paid_annuel
    );
  }

  // Protection DB one-way : has_paid_annuel ne repasse jamais de true -> false
  function updateBoutique(id: string, patch: Partial<SimBoutique>) {
    const b = boutiques.get(id);
    if (!b) throw new Error(`Boutique introuvable: ${id}`);
    const nextHasPaid = b.has_paid_annuel ? true : Boolean(patch.has_paid_annuel);
    boutiques.set(id, { ...b, ...patch, has_paid_annuel: nextHasPaid });
  }

  function withTx<T>(fn: () => T): Promise<T> {
    const run = queue.then(() => {
      // Micro-délai simulé via file sérialisée équivalent à SELECT ... FOR UPDATE
      assert.equal(locks.size, 0, 'Conflit de verrou impossible sous FOR UPDATE');
      locks.add('tx');
      try {
        return fn();
      } finally {
        locks.delete('tx');
      }
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function rewardReferralBonus(targetFilleulId: string) {
    return withTx(() => {
      if (!targetFilleulId || targetFilleulId.startsWith('btq_sub_')) {
        return { success: false, pending: false, already_rewarded: false, reason: 'Boutique secondaire' };
      }
      const f = boutiques.get(targetFilleulId);
      if (!f) return { success: false, pending: false, already_rewarded: false, reason: 'Filleul introuvable' };
      if (f.patron_id && f.patron_id !== targetFilleulId) {
        return { success: false, pending: false, already_rewarded: false, reason: 'Boutique secondaire' };
      }

      const refRow = referrals.get(targetFilleulId);
      const parrRow = parrainage.get(targetFilleulId);

      // Anti double récompense
      if (
        f.referral_bonus_given ||
        refRow?.reward_given ||
        refRow?.status === 'paid' ||
        parrRow?.status === 'valide' ||
        (parrRow && parrRow.mois_gagnes > 0)
      ) {
        return { success: false, pending: false, already_rewarded: true, reason: 'Déjà récompensé' };
      }

      // Résoudre le parrain direct (jamais le parrain du parrain)
      let parrainId = refRow?.parrain_id || parrRow?.parrain_id || null;
      if (!parrainId && f.referred_by) {
        for (const b of boutiques.values()) {
          if (b.referral_code === f.referred_by) {
            parrainId = b.patron_id && b.patron_id !== b.id ? b.patron_id : b.id;
            break;
          }
        }
      }
      if (!parrainId) {
        return { success: false, pending: false, already_rewarded: false, reason: 'Aucun parrain' };
      }
      if (parrainId === targetFilleulId) {
        return { success: false, pending: false, already_rewarded: false, reason: 'Auto-parrainage interdit' };
      }

      const parrain = boutiques.get(parrainId);
      if (!parrain) {
        return { success: false, pending: false, already_rewarded: false, reason: 'Parrain introuvable' };
      }

      // Règle 1 — Option A : si parrain pas encore en 1 an payé => mise en attente sans expiration
      if (!isPatronOnPaidAnnual(parrainId)) {
        updateBoutique(targetFilleulId, { has_paid_annuel: true });
        referrals.set(targetFilleulId, {
          id: refRow?.id || `ref_${targetFilleulId}`,
          parrain_id: parrainId,
          filleul_id: targetFilleulId,
          status: 'awaiting_parrain_annual',
          reward_given: false,
          filleul_plan: f.plan,
        });
        parrainage.set(targetFilleulId, {
          id: parrRow?.id || `parr_${targetFilleulId}`,
          parrain_id: parrainId,
          filleul_id: targetFilleulId,
          status: 'en_attente_parrain',
          mois_gagnes: 0,
          date_abo_1an: null,
        });
        return { success: false, pending: true, already_rewarded: false, parrain_id: parrainId, parrain_nom: parrain.nom_boutique };
      }

      // Parrain en 1 an payé => +60j en préservant exactement son forfait
      const preserved = computePreservedParrainBonusUpdate({
        boutiquesRow: {
          plan: parrain.plan,
          subscription_end_date: parrain.subscription_end_date,
          last_payment_amount: parrain.last_payment_amount,
        },
        patronsRow: {
          plan: parrain.plan,
          forfait: parrain.plan,
          subscription_status: parrain.subscription_status,
          subscription_end_date: parrain.subscription_end_date,
          last_payment_amount: parrain.last_payment_amount,
        },
        now: new Date(nowIso),
      });

      referrals.set(targetFilleulId, {
        id: refRow?.id || `ref_${targetFilleulId}`,
        parrain_id: parrainId,
        filleul_id: targetFilleulId,
        status: 'paid',
        reward_given: true,
        filleul_plan: f.plan,
      });
      parrainage.set(targetFilleulId, {
        id: parrRow?.id || `parr_${targetFilleulId}`,
        parrain_id: parrainId,
        filleul_id: targetFilleulId,
        status: 'valide',
        mois_gagnes: 2,
        date_abo_1an: nowIso,
      });

      const paidFilleuls = [...referrals.values()].filter((r) => r.parrain_id === parrainId && r.reward_given);
      const totalFilleuls = [...referrals.values()].filter((r) => r.parrain_id === parrainId);

      updateBoutique(parrainId, {
        plan: preserved.preservedPlan,
        subscription_status: preserved.preservedSubStatus,
        subscription_end_date: preserved.newEndIso,
        bonus_days_earned: paidFilleuls.length * 60,
        referrals_count: totalFilleuls.length,
      });
      updateBoutique(targetFilleulId, {
        has_paid_annuel: true,
        referral_bonus_given: true,
      });

      return {
        success: true,
        pending: false,
        already_rewarded: false,
        bonus_days: 60,
        parrain_id: parrainId,
        parrain_nom: parrain.nom_boutique,
        preserved_plan: preserved.preservedPlan,
        preserved_sub_status: preserved.preservedSubStatus,
        parrain_new_end: preserved.newEndIso,
      };
    });
  }

  async function unlockPendingReferralBonuses(parrainId: string) {
    if (!isPatronOnPaidAnnual(parrainId)) {
      return { success: false, unlocked_count: 0, total_bonus_days: 0, unlocked_filleuls: [] as string[] };
    }
    const pendingFilleulIds = [...referrals.values()]
      .filter((r) => r.parrain_id === parrainId && r.status === 'awaiting_parrain_annual' && !r.reward_given)
      .map((r) => r.filleul_id);

    const unlocked: string[] = [];
    for (const fid of pendingFilleulIds) {
      const res = await rewardReferralBonus(fid);
      if (res.success) unlocked.push(fid);
    }
    return {
      success: true,
      unlocked_count: unlocked.length,
      total_bonus_days: unlocked.length * 60,
      unlocked_filleuls: unlocked,
    };
  }

  return { boutiques, referrals, parrainage, updateBoutique, rewardReferralBonus, unlockPendingReferralBonuses };
}

async function runTests() {
  const fixedNow = '2026-12-31T10:00:00.000Z';
  const end365 = new Date(new Date(fixedNow).getTime() + 365 * 86400000).toISOString();
  const end30 = new Date(new Date(fixedNow).getTime() + 30 * 86400000).toISOString();

  // -------------------------------------------------------------------------
  // TEST 1 : Filleul Populaire Avancé 1 an + Parrain Populaire Avancé 1 an
  //          => +60 jours, plan EXACT préservé (jamais écrasé en "populaire")
  // -------------------------------------------------------------------------
  {
    assert.equal(isAnnualPlan('populaire_avance_annuel', 33000, 365), true);
    assert.equal(isAnnualPlan('populaire_avance', 33000, 365), true);
    assert.equal(isAnnualPlan('populaire_avance_mensuel', 3000, 30), false);
    assert.equal(isAnnualPlan('pro_mensuel', 6100, 30), false);
    assert.equal(isAnnualPlan('populaire_mensuel', 1500, 30), false);

    const sim = createAtomicReferralSimulator(fixedNow);
    sim.boutiques.set('parrain_pa', {
      id: 'parrain_pa',
      nom_boutique: 'Boutique Parrain Avancé',
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referral_code: 'EFA-PA001',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_pa', {
      id: 'filleul_pa',
      nom_boutique: 'Boutique Filleul Avancé',
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referred_by: 'EFA-PA001',
      bonus_days_earned: 0,
      referrals_count: 0,
    });

    const res = await sim.rewardReferralBonus('filleul_pa');
    assert.equal(res.success, true);
    assert.equal(res.bonus_days, 60);
    assert.equal(res.preserved_sub_status, 'populaire_avance', 'Populaire Avancé ne doit JAMAIS devenir simple populaire');
    assert.ok(res.preserved_plan?.includes('populaire_avance'), `Plan attendu populaire_avance*, reçu ${res.preserved_plan}`);

    const parrainAfter = sim.boutiques.get('parrain_pa')!;
    const filleulAfter = sim.boutiques.get('filleul_pa')!;
    const parrainDays = Math.round((new Date(parrainAfter.subscription_end_date).getTime() - new Date(fixedNow).getTime()) / 86400000);
    const filleulDays = Math.round((new Date(filleulAfter.subscription_end_date).getTime() - new Date(fixedNow).getTime()) / 86400000);
    assert.equal(parrainDays, 425, 'Parrain doit recevoir exactement +60j (365 + 60 = 425j)');
    assert.equal(filleulDays, 365, 'Filleul ne doit JAMAIS recevoir de jours bonus');
    assert.equal(parrainAfter.bonus_days_earned, 60);
    assert.equal(filleulAfter.referral_bonus_given, true);
    console.log('✅ TEST 1 PASS : Filleul Populaire Avancé 1 an + Parrain Populaire Avancé 1 an = +60j, plan exact préservé');
  }

  // -------------------------------------------------------------------------
  // TEST 2 : Filleul en 1 an + Parrain en mensuel => EN ATTENTE (Option A)
  //          Puis Parrain passe en 1 an => +60j débloqués UNE SEULE FOIS
  // -------------------------------------------------------------------------
  {
    const sim = createAtomicReferralSimulator(fixedNow);
    sim.boutiques.set('parrain_m', {
      id: 'parrain_m',
      nom_boutique: 'Boutique Mensuel',
      plan: 'populaire_avance_mensuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end30,
      last_payment_amount: 3000,
      has_paid_annuel: false,
      referral_bonus_given: false,
      referral_code: 'EFA-MENS1',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_1an', {
      id: 'filleul_1an',
      nom_boutique: 'Boutique Filleul 1 AN',
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referred_by: 'EFA-MENS1',
      bonus_days_earned: 0,
      referrals_count: 0,
    });

    const pendingRes = await sim.rewardReferralBonus('filleul_1an');
    assert.equal(pendingRes.success, false);
    assert.equal(pendingRes.pending, true, 'La récompense doit être mise en attente (Option A)');
    assert.equal(sim.referrals.get('filleul_1an')?.status, 'awaiting_parrain_annual');
    assert.equal(sim.parrainage.get('filleul_1an')?.status, 'en_attente_parrain');
    assert.equal(sim.boutiques.get('parrain_m')?.bonus_days_earned, 0, 'Aucun bonus versé tant que le parrain est mensuel');
    assert.equal(sim.boutiques.get('filleul_1an')?.referral_bonus_given, false);

    // classifyFilleul doit afficher en attente du parrain (et non bonus donné !)
    const pendingBadge = classifyFilleul(sim.boutiques.get('filleul_1an'));
    assert.equal(pendingBadge.statutText, 'Payé 1 AN (En attente du parrain ⏳)');
    assert.equal(pendingBadge.isPendingAnnualReward, true);
    assert.equal(pendingBadge.isBonusAwarded, false);

    // Parrain passe en abonnement 1 an payé => déblocage automatique !
    sim.updateBoutique('parrain_m', {
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
    });
    const unlock1 = await sim.unlockPendingReferralBonuses('parrain_m');
    assert.equal(unlock1.success, true);
    assert.equal(unlock1.unlocked_count, 1);
    assert.equal(unlock1.total_bonus_days, 60);
    assert.equal(sim.boutiques.get('parrain_m')?.bonus_days_earned, 60);
    assert.equal(sim.boutiques.get('parrain_m')?.subscription_status, 'populaire_avance');
    assert.equal(sim.boutiques.get('filleul_1an')?.referral_bonus_given, true);

    // Un 2e appel à unlock ne doit RIEN redébloquer
    const unlock2 = await sim.unlockPendingReferralBonuses('parrain_m');
    assert.equal(unlock2.unlocked_count, 0);
    assert.equal(sim.boutiques.get('parrain_m')?.bonus_days_earned, 60);

    // Garde-fou has_paid_annuel one-way : repasser en mensuel ne doit JAMAIS remettre has_paid_annuel à false
    sim.updateBoutique('parrain_m', { plan: 'populaire_avance_mensuel', last_payment_amount: 3000, has_paid_annuel: false });
    assert.equal(sim.boutiques.get('parrain_m')?.has_paid_annuel, true, 'has_paid_annuel ne doit jamais revenir à false');
    console.log('✅ TEST 2 PASS : Option A mise en attente + déblocage unique au passage 1 an + garde-fou has_paid_annuel');
  }

  // -------------------------------------------------------------------------
  // TEST 3 : Double validation SIMULTANÉE du même filleul => STRICTEMENT 1 bonus
  // -------------------------------------------------------------------------
  {
    const sim = createAtomicReferralSimulator(fixedNow);
    sim.boutiques.set('parrain_dbl', {
      id: 'parrain_dbl',
      nom_boutique: 'Parrain Pro',
      plan: 'pro_annuel',
      subscription_status: 'pro',
      subscription_end_date: end365,
      last_payment_amount: 73000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referral_code: 'EFA-DBL01',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_dbl', {
      id: 'filleul_dbl',
      nom_boutique: 'Filleul Double',
      plan: 'populaire_annuel',
      subscription_status: 'populaire',
      subscription_end_date: end365,
      last_payment_amount: 16500,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referred_by: 'EFA-DBL01',
      bonus_days_earned: 0,
      referrals_count: 0,
    });

    const [r1, r2, r3] = await Promise.all([
      sim.rewardReferralBonus('filleul_dbl'),
      sim.rewardReferralBonus('filleul_dbl'),
      sim.rewardReferralBonus('filleul_dbl'),
    ]);
    const wins = [r1, r2, r3].filter((r) => r.success);
    const already = [r1, r2, r3].filter((r) => r.already_rewarded);
    assert.equal(wins.length, 1, 'Strictement 1 seule validation simultanée doit réussir');
    assert.equal(already.length, 2, 'Les validations concurrentes suivantes doivent retourner already_rewarded');
    const parrainDays = Math.round(
      (new Date(sim.boutiques.get('parrain_dbl')!.subscription_end_date).getTime() - new Date(fixedNow).getTime()) / 86400000
    );
    assert.equal(parrainDays, 425, 'Parrain doit recevoir +60j une seule fois (jamais +120j ou +180j)');
    assert.equal(sim.boutiques.get('parrain_dbl')?.bonus_days_earned, 60);
    console.log('✅ TEST 3 PASS : Double/triple validation simultanée = strictement 1 seule récompense (+60j)');
  }

  // -------------------------------------------------------------------------
  // TEST 4 : Renouvellement annuel d'un filleul déjà récompensé => 0 nouveau bonus
  // -------------------------------------------------------------------------
  {
    const sim = createAtomicReferralSimulator(fixedNow);
    sim.boutiques.set('parrain_ren', {
      id: 'parrain_ren',
      nom_boutique: 'Parrain Renouvellement',
      plan: 'populaire_annuel',
      subscription_status: 'populaire',
      subscription_end_date: end365,
      last_payment_amount: 16500,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referral_code: 'EFA-REN01',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_ren', {
      id: 'filleul_ren',
      nom_boutique: 'Filleul Renouvelé',
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referred_by: 'EFA-REN01',
      bonus_days_earned: 0,
      referrals_count: 0,
    });

    const year1 = await sim.rewardReferralBonus('filleul_ren');
    assert.equal(year1.success, true);
    const endAfterYear1 = sim.boutiques.get('parrain_ren')!.subscription_end_date;

    // Renouvellement année 2
    const year2 = await sim.rewardReferralBonus('filleul_ren');
    assert.equal(year2.success, false);
    assert.equal(year2.already_rewarded, true);
    assert.equal(sim.boutiques.get('parrain_ren')!.subscription_end_date, endAfterYear1);
    assert.equal(sim.boutiques.get('parrain_ren')!.bonus_days_earned, 60);
    console.log('✅ TEST 4 PASS : Renouvellement annuel d’un filleul = aucun nouveau bonus');
  }

  // -------------------------------------------------------------------------
  // TEST 5 : Deuxième génération (filleul B du filleul A du parrain P)
  //          => A reçoit +60j sur B, P ne reçoit RIEN sur B (1 seul niveau)
  // -------------------------------------------------------------------------
  {
    const sim = createAtomicReferralSimulator(fixedNow);
    sim.boutiques.set('parrain_P', {
      id: 'parrain_P',
      nom_boutique: 'Grand-Parrain P',
      plan: 'pro_annuel',
      subscription_status: 'pro',
      subscription_end_date: end365,
      last_payment_amount: 73000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referral_code: 'EFA-P0001',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_A', {
      id: 'filleul_A',
      nom_boutique: 'Filleul A',
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referral_code: 'EFA-A0001',
      referred_by: 'EFA-P0001',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_B', {
      id: 'filleul_B',
      nom_boutique: 'Filleul B (2e gén)',
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
      referral_bonus_given: false,
      referred_by: 'EFA-A0001',
      bonus_days_earned: 0,
      referrals_count: 0,
    });

    const resA = await sim.rewardReferralBonus('filleul_A');
    assert.equal(resA.success, true);
    assert.equal(resA.parrain_id, 'parrain_P');
    const pDaysAfterA = Math.round((new Date(sim.boutiques.get('parrain_P')!.subscription_end_date).getTime() - new Date(fixedNow).getTime()) / 86400000);
    assert.equal(pDaysAfterA, 425);

    const resB = await sim.rewardReferralBonus('filleul_B');
    assert.equal(resB.success, true);
    assert.equal(resB.parrain_id, 'filleul_A', 'Seul le parrain direct A doit recevoir la récompense sur B');
    assert.equal(sim.boutiques.get('filleul_A')!.bonus_days_earned, 60);
    assert.equal(sim.boutiques.get('parrain_P')!.bonus_days_earned, 60, 'Grand-parrain P ne doit RIEN recevoir sur B');
    const pDaysAfterB = Math.round((new Date(sim.boutiques.get('parrain_P')!.subscription_end_date).getTime() - new Date(fixedNow).getTime()) / 86400000);
    assert.equal(pDaysAfterB, 425, 'Date de fin du grand-parrain P inchangée après B');
    console.log('✅ TEST 5 PASS : 2e génération = seul le parrain direct reçoit +60j');
  }

  // -------------------------------------------------------------------------
  // TEST 6 : Affichage mensuel dans classifyFilleul (3 000 F et 6 100 F)
  // -------------------------------------------------------------------------
  {
    const mPop = classifyFilleul({ id: 'm1', plan: 'populaire_mensuel', last_payment_amount: 1500, has_paid_annuel: false, referral_bonus_given: false });
    const mPA = classifyFilleul({ id: 'm2', plan: 'populaire_avance_mensuel', last_payment_amount: 3000, has_paid_annuel: false, referral_bonus_given: false });
    const mPA_amt = classifyFilleul({ id: 'm3', plan: 'populaire_avance', last_payment_amount: 3000, has_paid_annuel: false, referral_bonus_given: false });
    const mPro = classifyFilleul({ id: 'm4', plan: 'pro_mensuel', last_payment_amount: 6100, has_paid_annuel: false, referral_bonus_given: false });
    const mPro_amt = classifyFilleul({ id: 'm5', plan: 'pro', last_payment_amount: 6100, has_paid_annuel: false, referral_bonus_given: false });
    const sixM = classifyFilleul({ id: 'm6', plan: 'pro_6mois', last_payment_amount: 50000, has_paid_annuel: false, referral_bonus_given: false });
    const essai = classifyFilleul({ id: 'e1', plan: 'essai', last_payment_amount: 0, has_paid_annuel: false, referral_bonus_given: false });
    const done = classifyFilleul({ id: 'd1', plan: 'populaire_avance_annuel', last_payment_amount: 33000, has_paid_annuel: true, referral_bonus_given: true });

    for (const row of [mPop, mPA, mPA_amt, mPro, mPro_amt]) {
      assert.equal(row.statutText, 'Payé 30j (non éligible)', `${row.id} (${row.plan}) doit afficher Payé 30j (non éligible)`);
      assert.equal(row.isBonusAwarded, false);
      assert.equal(row.isPendingAnnualReward, false);
    }
    assert.equal(sixM.statutText, 'Payé 6 mois (non éligible)');
    assert.equal(essai.statutText, 'Essai');
    assert.equal(done.statutText, 'Payé 1 AN (Bonus +60j donné ✅)');
    assert.equal(done.isBonusAwarded, true);
    console.log('✅ TEST 6 PASS : classifyFilleul affiche Payé 30j (non éligible) pour 1 500 / 3 000 / 6 100 F');
  }

  // -------------------------------------------------------------------------
  // TEST 7 : Contrats statiques (source unique RPC, garde-fou UI, SQL non destructif)
  // -------------------------------------------------------------------------
  {
    const sqlSrc = fs.readFileSync('supabase/migrations/20261231_000014_referral_atomic_pending_and_unique.sql', 'utf8');
    assert.ok(sqlSrc.includes('uq_referrals_filleul_id') && sqlSrc.includes('uq_parrainage_filleul_id'), 'Index UNIQUE filleul_id manquants');
    assert.ok(sqlSrc.includes('FOR UPDATE'), 'Verrous FOR UPDATE manquants');
    assert.ok(sqlSrc.includes('RAISE EXCEPTION'), 'Vérification préalable anti-doublons manquante');
    assert.ok(!/\bDELETE\s+FROM\b/i.test(sqlSrc), 'Migration SQL ne doit JAMAIS supprimer de lignes');
    assert.ok(sqlSrc.includes('preserve_has_paid_annuel_flag'), 'Trigger one-way has_paid_annuel manquant');
    assert.ok(sqlSrc.includes('unlock_pending_referral_bonuses'), 'RPC unlock_pending_referral_bonuses manquant');
    assert.ok(
      sqlSrc.indexOf("p_raw_plan LIKE '%populaire_avance%'") < sqlSrc.indexOf("p_raw_plan LIKE '%populaire%'"),
      'populaire_avance doit être vérifié AVANT populaire'
    );
    const executableSql = sqlSrc
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    assert.ok(!/string_agg\(\s*id\s*,/i.test(executableSql), 'string_agg(id, ...) doit être casté en id::text');
    assert.ok(!/TRIM\(\s*filleul_id\s*\)/i.test(executableSql), 'TRIM(filleul_id) doit être casté en filleul_id::text');
    assert.ok(!/\bfilleul_id\s*\|\|/i.test(executableSql), 'filleul_id || doit être casté en filleul_id::text');
    assert.ok(
      executableSql.includes('string_agg(id::text,') &&
        executableSql.includes('TRIM(filleul_id::text)') &&
        executableSql.includes('gen_random_uuid()') &&
        executableSql.includes("v_ref_id_type = 'uuid'") &&
        executableSql.includes("v_parr_id_type = 'uuid'"),
      'Migration SQL doit gérer proprement les colonnes id/filleul_id en UUID comme en TEXT'
    );

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.ok(serverSrc.includes("supabase.rpc('reward_referral_bonus'"), 'server.ts doit déléguer à reward_referral_bonus');
    assert.ok(serverSrc.includes("supabase.rpc('unlock_pending_referral_bonuses'"), 'server.ts doit appeler unlock_pending_referral_bonuses');
    assert.ok(!serverSrc.includes('preservedSubStatus'), 'server.ts ne doit plus dupliquer le calcul inline');

    const ambSrc = fs.readFileSync('src/lib/ambassadeur.ts', 'utf8');
    assert.ok(ambSrc.includes("supabase.rpc('reward_referral_bonus'"), 'ambassadeur.ts doit déléguer à reward_referral_bonus');
    assert.ok(ambSrc.includes("supabase.rpc('unlock_pending_referral_bonuses'"), 'ambassadeur.ts doit exposer unlockPendingReferralBonuses');

    const adminSrc = fs.readFileSync('src/pages/EfaAdmin.tsx', 'utf8');
    assert.ok(!adminSrc.includes('has_paid_annuel: opts.isAnnuel'), 'EfaAdmin ne doit jamais écraser has_paid_annuel à false');
    assert.ok(adminSrc.includes('unlockPendingReferralBonuses'), 'EfaAdmin doit débloquer les récompenses en attente');

    const screenSrc = fs.readFileSync('src/components/AmbassadriceScreen.tsx', 'utf8');
    assert.ok(
      screenSrc.includes('récompense en attente, passe en abonnement 1 an pour débloquer tes 60 jours gratuits'),
      'AmbassadriceScreen doit afficher le message clair de récompense en attente'
    );
    assert.ok(
      screenSrc.includes('Payé 1 AN (En attente du parrain ⏳)'),
      'AmbassadriceScreen doit afficher le badge en attente'
    );
    assert.ok(
      screenSrc.includes('f.isBonusAwarded === true'),
      'AmbassadriceScreen ne doit compter que les bonus réellement attribués'
    );

    console.log('✅ TEST 7 PASS : Contrats statiques SQL, server.ts, ambassadeur.ts, EfaAdmin.tsx et AmbassadriceScreen.tsx validés');
  }

  // -------------------------------------------------------------------------
  // TEST 8 : Scénario réel post-déploiement (filleul figé en "attente"/"essai"
  //          dans parrainage/referrals, activé ensuite en mensuel puis 1 AN)
  // -------------------------------------------------------------------------
  {
    const sim = createAtomicReferralSimulator(fixedNow);

    // 1. Parrain démarré en mensuel, filleul inscrit via son lien (lignes figées à l'inscription)
    sim.boutiques.set('parrain_sync', {
      id: 'parrain_sync',
      nom_boutique: 'Boutique Parrain Sync',
      plan: 'populaire_avance_mensuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end30,
      last_payment_amount: 3000,
      has_paid_annuel: false,
      referral_bonus_given: false,
      referral_code: 'EFA-SYNC1',
      bonus_days_earned: 0,
      referrals_count: 1,
    });
    sim.boutiques.set('filleul_sync', {
      id: 'filleul_sync',
      nom_boutique: 'Boutique Filleul Sync',
      plan: 'essai',
      subscription_status: 'trial',
      subscription_end_date: end30,
      last_payment_amount: 0,
      has_paid_annuel: false,
      referral_bonus_given: false,
      referred_by: 'EFA-SYNC1',
      bonus_days_earned: 0,
      referrals_count: 0,
    });

    // Lignes créées à l'inscription : figées sur 'pending' / 'essai' / 'en_attente'
    const frozenRefMeta = {
      nom: 'Boutique Filleul Sync',
      nom_boutique: 'Boutique Filleul Sync',
      plan: 'essai',
      isRewarded: false,
      isPendingAnnual: false,
    };

    const atSignup = buildMergedFilleulInfo({
      id: 'filleul_sync',
      referralMeta: frozenRefMeta,
      liveBoutique: sim.boutiques.get('filleul_sync'),
      livePatron: null,
    });
    assert.equal(atSignup.statutText, 'Essai');

    // 2. Admin active le filleul en mensuel 3 000 F => l'écran Ambassadeur DOIT refléter live "Payé 30j (non éligible)"
    sim.updateBoutique('filleul_sync', {
      plan: 'populaire_avance_mensuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end30,
      last_payment_amount: 3000,
      has_paid_annuel: false,
    });
    const afterMonthly = buildMergedFilleulInfo({
      id: 'filleul_sync',
      referralMeta: frozenRefMeta, // volontairement toujours figé sur 'essai'
      liveBoutique: sim.boutiques.get('filleul_sync'),
      livePatron: null,
    });
    assert.equal(
      afterMonthly.statutText,
      'Payé 30j (non éligible)',
      'Le filleul activé en mensuel ne doit JAMAIS rester affiché Essai'
    );
    assert.equal(afterMonthly.isPendingAnnualReward, false);
    assert.equal(afterMonthly.isBonusAwarded, false);

    // 3. Admin active le filleul en 1 AN (33 000 F) alors que le parrain est toujours en mensuel
    sim.updateBoutique('filleul_sync', {
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
    });
    const pendRes = await sim.rewardReferralBonus('filleul_sync');
    assert.equal(pendRes.success, false);
    assert.equal(pendRes.pending, true);
    assert.equal(sim.boutiques.get('parrain_sync')?.bonus_days_earned, 0);

    const afterFilleulAnnual = buildMergedFilleulInfo({
      id: 'filleul_sync',
      referralMeta: { ...frozenRefMeta, isPendingAnnual: true },
      liveBoutique: sim.boutiques.get('filleul_sync'),
      livePatron: null,
    });
    assert.equal(afterFilleulAnnual.statutText, 'Payé 1 AN (En attente du parrain ⏳)');
    assert.equal(afterFilleulAnnual.isPendingAnnualReward, true);
    assert.equal(afterFilleulAnnual.isBonusAwarded, false);

    // 4. Vérification même sans flag meta isPendingAnnual (données live seules)
    const afterFilleulAnnualLiveOnly = buildMergedFilleulInfo({
      id: 'filleul_sync',
      referralMeta: frozenRefMeta,
      liveBoutique: sim.boutiques.get('filleul_sync'),
      livePatron: null,
    });
    assert.equal(afterFilleulAnnualLiveOnly.statutText, 'Payé 1 AN (En attente du parrain ⏳)');
    assert.equal(afterFilleulAnnualLiveOnly.isPendingAnnualReward, true);

    // 5. Parrain passe en 1 AN (populaire_avance_annuel) => +60j débloqués UNE SEULE FOIS, plan préservé
    sim.updateBoutique('parrain_sync', {
      plan: 'populaire_avance_annuel',
      subscription_status: 'populaire_avance',
      subscription_end_date: end365,
      last_payment_amount: 33000,
      has_paid_annuel: true,
    });
    const unlockFirst = await sim.unlockPendingReferralBonuses('parrain_sync');
    assert.equal(unlockFirst.success, true);
    assert.equal(unlockFirst.unlocked_count, 1);
    assert.equal(unlockFirst.total_bonus_days, 60);
    assert.equal(sim.boutiques.get('parrain_sync')?.bonus_days_earned, 60);
    assert.equal(sim.boutiques.get('parrain_sync')?.subscription_status, 'populaire_avance');

    const parrainEndDays = Math.round(
      (new Date(sim.boutiques.get('parrain_sync')!.subscription_end_date).getTime() - new Date(fixedNow).getTime()) / 86400000
    );
    assert.equal(parrainEndDays, 425, 'Parrain doit passer de 365j à 425j (+60j exactement)');

    const afterUnlock = buildMergedFilleulInfo({
      id: 'filleul_sync',
      referralMeta: frozenRefMeta,
      liveBoutique: sim.boutiques.get('filleul_sync'),
      livePatron: null,
    });
    assert.equal(afterUnlock.statutText, 'Payé 1 AN (Bonus +60j donné ✅)');
    assert.equal(afterUnlock.isBonusAwarded, true);
    assert.equal(afterUnlock.isPendingAnnualReward, false);

    // Idempotence : re-lancer reward ou unlock ne donne JAMAIS de doublon
    const retryReward = await sim.rewardReferralBonus('filleul_sync');
    assert.equal(retryReward.already_rewarded, true);
    const retryUnlock = await sim.unlockPendingReferralBonuses('parrain_sync');
    assert.equal(retryUnlock.unlocked_count, 0);
    assert.equal(sim.boutiques.get('parrain_sync')?.bonus_days_earned, 60);

    // 6. Contrats statiques anti-regression sur la synchronisation live & logs RPC
    const deviceAuthSrc = fs.readFileSync('src/lib/deviceAuth.ts', 'utf8');
    assert.ok(
      deviceAuthSrc.includes('id: generateUUID()') && !deviceAuthSrc.includes("id: 'parr_'"),
      'deviceAuth.ts doit insérer un UUID valide dans public.referrals (jamais parr_*)'
    );

    const ambSrc = fs.readFileSync('src/lib/ambassadeur.ts', 'utf8');
    assert.ok(
      ambSrc.includes('RPC reward_referral_bonus retour complet:') &&
        ambSrc.includes('RPC unlock_pending_referral_bonuses retour complet:'),
      'ambassadeur.ts doit journaliser le retour complet des RPC'
    );
    assert.ok(
      ambSrc.includes(".in('id', missingBtqIds)") &&
        ambSrc.includes(".in('id', missingPatIds)") &&
        ambSrc.includes(".in('id', filleulIds)"),
      'ambassadeur.ts doit enrichir les statuts filleuls en live depuis boutiques et patrons'
    );
    assert.ok(
      !ambSrc.includes('.catch(() => {})'),
      'ambassadeur.ts ne doit pas avaler silencieusement les erreurs Supabase avec .catch(() => {})'
    );

    const superAdminSrc = fs.readFileSync('src/components/SuperAdminScreen.tsx', 'utf8');
    assert.ok(
      superAdminSrc.includes('loadBoutiques(), loadReferrals()') &&
        superAdminSrc.includes('awaiting_parrain_annual') &&
        superAdminSrc.includes("from('parrainage')"),
      'SuperAdminScreen.tsx doit synchroniser parrainage + referrals et afficher awaiting_parrain_annual'
    );
    assert.ok(
      superAdminSrc.includes('bonusRes') && superAdminSrc.includes('unlockRes'),
      'SuperAdminScreen.tsx doit vérifier et journaliser les retours de bonus et déblocage'
    );

    const efaAdminSrc = fs.readFileSync('src/pages/EfaAdmin.tsx', 'utf8');
    assert.ok(
      efaAdminSrc.includes('ERREUR UPDATE patrons:') && efaAdminSrc.includes('ERREUR UPDATE boutiques:'),
      'EfaAdmin.tsx doit journaliser les erreurs de mise à jour'
    );

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.ok(
      serverSrc.includes('[Backend] RPC reward_referral_bonus retour complet:') &&
        serverSrc.includes('[Backend] RPC unlock_pending_referral_bonuses retour complet:'),
      'server.ts doit journaliser les retours complets des RPC'
    );

    console.log('✅ TEST 8 PASS : Sync live filleul (Essai -> Mensuel -> 1 AN attente -> +60j unique), UUID signup & logs RPC complets');
  }

  // -------------------------------------------------------------------------
  // TEST 9 : Contrat STRICT du schéma réel de production (information_schema)
  //          Empêche définitivement toute régression 42703 dans les RPC 000015
  // -------------------------------------------------------------------------
  {
    const PROD_SCHEMA = {
      boutiques: new Set([
        'id', 'nom_boutique', 'nom', 'proprietaire', 'patron_id', 'email', 'telephone',
        'referral_code', 'referred_by_code', 'subscription_end_date', 'subscription_end',
        'has_paid_annuel', 'is_active', 'last_payment_amount', 'plan', 'status',
        'created_at', 'updated_at', 'pin_code', 'whatsapp_number', 'whatsapp',
        'referred_by', 'solde', 'photo_profil', 'logo', 'photo_url', 'adresse', 'genre',
        'type_boutique', 'statut', 'adresse_boutique', 'referral_bonus_given',
        'bonus_days_earned', 'referrals_count',
      ]),
      parrainage: new Set([
        'id', 'parrain_id', 'filleul_id', 'lien_code', 'status', 'date_parrainage',
        'date_inscription', 'patron_id', 'code_parrainage', 'boutique_id', 'statut',
      ]),
      patrons: new Set([
        'id', 'nom', 'telephone', 'phone_country', 'phone_number', 'phone_full',
        'nom_boutique', 'pin_hash', 'pin_code', 'photo_url', 'genre', 'role',
        'trial_start_date', 'trial_end_date', 'subscription_status',
        'subscription_end_date', 'email', 'auto_logout_after_action', 'created_at',
        'auth_id', 'solde', 'adresse', 'photo_profil', 'referred_by', 'code_parrainage',
        'filleuls_count', 'photo_devanture', 'code_pin', 'pin', 'abonnement_expire',
        'abonnement_expire_le', 'date_inscription', 'bonus_days_earned', 'bonus_jours',
        'jours_bonus', 'is_active', 'has_paid_annuel', 'referral_bonus_given',
        'referrals_count',
      ]),
      referrals: new Set([
        'id', 'parrain_id', 'filleul_id', 'parrain_code', 'filleul_code',
        'status', 'reward_given', 'reward_date', 'created_at',
      ]),
    };

    const sql15Raw = fs.readFileSync(
      'supabase/migrations/20261231_000015_referral_align_real_prod_schema.sql',
      'utf8'
    );
    const sql15 = sql15Raw
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');

    // Non-destructif & zéro DDL sur les tables
    assert.ok(!/\bDELETE\s+FROM\b/i.test(sql15), '000015 ne doit contenir aucun DELETE FROM');
    assert.ok(!/\bALTER\s+TABLE\b/i.test(sql15), '000015 ne doit contenir aucun ALTER TABLE');
    assert.ok(!/\bDROP\s+(TABLE|COLUMN|INDEX|TRIGGER|FUNCTION)\b/i.test(sql15), '000015 ne doit contenir aucun DROP');

    // Option A, +60j, ordre populaire_avance AVANT populaire, verrou FOR UPDATE, guard profiles
    assert.ok(sql15.includes("INTERVAL '60 days'"), '000015 doit conserver +60 jours');
    assert.ok(
      sql15.indexOf("p_raw_plan LIKE '%populaire_avance%'") < sql15.indexOf("p_raw_plan LIKE '%populaire%'"),
      '000015 doit tester populaire_avance AVANT populaire'
    );
    assert.ok(sql15.includes('FOR UPDATE'), '000015 doit conserver FOR UPDATE');
    assert.ok(sql15.includes("to_regclass('public.profiles')"), '000015 doit protéger la mise à jour profiles');
    assert.ok(sql15.includes("to_jsonb(parr_row)") && sql15.includes("to_jsonb(p)->>'mois_gagnes'"), '000015 doit lire les champs optionnels via to_jsonb');

    // Vérifier chaque alias.colonne dans le SQL exécutable (hors littéraux entre quotes simples)
    const sqlNoStrings = sql15.replace(/'(?:''|[^'])*'/g, "''");
    const aliasToTable: Record<string, keyof typeof PROD_SCHEMA> = {
      btq: 'boutiques',
      btq_row: 'boutiques',
      f_btq: 'boutiques',
      v_parrain_btq_lookup: 'boutiques',
      pat: 'patrons',
      pat_row: 'patrons',
      f_pat: 'patrons',
      v_parrain_pat_lookup: 'patrons',
      ref_row: 'referrals',
      r: 'referrals',
      parr_row: 'parrainage',
      p: 'parrainage',
    };

    const checkedRefs: string[] = [];
    for (const [alias, table] of Object.entries(aliasToTable)) {
      const re = new RegExp(`\\b${alias}\\.([a-z_][a-z0-9_]*)\\b`, 'g');
      let m: RegExpExecArray | null;
      while ((m = re.exec(sqlNoStrings)) !== null) {
        const col = m[1];
        checkedRefs.push(`${alias}.${col} (${table})`);
        assert.ok(
          PROD_SCHEMA[table].has(col),
          `Colonne inexistante en production détectée dans 000015 : ${alias}.${col} (table public.${table})`
        );
      }
    }
    assert.ok(checkedRefs.length >= 25, `Au moins 25 références alias.colonne vérifiées (trouvé: ${checkedRefs.length})`);

    // Vérifier chaque colonne dans INSERT INTO public.<table> (<cols>)
    const insertRe = /INSERT\s+INTO\s+public\.(boutiques|patrons|referrals|parrainage)\s*\(([^)]+)\)/gi;
    let insMatch: RegExpExecArray | null;
    while ((insMatch = insertRe.exec(sqlNoStrings)) !== null) {
      const table = insMatch[1].toLowerCase() as keyof typeof PROD_SCHEMA;
      const cols = insMatch[2].split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
      for (const col of cols) {
        assert.ok(
          PROD_SCHEMA[table].has(col),
          `INSERT dans 000015 référence une colonne inexistante : public.${table}.${col}`
        );
      }
    }

    // Vérifier chaque colonne assignée dans UPDATE public.<table> SET ... WHERE
    const updateRe = /UPDATE\s+public\.(boutiques|patrons|referrals|parrainage)\s+SET\s+([\s\S]*?)\s+WHERE\b/gi;
    let updMatch: RegExpExecArray | null;
    while ((updMatch = updateRe.exec(sqlNoStrings)) !== null) {
      const table = updMatch[1].toLowerCase() as keyof typeof PROD_SCHEMA;
      const setClause = updMatch[2];
      // Extraire les identifiants à gauche de "=" au niveau supérieur
      const assignRe = /(?:^|,)\s*([a-z_][a-z0-9_]*)\s*=/gi;
      let aMatch: RegExpExecArray | null;
      while ((aMatch = assignRe.exec(setClause)) !== null) {
        const col = aMatch[1].toLowerCase();
        assert.ok(
          PROD_SCHEMA[table].has(col),
          `UPDATE dans 000015 référence une colonne inexistante : public.${table}.${col}`
        );
      }
    }

    // Vérifier aussi les colonnes des SELECT ... INTO ... FROM public.<table>
    const selectIntoRe = /SELECT\s+([\s\S]*?)\s+INTO\s+\w+\s+FROM\s+public\.(boutiques|patrons|referrals|parrainage)\b/gi;
    let selMatch: RegExpExecArray | null;
    while ((selMatch = selectIntoRe.exec(sqlNoStrings)) !== null) {
      const colList = selMatch[1].trim();
      const table = selMatch[2].toLowerCase() as keyof typeof PROD_SCHEMA;
      if (colList === '*') continue;
      for (const rawCol of colList.split(',')) {
        const col = rawCol.trim().toLowerCase();
        if (!col || !/^[a-z_][a-z0-9_]*$/.test(col)) continue;
        checkedRefs.push(`SELECT ${table}.${col}`);
        assert.ok(
          PROD_SCHEMA[table].has(col),
          `SELECT dans 000015 référence une colonne inexistante : public.${table}.${col}`
        );
      }
    }

    // Vérifier qu'aucune ancienne colonne cassée ne traîne dans les SELECT/INSERT/UPDATE TypeScript
    const deviceAuthSrc = fs.readFileSync('src/lib/deviceAuth.ts', 'utf8');
    assert.ok(!deviceAuthSrc.includes("code_parrainage.eq."), 'deviceAuth.ts ne doit plus chercher boutiques.code_parrainage');
    assert.ok(
      !/\.from\('patrons'\)[\s\S]{0,120}\.eq\('referral_code'/.test(deviceAuthSrc),
      'deviceAuth.ts ne doit plus chercher patrons.referral_code'
    );
    assert.ok(
      !deviceAuthSrc.includes('filleul_plan:') &&
        !deviceAuthSrc.includes('filleul_phone:') &&
        !deviceAuthSrc.includes('mois_gagnes:'),
      'deviceAuth.ts ne doit plus insérer filleul_plan / filleul_phone / mois_gagnes'
    );

    const ambSrc = fs.readFileSync('src/lib/ambassadeur.ts', 'utf8');
    assert.ok(
      !ambSrc.includes("select('id, nom_boutique, plan, forfait") &&
        !ambSrc.includes("select('id, nom, nom_boutique, telephone, created_at, plan, forfait"),
      'ambassadeur.ts ne doit plus sélectionner plan/forfait/last_payment_amount/prix sur patrons'
    );

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.ok(
      !serverSrc.includes("select('subscription_status, current_plan, plan, forfait"),
      'server.ts ne doit plus sélectionner current_plan/plan/forfait/fin_abonnement sur patrons'
    );

    console.log(`✅ TEST 9 PASS : Contrat schéma réel de production validé (${checkedRefs.length} références SQL + INSERT/UPDATE + requêtes TS)`);
  }

  console.log('\n🎉 TOUS LES TESTS AMBASSADEUR COMPLET : 9 / 9 PASS');
}

runTests().catch((err) => {
  console.error('❌ ÉCHEC TEST AMBASSADEUR COMPLET:', err);
  process.exit(1);
});
