-- Migration: Optional performance indexes for faster boutique-scoped queries (safe & idempotent)
-- Date: 2026-12-09

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='ventes' AND column_name='boutique_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='ventes' AND column_name='date') THEN
    CREATE INDEX IF NOT EXISTS idx_ventes_boutique_date ON public.ventes (boutique_id, date DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='transactions' AND column_name='boutique_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='transactions' AND column_name='date') THEN
    CREATE INDEX IF NOT EXISTS idx_transactions_boutique_date ON public.transactions (boutique_id, date DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='depenses' AND column_name='boutique_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='depenses' AND column_name='date') THEN
    CREATE INDEX IF NOT EXISTS idx_depenses_boutique_date ON public.depenses (boutique_id, date DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='credits' AND column_name='boutique_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='credits' AND column_name='dernier_paiement') THEN
    CREATE INDEX IF NOT EXISTS idx_credits_boutique_dernier_paiement ON public.credits (boutique_id, dernier_paiement DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='produits' AND column_name='boutique_id') THEN
    CREATE INDEX IF NOT EXISTS idx_produits_boutique_id ON public.produits (boutique_id);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='produits' AND column_name='patron_id') THEN
    CREATE INDEX IF NOT EXISTS idx_produits_patron_id ON public.produits (patron_id);
  END IF;
END $$;
