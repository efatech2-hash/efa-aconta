/**
 * EFA ACONTA - LISTES BLANCHES (WHITELIST) ANTI MASS ASSIGNMENT
 * Définit strictement quels champs chaque rôle peut envoyer sur chaque table.
 * Tout champ non autorisé (ex: role='patron', is_admin, boutique_id, solde) est filtré ou refusé.
 */

export type WhitelistRole = 'patron' | 'gerant' | 'caissier' | 'vendeur';

export const FORBIDDEN_EMPLOYEE_MUTATION_FIELDS = [
  'role',
  'boutique_id',
  'patron_id',
  'solde',
  'solde_caisse',
  'benefice',
  'is_admin',
  'subscription',
  'subscription_status',
  'current_plan',
  'forfait',
  'pro_expires_at',
  'max_boutiques',
  'autoriser_negociation',
] as const;

export const TABLE_FIELD_WHITELIST: Record<
  | 'employes'
  | 'produits'
  | 'ventes'
  | 'depenses'
  | 'presences'
  | 'audit_logs'
  | 'fournisseurs'
  | 'fournisseur_lignes'
  | 'fournisseur_remboursements',
  Partial<Record<WhitelistRole, readonly string[]>>
> = {
  employes: {
    patron: [
      'id',
      'boutique_id',
      'patron_id',
      'nom',
      'telephone',
      'phone_country',
      'phone_number',
      'phone_full',
      'pin_hash',
      'pin_code',
      'code_pin',
      'status',
      'is_active',
      'is_blocked',
      'is_deleted',
      'genre',
      'photo_url',
      'role',
      'autoriser_negociation',
      'heure_arrivee_normale',
      'subscription_status',
      'created_at',
    ],
    // Un employé (Gérant, Caissier, Vendeur) ne peut JAMAIS modifier la table employes
    gerant: [],
    caissier: [],
    vendeur: [],
  },
  produits: {
    patron: [
      'id',
      'boutique_id',
      'patron_id',
      'nom',
      'photo_url',
      'prix_achat',
      'prix_vente',
      'stock_qte',
      'seuil_alerte',
      'seuil_gros',
      'prix_gros',
      'prix_075',
      'prix_05',
      'prix_025',
      'categorie',
      'code_barre',
      'en_magasin',
      'status',
      'is_deleted',
      'created_at',
    ],
    gerant: [
      'id',
      'boutique_id',
      'patron_id',
      'nom',
      'photo_url',
      'prix_achat',
      'prix_vente',
      'stock_qte',
      'seuil_alerte',
      'seuil_gros',
      'prix_gros',
      'prix_075',
      'prix_05',
      'prix_025',
      'categorie',
      'code_barre',
      'en_magasin',
      'status',
      'is_deleted',
      'created_at',
    ],
    caissier: [],
    vendeur: [],
  },
  ventes: {
    patron: [
      'id', 'boutique_id', 'ticket_id', 'patron_id', 'produit_id', 'produit_nom',
      'qte', 'montant_total', 'client_nom', 'est_credit', 'reste_a_payer',
      'vendu_par_id', 'employee_id', 'vendu_par_nom', 'vendu_par_genre',
      'date', 'status', 'is_deleted', 'type',
    ],
    gerant: [
      'id', 'boutique_id', 'ticket_id', 'patron_id', 'produit_id', 'produit_nom',
      'qte', 'montant_total', 'client_nom', 'est_credit', 'reste_a_payer',
      'vendu_par_id', 'employee_id', 'vendu_par_nom', 'vendu_par_genre',
      'date', 'type',
    ],
    caissier: [
      'id', 'boutique_id', 'ticket_id', 'patron_id', 'produit_id', 'produit_nom',
      'qte', 'montant_total', 'client_nom', 'est_credit', 'reste_a_payer',
      'vendu_par_id', 'employee_id', 'vendu_par_nom', 'vendu_par_genre',
      'date', 'type',
    ],
    vendeur: [
      'id', 'boutique_id', 'ticket_id', 'patron_id', 'produit_id', 'produit_nom',
      'qte', 'montant_total', 'client_nom', 'est_credit', 'reste_a_payer',
      'vendu_par_id', 'employee_id', 'vendu_par_nom', 'vendu_par_genre',
      'date', 'type',
    ],
  },
  depenses: {
    patron: ['id', 'boutique_id', 'patron_id', 'type', 'montant', 'description', 'cree_par', 'date'],
    gerant: ['id', 'boutique_id', 'patron_id', 'type', 'montant', 'description', 'cree_par', 'date'],
    caissier: ['id', 'boutique_id', 'patron_id', 'type', 'montant', 'description', 'cree_par', 'date'],
    vendeur: [],
  },
  presences: {
    patron: [
      'id', 'patron_id', 'boutique_id', 'employe_id', 'employe_nom',
      'date', 'heure_arrivee', 'heure_depart', 'heures_travaillees',
      'statut', 'corrige_par_patron', 'created_at', 'updated_at',
    ],
    gerant: ['id', 'patron_id', 'boutique_id', 'employe_id', 'employe_nom', 'date', 'heure_arrivee', 'heure_depart', 'heures_travaillees', 'statut', 'created_at', 'updated_at'],
    caissier: ['id', 'patron_id', 'boutique_id', 'employe_id', 'employe_nom', 'date', 'heure_arrivee', 'heure_depart', 'heures_travaillees', 'statut', 'created_at', 'updated_at'],
    vendeur: ['id', 'patron_id', 'boutique_id', 'employe_id', 'employe_nom', 'date', 'heure_arrivee', 'heure_depart', 'heures_travaillees', 'statut', 'created_at', 'updated_at'],
  },
  audit_logs: {
    patron: ['id', 'boutique_id', 'patron_id', 'employe_id', 'employe_nom', 'employe_role', 'action', 'details', 'montant', 'created_at'],
    gerant: ['id', 'boutique_id', 'patron_id', 'employe_id', 'employe_nom', 'employe_role', 'action', 'details', 'montant', 'created_at'],
    caissier: ['id', 'boutique_id', 'patron_id', 'employe_id', 'employe_nom', 'employe_role', 'action', 'details', 'montant', 'created_at'],
    vendeur: ['id', 'boutique_id', 'patron_id', 'employe_id', 'employe_nom', 'employe_role', 'action', 'details', 'montant', 'created_at'],
  },
  fournisseurs: {
    patron: ['id', 'boutique_id', 'patron_id', 'nom', 'telephone', 'created_at', 'updated_at'],
    gerant: ['id', 'boutique_id', 'patron_id', 'nom', 'telephone', 'created_at', 'updated_at'],
    caissier: [],
    vendeur: [],
  },
  fournisseur_lignes: {
    patron: ['id', 'fournisseur_id', 'boutique_id', 'patron_id', 'nom_produit', 'quantite', 'prix_unitaire', 'created_at', 'updated_at'],
    gerant: ['id', 'fournisseur_id', 'boutique_id', 'patron_id', 'nom_produit', 'quantite', 'prix_unitaire', 'created_at', 'updated_at'],
    caissier: [],
    vendeur: [],
  },
  fournisseur_remboursements: {
    patron: ['id', 'fournisseur_id', 'boutique_id', 'patron_id', 'montant', 'date', 'note', 'created_at'],
    gerant: ['id', 'fournisseur_id', 'boutique_id', 'patron_id', 'montant', 'date', 'note', 'created_at'],
    caissier: [],
    vendeur: [],
  },
};

export function normalizeWhitelistRole(role?: string | null): WhitelistRole {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'patron') return 'patron';
  if (r === 'gerant' || r === 'gérant' || r === 'gerante' || r === 'gérante') return 'gerant';
  if (r === 'caissier' || r === 'caissière' || r === 'caissiere') return 'caissier';
  return 'vendeur';
}

/**
 * Filtre un objet selon la whitelist stricte (table + rôle).
 * Supprime automatiquement tout champ non autorisé.
 */
export function sanitizePayloadForRole(
  table: keyof typeof TABLE_FIELD_WHITELIST,
  role: string | null | undefined,
  payload: Record<string, any>,
  mode: 'insert' | 'update' = 'update'
): Record<string, any> {
  const normRole = normalizeWhitelistRole(role);
  const allowed = TABLE_FIELD_WHITELIST[table]?.[normRole] || [];
  const allowedSet = new Set(allowed);
  const clean: Record<string, any> = {};

  for (const [key, value] of Object.entries(payload)) {
    if (normRole !== 'patron' && mode === 'update' && (key === 'boutique_id' || key === 'patron_id')) {
      continue;
    }
    if (allowedSet.has(key)) {
      clean[key] = value;
    }
  }
  return clean;
}

/**
 * Détecte si un non-Patron tente d'envoyer un champ sensible interdit (Mass Assignment).
 */
export function detectForbiddenFieldsForNonPatron(
  role: string | null | undefined,
  payload: Record<string, any>
): string[] {
  if (normalizeWhitelistRole(role) === 'patron') return [];
  const forbiddenSet = new Set<string>(FORBIDDEN_EMPLOYEE_MUTATION_FIELDS);
  return Object.keys(payload).filter((key) => forbiddenSet.has(key));
}
