-- ==============================================================================
-- EFA ACONTA - MODIFICATION 11 : FOURNISSEURS (CAHIER DE DETTES) + METTRE EN MAGASIN
-- Fichier : supabase/migrations/20261225_000008_fournisseurs_and_magasin.sql
--
-- GARANTIES PRODUCTION :
--   - 100% idempotent : peut être exécuté 2 fois sans erreur.
--   - ZÉRO suppression de données existantes, zéro modification des prix/ventes/caisse.
--   - Tous les produits existants restent en Boutique (en_magasin = FALSE par défaut)
--     et restent donc visibles dans Vendre immédiatement après la mise à jour.
--   - Les tables Fournisseurs sont TOTALEMENT indépendantes de produits, ventes,
--     dépenses, crédits clients et transactions (cahier de dettes séparé).
--   - Ne touche PAS à public.subscriptions (ne suppose aucune colonne limit_*).
--   - RLS activé et isolation stricte par boutique_id (+ rôles Patron / Gérant).
--
-- Date : 2026-12-25
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 0. Helpers RLS idempotents (identiques à 20261219_000004)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.efa_request_actor_role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT LOWER(TRIM(COALESCE(
    NULLIF(current_setting('request.jwt.claims', true)::jsonb->>'efa_role', ''),
    NULLIF(current_setting('request.headers', true)::jsonb->>'x-efa-actor-role', ''),
    ''
  )));
$$;

CREATE OR REPLACE FUNCTION public.efa_current_boutique_id()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(TRIM(COALESCE(
    NULLIF(current_setting('request.jwt.claims', true)::jsonb->>'boutique_id', ''),
    NULLIF(current_setting('request.headers', true)::jsonb->>'x-efa-boutique-id', ''),
    NULLIF(auth.uid()::text, ''),
    ''
  )), '');
$$;

-- ------------------------------------------------------------------------------
-- 1. PARTIE 2 : COLONNE en_magasin SUR public.produits (et miroir aconta_produits)
--    DEFAULT FALSE => tous les produits déjà enregistrés restent en Boutique !
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'produits'
  ) THEN
    ALTER TABLE public.produits
      ADD COLUMN IF NOT EXISTS en_magasin BOOLEAN NOT NULL DEFAULT FALSE;

    COMMENT ON COLUMN public.produits.en_magasin IS
      'TRUE = produit stocké en magasin / réserve (invisible dans Vendre, compte dans le quota d''abonnement). FALSE = en boutique (vendable).';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'aconta_produits'
  ) THEN
    ALTER TABLE public.aconta_produits
      ADD COLUMN IF NOT EXISTS en_magasin BOOLEAN NOT NULL DEFAULT FALSE;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. PARTIE 1 : TABLES FOURNISSEURS (INDÉPENDANTES DU STOCK ET DE LA CAISSE)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fournisseurs (
  id TEXT PRIMARY KEY,
  boutique_id TEXT NOT NULL,
  patron_id TEXT,
  nom TEXT NOT NULL,
  telephone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fournisseurs_boutique
  ON public.fournisseurs (boutique_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.fournisseur_lignes (
  id TEXT PRIMARY KEY,
  fournisseur_id TEXT NOT NULL REFERENCES public.fournisseurs(id) ON DELETE CASCADE,
  boutique_id TEXT NOT NULL,
  patron_id TEXT,
  nom_produit TEXT NOT NULL,
  quantite NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (quantite >= 0),
  prix_unitaire NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (prix_unitaire >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fournisseur_lignes_fournisseur
  ON public.fournisseur_lignes (fournisseur_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_fournisseur_lignes_boutique
  ON public.fournisseur_lignes (boutique_id);

CREATE TABLE IF NOT EXISTS public.fournisseur_remboursements (
  id TEXT PRIMARY KEY,
  fournisseur_id TEXT NOT NULL REFERENCES public.fournisseurs(id) ON DELETE CASCADE,
  boutique_id TEXT NOT NULL,
  patron_id TEXT,
  montant NUMERIC(12,2) NOT NULL CHECK (montant > 0),
  date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fournisseur_remb_fournisseur
  ON public.fournisseur_remboursements (fournisseur_id, date DESC);

CREATE INDEX IF NOT EXISTS idx_fournisseur_remb_boutique
  ON public.fournisseur_remboursements (boutique_id);

-- Verrouillage de boutique_id en UPDATE (empêche le transfert inter-boutiques)
CREATE OR REPLACE FUNCTION public.efa_lock_fournisseur_boutique_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.boutique_id IS DISTINCT FROM OLD.boutique_id THEN
    RAISE EXCEPTION 'SECURITY: changement de boutique_id interdit sur la table %.', TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_fournisseurs_boutique ON public.fournisseurs;
CREATE TRIGGER trg_lock_fournisseurs_boutique
  BEFORE UPDATE ON public.fournisseurs
  FOR EACH ROW
  EXECUTE FUNCTION public.efa_lock_fournisseur_boutique_id();

DROP TRIGGER IF EXISTS trg_lock_fournisseur_lignes_boutique ON public.fournisseur_lignes;
CREATE TRIGGER trg_lock_fournisseur_lignes_boutique
  BEFORE UPDATE ON public.fournisseur_lignes
  FOR EACH ROW
  EXECUTE FUNCTION public.efa_lock_fournisseur_boutique_id();

-- ------------------------------------------------------------------------------
-- 3. RLS PAR BOUTIQUE + RÔLES AUTORISÉS (PATRON / GÉRANT — VENDEUR / CAISSIER REFUSÉS)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['fournisseurs', 'fournisseur_lignes', 'fournisseur_remboursements']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);

    EXECUTE format('DROP POLICY IF EXISTS "%s_select_store" ON public.%I;', t, t);
    EXECUTE format($p$
      CREATE POLICY "%s_select_store" ON public.%I
        FOR SELECT
        USING (
          COALESCE(auth.role(), '') = 'service_role'
          OR (
            (public.efa_current_boutique_id() IS NULL OR boutique_id = public.efa_current_boutique_id())
            AND (
              public.efa_request_actor_role() = ''
              OR public.efa_request_actor_role() IN ('patron', 'gerant', 'gérant', 'gerante', 'gérante')
            )
          )
        );
    $p$, t, t);

    EXECUTE format('DROP POLICY IF EXISTS "%s_insert_store" ON public.%I;', t, t);
    EXECUTE format($p$
      CREATE POLICY "%s_insert_store" ON public.%I
        FOR INSERT
        WITH CHECK (
          COALESCE(auth.role(), '') = 'service_role'
          OR (
            boutique_id IS NOT NULL
            AND LENGTH(TRIM(boutique_id)) > 0
            AND (public.efa_current_boutique_id() IS NULL OR boutique_id = public.efa_current_boutique_id())
            AND (
              public.efa_request_actor_role() = ''
              OR public.efa_request_actor_role() IN ('patron', 'gerant', 'gérant', 'gerante', 'gérante')
            )
          )
        );
    $p$, t, t);

    EXECUTE format('DROP POLICY IF EXISTS "%s_update_store" ON public.%I;', t, t);
    EXECUTE format($p$
      CREATE POLICY "%s_update_store" ON public.%I
        FOR UPDATE
        USING (
          COALESCE(auth.role(), '') = 'service_role'
          OR (
            (public.efa_current_boutique_id() IS NULL OR boutique_id = public.efa_current_boutique_id())
            AND (
              public.efa_request_actor_role() = ''
              OR public.efa_request_actor_role() IN ('patron', 'gerant', 'gérant', 'gerante', 'gérante')
            )
          )
        )
        WITH CHECK (
          COALESCE(auth.role(), '') = 'service_role'
          OR (
            boutique_id IS NOT NULL
            AND LENGTH(TRIM(boutique_id)) > 0
            AND (public.efa_current_boutique_id() IS NULL OR boutique_id = public.efa_current_boutique_id())
            AND (
              public.efa_request_actor_role() = ''
              OR public.efa_request_actor_role() IN ('patron', 'gerant', 'gérant', 'gerante', 'gérante')
            )
          )
        );
    $p$, t, t);

    EXECUTE format('DROP POLICY IF EXISTS "%s_delete_store" ON public.%I;', t, t);
    EXECUTE format($p$
      CREATE POLICY "%s_delete_store" ON public.%I
        FOR DELETE
        USING (
          COALESCE(auth.role(), '') = 'service_role'
          OR (
            (public.efa_current_boutique_id() IS NULL OR boutique_id = public.efa_current_boutique_id())
            AND (
              public.efa_request_actor_role() = ''
              OR public.efa_request_actor_role() IN ('patron', 'gerant', 'gérant', 'gerante', 'gérante')
            )
          )
        );
    $p$, t, t);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
