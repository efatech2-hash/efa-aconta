import { formatMontantExactFr, round2 } from './accord';

export interface CaisseDepenseCheckResult {
  allowed: boolean;
  soldeActuel: number;
  depenseDemandee: number;
  manque: number;
  nouveauSolde: number;
  message?: string;
}

/**
 * Détecte une ligne de transaction correspondant à un Apport Patron (entrée de caisse, PAS une vente).
 */
export function isApportPatronRecord(
  record?: { type?: string | null; produit_id?: string | null } | null
): boolean {
  if (!record) return false;
  const txType = String(record.type || '').trim().toLowerCase();
  const prodId = String(record.produit_id || '').trim().toLowerCase();
  return txType === 'apport_patron' || prodId === 'apport_patron';
}

/**
 * Détecte toute transaction non-vente (dépense, remboursement crédit, apport patron).
 */
export function isNonSaleTransaction(
  record?: { type?: string | null; produit_id?: string | null } | null
): boolean {
  if (!record) return false;
  const txType = String(record.type || '').trim().toLowerCase();
  const prodId = String(record.produit_id || '').trim().toLowerCase();
  return (
    txType === 'depense' ||
    txType === 'remboursement_credit' ||
    txType === 'apport_patron' ||
    prodId === 'depense' ||
    prodId === 'remboursement_credit' ||
    prodId === 'apport_patron'
  );
}

/**
 * Formate un montant F CFA avec séparateur français (ex: 10 000F ou 10 000,5F).
 */
export function formatCaisseFcfa(amount: number): string {
  return `${formatMontantExactFr(amount)}F`;
}

/**
 * Règle stricte anti-caisse négative :
 * - Si depenseDemandee > soldeActuel => BLOQUÉ avec message clair en français.
 * - Si depenseDemandee <= soldeActuel => AUTORISÉ, nouveauSolde >= 0 exact.
 * NE S'APPLIQUE JAMAIS AUX VENTES (une vente ajoute toujours de l'argent).
 */
export function checkCaissePourDepense(
  soldeActuel: number,
  depenseDemandee: number
): CaisseDepenseCheckResult {
  const solde = Math.max(0, round2(Number(soldeActuel) || 0));
  const montant = round2(Number(depenseDemandee) || 0);

  if (!Number.isFinite(montant) || montant <= 0) {
    return {
      allowed: false,
      soldeActuel: solde,
      depenseDemandee: 0,
      manque: 0,
      nouveauSolde: solde,
      message: 'Indique un montant de dépense valide.',
    };
  }

  if (montant > solde + 1e-9) {
    const manque = round2(montant - solde);
    return {
      allowed: false,
      soldeActuel: solde,
      depenseDemandee: montant,
      manque,
      nouveauSolde: solde,
      message: [
        'Caisse insuffisante.',
        `Solde actuel : ${formatCaisseFcfa(solde)}`,
        `Dépense demandée : ${formatCaisseFcfa(montant)}`,
        `Il manque : ${formatCaisseFcfa(manque)}`,
        "Réduisez la dépense ou ajoutez de l'argent dans la caisse.",
      ].join('\n'),
    };
  }

  const nouveauSolde = Math.max(0, round2(solde - montant));
  return {
    allowed: true,
    soldeActuel: solde,
    depenseDemandee: montant,
    manque: 0,
    nouveauSolde,
  };
}

/**
 * Détecte une ligne de la table `depenses` correspondant à un Achat de Marchandise
 * (catégorie séparée des dépenses simples et des ventes).
 */
export function isAchatMarchandiseRecord(
  record?: { type?: string | null } | null
): boolean {
  if (!record) return false;
  return String(record.type || '').trim().toLowerCase() === 'achat_marchandise';
}

/**
 * Vérifie si une date ISO est dans les 24 dernières heures (ou aujourd'hui).
 */
export function isWithinLast24Hours(
  dateInput?: string | Date | null,
  now: Date = new Date()
): boolean {
  if (!dateInput) return false;
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return false;
  const diffMs = now.getTime() - d.getTime();
  return diffMs <= 24 * 60 * 60 * 1000 && diffMs >= -5 * 60 * 1000;
}

const LOME_YM_FORMATTER = new Intl.DateTimeFormat('fr-CA', {
  timeZone: 'Africa/Lome',
  year: 'numeric',
  month: '2-digit',
});

/**
 * Vérifie si une date ISO appartient au mois civil courant (fuseau Africa/Lome).
 */
export function isInCurrentMonthLome(
  dateInput?: string | Date | null,
  now: Date = new Date()
): boolean {
  if (!dateInput) return false;
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return false;
  try {
    return LOME_YM_FORMATTER.format(d) === LOME_YM_FORMATTER.format(now);
  } catch {
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }
}
