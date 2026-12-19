import type { Produit } from './types';
import { parseDecimalInput, round2 } from './accord';

export interface ArrivageDraftLine {
  qtyAdded: string; // Ex: "10", "0,5", "1.25"
  prixAchat: string;
  prixVente: string;
}

export interface ArrivageComputedChange {
  product: Produit;
  oldStock: number;
  qtyAdded: number;
  newStock: number;
  oldPrixAchat: number;
  newPrixAchat: number;
  oldPrixVente: number;
  newPrixVente: number;
  stockChanged: boolean;
  prixAchatChanged: boolean;
  prixVenteChanged: boolean;
}

/**
 * Calcule les modifications de "Nouvel Arrivage" à partir des saisies utilisateur.
 * RÈGLES :
 * - Quantités décimales autorisées (0,25 / 0,5 / 1,5...)
 * - Un produit avec 0 ajouté et prix inchangés est IGNORÉ
 * - Ne touche jamais à la caisse ni aux dépenses (uniquement quantités & prix)
 */
export function computeNouvelArrivageChanges(
  products: Produit[],
  drafts: Record<string, ArrivageDraftLine>
): ArrivageComputedChange[] {
  const changes: ArrivageComputedChange[] = [];

  for (const product of products) {
    const draft = drafts[product.id];
    if (!draft) continue;

    const oldStock = round2(Number(product.stock_qte) || 0);
    const oldPrixAchat = round2(Number(product.prix_achat) || 0);
    const oldPrixVente = round2(Number(product.prix_vente) || 0);

    const parsedAdded = draft.qtyAdded.trim() ? parseDecimalInput(draft.qtyAdded) : 0;
    const qtyAdded = !isNaN(parsedAdded) && parsedAdded > 0 ? round2(parsedAdded) : 0;

    const parsedAchat = draft.prixAchat.trim() ? parseDecimalInput(draft.prixAchat) : oldPrixAchat;
    const newPrixAchat = !isNaN(parsedAchat) && parsedAchat >= 0 ? round2(parsedAchat) : oldPrixAchat;

    const parsedVente = draft.prixVente.trim() ? parseDecimalInput(draft.prixVente) : oldPrixVente;
    const newPrixVente = !isNaN(parsedVente) && parsedVente >= 0 ? round2(parsedVente) : oldPrixVente;

    const stockChanged = qtyAdded > 0;
    const prixAchatChanged = newPrixAchat !== oldPrixAchat;
    const prixVenteChanged = newPrixVente !== oldPrixVente;

    if (!stockChanged && !prixAchatChanged && !prixVenteChanged) {
      continue;
    }

    changes.push({
      product,
      oldStock,
      qtyAdded,
      newStock: round2(oldStock + qtyAdded),
      oldPrixAchat,
      newPrixAchat,
      oldPrixVente,
      newPrixVente,
      stockChanged,
      prixAchatChanged,
      prixVenteChanged,
    });
  }

  return changes;
}
