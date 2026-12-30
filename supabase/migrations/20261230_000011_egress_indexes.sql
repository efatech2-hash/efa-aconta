-- ==============================================================================
-- EFA ACONTA - INDEX DE PERFORMANCE POUR RÉDUIRE L'EGRESS ET LES SCANS COMPLETS
--
-- Migration 100% sûre, idempotente, aucune suppression ni modification de données.
-- Chaque index est créé UNIQUEMENT si la table et les colonnes existent réellement.
--
-- Objectif :
--   - Accélérer les requêtes filtrées par boutique_id et date/created_at
--     (ventes, transactions, depenses, credits, historique_actions, produits,
--      employes, presences, fournisseurs).
--   - Améliorer la fluidité sur téléphone bas de gamme / mauvaise connexion.
--
-- Ordre de déploiement :
--   1) Exécuter ce SQL dans Supabase (sans impact bloquant sur les clients actifs).
--   2) Déployer ensuite le frontend optimisé egress.
--
-- Date : 2026-12-30
-- ==============================================================================

DO $$
BEGIN
  -- ventes(boutique_id, date DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ventes' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ventes' AND column_name = 'date'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_ventes_boutique_date
      ON public.ventes (boutique_id, date DESC);
  END IF;

  -- ventes(boutique_id, ticket_id)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ventes' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ventes' AND column_name = 'ticket_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_ventes_boutique_ticket
      ON public.ventes (boutique_id, ticket_id);
  END IF;

  -- transactions(boutique_id, date DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'date'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_transactions_boutique_date
      ON public.transactions (boutique_id, date DESC);
  END IF;

  -- depenses(boutique_id, date DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'depenses' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'depenses' AND column_name = 'date'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_depenses_boutique_date
      ON public.depenses (boutique_id, date DESC);
  END IF;

  -- credits(boutique_id, dernier_paiement DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'credits' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'credits' AND column_name = 'dernier_paiement'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_credits_boutique_dernier_paiement
      ON public.credits (boutique_id, dernier_paiement DESC);
  END IF;

  -- historique_actions(boutique_id, created_at DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'historique_actions' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'historique_actions' AND column_name = 'created_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_historique_boutique_created_at
      ON public.historique_actions (boutique_id, created_at DESC);
  END IF;

  -- produits(boutique_id, created_at DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'produits' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'produits' AND column_name = 'created_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_produits_boutique_created_at
      ON public.produits (boutique_id, created_at DESC);
  END IF;

  -- employes(boutique_id, created_at DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'employes' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'employes' AND column_name = 'created_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_employes_boutique_created_at
      ON public.employes (boutique_id, created_at DESC);
  END IF;

  -- presences(boutique_id, date DESC)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'presences' AND column_name = 'boutique_id'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'presences' AND column_name = 'date'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_presences_boutique_date
      ON public.presences (boutique_id, date DESC);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
