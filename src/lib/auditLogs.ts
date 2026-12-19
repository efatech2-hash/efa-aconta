import type { AuditLogEntry } from './types';
import { db } from './db';
import { supabase } from './supabase';
import { queueSyncItem } from './sync';
import { generatePrefixedId } from './uuid';

export interface LogAuditParams {
  boutique_id: string;
  patron_id?: string | null;
  employe_id?: string | null;
  employe_nom: string;
  employe_role: string;
  action: string;
  details: string;
  montant?: number | null;
}

/**
 * Enregistre un événement d'audit en arrière-plan (table dédiée `audit_logs`, append-only).
 * RÈGLE D'OR : ne lève JAMAIS d'exception et ne bloque JAMAIS une vente, une dépense ou un pointage.
 */
export function logAuditEvent(params: LogAuditParams): void {
  try {
    const cleanBoutiqueId = String(params.boutique_id || '').trim();
    if (!cleanBoutiqueId) return;

    const nowIso = new Date().toISOString();
    const id = generatePrefixedId('aud');
    const entry: AuditLogEntry = {
      id,
      boutique_id: cleanBoutiqueId,
      patron_id: params.patron_id || cleanBoutiqueId,
      employe_id: params.employe_id || null,
      employe_nom: String(params.employe_nom || 'Inconnu').slice(0, 120),
      employe_role: String(params.employe_role || 'vendeur').slice(0, 40),
      action: String(params.action || 'action').slice(0, 80),
      details: String(params.details || '').slice(0, 500),
      montant: typeof params.montant === 'number' && !isNaN(params.montant) ? params.montant : null,
      created_at: nowIso,
      synced: false,
    };

    // Exécution totalement asynchrone (non bloquante)
    void (async () => {
      try {
        await db.auditLogs.put(entry).catch(() => {});

        const payload = {
          id: entry.id,
          boutique_id: entry.boutique_id,
          patron_id: entry.patron_id,
          employe_id: entry.employe_id,
          employe_nom: entry.employe_nom,
          employe_role: entry.employe_role,
          action: entry.action,
          details: entry.details,
          montant: entry.montant,
          created_at: entry.created_at,
        };

        if (typeof navigator !== 'undefined' && navigator.onLine) {
          const { error } = await supabase.from('audit_logs').insert([payload]);
          if (!error) {
            await db.auditLogs.update(entry.id, { synced: true }).catch(() => {});
            return;
          }
        }
        await queueSyncItem('audit_logs', 'insert', entry.id, payload).catch(() => {});
      } catch {
        // Silencieux : ne doit jamais perturber le fonctionnement normal
      }
    })();
  } catch {
    // Silencieux
  }
}

/** Formate une heure courte "14h02" (fuseau Africa/Lome) pour les messages d'audit PIN. */
export function formatAuditHourLome(date: Date = new Date()): string {
  try {
    const hm = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Africa/Lome',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return hm.replace(':', 'h');
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}h${String(date.getMinutes()).padStart(2, '0')}`;
  }
}
