import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Shield,
  Store,
  User,
  KeyRound,
  Search,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  Calendar,
  RefreshCw,
  LogOut,
  Eye,
  EyeOff,
  Check,
  Trash2,
  MessageCircle,
  Phone,
  DollarSign,
  Lock,
  Unlock,
  Sparkles,
  ArrowLeft,
  Crown,
  Award,
  Gift,
  Users,
  Copy,
  Printer,
  ShieldCheck,
  Tag,
  Save,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import {
  checkAndGiveReferralBonus,
  unlockPendingReferralBonuses,
  getTotalAnnualReferralsCount,
  getReferralsListCentral,
  type CentralReferralRow,
} from '../lib/ambassadeur';
import {
  DEFAULT_SUBSCRIPTION_TARIFS,
  TARIF_FIELD_KEYS,
  TARIF_FIELD_LABELS,
  formatTarifFcfa,
  sanitizeTarifsRow,
  setCachedTarifs,
  validateTarifsInput,
  type SubscriptionTarifs,
  type TarifFieldKey,
} from '../lib/tarifs';

export interface AdminBoutique {
  id: string;
  nom_personne: string;
  nom_boutique: string;
  patron_id?: string;
  pin_code: string;
  quartier?: string;
  telephone?: string;
  whatsapp_number?: string;
  status: 'actif' | 'bloque' | 'expire' | 'en_attente' | string;
  is_active: boolean;
  subscription_end?: string | null;
  plan?: string;
  last_payment_amount?: number;
  created_at?: string;
  source?: string;
  referral_code?: string;
  referred_by?: string | null;
  parrain_nom?: string;
  referral_bonus_given?: boolean;
  has_paid_annuel?: boolean;
  referrals_count?: number;
  bonus_days_earned?: number;
}

export interface PatronGroupInfo {
  isPrincipale: boolean;
  boutiqueIndex: number;
  totalInGroup: number;
  principale: AdminBoutique;
  isSubOfPro: boolean;
  subBadgeText: string;
}

export function computeBoutiqueGroups(allBoutiques: AdminBoutique[]): Map<string, PatronGroupInfo> {
  const result = new Map<string, PatronGroupInfo>();
  const n = allBoutiques.length;
  if (n === 0) return result;

  const adj: number[][] = Array.from({ length: n }, () => []);

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = allBoutiques[i];
      const b = allBoutiques[j];

      // RÈGLE PARRAINAGE ABSOLUE : Une boutique parrainée (filleul) est 100% indépendante.
      // Elle ne doit JAMAIS devenir la 2ème boutique de son parrain !
      const refA = a.referred_by ? a.referred_by.toUpperCase() : '';
      const refB = b.referred_by ? b.referred_by.toUpperCase() : '';
      const codeA = a.referral_code ? a.referral_code.toUpperCase() : '';
      const codeB = b.referral_code ? b.referral_code.toUpperCase() : '';
      if ((refA && codeB && refA === codeB) || (refB && codeA && refB === codeA)) {
        continue;
      }

      let isSame = false;
      // ISOLATION STRICTE : Regrouper UNIQUEMENT par lien explicite patron_id de sous-boutique.
      // JAMAIS par téléphone, WhatsApp, nom de propriétaire ou nom de boutique (deux comptes
      // indépendants peuvent légitimement utiliser le même numéro de téléphone ou un nom proche).
      if (
        (a.patron_id && a.patron_id === b.id && a.id !== b.id) ||
        (b.patron_id && b.patron_id === a.id && b.id !== a.id) ||
        (a.patron_id && b.patron_id && a.patron_id === b.patron_id && a.patron_id !== a.id && b.patron_id !== b.id)
      ) {
        isSame = true;
      }

      if (isSame) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  const visited = new Set<number>();

  for (let i = 0; i < n; i++) {
    if (visited.has(i)) continue;

    const componentIndices: number[] = [];
    const queue = [i];
    visited.add(i);

    while (queue.length > 0) {
      const curr = queue.shift()!;
      componentIndices.push(curr);
      for (const neighbor of adj[curr]) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }

    const groupBoutiques = componentIndices.map((idx) => allBoutiques[idx]);

    // La vraie boutique principale (sans patron_id externe) passe TOUJOURS en premier,
    // puis les sous-boutiques par created_at croissante (plus ancienne d'abord).
    groupBoutiques.sort((x, y) => {
      const xIsMain = !x.patron_id || x.patron_id === x.id;
      const yIsMain = !y.patron_id || y.patron_id === y.id;
      if (xIsMain !== yIsMain) return xIsMain ? -1 : 1;
      const tX = x.created_at ? new Date(x.created_at).getTime() : 0;
      const tY = y.created_at ? new Date(y.created_at).getTime() : 0;
      if (tX !== tY) return tX - tY;
      return x.id.localeCompare(y.id);
    });

    const principale = groupBoutiques[0];
    const pPlan = (principale.plan || '').toLowerCase();
    const pAmt = Number(principale.last_payment_amount) || 0;
    const isPrincipaleAvance =
      pPlan.includes('populaire_avance') ||
      pPlan.includes('avance') ||
      pPlan.includes('avancé') ||
      pPlan.includes('33000') ||
      (pAmt === 33000 && !pPlan.includes('pro'));
    const isPrincipalePro =
      !isPrincipaleAvance &&
      !pPlan.includes('populaire') &&
      !pPlan.includes('prolonge') &&
      !pPlan.includes('16500') &&
      (pPlan === 'pro' || pPlan.startsWith('pro_') || (pPlan.includes('pro') && !pPlan.includes('prolonge')) || pAmt >= 50000 || pAmt === 6100);

    groupBoutiques.forEach((btq, index) => {
      const boutiqueIndex = index + 1;
      const isPrincipale = boutiqueIndex === 1;
      const isSubOfPro = !isPrincipale && (isPrincipalePro || isPrincipaleAvance);
      const subBadgeText = isPrincipaleAvance
        ? `Boutique ${boutiqueIndex} - Incluse Populaire Avancé`
        : `Boutique ${boutiqueIndex} - Incluse PRO Principale`;

      result.set(btq.id, {
        isPrincipale,
        boutiqueIndex,
        totalInGroup: groupBoutiques.length,
        principale,
        isSubOfPro,
        subBadgeText,
      });
    });
  }

  return result;
}

interface SuperAdminScreenProps {
  onNavigateToClient?: () => void;
}

export const SuperAdminScreen: React.FC<SuperAdminScreenProps> = ({ onNavigateToClient }) => {
  // 1. Authentification Super Admin
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('efa_super_admin_logged') === 'true';
    }
    return false;
  });

  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [lockUntilMs, setLockUntilMs] = useState<number | null>(null);
  const [lockRemainingSeconds, setLockRemainingSeconds] = useState<number>(0);

  // 1b. Double Authentification (2FA TOTP Super Admin uniquement)
  const [loginStep, setLoginStep] = useState<'credentials' | '2fa'>('credentials');
  const [pending2faToken, setPending2faToken] = useState<string | null>(null);
  const [twoFactorCodeInput, setTwoFactorCodeInput] = useState('');
  const [useBackupCodeMode, setUseBackupCodeMode] = useState(false);

  // Paramètres > Sécurité (2FA)
  const [twoFaEnabled, setTwoFaEnabled] = useState<boolean>(false);
  const [twoFaBackupCount, setTwoFaBackupCount] = useState<number>(0);
  const [isLoading2faStatus, setIsLoading2faStatus] = useState<boolean>(false);
  const [setup2faData, setSetup2faData] = useState<{ qrCodeDataUrl: string; secret: string } | null>(null);
  const [setupConfirmCode, setSetupConfirmCode] = useState<string>('');
  const [generatedBackupCodes, setGeneratedBackupCodes] = useState<string[] | null>(null);
  const [showDisable2faForm, setShowDisable2faForm] = useState<boolean>(false);
  const [disable2faPassword, setDisable2faPassword] = useState<string>('');
  const [disable2faCode, setDisable2faCode] = useState<string>('');
  const [isSubmitting2fa, setIsSubmitting2fa] = useState<boolean>(false);

  // Paramètres > Tarifs des abonnements (Super Admin EFA uniquement)
  const [tarifs, setTarifs] = useState<SubscriptionTarifs>({ ...DEFAULT_SUBSCRIPTION_TARIFS });
  const [tarifsDraft, setTarifsDraft] = useState<Record<TarifFieldKey, string>>({
    populaire_mensuel: String(DEFAULT_SUBSCRIPTION_TARIFS.populaire_mensuel),
    populaire_annuel: String(DEFAULT_SUBSCRIPTION_TARIFS.populaire_annuel),
    populaire_avance_mensuel: String(DEFAULT_SUBSCRIPTION_TARIFS.populaire_avance_mensuel),
    populaire_avance_annuel: String(DEFAULT_SUBSCRIPTION_TARIFS.populaire_avance_annuel),
    pro_mensuel: String(DEFAULT_SUBSCRIPTION_TARIFS.pro_mensuel),
    pro_annuel: String(DEFAULT_SUBSCRIPTION_TARIFS.pro_annuel),
  });
  const [isLoadingTarifs, setIsLoadingTarifs] = useState<boolean>(false);
  const [isSavingTarifs, setIsSavingTarifs] = useState<boolean>(false);
  const [tarifsFeedback, setTarifsFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // 2. Données Dashboard
  const [activeView, setActiveView] = useState<'boutiques' | 'referrals' | 'security'>('boutiques');
  const [boutiques, setBoutiques] = useState<AdminBoutique[]>([]);
  const [referrals, setReferrals] = useState<CentralReferralRow[]>([]);
  const [isLoadingReferrals, setIsLoadingReferrals] = useState(false);
  const [referralsSearch, setReferralsSearch] = useState('');
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'actif' | 'expire' | 'bloque'>('all');
  const [annualReferralsCount, setAnnualReferralsCount] = useState<number>(0);

  // Visibilité des PINs par boutique
  const [visiblePins, setVisiblePins] = useState<Record<string, boolean>>({});

  // Toast notification
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Modal Prolongation personnalisée
  const [prolongModal, setProlongModal] = useState<{
    isOpen: boolean;
    boutique: AdminBoutique | null;
    days: number;
  }>({
    isOpen: false,
    boutique: null,
    days: 30,
  });

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const loadReferrals = async () => {
    setIsLoadingReferrals(true);
    try {
      const list = await getReferralsListCentral();
      setReferrals(list);
    } catch (e) {
      console.warn('[SUPER ADMIN] Erreur chargement referrals:', e);
    } finally {
      setIsLoadingReferrals(false);
    }
  };

  const handleValidateReferralBonus = async (ref: CentralReferralRow) => {
    if (!ref.filleul_id || ref.filleul_id.startsWith('btq_sub_')) {
      showToast('Le bonus parrainage ne s’applique qu’au patron principal.', 'error');
      return;
    }
    try {
      const res = await checkAndGiveReferralBonus({
        id: ref.filleul_id,
        nom_boutique: ref.filleul_nom,
        plan: ref.filleul_plan || 'pro_annuel',
        duration_days: 365,
        last_payment_amount: tarifs.pro_annuel,
        referred_by: ref.parrain_code || ref.parrain_id,
      });

      if (res.success) {
        showToast(
          `Bonus +60 jours validé pour le parrain (${res.parrainNom || ref.parrain_nom || 'Parrain'}) ! (Filleul paye 11 mois / 12)`,
          'success'
        );
        await Promise.all([loadBoutiques(), loadReferrals()]);
      } else if (res.pending) {
        showToast(
          `⏳ Récompense mise en attente pour ${res.parrainNom || ref.parrain_nom || 'le parrain'} (il doit passer en abonnement 1 AN).`,
          'info'
        );
        await Promise.all([loadBoutiques(), loadReferrals()]);
      } else {
        console.error('[SUPER ADMIN] Validation bonus refusée:', res);
        showToast(res.reason || 'Impossible de valider le bonus', 'error');
      }
    } catch (err: any) {
      console.error('[SUPER ADMIN] Exception validation bonus:', err);
      showToast(err?.message || 'Erreur validation bonus', 'error');
    }
  };

  const adminFetch = (url: string, options: RequestInit = {}) => {
    const token = typeof window !== 'undefined' ? (localStorage.getItem('efa_admin_token') || '') : '';
    const headers = new Headers(options.headers || {});
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
      headers.set('x-admin-token', token);
    }
    return fetch(url, { ...options, headers });
  };

  useEffect(() => {
    // Vérification de validité de la session locale sans appel 404
    const token = typeof window !== 'undefined' ? localStorage.getItem('efa_admin_token') : null;
    if (isAuthenticated && !token) {
      handleLogout();
    }
  }, [isAuthenticated]);

  // Numéro WhatsApp Super Admin depuis variable d'environnement ou fallback
  const whatsappNumber =
    (import.meta as any).env?.VITE_WHATSAPP_NUMBER ||
    (typeof process !== 'undefined' && process.env?.WHATSAPP_NUMBER) ||
    '22896100972';

  useEffect(() => {
    if (!lockUntilMs) {
      setLockRemainingSeconds(0);
      return;
    }
    const updateRemaining = () => {
      const diffSec = Math.ceil((lockUntilMs - Date.now()) / 1000);
      if (diffSec <= 0) {
        setLockUntilMs(null);
        setLockRemainingSeconds(0);
        setLoginError((prev) => (prev && prev.includes('Trop de tentatives') ? null : prev));
      } else {
        setLockRemainingSeconds(diffSec);
      }
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [lockUntilMs]);

  const isLockedOut = Boolean(lockUntilMs && lockRemainingSeconds > 0);

  const load2faStatus = async () => {
    setIsLoading2faStatus(true);
    try {
      const resp = await adminFetch('/api/admin/2fa');
      const raw = await resp.text();
      const data = raw ? JSON.parse(raw) : null;
      if (resp.ok && data?.success) {
        setTwoFaEnabled(Boolean(data.enabled));
        setTwoFaBackupCount(Number(data.backupCodesCount) || 0);
      }
    } catch {
    } finally {
      setIsLoading2faStatus(false);
    }
  };

  const syncTarifsDraft = (next: SubscriptionTarifs) => {
    setTarifsDraft({
      populaire_mensuel: String(next.populaire_mensuel),
      populaire_annuel: String(next.populaire_annuel),
      populaire_avance_mensuel: String(next.populaire_avance_mensuel),
      populaire_avance_annuel: String(next.populaire_avance_annuel),
      pro_mensuel: String(next.pro_mensuel),
      pro_annuel: String(next.pro_annuel),
    });
  };

  const loadAdminTarifs = async () => {
    setIsLoadingTarifs(true);
    try {
      const resp = await adminFetch('/api/admin/tarifs');
      const raw = await resp.text();
      const data = raw ? JSON.parse(raw) : null;
      if (resp.ok && data?.tarifs) {
        const clean = sanitizeTarifsRow(data.tarifs, DEFAULT_SUBSCRIPTION_TARIFS);
        setTarifs(clean);
        syncTarifsDraft(clean);
        setCachedTarifs(clean);
      }
    } catch {
      // Conserver les derniers tarifs valides affichés
    } finally {
      setIsLoadingTarifs(false);
    }
  };

  const handleSaveAdminTarifs = async (e: React.FormEvent) => {
    e.preventDefault();
    setTarifsFeedback(null);

    const validation = validateTarifsInput(tarifsDraft, tarifs);
    if (!validation.valid) {
      // Conserver les anciens tarifs pour tout champ vide/invalide (jamais 0 F ni NaN)
      syncTarifsDraft(validation.tarifs);
      setTarifsFeedback({
        type: 'warning',
        text: `${validation.warnings.join(' ')} Corrigez le montant puis enregistrez de nouveau.`,
      });
      return;
    }

    setIsSavingTarifs(true);
    try {
      const payload = {
        populaire_mensuel: validation.tarifs.populaire_mensuel,
        populaire_annuel: validation.tarifs.populaire_annuel,
        populaire_avance_mensuel: validation.tarifs.populaire_avance_mensuel,
        populaire_avance_annuel: validation.tarifs.populaire_avance_annuel,
        pro_mensuel: validation.tarifs.pro_mensuel,
        pro_annuel: validation.tarifs.pro_annuel,
      };
      const resp = await adminFetch('/api/admin/tarifs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const raw = await resp.text();
      const data = raw ? JSON.parse(raw) : null;
      if (!resp.ok || !data?.success) {
        setTarifsFeedback({
          type: 'error',
          text: data?.error || 'Impossible de mettre à jour les tarifs pour le moment.',
        });
        showToast(data?.error || 'Erreur mise à jour des tarifs.', 'error');
        return;
      }

      const saved = sanitizeTarifsRow(data.tarifs || payload, tarifs);
      setTarifs(saved);
      syncTarifsDraft(saved);
      setCachedTarifs(saved);

      const warningList = Array.isArray(data.warnings) && data.warnings.length > 0 ? data.warnings : [];
      setTarifsFeedback({
        type: warningList.length > 0 ? 'warning' : 'success',
        text:
          warningList.length > 0
            ? `Tarifs mis à jour. ${warningList.join(' ')}`
            : 'Tarifs mis à jour.',
      });
      showToast('Tarifs mis à jour.', 'success');
    } catch {
      setTarifsFeedback({
        type: 'error',
        text: 'Erreur de connexion lors de la mise à jour des tarifs.',
      });
      showToast('Erreur serveur lors de la mise à jour des tarifs.', 'error');
    } finally {
      setIsSavingTarifs(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      load2faStatus();
      loadAdminTarifs();
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated && activeView === 'security') {
      loadAdminTarifs();
    }
  }, [isAuthenticated, activeView]);

  const handleStartSetup2fa = async () => {
    setIsSubmitting2fa(true);
    try {
      const resp = await adminFetch('/api/admin/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'setup' }),
      });
      const raw = await resp.text();
      const data = raw ? JSON.parse(raw) : null;
      if (resp.ok && data?.success && data?.qrCodeDataUrl && data?.secret) {
        setSetup2faData({ qrCodeDataUrl: data.qrCodeDataUrl, secret: data.secret });
        setSetupConfirmCode('');
        setGeneratedBackupCodes(null);
      } else {
        showToast(data?.error || 'Impossible de générer la clé 2FA.', 'error');
      }
    } catch {
      showToast('Erreur serveur lors de la configuration 2FA.', 'error');
    } finally {
      setIsSubmitting2fa(false);
    }
  };

  const handleConfirmEnable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting2fa(true);
    try {
      const resp = await adminFetch('/api/admin/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enable', code: setupConfirmCode.trim() }),
      });
      const raw = await resp.text();
      const data = raw ? JSON.parse(raw) : null;
      if (resp.ok && data?.success && data?.enabled) {
        setSetup2faData(null);
        setSetupConfirmCode('');
        setTwoFaEnabled(true);
        const codes = Array.isArray(data.backupCodes) ? data.backupCodes : [];
        setTwoFaBackupCount(codes.length);
        setGeneratedBackupCodes(codes);
        showToast('Double authentification activée avec succès !', 'success');
      } else {
        showToast(data?.error || 'Code à 6 chiffres invalide.', 'error');
      }
    } catch {
      showToast('Erreur serveur lors de l’activation 2FA.', 'error');
    } finally {
      setIsSubmitting2fa(false);
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting2fa(true);
    try {
      const resp = await adminFetch('/api/admin/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'disable',
          password: disable2faPassword,
          code: disable2faCode.trim(),
        }),
      });
      const raw = await resp.text();
      const data = raw ? JSON.parse(raw) : null;
      if (resp.ok && data?.success) {
        setTwoFaEnabled(false);
        setTwoFaBackupCount(0);
        setShowDisable2faForm(false);
        setDisable2faPassword('');
        setDisable2faCode('');
        setGeneratedBackupCodes(null);
        showToast('Double authentification désactivée.', 'info');
      } else {
        showToast(data?.error || 'Mot de passe ou code 2FA incorrect.', 'error');
      }
    } catch {
      showToast('Erreur serveur lors de la désactivation 2FA.', 'error');
    } finally {
      setIsSubmitting2fa(false);
    }
  };

  // ============================================================================
  // LOGIQUE AUTHENTIFICATION SUPER ADMIN SÉPARÉE ET SÉCURISÉE
  // ============================================================================
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLockedOut) {
      const mins = Math.max(1, Math.ceil(lockRemainingSeconds / 60));
      setLoginError(`Trop de tentatives, réessayez dans 5 minutes. Il reste ${mins} min.`);
      return;
    }

    setIsLoggingIn(true);
    setLoginError(null);

    const emailInput = adminEmail.trim().toLowerCase();
    const passwordInput = adminPassword.trim();

    try {
      const resp = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailInput, password: passwordInput }),
      });

      const rawText = await resp.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (resp.ok && data?.requires2FA && data?.tempToken) {
        setLockUntilMs(null);
        setLockRemainingSeconds(0);
        setPending2faToken(data.tempToken);
        setLoginStep('2fa');
        setTwoFactorCodeInput('');
        setUseBackupCodeMode(false);
        setLoginError(null);
        return;
      }

      if (resp.ok && data && (data.token || data.success)) {
        setLockUntilMs(null);
        setLockRemainingSeconds(0);
        const token = data.token || 'admin_token';
        localStorage.setItem('efa_admin_token', token);
        setIsAuthenticated(true);
        localStorage.setItem('efa_super_admin_logged', 'true');
        localStorage.setItem('efa_super_admin_email', emailInput);
        showToast('Connexion Super Admin réussie !', 'success');
        loadBoutiques();
        return;
      }

      if (data?.locked || resp.status === 429) {
        const untilMs = data?.lockedUntil
          ? new Date(data.lockedUntil).getTime()
          : Date.now() + (Number(data?.remainingSeconds) || 300) * 1000;
        const safeUntil = !isNaN(untilMs) ? untilMs : Date.now() + 5 * 60 * 1000;
        const remSec = Math.max(1, Math.ceil((safeUntil - Date.now()) / 1000));
        const remMin = Math.max(1, Math.ceil(remSec / 60));
        setLockUntilMs(safeUntil);
        setLockRemainingSeconds(remSec);
        setLoginError(data?.error || `Trop de tentatives, réessayez dans 5 minutes. Il reste ${remMin} min.`);
        return;
      }

      if (data?.error) {
        setLoginError(data.error);
        return;
      }

      if (resp.status >= 500) {
        setLoginError('Erreur technique lors de la connexion. Veuillez réessayer.');
        return;
      }

      setLoginError('Email ou mot de passe incorrect. Accès refusé.');
    } catch {
      setLoginError('Serveur de sécurité indisponible. Veuillez vérifier votre connexion.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleVerify2faLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLockedOut) {
      const mins = Math.max(1, Math.ceil(lockRemainingSeconds / 60));
      setLoginError(`Trop de tentatives, réessayez dans 5 minutes. Il reste ${mins} min.`);
      return;
    }
    if (!pending2faToken) {
      setLoginStep('credentials');
      setLoginError('Session expirée. Veuillez ressaisir vos identifiants.');
      return;
    }

    setIsLoggingIn(true);
    setLoginError(null);
    const emailInput = adminEmail.trim().toLowerCase();

    try {
      const resp = await fetch('/api/admin/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'verify-login',
          tempToken: pending2faToken,
          code: twoFactorCodeInput.trim(),
          useBackupCode: useBackupCodeMode,
        }),
      });

      const rawText = await resp.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (resp.ok && data?.token) {
        setLockUntilMs(null);
        setLockRemainingSeconds(0);
        setPending2faToken(null);
        setLoginStep('credentials');
        setTwoFactorCodeInput('');
        localStorage.setItem('efa_admin_token', data.token);
        setIsAuthenticated(true);
        localStorage.setItem('efa_super_admin_logged', 'true');
        localStorage.setItem('efa_super_admin_email', emailInput);
        showToast('Connexion Super Admin réussie !', 'success');
        loadBoutiques();
        return;
      }

      if (data?.locked || resp.status === 429) {
        const untilMs = data?.lockedUntil
          ? new Date(data.lockedUntil).getTime()
          : Date.now() + (Number(data?.remainingSeconds) || 300) * 1000;
        const safeUntil = !isNaN(untilMs) ? untilMs : Date.now() + 5 * 60 * 1000;
        const remSec = Math.max(1, Math.ceil((safeUntil - Date.now()) / 1000));
        const remMin = Math.max(1, Math.ceil(remSec / 60));
        setLockUntilMs(safeUntil);
        setLockRemainingSeconds(remSec);
        setLoginError(data?.error || `Trop de tentatives, réessayez dans 5 minutes. Il reste ${remMin} min.`);
        return;
      }

      setLoginError(data?.error || 'Code de vérification invalide.');
    } catch {
      setLoginError('Serveur de sécurité indisponible. Veuillez vérifier votre connexion.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = () => {
    setIsAuthenticated(false);
    setLoginStep('credentials');
    setPending2faToken(null);
    setTwoFactorCodeInput('');
    setSetup2faData(null);
    setGeneratedBackupCodes(null);
    setShowDisable2faForm(false);
    localStorage.removeItem('efa_super_admin_logged');
    localStorage.removeItem('efa_admin_token');
    localStorage.removeItem('efa_super_admin_email');
    showToast('Déconnexion effectuée', 'info');
  };

  // Helper pour formater les liens directs WhatsApp (wa.me)
  const formatWaLink = (num?: string): string => {
    if (!num) return '';
    const digits = num.replace(/\D/g, '');
    if (!digits) return '';
    const fullNumber = digits.length === 8 ? `228${digits}` : digits;
    return `https://wa.me/${fullNumber}`;
  };

  // Helper pour formater une ligne Supabase en AdminBoutique
  const formatBoutiqueRow = (row: any): AdminBoutique => {
    const subEnd = row.subscription_end || row.date_fin_essai || row.fin_abonnement || row.subscription_end_date || null;
    const now = new Date();
    const isExp = subEnd ? new Date(subEnd) < now : false;
    const status =
      row.is_active === false
        ? 'bloque'
        : isExp
        ? 'expire'
        : (row.status === 'bloque' ? 'bloque' : (row.status || 'actif'));

    const rawWhatsapp = (row.whatsapp_number || '').trim();
    const rawPhone = (row.telephone || row.email || '').trim();

    return {
      id: row.id,
      nom_personne: row.proprietaire || row.nom_patron || row.nom_personne || row.nom || 'Patron',
      nom_boutique: row.nom_boutique || row.nom_affichage || row.nom || 'Ma Boutique',
      patron_id: row.patron_id || row.id,
      pin_code: row.pin_code || row.code_pin || '----',
      quartier: row.quartier || row.adresse || '',
      telephone: rawPhone || rawWhatsapp,
      whatsapp_number: rawWhatsapp || rawPhone,
      status,
      is_active: row.is_active !== false,
      subscription_end: subEnd,
      plan: row.plan || row.forfait || 'essai',
      last_payment_amount: Number(row.last_payment_amount) || 0,
      created_at: row.created_at || new Date().toISOString(),
      source: 'boutiques',
      referral_code: row.referral_code,
      referred_by: row.referred_by || row.referred_by_code || null,
      referral_bonus_given: Boolean(row.referral_bonus_given),
      has_paid_annuel: Boolean(row.has_paid_annuel),
      referrals_count: Number(row.referrals_count) || 0,
      bonus_days_earned: Number(row.bonus_days_earned) || 0,
    };
  };

  const hasMigratedRef = useRef(false);

  // ============================================================================
  // RESTAURATION ANCIENS COMPTES VERS SUPABASE (ONCE ON LOAD)
  // ============================================================================
  const migrateLocalToSupabase = async (): Promise<number> => {
    let restoredCount = 0;
    try {
      console.log('[SuperAdmin Migration] Vérification des anciens comptes locaux...');
      const candidates: any[] = [];

      // 1. Lire localStorage efa_boutiques
      try {
        const raw = localStorage.getItem('efa_boutiques');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) candidates.push(...parsed);
          else if (typeof parsed === 'object' && parsed) candidates.push(parsed);
        }
      } catch (e) {}

      // 2. Lire localStorage boutiques
      try {
        const raw = localStorage.getItem('boutiques');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) candidates.push(...parsed);
          else if (typeof parsed === 'object' && parsed) candidates.push(parsed);
        }
      } catch (e) {}

      // 3. Lire localStorage efa_accounts
      try {
        const raw = localStorage.getItem('efa_accounts');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) candidates.push(...parsed);
          else if (typeof parsed === 'object' && parsed) candidates.push(parsed);
        }
      } catch (e) {}

      // 4. Lire localStorage patron ou efa_device_boutique
      try {
        const raw = localStorage.getItem('efa_device_boutique') || localStorage.getItem('patron');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (Array.isArray(parsed)) candidates.push(...parsed);
            else if (parsed.id) candidates.push(parsed);
          }
        }
      } catch (e) {}

      // 5. Lire Dexie local (db.patrons)
      try {
        const dexiePatrons = await db.patrons.toArray();
        if (Array.isArray(dexiePatrons)) candidates.push(...dexiePatrons);
      } catch (e) {}

      if (candidates.length === 0) {
        console.log('[SuperAdmin Migration] Aucun ancien compte local trouvé.');
        return 0;
      }

      // Dédoublonnage par identifiant
      const uniqueMap = new Map<string, any>();
      for (const item of candidates) {
        if (!item) continue;
        const id = item.id || ('btq_' + (item.nom_boutique || item.nom_affichage || item.nom || 'legacy').toLowerCase().replace(/[^a-z0-9]/g, '_'));
        if (!uniqueMap.has(id)) {
          uniqueMap.set(id, { ...item, id });
        }
      }

      console.log(`[SuperAdmin Migration] ${uniqueMap.size} compte(s) candidat(s) à la restauration.`);

      for (const item of uniqueMap.values()) {
        const nowIso = new Date().toISOString();
        const subEnd = item.subscription_end || item.subscription_end_date || item.date_fin_essai || item.fin_abonnement || item.abonnement_expire || nowIso;
        const nomBoutique = item.nom_boutique || item.nom_affichage || item.nom || 'Boutique EFA';
        const proprietaire = item.proprietaire || item.nom_patron || item.nom || 'Patron';

        const whatsappVal = (item.whatsapp_number || item.whatsapp || item.telephone || item.phone || '').trim();
        const phoneVal = (item.telephone || item.phone || whatsappVal).trim();

        // Exact columns list: id, nom_boutique, nom, proprietaire, patron_id, email, telephone, referral_code, referred_by_code, referred_by, subscription_end_date, subscription_end, has_paid_annuel, is_active, last_payment_amount, plan, status, created_at, updated_at, pin_code, whatsapp_number, whatsapp
        const row = {
          id: item.id,
          nom_boutique: nomBoutique,
          nom: nomBoutique,
          proprietaire: proprietaire,
          patron_id: item.id,
          email: item.email || '',
          telephone: phoneVal,
          whatsapp_number: whatsappVal,
          whatsapp: whatsappVal,
          pin_code: item.pin_code || item.code_pin || '0000',
          referral_code: item.referral_code || null,
          referred_by_code: item.referred_by_code || item.referred_by || null,
          referred_by: item.referred_by || item.referred_by_code || null,
          plan: item.plan || item.forfait || 'essai',
          status: item.status || (item.is_active === false ? 'bloque' : 'active'),
          is_active: item.is_active !== false,
          has_paid_annuel: Boolean(item.has_paid_annuel),
          subscription_end_date: subEnd,
          subscription_end: subEnd,
          last_payment_amount: Number(item.last_payment_amount) || Number(item.prix) || 0,
          created_at: item.created_at || nowIso,
          updated_at: nowIso,
        };

        const { error: insErr } = await supabase
          .from('boutiques')
          .upsert(row, { onConflict: 'id', ignoreDuplicates: true });

        if (!insErr) {
          restoredCount++;
          try {
            await supabase.from('profiles').upsert({
              id: row.id,
              user_id: row.id,
              nom: row.proprietaire,
              nom_boutique: row.nom_boutique,
              telephone: row.telephone,
              referral_code: row.referral_code,
              referred_by_code: row.referred_by_code,
              subscription_end_date: row.subscription_end_date,
              created_at: row.created_at,
            }, { onConflict: 'id', ignoreDuplicates: true });
          } catch {}
        } else {
          console.warn('[SuperAdmin Migration] Note insertion compte:', item.id, insErr);
        }
      }

      console.log(`[SuperAdmin Migration] Terminé : ${restoredCount} ancien(s) compte(s) restauré(s).`);
    } catch (migrErr) {
      console.error('[SuperAdmin Migration] Erreur migration:', migrErr);
    }
    return restoredCount;
  };

  // ============================================================================
  // CHARGEMENT CENTRALISÉ DES BOUTIQUES DEPUIS SUPABASE (SANS FILTRE USER_ID)
  // ============================================================================
  const loadBoutiques = async () => {
    setIsLoadingData(true);
    try {
      // Requête unique centrale sur la table Supabase 'boutiques' (SANS AUCUN FILTRE USER_ID)
      const { data: centralData, error: centralErr } = await supabase
        .from('boutiques')
        .select('*')
        .order('created_at', { ascending: false });

      console.log('SUPER ADMIN FETCH', centralData, centralErr);

      if (centralErr) {
        console.error('[SUPER ADMIN] ERREUR FETCH BOUTIQUES:', centralErr);
      }

      // Charger également les tables referrals ET parrainage pour synchroniser parrainages et bonus
      let centralReferrals: any[] = [];
      try {
        const [{ data: refData }, { data: parrData }] = await Promise.all([
          supabase.from('referrals').select('*'),
          supabase.from('parrainage').select('*'),
        ]);
        const byFilleul = new Map<string, any>();
        if (Array.isArray(refData)) {
          for (const r of refData) {
            if (r?.filleul_id) byFilleul.set(r.filleul_id, r);
          }
        }
        if (Array.isArray(parrData)) {
          for (const p of parrData) {
            const fid = p?.filleul_id || p?.boutique_id;
            if (!fid) continue;
            if (!byFilleul.has(fid)) {
              byFilleul.set(fid, {
                parrain_id: p.parrain_id,
                parrain_code: p.lien_code,
                filleul_id: fid,
                status: p.status === 'valide' || p.status === 'paid' ? 'paid' : p.status === 'en_attente_parrain' ? 'awaiting_parrain_annual' : 'pending',
                reward_given: p.status === 'valide' || p.status === 'paid',
              });
            }
          }
        }
        centralReferrals = Array.from(byFilleul.values());
      } catch (e) {
        console.warn('[SUPER ADMIN] Note lecture referrals/parrainage:', e);
      }

      const list: AdminBoutique[] = (centralData || []).map((row: any) => formatBoutiqueRow(row));

      console.log('SUPER ADMIN TOTAL BOUTIQUES REÇUES:', list.length);

      const codeToName = new Map<string, string>();
      for (const item of list) {
        if (item.referral_code) {
          codeToName.set(item.referral_code.toUpperCase(), item.nom_boutique || item.nom_personne);
        }
      }
      for (const item of list) {
        if (item.referred_by) {
          item.parrain_nom = codeToName.get(item.referred_by.toUpperCase());
        }
      }

      // CALCUL DES PARRAINAGES EFFECTUÉS & BONUS REÇUS POUR CHAQUE BOUTIQUE
      for (const item of list) {
        const myCode = item.referral_code ? item.referral_code.toUpperCase() : null;

        // Filleuls parrainés par cette boutique
        const filleulsFromBoutiques = list.filter((other) => {
          if (other.id === item.id) return false;
          const otherRef = other.referred_by ? other.referred_by.toUpperCase() : '';
          return Boolean(myCode && otherRef === myCode);
        });

        const filleulsFromReferralsTable = centralReferrals.filter(
          (r) =>
            (myCode && r.parrain_code && r.parrain_code.toUpperCase() === myCode) ||
            r.parrain_id === item.id
        );

        // Ensemble unique de filleuls (parrainages effectués)
        const uniqueFilleulIds = new Set<string>();
        filleulsFromBoutiques.forEach((f) => uniqueFilleulIds.add(f.id));
        filleulsFromReferralsTable.forEach((r) => uniqueFilleulIds.add(r.filleul_id));
        item.referrals_count = uniqueFilleulIds.size;

        // Filleuls ayant réellement déclenché leur bonus +60j (hors récompenses en attente Option A)
        const annualFilleulIds = new Set<string>();
        for (const f of filleulsFromBoutiques) {
          if (f.referral_bonus_given === true) {
            annualFilleulIds.add(f.id);
          }
        }
        for (const r of filleulsFromReferralsTable) {
          if (r.status === 'paid' || r.reward_given === true) {
            annualFilleulIds.add(r.filleul_id);
          }
        }

        item.bonus_days_earned = annualFilleulIds.size * 60;

        // Statut Bonus Reçu pour cette boutique elle-même (en tant que filleul)
        if (item.referred_by) {
          const isRewardedInTable = centralReferrals.some(
            (r) => r.filleul_id === item.id && (r.status === 'paid' || r.reward_given === true)
          );
          item.referral_bonus_given = isRewardedInTable || Boolean(item.referral_bonus_given);
        } else {
          item.referral_bonus_given = false;
        }
      }

      setBoutiques(list);
      getTotalAnnualReferralsCount().then(setAnnualReferralsCount).catch(() => {});
    } catch (err: any) {
      console.error('[SUPER ADMIN] Erreur loadBoutiques:', err);
      showToast('Erreur lors du chargement des boutiques', 'error');
    } finally {
      setIsLoadingData(false);
    }
  };

  // ============================================================================
  // ABONNEMENT REAL-TIME SUPABASE POUR APPARITION INSTANTANÉE SUR TOUS LES APPAREILS
  // ============================================================================
  useEffect(() => {
    if (!isAuthenticated) return;

    const initSuperAdmin = async () => {
      if (!hasMigratedRef.current) {
        hasMigratedRef.current = true;
        const restored = await migrateLocalToSupabase();
        if (restored > 0) {
          showToast(`✅ ${restored} ancien(s) compte(s) restauré(s) dans Supabase !`, 'success');
        }
      }
      await loadBoutiques();
      await loadReferrals();
    };

    initSuperAdmin();

    const channel = supabase
      .channel('boutiques_realtime_changes')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'boutiques' },
        (payload) => {
          console.log('[REALTIME] Nouvelle boutique insérée:', payload.new?.id);
          if (payload.new) {
            const newRow = formatBoutiqueRow(payload.new);
            setBoutiques((prev) => {
              if (prev.some((b) => b.id === newRow.id)) return prev;
              return [newRow, ...prev];
            });
            showToast(`Nouvelle boutique connectée : ${newRow.nom_boutique} !`, 'info');
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profiles' },
        (payload) => {
          console.log('[REALTIME] Nouveau profile inséré:', payload.new?.id);
          loadBoutiques();
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'boutiques' },
        (payload) => {
          console.log('[REALTIME] Boutique mise à jour:', payload.new?.id);
          if (payload.new) {
            const updatedRow = formatBoutiqueRow(payload.new);
            setBoutiques((prev) =>
              prev.map((b) => (b.id === updatedRow.id ? { ...b, ...updatedRow } : b))
            );
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'boutiques' },
        (payload) => {
          console.log('[REALTIME] Boutique supprimée:', payload.old?.id);
          if (payload.old?.id) {
            setBoutiques((prev) => prev.filter((b) => b.id !== payload.old.id));
          }
        }
      )
      .subscribe();

    // Abonnements Realtime sur les tables 'referrals' et 'parrainage'
    const referralsChannel = supabase
      .channel('referrals_realtime_changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'referrals' },
        (payload) => {
          console.log('[REALTIME REFERRALS] Changement détecté:', payload);
          loadReferrals();
          getTotalAnnualReferralsCount().then(setAnnualReferralsCount).catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'parrainage' },
        (payload) => {
          console.log('[REALTIME PARRAINAGE] Changement détecté:', payload);
          loadReferrals();
          getTotalAnnualReferralsCount().then(setAnnualReferralsCount).catch(() => {});
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
      supabase.removeChannel(referralsChannel);
    };
  }, [isAuthenticated]);

  // ============================================================================
  // ACTIONS SUPER ADMIN SUR LES BOUTIQUES
  // ============================================================================

  // Helper badge pour l'affichage du plan dans le tableau
  const getPlanBadge = (b: AdminBoutique, groupInfo?: PatronGroupInfo) => {
    // RÈGLE SUPER ADMIN : Sur les boutiques secondaires, effacer complètement le badge "ESSAI 21J"
    // Elles bénéficient du PRO principal et ne sont pas en essai.
    if (groupInfo && (!groupInfo.isPrincipale || groupInfo.isSubOfPro)) {
      return null;
    }
    const p = (b.plan || '').toLowerCase();
    const amt = b.last_payment_amount || 0;
    if (p.includes('populaire_avance') || p.includes('avance') || p.includes('avancé') || amt === 33000) {
      const label = p.includes('mensuel') ? 'POPULAIRE AVANCÉ 1M' : 'POPULAIRE AVANCÉ';
      return { label, className: 'bg-indigo-600 text-white font-black border border-indigo-700 shadow-xs' };
    }
    if (p.includes('prolonge')) {
      return { label: 'POPULAIRE PROLONGÉ 30J', className: 'bg-amber-500 text-slate-950 font-black shadow-xs' };
    }
    if (p.includes('populaire') || amt === 16500) {
      const label = p.includes('mensuel') || amt === 1500 ? 'POPULAIRE 1M' : 'POPULAIRE 1 AN';
      return { label, className: 'bg-yellow-400 text-slate-950 font-black border border-amber-500 shadow-xs' };
    }
    if (p.includes('pro_mensuel') || (p.includes('pro') && amt === 6100)) {
      return { label: 'PRO PREMIUM 1M', className: 'bg-blue-600 text-white shadow-xs font-black' };
    }
    if (!p.includes('prolonge') && (p.includes('pro_annuel') || p.includes('pro 1 an') || (p.includes('pro') && (amt === 73000 || amt === 90000)))) {
      return { label: 'PRO PREMIUM 1 AN', className: 'bg-blue-600 text-white shadow-xs font-black' };
    }
    if (!p.includes('prolonge') && (p.includes('pro_6mois') || p.includes('pro_3mois') || p.includes('pro 6 mois'))) {
      return { label: 'PRO PREMIUM (Ancien)', className: 'bg-purple-600 text-white shadow-xs font-black' };
    }
    if (p === 'pro') {
      return { label: 'BOUTIQUE PRO PREMIUM', className: 'bg-blue-600 text-white shadow-xs font-black' };
    }
    return { label: 'ESSAI 21J', className: 'bg-slate-100 text-slate-700 font-bold border border-slate-300' };
  };

  // Action : Activer (Nouvelle grille : Populaire, Populaire Avancé, Boutique Pro Premium)
  const handleActivateBoutique = async (
    boutique: AdminBoutique,
    durationDays: number,
    amount: number,
    planLabel: string,
    planCode: string = 'pro_annuel'
  ) => {
    const expiryDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
    const normalizedCode = planCode.toLowerCase().trim();
    const isAvanceCode =
      normalizedCode.includes('populaire_avance') ||
      normalizedCode.includes('avance') ||
      normalizedCode.includes('avancé') ||
      normalizedCode.includes('33000');
    const isProCode =
      !isAvanceCode &&
      (normalizedCode === 'pro' || normalizedCode.startsWith('pro_')) &&
      !normalizedCode.includes('prolonge') &&
      !normalizedCode.includes('populaire');
    const targetStatus = isProCode ? 'pro' : isAvanceCode ? 'populaire_avance' : 'populaire';

    try {
      // 1. Tenter par l'API backend sécurisée
      let apiHandledReferral = false;
      let apiReferralRes: any = null;
      let apiUnlockedRes: any = null;
      try {
        const res = await adminFetch('/api/admin/boutiques/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            boutique_id: boutique.id,
            duration_days: durationDays,
            plan: planCode,
            amount,
          }),
        });
        if (res && res.ok) {
          const json = await res.json().catch(() => null);
          if (json && json.success) {
            apiHandledReferral = Boolean(json.referral_checked);
            apiReferralRes = json.referral || null;
            apiUnlockedRes = json.unlocked_pending || null;
          }
        }
      } catch {}

      const isAnnuel =
        !normalizedCode.includes('mensuel') &&
        !normalizedCode.includes('6mois') &&
        !normalizedCode.includes('3mois') &&
        !normalizedCode.includes('prolonge') &&
        (durationDays >= 360 ||
          normalizedCode.includes('annuel') ||
          amount === 73000 ||
          amount === 90000 ||
          amount === 33000 ||
          amount === 16500);
      const paymentId = 'pay_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);
      const subId = 'sub_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);
      const nowIso = new Date().toISOString();

      // 1. INSERT dans 'payments'
      try {
        await supabase.from('payments').insert({
          id: paymentId,
          boutique_id: boutique.id,
          patron_id: boutique.id,
          amount,
          montant: amount,
          plan: planCode,
          status: 'completed',
          payment_method: 'admin_manual',
          created_at: nowIso,
        });
      } catch (payErr) {
        console.warn('[SUPER ADMIN] Note insert payments:', payErr);
      }

      // 2. INSERT dans 'subscriptions'
      try {
        await supabase.from('subscriptions').insert({
          id: subId,
          boutique_id: boutique.id,
          patron_id: boutique.id,
          plan: planCode,
          status: 'active',
          expires_at: expiryDate,
          subscription_end_date: expiryDate,
          created_at: nowIso,
          updated_at: nowIso,
        });
      } catch (subErr) {
        console.warn('[SUPER ADMIN] Note insert subscriptions:', subErr);
      }

      // 3. UPDATE boutiques SET subscription_end_date, subscription_end, has_paid_annuel, plan, status, is_active, last_payment_amount, updated_at
      const { error: btqUpdErr } = await supabase
        .from('boutiques')
        .update({
          subscription_end_date: expiryDate,
          subscription_end: expiryDate,
          ...(isAnnuel ? { has_paid_annuel: true } : {}),
          plan: planCode,
          status: 'active',
          is_active: true,
          last_payment_amount: amount,
          updated_at: nowIso,
        })
        .eq('id', boutique.id);
      if (btqUpdErr) {
        console.error('[SUPER ADMIN] ERREUR UPDATE boutiques:', boutique.id, btqUpdErr);
      }

      try {
        await supabase
          .from('profiles')
          .update({
            subscription_end_date: expiryDate,
          })
          .eq('id', boutique.id);
      } catch (e) {}

      const { error: patUpdErr } = await supabase
        .from('patrons')
        .update({
          subscription_status: targetStatus,
          subscription_end_date: expiryDate,
          abonnement_expire: expiryDate,
          abonnement_expire_le: expiryDate,
          ...(isAnnuel ? { has_paid_annuel: true } : {}),
          is_active: true,
        })
        .eq('id', boutique.id);
      if (patUpdErr) {
        console.error('[SUPER ADMIN] ERREUR UPDATE patrons:', boutique.id, patUpdErr);
      }

      // 4. Mettre à jour immédiatement le state local React
      setBoutiques((prev) =>
        prev.map((item) =>
          item.id === boutique.id
            ? {
                ...item,
                subscription_end: expiryDate,
                status: 'actif',
                is_active: true,
                plan: planCode,
                last_payment_amount: amount,
              }
            : item
        )
      );

      showToast(
        `✅ ${boutique.nom_boutique} activée : ${planLabel} (${amount.toLocaleString('fr-FR')} F) !`,
        'success'
      );

      // 5. RÈGLE D'OR AMBASSADEUR : Bonus +60 jours UNIQUEMENT si forfait ANNUEL et PATRON PRINCIPAL (1 seule fois)
      const isMainPatronAccount =
        !boutique.id.startsWith('btq_sub_') &&
        (!boutique.patron_id || boutique.patron_id === boutique.id);
      if (isMainPatronAccount && isAnnuel) {
        try {
          const bonusRes = apiHandledReferral
            ? {
                success: Boolean(apiReferralRes?.success),
                pending: Boolean(apiReferralRes?.pending),
                alreadyRewarded: Boolean(apiReferralRes?.already_rewarded),
                parrainNom: apiReferralRes?.parrain_nom,
                reason: apiReferralRes?.reason || apiReferralRes?.error,
              }
            : await checkAndGiveReferralBonus({
                ...boutique,
                plan: planCode,
                last_payment_amount: amount,
                duration_days: durationDays,
              });

          console.log('[SUPER ADMIN] Résultat parrainage (filleul):', {
            boutiqueId: boutique.id,
            apiHandledReferral,
            bonusRes,
          });

          if (bonusRes.success && bonusRes.parrainNom) {
            setTimeout(() => {
              showToast(
                `🎉 Bonus Ambassadeur : +60j offerts à ${bonusRes.parrainNom} car ${boutique.nom_boutique} a pris 1 AN !`,
                'success'
              );
            }, 1200);
          } else if (bonusRes.pending) {
            setTimeout(() => {
              showToast(
                `⏳ Récompense Ambassadeur mise en attente pour ${bonusRes.parrainNom || 'le parrain'} (pas encore en abonnement 1 AN).`,
                'info'
              );
            }, 1200);
          } else if (!bonusRes.alreadyRewarded && boutique.referred_by && bonusRes.reason) {
            setTimeout(() => {
              showToast(
                `⚠️ Parrainage non déclenché : ${bonusRes.reason}`,
                'error'
              );
            }, 1200);
          }

          const unlockRes = apiHandledReferral
            ? {
                success: Boolean(apiUnlockedRes?.success),
                unlockedCount: Number(apiUnlockedRes?.unlocked_count) || 0,
                totalBonusDays: Number(apiUnlockedRes?.total_bonus_days) || 0,
                reason: apiUnlockedRes?.reason,
              }
            : await unlockPendingReferralBonuses(boutique.id);

          console.log('[SUPER ADMIN] Résultat déblocage en attente (parrain):', {
            parrainId: boutique.id,
            apiHandledReferral,
            unlockRes,
          });

          if (unlockRes.unlockedCount > 0) {
            setTimeout(() => {
              showToast(
                `🔓 ${unlockRes.unlockedCount} récompense(s) en attente débloquée(s) : +${unlockRes.totalBonusDays} jours offerts à ${boutique.nom_boutique} !`,
                'success'
              );
            }, 1800);
          } else if (!unlockRes.success && unlockRes.reason && !unlockRes.reason.toLowerCase().includes('non abonné')) {
            setTimeout(() => {
              showToast(
                `⚠️ Déblocage récompenses en attente : ${unlockRes.reason}`,
                'error'
              );
            }, 1800);
          }
        } catch (bonusErr: any) {
          console.error('[SUPER ADMIN] Erreur bonus ambassadeur:', bonusErr);
          showToast(`⚠️ Erreur parrainage : ${bonusErr?.message || 'inconnue'}`, 'error');
        }
      }

      await Promise.all([loadBoutiques(), loadReferrals()]);
    } catch (err: any) {
      console.error('[SUPER ADMIN] Erreur activation:', err);
      showToast("Erreur lors de l'activation", 'error');
    }
  };

  // Action : Bloquer / Débloquer
  const handleToggleBlockBoutique = async (boutique: AdminBoutique) => {
    const newActiveState = !boutique.is_active;
    const nowIso = new Date().toISOString();
    try {
      let apiSucceeded = false;
      try {
        const res = await adminFetch('/api/admin/boutiques/toggle-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ boutique_id: boutique.id, is_active: newActiveState }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          apiSucceeded = Boolean(data?.success !== false);
        }
      } catch {}

      if (!apiSucceeded) {
        const { error: btqErr } = await supabase
          .from('boutiques')
          .update({
            is_active: newActiveState,
            status: newActiveState ? 'active' : 'bloque',
            updated_at: nowIso,
          })
          .eq('id', boutique.id);
        if (btqErr) throw btqErr;

        await supabase
          .from('patrons')
          .update({ is_active: newActiveState })
          .eq('id', boutique.id);

        try {
          await supabase.from('audit_logs').insert([
            {
              id: `aud_sa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              boutique_id: boutique.id,
              patron_id: boutique.id,
              employe_id: null,
              employe_nom: 'Super Admin',
              employe_role: 'super_admin',
              action: newActiveState ? 'boutique_debloquee' : 'boutique_bloquee',
              details: newActiveState
                ? `Boutique ${boutique.nom_boutique || boutique.id} débloquée par Super Admin`
                : `Boutique ${boutique.nom_boutique || boutique.id} bloquée par Super Admin`,
              created_at: nowIso,
            },
          ]);
        } catch {}
      }

      showToast(
        newActiveState
          ? `Boutique ${boutique.nom_boutique} débloquée`
          : `Boutique ${boutique.nom_boutique} bloquée`,
        'info'
      );
      await loadBoutiques();
    } catch (err: any) {
      showToast(err?.message || 'Erreur lors du changement de statut', 'error');
    }
  };

  // Action : Prolonger (+30 jours par défaut)
  const handleProlonger = async (boutique: AdminBoutique, daysToAdd: number = 30) => {
    try {
      const now = new Date();
      let ancienneDateFin: Date;
      if (boutique.subscription_end) {
        ancienneDateFin = new Date(boutique.subscription_end);
        if (isNaN(ancienneDateFin.getTime())) ancienneDateFin = now;
      } else {
        ancienneDateFin = now;
      }

      const baseDate = ancienneDateFin > now ? ancienneDateFin : now;
      const nouvelleDate = new Date(baseDate.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
      const nouvelleDateIso = nouvelleDate.toISOString();
      const dateFrFormatted = nouvelleDate.toLocaleDateString('fr-FR');

      console.log("Prolongation OK", nouvelleDate);

      const existingPlanLower = (boutique.plan || '').toLowerCase().trim();
      const existingAmt = Number(boutique.last_payment_amount) || 0;
      const isExistingAvance =
        existingPlanLower.includes('populaire_avance') ||
        existingPlanLower.includes('avance') ||
        existingPlanLower.includes('avancé') ||
        existingPlanLower.includes('33000') ||
        (existingAmt === 33000 && !existingPlanLower.includes('pro'));
      const isExistingPro =
        !isExistingAvance &&
        !existingPlanLower.includes('populaire') &&
        !existingPlanLower.includes('prolonge') &&
        !existingPlanLower.includes('16500') &&
        (existingPlanLower === 'pro' ||
          existingPlanLower.startsWith('pro_') ||
          existingAmt >= 50000 ||
          existingAmt === 6100);
      const preservedPlan = isExistingAvance
        ? 'populaire_avance'
        : isExistingPro
        ? boutique.plan || 'pro'
        : 'populaire';
      const preservedStatus = isExistingAvance ? 'populaire_avance' : isExistingPro ? 'pro' : 'populaire';

      // 1. Update Supabase table boutiques (exact columns only — ne jamais transformer Populaire/Essai en PRO)
      try {
        await supabase
          .from('boutiques')
          .update({
            subscription_end_date: nouvelleDateIso,
            subscription_end: nouvelleDateIso,
            is_active: true,
            status: 'active',
            plan: preservedPlan,
            updated_at: now.toISOString(),
          })
          .eq('id', boutique.id);
      } catch (errB) {}

      // 2. Update Supabase table patrons (colonnes réelles de production uniquement)
      try {
        const { error: patProlErr } = await supabase
          .from('patrons')
          .update({
            subscription_end_date: nouvelleDateIso,
            abonnement_expire: nouvelleDateIso,
            abonnement_expire_le: nouvelleDateIso,
            is_active: true,
            subscription_status: preservedStatus,
          })
          .eq('id', boutique.id);
        if (patProlErr) {
          console.error('[SUPER ADMIN] ERREUR UPDATE patrons prolongation:', boutique.id, patProlErr);
        }
      } catch (errP) {
        console.error('[SUPER ADMIN] Exception UPDATE patrons prolongation:', boutique.id, errP);
      }

      // 4. Update Backend API
      try {
        await adminFetch('/api/admin/boutiques/prolong', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            boutique_id: boutique.id,
            add_days: daysToAdd,
            new_end_date: nouvelleDateIso,
          }),
        });
      } catch {}

      // 5. Mise à jour immédiate du state local React (FIN ABONNEMENT et jours restants changent direct)
      setBoutiques((prev) =>
        prev.map((item) =>
          item.id === boutique.id
            ? {
                ...item,
                subscription_end: nouvelleDateIso,
                status: 'actif',
                is_active: true,
                plan: preservedPlan,
              }
            : item
        )
      );

      setProlongModal({ isOpen: false, boutique: null, days: 30 });

      // 6. Toast obligatoire
      showToast(`Prolongé de ${daysToAdd} jours - Nouvelle fin : ${dateFrFormatted}`, 'success');

      // 7. Recharger la liste depuis la base
      await loadBoutiques();
    } catch (err: any) {
      console.error('[SUPER ADMIN] Erreur prolongation:', err);
      showToast('Erreur lors de la prolongation', 'error');
    }
  };

  const handleProlongBoutique = handleProlonger;
  const prolongerAbonnement = handleProlonger;

  // Action : Supprimer
  const handleDeleteBoutique = async (boutique: AdminBoutique) => {
    if (
      !confirm(
        `ATTENTION SUPER ADMIN : Voulez-vous vraiment supprimer définitivement la boutique "${boutique.nom_boutique}" ? Toutes ses données seront effacées.`
      )
    ) {
      return;
    }

    try {
      try {
        await adminFetch(`/api/admin/boutiques/${boutique.id}`, { method: 'DELETE' });
      } catch {}

      await supabase.from('boutiques').delete().eq('id', boutique.id);
      await supabase.from('patrons').delete().eq('id', boutique.id);

      showToast(`Boutique "${boutique.nom_boutique}" supprimée définitivement`, 'info');
      await loadBoutiques();
    } catch (err: any) {
      showToast('Erreur lors de la suppression', 'error');
    }
  };

  // Basculer l'affichage du PIN
  const togglePinVisibility = (id: string) => {
    setVisiblePins((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // ============================================================================
  // CALCUL DES STATS & FILTRES
  // ============================================================================
  const stats = useMemo(() => {
    const total = boutiques.length;
    const now = new Date();
    const actives = boutiques.filter((b) => {
      if (!b.is_active || b.status === 'bloque') return false;
      if (!b.subscription_end) return true;
      return new Date(b.subscription_end) >= now;
    }).length;

    const expirees = boutiques.filter((b) => {
      if (b.status === 'expire') return true;
      if (b.subscription_end && new Date(b.subscription_end) < now) return true;
      return false;
    }).length;

    const revenuTotal = boutiques.reduce((sum, b) => sum + (Number(b.last_payment_amount) || 0), 0);

    return { total, actives, expirees, revenuTotal };
  }, [boutiques]);

  const boutiqueGroupsMap = useMemo(() => {
    return computeBoutiqueGroups(boutiques);
  }, [boutiques]);

  const filteredBoutiques = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = new Date();

    return boutiques.filter((b) => {
      // Filtre statut
      if (statusFilter === 'actif') {
        const isExp = b.subscription_end ? new Date(b.subscription_end) < now : false;
        if (!b.is_active || b.status === 'bloque' || isExp) return false;
      } else if (statusFilter === 'expire') {
        const isExp = b.subscription_end ? new Date(b.subscription_end) < now : false;
        if (!isExp && b.status !== 'expire') return false;
      } else if (statusFilter === 'bloque') {
        if (b.is_active && b.status !== 'bloque') return false;
      }

      // Filtre recherche
      if (!q) return true;
      const matchNom = (b.nom_personne || '').toLowerCase().includes(q);
      const matchBoutique = (b.nom_boutique || '').toLowerCase().includes(q);
      const matchQuartier = (b.quartier || '').toLowerCase().includes(q);
      const matchPhone = (b.telephone || '').toLowerCase().includes(q) || (b.whatsapp_number || '').toLowerCase().includes(q);
      const matchPin = (b.pin_code || '').includes(q);

      return matchNom || matchBoutique || matchQuartier || matchPhone || matchPin;
    });
  }, [boutiques, searchQuery, statusFilter]);

  const filteredReferrals = useMemo(() => {
    const q = referralsSearch.trim().toLowerCase();
    if (!q) return referrals;
    return referrals.filter((r) => {
      const pNom = (r.parrain_nom || '').toLowerCase();
      const pCode = (r.parrain_code || '').toLowerCase();
      const fNom = (r.filleul_nom || '').toLowerCase();
      const fCode = (r.filleul_code || '').toLowerCase();
      const st = (r.status || '').toLowerCase();
      return pNom.includes(q) || pCode.includes(q) || fNom.includes(q) || fCode.includes(q) || st.includes(q);
    });
  }, [referrals, referralsSearch]);

  // ============================================================================
  // RENDU 1 : FORMULAIRE DE CONNEXION SUPER ADMIN (SI NON CONNECTÉ)
  // ============================================================================
  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 text-white flex flex-col justify-center items-center p-4 select-none">
        {/* Toast */}
        {toast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50">
            <div
              className={`px-5 py-3 rounded-2xl shadow-2xl text-sm font-black flex items-center gap-2 ${
                toast.type === 'success'
                  ? 'bg-emerald-600 text-white'
                  : toast.type === 'error'
                  ? 'bg-rose-600 text-white'
                  : 'bg-blue-600 text-white'
              }`}
            >
              <span>{toast.message}</span>
            </div>
          </div>
        )}

        <div className="w-full max-w-md bg-white/10 backdrop-blur-xl border border-white/20 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6">
          {/* Logo et titre */}
          <div className="text-center space-y-2">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-amber-500 to-amber-300 mx-auto flex items-center justify-center text-slate-950 shadow-lg">
              <Shield className="w-9 h-9 stroke-[2.5]" />
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
              SUPER ADMIN
            </h1>
            <p className="text-xs sm:text-sm font-bold text-amber-300 uppercase tracking-widest">
              EFA ACONTA • DIRECTION EFA TECH
            </p>
            <p className="text-xs text-slate-300">
              Accès confidentiel réservé aux administrateurs.
            </p>
          </div>

          {/* Message d'erreur */}
          {loginError && (
            <div className="p-3.5 rounded-2xl bg-rose-500/20 border border-rose-500/50 text-rose-200 text-xs sm:text-sm font-black flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 shrink-0 text-rose-400" />
              <span>{loginError}</span>
            </div>
          )}

          {/* Formulaire Email + Mot de passe OU Étape 2 (2FA Google Authenticator) */}
          {loginStep === 'credentials' ? (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-black uppercase tracking-wider text-slate-300 mb-1.5">
                  Email Super Admin :
                </label>
                <div className="relative">
                  <input
                    type="email"
                    required
                    placeholder="admin@efa-aconta.com"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    className="w-full px-4 py-3.5 rounded-2xl bg-white/10 border border-white/20 text-white placeholder-slate-400 font-bold text-base focus:border-amber-400 focus:bg-white/15 outline-none transition"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-black uppercase tracking-wider text-slate-300 mb-1.5">
                  Mot de passe :
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    placeholder="••••••••"
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    className="w-full px-4 py-3.5 rounded-2xl bg-white/10 border border-white/20 text-white placeholder-slate-400 font-bold text-base focus:border-amber-400 focus:bg-white/15 outline-none transition pr-12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition cursor-pointer p-1"
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={isLoggingIn || isLockedOut}
                  className="w-full py-4 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 active:scale-98 text-slate-950 font-black text-base shadow-lg shadow-amber-500/25 transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <KeyRound className="w-5 h-5" />
                  <span>{isLoggingIn ? 'Vérification...' : 'CONNEXION SUPER ADMIN 🔐'}</span>
                </button>
                {isLockedOut && (
                  <p className="mt-2 text-center text-xs font-black text-rose-400">
                    Trop de tentatives, réessayez dans 5 minutes. Il reste {Math.max(1, Math.ceil(lockRemainingSeconds / 60))} min.
                  </p>
                )}
                <p className="mt-2 text-center text-[11px] font-semibold text-slate-400">
                  3 tentatives max, blocage 5 min.
                </p>
              </div>
            </form>
          ) : (
            <form onSubmit={handleVerify2faLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-black uppercase tracking-wider text-slate-300 mb-1.5">
                  {useBackupCodeMode
                    ? 'Code de secours à usage unique :'
                    : 'Entrez le code à 6 chiffres de Google Authenticator'}
                </label>
                <input
                  type="text"
                  inputMode={useBackupCodeMode ? 'text' : 'numeric'}
                  autoComplete="one-time-code"
                  required
                  maxLength={useBackupCodeMode ? 12 : 6}
                  placeholder={useBackupCodeMode ? 'ABCD-EFGH' : '000000'}
                  value={twoFactorCodeInput}
                  onChange={(e) => setTwoFactorCodeInput(e.target.value)}
                  className="w-full px-4 py-3.5 rounded-2xl bg-white/10 border border-white/20 text-white placeholder-slate-400 font-mono font-black text-center tracking-widest text-xl focus:border-amber-400 focus:bg-white/15 outline-none transition"
                />
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={isLoggingIn || isLockedOut}
                  className="w-full py-4 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 active:scale-98 text-slate-950 font-black text-base shadow-lg shadow-amber-500/25 transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <ShieldCheck className="w-5 h-5" />
                  <span>{isLoggingIn ? 'Vérification...' : 'VALIDER LE CODE 🔐'}</span>
                </button>
                {isLockedOut && (
                  <p className="mt-2 text-center text-xs font-black text-rose-400">
                    Trop de tentatives, réessayez dans 5 minutes. Il reste {Math.max(1, Math.ceil(lockRemainingSeconds / 60))} min.
                  </p>
                )}
                <p className="mt-2 text-center text-[11px] font-semibold text-slate-400">
                  3 tentatives max, blocage 5 min.
                </p>
              </div>

              <div className="flex items-center justify-between pt-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setUseBackupCodeMode(!useBackupCodeMode);
                    setTwoFactorCodeInput('');
                    setLoginError(null);
                  }}
                  className="font-bold text-amber-300 hover:text-amber-200 underline cursor-pointer"
                >
                  {useBackupCodeMode ? 'Utiliser Google Authenticator' : 'Utiliser un code de secours'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoginStep('credentials');
                    setPending2faToken(null);
                    setTwoFactorCodeInput('');
                    setLoginError(null);
                  }}
                  className="font-bold text-slate-400 hover:text-white cursor-pointer"
                >
                  ← Retour
                </button>
              </div>
            </form>
          )}

          {/* Lien retour client */}
          <div className="pt-2 text-center border-t border-white/10">
            <button
              type="button"
              onClick={() => {
                if (onNavigateToClient) {
                  onNavigateToClient();
                } else {
                  window.history.pushState({}, '', '/');
                  window.location.reload();
                }
              }}
              className="text-xs font-bold text-slate-400 hover:text-amber-300 inline-flex items-center gap-1 transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Retour à l'application Caisse EFA</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // RENDU 2 : DASHBOARD SUPER ADMIN COMPLET (SI CONNECTÉ)
  // ============================================================================
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 select-none pb-20">
      {/* Toast */}
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-4">
          <div
            className={`px-5 py-3 rounded-2xl shadow-2xl text-sm font-black flex items-center gap-2 ${
              toast.type === 'success'
                ? 'bg-emerald-600 text-white shadow-emerald-500/30'
                : toast.type === 'error'
                ? 'bg-rose-600 text-white shadow-rose-500/30'
                : 'bg-blue-600 text-white shadow-blue-500/30'
            }`}
          >
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* HEADER SUPER ADMIN */}
      <header className="bg-slate-900 text-white sticky top-0 z-40 shadow-md border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 py-3.5 sm:px-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500 flex items-center justify-center text-slate-950 font-black shadow-md">
              <Shield className="w-6 h-6 stroke-[2.5]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-xl font-black tracking-tight text-white">
                  SUPER ADMIN - EFA ACONTA
                </h1>
                <span className="px-2 py-0.5 rounded-md bg-amber-500 text-slate-950 text-[10px] font-black uppercase">
                  DIRECTEUR
                </span>
              </div>
              <p className="text-[11px] font-semibold text-slate-400">
                Gestion centrale des boutiques, activations manuelles et codes PIN
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Bouton WhatsApp assistance */}
            <a
              href={`https://wa.me/${whatsappNumber}`}
              target="_blank"
              rel="noreferrer"
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black text-xs flex items-center gap-1.5 shadow-sm transition"
              title="Ouvrir WhatsApp direction"
            >
              <MessageCircle className="w-4 h-4" />
              <span className="hidden sm:inline">WhatsApp</span>
            </a>

            {/* Actualiser */}
            <button
              type="button"
              onClick={loadBoutiques}
              disabled={isLoadingData}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-black text-xs flex items-center gap-1.5 border border-slate-700 transition cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isLoadingData ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Actualiser</span>
            </button>

            {/* Déconnexion */}
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-2 rounded-xl bg-rose-600/90 hover:bg-rose-600 active:scale-95 text-white font-black text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Quitter</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* a) SECTION STATS EN CARTES */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
          {/* Total Boutiques */}
          <div className="bg-white p-4 sm:p-5 rounded-3xl border-2 border-slate-200 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-slate-500">
                Total Boutiques
              </p>
              <p className="text-2xl sm:text-3xl font-black text-slate-900 mt-1">
                {stats.total}
              </p>
              <span className="text-[11px] font-bold text-slate-400">Boutiques créées</span>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600">
              <Store className="w-6 h-6 stroke-[2.5]" />
            </div>
          </div>

          {/* Boutiques Actives */}
          <div className="bg-white p-4 sm:p-5 rounded-3xl border-2 border-emerald-200 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-emerald-700">
                Actives
              </p>
              <p className="text-2xl sm:text-3xl font-black text-emerald-600 mt-1">
                {stats.actives}
              </p>
              <span className="text-[11px] font-bold text-emerald-600">En cours de validité</span>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
              <CheckCircle2 className="w-6 h-6 stroke-[2.5]" />
            </div>
          </div>

          {/* Boutiques Expirées */}
          <div className="bg-white p-4 sm:p-5 rounded-3xl border-2 border-rose-200 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-rose-700">
                Expirées
              </p>
              <p className="text-2xl sm:text-3xl font-black text-rose-600 mt-1">
                {stats.expirees}
              </p>
              <span className="text-[11px] font-bold text-rose-600">À réactiver</span>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
              <AlertTriangle className="w-6 h-6 stroke-[2.5]" />
            </div>
          </div>

          {/* Revenu Total */}
          <div className="bg-white p-4 sm:p-5 rounded-3xl border-2 border-amber-200 shadow-sm flex items-center justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-amber-800">
                Revenu Total
              </p>
              <p className="text-2xl sm:text-3xl font-black text-amber-600 mt-1">
                {stats.revenuTotal.toLocaleString('fr-FR')} F
              </p>
              <span className="text-[11px] font-bold text-amber-700">Paiements encaissés</span>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
              <DollarSign className="w-6 h-6 stroke-[2.5]" />
            </div>
          </div>

          {/* Total Parrainages Annuels Validés */}
          <div className="bg-white p-4 sm:p-5 rounded-3xl border-2 border-indigo-200 shadow-sm flex items-center justify-between col-span-2 sm:col-span-1">
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-indigo-700">
                Parrainages 1 AN
              </p>
              <p className="text-2xl sm:text-3xl font-black text-indigo-600 mt-1">
                {annualReferralsCount}
              </p>
              <span className="text-[11px] font-bold text-indigo-500">Validés (+60j offerts)</span>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600">
              <Award className="w-6 h-6 stroke-[2.5]" />
            </div>
          </div>
        </div>

        {/* SÉLECTEUR D'ONGLET PRINCIPAL SUPER ADMIN */}
        <div className="flex flex-wrap items-center gap-2 p-1.5 rounded-2xl bg-slate-900 w-fit">
          <button
            type="button"
            onClick={() => setActiveView('boutiques')}
            className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer flex items-center gap-2 ${
              activeView === 'boutiques'
                ? 'bg-amber-400 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Store className="w-4 h-4" />
            <span>Boutiques Réseau ({boutiques.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveView('referrals')}
            className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer flex items-center gap-2 ${
              activeView === 'referrals'
                ? 'bg-amber-400 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Gift className="w-4 h-4" />
            <span>Parrainages & Bonus 2 Mois ({referrals.length})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveView('security');
              load2faStatus();
            }}
            className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer flex items-center gap-2 ${
              activeView === 'security'
                ? 'bg-amber-400 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Paramètres • Sécurité</span>
          </button>
        </div>

        {/* VUE 1 : GESTION DES BOUTIQUES RÉSEAU */}
        {activeView === 'boutiques' && (
          <>
            {/* b) BARRE DE RECHERCHE INSTANTANÉE & FILTRES */}
            <div className="bg-white p-4 rounded-3xl border-2 border-slate-200 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            {/* Barre de recherche */}
            <div className="relative flex-1">
              <Search className="w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Rechercher par nom personne ou nom boutique..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-slate-50 border-2 border-slate-200 text-slate-900 font-bold text-sm focus:border-amber-500 focus:bg-white outline-none transition"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Filtres de statut */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`px-3 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
                  statusFilter === 'all'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Tous ({boutiques.length})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('actif')}
                className={`px-3 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
                  statusFilter === 'actif'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                Actifs ({stats.actives})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('expire')}
                className={`px-3 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
                  statusFilter === 'expire'
                    ? 'bg-rose-600 text-white'
                    : 'bg-rose-50 text-rose-800 hover:bg-rose-100'
                }`}
              >
                Expirés ({stats.expirees})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('bloque')}
                className={`px-3 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
                  statusFilter === 'bloque'
                    ? 'bg-amber-600 text-white'
                    : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                Bloqués
              </button>
            </div>
          </div>
        </div>

        {/* c) TABLEAU RESPONSIVE DES BOUTIQUES */}
        <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-sm overflow-hidden">
          {isLoadingData ? (
            <div className="p-12 text-center space-y-3">
              <div className="w-10 h-10 border-4 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-sm font-black text-slate-600">Chargement des boutiques...</p>
            </div>
          ) : filteredBoutiques.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Store className="w-12 h-12 text-slate-300 mx-auto" />
              <p className="text-base font-black text-slate-700">Aucune boutique trouvée</p>
              <p className="text-xs text-slate-400">
                {searchQuery
                  ? `Aucun résultat pour "${searchQuery}"`
                  : 'Aucune boutique enregistrée pour le moment.'}
              </p>
            </div>
          ) : (
            <>
              {/* VUE MOBILE CARTES (< 768px) OPTIMISÉE POUR 360px */}
              <div className="block md:hidden divide-y divide-slate-200">
                {filteredBoutiques.map((b) => {
                  const isPinRevealed = visiblePins[b.id];
                  const now = new Date();
                  const subEnd = b.subscription_end ? new Date(b.subscription_end) : null;
                  const isExpired = subEnd ? subEnd < now : false;
                  let daysRemaining: number | null = null;
                  if (subEnd) {
                    daysRemaining = Math.ceil((subEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                  }

                  const groupInfo = boutiqueGroupsMap.get(b.id) || {
                    isPrincipale: true,
                    boutiqueIndex: 1,
                    totalInGroup: 1,
                    principale: b,
                    isSubOfPro: false,
                    subBadgeText: 'Boutique 1 - Incluse PRO Principale',
                  };

                  return (
                    <div key={`mob-${b.id}`} className="p-4 space-y-3 bg-white">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-black text-slate-900 text-sm block">{b.nom_personne}</span>
                            {groupInfo.isPrincipale ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-500 text-slate-950 shadow-2xs">
                                PRINCIPALE
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-200 text-slate-700">
                                BOUTIQUE {groupInfo.boutiqueIndex}
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-bold text-amber-700 flex items-center gap-1">
                            <Store className="w-3.5 h-3.5 text-amber-600" />
                            <span>{b.nom_boutique}</span>
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {(() => {
                            const badge = getPlanBadge(b, groupInfo);
                            if (!badge) return null;
                            return (
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] uppercase ${badge.className}`}>
                                {badge.label}
                              </span>
                            );
                          })()}
                          {!b.is_active || b.status === 'bloque' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-black uppercase">
                              Bloqué
                            </span>
                          ) : isExpired ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-black uppercase">
                              Expiré
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                              Actif
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs font-semibold text-slate-600 bg-slate-50 p-2.5 rounded-2xl border border-slate-200">
                        <div>
                          <span className="text-[10px] uppercase text-slate-400 font-bold block">Code PIN</span>
                          <div className="inline-flex items-center gap-1">
                            <span className="font-mono font-black text-slate-900 text-xs">
                              {isPinRevealed ? b.pin_code : '••••'}
                            </span>
                            <button
                              type="button"
                              onClick={() => togglePinVisibility(b.id)}
                              className="text-slate-500 hover:text-slate-900 p-0.5 cursor-pointer"
                            >
                              {isPinRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>

                        <div>
                          <span className="text-[10px] uppercase text-slate-400 font-bold block">Fin Abonnement</span>
                          {(() => {
                            const effectiveEnd = (subEnd && groupInfo.isPrincipale) ? subEnd : (groupInfo.principale?.subscription_end ? new Date(groupInfo.principale.subscription_end) : subEnd);
                            const effectiveExpired = effectiveEnd ? now > effectiveEnd : isExpired;
                            const effectiveRemaining = effectiveEnd ? Math.ceil((effectiveEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : daysRemaining;
                            return (
                              <>
                                <span className="font-black text-slate-900 text-xs block">
                                  {effectiveEnd ? effectiveEnd.toLocaleDateString('fr-FR') : 'Pas de date'}
                                </span>
                                <span className={`text-[10px] font-black ${effectiveExpired ? 'text-rose-600' : (effectiveRemaining ?? 0) <= 7 ? 'text-amber-600' : 'text-emerald-600'}`}>
                                  {effectiveEnd
                                    ? effectiveExpired
                                      ? `Expiré il y a ${Math.abs(effectiveRemaining || 0)} j`
                                      : `${effectiveRemaining} jours restants`
                                    : ''}
                                </span>
                              </>
                            );
                          })()}
                        </div>
                      </div>

                      {/* Info Parrainage Mobile */}
                      <div className="bg-indigo-50/50 p-2.5 rounded-2xl border border-indigo-100 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] uppercase font-bold text-slate-500">Parrainé par :</span>
                          <span className="font-bold text-slate-800 text-xs">
                            {b.referred_by ? (
                              <span className="text-indigo-700 font-mono font-black">
                                {b.referred_by} {b.parrain_nom ? `(${b.parrain_nom})` : ''}
                              </span>
                            ) : (
                              <span className="text-slate-400 italic">Sans parrain</span>
                            )}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] uppercase font-bold text-slate-500">Filleuls & Bonus :</span>
                          <span className="text-xs font-bold text-slate-700">
                            {b.referrals_count || 0} filleul(s) • <span className="font-black text-emerald-700">+{b.bonus_days_earned || 0}j</span>
                          </span>
                        </div>
                        <div className="flex items-center justify-between pt-0.5">
                          <span className="text-[10px] uppercase font-bold text-slate-500">Statut Bonus :</span>
                          {b.referred_by ? (
                            b.referral_bonus_given ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase inline-flex items-center gap-1">
                                <Check className="w-3 h-3 stroke-[3]" /> Bonus Donné
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-black uppercase inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" /> En attente 1 AN
                              </span>
                            )
                          ) : (
                            <span className="text-[10px] text-slate-400 italic">Sans parrain</span>
                          )}
                        </div>
                      </div>

                      {/* Contact WhatsApp Direct Mobile */}
                      {(b.whatsapp_number || b.telephone) && (
                        <a
                          href={formatWaLink(b.whatsapp_number || b.telephone)}
                          target="_blank"
                          rel="noreferrer"
                          className="w-full py-2.5 px-3 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-800 font-black text-xs flex items-center justify-center gap-2 transition shadow-xs"
                          title="Discuter directement sur WhatsApp"
                        >
                          <MessageCircle className="w-4 h-4 text-emerald-600 fill-emerald-600/20 shrink-0" />
                          <span>WhatsApp : {b.whatsapp_number || b.telephone} (Discuter direct)</span>
                        </a>
                      )}

                      {/* BOUTONS D'ACTION SUR MOBILE */}
                      {groupInfo.isSubOfPro || (!groupInfo.isPrincipale && groupInfo.principale) ? (
                        <div className="w-full py-2.5 px-3 rounded-2xl bg-slate-100 border border-slate-300 text-slate-700 font-black text-xs flex items-center justify-center gap-2 shadow-2xs">
                          <span>{groupInfo.subBadgeText || `Boutique ${groupInfo.boutiqueIndex} - Incluse PRO Principale`}</span>
                        </div>
                      ) : (
                        <div className="space-y-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleProlonger(b, 30)}
                            className="w-full py-2.5 px-3 rounded-2xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md transition border border-amber-600/30 cursor-pointer"
                            title="Prolonger de 30 jours (garde le forfait actuel)"
                          >
                            <Calendar className="w-4 h-4 stroke-[2.5]" />
                            <span>Prolonger +30j</span>
                          </button>

                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                handleActivateBoutique(
                                  b,
                                  30,
                                  tarifs.populaire_mensuel,
                                  'POPULAIRE 1 MOIS',
                                  'populaire_mensuel'
                                )
                              }
                              className="py-2 px-1.5 rounded-xl bg-yellow-100 hover:bg-yellow-200 active:scale-95 text-slate-950 font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition cursor-pointer border border-amber-400 text-center leading-tight"
                            >
                              <span>Pop 1M ({formatTarifFcfa(tarifs.populaire_mensuel)})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleActivateBoutique(
                                  b,
                                  365,
                                  tarifs.populaire_annuel,
                                  'POPULAIRE 1 AN',
                                  'populaire_annuel'
                                )
                              }
                              className="py-2 px-1.5 rounded-xl bg-yellow-400 hover:bg-yellow-500 active:scale-95 text-slate-950 font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition cursor-pointer border border-amber-500 text-center leading-tight"
                            >
                              <Sparkles className="w-3 h-3 shrink-0" />
                              <span>Pop 1A ({formatTarifFcfa(tarifs.populaire_annuel)})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleActivateBoutique(
                                  b,
                                  30,
                                  tarifs.populaire_avance_mensuel,
                                  'POPULAIRE AVANCÉ 1 MOIS',
                                  'populaire_avance_mensuel'
                                )
                              }
                              className="py-2 px-1.5 rounded-xl bg-indigo-100 hover:bg-indigo-200 active:scale-95 text-indigo-950 font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition cursor-pointer border border-indigo-300 text-center leading-tight"
                            >
                              <span>Avancé 1M ({formatTarifFcfa(tarifs.populaire_avance_mensuel)})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleActivateBoutique(
                                  b,
                                  365,
                                  tarifs.populaire_avance_annuel,
                                  'POPULAIRE AVANCÉ 1 AN',
                                  'populaire_avance_annuel'
                                )
                              }
                              className="py-2 px-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition cursor-pointer text-center leading-tight"
                            >
                              <Store className="w-3 h-3 shrink-0" />
                              <span>Avancé 1A ({formatTarifFcfa(tarifs.populaire_avance_annuel)})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleActivateBoutique(
                                  b,
                                  30,
                                  tarifs.pro_mensuel,
                                  'BOUTIQUE PRO PREMIUM 1 MOIS',
                                  'pro_mensuel'
                                )
                              }
                              className="py-2 px-1.5 rounded-xl bg-blue-100 hover:bg-blue-200 active:scale-95 text-blue-950 font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition cursor-pointer border border-blue-300 text-center leading-tight"
                            >
                              <span>Pro 1M ({formatTarifFcfa(tarifs.pro_mensuel)})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleActivateBoutique(
                                  b,
                                  365,
                                  tarifs.pro_annuel,
                                  'BOUTIQUE PRO PREMIUM 1 AN',
                                  'pro_annuel'
                                )
                              }
                              className="py-2 px-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-black text-[11px] flex items-center justify-center gap-1 shadow-xs transition cursor-pointer text-center leading-tight"
                            >
                              <Crown className="w-3 h-3 shrink-0" />
                              <span>Pro 1A ({formatTarifFcfa(tarifs.pro_annuel)})</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleToggleBlockBoutique(b)}
                          className={`py-2 px-2 rounded-xl font-black text-xs flex items-center justify-center gap-1 shadow-xs transition cursor-pointer ${
                            b.is_active && b.status !== 'bloque' ? 'bg-slate-200 text-slate-800' : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {b.is_active && b.status !== 'bloque' ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                          <span>{b.is_active && b.status !== 'bloque' ? 'Bloquer' : 'Débloquer'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteBoutique(b)}
                          className="py-2 px-2 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 font-black text-xs flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Supprimer</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* VUE TABLEAU DESKTOP (>= 768px) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-600">
                      <th className="py-4 px-4">Boutique</th>
                      <th className="py-4 px-4">WhatsApp / Contact</th>
                      <th className="py-4 px-4">Parrainé par</th>
                      <th className="py-4 px-3 text-center">Filleuls</th>
                      <th className="py-4 px-3 text-center">Bonus Jours</th>
                      <th className="py-4 px-4">Statut Bonus</th>
                      <th className="py-4 px-4">Fin Abonnement</th>
                      <th className="py-4 px-4 text-right">Actions Super Admin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs sm:text-sm font-bold text-slate-800">
                    {filteredBoutiques.map((b) => {
                      const isPinRevealed = visiblePins[b.id];
                      const now = new Date();
                      const subEnd = b.subscription_end ? new Date(b.subscription_end) : null;
                      const isExpired = subEnd ? subEnd < now : false;

                      let daysRemaining: number | null = null;
                      if (subEnd) {
                        daysRemaining = Math.ceil(
                          (subEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
                        );
                      }

                      const groupInfo = boutiqueGroupsMap.get(b.id) || {
                        isPrincipale: true,
                        boutiqueIndex: 1,
                        totalInGroup: 1,
                        principale: b,
                        isSubOfPro: false,
                        subBadgeText: 'Boutique 1 - Incluse PRO Principale',
                      };

                      return (
                        <tr
                          key={b.id}
                          className="hover:bg-slate-50/80 transition duration-150"
                        >
                          {/* 1. Boutique */}
                          <td className="py-4 px-4">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center font-black text-xs shrink-0">
                                <Store className="w-4 h-4 text-amber-600" />
                              </div>
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-black text-slate-900 block">
                                    {b.nom_boutique}
                                  </span>
                                  {groupInfo.isPrincipale ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-500 text-slate-950 shadow-2xs">
                                      PRINCIPALE
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-200 text-slate-700">
                                      BOUTIQUE {groupInfo.boutiqueIndex}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 text-xs text-slate-500 font-bold">
                                  <span>👤 {b.nom_personne}</span>
                                </div>
                                <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                                  {(() => {
                                    const badge = getPlanBadge(b, groupInfo);
                                    if (!badge) return null;
                                    return (
                                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] uppercase ${badge.className}`}>
                                        {badge.label}
                                      </span>
                                    );
                                  })()}
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 font-mono text-[11px]">
                                    PIN: {isPinRevealed ? b.pin_code : '••••'}
                                    <button
                                      type="button"
                                      onClick={() => togglePinVisibility(b.id)}
                                      className="text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
                                    >
                                      {isPinRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                    </button>
                                  </span>
                                  {b.referral_code && (
                                    <span className="text-[10px] text-slate-400 font-mono">
                                      Code: {b.referral_code}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* 2. Contact WhatsApp Direct */}
                          <td className="py-4 px-4 whitespace-nowrap">
                            {b.whatsapp_number || b.telephone ? (
                              <div className="space-y-1">
                                <a
                                  href={formatWaLink(b.whatsapp_number || b.telephone)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-black text-xs transition shadow-2xs"
                                  title={`Discuter directement sur WhatsApp avec ${b.nom_personne}`}
                                >
                                  <MessageCircle className="w-3.5 h-3.5 text-emerald-600 fill-emerald-600/20 shrink-0" />
                                  <span>{b.whatsapp_number || b.telephone}</span>
                                </a>
                                {b.telephone && b.whatsapp_number && b.telephone !== b.whatsapp_number && (
                                  <div className="text-[11px] font-bold text-slate-500 flex items-center gap-1 pl-1">
                                    <Phone className="w-3 h-3 text-slate-400" />
                                    <span>{b.telephone}</span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400 italic">Non renseigné</span>
                            )}
                          </td>

                          {/* 3. Parrainé par (code + nom) */}
                          <td className="py-4 px-4 whitespace-nowrap">
                            {b.referred_by ? (
                              <div>
                                <span className="font-mono font-black text-xs text-indigo-700 block">
                                  {b.referred_by}
                                </span>
                                <span className="text-xs font-bold text-slate-600 block">
                                  {b.parrain_nom || 'Parrain EFA'}
                                </span>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400 italic">Sans parrain</span>
                            )}
                          </td>

                          {/* 3. Filleuls (count) */}
                          <td className="py-4 px-3 text-center">
                            <span className="inline-block px-2.5 py-1 rounded-xl bg-slate-100 font-black text-xs text-slate-900">
                              {b.referrals_count || 0}
                            </span>
                          </td>

                          {/* 4. Bonus Jours */}
                          <td className="py-4 px-3 text-center whitespace-nowrap">
                            {(b.bonus_days_earned || 0) > 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-black text-xs">
                                +{b.bonus_days_earned}j
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400 font-bold">0j</span>
                            )}
                          </td>

                          {/* 5. Statut Bonus */}
                          <td className="py-4 px-4 whitespace-nowrap">
                            {b.referred_by ? (
                              b.referral_bonus_given ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-black uppercase">
                                  <Check className="w-3.5 h-3.5 stroke-[3] text-emerald-600" />
                                  <span>Bonus Donné</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 text-[11px] font-black uppercase">
                                  <Clock className="w-3 h-3 text-amber-700" />
                                  <span>En attente 1 AN</span>
                                </span>
                              )
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">
                                Sans parrain
                              </span>
                            )}
                          </td>

                          {/* 6. Fin Abonnement */}
                          <td className="py-4 px-4 whitespace-nowrap text-xs">
                            {(() => {
                              const effectiveEnd = (subEnd && groupInfo.isPrincipale) ? subEnd : (groupInfo.principale?.subscription_end ? new Date(groupInfo.principale.subscription_end) : subEnd);
                              const effectiveExpired = effectiveEnd ? now > effectiveEnd : isExpired;
                              const effectiveRemaining = effectiveEnd ? Math.ceil((effectiveEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : daysRemaining;
                              if (!effectiveEnd) return <span className="text-slate-400 italic">Pas de date</span>;
                              return (
                                <div>
                                  <span className="font-black text-slate-800 block">
                                    {effectiveEnd.toLocaleDateString('fr-FR')}
                                  </span>
                                  <span
                                    className={`text-[10px] font-black ${
                                      effectiveExpired
                                        ? 'text-rose-600'
                                        : (effectiveRemaining ?? 0) <= 7
                                        ? 'text-amber-600'
                                        : 'text-emerald-600'
                                    }`}
                                  >
                                    {effectiveExpired
                                      ? `Expiré il y a ${Math.abs(effectiveRemaining || 0)} j`
                                      : `${effectiveRemaining} jours restants`}
                                  </span>
                                  <div className="mt-1">
                                    {!b.is_active || b.status === 'bloque' ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-black uppercase">
                                        Bloqué
                                      </span>
                                    ) : effectiveExpired ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-black uppercase">
                                        Expiré
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                                        Actif
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })()}
                          </td>

                          {/* 7. d) Actions Super Admin */}
                          <td className="py-4 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                              {groupInfo.isSubOfPro || (!groupInfo.isPrincipale && groupInfo.principale) ? (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 border border-slate-300 font-black text-xs shadow-2xs">
                                  {groupInfo.subBadgeText || `Boutique ${groupInfo.boutiqueIndex} - Incluse PRO Principale`}
                                </span>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleProlonger(b, 30)}
                                    className="px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-slate-950 font-black text-xs transition cursor-pointer shadow-xs flex items-center gap-1 border border-amber-600/30"
                                    title="Prolonger de 30 jours (garde le forfait actuel)"
                                  >
                                    <Calendar className="w-3.5 h-3.5 stroke-[2.5]" />
                                    <span>+30j</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActivateBoutique(
                                        b,
                                        30,
                                        tarifs.populaire_mensuel,
                                        'POPULAIRE 1 MOIS',
                                        'populaire_mensuel'
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-xl bg-yellow-100 hover:bg-yellow-200 active:scale-95 text-slate-950 font-black text-[11px] transition cursor-pointer shadow-xs border border-amber-400"
                                  >
                                    Pop 1M ({formatTarifFcfa(tarifs.populaire_mensuel)})
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActivateBoutique(
                                        b,
                                        365,
                                        tarifs.populaire_annuel,
                                        'POPULAIRE 1 AN',
                                        'populaire_annuel'
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-xl bg-yellow-400 hover:bg-yellow-500 active:scale-95 text-slate-950 font-black text-[11px] transition cursor-pointer shadow-xs flex items-center gap-1 border border-amber-500"
                                  >
                                    <Sparkles className="w-3 h-3 text-slate-950" />
                                    <span>Pop 1A ({formatTarifFcfa(tarifs.populaire_annuel)})</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActivateBoutique(
                                        b,
                                        30,
                                        tarifs.populaire_avance_mensuel,
                                        'POPULAIRE AVANCÉ 1 MOIS',
                                        'populaire_avance_mensuel'
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-xl bg-indigo-100 hover:bg-indigo-200 active:scale-95 text-indigo-950 font-black text-[11px] transition cursor-pointer shadow-xs border border-indigo-300"
                                  >
                                    Avancé 1M ({formatTarifFcfa(tarifs.populaire_avance_mensuel)})
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActivateBoutique(
                                        b,
                                        365,
                                        tarifs.populaire_avance_annuel,
                                        'POPULAIRE AVANCÉ 1 AN',
                                        'populaire_avance_annuel'
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-black text-[11px] transition cursor-pointer shadow-xs flex items-center gap-1"
                                  >
                                    <Store className="w-3 h-3" />
                                    <span>Avancé 1A ({formatTarifFcfa(tarifs.populaire_avance_annuel)})</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActivateBoutique(
                                        b,
                                        30,
                                        tarifs.pro_mensuel,
                                        'BOUTIQUE PRO PREMIUM 1 MOIS',
                                        'pro_mensuel'
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-xl bg-blue-100 hover:bg-blue-200 active:scale-95 text-blue-950 font-black text-[11px] transition cursor-pointer shadow-xs border border-blue-300"
                                  >
                                    Pro 1M ({formatTarifFcfa(tarifs.pro_mensuel)})
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActivateBoutique(
                                        b,
                                        365,
                                        tarifs.pro_annuel,
                                        'BOUTIQUE PRO PREMIUM 1 AN',
                                        'pro_annuel'
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-black text-[11px] transition cursor-pointer shadow-xs flex items-center gap-1"
                                  >
                                    <Crown className="w-3 h-3" />
                                    <span>Pro 1A ({formatTarifFcfa(tarifs.pro_annuel)})</span>
                                  </button>
                                </>
                              )}

                              {/* Bloquer / Débloquer */}
                              <button
                                type="button"
                                onClick={() => handleToggleBlockBoutique(b)}
                                className={`px-2.5 py-1.5 rounded-xl font-black text-xs transition cursor-pointer shadow-xs flex items-center gap-1 ${
                                  b.is_active && b.status !== 'bloque'
                                    ? 'bg-slate-200 hover:bg-slate-300 text-slate-800'
                                    : 'bg-emerald-100 hover:bg-emerald-200 text-emerald-900'
                                }`}
                                title={b.is_active ? 'Bloquer la boutique' : 'Débloquer la boutique'}
                              >
                                {b.is_active && b.status !== 'bloque' ? (
                                  <>
                                    <Lock className="w-3 h-3 text-slate-700" />
                                    <span>Bloquer</span>
                                  </>
                                ) : (
                                  <>
                                    <Unlock className="w-3 h-3 text-emerald-700" />
                                    <span>Débloquer</span>
                                  </>
                                )}
                              </button>

                              {/* Supprimer */}
                              <button
                                type="button"
                                onClick={() => handleDeleteBoutique(b)}
                                className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 transition cursor-pointer border border-rose-200"
                                title="Supprimer la boutique"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </>
    )}

          {/* VUE 2 : TABLEAU DES PARRAINAGES & RÉCOMPENSES */}
          {activeView === 'referrals' && (
            <div className="space-y-4">
              {/* Barre de recherche Parrainages */}
              <div className="bg-white p-4 rounded-3xl border-2 border-slate-200 shadow-sm space-y-3">
                <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                  <div className="relative flex-1">
                    <Search className="w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Rechercher par nom parrain, filleul ou code (ex: EFA-XXXXX)..."
                      value={referralsSearch}
                      onChange={(e) => setReferralsSearch(e.target.value)}
                      className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-slate-50 border-2 border-slate-200 text-slate-900 font-bold text-sm focus:border-indigo-500 focus:bg-white outline-none transition"
                    />
                    {referralsSearch && (
                      <button
                        type="button"
                        onClick={() => setReferralsSearch('')}
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-xs font-black text-slate-600 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200">
                    <span>Total : {filteredReferrals.length} parrainage(s)</span>
                  </div>
                </div>
              </div>

              {/* Tableau Referrals */}
              <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-sm overflow-hidden">
                {isLoadingReferrals ? (
                  <div className="p-12 text-center space-y-3">
                    <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto" />
                    <p className="text-sm font-black text-slate-600">Chargement des parrainages...</p>
                  </div>
                ) : filteredReferrals.length === 0 ? (
                  <div className="p-12 text-center space-y-2">
                    <Gift className="w-12 h-12 text-slate-300 mx-auto" />
                    <p className="text-base font-black text-slate-700">Aucun parrainage enregistré</p>
                    <p className="text-xs text-slate-400">
                      Les nouveaux parrainages apparaîtront ici automatiquement dès qu'un lien ?ref=CODE est utilisé.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500">
                          <th className="py-3.5 px-4">Date & Réf</th>
                          <th className="py-3.5 px-4">Parrain (Bénéficiaire +60j)</th>
                          <th className="py-3.5 px-4">Filleul (Paye 11 mois / 12)</th>
                          <th className="py-3.5 px-4 text-center">Statut Parrainage</th>
                          <th className="py-3.5 px-4 text-center">Bonus Parrain (+60j / 1 fois)</th>
                          <th className="py-3.5 px-4 text-right">Action Super Admin</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {filteredReferrals.map((r) => {
                          const isRewarded = r.reward_given === true || r.status === 'paid';
                          const createdDate = r.created_at ? new Date(r.created_at).toLocaleDateString('fr-FR') : '-';
                          const rewardDate = r.reward_date ? new Date(r.reward_date).toLocaleDateString('fr-FR') : null;

                          return (
                            <tr key={r.id} className="hover:bg-slate-50/80 transition">
                              {/* 1. Date */}
                              <td className="py-4 px-4 whitespace-nowrap text-xs">
                                <span className="font-mono font-bold text-slate-700 block">{createdDate}</span>
                                <span className="text-[10px] text-slate-400 font-mono">{r.id.substring(0, 14)}</span>
                              </td>

                              {/* 2. Parrain */}
                              <td className="py-4 px-4 whitespace-nowrap">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center font-black text-xs">
                                    👑
                                  </div>
                                  <div>
                                    <span className="font-black text-slate-900 block text-sm">
                                      {r.parrain_nom || 'Parrain EFA'}
                                    </span>
                                    <span className="font-mono text-xs font-black text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200">
                                      {r.parrain_code || 'CODE INCONNU'}
                                    </span>
                                  </div>
                                </div>
                              </td>

                              {/* 3. Filleul */}
                              <td className="py-4 px-4 whitespace-nowrap">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-8 h-8 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center font-black text-xs">
                                    🏪
                                  </div>
                                  <div>
                                    <span className="font-black text-slate-900 block text-sm">
                                      {r.filleul_nom || 'Nouvelle Boutique'}
                                    </span>
                                    <span className="text-xs text-slate-500 font-bold">
                                      Plan: {r.filleul_plan || 'essai'}
                                    </span>
                                  </div>
                                </div>
                              </td>

                              {/* 4. Statut Parrainage */}
                              <td className="py-4 px-4 text-center whitespace-nowrap">
                                {r.status === 'paid' ? (
                                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-black uppercase">
                                    <Check className="w-3.5 h-3.5 stroke-[3] text-emerald-600" />
                                    <span>Payé 1 AN ✅</span>
                                  </span>
                                ) : r.status === 'awaiting_parrain_annual' ? (
                                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-100 text-amber-900 border border-amber-400 text-xs font-black uppercase">
                                    <Clock className="w-3.5 h-3.5 text-amber-700" />
                                    <span>Payé 1 AN (En attente du parrain ⏳)</span>
                                  </span>
                                ) : (r.filleul_plan || '').toLowerCase().includes('6mois') ? (
                                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-purple-100 text-purple-800 text-xs font-black uppercase">
                                    <span>Payé 6 mois (non éligible)</span>
                                  </span>
                                ) : (r.filleul_plan || '').toLowerCase().includes('mensuel') || (r.filleul_plan || '').toLowerCase().includes('30j') || (r.filleul_plan || '').toLowerCase().includes('prolonge') ? (
                                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-black uppercase">
                                    <span>Payé 30j (non éligible)</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-black uppercase">
                                    <Clock className="w-3.5 h-3.5 text-slate-500" />
                                    <span>Essai</span>
                                  </span>
                                )}
                              </td>

                              {/* 5. Récompense +2 Mois */}
                              <td className="py-4 px-4 text-center whitespace-nowrap">
                                {isRewarded ? (
                                  <div>
                                    <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-indigo-100 text-indigo-800 text-xs font-black uppercase">
                                      <Gift className="w-3.5 h-3.5 text-indigo-600" />
                                      <span>+2 MOIS ACCORDÉS 🎁</span>
                                    </span>
                                    {rewardDate && (
                                      <span className="block text-[10px] text-slate-400 font-bold mt-0.5">
                                        Le {rewardDate}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 text-slate-500 text-xs font-bold">
                                    ⏳ En attente de paiement 1 an
                                  </span>
                                )}
                              </td>

                              {/* 6. Action */}
                              <td className="py-4 px-4 text-right whitespace-nowrap">
                                {!isRewarded ? (
                                  <button
                                    type="button"
                                    onClick={() => handleValidateReferralBonus(r)}
                                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-black text-xs transition cursor-pointer shadow-sm flex items-center gap-1.5 ml-auto"
                                  >
                                    <Gift className="w-3.5 h-3.5" />
                                    <span>Valider +2 Mois</span>
                                  </button>
                                ) : (
                                  <span className="text-xs font-black text-emerald-600">
                                    Bonus appliqué ✅
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* VUE 3 : PARAMÈTRES SUPER ADMIN > SÉCURITÉ (2FA + TARIFS ABONNEMENTS) */}
          {activeView === 'security' && (
            <div className="max-w-2xl space-y-5">
            <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-sm p-6 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-6 h-6" />
                  </div>
                  <div>
                    <h2 className="text-lg font-black text-slate-900">
                      Double Authentification (2FA)
                    </h2>
                    <p className="text-xs font-semibold text-slate-500">
                      Protection Google Authenticator / Microsoft Authenticator pour le compte Super Admin uniquement.
                    </p>
                  </div>
                </div>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-black uppercase ${
                    twoFaEnabled
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {isLoading2faStatus ? '...' : twoFaEnabled ? 'Activée' : 'Désactivée'}
                </span>
              </div>

              {/* 8 codes de secours affichés UNIQUEMENT juste après l'activation */}
              {generatedBackupCodes && generatedBackupCodes.length > 0 && (
                <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 space-y-3">
                  <div className="flex items-center gap-2 text-amber-900 font-black text-sm">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    <span>Gardez ces codes, si vous perdez votre téléphone, vous en aurez besoin.</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {generatedBackupCodes.map((code) => (
                      <div
                        key={code}
                        className="px-3 py-2 rounded-xl bg-white border border-amber-200 font-mono font-black text-xs text-slate-900 text-center"
                      >
                        {code}
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(generatedBackupCodes.join('\n'));
                        showToast('8 codes de secours copiés !', 'success');
                      }}
                      className="px-3 py-2 rounded-xl bg-slate-900 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copier les codes</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="px-3 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 font-black text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Imprimer</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setGeneratedBackupCodes(null)}
                      className="px-3 py-2 rounded-xl bg-emerald-600 text-white font-black text-xs cursor-pointer ml-auto"
                    >
                      J'ai enregistré mes codes
                    </button>
                  </div>
                </div>
              )}

              {/* État 1 : 2FA désactivée -> Bouton activer + Setup QR & secret manuel */}
              {!twoFaEnabled && !setup2faData && (
                <div className="space-y-3 pt-1">
                  <p className="text-xs text-slate-600 font-semibold">
                    Lorsque la 2FA est activée, un code à 6 chiffres (renouvelé toutes les 30 secondes) vous sera demandé après votre mot de passe.
                  </p>
                  <button
                    type="button"
                    onClick={handleStartSetup2fa}
                    disabled={isSubmitting2fa}
                    className="px-5 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-black text-sm flex items-center gap-2 cursor-pointer transition disabled:opacity-50"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>{isSubmitting2fa ? 'Préparation...' : 'Activer la double authentification'}</span>
                  </button>
                </div>
              )}

              {/* Étape de configuration : QR code + secret manuel + confirmation 6 chiffres */}
              {!twoFaEnabled && setup2faData && (
                <form onSubmit={handleConfirmEnable2fa} className="space-y-4 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <p className="text-xs font-bold text-slate-700">
                    1. Scannez ce QR Code avec Google Authenticator ou Microsoft Authenticator :
                  </p>
                  <div className="flex flex-col sm:flex-row items-center gap-4">
                    <img
                      src={setup2faData.qrCodeDataUrl}
                      alt="QR Code Google Authenticator Super Admin"
                      className="w-44 h-44 rounded-2xl border-2 border-slate-200 bg-white p-2"
                    />
                    <div className="space-y-2 flex-1 w-full">
                      <p className="text-xs font-bold text-slate-600">
                        Ou saisissez manuellement ce secret dans l'application :
                      </p>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 px-3 py-2 rounded-xl bg-white border border-slate-300 font-mono font-black text-xs text-slate-900 break-all">
                          {setup2faData.secret}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(setup2faData.secret);
                            showToast('Secret copié !', 'success');
                          }}
                          className="p-2 rounded-xl bg-slate-900 text-white cursor-pointer shrink-0"
                          title="Copier le secret"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-200">
                    <label className="block text-xs font-black text-slate-700">
                      2. Entrez le code à 6 chiffres affiché dans votre application pour confirmer :
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        placeholder="000000"
                        value={setupConfirmCode}
                        onChange={(e) => setSetupConfirmCode(e.target.value)}
                        className="flex-1 px-4 py-3 rounded-xl bg-white border-2 border-slate-300 font-mono font-black text-center tracking-widest text-lg text-slate-900 focus:border-amber-500 outline-none"
                      />
                      <button
                        type="submit"
                        disabled={isSubmitting2fa}
                        className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs cursor-pointer disabled:opacity-50"
                      >
                        {isSubmitting2fa ? 'Validation...' : 'Confirmer et activer'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSetup2faData(null);
                          setSetupConfirmCode('');
                        }}
                        className="px-4 py-3 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 font-black text-xs cursor-pointer"
                      >
                        Annuler
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {/* État 2 : 2FA activée -> infos + Désactiver 2FA */}
              {twoFaEnabled && (
                <div className="space-y-4 pt-1">
                  <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-between">
                    <span>La double authentification est active sur votre compte Super Admin.</span>
                    <span className="font-mono font-black">{twoFaBackupCount} code(s) de secours restant(s)</span>
                  </div>

                  {!showDisable2faForm ? (
                    <button
                      type="button"
                      onClick={() => setShowDisable2faForm(true)}
                      className="px-4 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-black text-xs cursor-pointer transition"
                    >
                      Désactiver 2FA
                    </button>
                  ) : (
                    <form onSubmit={handleDisable2fa} className="p-4 rounded-2xl bg-rose-50/70 border border-rose-200 space-y-3">
                      <p className="text-xs font-black text-rose-900">
                        Confirmez votre mot de passe Super Admin et le code 2FA actuel pour désactiver :
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="password"
                          required
                          placeholder="Mot de passe Super Admin"
                          value={disable2faPassword}
                          onChange={(e) => setDisable2faPassword(e.target.value)}
                          className="px-3.5 py-2.5 rounded-xl bg-white border border-rose-200 font-bold text-sm text-slate-900 outline-none"
                        />
                        <input
                          type="text"
                          required
                          placeholder="Code 2FA à 6 chiffres"
                          value={disable2faCode}
                          onChange={(e) => setDisable2faCode(e.target.value)}
                          className="px-3.5 py-2.5 rounded-xl bg-white border border-rose-200 font-mono font-black text-sm text-slate-900 outline-none"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={isSubmitting2fa}
                          className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs cursor-pointer disabled:opacity-50"
                        >
                          {isSubmitting2fa ? 'Désactivation...' : 'Confirmer la désactivation'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowDisable2faForm(false);
                            setDisable2faPassword('');
                            setDisable2faCode('');
                          }}
                          className="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 font-black text-xs cursor-pointer"
                        >
                          Annuler
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {/* MODIFIER LES TARIFS DES ABONNEMENTS (SUPER ADMIN EFA UNIQUEMENT) */}
            <form
              onSubmit={handleSaveAdminTarifs}
              className="bg-white rounded-3xl border-2 border-slate-200 shadow-sm p-6 space-y-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-700 flex items-center justify-center shrink-0">
                    <Tag className="w-6 h-6" />
                  </div>
                  <div>
                    <h2 className="text-lg font-black text-slate-900">
                      Modifier les tarifs des abonnements
                    </h2>
                    <p className="text-xs font-semibold text-slate-500">
                      S&apos;applique aux nouveaux affichages sur la page d&apos;abonnement. Les abonnements déjà payés ne sont pas modifiés.
                    </p>
                  </div>
                </div>
                {isLoadingTarifs && (
                  <span className="px-3 py-1 rounded-full text-xs font-black bg-slate-100 text-slate-500">
                    Chargement...
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {TARIF_FIELD_KEYS.map((key) => (
                  <div key={key} className="space-y-1.5">
                    <label
                      htmlFor={`admin-tarif-${key}`}
                      className="block text-xs font-black text-slate-700"
                    >
                      {TARIF_FIELD_LABELS[key]} (FCFA)
                    </label>
                    <input
                      id={`admin-tarif-${key}`}
                      type="text"
                      inputMode="numeric"
                      value={tarifsDraft[key]}
                      onChange={(e) => {
                        setTarifsDraft((prev) => ({
                          ...prev,
                          [key]: e.target.value,
                        }));
                        if (tarifsFeedback) setTarifsFeedback(null);
                      }}
                      placeholder={String(DEFAULT_SUBSCRIPTION_TARIFS[key])}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border-2 border-slate-200 focus:border-amber-500 focus:bg-white font-mono font-black text-sm text-slate-900 outline-none transition"
                    />
                    <p className="text-[11px] font-semibold text-slate-500">
                      Actuel : {formatTarifFcfa(tarifs[key], DEFAULT_SUBSCRIPTION_TARIFS[key])}
                    </p>
                  </div>
                ))}
              </div>

              {tarifsFeedback && (
                <div
                  role="status"
                  className={`p-3 rounded-2xl text-xs font-bold border ${
                    tarifsFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : tarifsFeedback.type === 'warning'
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {tarifsFeedback.text}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-[11px] font-semibold text-slate-400">
                  Réservé strictement à l&apos;Admin EFA. Un champ vide ou égal à 0 conserve l&apos;ancien tarif.
                </p>
                <button
                  type="submit"
                  disabled={isSavingTarifs || isLoadingTarifs}
                  className="px-5 py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-black text-xs flex items-center gap-2 cursor-pointer transition disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSavingTarifs ? 'Enregistrement...' : 'Enregistrer les tarifs'}</span>
                </button>
              </div>
            </form>
            </div>
          )}
      </main>

      {/* MODAL PROLONGATION */}
      {prolongModal.isOpen && prolongModal.boutique && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4 border border-slate-200">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Calendar className="w-5 h-5 text-amber-500" />
                <span>Prolonger l'abonnement</span>
              </h3>
              <button
                type="button"
                onClick={() => setProlongModal({ isOpen: false, boutique: null, days: 30 })}
                className="text-slate-400 hover:text-slate-700 text-lg font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Boutique : <strong>{prolongModal.boutique.nom_boutique}</strong>
            </p>

            <div className="space-y-2">
              <label className="block text-xs font-black uppercase text-slate-500">
                Nombre de jours à ajouter :
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[15, 30, 90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setProlongModal((prev) => ({ ...prev, days: d }))}
                    className={`py-2 rounded-xl text-xs font-black transition cursor-pointer ${
                      prolongModal.days === d
                        ? 'bg-amber-500 text-slate-950 shadow-sm'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    +{d} jours
                  </button>
                ))}
              </div>
              <input
                type="number"
                min="1"
                value={prolongModal.days}
                onChange={(e) =>
                  setProlongModal((prev) => ({
                    ...prev,
                    days: parseInt(e.target.value, 10) || 1,
                  }))
                }
                className="w-full mt-2 p-3 rounded-xl border border-slate-200 text-center font-black text-base text-slate-900"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setProlongModal({ isOpen: false, boutique: null, days: 30 })}
                className="flex-1 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-black text-xs transition cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={() =>
                  handleProlongBoutique(prolongModal.boutique!, prolongModal.days)
                }
                className="flex-1 py-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs transition cursor-pointer shadow-md"
              >
                Valider (+{prolongModal.days}j)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
