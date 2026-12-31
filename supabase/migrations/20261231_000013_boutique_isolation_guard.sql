-- ==============================================================================
-- MIGRATION DEFENSIVE : ISOLATION DES BOUTIQUES & GARDE-FOU patron_id
-- Date: 2026-12-31
-- 100% idempotent, aucune suppression de données, aucune rupture d'auth PIN.
--
-- ORDRE DE DÉPLOIEMENT :
--   1. Appliquer cette migration dans Supabase SQL Editor (optionnel mais recommandé).
--   2. Déployer le code frontend/backend mis à jour.
--
-- NOTE IMPORTANTE SUR RLS (public.boutiques) :
--   EFA Aconta utilise une authentification personnalisée Boutique + Code PIN 4 chiffres
--   (sans Supabase Auth email/mot de passe). Les appels clients passent en rôle `anon`,
--   où `auth.uid()` est NULL. Activer brutalement `auth.uid() = patron_id` sur
--   `public.boutiques` couperait immédiatement l'accès à tous les clients en production.
--   L'isolation réelle est assurée côté application par filtrage strict `id` / `patron_id`
--   (suppression de tous les regroupements et replis par téléphone ou nom de boutique).
--   Un durcissement ultérieur côté base nécessitera des JWT personnalisés ou des RPC dédiées.
-- ==============================================================================

-- 1. Backfill défensif : toute boutique sans patron_id est ancrée sur son propre id
--    (ne modifie JAMAIS une sous-boutique qui possède déjà un patron_id valide).
UPDATE public.boutiques
SET patron_id = id
WHERE patron_id IS NULL OR TRIM(patron_id) = '';

-- 2. Trigger défensif BEFORE INSERT : garantit qu'une nouvelle boutique principale
--    ne peut jamais être enregistrée sans patron_id propre.
CREATE OR REPLACE FUNCTION public.ensure_boutique_patron_id()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.patron_id IS NULL OR TRIM(NEW.patron_id) = '' THEN
    NEW.patron_id := NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_boutiques_default_patron_id ON public.boutiques;
CREATE TRIGGER trg_boutiques_default_patron_id
BEFORE INSERT ON public.boutiques
FOR EACH ROW
EXECUTE FUNCTION public.ensure_boutique_patron_id();

-- 3. Index sur patron_id pour des requêtes d'isolation rapides et exactes
CREATE INDEX IF NOT EXISTS idx_boutiques_patron_id
  ON public.boutiques (patron_id);
