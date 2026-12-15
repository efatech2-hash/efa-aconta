-- Migration: Rate limit & anti brute-force login Super Admin (3 tentatives max -> blocage 5 min)
-- Date: 2026-12-14
-- Requête de déblocage d'urgence dans Supabase SQL Editor :
-- DELETE FROM public.super_admin_login_attempts WHERE email = 'votre_email@domaine.com';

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

DO $$
BEGIN
  DROP POLICY IF EXISTS "super_admin_login_attempts_service_all" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_select" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_insert" ON public.super_admin_login_attempts;
  DROP POLICY IF EXISTS "super_admin_login_attempts_server_update" ON public.super_admin_login_attempts;
END $$;

-- Accès complet réservé au rôle service_role (backend) et SQL Editor (postgres)
CREATE POLICY "super_admin_login_attempts_service_all"
  ON public.super_admin_login_attempts
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Compatibilité déploiement sans SERVICE_ROLE_KEY : lecture/écriture des compteurs, sans DELETE public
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
