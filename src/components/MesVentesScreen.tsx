import React, { useState, useEffect } from 'react';
import { Receipt, ArrowLeft, ShoppingBag, Download } from 'lucide-react';
import type { Vente, CurrentUser } from '../lib/types';
import {
  getAccord,
  getEmployeRoleLabel,
  round2,
  formatQtyFr,
  formatMontantExactFr,
} from '../lib/accord';
import { BoutonRetour } from './BoutonRetour';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { canDownloadSaleReceipt, buildSaleReceiptData, type SaleReceiptData } from '../lib/receiptPdf';
import { ReceiptActionModal } from './ReceiptActionModal';

interface MesVentesScreenProps {
  currentUser: CurrentUser;
  ventes: Vente[];
  boutiqueId?: string;
  nomBoutique?: string;
  boutiqueAdresse?: string;
  boutiqueTelephone?: string;
  onBack: () => void;
}

function isDateToday(dateStr: string): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  const now = new Date();
  return (
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear()
  );
}

export const MesVentesScreen: React.FC<MesVentesScreenProps> = ({
  currentUser,
  ventes,
  boutiqueId,
  nomBoutique,
  boutiqueAdresse,
  boutiqueTelephone,
  onBack,
}) => {
  const accord = getAccord(currentUser.genre);
  const [remoteSales, setRemoteSales] = useState<Vente[] | null>(null);
  const [receiptModalData, setReceiptModalData] = useState<SaleReceiptData | null>(null);
  const activeBoutiqueId = boutiqueId || getActiveBoutiqueId();

  // Charger directement les ventes récentes (48h) depuis Supabase pour cet employé dans la boutique active
  // (L'écran n'affiche que les ventes du jour ; l'historique long reste accessible dans Historique.)
  const fetchMySales = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const sinceIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
        let query = supabase
          .from('ventes')
          .select('*')
          .or(`vendu_par_id.eq.${currentUser.id},employee_id.eq.${currentUser.id}`)
          .gte('date', sinceIso);

        if (activeBoutiqueId) {
          query = query.eq('boutique_id', activeBoutiqueId);
        }

        const { data, error } = await query.order('date', { ascending: false }).limit(200);

        if (!error && data) {
          setRemoteSales(data.map((v) => ({
            id: v.id,
            boutique_id: v.boutique_id,
            ticket_id: v.ticket_id || v.id,
            patron_id: v.patron_id,
            produit_id: v.produit_id || '',
            produit_nom: v.produit_nom || '',
            qte: Number(v.qte) > 0 ? round2(Number(v.qte)) : 0,
            montant_total: round2(Number(v.montant_total) || 0),
            client_nom: v.client_nom || '',
            est_credit: Boolean(v.est_credit),
            reste_a_payer: Number(v.reste_a_payer) || 0,
            vendu_par_id: v.vendu_par_id || currentUser.id,
            employee_id: v.employee_id || null,
            vendu_par_nom: v.vendu_par_nom || currentUser.nom,
            vendu_par_genre: v.vendu_par_genre || currentUser.genre,
            date: v.date || v.created_at || new Date().toISOString(),
            status: v.status || 'active',
            is_deleted: Boolean(v.is_deleted),
            synced: true,
          })));
        }
      } catch (err) {
        console.warn('[MesVentes] Erreur fetch Supabase:', err);
      }
    }
  };

  useEffect(() => {
    setRemoteSales(null);
    fetchMySales();

    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleFetch = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        fetchMySales();
      }, 1000);
    };

    // Abonnement Supabase Realtime filtré STRICTEMENT à la boutique active
    const filter = activeBoutiqueId ? `boutique_id=eq.${activeBoutiqueId}` : undefined;
    const channel = supabase
      .channel(`mes_ventes_realtime_${currentUser.id}_${activeBoutiqueId}`)
      .on(
        'postgres_changes',
        filter
          ? { event: '*', schema: 'public', table: 'ventes', filter }
          : { event: '*', schema: 'public', table: 'ventes' },
        scheduleFetch
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [currentUser.id, activeBoutiqueId]);

  // Ventes du jour actives de l'employé pour la boutique active
  const activeSalesSource = remoteSales !== null ? remoteSales : ventes;
  const mySalesToday = activeSalesSource.filter(
    (v) =>
      (!activeBoutiqueId || (v.boutique_id ? v.boutique_id === activeBoutiqueId : v.patron_id === activeBoutiqueId)) &&
      (v.vendu_par_id === currentUser.id || (v as any).employee_id === currentUser.id) &&
      isDateToday(v.date) &&
      (v as any).status !== 'supprimée' &&
      !(v as any).is_deleted
  );

  const totalMonChiffre = round2(mySalesToday.reduce((sum, v) => sum + (Number(v.montant_total) || 0), 0));
  const totalArticlesVendus = round2(mySalesToday.reduce((sum, v) => sum + (Number(v.qte) || 0), 0));
  const roleLabel = getEmployeRoleLabel(currentUser.role, currentUser.genre);

  return (
    <div className="space-y-6 pb-28 select-none relative pt-2">
      {/* CORRECTION 3: Bouton Retour tactile mobile responsive */}
      <BoutonRetour onBack={onBack} />

      {/* Header */}
      <div className="flex items-center justify-between pl-14 sm:pl-0">
        <button
          type="button"
          onClick={onBack}
          className="hidden sm:inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Retour</span>
        </button>

        <h2 className="text-xl sm:text-2xl font-black text-gray-900">
          MES VENTES DU JOUR
        </h2>
      </div>

      {/* Résumé accordé selon le genre */}
      <div className="bg-[#0984E3] rounded-3xl p-6 text-white shadow-xl">
        <div className="flex items-center justify-between">
          <div>
            <span className="text-xs font-black uppercase text-blue-100 tracking-wider">
              {roleLabel} : {currentUser.nom}
            </span>
            <h3 className="text-3xl font-black mt-1">
              {formatMontantExactFr(totalMonChiffre)} F CFA
            </h3>
            <p className="text-sm font-bold text-blue-100 mt-0.5">
              {formatQtyFr(totalArticlesVendus)} article(s) {accord.venduAccord}(s) par toi aujourd'hui
            </p>
          </div>
          <div className="w-14 h-14 rounded-2xl bg-white/20 flex items-center justify-center">
            <Receipt className="w-8 h-8" />
          </div>
        </div>
      </div>

      {/* Liste de ses ventes uniquement */}
      <div className="space-y-3">
        <h3 className="text-lg font-black text-gray-900">
          Historique de tes enregistrements :
        </h3>

        {mySalesToday.length === 0 ? (
          <div className="bg-white rounded-3xl p-8 border-2 border-gray-200 text-center font-bold text-gray-400">
            <ShoppingBag className="w-12 h-12 mx-auto text-gray-300 mb-2" />
            <p>Tu n'as pas encore enregistré de vente aujourd'hui.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {mySalesToday.map((v) => (
              <div
                key={v.id}
                className="p-4 rounded-2xl bg-white border-2 border-gray-200 shadow-sm flex items-center justify-between"
              >
                <div>
                  <h4 className="font-black text-lg text-gray-900">
                    {formatQtyFr(v.qte)}x {v.produit_nom}
                  </h4>
                  <p className="text-xs font-bold text-gray-500">
                    Client : {v.client_nom || 'Client comptant'} •{' '}
                    {new Date(v.date).toLocaleTimeString('fr-FR', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right">
                    <span className="block font-black text-xl text-gray-900">
                      {formatMontantExactFr(v.montant_total)} F
                    </span>
                    <span
                      className={`inline-block text-[11px] font-black px-2.5 py-0.5 rounded-full ${
                        v.est_credit ? 'bg-orange-100 text-orange-700' : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      {v.est_credit ? 'À CRÉDIT' : 'COMPTANT'}
                    </span>
                  </div>

                  {/* Ticket / Facture / Imprimer / PDF de SES PROPRES ventes uniquement (aucun bouton suppression) */}
                  {canDownloadSaleReceipt(currentUser, v, activeBoutiqueId) && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!canDownloadSaleReceipt(currentUser, v, activeBoutiqueId)) return;
                        try {
                          const localFallbackSale = (await db.ventes.get(v.id)) || null;
                          const receipt = buildSaleReceiptData(v, {
                            nomBoutique: nomBoutique || 'MA BOUTIQUE',
                            boutiqueAdresse,
                            boutiqueTelephone,
                            allSales: mySalesToday,
                            localFallbackSale,
                            sellerRoleLabel: roleLabel,
                          });
                          setReceiptModalData(receipt);
                        } catch (err) {
                          console.error('[MesVentes] Erreur préparation reçu:', err);
                        }
                      }}
                      className="p-2.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#0984E3] border border-blue-200 active:scale-95 transition cursor-pointer"
                      title="Ticket / Facture / Imprimer"
                      aria-label="Ticket / Facture / Imprimer"
                    >
                      <Download className="w-5 h-5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ReceiptActionModal
        open={receiptModalData !== null}
        data={receiptModalData}
        onClose={() => setReceiptModalData(null)}
      />
    </div>
  );
};
