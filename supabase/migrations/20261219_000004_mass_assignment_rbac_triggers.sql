-- ==============================================================================
-- MIGRATION EFA ACONTA (ORDRE 1/2) : MASS ASSIGNMENT + RBAC CÔTÉ BASE
-- Fichier : supabase/migrations/20261219_000004_mass_assignment_rbac_triggers.sql
-- Objectif :
--   - Interdire l'auto-élévation de rôle (ex: un Caissier ne peut jamais se mettre 'patron' ou 'gerant')
--   - Verrouiller boutique_id après création (chaque employé/enregistrement reste dans SA boutique)
--   - Empêcher les non-Patrons de modifier is_admin / subscription / champs admin
--   - NE SUPPRIME AUCUNE DONNÉE EXISTANTE et NE BLOQUE PAS les ventes normales
-- ==============================================================================

BEGIN;

-- Helper : récupère le rôle déclaré de l'acteur via JWT ou en-tête requête (vide si ancien client)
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

-- Helper : récupère la boutique de l'acteur (auth.uid(), JWT claim boutique_id, ou header x-efa-boutique-id)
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

-- 1. Protection stricte de public.employes (Mass Assignment + Anti Escalade de Privilège)
CREATE OR REPLACE FUNCTION public.efa_guard_employes_rbac()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role TEXT := public.efa_request_actor_role();
  v_is_service BOOLEAN := (COALESCE(auth.role(), '') = 'service_role');
  v_norm_role TEXT;
BEGIN
  IF v_is_service THEN
    RETURN NEW;
  END IF;

  -- Interdire STRICTEMENT le rôle 'patron' / 'admin' / 'super_admin' dans la table employes
  v_norm_role := LOWER(TRIM(COALESCE(NEW.role, 'vendeur')));
  IF v_norm_role NOT IN (
    'vendeur', 'vendeuse',
    'caissier', 'caissière', 'caissiere',
    'gerant', 'gérant', 'gerante', 'gérante'
  ) THEN
    RAISE EXCEPTION 'RBAC: rôle employé non autorisé (%). Seuls vendeur, caissier et gerant sont permis.', NEW.role
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Verrouiller boutique_id et patron_id : un employé ne change jamais de boutique
    IF NEW.boutique_id IS DISTINCT FROM OLD.boutique_id THEN
      RAISE EXCEPTION 'RBAC: changement de boutique_id interdit sur employes.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.patron_id IS DISTINCT FROM OLD.patron_id THEN
      RAISE EXCEPTION 'RBAC: changement de patron_id interdit sur employes.'
        USING ERRCODE = '42501';
    END IF;

    -- Si l'appelant est explicitement un employé (non-patron), interdire changement de role / statut / abonnement
    IF v_actor_role IN ('vendeur', 'vendeuse', 'caissier', 'caissière', 'caissiere', 'gerant', 'gérant', 'gerante', 'gérante') THEN
      IF NEW.role IS DISTINCT FROM OLD.role THEN
        RAISE EXCEPTION 'RBAC: seul le Patron peut modifier le rôle d''un employé.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status THEN
        RAISE EXCEPTION 'RBAC: un employé ne peut pas modifier son abonnement.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.autoriser_negociation IS DISTINCT FROM OLD.autoriser_negociation THEN
        RAISE EXCEPTION 'RBAC: seul le Patron peut modifier l''autorisation de négociation.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'employes'
  ) THEN
    DROP TRIGGER IF EXISTS trg_efa_guard_employes_rbac ON public.employes;
    CREATE TRIGGER trg_efa_guard_employes_rbac
      BEFORE INSERT OR UPDATE ON public.employes
      FOR EACH ROW
      EXECUTE FUNCTION public.efa_guard_employes_rbac();
  END IF;
END $$;

-- 2. Verrouiller boutique_id après création sur les tables métiers (ventes, depenses, produits, presences, credits, transactions)
CREATE OR REPLACE FUNCTION public.efa_lock_boutique_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.boutique_id IS NOT NULL AND NEW.boutique_id IS DISTINCT FROM OLD.boutique_id THEN
    RAISE EXCEPTION 'RBAC: modification de boutique_id interdite sur %.', TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ventes', 'depenses', 'produits', 'presences', 'credits', 'transactions']
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t AND column_name = 'boutique_id'
    ) THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_efa_lock_boutique_id ON public.%I;', t);
      EXECUTE format(
        'CREATE TRIGGER trg_efa_lock_boutique_id BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.efa_lock_boutique_id();',
        t
      );
    END IF;
  END LOOP;
END $$;

-- 3. Protéger les champs admin / abonnement sur public.patrons contre les non-patrons
CREATE OR REPLACE FUNCTION public.efa_guard_patrons_admin_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role TEXT := public.efa_request_actor_role();
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF v_actor_role IN ('vendeur', 'vendeuse', 'caissier', 'caissière', 'caissiere', 'gerant', 'gérant', 'gerante', 'gérante') THEN
    IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
       OR NEW.current_plan IS DISTINCT FROM OLD.current_plan
       OR NEW.forfait IS DISTINCT FROM OLD.forfait
       OR NEW.solde IS DISTINCT FROM OLD.solde THEN
      RAISE EXCEPTION 'RBAC: un employé ne peut pas modifier directement le plan, l''abonnement ou le solde Patron.'
        USING ERRCODE = '42501';
    END IF;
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
    DROP TRIGGER IF EXISTS trg_efa_guard_patrons_admin_fields ON public.patrons;
    CREATE TRIGGER trg_efa_guard_patrons_admin_fields
      BEFORE UPDATE ON public.patrons
      FOR EACH ROW
      EXECUTE FUNCTION public.efa_guard_patrons_admin_fields();
  END IF;
END $$;

COMMIT;
