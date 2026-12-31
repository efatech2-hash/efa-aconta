import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Wallet,
  Volume2,
  TrendingUp,
  Receipt,
  Users,
  AlertCircle,
  Plus,
  ArrowLeft,
  CheckCircle2,
  Calendar,
  Trash2,
  RotateCcw,
  History,
  AlertTriangle,
  Award,
  PackagePlus,
  Download,
  Activity,
  Loader2,
} from 'lucide-react';
import type { Patron, Vente, Depense, Credit, Produit, CurrentUser, LogSuppression } from '../lib/types';
import { db } from '../lib/db';
import { queueSyncItem } from '../lib/sync';
import { speakFrench } from '../lib/speech';
import {
  getAccord,
  round2,
  formatQtyFr,
  formatMontantExactFr,
  parseDecimalInput,
} from '../lib/accord';
import { canDownloadSaleReceipt, buildSaleReceiptData, type SaleReceiptData } from '../lib/receiptPdf';
import { ReceiptActionModal } from './ReceiptActionModal';
import { SanteFinanciereCard } from './SanteFinanciereCard';
import { logAction } from '../lib/historique';
import { logAuditEvent } from '../lib/auditLogs';
import { BoutonRetour } from './BoutonRetour';
import { supabase } from '../lib/supabase';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { generatePrefixedId } from '../lib/uuid';
import {
  ensurePatronExistsInSupabase,
  resolveMainPatronId,
  buildCreditSupabasePayload,
  buildDepenseSupabasePayload,
  safeSupabaseWrite,
  computeCreditSalePaidAmount,
} from '../lib/supabaseHelper';
import { getMainStoreId } from '../lib/mesBoutiques';
import { computeTopSellingProducts, type TopSellingPeriod } from '../lib/topSelling';
import {
  checkCaissePourDepense,
  formatCaisseFcfa,
  isApportPatronRecord,
  isAchatMarchandiseRecord,
  isWithinLast24Hours,
  isInCurrentMonthLome,
} from '../lib/caisse';

interface MonArgentCacheEntry {
  ventes: Vente[] | null;
  apports: Vente[] | null;
  credits: Credit[] | null;
  depenses: Depense[] | null;
  solde: number | null;
  fetchedAt: number;
}

const monArgentRemoteCache = new Map<string, MonArgentCacheEntry>();

interface MonArgentScreenProps {
  patron: Patron;
  currentUser: CurrentUser;
  ventes: Vente[];
  depenses: Depense[];
  credits: Credit[];
  products: Produit[];
  onBack: () => void;
  onDataRefresh: () => void;
}

export const MonArgentScreen: React.FC<MonArgentScreenProps> = ({
  patron,
  currentUser,
  ventes,
  depenses,
  credits,
  products,
  onBack,
  onDataRefresh,
}) => {
  // Saisie manuelle de dépenses (COLONNE OUVERTE LIBRE)
  const [typeDepense, setTypeDepense] = useState('');
  const [montantDepense, setMontantDepense] = useState('');
  const [descriptionDepense, setDescriptionDepense] = useState('');
  const [isAddingDepense, setIsAddingDepense] = useState(false);
  const [depenseError, setDepenseError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal Apport Patron (Ajouter de l'argent dans la caisse - Patron uniquement)
  const [showApportModal, setShowApportModal] = useState(false);
  const [apportMontant, setApportMontant] = useState('');
  const [apportNote, setApportNote] = useState('');
  const [apportError, setApportError] = useState<string | null>(null);
  const [isAddingApport, setIsAddingApport] = useState(false);

  // Modal Achat de Marchandise (Patron, Gérant, Caissier — enregistré dans depenses uniquement)
  const [showAchatMarchandiseModal, setShowAchatMarchandiseModal] = useState(false);
  const [achatMarchandiseNom, setAchatMarchandiseNom] = useState('');
  const [achatMarchandiseMontant, setAchatMarchandiseMontant] = useState('');
  const [achatMarchandiseNote, setAchatMarchandiseNote] = useState('');
  const [achatMarchandiseError, setAchatMarchandiseError] = useState<string | null>(null);
  const [isAddingAchatMarchandise, setIsAddingAchatMarchandise] = useState(false);

  // Filtre liste dépenses 24h par défaut (sans rien supprimer en base)
  const [showAllDepenses, setShowAllDepenses] = useState(false);

  // Modal règlement d'un crédit client
  const [selectedCredit, setSelectedCredit] = useState<Credit | null>(null);
  const [remboursementMontant, setRemboursementMontant] = useState('');

  // CORRECTION 11 : SUPPRESSION DE VENTE & LOGS
  const [selectedVenteToDelete, setSelectedVenteToDelete] = useState<Vente | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [activeTransactionsTab, setActiveTransactionsTab] = useState<'actives' | 'supprimees'>('actives');
  const [logsList, setLogsList] = useState<LogSuppression[]>([]);
  const [topSellingPeriod, setTopSellingPeriod] = useState<TopSellingPeriod>('today');
  const [showSanteFinanciere, setShowSanteFinanciere] = useState(false);
  const [receiptModalData, setReceiptModalData] = useState<SaleReceiptData | null>(null);
  const [isRemboursing, setIsRemboursing] = useState(false);
  const depenseLockRef = useRef(false);
  const achatLockRef = useRef(false);
  const apportLockRef = useRef(false);
  const rembLockRef = useRef(false);

  const accord = useMemo(() => getAccord(currentUser.genre), [currentUser.genre]);
  const canViewBeneficesAndAmounts =
    currentUser.role === 'patron' ||
    Boolean((currentUser as any).acces_benefices || (currentUser as any).can_view_benefices);

  const activeBoutiqueId = getActiveBoutiqueId(patron);
  const mainStoreId = getMainStoreId(patron);
  const cachedEntry = monArgentRemoteCache.get(activeBoutiqueId);

  // Solde persistant en Supabase (boutiques.solde & patrons.solde)
  const [remoteSolde, setRemoteSolde] = useState<number | null>(
    cachedEntry?.solde !== undefined
      ? cachedEntry.solde
      : (typeof patron.solde === 'number' ? patron.solde : null)
  );
  const isFetchingRemoteRef = useRef(false);

  const fetchRemoteSolde = async () => {
    const targetStoreId = getActiveBoutiqueId(patron);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data: btq } = await supabase
          .from('boutiques')
          .select('solde')
          .eq('id', targetStoreId)
          .maybeSingle();
        if (btq && btq.solde !== null && btq.solde !== undefined && !isNaN(Number(btq.solde))) {
          const parsedSolde = Number(btq.solde);
          setRemoteSolde(parsedSolde);
          patron.solde = parsedSolde;
          await db.patrons.update(targetStoreId, { solde: parsedSolde }).catch(() => {});
          return;
        }
        const { data: p } = await supabase
          .from('patrons')
          .select('solde')
          .eq('id', targetStoreId)
          .maybeSingle();
        if (p && p.solde !== null && p.solde !== undefined && !isNaN(Number(p.solde))) {
          const parsedSolde = Number(p.solde);
          setRemoteSolde(parsedSolde);
          patron.solde = parsedSolde;
          await db.patrons.update(targetStoreId, { solde: parsedSolde }).catch(() => {});
          return;
        }
        // Aucune colonne solde renseignée pour cette boutique -> calcul local scopé boutique
        setRemoteSolde(null);
      } catch (err) {
        console.warn('Erreur chargement solde Supabase:', err);
      }
    }
  };

  // Charger les logs de suppression scopés à la boutique active
  const loadLogs = async () => {
    try {
      const targetBtqId = getActiveBoutiqueId(patron);
      const allLogs = await db.logsSuppression.reverse().sortBy('date');
      const scopedLogs = allLogs.filter((l) =>
        l.boutique_id ? l.boutique_id === targetBtqId : l.patron_id === targetBtqId
      );
      setLogsList(scopedLogs);
    } catch (err) {
      console.warn('Erreur chargement logs suppressions:', err);
    }
  };

  const [remoteVentes, setRemoteVentes] = useState<Vente[] | null>(cachedEntry?.ventes ?? null);
  const [remoteApports, setRemoteApports] = useState<Vente[] | null>(cachedEntry?.apports ?? null);
  const [remoteCredits, setRemoteCredits] = useState<Credit[] | null>(cachedEntry?.credits ?? null);
  const [remoteDepenses, setRemoteDepenses] = useState<Depense[] | null>(cachedEntry?.depenses ?? null);
  const [localAddedApports, setLocalAddedApports] = useState<Vente[]>([]);

  // Filtre date du jour selon le fuseau horaire officiel de Lomé (UTC+0)
  function isDateToday(dateStr?: string): boolean {
    if (!dateStr) return false;
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return false;
      const options: Intl.DateTimeFormatOptions = {
        timeZone: 'Africa/Lome',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      };
      const dateFormatted = new Intl.DateTimeFormat('fr-CA', options).format(d);
      const todayFormatted = new Intl.DateTimeFormat('fr-CA', options).format(new Date());
      return dateFormatted === todayFormatted;
    } catch {
      const d = new Date(dateStr);
      const now = new Date();
      return (
        d.getDate() === now.getDate() &&
        d.getMonth() === now.getMonth() &&
        d.getFullYear() === now.getFullYear()
      );
    }
  }

  // Lecture directe depuis Supabase parallélisée et filtrée STRICTEMENT par boutique_id de la boutique active
  const fetchRemoteData = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.onLine) return;
    if (isFetchingRemoteRef.current) return;
    isFetchingRemoteRef.current = true;
    try {
      const currentBtqId = getActiveBoutiqueId(patron);
      const resolvedMainId = (await resolveMainPatronId(patron)) || mainStoreId;

      const [ventesRes, transRes, creditsRes, depensesRes] = await Promise.allSettled([
        supabase.from('ventes').select('*').eq('boutique_id', currentBtqId).order('date', { ascending: false }),
        supabase.from('transactions').select('*').eq('boutique_id', currentBtqId).order('date', { ascending: false }),
        supabase.from('credits').select('*').eq('boutique_id', currentBtqId).order('dernier_paiement', { ascending: false }),
        supabase.from('depenses').select('*').eq('boutique_id', currentBtqId).order('date', { ascending: false }),
      ]);

      const fetchedVentesMap = new Map<string, Vente>();
      let ventesQueryOk = false;

      if (ventesRes.status === 'fulfilled') {
        const { data: vData, error: vErr } = ventesRes.value;
        if (!vErr && Array.isArray(vData)) {
          ventesQueryOk = true;
          for (const v of vData) {
            fetchedVentesMap.set(v.id, {
              id: v.id,
              ticket_id: v.ticket_id || v.id,
              patron_id: v.patron_id || resolvedMainId,
              boutique_id: v.boutique_id || currentBtqId,
              produit_id: v.produit_id || '',
              produit_nom: v.produit_nom || '',
              qte: Number(v.qte) > 0 ? round2(Number(v.qte)) : 0,
              montant_total: round2(Number(v.montant_total) || 0),
              client_nom: v.client_nom || '',
              est_credit: Boolean(v.est_credit),
              reste_a_payer: Number(v.reste_a_payer) || 0,
              status: v.status || 'active',
              is_deleted: Boolean(v.is_deleted),
              vendu_par_id: v.vendu_par_id || patron.id,
              employee_id: v.employee_id || null,
              vendu_par_nom: v.vendu_par_nom || patron.nom,
              vendu_par_genre: v.vendu_par_genre || 'femme',
              date: v.date || v.created_at || new Date().toISOString(),
              synced: true,
            });
          }
        }
      }

      const fetchedApportsMap = new Map<string, Vente>();

      if (transRes.status === 'fulfilled') {
        const { data: tData, error: tErr } = transRes.value;
        if (!tErr && Array.isArray(tData)) {
          ventesQueryOk = true;
          for (const t of tData) {
            const mappedTx: Vente = {
              id: t.id,
              ticket_id: t.ticket_id || t.id,
              patron_id: t.patron_id || resolvedMainId,
              boutique_id: t.boutique_id || currentBtqId,
              produit_id: t.produit_id || '',
              produit_nom: t.produit_nom || '',
              qte: Number(t.qte ?? t.quantite) > 0 ? round2(Number(t.qte ?? t.quantite)) : 0,
              montant_total: round2(Number(t.montant_total ?? t.montant) || 0),
              client_nom: t.client_nom || '',
              est_credit: Boolean(t.est_credit),
              reste_a_payer: Number(t.reste_a_payer) || 0,
              status: t.status || 'active',
              is_deleted: Boolean(t.is_deleted),
              type: t.type,
              vendu_par_id: t.vendu_par_id || patron.id,
              employee_id: t.employee_id || null,
              vendu_par_nom: t.vendu_par_nom || patron.nom,
              vendu_par_genre: t.vendu_par_genre || 'femme',
              date: t.date || t.created_at || new Date().toISOString(),
              synced: true,
            };
            if (isApportPatronRecord(mappedTx)) {
              fetchedApportsMap.set(mappedTx.id, mappedTx);
              continue;
            }
            if (!fetchedVentesMap.has(t.id)) {
              fetchedVentesMap.set(t.id, mappedTx);
            }
          }
        }
      }

      let nextVentes: Vente[] | null = null;
      let nextApports: Vente[] | null = null;
      if (ventesQueryOk) {
        const localUnsyncedVentes = ventes.filter(
          (v) =>
            v.synced === false &&
            !isApportPatronRecord(v) &&
            (v.boutique_id ? v.boutique_id === currentBtqId : v.patron_id === currentBtqId)
        );
        for (const lv of localUnsyncedVentes) {
          if (!fetchedVentesMap.has(lv.id)) fetchedVentesMap.set(lv.id, lv);
        }
        nextVentes = Array.from(fetchedVentesMap.values());
        setRemoteVentes(nextVentes);

        nextApports = Array.from(fetchedApportsMap.values()).sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        );
        setRemoteApports(nextApports);
      }

      let nextCredits: Credit[] | null = null;
      if (creditsRes.status === 'fulfilled') {
        const { data: cData, error: cErr } = creditsRes.value;
        if (!cErr && Array.isArray(cData)) {
          const mappedCredits: Credit[] = cData.map((c: any) => {
            const totalVal = Number(c.montant_total ?? c.montant_initial ?? c.reste_a_payer) || 0;
            const resteVal = Number(c.reste_a_payer) || 0;
            const payeVal = Number(c.montant_paye ?? Math.max(0, totalVal - resteVal)) || 0;
            const computedStatus = c.status || c.statut || (resteVal <= 0 ? 'payé' : 'en_cours');
            return {
              id: c.id,
              sale_id: c.sale_id || '',
              patron_id: c.patron_id || resolvedMainId,
              boutique_id: c.boutique_id || currentBtqId,
              client_nom: c.client_nom || '',
              montant_initial: totalVal,
              montant_total: totalVal,
              montant_paye: payeVal,
              reste_a_payer: resteVal,
              telephone: c.telephone || '',
              dernier_paiement: c.dernier_paiement || new Date().toISOString(),
              status: computedStatus,
              statut: computedStatus,
              synced: true,
            };
          });
          const remoteCredIds = new Set(mappedCredits.map((c) => c.id));
          const localUnsyncedCredits = credits.filter(
            (c) =>
              c.synced === false &&
              !remoteCredIds.has(c.id) &&
              (c.boutique_id ? c.boutique_id === currentBtqId : c.patron_id === currentBtqId)
          );
          nextCredits = [...localUnsyncedCredits, ...mappedCredits];
          setRemoteCredits(nextCredits);
        }
      }

      let nextDepenses: Depense[] | null = null;
      if (depensesRes.status === 'fulfilled') {
        const { data: dData, error: dErr } = depensesRes.value;
        if (!dErr && Array.isArray(dData)) {
          const mappedDepenses: Depense[] = dData.map((d: any) => ({
            id: d.id,
            patron_id: d.patron_id || resolvedMainId,
            boutique_id: d.boutique_id || currentBtqId,
            type: d.type || 'autre',
            montant: Number(d.montant) || 0,
            description: d.description || '',
            cree_par: d.cree_par || patron.nom,
            date: d.date || new Date().toISOString(),
            synced: true,
          }));
          const remoteDepIds = new Set(mappedDepenses.map((d) => d.id));
          const localUnsyncedDep = depenses.filter(
            (d) =>
              d.synced === false &&
              !remoteDepIds.has(d.id) &&
              (d.boutique_id ? d.boutique_id === currentBtqId : d.patron_id === currentBtqId)
          );
          nextDepenses = [...localUnsyncedDep, ...mappedDepenses];
          setRemoteDepenses(nextDepenses);
        }
      }

      const prevCache = monArgentRemoteCache.get(currentBtqId);
      monArgentRemoteCache.set(currentBtqId, {
        ventes: nextVentes ?? prevCache?.ventes ?? null,
        apports: nextApports ?? prevCache?.apports ?? null,
        credits: nextCredits ?? prevCache?.credits ?? null,
        depenses: nextDepenses ?? prevCache?.depenses ?? null,
        solde: prevCache?.solde ?? remoteSolde,
        fetchedAt: Date.now(),
      });
    } catch (err) {
      console.warn('[MonArgent] Erreur générale fetch remote:', err);
    } finally {
      isFetchingRemoteRef.current = false;
    }
  }, [patron, mainStoreId, ventes, credits, depenses, remoteSolde]);

  useEffect(() => {
    const existingCache = monArgentRemoteCache.get(activeBoutiqueId);
    const viewingOwnRow = activeBoutiqueId === patron.id;
    setDepenseError(null);
    setLocalAddedApports([]);
    if (existingCache) {
      setRemoteSolde(
        existingCache.solde !== undefined
          ? existingCache.solde
          : (viewingOwnRow && typeof patron.solde === 'number' ? patron.solde : null)
      );
      if (existingCache.ventes !== null) setRemoteVentes(existingCache.ventes);
      if (existingCache.apports !== null) setRemoteApports(existingCache.apports);
      if (existingCache.credits !== null) setRemoteCredits(existingCache.credits);
      if (existingCache.depenses !== null) setRemoteDepenses(existingCache.depenses);
    } else {
      setRemoteSolde(viewingOwnRow && typeof patron.solde === 'number' ? patron.solde : null);
      setRemoteVentes(null);
      setRemoteApports(null);
      setRemoteCredits(null);
      setRemoteDepenses(null);
    }

    const isCacheFresh = Boolean(existingCache && Date.now() - existingCache.fetchedAt < 30000);
    loadLogs();
    if (!isCacheFresh) {
      fetchRemoteSolde();
      fetchRemoteData();
    }

    // Abonnement Supabase Realtime filtré STRICTEMENT à la boutique active + debounced (évite les rafales inter-boutiques)
    let realtimeTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (realtimeTimer) clearTimeout(realtimeTimer);
      realtimeTimer = setTimeout(() => {
        fetchRemoteSolde();
        fetchRemoteData();
      }, 1200);
    };

    const btqFilter = `boutique_id=eq.${activeBoutiqueId}`;
    const channel = supabase
      .channel(`mon_argent_realtime_${activeBoutiqueId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ventes', filter: btqFilter }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions', filter: btqFilter }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'depenses', filter: btqFilter }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'credits', filter: btqFilter }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'boutiques', filter: `id=eq.${activeBoutiqueId}` }, () => {
        fetchRemoteSolde();
      })
      .subscribe();

    return () => {
      if (realtimeTimer) clearTimeout(realtimeTimer);
      supabase.removeChannel(channel);
    };
  }, [patron.id, activeBoutiqueId]);

  useEffect(() => {
    if (activeBoutiqueId === patron.id && typeof patron.solde === 'number') {
      setRemoteSolde(patron.solde);
    }
  }, [patron.solde, patron.id, activeBoutiqueId]);

  // RÈGLE #2 : Source de vérité = Supabase scopé à boutique_id si données reçues, sinon cache local filtré par boutique_id
  const localScopedVentes = useMemo(
    () => ventes.filter((v) => (v.boutique_id ? v.boutique_id === activeBoutiqueId : v.patron_id === activeBoutiqueId)),
    [ventes, activeBoutiqueId]
  );
  const localScopedCredits = useMemo(
    () => credits.filter((c) => (c.boutique_id ? c.boutique_id === activeBoutiqueId : c.patron_id === activeBoutiqueId)),
    [credits, activeBoutiqueId]
  );
  const localScopedDepenses = useMemo(
    () => depenses.filter((d) => (d.boutique_id ? d.boutique_id === activeBoutiqueId : d.patron_id === activeBoutiqueId)),
    [depenses, activeBoutiqueId]
  );

  const effectiveVentes = remoteVentes !== null ? remoteVentes : localScopedVentes;
  const effectiveCredits = remoteCredits !== null ? remoteCredits : localScopedCredits;
  const effectiveDepenses = remoteDepenses !== null ? remoteDepenses : localScopedDepenses;

  // Apports Patron actifs (entrées de caisse, JAMAIS comptés comme des ventes)
  const effectiveApports = useMemo(() => {
    const map = new Map<string, Vente>();
    for (const a of remoteApports || []) {
      if (a.status !== 'supprimée' && !(a as any).is_deleted) map.set(a.id, a);
    }
    for (const a of localAddedApports) {
      if (
        (a.boutique_id ? a.boutique_id === activeBoutiqueId : a.patron_id === activeBoutiqueId) &&
        !map.has(a.id)
      ) {
        map.set(a.id, a);
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
  }, [remoteApports, localAddedApports, activeBoutiqueId]);

  const totalApportsPatron = useMemo(
    () => round2(effectiveApports.reduce((sum, a) => sum + (Number(a.montant_total) || 0), 0)),
    [effectiveApports]
  );

  // Ventes actives (non supprimées, hors Apport Patron)
  const activeVentes = useMemo(
    () =>
      effectiveVentes.filter(
        (v) =>
          v.status !== 'supprimée' &&
          !(v as any).is_deleted &&
          !isApportPatronRecord(v)
      ),
    [effectiveVentes]
  );

  // Ventes actives du jour selon le fuseau horaire de Lomé
  const activeVentesToday = useMemo(
    () => activeVentes.filter((v) => isDateToday(v.date)),
    [activeVentes]
  );

  // Ventes supprimées
  const deletedVentes = useMemo(
    () =>
      effectiveVentes.filter(
        (v) =>
          (v.status === 'supprimée' || (v as any).is_deleted) &&
          !isApportPatronRecord(v)
      ),
    [effectiveVentes]
  );

  // 1. Calculs financiers mémoïsés (calcul exact au prorata, sans arrondi entier)
  // TOTAL VENTES = somme ventes actives du jour (24h Lomé)
  const totalVentes = useMemo(
    () => round2(activeVentesToday.reduce((sum, v) => sum + (Number(v.montant_total) || 0), 0)),
    [activeVentesToday]
  );
  // Toutes les dépenses triées (plus récentes en haut)
  const sortedDepenses = useMemo(
    () =>
      [...effectiveDepenses].sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      ),
    [effectiveDepenses]
  );

  // Total cumulé (dépenses simples + achats marchandise) pour le calcul fallback exact de la caisse
  const totalDepensesAll = useMemo(
    () => round2(effectiveDepenses.reduce((sum, d) => sum + (Number(d.montant) || 0), 0)),
    [effectiveDepenses]
  );

  // Total Dépenses simples du mois courant (ne se remet pas à 0 chaque jour, exclut achat_marchandise)
  const totalDepensesMois = useMemo(
    () =>
      round2(
        effectiveDepenses
          .filter((d) => !isAchatMarchandiseRecord(d) && isInCurrentMonthLome(d.date))
          .reduce((sum, d) => sum + (Number(d.montant) || 0), 0)
      ),
    [effectiveDepenses]
  );

  // Total Achats de Marchandise du mois courant (discret, affiché séparément en bleu)
  const totalAchatsMarchandiseMois = useMemo(
    () =>
      round2(
        effectiveDepenses
          .filter((d) => isAchatMarchandiseRecord(d) && isInCurrentMonthLome(d.date))
          .reduce((sum, d) => sum + (Number(d.montant) || 0), 0)
      ),
    [effectiveDepenses]
  );

  // Liste affichée en bas de Mon Argent : 24 dernières heures par défaut (toggle Voir tout)
  const displayedDepenses = useMemo(
    () =>
      showAllDepenses
        ? sortedDepenses
        : sortedDepenses.filter((d) => isWithinLast24Hours(d.date)),
    [sortedDepenses, showAllDepenses]
  );

  // Somme payée des ventes actives
  const totalVentesPayees = useMemo(
    () =>
      round2(
        activeVentes.reduce((sum, v) => {
          const reste = v.est_credit ? (Number(v.reste_a_payer) || 0) : 0;
          const paye = Math.max(0, round2((Number(v.montant_total) || 0) - reste));
          return sum + paye;
        }, 0)
      ),
    [activeVentes]
  );

  // Solde Net Disponible (depuis Supabase boutiques.solde / patrons.solde, sinon ventes payées + apports patron - toutes dépenses)
  const soldeCaisse =
    remoteSolde !== null
      ? Math.max(0, round2(remoteSolde))
      : Math.max(0, round2(totalVentesPayees + totalApportsPatron - totalDepensesAll));

  // BÉNÉFICE ESTIMÉ = montant_total réel encaissé (inclut prix de gros et vente décimale) - (prix_achat * qte exacte)
  const totalBenefice = useMemo(
    () =>
      round2(
        activeVentesToday.reduce((sum, v) => {
          const prod = products.find((p) => p.id === v.produit_id);
          const qte = round2(Number(v.qte) || 0);
          const prixAchat = prod ? (Number(prod.prix_achat) || 0) : 0;
          const coutAchat = round2(prixAchat * qte);
          const montantReel = round2(Number(v.montant_total) || 0);
          const beneficeLigne = Math.max(0, round2(montantReel - coutAchat));
          return sum + beneficeLigne;
        }, 0)
      ),
    [activeVentesToday, products]
  );

  // Top 5 des articles les plus vendus sur la période sélectionnée
  const topSellingProducts = useMemo(
    () => computeTopSellingProducts(activeVentes, products, topSellingPeriod, 5),
    [activeVentes, products, topSellingPeriod]
  );

  // CE QU'ON TE DOIT = total des crédits avec reste_a_payer > 0 et statut non payé
  const totalCreditsDus = useMemo(
    () =>
      effectiveCredits.reduce((sum, c) => {
        if (c.status === 'payé' || (c as any).statut === 'payé') return sum;
        return sum + (Number(c.reste_a_payer) || 0);
      }, 0),
    [effectiveCredits]
  );
  const creditsParClient = useMemo(
    () =>
      effectiveCredits.filter(
        (c) => c.status !== 'payé' && (c as any).statut !== 'payé' && (Number(c.reste_a_payer) || 0) > 0
      ),
    [effectiveCredits]
  );

  // Synthèse vocale par EFA
  const handleListenReport = () => {
    const benefText = canViewBeneficesAndAmounts
      ? `, ${formatMontantExactFr(Math.max(0, totalBenefice))} francs de bénéfice`
      : '';
    const text = `Aujourd'hui, ${formatMontantExactFr(totalVentes)} francs vendus${benefText}. On te doit ${formatMontantExactFr(
      totalCreditsDus
    )} francs. Dépenses du mois : ${formatMontantExactFr(totalDepensesMois)} francs.${
      totalAchatsMarchandiseMois > 0
        ? ` Achats de marchandise du mois : ${formatMontantExactFr(totalAchatsMarchandiseMois)} francs.`
        : ''
    } Il te reste ${formatMontantExactFr(soldeCaisse)} francs en caisse.`;

    speakFrench(text);
  };

  // Ajout manuel d'une dépense libre (BLOCAGE STRICT si caisse insuffisante : jamais de solde négatif)
  const handleAddDepense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (depenseLockRef.current || isAddingDepense) return;
    const montant = round2(parseDecimalInput(montantDepense));
    if (!typeDepense.trim() || isNaN(montant) || montant <= 0) {
      setDepenseError('Indique le type et un montant valide.');
      return;
    }

    depenseLockRef.current = true;
    setIsAddingDepense(true);
    setFeedback(null);
    setDepenseError(null);

    // RÈGLE : ID unique neuf avec crypto.randomUUID()
    const depenseId = generatePrefixedId('dep');
    const currentBtqId = getActiveBoutiqueId(patron);
    const resolvedMainId = (await resolveMainPatronId(patron)) || mainStoreId;
    const nowIso = new Date().toISOString();
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;

    try {
      // 1. Vérifier d'abord le solde réel actuel de LA boutique concernée AVANT tout enregistrement
      let availableSolde = Math.max(0, round2(soldeCaisse));
      if (isOnline) {
        try {
          const { data: btqData } = await supabase
            .from('boutiques')
            .select('solde')
            .eq('id', currentBtqId)
            .maybeSingle();
          if (btqData && btqData.solde !== null && btqData.solde !== undefined && !isNaN(Number(btqData.solde))) {
            availableSolde = Math.max(0, round2(Number(btqData.solde)));
          } else {
            const { data: pData } = await supabase
              .from('patrons')
              .select('solde')
              .eq('id', currentBtqId)
              .maybeSingle();
            if (pData && pData.solde !== null && pData.solde !== undefined && !isNaN(Number(pData.solde))) {
              availableSolde = Math.max(0, round2(Number(pData.solde)));
            }
          }
        } catch (readErr) {
          console.warn('[MonArgent] Lecture solde avant dépense:', readErr);
        }
      }

      const caisseCheck = checkCaissePourDepense(availableSolde, montant);
      if (!caisseCheck.allowed) {
        // BLOQUER : ne rien enregistrer, ne pas toucher au solde ni à l'historique
        setDepenseError(caisseCheck.message || 'Caisse insuffisante.');
        speakFrench(
          `Caisse insuffisante. Solde actuel ${formatMontantExactFr(caisseCheck.soldeActuel)} francs. Il manque ${formatMontantExactFr(caisseCheck.manque)} francs.`
        );
        setIsAddingDepense(false);
        return;
      }

      const newDepense: Depense = {
        id: depenseId,
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        type: typeDepense.trim(),
        montant,
        description: descriptionDepense.trim() || undefined,
        cree_par: currentUser.nom,
        date: nowIso,
        synced: isOnline,
      };

      // RÈGLE 5 : depenses = montant, date (PAS created_at)
      const depRecord = buildDepenseSupabasePayload({
        id: depenseId,
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        type: newDepense.type,
        montant: newDepense.montant,
        description: newDepense.description || '',
        cree_par: newDepense.cree_par,
        date: nowIso,
      });

      const txDepense = {
        id: generatePrefixedId('tx'),
        ticket_id: depenseId,
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        produit_id: 'depense',
        produit_nom: `Dépense: ${newDepense.type}`,
        qte: 1,
        quantite: 1,
        montant: newDepense.montant,
        montant_total: newDepense.montant,
        type: 'depense',
        status: 'active',
        is_deleted: false,
        vendu_par_nom: currentUser.nom,
        date: nowIso,
      };

      const updatedSolde = caisseCheck.nouveauSolde;
      let depOnlineSaved = false;
      let txOnlineSaved = false;

      if (isOnline) {
        try {
          // RÈGLE 2 : Vérifier / upsert patron principal dans `patrons` avant insertion
          await ensurePatronExistsInSupabase(resolvedMainId, patron);

          // UPSERT table transactions (onConflict: 'id')
          const resTx: any = await supabase.from('transactions').upsert(txDepense, { onConflict: 'id' });
          if (!resTx?.error || resTx?.status === 409 || resTx?.error?.code === '23505') {
            txOnlineSaved = true;
            if (resTx?.status === 409 || resTx?.error?.code === '23505') {
              console.log('[Sync 409 Déjà présent]', 'transactions', txDepense.id);
            }
          }

          // UPSERT table depenses (onConflict: 'id')
          const resDep: any = await supabase.from('depenses').upsert(depRecord, { onConflict: 'id' });
          if (!resDep?.error || resDep?.status === 409 || resDep?.error?.code === '23505') {
            depOnlineSaved = true;
            if (resDep?.status === 409 || resDep?.error?.code === '23505') {
              console.log('[Sync 409 Déjà présent]', 'depenses', depenseId);
            }
          } else {
            console.warn('[MonArgent] Erreur upsert depenses:', resDep?.error);
          }

          // CAISSE INDÉPENDANTE : Déduire uniquement du solde de currentBtqId (jamais < 0)
          await supabase.from('boutiques').update({ solde: updatedSolde }).eq('id', currentBtqId);
          await supabase.from('patrons').update({ solde: updatedSolde }).eq('id', currentBtqId);
          setRemoteSolde(updatedSolde);
          patron.solde = updatedSolde;
          try {
            await db.patrons.update(currentBtqId, { solde: updatedSolde });
            if (patron.id !== currentBtqId) {
              await db.patrons.update(patron.id, { solde: updatedSolde });
            }
          } catch {}
        } catch (e) {
          console.error('[MonArgent] Erreur Supabase depenses:', e);
        }
      } else {
        setRemoteSolde(updatedSolde);
        patron.solde = updatedSolde;
        try {
          await db.patrons.update(currentBtqId, { solde: updatedSolde });
          if (patron.id !== currentBtqId) {
            await db.patrons.update(patron.id, { solde: updatedSolde });
          }
        } catch {}
      }

      if (!depOnlineSaved) {
        newDepense.synced = false;
        await queueSyncItem('depenses', 'insert', depenseId, depRecord);
      } else {
        newDepense.synced = true;
      }
      if (!txOnlineSaved) {
        await queueSyncItem('transactions', 'insert', txDepense.id, txDepense);
      }

      await db.depenses.put(newDepense);

      // Log historique action dépense
      await logAction({
        patron_id: resolvedMainId,
        user_id: currentUser.id,
        boutique_id: currentBtqId,
        qui: currentUser.nom,
        employe_id: currentUser.role !== 'patron' ? currentUser.id : null,
        employe_nom: currentUser.nom,
        action_type: 'depense',
        description: `Dépense ${newDepense.type}: ${formatCaisseFcfa(montant)} (${newDepense.description || 'Sans détail'}) par ${currentUser.nom}`,
        montant,
      });

      logAuditEvent({
        boutique_id: currentBtqId,
        patron_id: resolvedMainId,
        employe_id: currentUser.role !== 'patron' ? currentUser.id : null,
        employe_nom: currentUser.nom,
        employe_role: currentUser.role,
        action: 'depense_creee',
        details: `Dépense ${newDepense.type} : ${newDepense.description || 'Sans détail'}`,
        montant,
      });

      speakFrench(`Dépense de ${formatMontantExactFr(montant)} francs enregistrée pour ${typeDepense}.`);
      setFeedback('Dépense enregistrée !');

      setTypeDepense('');
      setMontantDepense('');
      setDescriptionDepense('');
      setDepenseError(null);
      monArgentRemoteCache.delete(currentBtqId);
      await fetchRemoteData();
      onDataRefresh();
    } catch (err) {
      console.error('Erreur dépense:', err);
      setDepenseError("Erreur lors de l'enregistrement.");
    } finally {
      depenseLockRef.current = false;
      setIsAddingDepense(false);
    }
  };

  // Achat de Marchandise (Patron, Gérant, Caissier — écrit UNIQUEMENT dans depenses avec type='achat_marchandise', ne touche ni transactions ni stock)
  const handleAddAchatMarchandise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (achatLockRef.current || isAddingAchatMarchandise) return;
    const cleanNom = achatMarchandiseNom.trim();
    const cleanNote = achatMarchandiseNote.trim();
    const montant = round2(parseDecimalInput(achatMarchandiseMontant));

    if (!cleanNom) {
      setAchatMarchandiseError('Indique la marchandise achetée.');
      return;
    }
    if (isNaN(montant) || montant <= 0) {
      setAchatMarchandiseError('Indique un prix / montant valide supérieur à 0.');
      return;
    }

    achatLockRef.current = true;
    setIsAddingAchatMarchandise(true);
    setAchatMarchandiseError(null);
    setFeedback(null);
    setDepenseError(null);

    const achatId = generatePrefixedId('dep');
    const currentBtqId = getActiveBoutiqueId(patron);
    const resolvedMainId = (await resolveMainPatronId(patron)) || mainStoreId;
    const nowIso = new Date().toISOString();
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;

    try {
      // 1. Vérifier d'abord le solde réel actuel de LA boutique concernée AVANT tout enregistrement
      let availableSolde = Math.max(0, round2(soldeCaisse));
      if (isOnline) {
        try {
          const { data: btqData } = await supabase
            .from('boutiques')
            .select('solde')
            .eq('id', currentBtqId)
            .maybeSingle();
          if (btqData && btqData.solde !== null && btqData.solde !== undefined && !isNaN(Number(btqData.solde))) {
            availableSolde = Math.max(0, round2(Number(btqData.solde)));
          } else {
            const { data: pData } = await supabase
              .from('patrons')
              .select('solde')
              .eq('id', currentBtqId)
              .maybeSingle();
            if (pData && pData.solde !== null && pData.solde !== undefined && !isNaN(Number(pData.solde))) {
              availableSolde = Math.max(0, round2(Number(pData.solde)));
            }
          }
        } catch (readErr) {
          console.warn('[MonArgent] Lecture solde avant achat marchandise:', readErr);
        }
      }

      const caisseCheck = checkCaissePourDepense(availableSolde, montant);
      if (!caisseCheck.allowed) {
        setAchatMarchandiseError(caisseCheck.message || 'Caisse insuffisante.');
        speakFrench(
          `Caisse insuffisante. Solde actuel ${formatMontantExactFr(caisseCheck.soldeActuel)} francs. Il manque ${formatMontantExactFr(caisseCheck.manque)} francs.`
        );
        setIsAddingAchatMarchandise(false);
        return;
      }

      const descriptionText = cleanNote ? `${cleanNom} — ${cleanNote}` : cleanNom;
      const newAchat: Depense = {
        id: achatId,
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        type: 'achat_marchandise',
        montant,
        description: descriptionText,
        cree_par: currentUser.nom,
        date: nowIso,
        synced: isOnline,
      };

      const depRecord = buildDepenseSupabasePayload({
        id: achatId,
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        type: 'achat_marchandise',
        montant: newAchat.montant,
        description: descriptionText,
        cree_par: newAchat.cree_par,
        date: nowIso,
      });

      const updatedSolde = caisseCheck.nouveauSolde;
      let depOnlineSaved = false;

      if (isOnline) {
        try {
          await ensurePatronExistsInSupabase(resolvedMainId, patron);

          // Écriture UNIQUEMENT dans la table depenses (jamais dans transactions, jamais de modif stock)
          const resDep: any = await supabase.from('depenses').upsert(depRecord, { onConflict: 'id' });
          if (!resDep?.error || resDep?.status === 409 || resDep?.error?.code === '23505') {
            depOnlineSaved = true;
          } else {
            console.warn('[MonArgent] Erreur upsert achat_marchandise:', resDep?.error);
          }

          await supabase.from('boutiques').update({ solde: updatedSolde }).eq('id', currentBtqId);
          await supabase.from('patrons').update({ solde: updatedSolde }).eq('id', currentBtqId);
          setRemoteSolde(updatedSolde);
          patron.solde = updatedSolde;
          try {
            await db.patrons.update(currentBtqId, { solde: updatedSolde });
            if (patron.id !== currentBtqId) {
              await db.patrons.update(patron.id, { solde: updatedSolde });
            }
          } catch {}
        } catch (e) {
          console.error('[MonArgent] Erreur Supabase achat_marchandise:', e);
        }
      } else {
        setRemoteSolde(updatedSolde);
        patron.solde = updatedSolde;
        try {
          await db.patrons.update(currentBtqId, { solde: updatedSolde });
          if (patron.id !== currentBtqId) {
            await db.patrons.update(patron.id, { solde: updatedSolde });
          }
        } catch {}
      }

      if (!depOnlineSaved) {
        newAchat.synced = false;
        await queueSyncItem('depenses', 'insert', achatId, depRecord);
      } else {
        newAchat.synced = true;
      }

      await db.depenses.put(newAchat);

      await logAction({
        patron_id: resolvedMainId,
        user_id: currentUser.id,
        boutique_id: currentBtqId,
        qui: currentUser.nom,
        employe_id: currentUser.role !== 'patron' ? currentUser.id : null,
        employe_nom: currentUser.nom,
        action_type: 'achat_marchandise',
        description: `Achat de Marchandise : ${cleanNom} (${formatCaisseFcfa(montant)})${cleanNote ? ` — ${cleanNote}` : ''} par ${currentUser.nom}`,
        montant,
      });

      logAuditEvent({
        boutique_id: currentBtqId,
        patron_id: resolvedMainId,
        employe_id: currentUser.role !== 'patron' ? currentUser.id : null,
        employe_nom: currentUser.nom,
        employe_role: currentUser.role,
        action: 'achat_marchandise_cree',
        details: `Achat de Marchandise : ${cleanNom}${cleanNote ? ` — ${cleanNote}` : ''}`,
        montant,
      });

      speakFrench(`Achat de marchandise de ${formatMontantExactFr(montant)} francs enregistré.`);
      setFeedback(`Achat de Marchandise (${formatCaisseFcfa(montant)}) enregistré !`);

      setAchatMarchandiseNom('');
      setAchatMarchandiseMontant('');
      setAchatMarchandiseNote('');
      setAchatMarchandiseError(null);
      setShowAchatMarchandiseModal(false);
      monArgentRemoteCache.delete(currentBtqId);
      await fetchRemoteData();
      onDataRefresh();
    } catch (err) {
      console.error('Erreur achat marchandise:', err);
      setAchatMarchandiseError("Erreur lors de l'enregistrement.");
    } finally {
      achatLockRef.current = false;
      setIsAddingAchatMarchandise(false);
    }
  };

  // Apport Patron : ajouter de l'argent dans la caisse (Patron uniquement, enregistré comme entrée et PAS comme vente)
  const handleAddApportPatron = async (e: React.FormEvent) => {
    e.preventDefault();
    if (apportLockRef.current || isAddingApport) return;
    if (currentUser.role !== 'patron') {
      setApportError("Action réservée au Patron.");
      return;
    }

    const montant = round2(parseDecimalInput(apportMontant));
    if (isNaN(montant) || montant <= 0) {
      setApportError('Indique un montant valide supérieur à 0.');
      return;
    }

    apportLockRef.current = true;
    setIsAddingApport(true);
    setApportError(null);
    setFeedback(null);
    setDepenseError(null);

    const apportId = generatePrefixedId('app');
    const currentBtqId = getActiveBoutiqueId(patron);
    const resolvedMainId = (await resolveMainPatronId(patron)) || mainStoreId;
    const nowIso = new Date().toISOString();
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
    const cleanNote = apportNote.trim();

    const txApport = {
      id: apportId,
      ticket_id: apportId,
      patron_id: resolvedMainId,
      boutique_id: currentBtqId,
      produit_id: 'apport_patron',
      produit_nom: cleanNote ? `Apport Patron : ${cleanNote}` : 'Apport Patron',
      qte: 1,
      quantite: 1,
      montant,
      montant_total: montant,
      type: 'apport_patron',
      status: 'active',
      is_deleted: false,
      vendu_par_id: currentUser.id,
      vendu_par_nom: currentUser.nom,
      vendu_par_genre: currentUser.genre,
      date: nowIso,
    };

    try {
      let currentSolde = Math.max(0, round2(soldeCaisse));
      let txOnlineSaved = false;

      if (isOnline) {
        try {
          await ensurePatronExistsInSupabase(resolvedMainId, patron);

          const { data: btqData } = await supabase
            .from('boutiques')
            .select('solde')
            .eq('id', currentBtqId)
            .maybeSingle();
          if (btqData && btqData.solde !== null && btqData.solde !== undefined && !isNaN(Number(btqData.solde))) {
            currentSolde = Math.max(0, round2(Number(btqData.solde)));
          } else {
            const { data: pData } = await supabase
              .from('patrons')
              .select('solde')
              .eq('id', currentBtqId)
              .maybeSingle();
            if (pData && pData.solde !== null && pData.solde !== undefined && !isNaN(Number(pData.solde))) {
              currentSolde = Math.max(0, round2(Number(pData.solde)));
            }
          }

          const resTx: any = await supabase.from('transactions').upsert(txApport, { onConflict: 'id' });
          if (!resTx?.error || resTx?.status === 409 || resTx?.error?.code === '23505') {
            txOnlineSaved = true;
          } else {
            console.warn('[MonArgent] Erreur upsert apport_patron:', resTx?.error);
          }

          const updatedSolde = round2(currentSolde + montant);
          await supabase.from('boutiques').update({ solde: updatedSolde }).eq('id', currentBtqId);
          await supabase.from('patrons').update({ solde: updatedSolde }).eq('id', currentBtqId);
          setRemoteSolde(updatedSolde);
          patron.solde = updatedSolde;
          try {
            await db.patrons.update(currentBtqId, { solde: updatedSolde });
            if (patron.id !== currentBtqId) {
              await db.patrons.update(patron.id, { solde: updatedSolde });
            }
          } catch {}
        } catch (err) {
          console.error('[MonArgent] Erreur Supabase apport_patron:', err);
        }
      } else {
        const updatedSolde = round2(currentSolde + montant);
        setRemoteSolde(updatedSolde);
        patron.solde = updatedSolde;
        try {
          await db.patrons.update(currentBtqId, { solde: updatedSolde });
          if (patron.id !== currentBtqId) {
            await db.patrons.update(patron.id, { solde: updatedSolde });
          }
        } catch {}
      }

      if (!txOnlineSaved) {
        await queueSyncItem('transactions', 'insert', apportId, txApport);
      }

      const localApportRecord: Vente = {
        id: apportId,
        ticket_id: apportId,
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        produit_id: 'apport_patron',
        produit_nom: txApport.produit_nom,
        qte: 1,
        montant_total: montant,
        est_credit: false,
        reste_a_payer: 0,
        vendu_par_id: currentUser.id,
        vendu_par_nom: currentUser.nom,
        vendu_par_genre: currentUser.genre,
        date: nowIso,
        status: 'active',
        is_deleted: false,
        type: 'apport_patron',
        synced: txOnlineSaved,
      };
      setLocalAddedApports((prev) => [localApportRecord, ...prev]);

      await logAction({
        patron_id: resolvedMainId,
        user_id: currentUser.id,
        boutique_id: currentBtqId,
        qui: currentUser.nom,
        employe_id: null,
        employe_nom: currentUser.nom,
        action_type: 'apport_patron',
        description: `Apport Patron +${formatCaisseFcfa(montant)}${cleanNote ? ` (${cleanNote})` : ''}`,
        montant,
      });

      logAuditEvent({
        boutique_id: currentBtqId,
        patron_id: resolvedMainId,
        employe_id: null,
        employe_nom: currentUser.nom,
        employe_role: currentUser.role,
        action: 'apport_patron_cree',
        details: `Apport Patron +${formatCaisseFcfa(montant)}${cleanNote ? ` (${cleanNote})` : ''}`,
        montant,
      });

      speakFrench(`Apport Patron de ${formatMontantExactFr(montant)} francs ajouté à la caisse.`);
      setFeedback(`Apport Patron +${formatCaisseFcfa(montant)} ajouté à la caisse !`);
      setApportMontant('');
      setApportNote('');
      setShowApportModal(false);
      monArgentRemoteCache.delete(currentBtqId);
      await fetchRemoteData();
      onDataRefresh();
    } catch (err) {
      console.error('Erreur apport patron:', err);
      setApportError("Erreur lors de l'ajout à la caisse.");
    } finally {
      apportLockRef.current = false;
      setIsAddingApport(false);
    }
  };

  // Enregistrer le remboursement d'un crédit client
  const handleRembourserCredit = async () => {
    if (!selectedCredit || rembLockRef.current || isRemboursing) return;
    const montantPaye = round2(parseDecimalInput(remboursementMontant));
    if (isNaN(montantPaye) || montantPaye <= 0) return;

    rembLockRef.current = true;
    setIsRemboursing(true);
    const currentBtqId = getActiveBoutiqueId(patron);
    const resolvedMainId = (await resolveMainPatronId(patron)) || mainStoreId;

    const existingTotal = Number(
      selectedCredit.montant_total ?? selectedCredit.montant_initial ?? selectedCredit.reste_a_payer
    ) || 0;
    const prevPaye = Number(
      selectedCredit.montant_paye ?? Math.max(0, existingTotal - selectedCredit.reste_a_payer)
    ) || 0;
    const nouveauReste = Math.max(0, selectedCredit.reste_a_payer - montantPaye);
    const nouveauPaye = Math.min(existingTotal, prevPaye + montantPaye);
    const isPaid = nouveauReste === 0;
    const nowIso = new Date().toISOString();
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;

    const supabaseCreditPayload = buildCreditSupabasePayload({
      id: selectedCredit.id,
      patron_id: resolvedMainId,
      boutique_id: currentBtqId,
      client_nom: selectedCredit.client_nom,
      montant_total: existingTotal,
      montant_paye: nouveauPaye,
      reste_a_payer: nouveauReste,
      dernier_paiement: nowIso,
    });

    const updatedCredit: Credit = {
      ...selectedCredit,
      patron_id: resolvedMainId,
      boutique_id: currentBtqId,
      montant_initial: existingTotal,
      montant_total: existingTotal,
      montant_paye: nouveauPaye,
      reste_a_payer: nouveauReste,
      status: isPaid ? 'payé' : 'en_cours',
      statut: isPaid ? 'payé' : 'en_cours',
      dernier_paiement: nowIso,
      synced: isOnline,
    };

    // RÈGLE : ID unique neuf avec crypto.randomUUID()
    const txRembId = generatePrefixedId('remb');
    const rowTxRemb = {
      id: txRembId,
      ticket_id: selectedCredit.sale_id || ('credit-' + selectedCredit.id),
      patron_id: resolvedMainId,
      boutique_id: currentBtqId,
      produit_id: 'remboursement_credit',
      produit_nom: `Remboursement crédit (${selectedCredit.client_nom})`,
      qte: 1,
      quantite: 1,
      montant: montantPaye,
      montant_total: montantPaye,
      client_nom: selectedCredit.client_nom,
      est_credit: false,
      type: 'remboursement_credit',
      status: 'active',
      is_deleted: false,
      vendu_par_nom: currentUser.nom,
      date: nowIso,
    };

    try {
      let creditOnlineSaved = false;
      let txOnlineSaved = false;

      if (isOnline) {
        try {
          // RÈGLE 2 : Vérifier / upsert patron principal dans `patrons`
          await ensurePatronExistsInSupabase(resolvedMainId, patron);

          // RÈGLE 4 & 5 : .upsert() sur credits avec colonnes exactes (montant_total, montant_paye, reste_a_payer, dernier_paiement)
          const resCred: any = await supabase
            .from('credits')
            .upsert(supabaseCreditPayload, { onConflict: 'id' });
          if (!resCred?.error || resCred?.status === 409 || resCred?.error?.code === '23505') {
            creditOnlineSaved = true;
            if (resCred?.status === 409 || resCred?.error?.code === '23505') {
              console.log('[Sync 409 Déjà présent]', 'credits', selectedCredit.id);
            }
          } else {
            console.warn('[MonArgent] Erreur upsert remboursement credits:', resCred?.error);
          }

          // UPSERT direct dans table transactions (onConflict: 'id')
          try {
            const resTx: any = await supabase.from('transactions').upsert(rowTxRemb, { onConflict: 'id' });
            if (!resTx?.error || resTx?.status === 409 || resTx?.error?.code === '23505') {
              txOnlineSaved = true;
              if (resTx?.status === 409 || resTx?.error?.code === '23505') {
                console.log('[Sync 409 Déjà présent]', 'transactions', txRembId);
              }
            }
          } catch {}

          // CAISSE INDÉPENDANTE : Remboursement crédit = argent qui entre uniquement dans la caisse de currentBtqId
          const { data: btqData } = await supabase
            .from('boutiques')
            .select('solde')
            .eq('id', currentBtqId)
            .maybeSingle();
          let currentSolde = btqData?.solde !== null && btqData?.solde !== undefined && !isNaN(Number(btqData.solde))
            ? Number(btqData.solde)
            : NaN;
          if (isNaN(currentSolde)) {
            const { data: pData } = await supabase
              .from('patrons')
              .select('solde')
              .eq('id', currentBtqId)
              .maybeSingle();
            currentSolde = pData?.solde !== null && pData?.solde !== undefined && !isNaN(Number(pData.solde))
              ? Number(pData.solde)
              : 0;
          }
          const updatedSolde = currentSolde + montantPaye;
          await supabase.from('boutiques').update({ solde: updatedSolde }).eq('id', currentBtqId);
          await supabase.from('patrons').update({ solde: updatedSolde }).eq('id', currentBtqId);
          setRemoteSolde(updatedSolde);
          patron.solde = updatedSolde;
          try {
            await db.patrons.update(currentBtqId, { solde: updatedSolde });
            if (patron.id !== currentBtqId) {
              await db.patrons.update(patron.id, { solde: updatedSolde });
            }
          } catch {}
        } catch (cErr) {
          console.error('[MonArgent] Erreur remboursement credit Supabase:', cErr);
        }
      }

      if (!creditOnlineSaved) {
        updatedCredit.synced = false;
        await queueSyncItem('credits', 'update', selectedCredit.id, supabaseCreditPayload);
      } else {
        updatedCredit.synced = true;
      }
      if (!txOnlineSaved) {
        await queueSyncItem('transactions', 'insert', txRembId, rowTxRemb);
      }

      await db.credits.put(updatedCredit);

      // Log historique action remboursement dette
      await logAction({
        patron_id: resolvedMainId,
        user_id: currentUser.id,
        boutique_id: currentBtqId,
        qui: currentUser.nom,
        employe_id: currentUser.role !== 'patron' ? currentUser.id : null,
        employe_nom: currentUser.nom,
        action_type: 'credit',
        description: `Remboursement crédit: ${selectedCredit.client_nom} a versé ${montantPaye.toLocaleString('fr-FR')}F (Reste: ${nouveauReste.toLocaleString('fr-FR')}F)`,
        montant: montantPaye,
      });

      speakFrench(
        `Remboursement de ${montantPaye.toLocaleString('fr-FR')} francs de ${selectedCredit.client_nom} enregistré.`
      );
      setSelectedCredit(null);
      setRemboursementMontant('');
      monArgentRemoteCache.delete(currentBtqId);
      await fetchRemoteData();
      onDataRefresh();
    } catch (err) {
      console.error('Erreur remboursement:', err);
    } finally {
      rembLockRef.current = false;
      setIsRemboursing(false);
    }
  };

  // CORRECTION 11 : SUPPRESSION D'UNE VENTE AVEC REMISE EN STOCK (100% SUPABASE)
  const handleConfirmDeleteVente = async () => {
    if (!selectedVenteToDelete || currentUser.role !== 'patron') return;
    setIsDeleting(true);

    const vente = selectedVenteToDelete;
    const nowIso = new Date().toISOString();
    const currentBtqId = getActiveBoutiqueId(patron);
    const resolvedMainId = (await resolveMainPatronId(patron)) || mainStoreId;

    try {
      // 1. UPDATE de la vente et suppression dans la table transactions (scopés strictement à boutique_id)
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          await supabase
            .from('transactions')
            .delete()
            .eq('id', vente.id)
            .eq('boutique_id', currentBtqId);

          try {
            await supabase
              .from('ventes')
              .update({ status: 'supprimée', is_deleted: true })
              .eq('id', vente.id)
              .eq('boutique_id', currentBtqId);
          } catch {}
        } catch (delErr) {
          console.error('[MonArgent] Erreur Supabase suppression transaction vente:', delErr);
        }
      }

      // 2. RESTOCKER automatiquement le produit dans Supabase (table produits) : stock = stock_actuel + qte_supprimee
      let currentStock = 0;
      const localProd = products.find((p) => p.id === vente.produit_id);
      if (localProd) currentStock = localProd.stock_qte;

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const { data: remoteProd } = await supabase
            .from('produits')
            .select('stock_qte, boutique_id')
            .eq('id', vente.produit_id)
            .maybeSingle();

          if (remoteProd && remoteProd.stock_qte !== null && remoteProd.stock_qte !== undefined && !isNaN(Number(remoteProd.stock_qte))) {
            currentStock = round2(Number(remoteProd.stock_qte));
          }
          const restoredStock = round2(currentStock + (Number(vente.qte) || 0));
          let updProd = supabase
            .from('produits')
            .update({ stock_qte: restoredStock })
            .eq('id', vente.produit_id);
          if (remoteProd?.boutique_id) {
            updProd = updProd.eq('boutique_id', currentBtqId);
          }
          await updProd;

          await db.produits.update(vente.produit_id, { stock_qte: restoredStock });
        } catch (stkErr) {
          console.error('[MonArgent] Erreur remise en stock Supabase:', stkErr);
        }
      } else if (localProd) {
        const restoredStock = round2(currentStock + (Number(vente.qte) || 0));
        await db.produits.update(localProd.id, { stock_qte: restoredStock });
      }

      // 3. Mettre à jour dans la table locale Dexie
      try {
        await db.ventes.update(vente.id, { status: 'supprimée', is_deleted: true });
      } catch {
        await db.ventes.delete(vente.id);
      }

      // 4. Si crédit associé, supprimer SEULEMENT cette ligne-là (id + boutique_id), JAMAIS par patron_id ou client_nom seul

      let matchedCredit: any = null;
      if (vente.est_credit) {
        const activeCreditsPool = [
          ...(remoteCredits || []),
          ...credits,
        ].filter((c) => (c.boutique_id ? c.boutique_id === currentBtqId : c.patron_id === currentBtqId));

        matchedCredit =
          activeCreditsPool.find((c) => c.id === vente.id) ||
          (vente.ticket_id ? activeCreditsPool.find((c) => c.id === vente.ticket_id) : undefined) ||
          activeCreditsPool.find(
            (c) => c.sale_id && (c.sale_id === vente.id || (vente.ticket_id && c.sale_id === vente.ticket_id))
          ) ||
          null;

        if (!matchedCredit && typeof navigator !== 'undefined' && navigator.onLine) {
          try {
            const { data: byVenteId } = await supabase
              .from('credits')
              .select('id, boutique_id, patron_id, client_nom, montant_total, montant_paye, reste_a_payer')
              .eq('id', vente.id)
              .eq('boutique_id', currentBtqId)
              .maybeSingle();

            if (byVenteId) {
              matchedCredit = byVenteId;
            } else if (vente.ticket_id && vente.ticket_id !== vente.id) {
              const { data: byTicketId } = await supabase
                .from('credits')
                .select('id, boutique_id, patron_id, client_nom, montant_total, montant_paye, reste_a_payer')
                .eq('id', vente.ticket_id)
                .eq('boutique_id', currentBtqId)
                .maybeSingle();
              if (byTicketId) matchedCredit = byTicketId;
            }

            if (!matchedCredit && vente.client_nom) {
              const { data: legacyCandidate } = await supabase
                .from('credits')
                .select('id, boutique_id, patron_id, client_nom, montant_total, montant_paye, reste_a_payer')
                .eq('boutique_id', currentBtqId)
                .eq('client_nom', vente.client_nom)
                .eq('montant_total', vente.montant_total || 0)
                .limit(1)
                .maybeSingle();
              if (legacyCandidate) matchedCredit = legacyCandidate;
            }
          } catch (credLookupErr) {
            console.warn('[MonArgent] Note recherche crédit de la vente:', credLookupErr);
          }
        }

        const targetCreditId = matchedCredit?.id || vente.id;

        if (typeof navigator !== 'undefined' && navigator.onLine) {
          try {
            await supabase
              .from('credits')
              .delete()
              .eq('id', targetCreditId)
              .eq('boutique_id', currentBtqId);
          } catch (delCredErr) {
            console.warn('[MonArgent] Erreur DELETE credit ciblé:', delCredErr);
            await queueSyncItem('credits', 'delete', targetCreditId, { boutique_id: currentBtqId });
          }
        } else {
          await queueSyncItem('credits', 'delete', targetCreditId, { boutique_id: currentBtqId });
        }

        await db.credits.delete(targetCreditId).catch(() => {});
        if (remoteCredits) {
          setRemoteCredits((prev) => (prev ? prev.filter((c) => c.id !== targetCreditId) : prev));
        }
      }

      // 5. Décrémentation DIRECTE du solde caisse dans Supabase (SEULEMENT montant_paye de cette vente pour un crédit)
      const montantRembourse = vente.est_credit
        ? computeCreditSalePaidAmount(vente, matchedCredit)
        : (vente.montant_total || 0);

      if (montantRembourse > 0) {
        let newCalculatedSolde = Math.max(0, (soldeCaisse || 0) - montantRembourse);
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          try {
            const { data: btqData } = await supabase
              .from('boutiques')
              .select('solde')
              .eq('id', currentBtqId)
              .maybeSingle();
            let currentRemoteSolde = Number(btqData?.solde);
            if (isNaN(currentRemoteSolde)) {
              const { data: pData } = await supabase
                .from('patrons')
                .select('solde')
                .eq('id', currentBtqId)
                .maybeSingle();
              currentRemoteSolde = Number(pData?.solde) || 0;
            }
            newCalculatedSolde = Math.max(0, currentRemoteSolde - montantRembourse);
            await supabase.from('boutiques').update({ solde: newCalculatedSolde }).eq('id', currentBtqId);
            await supabase.from('patrons').update({ solde: newCalculatedSolde }).eq('id', currentBtqId);
          } catch (sErr) {
            console.warn('[MonArgent] Note mise à jour solde caisse Supabase:', sErr);
          }
        }
        setRemoteSolde(newCalculatedSolde);
        patron.solde = newCalculatedSolde;
        try {
          await db.patrons.update(patron.id, { solde: newCalculatedSolde });
        } catch {}
      }

      // 6. Logger dans logs_suppression (avec client_nom) et historique_actions
      const resolvedClientNom =
        vente.client_nom ||
        matchedCredit?.client_nom ||
        (vente.est_credit ? 'Sans nom' : 'Client comptant');

      const logEntry: LogSuppression = {
        id: generatePrefixedId('log'),
        patron_id: resolvedMainId,
        boutique_id: currentBtqId,
        vente_id: vente.id,
        ticket_id: vente.ticket_id,
        produit_nom: vente.produit_nom,
        qte: vente.qte,
        montant: vente.montant_total,
        client_nom: resolvedClientNom,
        raison: 'Annulation erreur de saisie',
        supprime_par: currentUser.nom,
        date: nowIso,
      };

      await db.logsSuppression.put(logEntry);
      const logSupabasePayload = {
        ...logEntry,
        boutique_id: currentBtqId,
      };
      let logOnlineSaved = false;
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const { error: logErr } = await safeSupabaseWrite('logs_suppression', 'upsert', logSupabasePayload);
          if (!logErr) logOnlineSaved = true;
        } catch {}
      }
      if (!logOnlineSaved) {
        await queueSyncItem('logs_suppression', 'insert', logEntry.id, logSupabasePayload);
      }

      await logAction({
        patron_id: resolvedMainId,
        user_id: currentUser.id,
        boutique_id: currentBtqId,
        qui: currentUser.nom,
        action_type: 'suppression',
        description: `Annulation vente ${formatQtyFr(vente.qte)}x ${vente.produit_nom} (${formatMontantExactFr(vente.montant_total)}F). Motif: Annulation erreur de saisie`,
        montant: vente.montant_total,
      });

      logAuditEvent({
        boutique_id: currentBtqId,
        patron_id: resolvedMainId,
        employe_id: currentUser.role !== 'patron' ? currentUser.id : null,
        employe_nom: currentUser.nom,
        employe_role: currentUser.role,
        action: 'vente_supprimee',
        details: `Vente annulée : ${formatQtyFr(vente.qte)}x ${vente.produit_nom} (${formatMontantExactFr(vente.montant_total)}F)`,
        montant: vente.montant_total,
      });

      speakFrench(
        `Vente de ${formatMontantExactFr(vente.montant_total)} francs supprimée. Les ${formatQtyFr(vente.qte)} articles ont été remis en stock.`
      );
      setFeedback('Vente annulée avec succès et stock réintégré !');

      setSelectedVenteToDelete(null);
      monArgentRemoteCache.delete(currentBtqId);
      setRemoteVentes((prev) =>
        prev ? prev.map((v) => (v.id === vente.id ? { ...v, status: 'supprimée', is_deleted: true } : v)) : prev
      );
      await Promise.all([loadLogs(), fetchRemoteData()]);
      onDataRefresh();
    } catch (err) {
      console.error('Erreur suppression vente:', err);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6 pb-28 select-none relative pt-2">
      {/* CORRECTION 3: Bouton Retour tactile mobile responsive */}
      <BoutonRetour onBack={onBack} />

      {/* Header avec retour */}
      <div className="flex items-center justify-between pl-14 sm:pl-0">
        <button
          type="button"
          onClick={onBack}
          className="hidden sm:inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Retour</span>
        </button>

        <h2 className="text-2xl font-black text-gray-900">
          MON ARGENT & CAISSE
        </h2>
      </div>

      {feedback && (
        <div className="p-4 rounded-2xl bg-emerald-100 border-2 border-emerald-400 text-emerald-800 font-black text-center text-lg flex items-center justify-center gap-2">
          <CheckCircle2 className="w-6 h-6 stroke-[3]" />
          <span>{feedback}</span>
        </div>
      )}

      {/* RÈGLE #6 : 4 CARTES GÉANTES */}

      {/* CARTE A : SOLDE VERT */}
      <div className="bg-[#00B894] rounded-3xl p-6 text-white shadow-xl border-2 border-emerald-400">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center">
              <Wallet className="w-7 h-7" />
            </div>
            <div>
              <span className="text-xs uppercase font-extrabold tracking-wider text-emerald-100">
                Solde Net Disponible
              </span>
              <h3 className="text-3xl sm:text-4xl font-black">
                {formatMontantExactFr(soldeCaisse)} F CFA
              </h3>
            </div>
          </div>

          {/* Bouton pour qu'EFA lise le rapport à voix haute */}
          <button
            type="button"
            onClick={handleListenReport}
            className="p-3.5 rounded-2xl bg-white text-emerald-800 font-black flex items-center gap-2 shadow-lg hover:bg-emerald-50 active:scale-95 transition"
            title="Écouter le bilan vocal par EFA"
          >
            <Volume2 className="w-6 h-6 text-[#00B894]" />
            <span className="text-sm font-extrabold hidden sm:inline">Écouter EFA</span>
          </button>
        </div>

        <div className="mt-4 pt-4 border-t border-emerald-400/50 flex flex-wrap gap-4 text-sm font-bold text-emerald-100">
          <div>
            Total Ventes :{' '}
            <span className="text-white font-black">
              {formatMontantExactFr(totalVentes)} F
            </span>
          </div>
          {totalApportsPatron > 0 && (
            <>
              <div>•</div>
              <div>
                Apports Patron :{' '}
                <span className="text-emerald-100 font-black">
                  +{formatMontantExactFr(totalApportsPatron)} F
                </span>
              </div>
            </>
          )}
          {canViewBeneficesAndAmounts && (
            <>
              <div>•</div>
              <div>
                Bénéfice estimé :{' '}
                <span className="text-yellow-200 font-black">
                  +{formatMontantExactFr(totalBenefice)} F
                </span>
              </div>
            </>
          )}
        </div>
        {canViewBeneficesAndAmounts && (
          <div className="mt-4 pt-3 border-t border-white/20">
            <button
              type="button"
              onClick={() => setShowSanteFinanciere(true)}
              className="min-h-[42px] px-4 py-2 rounded-2xl bg-white/20 hover:bg-white/30 active:scale-[0.98] text-white font-black text-xs sm:text-sm inline-flex items-center gap-2 transition cursor-pointer"
            >
              <Activity className="w-4 h-4 shrink-0" />
              <span>Voir ma santé financière</span>
            </button>
          </div>
        )}
      </div>

      {/* CARTE B : TRANSACTIONS BLEU (AVEC FILTRE ET BOUTON SUPPRIMER CORRECTION 11) */}
      <div className="bg-white rounded-3xl p-6 border-2 border-[#0984E3] shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-blue-100 text-[#0984E3] flex items-center justify-center">
              <Receipt className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-xl font-black text-gray-900">
                TRANSACTIONS
              </h3>
              <p className="text-xs font-bold text-gray-500">
                {activeVentesToday.length} vente(s) active(s) aujourd'hui
              </p>
            </div>
          </div>

          {/* Filtre onglets Ventes du jour / Ventes supprimées */}
          <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-2xl border border-gray-200">
            <button
              type="button"
              onClick={() => setActiveTransactionsTab('actives')}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition ${
                activeTransactionsTab === 'actives'
                  ? 'bg-white text-blue-900 shadow-sm'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              Ventes actives ({activeVentesToday.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTransactionsTab('supprimees')}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition ${
                activeTransactionsTab === 'supprimees'
                  ? 'bg-red-500 text-white shadow-sm'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              Ventes supprimées ({deletedVentes.length > 0 ? deletedVentes.length : logsList.length})
            </button>
          </div>
        </div>

        {/* CONTENU ONGLETS TRANSACTIONS */}
        {activeTransactionsTab === 'actives' ? (
          activeVentesToday.length === 0 ? (
            <p className="text-center py-6 font-bold text-gray-400 italic">
              Aucune vente active aujourd'hui.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {activeVentesToday.map((v) => (
                <div
                  key={v.id}
                  className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200 flex items-center justify-between gap-2"
                >
                  <div className="flex-1">
                    <h5 className="font-black text-base text-gray-900">
                      {formatQtyFr(v.qte)}x {v.produit_nom}
                    </h5>
                    <p className="text-xs font-bold text-gray-500">
                      Vendu par : <span className="text-[#6C5CE7]">{v.vendu_par_nom}</span>{' '}
                      {v.client_nom && `• Client : ${v.client_nom}`} •{' '}
                      {new Date(v.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                    <div className="text-right">
                      <span className="block font-black text-lg text-gray-900">
                        {formatMontantExactFr(v.montant_total)} F
                      </span>
                      <span
                        className={`inline-block text-[11px] font-black px-2 py-0.5 rounded-full ${
                          v.est_credit ? 'bg-orange-100 text-orange-700' : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {v.est_credit ? 'CRÉDIT' : 'COMPTANT'}
                      </span>
                    </div>

                    {/* MODIFICATION 12 : BOUTON TÉLÉCHARGER REÇU (Patron, Gérant, Caissier) bien séparé de Supprimer */}
                    <div className="flex items-center gap-4 pl-1">
                      {canDownloadSaleReceipt(currentUser, v, activeBoutiqueId) && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!canDownloadSaleReceipt(currentUser, v, activeBoutiqueId)) return;
                            try {
                              const localFallbackSale = (await db.ventes.get(v.id)) || null;
                              const sellerRoleLabel =
                                v.vendu_par_id === patron.id
                                  ? getAccord(v.vendu_par_genre).titrePatron
                                  : 'Vendeur';
                              const receipt = buildSaleReceiptData(v, {
                                nomBoutique: patron.nom_boutique || 'MA BOUTIQUE',
                                boutiqueAdresse: patron.adresse,
                                boutiqueTelephone: patron.telephone,
                                allSales: activeVentes,
                                localFallbackSale,
                                sellerRoleLabel,
                                credits: effectiveCredits,
                              });
                              setReceiptModalData(receipt);
                            } catch (err) {
                              console.error('[MonArgent] Erreur préparation reçu:', err);
                            }
                          }}
                          className="p-2.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#0984E3] border border-blue-200 active:scale-95 transition cursor-pointer"
                          title="Ticket / Facture / Imprimer"
                          aria-label="Ticket / Facture / Imprimer"
                        >
                          <Download className="w-5 h-5" />
                        </button>
                      )}

                      {/* CORRECTION 11 : BOUTON SUPPRIMER (RÉSERVÉ AU PATRON SEULEMENT) */}
                      {currentUser.role === 'patron' && (
                        <button
                          type="button"
                          onClick={() => setSelectedVenteToDelete(v)}
                          className="p-2.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 active:scale-95 transition cursor-pointer ml-1"
                          title="Annuler/Supprimer cette vente et remettre le stock"
                          aria-label="Annuler/Supprimer cette vente"
                        >
                          <Trash2 className="w-5 h-5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : (
          /* Liste des ventes supprimées (LOGS + VENTES STATUT SUPPRIMÉE) */
          (deletedVentes.length === 0 && logsList.length === 0) ? (
            <p className="text-center py-6 font-bold text-gray-400 italic">
              Aucune vente supprimée dans les journaux.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {deletedVentes.length > 0 ? (
                deletedVentes.map((dv) => (
                  <div
                    key={dv.id}
                    className="p-3.5 rounded-2xl bg-red-50/60 border border-red-200 flex items-center justify-between"
                  >
                    <div>
                      <h5 className="font-black text-sm text-red-950">
                        Annulé : {formatQtyFr(dv.qte)}x {dv.produit_nom} ({formatMontantExactFr(dv.montant_total)} F)
                      </h5>
                      <p className="text-xs font-bold text-red-700 mt-0.5">
                        Client : {dv.client_nom || 'Comptant'} • Par : {dv.vendu_par_nom || 'Patron'} •{' '}
                        {new Date(dv.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <span className="text-xs font-black px-2 py-1 bg-red-200 text-red-800 rounded-lg">
                      Stock remis
                    </span>
                  </div>
                ))
              ) : (
                logsList.map((log) => (
                  <div
                    key={log.id}
                    className="p-3.5 rounded-2xl bg-red-50/60 border border-red-200 flex items-center justify-between"
                  >
                    <div>
                      <h5 className="font-black text-sm text-red-950">
                        Annulé : {formatQtyFr(log.qte)}x {log.produit_nom} ({formatMontantExactFr(log.montant)} F)
                      </h5>
                      <p className="text-xs font-bold text-red-700 mt-0.5">
                        Client : {log.client_nom} • Par : {log.supprime_par} •{' '}
                        {new Date(log.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <span className="text-xs font-black px-2 py-1 bg-red-200 text-red-800 rounded-lg">
                      Stock remis
                    </span>
                  </div>
                ))
              )}
            </div>
          )
        )}
      </div>

      {/* CARTE C : CE QU'ON TE DOIT ORANGE (Crédits clients) */}
      <div className="bg-white rounded-3xl p-6 border-2 border-[#E17055] shadow-lg">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-orange-100 text-[#E17055] flex items-center justify-center">
              <Users className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-xl font-black text-gray-900">
                CE QU'ON TE DOIT (CRÉDITS)
              </h3>
              <p className="text-xs font-bold text-gray-500">
                Clients avec reste à payer
              </p>
            </div>
          </div>
          <span className="text-xl font-black text-[#E17055]">
            {totalCreditsDus.toLocaleString('fr-FR')} F
          </span>
        </div>

        {creditsParClient.length === 0 ? (
          <p className="text-center py-6 font-bold text-gray-400 italic">
            Tous les clients sont à jour ! Aucun crédit en cours.
          </p>
        ) : (
          <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
            {creditsParClient.map((c) => (
              <div
                key={c.id}
                className="p-4 rounded-2xl bg-orange-50/60 border border-orange-200 flex items-center justify-between gap-3"
              >
                <div>
                  <h5 className="font-black text-lg text-gray-900">{c.client_nom}</h5>
                  <p className="text-xs font-bold text-gray-500">
                    Initial : {c.montant_initial.toLocaleString('fr-FR')} F
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xl font-black text-[#E17055]">
                    {c.reste_a_payer.toLocaleString('fr-FR')} F
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCredit(c);
                      setRemboursementMontant(c.reste_a_payer.toString());
                    }}
                    className="px-3 py-2 rounded-xl bg-[#E17055] text-white text-xs font-black shadow hover:bg-orange-600 active:scale-95"
                  >
                    Régler
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* CARTE D : DÉPENSES ROUGE (COLONNE OUVERTE & FLEXIBLE) */}
      <div className="bg-white rounded-3xl p-6 border-2 border-[#D63031] shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-red-100 text-[#D63031] flex items-center justify-center shrink-0">
              <TrendingUp className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-xl font-black text-gray-900">
                DÉPENSES (COLONNE OUVERTE)
              </h3>
              <p className="text-xs font-bold text-gray-500">
                Tape librement : loyer, salaire, charbon, transport...
              </p>
            </div>
          </div>
          <div className="text-left sm:text-right">
            <span className="block text-base sm:text-lg font-black text-[#D63031]">
              Total Dépenses du mois : {formatMontantExactFr(totalDepensesMois)} F
            </span>
            {totalAchatsMarchandiseMois > 0 && (
              <span className="block text-xs font-black text-[#0984E3]">
                Achats marchandise (mois) : {formatMontantExactFr(totalAchatsMarchandiseMois)} F
              </span>
            )}
          </div>
        </div>

        {/* Formulaire ajout dépense */}
        <form onSubmit={handleAddDepense} className="space-y-3 mb-6 bg-red-50/40 p-4 rounded-2xl border border-red-200">
          <div>
            <label className="block text-xs font-black uppercase text-gray-600 mb-1">
              Type de dépense (texte libre)
            </label>
            <input
              type="text"
              required
              placeholder="Ex : Loyer, Salaire, Charbon, Taxi, Eau, Emballage..."
              value={typeDepense}
              onChange={(e) => setTypeDepense(e.target.value)}
              className="w-full text-base font-bold p-3 rounded-xl border border-gray-300 focus:border-[#D63031] focus:outline-none bg-white text-gray-900"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                Montant (F CFA)
              </label>
              <input
                type="number"
                required
                min={1}
                placeholder="Ex : 50000"
                value={montantDepense}
                onChange={(e) => setMontantDepense(e.target.value)}
                className="w-full text-lg font-black p-3 rounded-xl border border-gray-300 focus:border-[#D63031] focus:outline-none bg-white text-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                Détail / Description (optionnel)
              </label>
              <input
                type="text"
                placeholder="Ex : Reçu boutique N°42"
                value={descriptionDepense}
                onChange={(e) => setDescriptionDepense(e.target.value)}
                className="w-full text-base font-bold p-3 rounded-xl border border-gray-300 focus:border-[#D63031] focus:outline-none bg-white text-gray-900"
              />
            </div>
          </div>

          {depenseError && (
            <div className="p-4 rounded-2xl bg-red-100 border-2 border-red-400 text-red-900 font-black text-sm whitespace-pre-line flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <span>{depenseError}</span>
            </div>
          )}

          <div className={currentUser.role === 'patron' ? 'grid grid-cols-1 sm:grid-cols-3 gap-3' : 'grid grid-cols-1 sm:grid-cols-2 gap-3'}>
            <button
              type="submit"
              disabled={isAddingDepense}
              className="w-full min-h-[64px] rounded-2xl bg-[#D63031] hover:bg-red-700 text-white font-black text-base sm:text-lg flex items-center justify-center gap-2 shadow-md transition active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isAddingDepense ? (
                <Loader2 className="w-6 h-6 animate-spin shrink-0" />
              ) : (
                <Plus className="w-6 h-6 stroke-[3] shrink-0" />
              )}
              <span>{isAddingDepense ? 'Enregistrement...' : 'AJOUTER DÉPENSE'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAchatMarchandiseError(null);
                setShowAchatMarchandiseModal(true);
              }}
              className="w-full min-h-[64px] rounded-2xl bg-[#0984E3] hover:bg-[#0873c4] text-white font-black text-base sm:text-lg flex items-center justify-center gap-2 shadow-md transition active:scale-95"
            >
              <PackagePlus className="w-6 h-6 stroke-[2.5]" />
              <span>Achat de Marchandise</span>
            </button>

            {currentUser.role === 'patron' && (
              <button
                type="button"
                onClick={() => {
                  setApportError(null);
                  setShowApportModal(true);
                }}
                className="w-full min-h-[64px] rounded-2xl bg-[#00B894] hover:bg-emerald-600 text-white font-black text-base sm:text-lg flex items-center justify-center gap-2 shadow-md transition active:scale-95"
              >
                <Wallet className="w-6 h-6 stroke-[2.5]" />
                <span>Apport Patron</span>
              </button>
            )}
          </div>
        </form>

        {/* Entrées Apport Patron (hors ventes) */}
        {effectiveApports.length > 0 && (
          <div className="mb-4 space-y-2">
            <h4 className="text-xs font-black uppercase text-emerald-700">
              Apports Patron (entrées de caisse — hors ventes)
            </h4>
            <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
              {effectiveApports.map((a) => (
                <div
                  key={a.id}
                  className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between"
                >
                  <div>
                    <h5 className="font-black text-sm text-emerald-950">{a.produit_nom || 'Apport Patron'}</h5>
                    <p className="text-xs font-bold text-emerald-700">
                      Par {a.vendu_par_nom} • {new Date(a.date).toLocaleDateString('fr-FR')} {new Date(a.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                  <span className="text-base font-black text-[#00B894]">
                    +{formatMontantExactFr(a.montant_total)} F
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Liste des dépenses existantes (24 dernières heures par défaut) */}
        <div className="flex items-center justify-between gap-2 mb-3">
          <span className="text-xs font-black uppercase text-gray-500">
            {showAllDepenses
              ? `Toutes les dépenses & achats (${sortedDepenses.length})`
              : `24 dernières heures (${displayedDepenses.length})`}
          </span>
          {sortedDepenses.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAllDepenses((prev) => !prev)}
              className="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-black transition cursor-pointer"
            >
              {showAllDepenses
                ? 'Afficher 24h seulement'
                : `Voir dépenses d'hier / Voir tout (${sortedDepenses.length})`}
            </button>
          )}
        </div>

        {displayedDepenses.length === 0 ? (
          <p className="text-center py-4 font-bold text-gray-400 italic">
            {sortedDepenses.length === 0
              ? "Aucune dépense enregistrée pour l'instant."
              : 'Aucune dépense sur les dernières 24 heures.'}
          </p>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {displayedDepenses.map((d) => {
              const isAchat = isAchatMarchandiseRecord(d);
              return (
                <div
                  key={d.id}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                    isAchat
                      ? 'bg-blue-50 border-blue-200'
                      : 'bg-gray-50 border-gray-200'
                  }`}
                >
                  <div className="min-w-0">
                    <h5
                      className={`font-black text-base ${
                        isAchat ? 'text-[#0984E3]' : 'text-gray-900'
                      }`}
                    >
                      {isAchat ? 'Achat de Marchandise' : d.type}
                    </h5>
                    <p
                      className={`text-xs font-bold break-words ${
                        isAchat ? 'text-blue-700' : 'text-gray-400'
                      }`}
                    >
                      Par {d.cree_par}
                      {d.description ? ` • ${d.description}` : ''}
                      {d.date
                        ? ` • ${new Date(d.date).toLocaleDateString('fr-FR')} ${new Date(d.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                    </p>
                  </div>
                  <span
                    className={`text-lg font-black shrink-0 ${
                      isAchat ? 'text-[#0984E3]' : 'text-[#D63031]'
                    }`}
                  >
                    -{formatMontantExactFr(d.montant)} F
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SECTION E : ARTICLES LES PLUS VENDUS */}
      <div className="bg-white rounded-3xl p-6 border-2 border-[#6C5CE7] shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-purple-100 text-[#6C5CE7] flex items-center justify-center shrink-0">
              <Award className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-xl font-black text-gray-900">
                Articles les plus vendus
              </h3>
              <p className="text-xs font-bold text-gray-500">
                Top 5 des ventes actives sur la période
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-2xl border border-gray-200 self-start sm:self-auto">
            {(
              [
                { id: 'today', label: "Aujourd'hui" },
                { id: 'week', label: 'Cette semaine' },
                { id: 'month', label: 'Ce mois' },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setTopSellingPeriod(btn.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer ${
                  topSellingPeriod === btn.id
                    ? 'bg-white text-[#6C5CE7] shadow-sm'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {topSellingProducts.length === 0 ? (
          <p className="text-center py-6 font-bold text-gray-400 italic">
            Aucune vente pour le moment
          </p>
        ) : (
          <div className="space-y-2.5">
            {topSellingProducts.map((item, idx) => (
              <div
                key={item.key}
                className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span className="w-7 h-7 rounded-xl bg-purple-100 text-[#6C5CE7] font-black text-xs flex items-center justify-center shrink-0">
                    #{idx + 1}
                  </span>
                  <img
                    src={item.photo_url}
                    alt={item.produit_nom}
                    loading="lazy"
                    decoding="async"
                    className="w-12 h-12 rounded-xl object-cover border border-gray-200 bg-white shrink-0"
                  />
                  <div className="min-w-0">
                    <h5 className="font-black text-base text-gray-900 truncate">
                      {item.produit_nom}
                    </h5>
                    <p className="text-xs font-bold text-gray-500">
                      {formatQtyFr(item.totalQte)} vendu{item.totalQte > 1 ? 's' : ''}
                    </p>
                  </div>
                </div>

                {canViewBeneficesAndAmounts && (
                  <div className="text-right shrink-0">
                    <span className="block font-black text-lg text-[#00B894]">
                      {formatMontantExactFr(item.totalMontant)} F
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* CORRECTION 11 : MODALE DE CONFIRMATION OUI / NON GÉANTE POUR SUPPRIMER UNE VENTE */}
      {selectedVenteToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-lg bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-red-100 text-red-600 mx-auto flex items-center justify-center shadow">
              <AlertTriangle className="w-10 h-10 stroke-[2.5]" />
            </div>

            <h3 className="text-2xl font-black text-gray-900">
              SUPPRIMER CETTE VENTE ?
            </h3>

            <div className="p-4 rounded-2xl bg-red-50 border-2 border-red-200 text-left space-y-2">
              <p className="text-lg font-black text-gray-900">
                Article : {formatQtyFr(selectedVenteToDelete.qte)}x {selectedVenteToDelete.produit_nom}
              </p>
              <p className="text-base font-bold text-red-700">
                Montant : {formatMontantExactFr(selectedVenteToDelete.montant_total)} F CFA
              </p>
              <p className="text-sm font-semibold text-gray-600">
                Client : {selectedVenteToDelete.client_nom || 'Comptant'}
              </p>
              <div className="pt-2 border-t border-red-200 text-xs font-black text-emerald-700 flex items-center gap-1.5">
                <RotateCcw className="w-4 h-4" />
                <span>Le stock ({formatQtyFr(selectedVenteToDelete.qte)} pièce(s)) sera automatiquement réintégré en magasin.</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 pt-2">
              <button
                type="button"
                onClick={() => setSelectedVenteToDelete(null)}
                className="min-h-[80px] rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-xl flex items-center justify-center"
              >
                NON ✕ Annuler
              </button>

              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDeleteVente}
                className="min-h-[80px] rounded-2xl bg-[#D63031] hover:bg-red-700 text-white font-black text-xl flex items-center justify-center shadow-lg shadow-red-500/25"
              >
                OUI ✓ Supprimer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Règlement Crédit */}
      {selectedCredit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-4 border-[#E17055] text-center">
            <h4 className="text-xl font-black text-gray-900 mb-1">
              RÈGLEMENT DE CRÉDIT
            </h4>
            <p className="text-sm font-bold text-gray-500 mb-4">
              Client : <span className="text-gray-900">{selectedCredit.client_nom}</span>
            </p>

            <div className="p-3 rounded-xl bg-orange-50 border border-orange-200 mb-4">
              <span className="text-xs font-bold uppercase text-orange-700">
                Reste à payer actuel
              </span>
              <p className="text-2xl font-black text-[#E17055]">
                {selectedCredit.reste_a_payer.toLocaleString('fr-FR')} F CFA
              </p>
            </div>

            <div className="mb-4 text-left">
              <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                Montant payé aujourd'hui (F) :
              </label>
              <input
                type="number"
                min={1}
                max={selectedCredit.reste_a_payer}
                value={remboursementMontant}
                onChange={(e) => setRemboursementMontant(e.target.value)}
                className="w-full text-2xl font-black text-center p-3 rounded-xl border-2 border-orange-300 focus:outline-none text-gray-900"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setSelectedCredit(null)}
                className="py-3 rounded-xl bg-gray-200 text-gray-800 font-bold"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={isRemboursing}
                onClick={handleRembourserCredit}
                className="py-3 rounded-xl bg-[#00B894] text-white font-black shadow-md hover:bg-emerald-600 disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                {isRemboursing && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isRemboursing ? 'Enregistrement...' : 'Valider'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Apport Patron (Ajouter de l'argent dans la caisse - Patron uniquement) */}
      {showApportModal && currentUser.role === 'patron' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <form
            onSubmit={handleAddApportPatron}
            className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-4 border-[#00B894] text-center space-y-4"
          >
            <div>
              <h4 className="text-xl font-black text-gray-900">
                AJOUTER DE L&apos;ARGENT
              </h4>
              <p className="text-xs font-bold text-emerald-700 mt-0.5">
                Apport Patron (entrée de caisse, pas une vente)
              </p>
            </div>

            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
              <span className="text-xs font-bold uppercase text-emerald-700">
                Solde actuel de la caisse
              </span>
              <p className="text-2xl font-black text-[#00B894]">
                {formatMontantExactFr(soldeCaisse)} F CFA
              </p>
            </div>

            <div className="text-left space-y-3">
              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Montant à ajouter (F CFA)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="Ex : 1000"
                  value={apportMontant}
                  onChange={(e) => setApportMontant(e.target.value.replace(/[^0-9.,]/g, ''))}
                  className="w-full text-2xl font-black text-center p-3 rounded-xl border-2 border-emerald-300 focus:border-[#00B894] focus:outline-none text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Note (optionnel)
                </label>
                <input
                  type="text"
                  placeholder="Ex : Appoint caisse, Fonds de caisse..."
                  value={apportNote}
                  onChange={(e) => setApportNote(e.target.value)}
                  className="w-full text-sm font-bold p-3 rounded-xl border border-gray-300 focus:border-[#00B894] focus:outline-none text-gray-900"
                />
              </div>
            </div>

            {apportError && (
              <div className="p-3 rounded-xl bg-red-100 border border-red-300 text-red-800 text-xs font-black">
                {apportError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowApportModal(false);
                  setApportError(null);
                }}
                className="py-3 rounded-xl bg-gray-200 text-gray-800 font-bold"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isAddingApport}
                className="py-3 rounded-xl bg-[#00B894] text-white font-black shadow-md hover:bg-emerald-600 disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
              >
                {isAddingApport && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isAddingApport ? 'Ajout...' : 'Ajouter'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Modal Achat de Marchandise (Patron, Gérant, Caissier — 3 champs uniquement) */}
      {showAchatMarchandiseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <form
            onSubmit={handleAddAchatMarchandise}
            className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-4 border-[#0984E3] text-center space-y-4"
          >
            <div>
              <h4 className="text-xl font-black text-[#0984E3]">
                Achat de Marchandise
              </h4>
              <p className="text-xs font-bold text-gray-500 mt-0.5">
                Séparé des dépenses simples (sans modifier le stock automatiquement)
              </p>
            </div>

            <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
              <span className="text-xs font-bold uppercase text-blue-700">
                Solde actuel de la caisse
              </span>
              <p className="text-2xl font-black text-[#0984E3]">
                {formatMontantExactFr(soldeCaisse)} F CFA
              </p>
            </div>

            <div className="text-left space-y-3">
              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Marchandise achetée *
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex : 10 sacs de riz, 5 cartons d'huile"
                  value={achatMarchandiseNom}
                  onChange={(e) => setAchatMarchandiseNom(e.target.value)}
                  className="w-full text-sm font-bold p-3 rounded-xl border-2 border-blue-200 focus:border-[#0984E3] focus:outline-none text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Prix / Montant (F CFA) *
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="Ex : 20000"
                  value={achatMarchandiseMontant}
                  onChange={(e) => setAchatMarchandiseMontant(e.target.value.replace(/[^0-9.,]/g, ''))}
                  className="w-full text-2xl font-black text-center p-3 rounded-xl border-2 border-blue-300 focus:border-[#0984E3] focus:outline-none text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black uppercase text-gray-600 mb-1">
                  Note (optionnel)
                </label>
                <input
                  type="text"
                  placeholder="Rappel, liste des marchandises achetées..."
                  value={achatMarchandiseNote}
                  onChange={(e) => setAchatMarchandiseNote(e.target.value)}
                  className="w-full text-sm font-bold p-3 rounded-xl border border-gray-300 focus:border-[#0984E3] focus:outline-none text-gray-900"
                />
              </div>
            </div>

            {achatMarchandiseError && (
              <div className="p-3 rounded-xl bg-red-100 border-2 border-red-400 text-red-900 text-xs font-black whitespace-pre-line text-left">
                {achatMarchandiseError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowAchatMarchandiseModal(false);
                  setAchatMarchandiseError(null);
                }}
                className="py-3 rounded-xl bg-gray-200 text-gray-800 font-bold"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isAddingAchatMarchandise}
                className="py-3 rounded-xl bg-[#0984E3] text-white font-black shadow-md hover:bg-[#0873c4] disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
              >
                {isAddingAchatMarchandise && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isAddingAchatMarchandise ? 'Enregistrement...' : 'Enregistrer'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Santé financière partagée (même composant et même calcul que Inventaire / Bilan comptable) */}
      {showSanteFinanciere && canViewBeneficesAndAmounts && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-2xl my-auto">
            <SanteFinanciereCard
              nomBoutique={patron.nom_boutique || 'Ma Boutique'}
              boutiqueId={activeBoutiqueId}
              products={products}
              ventes={activeVentes}
              depenses={effectiveDepenses}
              defaultPeriode="mois"
              onClose={() => setShowSanteFinanciere(false)}
            />
          </div>
        </div>
      )}

      <ReceiptActionModal
        open={receiptModalData !== null}
        data={receiptModalData}
        onClose={() => setReceiptModalData(null)}
      />
    </div>
  );
};
