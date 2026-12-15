-- Migration: Double Authentification (2FA TOTP Google Authenticator) pour Super Admin uniquement
-- Date: 2026-12-14

CREATE TABLE IF NOT EXISTS public.super_admin (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  two_factor_secret TEXT,
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  two_factor_backup_codes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Compatibilité si une table admins existe déjà dans le projet
ALTER TABLE IF EXISTS public.admins ADD COLUMN IF NOT EXISTS two_factor_secret TEXT;
ALTER TABLE IF EXISTS public.admins ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS public.admins ADD COLUMN IF NOT EXISTS two_factor_backup_codes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE INDEX IF NOT EXISTS idx_super_admin_email
  ON public.super_admin (email);

ALTER TABLE public.super_admin ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.super_admin FROM anon, authenticated;
GRANT ALL ON TABLE public.super_admin TO service_role;

DO $$
BEGIN
  DROP POLICY IF EXISTS "super_admin_service_role_all" ON public.super_admin;
END $$;

-- Accès strictement réservé au serveur (service_role) : le frontend ne lit jamais two_factor_secret ni backup_codes
CREATE POLICY "super_admin_service_role_all"
  ON public.super_admin
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
