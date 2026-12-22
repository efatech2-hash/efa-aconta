import React, { useMemo, useState } from 'react';
import { Calculator, X, Check } from 'lucide-react';
import { formatMontantExactFr } from '../lib/accord';
import { computePrixCalculatrice, type MargeMode } from '../lib/prixCalculatrice';

interface PrixCalculatriceModalProps {
  initialPrixAchat?: string;
  onApply: (result: { coutTotalReel: number; prixVenteConseille: number }) => void;
  onClose: () => void;
}

/**
 * Calculatrice de prix optionnelle (superposée au modal Produit sans le fermer).
 * Toutes les cases sont facultatives. Seuls le Coût total réel et le Prix de vente
 * conseillé sont renvoyés au modal Produit si l'utilisateur clique "Enregistrer".
 */
export const PrixCalculatriceModal: React.FC<PrixCalculatriceModalProps> = ({
  initialPrixAchat = '',
  onApply,
  onClose,
}) => {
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

  const sanitizeDecimal = (val: string) => val.replace(/[^0-9.,]/g, '');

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
          <p className="text-xs font-bold text-gray-500">
            Remplis seulement les frais que tu as (ex : prix d&apos;achat 8000 + marge 2000).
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
