import React, { useState, useEffect, useCallback } from 'react';
import { Clock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { Patron, CurrentUser, Presence } from '../lib/types';
import { db } from '../lib/db';
import { supabase } from '../lib/supabase';
import { queueSyncItem } from '../lib/sync';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { getMainStoreId } from '../lib/mesBoutiques';
import { generatePrefixedId } from '../lib/uuid';
import { speakFrench } from '../lib/speech';
import { logAuditEvent } from '../lib/auditLogs';
import {
  getEmployeePointageState,
  formatHeurePointage,
  calculateWorkedDisplay,
  formatDateFr,
} from '../lib/presences';

interface PointageButtonProps {
  patron: Patron;
  currentUser: CurrentUser;
}

/**
 * Bouton unique auto-adaptatif de pointage pour CHAQUE employé (Vendeur, Caissier, Gérant).
 * JAMAIS affiché au Patron.
 * Anti-triche : lié exclusivement à currentUser.id (compte connecté par Code PIN).
 * Aucune saisie d'heure manuelle, aucune modification ni suppression possible par l'employé.
 */
export const PointageButton: React.FC<PointageButtonProps> = ({ patron, currentUser }) => {
  const boutiqueId = getActiveBoutiqueId(patron);
  const mainStoreId = getMainStoreId(patron);

  const [records, setRecords] = useState<Presence[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadMyPresences = useCallback(async () => {
    if (currentUser.role === 'patron') return;

    let localRows: Presence[] = [];
    try {
      localRows = await db.presences
        .filter((r) => r.boutique_id === boutiqueId && r.employe_id === currentUser.id)
        .toArray();
    } catch {
      localRows = [];
    }

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data, error } = await supabase
          .from('presences')
          .select('*')
          .eq('boutique_id', boutiqueId)
          .eq('employe_id', currentUser.id)
          .order('date', { ascending: false })
          .limit(30);

        if (!error && Array.isArray(data)) {
          const remoteRows: Presence[] = data.map((row: any) => ({
            id: row.id,
            patron_id: row.patron_id || mainStoreId || patron.id,
            boutique_id: row.boutique_id || boutiqueId,
            employe_id: row.employe_id,
            employe_nom: row.employe_nom || currentUser.nom,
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
          setRecords(merged);
          for (const r of remoteRows) {
            await db.presences.put(r).catch(() => {});
          }
          return;
        }
      } catch (err) {
        console.warn('[Pointage] Lecture Supabase impossible, fallback local:', err);
      }
    }

    setRecords(localRows);
  }, [boutiqueId, currentUser.id, currentUser.nom, currentUser.role, mainStoreId, patron.id]);

  useEffect(() => {
    loadMyPresences();
  }, [loadMyPresences]);

  // Le Patron n'a pas besoin du bouton de pointage
  if (currentUser.role === 'patron') return null;

  const state = getEmployeePointageState(records, boutiqueId, currentUser.id);
  const { todayDate, nextAction, todayRecord, missingPreviousRecord } = state;

  const handlePointage = async () => {
    if (isSaving || nextAction === 'done') return;

    setIsSaving(true);
    setFeedback(null);
    setErrorMsg(null);

    const nowIso = new Date().toISOString();
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;

    try {
      if (nextAction === 'arrivee') {
        // Double sécurité : empêcher 2 Arrivées le même jour
        if (todayRecord?.heure_arrivee) {
          setIsSaving(false);
          return;
        }

        const newRecord: Presence = {
          id: generatePrefixedId('prs'),
          patron_id: mainStoreId || patron.id,
          boutique_id: boutiqueId,
          employe_id: currentUser.id,
          employe_nom: currentUser.nom,
          date: todayDate,
          heure_arrivee: nowIso,
          heure_depart: null,
          heures_travaillees: null,
          statut: 'en_boutique',
          corrige_par_patron: false,
          synced: false,
          created_at: nowIso,
          updated_at: nowIso,
        };

        const dbPayload = {
          id: newRecord.id,
          patron_id: newRecord.patron_id,
          boutique_id: newRecord.boutique_id,
          employe_id: newRecord.employe_id,
          employe_nom: newRecord.employe_nom,
          date: newRecord.date,
          heure_arrivee: newRecord.heure_arrivee,
          heure_depart: null,
          heures_travaillees: null,
          statut: newRecord.statut,
          corrige_par_patron: false,
          created_at: nowIso,
          updated_at: nowIso,
        };

        let synced = false;
        if (isOnline) {
          const { error } = await supabase.from('presences').upsert(dbPayload, { onConflict: 'id' });
          if (!error) synced = true;
          else console.warn('[Pointage] Erreur upsert arrivée:', error);
        }

        newRecord.synced = synced;
        await db.presences.put(newRecord);
        if (!synced) {
          await queueSyncItem('presences', 'insert', newRecord.id, dbPayload);
        }

        setRecords((prev) => [newRecord, ...prev.filter((r) => r.id !== newRecord.id)]);
        const heureLabel = formatHeurePointage(nowIso);
        logAuditEvent({
          boutique_id: boutiqueId,
          patron_id: mainStoreId || patron.id,
          employe_id: currentUser.id,
          employe_nom: currentUser.nom,
          employe_role: currentUser.role,
          action: 'pointage_arrivee',
          details: `Pointage Arrivée de ${currentUser.nom} à ${heureLabel}`,
        });
        setFeedback(`Arrivée enregistrée à ${heureLabel}`);
        speakFrench(`Arrivée enregistrée à ${heureLabel}. Bonne journée ${currentUser.nom}.`);
      } else if (nextAction === 'depart') {
        // Double sécurité : impossible de pointer Départ sans Arrivée
        if (!todayRecord || !todayRecord.heure_arrivee || todayRecord.heure_depart) {
          setIsSaving(false);
          return;
        }

        const heuresTravaillees = calculateWorkedDisplay(todayRecord.heure_arrivee, nowIso);
        const updatedRecord: Presence = {
          ...todayRecord,
          heure_depart: nowIso,
          heures_travaillees: heuresTravaillees,
          statut: 'parti',
          synced: false,
          updated_at: nowIso,
        };

        const dbUpdate = {
          heure_depart: nowIso,
          heures_travaillees: heuresTravaillees,
          statut: 'parti',
          updated_at: nowIso,
        };

        let synced = false;
        if (isOnline) {
          const { error } = await supabase
            .from('presences')
            .update(dbUpdate)
            .eq('id', todayRecord.id)
            .eq('employe_id', currentUser.id)
            .eq('boutique_id', boutiqueId);
          if (!error) synced = true;
          else console.warn('[Pointage] Erreur update départ:', error);
        }

        updatedRecord.synced = synced;
        await db.presences.put(updatedRecord);
        if (!synced) {
          await queueSyncItem('presences', 'update', todayRecord.id, {
            ...updatedRecord,
            synced: undefined,
          });
        }

        setRecords((prev) => prev.map((r) => (r.id === updatedRecord.id ? updatedRecord : r)));
        const heureLabel = formatHeurePointage(nowIso);
        logAuditEvent({
          boutique_id: boutiqueId,
          patron_id: mainStoreId || patron.id,
          employe_id: currentUser.id,
          employe_nom: currentUser.nom,
          employe_role: currentUser.role,
          action: 'pointage_depart',
          details: `Pointage Départ de ${currentUser.nom} à ${heureLabel}${heuresTravaillees ? ` (${heuresTravaillees})` : ''}`,
        });
        setFeedback(
          `Départ enregistré à ${heureLabel}${heuresTravaillees ? ` (${heuresTravaillees} travaillées)` : ''}`
        );
        speakFrench(`Départ enregistré à ${heureLabel}. Merci ${currentUser.nom}.`);
      }
    } catch (err) {
      console.error('[Pointage] Erreur:', err);
      setErrorMsg('Impossible d’enregistrer le pointage. Réessayez.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {missingPreviousRecord && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border-2 border-amber-400 text-amber-950 flex items-start gap-2.5 shadow-sm">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm font-black leading-snug">
            <p>Hier, tu as oublié de pointer ton départ. Demande au Patron de corriger.</p>
            <p className="text-[11px] font-bold text-amber-800 mt-0.5">
              Statut : 🟠 Départ manquant ({formatDateFr(missingPreviousRecord.date)} • Arrivée{' '}
              {formatHeurePointage(missingPreviousRecord.heure_arrivee)})
            </p>
          </div>
        </div>
      )}

      {nextAction === 'done' && todayRecord ? (
        <div className="w-full min-h-[68px] p-4 rounded-3xl bg-gray-100 border-2 border-gray-300 text-gray-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-left">
            <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <span className="block text-sm sm:text-base font-black text-gray-900">
                Pointage terminé pour aujourd&apos;hui
              </span>
              <span className="block text-xs font-bold text-gray-600">
                Arrivée {formatHeurePointage(todayRecord.heure_arrivee)} • Départ{' '}
                {formatHeurePointage(todayRecord.heure_depart)}
                {todayRecord.heures_travaillees ? ` • ${todayRecord.heures_travaillees}` : ''}
                {todayRecord.corrige_par_patron ? ' • Corrigé par Patron' : ''}
              </span>
            </div>
          </div>
          <span className="text-xs font-black uppercase text-gray-500 shrink-0">
            À demain
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={handlePointage}
          disabled={isSaving}
          className={`w-full min-h-[72px] px-5 py-4 rounded-3xl font-black text-white flex items-center justify-between shadow-lg transition active:scale-[0.98] disabled:opacity-60 border-2 cursor-pointer ${
            nextAction === 'arrivee'
              ? 'bg-[#00B894] hover:bg-[#00a382] border-emerald-400 shadow-emerald-500/20'
              : 'bg-[#D63031] hover:bg-red-700 border-red-400 shadow-red-500/20'
          }`}
        >
          <div className="flex items-center gap-3 text-left">
            <div className="w-11 h-11 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
              <Clock className="w-6 h-6 stroke-[2.5]" />
            </div>
            <div>
              <span className="block text-lg sm:text-xl font-black tracking-wide">
                {isSaving
                  ? 'Enregistrement...'
                  : nextAction === 'arrivee'
                    ? '🟢 Je suis arrivé'
                    : '🔴 Je pars'}
              </span>
              <span className="block text-xs font-bold text-white/90">
                {nextAction === 'arrivee'
                  ? `Pointage de ${currentUser.nom} (heure automatique)`
                  : `Arrivée : ${formatHeurePointage(todayRecord?.heure_arrivee)} • Clique en partant`}
              </span>
            </div>
          </div>
          <span className="text-2xl font-black opacity-85">➔</span>
        </button>
      )}

      {feedback && (
        <div className="px-4 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-black text-center">
          {feedback}
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-2.5 rounded-2xl bg-red-50 border border-red-300 text-red-900 text-xs font-black text-center">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
