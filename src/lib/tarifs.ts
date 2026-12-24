import { supabase } from './supabase';

export interface SubscriptionTarifs {
  populaire_mensuel: number;
  populaire_annuel: number;
  pro_3mois: number;
  pro_6mois: number;
  pro_1an: number;
  updated_at?: string | null;
}

export const DEFAULT_SUBSCRIPTION_TARIFS: SubscriptionTarifs = {
  populaire_mensuel: 1500,
  populaire_annuel: 16500,
  pro_3mois: 25000,
  pro_6mois: 50000,
  pro_1an: 90000,
};

const TARIFS_CACHE_KEY = 'efa_subscription_tarifs_cache_v1';

export const TARIF_FIELD_KEYS = [
  'populaire_mensuel',
  'populaire_annuel',
  'pro_3mois',
  'pro_6mois',
  'pro_1an',
] as const;

export type TarifFieldKey = (typeof TARIF_FIELD_KEYS)[number];

export const TARIF_FIELD_LABELS: Record<TarifFieldKey, string> = {
  populaire_mensuel: 'Populaire mensuel',
  populaire_annuel: 'Populaire annuel',
  pro_3mois: 'Pro 3 mois',
  pro_6mois: 'Pro 6 mois',
  pro_1an: 'Pro 1 an',
};

function parsePositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rounded = Math.round(num);
  return rounded > 0 ? rounded : null;
}

/**
 * Normalise un objet de tarifs lu depuis la base ou le cache.
 * Garantit qu'aucun tarif n'est jamais NaN, 0, négatif ou vide.
 */
export function sanitizeTarifsRow(
  raw: any,
  fallback: SubscriptionTarifs = DEFAULT_SUBSCRIPTION_TARIFS
): SubscriptionTarifs {
  const safe = (key: TarifFieldKey): number => {
    const parsed = parsePositiveInt(raw?.[key]);
    return parsed !== null ? parsed : fallback[key];
  };
  return {
    populaire_mensuel: safe('populaire_mensuel'),
    populaire_annuel: safe('populaire_annuel'),
    pro_3mois: safe('pro_3mois'),
    pro_6mois: safe('pro_6mois'),
    pro_1an: safe('pro_1an'),
    updated_at: typeof raw?.updated_at === 'string' ? raw.updated_at : fallback.updated_at ?? null,
  };
}

/**
 * Valide la saisie Admin : si un champ est vide / invalide / <= 0,
 * conserve l'ancien tarif et renvoie un avertissement clair en français.
 */
export function validateTarifsInput(
  input: Record<TarifFieldKey, unknown>,
  previous: SubscriptionTarifs = DEFAULT_SUBSCRIPTION_TARIFS
): {
  valid: boolean;
  tarifs: SubscriptionTarifs;
  warnings: string[];
} {
  const warnings: string[] = [];
  const next: SubscriptionTarifs = { ...previous };

  for (const key of TARIF_FIELD_KEYS) {
    const parsed = parsePositiveInt(input[key]);
    if (parsed === null) {
      warnings.push(
        `${TARIF_FIELD_LABELS[key]} invalide ou vide : ancien tarif (${formatTarifFcfa(previous[key])}) conservé.`
      );
      next[key] = previous[key];
    } else {
      next[key] = parsed;
    }
  }

  return {
    valid: warnings.length === 0,
    tarifs: next,
    warnings,
  };
}

export function formatTarifFcfa(amount: number | null | undefined, fallback = 0): string {
  const safe =
    typeof amount === 'number' && Number.isFinite(amount) && amount > 0
      ? Math.round(amount)
      : fallback;
  return `${safe.toLocaleString('fr-FR')} F`;
}

export function getCachedTarifs(): SubscriptionTarifs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_SUBSCRIPTION_TARIFS };
    }
    const raw = window.localStorage.getItem(TARIFS_CACHE_KEY);
    if (!raw) return { ...DEFAULT_SUBSCRIPTION_TARIFS };
    return sanitizeTarifsRow(JSON.parse(raw), DEFAULT_SUBSCRIPTION_TARIFS);
  } catch {
    return { ...DEFAULT_SUBSCRIPTION_TARIFS };
  }
}

export function setCachedTarifs(tarifs: SubscriptionTarifs): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      TARIFS_CACHE_KEY,
      JSON.stringify(sanitizeTarifsRow(tarifs, DEFAULT_SUBSCRIPTION_TARIFS))
    );
  } catch {
    // Stockage local indisponible
  }
}

/**
 * Charge les tarifs officiels (API -> Supabase public read -> cache local -> défauts).
 * Ne lève jamais d'erreur et ne retourne jamais NaN ni 0 F.
 */
export async function fetchPublicTarifs(): Promise<SubscriptionTarifs> {
  const fallback = getCachedTarifs();

  try {
    if (typeof fetch === 'function') {
      const resp = await fetch('/api/tarifs', { cache: 'no-store' });
      if (resp.ok) {
        const data = await resp.json();
        if (data?.tarifs) {
          const clean = sanitizeTarifsRow(data.tarifs, fallback);
          setCachedTarifs(clean);
          return clean;
        }
      }
    }
  } catch {
    // Fallback vers lecture Supabase directe
  }

  try {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      const { data, error } = await supabase
        .from('subscription_tarifs')
        .select('populaire_mensuel, populaire_annuel, pro_3mois, pro_6mois, pro_1an, updated_at')
        .eq('id', 'default')
        .maybeSingle();

      if (!error && data) {
        const clean = sanitizeTarifsRow(data, fallback);
        setCachedTarifs(clean);
        return clean;
      }
    }
  } catch {
    // Fallback cache local / défauts
  }

  return fallback;
}
