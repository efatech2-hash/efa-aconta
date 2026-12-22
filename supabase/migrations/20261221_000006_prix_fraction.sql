-- =============================================================================
-- EFA ACONTA - MODIFICATION 8 : PRIX PAR FRACTION (0,75 / 0,5 / 0,25)
-- Fichier : 20261221_000006_prix_fraction.sql
-- À exécuter APRÈS 20261219_000005_rls_verify_and_audit_logs.sql
--
-- SÉCURITÉ & PRODUCTION :
--   - Ajoute 3 colonnes OPTIONNELLES (NULL par défaut) sur public.produits
--     et sur public.aconta_produits (si la table miroir existe).
--   - Ne supprime AUCUNE donnée existante.
--   - Ne modifie AUCUN prix_vente, prix_achat, seuil_gros ou prix_gros existant.
--   - Les produits déjà créés conservent leurs calculs exacts d'avant.
--   - Idempotent : peut être relancé sans erreur.
-- =============================================================================

BEGIN;

-- 1. Colonnes optionnelles sur public.produits
ALTER TABLE public.produits
  ADD COLUMN IF NOT EXISTS prix_075 NUMERIC(12,2) NULL,
  ADD COLUMN IF NOT EXISTS prix_05  NUMERIC(12,2) NULL,
  ADD COLUMN IF NOT EXISTS prix_025 NUMERIC(12,2) NULL;

COMMENT ON COLUMN public.produits.prix_075 IS 'Prix total fixé (optionnel) pour une vente exacte de 0,75 unité';
COMMENT ON COLUMN public.produits.prix_05  IS 'Prix total fixé (optionnel) pour une vente exacte de 0,5 unité';
COMMENT ON COLUMN public.produits.prix_025 IS 'Prix total fixé (optionnel) pour une vente exacte de 0,25 unité';

-- 2. Contraintes douces : interdire les valeurs négatives si renseignées
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'produits_prix_075_non_negative'
      AND conrelid = 'public.produits'::regclass
  ) THEN
    ALTER TABLE public.produits
      ADD CONSTRAINT produits_prix_075_non_negative
      CHECK (prix_075 IS NULL OR prix_075 >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'produits_prix_05_non_negative'
      AND conrelid = 'public.produits'::regclass
  ) THEN
    ALTER TABLE public.produits
      ADD CONSTRAINT produits_prix_05_non_negative
      CHECK (prix_05 IS NULL OR prix_05 >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'produits_prix_025_non_negative'
      AND conrelid = 'public.produits'::regclass
  ) THEN
    ALTER TABLE public.produits
      ADD CONSTRAINT produits_prix_025_non_negative
      CHECK (prix_025 IS NULL OR prix_025 >= 0);
  END IF;
END $$;

-- 3. Table miroir public.aconta_produits (si présente)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'aconta_produits'
  ) THEN
    ALTER TABLE public.aconta_produits
      ADD COLUMN IF NOT EXISTS prix_075 NUMERIC(12,2) NULL,
      ADD COLUMN IF NOT EXISTS prix_05  NUMERIC(12,2) NULL,
      ADD COLUMN IF NOT EXISTS prix_025 NUMERIC(12,2) NULL;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'aconta_produits_prix_075_non_negative'
        AND conrelid = 'public.aconta_produits'::regclass
    ) THEN
      ALTER TABLE public.aconta_produits
        ADD CONSTRAINT aconta_produits_prix_075_non_negative
        CHECK (prix_075 IS NULL OR prix_075 >= 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'aconta_produits_prix_05_non_negative'
        AND conrelid = 'public.aconta_produits'::regclass
    ) THEN
      ALTER TABLE public.aconta_produits
        ADD CONSTRAINT aconta_produits_prix_05_non_negative
        CHECK (prix_05 IS NULL OR prix_05 >= 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'aconta_produits_prix_025_non_negative'
        AND conrelid = 'public.aconta_produits'::regclass
    ) THEN
      ALTER TABLE public.aconta_produits
        ADD CONSTRAINT aconta_produits_prix_025_non_negative
        CHECK (prix_025 IS NULL OR prix_025 >= 0);
    END IF;
  END IF;
END $$;

COMMIT;

-- Rafraîchir le cache PostgREST pour rendre les 3 nouvelles colonnes immédiatement visibles
NOTIFY pgrst, 'reload schema';
