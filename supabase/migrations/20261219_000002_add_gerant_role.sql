-- Migration EFA Aconta : Ajout du rôle Gérant sur public.employes (Sûre, Idempotente)
-- Ne modifie aucun employé existant. Le DEFAULT reste 'vendeur'.

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'employes'
  ) THEN
    ALTER TABLE public.employes
      DROP CONSTRAINT IF EXISTS employes_role_allowed_check;

    UPDATE public.employes
    SET role = 'vendeur'
    WHERE role IS NULL
       OR TRIM(role) = ''
       OR LOWER(TRIM(role)) NOT IN (
         'gerant', 'gérant', 'gerante', 'gérante',
         'caissier', 'caissière', 'caissiere',
         'vendeur', 'vendeuse'
       );

    ALTER TABLE public.employes
      ALTER COLUMN role SET DEFAULT 'vendeur';

    ALTER TABLE public.employes
      ADD CONSTRAINT employes_role_allowed_check
      CHECK (
        LOWER(role) IN (
          'gerant', 'gérant', 'gerante', 'gérante',
          'caissier', 'caissière', 'caissiere',
          'vendeur', 'vendeuse'
        )
      );
  END IF;
END $$;

COMMIT;
