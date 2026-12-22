import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calculator,
  X,
  Check,
  Package,
  ChevronDown,
  ChevronUp,
  Lightbulb,
  AlertTriangle,
  ArrowDown,
} from 'lucide-react';
import { formatMontantExactFr, formatQtyFr } from '../lib/accord';
import {
  computePrixCalculatrice,
  computeConteneurShare,
  computeChargesMarge,
  loadSavedChargesMois,
  saveChargesMois,
  type MargeMode,
  type ChargesMoisForm,
} from '../lib/prixCalculatrice';

interface PrixCalculatriceModalProps {
  initialPrixAchat?: string;
  boutiqueId?: string | null;
  onApply: (result: { coutTotalReel: number; prixVenteConseille: number }) => void;
  onClose: () => void;
}

type CalcMode = 'simple' | 'conteneur';

/**
 * Calculatrice de prix optionnelle (superposée au modal Produit sans le fermer).
 * - Par défaut : Calcul simple identique à la Modification 8.
 * - Option 1 : Mode Conteneur (répartition automatique des charges par article).
 * - Option 2 : "Ma marge va payer quoi ?" (charges mensuelles mémorisées localement par boutique).
 */
export const PrixCalculatriceModal: React.FC<PrixCalculatriceModalProps> = ({
  initialPrixAchat = '',
  boutiqueId = null,
  onApply,
  onClose,
}) => {
  const [calcMode, setCalcMode] = useState<CalcMode>('simple');
  const simpleSectionRef = useRef<HTMLDivElement | null>(null);
  const [conteneurAppliedMsg, setConteneurAppliedMsg] = useState<string | null>(null);

  // Champs Calcul simple (identiques à Modification 8)
  const [prixAchat, setPrixAchat] = useState(initialPrixAchat);
  const [douane, setDouane] = useState('');
  const [transport, setTransport] = useState('');
  const [emballage, setEmballage] = useState('');
  const [taxes, setTaxes] = useState('');
  const [manutention, setManutention] = useState('');
  const [stockage, setStockage] = useState('');
  const [autresFrais, setAutresFrais] = useState('');
  const [marge, setMarge] = useState('');
  const [margeMode, setMargeMode] = useState<MargeMode>('montant');

  // Champs Mode Conteneur (tous optionnels, jamais persistés en base)
  const [ctTotalAchat, setCtTotalAchat] = useState('');
  const [ctTotalDouane, setCtTotalDouane] = useState('');
  const [ctTotalTransport, setCtTotalTransport] = useState('');
  const [ctTotalTaxes, setCtTotalTaxes] = useState('');
  const [ctTotalManutention, setCtTotalManutention] = useState('');
  const [ctTotalStockage, setCtTotalStockage] = useState('');
  const [ctTotalAutres, setCtTotalAutres] = useState('');
  const [ctValeurProduit, setCtValeurProduit] = useState('');
  const [ctNbPieces, setCtNbPieces] = useState('');

  // Section repliable "Ma marge va payer quoi ?" (fermée par défaut)
  const [showChargesSection, setShowChargesSection] = useState(false);
  const [chargesForm, setChargesForm] = useState<ChargesMoisForm>(() =>
    loadSavedChargesMois(boutiqueId)
  );

  // Recharge si la boutique change
  useEffect(() => {
    setChargesForm(loadSavedChargesMois(boutiqueId));
  }, [boutiqueId]);

  const sanitizeDecimal = (val: string) => val.replace(/[^0-9.,]/g, '');

  const updateChargeField = (field: keyof ChargesMoisForm, rawVal: string) => {
    const clean = sanitizeDecimal(rawVal);
    setChargesForm((prev) => {
      const next = { ...prev, [field]: clean };
      saveChargesMois(boutiqueId, next);
      return next;
    });
  };

  const calc = useMemo(
    () =>
      computePrixCalculatrice({
        prixAchat,
        douane,
        transport,
        emballage,
        taxes,
        manutention,
        stockage,
        autresFrais,
        marge,
        margeMode,
      }),
    [
      prixAchat,
      douane,
      transport,
      emballage,
      taxes,
      manutention,
      stockage,
      autresFrais,
      marge,
      margeMode,
    ]
  );

  const conteneur = useMemo(
    () =>
      computeConteneurShare({
        totalAchatConteneur: ctTotalAchat,
        totalDouane: ctTotalDouane,
        totalTransport: ctTotalTransport,
        totalTaxes: ctTotalTaxes,
        totalManutention: ctTotalManutention,
        totalStockage: ctTotalStockage,
        totalAutresFrais: ctTotalAutres,
        valeurMonProduit: ctValeurProduit,
        nbPiecesMonProduit: ctNbPieces,
      }),
    [
      ctTotalAchat,
      ctTotalDouane,
      ctTotalTransport,
      ctTotalTaxes,
      ctTotalManutention,
      ctTotalStockage,
      ctTotalAutres,
      ctValeurProduit,
      ctNbPieces,
    ]
  );

  const chargesRes = useMemo(
    () =>
      computeChargesMarge({
        ...chargesForm,
        coutTotalReel: calc.coutTotalReel,
        margeReelle: calc.margeReelle,
      }),
    [chargesForm, calc.coutTotalReel, calc.margeReelle]
  );

  const handleApplyConteneurPart = () => {
    if (!conteneur.canCompute) return;
    setPrixAchat(conteneur.achatUnitaire > 0 ? String(conteneur.achatUnitaire) : '');
    setDouane(conteneur.douaneUnitaire > 0 ? String(conteneur.douaneUnitaire) : '');
    setTransport(conteneur.transportUnitaire > 0 ? String(conteneur.transportUnitaire) : '');
    setTaxes(conteneur.taxesUnitaire > 0 ? String(conteneur.taxesUnitaire) : '');
    setManutention(
      conteneur.manutentionUnitaire > 0 ? String(conteneur.manutentionUnitaire) : ''
    );
    setStockage(conteneur.stockageUnitaire > 0 ? String(conteneur.stockageUnitaire) : '');
    setAutresFrais(
      conteneur.autresFraisUnitaire > 0 ? String(conteneur.autresFraisUnitaire) : ''
    );
    setConteneurAppliedMsg(
      'Ta part par 1 article a été remplie ci-dessous. Ajoute juste ta marge.'
    );
    setTimeout(() => {
      simpleSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const formatPartsList = (
    items: Array<{ label: string; value: number }>
  ): string => {
    const active = items.filter((it) => it.value > 0);
    if (active.length === 0) return 'Aucune charge renseignée pour le moment';
    return active.map((it) => `${it.label} ${formatMontantExactFr(it.value)}F`).join(', ');
  };

  const handleSave = () => {
    onApply({
      coutTotalReel: calc.coutTotalReel,
      prixVenteConseille: calc.prixVenteConseille,
    });
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-2 sm:p-4 backdrop-blur-sm overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-white rounded-3xl shadow-2xl border-4 border-[#0984E3] overflow-hidden my-4 max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* En-tête */}
        <div className="p-3.5 sm:p-4 bg-[#0984E3] text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
              <Calculator className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h4 className="text-base sm:text-lg font-black leading-tight">
                Calculatrice de prix
              </h4>
              <p className="text-[11px] font-bold text-blue-100 leading-tight">
                Toutes les cases sont facultatives
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 transition shrink-0 cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Formulaire compact scrollable (sans débordement sur petit téléphone) */}
        <div className="p-3.5 sm:p-4 space-y-3 overflow-y-auto flex-1">
          {/* Bascule discrète Calcul simple / J'ai un conteneur */}
          <div className="grid grid-cols-2 gap-1.5 bg-gray-100 p-1 rounded-2xl border border-gray-200">
            <button
              type="button"
              onClick={() => setCalcMode('simple')}
              className={`py-2 px-2 rounded-xl text-xs font-black transition cursor-pointer ${
                calcMode === 'simple'
                  ? 'bg-white text-[#0984E3] shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Calcul simple
            </button>
            <button
              type="button"
              onClick={() => setCalcMode('conteneur')}
              className={`py-2 px-2 rounded-xl text-xs font-black transition inline-flex items-center justify-center gap-1 cursor-pointer ${
                calcMode === 'conteneur'
                  ? 'bg-[#0984E3] text-white shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Package className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">J&apos;ai un conteneur</span>
            </button>
          </div>

          {/* PARTIE 1 : SECTION MODE CONTENEUR (affichée uniquement si choisie) */}
          {calcMode === 'conteneur' && (
            <div className="p-3 rounded-2xl bg-sky-50 border-2 border-sky-200 space-y-2.5">
              <div>
                <p className="text-xs font-black text-sky-900">
                  Mode Conteneur (tous les champs sont facultatifs)
                </p>
                <p className="text-[11px] font-bold text-sky-700 leading-snug mt-0.5">
                  Mets les totaux de tout le conteneur : l&apos;app calcule automatiquement
                  la part pour 1 seul article.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-black text-gray-800 mb-1">
                    1. Total achat du conteneur en Chine (toutes marchandises) (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 1000000"
                    value={ctTotalAchat}
                    onChange={(e) => setCtTotalAchat(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-black p-2.5 rounded-xl border-2 border-sky-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-black text-gray-700 mb-1">
                    2. Total Douane (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 300000"
                    value={ctTotalDouane}
                    onChange={(e) => setCtTotalDouane(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-black text-gray-700 mb-1">
                    3. Total Transport (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 200000"
                    value={ctTotalTransport}
                    onChange={(e) => setCtTotalTransport(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-black text-gray-700 mb-1">
                    4. Total Taxes (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 50000"
                    value={ctTotalTaxes}
                    onChange={(e) => setCtTotalTaxes(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-black text-gray-700 mb-1">
                    5. Total Manutention / Déchargement (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 50000"
                    value={ctTotalManutention}
                    onChange={(e) => setCtTotalManutention(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-black text-gray-700 mb-1">
                    6. Total Stockage (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 50000"
                    value={ctTotalStockage}
                    onChange={(e) => setCtTotalStockage(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-black text-gray-700 mb-1">
                    7. Total Autres frais (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 50000"
                    value={ctTotalAutres}
                    onChange={(e) => setCtTotalAutres(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>

                <div className="sm:col-span-2 pt-1 border-t border-sky-200">
                  <label className="block text-[11px] font-black text-sky-900 mb-1">
                    8. Valeur de MON produit dans le conteneur (F)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 50000 (500 pièces x 100F)"
                    value={ctValeurProduit}
                    onChange={(e) => setCtValeurProduit(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-black p-2.5 rounded-xl border-2 border-sky-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                  <p className="text-[10px] font-bold text-gray-500 mt-0.5">
                    C&apos;est Prix d&apos;achat en Chine × Quantité de ce produit.
                  </p>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-black text-sky-900 mb-1">
                    9. Nombre de pièces de MON produit dans le conteneur
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 500"
                    value={ctNbPieces}
                    onChange={(e) => setCtNbPieces(sanitizeDecimal(e.target.value))}
                    className="w-full text-sm font-black p-2.5 rounded-xl border-2 border-sky-300 focus:border-[#0984E3] focus:outline-none bg-white text-gray-900"
                  />
                </div>
              </div>

              {/* Avertissement doux si la valeur dépasse le total du conteneur */}
              {conteneur.valeurDepasseTotal && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p className="text-[11px] font-bold text-amber-900 leading-snug">
                    Attention, la valeur de ton produit est plus grande que le total du
                    conteneur, vérifie.
                  </p>
                </div>
              )}

              {/* Résultat Conteneur en direct */}
              {!conteneur.canCompute ? (
                <div className="p-2.5 rounded-xl bg-white border border-sky-200 text-center">
                  {conteneur.totalChargesConteneur > 0 && (
                    <p className="text-xs font-black text-gray-800 mb-1">
                      Total charges conteneur :{' '}
                      {formatMontantExactFr(conteneur.totalChargesConteneur)} F
                    </p>
                  )}
                  <p className="text-xs font-bold text-sky-800">
                    Remplis le total achat et le nombre de pièces pour voir ta part.
                  </p>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-white border-2 border-[#0984E3] space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-gray-600">
                      Total charges conteneur :
                    </span>
                    <span className="font-black text-gray-900 whitespace-nowrap">
                      {formatMontantExactFr(conteneur.totalChargesConteneur)} F
                    </span>
                  </div>

                  <div className="p-2 rounded-xl bg-sky-50 border border-sky-200 text-center">
                    <p className="text-xs sm:text-sm font-black text-sky-900 leading-snug">
                      Chaque 1F acheté en Chine te coûte en réalité{' '}
                      <span className="text-[#0984E3]">
                        {formatQtyFr(conteneur.coefficient)}F
                      </span>{' '}
                      arrivé à Lomé.
                    </p>
                  </div>

                  <p className="text-[11px] font-bold text-gray-700 leading-snug">
                    <span className="font-black text-gray-900">Pour ton produit :</span>{' '}
                    {formatPartsList([
                      { label: 'Douane', value: conteneur.partDouane },
                      { label: 'Transport', value: conteneur.partTransport },
                      { label: 'Taxes', value: conteneur.partTaxes },
                      { label: 'Manutention', value: conteneur.partManutention },
                      { label: 'Stockage', value: conteneur.partStockage },
                      { label: 'Autres', value: conteneur.partAutresFrais },
                    ])}
                  </p>

                  <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-2 leading-snug">
                    <span className="font-black">Par 1 article :</span>{' '}
                    {formatPartsList([
                      { label: 'Achat', value: conteneur.achatUnitaire },
                      { label: 'Douane', value: conteneur.douaneUnitaire },
                      { label: 'Transport', value: conteneur.transportUnitaire },
                      { label: 'Taxes', value: conteneur.taxesUnitaire },
                      { label: 'Manutention', value: conteneur.manutentionUnitaire },
                      { label: 'Stockage', value: conteneur.stockageUnitaire },
                      { label: 'Autres', value: conteneur.autresFraisUnitaire },
                    ])}
                  </p>

                  <button
                    type="button"
                    onClick={handleApplyConteneurPart}
                    className="w-full min-h-[44px] py-2.5 px-3 rounded-xl bg-[#0984E3] hover:bg-blue-700 text-white font-black text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 shadow transition cursor-pointer"
                  >
                    <ArrowDown className="w-4 h-4 shrink-0" />
                    <span>Appliquer ma part dans la calculatrice</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Confirmation après application du mode conteneur */}
          {conteneurAppliedMsg && (
            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-xs font-black text-emerald-800 text-center">
              {conteneurAppliedMsg}
            </div>
          )}

          {/* CALCULATRICE SIMPLE (toujours disponible en dessous) */}
          <div ref={simpleSectionRef} className="space-y-3 scroll-mt-2">
            <p className="text-xs font-bold text-gray-500">
              {calcMode === 'conteneur'
                ? 'Champs par 1 article (remplis automatiquement ou à la main) :'
                : "Remplis seulement les frais que tu as (ex : prix d'achat 8000 + marge 2000)."}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-black text-gray-800 mb-1">
                  1. Prix d&apos;achat du produit (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 8000"
                  value={prixAchat}
                  onChange={(e) => setPrixAchat(sanitizeDecimal(e.target.value))}
                  className="w-full text-base font-black p-2.5 rounded-xl border-2 border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  2. Douane (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 500"
                  value={douane}
                  onChange={(e) => setDouane(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  3. Transport (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 500"
                  value={transport}
                  onChange={(e) => setTransport(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-black text-gray-700 mb-1">
                  4. Emballage (carton, sachet, bouteille) (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 200"
                  value={emballage}
                  onChange={(e) => setEmballage(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  5. Taxes (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 300"
                  value={taxes}
                  onChange={(e) => setTaxes(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  6. Manutention / Déchargement (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 250"
                  value={manutention}
                  onChange={(e) => setManutention(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  7. Stockage / Magasin (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 150"
                  value={stockage}
                  onChange={(e) => setStockage(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  8. Autres frais (F)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 100"
                  value={autresFrais}
                  onChange={(e) => setAutresFrais(sanitizeDecimal(e.target.value))}
                  className="w-full text-sm font-bold p-2.5 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>
            </div>

            {/* 9. Marge souhaitée avec bascule Montant / % */}
            <div className="p-3 rounded-2xl bg-purple-50 border border-purple-200 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-xs font-black text-gray-800">
                  9. Marge que je veux
                </label>
                <div className="inline-flex rounded-xl bg-white border border-purple-200 p-0.5">
                  <button
                    type="button"
                    onClick={() => setMargeMode('montant')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
                      margeMode === 'montant'
                        ? 'bg-[#6C5CE7] text-white'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Montant (F)
                  </button>
                  <button
                    type="button"
                    onClick={() => setMargeMode('pourcentage')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
                      margeMode === 'pourcentage'
                        ? 'bg-[#6C5CE7] text-white'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Pourcentage (%)
                  </button>
                </div>
              </div>
              <input
                type="text"
                inputMode="decimal"
                placeholder={margeMode === 'pourcentage' ? 'Ex : 20' : 'Ex : 2000'}
                value={marge}
                onChange={(e) => setMarge(sanitizeDecimal(e.target.value))}
                className="w-full text-base font-black p-2.5 rounded-xl border-2 border-purple-300 focus:border-[#6C5CE7] focus:outline-none bg-white text-gray-900"
              />
            </div>

            {/* PARTIE 2 : Section discrète repliable "Ma marge va payer quoi ?" */}
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowChargesSection((v) => !v)}
                className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-amber-100/60 transition cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-black text-amber-900 min-w-0">
                  <Lightbulb className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="leading-snug">
                    Ma marge va payer quoi ? (voir mes charges du mois)
                  </span>
                </span>
                {showChargesSection ? (
                  <ChevronUp className="w-4 h-4 text-amber-700 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-amber-700 shrink-0" />
                )}
              </button>

              {showChargesSection && (
                <div className="px-3 pb-3 pt-1 space-y-2.5 border-t border-amber-200/80 bg-white/70">
                  <p className="text-[11px] font-bold text-gray-600 leading-snug">
                    Remplis tes charges une seule fois (mémorisées pour ta boutique). Tout est
                    facultatif.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-black text-gray-700 mb-1">
                        1. Loyer boutique / mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 50000"
                        value={chargesForm.loyerBoutique}
                        onChange={(e) => updateChargeField('loyerBoutique', e.target.value)}
                        className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-black text-gray-700 mb-1">
                        2. Loyer maison / mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 30000"
                        value={chargesForm.loyerMaison}
                        onChange={(e) => updateChargeField('loyerMaison', e.target.value)}
                        className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-black text-gray-700 mb-1">
                        3. Salaire employés / mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 40000"
                        value={chargesForm.salaires}
                        onChange={(e) => updateChargeField('salaires', e.target.value)}
                        className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-black text-gray-700 mb-1">
                        4. Électricité + Eau / mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 20000"
                        value={chargesForm.electriciteEau}
                        onChange={(e) => updateChargeField('electriciteEau', e.target.value)}
                        className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-black text-gray-700 mb-1">
                        5. Transport + Nourriture + Famille + Moi-même / mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 100000"
                        value={chargesForm.transportFamille}
                        onChange={(e) => updateChargeField('transportFamille', e.target.value)}
                        className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-black text-gray-700 mb-1">
                        6. Autres charges / mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 0"
                        value={chargesForm.autresCharges}
                        onChange={(e) => updateChargeField('autresCharges', e.target.value)}
                        className="w-full text-sm font-bold p-2 rounded-xl border border-gray-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-black text-amber-900 mb-1">
                        7. Ventes prévues ce mois (F)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Ex : 1000000"
                        value={chargesForm.ventesPrevues}
                        onChange={(e) => updateChargeField('ventesPrevues', e.target.value)}
                        className="w-full text-sm font-black p-2 rounded-xl border-2 border-amber-300 focus:border-amber-500 focus:outline-none bg-white text-gray-900"
                      />
                    </div>
                  </div>

                  {/* Résultat Charges & Marge minimum */}
                  {chargesRes.status === 'no_charges' && (
                    <p className="text-xs font-bold text-gray-600 bg-gray-50 border border-gray-200 rounded-xl p-2.5 text-center">
                      Remplis tes charges du mois pour voir ta marge minimum.
                    </p>
                  )}

                  {chargesRes.status === 'no_ventes' && (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 space-y-1 text-center">
                      <p className="text-xs font-black text-gray-900">
                        Tes charges du mois :{' '}
                        {formatMontantExactFr(chargesRes.totalChargesMois)} F
                      </p>
                      <p className="text-xs font-bold text-amber-800">
                        Remplis combien tu penses vendre ce mois-ci.
                      </p>
                    </div>
                  )}

                  {chargesRes.status === 'ready' && chargesRes.margeMinPct !== null && (
                    <div className="space-y-2">
                      <div className="p-2.5 rounded-xl bg-white border border-amber-300 text-center space-y-1">
                        <p className="text-xs font-bold text-gray-700">
                          Tes charges du mois :{' '}
                          <span className="font-black text-gray-900">
                            {formatMontantExactFr(chargesRes.totalChargesMois)} F
                          </span>
                        </p>
                        <p className="text-xs sm:text-sm font-black text-amber-900 leading-snug">
                          Pour survivre, il te faut au moins{' '}
                          <span className="text-base text-amber-700">
                            {formatQtyFr(chargesRes.margeMinPct)}%
                          </span>{' '}
                          de marge en moyenne sur tout ce que tu vends.
                        </p>
                      </div>

                      {chargesRes.comparaison === 'below' &&
                        chargesRes.margeProduitPct !== null && (
                          <div className="p-2.5 rounded-xl bg-orange-50 border border-orange-300 text-xs font-bold text-orange-900 leading-snug">
                            ⚠️ Attention : Avec {formatQtyFr(chargesRes.margeProduitPct)}% de
                            marge sur ce produit, tu es en dessous de tes{' '}
                            {formatQtyFr(chargesRes.margeMinPct)}% pour survivre. Si tu vends
                            tout à {formatQtyFr(chargesRes.margeProduitPct)}%, à la fin du mois
                            tu vas prendre dans ton capital pour payer ton loyer.
                          </div>
                        )}

                      {chargesRes.comparaison === 'ok' &&
                        chargesRes.margeProduitPct !== null && (
                          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-xs font-bold text-emerald-900 leading-snug">
                            ✅ Bien : Avec {formatQtyFr(chargesRes.margeProduitPct)}% de marge
                            sur ce produit, tu es au-dessus de tes{' '}
                            {formatQtyFr(chargesRes.margeMinPct)}% pour survivre. Ce produit
                            aide à payer ton loyer et tes employés.
                          </div>
                        )}

                      {calc.margeReelle > 0 && (
                        <p className="text-[11px] font-bold text-gray-800 bg-gray-50 border border-gray-200 rounded-xl p-2 text-center leading-snug">
                          Sur ce produit, tu gagnes{' '}
                          <span className="font-black">
                            {formatMontantExactFr(calc.margeReelle)} F
                          </span>
                          . Sur 100 pièces vendues, tu gagnes{' '}
                          {formatMontantExactFr(calc.margeReelle)} × 100 ={' '}
                          <span className="font-black text-[#00B894]">
                            {formatMontantExactFr(chargesRes.gainSur100Pieces)} F
                          </span>{' '}
                          pour payer tes charges.
                        </p>
                      )}
                    </div>
                  )}

                  {/* Astuce produits courants vs produits rares */}
                  <p className="text-[11px] font-bold text-gray-600 bg-blue-50/70 border border-blue-200 rounded-xl p-2.5 leading-snug">
                    Astuce : Sur les produits courants où tout le monde connaît le prix (riz,
                    huile, savon), tu mets 10-20%, tu gagnes sur le volume. Sur les produits
                    rares qu&apos;on trouve seulement chez toi, tu peux mettre 50-100%, c&apos;est
                    lui qui paie ton loyer.
                  </p>
                </div>
              )}
            </div>

            {/* Résultats en direct */}
            <div className="p-3.5 rounded-2xl bg-emerald-50 border-2 border-[#00B894] space-y-2">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-bold text-gray-700">Coût total réel :</span>
                <span className="text-lg font-black text-gray-900 whitespace-nowrap">
                  {formatMontantExactFr(calc.coutTotalReel)} F
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-emerald-200">
                <span className="text-sm font-black text-emerald-900">
                  Prix de vente conseillé :
                </span>
                <span className="text-xl sm:text-2xl font-black text-[#00B894] whitespace-nowrap">
                  {formatMontantExactFr(calc.prixVenteConseille)} F
                </span>
              </div>
              <p className="text-xs font-black text-emerald-800 text-center bg-white/80 rounded-xl py-1.5 px-2 border border-emerald-200">
                Ta marge réelle sur ce produit : {formatMontantExactFr(calc.margeReelle)} F
              </p>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="p-3 sm:p-4 border-t border-gray-200 bg-gray-50 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-[46px] py-2.5 px-4 rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-sm transition cursor-pointer"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="flex-1 min-h-[46px] py-2.5 px-4 rounded-2xl bg-[#00B894] hover:bg-emerald-600 text-white font-black text-sm inline-flex items-center justify-center gap-1.5 shadow-md transition cursor-pointer"
          >
            <Check className="w-5 h-5 stroke-[3]" />
            <span>Enregistrer</span>
          </button>
        </div>
      </div>
    </div>
  );
};
