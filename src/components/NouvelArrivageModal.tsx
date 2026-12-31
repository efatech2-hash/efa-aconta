import React, { useState, useMemo, useRef } from 'react';
import { X, Search, Check, PackagePlus, Loader2 } from 'lucide-react';
import type { Patron, Produit } from '../lib/types';
import { db } from '../lib/db';
import { queueSyncItem } from '../lib/sync';
import { upsertProduitSafely } from '../lib/supabaseHelper';
import { getMainStoreId } from '../lib/mesBoutiques';
import { formatQtyFr, round2 } from '../lib/accord';
import { logAction } from '../lib/historique';
import { logAuditEvent } from '../lib/auditLogs';
import {
  computeNouvelArrivageChanges,
  type ArrivageDraftLine,
} from '../lib/arrivage';

interface NouvelArrivageModalProps {
  patron: Patron;
  products: Produit[];
  actorName?: string;
  onClose: () => void;
  onSaved: (updatedCount: number) => void;
}

/**
 * Modal compact "Nouvel Arrivage" (Patron & Gérant uniquement via StockScreen).
 * RÈGLES :
 * - Liste compacte sans grandes photos : Produit | En stock | + Qté ramenée | Nouveau stock | Prix d'achat | Prix de vente
 * - Quantités décimales autorisées (0,25 / 0,5 / 1,5...)
 * - Un seul bouton "Enregistrer tout"
 * - Ignore les produits avec 0 ajouté et prix inchangés
 * - Ne touche PAS à la caisse ni à Mon Argent ni à Achat de Marchandise
 */
export const NouvelArrivageModal: React.FC<NouvelArrivageModalProps> = ({
  patron,
  products,
  actorName,
  onClose,
  onSaved,
}) => {
  const mainStoreId = getMainStoreId(patron);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<Record<string, ArrivageDraftLine>>(() => {
    const initial: Record<string, ArrivageDraftLine> = {};
    for (const p of products) {
      initial[p.id] = {
        qtyAdded: '',
        prixAchat: String(Number(p.prix_achat) || 0),
        prixVente: String(Number(p.prix_vente) || 0),
      };
    }
    return initial;
  });

  const activeProducts = useMemo(
    () =>
      products
        .filter((p) => p.status !== 'deleted' && !p.is_deleted)
        .sort((a, b) => a.nom.localeCompare(b.nom, 'fr')),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeProducts;
    return activeProducts.filter(
      (p) =>
        p.nom.toLowerCase().includes(q) ||
        String(p.categorie || '').toLowerCase().includes(q)
    );
  }, [activeProducts, searchQuery]);

  const computedChanges = useMemo(
    () => computeNouvelArrivageChanges(activeProducts, drafts),
    [activeProducts, drafts]
  );

  const changedIds = useMemo(
    () => new Map(computedChanges.map((c) => [c.product.id, c])),
    [computedChanges]
  );

  const updateDraft = (productId: string, field: keyof ArrivageDraftLine, value: string) => {
    const sanitized = value.replace(/[^0-9.,]/g, '');
    setDrafts((prev) => ({
      ...prev,
      [productId]: {
        qtyAdded: prev[productId]?.qtyAdded ?? '',
        prixAchat: prev[productId]?.prixAchat ?? '0',
        prixVente: prev[productId]?.prixVente ?? '0',
        [field]: sanitized,
      },
    }));
  };

  const handleSaveAll = async () => {
    if (savingRef.current || isSaving) return;
    if (computedChanges.length === 0) {
      setErrorMsg('Aucune quantité ajoutée ni aucun prix modifié.');
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    setErrorMsg(null);
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
    const summaryParts: string[] = [];

    try {
      for (const change of computedChanges) {
        const updatedProduct: Produit = {
          ...change.product,
          stock_qte: change.newStock,
          prix_achat: change.newPrixAchat,
          prix_vente: change.newPrixVente,
          synced: false,
        };

        const supabasePayload = {
          id: updatedProduct.id,
          boutique_id: updatedProduct.boutique_id || patron.id,
          patron_id: updatedProduct.patron_id || mainStoreId || patron.id,
          nom: updatedProduct.nom,
          categorie: updatedProduct.categorie || 'Général',
          prix_achat: updatedProduct.prix_achat,
          prix_vente: updatedProduct.prix_vente,
          stock_qte: updatedProduct.stock_qte,
          seuil_alerte: updatedProduct.seuil_alerte ?? 5,
          seuil_gros: updatedProduct.seuil_gros ?? null,
          prix_gros: updatedProduct.prix_gros ?? null,
          prix_075: updatedProduct.prix_075 ?? null,
          prix_05: updatedProduct.prix_05 ?? null,
          prix_025: updatedProduct.prix_025 ?? null,
          photo_url: updatedProduct.photo_url || '',
        };

        let synced = false;
        if (isOnline) {
          try {
            const res = await upsertProduitSafely(supabasePayload);
            if (!res?.error) synced = true;
          } catch (err) {
            console.warn('[NouvelArrivage] Erreur upsert produit:', updatedProduct.nom, err);
          }
        }

        updatedProduct.synced = synced;
        await db.produits.put(updatedProduct);
        if (!synced) {
          await queueSyncItem('produits', 'update', updatedProduct.id, supabasePayload);
        }

        if (change.stockChanged) {
          summaryParts.push(
            `${updatedProduct.nom}: +${formatQtyFr(change.qtyAdded)} (${formatQtyFr(change.oldStock)}→${formatQtyFr(change.newStock)})`
          );
        } else {
          summaryParts.push(`${updatedProduct.nom}: prix mis à jour`);
        }
      }

      await logAction({
        patron_id: mainStoreId || patron.id,
        boutique_id: patron.id,
        qui: actorName || patron.nom,
        action_type: 'modif_stock',
        description: `Nouvel Arrivage (${computedChanges.length} produit${computedChanges.length > 1 ? 's' : ''}) : ${summaryParts.slice(0, 6).join(', ')}${summaryParts.length > 6 ? '…' : ''}`,
      }).catch(() => {});

      logAuditEvent({
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        employe_id: null,
        employe_nom: actorName || patron.nom,
        employe_role: actorName && actorName !== patron.nom ? 'gerant' : 'patron',
        action: 'stock_nouvel_arrivage',
        details: `Nouvel Arrivage (${computedChanges.length} produit${computedChanges.length > 1 ? 's' : ''}) : ${summaryParts.slice(0, 6).join(', ')}${summaryParts.length > 6 ? '…' : ''}`,
      });

      onSaved(computedChanges.length);
    } catch (err) {
      console.error('[NouvelArrivage] Erreur enregistrement groupé:', err);
      setErrorMsg("Erreur lors de l'enregistrement. Veuillez réessayer.");
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white rounded-3xl w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl border-4 border-[#0984E3] overflow-hidden">
        {/* En-tête */}
        <div className="p-4 sm:p-5 bg-[#0984E3] text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
              <PackagePlus className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg sm:text-xl font-black">Nouvel Arrivage</h3>
              <p className="text-xs font-bold text-blue-100">
                Mets à jour plusieurs produits d&apos;un coup (ne touche pas à la caisse)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full bg-white/15 hover:bg-white/25 transition cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Barre de recherche */}
        <div className="p-3 sm:p-4 border-b border-gray-200 bg-gray-50 flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Rechercher un produit (ex : riz, huile)..."
              className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-gray-300 bg-white text-sm font-bold text-gray-900 focus:outline-none focus:border-[#0984E3]"
            />
          </div>
          <span className="text-xs font-black text-[#0984E3] bg-blue-50 border border-blue-200 px-3 py-2 rounded-xl whitespace-nowrap">
            {computedChanges.length} produit{computedChanges.length > 1 ? 's' : ''} modifié{computedChanges.length > 1 ? 's' : ''}
          </span>
        </div>

        {/* Tableau compact (sans photos) */}
        <div className="flex-1 overflow-auto">
          <table className="w-full text-left border-collapse min-w-[660px]">
            <thead className="sticky top-0 bg-gray-100 z-10 border-b border-gray-200 text-[11px] font-black uppercase text-gray-600">
              <tr>
                <th className="py-2.5 px-3">Produit</th>
                <th className="py-2.5 px-2 text-center">En stock actuel</th>
                <th className="py-2.5 px-2 text-center">+ Quantité ramenée</th>
                <th className="py-2.5 px-2 text-center">Nouveau stock</th>
                <th className="py-2.5 px-2 text-center">Prix d&apos;achat</th>
                <th className="py-2.5 px-2 text-center">Prix de vente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center font-bold text-gray-400 italic">
                    Aucun produit trouvé.
                  </td>
                </tr>
              ) : (
                filteredProducts.map((p) => {
                  const draft = drafts[p.id] || {
                    qtyAdded: '',
                    prixAchat: String(Number(p.prix_achat) || 0),
                    prixVente: String(Number(p.prix_vente) || 0),
                  };
                  const change = changedIds.get(p.id);
                  const oldStock = round2(Number(p.stock_qte) || 0);
                  const previewNewStock = change ? change.newStock : oldStock;

                  return (
                    <tr
                      key={p.id}
                      className={change ? 'bg-blue-50/70' : 'hover:bg-gray-50'}
                    >
                      <td className="py-2 px-3 font-black text-gray-900">
                        <div>{p.nom}</div>
                        {p.categorie && (
                          <div className="text-[10px] font-bold text-gray-400">{p.categorie}</div>
                        )}
                      </td>
                      <td className="py-2 px-2 text-center font-black text-gray-700">
                        {formatQtyFr(oldStock)}
                      </td>
                      <td className="py-2 px-2 text-center">
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="+0"
                          value={draft.qtyAdded}
                          onChange={(e) => updateDraft(p.id, 'qtyAdded', e.target.value)}
                          className="w-24 text-center py-1.5 px-2 rounded-xl border-2 border-blue-300 bg-white font-black text-[#0984E3] focus:outline-none focus:border-[#0984E3]"
                        />
                      </td>
                      <td className="py-2 px-2 text-center">
                        <span
                          className={`inline-block min-w-[54px] px-2 py-1 rounded-xl font-black text-sm ${
                            change?.stockChanged
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                              : 'text-gray-500'
                          }`}
                        >
                          {formatQtyFr(previewNewStock)}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-center">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={draft.prixAchat}
                          onChange={(e) => updateDraft(p.id, 'prixAchat', e.target.value)}
                          className={`w-28 text-center py-1.5 px-2 rounded-xl border font-bold bg-white focus:outline-none focus:border-[#0984E3] ${
                            change?.prixAchatChanged
                              ? 'border-amber-400 text-amber-900 bg-amber-50'
                              : 'border-gray-300 text-gray-800'
                          }`}
                        />
                      </td>
                      <td className="py-2 px-2 text-center">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={draft.prixVente}
                          onChange={(e) => updateDraft(p.id, 'prixVente', e.target.value)}
                          className={`w-28 text-center py-1.5 px-2 rounded-xl border font-bold bg-white focus:outline-none focus:border-[#0984E3] ${
                            change?.prixVenteChanged
                              ? 'border-amber-400 text-amber-900 bg-amber-50'
                              : 'border-gray-300 text-gray-800'
                          }`}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer : Erreur + Bouton unique Enregistrer tout */}
        <div className="p-3 sm:p-4 border-t border-gray-200 bg-gray-50 space-y-2">
          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-red-100 border border-red-300 text-red-900 text-xs font-black text-center">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <p className="text-xs font-bold text-gray-500">
              Les produits avec 0 ajouté et prix inchangés sont ignorés. Séparé de Achat de Marchandise.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isSaving}
                className="px-4 py-3 rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-sm transition cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleSaveAll}
                disabled={isSaving || computedChanges.length === 0}
                className="px-6 py-3 rounded-2xl bg-[#00B894] hover:bg-emerald-600 text-white font-black text-sm sm:text-base inline-flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 disabled:cursor-not-allowed transition cursor-pointer"
              >
                {isSaving ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Check className="w-5 h-5 stroke-[3]" />
                )}
                <span>
                  {isSaving
                    ? 'Enregistrement...'
                    : `Enregistrer tout (${computedChanges.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
