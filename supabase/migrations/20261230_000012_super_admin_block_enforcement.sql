-- ==============================================================================
-- MIGRATION EFA ACONTA : APPLICATION CÔTÉ BASE DU BLOCAGE SUPER ADMIN
-- Fichier : supabase/migrations/20261230_000012_super_admin_block_enforcement.sql
--
-- ORDRE DE DÉPLOIEMENT IMPÉRATIF :
--   1. DÉPLOYER D'ABORD le code frontend + la route API serveur
--      /api/admin/boutiques/toggle-status.ts (qui utilise SUPABASE_SERVICE_ROLE_KEY).
--   2. PUIS exécuter cette migration SQL dans Supabase SQL Editor.
--
-- GARANTIES :
--   - 100% défensive & idempotente (IF EXISTS / IF NOT EXISTS).
--   - NE SUPPRIME AUCUNE donnée, NE MODIFIE AUCUN abonnement, AUCUNE limite, AUCUN PIN.
--   - Les boutiques actives ne sont JAMAIS affectées.
--   - Seul le rôle serveur service_role (Super Admin) peut bloquer / débloquer une boutique
--     (protection anti Mass Assignment).
--   - Toute écriture métier (ventes, dépenses, produits, crédits, transactions, présences,
--     employés, fournisseurs, inventaires) est refusée côté base tant que la boutique ciblée
--     est bloquée. Les autres boutiques du même patron restent intactes et actives.
-- ==============================================================================

BEGIN;

-- 1. Garantie défensive de la colonne is_active sur boutiques et patrons
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'boutiques'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'boutiques' AND column_name = 'is_active'
  ) THEN
    ALTER TABLE public.boutiques ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'patrons'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'patrons' AND column_name = 'is_active'
  ) THEN
    ALTER TABLE public.patrons ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT true;
  END IF;
END $$;

-- 2. Helper central : indique si UNE boutique précise est bloquée par le Super Admin
--    Retourne false si NULL/vide, introuvable ou active.
CREATE OR REPLACE FUNCTION public.efa_is_boutique_blocked(p_boutique_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id TEXT := NULLIF(TRIM(COALESCE(p_boutique_id, '')), '');
  v_is_active BOOLEAN;
  v_status TEXT;
BEGIN
  IF v_id IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'boutiques'
  ) THEN
    SELECT b.is_active, LOWER(TRIM(COALESCE(b.status, '')))
      INTO v_is_active, v_status
    FROM public.boutiques b
    WHERE b.id = v_id
    LIMIT 1;

    IF FOUND THEN
      IF v_is_active IS FALSE OR v_status IN ('bloque', 'bloqué', 'blocked', 'suspended') THEN
        RETURN true;
      END IF;
      RETURN false;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'patrons'
  ) THEN
    SELECT p.is_active
      INTO v_is_active
    FROM public.patrons p
    WHERE p.id = v_id
    LIMIT 1;

    IF FOUND AND v_is_active IS FALSE THEN
      RETURN true;
    END IF;
  END IF;

  RETURN false;
END;
$$;

-- 3. Protection Mass Assignment : seule service_role (Super Admin) peut changer is_active
--    ou basculer status vers/depuis 'bloque' / 'bloqué' / 'blocked' / 'suspended'.
CREATE OR REPLACE FUNCTION public.efa_guard_boutiques_block_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_status TEXT := LOWER(TRIM(COALESCE(OLD.status, '')));
  v_new_status TEXT := LOWER(TRIM(COALESCE(NEW.status, '')));
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    RAISE EXCEPTION 'SECURITY: seul le Super Admin peut modifier is_active sur boutiques.'
      USING ERRCODE = '42501';
  END IF;

  IF (v_old_status IN ('bloque', 'bloqué', 'blocked', 'suspended')
      OR v_new_status IN ('bloque', 'bloqué', 'blocked', 'suspended'))
     AND v_new_status IS DISTINCT FROM v_old_status THEN
    RAISE EXCEPTION 'SECURITY: seul le Super Admin peut bloquer ou débloquer une boutique.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'boutiques'
  ) THEN
    DROP TRIGGER IF EXISTS trg_efa_guard_boutiques_block_fields ON public.boutiques;
    CREATE TRIGGER trg_efa_guard_boutiques_block_fields
      BEFORE UPDATE ON public.boutiques
      FOR EACH ROW
      EXECUTE FUNCTION public.efa_guard_boutiques_block_fields();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.efa_guard_patrons_block_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    RAISE EXCEPTION 'SECURITY: seul le Super Admin peut modifier is_active sur patrons.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'patrons'
  ) THEN
    DROP TRIGGER IF EXISTS trg_efa_guard_patrons_block_fields ON public.patrons;
    CREATE TRIGGER trg_efa_guard_patrons_block_fields
      BEFORE UPDATE ON public.patrons
      FOR EACH ROW
      EXECUTE FUNCTION public.efa_guard_patrons_block_fields();
  END IF;
END $$;

-- 4. Refus côté base des écritures métiers provenant d'une boutique bloquée
--    (vérifie strictement boutique_id pour ne JAMAIS affecter les autres boutiques du patron).
CREATE OR REPLACE FUNCTION public.efa_block_writes_when_boutique_blocked()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row JSONB;
  v_btq_id TEXT;
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_row := to_jsonb(OLD);
  ELSE
    v_row := to_jsonb(NEW);
  END IF;

  v_btq_id := NULLIF(TRIM(COALESCE(v_row->>'boutique_id', v_row->>'patron_id', '')), '');

  IF v_btq_id IS NOT NULL AND public.efa_is_boutique_blocked(v_btq_id) THEN
    RAISE EXCEPTION 'Cette boutique est temporairement bloquée par EFA ACONTA.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ventes',
    'depenses',
    'produits',
    'credits',
    'transactions',
    'presences',
    'employes',
    'fournisseurs',
    'fournisseur_lignes',
    'fournisseur_remboursements',
    'inventaires'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) AND (
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = t AND column_name = 'boutique_id'
      ) OR EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = t AND column_name = 'patron_id'
      )
    ) THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_efa_block_writes_when_boutique_blocked ON public.%I;', t);
      EXECUTE format(
        'CREATE TRIGGER trg_efa_block_writes_when_boutique_blocked BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.efa_block_writes_when_boutique_blocked();',
        t
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
