import { jsPDF } from 'jspdf';
import type { Credit, CurrentUser, Vente, VenteItem } from './types';
import { formatMontantExactFr, formatQtyFr, round2, isGerantRole, isCaissierRole } from './accord';
import { isApportPatronRecord } from './caisse';

export interface ReceiptLineItem {
  produit_nom: string;
  qte: number | null;
  prix_unitaire_negocie: number | null;
  sous_total: number | null;
  isFractionPrice?: boolean;
}

export interface SaleReceiptData {
  ticketId: string;
  nomBoutique: string;
  dateIso: string;
  sellerLabel: string;
  sellerName: string;
  clientNom: string;
  items: ReceiptLineItem[];
  total: number | null;
  estCredit: boolean;
  montantPaye: number | null;
  resteAPayer: number | null;
}

export interface BuildReceiptOptions {
  nomBoutique?: string;
  allSales?: Vente[];
  localFallbackSale?: Vente | null;
  sellerRoleLabel?: string;
  credits?: Credit[];
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? round2(n) : null;
}

function toNonNegativeNumber(value: unknown): number | null {
  const n = toFiniteNumber(value);
  if (n === null || n < 0) return null;
  return n;
}

function pdfSafeAmount(value: number): string {
  return formatMontantExactFr(value).replace(/[\u00a0\u202f]/g, ' ');
}

function pdfSafeQty(value: number): string {
  return formatQtyFr(value).replace(/[\u00a0\u202f]/g, ' ');
}

/**
 * Vérifie strictement si l'utilisateur courant peut télécharger le reçu d'une vente.
 * - Boutique isolée (activeBoutiqueId)
 * - Uniquement ventes actives (pas d'apport patron, pas de vente supprimée)
 * - Patron / Gérant / Caissier : toutes les ventes actives de leur boutique
 * - Vendeur : UNIQUEMENT ses propres ventes (vendu_par_id ou employee_id === currentUser.id)
 */
export function canDownloadSaleReceipt(
  currentUser: Pick<CurrentUser, 'id' | 'role'> | null | undefined,
  sale: Partial<Vente> | null | undefined,
  activeBoutiqueId?: string
): boolean {
  if (!currentUser || !sale) return false;
  if (isApportPatronRecord(sale)) return false;
  if (sale.status === 'supprimée' || sale.is_deleted === true) return false;

  if (activeBoutiqueId) {
    const saleStoreId = sale.boutique_id || sale.patron_id;
    if (saleStoreId && saleStoreId !== activeBoutiqueId) {
      return false;
    }
  }

  const role = currentUser.role;
  if (role === 'patron' || isGerantRole(role) || isCaissierRole(role)) {
    return true;
  }

  if (role === 'vendeur') {
    const ownerId = sale.vendu_par_id || sale.employee_id || null;
    if (!ownerId) return false;
    return sale.vendu_par_id === currentUser.id || sale.employee_id === currentUser.id;
  }

  return false;
}

function mapSavedItemToReceiptLine(item: VenteItem & { isFractionPrice?: boolean }): ReceiptLineItem {
  const qte = toNonNegativeNumber(item.qte);
  const unit = toNonNegativeNumber(item.prix_unitaire_negocie);
  const sub = toNonNegativeNumber(item.sous_total);
  const computedSub = sub !== null ? sub : qte !== null && unit !== null ? round2(qte * unit) : null;
  const computedUnit =
    unit !== null ? unit : qte !== null && qte > 0 && computedSub !== null ? round2(computedSub / qte) : null;

  return {
    produit_nom: String(item.produit_nom || 'Article').trim() || 'Article',
    qte,
    prix_unitaire_negocie: computedUnit,
    sous_total: computedSub,
    isFractionPrice: Boolean(item.isFractionPrice),
  };
}

function mapSingleSaleRowToReceiptLine(row: Partial<Vente>): ReceiptLineItem {
  const qte = toNonNegativeNumber(row.qte);
  const total = toNonNegativeNumber(row.montant_total);
  const computedUnit = qte !== null && qte > 0 && total !== null ? round2(total / qte) : null;

  return {
    produit_nom: String(row.produit_nom || 'Article').trim() || 'Article',
    qte,
    prix_unitaire_negocie: computedUnit,
    sous_total: total,
  };
}

function formatReceiptDate(dateIso: string): string {
  const d = dateIso ? new Date(dateIso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  try {
    const datePart = d.toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'Africa/Lome',
    });
    const timePart = d.toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Lome',
    });
    return `${datePart} ${timePart}`;
  } catch {
    const datePart = d.toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const timePart = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return `${datePart} ${timePart}`;
  }
}

/**
 * Reconstruit les données exactes d'un ticket de vente à partir de la transaction enregistrée
 * (sans jamais utiliser le prix actuel du stock, afin de préserver les rabais / prix ajustés).
 */
export function buildSaleReceiptData(
  sale: Vente,
  options: BuildReceiptOptions = {}
): SaleReceiptData {
  const nomBoutique = String(options.nomBoutique || 'MA BOUTIQUE').trim() || 'MA BOUTIQUE';
  const ticketId = String(sale.ticket_id || sale.id || 'ticket').trim();
  const saleBoutiqueId = sale.boutique_id || sale.patron_id;

  // Regroupe les lignes du même ticket si présentes dans allSales (boutique isolée, ventes actives uniquement)
  const groupedRows =
    options.allSales && sale.ticket_id
      ? options.allSales.filter(
          (row) =>
            row.ticket_id === sale.ticket_id &&
            !isApportPatronRecord(row) &&
            row.status !== 'supprimée' &&
            !row.is_deleted &&
            (!saleBoutiqueId || (row.boutique_id || row.patron_id) === saleBoutiqueId)
        )
      : [];

  // Priorité 1 : items exacts sauvegardés sur la vente (conserve isFractionPrice & prix négociés exacts)
  const savedItems =
    Array.isArray(sale.items) && sale.items.length > 0
      ? sale.items
      : Array.isArray(options.localFallbackSale?.items) && options.localFallbackSale!.items!.length > 0
      ? options.localFallbackSale!.items!
      : null;

  let items: ReceiptLineItem[];
  let sourceRowsForTotals: Vente[];

  if (savedItems && savedItems.length > 0) {
    items = savedItems.map((it) => mapSavedItemToReceiptLine(it as VenteItem & { isFractionPrice?: boolean }));
    sourceRowsForTotals = groupedRows.length > 0 ? groupedRows : [sale];
  } else if (groupedRows.length > 1) {
    items = groupedRows.map((row) => mapSingleSaleRowToReceiptLine(row));
    sourceRowsForTotals = groupedRows;
  } else {
    items = [mapSingleSaleRowToReceiptLine(sale)];
    sourceRowsForTotals = [sale];
  }

  // Total exact (ne renvoie jamais NaN ni un faux 0 si absent sur toutes les lignes)
  const lineTotals = items
    .map((it) => it.sous_total)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const rowTotals = sourceRowsForTotals
    .map((r) => toNonNegativeNumber(r.montant_total))
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const total =
    lineTotals.length > 0
      ? round2(lineTotals.reduce((s, n) => s + n, 0))
      : rowTotals.length > 0
      ? round2(rowTotals.reduce((s, n) => s + n, 0))
      : null;

  const estCredit = Boolean(sale.est_credit || sourceRowsForTotals.some((r) => r.est_credit));

  let resteAPayer: number | null = null;
  let montantPaye: number | null = null;

  if (estCredit) {
    const rawRestes = sourceRowsForTotals
      .map((r) => toNonNegativeNumber(r.reste_a_payer))
      .filter((v): v is number => v !== null);

    if (rawRestes.length > 0) {
      resteAPayer = round2(rawRestes.reduce((s, n) => s + n, 0));
    } else if (options.credits && options.credits.length > 0) {
      const matchedCredit = options.credits.find(
        (c) =>
          (c.id === sale.id || (sale.ticket_id && c.id === sale.ticket_id)) &&
          (!saleBoutiqueId || (c.boutique_id || c.patron_id) === saleBoutiqueId)
      );
      if (matchedCredit) {
        resteAPayer = toNonNegativeNumber(matchedCredit.reste_a_payer);
      }
    }

    if (total !== null && resteAPayer !== null) {
      resteAPayer = Math.min(total, Math.max(0, resteAPayer));
      montantPaye = round2(Math.max(0, total - resteAPayer));
    }
  } else if (total !== null) {
    resteAPayer = 0;
    montantPaye = total;
  }

  const clientNom = String(sale.client_nom || '').trim();
  const sellerName = String(sale.vendu_par_nom || '').trim();
  const sellerLabel = String(options.sellerRoleLabel || 'Vendeur').trim();

  return {
    ticketId,
    nomBoutique,
    dateIso: sale.date || '',
    sellerLabel,
    sellerName,
    clientNom,
    items,
    total,
    estCredit,
    montantPaye,
    resteAPayer,
  };
}

/**
 * Génère EXACTEMENT le même ticket de caisse PDF 80mm utilisé lors de la vente dans VendreScreen.
 */
export function generateSaleTicketPDF(data: SaleReceiptData): { pdfDoc: jsPDF; pdfBlobUrl: string; fileName: string } {
  const estimatedHeight = Math.max(160, 82 + data.items.length * 6);
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [80, estimatedHeight],
  });

  const dateStr = formatReceiptDate(data.dateIso);

  // En-tête identique au ticket de caisse d'origine
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(data.nomBoutique || 'MA BOUTIQUE', 40, 10, { align: 'center' });

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.text('TICKET DE CAISSE OFFICIEL', 40, 15, { align: 'center' });
  doc.text(`Ticket N° : ${data.ticketId}`, 40, 19, { align: 'center' });
  let headerY = 23;
  if (dateStr) {
    doc.text(`Date : ${dateStr}`, 40, headerY, { align: 'center' });
    headerY += 4;
  }
  if (data.sellerName) {
    doc.text(`${data.sellerLabel} : ${data.sellerName}`, 40, headerY, { align: 'center' });
    headerY += 4;
  }
  if (data.clientNom) {
    doc.setFont('helvetica', 'bold');
    doc.text(`Client : ${data.clientNom}`, 40, headerY, { align: 'center' });
    headerY += 3;
  }

  doc.setLineWidth(0.3);
  doc.line(5, headerY, 75, headerY);

  // Lignes d'articles
  let y = headerY + 5;
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'bold');
  doc.text('ARTICLE', 5, y);
  doc.text('QTÉ x PRIX', 43, y);
  doc.text('TOTAL', 75, y, { align: 'right' });

  y += 4;
  doc.setFont('helvetica', 'normal');

  data.items.forEach((item) => {
    doc.text((item.produit_nom || 'Article').substring(0, 18), 5, y);
    let qtyPriceLabel = '';
    if (item.qte !== null && item.qte > 0) {
      if (item.isFractionPrice) {
        qtyPriceLabel = `${pdfSafeQty(item.qte)} (prix fixe)`;
      } else if (item.prix_unitaire_negocie !== null) {
        qtyPriceLabel = `${pdfSafeQty(item.qte)} x ${pdfSafeAmount(item.prix_unitaire_negocie)}F`;
      } else {
        qtyPriceLabel = pdfSafeQty(item.qte);
      }
    }
    if (qtyPriceLabel) {
      doc.text(qtyPriceLabel, 43, y);
    }
    if (item.sous_total !== null) {
      doc.text(`${pdfSafeAmount(item.sous_total)}F`, 75, y, { align: 'right' });
    }
    y += 5;
  });

  doc.line(5, y, 75, y);
  y += 5;

  // Total
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('TOTAL :', 5, y);
  if (data.total !== null) {
    doc.text(`${pdfSafeAmount(data.total)} F CFA`, 75, y, { align: 'right' });
  }

  y += 6;
  doc.setFontSize(8);
  if (data.estCredit) {
    doc.text('MODE : VENTE À CRÉDIT', 5, y);
    y += 4;
    if (data.montantPaye !== null) {
      doc.text(`Montant payé : ${pdfSafeAmount(data.montantPaye)} F`, 5, y);
      y += 4;
    }
    if (data.resteAPayer !== null) {
      doc.text(`Reste à payer : ${pdfSafeAmount(data.resteAPayer)} F`, 5, y);
    }
  } else {
    doc.text('MODE : COMPTANT (PAYÉ)', 5, y);
  }

  y += 8;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.text('Merci pour votre confiance !', 40, y, { align: 'center' });
  y += 4;
  doc.setFontSize(6.5);
  doc.text('Géré avec EFA ACONTA', 40, y, { align: 'center' });

  const fileName = `Ticket-${data.ticketId}.pdf`;
  const pdfBlobUrl = doc.output('bloburl') as unknown as string;
  return { pdfDoc: doc, pdfBlobUrl, fileName };
}

/**
 * Télécharge directement le reçu PDF d'une vente existante (aucune connexion requise).
 */
export function downloadSaleReceiptPDF(
  sale: Vente,
  options: BuildReceiptOptions = {}
): { fileName: string; data: SaleReceiptData } {
  const data = buildSaleReceiptData(sale, options);
  const { pdfDoc, fileName } = generateSaleTicketPDF(data);
  pdfDoc.save(fileName);
  return { fileName, data };
}
