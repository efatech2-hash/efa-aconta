import type { Produit, Vente } from './types';
import { getOptimizedProductImageUrl } from './imageUtils';

export type TopSellingPeriod = 'today' | 'week' | 'month';

export interface TopSellingItem {
  key: string;
  produit_id: string;
  produit_nom: string;
  photo_url: string;
  totalQte: number;
  totalMontant: number;
}

const LOME_DATE_FORMATTER = new Intl.DateTimeFormat('fr-CA', {
  timeZone: 'Africa/Lome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Retourne YYYY-MM-DD dans le fuseau horaire officiel de Lomé (UTC+0).
 */
export function formatDateInLome(dateInput: Date | string): string | null {
  try {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) return null;
    return LOME_DATE_FORMATTER.format(d);
  } catch {
    return null;
  }
}

function getMondayAndSundayLome(now: Date): { mondayStr: string; sundayStr: string; todayStr: string } {
  const todayStr = formatDateInLome(now) || LOME_DATE_FORMATTER.format(new Date());
  const [y, m, d] = todayStr.split('-').map((n) => parseInt(n, 10));
  const utcDay = new Date(Date.UTC(y, m - 1, d));
  const weekday = utcDay.getUTCDay(); // 0 = dim, 1 = lun, ..., 6 = sam
  const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
  const monday = new Date(utcDay.getTime() + diffToMonday * 86400000);
  const sunday = new Date(monday.getTime() + 6 * 86400000);
  return {
    mondayStr: monday.toISOString().slice(0, 10),
    sundayStr: sunday.toISOString().slice(0, 10),
    todayStr,
  };
}

/**
 * Filtre les ventes actives selon la période choisie (Aujourd'hui / Cette semaine / Ce mois)
 * en respectant le fuseau horaire Africa/Lome.
 */
export function filterVentesByPeriod(
  ventes: Vente[],
  period: TopSellingPeriod,
  now: Date = new Date()
): Vente[] {
  const { mondayStr, sundayStr, todayStr } = getMondayAndSundayLome(now);
  const currentMonthPrefix = todayStr.slice(0, 7); // YYYY-MM

  return ventes.filter((v) => {
    if (!v || v.status === 'supprimée' || (v as any).is_deleted) return false;
    const txType = String((v as any).type || '').toLowerCase();
    const prodId = String(v.produit_id || '').toLowerCase();
    if (
      txType === 'depense' ||
      txType === 'remboursement_credit' ||
      prodId === 'depense' ||
      prodId === 'remboursement_credit'
    ) {
      return false;
    }
    const saleLomeDate = formatDateInLome(v.date);
    if (!saleLomeDate) return false;

    if (period === 'today') {
      return saleLomeDate === todayStr;
    }
    if (period === 'week') {
      return saleLomeDate >= mondayStr && saleLomeDate <= sundayStr;
    }
    // 'month'
    return saleLomeDate.slice(0, 7) === currentMonthPrefix;
  });
}

/**
 * Calcule le Top 5 des articles les plus vendus sur la période sélectionnée,
 * trié par quantité vendue décroissante (puis montant total décroissant).
 */
export function computeTopSellingProducts(
  ventes: Vente[],
  products: Produit[],
  period: TopSellingPeriod,
  limit = 5,
  now: Date = new Date()
): TopSellingItem[] {
  const scopedVentes = filterVentesByPeriod(ventes, period, now);
  if (scopedVentes.length === 0) return [];

  const prodById = new Map<string, Produit>();
  const prodByName = new Map<string, Produit>();
  for (const p of products) {
    if (p.id) prodById.set(p.id, p);
    if (p.nom) prodByName.set(p.nom.trim().toLowerCase(), p);
  }

  const aggregated = new Map<string, TopSellingItem>();

  for (const v of scopedVentes) {
    const rawName = (v.produit_nom || '').trim();
    const normName = rawName.toLowerCase();
    const pid = (v.produit_id || '').trim();
    const matchedProd =
      (pid ? prodById.get(pid) : undefined) ||
      (normName ? prodByName.get(normName) : undefined);

    const key = pid || `name:${normName || v.id}`;
    const qty = Math.max(0, Number(v.qte) || 0);
    const montant = Math.max(0, Number(v.montant_total) || 0);

    const existing = aggregated.get(key);
    if (existing) {
      existing.totalQte += qty;
      existing.totalMontant += montant;
      if (!existing.produit_nom && (matchedProd?.nom || rawName)) {
        existing.produit_nom = matchedProd?.nom || rawName;
      }
    } else {
      aggregated.set(key, {
        key,
        produit_id: pid || matchedProd?.id || '',
        produit_nom: matchedProd?.nom || rawName || 'Article',
        photo_url: getOptimizedProductImageUrl(matchedProd?.photo_url, 200),
        totalQte: qty,
        totalMontant: montant,
      });
    }
  }

  return Array.from(aggregated.values())
    .filter((item) => item.totalQte > 0)
    .sort((a, b) => {
      if (b.totalQte !== a.totalQte) return b.totalQte - a.totalQte;
      return b.totalMontant - a.totalMontant;
    })
    .slice(0, limit);
}
