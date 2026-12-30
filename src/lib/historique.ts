import { db } from './db';
import { supabase } from './supabase';
import { queueSyncItem } from './sync';
import type { ActionType, HistoriqueAction } from './types';
import { getActiveBoutiqueId } from './deviceAuth';
import { ensurePatronExistsInSupabase, resolveMainPatronId } from './supabaseHelper';

import { generatePrefixedId } from './uuid';

export interface LogActionParams {
  patron_id: string;
  boutique_id?: string;
  user_id?: string;
  employe_id?: string | null;
  employe_nom?: string;
  qui?: string;
  action_type: ActionType;
  description: string;
  montant?: number;
  ticket_id?: string | null;
}

export type HistoriquePeriod = 'today' | '7days' | '30days' | '3months' | '6months' | '12months' | 'all';

export interface HistoriqueQueryOptions {
  period?: HistoriquePeriod;
  limit?: number;
  offset?: number;
}

export interface HistoriquePageResult {
  items: HistoriqueAction[];
  hasMore: boolean;
}

/**
 * Calcule la borne de début ISO (UTC) selon la période choisie (fuseau Africa/Lome = UTC+0).
 */
export function getHistoriquePeriodStartIso(period: HistoriquePeriod, now: Date = new Date()): string | null {
  if (period === 'all') return null;
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  if (period === 'today') {
    return startOfToday.toISOString();
  }
  const d = new Date(startOfToday.getTime());
  if (period === '7days') {
    d.setUTCDate(d.getUTCDate() - 6);
    return d.toISOString();
  }
  if (period === '30days') {
    d.setUTCDate(d.getUTCDate() - 29);
    return d.toISOString();
  }
  if (period === '3months') {
    d.setUTCMonth(d.getUTCMonth() - 3);
    return d.toISOString();
  }
  if (period === '6months') {
    d.setUTCMonth(d.getUTCMonth() - 6);
    return d.toISOString();
  }
  if (period === '12months') {
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    return d.toISOString();
  }
  return null;
}

function isMissingColumnError(error: any): boolean {
  const code = String(error?.code || '');
  const msg = String(error?.message || '').toLowerCase();
  return code === 'PGRST204' || code === '42703' || msg.includes('ticket_id');
}

/**
 * Enregistre une action importante dans l'historique complet (Dexie + Supabase)
 * Toujours horodaté en UTC, affichage converti en heure locale.
 * CONSERVÉ durablement (plus aucune purge automatique après 24h).
 */
export async function logAction(params: LogActionParams): Promise<HistoriqueAction> {
  const nowIso = new Date().toISOString();
  // RÈGLE : ID unique neuf avec crypto.randomUUID()
  const id = generatePrefixedId('act');
  const qui = params.qui || (params.employe_nom ? `Vendeur/se ${params.employe_nom}` : 'Patron');
  const activeBoutiqueId = params.boutique_id || getActiveBoutiqueId({ id: params.patron_id }) || params.patron_id;
  // RÈGLE 1 : patron_id est toujours le patron principal (Boutique 1)
  const mainPatronId = (await resolveMainPatronId(params.patron_id)) || params.patron_id;

  const actionRecord: HistoriqueAction = {
    id,
    user_id: params.user_id || mainPatronId,
    patron_id: mainPatronId,
    boutique_id: activeBoutiqueId,
    employe_id: params.employe_id || null,
    employe_nom: params.employe_nom || undefined,
    qui,
    action: params.action_type,
    action_type: params.action_type,
    description: params.description,
    montant: params.montant,
    ticket_id: params.ticket_id ?? null,
    date_heure: nowIso,
    created_at: nowIso,
  };

  // RÈGLE 5 : historique_actions = montant, created_at (+ ticket_id optionnel)
  const syncPayload: Record<string, any> = {
    id,
    user_id: actionRecord.user_id,
    patron_id: mainPatronId,
    boutique_id: activeBoutiqueId,
    employe_id: actionRecord.employe_id ?? null,
    employe_nom: actionRecord.employe_nom ?? null,
    action_type: actionRecord.action_type,
    description: actionRecord.description,
    montant: actionRecord.montant ?? null,
    created_at: nowIso,
  };
  if (actionRecord.ticket_id) {
    syncPayload.ticket_id = actionRecord.ticket_id;
  }

  try {
    // 1. Sauvegarde locale immédiate
    await db.historiqueActions.put(actionRecord);

    let onlineSaved = false;

    // 2. Envoi direct Supabase table historique_actions (upsert anti-conflit)
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        // RÈGLE 2 : Vérifier que le patron_id existe dans `patrons` (upsert sinon)
        await ensurePatronExistsInSupabase(mainPatronId);

        let res = await supabase
          .from('historique_actions')
          .upsert([syncPayload], { onConflict: 'id' });

        // Compatibilité avant migration SQL : réessaie sans ticket_id si colonne absente
        if (res?.error && syncPayload.ticket_id && isMissingColumnError(res.error)) {
          const fallbackPayload = { ...syncPayload };
          delete fallbackPayload.ticket_id;
          res = await supabase
            .from('historique_actions')
            .upsert([fallbackPayload], { onConflict: 'id' });
        }

        const isSuccessOrConflict = !res?.error || res?.status === 409 || res?.error?.code === '23505';
        if (isSuccessOrConflict) {
          onlineSaved = true;
          if (res?.status === 409 || res?.error?.code === '23505') {
            console.log('[Sync 409 Déjà présent]', 'historique_actions', id);
          }
        } else {
          console.warn('[Historique] Erreur upsert historique_actions:', res?.error);
        }
      } catch (hErr) {
        console.warn('[Historique] Note upsert historique_actions:', hErr);
      }
    }

    // 3. Queue de synchronisation uniquement si hors-ligne ou échec
    if (!onlineSaved) {
      await queueSyncItem('historique_actions', 'insert', id, syncPayload);
    }
  } catch (err) {
    console.error('[Historique] Erreur enregistrement action:', err);
  }

  return actionRecord;
}

/**
 * Conservé en no-op pour compatibilité avec les appels existants.
 * L'historique des actions n'est PLUS jamais supprimé automatiquement après 24h.
 */
export async function purgeOldHistoriqueActions(): Promise<void> {
  return;
}

function mapRemoteHistoriqueRow(h: any, patronId: string, activeBoutiqueId: string): HistoriqueAction {
  return {
    id: h.id,
    patron_id: h.patron_id || patronId,
    boutique_id: h.boutique_id || activeBoutiqueId,
    user_id: h.user_id,
    employe_id: h.employe_id,
    employe_nom: h.employe_nom,
    action_type: (h.action_type || 'vente') as ActionType,
    description: h.description,
    montant: h.montant,
    ticket_id: h.ticket_id ?? null,
    created_at: h.created_at || new Date().toISOString(),
  };
}

/**
 * Récupère une page d'historique filtrée par période et STRICTEMENT isolée par boutique_id.
 */
export async function getHistoriqueActionsPage(
  patronId: string,
  boutiqueId?: string,
  options: HistoriqueQueryOptions = {}
): Promise<HistoriquePageResult> {
  const activeBoutiqueId = boutiqueId || getActiveBoutiqueId({ id: patronId }) || patronId;
  const period: HistoriquePeriod = options.period || 'all';
  const limit = Math.max(1, options.limit ?? 100);
  const offset = Math.max(0, options.offset ?? 0);
  const startIso = getHistoriquePeriodStartIso(period);

  try {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      // RÈGLE 3 : Toujours filtrer avec .eq('boutique_id', boutique_active)
      let query = supabase
        .from('historique_actions')
        .select('*')
        .eq('boutique_id', activeBoutiqueId);

      if (startIso) {
        query = query.gte('created_at', startIso);
      }

      const { data: histLogs, error: histErr } = await query
        .order('created_at', { ascending: false })
        .range(offset, offset + limit);

      if (!histErr && Array.isArray(histLogs)) {
        const hasMore = histLogs.length > limit;
        const pageRows = hasMore ? histLogs.slice(0, limit) : histLogs;
        const mapped = pageRows.map((h) => mapRemoteHistoriqueRow(h, patronId, activeBoutiqueId));

        if (mapped.length > 0) {
          try {
            await db.historiqueActions.bulkPut(mapped);
          } catch {}
        }

        // Fusionner d'éventuelles actions locales créées hors-ligne pour cette boutique (sur la 1ère page)
        if (offset === 0) {
          try {
            const localForBtq = await db.historiqueActions
              .filter((a) => {
                const sameBtq = a.boutique_id ? a.boutique_id === activeBoutiqueId : a.patron_id === activeBoutiqueId;
                if (!sameBtq) return false;
                if (startIso && a.created_at < startIso) return false;
                return true;
              })
              .toArray();
            const remoteIds = new Set(mapped.map((m) => m.id));
            const extraLocal = localForBtq.filter((l) => !remoteIds.has(l.id) && (l as any).synced === false);
            return {
              items: [...extraLocal, ...mapped].sort(
                (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
              ),
              hasMore,
            };
          } catch {
            return { items: mapped, hasMore };
          }
        }

        return { items: mapped, hasMore };
      }
    }
  } catch (err) {
    console.warn('[Historique] Erreur fetch historique_actions, fallback Dexie:', err);
  }

  try {
    const allLocal = await db.historiqueActions
      .filter((a) => {
        const sameBtq = a.boutique_id ? a.boutique_id === activeBoutiqueId : a.patron_id === activeBoutiqueId;
        if (!sameBtq) return false;
        if (startIso && a.created_at < startIso) return false;
        return true;
      })
      .toArray();
    allLocal.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    const slice = allLocal.slice(offset, offset + limit);
    return { items: slice, hasMore: allLocal.length > offset + limit };
  } catch (err) {
    console.error('[Historique] Erreur lecture historique locale:', err);
    return { items: [], hasMore: false };
  }
}

/**
 * Récupère l'historique trié par date décroissante pour la boutique active (100% isolé par boutique_id)
 */
export async function getHistoriqueActions(
  patronId: string,
  boutiqueId?: string,
  options: HistoriqueQueryOptions = {}
): Promise<HistoriqueAction[]> {
  const res = await getHistoriqueActionsPage(patronId, boutiqueId, {
    period: options.period ?? 'all',
    limit: options.limit ?? 500,
    offset: options.offset ?? 0,
  });
  return res.items;
}

/**
 * Formate la date en chaîne synchronisée locale fr-TG (ou locale utilisateur)
 * Format attendu : 12/10/2026 14:32:15
 */
export function formatLocalDate(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    return d.toLocaleString('fr-TG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return isoString;
  }
}

/**
 * Exporte une liste d'actions en fichier CSV avec encodage UTF-8 (BOM inclus pour Excel)
 */
export function exportHistoriqueCSV(actions: HistoriqueAction[], nomBoutique: string = 'Boutique') {
  const headers = ['Date', 'Action', 'Qui', 'Description', 'Montant (F CFA)'];

  const rows = actions.map((act) => {
    const dateStr = formatLocalDate(act.created_at);
    const actionLabel = act.action_type.replace(/_/g, ' ').toUpperCase();
    const qui = act.employe_nom ? `Vendeur/se ${act.employe_nom}` : 'Patron';
    const desc = `"${act.description.replace(/"/g, '""')}"`;
    const montant = act.montant !== undefined && act.montant !== null ? `${act.montant}` : '-';

    return [dateStr, actionLabel, qui, desc, montant].join(';');
  });

  const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  const dateFile = new Date().toISOString().slice(0, 10);
  link.setAttribute('download', `Historique_${nomBoutique}_${dateFile}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
