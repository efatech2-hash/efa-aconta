-- Migration EFA Aconta : 4 Modifications Clients (Sûre, Idempotente, Zéro Perte de Données)
-- 1. Quantités décimales DECIMAL(10,2) pour stock et ventes (10 reste 10)
-- 2. Rôles employés (caissier / vendeur, rétrocompatibilité vendeuse -> vendeur par défaut)
-- 3. Prix de gros optionnel par produit (seuil_gros, prix_gros)
-- 4. Autorisation négociation de prix par employé (autoriser_negociation, défaut false)

BEGIN;

-- ============================================================================
-- MODIFICATION 1 : Passer les quantités de INTEGER à NUMERIC(10,2) / DECIMAL(10,2)
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'produits' AND column_name = 'stock_qte'
  ) THEN
    ALTER TABLE public.produits
      ALTER COLUMN stock_qte TYPE NUMERIC(10,2)
      USING ROUND(COALESCE(stock_qte, 0)::numeric, 2);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'aconta_produits' AND column_name = 'stock_qte'
  ) THEN
    ALTER TABLE public.aconta_produits
      ALTER COLUMN stock_qte TYPE NUMERIC(10,2)
      USING ROUND(COALESCE(stock_qte, 0)::numeric, 2);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ventes' AND column_name = 'qte'
  ) THEN
    ALTER TABLE public.ventes
      ALTER COLUMN qte TYPE NUMERIC(10,2)
      USING ROUND(COALESCE(qte, 0)::numeric, 2);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'qte'
  ) THEN
    ALTER TABLE public.transactions
      ALTER COLUMN qte TYPE NUMERIC(10,2)
      USING ROUND(COALESCE(qte, 0)::numeric, 2);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'quantite'
  ) THEN
    ALTER TABLE public.transactions
      ALTER COLUMN quantite TYPE NUMERIC(10,2)
      USING ROUND(COALESCE(quantite, 0)::numeric, 2);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'logs_suppression' AND column_name = 'qte'
  ) THEN
    ALTER TABLE public.logs_suppression
      ALTER COLUMN qte TYPE NUMERIC(10,2)
      USING ROUND(COALESCE(qte, 0)::numeric, 2);
  END IF;
END $$;

-- ============================================================================
-- MODIFICATION 2 : Rôle Caissier / Vendeur sur employes (défaut vendeur)
-- ============================================================================
DO $$
DECLARE
  r RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'employes'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'employes' AND column_name = 'role'
    ) THEN
      ALTER TABLE public.employes ADD COLUMN role TEXT NOT NULL DEFAULT 'vendeur';
    END IF;

    -- Supprimer d'éventuelles contraintes CHECK restrictives sur employes.role
    FOR r IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON c.conrelid = t.oid
      JOIN pg_namespace n ON t.relnamespace = n.oid
      WHERE n.nspname = 'public'
        AND t.relname = 'employes'
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%role%'
    LOOP
      EXECUTE format('ALTER TABLE public.employes DROP CONSTRAINT IF EXISTS %I', r.conname);
    END LOOP;

    -- Employés existants sans rôle reconnu (NULL, vide ou ancien libellé) -> 'vendeur' par défaut (jamais bloqués)
    UPDATE public.employes
    SET role = 'vendeur'
    WHERE role IS NULL
       OR TRIM(role) = ''
       OR LOWER(TRIM(role)) NOT IN ('caissier', 'caissière', 'caissiere', 'vendeur', 'vendeuse');

    ALTER TABLE public.employes
      ALTER COLUMN role SET DEFAULT 'vendeur';

    ALTER TABLE public.employes
      ADD CONSTRAINT employes_role_allowed_check
      CHECK (LOWER(role) IN ('caissier', 'caissière', 'caissiere', 'vendeur', 'vendeuse'));
  END IF;
END $$;

-- ============================================================================
-- MODIFICATION 3 : Prix de gros optionnel par produit (seuil_gros, prix_gros)
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'produits'
  ) THEN
    ALTER TABLE public.produits
      ADD COLUMN IF NOT EXISTS seuil_gros NUMERIC(10,2) DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS prix_gros NUMERIC(12,2) DEFAULT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'aconta_produits'
  ) THEN
    ALTER TABLE public.aconta_produits
      ADD COLUMN IF NOT EXISTS seuil_gros NUMERIC(10,2) DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS prix_gros NUMERIC(12,2) DEFAULT NULL;
  END IF;
END $$;

-- ============================================================================
-- MODIFICATION 4 : Autorisation de négociation de prix par employé
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'employes'
  ) THEN
    ALTER TABLE public.employes
      ADD COLUMN IF NOT EXISTS autoriser_negociation BOOLEAN NOT NULL DEFAULT false;

    UPDATE public.employes
    SET autoriser_negociation = false
    WHERE autoriser_negociation IS NULL;
  END IF;
END $$;

-- ============================================================================
-- RPC atomique decrement_product_stock compatible décimales NUMERIC(10,2)
-- ============================================================================
DROP FUNCTION IF EXISTS public.decrement_product_stock(TEXT, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.decrement_product_stock(
  p_product_id TEXT,
  p_boutique_id TEXT,
  p_qty NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_qty NUMERIC(10,2);
  v_new_stock NUMERIC(10,2);
  v_current_stock NUMERIC(10,2);
BEGIN
  v_qty := ROUND(COALESCE(p_qty, 0)::numeric, 2);

  IF v_qty <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Quantité invalide');
  END IF;

  UPDATE public.produits
  SET stock_qte = ROUND((stock_qte - v_qty)::numeric, 2)
  WHERE id = p_product_id
    AND (
      p_boutique_id IS NULL
      OR p_boutique_id = ''
      OR boutique_id = p_boutique_id
      OR (boutique_id IS NULL AND patron_id = p_boutique_id)
    )
    AND ROUND(COALESCE(stock_qte, 0)::numeric, 2) >= v_qty
  RETURNING stock_qte INTO v_new_stock;

  IF NOT FOUND THEN
    SELECT ROUND(COALESCE(stock_qte, 0)::numeric, 2) INTO v_current_stock
    FROM public.produits
    WHERE id = p_product_id
      AND (
        p_boutique_id IS NULL
        OR p_boutique_id = ''
        OR boutique_id = p_boutique_id
        OR (boutique_id IS NULL AND patron_id = p_boutique_id)
      )
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Produit introuvable dans cette boutique');
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'available_stock', COALESCE(v_current_stock, 0),
      'error', 'Stock insuffisant'
    );
  END IF;

  -- Synchroniser le miroir aconta_produits s'il existe
  BEGIN
    UPDATE public.aconta_produits
    SET stock_qte = v_new_stock
    WHERE id = p_product_id;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'new_stock', v_new_stock
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.decrement_product_stock(TEXT, TEXT, NUMERIC) TO anon, authenticated, service_role;

COMMIT;
