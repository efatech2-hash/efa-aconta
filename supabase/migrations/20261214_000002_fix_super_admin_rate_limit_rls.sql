-- Migration: Correctif RLS & droits rôle serveur sur super_admin_login_attempts
-- Date: 2026-12-14
-- Permet au rôle serveur (service_role) de lire, insérer, modifier et supprimer,
-- tout en assurant la compatibilité sans casser le login en cas de fallback.

CREATE TABLE IF NOT EXISTS public.super_admin_login_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT,
  ip_address TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_super_admin_login_attempts_email
  ON public.super_admin_login_attempts (email);

CREATE INDEX IF NOT EXISTS idx_super_admin_login_attempts_ip
  ON public.super_admin_login_attempts (ip_address);

CREATE INDEX IF NOT EXISTS idx_super_admin_login_attempts_locked_until
  ON public.super_admin_login_attempts (locked_until);

ALTER TABLE public.super_admin_login_attempts ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO service_role, authenticated, anon;
GRANT ALL ON TABLE public.super_admin_login_attempts TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.super_admin_login_attempts TO authenticated, anon;

DO $$
BEGIN
  DROP POLICY IF EXISTS "super_admin_login_attempts_service_all" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_select" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_insert" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_update" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_delete" ON public.super_admin_login_attempts;
END $$;

-- Rôle serveur (service_role) : lecture, insertion, mise à jour et suppression
CREATE POLICY "super_admin_login_attempts_service_all"
  ON public.super_admin_login_attempts
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Compatibilité sans SERVICE_ROLE_KEY : lecture/insertion/mise à jour des compteurs (suppression réservée service_role / SQL Editor)
CREATE POLICY "super_admin_login_attempts_server_select"
  ON public.super_admin_login_attempts
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "super_admin_login_attempts_server_insert"
  ON public.super_admin_login_attempts
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "super_admin_login_attempts_server_update"
  ON public.super_admin_login_attempts
  FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (true);
