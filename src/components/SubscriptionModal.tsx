import React, { useEffect, useState } from 'react';
import { Check, X, Sparkles, MessageCircle, Crown, Lock, Store } from 'lucide-react';
import type { Patron, SubscriptionStatus } from '../lib/types';
import {
  DEFAULT_SUBSCRIPTION_TARIFS,
  fetchPublicTarifs,
  formatTarifFcfa,
  getCachedTarifs,
  getDailyPriceDisplay,
  type SubscriptionTarifs,
} from '../lib/tarifs';

interface SubscriptionModalProps {
  isOpen: boolean;
  isBlocking?: boolean; // Si true (essai expiré), pas de bouton fermer
  onClose?: () => void;
  patron?: Patron | null;
  highlightPlan?: 'populaire' | 'populaire_avance' | 'pro' | null;
  featureReason?: string; // Ex: "Ajout de plus de 150 articles" ou "Multi-boutique"
  onPlanSelected?: (newStatus: SubscriptionStatus) => void;
}

export const SubscriptionModal: React.FC<SubscriptionModalProps> = ({
  isOpen,
  isBlocking = false,
  onClose,
  patron,
  highlightPlan = 'populaire',
  featureReason,
}) => {
  const [selectedBilling, setSelectedBilling] = useState<'mensuel' | 'annuel'>('mensuel');
  const [tarifs, setTarifs] = useState<SubscriptionTarifs>(() => getCachedTarifs());

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    fetchPublicTarifs().then((loaded) => {
      if (active) setTarifs(loaded);
    });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const safePopMensuel = tarifs.populaire_mensuel || DEFAULT_SUBSCRIPTION_TARIFS.populaire_mensuel;
  const safePopAnnuel = tarifs.populaire_annuel || DEFAULT_SUBSCRIPTION_TARIFS.populaire_annuel;
  const safeAvanceMensuel = tarifs.populaire_avance_mensuel || DEFAULT_SUBSCRIPTION_TARIFS.populaire_avance_mensuel;
  const safeAvanceAnnuel = tarifs.populaire_avance_annuel || DEFAULT_SUBSCRIPTION_TARIFS.populaire_avance_annuel;
  const safeProMensuel = tarifs.pro_mensuel || DEFAULT_SUBSCRIPTION_TARIFS.pro_mensuel;
  const safeProAnnuel = tarifs.pro_annuel || DEFAULT_SUBSCRIPTION_TARIFS.pro_annuel;

  const popJour = getDailyPriceDisplay(safePopMensuel);
  const avanceJour = getDailyPriceDisplay(safeAvanceMensuel);
  const proJour = getDailyPriceDisplay(safeProMensuel);

  if (!isOpen) return null;

  const currentStatus = patron?.subscription_status || 'trial';

  const handleOpenWhatsApp = (planLabel?: string) => {
    const nomClient = patron?.nom || 'Client';
    const nomBoutique = patron?.nom_boutique || 'Ma Boutique';
    const planSuffix = planLabel ? ` (${planLabel})` : '';
    const text = `Bonjour EFA TECH Aconta, je suis ${nomClient} boutique ${nomBoutique}, je veux payer mon abonnement${planSuffix}`;
    const whatsappNum = (import.meta.env && import.meta.env.VITE_WHATSAPP_NUMBER) || '22896100972';
    const url = `https://wa.me/${whatsappNum}?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 overflow-y-auto select-none animate-in fade-in duration-200">
      <div className="relative bg-gradient-to-br from-[#0A3DCE] via-[#082d99] to-[#051c61] rounded-3xl max-w-7xl w-full p-4 sm:p-7 shadow-2xl text-white my-auto max-h-[95vh] overflow-y-auto border-2 border-blue-400/30">
        {/* Bouton Fermer (SEULEMENT si non-bloquant) */}
        {!isBlocking && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 right-4 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 active:bg-white/35 text-white flex items-center justify-center transition z-20 cursor-pointer shadow-md"
            title="Fermer"
          >
            <X className="w-6 h-6" />
          </button>
        )}

        {/* En-tête */}
        <div className="text-center max-w-2xl mx-auto space-y-2 pt-2 pb-4">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-400/20 border border-amber-400/40 text-amber-300 text-xs sm:text-sm font-black uppercase tracking-wider">
            {isBlocking ? <Lock className="w-4 h-4 text-amber-300" /> : <Sparkles className="w-4 h-4 text-amber-300" />}
            <span>{isBlocking ? 'Essai Gratuit Terminé' : 'Forfaits & Abonnements Officiels'}</span>
          </div>

          <h2 className="text-2xl sm:text-4xl font-black text-white tracking-tight leading-tight">
            {isBlocking
              ? '🔒 Votre essai gratuit de 21 jours est terminé'
              : 'Débloquez tout le potentiel de votre commerce'}
          </h2>

          <p className="text-blue-100 font-bold text-sm sm:text-base">
            {featureReason
              ? `Pour accéder à « ${featureReason} », choisissez un forfait adapté à votre activité :`
              : 'Choisissez un forfait pour continuer à vendre et sécuriser votre caisse :'}
          </p>

          {/* Toggle Mensuel / Annuel */}
          <div className="pt-2 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedBilling('mensuel')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer ${
                selectedBilling === 'mensuel'
                  ? 'bg-white text-[#0A3DCE] shadow-md'
                  : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              Facturation Mensuelle
            </button>
            <button
              type="button"
              onClick={() => setSelectedBilling('annuel')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-black transition flex items-center gap-1.5 cursor-pointer ${
                selectedBilling === 'annuel'
                  ? 'bg-amber-400 text-amber-950 shadow-md ring-2 ring-amber-300'
                  : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <span>Facturation Annuelle</span>
              <span className="bg-emerald-600 text-white text-[10px] px-1.5 py-0.5 rounded-full font-black uppercase">
                1 mois offert
              </span>
            </button>
          </div>
        </div>

        {/* 4 CARTES OFFRES */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-5 pt-4 pb-6 items-stretch">
          {/* CARTE 1 - ESSAI GRATUIT */}
          <div className="bg-white rounded-3xl p-5 text-gray-900 shadow-xl flex flex-col justify-between transition duration-200 hover:scale-[1.01] border-2 border-gray-200 opacity-95">
            <div>
              <div className="flex justify-between items-center mb-3">
                <span className="text-xs font-black uppercase tracking-wider text-gray-500">
                  Découverte
                </span>
                <span className="px-2.5 py-1 rounded-full bg-gray-100 text-gray-600 text-[11px] font-black">
                  {currentStatus === 'expired' ? 'Actuel expiré' : 'Essai initial'}
                </span>
              </div>

              <h3 className="text-xl font-black text-gray-900">ESSAI GRATUIT</h3>
              <p className="text-xs font-bold text-gray-500 mt-0.5">Pour tester la caisse</p>

              {/* Prix */}
              <div className="my-4">
                <span className="text-3xl font-black text-gray-900">0 F</span>
                <span className="text-sm font-bold text-gray-500 ml-1">/ mois</span>
                <p className="text-xs font-bold text-gray-400 mt-1">Limité à 21 jours</p>
              </div>

              {/* Avantages */}
              <ul className="space-y-2 text-xs sm:text-[13px] font-bold text-gray-700">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>7 articles enregistrés</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>1 employé autorisé</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>1 appareil connecté</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>1 seule boutique</span>
                </li>
                <li className="flex items-start gap-2 text-gray-400 line-through">
                  <X className="w-4 h-4 text-red-500 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Pas de micro vocal</span>
                </li>
                <li className="flex items-start gap-2 text-gray-400 line-through">
                  <X className="w-4 h-4 text-red-500 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Pas de multi-boutique</span>
                </li>
              </ul>
            </div>

            <div className="pt-5">
              <button
                type="button"
                disabled
                className="w-full min-h-[46px] rounded-2xl bg-gray-200 text-gray-500 font-black text-sm flex items-center justify-center cursor-not-allowed"
              >
                {currentStatus === 'expired' ? 'Expiré' : "Inclus à l'inscription"}
              </button>
            </div>
          </div>

          {/* CARTE 2 - OFFRE POPULAIRE - TOP CHOIX */}
          <div
            className={`relative bg-white rounded-3xl p-5 text-gray-900 shadow-2xl flex flex-col justify-between transition duration-200 hover:scale-[1.02] border-[3px] ${
              highlightPlan === 'populaire'
                ? 'border-[#FFD700] ring-4 ring-amber-300/40'
                : 'border-[#FFD700]'
            }`}
          >
            <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-gradient-to-r from-[#FFD700] via-[#FFC300] to-[#FFA500] text-blue-950 text-[10px] font-black px-3 py-1 rounded-full uppercase tracking-wider shadow-lg flex items-center gap-1 whitespace-nowrap">
              <Sparkles className="w-3 h-3" />
              <span>POPULAIRE • TOP CHOIX</span>
            </div>

            <div>
              <div className="flex justify-between items-center mb-3 pt-1">
                <span className="text-xs font-black uppercase tracking-wider text-[#0A3DCE]">
                  Commerce Actif
                </span>
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-black border border-amber-300">
                  RECOMMANDÉ
                </span>
              </div>

              <h3 className="text-xl font-black text-gray-900">OFFRE POPULAIRE</h3>
              <p className="text-xs font-bold text-gray-500 mt-0.5">Idéal pour une boutique unique</p>

              {/* Prix */}
              <div className="my-4">
                {selectedBilling === 'annuel' ? (
                  <div>
                    <span className="text-3xl font-black text-gray-900">{formatTarifFcfa(safePopAnnuel)}</span>
                    <span className="text-sm font-bold text-gray-500 ml-1">/ an</span>
                    <p className="text-xs font-black text-[#0A3DCE] mt-1">
                      soit {formatTarifFcfa(popJour)} / jour
                    </p>
                  </div>
                ) : (
                  <div>
                    <span className="text-3xl font-black text-gray-900">{formatTarifFcfa(safePopMensuel)}</span>
                    <span className="text-sm font-bold text-gray-500 ml-1">/ mois</span>
                    <p className="text-xs font-black text-[#0A3DCE] mt-1">
                      soit {formatTarifFcfa(popJour)} / jour
                    </p>
                  </div>
                )}
              </div>

              {/* Phrase verte Promo 11 mois */}
              <div className="mb-4 bg-[#DCFCE7] text-[#166534] px-3 py-1.5 rounded-full text-[11px] font-black text-center flex items-center justify-center gap-1 shadow-sm">
                <span>✅ Annuel : 11 mois payés, 12e OFFERT</span>
              </div>

              {/* Avantages */}
              <ul className="space-y-2 text-xs sm:text-[13px] font-bold text-gray-800">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>150 articles au catalogue</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>1 seule boutique</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>5 employés avec code PIN</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>5 appareils connectés</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Voix EFA (sans micro)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Calcul de bénéfices & caisse</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Reçu de vente WhatsApp</span>
                </li>
                <li className="flex items-start gap-2 text-gray-400 line-through">
                  <X className="w-4 h-4 text-red-500 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Pas de micro vocal</span>
                </li>
              </ul>
            </div>

            <div className="pt-5">
              <button
                type="button"
                onClick={() => handleOpenWhatsApp(`Populaire ${selectedBilling}`)}
                className="w-full min-h-[48px] rounded-2xl bg-[#25D366] hover:bg-[#20ba59] active:scale-95 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 transition cursor-pointer"
              >
                <MessageCircle className="w-4 h-4 flex-shrink-0" />
                <span>Payer via WhatsApp</span>
              </button>
            </div>
          </div>

          {/* CARTE 3 - OFFRE POPULAIRE AVANCÉ (NOUVEAU) */}
          <div
            className={`relative bg-white rounded-3xl p-5 text-gray-900 shadow-2xl flex flex-col justify-between transition duration-200 hover:scale-[1.02] border-[3px] ${
              highlightPlan === 'populaire_avance'
                ? 'border-blue-500 ring-4 ring-blue-300/50'
                : 'border-blue-400'
            }`}
          >
            <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-gradient-to-r from-[#0A53FF] to-[#0A3DCE] text-white text-[10px] font-black px-3 py-1 rounded-full uppercase tracking-wider shadow-lg flex items-center gap-1 whitespace-nowrap">
              <Store className="w-3 h-3" />
              <span>MULTI-BOUTIQUE • 2</span>
            </div>

            <div>
              <div className="flex justify-between items-center mb-3 pt-1">
                <span className="text-xs font-black uppercase tracking-wider text-blue-700">
                  En Croissance
                </span>
                <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-900 text-[10px] font-black border border-blue-200">
                  NOUVEAU
                </span>
              </div>

              <h3 className="text-xl font-black text-gray-900">POPULAIRE AVANCÉ</h3>
              <p className="text-xs font-bold text-gray-500 mt-0.5">Pour gérer jusqu&apos;à 2 boutiques</p>

              {/* Prix */}
              <div className="my-4">
                {selectedBilling === 'annuel' ? (
                  <div>
                    <span className="text-3xl font-black text-gray-900">{formatTarifFcfa(safeAvanceAnnuel)}</span>
                    <span className="text-sm font-bold text-gray-500 ml-1">/ an</span>
                    <p className="text-xs font-black text-[#0A3DCE] mt-1">
                      soit {formatTarifFcfa(avanceJour)} / jour
                    </p>
                  </div>
                ) : (
                  <div>
                    <span className="text-3xl font-black text-gray-900">{formatTarifFcfa(safeAvanceMensuel)}</span>
                    <span className="text-sm font-bold text-gray-500 ml-1">/ mois</span>
                    <p className="text-xs font-black text-[#0A3DCE] mt-1">
                      soit {formatTarifFcfa(avanceJour)} / jour
                    </p>
                  </div>
                )}
              </div>

              {/* Phrase verte Promo 11 mois */}
              <div className="mb-4 bg-[#DCFCE7] text-[#166534] px-3 py-1.5 rounded-full text-[11px] font-black text-center flex items-center justify-center gap-1 shadow-sm">
                <span>✅ Annuel : 11 mois payés, 12e OFFERT</span>
              </div>

              {/* Avantages */}
              <ul className="space-y-2 text-xs sm:text-[13px] font-bold text-gray-800">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>400 articles au total pour l&apos;ensemble des boutiques</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>2 boutiques distinctes max</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>7 employés PIN au total</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>6 appareils connectés</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Voix EFA (sans micro)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Calcul de bénéfices & caisse</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Reçu de vente WhatsApp</span>
                </li>
                <li className="flex items-start gap-2 text-gray-400 line-through">
                  <X className="w-4 h-4 text-red-500 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Pas de micro vocal (Pro seul)</span>
                </li>
              </ul>
            </div>

            <div className="pt-5">
              <button
                type="button"
                onClick={() => handleOpenWhatsApp(`Populaire Avancé ${selectedBilling}`)}
                className="w-full min-h-[48px] rounded-2xl bg-[#25D366] hover:bg-[#20ba59] active:scale-95 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 transition cursor-pointer"
              >
                <MessageCircle className="w-4 h-4 flex-shrink-0" />
                <span>Payer via WhatsApp</span>
              </button>
            </div>
          </div>

          {/* CARTE 4 - BOUTIQUE PRO PREMIUM */}
          <div
            className={`relative bg-white rounded-3xl p-5 text-gray-900 shadow-xl flex flex-col justify-between transition duration-200 hover:scale-[1.02] border-[3px] ${
              highlightPlan === 'pro'
                ? 'border-amber-400 ring-4 ring-amber-300/50'
                : 'border-amber-300'
            }`}
          >
            <div>
              <div className="flex justify-between items-center mb-3">
                <span className="text-xs font-black uppercase tracking-wider text-amber-700">
                  Grande Équipe
                </span>
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-900 text-[10px] font-black flex items-center gap-1">
                  <Crown className="w-3 h-3 text-amber-600" />
                  <span>PREMIUM</span>
                </span>
              </div>

              <h3 className="text-xl font-black text-gray-900">BOUTIQUE PRO PREMIUM</h3>
              <p className="text-xs font-bold text-gray-500 mt-0.5">Pour les commerces multi-sites</p>

              {/* Prix */}
              <div className="my-4">
                {selectedBilling === 'annuel' ? (
                  <div>
                    <span className="text-3xl font-black text-gray-900">{formatTarifFcfa(safeProAnnuel)}</span>
                    <span className="text-sm font-bold text-gray-500 ml-1">/ an</span>
                    <p className="text-xs font-black text-amber-700 mt-1">
                      soit {formatTarifFcfa(proJour)} / jour
                    </p>
                  </div>
                ) : (
                  <div>
                    <span className="text-3xl font-black text-gray-900">{formatTarifFcfa(safeProMensuel)}</span>
                    <span className="text-sm font-bold text-gray-500 ml-1">/ mois</span>
                    <p className="text-xs font-black text-amber-700 mt-1">
                      soit {formatTarifFcfa(proJour)} / jour
                    </p>
                  </div>
                )}
              </div>

              {/* Phrase verte */}
              <div className="mb-4 bg-[#DCFCE7] text-[#166534] px-3 py-1.5 rounded-full text-[11px] font-black text-center flex items-center justify-center gap-1 shadow-sm">
                <span>✅ Activation instantanée Direction EFA</span>
              </div>

              {/* Avantages */}
              <ul className="space-y-2 text-xs sm:text-[13px] font-bold text-gray-800">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>1 000 articles au total pour l&apos;ensemble des boutiques</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Jusqu&apos;à 4 boutiques distinctes</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>15 employés avec code PIN</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>10 appareils connectés</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Voix EFA + Micro</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Reçu + facture officielle PDF</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Export comptable avancé</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Support WhatsApp prioritaire</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Historique des ventes illimité</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 stroke-[3] mt-0.5" />
                  <span>Sauvegarde Cloud automatique & sécurisée</span>
                </li>
              </ul>
            </div>

            <div className="pt-5">
              <button
                type="button"
                onClick={() => handleOpenWhatsApp(`Boutique Pro Premium ${selectedBilling}`)}
                className="w-full min-h-[48px] rounded-2xl bg-[#25D366] hover:bg-[#20ba59] active:scale-95 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 transition cursor-pointer"
              >
                <MessageCircle className="w-4 h-4 flex-shrink-0" />
                <span>Payer via WhatsApp</span>
              </button>
            </div>
          </div>
        </div>

        {/* GROS BOUTON WHATSAPP VERT OFFICIEL EN BAS DU MODAL */}
        <div className="pt-2 pb-2 text-center">
          <button
            type="button"
            onClick={() => handleOpenWhatsApp()}
            className="w-full max-w-xl mx-auto min-h-[56px] px-6 py-4 rounded-2xl bg-[#25D366] hover:bg-[#20ba59] active:scale-95 text-white font-black text-base sm:text-lg flex items-center justify-center gap-3 shadow-xl shadow-emerald-900/40 transition cursor-pointer"
          >
            <MessageCircle className="w-6 h-6 flex-shrink-0 stroke-[2.5]" />
            <span>Payer via WhatsApp (+228 96 10 09 72)</span>
          </button>
          <p className="text-blue-200 text-xs font-bold mt-2">
            Paiement accepté : T-Money, Flooz, Wave, Carte bancaire • Activation manuelle par la Direction
          </p>
        </div>
      </div>
    </div>
  );
};
