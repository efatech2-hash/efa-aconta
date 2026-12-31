-- ==============================================================================
-- MIGRATION : SYSTÈME AMBASSADEUR ATOMIQUE, MISE EN ATTENTE (OPTION A),
--             PRÉSERVATION POPULAIRE AVANCÉ & INDEX UNIQUE filleul_id
-- Date: 2026-12-31
-- 100% non destructif : AUCUNE suppression de données, tables ou colonnes.
--
-- ORDRE DE DÉPLOIEMENT :
--   1. EXÉCUTER D'ABORD les 2 requêtes de contrôle en lecture seule ci-dessous
--      dans Supabase SQL Editor pour vérifier s'il existe des doublons réels :
--
--        SELECT filleul_id, COUNT(*) AS nb, ARRAY_AGG(id ORDER BY created_at) AS ids
--        FROM public.referrals
--        WHERE filleul_id IS NOT NULL AND TRIM(filleul_id) <> ''
--        GROUP BY filleul_id
--        HAVING COUNT(*) > 1;
--
--        SELECT filleul_id, COUNT(*) AS nb, ARRAY_AGG(id) AS ids
--        FROM public.parrainage
--        WHERE filleul_id IS NOT NULL AND TRIM(filleul_id) <> ''
--        GROUP BY filleul_id
--        HAVING COUNT(*) > 1;
--
--      (S'il n'y a aucun doublon, passez directement à l'étape 2.
--       S'il existe des doublons, cette migration s'arrête volontairement avec
--       la liste exacte des IDs — AUCUNE ligne n'est supprimée silencieusement.)
--   2. Exécuter cette migration dans Supabase SQL Editor.
--   3. Déployer le code backend (server.ts) et frontend mis à jour.
-- ==============================================================================

-- 1. Garde-fou préalable contre les doublons réels (aucune suppression silencieuse)
DO $$
DECLARE
  v_dup_ref TEXT;
  v_dup_parr TEXT;
BEGIN
  IF to_regclass('public.referrals') IS NOT NULL THEN
    SELECT string_agg(sub.info, '; ') INTO v_dup_ref
    FROM (
      SELECT filleul_id::text || ' (' || COUNT(*)::text || ' lignes: ' || string_agg(id::text, ',') || ')' AS info
      FROM public.referrals
      WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
      GROUP BY filleul_id
      HAVING COUNT(*) > 1
    ) sub;

    IF v_dup_ref IS NOT NULL THEN
      RAISE EXCEPTION 'Doublons détectés dans public.referrals — aucune suppression effectuée : %', v_dup_ref;
    END IF;
  END IF;

  IF to_regclass('public.parrainage') IS NOT NULL THEN
    SELECT string_agg(sub.info, '; ') INTO v_dup_parr
    FROM (
      SELECT filleul_id::text || ' (' || COUNT(*)::text || ' lignes: ' || string_agg(id::text, ',') || ')' AS info
      FROM public.parrainage
      WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
      GROUP BY filleul_id
      HAVING COUNT(*) > 1
    ) sub;

    IF v_dup_parr IS NOT NULL THEN
      RAISE EXCEPTION 'Doublons détectés dans public.parrainage — aucune suppression effectuée : %', v_dup_parr;
    END IF;
  END IF;
END $$;

-- 2. Colonnes défensives (idempotent, aucune donnée modifiée)
ALTER TABLE public.boutiques
  ADD COLUMN IF NOT EXISTS has_paid_annuel BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS referral_bonus_given BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bonus_days_earned INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS referrals_count INTEGER DEFAULT 0;

ALTER TABLE public.patrons
  ADD COLUMN IF NOT EXISTS has_paid_annuel BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS referral_bonus_given BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bonus_days_earned INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS referrals_count INTEGER DEFAULT 0;

-- 3. Index UNIQUE stricts sur filleul_id (1 seul parrainage / 1 seule récompense par filleul)
CREATE UNIQUE INDEX IF NOT EXISTS uq_referrals_filleul_id
  ON public.referrals (filleul_id)
  WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_parrainage_filleul_id
  ON public.parrainage (filleul_id)
  WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> '';

-- 3. Protection DB : has_paid_annuel ne peut JAMAIS repasser de TRUE à FALSE
CREATE OR REPLACE FUNCTION public.preserve_has_paid_annuel_flag()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(OLD.has_paid_annuel, FALSE) = TRUE THEN
    NEW.has_paid_annuel := TRUE;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_boutiques_preserve_has_paid_annuel ON public.boutiques;
CREATE TRIGGER trg_boutiques_preserve_has_paid_annuel
BEFORE UPDATE ON public.boutiques
FOR EACH ROW
EXECUTE FUNCTION public.preserve_has_paid_annuel_flag();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'patrons' AND column_name = 'has_paid_annuel'
  ) THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_patrons_preserve_has_paid_annuel ON public.patrons';
    EXECUTE '
      CREATE TRIGGER trg_patrons_preserve_has_paid_annuel
      BEFORE UPDATE ON public.patrons
      FOR EACH ROW
      EXECUTE FUNCTION public.preserve_has_paid_annuel_flag()
    ';
  END IF;
END $$;

-- 4. Helper unique : un patron est-il ACTUELLEMENT en abonnement 1 AN payé ?
--    Exclut strictement essai, trial, mensuel, 30j, 6mois, 3mois, prolonge, 1500/3000/6100/50000.
--    Inclut Populaire 1 an (16 500 F), Populaire Avancé 1 an (33 000 F) et Pro 1 an (73 000 / 90 000 F).
CREATE OR REPLACE FUNCTION public.is_patron_on_paid_annual(p_patron_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  btq RECORD;
  pat RECORD;
  v_plan TEXT;
  v_amt NUMERIC := 0;
BEGIN
  IF p_patron_id IS NULL OR TRIM(p_patron_id) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT plan, last_payment_amount, has_paid_annuel
    INTO btq
  FROM public.boutiques
  WHERE id = p_patron_id
  LIMIT 1;

  SELECT plan, forfait, subscription_status, last_payment_amount, has_paid_annuel
    INTO pat
  FROM public.patrons
  WHERE id = p_patron_id
  LIMIT 1;

  v_plan := LOWER(TRIM(COALESCE(
    NULLIF(btq.plan::text, ''),
    NULLIF(pat.plan::text, ''),
    NULLIF(pat.forfait::text, ''),
    NULLIF(pat.subscription_status::text, ''),
    ''
  )));

  v_amt := GREATEST(
    COALESCE(btq.last_payment_amount, 0),
    COALESCE(pat.last_payment_amount, 0)
  );

  -- Si le forfait actif est explicitement mensuel, 6 mois, 3 mois, prolongé ou essai => NON
  IF v_plan LIKE '%mensuel%'
     OR v_plan LIKE '%30j%'
     OR v_plan LIKE '%6mois%'
     OR v_plan LIKE '%3mois%'
     OR v_plan LIKE '%prolonge%'
     OR v_plan IN ('essai', 'trial', 'expired', '')
  THEN
    IF v_plan IN ('', 'essai', 'trial') AND v_amt IN (16500, 33000, 73000, 90000) THEN
      RETURN TRUE;
    END IF;
    IF v_plan = '' AND (COALESCE(btq.has_paid_annuel, FALSE) = TRUE OR COALESCE(pat.has_paid_annuel, FALSE) = TRUE) THEN
      RETURN TRUE;
    END IF;
    RETURN FALSE;
  END IF;

  IF v_amt IN (1500, 3000, 6100, 50000) AND v_plan NOT LIKE '%annuel%' THEN
    RETURN FALSE;
  END IF;

  IF v_plan IN (
       'populaire_annuel',
       'populaire_avance_annuel',
       'pro_annuel',
       'boutique_pro_annuel',
       'suite_annuel'
     )
     OR v_plan LIKE '%annuel%'
     OR v_amt IN (16500, 33000, 73000, 90000)
     OR COALESCE(btq.has_paid_annuel, FALSE) = TRUE
     OR COALESCE(pat.has_paid_annuel, FALSE) = TRUE
  THEN
    RETURN TRUE;
  END IF;

  RETURN FALSE;
END;
$$;

-- 5. RPC ATOMIQUE UNIQUE : reward_referral_bonus(target_filleul_id)
--    - Verrouillage transactionnel FOR UPDATE (anti double clic / double validation).
--    - Règle 1 OPTION A : si le parrain n'est pas encore en 1 an payé, met la récompense
--      EN ATTENTE sur la ligne du filleul (pas d'expiration, débloquée automatiquement dès que
--      le parrain passe en 1 an payé).
--    - Ordre strict : populaire_avance AVANT populaire (ne jamais écraser Avancé en Populaire).
--    - Un seul niveau de parrainage, aucun auto-parrainage, 1 seule récompense par filleul à vie.
--    - +60 jours ajoutés UNIQUEMENT au parrain (jamais au filleul).
CREATE OR REPLACE FUNCTION public.reward_referral_bonus(target_filleul_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  f_btq RECORD;
  ref_row RECORD;
  parr_row RECORD;
  btq_row RECORD;
  pat_row RECORD;
  v_parrain_id TEXT := NULL;
  v_parrain_btq_lookup RECORD;
  v_parrain_nom TEXT := 'Parrain';
  v_ref_code TEXT := NULL;
  p_current_end TIMESTAMPTZ := NOW();
  candidate_ts TIMESTAMPTZ;
  p_new_end TIMESTAMPTZ;
  p_raw_plan TEXT := '';
  p_max_amt NUMERIC := 0;
  p_preserved_plan TEXT := 'essai';
  p_preserved_sub_status TEXT := 'trial';
  p_is_populaire_avance BOOLEAN := FALSE;
  p_is_populaire BOOLEAN := FALSE;
  p_is_pro BOOLEAN := FALSE;
  v_now TIMESTAMPTZ := NOW();
  v_filleul_plan TEXT := '';
  v_new_bonus_days INTEGER := 60;
  v_new_ref_count INTEGER := 1;
  v_ref_id_type TEXT := '';
  v_parr_id_type TEXT := '';
BEGIN
  -- 0. Rejeter les boutiques secondaires btq_sub_...
  IF target_filleul_id IS NULL OR TRIM(target_filleul_id) = '' OR target_filleul_id LIKE 'btq_sub_%' THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', false,
      'error', 'Boutique secondaire non éligible au bonus parrainage'
    );
  END IF;

  -- 1. Verrouillage atomique dans un ordre déterministe (anti-deadlock / anti-course)
  SELECT * INTO f_btq
  FROM public.boutiques
  WHERE id = target_filleul_id
  FOR UPDATE;

  IF FOUND AND f_btq.patron_id IS NOT NULL AND f_btq.patron_id <> '' AND f_btq.patron_id <> target_filleul_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', false,
      'error', 'Boutique secondaire non éligible au bonus parrainage'
    );
  END IF;

  SELECT * INTO ref_row
  FROM public.referrals
  WHERE filleul_id = target_filleul_id
  LIMIT 1
  FOR UPDATE;

  SELECT * INTO parr_row
  FROM public.parrainage
  WHERE filleul_id = target_filleul_id
  LIMIT 1
  FOR UPDATE;

  -- 2. Vérification anti double récompense (Règle 4 : 1 seule fois pour toujours)
  IF (FOUND AND (
        parr_row.status IN ('valide', 'paid')
        OR COALESCE(parr_row.mois_gagnes, 0) > 0
        OR parr_row.date_abo_1an IS NOT NULL
     ))
     OR (ref_row.id IS NOT NULL AND (
        COALESCE(ref_row.reward_given, FALSE) = TRUE
        OR ref_row.status = 'paid'
     ))
     OR COALESCE(f_btq.referral_bonus_given, FALSE) = TRUE
  THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', true,
      'error', 'Bonus +60 jours déjà accordé pour ce filleul'
    );
  END IF;

  -- 3. Résoudre le parrain direct (uniquement par lien/code de parrainage, JAMAIS téléphone/nom)
  v_parrain_id := COALESCE(NULLIF(ref_row.parrain_id::text, ''), NULLIF(parr_row.parrain_id::text, ''));
  v_ref_code := UPPER(TRIM(COALESCE(
    NULLIF(ref_row.parrain_code::text, ''),
    NULLIF(parr_row.lien_code::text, ''),
    NULLIF(f_btq.referred_by_code::text, ''),
    NULLIF(f_btq.referred_by::text, ''),
    ''
  )));

  IF (v_parrain_id IS NULL OR v_parrain_id LIKE 'EFA-%') AND v_ref_code <> '' THEN
    SELECT id, patron_id, proprietaire, nom_boutique
      INTO v_parrain_btq_lookup
    FROM public.boutiques
    WHERE UPPER(COALESCE(referral_code, '')) = v_ref_code
       OR UPPER(COALESCE(code_parrainage, '')) = v_ref_code
    LIMIT 1;
    IF FOUND THEN
      v_parrain_id := CASE
        WHEN v_parrain_btq_lookup.patron_id IS NOT NULL AND v_parrain_btq_lookup.patron_id <> ''
          THEN v_parrain_btq_lookup.patron_id
        ELSE v_parrain_btq_lookup.id
      END;
      v_parrain_nom := COALESCE(NULLIF(v_parrain_btq_lookup.proprietaire, ''), NULLIF(v_parrain_btq_lookup.nom_boutique, ''), 'Parrain');
    END IF;
  END IF;

  IF v_parrain_id IS NULL OR v_parrain_id = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', false,
      'error', 'Aucun parrainage trouvé pour ce filleul'
    );
  END IF;

  -- Résoudre si v_parrain_id pointe vers une sous-boutique
  SELECT id, patron_id, proprietaire, nom_boutique
    INTO v_parrain_btq_lookup
  FROM public.boutiques
  WHERE id = v_parrain_id
  LIMIT 1;

  IF FOUND THEN
    IF v_parrain_btq_lookup.patron_id IS NOT NULL AND v_parrain_btq_lookup.patron_id <> '' AND v_parrain_btq_lookup.patron_id <> v_parrain_id THEN
      v_parrain_id := v_parrain_btq_lookup.patron_id;
    END IF;
    v_parrain_nom := COALESCE(NULLIF(v_parrain_btq_lookup.proprietaire, ''), NULLIF(v_parrain_btq_lookup.nom_boutique, ''), v_parrain_nom);
  END IF;

  -- Règle 8 : Auto-parrainage strictement interdit
  IF v_parrain_id = target_filleul_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', false,
      'error', 'Auto-parrainage interdit'
    );
  END IF;

  -- Verrouiller la ligne du parrain avant lecture/calcul
  SELECT * INTO btq_row FROM public.boutiques WHERE id = v_parrain_id FOR UPDATE;
  SELECT * INTO pat_row FROM public.patrons WHERE id = v_parrain_id FOR UPDATE;

  v_parrain_nom := COALESCE(
    NULLIF(btq_row.proprietaire, ''),
    NULLIF(btq_row.nom_boutique, ''),
    NULLIF(pat_row.nom, ''),
    v_parrain_nom,
    'Parrain'
  );

  v_filleul_plan := COALESCE(NULLIF(f_btq.plan::text, ''), NULLIF(ref_row.filleul_plan::text, ''), '');

  -- 4. Règle 1 (OPTION A) : Si le parrain n'est PAS encore en abonnement 1 AN payé,
  --    la récompense reste EN ATTENTE (aucune expiration, débloquée dès son passage en 1 an).
  IF NOT public.is_patron_on_paid_annual(v_parrain_id) THEN
    -- Marquer le filleul comme ayant payé 1 an (sans jamais marquer referral_bonus_given = TRUE)
    UPDATE public.boutiques
    SET has_paid_annuel = TRUE,
        updated_at = v_now
    WHERE id = target_filleul_id;

    UPDATE public.patrons
    SET has_paid_annuel = TRUE
    WHERE id = target_filleul_id;

    IF ref_row.id IS NOT NULL THEN
      UPDATE public.referrals
      SET status = 'awaiting_parrain_annual',
          reward_given = FALSE,
          filleul_plan = v_filleul_plan
      WHERE id = ref_row.id;
    ELSE
      SELECT data_type INTO v_ref_id_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'referrals' AND column_name = 'id';

      IF v_ref_id_type = 'uuid' THEN
        INSERT INTO public.referrals (
          id, parrain_id, filleul_id, status, reward_given, parrain_code,
          parrain_nom, filleul_nom, filleul_plan, created_at
        ) VALUES (
          gen_random_uuid(),
          v_parrain_id,
          target_filleul_id,
          'awaiting_parrain_annual',
          FALSE,
          NULLIF(v_ref_code, ''),
          v_parrain_nom,
          COALESCE(f_btq.nom_boutique, 'Filleul'),
          v_filleul_plan,
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN public.referrals.reward_given THEN public.referrals.status ELSE 'awaiting_parrain_annual' END,
          filleul_plan = EXCLUDED.filleul_plan;
      ELSE
        INSERT INTO public.referrals (
          id, parrain_id, filleul_id, status, reward_given, parrain_code,
          parrain_nom, filleul_nom, filleul_plan, created_at
        ) VALUES (
          'ref_' || target_filleul_id,
          v_parrain_id,
          target_filleul_id,
          'awaiting_parrain_annual',
          FALSE,
          NULLIF(v_ref_code, ''),
          v_parrain_nom,
          COALESCE(f_btq.nom_boutique, 'Filleul'),
          v_filleul_plan,
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN public.referrals.reward_given THEN public.referrals.status ELSE 'awaiting_parrain_annual' END,
          filleul_plan = EXCLUDED.filleul_plan;
      END IF;
    END IF;

    IF parr_row.id IS NOT NULL THEN
      UPDATE public.parrainage
      SET status = 'en_attente_parrain',
          mois_gagnes = 0,
          date_abo_1an = NULL
      WHERE id = parr_row.id;
    ELSE
      SELECT data_type INTO v_parr_id_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'parrainage' AND column_name = 'id';

      IF v_parr_id_type = 'uuid' THEN
        INSERT INTO public.parrainage (
          id, parrain_id, filleul_id, boutique_id, filleul_nom, lien_code,
          filleul_phone, status, mois_gagnes, date_inscription
        ) VALUES (
          gen_random_uuid(),
          v_parrain_id,
          target_filleul_id,
          target_filleul_id,
          COALESCE(f_btq.nom_boutique, 'Filleul'),
          COALESCE(NULLIF(v_ref_code, ''), ''),
          '',
          'en_attente_parrain',
          0,
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN public.parrainage.status IN ('valide', 'paid') THEN public.parrainage.status ELSE 'en_attente_parrain' END;
      ELSE
        INSERT INTO public.parrainage (
          id, parrain_id, filleul_id, boutique_id, filleul_nom, lien_code,
          filleul_phone, status, mois_gagnes, date_inscription
        ) VALUES (
          'parr_' || target_filleul_id,
          v_parrain_id,
          target_filleul_id,
          target_filleul_id,
          COALESCE(f_btq.nom_boutique, 'Filleul'),
          COALESCE(NULLIF(v_ref_code, ''), ''),
          '',
          'en_attente_parrain',
          0,
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN public.parrainage.status IN ('valide', 'paid') THEN public.parrainage.status ELSE 'en_attente_parrain' END;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'pending', true,
      'already_rewarded', false,
      'parrain_id', v_parrain_id,
      'parrain_nom', v_parrain_nom,
      'parrain_code', NULLIF(v_ref_code, ''),
      'filleul_id', target_filleul_id,
      'reason', 'Récompense en attente : le parrain doit passer en abonnement 1 an payé pour débloquer ses 60 jours gratuits'
    );
  END IF;

  -- 5. Calcul nouvelle date (+60 jours sur la date d'expiration maximale future du parrain)
  p_current_end := v_now;
  FOR candidate_ts IN
    SELECT ts FROM (VALUES
      (btq_row.subscription_end_date),
      (NULLIF(btq_row.subscription_end::text, '')::timestamptz),
      (pat_row.subscription_end_date),
      (NULLIF(pat_row.subscription_end::text, '')::timestamptz),
      (NULLIF(pat_row.fin_abonnement::text, '')::timestamptz),
      (NULLIF(pat_row.abonnement_expire::text, '')::timestamptz)
    ) AS v(ts)
    WHERE ts IS NOT NULL
  LOOP
    IF candidate_ts > p_current_end THEN
      p_current_end := candidate_ts;
    END IF;
  END LOOP;

  p_new_end := p_current_end + INTERVAL '60 days';

  -- 6. Préservation EXACTE du forfait du parrain
  --    ORDRE CRITIQUE : populaire_avance TOUJOURS testé AVANT populaire !
  p_raw_plan := LOWER(TRIM(COALESCE(
    NULLIF(btq_row.plan::text, ''),
    NULLIF(pat_row.plan::text, ''),
    NULLIF(pat_row.forfait::text, ''),
    NULLIF(pat_row.subscription_status::text, ''),
    ''
  )));

  IF p_raw_plan IN ('', 'essai', 'trial', 'expired') THEN
    p_raw_plan := LOWER(TRIM(COALESCE(
      NULLIF(pat_row.forfait::text, ''),
      NULLIF(pat_row.subscription_status::text, ''),
      NULLIF(pat_row.plan::text, ''),
      p_raw_plan
    )));
  END IF;

  p_max_amt := GREATEST(
    COALESCE(btq_row.last_payment_amount, 0),
    COALESCE(pat_row.last_payment_amount, 0)
  );

  IF p_raw_plan LIKE '%populaire_avance%'
     OR p_raw_plan LIKE '%pop_avance%'
     OR p_raw_plan LIKE '%avance%'
     OR p_raw_plan LIKE '%avancé%'
     OR p_raw_plan LIKE '%33000%'
     OR (p_max_amt IN (33000, 3000) AND p_raw_plan NOT LIKE '%pro%')
  THEN
    p_is_populaire_avance := TRUE;
    p_preserved_plan := CASE
      WHEN NULLIF(btq_row.plan::text, '') IS NOT NULL AND LOWER(btq_row.plan::text) LIKE '%avance%'
        THEN btq_row.plan::text
      WHEN NULLIF(pat_row.forfait::text, '') IS NOT NULL AND LOWER(pat_row.forfait::text) LIKE '%avance%'
        THEN pat_row.forfait::text
      ELSE 'populaire_avance'
    END;
    p_preserved_sub_status := 'populaire_avance';
  ELSIF p_raw_plan LIKE '%populaire%'
     OR p_raw_plan LIKE '%16500%'
     OR p_raw_plan LIKE '%prolonge%'
     OR (p_max_amt = 16500 AND p_raw_plan NOT LIKE '%pro%')
  THEN
    p_is_populaire := TRUE;
    p_preserved_plan := CASE
      WHEN NULLIF(btq_row.plan::text, '') IS NOT NULL AND LOWER(btq_row.plan::text) LIKE '%populaire%'
        THEN btq_row.plan::text
      WHEN NULLIF(pat_row.forfait::text, '') IS NOT NULL AND LOWER(pat_row.forfait::text) LIKE '%populaire%'
        THEN pat_row.forfait::text
      ELSE 'populaire'
    END;
    p_preserved_sub_status := 'populaire';
  ELSIF p_raw_plan = 'pro'
     OR (p_raw_plan LIKE 'pro\_%' ESCAPE '\')
     OR (p_raw_plan LIKE '%pro%' AND p_raw_plan NOT LIKE '%prolonge%')
     OR p_max_amt >= 50000
     OR p_max_amt IN (73000, 6100)
  THEN
    p_is_pro := TRUE;
    p_preserved_plan := COALESCE(NULLIF(btq_row.plan::text, ''), NULLIF(pat_row.forfait::text, ''), 'pro');
    IF LOWER(p_preserved_plan) IN ('', 'essai', 'trial') THEN
      p_preserved_plan := 'pro';
    END IF;
    p_preserved_sub_status := 'pro';
  ELSE
    p_preserved_plan := COALESCE(NULLIF(btq_row.plan::text, ''), 'essai');
    p_preserved_sub_status := 'trial';
  END IF;

  -- 7. Valider referrals & parrainage (atomiquement, sous le verrou FOR UPDATE)
  IF ref_row.id IS NOT NULL THEN
    UPDATE public.referrals
    SET status = 'paid',
        reward_given = TRUE,
        reward_date = v_now,
        filleul_plan = v_filleul_plan
    WHERE id = ref_row.id;
  ELSE
    SELECT data_type INTO v_ref_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'referrals' AND column_name = 'id';

    IF v_ref_id_type = 'uuid' THEN
      INSERT INTO public.referrals (
        id, parrain_id, filleul_id, status, reward_given, parrain_code,
        parrain_nom, filleul_nom, filleul_plan, reward_date, created_at
      ) VALUES (
        gen_random_uuid(),
        v_parrain_id,
        target_filleul_id,
        'paid',
        TRUE,
        NULLIF(v_ref_code, ''),
        v_parrain_nom,
        COALESCE(f_btq.nom_boutique, 'Filleul'),
        v_filleul_plan,
        v_now,
        v_now
      );
    ELSE
      INSERT INTO public.referrals (
        id, parrain_id, filleul_id, status, reward_given, parrain_code,
        parrain_nom, filleul_nom, filleul_plan, reward_date, created_at
      ) VALUES (
        'ref_' || target_filleul_id,
        v_parrain_id,
        target_filleul_id,
        'paid',
        TRUE,
        NULLIF(v_ref_code, ''),
        v_parrain_nom,
        COALESCE(f_btq.nom_boutique, 'Filleul'),
        v_filleul_plan,
        v_now,
        v_now
      );
    END IF;
  END IF;

  IF parr_row.id IS NOT NULL THEN
    UPDATE public.parrainage
    SET status = 'valide',
        mois_gagnes = 2,
        date_abo_1an = v_now
    WHERE id = parr_row.id;
  ELSE
    SELECT data_type INTO v_parr_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'parrainage' AND column_name = 'id';

    IF v_parr_id_type = 'uuid' THEN
      INSERT INTO public.parrainage (
        id, parrain_id, filleul_id, boutique_id, filleul_nom, lien_code,
        filleul_phone, status, mois_gagnes, date_abo_1an, date_inscription
      ) VALUES (
        gen_random_uuid(),
        v_parrain_id,
        target_filleul_id,
        target_filleul_id,
        COALESCE(f_btq.nom_boutique, 'Filleul'),
        COALESCE(NULLIF(v_ref_code, ''), ''),
        '',
        'valide',
        2,
        v_now,
        v_now
      );
    ELSE
      INSERT INTO public.parrainage (
        id, parrain_id, filleul_id, boutique_id, filleul_nom, lien_code,
        filleul_phone, status, mois_gagnes, date_abo_1an, date_inscription
      ) VALUES (
        'parr_' || target_filleul_id,
        v_parrain_id,
        target_filleul_id,
        target_filleul_id,
        COALESCE(f_btq.nom_boutique, 'Filleul'),
        COALESCE(NULLIF(v_ref_code, ''), ''),
        '',
        'valide',
        2,
        v_now,
        v_now
      );
    END IF;
  END IF;

  -- Calcul exact depuis la source de vérité referrals (jamais de dérive)
  SELECT
    (COUNT(DISTINCT CASE WHEN (reward_given = TRUE OR status = 'paid') THEN filleul_id END)::int * 60),
    COUNT(DISTINCT filleul_id)::int
  INTO v_new_bonus_days, v_new_ref_count
  FROM public.referrals
  WHERE parrain_id = v_parrain_id
    AND filleul_id IS NOT NULL
    AND filleul_id <> v_parrain_id;

  v_new_bonus_days := GREATEST(COALESCE(v_new_bonus_days, 0), 60);
  v_new_ref_count := GREATEST(COALESCE(v_new_ref_count, 0), 1);

  -- 8. Prolonger le PARRAIN SEUL (+60 jours) EN CONSERVANT SON FORFAIT EXACT
  UPDATE public.boutiques
  SET subscription_end_date = p_new_end,
      subscription_end = p_new_end::text,
      plan = p_preserved_plan,
      is_active = TRUE,
      status = 'active',
      bonus_days_earned = v_new_bonus_days,
      referrals_count = v_new_ref_count,
      updated_at = v_now
  WHERE id = v_parrain_id;

  -- Si Pro ou Populaire Avancé, propager la nouvelle date d'expiration aux boutiques secondaires du parrain
  IF p_is_pro OR p_is_populaire_avance THEN
    UPDATE public.boutiques
    SET subscription_end_date = p_new_end,
        subscription_end = p_new_end::text,
        plan = p_preserved_plan,
        is_active = TRUE,
        status = 'active',
        updated_at = v_now
    WHERE patron_id = v_parrain_id AND id <> v_parrain_id;
  END IF;

  UPDATE public.profiles
  SET subscription_end_date = p_new_end
  WHERE id = v_parrain_id;

  UPDATE public.patrons
  SET subscription_end_date = p_new_end,
      subscription_end = p_new_end::text,
      fin_abonnement = p_new_end::text,
      abonnement_expire = p_new_end::text,
      subscription_status = p_preserved_sub_status,
      plan = p_preserved_plan,
      forfait = p_preserved_plan,
      is_active = TRUE,
      statut = 'ACTIF'
  WHERE id = v_parrain_id;

  -- 9. Marquer le filleul comme ayant déjà déclenché son bonus (sans prolonger sa date de fin !)
  UPDATE public.boutiques
  SET referral_bonus_given = TRUE,
      has_paid_annuel = TRUE,
      updated_at = v_now
  WHERE id = target_filleul_id;

  UPDATE public.patrons
  SET referral_bonus_given = TRUE,
      has_paid_annuel = TRUE
  WHERE id = target_filleul_id;

  -- Règle 5 : STRICTEMENT 1 seul niveau — aucun bonus propagé au parrain du parrain !
  RETURN jsonb_build_object(
    'success', true,
    'pending', false,
    'already_rewarded', false,
    'bonus_days', 60,
    'parrain_id', v_parrain_id,
    'parrain_nom', v_parrain_nom,
    'parrain_code', NULLIF(v_ref_code, ''),
    'filleul_id', target_filleul_id,
    'preserved_plan', p_preserved_plan,
    'preserved_sub_status', p_preserved_sub_status,
    'parrain_new_end', p_new_end
  );
END;
$$;

-- 6. RPC DÉBLOCAGE AUTOMATIQUE DES RÉCOMPENSES EN ATTENTE (Option A)
--    Appelé automatiquement quand un parrain passe en abonnement 1 AN payé.
--    Chaque filleul en attente est traité via reward_referral_bonus (verrou atomique, 1 seule fois).
CREATE OR REPLACE FUNCTION public.unlock_pending_referral_bonuses(p_parrain_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_filleul_id TEXT;
  v_res JSONB;
  v_unlocked_count INTEGER := 0;
  v_unlocked_ids TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF p_parrain_id IS NULL OR TRIM(p_parrain_id) = '' OR p_parrain_id LIKE 'btq_sub_%' THEN
    RETURN jsonb_build_object('success', false, 'unlocked_count', 0, 'total_bonus_days', 0);
  END IF;

  IF NOT public.is_patron_on_paid_annual(p_parrain_id) THEN
    RETURN jsonb_build_object('success', false, 'unlocked_count', 0, 'total_bonus_days', 0, 'reason', 'Parrain non abonné 1 an');
  END IF;

  FOR v_filleul_id IN
    SELECT DISTINCT fid FROM (
      SELECT r.filleul_id::text AS fid
      FROM public.referrals r
      WHERE r.parrain_id = p_parrain_id
        AND r.status = 'awaiting_parrain_annual'
        AND COALESCE(r.reward_given, FALSE) = FALSE
        AND r.filleul_id IS NOT NULL
        AND r.filleul_id::text <> p_parrain_id
      UNION
      SELECT p.filleul_id::text AS fid
      FROM public.parrainage p
      WHERE p.parrain_id = p_parrain_id
        AND p.status = 'en_attente_parrain'
        AND COALESCE(p.mois_gagnes, 0) = 0
        AND p.filleul_id IS NOT NULL
        AND p.filleul_id::text <> p_parrain_id
    ) pending_list
    ORDER BY fid ASC
  LOOP
    v_res := public.reward_referral_bonus(v_filleul_id);
    IF COALESCE((v_res ->> 'success')::boolean, FALSE) = TRUE THEN
      v_unlocked_count := v_unlocked_count + 1;
      v_unlocked_ids := array_append(v_unlocked_ids, v_filleul_id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'parrain_id', p_parrain_id,
    'unlocked_count', v_unlocked_count,
    'total_bonus_days', v_unlocked_count * 60,
    'unlocked_filleuls', v_unlocked_ids
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
