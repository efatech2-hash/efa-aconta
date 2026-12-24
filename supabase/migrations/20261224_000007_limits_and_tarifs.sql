-- ==============================================================================
-- EFA ACONTA - MODIFICATION 9 (VERSION CORRIGÉE & SÛRE POUR LA PRODUCTION)
--
-- Constat schéma production réel :
--   - public.subscriptions ne contient PAS limit_articles / limit_vendeurs /
--     limit_appareils (uniquement id, boutique_id, plan, start_date, end_date,
--     status, created_at).
--   - public.boutiques ne contient PAS non plus de colonnes limit_*.
--   - Les limites (Populaire 150/7/5, Pro 600/15/10/3 boutiques, Gratuit 7/1/1)
--     sont gérées dans le code (src/lib/checkLimits.ts, deviceAuth.ts,
--     mesBoutiques.ts, productStorage.ts, server.ts).
--   - Aucun ALTER TABLE sur des colonnes inexistantes n'est effectué ici.
--
-- Ce que fait cette migration (100% idempotente, zéro suppression de données) :
--   1. Crée public.subscription_tarifs (si absente) avec les tarifs par défaut :
--      Populaire 1 500 / 16 500, Pro 25 000 / 50 000 / 90 000.
--      RLS : lecture publique uniquement ; écriture STRICTEMENT réservée à
--      service_role (utilisé côté serveur par l'Admin EFA authentifié).
--   2. Si les anciens triggers partagés (20261113_000002) existent déjà en base
--      avec leurs fonctions et colonnes attendues, met à jour leurs plafonds
--      (Populaire 150 articles / 7 vendeurs, Pro 600 articles / 15 vendeurs)
--      afin qu'ils ne bloquent pas les clients aux anciennes limites (100/300).
--      Sinon, cette étape est ignorée proprement sans aucune erreur.
--
-- Date : 2026-12-24
-- Exécutable plusieurs fois sans erreur ni perte de données.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TABLE DES TARIFS OFFICIELS (modifiable uniquement par Admin EFA via service_role)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_tarifs (
  id TEXT PRIMARY KEY DEFAULT 'default',
  populaire_mensuel INTEGER NOT NULL DEFAULT 1500 CHECK (populaire_mensuel > 0),
  populaire_annuel INTEGER NOT NULL DEFAULT 16500 CHECK (populaire_annuel > 0),
  pro_3mois INTEGER NOT NULL DEFAULT 25000 CHECK (pro_3mois > 0),
  pro_6mois INTEGER NOT NULL DEFAULT 50000 CHECK (pro_6mois > 0),
  pro_1an INTEGER NOT NULL DEFAULT 90000 CHECK (pro_1an > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

INSERT INTO public.subscription_tarifs (
  id,
  populaire_mensuel,
  populaire_annuel,
  pro_3mois,
  pro_6mois,
  pro_1an
)
VALUES ('default', 1500, 16500, 25000, 50000, 90000)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.subscription_tarifs ENABLE ROW LEVEL SECURITY;

-- Lecture publique uniquement (affichage des prix sur la page d'abonnement)
-- Écriture STRICTEMENT interdite à anon / authenticated : réservée à service_role (API Admin EFA)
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
-- 2. MISE À JOUR SÛRE DES TRIGGERS PRODUITS (UNIQUEMENT SI EXISTANTS & COMPATIBLES)
--    Ne crée rien et ne plante jamais si la table, une colonne ou une fonction
--    helper n'existe pas dans la base de production.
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
          WHEN 'pro' THEN 600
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
          IF v_plan = 'populaire' THEN
            RAISE EXCEPTION 'Tu as atteint la limite de 150 articles de l''abonnement Populaire. Passe en Pro pour aller jusqu''à 600 articles.'
              USING ERRCODE = 'P0001';
          ELSIF v_plan = 'pro' THEN
            RAISE EXCEPTION 'Tu as atteint la limite de 600 articles de l''abonnement Pro.'
              USING ERRCODE = 'P0001';
          ELSE
            RAISE EXCEPTION 'Limite atteinte - Essai gratuit = 7 articles max. Passez à Populaire pour 150 articles.'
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
-- 3. MISE À JOUR SÛRE DES TRIGGERS EMPLOYÉS (UNIQUEMENT SI EXISTANTS & COMPATIBLES)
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
          WHEN 'populaire' THEN 7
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
          IF v_plan = 'populaire' THEN
            RAISE EXCEPTION 'Tu as atteint la limite de 7 vendeurs de l''abonnement Populaire.'
              USING ERRCODE = 'P0001';
          ELSIF v_plan = 'pro' THEN
            RAISE EXCEPTION 'Tu as atteint la limite de 15 vendeurs de l''abonnement Pro.'
              USING ERRCODE = 'P0001';
          ELSE
            RAISE EXCEPTION '1 vendeur max en essai gratuit. Passez à Populaire (7 vendeurs) ou Boutique Pro (15 vendeurs).'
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
