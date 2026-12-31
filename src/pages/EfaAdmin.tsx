import React, { useEffect } from 'react';
import { SuperAdminScreen } from '../components/SuperAdminScreen';
import { supabase } from '../lib/supabase';
import { checkAndGiveReferralBonus, unlockPendingReferralBonuses } from '../lib/ambassadeur';
import { getCachedTarifs } from '../lib/tarifs';

async function activatePlanHelper(
  patronId: string,
  opts: {
    plan: string;
    subscriptionStatus: 'populaire' | 'populaire_avance' | 'pro';
    durationDays: number;
    amount: number;
    isAnnuel: boolean;
  }
) {
  const nowIso = new Date().toISOString();
  const fin = new Date(Date.now() + opts.durationDays * 24 * 60 * 60 * 1000).toISOString();
  const paymentId = 'pay_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);
  const subId = 'sub_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);

  await supabase.from('patrons').update({
    plan: opts.plan,
    forfait: opts.plan,
    is_active: true,
    prix: opts.amount,
    last_payment_amount: opts.amount,
    fin_abonnement: fin,
    subscription_end: fin,
    subscription_end_date: fin,
    abonnement_expire: fin,
    statut: 'ACTIF',
    subscription_status: opts.subscriptionStatus,
  } as any).eq('id', patronId);

  try {
    await supabase.from('payments').insert({
      id: paymentId,
      boutique_id: patronId,
      patron_id: patronId,
      amount: opts.amount,
      montant: opts.amount,
      plan: opts.plan,
      status: 'completed',
      payment_method: 'admin_manual',
      created_at: nowIso,
    });
  } catch {}

  try {
    await supabase.from('subscriptions').insert({
      id: subId,
      boutique_id: patronId,
      patron_id: patronId,
      plan: opts.plan,
      status: 'active',
      expires_at: fin,
      subscription_end_date: fin,
      created_at: nowIso,
      updated_at: nowIso,
    });
  } catch {}

  await supabase.from('boutiques').update({
    plan: opts.plan,
    subscription_end: fin,
    subscription_end_date: fin,
    ...(opts.isAnnuel ? { has_paid_annuel: true } : {}),
    is_active: true,
    status: 'active',
    last_payment_amount: opts.amount,
    updated_at: nowIso,
  }).eq('id', patronId);

  if (opts.isAnnuel && !patronId.startsWith('btq_sub_')) {
    try {
      await checkAndGiveReferralBonus({
        id: patronId,
        plan: opts.plan,
        last_payment_amount: opts.amount,
        duration_days: opts.durationDays,
      });
    } catch {}
    try {
      await unlockPendingReferralBonuses(patronId);
    } catch {}
  }

  return { plan: opts.plan, fin };
}

export async function prolongerAbonnement(patronId: string, daysToAdd: number = 30) {
  const now = new Date();
  let ancienneDateFin = now;
  let existingRawPlan = '';
  let existingAmt = 0;

  try {
    const { data } = await supabase
      .from('patrons')
      .select('fin_abonnement, subscription_end_date, plan, forfait, last_payment_amount')
      .eq('id', patronId)
      .maybeSingle();
    const rawEnd = data?.fin_abonnement || data?.subscription_end_date;
    if (rawEnd) {
      const d = new Date(rawEnd);
      if (!isNaN(d.getTime())) ancienneDateFin = d;
    }
    existingRawPlan = ((data as any)?.plan || (data as any)?.forfait || '').toLowerCase().trim();
    existingAmt = Number((data as any)?.last_payment_amount) || 0;
  } catch {}

  try {
    if (!existingRawPlan) {
      const { data: btqData } = await supabase
        .from('boutiques')
        .select('plan, last_payment_amount')
        .eq('id', patronId)
        .maybeSingle();
      existingRawPlan = (btqData?.plan || '').toLowerCase().trim();
      if (!existingAmt) existingAmt = Number(btqData?.last_payment_amount) || 0;
    }
  } catch {}

  const isExistingAvance =
    existingRawPlan.includes('populaire_avance') ||
    existingRawPlan.includes('avance') ||
    existingRawPlan.includes('avancé') ||
    existingRawPlan.includes('33000') ||
    (existingAmt === 33000 && !existingRawPlan.includes('pro'));
  const isExistingPro =
    !isExistingAvance &&
    !existingRawPlan.includes('populaire') &&
    !existingRawPlan.includes('prolonge') &&
    !existingRawPlan.includes('16500') &&
    (existingRawPlan === 'pro' || existingRawPlan.startsWith('pro_') || existingAmt >= 50000 || existingAmt === 6100);
  const preservedPlan = isExistingAvance ? 'populaire_avance' : isExistingPro ? (existingRawPlan || 'pro') : 'populaire';
  const preservedStatus = isExistingAvance ? 'populaire_avance' : isExistingPro ? 'pro' : 'populaire';

  const baseDate = ancienneDateFin > now ? ancienneDateFin : now;
  const nouvelleDate = new Date(baseDate.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
  const nouvelleDateIso = nouvelleDate.toISOString();

  await supabase.from('patrons').update({
    fin_abonnement: nouvelleDateIso,
    statut: 'ACTIF',
    plan: preservedPlan,
    forfait: preservedPlan,
    subscription_status: preservedStatus,
    subscription_end_date: nouvelleDateIso,
    abonnement_expire: nouvelleDateIso,
    is_active: true,
  } as any).eq('id', patronId);

  await supabase.from('boutiques').update({
    plan: preservedPlan,
    subscription_end_date: nouvelleDateIso,
    subscription_end: nouvelleDateIso,
    status: 'active',
    is_active: true,
    updated_at: nouvelleDateIso,
  }).eq('id', patronId);

  return { nouvelle_date: nouvelleDate, nouvelle_date_iso: nouvelleDateIso };
}

export const handleProlonger = prolongerAbonnement;

export async function activerPopulaire1Mois(patronId: string) {
  const tarifs = getCachedTarifs();
  return activatePlanHelper(patronId, {
    plan: 'populaire_mensuel',
    subscriptionStatus: 'populaire',
    durationDays: 30,
    amount: tarifs.populaire_mensuel || 1500,
    isAnnuel: false,
  });
}

export async function activerPopulaire1An(patronId: string) {
  const tarifs = getCachedTarifs();
  return activatePlanHelper(patronId, {
    plan: 'populaire_annuel',
    subscriptionStatus: 'populaire',
    durationDays: 365,
    amount: tarifs.populaire_annuel || 16500,
    isAnnuel: true,
  });
}

export async function activerPopulaireAvance1Mois(patronId: string) {
  const tarifs = getCachedTarifs();
  return activatePlanHelper(patronId, {
    plan: 'populaire_avance_mensuel',
    subscriptionStatus: 'populaire_avance',
    durationDays: 30,
    amount: tarifs.populaire_avance_mensuel || 3000,
    isAnnuel: false,
  });
}

export async function activerPopulaireAvance1An(patronId: string) {
  const tarifs = getCachedTarifs();
  return activatePlanHelper(patronId, {
    plan: 'populaire_avance_annuel',
    subscriptionStatus: 'populaire_avance',
    durationDays: 365,
    amount: tarifs.populaire_avance_annuel || 33000,
    isAnnuel: true,
  });
}

export async function activerProMensuel(patronId: string) {
  const tarifs = getCachedTarifs();
  return activatePlanHelper(patronId, {
    plan: 'pro_mensuel',
    subscriptionStatus: 'pro',
    durationDays: 30,
    amount: tarifs.pro_mensuel || 6100,
    isAnnuel: false,
  });
}

export async function activerPro1An(patronId: string) {
  const tarifs = getCachedTarifs();
  return activatePlanHelper(patronId, {
    plan: 'pro_annuel',
    subscriptionStatus: 'pro',
    durationDays: 365,
    amount: tarifs.pro_annuel || 73000,
    isAnnuel: true,
  });
}

export const EfaAdmin: React.FC<{ onNavigateToClient?: () => void }> = ({ onNavigateToClient }) => {
  useEffect(() => {
    console.log("Route super admin chargée");
  }, []);

  return <SuperAdminScreen onNavigateToClient={onNavigateToClient} />;
};

export default EfaAdmin;
