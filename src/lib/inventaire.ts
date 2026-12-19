import { jsPDF } from 'jspdf';
import type { CurrentUser, Depense, Produit, Vente } from './types';
import { formatQtyFr, round2 } from './accord';
import {
  isAchatMarchandiseRecord,
  isApportPatronRecord,
  isNonSaleTransaction,
} from './caisse';

export type InventairePeriode = 'jour' | 'semaine' | 'mois';

export interface InventaireProductRow {
  id: string;
  nom: string;
  categorie: string;
  stockTheorique: number;
  prixVente: number | null; // null si rôle non autorisé
  valeurStockTheorique: number | null; // null si rôle non autorisé
  statut: 'rupture' | 'faible' | 'ok';
}

export interface InventaireBilan {
  totalVentesDeclarees: number;
  totalApportsPatron: number;
  totalAchatsDepenses: number;
  totalAchatsMarchandise: number;
  beneficePerte: number;
  nbVentes: number;
  nbApportsPatron: number;
  nbDepenses: number;
  nbAchatsMarchandise: number;
  hasData: boolean;
}

export interface InventaireReport {
  boutiqueId: string;
  boutiqueNom: string;
  periode: InventairePeriode;
  periodeLabel: string;
  dateDebutStr: string;
  dateFinStr: string;
  canViewFinances: boolean;
  items: InventaireProductRow[];
  totalProduits: number;
  valeurTotaleStock: number | null;
  nbProduitsRupture: number;
  nbProduitsStockFaible: number;
  bilan: InventaireBilan | null; // null si rôle non autorisé
  hasPeriodData: boolean;
  isCompletelyEmpty: boolean;
}

const LOME_DATE_FORMATTER = new Intl.DateTimeFormat('fr-CA', {
  timeZone: 'Africa/Lome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const MONTH_NAMES_FR = [
  'Janvier',
  'Février',
  'Mars',
  'Avril',
  'Mai',
  'Juin',
  'Juillet',
  'Août',
  'Septembre',
  'Octobre',
  'Novembre',
  'Décembre',
];

function formatDateInLome(dateInput: Date | string): string | null {
  try {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) return null;
    return LOME_DATE_FORMATTER.format(d);
  } catch {
    return null;
  }
}

function formatFrDisplay(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-');
  if (!y || !m || !d) return yyyyMmDd;
  return `${d}/${m}/${y}`;
}

export function getPeriodeBounds(
  periode: InventairePeriode,
  now: Date = new Date()
): {
  startStr: string;
  endStr: string;
  label: string;
  shortLabel: string;
} {
  const todayStr = formatDateInLome(now) || LOME_DATE_FORMATTER.format(new Date());
  const [y, m, d] = todayStr.split('-').map((n) => parseInt(n, 10));
  const utcDay = new Date(Date.UTC(y, m - 1, d));

  if (periode === 'jour') {
    const frDate = formatFrDisplay(todayStr);
    return {
      startStr: todayStr,
      endStr: todayStr,
      shortLabel: 'Jour',
      label: `Jour (${frDate})`,
    };
  }

  if (periode === 'semaine') {
    const weekday = utcDay.getUTCDay(); // 0=dim, 1=lun...
    const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
    const monday = new Date(utcDay.getTime() + diffToMonday * 86400000);
    const sunday = new Date(monday.getTime() + 6 * 86400000);
    const startStr = monday.toISOString().slice(0, 10);
    const endStr = sunday.toISOString().slice(0, 10);
    return {
      startStr,
      endStr,
      shortLabel: 'Semaine',
      label: `Semaine (${formatFrDisplay(startStr)} au ${formatFrDisplay(endStr)})`,
    };
  }

  // 'mois'
  const lastDayOfMonth = new Date(Date.UTC(y, m, 0));
  const startStr = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const endStr = lastDayOfMonth.toISOString().slice(0, 10);
  const monthName = MONTH_NAMES_FR[m - 1] || `${m}`;
  return {
    startStr,
    endStr,
    shortLabel: 'Mois',
    label: `Mois — ${monthName} ${y} (${formatFrDisplay(startStr)} au ${formatFrDisplay(endStr)})`,
  };
}

/**
 * Vérifie strictement si l'utilisateur connecté a le droit de voir les prix d'achat/vente,
 * la valeur financière du stock et le bilan/bénéfices.
 */
export function canUserViewInventaireFinances(currentUser?: CurrentUser | null): boolean {
  if (!currentUser) return false;
  if (currentUser.role === 'patron') return true;
  return Boolean(
    (currentUser as any).acces_benefices === true ||
      (currentUser as any).can_view_benefices === true
  );
}

/**
 * RÈGLE D'OR : Chaque boutique est 100% INDÉPENDANTE.
 * Filtre un enregistrement pour garantir qu'il appartient EXCLUSIVEMENT à targetBoutiqueId.
 */
export function belongsStrictlyToBoutique(
  record: { boutique_id?: string | null; patron_id?: string | null } | null | undefined,
  targetBoutiqueId: string
): boolean {
  if (!record || !targetBoutiqueId) return false;
  if (record.boutique_id) {
    return record.boutique_id === targetBoutiqueId;
  }
  return record.patron_id === targetBoutiqueId;
}

function isVenteActiveSaleRecord(v: Vente): boolean {
  if (!v) return false;
  if (v.status === 'supprimée' || (v as any).is_deleted === true) return false;
  if (isNonSaleTransaction(v)) return false;
  return true;
}

/**
 * Calcule les données d'inventaire et le bilan comptable STRICTEMENT pour UNE seule boutique.
 */
export function buildInventaireReport(params: {
  boutiqueId: string;
  boutiqueNom: string;
  currentUser?: CurrentUser | null;
  products: Produit[];
  ventes: Vente[];
  depenses: Depense[];
  periode: InventairePeriode;
  now?: Date;
}): InventaireReport {
  const {
    boutiqueId,
    boutiqueNom,
    currentUser,
    products,
    ventes,
    depenses,
    periode,
    now = new Date(),
  } = params;

  const canViewFinances = canUserViewInventaireFinances(currentUser);
  const bounds = getPeriodeBounds(periode, now);

  // 1. Produits actifs EXCLUSIVEMENT de cette boutique, triés alphabétiquement
  const scopedProducts = products
    .filter(
      (p) =>
        p &&
        p.status !== 'deleted' &&
        p.is_deleted !== true &&
        belongsStrictlyToBoutique(p, boutiqueId)
    )
    .sort((a, b) =>
      (a.nom || '').localeCompare(b.nom || '', 'fr', { sensitivity: 'base' })
    );

  let rawTotalStockValue = 0;
  let nbProduitsRupture = 0;
  let nbProduitsStockFaible = 0;

  const items: InventaireProductRow[] = scopedProducts.map((p) => {
    const qte = Math.max(0, round2(Number(p.stock_qte) || 0));
    const prixVente = Math.max(0, round2(Number(p.prix_vente) || 0));
    const valeur = round2(qte * prixVente);
    rawTotalStockValue = round2(rawTotalStockValue + valeur);

    let statut: 'rupture' | 'faible' | 'ok' = 'ok';
    if (qte === 0) {
      statut = 'rupture';
      nbProduitsRupture += 1;
    } else if (qte <= 5) {
      statut = 'faible';
      nbProduitsStockFaible += 1;
    }

    return {
      id: p.id,
      nom: p.nom || 'Produit sans nom',
      categorie: p.categorie || 'Général',
      stockTheorique: qte,
      prixVente: canViewFinances ? prixVente : null,
      valeurStockTheorique: canViewFinances ? valeur : null,
      statut,
    };
  });

  // 2. Ventes déclarées de CETTE boutique sur la période sélectionnée
  const periodVentes = ventes.filter((v) => {
    if (!belongsStrictlyToBoutique(v, boutiqueId)) return false;
    if (!isVenteActiveSaleRecord(v)) return false;
    const dStr = formatDateInLome(v.date);
    if (!dStr) return false;
    return dStr >= bounds.startStr && dStr <= bounds.endStr;
  });

  // 2b. Apports Patron (entrées de caisse NON comptées comme des ventes)
  const periodApports = ventes.filter((v) => {
    if (!v || v.status === 'supprimée' || (v as any).is_deleted === true) return false;
    if (!belongsStrictlyToBoutique(v, boutiqueId)) return false;
    if (!isApportPatronRecord(v)) return false;
    const dStr = formatDateInLome(v.date);
    if (!dStr) return false;
    return dStr >= bounds.startStr && dStr <= bounds.endStr;
  });

  // 3. Dépenses simples & Achats de Marchandise (séparés) de CETTE boutique sur la période sélectionnée
  const periodAllDepenses = depenses.filter((d) => {
    if (!d || (d as any).is_deleted === true || (d as any).status === 'supprimée') return false;
    if (!belongsStrictlyToBoutique(d, boutiqueId)) return false;
    const dStr = formatDateInLome(d.date);
    if (!dStr) return false;
    return dStr >= bounds.startStr && dStr <= bounds.endStr;
  });
  const periodDepenses = periodAllDepenses.filter((d) => !isAchatMarchandiseRecord(d));
  const periodAchatsMarchandise = periodAllDepenses.filter((d) => isAchatMarchandiseRecord(d));

  const totalVentesDeclarees = round2(
    periodVentes.reduce(
      (sum, v) => sum + (Number(v.montant_total) || 0),
      0
    )
  );
  const totalApportsPatron = round2(
    periodApports.reduce(
      (sum, a) => sum + (Number(a.montant_total) || 0),
      0
    )
  );
  const totalAchatsDepenses = round2(
    periodDepenses.reduce(
      (sum, d) => sum + (Number(d.montant) || 0),
      0
    )
  );
  const totalAchatsMarchandise = round2(
    periodAchatsMarchandise.reduce(
      (sum, d) => sum + (Number(d.montant) || 0),
      0
    )
  );
  // Achat de Marchandise est à part : n'impacte ni les ventes ni le bénéfice simple
  const beneficePerte = round2(totalVentesDeclarees - totalAchatsDepenses);
  const hasPeriodData =
    periodVentes.length > 0 ||
    periodApports.length > 0 ||
    periodDepenses.length > 0 ||
    periodAchatsMarchandise.length > 0;

  return {
    boutiqueId,
    boutiqueNom: boutiqueNom || 'Ma Boutique',
    periode,
    periodeLabel: bounds.label,
    dateDebutStr: formatFrDisplay(bounds.startStr),
    dateFinStr: formatFrDisplay(bounds.endStr),
    canViewFinances,
    items,
    totalProduits: items.length,
    valeurTotaleStock: canViewFinances ? rawTotalStockValue : null,
    nbProduitsRupture,
    nbProduitsStockFaible,
    bilan: canViewFinances
      ? {
          totalVentesDeclarees,
          totalApportsPatron,
          totalAchatsDepenses,
          totalAchatsMarchandise,
          beneficePerte,
          nbVentes: periodVentes.length,
          nbApportsPatron: periodApports.length,
          nbDepenses: periodDepenses.length,
          nbAchatsMarchandise: periodAchatsMarchandise.length,
          hasData: hasPeriodData,
        }
      : null,
    hasPeriodData,
    isCompletelyEmpty: items.length === 0 && !hasPeriodData,
  };
}

/**
 * Formate un montant F CFA avec espaces ASCII standard pour compatibilité parfaite jsPDF Helvetica.
 */
export function formatFcfaSafe(amount: number): string {
  const exact = round2(Number(amount) || 0);
  const sign = exact < 0 ? '-' : '';
  const absVal = Math.abs(exact);
  const hasDecimals = Math.abs(absVal - Math.trunc(absVal)) > 1e-6;
  const intPart = Math.trunc(absVal)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  if (!hasDecimals) {
    return `${sign}${intPart} F CFA`;
  }
  const decPart = (absVal - Math.trunc(absVal))
    .toFixed(2)
    .slice(2)
    .replace(/0+$/, '');
  return `${sign}${intPart},${decPart} F CFA`;
}

/**
 * Nettoie une chaîne pour la police standard Helvetica (WinAnsi) de jsPDF.
 */
export function toPdfSafeText(input: string): string {
  return (input || '')
    .replace(/[\u202f\u00a0]/g, ' ')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'OE')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7E\u00A1-\u00FF]/g, '')
    .trim();
}

function sanitizeFileSegment(name: string): string {
  return (name || 'Boutique')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'Boutique';
}

/**
 * Génère le Bilan PDF STRICTEMENT pour LA boutique connectée (A4 portrait, lisible téléphone & imprimable).
 * Refuse tout export financier si l'utilisateur n'est pas autorisé aux bénéfices/finances.
 */
export function createInventairePdfDocument(
  report: InventaireReport,
  exportedAt: Date = new Date()
): { doc: jsPDF; fileName: string } {
  if (!report.canViewFinances || !report.bilan) {
    throw new Error('Accès refusé : seul le Patron ou un utilisateur autorisé peut exporter le Bilan PDF.');
  }

  const safeBoutiqueNom = toPdfSafeText(report.boutiqueNom) || 'Ma Boutique';
  const safePeriodeLabel = toPdfSafeText(report.periodeLabel);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;

  const exportDateStr =
    exportedAt.toLocaleDateString('fr-FR', {
      timeZone: 'Africa/Lome',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }) +
    ' a ' +
    exportedAt.toLocaleTimeString('fr-FR', {
      timeZone: 'Africa/Lome',
      hour: '2-digit',
      minute: '2-digit',
    });

  const drawFooter = (pageNum: number, totalPages: number) => {
    doc.setDrawColor(220, 224, 232);
    doc.setLineWidth(0.3);
    doc.line(margin, pageHeight - 15, pageWidth - margin, pageHeight - 15);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(75, 85, 99);
    doc.text('EFA Aconta - EFA TECHNOLOGIE', margin, pageHeight - 9.5);
    doc.setFont('helvetica', 'normal');
    doc.text(`Page ${pageNum} / ${totalPages}`, pageWidth - margin, pageHeight - 9.5, {
      align: 'right',
    });
  };

  // En-tête Boutique (100% isolé sur CETTE boutique uniquement)
  doc.setFillColor(30, 58, 138); // #1E3A8A
  doc.roundedRect(margin, 12, contentWidth, 28, 3, 3, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`INVENTAIRE & BILAN - ${safeBoutiqueNom}`, margin + 5, 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Periode : ${safePeriodeLabel}`, margin + 5, 29);
  doc.text(`Date d'export : ${exportDateStr}`, margin + 5, 35);

  // 3 KPIs Résumé
  let y = 46;
  const cardGap = 4;
  const cardW = (contentWidth - cardGap * 2) / 3;

  const kpis = [
    {
      title: 'TOTAL PRODUITS',
      val: `${report.totalProduits}`,
      bg: [243, 244, 246] as [number, number, number],
      fg: [17, 24, 39] as [number, number, number],
    },
    {
      title: 'VALEUR DU STOCK',
      val: formatFcfaSafe(report.valeurTotaleStock ?? 0),
      bg: [236, 253, 245] as [number, number, number],
      fg: [6, 95, 70] as [number, number, number],
    },
    {
      title: 'EN RUPTURE (0)',
      val: `${report.nbProduitsRupture}`,
      bg: report.nbProduitsRupture > 0 ? ([254, 242, 242] as [number, number, number]) : ([243, 244, 246] as [number, number, number]),
      fg: report.nbProduitsRupture > 0 ? ([185, 28, 28] as [number, number, number]) : ([17, 24, 39] as [number, number, number]),
    },
  ];

  kpis.forEach((k, idx) => {
    const cx = margin + idx * (cardW + cardGap);
    doc.setFillColor(k.bg[0], k.bg[1], k.bg[2]);
    doc.roundedRect(cx, y, cardW, 18, 2, 2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(107, 114, 128);
    doc.text(k.title, cx + 3.5, y + 6);
    doc.setFontSize(11.5);
    doc.setTextColor(k.fg[0], k.fg[1], k.fg[2]);
    doc.text(k.val, cx + 3.5, y + 13.5);
  });

  y += 25;

  // Section 1 : Tableau Inventaire
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(17, 24, 39);
  doc.text(`1. Stock Theorique - ${safeBoutiqueNom}`, margin, y);
  y += 4;

  const drawTableHeader = (currY: number) => {
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, currY, contentWidth, 8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    doc.text('Produit', margin + 2.5, currY + 5.5);
    doc.text('Stock Theo.', margin + 88, currY + 5.5, { align: 'right' });
    doc.text('Statut', margin + 109, currY + 5.5, { align: 'center' });
    doc.text('Prix Vente', margin + 146, currY + 5.5, { align: 'right' });
    doc.text('Valeur Stock', margin + contentWidth - 2.5, currY + 5.5, { align: 'right' });
    return currY + 8;
  };

  y = drawTableHeader(y);

  if (report.items.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9.5);
    doc.setTextColor(107, 114, 128);
    doc.text('Aucun produit en stock pour cette boutique.', margin + 3, y + 7);
    y += 12;
  } else {
    report.items.forEach((item, index) => {
      if (y > pageHeight - 32) {
        doc.addPage();
        y = 16;
        y = drawTableHeader(y);
      }

      if (index % 2 === 1) {
        doc.setFillColor(249, 250, 251);
        doc.rect(margin, y, contentWidth, 7.2, 'F');
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(17, 24, 39);
      const cleanNom = toPdfSafeText(item.nom) || 'Produit';
      const nomTrunc =
        cleanNom.length > 36 ? cleanNom.slice(0, 34) + '..' : cleanNom;
      doc.text(nomTrunc, margin + 2.5, y + 5);

      doc.setFont('helvetica', 'normal');
      doc.text(formatQtyFr(item.stockTheorique), margin + 88, y + 5, { align: 'right' });

      if (item.statut === 'rupture') {
        doc.setTextColor(185, 28, 28);
        doc.setFont('helvetica', 'bold');
        doc.text('RUPTURE', margin + 109, y + 5, { align: 'center' });
      } else if (item.statut === 'faible') {
        doc.setTextColor(194, 65, 12);
        doc.setFont('helvetica', 'bold');
        doc.text('FAIBLE', margin + 109, y + 5, { align: 'center' });
      } else {
        doc.setTextColor(4, 120, 87);
        doc.setFont('helvetica', 'normal');
        doc.text('OK', margin + 109, y + 5, { align: 'center' });
      }

      doc.setTextColor(31, 41, 55);
      doc.setFont('helvetica', 'normal');
      doc.text(formatFcfaSafe(item.prixVente ?? 0), margin + 146, y + 5, { align: 'right' });

      doc.setFont('helvetica', 'bold');
      doc.text(formatFcfaSafe(item.valeurStockTheorique ?? 0), margin + contentWidth - 2.5, y + 5, {
        align: 'right',
      });

      y += 7.2;
    });
  }

  y += 8;
  if (y > pageHeight - 62) {
    doc.addPage();
    y = 18;
  }

  // Section 2 : Bilan Comptable sur la période
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(17, 24, 39);
  doc.text(`2. Bilan Comptable - ${safePeriodeLabel}`, margin, y);
  y += 4;

  if (!report.bilan.hasData) {
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(margin, y, contentWidth, 16, 2, 2, 'F');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text('Aucune donnee pour cette periode', margin + contentWidth / 2, y + 10, {
      align: 'center',
    });
    y += 20;
  } else {
    const bilanRows = [
      {
        label: `Total Ventes declarees (${report.bilan.nbVentes} vente(s))`,
        value: formatFcfaSafe(report.bilan.totalVentesDeclarees),
        color: [4, 120, 87] as [number, number, number],
      },
      ...(report.bilan.totalApportsPatron > 0
        ? [
            {
              label: `Apports Patron - entrees (${report.bilan.nbApportsPatron} operation(s))`,
              value: `+${formatFcfaSafe(report.bilan.totalApportsPatron)}`,
              color: [5, 150, 105] as [number, number, number],
            },
          ]
        : []),
      ...(report.bilan.totalAchatsMarchandise > 0
        ? [
            {
              label: `Achat de Marchandise (${report.bilan.nbAchatsMarchandise} operation(s) - hors depenses/benefice)`,
              value: formatFcfaSafe(report.bilan.totalAchatsMarchandise),
              color: [9, 132, 227] as [number, number, number],
            },
          ]
        : []),
      {
        label: `Total Depenses simples (${report.bilan.nbDepenses} operation(s))`,
        value: formatFcfaSafe(report.bilan.totalAchatsDepenses),
        color: [185, 28, 28] as [number, number, number],
      },
      {
        label: 'Benefice / Perte (Ventes - Achats)',
        value: formatFcfaSafe(report.bilan.beneficePerte),
        color:
          report.bilan.beneficePerte >= 0
            ? ([6, 95, 70] as [number, number, number])
            : ([185, 28, 28] as [number, number, number]),
        boldBg: true,
      },
    ];

    bilanRows.forEach((row) => {
      if (row.boldBg) {
        doc.setFillColor(239, 246, 255);
        doc.rect(margin, y, contentWidth, 9.5, 'F');
      } else {
        doc.setFillColor(249, 250, 251);
        doc.rect(margin, y, contentWidth, 8.5, 'F');
      }
      doc.setDrawColor(229, 231, 235);
      doc.line(margin, y + (row.boldBg ? 9.5 : 8.5), margin + contentWidth, y + (row.boldBg ? 9.5 : 8.5));

      doc.setFont('helvetica', row.boldBg ? 'bold' : 'normal');
      doc.setFontSize(row.boldBg ? 10 : 9.5);
      doc.setTextColor(17, 24, 39);
      doc.text(row.label, margin + 3, y + 6);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(row.color[0], row.color[1], row.color[2]);
      doc.text(row.value, margin + contentWidth - 3, y + 6, { align: 'right' });

      y += row.boldBg ? 9.5 : 8.5;
    });
    y += 6;
  }

  // Note d'alerte discrète
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Si votre stock physique est inferieur au stock theorique, verifiez les ventes non declarees.',
    margin,
    y
  );

  // Footers sur toutes les pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    drawFooter(p, totalPages);
  }

  const dateSlug = exportedAt.toISOString().slice(0, 10);
  const fileName = `Inventaire_${sanitizeFileSegment(report.boutiqueNom)}_${report.periode}_${dateSlug}.pdf`;

  return { doc, fileName };
}

export function downloadInventairePdf(report: InventaireReport, exportedAt: Date = new Date()): string {
  const { doc, fileName } = createInventairePdfDocument(report, exportedAt);
  doc.save(fileName);
  return fileName;
}
