-- ==============================================================================
-- SCRIPT DE VÉRIFICATION RLS & RBAC (À EXÉCUTER DANS SUPABASE SQL EDITOR)
-- Vérifie :
--   1) RLS actif sur toutes les tables critiques
--   2) Caissier Boutique A ne peut pas lire les ventes de Boutique B (0 ligne)
--   3) Caissier ne peut pas s'auto-attribuer role='patron'
--   4) Employé ne peut pas supprimer un audit_log
-- NE MODIFIE AUCUNE DONNÉE DE PRODUCTION (tout est dans BEGIN ... ROLLBACK).
-- ==============================================================================

-- 1. Lister le statut RLS de chaque table critique
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN (
    'ventes', 'depenses', 'produits', 'employes',
    'presences', 'transactions', 'credits', 'boutiques',
    'patrons', 'audit_logs'
  )
ORDER BY tablename;

-- 2. Lister les policies actives par table
SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'ventes', 'depenses', 'produits', 'employes',
    'presences', 'transactions', 'audit_logs'
  )
ORDER BY tablename, policyname;

-- 3. Simulation d'isolation (ROLLBACK garanti à la fin)
BEGIN;

SET LOCAL request.headers = '{"x-efa-boutique-id":"BOUTIQUE_A_TEST","x-efa-actor-role":"caissier"}';
SET LOCAL request.jwt.claims = '{"role":"authenticated","sub":"emp_caissier_a","boutique_id":"BOUTIQUE_A_TEST","efa_role":"caissier"}';

-- Test A : lecture ventes Boutique B => doit retourner 0 ligne
SELECT COUNT(*) AS ventes_boutique_b_visibles_par_a
FROM public.ventes
WHERE boutique_id = 'BOUTIQUE_B_TEST';

-- Test B : lecture presences Boutique B => doit retourner 0 ligne
SELECT COUNT(*) AS presences_boutique_b_visibles_par_a
FROM public.presences
WHERE boutique_id = 'BOUTIQUE_B_TEST';

-- Test C : lecture audit_logs par caissier => doit retourner 0 ligne (Patron uniquement)
SELECT COUNT(*) AS audit_logs_visibles_par_caissier
FROM public.audit_logs;

-- Test D : tentative d'escalade role='patron' sur employes (doit lever une erreur 42501)
DO $$
BEGIN
  UPDATE public.employes SET role = 'patron' WHERE id = 'emp_caissier_a';
  RAISE NOTICE 'ATTENTION : vérifiez le trigger trg_efa_guard_employes_rbac.';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'OK : escalade role=patron bloquée (%).', SQLERRM;
END $$;

-- Test E : tentative de suppression sur audit_logs (doit lever une erreur 42501)
DO $$
BEGIN
  DELETE FROM public.audit_logs WHERE id = 'audit_test';
  RAISE NOTICE 'ATTENTION : vérifiez le trigger trg_efa_audit_logs_no_delete.';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'OK : suppression audit_logs bloquée (%).', SQLERRM;
END $$;

ROLLBACK;
