import React from 'react';
import {
  ShoppingCart,
  Wallet,
  PlusCircle,
  Lock,
  Receipt,
  Users,
  Gift,
  Sparkles,
  History,
  Crown,
  ChevronRight,
  ShieldCheck,
  Building2,
  FileCheck2,
  Headset,
  Store,
  Share2,
  Copy,
  Check,
  MessageCircle,
  BookOpen,
} from 'lucide-react';
import type { Patron, CurrentUser } from '../lib/types';
import { getAccord, getEmployeRoleLabel, isCaissierRole, isGerantRole } from '../lib/accord';
import { getRemainingTrialDays, isSubscriptionExpired, hasAccess } from '../lib/checkLimits';
import { isProActive, canUseMultiBoutique } from '../lib/mesBoutiques';
import { getEffectivePlanSync } from '../lib/checkLimits';
import { PointageButton } from './PointageButton';
import { GuideModal } from './GuideModal';

interface HomeScreenProps {
  patron: Patron;
  currentUser: CurrentUser;
  onNavigate: (tab: 'home' | 'vendre' | 'mon-argent' | 'stock' | 'ajouter' | 'employes' | 'ambassadrice' | 'mes-ventes' | 'historique' | 'mes-boutiques') => void;
  onOpenSubscriptionModal?: (plan?: 'populaire' | 'populaire_avance' | 'pro', reason?: string) => void;
  onOpenMonAbonnementModal?: () => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  patron,
  currentUser,
  onNavigate,
  onOpenSubscriptionModal,
  onOpenMonAbonnementModal,
}) => {
  const isPatron = currentUser.role === 'patron';
  const isGerant = !isPatron && isGerantRole(currentUser.role);
  const isCaissier = !isPatron && !isGerant && isCaissierRole(currentUser.role);
  const accord = getAccord(currentUser.genre);
  const remainingTrialDays = getRemainingTrialDays(patron);
  const isPro = isProActive(patron);
  const hasMultiBoutique = canUseMultiBoutique(patron);
  const currentPlan = getEffectivePlanSync(patron);
  const isSubStore = patron.type === 'SUB' || Boolean(patron.parentId);
  const isSubOfPro = Boolean(patron.isSubOfPro || (isSubStore && isPro));

  // Bienvenue Patron / Bienvenue Patronne dynamique selon patrons.genre (jamais en dur)
  const patronGenre = patron.genre || currentUser.genre || 'femme';
  const welcomePrefix = isPatron
    ? (patronGenre === 'homme' ? 'Bienvenue Patron' : 'Bienvenue Patronne')
    : `Bienvenue ${getEmployeRoleLabel(currentUser.role, currentUser.genre)}`;

  const referralCode =
    patron.code_parrainage ||
    patron.referral_code ||
    (patron as any).code_parrain ||
    'EFA-ACONTA';
  const referralLink = `https://efa-aconta.vercel.app?ref=${referralCode}`;
  const [copiedLink, setCopiedLink] = React.useState(false);
  const [showGuideModal, setShowGuideModal] = React.useState(false);

  const handleCopyLink = () => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(referralLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    }
  };

  const handleShareWhatsApp = () => {
    const text = encodeURIComponent(
      `Bonjour ! Rejoins-moi sur EFA Aconta pour gérer ta boutique et ta caisse facilement. Inscris-toi ici : ${referralLink}`
    );
    window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
  };

  return (
    <div className="space-y-6 pb-28 select-none">
      {/* MODIF 3: TCA DASHBOARD - OR JAUNE ANIMÉ STYLÉ + ICÔNE ✨ CLIGNOTANTE */}
      <div className="gold-tca-card rounded-3xl p-6 text-[#1E3A8A] shadow-2xl relative overflow-hidden ring-2 ring-amber-300 ring-offset-2">
        <div className="relative z-10">
          <div className="flex flex-col gap-2.5 mb-2.5">
            <div className="flex items-start justify-between gap-2 w-full">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-400/40 border border-amber-600/30 text-xs font-black uppercase tracking-wider text-[#1E3A8A] max-w-full">
                  <Sparkles className="w-4 h-4 text-[#1E3A8A] shrink-0 animate-spin" style={{ animationDuration: '4s' }} />
                  <span className="truncate">{patron.nom_boutique || 'Ma Boutique'}</span>
                  <Sparkles className="w-3.5 h-3.5 text-amber-900 shrink-0 animate-pulse" />
                </div>
                {isSubOfPro && (
                  <span className="px-3 py-1 rounded-full bg-slate-900 text-amber-300 border border-amber-400/50 text-[11px] font-black uppercase shadow-xs">
                    PRO - Incluse dans Principale
                  </span>
                )}
              </div>

              {/* Bouton discret Guide d'utilisation (accessible Gratuit, Populaire, Pro, Patron & Employés) */}
              <button
                type="button"
                onClick={() => setShowGuideModal(true)}
                className="inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 px-2.5 py-1.5 rounded-2xl bg-white/80 hover:bg-white active:scale-95 text-[#1E3A8A] border border-amber-600/35 shadow-sm transition cursor-pointer touch-manipulation shrink-0"
                title="Ouvrir le Guide d'utilisation EFA Aconta"
                aria-label="Guide"
              >
                <BookOpen className="w-4 h-4 text-[#1E3A8A] shrink-0" />
                <span className="text-[10px] sm:text-xs font-black leading-none tracking-wide">
                  Guide
                </span>
              </button>
            </div>

            {/* Scope = role='patron' UNIQUEMENT & Boutique Principale */}
            {isPatron && !isSubStore && (
              <div className="flex flex-wrap items-center gap-2">
                {onOpenMonAbonnementModal && (
                  <button
                    type="button"
                    onClick={onOpenMonAbonnementModal}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-slate-900 hover:bg-slate-800 active:scale-95 text-amber-300 text-[11px] sm:text-xs font-black tracking-wide shadow-md border border-amber-400 transition cursor-pointer touch-manipulation group"
                    title="Mon Abonnement / Forfait Actif"
                  >
                    <Crown className="w-3.5 h-3.5 text-amber-400 fill-amber-400 group-hover:scale-110 transition-transform" />
                    <span>Mon Abonnement</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined') {
                      window.history.pushState({}, '', '/ambassadrice');
                    }
                    onNavigate('ambassadrice');
                  }}
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-red-600 hover:bg-red-700 active:scale-95 text-white text-[11px] sm:text-xs font-black tracking-wide shadow-md shadow-red-600/30 border border-red-500 transition cursor-pointer w-fit self-start sm:self-auto touch-manipulation group"
                  title="Gagner 12 mois gratuits - Clique pour savoir plus"
                >
                  <Gift className="w-3.5 h-3.5 text-white shrink-0 animate-bounce" />
                  <span>Gagner 12 mois gratuits</span>
                  <ChevronRight className="w-3.5 h-3.5 text-white/90 group-hover:translate-x-0.5 transition-transform" />
                </button>
              </div>
            )}
          </div>

          <h2 className="text-2xl sm:text-3xl font-black text-[#1E3A8A] tracking-tight">
            {welcomePrefix} {isPatron ? patron.nom : (currentUser.prenom || currentUser.nom)} !
          </h2>

          <p className="text-[#1E3A8A]/90 font-bold text-sm sm:text-base mt-1">
            {isPatron
              ? 'Touche un bouton pour commencer à gérer ta caisse, ou utilise le micro vocal.'
              : 'Enregistre tes ventes facilement. Tes commissions sont calculées automatiquement.'}
          </p>

          {/* SLOGAN DANS CARTE OR JAUNE */}
          <div
            className="mt-4 pt-3 border-t border-amber-600/30 text-center tracking-wide font-black"
            style={{
              fontFamily: "'Dancing Script', cursive",
              fontStyle: 'italic',
              fontSize: '18px',
              color: '#1E3A8A',
            }}
          >
            « avec Efa Aconta, les comptes deviennent faciles »
          </div>
        </div>
      </div>

      {/* CAS 1 : HOME PATRON - 3 GROS BOUTONS GÉANTS >= 80PX */}
      {isPatron ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4">
            {/* 1. VENDRE (vert #00B894, icône panier) */}
            <button
              type="button"
              onClick={() => onNavigate('vendre')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#00B894] hover:bg-[#00a382] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-emerald-500/25 transition border-2 border-emerald-400"
            >
              <div className="flex items-center gap-5 text-left">
                <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center">
                  <ShoppingCart className="w-10 h-10 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-2xl sm:text-3xl font-black tracking-wide">
                    VENDRE
                  </span>
                  <span className="text-sm sm:text-base font-bold text-emerald-100">
                    Comptant ou Crédit client (Panier)
                  </span>
                </div>
              </div>
              <span className="text-3xl font-black opacity-80">➔</span>
            </button>

            {/* 2. MON ARGENT (bleu #0984E3, wallet) */}
            <button
              type="button"
              onClick={() => onNavigate('mon-argent')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#0984E3] hover:bg-[#0873c4] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-blue-500/25 transition border-2 border-blue-400"
            >
              <div className="flex items-center gap-5 text-left">
                <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center">
                  <Wallet className="w-10 h-10 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-2xl sm:text-3xl font-black tracking-wide">
                    MON ARGENT
                  </span>
                  <span className="text-sm sm:text-base font-bold text-blue-100">
                    Caisse, Dépenses & Bénéfice
                  </span>
                </div>
              </div>
              <span className="text-3xl font-black opacity-80">➔</span>
            </button>

            {/* 3. STOCK & ARTICLES (orange #E17055, +) */}
            <button
              type="button"
              onClick={() => onNavigate('stock')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#E17055] hover:bg-[#cf634a] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-orange-500/25 transition border-2 border-orange-400"
            >
              <div className="flex items-center gap-5 text-left">
                <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center">
                  <PlusCircle className="w-10 h-10 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-2xl sm:text-3xl font-black tracking-wide">
                    STOCK & ARTICLES
                  </span>
                  <span className="text-sm sm:text-base font-bold text-orange-100">
                    Modifier, Quantités & Nouveaux produits
                  </span>
                </div>
              </div>
              <span className="text-3xl font-black opacity-80">➔</span>
            </button>
          </div>

          {/* Cartes secondaires pour Patron */}
          {!isSubStore ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              {/* Carte Mes Boutiques (Populaire Avancé: 2 boutiques max, Pro Premium: 4 boutiques max) */}
              {hasMultiBoutique ? (
                <button
                  type="button"
                  onClick={() => onNavigate('mes-boutiques')}
                  className="p-4 sm:p-5 rounded-3xl bg-purple-50 hover:bg-purple-100 border-2 border-purple-300 text-left transition shadow-sm cursor-pointer"
                >
                  <div className="w-11 h-11 rounded-2xl bg-[#6C5CE7] text-white flex items-center justify-center mb-2 shadow-sm">
                    <Store className="w-6 h-6" />
                  </div>
                  <div className="flex items-center gap-1">
                    <h4 className="text-base sm:text-lg font-black text-gray-900">Mes Boutiques</h4>
                    <span className="px-1.5 py-0.2 rounded-full bg-purple-200 text-[#6C5CE7] text-[10px] font-black uppercase">
                      {isPro ? 'PRO' : 'AVANCÉ'}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-purple-700 mt-0.5">
                    {isPro ? '4 boutiques max' : '2 boutiques max'}
                  </p>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    onOpenSubscriptionModal?.(
                      'populaire_avance',
                      'Débloquez Mes Boutiques avec Populaire Avancé (2 boutiques) ou Boutique Pro Premium (4 boutiques)'
                    )
                  }
                  className="p-4 sm:p-5 rounded-3xl bg-gray-50 hover:bg-amber-50/60 border-2 border-gray-200 hover:border-amber-300 text-left transition shadow-sm cursor-pointer"
                >
                  <div className="w-11 h-11 rounded-2xl bg-gray-200 text-gray-600 flex items-center justify-center mb-2">
                    <Store className="w-6 h-6" />
                  </div>
                  <h4 className="text-base sm:text-lg font-black text-gray-700 flex items-center gap-1">
                    <span>Mes Boutiques</span>
                    <Lock className="w-3.5 h-3.5 text-amber-600" />
                  </h4>
                  <p className="text-xs font-bold text-amber-700 mt-0.5">
                    Avancé / Pro
                  </p>
                </button>
              )}

              <button
                type="button"
                onClick={() => onNavigate('ambassadrice')}
                className="p-4 sm:p-5 rounded-3xl bg-amber-50 hover:bg-amber-100 border-2 border-amber-300 text-left transition shadow-sm cursor-pointer"
              >
                <div className="w-11 h-11 rounded-2xl bg-amber-400 text-amber-950 flex items-center justify-center mb-2 shadow-sm">
                  <Gift className="w-6 h-6" />
                </div>
                <h4 className="text-base sm:text-lg font-black text-gray-900">Ambassadrice</h4>
                <p className="text-xs font-bold text-amber-700 mt-0.5">
                  Mois gratuits & Parrainage
                </p>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('employes')}
                className="p-4 sm:p-5 rounded-3xl bg-purple-50 hover:bg-purple-100 border-2 border-purple-200 text-left transition shadow-sm cursor-pointer"
              >
                <div className="w-11 h-11 rounded-2xl bg-[#6C5CE7] text-white flex items-center justify-center mb-2 shadow-sm">
                  <Users className="w-6 h-6" />
                </div>
                <h4 className="text-base sm:text-lg font-black text-gray-900">
                  Mes employés
                </h4>
                <p className="text-xs font-bold text-purple-700 mt-0.5">
                  Accès & Codes PIN
                </p>
              </button>

              {/* MODIF 1: BOUTON HISTORIQUE DES ACTIONS */}
              <button
                type="button"
                onClick={() => onNavigate('historique')}
                className="p-4 sm:p-5 rounded-3xl bg-blue-50 hover:bg-blue-100 border-2 border-blue-200 text-left transition shadow-sm cursor-pointer"
              >
                <div className="w-11 h-11 rounded-2xl bg-[#0984E3] text-white flex items-center justify-center mb-2 shadow-sm">
                  <History className="w-6 h-6" />
                </div>
                <h4 className="text-base sm:text-lg font-black text-gray-900">Historique</h4>
                <p className="text-xs font-bold text-blue-700 mt-0.5">
                  Ventes, stock & audit
                </p>
              </button>
            </div>
          ) : (
            /* SOUS-BOUTIQUE : SEULEMENT ÉQUIPE & HISTORIQUE */
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('employes')}
                className="p-4 sm:p-5 rounded-3xl bg-purple-50 hover:bg-purple-100 border-2 border-purple-200 text-left transition shadow-sm cursor-pointer"
              >
                <div className="w-11 h-11 rounded-2xl bg-[#6C5CE7] text-white flex items-center justify-center mb-2 shadow-sm">
                  <Users className="w-6 h-6" />
                </div>
                <h4 className="text-base sm:text-lg font-black text-gray-900">
                  Mes employés
                </h4>
                <p className="text-xs font-bold text-purple-700 mt-0.5">
                  Accès & Codes PIN de cette boutique
                </p>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('historique')}
                className="p-4 sm:p-5 rounded-3xl bg-blue-50 hover:bg-blue-100 border-2 border-blue-200 text-left transition shadow-sm cursor-pointer"
              >
                <div className="w-11 h-11 rounded-2xl bg-[#0984E3] text-white flex items-center justify-center mb-2 shadow-sm">
                  <History className="w-6 h-6" />
                </div>
                <h4 className="text-base sm:text-lg font-black text-gray-900">Historique Actions</h4>
                <p className="text-xs font-bold text-blue-700 mt-0.5">
                  Ventes & stock de ce point de vente
                </p>
              </button>
            </div>
          )}

          {/* BANNIÈRE ESSAI 21 JOURS / ABONNEMENT */}
          {isSubOfPro ? (
            <div className="p-4 sm:p-5 rounded-3xl bg-slate-900 text-white shadow-lg flex items-center justify-between gap-3 border border-amber-400/40">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-400/20 border border-amber-400/40 text-amber-300 flex items-center justify-center flex-shrink-0">
                  <Crown className="w-6 h-6 text-amber-400" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-black text-base sm:text-lg text-amber-300">
                      PRO - Incluse dans Principale
                    </h4>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black uppercase border border-emerald-400/40">
                      Actif
                    </span>
                  </div>
                  <p className="text-xs font-bold text-slate-300 mt-0.5">
                    Cette boutique est automatiquement rattachée à votre abonnement PRO principal.
                  </p>
                </div>
              </div>
            </div>
          ) : !isSubStore && (
            <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-r from-blue-900 via-indigo-900 to-blue-950 text-white shadow-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border border-blue-400/30">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-400/20 border border-amber-400/40 text-amber-300 flex items-center justify-center flex-shrink-0">
                  {currentPlan === 'pro' ? <Crown className="w-6 h-6 text-amber-400" /> : <Sparkles className="w-6 h-6 text-amber-300" />}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-black text-base sm:text-lg">
                      {currentPlan === 'pro'
                        ? 'Formule Boutique PRO Premium Active 👑'
                        : currentPlan === 'populaire_avance'
                        ? 'Offre Populaire Avancé Active ⭐'
                        : currentPlan === 'populaire'
                        ? 'Offre Populaire Active ⭐'
                        : 'Essai Gratuit 21 Jours 🎁'}
                    </h4>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black uppercase border border-emerald-400/40">
                      {currentPlan === 'essai' ? `${remainingTrialDays}j restants` : 'Actif'}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-blue-200 mt-0.5">
                    {currentPlan === 'essai'
                      ? 'Profitez de toutes les fonctionnalités. Choisissez un forfait avant la fin des 21 jours.'
                      : 'Abonnement officiel validé par EFA ACONTA Togo.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenSubscriptionModal?.('populaire', 'Passer à un forfait officiel')}
                className="px-4 py-2.5 rounded-2xl bg-amber-400 hover:bg-amber-300 active:scale-95 text-blue-950 font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-md transition whitespace-nowrap cursor-pointer"
              >
                <span>Voir les Forfaits</span>
                <ChevronRight className="w-4 h-4 stroke-[3]" />
              </button>
            </div>
          )}

          {/* SECTION PARRAINAGE : TON LIEN DE PARRAINAGE & WHATSAPP (+2 MOIS GRATUITS) */}
          {isPatron && !isSubStore && (
            <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-r from-emerald-900 via-teal-900 to-emerald-950 text-white shadow-xl border-2 border-emerald-400/40 space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-400/20 border border-emerald-400/50 text-emerald-300 flex items-center justify-center flex-shrink-0">
                    <Gift className="w-6 h-6 text-emerald-300" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="font-black text-base sm:text-lg text-white">
                        Programme Parrainage Ambassadrice
                      </h4>
                      <span className="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black uppercase shadow-xs">
                        +2 Mois Free
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-emerald-200">
                      Gagnez <strong className="text-amber-300">+2 MOIS GRATUITS</strong> (+60 jours) pour chaque commerçante qui prend 1 AN !
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate('ambassadrice')}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 active:scale-95 text-emerald-200 text-xs font-bold transition w-fit"
                >
                  Détails & Filleuls ➔
                </button>
              </div>

              {/* Barre de partage du lien */}
              <div className="bg-slate-950/60 rounded-2xl p-2.5 sm:p-3 border border-emerald-500/30 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 overflow-hidden px-2 py-1">
                  <span className="text-xs font-bold text-slate-400 whitespace-nowrap">
                    Ton lien de parrainage :
                  </span>
                  <code className="text-xs sm:text-sm font-mono font-black text-amber-300 truncate">
                    efa-aconta.vercel.app?ref={referralCode}
                  </code>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0">
                  {/* Bouton Copier */}
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-black text-xs flex items-center justify-center gap-1.5 border border-slate-700 transition cursor-pointer"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400 stroke-[3]" />
                        <span className="text-emerald-400">Copié !</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copier</span>
                      </>
                    )}
                  </button>

                  {/* Bouton Partager WhatsApp */}
                  <button
                    type="button"
                    onClick={handleShareWhatsApp}
                    className="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-[#25D366] hover:bg-[#20ba59] active:scale-95 text-white font-black text-xs flex items-center justify-center gap-1.5 shadow-md transition cursor-pointer"
                  >
                    <MessageCircle className="w-4 h-4 fill-white text-white" />
                    <span>Partager WhatsApp</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* FONCTIONNALITÉS PRO VISIBLES (Uniquement sur boutique principale) */}
          {!isSubStore && (
            <div className="pt-2">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs font-black uppercase text-gray-500 tracking-wider flex items-center gap-1.5">
                  <Crown className="w-3.5 h-3.5 text-amber-500" />
                  <span>Fonctionnalités Avancées PRO :</span>
                </span>
                <span className="text-[11px] font-black text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                  {isPro ? 'Débloqué' : 'Surclassement disponible'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* Feature 1: Multi-Boutique */}
                <button
                  type="button"
                  onClick={() => {
                    if (hasMultiBoutique) {
                      onNavigate('mes-boutiques');
                    } else {
                      onOpenSubscriptionModal?.(
                        'populaire_avance',
                        "Multi-boutique (2 boutiques avec Populaire Avancé, 4 boutiques avec Boutique Pro Premium)"
                      );
                    }
                  }}
                  className={`p-4 rounded-2xl border text-left transition flex items-center justify-between group cursor-pointer ${
                    hasMultiBoutique
                      ? 'bg-purple-50/60 hover:bg-purple-100 border-purple-200'
                      : 'bg-gray-50 hover:bg-amber-50/60 border-gray-200 hover:border-amber-300'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center transition ${
                      hasMultiBoutique ? 'bg-purple-200 text-[#6C5CE7]' : 'bg-gray-200 group-hover:bg-amber-100 text-gray-600 group-hover:text-amber-800'
                    }`}>
                      <Building2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h5 className="font-black text-sm text-gray-800 flex items-center gap-1">
                        <span>Multi-Boutique</span>
                        {!hasMultiBoutique && <Lock className="w-3.5 h-3.5 text-amber-600" />}
                      </h5>
                      <p className="text-[11px] font-bold text-gray-500">
                        {isPro ? 'Gérer mes 4 boutiques' : hasMultiBoutique ? 'Gérer mes 2 boutiques' : '2 ou 4 boutiques'}
                      </p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px] font-black uppercase shadow-xs">
                    {isPro ? 'PRO' : 'AVANCÉ'}
                  </span>
                </button>

                {/* Feature 2: Facture Officielle & TVA */}
                <button
                  type="button"
                  onClick={() => onOpenSubscriptionModal?.('pro', 'Facture officielle certifiée avec TVA & Logo d\'entreprise')}
                  className="p-4 rounded-2xl bg-gray-50 hover:bg-amber-50/60 border border-gray-200 hover:border-amber-300 text-left transition flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-gray-200 group-hover:bg-amber-100 text-gray-600 group-hover:text-amber-800 flex items-center justify-center transition">
                      <FileCheck2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h5 className="font-black text-sm text-gray-800 flex items-center gap-1">
                        <span>Facture Pro PDF</span>
                        <Lock className="w-3.5 h-3.5 text-amber-600" />
                      </h5>
                      <p className="text-[11px] font-bold text-gray-500">Logo & Mentions TVA</p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px] font-black uppercase shadow-xs">
                    PRO
                  </span>
                </button>

                {/* Feature 3: Support Prioritaire WhatsApp */}
                <button
                  type="button"
                  onClick={() => onOpenSubscriptionModal?.('pro', 'Support client prioritaire WhatsApp 7j/7')}
                  className="p-4 rounded-2xl bg-gray-50 hover:bg-amber-50/60 border border-gray-200 hover:border-amber-300 text-left transition flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-gray-200 group-hover:bg-amber-100 text-gray-600 group-hover:text-amber-800 flex items-center justify-center transition">
                      <Headset className="w-5 h-5" />
                    </div>
                    <div>
                      <h5 className="font-black text-sm text-gray-800 flex items-center gap-1">
                        <span>Support VIP 24/7</span>
                        <Lock className="w-3.5 h-3.5 text-amber-600" />
                      </h5>
                      <p className="text-[11px] font-bold text-gray-500">Ligne directe EFA</p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px] font-black uppercase shadow-xs">
                    PRO
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : isGerant ? (
        /* CAS 1B : HOME GÉRANT(E) - VENDRE, MON ARGENT, STOCK & ARTICLES, HISTORIQUE */
        <div className="space-y-4">
          <PointageButton patron={patron} currentUser={currentUser} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* 1. VENDRE vert */}
            <button
              type="button"
              onClick={() => onNavigate('vendre')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#00B894] hover:bg-[#00a382] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-emerald-500/25 transition border-2 border-emerald-400"
            >
              <div className="flex items-center gap-4 text-left">
                <div className="w-14 h-14 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                  <ShoppingCart className="w-8 h-8 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-xl sm:text-2xl font-black tracking-wide">
                    VENDRE
                  </span>
                  <span className="text-xs sm:text-sm font-bold text-emerald-100">
                    Enregistrer une vente
                  </span>
                </div>
              </div>
              <span className="text-2xl font-black opacity-80">➔</span>
            </button>

            {/* 2. MON ARGENT bleu */}
            <button
              type="button"
              onClick={() => onNavigate('mon-argent')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#0984E3] hover:bg-[#0873c4] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-blue-500/25 transition border-2 border-blue-400"
            >
              <div className="flex items-center gap-4 text-left">
                <div className="w-14 h-14 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                  <Wallet className="w-8 h-8 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-xl sm:text-2xl font-black tracking-wide">
                    MON ARGENT
                  </span>
                  <span className="text-xs sm:text-sm font-bold text-blue-100">
                    Caisse, dépenses & achats marchandise
                  </span>
                </div>
              </div>
              <span className="text-2xl font-black opacity-80">➔</span>
            </button>

            {/* 3. STOCK & ARTICLES */}
            <button
              type="button"
              onClick={() => onNavigate('stock')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-purple-500/25 transition border-2 border-purple-400"
            >
              <div className="flex items-center gap-4 text-left">
                <div className="w-14 h-14 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                  <PlusCircle className="w-8 h-8 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-xl sm:text-2xl font-black tracking-wide">
                    STOCK & ARTICLES
                  </span>
                  <span className="text-xs sm:text-sm font-bold text-purple-100">
                    Produits, prix de gros & quantités
                  </span>
                </div>
              </div>
              <span className="text-2xl font-black opacity-80">➔</span>
            </button>

            {/* 4. HISTORIQUE */}
            <button
              type="button"
              onClick={() => onNavigate('historique')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#E17055] hover:bg-[#d35d42] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-orange-500/25 transition border-2 border-orange-300"
            >
              <div className="flex items-center gap-4 text-left">
                <div className="w-14 h-14 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                  <History className="w-8 h-8 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-xl sm:text-2xl font-black tracking-wide">
                    HISTORIQUE
                  </span>
                  <span className="text-xs sm:text-sm font-bold text-orange-100">
                    Actions, ventes & inventaire stock
                  </span>
                </div>
              </div>
              <span className="text-2xl font-black opacity-80">➔</span>
            </button>
          </div>

          {/* SECTIONS GRISÉES AVEC CADENAS 🔒 */}
          <div className="pt-4 border-t-2 border-dashed border-gray-200">
            <p className="text-xs font-black uppercase text-gray-400 tracking-wider mb-3">
              Espaces réservés au Patron :
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-4 rounded-2xl bg-gray-100 border border-gray-300 text-gray-400 flex items-center gap-3 cursor-not-allowed">
                <Lock className="w-6 h-6 text-gray-400 flex-shrink-0" />
                <div>
                  <h5 className="font-bold text-sm text-gray-500">Mes employés 🔒</h5>
                  <p className="text-xs text-gray-400">Verrouillé</p>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-gray-100 border border-gray-300 text-gray-400 flex items-center gap-3 cursor-not-allowed">
                <Lock className="w-6 h-6 text-gray-400 flex-shrink-0" />
                <div>
                  <h5 className="font-bold text-sm text-gray-500">Page Ambassadrice 🔒</h5>
                  <p className="text-xs text-gray-400">Verrouillé</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* CAS 2 : HOME VENDEUSE / VENDEUR - SEULEMENT 2 BOUTONS + SECTIONS CADENAS */
        <div className="space-y-4">
          <PointageButton patron={patron} currentUser={currentUser} />
          <div className="grid grid-cols-1 gap-4">
            {/* 1. VENDRE vert */}
            <button
              type="button"
              onClick={() => onNavigate('vendre')}
              className="min-h-[96px] w-full p-6 rounded-3xl bg-[#00B894] hover:bg-[#00a382] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-emerald-500/25 transition border-2 border-emerald-400"
            >
              <div className="flex items-center gap-5 text-left">
                <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center">
                  <ShoppingCart className="w-10 h-10 stroke-[2.5]" />
                </div>
                <div>
                  <span className="block text-2xl sm:text-3xl font-black tracking-wide">
                    VENDRE
                  </span>
                  <span className="text-sm sm:text-base font-bold text-emerald-100">
                    Enregistrer une vente
                  </span>
                </div>
              </div>
              <span className="text-3xl font-black opacity-80">➔</span>
            </button>

            {/* 2. CAISSIER -> MON ARGENT | VENDEUR -> MES VENTES */}
            {isCaissier ? (
              <button
                type="button"
                onClick={() => onNavigate('mon-argent')}
                className="min-h-[96px] w-full p-6 rounded-3xl bg-[#0984E3] hover:bg-[#0873c4] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-blue-500/25 transition border-2 border-blue-400"
              >
                <div className="flex items-center gap-5 text-left">
                  <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center">
                    <Wallet className="w-10 h-10 stroke-[2.5]" />
                  </div>
                  <div>
                    <span className="block text-2xl sm:text-3xl font-black tracking-wide">
                      MON ARGENT
                    </span>
                    <span className="text-sm sm:text-base font-bold text-blue-100">
                      Caisse temps réel & remboursements
                    </span>
                  </div>
                </div>
                <span className="text-3xl font-black opacity-80">➔</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('mes-ventes')}
                className="min-h-[96px] w-full p-6 rounded-3xl bg-[#0984E3] hover:bg-[#0873c4] active:scale-[0.98] text-white flex items-center justify-between shadow-xl shadow-blue-500/25 transition border-2 border-blue-400"
              >
                <div className="flex items-center gap-5 text-left">
                  <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center">
                    <Receipt className="w-10 h-10 stroke-[2.5]" />
                  </div>
                  <div>
                    <span className="block text-2xl sm:text-3xl font-black tracking-wide">
                      MES VENTES
                    </span>
                    <span className="text-sm sm:text-base font-bold text-blue-100">
                      Mon récapitulatif du jour
                    </span>
                  </div>
                </div>
                <span className="text-3xl font-black opacity-80">➔</span>
              </button>
            )}
          </div>

          {/* SECTIONS GRISÉES AVEC CADENAS 🔒 */}
          <div className="pt-4 border-t-2 border-dashed border-gray-200">
            <p className="text-xs font-black uppercase text-gray-400 tracking-wider mb-3">
              Espaces réservés à la Direction :
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-4 rounded-2xl bg-gray-100 border border-gray-300 text-gray-400 flex items-center gap-3 cursor-not-allowed">
                <Lock className="w-6 h-6 text-gray-400 flex-shrink-0" />
                <div>
                  <h5 className="font-bold text-sm text-gray-500">
                    {isCaissier ? 'Historique 🔒' : `Mon Argent ${accord.titrePatron} 🔒`}
                  </h5>
                  <p className="text-xs text-gray-400">Verrouillé</p>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-gray-100 border border-gray-300 text-gray-400 flex items-center gap-3 cursor-not-allowed">
                <Lock className="w-6 h-6 text-gray-400 flex-shrink-0" />
                <div>
                  <h5 className="font-bold text-sm text-gray-500">Stock 🔒</h5>
                  <p className="text-xs text-gray-400">Verrouillé</p>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-gray-100 border border-gray-300 text-gray-400 flex items-center gap-3 cursor-not-allowed">
                <Lock className="w-6 h-6 text-gray-400 flex-shrink-0" />
                <div>
                  <h5 className="font-bold text-sm text-gray-500">Page Ambassadrice 🔒</h5>
                  <p className="text-xs text-gray-400">Verrouillé</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FOOTER DASHBOARD : EFA Aconta by EFA Technologie + Donnez mon avis */}
      <footer className="pt-4 border-t border-gray-200/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
        <p className="text-xs sm:text-sm font-black text-gray-500 tracking-wide">
          EFA Aconta by <span className="text-[#1E3A8A]">EFA Technologie</span>
        </p>
        <a
          href="https://efa-technologie.vercel.app"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl bg-[#1E3A8A] hover:bg-blue-900 active:scale-95 text-white font-black text-xs sm:text-sm shadow-md transition cursor-pointer touch-manipulation"
        >
          <MessageCircle className="w-4 h-4 text-amber-300 shrink-0" />
          <span>Donnez mon avis</span>
        </a>
      </footer>

      <GuideModal isOpen={showGuideModal} onClose={() => setShowGuideModal(false)} />
    </div>
  );
};
