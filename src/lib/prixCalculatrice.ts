import { parseDecimalInput, round2 } from './accord';

export type MargeMode = 'montant' | 'pourcentage';

export interface PrixCalculatriceInput {
  prixAchat?: string | number | null;
  douane?: string | number | null;
  transport?: string | number | null;
  emballage?: string | number | null;
  taxes?: string | number | null;
  manutention?: string | number | null;
  stockage?: string | number | null;
  autresFrais?: string | number | null;
  marge?: string | number | null;
  margeMode: MargeMode;
}

export interface PrixCalculatriceResult {
  prixAchat: number;
  douane: number;
  transport: number;
  emballage: number;
  taxes: number;
  manutention: number;
  stockage: number;
  autresFrais: number;
  coutTotalReel: number;
  prixVenteConseille: number;
  margeReelle: number;
}

function toNonNegative(raw?: string | number | null): number {
  const n = parseDecimalInput(raw as any);
  if (!Number.isFinite(n) || n < 0) return 0;
  return round2(n);
}

/**
 * Calcule en direct le coût total réel, le prix de vente conseillé et la marge réelle.
 * Toutes les cases sont optionnelles : une case vide compte simplement pour 0.
 */
export function computePrixCalculatrice(input: PrixCalculatriceInput): PrixCalculatriceResult {
  const prixAchat = toNonNegative(input.prixAchat);
  const douane = toNonNegative(input.douane);
  const transport = toNonNegative(input.transport);
  const emballage = toNonNegative(input.emballage);
  const taxes = toNonNegative(input.taxes);
  const manutention = toNonNegative(input.manutention);
  const stockage = toNonNegative(input.stockage);
  const autresFrais = toNonNegative(input.autresFrais);
  const margeInput = toNonNegative(input.marge);

  const coutTotalReel = round2(
    prixAchat +
      douane +
      transport +
      emballage +
      taxes +
      manutention +
      stockage +
      autresFrais
  );

  let prixVenteConseille = coutTotalReel;
  let margeReelle = 0;

  if (input.margeMode === 'pourcentage') {
    prixVenteConseille = round2(coutTotalReel * (1 + margeInput / 100));
    margeReelle = round2(prixVenteConseille - coutTotalReel);
  } else {
    prixVenteConseille = round2(coutTotalReel + margeInput);
    margeReelle = round2(margeInput);
  }

  return {
    prixAchat,
    douane,
    transport,
    emballage,
    taxes,
    manutention,
    stockage,
    autresFrais,
    coutTotalReel,
    prixVenteConseille,
    margeReelle,
  };
}

// ---------------------------------------------------------------------------
// PARTIE 1 : MODE CONTENEUR (calcul 100% local, optionnel, sans migration SQL)
// ---------------------------------------------------------------------------

export interface ConteneurInput {
  totalAchatConteneur?: string | number | null;
  totalDouane?: string | number | null;
  totalTransport?: string | number | null;
  totalTaxes?: string | number | null;
  totalManutention?: string | number | null;
  totalStockage?: string | number | null;
  totalAutresFrais?: string | number | null;
  valeurMonProduit?: string | number | null;
  nbPiecesMonProduit?: string | number | null;
}

export interface ConteneurResult {
  totalAchatConteneur: number;
  totalChargesConteneur: number;
  coefficient: number;
  canCompute: boolean;
  valeurDepasseTotal: boolean;
  // Part totale pour MON produit dans le conteneur
  partDouane: number;
  partTransport: number;
  partTaxes: number;
  partManutention: number;
  partStockage: number;
  partAutresFrais: number;
  // Montants par 1 article (à reporter dans la calculatrice simple)
  achatUnitaire: number;
  douaneUnitaire: number;
  transportUnitaire: number;
  taxesUnitaire: number;
  manutentionUnitaire: number;
  stockageUnitaire: number;
  autresFraisUnitaire: number;
  coutUnitaireEstime: number;
}

/**
 * Répartit automatiquement les charges d'un conteneur selon la part du produit.
 * Ne lève jamais d'erreur et ne retourne jamais NaN / Infinity.
 */
export function computeConteneurShare(input: ConteneurInput): ConteneurResult {
  const totalAchatConteneur = toNonNegative(input.totalAchatConteneur);
  const totalDouane = toNonNegative(input.totalDouane);
  const totalTransport = toNonNegative(input.totalTransport);
  const totalTaxes = toNonNegative(input.totalTaxes);
  const totalManutention = toNonNegative(input.totalManutention);
  const totalStockage = toNonNegative(input.totalStockage);
  const totalAutresFrais = toNonNegative(input.totalAutresFrais);
  const valeurMonProduit = toNonNegative(input.valeurMonProduit);
  const nbPiecesMonProduit = toNonNegative(input.nbPiecesMonProduit);

  const totalChargesConteneur = round2(
    totalDouane +
      totalTransport +
      totalTaxes +
      totalManutention +
      totalStockage +
      totalAutresFrais
  );

  const valeurDepasseTotal =
    totalAchatConteneur > 0 && valeurMonProduit > totalAchatConteneur;

  const canCompute = totalAchatConteneur > 0 && nbPiecesMonProduit > 0;

  if (!canCompute) {
    return {
      totalAchatConteneur,
      totalChargesConteneur,
      coefficient: totalAchatConteneur > 0
        ? round2((totalAchatConteneur + totalChargesConteneur) / totalAchatConteneur)
        : 0,
      canCompute: false,
      valeurDepasseTotal,
      partDouane: 0,
      partTransport: 0,
      partTaxes: 0,
      partManutention: 0,
      partStockage: 0,
      partAutresFrais: 0,
      achatUnitaire: 0,
      douaneUnitaire: 0,
      transportUnitaire: 0,
      taxesUnitaire: 0,
      manutentionUnitaire: 0,
      stockageUnitaire: 0,
      autresFraisUnitaire: 0,
      coutUnitaireEstime: 0,
    };
  }

  const coefficient = round2(
    (totalAchatConteneur + totalChargesConteneur) / totalAchatConteneur
  );
  const ratio = valeurMonProduit / totalAchatConteneur;

  const partDouane = round2(totalDouane * ratio);
  const partTransport = round2(totalTransport * ratio);
  const partTaxes = round2(totalTaxes * ratio);
  const partManutention = round2(totalManutention * ratio);
  const partStockage = round2(totalStockage * ratio);
  const partAutresFrais = round2(totalAutresFrais * ratio);

  const achatUnitaire = round2(valeurMonProduit / nbPiecesMonProduit);
  const douaneUnitaire = round2((totalDouane * ratio) / nbPiecesMonProduit);
  const transportUnitaire = round2((totalTransport * ratio) / nbPiecesMonProduit);
  const taxesUnitaire = round2((totalTaxes * ratio) / nbPiecesMonProduit);
  const manutentionUnitaire = round2((totalManutention * ratio) / nbPiecesMonProduit);
  const stockageUnitaire = round2((totalStockage * ratio) / nbPiecesMonProduit);
  const autresFraisUnitaire = round2((totalAutresFrais * ratio) / nbPiecesMonProduit);

  const coutUnitaireEstime = round2(
    achatUnitaire +
      douaneUnitaire +
      transportUnitaire +
      taxesUnitaire +
      manutentionUnitaire +
      stockageUnitaire +
      autresFraisUnitaire
  );

  return {
    totalAchatConteneur,
    totalChargesConteneur,
    coefficient,
    canCompute: true,
    valeurDepasseTotal,
    partDouane,
    partTransport,
    partTaxes,
    partManutention,
    partStockage,
    partAutresFrais,
    achatUnitaire,
    douaneUnitaire,
    transportUnitaire,
    taxesUnitaire,
    manutentionUnitaire,
    stockageUnitaire,
    autresFraisUnitaire,
    coutUnitaireEstime,
  };
}

// ---------------------------------------------------------------------------
// PARTIE 2 : MA MARGE VA PAYER QUOI ? (charges mensuelles mémorisées localement)
// ---------------------------------------------------------------------------

export interface ChargesMoisForm {
  loyerBoutique: string;
  loyerMaison: string;
  salaires: string;
  electriciteEau: string;
  transportFamille: string;
  autresCharges: string;
  ventesPrevues: string;
}

export const EMPTY_CHARGES_MOIS_FORM: ChargesMoisForm = {
  loyerBoutique: '',
  loyerMaison: '',
  salaires: '',
  electriciteEau: '',
  transportFamille: '',
  autresCharges: '',
  ventesPrevues: '',
};

export interface ChargesMargeInput {
  loyerBoutique?: string | number | null;
  loyerMaison?: string | number | null;
  salaires?: string | number | null;
  electriciteEau?: string | number | null;
  transportFamille?: string | number | null;
  autresCharges?: string | number | null;
  ventesPrevues?: string | number | null;
  coutTotalReel: number;
  margeReelle: number;
}

export type ChargesMargeStatus = 'no_charges' | 'no_ventes' | 'ready';
export type MargeComparaison = 'none' | 'below' | 'ok';

export interface ChargesMargeResult {
  totalChargesMois: number;
  ventesPrevues: number;
  status: ChargesMargeStatus;
  margeMinPct: number | null;
  margeProduitPct: number | null;
  comparaison: MargeComparaison;
  gainSur100Pieces: number;
}

/**
 * Compare la marge du produit en cours à la marge minimum nécessaire pour couvrir
 * les charges réelles du mois (aucun pourcentage figé, calculé selon le commerçant).
 */
export function computeChargesMarge(input: ChargesMargeInput): ChargesMargeResult {
  const totalChargesMois = round2(
    toNonNegative(input.loyerBoutique) +
      toNonNegative(input.loyerMaison) +
      toNonNegative(input.salaires) +
      toNonNegative(input.electriciteEau) +
      toNonNegative(input.transportFamille) +
      toNonNegative(input.autresCharges)
  );
  const ventesPrevues = toNonNegative(input.ventesPrevues);
  const cout = toNonNegative(input.coutTotalReel);
  const marge = toNonNegative(input.margeReelle);
  const gainSur100Pieces = round2(marge * 100);
  const margeProduitPct = cout > 0 ? round2((marge / cout) * 100) : null;

  if (totalChargesMois <= 0) {
    return {
      totalChargesMois,
      ventesPrevues,
      status: 'no_charges',
      margeMinPct: null,
      margeProduitPct,
      comparaison: 'none',
      gainSur100Pieces,
    };
  }

  if (ventesPrevues <= 0) {
    return {
      totalChargesMois,
      ventesPrevues,
      status: 'no_ventes',
      margeMinPct: null,
      margeProduitPct,
      comparaison: 'none',
      gainSur100Pieces,
    };
  }

  const margeMinPct = round2((totalChargesMois / ventesPrevues) * 100);
  let comparaison: MargeComparaison = 'none';
  if (margeProduitPct !== null) {
    comparaison = margeProduitPct + 1e-9 < margeMinPct ? 'below' : 'ok';
  }

  return {
    totalChargesMois,
    ventesPrevues,
    status: 'ready',
    margeMinPct,
    margeProduitPct,
    comparaison,
    gainSur100Pieces,
  };
}

export function getChargesStorageKey(boutiqueId?: string | null): string {
  const safeId = String(boutiqueId || 'default').trim() || 'default';
  return `efa_calc_charges_${safeId}`;
}

export function loadSavedChargesMois(boutiqueId?: string | null): ChargesMoisForm {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...EMPTY_CHARGES_MOIS_FORM };
    }
    const raw = window.localStorage.getItem(getChargesStorageKey(boutiqueId));
    if (!raw) return { ...EMPTY_CHARGES_MOIS_FORM };
    const parsed = JSON.parse(raw) as Partial<ChargesMoisForm>;
    return {
      loyerBoutique: typeof parsed.loyerBoutique === 'string' ? parsed.loyerBoutique : '',
      loyerMaison: typeof parsed.loyerMaison === 'string' ? parsed.loyerMaison : '',
      salaires: typeof parsed.salaires === 'string' ? parsed.salaires : '',
      electriciteEau: typeof parsed.electriciteEau === 'string' ? parsed.electriciteEau : '',
      transportFamille: typeof parsed.transportFamille === 'string' ? parsed.transportFamille : '',
      autresCharges: typeof parsed.autresCharges === 'string' ? parsed.autresCharges : '',
      ventesPrevues: typeof parsed.ventesPrevues === 'string' ? parsed.ventesPrevues : '',
    };
  } catch {
    return { ...EMPTY_CHARGES_MOIS_FORM };
  }
}

export function saveChargesMois(
  boutiqueId: string | null | undefined,
  form: ChargesMoisForm
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(getChargesStorageKey(boutiqueId), JSON.stringify(form));
  } catch {
    // Stockage local indisponible (mode privé / quota) : ne bloque jamais la calculatrice
  }
}
