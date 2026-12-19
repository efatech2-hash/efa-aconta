-- ==============================================================================
-- MIGRATION EFA ACONTA (ORDRE 2/2) : RLS TABLE PAR TABLE + TABLE AUDIT_LOGS APPEND-ONLY
-- Fichier : supabase/migrations/20261219_000005_rls_verify_and_audit_logs.sql
-- Objectif :
--   - Créer la table séparée public.audit_logs (append-only : aucune modif / suppression)
--   - Vérifier et activer RLS sur ventes, depenses, produits, employes, presences, transactions, audit_logs
--   - Renforcer les policies presences (pas de suppression, isolation boutique si contexte présent)
--   - NE SUPPRIME AUCUNE DONNÉE EXISTANTE
-- ==============================================================================

BEGIN;

-- 1. Table séparée public.audit_logs (Journal caisse & sécurité)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  boutique_id TEXT NOT NULL,
  patron_id TEXT,
  employe_id TEXT,
  employe_nom TEXT NOT NULL,
  employe_role TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL,
  montant NUMERIC(12, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_boutique_created
  ON public.audit_logs (boutique_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action
  ON public.audit_logs (boutique_id, action);

-- Verrouillage APPEND-ONLY : personne (ni employé ni client anon) ne peut modifier ni supprimer un log
CREATE OR REPLACE FUNCTION public.efa_audit_logs_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'SECURITY: audit_logs est en lecture seule (modification et suppression interdites).'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_efa_audit_logs_no_update ON public.audit_logs;
CREATE TRIGGER trg_efa_audit_logs_no_update
  BEFORE UPDATE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.efa_audit_logs_immutable();

DROP TRIGGER IF EXISTS trg_efa_audit_logs_no_delete ON public.audit_logs;
CREATE TRIGGER trg_efa_audit_logs_no_delete
  BEFORE DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.efa_audit_logs_immutable();

-- Activer RLS sur audit_logs
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_logs_insert_any" ON public.audit_logs;
CREATE POLICY "audit_logs_insert_any" ON public.audit_logs
  FOR INSERT
  WITH CHECK (
    boutique_id IS NOT NULL
    AND LENGTH(TRIM(boutique_id)) > 0
  );

DROP POLICY IF EXISTS "audit_logs_select_store" ON public.audit_logs;
CREATE POLICY "audit_logs_select_store" ON public.audit_logs
  FOR SELECT
  USING (
    COALESCE(auth.role(), '') = 'service_role'
    OR (
      public.efa_current_boutique_id() IS NULL
      OR boutique_id = public.efa_current_boutique_id()
    )
    AND (
      public.efa_request_actor_role() = ''
      OR public.efa_request_actor_role() = 'patron'
    )
  );

DROP POLICY IF EXISTS "audit_logs_no_update" ON public.audit_logs;
CREATE POLICY "audit_logs_no_update" ON public.audit_logs
  FOR UPDATE
  USING (COALESCE(auth.role(), '') = 'service_role')
  WITH CHECK (COALESCE(auth.role(), '') = 'service_role');

DROP POLICY IF EXISTS "audit_logs_no_delete" ON public.audit_logs;
CREATE POLICY "audit_logs_no_delete" ON public.audit_logs
  FOR DELETE
  USING (COALESCE(auth.role(), '') = 'service_role');

-- 2. Vérifier RLS activé sur TOUTES les tables critiques (sans supprimer les policies existantes)
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ventes',
    'depenses',
    'produits',
    'employes',
    'presences',
    'transactions',
    'credits',
    'boutiques',
    'patrons',
    'audit_logs'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    END IF;
  END LOOP;
END $$;

-- 3. Resserrer presences (isolation boutique lorsque le header/JWT boutique_id est présent, aucune suppression)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'presences'
  ) THEN
    DROP POLICY IF EXISTS "presences_select_all" ON public.presences;
    DROP POLICY IF EXISTS "presences_insert_all" ON public.presences;
    DROP POLICY IF EXISTS "presences_update_all" ON public.presences;
    DROP POLICY IF EXISTS "presences_delete_none" ON public.presences;

    CREATE POLICY "presences_select_store" ON public.presences
      FOR SELECT
      USING (
        COALESCE(auth.role(), '') = 'service_role'
        OR public.efa_current_boutique_id() IS NULL
        OR boutique_id = public.efa_current_boutique_id()
      );

    CREATE POLICY "presences_insert_store" ON public.presences
      FOR INSERT
      WITH CHECK (
        COALESCE(auth.role(), '') = 'service_role'
        OR public.efa_current_boutique_id() IS NULL
        OR boutique_id = public.efa_current_boutique_id()
      );

    CREATE POLICY "presences_update_store" ON public.presences
      FOR UPDATE
      USING (
        COALESCE(auth.role(), '') = 'service_role'
        OR public.efa_current_boutique_id() IS NULL
        OR boutique_id = public.efa_current_boutique_id()
      )
      WITH CHECK (
        COALESCE(auth.role(), '') = 'service_role'
        OR public.efa_current_boutique_id() IS NULL
        OR boutique_id = public.efa_current_boutique_id()
      );

    CREATE POLICY "presences_delete_none" ON public.presences
      FOR DELETE
      USING (COALESCE(auth.role(), '') = 'service_role');
  END IF;
END $$;

-- 4. Policy de sécurité sur transactions si aucune policy n'existe encore
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'transactions'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'transactions'
    ) THEN
      CREATE POLICY "transactions_store_all" ON public.transactions
        FOR ALL
        USING (
          COALESCE(auth.role(), '') = 'service_role'
          OR auth.uid()::text = patron_id
          OR (public.efa_current_boutique_id() IS NOT NULL AND boutique_id = public.efa_current_boutique_id())
        )
        WITH CHECK (
          COALESCE(auth.role(), '') = 'service_role'
          OR auth.uid()::text = patron_id
          OR (public.efa_current_boutique_id() IS NOT NULL AND boutique_id = public.efa_current_boutique_id())
        );
    END IF;
  END IF;
END $$;

-- 5. Garantir droits minimaux pour anon / authenticated sur audit_logs
GRANT SELECT, INSERT ON public.audit_logs TO anon, authenticated;
REVOKE UPDATE, DELETE ON public.audit_logs FROM anon, authenticated;

COMMIT;
