import { db } from './db';
import { supabase } from './supabase';
import { queueSyncItem } from './sync';
import { parseDecimalInput, round2 } from './accord';
import type {
  Fournisseur,
  FournisseurLigne,
  FournisseurRemboursement,
  Produit,
} from './types';

export type StockVisibilityFilter = 'tous' | 'boutique' | 'magasin';

// ==============================================================================
// HELPERS PARTIE 2 : STATUT BOUTIQUE / EN MAGASIN
// ==============================================================================

/**
 * Un produit sans propriété `en_magasin` (tous les produits existants)
 * reste en Boutique par défaut (visible dans Vendre).
 */
export function isProductEnMagasin(product: Pick<Produit, 'en_magasin'> | null | undefined): boolean {
  return product?.en_magasin === true;
}

/**
 * Liste des produits vendables dans Vendre / la boutique.
 * Exclut les produits supprimés et les produits "En magasin".
 */
export function filterProductsForVendre<T extends Pick<Produit, 'en_magasin' | 'status' | 'is_deleted'>>(
  products: T[]
): T[] {
  return products.filter(
    (p) => p.status !== 'deleted' && p.is_deleted !== true && !isProductEnMagasin(p)
  );
}

/**
 * Filtrage combiné (Tous / Boutique / En magasin + recherche texte) pour la page Stock,
 * avec compteurs exacts sur les produits actifs.
 */
export function filterProductsForStock<
  T extends Pick<Produit, 'nom' | 'categorie' | 'en_magasin' | 'status' | 'is_deleted'>
>(
  products: T[],
  filter: StockVisibilityFilter,
  searchQuery = ''
): {
  items: T[];
  counts: { tous: number; boutique: number; magasin: number };
} {
  const active = products.filter((p) => p.status !== 'deleted' && p.is_deleted !== true);
  let magasin = 0;
  for (const p of active) {
    if (isProductEnMagasin(p)) magasin += 1;
  }
  const tous = active.length;
  const boutique = tous - magasin;

  const q = searchQuery.trim().toLowerCase();
  const items = active.filter((p) => {
    if (filter === 'boutique' && isProductEnMagasin(p)) return false;
    if (filter === 'magasin' && !isProductEnMagasin(p)) return false;
    if (!q) return true;
    const nomMatch = String(p.nom || '').toLowerCase().includes(q);
    const catMatch = String(p.categorie || '').toLowerCase().includes(q);
    return nomMatch || catMatch;
  });

  return { items, counts: { tous, boutique, magasin } };
}

// ==============================================================================
// HELPERS PARTIE 1 : CALCULS & VALIDATIONS FOURNISSEURS (INDÉPENDANTS)
// ==============================================================================

function toSafeNonNegative(value: unknown): number {
  const n = typeof value === 'number' ? value : parseDecimalInput(String(value ?? ''));
  if (!Number.isFinite(n) || n < 0) return 0;
  return round2(n);
}

export function computeLigneTotal(quantite: unknown, prixUnitaire: unknown): number {
  const q = toSafeNonNegative(quantite);
  const p = toSafeNonNegative(prixUnitaire);
  const total = round2(q * p);
  return Number.isFinite(total) && total >= 0 ? total : 0;
}

export function computeFournisseurTotals(
  lignes: Array<Pick<FournisseurLigne, 'quantite' | 'prix_unitaire'>>,
  remboursements: Array<Pick<FournisseurRemboursement, 'montant'>>
): {
  totalDu: number;
  dejaRembourse: number;
  resteAPayer: number;
} {
  const totalDu = round2(
    lignes.reduce((sum, l) => sum + computeLigneTotal(l.quantite, l.prix_unitaire), 0)
  );
  const dejaRembourse = round2(
    remboursements.reduce((sum, r) => sum + toSafeNonNegative(r.montant), 0)
  );
  const rawReste = round2(totalDu - dejaRembourse);
  const resteAPayer = Number.isFinite(rawReste) && rawReste > 0 ? rawReste : 0;

  return {
    totalDu: Number.isFinite(totalDu) && totalDu >= 0 ? totalDu : 0,
    dejaRembourse: Number.isFinite(dejaRembourse) && dejaRembourse >= 0 ? dejaRembourse : 0,
    resteAPayer,
  };
}

export function validateFournisseurInput(
  nomRaw: string,
  telephoneRaw: string
): { valid: boolean; nom: string; telephone: string; error?: string } {
  const nom = String(nomRaw || '').trim();
  const telephone = String(telephoneRaw || '').trim();
  if (!nom) {
    return { valid: false, nom: '', telephone, error: 'Veuillez saisir le nom du fournisseur.' };
  }
  return { valid: true, nom, telephone };
}

export function validateFournisseurLigneInput(
  nomProduitRaw: string,
  quantiteRaw: unknown,
  prixUnitaireRaw: unknown
): {
  valid: boolean;
  nom_produit: string;
  quantite: number;
  prix_unitaire: number;
  error?: string;
} {
  const nom_produit = String(nomProduitRaw || '').trim();
  const quantite = typeof quantiteRaw === 'number' ? round2(quantiteRaw) : round2(parseDecimalInput(String(quantiteRaw ?? '')));
  const prix_unitaire = typeof prixUnitaireRaw === 'number' ? round2(prixUnitaireRaw) : round2(parseDecimalInput(String(prixUnitaireRaw ?? '')));

  if (!nom_produit) {
    return { valid: false, nom_produit: '', quantite: 0, prix_unitaire: 0, error: 'Veuillez saisir le nom du produit.' };
  }
  if (!Number.isFinite(quantite) || quantite <= 0) {
    return { valid: false, nom_produit, quantite: 0, prix_unitaire: 0, error: 'La quantité reçue doit être supérieure à 0.' };
  }
  if (!Number.isFinite(prix_unitaire) || prix_unitaire < 0) {
    return { valid: false, nom_produit, quantite, prix_unitaire: 0, error: 'Le prix unitaire ne peut pas être négatif.' };
  }
  return { valid: true, nom_produit, quantite, prix_unitaire };
}

export function validateRemboursement(
  montantRaw: unknown,
  resteAPayer: number
): { valid: boolean; montant: number; error?: string } {
  const safeReste = toSafeNonNegative(resteAPayer);
  const parsed = typeof montantRaw === 'number' ? montantRaw : parseDecimalInput(String(montantRaw ?? ''));
  const montant = round2(parsed);

  if (!Number.isFinite(montant) || montant <= 0) {
    return { valid: false, montant: 0, error: 'Veuillez saisir un montant supérieur à 0.' };
  }
  if (safeReste <= 0) {
    return { valid: false, montant: 0, error: 'Cette dette est déjà soldée (reste à payer : 0 F).' };
  }
  if (montant > safeReste + 0.001) {
    return {
      valid: false,
      montant: 0,
      error: `Le remboursement (${montant.toLocaleString('fr-FR')} F) dépasse le reste à payer (${safeReste.toLocaleString('fr-FR')} F).`,
    };
  }
  return { valid: true, montant: Math.min(montant, safeReste) };
}

// ==============================================================================
// PERSISTANCE HORS-LIGNE + SUPABASE (STRICTEMENT ISOLÉE PAR BOUTIQUE)
// ==============================================================================

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface FournisseursBundle {
  fournisseurs: Fournisseur[];
  lignes: FournisseurLigne[];
  remboursements: FournisseurRemboursement[];
}

export async function loadFournisseursData(boutiqueId: string): Promise<FournisseursBundle> {
  // 1. Lecture locale immédiate (instantanée, fonctionne hors-ligne)
  const [localF, localL, localR] = await Promise.all([
    db.fournisseurs.where('boutique_id').equals(boutiqueId).toArray().catch(() => []),
    db.fournisseurLignes.where('boutique_id').equals(boutiqueId).toArray().catch(() => []),
    db.fournisseurRemboursements.where('boutique_id').equals(boutiqueId).toArray().catch(() => []),
  ]);

  // 2. Tentative silencieuse de synchronisation Supabase (n'échoue jamais si la table n'est pas encore créée)
  if (typeof navigator !== 'undefined' && navigator.onLine) {
    try {
      const [resF, resL, resR] = await Promise.all([
        supabase.from('fournisseurs').select('*').eq('boutique_id', boutiqueId).order('created_at', { ascending: false }),
        supabase.from('fournisseur_lignes').select('*').eq('boutique_id', boutiqueId).order('created_at', { ascending: true }),
        supabase.from('fournisseur_remboursements').select('*').eq('boutique_id', boutiqueId).order('date', { ascending: false }),
      ]);

      if (!resF.error && Array.isArray(resF.data)) {
        const unsyncedIds = new Set(localF.filter((x) => x.synced === false).map((x) => x.id));
        const mergedMap = new Map<string, Fournisseur>();
        for (const r of resF.data as any[]) {
          if (!unsyncedIds.has(r.id)) {
            mergedMap.set(r.id, {
              id: r.id,
              boutique_id: r.boutique_id,
              patron_id: r.patron_id ?? null,
              nom: String(r.nom || ''),
              telephone: String(r.telephone || ''),
              created_at: r.created_at || new Date().toISOString(),
              updated_at: r.updated_at || r.created_at || new Date().toISOString(),
              synced: true,
            });
          }
        }
        for (const l of localF) {
          if (l.synced === false) mergedMap.set(l.id, l);
        }
        const merged = Array.from(mergedMap.values());
        await db.fournisseurs.bulkPut(merged).catch(() => {});

        let mergedL = localL;
        if (!resL.error && Array.isArray(resL.data)) {
          const unsyncedL = new Set(localL.filter((x) => x.synced === false).map((x) => x.id));
          const mapL = new Map<string, FournisseurLigne>();
          for (const r of resL.data as any[]) {
            if (!unsyncedL.has(r.id)) {
              mapL.set(r.id, {
                id: r.id,
                fournisseur_id: r.fournisseur_id,
                boutique_id: r.boutique_id,
                patron_id: r.patron_id ?? null,
                nom_produit: String(r.nom_produit || ''),
                quantite: toSafeNonNegative(r.quantite),
                prix_unitaire: toSafeNonNegative(r.prix_unitaire),
                created_at: r.created_at || new Date().toISOString(),
                updated_at: r.updated_at || r.created_at || new Date().toISOString(),
                synced: true,
              });
            }
          }
          for (const l of localL) {
            if (l.synced === false) mapL.set(l.id, l);
          }
          mergedL = Array.from(mapL.values());
          await db.fournisseurLignes.bulkPut(mergedL).catch(() => {});
        }

        let mergedR = localR;
        if (!resR.error && Array.isArray(resR.data)) {
          const unsyncedR = new Set(localR.filter((x) => x.synced === false).map((x) => x.id));
          const mapR = new Map<string, FournisseurRemboursement>();
          for (const r of resR.data as any[]) {
            if (!unsyncedR.has(r.id)) {
              mapR.set(r.id, {
                id: r.id,
                fournisseur_id: r.fournisseur_id,
                boutique_id: r.boutique_id,
                patron_id: r.patron_id ?? null,
                montant: toSafeNonNegative(r.montant),
                date: r.date || r.created_at || new Date().toISOString(),
                note: r.note ?? null,
                created_at: r.created_at || r.date || new Date().toISOString(),
                synced: true,
              });
            }
          }
          for (const l of localR) {
            if (l.synced === false) mapR.set(l.id, l);
          }
          mergedR = Array.from(mapR.values());
          await db.fournisseurRemboursements.bulkPut(mergedR).catch(() => {});
        }

        return {
          fournisseurs: merged.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')),
          lignes: mergedL.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')),
          remboursements: mergedR.sort((a, b) => (b.date || '').localeCompare(a.date || '')),
        };
      }
    } catch {
      // Repli local silencieux
    }
  }

  return {
    fournisseurs: localF.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')),
    lignes: localL.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')),
    remboursements: localR.sort((a, b) => (b.date || '').localeCompare(a.date || '')),
  };
}

export async function createFournisseur(
  boutiqueId: string,
  patronId: string,
  nom: string,
  telephone: string
): Promise<Fournisseur> {
  const now = new Date().toISOString();
  const record: Fournisseur = {
    id: generateId('frn'),
    boutique_id: boutiqueId,
    patron_id: patronId,
    nom: nom.trim(),
    telephone: telephone.trim(),
    created_at: now,
    updated_at: now,
    synced: false,
  };
  await db.fournisseurs.put(record);
  const { synced: _, ...remotePayload } = record;
  await queueSyncItem('fournisseurs', 'insert', record.id, remotePayload);
  return record;
}

export async function updateFournisseur(
  fournisseur: Fournisseur,
  nom: string,
  telephone: string
): Promise<Fournisseur> {
  const updated: Fournisseur = {
    ...fournisseur,
    nom: nom.trim(),
    telephone: telephone.trim(),
    updated_at: new Date().toISOString(),
    synced: false,
  };
  await db.fournisseurs.put(updated);
  await queueSyncItem('fournisseurs', 'update', updated.id, {
    boutique_id: updated.boutique_id,
    nom: updated.nom,
    telephone: updated.telephone,
    updated_at: updated.updated_at,
  });
  return updated;
}

export async function deleteFournisseur(fournisseur: Fournisseur): Promise<void> {
  const childLignes = await db.fournisseurLignes
    .where('fournisseur_id')
    .equals(fournisseur.id)
    .toArray();
  const childRemb = await db.fournisseurRemboursements
    .where('fournisseur_id')
    .equals(fournisseur.id)
    .toArray();

  await Promise.all([
    ...childLignes.map((l) => db.fournisseurLignes.delete(l.id)),
    ...childRemb.map((r) => db.fournisseurRemboursements.delete(r.id)),
    db.fournisseurs.delete(fournisseur.id),
  ]);

  await queueSyncItem('fournisseurs', 'delete', fournisseur.id, {
    boutique_id: fournisseur.boutique_id,
  });
}

export async function addFournisseurLigne(
  fournisseur: Fournisseur,
  nomProduit: string,
  quantite: number,
  prixUnitaire: number
): Promise<FournisseurLigne> {
  const now = new Date().toISOString();
  const record: FournisseurLigne = {
    id: generateId('frnl'),
    fournisseur_id: fournisseur.id,
    boutique_id: fournisseur.boutique_id,
    patron_id: fournisseur.patron_id ?? fournisseur.boutique_id,
    nom_produit: nomProduit.trim(),
    quantite: round2(quantite),
    prix_unitaire: round2(prixUnitaire),
    created_at: now,
    updated_at: now,
    synced: false,
  };
  await db.fournisseurLignes.put(record);
  const { synced: _, ...remotePayload } = record;
  await queueSyncItem('fournisseur_lignes', 'insert', record.id, remotePayload);
  return record;
}

export async function updateFournisseurLigne(
  ligne: FournisseurLigne,
  nomProduit: string,
  quantite: number,
  prixUnitaire: number
): Promise<FournisseurLigne> {
  const updated: FournisseurLigne = {
    ...ligne,
    nom_produit: nomProduit.trim(),
    quantite: round2(Math.max(0, quantite)),
    prix_unitaire: round2(Math.max(0, prixUnitaire)),
    updated_at: new Date().toISOString(),
    synced: false,
  };
  await db.fournisseurLignes.put(updated);
  await queueSyncItem('fournisseur_lignes', 'update', updated.id, {
    boutique_id: updated.boutique_id,
    nom_produit: updated.nom_produit,
    quantite: updated.quantite,
    prix_unitaire: updated.prix_unitaire,
    updated_at: updated.updated_at,
  });
  return updated;
}

export async function deleteFournisseurLigne(ligne: FournisseurLigne): Promise<void> {
  await db.fournisseurLignes.delete(ligne.id);
  await queueSyncItem('fournisseur_lignes', 'delete', ligne.id, {
    boutique_id: ligne.boutique_id,
  });
}

export async function addFournisseurRemboursement(
  fournisseur: Fournisseur,
  montant: number,
  note?: string
): Promise<FournisseurRemboursement> {
  const now = new Date().toISOString();
  const record: FournisseurRemboursement = {
    id: generateId('frnr'),
    fournisseur_id: fournisseur.id,
    boutique_id: fournisseur.boutique_id,
    patron_id: fournisseur.patron_id ?? fournisseur.boutique_id,
    montant: round2(montant),
    date: now,
    note: note?.trim() || null,
    created_at: now,
    synced: false,
  };
  await db.fournisseurRemboursements.put(record);
  const { synced: _, ...remotePayload } = record;
  await queueSyncItem('fournisseur_remboursements', 'insert', record.id, remotePayload);
  return record;
}
