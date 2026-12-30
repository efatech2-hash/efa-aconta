import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { Credit, CurrentUser, Vente, VenteItem } from './types';
import { formatMontantExactFr, formatQtyFr, round2, isGerantRole, isCaissierRole } from './accord';
import { isApportPatronRecord } from './caisse';
import { extractTicketIdFromScan } from './barcode';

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
  boutiqueAdresse?: string;
  boutiqueTelephone?: string;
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
  boutiqueAdresse?: string;
  boutiqueTelephone?: string;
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
    boutiqueAdresse: options.boutiqueAdresse ? String(options.boutiqueAdresse).trim() : undefined,
    boutiqueTelephone: options.boutiqueTelephone ? String(options.boutiqueTelephone).trim() : undefined,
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

/**
 * Génère un QR code PNG (DataURL) contenant uniquement le ticketId.
 * Aucune donnée sensible ni secret n'est encodé : seul l'identifiant du ticket.
 */
export async function generateReceiptQrDataUrl(ticketId: string): Promise<string | null> {
  const clean = String(ticketId || '').trim();
  if (!clean) return null;
  try {
    return await QRCode.toDataURL(clean, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 180,
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
    });
  } catch {
    return null;
  }
}

/**
 * Génère le ticket de caisse PDF thermique (58mm ou 80mm) avec QR code en bas.
 */
export async function generateSaleTicketPDFWithQR(
  data: SaleReceiptData,
  widthMm: 58 | 80 = 80
): Promise<{ pdfDoc: jsPDF; pdfBlobUrl: string; fileName: string; qrDataUrl: string | null }> {
  const qrDataUrl = await generateReceiptQrDataUrl(data.ticketId);
  const qrSize = widthMm === 58 ? 20 : 24;
  const centerX = widthMm / 2;
  const marginX = widthMm === 58 ? 3.5 : 5;
  const rightX = widthMm - marginX;
  const lineSpacing = widthMm === 58 ? 4.8 : 5.2;
  const estimatedHeight = Math.max(155, 92 + data.items.length * lineSpacing + (qrDataUrl ? qrSize + 10 : 0));

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, estimatedHeight],
  });

  const dateStr = formatReceiptDate(data.dateIso);

  // En-tête boutique
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(widthMm === 58 ? 11 : 14);
  doc.text((data.nomBoutique || 'MA BOUTIQUE').substring(0, 28), centerX, 10, { align: 'center' });

  let headerY = 14.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(widthMm === 58 ? 6.8 : 7.8);
  if (data.boutiqueAdresse) {
    doc.text(data.boutiqueAdresse.substring(0, widthMm === 58 ? 32 : 44), centerX, headerY, { align: 'center' });
    headerY += 3.5;
  }
  if (data.boutiqueTelephone) {
    doc.text(`Tél : ${data.boutiqueTelephone}`, centerX, headerY, { align: 'center' });
    headerY += 3.5;
  }

  doc.text('TICKET DE CAISSE OFFICIEL', centerX, headerY, { align: 'center' });
  headerY += 3.8;
  doc.text(`Ticket N° : ${data.ticketId}`, centerX, headerY, { align: 'center' });
  headerY += 3.8;

  if (dateStr) {
    doc.text(`Date : ${dateStr}`, centerX, headerY, { align: 'center' });
    headerY += 3.8;
  }
  if (data.sellerName) {
    doc.text(`${data.sellerLabel} : ${data.sellerName}`, centerX, headerY, { align: 'center' });
    headerY += 3.8;
  }
  if (data.clientNom) {
    doc.setFont('helvetica', 'bold');
    doc.text(`Client : ${data.clientNom}`, centerX, headerY, { align: 'center' });
    headerY += 3.8;
  }

  doc.setLineWidth(0.3);
  doc.line(marginX, headerY, rightX, headerY);

  // Articles
  let y = headerY + 4.8;
  doc.setFontSize(widthMm === 58 ? 6.3 : 7.5);
  doc.setFont('helvetica', 'bold');
  doc.text('ARTICLE', marginX, y);
  doc.text('QTÉ x PRIX', widthMm === 58 ? 29 : 43, y);
  doc.text('TOTAL', rightX, y, { align: 'right' });

  y += 4;
  doc.setFont('helvetica', 'normal');
  const maxNameLen = widthMm === 58 ? 13 : 18;
  data.items.forEach((item) => {
    doc.text((item.produit_nom || 'Article').substring(0, maxNameLen), marginX, y);
    let qtyPriceLabel = '';
    if (item.qte !== null && item.qte > 0) {
      if (item.isFractionPrice) {
        qtyPriceLabel = `${pdfSafeQty(item.qte)} (fixe)`;
      } else if (item.prix_unitaire_negocie !== null) {
        qtyPriceLabel = `${pdfSafeQty(item.qte)}x${pdfSafeAmount(item.prix_unitaire_negocie)}F`;
      } else {
        qtyPriceLabel = pdfSafeQty(item.qte);
      }
    }
    if (qtyPriceLabel) {
      doc.text(qtyPriceLabel, widthMm === 58 ? 29 : 43, y);
    }
    if (item.sous_total !== null) {
      doc.text(`${pdfSafeAmount(item.sous_total)}F`, rightX, y, { align: 'right' });
    }
    y += lineSpacing;
  });

  doc.line(marginX, y, rightX, y);
  y += 5;

  // Total
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(widthMm === 58 ? 9.5 : 11);
  doc.text('TOTAL :', marginX, y);
  if (data.total !== null) {
    doc.text(`${pdfSafeAmount(data.total)} F CFA`, rightX, y, { align: 'right' });
  }

  y += 5.5;
  doc.setFontSize(widthMm === 58 ? 6.8 : 7.8);
  if (data.estCredit) {
    doc.text('MODE : VENTE À CRÉDIT', marginX, y);
    y += 3.8;
    if (data.montantPaye !== null) {
      doc.text(`Payé : ${pdfSafeAmount(data.montantPaye)} F`, marginX, y);
      y += 3.8;
    }
    if (data.resteAPayer !== null) {
      doc.text(`Reste à payer : ${pdfSafeAmount(data.resteAPayer)} F`, marginX, y);
      y += 3.8;
    }
  } else {
    doc.text('MODE : COMPTANT (PAYÉ)', marginX, y);
    y += 4;
  }

  // QR Code en bas du ticket (pour retrouver cet achat dans l'historique)
  if (qrDataUrl) {
    y += 2;
    try {
      doc.addImage(qrDataUrl, 'PNG', centerX - qrSize / 2, y, qrSize, qrSize);
      y += qrSize + 3.5;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6);
      doc.text('Scannez pour retrouver ce ticket', centerX, y, { align: 'center' });
      y += 3.5;
    } catch {
      // Ignore si addImage indisponible dans l'environnement
    }
  }

  y += 3;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.text('Merci pour votre confiance !', centerX, y, { align: 'center' });
  y += 3.5;
  doc.setFontSize(6);
  doc.text('Géré avec EFA ACONTA', centerX, y, { align: 'center' });

  const fileName = `Ticket-${widthMm}mm-${data.ticketId}.pdf`;
  const pdfBlobUrl = doc.output('bloburl') as unknown as string;
  return { pdfDoc: doc, pdfBlobUrl, fileName, qrDataUrl };
}

/**
 * Génère une vraie Facture A4 PDF au nom de la boutique.
 * N'utilise QUE les informations réellement connues (nom, adresse, téléphone) : aucune mention légale inventée.
 */
export async function generateSaleInvoicePDF(
  data: SaleReceiptData
): Promise<{ pdfDoc: jsPDF; pdfBlobUrl: string; fileName: string; qrDataUrl: string | null }> {
  const qrDataUrl = await generateReceiptQrDataUrl(data.ticketId);
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const margin = 18;
  const rightX = pageWidth - margin;
  const dateStr = formatReceiptDate(data.dateIso);

  // Bandeau d'en-tête sobre
  doc.setFillColor(20, 83, 45);
  doc.rect(0, 0, pageWidth, 8, 'F');

  // Boutique (gauche)
  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(data.nomBoutique || 'MA BOUTIQUE', margin, 26);

  let leftY = 33;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(75, 85, 99);
  if (data.boutiqueAdresse) {
    const addrLines = doc.splitTextToSize(data.boutiqueAdresse, 95);
    doc.text(addrLines, margin, leftY);
    leftY += addrLines.length * 5;
  }
  if (data.boutiqueTelephone) {
    doc.text(`Tél : ${data.boutiqueTelephone}`, margin, leftY);
    leftY += 5;
  }

  // Bloc Facture (droite)
  doc.setTextColor(20, 83, 45);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.text('FACTURE', rightX, 26, { align: 'right' });

  doc.setTextColor(55, 65, 81);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  let rightY = 33;
  doc.text(`N° : ${data.ticketId}`, rightX, rightY, { align: 'right' });
  rightY += 5;
  if (dateStr) {
    doc.text(`Date : ${dateStr}`, rightX, rightY, { align: 'right' });
    rightY += 5;
  }
  if (data.sellerName) {
    doc.text(`${data.sellerLabel} : ${data.sellerName}`, rightX, rightY, { align: 'right' });
    rightY += 5;
  }

  let y = Math.max(leftY, rightY) + 10;

  // Bloc Client
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, rightX - margin, 18, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text('CLIENT', margin + 5, y + 6.5);
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(data.clientNom || 'Client comptant', margin + 5, y + 13);

  y += 28;

  // Tableau des articles
  doc.setFillColor(20, 83, 45);
  doc.rect(margin, y, rightX - margin, 9, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('DÉSIGNATION', margin + 4, y + 6);
  doc.text('QTÉ', 118, y + 6, { align: 'right' });
  doc.text('PRIX UNIT.', 152, y + 6, { align: 'right' });
  doc.text('MONTANT', rightX - 4, y + 6, { align: 'right' });

  y += 9;
  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);

  data.items.forEach((item, idx) => {
    if (y > 235) {
      doc.addPage();
      y = 22;
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, rightX - margin, 9, 'F');
    }
    const name = (item.produit_nom || 'Article').substring(0, 42);
    doc.text(name, margin + 4, y + 6);
    if (item.qte !== null && item.qte > 0) {
      doc.text(pdfSafeQty(item.qte), 118, y + 6, { align: 'right' });
    }
    if (item.isFractionPrice) {
      doc.text('Prix fixe', 152, y + 6, { align: 'right' });
    } else if (item.prix_unitaire_negocie !== null) {
      doc.text(`${pdfSafeAmount(item.prix_unitaire_negocie)} F`, 152, y + 6, { align: 'right' });
    }
    if (item.sous_total !== null) {
      doc.setFont('helvetica', 'bold');
      doc.text(`${pdfSafeAmount(item.sous_total)} F`, rightX - 4, y + 6, { align: 'right' });
      doc.setFont('helvetica', 'normal');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + 9, rightX, y + 9);
    y += 9;
  });

  y += 8;

  // Totaux
  const boxX = 115;
  const boxW = rightX - boxX;
  doc.setFillColor(240, 253, 244);
  doc.setDrawColor(187, 247, 208);
  doc.roundedRect(boxX, y, boxW, 13, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(20, 83, 45);
  doc.text('TOTAL', boxX + 5, y + 8.5);
  doc.text(
    data.total !== null ? `${pdfSafeAmount(data.total)} F CFA` : '-',
    rightX - 5,
    y + 8.5,
    { align: 'right' }
  );

  y += 20;
  doc.setFontSize(10);
  doc.setTextColor(55, 65, 81);
  if (data.estCredit) {
    doc.setFont('helvetica', 'bold');
    doc.text('Mode de paiement : Vente à crédit', boxX, y);
    y += 6;
    doc.setFont('helvetica', 'normal');
    if (data.montantPaye !== null) {
      doc.text(`Montant payé : ${pdfSafeAmount(data.montantPaye)} F CFA`, boxX, y);
      y += 5.5;
    }
    if (data.resteAPayer !== null) {
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(185, 28, 28);
      doc.text(`Reste à payer : ${pdfSafeAmount(data.resteAPayer)} F CFA`, boxX, y);
      y += 6;
    }
  } else {
    doc.setFont('helvetica', 'bold');
    doc.text('Mode de paiement : Comptant (Payé)', boxX, y);
    y += 6;
  }

  // Pied de page + QR code
  const footerY = 252;
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, footerY - 6, rightX, footerY - 6);

  if (qrDataUrl) {
    try {
      doc.addImage(qrDataUrl, 'PNG', margin, footerY - 2, 24, 24);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text('Scannez ce QR code pour retrouver', margin + 28, footerY + 8);
      doc.text(`la facture N° ${data.ticketId}`, margin + 28, footerY + 13);
    } catch {
      // Ignore si addImage indisponible
    }
  }

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(10);
  doc.setTextColor(75, 85, 99);
  doc.text('Merci pour votre confiance !', rightX, footerY + 8, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text('Document émis avec EFA ACONTA', rightX, footerY + 14, { align: 'right' });

  const fileName = `Facture-${data.ticketId}.pdf`;
  const pdfBlobUrl = doc.output('bloburl') as unknown as string;
  return { pdfDoc: doc, pdfBlobUrl, fileName, qrDataUrl };
}

/**
 * Échappe strictement tout texte injecté dans le HTML d'impression (protection XSS).
 */
export function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Construit le HTML autonome et sécurisé pour l'impression directe (58mm, 80mm ou A4).
 */
export function buildPrintableSaleHtml(
  data: SaleReceiptData,
  format: '58mm' | '80mm' | 'a4',
  qrDataUrl: string | null
): string {
  const dateStr = formatReceiptDate(data.dateIso);
  const safeName = escapeHtml(data.nomBoutique || 'MA BOUTIQUE');
  const safeAdresse = data.boutiqueAdresse ? escapeHtml(data.boutiqueAdresse) : '';
  const safeTel = data.boutiqueTelephone ? escapeHtml(data.boutiqueTelephone) : '';
  const safeTicket = escapeHtml(data.ticketId);
  const safeDate = escapeHtml(dateStr);
  const safeSeller = escapeHtml(data.sellerName);
  const safeSellerLabel = escapeHtml(data.sellerLabel || 'Vendeur');
  const safeClient = escapeHtml(data.clientNom || 'Client comptant');

  const safeQr = qrDataUrl && qrDataUrl.startsWith('data:image/') ? qrDataUrl : '';

  if (format === 'a4') {
    const rowsHtml = data.items
      .map((item) => {
        const qteText = item.qte !== null && item.qte > 0 ? escapeHtml(pdfSafeQty(item.qte)) : '-';
        const unitText = item.isFractionPrice
          ? 'Prix fixe'
          : item.prix_unitaire_negocie !== null
          ? `${escapeHtml(pdfSafeAmount(item.prix_unitaire_negocie))} F`
          : '-';
        const subText = item.sous_total !== null ? `${escapeHtml(pdfSafeAmount(item.sous_total))} F` : '-';
        return `<tr>
          <td class="left">${escapeHtml(item.produit_nom || 'Article')}</td>
          <td class="right">${qteText}</td>
          <td class="right">${unitText}</td>
          <td class="right bold">${subText}</td>
        </tr>`;
      })
      .join('');

    const paymentHtml = data.estCredit
      ? `<p><strong>Mode :</strong> Vente à crédit</p>
         ${data.montantPaye !== null ? `<p>Montant payé : ${escapeHtml(pdfSafeAmount(data.montantPaye))} F CFA</p>` : ''}
         ${data.resteAPayer !== null ? `<p class="due">Reste à payer : ${escapeHtml(pdfSafeAmount(data.resteAPayer))} F CFA</p>` : ''}`
      : `<p><strong>Mode :</strong> Comptant (Payé)</p>`;

    return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Facture ${safeTicket}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: Arial, sans-serif; color: #111827; margin: 0; font-size: 12px; }
  .top-bar { height: 6px; background: #14532d; margin-bottom: 18px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 20px; }
  .shop-name { font-size: 20px; font-weight: bold; margin: 0 0 6px 0; }
  .muted { color: #4b5563; margin: 2px 0; }
  .inv-title { font-size: 24px; font-weight: bold; color: #14532d; margin: 0 0 6px 0; text-align: right; }
  .inv-meta { text-align: right; margin: 2px 0; color: #374151; }
  .client-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px 14px; margin-bottom: 18px; }
  .client-label { font-size: 10px; color: #64748b; font-weight: bold; text-transform: uppercase; margin-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 18px; }
  th { background: #14532d; color: #fff; padding: 8px 10px; font-size: 11px; text-align: right; }
  th.left { text-align: left; }
  td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; }
  .left { text-align: left; }
  .right { text-align: right; }
  .bold { font-weight: bold; }
  .total-box { width: 260px; margin-left: auto; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 10px 14px; display: flex; justify-content: space-between; font-size: 15px; font-weight: bold; color: #14532d; }
  .payment { width: 260px; margin: 10px 0 0 auto; font-size: 12px; color: #374151; }
  .payment p { margin: 4px 0; }
  .due { color: #b91c1c; font-weight: bold; }
  .footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center; }
  .qr-wrap { display: flex; align-items: center; gap: 10px; font-size: 10px; color: #64748b; }
  .qr-wrap img { width: 78px; height: 78px; }
</style>
</head>
<body>
  <div class="top-bar"></div>
  <div class="header">
    <div>
      <p class="shop-name">${safeName}</p>
      ${safeAdresse ? `<p class="muted">${safeAdresse}</p>` : ''}
      ${safeTel ? `<p class="muted">Tél : ${safeTel}</p>` : ''}
    </div>
    <div>
      <p class="inv-title">FACTURE</p>
      <p class="inv-meta">N° : ${safeTicket}</p>
      ${safeDate ? `<p class="inv-meta">Date : ${safeDate}</p>` : ''}
      ${safeSeller ? `<p class="inv-meta">${safeSellerLabel} : ${safeSeller}</p>` : ''}
    </div>
  </div>
  <div class="client-box">
    <div class="client-label">Client</div>
    <div class="bold">${safeClient}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th class="left">Désignation</th>
        <th>Qté</th>
        <th>Prix unit.</th>
        <th>Montant</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="total-box">
    <span>TOTAL</span>
    <span>${data.total !== null ? `${escapeHtml(pdfSafeAmount(data.total))} F CFA` : '-'}</span>
  </div>
  <div class="payment">${paymentHtml}</div>
  <div class="footer">
    <div class="qr-wrap">
      ${safeQr ? `<img src="${safeQr}" alt="QR ticket" />` : ''}
      <div>Scannez pour retrouver<br />la facture N° ${safeTicket}</div>
    </div>
    <div style="text-align:right">
      <div style="font-style:italic;color:#374151;margin-bottom:4px;">Merci pour votre confiance !</div>
      <div style="font-size:10px;color:#94a3b8;">Émis avec EFA ACONTA</div>
    </div>
  </div>
</body>
</html>`;
  }

  // Ticket thermique 58mm ou 80mm
  const pageWidth = format === '58mm' ? '58mm' : '80mm';
  const bodyWidth = format === '58mm' ? '52mm' : '72mm';
  const fontSize = format === '58mm' ? '10px' : '11px';

  const ticketRows = data.items
    .map((item) => {
      const qtyLine =
        item.qte !== null && item.qte > 0
          ? item.isFractionPrice
            ? `${escapeHtml(pdfSafeQty(item.qte))} (prix fixe)`
            : item.prix_unitaire_negocie !== null
            ? `${escapeHtml(pdfSafeQty(item.qte))} x ${escapeHtml(pdfSafeAmount(item.prix_unitaire_negocie))}F`
            : escapeHtml(pdfSafeQty(item.qte))
          : '';
      return `<div class="item">
        <div class="item-top">
          <span class="item-name">${escapeHtml(item.produit_nom || 'Article')}</span>
          <span class="item-sub">${item.sous_total !== null ? `${escapeHtml(pdfSafeAmount(item.sous_total))}F` : ''}</span>
        </div>
        ${qtyLine ? `<div class="item-qty">${qtyLine}</div>` : ''}
      </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Ticket ${safeTicket}</title>
<style>
  @page { size: ${pageWidth} auto; margin: 2mm; }
  body { font-family: monospace; width: ${bodyWidth}; margin: 0 auto; color: #000; font-size: ${fontSize}; line-height: 1.3; }
  .center { text-align: center; }
  .bold { font-weight: bold; }
  .shop { font-size: 14px; font-weight: bold; margin-bottom: 2px; }
  .sep { border-top: 1px dashed #000; margin: 6px 0; }
  .item { margin: 4px 0; }
  .item-top { display: flex; justify-content: space-between; gap: 6px; }
  .item-name { font-weight: bold; }
  .item-sub { white-space: nowrap; }
  .item-qty { font-size: 9px; color: #222; }
  .total { display: flex; justify-content: space-between; font-size: 13px; font-weight: bold; margin: 4px 0; }
  .qr { margin: 8px auto 2px; display: block; width: ${format === '58mm' ? '82px' : '96px'}; height: ${format === '58mm' ? '82px' : '96px'}; }
  .tiny { font-size: 9px; }
</style>
</head>
<body>
  <div class="center shop">${safeName}</div>
  ${safeAdresse ? `<div class="center tiny">${safeAdresse}</div>` : ''}
  ${safeTel ? `<div class="center tiny">Tél : ${safeTel}</div>` : ''}
  <div class="center tiny">TICKET DE CAISSE</div>
  <div class="center tiny">N° : ${safeTicket}</div>
  ${safeDate ? `<div class="center tiny">Date : ${safeDate}</div>` : ''}
  ${safeSeller ? `<div class="center tiny">${safeSellerLabel} : ${safeSeller}</div>` : ''}
  ${data.clientNom ? `<div class="center tiny bold">Client : ${safeClient}</div>` : ''}
  <div class="sep"></div>
  ${ticketRows}
  <div class="sep"></div>
  <div class="total">
    <span>TOTAL :</span>
    <span>${data.total !== null ? `${escapeHtml(pdfSafeAmount(data.total))} F` : '-'}</span>
  </div>
  ${
    data.estCredit
      ? `<div class="tiny bold">MODE : VENTE À CRÉDIT</div>
         ${data.montantPaye !== null ? `<div class="tiny">Payé : ${escapeHtml(pdfSafeAmount(data.montantPaye))} F</div>` : ''}
         ${data.resteAPayer !== null ? `<div class="tiny bold">Reste : ${escapeHtml(pdfSafeAmount(data.resteAPayer))} F</div>` : ''}`
      : `<div class="tiny bold">MODE : COMPTANT (PAYÉ)</div>`
  }
  ${safeQr ? `<img class="qr" src="${safeQr}" alt="QR ticket" /><div class="center tiny">Scannez pour retrouver ce ticket</div>` : ''}
  <div class="center tiny" style="margin-top:6px;">Merci pour votre confiance !</div>
  <div class="center tiny">Géré avec EFA ACONTA</div>
</body>
</html>`;
}

/**
 * Imprime directement un ticket (58mm / 80mm) ou une facture (A4) via iframe cachée
 * (aucun window.open bloqué, aucune obligation de télécharger un PDF).
 */
export async function printSaleDocument(
  data: SaleReceiptData,
  format: '58mm' | '80mm' | 'a4' = '80mm'
): Promise<{ ok: boolean; error?: string }> {
  if (typeof document === 'undefined') {
    return { ok: false, error: "L'impression n'est pas disponible sur cet appareil." };
  }
  try {
    const qrDataUrl = await generateReceiptQrDataUrl(data.ticketId);
    const html = buildPrintableSaleHtml(data, format, qrDataUrl);

    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';

    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      document.body.removeChild(iframe);
      return { ok: false, error: "Impossible d'ouvrir la fenêtre d'impression." };
    }

    doc.open();
    doc.write(html);
    doc.close();

    // Laisse un court instant aux images QR dataURL de se charger
    await new Promise((resolve) => setTimeout(resolve, 180));
    iframe.contentWindow.focus();
    iframe.contentWindow.print();

    setTimeout(() => {
      try {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      } catch {}
    }, 3000);

    return { ok: true };
  } catch {
    return { ok: false, error: "L'impression a échoué. Essayez le bouton PDF." };
  }
}

/**
 * Construit le texte clair de partage WhatsApp pour un reçu ou une facture.
 */
export function buildReceiptShareMessage(data: SaleReceiptData, docType: 'ticket' | 'facture' = 'ticket'): string {
  const title = docType === 'facture' ? 'FACTURE' : 'TICKET DE CAISSE';
  const dateStr = formatReceiptDate(data.dateIso);
  const lines = data.items.map((item) => {
    const qty = item.qte !== null && item.qte > 0 ? `${pdfSafeQty(item.qte)} x ` : '';
    const sub = item.sous_total !== null ? `${pdfSafeAmount(item.sous_total)} F` : '';
    return `• ${qty}${item.produit_nom} : ${sub}`;
  });
  const totalStr = data.total !== null ? `${pdfSafeAmount(data.total)} F CFA` : '-';
  const modeStr = data.estCredit
    ? `Vente à crédit${data.resteAPayer !== null ? ` (reste : ${pdfSafeAmount(data.resteAPayer)} F)` : ''}`
    : 'Comptant (Payé)';

  return [
    `${data.nomBoutique} — ${title}`,
    `N° : ${data.ticketId}`,
    dateStr ? `Date : ${dateStr}` : '',
    data.clientNom ? `Client : ${data.clientNom}` : '',
    '',
    ...lines,
    '',
    `TOTAL : ${totalStr}`,
    `Paiement : ${modeStr}`,
    '',
    'Merci pour votre confiance !',
  ]
    .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''))
    .join('\n');
}

/**
 * Recherche strictement isolée d'une vente par QR code / ticket_id.
 * Respecte l'isolation boutique_id ET les droits de rôle (un vendeur ne voit que ses ventes).
 * Un QR code provenant d'une autre boutique renvoie TOUJOURS null.
 */
export function findSaleByTicketId(
  rawScannedCode: string,
  allSales: Vente[],
  currentUser: Pick<CurrentUser, 'id' | 'role'> | null | undefined,
  activeBoutiqueId?: string
): Vente | null {
  const ticketId = extractTicketIdFromScan(rawScannedCode);
  if (!ticketId || !currentUser) return null;
  const target = ticketId.toLowerCase();

  const match = allSales.find((s) => {
    const rowTicket = String(s.ticket_id || s.id || '').trim().toLowerCase();
    if (!rowTicket || rowTicket !== target) return false;
    return canDownloadSaleReceipt(currentUser, s, activeBoutiqueId);
  });

  return match || null;
}
