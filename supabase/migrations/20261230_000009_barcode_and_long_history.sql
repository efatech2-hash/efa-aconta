-- ============================================================================
-- EFA ACONTA — MIGRATION 9 : Code-barres optionnel + Historique long (> 24h)
-- Fichier : supabase/migrations/20261230_000009_barcode_and_long_history.sql
--
-- SÛRE, IDEMPOTENTE, SANS SUPPRESSION DE DONNÉES.
-- NE TOUCHE PAS public.subscriptions (id, boutique_id, plan, start_date, end_date, status, created_at).
-- À exécuter dans Supabase SQL Editor AVANT le déploiement frontend.
-- ============================================================================

-- 1) Colonne optionnelle code_barre sur public.produits (et miroir aconta_produits si présent)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'produits'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'produits' AND column_name = 'code_barre'
    ) THEN
      ALTER TABLE public.produits ADD COLUMN code_barre TEXT NULL;
    END IF;
    CREATE INDEX IF NOT EXISTS idx_produits_boutique_code_barre
      ON public.produits (boutique_id, code_barre)
      WHERE code_barre IS NOT NULL AND code_barre <> '';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'aconta_produits'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'aconta_produits' AND column_name = 'code_barre'
    ) THEN
      ALTER TABLE public.aconta_produits ADD COLUMN code_barre TEXT NULL;
    END IF;
  END IF;
END $$;

-- 2) Colonne optionnelle ticket_id + index période sur public.historique_actions
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'historique_actions'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'historique_actions' AND column_name = 'ticket_id'
    ) THEN
      ALTER TABLE public.historique_actions ADD COLUMN ticket_id TEXT NULL;
    END IF;
    CREATE INDEX IF NOT EXISTS idx_historique_actions_boutique_created
      ON public.historique_actions (boutique_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_historique_actions_boutique_ticket
      ON public.historique_actions (boutique_id, ticket_id)
      WHERE ticket_id IS NOT NULL AND ticket_id <> '';
  END IF;
END $$;

-- 3) Empêcher la purge 24h sur historique_actions (conserve l'historique > 24h pour le Patron)
-- Ne supprime aucune donnée existante.
CREATE OR REPLACE FUNCTION public.clean_old_historique()
RETURNS void AS $$
BEGIN
  -- Historique des actions conservé au-delà de 24h (Semaine / Mois / 3-6-12 mois / Reçus).
  -- On ne supprime plus public.historique_actions.
  RETURN;
END;
$$ LANGUAGE plpgsql;

NOTIFY pgrst, 'reload schema';
