-- Migration EFA Aconta : 7ème Modification — Pointage / Présences des Employés
-- Sûre, Idempotente, Séparée de transactions et depenses.
-- Ne modifie ni ne supprime aucune donnée existante.

BEGIN;

-- 1. Ajouter l'heure d'arrivée normale sur public.employes (défaut '08:00')
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'employes'
  ) THEN
    ALTER TABLE public.employes
      ADD COLUMN IF NOT EXISTS heure_arrivee_normale TEXT DEFAULT '08:00';

    UPDATE public.employes
    SET heure_arrivee_normale = '08:00'
    WHERE heure_arrivee_normale IS NULL OR TRIM(heure_arrivee_normale) = '';
  END IF;
END $$;

-- 2. Créer la table dédiée public.presences (séparée de transactions et depenses)
CREATE TABLE IF NOT EXISTS public.presences (
  id TEXT PRIMARY KEY,
  patron_id TEXT NOT NULL,
  boutique_id TEXT NOT NULL,
  employe_id TEXT NOT NULL,
  employe_nom TEXT NOT NULL,
  date TEXT NOT NULL, -- Format YYYY-MM-DD (fuseau Africa/Lome)
  heure_arrivee TIMESTAMPTZ,
  heure_depart TIMESTAMPTZ,
  heures_travaillees TEXT, -- Format "10h04" calculé automatiquement
  statut TEXT NOT NULL DEFAULT 'pas_encore_arrive',
  corrige_par_patron BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Un seul pointage par employé et par jour dans une boutique donnée
CREATE UNIQUE INDEX IF NOT EXISTS idx_presences_boutique_employe_date
  ON public.presences (boutique_id, employe_id, date);

CREATE INDEX IF NOT EXISTS idx_presences_boutique_date
  ON public.presences (boutique_id, date DESC);

-- Contrainte sur les statuts autorisés
DO $$
BEGIN
  ALTER TABLE public.presences
    DROP CONSTRAINT IF EXISTS presences_statut_allowed_check;

  ALTER TABLE public.presences
    ADD CONSTRAINT presences_statut_allowed_check
    CHECK (statut IN ('en_boutique', 'pas_encore_arrive', 'parti', 'depart_manquant'));
END $$;

-- RLS activé avec politiques compatibles avec le client EFA Aconta existant
ALTER TABLE public.presences ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'presences' AND policyname = 'presences_select_all'
  ) THEN
    CREATE POLICY presences_select_all ON public.presences FOR SELECT USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'presences' AND policyname = 'presences_insert_all'
  ) THEN
    CREATE POLICY presences_insert_all ON public.presences FOR INSERT WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'presences' AND policyname = 'presences_update_all'
  ) THEN
    CREATE POLICY presences_update_all ON public.presences FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'presences' AND policyname = 'presences_delete_none'
  ) THEN
    CREATE POLICY presences_delete_none ON public.presences FOR DELETE USING (false);
  END IF;
END $$;

COMMIT;
