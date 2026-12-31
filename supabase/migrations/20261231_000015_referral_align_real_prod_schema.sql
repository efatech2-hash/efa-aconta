-- ==============================================================================
-- MIGRATION 000015 : ALIGNEMENT STRICT DES RPC AMBASSADEUR SUR LE SCHÉMA RÉEL
--                    DE PRODUCTION (ZÉRO COLONNE INVENTÉE, ZÉRO DDL DESTRUCTIF)
-- Date: 2026-12-31
--
-- POURQUOI :
--   En production, les colonnes suivantes n'existent PAS (erreur 42703) :
--     - public.parrainage : mois_gagnes, date_abo_1an, filleul_nom, filleul_phone,
--                           created_at, updated_at
--     - public.patrons    : plan, forfait, last_payment_amount, subscription_end,
--                           fin_abonnement, statut
--     - public.referrals  : filleul_plan, parrain_nom, filleul_nom
--     - public.boutiques  : code_parrainage (le code est dans referral_code)
--
-- CHOIX D'ARCHITECTURE :
--   Réécriture des 3 RPC pour ne référencer QUE les colonnes réelles confirmées
--   via information_schema.columns en production (AUCUN ALTER TABLE, AUCUNE
--   duplication de colonnes, AUCUNE suppression de données/tables/colonnes).
--   - Le plan et le montant du parrain/filleul sont lus depuis public.boutiques
--     (source unique : boutiques.plan, boutiques.last_payment_amount), avec
--     fallback sûr sur public.patrons.subscription_status et has_paid_annuel.
--   - Les champs optionnels historiques (parr_row.mois_gagnes, parr_row.date_abo_1an)
--     sont lus de façon défensive via to_jsonb(parr_row)->>'...' (ne plante jamais
--     même si la colonne est absente).
--   - Option A, +60 jours, préservation stricte de Populaire Avancé AVANT Populaire,
--     verrous FOR UPDATE et index UNIQUE sur filleul_id restent strictement inchangés.
-- ==============================================================================

-- 1. Helper unique : un patron est-il ACTUELLEMENT en abonnement 1 AN payé ?
--    Source de vérité du forfait : public.boutiques.plan & public.boutiques.last_payment_amount
--    (fallback sur public.patrons.subscription_status et has_paid_annuel).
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
  v_btq_found BOOLEAN := FALSE;
BEGIN
  IF p_patron_id IS NULL OR TRIM(p_patron_id) = '' THEN
    RETURN FALSE;
  END IF;

  -- Chercher d'abord la boutique principale par id = p_patron_id
  SELECT plan, last_payment_amount, has_paid_annuel
    INTO btq
  FROM public.boutiques
  WHERE id = p_patron_id
  LIMIT 1;
  v_btq_found := FOUND;

  -- Fallback si la boutique principale a un id différent de patron_id
  IF NOT v_btq_found THEN
    SELECT plan, last_payment_amount, has_paid_annuel
      INTO btq
    FROM public.boutiques
    WHERE patron_id = p_patron_id
    ORDER BY created_at ASC NULLS LAST
    LIMIT 1;
    v_btq_found := FOUND;
  END IF;

  SELECT subscription_status, has_paid_annuel
    INTO pat
  FROM public.patrons
  WHERE id = p_patron_id
  LIMIT 1;

  v_plan := LOWER(TRIM(COALESCE(
    NULLIF(btq.plan::text, ''),
    NULLIF(pat.subscription_status::text, ''),
    ''
  )));

  IF v_btq_found THEN
    v_amt := COALESCE(btq.last_payment_amount, 0);
  END IF;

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
    IF v_plan = '' AND (
      (v_btq_found AND COALESCE(btq.has_paid_annuel, FALSE) = TRUE)
      OR COALESCE(pat.has_paid_annuel, FALSE) = TRUE
    ) THEN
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
     OR (v_btq_found AND COALESCE(btq.has_paid_annuel, FALSE) = TRUE)
     OR COALESCE(pat.has_paid_annuel, FALSE) = TRUE
  THEN
    RETURN TRUE;
  END IF;

  RETURN FALSE;
END;
$$;

-- 2. RPC ATOMIQUE UNIQUE : reward_referral_bonus(target_filleul_id)
--    100% aligné sur les colonnes réelles de production :
--      boutiques, patrons, referrals, parrainage
CREATE OR REPLACE FUNCTION public.reward_referral_bonus(target_filleul_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  f_btq RECORD;
  f_pat RECORD;
  ref_row RECORD;
  parr_row RECORD;
  btq_row RECORD;
  pat_row RECORD;
  v_f_btq_found BOOLEAN := FALSE;
  v_f_pat_found BOOLEAN := FALSE;
  v_ref_found BOOLEAN := FALSE;
  v_parr_found BOOLEAN := FALSE;
  v_parr_btq_found BOOLEAN := FALSE;
  v_parr_pat_found BOOLEAN := FALSE;
  v_parrain_id TEXT := NULL;
  v_parrain_btq_lookup RECORD;
  v_parrain_pat_lookup RECORD;
  v_parrain_nom TEXT := 'Parrain';
  v_ref_code TEXT := NULL;
  v_parr_status_txt TEXT := '';
  v_parr_json JSONB := '{}'::jsonb;
  v_parr_mois_gagnes NUMERIC := 0;
  v_parr_date_abo_1an TEXT := '';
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
  v_f_btq_found := FOUND;

  IF v_f_btq_found AND f_btq.patron_id IS NOT NULL AND f_btq.patron_id <> '' AND f_btq.patron_id <> target_filleul_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', false,
      'error', 'Boutique secondaire non éligible au bonus parrainage'
    );
  END IF;

  SELECT * INTO f_pat
  FROM public.patrons
  WHERE id = target_filleul_id
  FOR UPDATE;
  v_f_pat_found := FOUND;

  SELECT * INTO ref_row
  FROM public.referrals
  WHERE filleul_id = target_filleul_id
  LIMIT 1
  FOR UPDATE;
  v_ref_found := FOUND;

  SELECT * INTO parr_row
  FROM public.parrainage
  WHERE filleul_id = target_filleul_id
  LIMIT 1
  FOR UPDATE;
  v_parr_found := FOUND;

  -- Lecture défensive de parrainage (supporte l'absence de mois_gagnes / date_abo_1an en prod)
  IF v_parr_found THEN
    v_parr_json := to_jsonb(parr_row);
    v_parr_status_txt := LOWER(TRIM(COALESCE(NULLIF(parr_row.status::text, ''), NULLIF(parr_row.statut::text, ''), '')));
    v_parr_date_abo_1an := COALESCE(NULLIF(v_parr_json->>'date_abo_1an', ''), '');
    IF (v_parr_json->>'mois_gagnes') ~ '^\-?[0-9]+(\.[0-9]+)?$' THEN
      v_parr_mois_gagnes := (v_parr_json->>'mois_gagnes')::numeric;
    ELSE
      v_parr_mois_gagnes := 0;
    END IF;
  END IF;

  -- 2. Vérification anti double récompense (Règle 4 : 1 seule fois pour toujours)
  IF (v_parr_found AND (
        v_parr_status_txt IN ('valide', 'paid')
        OR v_parr_mois_gagnes > 0
        OR v_parr_date_abo_1an <> ''
     ))
     OR (v_ref_found AND (
        COALESCE(ref_row.reward_given, FALSE) = TRUE
        OR LOWER(TRIM(COALESCE(ref_row.status::text, ''))) = 'paid'
     ))
     OR (v_f_btq_found AND COALESCE(f_btq.referral_bonus_given, FALSE) = TRUE)
     OR (v_f_pat_found AND COALESCE(f_pat.referral_bonus_given, FALSE) = TRUE)
  THEN
    RETURN jsonb_build_object(
      'success', false,
      'pending', false,
      'already_rewarded', true,
      'error', 'Bonus +60 jours déjà accordé pour ce filleul'
    );
  END IF;

  -- 3. Résoudre le parrain direct (uniquement par lien/code de parrainage, JAMAIS téléphone/nom)
  v_parrain_id := COALESCE(
    CASE WHEN v_ref_found THEN NULLIF(ref_row.parrain_id::text, '') ELSE NULL END,
    CASE WHEN v_parr_found THEN NULLIF(parr_row.parrain_id::text, '') ELSE NULL END
  );
  v_ref_code := UPPER(TRIM(COALESCE(
    CASE WHEN v_ref_found THEN NULLIF(ref_row.parrain_code::text, '') ELSE NULL END,
    CASE WHEN v_parr_found THEN NULLIF(parr_row.lien_code::text, '') ELSE NULL END,
    CASE WHEN v_parr_found THEN NULLIF(parr_row.code_parrainage::text, '') ELSE NULL END,
    CASE WHEN v_f_btq_found THEN NULLIF(f_btq.referred_by_code::text, '') ELSE NULL END,
    CASE WHEN v_f_btq_found THEN NULLIF(f_btq.referred_by::text, '') ELSE NULL END,
    CASE WHEN v_f_pat_found THEN NULLIF(f_pat.referred_by::text, '') ELSE NULL END,
    ''
  )));

  -- Résolution par code : boutiques.referral_code puis patrons.code_parrainage
  IF (v_parrain_id IS NULL OR v_parrain_id LIKE 'EFA-%') AND v_ref_code <> '' THEN
    SELECT id, patron_id, proprietaire, nom_boutique
      INTO v_parrain_btq_lookup
    FROM public.boutiques
    WHERE UPPER(COALESCE(referral_code, '')) = v_ref_code
    LIMIT 1;

    IF FOUND THEN
      v_parrain_id := CASE
        WHEN v_parrain_btq_lookup.patron_id IS NOT NULL AND v_parrain_btq_lookup.patron_id <> ''
          THEN v_parrain_btq_lookup.patron_id
        ELSE v_parrain_btq_lookup.id
      END;
      v_parrain_nom := COALESCE(
        NULLIF(v_parrain_btq_lookup.proprietaire, ''),
        NULLIF(v_parrain_btq_lookup.nom_boutique, ''),
        'Parrain'
      );
    ELSE
      SELECT id, nom, nom_boutique
        INTO v_parrain_pat_lookup
      FROM public.patrons
      WHERE UPPER(COALESCE(code_parrainage, '')) = v_ref_code
      LIMIT 1;

      IF FOUND THEN
        v_parrain_id := v_parrain_pat_lookup.id;
        v_parrain_nom := COALESCE(
          NULLIF(v_parrain_pat_lookup.nom, ''),
          NULLIF(v_parrain_pat_lookup.nom_boutique, ''),
          'Parrain'
        );
      END IF;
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
    v_parrain_nom := COALESCE(
      NULLIF(v_parrain_btq_lookup.proprietaire, ''),
      NULLIF(v_parrain_btq_lookup.nom_boutique, ''),
      v_parrain_nom
    );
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
  v_parr_btq_found := FOUND;
  IF NOT v_parr_btq_found THEN
    SELECT * INTO btq_row
    FROM public.boutiques
    WHERE patron_id = v_parrain_id
    ORDER BY created_at ASC NULLS LAST
    LIMIT 1
    FOR UPDATE;
    v_parr_btq_found := FOUND;
  END IF;

  SELECT * INTO pat_row FROM public.patrons WHERE id = v_parrain_id FOR UPDATE;
  v_parr_pat_found := FOUND;

  v_parrain_nom := COALESCE(
    CASE WHEN v_parr_btq_found THEN NULLIF(btq_row.proprietaire, '') ELSE NULL END,
    CASE WHEN v_parr_btq_found THEN NULLIF(btq_row.nom_boutique, '') ELSE NULL END,
    CASE WHEN v_parr_pat_found THEN NULLIF(pat_row.nom, '') ELSE NULL END,
    CASE WHEN v_parr_pat_found THEN NULLIF(pat_row.nom_boutique, '') ELSE NULL END,
    v_parrain_nom,
    'Parrain'
  );

  v_filleul_plan := CASE WHEN v_f_btq_found THEN COALESCE(NULLIF(f_btq.plan::text, ''), '') ELSE '' END;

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

    IF v_ref_found THEN
      UPDATE public.referrals
      SET status = 'awaiting_parrain_annual',
          reward_given = FALSE
      WHERE id = ref_row.id;
    ELSE
      SELECT data_type INTO v_ref_id_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'referrals' AND column_name = 'id';

      IF v_ref_id_type = 'uuid' THEN
        INSERT INTO public.referrals (
          id, parrain_id, filleul_id, status, reward_given, parrain_code, created_at
        ) VALUES (
          gen_random_uuid(),
          v_parrain_id,
          target_filleul_id,
          'awaiting_parrain_annual',
          FALSE,
          NULLIF(v_ref_code, ''),
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN public.referrals.reward_given THEN public.referrals.status ELSE 'awaiting_parrain_annual' END;
      ELSE
        INSERT INTO public.referrals (
          id, parrain_id, filleul_id, status, reward_given, parrain_code, created_at
        ) VALUES (
          'ref_' || target_filleul_id,
          v_parrain_id,
          target_filleul_id,
          'awaiting_parrain_annual',
          FALSE,
          NULLIF(v_ref_code, ''),
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN public.referrals.reward_given THEN public.referrals.status ELSE 'awaiting_parrain_annual' END;
      END IF;
    END IF;

    IF v_parr_found THEN
      UPDATE public.parrainage
      SET status = 'en_attente_parrain',
          statut = 'en_attente_parrain'
      WHERE id = parr_row.id;
    ELSE
      SELECT data_type INTO v_parr_id_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'parrainage' AND column_name = 'id';

      IF v_parr_id_type = 'uuid' THEN
        INSERT INTO public.parrainage (
          id, parrain_id, filleul_id, boutique_id, lien_code, status, statut, date_inscription
        ) VALUES (
          gen_random_uuid(),
          v_parrain_id,
          target_filleul_id,
          target_filleul_id,
          COALESCE(NULLIF(v_ref_code, ''), ''),
          'en_attente_parrain',
          'en_attente_parrain',
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN LOWER(COALESCE(public.parrainage.status, '')) IN ('valide', 'paid') THEN public.parrainage.status ELSE 'en_attente_parrain' END,
          statut = CASE WHEN LOWER(COALESCE(public.parrainage.statut, '')) IN ('valide', 'paid') THEN public.parrainage.statut ELSE 'en_attente_parrain' END;
      ELSE
        INSERT INTO public.parrainage (
          id, parrain_id, filleul_id, boutique_id, lien_code, status, statut, date_inscription
        ) VALUES (
          'parr_' || target_filleul_id,
          v_parrain_id,
          target_filleul_id,
          target_filleul_id,
          COALESCE(NULLIF(v_ref_code, ''), ''),
          'en_attente_parrain',
          'en_attente_parrain',
          v_now
        )
        ON CONFLICT (filleul_id) WHERE filleul_id IS NOT NULL AND TRIM(filleul_id::text) <> ''
        DO UPDATE SET
          status = CASE WHEN LOWER(COALESCE(public.parrainage.status, '')) IN ('valide', 'paid') THEN public.parrainage.status ELSE 'en_attente_parrain' END,
          statut = CASE WHEN LOWER(COALESCE(public.parrainage.statut, '')) IN ('valide', 'paid') THEN public.parrainage.statut ELSE 'en_attente_parrain' END;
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
      'filleul_plan', v_filleul_plan,
      'reason', 'Récompense en attente : le parrain doit passer en abonnement 1 an payé pour débloquer ses 60 jours gratuits'
    );
  END IF;

  -- 5. Calcul nouvelle date (+60 jours sur la date d'expiration maximale future du parrain)
  p_current_end := v_now;
  FOR candidate_ts IN
    SELECT ts FROM (VALUES
      (CASE WHEN v_parr_btq_found THEN btq_row.subscription_end_date ELSE NULL END),
      (CASE WHEN v_parr_btq_found THEN btq_row.subscription_end ELSE NULL END),
      (CASE WHEN v_parr_pat_found THEN pat_row.subscription_end_date ELSE NULL END),
      (CASE WHEN v_parr_pat_found THEN pat_row.abonnement_expire ELSE NULL END),
      (CASE WHEN v_parr_pat_found THEN pat_row.abonnement_expire_le ELSE NULL END)
    ) AS v(ts)
    WHERE ts IS NOT NULL
  LOOP
    IF candidate_ts > p_current_end THEN
      p_current_end := candidate_ts;
    END IF;
  END LOOP;

  p_new_end := p_current_end + INTERVAL '60 days';

  -- 6. Préservation EXACTE du forfait du parrain (source : boutiques.plan + boutiques.last_payment_amount,
  --    fallback : patrons.subscription_status).
  --    ORDRE CRITIQUE : populaire_avance TOUJOURS testé AVANT populaire !
  p_raw_plan := LOWER(TRIM(COALESCE(
    CASE WHEN v_parr_btq_found THEN NULLIF(btq_row.plan::text, '') ELSE NULL END,
    CASE WHEN v_parr_pat_found THEN NULLIF(pat_row.subscription_status::text, '') ELSE NULL END,
    ''
  )));

  IF p_raw_plan IN ('', 'essai', 'trial', 'expired') AND v_parr_pat_found THEN
    p_raw_plan := LOWER(TRIM(COALESCE(
      NULLIF(pat_row.subscription_status::text, ''),
      p_raw_plan
    )));
  END IF;

  IF v_parr_btq_found THEN
    p_max_amt := COALESCE(btq_row.last_payment_amount, 0);
  END IF;

  IF p_raw_plan LIKE '%populaire_avance%'
     OR p_raw_plan LIKE '%pop_avance%'
     OR p_raw_plan LIKE '%avance%'
     OR p_raw_plan LIKE '%avancé%'
     OR p_raw_plan LIKE '%33000%'
     OR (p_max_amt IN (33000, 3000) AND p_raw_plan NOT LIKE '%pro%')
  THEN
    p_is_populaire_avance := TRUE;
    p_preserved_plan := CASE
      WHEN v_parr_btq_found AND NULLIF(btq_row.plan::text, '') IS NOT NULL AND LOWER(btq_row.plan::text) LIKE '%avance%'
        THEN btq_row.plan::text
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
      WHEN v_parr_btq_found AND NULLIF(btq_row.plan::text, '') IS NOT NULL AND LOWER(btq_row.plan::text) LIKE '%populaire%'
        THEN btq_row.plan::text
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
    p_preserved_plan := CASE
      WHEN v_parr_btq_found AND NULLIF(btq_row.plan::text, '') IS NOT NULL THEN btq_row.plan::text
      ELSE 'pro'
    END;
    IF LOWER(p_preserved_plan) IN ('', 'essai', 'trial') THEN
      p_preserved_plan := 'pro';
    END IF;
    p_preserved_sub_status := 'pro';
  ELSE
    p_preserved_plan := CASE
      WHEN v_parr_btq_found AND NULLIF(btq_row.plan::text, '') IS NOT NULL THEN btq_row.plan::text
      ELSE 'essai'
    END;
    p_preserved_sub_status := 'trial';
  END IF;

  -- 7. Valider referrals & parrainage (atomiquement, sous le verrou FOR UPDATE)
  IF v_ref_found THEN
    UPDATE public.referrals
    SET status = 'paid',
        reward_given = TRUE,
        reward_date = v_now
    WHERE id = ref_row.id;
  ELSE
    SELECT data_type INTO v_ref_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'referrals' AND column_name = 'id';

    IF v_ref_id_type = 'uuid' THEN
      INSERT INTO public.referrals (
        id, parrain_id, filleul_id, status, reward_given, parrain_code, reward_date, created_at
      ) VALUES (
        gen_random_uuid(),
        v_parrain_id,
        target_filleul_id,
        'paid',
        TRUE,
        NULLIF(v_ref_code, ''),
        v_now,
        v_now
      );
    ELSE
      INSERT INTO public.referrals (
        id, parrain_id, filleul_id, status, reward_given, parrain_code, reward_date, created_at
      ) VALUES (
        'ref_' || target_filleul_id,
        v_parrain_id,
        target_filleul_id,
        'paid',
        TRUE,
        NULLIF(v_ref_code, ''),
        v_now,
        v_now
      );
    END IF;
  END IF;

  IF v_parr_found THEN
    UPDATE public.parrainage
    SET status = 'valide',
        statut = 'valide'
    WHERE id = parr_row.id;
  ELSE
    SELECT data_type INTO v_parr_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'parrainage' AND column_name = 'id';

    IF v_parr_id_type = 'uuid' THEN
      INSERT INTO public.parrainage (
        id, parrain_id, filleul_id, boutique_id, lien_code, status, statut, date_inscription
      ) VALUES (
        gen_random_uuid(),
        v_parrain_id,
        target_filleul_id,
        target_filleul_id,
        COALESCE(NULLIF(v_ref_code, ''), ''),
        'valide',
        'valide',
        v_now
      );
    ELSE
      INSERT INTO public.parrainage (
        id, parrain_id, filleul_id, boutique_id, lien_code, status, statut, date_inscription
      ) VALUES (
        'parr_' || target_filleul_id,
        v_parrain_id,
        target_filleul_id,
        target_filleul_id,
        COALESCE(NULLIF(v_ref_code, ''), ''),
        'valide',
        'valide',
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
      subscription_end = p_new_end,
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
        subscription_end = p_new_end,
        plan = p_preserved_plan,
        is_active = TRUE,
        status = 'active',
        updated_at = v_now
    WHERE patron_id = v_parrain_id AND id <> v_parrain_id;
  END IF;

  -- Guard dynamique sur public.profiles (ne plante jamais si la table/colonne n'existe pas)
  IF to_regclass('public.profiles') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'subscription_end_date'
     )
  THEN
    EXECUTE 'UPDATE public.profiles SET subscription_end_date = $1 WHERE id = $2'
      USING p_new_end, v_parrain_id;
  END IF;

  UPDATE public.patrons
  SET subscription_end_date = p_new_end,
      abonnement_expire = p_new_end,
      abonnement_expire_le = p_new_end,
      subscription_status = p_preserved_sub_status,
      bonus_days_earned = v_new_bonus_days,
      referrals_count = v_new_ref_count,
      is_active = TRUE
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
    'filleul_plan', v_filleul_plan,
    'preserved_plan', p_preserved_plan,
    'preserved_sub_status', p_preserved_sub_status,
    'parrain_new_end', p_new_end
  );
END;
$$;

-- 3. RPC DÉBLOCAGE AUTOMATIQUE DES RÉCOMPENSES EN ATTENTE (Option A)
--    100% aligné sur les colonnes réelles de production (zéro référence directe à p.mois_gagnes)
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
        AND (p.status = 'en_attente_parrain' OR p.statut = 'en_attente_parrain')
        AND COALESCE(NULLIF(to_jsonb(p)->>'mois_gagnes', '')::numeric, 0) = 0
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
