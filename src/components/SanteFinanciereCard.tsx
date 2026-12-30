import React, { useMemo, useState } from 'react';
import { Download, Share2, X, AlertCircle, Package, TrendingUp, Wallet, ShoppingBag } from 'lucide-react';
import type { Depense, Produit, Vente } from '../lib/types';
import { formatMontantExactFr } from '../lib/accord';
import {
  computeSanteFinanciere,
  downloadSanteFinancierePdf,
  buildSanteFinanciereShareText,
  SANTE_PERIODES,
  type SantePeriode,
} from '../lib/santeFinanciere';

interface SanteFinanciereCardProps {
  nomBoutique: string;
  boutiqueId?: string;
  products: Produit[];
  ventes: Vente[];
  depenses: Depense[];
  defaultPeriode?: SantePeriode;
  onClose?: () => void;
}

export const SanteFinanciereCard: React.FC<SanteFinanciereCardProps> = ({
  nomBoutique,
  boutiqueId,
  products,
  ventes,
  depenses,
  defaultPeriode = 'mois',
  onClose,
}) => {
  const [periode, setPeriode] = useState<SantePeriode>(defaultPeriode);
  const [feedback, setFeedback] = useState<string | null>(null);

  const report = useMemo(
    () =>
      computeSanteFinanciere({
        products,
        ventes,
        depenses,
        periode,
        boutiqueId,
      }),
    [products, ventes, depenses, periode, boutiqueId]
  );

  const whatsappHref = useMemo(() => {
    const text = buildSanteFinanciereShareText(report, nomBoutique);
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }, [report, nomBoutique]);

  const handleDownloadPdf = () => {
    try {
      const fileName = downloadSanteFinancierePdf(report, nomBoutique);
      setFeedback(`PDF téléchargé : ${fileName}`);
      setTimeout(() => setFeedback(null), 4000);
    } catch {
      setFeedback('Impossible de créer le PDF pour le moment.');
    }
  };

  return (
    <div className="bg-white rounded-3xl border border-gray-200 shadow-sm p-4 sm:p-6 space-y-5">
      {/* En-tête */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-lg sm:text-xl font-black text-gray-900">
            Santé financière
          </h3>
          <p className="text-xs sm:text-sm font-bold text-gray-500">
            {nomBoutique || 'Ma Boutique'} • {report.periodeLabel}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="w-9 h-9 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Sélecteur de période */}
      <div className="flex flex-wrap gap-2">
        {SANTE_PERIODES.map((p) => {
          const active = periode === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriode(p.id)}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer ${
                active
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {/* 4 grandes cases simples avec formules visibles en dessous */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200">
          <div className="flex items-center gap-2 text-emerald-800 font-black text-xs sm:text-sm uppercase">
            <ShoppingBag className="w-4 h-4 shrink-0" />
            <span>J'ai vendu</span>
          </div>
          <p className="text-2xl sm:text-3xl font-black text-emerald-950 mt-2">
            {formatMontantExactFr(report.jAiVendu)} <span className="text-sm font-bold">F CFA</span>
          </p>
          <p className="text-[11px] font-bold text-emerald-800/80 mt-1.5">
            Total des ventes sur la période ({report.nbVentes} vente{report.nbVentes > 1 ? 's' : ''})
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200">
          <div className="flex items-center gap-2 text-blue-800 font-black text-xs sm:text-sm uppercase">
            <TrendingUp className="w-4 h-4 shrink-0" />
            <span>Ma marge</span>
          </div>
          <p className="text-2xl sm:text-3xl font-black text-blue-950 mt-2">
            {formatMontantExactFr(report.maMarge)} <span className="text-sm font-bold">F CFA</span>
          </p>
          <p className="text-[11px] font-bold text-blue-800/80 mt-1.5">
            (prix de vente − coût de revient) × quantité
          </p>
        </div>

        <div
          className={`p-4 rounded-2xl border ${
            report.beneficeNet >= 0
              ? 'bg-indigo-50 border-indigo-200'
              : 'bg-rose-50 border-rose-200'
          }`}
        >
          <div
            className={`font-black text-xs sm:text-sm uppercase ${
              report.beneficeNet >= 0 ? 'text-indigo-800' : 'text-rose-800'
            }`}
          >
            Mon bénéfice net
          </div>
          <p
            className={`text-2xl sm:text-3xl font-black mt-2 ${
              report.beneficeNet >= 0 ? 'text-indigo-950' : 'text-rose-900'
            }`}
          >
            {formatMontantExactFr(report.beneficeNet)} <span className="text-sm font-bold">F CFA</span>
          </p>
          <p
            className={`text-[11px] font-bold mt-1.5 ${
              report.beneficeNet >= 0 ? 'text-indigo-800/80' : 'text-rose-800/80'
            }`}
          >
            marge − dépenses − achats de marchandises
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-teal-50 border border-teal-200">
          <div className="flex items-center gap-2 text-teal-800 font-black text-xs sm:text-sm uppercase">
            <Wallet className="w-4 h-4 shrink-0" />
            <span>Argent en caisse</span>
          </div>
          <p className="text-2xl sm:text-3xl font-black text-teal-950 mt-2">
            {formatMontantExactFr(report.argentEnCaisse)} <span className="text-sm font-bold">F CFA</span>
          </p>
          <p className="text-[11px] font-bold text-teal-800/80 mt-1.5">
            encaissements − dépenses − achats de marchandises
          </p>
        </div>
      </div>

      {/* Détails plus petits en dessous */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-gray-50 border border-gray-200">
          <p className="font-bold text-gray-500">Dépenses ({report.nbDepenses})</p>
          <p className="text-base font-black text-gray-900 mt-0.5">
            {formatMontantExactFr(report.depenses)} F CFA
          </p>
        </div>

        <div className="p-3 rounded-xl bg-gray-50 border border-gray-200">
          <p className="font-bold text-gray-500">Achats marchandises ({report.nbAchatsMarchandise})</p>
          <p className="text-base font-black text-gray-900 mt-0.5">
            {formatMontantExactFr(report.achatsMarchandise)} F CFA
          </p>
          <p className="text-[10px] font-bold text-gray-400 mt-0.5">
            Sortie de caisse (pas lié au stock)
          </p>
        </div>

        <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
          <div className="flex items-center gap-1 font-bold text-amber-800">
            <Package className="w-3.5 h-3.5 shrink-0" />
            <span>Stock actuel (aujourd'hui)</span>
          </div>
          <p className="text-base font-black text-amber-950 mt-0.5">
            {formatMontantExactFr(report.stockActuelValeur)} F CFA
          </p>
          <p className="text-[10px] font-bold text-amber-800/80 mt-0.5">
            {report.stockActuelNbArticles} article(s) • indépendant de la période
          </p>
        </div>
      </div>

      {/* Alerte discrète si des articles vendus n'ont pas de coût de revient */}
      {report.articlesSansCout.length > 0 && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-black">
              Coût de revient manquant sur {report.articlesSansCout.length} article{report.articlesSansCout.length > 1 ? 's' : ''} (compté à 0 F) :
            </p>
            <p className="font-bold text-amber-800/90 mt-0.5">
              {report.articlesSansCout.slice(0, 8).join(', ')}
              {report.articlesSansCout.length > 8 ? '…' : ''}
            </p>
          </div>
        </div>
      )}

      {/* Actions comptable */}
      <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
        <button
          type="button"
          onClick={handleDownloadPdf}
          className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white font-black text-sm flex items-center justify-center gap-2 transition cursor-pointer"
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>Télécharger pour mon comptable</span>
        </button>

        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-[44px] px-4 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 active:scale-[0.98] text-gray-800 font-black text-sm flex items-center justify-center gap-2 transition"
        >
          <Share2 className="w-4 h-4 shrink-0" />
          <span>Partager WhatsApp</span>
        </a>
      </div>

      {feedback && (
        <p className="text-xs font-bold text-emerald-700 text-center">{feedback}</p>
      )}
    </div>
  );
};
