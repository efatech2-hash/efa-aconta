import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { X, ShieldCheck, RefreshCw } from 'lucide-react';
import type { Patron, AuditLogEntry } from '../lib/types';
import { db } from '../lib/db';
import { supabase } from '../lib/supabase';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { isWithinLast24Hours } from '../lib/caisse';
import { formatMontantExactFr } from '../lib/accord';

interface JournalModalProps {
  patron: Patron;
  onClose: () => void;
}

/**
 * Journal d'audit caisse & sécurité (PATRON UNIQUEMENT).
 * Lecture seule : personne ne peut modifier ni supprimer une ligne.
 * Affiche par défaut les 24 dernières heures avec bouton "Voir hier / Voir tout".
 */
export const JournalModal: React.FC<JournalModalProps> = ({ patron, onClose }) => {
  const boutiqueId = getActiveBoutiqueId(patron);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const loadLogs = useCallback(async () => {
    setIsLoading(true);
    let localRows: AuditLogEntry[] = [];
    try {
      localRows = await db.auditLogs
        .filter((l) => l.boutique_id === boutiqueId)
        .toArray();
    } catch {
      localRows = [];
    }

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data, error } = await supabase
          .from('audit_logs')
          .select('*')
          .eq('boutique_id', boutiqueId)
          .order('created_at', { ascending: false })
          .limit(200);

        if (!error && Array.isArray(data)) {
          const remoteRows: AuditLogEntry[] = data.map((row: any) => ({
            id: row.id,
            boutique_id: row.boutique_id,
            patron_id: row.patron_id,
            employe_id: row.employe_id,
            employe_nom: row.employe_nom || 'Inconnu',
            employe_role: row.employe_role || 'vendeur',
            action: row.action || 'action',
            details: row.details || '',
            montant: row.montant !== null && row.montant !== undefined ? Number(row.montant) : null,
            created_at: row.created_at || new Date().toISOString(),
            synced: true,
          }));
          const remoteIds = new Set(remoteRows.map((r) => r.id));
          const unsynced = localRows.filter((l) => l.synced === false && !remoteIds.has(l.id));
          const merged = [...unsynced, ...remoteRows].sort(
            (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          );
          setLogs(merged);
          setIsLoading(false);
          return;
        }
      } catch (err) {
        console.warn('[JournalModal] Lecture Supabase impossible, fallback local:', err);
      }
    }

    localRows.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    setLogs(localRows);
    setIsLoading(false);
  }, [boutiqueId]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const displayedLogs = useMemo(
    () => (showAll ? logs : logs.filter((l) => isWithinLast24Hours(l.created_at))),
    [logs, showAll]
  );

  const getBadgeColor = (action: string) => {
    if (action.includes('pin_faux') || action.includes('suppression') || action.includes('bloque')) {
      return 'bg-red-100 text-red-800 border-red-300';
    }
    if (action.includes('vente')) return 'bg-emerald-100 text-emerald-800 border-emerald-300';
    if (action.includes('achat_marchandise')) return 'bg-blue-100 text-blue-800 border-blue-300';
    if (action.includes('apport')) return 'bg-teal-100 text-teal-800 border-teal-300';
    if (action.includes('pointage')) return 'bg-purple-100 text-purple-800 border-purple-300';
    return 'bg-gray-100 text-gray-800 border-gray-300';
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white rounded-3xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl border-4 border-[#1E3A8A] overflow-hidden">
        {/* En-tête */}
        <div className="p-4 sm:p-5 bg-[#1E3A8A] text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg sm:text-xl font-black">Journal (Lecture seule)</h3>
              <p className="text-xs font-bold text-blue-100">
                Traçabilité sécurité — {patron.nom_boutique || 'Ma Boutique'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full bg-white/15 hover:bg-white/25 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Barre filtre 24h / Voir tout */}
        <div className="p-3 sm:p-4 bg-gray-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-black uppercase text-gray-600">
            {showAll
              ? `Toutes les actions (${logs.length})`
              : `24 dernières heures (${displayedLogs.length})`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAll((prev) => !prev)}
              className="px-3 py-1.5 rounded-xl bg-white border border-gray-300 hover:bg-gray-100 text-gray-800 text-xs font-black cursor-pointer"
            >
              {showAll ? 'Afficher 24h seulement' : "Voir hier / Voir tout"}
            </button>
            <button
              type="button"
              onClick={loadLogs}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-xl bg-blue-100 hover:bg-blue-200 text-[#1E3A8A] text-xs font-black inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Actualiser</span>
            </button>
          </div>
        </div>

        {/* Liste */}
        <div className="flex-1 overflow-auto p-3 sm:p-4 space-y-2">
          {displayedLogs.length === 0 ? (
            <p className="text-center py-8 text-sm font-bold text-gray-400 italic">
              {logs.length === 0
                ? 'Aucune entrée dans le journal pour le moment.'
                : 'Aucune action enregistrée sur les dernières 24 heures.'}
            </p>
          ) : (
            displayedLogs.map((entry) => (
              <div
                key={entry.id}
                className="p-3 rounded-2xl border border-gray-200 bg-gray-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-black uppercase ${getBadgeColor(entry.action)}`}
                    >
                      {entry.action.replace(/_/g, ' ')}
                    </span>
                    <span className="text-xs font-black text-gray-900">
                      {entry.employe_nom} ({entry.employe_role})
                    </span>
                    <span className="text-[11px] font-bold text-gray-400">
                      {new Date(entry.created_at).toLocaleDateString('fr-FR')}{' '}
                      {new Date(entry.created_at).toLocaleTimeString('fr-FR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-gray-700 break-words">{entry.details}</p>
                </div>
                {entry.montant !== null && entry.montant !== undefined && (
                  <span className="text-sm font-black text-[#1E3A8A] shrink-0 whitespace-nowrap">
                    {formatMontantExactFr(entry.montant)} F
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
