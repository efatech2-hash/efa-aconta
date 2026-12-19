import { jsPDF } from 'jspdf';
import type { Employe, Presence, PresenceStatut } from './types';
import { toPdfSafeText } from './inventaire';

export const DEFAULT_HEURE_ARRIVEE_NORMALE = '08:00';

const LOME_DATE_FORMATTER = new Intl.DateTimeFormat('fr-CA', {
  timeZone: 'Africa/Lome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const LOME_HM_FORMATTER = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Lome',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Retourne la date du jour au format YYYY-MM-DD (fuseau Africa/Lome). */
export function getTodayDateLome(now: Date = new Date()): string {
  try {
    return LOME_DATE_FORMATTER.format(now);
  } catch {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}

/** Formate un timestamp ISO en "07h58" (fuseau Africa/Lome). */
export function formatHeurePointage(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  try {
    const parts = LOME_HM_FORMATTER.format(d).split(':');
    const hh = (parts[0] || '00').padStart(2, '0');
    const mm = (parts[1] || '00').padStart(2, '0');
    return `${hh}h${mm}`;
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

/** Retourne "HH:MM" (fuseau Africa/Lome) pour alimenter un <input type="time" />. */
export function toTimeInputValueLome(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  try {
    const parts = LOME_HM_FORMATTER.format(d).split(':');
    return `${(parts[0] || '00').padStart(2, '0')}:${(parts[1] || '00').padStart(2, '0')}`;
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

/** Construit un ISO UTC à partir d'une date YYYY-MM-DD et d'une heure HH:MM (Africa/Lome = UTC+0 toute l'année). */
export function buildIsoFromDateAndTimeLome(dateYmd: string, timeHm: string): string | null {
  const cleanDate = String(dateYmd || '').trim();
  const cleanTime = String(timeHm || '').trim();
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleanDate);
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(cleanTime);
  if (!dateMatch || !timeMatch) return null;
  const hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  // Africa/Lome est GMT+0 (aucun changement d'heure)
  return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;
}

/** Normalise une heure normale (ex: "8:00" -> "08:00", invalide -> "08:00"). */
export function normalizeHeureArriveeNormale(value?: string | null): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return DEFAULT_HEURE_ARRIVEE_NORMALE;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return DEFAULT_HEURE_ARRIVEE_NORMALE;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Convertit une durée en minutes en format simple "10h04". */
export function formatMinutesAsHM(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h${String(m).padStart(2, '0')}`;
}

/** Calcule la durée travaillée en minutes entre arrivée et départ. */
export function calculateWorkedMinutes(
  heureArrivee?: string | null,
  heureDepart?: string | null
): number | null {
  if (!heureArrivee || !heureDepart) return null;
  const start = new Date(heureArrivee).getTime();
  const end = new Date(heureDepart).getTime();
  if (isNaN(start) || isNaN(end) || end < start) return null;
  return Math.floor((end - start) / 60000);
}

/** Calcule le libellé automatique des heures travaillées (ex: "10h04"). */
export function calculateWorkedDisplay(
  heureArrivee?: string | null,
  heureDepart?: string | null
): string | null {
  const mins = calculateWorkedMinutes(heureArrivee, heureDepart);
  if (mins === null) return null;
  return formatMinutesAsHM(mins);
}

/** Calcule le retard en minutes par rapport à l'heure d'arrivée normale de l'employé (défaut 08:00). */
export function calculateRetardMinutes(
  heureArriveeIso?: string | null,
  heureArriveeNormale?: string | null
): number {
  if (!heureArriveeIso) return 0;
  const d = new Date(heureArriveeIso);
  if (isNaN(d.getTime())) return 0;

  const normalStr = normalizeHeureArriveeNormale(heureArriveeNormale);
  const [nH, nM] = normalStr.split(':').map(Number);
  const normalMinutes = nH * 60 + nM;

  let actualH = d.getUTCHours();
  let actualM = d.getUTCMinutes();
  try {
    const parts = LOME_HM_FORMATTER.format(d).split(':');
    actualH = Number(parts[0]);
    actualM = Number(parts[1]);
  } catch {
    // Fallback UTC
  }
  const actualMinutes = actualH * 60 + actualM;
  return Math.max(0, actualMinutes - normalMinutes);
}

export function formatRetardLabel(retardMinutes: number): {
  isLate: boolean;
  label: string;
} {
  if (retardMinutes > 0) {
    return { isLate: true, label: `Retard ${retardMinutes} min` };
  }
  return { isLate: false, label: "À l'heure" };
}

/** Calcule le statut dynamique d'un pointage selon sa date et ses heures. */
export function resolvePresenceStatut(
  record?: Pick<Presence, 'date' | 'heure_arrivee' | 'heure_depart'> | null,
  now: Date = new Date()
): PresenceStatut {
  if (!record || !record.heure_arrivee) return 'pas_encore_arrive';
  if (record.heure_depart) return 'parti';
  const today = getTodayDateLome(now);
  if (record.date < today) return 'depart_manquant';
  return 'en_boutique';
}

export function getPresenceStatutMeta(statut: PresenceStatut): {
  label: string;
  emoji: string;
  badgeClass: string;
} {
  switch (statut) {
    case 'en_boutique':
      return {
        label: 'En boutique',
        emoji: '🟢',
        badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
      };
    case 'parti':
      return {
        label: 'Parti',
        emoji: '🔴',
        badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
      };
    case 'depart_manquant':
      return {
        label: 'Départ manquant',
        emoji: '🟠',
        badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
      };
    default:
      return {
        label: 'Pas encore arrivé',
        emoji: '⚪',
        badgeClass: 'bg-gray-100 text-gray-700 border-gray-300',
      };
  }
}

export interface EmployeePointageState {
  todayDate: string;
  nextAction: 'arrivee' | 'depart' | 'done';
  todayRecord: Presence | null;
  missingPreviousRecord: Presence | null;
}

/**
 * Détermine l'état exact du bouton unique de pointage pour UN employé donné.
 * Anti-triche : filtre strictement par employe_id et boutique_id.
 */
export function getEmployeePointageState(
  records: Presence[],
  boutiqueId: string,
  employeId: string,
  now: Date = new Date()
): EmployeePointageState {
  const todayDate = getTodayDateLome(now);
  const scoped = records
    .filter((r) => r.boutique_id === boutiqueId && r.employe_id === employeId)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const todayRecord = scoped.find((r) => r.date === todayDate) || null;
  const missingPreviousRecord =
    scoped.find((r) => r.date < todayDate && Boolean(r.heure_arrivee) && !r.heure_depart) || null;

  let nextAction: 'arrivee' | 'depart' | 'done' = 'arrivee';
  if (todayRecord?.heure_arrivee && !todayRecord?.heure_depart) {
    nextAction = 'depart';
  } else if (todayRecord?.heure_arrivee && todayRecord?.heure_depart) {
    nextAction = 'done';
  }

  return {
    todayDate,
    nextAction,
    todayRecord,
    missingPreviousRecord,
  };
}

/** Formate une date YYYY-MM-DD en JJ/MM/AAAA pour l'affichage. */
export function formatDateFr(dateYmd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateYmd || ''));
  if (!m) return dateYmd || '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export interface PresenceDisplayRow {
  key: string;
  presenceId?: string;
  employeId: string;
  employeNom: string;
  date: string;
  heureArrivee?: string | null;
  heureDepart?: string | null;
  heuresTravaillees: string;
  statut: PresenceStatut;
  retardMinutes: number;
  corrigeParPatron: boolean;
  heureArriveeNormale: string;
}

/**
 * Construit les lignes affichées au Patron dans Mes Employés > Présences.
 * Strictement isolé sur ONE boutique_id.
 */
export function buildPresenceDisplayRows(params: {
  boutiqueId: string;
  employes: Employe[];
  presences: Presence[];
  showAll: boolean;
  now?: Date;
}): PresenceDisplayRow[] {
  const { boutiqueId, employes, presences, showAll, now = new Date() } = params;
  const todayDate = getTodayDateLome(now);

  const empMap = new Map<string, Employe>();
  for (const e of employes) {
    if (e.is_deleted || e.status === 'deleted') continue;
    empMap.set(e.id, e);
  }

  const scopedPresences = presences.filter((p) => p.boutique_id === boutiqueId);
  const filteredPresences = showAll
    ? scopedPresences
    : scopedPresences.filter((p) => p.date === todayDate);

  const rows: PresenceDisplayRow[] = [];
  const presentTodayIds = new Set<string>();

  for (const p of filteredPresences) {
    if (p.date === todayDate) presentTodayIds.add(p.employe_id);
    const emp = empMap.get(p.employe_id);
    const normal = normalizeHeureArriveeNormale(emp?.heure_arrivee_normale);
    const statut = resolvePresenceStatut(p, now);
    const worked =
      p.heures_travaillees || calculateWorkedDisplay(p.heure_arrivee, p.heure_depart) || '—';
    const retardMinutes = p.heure_arrivee
      ? calculateRetardMinutes(p.heure_arrivee, normal)
      : 0;

    rows.push({
      key: p.id,
      presenceId: p.id,
      employeId: p.employe_id,
      employeNom: emp?.nom || p.employe_nom || 'Employé',
      date: p.date,
      heureArrivee: p.heure_arrivee || null,
      heureDepart: p.heure_depart || null,
      heuresTravaillees: worked,
      statut,
      retardMinutes,
      corrigeParPatron: Boolean(p.corrige_par_patron),
      heureArriveeNormale: normal,
    });
  }

  // Ajouter les employés qui n'ont pas encore pointé aujourd'hui (statut ⚪ Pas encore arrivé)
  for (const emp of empMap.values()) {
    if (!presentTodayIds.has(emp.id)) {
      rows.push({
        key: `today-absent-${emp.id}`,
        employeId: emp.id,
        employeNom: emp.nom,
        date: todayDate,
        heureArrivee: null,
        heureDepart: null,
        heuresTravaillees: '—',
        statut: 'pas_encore_arrive',
        retardMinutes: 0,
        corrigeParPatron: false,
        heureArriveeNormale: normalizeHeureArriveeNormale(emp.heure_arrivee_normale),
      });
    }
  }

  // Tri : date décroissante puis nom alphabétique
  return rows.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.employeNom.localeCompare(b.employeNom, 'fr');
  });
}

/** Exporte le tableau des présences d'UNE SEULE boutique en PDF. */
export function createPresencesPdfDocument(params: {
  boutiqueNom: string;
  rows: PresenceDisplayRow[];
  periodeLabel: string;
  exportedAt?: Date;
}): { doc: jsPDF; fileName: string } {
  const { boutiqueNom, rows, periodeLabel, exportedAt = new Date() } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFillColor(30, 58, 138);
  doc.rect(0, 0, 297, 26, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(toPdfSafeText(`EFA Aconta - Presences Employes (${boutiqueNom})`), 14, 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(
    toPdfSafeText(
      `Periode : ${periodeLabel} | Export du ${exportedAt.toLocaleDateString('fr-FR')} ${exportedAt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
    ),
    14,
    20
  );

  const marginX = 14;
  const cols = [
    { label: 'Employe', width: 58 },
    { label: 'Date', width: 28 },
    { label: 'Arrivee', width: 24 },
    { label: 'Depart', width: 24 },
    { label: 'Heures travaillees', width: 35 },
    { label: 'Statut / Retard', width: 100 },
  ];

  const drawHeader = (yPos: number) => {
    let x = marginX;
    doc.setFillColor(108, 92, 231);
    doc.rect(marginX, yPos, 269, 9, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    for (const col of cols) {
      doc.text(col.label, x + 2.5, yPos + 6);
      x += col.width;
    }
    return yPos + 9;
  };

  let y = drawHeader(32);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);

  if (rows.length === 0) {
    doc.setTextColor(120, 120, 120);
    doc.text('Aucun pointage enregistre pour cette periode.', marginX + 2.5, y + 7);
  } else {
    rows.forEach((r, idx) => {
      if (y > 186) {
        doc.addPage();
        y = drawHeader(16);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
      }
      const meta = getPresenceStatutMeta(r.statut);
      const retardText = r.heureArrivee
        ? r.retardMinutes > 0
          ? `Retard ${r.retardMinutes} min`
          : "A l'heure"
        : '-';
      const corrigeText = r.corrigeParPatron ? ' (Corrige par Patron)' : '';
      const values = [
        toPdfSafeText(r.employeNom).slice(0, 28),
        formatDateFr(r.date),
        formatHeurePointage(r.heureArrivee),
        formatHeurePointage(r.heureDepart),
        r.heuresTravaillees,
        toPdfSafeText(`${meta.label} | ${retardText}${corrigeText}`).slice(0, 56),
      ];

      if (idx % 2 === 1) {
        doc.setFillColor(246, 247, 251);
        doc.rect(marginX, y, 269, 8.5, 'F');
      }
      doc.setDrawColor(225, 228, 234);
      doc.rect(marginX, y, 269, 8.5);
      doc.setTextColor(30, 41, 59);

      let x = marginX;
      values.forEach((val, colIdx) => {
        if (colIdx === 5 && r.retardMinutes > 0) {
          doc.setTextColor(214, 48, 49);
        } else if (colIdx === 5 && r.heureArrivee) {
          doc.setTextColor(0, 150, 118);
        } else {
          doc.setTextColor(30, 41, 59);
        }
        doc.text(val, x + 2.5, y + 5.7);
        x += cols[colIdx].width;
      });
      y += 8.5;
    });
  }

  doc.setFontSize(8);
  doc.setTextColor(120, 130, 145);
  doc.text('EFA Aconta by EFA Technologie', marginX, 202);

  const safeBoutique = boutiqueNom
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '') || 'boutique';
  const fileName = `presences-${safeBoutique}-${getTodayDateLome(exportedAt)}.pdf`;
  return { doc, fileName };
}

export function downloadPresencesPdf(params: {
  boutiqueNom: string;
  rows: PresenceDisplayRow[];
  periodeLabel: string;
  exportedAt?: Date;
}): string {
  const { doc, fileName } = createPresencesPdfDocument(params);
  doc.save(fileName);
  return fileName;
}
