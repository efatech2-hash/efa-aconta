import { jsPDF } from 'jspdf';
import type { Depense, Produit, Vente, VenteItem } from './types';
import { formatMontantExactFr, round2 } from './accord';
import { isAchatMarchandiseRecord, isApportPatronRecord } from './caisse';

export type SantePeriode = 'jour' | 'semaine' | 'mois' | '3mois' | '6mois' | '12mois';

export const SANTE_PERIODES: Array<{ id: SantePeriode; label: string }> = [
  { id: 'jour', label: 'Jour' },
  { id: 'semaine', label: 'Semaine' },
  { id: 'mois', label: 'Mois' },
  { id: '3mois', label: '3 mois' },
  { id: '6mois', label: '6 mois' },
  { id: '12mois', label: '12 mois' },
];

export interface SanteFinanciereReport {
  periode: SantePeriode;
  periodeLabel: string;
  startIso: string;
  endIso: string;
  jAiVendu: number;
  encaissements: number;
  maMarge: number;
  depenses: number;
  achatsMarchandise: number;
  beneficeNet: number;
  argentEnCaisse: number;
  stockActuelValeur: number;
  stockActuelNbArticles: number;
  nbVentes: number;
  nbDepenses: number;
  nbAchatsMarchandise: number;
  articlesSansCout: string[];
  generatedAtIso: string;
}

function pdfSafeAmount(value: number): string {
  return formatMontantExactFr(value).replace(/[\u00a0\u202f]/g, ' ');
}

function getLomeDayParts(date: Date): { year: number; month: number; day: number } {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lome',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = fmt.format(date).split('-');
    return {
      year: Number(parts[0]),
      month: Number(parts[1]),
      day: Number(parts[2]),
    };
  } catch {
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
    };
  }
}

export function getSantePeriodBounds(
  periode: SantePeriode,
  now: Date = new Date()
): { startMs: number; endMs: number; label: string } {
  const { year, month, day } = getLomeDayParts(now);
  // Africa/Lome is UTC+0 permanently
  const todayStartMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const todayEndMs = Date.UTC(year, month - 1, day, 23, 59, 59, 999);

  if (periode === 'jour') {
    return { startMs: todayStartMs, endMs: todayEndMs, label: "Aujourd'hui (Jour)" };
  }
  if (periode === 'semaine') {
    const startMs = todayStartMs - 6 * 24 * 60 * 60 * 1000;
    return { startMs, endMs: todayEndMs, label: '7 derniers jours (Semaine)' };
  }
  if (periode === 'mois') {
    const startMs = Date.UTC(year, month - 1, 1, 0, 0, 0, 0);
    return { startMs, endMs: todayEndMs, label: 'Mois en cours' };
  }
  const monthsBack = periode === '3mois' ? 3 : periode === '6mois' ? 6 : 12;
  const startMs = Date.UTC(year, month - monthsBack, day, 0, 0, 0, 0);
  const label = periode === '3mois' ? '3 derniers mois' : periode === '6mois' ? '6 derniers mois' : '12 derniers mois';
  return { startMs, endMs: todayEndMs, label };
}

function isInBounds(dateStr: string | undefined, startMs: number, endMs: number): boolean {
  if (!dateStr) return false;
  const ms = new Date(dateStr).getTime();
  if (!Number.isFinite(ms)) return false;
  return ms >= startMs && ms <= endMs;
}

/**
 * Calcul UNIQUE partagé entre Mon Argent et Inventaire / Bilan comptable.
 * - Aucun lien automatique achat_marchandise -> stock.
 * - Un article vendu sans coût de revient (prix_achat <= 0 ou manquant) utilise coût = 0
 *   (marge = prix de vente) et apparaît dans articlesSansCout[].
 * - Le stock actuel est une photo d'aujourd'hui indépendante de la période choisie.
 */
export function computeSanteFinanciere(params: {
  products: Produit[];
  ventes: Vente[];
  depenses: Depense[];
  periode: SantePeriode;
  boutiqueId?: string;
  now?: Date;
}): SanteFinanciereReport {
  const { products, ventes, depenses, periode, boutiqueId, now = new Date() } = params;
  const { startMs, endMs, label } = getSantePeriodBounds(periode, now);

  const scopedActiveProducts = products.filter(
    (p) =>
      p.status !== 'deleted' &&
      p.is_deleted !== true &&
      (!boutiqueId || (p.boutique_id ? p.boutique_id === boutiqueId : p.patron_id === boutiqueId))
  );

  // Lookup produit par id (et fallback nom minuscule si produit_id absent sur ancienne vente)
  const productById = new Map<string, Produit>();
  const productByName = new Map<string, Produit>();
  for (const p of scopedActiveProducts) {
    productById.set(p.id, p);
    if (p.nom) {
      productByName.set(p.nom.trim().toLowerCase(), p);
    }
  }

  // Stock actuel (photo d'aujourd'hui, indépendant de la période choisie)
  const stockActuelValeur = round2(
    scopedActiveProducts.reduce((sum, p) => {
      const q = Math.max(0, Number(p.stock_qte) || 0);
      const pv = Math.max(0, Number(p.prix_vente) || 0);
      return sum + q * pv;
    }, 0)
  );
  const stockActuelNbArticles = scopedActiveProducts.length;

  // Ventes actives (hors apport patron, hors supprimées) sur la période
  const salesInPeriod = ventes.filter(
    (v) =>
      v.status !== 'supprimée' &&
      !v.is_deleted &&
      !isApportPatronRecord(v) &&
      (!boutiqueId || (v.boutique_id ? v.boutique_id === boutiqueId : v.patron_id === boutiqueId)) &&
      isInBounds(v.date, startMs, endMs)
  );

  let jAiVendu = 0;
  let encaissements = 0;
  let maMarge = 0;
  const missingCostSet = new Set<string>();

  for (const v of salesInPeriod) {
    const venteTotal = Math.max(0, Number(v.montant_total) || 0);
    const reste = v.est_credit ? Math.min(venteTotal, Math.max(0, Number(v.reste_a_payer) || 0)) : 0;
    jAiVendu = round2(jAiVendu + venteTotal);
    encaissements = round2(encaissements + Math.max(0, venteTotal - reste));

    if (Array.isArray(v.items) && v.items.length > 0) {
      for (const it of v.items as VenteItem[]) {
        const lineQte = Math.max(0, Number(it.qte) || 0);
        const lineRevenue =
          it.sous_total !== undefined && it.sous_total !== null && Number.isFinite(Number(it.sous_total))
            ? Math.max(0, Number(it.sous_total))
            : round2(lineQte * Math.max(0, Number(it.prix_unitaire_negocie) || 0));
        const prod =
          (it.produit_id && productById.get(it.produit_id)) ||
          (it.produit_nom && productByName.get(it.produit_nom.trim().toLowerCase())) ||
          undefined;
        const unitCost = prod && Number(prod.prix_achat) > 0 ? Number(prod.prix_achat) : 0;
        if (unitCost <= 0 && lineQte > 0) {
          missingCostSet.add(String(it.produit_nom || prod?.nom || 'Article').trim());
        }
        maMarge = round2(maMarge + (lineRevenue - unitCost * lineQte));
      }
    } else {
      const lineQte = Math.max(0, Number(v.qte) || 0);
      const prod =
        (v.produit_id && productById.get(v.produit_id)) ||
        (v.produit_nom && productByName.get(v.produit_nom.trim().toLowerCase())) ||
        undefined;
      const unitCost = prod && Number(prod.prix_achat) > 0 ? Number(prod.prix_achat) : 0;
      if (unitCost <= 0 && lineQte > 0) {
        missingCostSet.add(String(v.produit_nom || prod?.nom || 'Article').trim());
      }
      maMarge = round2(maMarge + (venteTotal - unitCost * lineQte));
    }
  }

  // Dépenses simples & Achats de marchandises (sorties de caisse, aucun lien stock)
  const scopedDepsInPeriod = depenses.filter(
    (d) =>
      (!boutiqueId || (d.boutique_id ? d.boutique_id === boutiqueId : d.patron_id === boutiqueId)) &&
      isInBounds(d.date, startMs, endMs)
  );

  let depensesTotal = 0;
  let nbDepenses = 0;
  let achatsMarchandiseTotal = 0;
  let nbAchatsMarchandise = 0;

  for (const d of scopedDepsInPeriod) {
    const montant = Math.max(0, Number(d.montant) || 0);
    if (isAchatMarchandiseRecord(d)) {
      achatsMarchandiseTotal = round2(achatsMarchandiseTotal + montant);
      nbAchatsMarchandise += 1;
    } else {
      depensesTotal = round2(depensesTotal + montant);
      nbDepenses += 1;
    }
  }

  const beneficeNet = round2(maMarge - depensesTotal - achatsMarchandiseTotal);
  const argentEnCaisse = round2(encaissements - depensesTotal - achatsMarchandiseTotal);

  return {
    periode,
    periodeLabel: label,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    jAiVendu,
    encaissements,
    maMarge,
    depenses: depensesTotal,
    achatsMarchandise: achatsMarchandiseTotal,
    beneficeNet,
    argentEnCaisse,
    stockActuelValeur,
    stockActuelNbArticles,
    nbVentes: salesInPeriod.length,
    nbDepenses,
    nbAchatsMarchandise,
    articlesSansCout: Array.from(missingCostSet).filter(Boolean).sort((a, b) => a.localeCompare(b, 'fr')),
    generatedAtIso: now.toISOString(),
  };
}

export function buildSanteFinanciereShareText(report: SanteFinanciereReport, nomBoutique: string): string {
  const lines = [
    `*SANTÉ FINANCIÈRE — ${nomBoutique || 'Ma Boutique'}*`,
    `Période : ${report.periodeLabel}`,
    `• J'ai vendu : ${formatMontantExactFr(report.jAiVendu)} F CFA`,
    `• Ma marge : ${formatMontantExactFr(report.maMarge)} F CFA`,
    `• Dépenses : ${formatMontantExactFr(report.depenses)} F CFA`,
    `• Achats de marchandises : ${formatMontantExactFr(report.achatsMarchandise)} F CFA`,
    `• Mon bénéfice net : ${formatMontantExactFr(report.beneficeNet)} F CFA`,
    `• Argent en caisse (période) : ${formatMontantExactFr(report.argentEnCaisse)} F CFA`,
    `• Stock actuel (aujourd'hui) : ${formatMontantExactFr(report.stockActuelValeur)} F CFA (${report.stockActuelNbArticles} articles)`,
    `Édité le ${new Date(report.generatedAtIso).toLocaleDateString('fr-FR')} avec EFA ACONTA`,
  ];
  return lines.join('\n');
}

export function generateSanteFinancierePdf(
  report: SanteFinanciereReport,
  nomBoutique: string
): { pdfDoc: jsPDF; fileName: string } {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const storeName = (nomBoutique || 'Ma Boutique').trim();
  const editedAt = new Date(report.generatedAtIso).toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // En-tête
  doc.setFillColor(16, 185, 129);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.text('SANTÉ FINANCIÈRE', 14, 15);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'normal');
  doc.text(`${storeName}  |  Période : ${report.periodeLabel}`, 14, 24);

  doc.setTextColor(75, 85, 99);
  doc.setFontSize(9);
  doc.text(`Document comptable édité le : ${editedAt}`, 14, 41);

  // 4 cases principales
  const boxes = [
    {
      title: "J'ai vendu",
      value: `${pdfSafeAmount(report.jAiVendu)} F CFA`,
      formula: `Chiffre d'affaires (${report.nbVentes} vente${report.nbVentes > 1 ? 's' : ''})`,
      x: 14,
      y: 48,
      bg: [236, 253, 245] as [number, number, number],
      border: [16, 185, 129] as [number, number, number],
    },
    {
      title: 'Ma marge',
      value: `${pdfSafeAmount(report.maMarge)} F CFA`,
      formula: 'Total (prix de vente - coût de revient) x quantité',
      x: 108,
      y: 48,
      bg: [239, 246, 255] as [number, number, number],
      border: [59, 130, 246] as [number, number, number],
    },
    {
      title: 'Mon bénéfice net',
      value: `${pdfSafeAmount(report.beneficeNet)} F CFA`,
      formula: 'Marge - dépenses - achats de marchandises',
      x: 14,
      y: 86,
      bg: report.beneficeNet >= 0 ? ([238, 242, 255] as [number, number, number]) : ([254, 242, 242] as [number, number, number]),
      border: report.beneficeNet >= 0 ? ([99, 102, 241] as [number, number, number]) : ([239, 68, 68] as [number, number, number]),
    },
    {
      title: 'Argent en caisse',
      value: `${pdfSafeAmount(report.argentEnCaisse)} F CFA`,
      formula: 'Encaissements - dépenses - achats de marchandises',
      x: 108,
      y: 86,
      bg: [240, 253, 250] as [number, number, number],
      border: [20, 184, 166] as [number, number, number],
    },
  ];

  for (const b of boxes) {
    doc.setFillColor(...b.bg);
    doc.setDrawColor(...b.border);
    doc.setLineWidth(0.5);
    doc.roundedRect(b.x, b.y, 88, 30, 3, 3, 'FD');

    doc.setTextColor(55, 65, 81);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(b.title, b.x + 5, b.y + 8);

    doc.setTextColor(17, 24, 39);
    doc.setFontSize(15);
    doc.text(b.value, b.x + 5, b.y + 18);

    doc.setTextColor(107, 114, 128);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text(b.formula, b.x + 5, b.y + 25);
  }

  // Détails de la période + Stock actuel
  let y = 130;
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.line(14, y, 196, y);
  y += 10;

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Détails de la période & stock actuel', 14, y);
  y += 10;

  const detailRows: Array<[string, string, string]> = [
    ['Encaissements reçus', `${pdfSafeAmount(report.encaissements)} F CFA`, 'Ventes comptant + partie payée des crédits'],
    ['Dépenses de la période', `${pdfSafeAmount(report.depenses)} F CFA`, `${report.nbDepenses} dépense(s) simple(s)`],
    [
      'Achats de marchandises',
      `${pdfSafeAmount(report.achatsMarchandise)} F CFA`,
      `${report.nbAchatsMarchandise} achat(s) — sortie de caisse, non lié au stock`,
    ],
    [
      "Stock actuel (aujourd'hui)",
      `${pdfSafeAmount(report.stockActuelValeur)} F CFA`,
      `${report.stockActuelNbArticles} article(s) — photo d'aujourd'hui, indépendant de la période`,
    ],
  ];

  for (const [label, amount, note] of detailRows) {
    doc.setFillColor(249, 250, 251);
    doc.rect(14, y - 5, 182, 16, 'F');
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(label, 18, y + 1);
    doc.text(amount, 192, y + 1, { align: 'right' });
    doc.setTextColor(107, 114, 128);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(note, 18, y + 7);
    y += 20;
  }

  if (report.articlesSansCout.length > 0) {
    y += 4;
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(245, 158, 11);
    doc.roundedRect(14, y, 182, 18, 2, 2, 'FD');
    doc.setTextColor(146, 64, 14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Note : Articles vendus sans coût de revient (marge calculée avec coût = 0) :', 18, y + 6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const listText = report.articlesSansCout.slice(0, 8).join(', ') + (report.articlesSansCout.length > 8 ? '…' : '');
    doc.text(listText.substring(0, 105), 18, y + 12);
  }

  // Pied de page
  doc.setTextColor(156, 163, 175);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.text('Rapport généré avec EFA ACONTA — À transmettre à votre comptable', 105, 285, { align: 'center' });

  const safeStore = storeName.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 28) || 'Boutique';
  const datePart = new Date(report.generatedAtIso).toISOString().slice(0, 10);
  return {
    pdfDoc: doc,
    fileName: `SanteFinanciere-${safeStore}-${report.periode}-${datePart}.pdf`,
  };
}

export function downloadSanteFinancierePdf(report: SanteFinanciereReport, nomBoutique: string): string {
  const { pdfDoc, fileName } = generateSanteFinancierePdf(report, nomBoutique);
  pdfDoc.save(fileName);
  return fileName;
}
