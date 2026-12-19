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

