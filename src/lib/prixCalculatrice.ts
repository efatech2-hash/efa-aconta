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
