export type Role = 'patron' | 'vendeuse' | 'vendeur' | 'caissier' | 'gerant';
export type EmployeRole = 'caissier' | 'vendeur' | 'gerant';
export type Genre = 'femme' | 'homme';
export type SubscriptionStatus = 'trial' | 'free' | 'populaire' | 'populaire_avance' | 'pro' | 'expired';

export interface CurrentUser {
  id: string;
  nom: string;
  prenom?: string;
  role: Role;
  genre: Genre;
  photo_url?: string;
  autoriser_negociation?: boolean;
  heure_arrivee_normale?: string;
}

export interface Patron {
  id: string;
  nom: string;
  telephone: string;
  phone_country?: string;
  phone_number?: string;
  phone_full?: string;
  nom_boutique: string;
  pin_hash: string;
  pin_code?: string; // code PIN personnel du patron
  code_pin?: string; // code PIN / mot de passe colonne Supabase
  mot_de_passe?: string; // mot de passe synchro
  photo_url?: string;
  photo_profil?: string;
  photo_devanture?: string;
  adresse?: string;
  genre: Genre;
  role: 'patron';
  abonnement_expire: string; // ISO date string
  trial_start_date?: string;
  trial_end_date?: string;
  subscription_status?: SubscriptionStatus;
  current_plan?: SubscriptionStatus; // Forfait actuel: 'free' | 'trial' | 'populaire' | 'populaire_avance' | 'pro' | 'expired'
  subscription_end_date?: string;
  fin_abonnement?: string;
  forfait?: string;
  status?: string;
  statut?: string;
  is_active?: boolean;
  email?: string;
  referral_code?: string; // code unique ex: EFA-X7Y2Z
  code_parrainage?: string; // colonne SQL patrons.code_parrainage
  referred_by?: string | null; // code du parrain
  referral_bonus_given?: boolean; // bonus donné 1 seule fois par filleul
  has_paid_annuel?: boolean; // si filleul a payé 1 an
  referrals_count?: number; // nombre de filleuls ayant payé 1 an
  bonus_days_earned?: number; // total jours bonus gagnés (+60j / filleul 1 an)
  auto_logout_after_action?: boolean; // default true
  isProActive?: boolean; // abonnement Pro actif (6 mois ou 12 mois)
  proExpiresAt?: string | null; // date expiration Pro
  parentId?: string | null; // null = boutique principale, ID = boutique parente
  type?: 'MAIN' | 'SUB'; // MAIN = boutique principale, SUB = sous-boutique
  maxBoutiques?: number; // max boutiques permises (1 Populaire, 2 Populaire Avancé, 4 Pro)
  ownerId?: string; // ID du patron propriétaire
  patron_id?: string; // ID du patron principal en base
  isSubOfPro?: boolean; // Boutique 2 ou 3 rattachée à un compte PRO
  subBadgeText?: string; // "PRO - Incluse dans Principale"
  solde?: number; // Solde net caisse persistant Supabase
  date_inscription?: string; // Date d'inscription du patron principal (calcul 21 jours essai)
  created_at: string;
}

export interface ReferralLogRecord {
  id: string;
  parrain_id: string;
  filleul_id: string;
  filleul_plan: string;
  bonus_days: number;
  created_at: string;
  is_annual: boolean;
}

export interface Employe {
  id: string;
  boutique_id?: string; // ID de la boutique active à laquelle appartient l'employé
  patron_id: string;
  nom: string;
  prenom?: string;
  telephone: string;
  phone_country?: string;
  phone_number?: string;
  phone_full?: string;
  pin_hash: string;
  pin_code?: string; // Correction 1: code PIN visible par le patron
  code_pin?: string; // Supabase code_pin colonne
  status?: 'active' | 'blocked' | 'deleted'; // Correction 1: statut blocage
  is_active?: boolean; // Correction 1: actif/inactif
  is_blocked?: boolean; // Patron a bloqué cet employé
  is_deleted?: boolean; // Employé supprimé
  genre: Genre;
  photo_url?: string;
  role: 'vendeuse' | 'vendeur' | 'caissier' | 'gerant';
  autoriser_negociation?: boolean; // Patron autorise la négociation du prix dans le panier (défaut false)
  heure_arrivee_normale?: string; // Ex: "08:00" (défaut "08:00") pour calcul du retard
  subscription_status?: SubscriptionStatus; // Suit automatiquement l'abonnement du patron
  created_at: string;
}

export interface Produit {
  id: string;
  boutique_id?: string; // ID de la boutique active à laquelle appartient l'article
  patron_id: string;
  nom: string;
  photo_url: string;
  prix_achat: number;
  prix_vente: number;
  stock_qte: number;
  seuil_alerte: number; // Correction 2: seuil alerte stock bas ajustable, default 5
  seuil_gros?: number | null; // Quantité à partir de laquelle le prix de gros s'applique automatiquement
  prix_gros?: number | null; // Prix unitaire de gros
  prix_075?: number | null; // Prix total fixé (optionnel) pour exactement 0,75 unité
  prix_05?: number | null; // Prix total fixé (optionnel) pour exactement 0,5 unité
  prix_025?: number | null; // Prix total fixé (optionnel) pour exactement 0,25 unité
  categorie?: string; // Correction 5: catégorie article
  code_barre?: string | null; // Optionnel: code-barres / QR produit
  en_magasin?: boolean; // Mod 11: true = en réserve/magasin (invisible dans Vendre, compte dans le quota)
  is_exemple?: boolean; // Marqueur pour produits de démonstration
  status?: 'active' | 'deleted' | string;
  is_deleted?: boolean;
  synced?: boolean;
  created_at: string;
}

export interface VenteItem {
  id: string;
  produit_id: string;
  produit_nom: string;
  qte: number;
  prix_unitaire_negocie: number;
  sous_total: number;
}

export interface Vente {
  id: string;
  boutique_id?: string;
  ticket_id?: string;
  patron_id: string;
  produit_id: string;
  produit_nom: string;
  qte: number;
  montant_total: number;
  client_nom?: string;
  est_credit: boolean;
  reste_a_payer: number;
  vendu_par_id: string;
  employee_id?: string | null;
  vendu_par_nom: string;
  vendu_par_genre?: Genre;
  date: string;
  status?: 'active' | 'supprimée';
  is_deleted?: boolean;
  type?: string;
  synced: boolean;
  items?: VenteItem[]; // Correction 7: Multi-articles dans un panier
}

export interface Depense {
  id: string;
  boutique_id?: string;
  patron_id: string;
  type: string; // Texte libre: loyer, salaire, charbon, transport, nourriture, etc.
  montant: number;
  description?: string;
  cree_par: string;
  date: string;
  synced: boolean;
}

export interface Credit {
  id: string;
  boutique_id?: string;
  patron_id: string;
  sale_id?: string;
  client_nom: string;
  montant_initial: number;
  montant_total?: number;
  montant_paye?: number;
  reste_a_payer: number;
  telephone?: string;
  dernier_paiement?: string;
  status?: 'en_cours' | 'payé';
  statut?: 'en_cours' | 'payé';
  synced: boolean;
}

export interface Parrainage {
  id: string;
  parrain_id: string;
  filleul_id?: string;
  filleul_nom: string;
  lien_code: string;
  filleul_phone: string;
  status: 'attente' | 'en_attente_parrain' | 'valide' | 'fraude';
  mois_gagnes: number;
  clics?: number; // Correction 10: clics
  conversions?: number; // Correction 10: conversions
  date_inscription: string;
  date_abo_1an?: string;
}

export interface LogSuppression {
  id: string;
  patron_id: string;
  boutique_id?: string;
  vente_id: string;
  ticket_id?: string;
  produit_nom: string;
  qte: number;
  montant: number;
  client_nom: string;
  raison: string;
  supprime_par: string;
  date: string;
}

export interface SyncQueueItem {
  id?: number;
  table_name: string;
  action: 'insert' | 'update' | 'delete';
  record_id: string;
  data: any;
  created_at: string;
}

export interface ParsedVoiceCommand {
  type: 'vente' | 'depense' | 'produit' | 'navigation';
  summary: string;
  raw_transcript: string;
  data: any;
}

export type ActionType =
  | 'vente'
  | 'depense'
  | 'achat_marchandise'
  | 'apport_patron'
  | 'credit'
  | 'remboursement_dette'
  | 'ajout_stock'
  | 'modif_stock'
  | 'suppression'
  | 'connexion'
  | 'deconnexion'
  | 'creation_employe'
  | 'blocage_employe';

export interface HistoriqueAction {
  id: string;
  boutique_id?: string;
  user_id?: string;
  patron_id: string;
  employe_id?: string | null;
  employe_nom?: string;
  qui?: string;
  action?: string;
  action_type: ActionType;
  description: string;
  montant?: number;
  ticket_id?: string | null; // Lien vers le ticket de vente pour reçu/facture/QR
  date_heure?: string;
  created_at: string; // ISO UTC format
}

export type SubscriptionPlan = 'free' | 'trial' | 'populaire' | 'populaire_avance' | 'pro' | 'expired';

export interface SubscriptionFeatures {
  voix_efa: boolean;
  micro_vocal: boolean;
  benefice_caisse: boolean;
  recu_whatsapp: boolean;
  facture_officielle_pdf: boolean;
  export_comptable_avance: boolean;
  support_whatsapp_prioritaire: boolean;
  historique_illimite: boolean;
  sauvegarde_cloud_auto: boolean;
}

export interface SubscriptionRecord {
  id: string;
  patron_id: string;
  plan: SubscriptionPlan;
  status: 'active' | 'trial' | 'expired' | 'canceled';
  limit_articles: number; // 7, 150, 400, 1000
  limit_vendeurs: number; // 1, 5, 7, 15
  limit_appareils: number; // 1, 5, 6, 10
  limit_boutiques: number; // 1, 1, 2, 4
  features: SubscriptionFeatures;
  expires_at?: string;
  created_at: string;
  updated_at?: string;
}

export interface ConnectedDevice {
  id: string;
  patron_id: string;
  device_id: string;
  device_name: string;
  last_active: string;
  created_at: string;
  is_active?: boolean;
}

export interface BoutiqueRecord {
  id: string;
  patron_id: string;
  nom: string;
  adresse?: string;
  current_plan?: SubscriptionPlan;
  parentId?: string | null;
  type?: 'MAIN' | 'SUB';
  ownerId?: string;
  maxBoutiques?: number;
  is_active: boolean;
  created_at: string;
}

export type PresenceStatut =
  | 'en_boutique'
  | 'pas_encore_arrive'
  | 'parti'
  | 'depart_manquant';

export interface Presence {
  id: string;
  patron_id: string;
  boutique_id: string;
  employe_id: string;
  employe_nom: string;
  date: string; // Format YYYY-MM-DD (fuseau Africa/Lome)
  heure_arrivee?: string | null; // ISO timestamp
  heure_depart?: string | null; // ISO timestamp
  heures_travaillees?: string | null; // Format "10h04"
  statut: PresenceStatut;
  corrige_par_patron: boolean;
  synced?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface AuditLogEntry {
  id: string;
  boutique_id: string;
  patron_id?: string | null;
  employe_id?: string | null;
  employe_nom: string;
  employe_role: string;
  action: string;
  details: string;
  montant?: number | null;
  created_at: string;
  synced?: boolean;
}

export interface Fournisseur {
  id: string;
  boutique_id: string;
  patron_id?: string | null;
  nom: string;
  telephone: string;
  created_at: string;
  updated_at?: string;
  synced?: boolean;
}

export interface FournisseurLigne {
  id: string;
  fournisseur_id: string;
  boutique_id: string;
  patron_id?: string | null;
  nom_produit: string;
  quantite: number;
  prix_unitaire: number;
  created_at: string;
  updated_at?: string;
  synced?: boolean;
}

export interface FournisseurRemboursement {
  id: string;
  fournisseur_id: string;
  boutique_id: string;
  patron_id?: string | null;
  montant: number;
  date: string;
  note?: string | null;
  created_at?: string;
  synced?: boolean;
}
