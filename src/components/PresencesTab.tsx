import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Clock,
  Download,
  Pencil,
  X,
  Check,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import type { Patron, Employe, Presence } from '../lib/types';
import { db } from '../lib/db';
import { supabase } from '../lib/supabase';
import { queueSyncItem } from '../lib/sync';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { getMainStoreId } from '../lib/mesBoutiques';
import { generatePrefixedId } from '../lib/uuid';
import { logAuditEvent } from '../lib/auditLogs';
import {
  buildPresenceDisplayRows,
  formatDateFr,
  formatHeurePointage,
  formatRetardLabel,
  getPresenceStatutMeta,
  getTodayDateLome,
  toTimeInputValueLome,
  buildIsoFromDateAndTimeLome,
  calculateWorkedDisplay,
  resolvePresenceStatut,
  downloadPresencesPdf,
  type PresenceDisplayRow,
} from '../lib/presences';

interface PresencesTabProps {
  patron: Patron;
  employes: Employe[];
}

export const PresencesTab: React.FC<PresencesTabProps> = ({ patron, employes }) => {
  const activeBoutiqueId = getActiveBoutiqueId(patron);
  const mainStoreId = getMainStoreId(patron);
  const boutiqueNom = patron.nom_boutique || 'Ma Boutique';

  const [presences, setPresences] = useState<Presence[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal correction Patron
  const [editingRow, setEditingRow] = useState<PresenceDisplayRow | null>(null);
  const [editArrivee, setEditArrivee] = useState('');
  const [editDepart, setEditDepart] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const saveEditLockRef = useRef(false);

  const loadPresences = useCallback(async () => {
    setIsLoading(true);
    let localRows: Presence[] = [];
    try {
      localRows = await db.presences
        .filter((p) => p.boutique_id === activeBoutiqueId)
        .toArray();
    } catch {
      localRows = [];
    }

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data, error } = await supabase
          .from('presences')
          .select('*')
          .eq('boutique_id', activeBoutiqueId)
          .order('date', { ascending: false })
          .limit(300);

        if (!error && Array.isArray(data)) {
          const remoteRows: Presence[] = data.map((row: any) => ({
            id: row.id,
            patron_id: row.patron_id || mainStoreId || patron.id,
            boutique_id: row.boutique_id || activeBoutiqueId,
            employe_id: row.employe_id,
            employe_nom: row.employe_nom || 'Employé',
            date: row.date,
            heure_arrivee: row.heure_arrivee || null,
            heure_depart: row.heure_depart || null,
            heures_travaillees: row.heures_travaillees || null,
            statut: row.statut || 'pas_encore_arrive',
            corrige_par_patron: Boolean(row.corrige_par_patron),
            synced: true,
            created_at: row.created_at,
            updated_at: row.updated_at,
          }));
          const remoteIds = new Set(remoteRows.map((r) => r.id));
          const unsyncedLocal = localRows.filter((r) => r.synced === false && !remoteIds.has(r.id));
          const merged = [...unsyncedLocal, ...remoteRows];
          setPresences(merged);
          for (const r of remoteRows) {
            await db.presences.put(r).catch(() => {});
          }
          setIsLoading(false);
          return;
        }
      } catch (err) {
        console.warn('[PresencesTab] Lecture Supabase impossible, fallback local:', err);
      }
    }

    setPresences(localRows);
    setIsLoading(false);
  }, [activeBoutiqueId, mainStoreId, patron.id]);

  useEffect(() => {
    loadPresences();
  }, [loadPresences]);

  const rows = useMemo(
    () =>
      buildPresenceDisplayRows({
        boutiqueId: activeBoutiqueId,
        employes,
        presences,
        showAll,
      }),
    [activeBoutiqueId, employes, presences, showAll]
  );

  const openCorrectionModal = (row: PresenceDisplayRow) => {
    setEditingRow(row);
    setEditArrivee(toTimeInputValueLome(row.heureArrivee) || row.heureArriveeNormale || '08:00');
    setEditDepart(toTimeInputValueLome(row.heureDepart) || '');
    setEditError(null);
  };

  const handleSaveCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRow || saveEditLockRef.current || isSavingEdit) return;

    const arriveeIso = editArrivee.trim()
      ? buildIsoFromDateAndTimeLome(editingRow.date, editArrivee)
      : null;
    const departIso = editDepart.trim()
      ? buildIsoFromDateAndTimeLome(editingRow.date, editDepart)
      : null;

    if (!arriveeIso) {
      setEditError("Indique une heure d'arrivée valide.");
      return;
    }
    if (departIso && new Date(departIso).getTime() < new Date(arriveeIso).getTime()) {
      setEditError("L'heure de départ ne peut pas être avant l'heure d'arrivée.");
      return;
    }

    saveEditLockRef.current = true;
    setIsSavingEdit(true);
    setEditError(null);

    const nowIso = new Date().toISOString();
    const recordId = editingRow.presenceId || generatePrefixedId('prs');
    const heuresTravaillees = calculateWorkedDisplay(arriveeIso, departIso);
    const statut = resolvePresenceStatut({
      date: editingRow.date,
      heure_arrivee: arriveeIso,
      heure_depart: departIso,
    });

    const corrected: Presence = {
      id: recordId,
      patron_id: mainStoreId || patron.id,
      boutique_id: activeBoutiqueId,
      employe_id: editingRow.employeId,
      employe_nom: editingRow.employeNom,
      date: editingRow.date,
      heure_arrivee: arriveeIso,
      heure_depart: departIso,
      heures_travaillees: heuresTravaillees,
      statut,
      corrige_par_patron: true,
      synced: false,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const payload = {
      id: corrected.id,
      patron_id: corrected.patron_id,
      boutique_id: corrected.boutique_id,
      employe_id: corrected.employe_id,
      employe_nom: corrected.employe_nom,
      date: corrected.date,
      heure_arrivee: corrected.heure_arrivee,
      heure_depart: corrected.heure_depart,
      heures_travaillees: corrected.heures_travaillees,
      statut: corrected.statut,
      corrige_par_patron: true,
      updated_at: nowIso,
    };

    try {
      let synced = false;
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const { error } = await supabase.from('presences').upsert(payload, { onConflict: 'id' });
        if (!error) synced = true;
        else console.warn('[PresencesTab] Erreur correction Supabase:', error);
      }

      corrected.synced = synced;
      await db.presences.put(corrected);
      if (!synced) {
        await queueSyncItem('presences', 'update', corrected.id, payload);
      }

      setPresences((prev) => {
        const exists = prev.some((p) => p.id === corrected.id);
        return exists
          ? prev.map((p) => (p.id === corrected.id ? corrected : p))
          : [corrected, ...prev];
      });

      logAuditEvent({
        boutique_id: activeBoutiqueId,
        patron_id: mainStoreId || patron.id,
        employe_id: null,
        employe_nom: patron.nom,
        employe_role: 'patron',
        action: 'pointage_corrige_patron',
        details: `Correction pointage de ${editingRow.employeNom} (${formatDateFr(editingRow.date)}) : Arrivée ${formatHeurePointage(arriveeIso)}${departIso ? `, Départ ${formatHeurePointage(departIso)}` : ''}`,
      });

      setFeedback(`Pointage de ${editingRow.employeNom} corrigé (Corrigé par Patron).`);
      setEditingRow(null);
    } catch (err) {
      console.error('[PresencesTab] Erreur save correction:', err);
      setEditError("Erreur lors de l'enregistrement de la correction.");
    } finally {
      saveEditLockRef.current = false;
      setIsSavingEdit(false);
    }
  };

  const handleExportPdf = () => {
    downloadPresencesPdf({
      boutiqueNom,
      rows,
      periodeLabel: showAll ? 'Historique complet' : `Aujourd'hui (${formatDateFr(getTodayDateLome())})`,
    });
  };

  return (
    <div className="space-y-4">
      {/* En-tête actions : 24h/Tout + Actualiser + Export PDF */}
      <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-black text-gray-900 flex items-center gap-2">
            <Clock className="w-5 h-5 text-[#6C5CE7]" />
            <span>Présences — {boutiqueNom}</span>
          </h3>
          <p className="text-xs font-bold text-gray-500">
            {showAll
              ? `Tous les pointages de cette boutique (${rows.length})`
              : `24 dernières heures / Aujourd'hui (${formatDateFr(getTodayDateLome())})`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-800 font-black text-xs transition cursor-pointer"
          >
            {showAll ? 'Afficher 24h seulement' : 'Voir hier / Voir tout'}
          </button>

          <button
            type="button"
            onClick={loadPresences}
            disabled={isLoading}
            className="min-h-[42px] px-3 py-2 rounded-xl bg-purple-100 hover:bg-purple-200 text-[#6C5CE7] font-black text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Actualiser</span>
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#00B894] hover:bg-emerald-600 text-white font-black text-xs inline-flex items-center gap-1.5 shadow-sm transition cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Exporter PDF</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-2xl bg-emerald-100 border-2 border-emerald-400 text-emerald-900 font-black text-sm flex items-center justify-center gap-2">
          <Check className="w-4 h-4 stroke-[3]" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Tableau des présences */}
      <div className="bg-white rounded-3xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[680px]">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200 text-[11px] font-black uppercase text-gray-500">
                <th className="py-3 px-4">Nom Employé</th>
                <th className="py-3 px-3">Date</th>
                <th className="py-3 px-3">Heure Arrivée</th>
                <th className="py-3 px-3">Heure Départ</th>
                <th className="py-3 px-3">Heures travaillées</th>
                <th className="py-3 px-3">Statut</th>
                <th className="py-3 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center font-bold text-gray-400 italic">
                    Aucun employé ou pointage enregistré pour cette boutique.
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const meta = getPresenceStatutMeta(row.statut);
                  const retard = row.heureArrivee ? formatRetardLabel(row.retardMinutes) : null;
                  return (
                    <tr key={row.key} className="hover:bg-gray-50/70 transition">
                      <td className="py-3 px-4 font-black text-gray-900">
                        <div>{row.employeNom}</div>
                        <div className="text-[11px] font-bold text-gray-400">
                          Prévu : {row.heureArriveeNormale.replace(':', 'h')}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-bold text-gray-700 whitespace-nowrap">
                        {formatDateFr(row.date)}
                      </td>
                      <td className="py-3 px-3 font-black text-gray-900 whitespace-nowrap">
                        {formatHeurePointage(row.heureArrivee)}
                      </td>
                      <td className="py-3 px-3 font-black text-gray-900 whitespace-nowrap">
                        {formatHeurePointage(row.heureDepart)}
                      </td>
                      <td className="py-3 px-3 font-black text-[#1E3A8A] whitespace-nowrap">
                        {row.heuresTravaillees}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-col gap-1 items-start">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-black whitespace-nowrap ${meta.badgeClass}`}
                          >
                            <span>{meta.emoji}</span>
                            <span>{meta.label}</span>
                          </span>
                          {retard && (
                            <span
                              className={`text-[11px] font-black whitespace-nowrap ${
                                retard.isLate ? 'text-[#D63031]' : 'text-[#00B894]'
                              }`}
                            >
                              {retard.label}
                            </span>
                          )}
                          {row.corrigeParPatron && (
                            <span className="text-[10px] font-black text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded-full whitespace-nowrap">
                              Corrigé par Patron
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => openCorrectionModal(row)}
                          className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-black text-xs inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Corriger</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal correction Patron */}
      {editingRow && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveCorrection}
            className="bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl border-4 border-[#6C5CE7] space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-lg font-black text-gray-900">Corriger le pointage</h4>
                <p className="text-xs font-bold text-gray-500">
                  {editingRow.employeNom} • {formatDateFr(editingRow.date)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="p-2 rounded-full hover:bg-gray-100 text-gray-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Heure d&apos;arrivée *
                </label>
                <input
                  type="time"
                  required
                  value={editArrivee}
                  onChange={(e) => setEditArrivee(e.target.value)}
                  className="w-full text-lg font-black p-3 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Heure de départ (laisser vide si encore en boutique)
                </label>
                <input
                  type="time"
                  value={editDepart}
                  onChange={(e) => setEditDepart(e.target.value)}
                  className="w-full text-lg font-black p-3 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>
            </div>

            <p className="text-[11px] font-bold text-purple-700 bg-purple-50 border border-purple-200 p-2.5 rounded-xl">
              La mention &laquo; Corrigé par Patron &raquo; sera affichée sur ce pointage.
            </p>

            {editError && (
              <div className="p-3 rounded-xl bg-red-100 border border-red-300 text-red-900 text-xs font-black">
                {editError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="py-3 rounded-2xl bg-gray-200 text-gray-800 font-bold"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isSavingEdit}
                className="py-3 rounded-2xl bg-[#6C5CE7] hover:bg-[#5b4bc4] text-white font-black shadow-md disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSavingEdit && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isSavingEdit ? 'Sauvegarde...' : 'Enregistrer'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
