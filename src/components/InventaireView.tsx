import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckSquare,
  Square,
  ClipboardCheck,
  Download,
  Package,
  AlertTriangle,
  Wallet,
  TrendingUp,
  TrendingDown,
  Info,
  Store,
} from 'lucide-react';
import type { CurrentUser, Depense, Patron, Produit, Vente } from '../lib/types';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { getMainStoreId } from '../lib/mesBoutiques';
import { supabase } from '../lib/supabase';
import {
  buildInventaireReport,
  downloadInventairePdf,
  type InventairePeriode,
} from '../lib/inventaire';
import { formatMontantExactFr, formatQtyFr, round2 } from '../lib/accord';
import { BoutonRetour } from './BoutonRetour';
import { SanteFinanciereCard } from './SanteFinanciereCard';

interface InventaireViewProps {
  patron: Patron;
  currentUser: CurrentUser | null;
  products: Produit[];
  ventes: Vente[];
  depenses: Depense[];
  onBackToHistorique: () => void;
}

const inventaireFetchCache = new Map<string, number>();
const INVENTAIRE_CACHE_TTL_MS = 45000;

export const InventaireView: React.FC<InventaireViewProps> = ({
  patron,
  currentUser,
  products,
  ventes,
  depenses,
  onBackToHistorique,
}) => {
  const activeBoutiqueId = getActiveBoutiqueId(patron);
  const mainStoreId = getMainStoreId(patron);
  const boutiqueNom = patron.nom_boutique || 'Ma Boutique';

  // Filtre période par défaut : Jour
  const [periode, setPeriode] = useState<InventairePeriode>('jour');

  // Cases à cocher visuelles "Compté" (état React local uniquement : ne modifie jamais le stock, réinitialisé à la sortie)
  const [checkedProducts, setCheckedProducts] = useState<Record<string, boolean>>({});
  const [pdfFeedback, setPdfFeedback] = useState<string | null>(null);

  // Données live Supabase strictement scopées à LA boutique connectée
  const [remoteProducts, setRemoteProducts] = useState<Produit[] | null>(null);
  const [remoteVentes, setRemoteVentes] = useState<Vente[] | null>(null);
  const [remoteDepenses, setRemoteDepenses] = useState<Depense[] | null>(null);
  const [isRefreshingRemote, setIsRefreshingRemote] = useState(false);
  const isFetchingRef = useRef(false);

  // Réinitialiser les cases cochées et caches si la boutique active change
  useEffect(() => {
    setCheckedProducts({});
    setRemoteProducts(null);
    setRemoteVentes(null);
    setRemoteDepenses(null);
  }, [activeBoutiqueId]);

  // Lecture Supabase strictement scopée par activeBoutiqueId (cache court 45s anti-rechargement egress)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.onLine) return;
    if (isFetchingRef.current) return;
    const lastFetched = inventaireFetchCache.get(activeBoutiqueId) || 0;
    const hasLocalProps = products.length > 0 || ventes.length > 0 || depenses.length > 0;
    if (hasLocalProps && Date.now() - lastFetched < INVENTAIRE_CACHE_TTL_MS) {
      return;
    }
    let mounted = true;
    isFetchingRef.current = true;
    setIsRefreshingRemote(true);

    const fetchScopedStoreData = async () => {
      try {
        const btqProdFilter =
          activeBoutiqueId === patron.id
            ? `boutique_id.eq.${activeBoutiqueId},and(boutique_id.is.null,patron_id.eq.${activeBoutiqueId})`
            : `boutique_id.eq.${activeBoutiqueId}`;

        const [prodsRes, ventesRes, transRes, depRes] = await Promise.allSettled([
          supabase.from('produits').select('*').or(btqProdFilter),
          supabase.from('ventes').select('*').eq('boutique_id', activeBoutiqueId),
          supabase.from('transactions').select('*').eq('boutique_id', activeBoutiqueId),
          supabase.from('depenses').select('*').eq('boutique_id', activeBoutiqueId),
        ]);
        inventaireFetchCache.set(activeBoutiqueId, Date.now());

        if (!mounted) return;

        if (prodsRes.status === 'fulfilled') {
          const { data, error } = prodsRes.value;
          if (!error && Array.isArray(data)) {
            const mappedProds: Produit[] = data
              .filter((p: any) => p.status !== 'deleted' && p.is_deleted !== true)
              .map((p: any) => ({
                id: p.id,
                boutique_id: p.boutique_id || activeBoutiqueId,
                patron_id: p.patron_id || mainStoreId || activeBoutiqueId,
                nom: p.nom || 'Article',
                photo_url: p.photo_url || '',
                prix_achat: round2(Number(p.prix_achat) || 0),
                prix_vente: round2(Number(p.prix_vente) || 0),
                stock_qte: round2(Number(p.stock_qte) || 0),
                seuil_alerte: round2(Number(p.seuil_alerte) ?? 5),
                categorie: p.categorie || 'Général',
                status: p.status || 'active',
                is_deleted: Boolean(p.is_deleted),
                synced: true,
                created_at: p.created_at || new Date().toISOString(),
              }));
            setRemoteProducts(mappedProds);
          }
        }

        const vMap = new Map<string, Vente>();
        let hasVentesQueryOk = false;

        if (ventesRes.status === 'fulfilled') {
          const { data, error } = ventesRes.value;
          if (!error && Array.isArray(data)) {
            hasVentesQueryOk = true;
            for (const v of data) {
              vMap.set(v.id, {
                id: v.id,
                ticket_id: v.ticket_id || v.id,
                patron_id: v.patron_id || mainStoreId || activeBoutiqueId,
                boutique_id: v.boutique_id || activeBoutiqueId,
                produit_id: v.produit_id || '',
                produit_nom: v.produit_nom || '',
                qte: Number(v.qte ?? v.quantite) > 0 ? round2(Number(v.qte ?? v.quantite)) : 0,
                montant_total: round2(Number(v.montant_total ?? v.montant) || 0),
                client_nom: v.client_nom || '',
                est_credit: Boolean(v.est_credit),
                reste_a_payer: Number(v.reste_a_payer) || 0,
                vendu_par_id: v.vendu_par_id || activeBoutiqueId,
                vendu_par_nom: v.vendu_par_nom || patron.nom,
                vendu_par_genre: v.vendu_par_genre || 'femme',
                date: v.date || v.created_at || new Date().toISOString(),
                status: v.status || 'active',
                is_deleted: Boolean(v.is_deleted),
                synced: true,
              });
            }
          }
        }

        if (transRes.status === 'fulfilled') {
          const { data, error } = transRes.value;
          if (!error && Array.isArray(data)) {
            hasVentesQueryOk = true;
            for (const t of data) {
              if (!vMap.has(t.id)) {
                vMap.set(t.id, {
                  id: t.id,
                  ticket_id: t.ticket_id || t.id,
                  patron_id: t.patron_id || mainStoreId || activeBoutiqueId,
                  boutique_id: t.boutique_id || activeBoutiqueId,
                  produit_id: t.produit_id || '',
                  produit_nom: t.produit_nom || '',
                  qte: Number(t.qte ?? t.quantite) > 0 ? round2(Number(t.qte ?? t.quantite)) : 0,
                  montant_total: round2(Number(t.montant_total ?? t.montant) || 0),
                  client_nom: t.client_nom || '',
                  est_credit: Boolean(t.est_credit),
                  reste_a_payer: Number(t.reste_a_payer) || 0,
                  vendu_par_id: t.vendu_par_id || activeBoutiqueId,
                  vendu_par_nom: t.vendu_par_nom || patron.nom,
                  vendu_par_genre: t.vendu_par_genre || 'femme',
                  date: t.date || t.created_at || new Date().toISOString(),
                  status: t.status || 'active',
                  is_deleted: Boolean(t.is_deleted),
                  synced: true,
                  ...(t.type ? { type: t.type } : {}),
                } as Vente);
              }
            }
          }
        }

        if (hasVentesQueryOk) {
          const localUnsyncedVentes = ventes.filter(
            (v) =>
              v.synced === false &&
              (v.boutique_id ? v.boutique_id === activeBoutiqueId : v.patron_id === activeBoutiqueId)
          );
          for (const lv of localUnsyncedVentes) {
            if (!vMap.has(lv.id)) vMap.set(lv.id, lv);
          }
          setRemoteVentes(Array.from(vMap.values()));
        }

        if (depRes.status === 'fulfilled') {
          const { data, error } = depRes.value;
          if (!error && Array.isArray(data)) {
            const mappedDeps: Depense[] = data.map((d: any) => ({
              id: d.id,
              patron_id: d.patron_id || mainStoreId || activeBoutiqueId,
              boutique_id: d.boutique_id || activeBoutiqueId,
              type: d.type || 'autre',
              montant: Number(d.montant) || 0,
              description: d.description || '',
              cree_par: d.cree_par || patron.nom,
              date: d.date || new Date().toISOString(),
              synced: true,
            }));
            const remoteDepIds = new Set(mappedDeps.map((d) => d.id));
            const localUnsyncedDeps = depenses.filter(
              (d) =>
                d.synced === false &&
                !remoteDepIds.has(d.id) &&
                (d.boutique_id ? d.boutique_id === activeBoutiqueId : d.patron_id === activeBoutiqueId)
            );
            setRemoteDepenses([...localUnsyncedDeps, ...mappedDeps]);
          }
        }
      } catch (err) {
        console.warn('[InventaireView] Erreur chargement boutique:', err);
      } finally {
        isFetchingRef.current = false;
        if (mounted) setIsRefreshingRemote(false);
      }
    };

    fetchScopedStoreData();
    return () => {
      mounted = false;
    };
  }, [activeBoutiqueId, mainStoreId, patron.id, patron.nom]);

  const effectiveProducts = remoteProducts !== null ? remoteProducts : products;
  const effectiveVentes = remoteVentes !== null ? remoteVentes : ventes;
  const effectiveDepenses = remoteDepenses !== null ? remoteDepenses : depenses;

  const report = useMemo(
    () =>
      buildInventaireReport({
        boutiqueId: activeBoutiqueId,
        boutiqueNom,
        currentUser,
        products: effectiveProducts,
        ventes: effectiveVentes,
        depenses: effectiveDepenses,
        periode,
      }),
    [
      activeBoutiqueId,
      boutiqueNom,
      currentUser,
      effectiveProducts,
      effectiveVentes,
      effectiveDepenses,
      periode,
    ]
  );

  const countedTotal = useMemo(
    () => report.items.filter((item) => checkedProducts[item.id]).length,
    [report.items, checkedProducts]
  );

  const toggleChecked = (id: string) => {
    setCheckedProducts((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const handleDownloadPdf = () => {
    try {
      const fileName = downloadInventairePdf(report);
      setPdfFeedback(`Bilan PDF téléchargé : ${fileName}`);
      setTimeout(() => setPdfFeedback(null), 4000);
    } catch (err: any) {
      console.error('[InventaireView] Erreur PDF:', err);
      setPdfFeedback(err?.message || 'Impossible de générer le PDF.');
    }
  };

  return (
    <div className="space-y-6 pb-28 select-none relative pt-2">
      <BoutonRetour onBack={onBackToHistorique} />

      {/* En-tête Inventaire de LA boutique connectée */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pl-14 sm:pl-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToHistorique}
            className="hidden sm:inline-flex min-h-[44px] px-4 py-2 rounded-2xl bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 font-black text-sm items-center gap-2 transition cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Retour à l'historique</span>
          </button>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight flex items-center gap-2">
                <ClipboardCheck className="w-6 h-6 text-[#6C5CE7]" />
                <span>INVENTAIRE &amp; CONTRÔLE</span>
              </h2>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-100 text-[#6C5CE7] border border-purple-200 text-xs font-black">
                <Store className="w-3.5 h-3.5" />
                <span>{boutiqueNom}</span>
              </span>
            </div>
            <p className="text-xs sm:text-sm font-bold text-gray-500 mt-0.5">
              Consultation en lecture seule du stock théorique et bilan de cette boutique
              {isRefreshingRemote ? ' • Actualisation...' : ''}
            </p>
          </div>
        </div>
      </div>

      {/* Filtres de période : Jour / Semaine / Mois */}
      <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {(
            [
              { key: 'jour', label: 'Jour' },
              { key: 'semaine', label: 'Semaine' },
              { key: 'mois', label: 'Mois' },
            ] as const
          ).map((btn) => {
            const active = periode === btn.key;
            return (
              <button
                key={btn.key}
                type="button"
                onClick={() => setPeriode(btn.key)}
                className={`min-h-[44px] px-5 py-2 rounded-2xl font-black text-sm transition cursor-pointer active:scale-95 ${
                  active
                    ? 'bg-[#6C5CE7] text-white shadow-md shadow-[#6C5CE7]/25'
                    : 'bg-gray-100 hover:bg-gray-200 text-gray-700'
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        <span className="text-xs sm:text-sm font-black text-gray-600 bg-gray-50 px-3.5 py-2 rounded-xl border border-gray-200">
          Période : {report.periodeLabel}
        </span>
      </div>

      {/* 3 KPIs récapitulatifs (sans fuite financière pour un employé non autorisé) */}
      <div
        className={`grid gap-3 ${
          report.canViewFinances ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2'
        }`}
      >
        <div className="p-4 sm:p-5 rounded-3xl bg-white border border-gray-200 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-black text-gray-400 uppercase">
              Nombre total de produits
            </span>
            <p className="text-2xl sm:text-3xl font-black text-gray-900 mt-1">
              {report.totalProduits}
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-purple-50 text-[#6C5CE7] flex items-center justify-center">
            <Package className="w-6 h-6" />
          </div>
        </div>

        {report.canViewFinances && (
          <div className="p-4 sm:p-5 rounded-3xl bg-emerald-50 border border-emerald-200 shadow-sm flex items-center justify-between">
            <div>
              <span className="text-xs font-black text-emerald-700 uppercase">
                Valeur totale du stock
              </span>
              <p className="text-2xl sm:text-3xl font-black text-emerald-900 mt-1">
                {formatMontantExactFr(report.valeurTotaleStock ?? 0)} F CFA
              </p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <Wallet className="w-6 h-6" />
            </div>
          </div>
        )}

        <div
          className={`p-4 sm:p-5 rounded-3xl border shadow-sm flex items-center justify-between ${
            report.nbProduitsRupture > 0
              ? 'bg-red-50 border-red-200'
              : 'bg-white border-gray-200'
          }`}
        >
          <div>
            <span
              className={`text-xs font-black uppercase ${
                report.nbProduitsRupture > 0 ? 'text-red-700' : 'text-gray-400'
              }`}
            >
              Produits en rupture (0)
            </span>
            <p
              className={`text-2xl sm:text-3xl font-black mt-1 ${
                report.nbProduitsRupture > 0 ? 'text-red-700' : 'text-gray-900'
              }`}
            >
              {report.nbProduitsRupture}
            </p>
          </div>
          <div
            className={`w-12 h-12 rounded-2xl flex items-center justify-center ${
              report.nbProduitsRupture > 0
                ? 'bg-red-100 text-red-600'
                : 'bg-gray-100 text-gray-500'
            }`}
          >
            <AlertTriangle className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Tableau Inventaire (un seul tableau groupé trié alphabétiquement, SANS photos, lecture seule) */}
      {report.isCompletelyEmpty ? (
        <div className="bg-white rounded-3xl border border-gray-200 shadow-sm p-10 text-center space-y-2">
          <Package className="w-12 h-12 text-gray-300 mx-auto" />
          <p className="text-base sm:text-lg font-black text-gray-700">
            Aucune donnée pour cette période
          </p>
          <p className="text-xs font-bold text-gray-400">
            Aucun produit ni mouvement enregistré pour {boutiqueNom} sur la période sélectionnée.
          </p>
        </div>
      ) : (
        <>
          <div className="bg-white rounded-3xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-gray-50/70">
              <div>
                <h3 className="text-base sm:text-lg font-black text-gray-900">
                  Stock théorique dans l'app ({report.items.length} article
                  {report.items.length > 1 ? 's' : ''})
                </h3>
                <p className="text-xs font-bold text-gray-500">
                  Trié par ordre alphabétique • Cochez « Compté » au fur et à mesure (non enregistré)
                </p>
              </div>
              {report.items.length > 0 && (
                <span className="text-xs font-black text-[#6C5CE7] bg-purple-50 border border-purple-200 px-3 py-1 rounded-full w-fit">
                  {countedTotal} / {report.items.length} compté{countedTotal > 1 ? 's' : ''}
                </span>
              )}
            </div>

            {report.items.length === 0 ? (
              <div className="p-8 text-center text-sm font-bold text-gray-500">
                Aucun produit actif dans le stock de {boutiqueNom}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200 text-gray-600 font-black uppercase text-[11px] tracking-wider">
                      <th className="py-3 px-3 sm:px-4 w-20 text-center">Compté</th>
                      <th className="py-3 px-3 sm:px-4">Produit</th>
                      <th className="py-3 px-3 sm:px-4 text-right">
                        Stock Théorique dans l'app
                      </th>
                      {report.canViewFinances && (
                        <>
                          <th className="py-3 px-3 sm:px-4 text-right">Prix de Vente</th>
                          <th className="py-3 px-3 sm:px-4 text-right">
                            Valeur du Stock Théorique
                          </th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 font-medium">
                    {report.items.map((item) => {
                      const isChecked = Boolean(checkedProducts[item.id]);
                      return (
                        <tr
                          key={item.id}
                          className={`transition ${
                            isChecked ? 'bg-emerald-50/40' : 'hover:bg-gray-50/80'
                          }`}
                        >
                          <td className="py-3 px-3 sm:px-4 text-center">
                            <button
                              type="button"
                              onClick={() => toggleChecked(item.id)}
                              aria-label={`Marquer ${item.nom} comme compté`}
                              aria-pressed={isChecked}
                              className="inline-flex items-center justify-center p-1.5 rounded-xl hover:bg-gray-100 active:scale-95 transition cursor-pointer"
                            >
                              {isChecked ? (
                                <CheckSquare className="w-5 h-5 text-[#00B894]" />
                              ) : (
                                <Square className="w-5 h-5 text-gray-400" />
                              )}
                            </button>
                          </td>

                          <td className="py-3 px-3 sm:px-4 font-black text-gray-900">
                            <span className={isChecked ? 'line-through text-gray-500' : ''}>
                              {item.nom}
                            </span>
                          </td>

                          <td className="py-3 px-3 sm:px-4 text-right whitespace-nowrap">
                            {item.statut === 'rupture' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-100 text-red-700 border border-red-300 text-xs font-black">
                                <span>0 — Rupture</span>
                              </span>
                            ) : item.statut === 'faible' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-orange-100 text-orange-800 border border-orange-300 text-xs font-black">
                                <span>{formatQtyFr(item.stockTheorique)} — Stock faible</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-gray-100 text-gray-900 text-xs font-black">
                                {formatQtyFr(item.stockTheorique)}
                              </span>
                            )}
                          </td>

                          {report.canViewFinances && (
                            <>
                              <td className="py-3 px-3 sm:px-4 text-right whitespace-nowrap font-bold text-gray-700">
                                {formatMontantExactFr(item.prixVente ?? 0)} F CFA
                              </td>
                              <td className="py-3 px-3 sm:px-4 text-right whitespace-nowrap font-black text-gray-900">
                                {formatMontantExactFr(item.valeurStockTheorique ?? 0)} F CFA
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Section Bilan comptable sur la période sélectionnée (Patron / autorisé uniquement) */}
          {report.canViewFinances && report.bilan && (
            <div className="bg-white rounded-3xl border border-gray-200 shadow-sm p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-3">
                <h3 className="text-base sm:text-lg font-black text-gray-900">
                  Bilan comptable — {report.periodeLabel}
                </h3>
                <span className="text-xs font-bold text-gray-500">
                  Boutique : {boutiqueNom}
                </span>
              </div>

              {!report.bilan.hasData ? (
                <div className="p-6 rounded-2xl bg-gray-50 border border-gray-200 text-center">
                  <p className="text-sm font-black text-gray-600">
                    Aucune donnée pour cette période
                  </p>
                </div>
              ) : (
                <div
                  className={`grid grid-cols-1 gap-3 ${
                    report.bilan.totalApportsPatron > 0 && report.bilan.totalAchatsMarchandise > 0
                      ? 'sm:grid-cols-2 lg:grid-cols-5'
                      : report.bilan.totalApportsPatron > 0 || report.bilan.totalAchatsMarchandise > 0
                        ? 'sm:grid-cols-2 lg:grid-cols-4'
                        : 'sm:grid-cols-3'
                  }`}
                >
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200">
                    <span className="text-xs font-black text-emerald-700 uppercase">
                      Total Ventes déclarées
                    </span>
                    <p className="text-xl sm:text-2xl font-black text-emerald-900 mt-1">
                      {formatMontantExactFr(report.bilan.totalVentesDeclarees)} F CFA
                    </p>
                    <p className="text-[11px] font-bold text-emerald-700 mt-0.5">
                      {report.bilan.nbVentes} vente{report.bilan.nbVentes > 1 ? 's' : ''} sur la période
                    </p>
                  </div>

                  {report.bilan.totalApportsPatron > 0 && (
                    <div className="p-4 rounded-2xl bg-teal-50 border border-teal-200">
                      <span className="text-xs font-black text-teal-700 uppercase">
                        Apports Patron (entrées)
                      </span>
                      <p className="text-xl sm:text-2xl font-black text-teal-900 mt-1">
                        +{formatMontantExactFr(report.bilan.totalApportsPatron)} F CFA
                      </p>
                      <p className="text-[11px] font-bold text-teal-700 mt-0.5">
                        {report.bilan.nbApportsPatron} apport{report.bilan.nbApportsPatron > 1 ? 's' : ''} (hors ventes)
                      </p>
                    </div>
                  )}

                  {report.bilan.totalAchatsMarchandise > 0 && (
                    <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200">
                      <span className="text-xs font-black text-[#0984E3] uppercase">
                        Achat de Marchandise
                      </span>
                      <p className="text-xl sm:text-2xl font-black text-[#0984E3] mt-1">
                        {formatMontantExactFr(report.bilan.totalAchatsMarchandise)} F CFA
                      </p>
                      <p className="text-[11px] font-bold text-blue-700 mt-0.5">
                        {report.bilan.nbAchatsMarchandise} achat{report.bilan.nbAchatsMarchandise > 1 ? 's' : ''} (hors dépenses simples)
                      </p>
                    </div>
                  )}

                  <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200">
                    <span className="text-xs font-black text-rose-700 uppercase">
                      Total Dépenses simples
                    </span>
                    <p className="text-xl sm:text-2xl font-black text-rose-900 mt-1">
                      {formatMontantExactFr(report.bilan.totalAchatsDepenses)} F CFA
                    </p>
                    <p className="text-[11px] font-bold text-rose-700 mt-0.5">
                      {report.bilan.nbDepenses} dépense{report.bilan.nbDepenses > 1 ? 's' : ''} sur la période
                    </p>
                  </div>

                  <div
                    className={`p-4 rounded-2xl border ${
                      report.bilan.beneficePerte >= 0
                        ? 'bg-indigo-50 border-indigo-200'
                        : 'bg-red-50 border-red-200'
                    }`}
                  >
                    <span
                      className={`text-xs font-black uppercase flex items-center gap-1 ${
                        report.bilan.beneficePerte >= 0 ? 'text-indigo-700' : 'text-red-700'
                      }`}
                    >
                      {report.bilan.beneficePerte >= 0 ? (
                        <TrendingUp className="w-3.5 h-3.5" />
                      ) : (
                        <TrendingDown className="w-3.5 h-3.5" />
                      )}
                      <span>Bénéfice / Perte</span>
                    </span>
                    <p
                      className={`text-xl sm:text-2xl font-black mt-1 ${
                        report.bilan.beneficePerte >= 0 ? 'text-indigo-900' : 'text-red-800'
                      }`}
                    >
                      {formatMontantExactFr(report.bilan.beneficePerte)} F CFA
                    </p>
                    <p className="text-[11px] font-bold text-gray-500 mt-0.5">
                      Ventes − Dépenses simples
                    </p>
                  </div>
                </div>
              )}

              {/* Note d'alerte discrète */}
              <div className="flex items-start gap-2 pt-1 text-xs font-bold text-gray-500">
                <Info className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" />
                <p>
                  Si votre stock physique est inférieur au stock théorique, vérifiez les ventes non déclarées.
                </p>
              </div>
            </div>
          )}
        </>
      )}

      {/* Santé financière partagée (même composant et même calcul que Mon Argent, rôles inchangés) */}
      {report.canViewFinances && (
        <SanteFinanciereCard
          nomBoutique={boutiqueNom}
          boutiqueId={activeBoutiqueId}
          products={effectiveProducts}
          ventes={effectiveVentes}
          depenses={effectiveDepenses}
          defaultPeriode={periode}
        />
      )}

      {/* Feedback PDF */}
      {pdfFeedback && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs sm:text-sm font-black text-center">
          {pdfFeedback}
        </div>
      )}

      {/* Bouton Export PDF en bas (Patron / autorisé uniquement) */}
      {report.canViewFinances && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="w-full sm:w-auto min-h-[52px] px-7 py-3.5 rounded-2xl bg-[#1E3A8A] hover:bg-blue-900 active:scale-95 text-white font-black text-sm sm:text-base flex items-center justify-center gap-2.5 shadow-lg transition cursor-pointer"
          >
            <Download className="w-5 h-5 stroke-[2.5]" />
            <span>Télécharger le Bilan PDF</span>
          </button>
        </div>
      )}
    </div>
  );
};
