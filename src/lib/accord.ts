import type { Genre, Role } from './types';

export interface Accords {
  titrePatron: string; // 'Patronne' | 'Patron'
  titreVendeur: string; // 'Vendeuse' | 'Vendeur'
  roleAccorde: (role: Role) => string;
  bienvenue: string; // 'Bienvenue Patronne' | 'Bienvenue Patron'
  connecte: string; // 'Connectée' | 'Connecté'
  venduAccord: string; // 'vendue' | 'vendu'
  enregistreAccord: string; // 'enregistrée' | 'enregistré'
  inviteAccord: string; // 'invitée' | 'invité'
  abonneAccord: string; // 'abonnée' | 'abonné'
  pronom: string; // 'elle' | 'il'
  article: string; // 'la' | 'le'
}

export function getAccord(genre: Genre = 'femme'): Accords {
  const isFemme = genre === 'femme';
  return {
    titrePatron: isFemme ? 'Patronne' : 'Patron',
    titreVendeur: isFemme ? 'Vendeuse' : 'Vendeur',
    roleAccorde: (role: Role) => {
      if (role === 'patron') return isFemme ? 'Patronne' : 'Patron';
      const normalized = normalizeEmployeRole(role);
      if (normalized === 'gerant') return isFemme ? 'Gérante' : 'Gérant';
      if (normalized === 'caissier') return isFemme ? 'Caissière' : 'Caissier';
      return isFemme ? 'Vendeuse' : 'Vendeur';
    },
    bienvenue: isFemme ? 'Bienvenue Patronne' : 'Bienvenue Patron',
    connecte: isFemme ? 'Connectée' : 'Connecté',
    venduAccord: isFemme ? 'vendue' : 'vendu',
    enregistreAccord: isFemme ? 'enregistrée' : 'enregistré',
    inviteAccord: isFemme ? 'invitée' : 'invité',
    abonneAccord: isFemme ? 'abonnée' : 'abonné',
    pronom: isFemme ? 'elle' : 'il',
    article: isFemme ? 'la' : 'le',
  };
}

/**
 * Normalise le rôle employé stocké en base :
 * 'gerant' / 'gérant' / 'gerante' / 'gérante' -> 'gerant'
 * 'caissier' / 'caissière' / 'caissiere' -> 'caissier'
 * Tout autre rôle ou vide -> 'vendeur' (rétrocompatibilité employés existants)
 */
export function normalizeEmployeRole(role?: string | null): 'gerant' | 'caissier' | 'vendeur' {
  const norm = String(role || '')
    .trim()
    .toLowerCase();
  if (norm === 'gerant' || norm === 'gérant' || norm === 'gerante' || norm === 'gérante') {
    return 'gerant';
  }
  if (norm === 'caissier' || norm === 'caissière' || norm === 'caissiere') {
    return 'caissier';
  }
  return 'vendeur';
}

/**
 * Libellé automatique selon Genre + Rôle :
 * Homme + Gérant = Gérant     | Femme + Gérant = Gérante
 * Homme + Caissier = Caissier | Femme + Caissier = Caissière
 * Homme + Vendeur = Vendeur   | Femme + Vendeur = Vendeuse
 */
export function getEmployeRoleLabel(role?: string | null, genre: Genre = 'femme'): string {
  const isFemme = genre === 'femme';
  const normalized = normalizeEmployeRole(role);
  if (normalized === 'gerant') {
    return isFemme ? 'Gérante' : 'Gérant';
  }
  if (normalized === 'caissier') {
    return isFemme ? 'Caissière' : 'Caissier';
  }
  return isFemme ? 'Vendeuse' : 'Vendeur';
}

export function isCaissierRole(role?: string | null): boolean {
  if (!role) return false;
  return normalizeEmployeRole(role) === 'caissier';
}

export function isGerantRole(role?: string | null): boolean {
  if (!role) return false;
  return normalizeEmployeRole(role) === 'gerant';
}

/**
 * Nettoie uniquement les artefacts flottants IEEE-754 (ex: 0.30000000000000004 -> 0.3)
 * à 2 décimales maximum. N'arrondit JAMAIS à l'entier.
 */
export function round2(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Parse une saisie décimale française ou anglaise (ex: "0,5" ou "0.5" -> 0.5).
 * Retourne NaN si vide ou invalide.
 */
export function parseDecimalInput(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (cleaned === '' || cleaned === '.') return NaN;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Affiche une quantité en français avec virgule si décimale (ex: 10 -> "10", 9.5 -> "9,5", 0.25 -> "0,25").
 */
export function formatQtyFr(value: number | string | null | undefined): string {
  const n = round2(Number(value) || 0);
  if (Number.isInteger(n)) return String(n);
  return n
    .toFixed(2)
    .replace(/0+$/, '')
    .replace(/\.$/, '')
    .replace('.', ',');
}

/**
 * Affiche un montant F CFA exact :
 * - si entier : "10 000"
 * - si décimal : "10 000,5" ou "10 000,25" (jamais arrondi à l'entier)
 */
export function formatMontantExactFr(value: number | string | null | undefined): string {
  const n = round2(Number(value) || 0);
  const hasDecimals = Math.abs(n - Math.trunc(n)) > 1e-6;
  return n.toLocaleString('fr-FR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  });
}

/**
 * Détermine si le prix de gros s'applique automatiquement pour une quantité donnée.
 */
export function getEffectiveUnitPrice(
  product: { prix_vente: number; seuil_gros?: number | null; prix_gros?: number | null },
  qty: number
): { unitPrice: number; isWholesale: boolean } {
  const basePrice = round2(Number(product.prix_vente) || 0);
  const threshold = Number(product.seuil_gros);
  const wholesalePrice = Number(product.prix_gros);
  const cleanQty = round2(Number(qty) || 0);

  if (
    Number.isFinite(threshold) &&
    threshold > 0 &&
    Number.isFinite(wholesalePrice) &&
    wholesalePrice > 0 &&
    cleanQty + 1e-9 >= threshold
  ) {
    return { unitPrice: round2(wholesalePrice), isWholesale: true };
  }
  return { unitPrice: basePrice, isWholesale: false };
}

export interface FractionPriceFields {
  prix_075?: number | null;
  prix_05?: number | null;
  prix_025?: number | null;
}

export type FractionLabel = '0,75' | '0,5' | '0,25';

export function normalizeOptionalPositivePrice(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = typeof raw === 'number' ? raw : parseDecimalInput(String(raw));
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return round2(parsed);
}

/**
 * Retourne le prix total fixé si la quantité correspond EXACTEMENT à 0,75 / 0,5 / 0,25
 * et si le commerçant a renseigné ce prix dans Avancé.
 */
export function getFractionPriceInfo(
  product: FractionPriceFields,
  qty: number
): {
  isFractionPrice: boolean;
  fractionPrice: number | null;
  fractionLabel: FractionLabel | null;
  field: keyof FractionPriceFields | null;
} {
  const cleanQty = round2(Number(qty) || 0);
  if (Math.abs(cleanQty - 0.75) < 1e-6) {
    const p = normalizeOptionalPositivePrice(product.prix_075);
    if (p !== null) {
      return { isFractionPrice: true, fractionPrice: p, fractionLabel: '0,75', field: 'prix_075' };
    }
  } else if (Math.abs(cleanQty - 0.5) < 1e-6) {
    const p = normalizeOptionalPositivePrice(product.prix_05);
    if (p !== null) {
      return { isFractionPrice: true, fractionPrice: p, fractionLabel: '0,5', field: 'prix_05' };
    }
  } else if (Math.abs(cleanQty - 0.25) < 1e-6) {
    const p = normalizeOptionalPositivePrice(product.prix_025);
    if (p !== null) {
      return { isFractionPrice: true, fractionPrice: p, fractionLabel: '0,25', field: 'prix_025' };
    }
  }
  return { isFractionPrice: false, fractionPrice: null, fractionLabel: null, field: null };
}

/**
 * Calcule le prix effectif d'une ligne de vente :
 * 1. Si quantité exacte 0,75 / 0,5 / 0,25 ET prix fraction fixé -> applique ce prix TOTAL exact.
 * 2. Sinon -> calcule exactement comme avant (prix de gros ou prix normal).
 */
export function getEffectiveLinePricing(
  product: {
    prix_vente: number;
    seuil_gros?: number | null;
    prix_gros?: number | null;
    prix_075?: number | null;
    prix_05?: number | null;
    prix_025?: number | null;
  },
  qty: number
): {
  unitPrice: number;
  lineTotal: number;
  isWholesale: boolean;
  isFractionPrice: boolean;
  fractionPrice: number | null;
  fractionLabel: FractionLabel | null;
} {
  const cleanQty = round2(Number(qty) || 0);
  const fraction = getFractionPriceInfo(product, cleanQty);
  if (fraction.isFractionPrice && fraction.fractionPrice !== null && cleanQty > 0) {
    return {
      unitPrice: round2(fraction.fractionPrice / cleanQty),
      lineTotal: fraction.fractionPrice,
      isWholesale: false,
      isFractionPrice: true,
      fractionPrice: fraction.fractionPrice,
      fractionLabel: fraction.fractionLabel,
    };
  }
  const { unitPrice, isWholesale } = getEffectiveUnitPrice(product, cleanQty);
  return {
    unitPrice,
    lineTotal: round2(cleanQty * unitPrice),
    isWholesale,
    isFractionPrice: false,
    fractionPrice: null,
    fractionLabel: null,
  };
}

/**
 * Construit les messages d'audit lisibles quand le Patron / Gérant modifie un prix par fraction.
 * Exemple : "Prix 0,5 modifié : 5000 -> 5500"
 */
export function buildFractionPriceAuditChanges(
  oldPrices: FractionPriceFields,
  newPrices: FractionPriceFields
): string[] {
  const defs: Array<{ key: keyof FractionPriceFields; label: FractionLabel }> = [
    { key: 'prix_075', label: '0,75' },
    { key: 'prix_05', label: '0,5' },
    { key: 'prix_025', label: '0,25' },
  ];
  const changes: string[] = [];
  for (const { key, label } of defs) {
    const oldVal = normalizeOptionalPositivePrice(oldPrices[key]);
    const newVal = normalizeOptionalPositivePrice(newPrices[key]);
    if (oldVal !== newVal) {
      const oldTxt = oldVal !== null ? String(oldVal) : 'Non défini';
      const newTxt = newVal !== null ? String(newVal) : 'Supprimé';
      changes.push(`Prix ${label} modifié : ${oldTxt} -> ${newTxt}`);
    }
  }
  return changes;
}


