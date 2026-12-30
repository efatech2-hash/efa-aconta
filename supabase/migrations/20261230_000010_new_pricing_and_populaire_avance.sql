-- ==============================================================================
-- EFA ACONTA - NOUVELLE GRILLE TARIFAIRE + POPULAIRE AVANCÉ
--
-- Migration 100% sûre, complète et idempotente (aucune suppression de données,
-- aucune modification des abonnements en cours : start_date, end_date, plan et
-- status existants restent STRICTEMENT INTACTS).
--
-- Rappel schéma production réel :
--   - public.subscriptions contient uniquement :
--     id, boutique_id, plan, start_date, end_date, status, created_at.
--   - Aucun ALTER TABLE sur des colonnes inexistantes.
--
-- Ce que fait cette migration :
--   1. S'assure que public.subscription_tarifs existe, puis ajoute (IF NOT EXISTS)
--      les colonnes de la nouvelle grille :
--        - populaire_avance_mensuel (3 000 F)
--        - populaire_avance_annuel  (33 000 F)
--        - pro_mensuel              (6 100 F)
--        - pro_annuel               (73 000 F)
--      Sans supprimer les anciennes colonnes historiques (pro_3mois, pro_6mois, pro_1an).
--   2. Si une contrainte CHECK existe sur public.subscriptions.plan et n'inclut pas
--      'populaire_avance', l'élargit proprement pour accepter 'populaire_avance'
--      et 'pro_mensuel' sans toucher aux lignes existantes.
--   3. Si les fonctions/triggers partagés existent déjà (20261113_000002 / 20261224_000007),
--      met à jour les plafonds :
--        - essai            : 7 articles / 1 employé
--        - populaire        : 150 articles / 5 employés
--        - populaire_avance : 400 articles / 7 employés (total toutes boutiques)
--        - pro              : 1 000 articles / 15 employés (total toutes boutiques)
--      Les employés/produits déjà existants au-delà de la limite ne sont JAMAIS
--      supprimés ni bloqués en lecture/édition/vente.
--
-- Ordre de déploiement :
--   1) Exécuter ce script SQL dans Supabase.
--   2) Déployer ensuite le frontend / backend.
--
-- Date : 2026-12-30
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TABLE public.subscription_tarifs (nouvelle grille, sans casser l'historique)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_tarifs (
  id TEXT PRIMARY KEY DEFAULT 'default',
  populaire_mensuel INTEGER NOT NULL DEFAULT 1500 CHECK (populaire_mensuel > 0),
  populaire_annuel INTEGER NOT NULL DEFAULT 16500 CHECK (populaire_annuel > 0),
  populaire_avance_mensuel INTEGER NOT NULL DEFAULT 3000 CHECK (populaire_avance_mensuel > 0),
  populaire_avance_annuel INTEGER NOT NULL DEFAULT 33000 CHECK (populaire_avance_annuel > 0),
  pro_mensuel INTEGER NOT NULL DEFAULT 6100 CHECK (pro_mensuel > 0),
  pro_annuel INTEGER NOT NULL DEFAULT 73000 CHECK (pro_annuel > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

-- Ajout sûr des nouvelles colonnes si la table existait déjà (Mod 9)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'subscription_tarifs'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'subscription_tarifs' AND column_name = 'populaire_avance_mensuel'
    ) THEN
      ALTER TABLE public.subscription_tarifs
        ADD COLUMN populaire_avance_mensuel INTEGER NOT NULL DEFAULT 3000 CHECK (populaire_avance_mensuel > 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'subscription_tarifs' AND column_name = 'populaire_avance_annuel'
    ) THEN
      ALTER TABLE public.subscription_tarifs
        ADD COLUMN populaire_avance_annuel INTEGER NOT NULL DEFAULT 33000 CHECK (populaire_avance_annuel > 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'subscription_tarifs' AND column_name = 'pro_mensuel'
    ) THEN
      ALTER TABLE public.subscription_tarifs
        ADD COLUMN pro_mensuel INTEGER NOT NULL DEFAULT 6100 CHECK (pro_mensuel > 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'subscription_tarifs' AND column_name = 'pro_annuel'
    ) THEN
      ALTER TABLE public.subscription_tarifs
        ADD COLUMN pro_annuel INTEGER NOT NULL DEFAULT 73000 CHECK (pro_annuel > 0);
    END IF;
  END IF;
END $$;

-- Initialiser la ligne 'default' si absente (sans écraser les tarifs personnalisés Admin déjà enregistrés)
INSERT INTO public.subscription_tarifs (
  id,
  populaire_mensuel,
  populaire_annuel,
  populaire_avance_mensuel,
  populaire_avance_annuel,
  pro_mensuel,
  pro_annuel
)
VALUES ('default', 1500, 16500, 3000, 33000, 6100, 73000)
ON CONFLICT (id) DO NOTHING;

-- RLS stricte : lecture publique, écriture réservée à service_role (Admin EFA)
ALTER TABLE public.subscription_tarifs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.subscription_tarifs FROM anon, authenticated;
GRANT SELECT ON TABLE public.subscription_tarifs TO anon, authenticated;
GRANT ALL ON TABLE public.subscription_tarifs TO service_role;

DROP POLICY IF EXISTS "subscription_tarifs_public_read" ON public.subscription_tarifs;
CREATE POLICY "subscription_tarifs_public_read"
  ON public.subscription_tarifs
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "subscription_tarifs_service_role_all" ON public.subscription_tarifs;
CREATE POLICY "subscription_tarifs_service_role_all"
  ON public.subscription_tarifs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ------------------------------------------------------------------------------
-- 2. VÉRIFICATION SÛRE D'UNE ÉVENTUELLE CONTRAINTE CHECK SUR public.subscriptions.plan
--    Ne modifie JAMAIS les données ni start_date / end_date / status.
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'subscriptions' AND column_name = 'plan'
  ) THEN
    FOR v_constraint IN
      SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public'
        AND t.relname = 'subscriptions'
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%plan%'
        AND pg_get_constraintdef(c.oid) NOT ILIKE '%populaire_avance%'
    LOOP
      EXECUTE format('ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS %I', v_constraint.conname);
      EXECUTE 'ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS subscriptions_plan_check';
      EXECUTE $c$
        ALTER TABLE public.subscriptions
          ADD CONSTRAINT subscriptions_plan_check
          CHECK (plan IN (
            'free', 'trial', 'essai', 'expired',
            'populaire', 'populaire_mensuel', 'populaire_annuel', 'prolonge',
            'populaire_avance', 'populaire_avance_mensuel', 'populaire_avance_annuel',
            'pro', 'pro_mensuel', 'pro_annuel', 'pro_3mois', 'pro_6mois',
            'boutique_pro_annuel', 'suite_annuel'
          )) NOT VALID
      $c$;
    END LOOP;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 3. MISE À JOUR SÛRE DE get_patron_effective_plan() (UNIQUEMENT SI EXISTANTE)
--    Ordre strict : populaire_avance AVANT populaire ; pro n'attrape jamais avance/populaire.
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.get_patron_effective_plan(text)') IS NOT NULL THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.get_patron_effective_plan(p_owner_id TEXT)
      RETURNS TEXT
      LANGUAGE plpgsql
      STABLE
      SECURITY DEFINER
      AS $body$
      DECLARE
        v_is_pro BOOLEAN := FALSE;
        v_is_avance BOOLEAN := FALSE;
        v_is_populaire BOOLEAN := FALSE;
      BEGIN
        IF p_owner_id IS NULL OR p_owner_id = '' THEN
          RETURN 'essai';
        END IF;

        -- 1. PRO (y compris anciens clients 25 000 / 50 000 / 90 000 et nouveaux 6 100 / 73 000)
        SELECT EXISTS (
          SELECT 1 FROM public.patrons pat
          WHERE pat.id = p_owner_id
            AND (
              LOWER(COALESCE(pat.subscription_status, '')) = 'pro'
              OR LOWER(COALESCE(pat.subscription_status, '')) LIKE 'pro\_%' ESCAPE '\'
              OR (
                LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%pro%'
                AND LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) NOT LIKE '%prolonge%'
                AND LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) NOT LIKE '%populaire%'
                AND LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) NOT LIKE '%avance%'
                AND LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) NOT LIKE '%16500%'
                AND LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) NOT LIKE '%33000%'
              )
            )
        ) OR EXISTS (
          SELECT 1 FROM public.boutiques b
          WHERE (b.id = p_owner_id OR b.patron_id = p_owner_id)
            AND (
              LOWER(COALESCE(b.plan, '')) = 'pro'
              OR LOWER(COALESCE(b.plan, '')) LIKE 'pro\_%' ESCAPE '\'
              OR COALESCE(b.last_payment_amount, 0) >= 50000
              OR COALESCE(b.last_payment_amount, 0) = 6100
              OR COALESCE(b.last_payment_amount, 0) = 73000
            )
            AND LOWER(COALESCE(b.plan, '')) NOT LIKE '%populaire%'
            AND LOWER(COALESCE(b.plan, '')) NOT LIKE '%avance%'
            AND LOWER(COALESCE(b.plan, '')) NOT LIKE '%prolonge%'
        ) INTO v_is_pro;

        IF v_is_pro THEN
          RETURN 'pro';
        END IF;

        -- 2. POPULAIRE AVANCÉ (doit être testé AVANT 'populaire')
        SELECT EXISTS (
          SELECT 1 FROM public.patrons pat
          WHERE pat.id = p_owner_id
            AND (
              LOWER(COALESCE(pat.subscription_status, '') || ' ' || COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%populaire_avance%'
              OR LOWER(COALESCE(pat.subscription_status, '') || ' ' || COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%avance%'
              OR LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%33000%'
            )
        ) OR EXISTS (
          SELECT 1 FROM public.boutiques b
          WHERE (b.id = p_owner_id OR b.patron_id = p_owner_id)
            AND (
              LOWER(COALESCE(b.plan, '')) LIKE '%populaire_avance%'
              OR LOWER(COALESCE(b.plan, '')) LIKE '%avance%'
              OR LOWER(COALESCE(b.plan, '')) LIKE '%33000%'
              OR COALESCE(b.last_payment_amount, 0) = 33000
            )
        ) INTO v_is_avance;

        IF v_is_avance THEN
          RETURN 'populaire_avance';
        END IF;

        -- 3. POPULAIRE SIMPLE
        SELECT EXISTS (
          SELECT 1 FROM public.patrons pat
          WHERE pat.id = p_owner_id
            AND (
              LOWER(COALESCE(pat.subscription_status, '') || ' ' || COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%populaire%'
              OR LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%16500%'
              OR LOWER(COALESCE(pat.forfait, '') || ' ' || COALESCE(pat.plan, '')) LIKE '%prolonge%'
            )
        ) OR EXISTS (
          SELECT 1 FROM public.boutiques b
          WHERE (b.id = p_owner_id OR b.patron_id = p_owner_id)
            AND (
              LOWER(COALESCE(b.plan, '')) LIKE '%populaire%'
              OR LOWER(COALESCE(b.plan, '')) LIKE '%16500%'
              OR LOWER(COALESCE(b.plan, '')) LIKE '%prolonge%'
            )
        ) INTO v_is_populaire;

        IF v_is_populaire THEN
          RETURN 'populaire';
        END IF;

        RETURN 'essai';
      END;
      $body$;
    $fn$;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 4. MISE À JOUR SÛRE DU TRIGGER PRODUITS (UNIQUEMENT SI EXISTANT & COMPATIBLE)
--    essai=7, populaire=150, populaire_avance=400 (total), pro=1000 (total)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_has_helpers BOOLEAN;
  v_has_cols BOOLEAN;
BEGIN
  v_has_helpers :=
    to_regprocedure('public.resolve_patron_root_id(text,text)') IS NOT NULL
    AND to_regprocedure('public.get_patron_effective_plan(text)') IS NOT NULL;

  SELECT COUNT(*) = 5 INTO v_has_cols
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'produits'
    AND column_name IN ('id', 'patron_id', 'boutique_id', 'status', 'is_deleted');

  IF v_has_helpers AND v_has_cols AND EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'produits'
      AND t.tgname = 'trg_enforce_shared_patron_product_limit'
      AND NOT t.tgisinternal
  ) THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.enforce_shared_patron_product_limit()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      SECURITY DEFINER
      AS $body$
      DECLARE
        v_owner_id TEXT;
        v_store_ids TEXT[];
        v_plan TEXT;
        v_limit INTEGER;
        v_count INTEGER;
      BEGIN
        IF NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.produits WHERE id = NEW.id) THEN
          RETURN NEW;
        END IF;

        IF LOWER(COALESCE(NEW.status, 'active')) = 'deleted' OR COALESCE(NEW.is_deleted, FALSE) = TRUE THEN
          RETURN NEW;
        END IF;

        v_owner_id := public.resolve_patron_root_id(NEW.patron_id, NEW.boutique_id);
        IF v_owner_id IS NULL OR v_owner_id = '' THEN
          RETURN NEW;
        END IF;

        SELECT COALESCE(ARRAY_AGG(DISTINCT b.id), ARRAY[]::TEXT[]) || v_owner_id
        INTO v_store_ids
        FROM public.boutiques b
        WHERE b.id = v_owner_id OR b.patron_id = v_owner_id;

        v_plan := public.get_patron_effective_plan(v_owner_id);
        v_limit := CASE v_plan
          WHEN 'pro' THEN 1000
          WHEN 'populaire_avance' THEN 400
          WHEN 'populaire' THEN 150
          ELSE 7
        END;

        SELECT COUNT(DISTINCT p.id) INTO v_count
        FROM public.produits p
        WHERE (
          p.patron_id = v_owner_id
          OR p.patron_id = ANY(v_store_ids)
          OR p.boutique_id = ANY(v_store_ids)
        )
          AND LOWER(COALESCE(p.status, 'active')) <> 'deleted'
          AND COALESCE(p.is_deleted, FALSE) = FALSE;

        IF v_count >= v_limit THEN
          IF v_plan = 'populaire_avance' THEN
            RAISE EXCEPTION 'Limite atteinte (400 articles au total sur vos 2 boutiques), passez au forfait Boutique Pro Premium (1 000 articles).'
              USING ERRCODE = 'P0001';
          ELSIF v_plan = 'populaire' THEN
            RAISE EXCEPTION 'Limite atteinte (150 articles), passez au forfait supérieur.'
              USING ERRCODE = 'P0001';
          ELSIF v_plan = 'pro' THEN
            RAISE EXCEPTION 'Limite atteinte (1 000 articles au total pour l''abonnement Boutique Pro Premium).'
              USING ERRCODE = 'P0001';
          ELSE
            RAISE EXCEPTION 'Limite atteinte - Essai gratuit = 7 articles max. Passez à Populaire (150 articles).'
              USING ERRCODE = 'P0001';
          END IF;
        END IF;

        RETURN NEW;
      END;
      $body$;
    $fn$;
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 5. MISE À JOUR SÛRE DU TRIGGER EMPLOYÉS (UNIQUEMENT SI EXISTANT & COMPATIBLE)
--    essai=1, populaire=5, populaire_avance=7 (total), pro=15 (total)
--    Les employés déjà enregistrés au-delà de la limite restent intacts.
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_has_helpers BOOLEAN;
  v_has_cols BOOLEAN;
BEGIN
  v_has_helpers :=
    to_regprocedure('public.resolve_patron_root_id(text,text)') IS NOT NULL
    AND to_regprocedure('public.get_patron_effective_plan(text)') IS NOT NULL;

  SELECT COUNT(*) = 5 INTO v_has_cols
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'employes'
    AND column_name IN ('id', 'patron_id', 'boutique_id', 'status', 'is_deleted');

  IF v_has_helpers AND v_has_cols AND EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'employes'
      AND t.tgname = 'trg_enforce_shared_patron_employe_limit'
      AND NOT t.tgisinternal
  ) THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.enforce_shared_patron_employe_limit()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      SECURITY DEFINER
      AS $body$
      DECLARE
        v_owner_id TEXT;
        v_store_ids TEXT[];
        v_plan TEXT;
        v_limit INTEGER;
        v_count INTEGER;
      BEGIN
        IF NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.employes WHERE id = NEW.id) THEN
          RETURN NEW;
        END IF;

        IF LOWER(COALESCE(NEW.status, 'active')) = 'deleted' OR COALESCE(NEW.is_deleted, FALSE) = TRUE THEN
          RETURN NEW;
        END IF;

        v_owner_id := public.resolve_patron_root_id(NEW.patron_id, NEW.boutique_id);
        IF v_owner_id IS NULL OR v_owner_id = '' THEN
          RETURN NEW;
        END IF;

        SELECT COALESCE(ARRAY_AGG(DISTINCT b.id), ARRAY[]::TEXT[]) || v_owner_id
        INTO v_store_ids
        FROM public.boutiques b
        WHERE b.id = v_owner_id OR b.patron_id = v_owner_id;

        v_plan := public.get_patron_effective_plan(v_owner_id);
        v_limit := CASE v_plan
          WHEN 'pro' THEN 15
          WHEN 'populaire_avance' THEN 7
          WHEN 'populaire' THEN 5
          ELSE 1
        END;

        SELECT COUNT(DISTINCT e.id) INTO v_count
        FROM public.employes e
        WHERE (
          e.patron_id = v_owner_id
          OR e.patron_id = ANY(v_store_ids)
          OR e.boutique_id = ANY(v_store_ids)
        )
          AND LOWER(COALESCE(e.status, 'active')) <> 'deleted'
          AND COALESCE(e.is_deleted, FALSE) = FALSE;

        IF v_count >= v_limit THEN
          IF v_plan = 'populaire_avance' THEN
            RAISE EXCEPTION 'Limite atteinte (7 employés au total sur vos 2 boutiques), passez au forfait Boutique Pro Premium (15 employés).'
              USING ERRCODE = 'P0001';
          ELSIF v_plan = 'populaire' THEN
            RAISE EXCEPTION 'Limite atteinte (5 employés), passez au forfait supérieur.'
              USING ERRCODE = 'P0001';
          ELSIF v_plan = 'pro' THEN
            RAISE EXCEPTION 'Limite atteinte (15 employés au total pour l''abonnement Boutique Pro Premium).'
              USING ERRCODE = 'P0001';
          ELSE
            RAISE EXCEPTION '1 employé max en essai gratuit. Passez à Populaire (5 employés), Populaire Avancé (7) ou Boutique Pro Premium (15).'
              USING ERRCODE = 'P0001';
          END IF;
        END IF;

        RETURN NEW;
      END;
      $body$;
    $fn$;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
