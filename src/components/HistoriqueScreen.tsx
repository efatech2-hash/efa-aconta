import React, { useState, useMemo, useEffect } from 'react';
import {
  ArrowLeft,
  FileSpreadsheet,
  Filter,
  Calendar,
  User,
  Search,
  ShoppingCart,
  PackagePlus,
  Edit3,
  Trash2,
  LogIn,
  LogOut,
  UserPlus,
  ShieldAlert,
  Sparkles,
  Lock,
  Download,
  Clock,
  ClipboardCheck,
  ScanBarcode,
  Receipt,
  Loader2,
} from 'lucide-react';
import type {
  Patron,
  Employe,
  HistoriqueAction,
  ActionType,
  CurrentUser,
  Produit,
  Vente,
  Depense,
} from '../lib/types';
import {
  getHistoriqueActionsPage,
  getHistoriquePeriodStartIso,
  formatLocalDate,
  exportHistoriqueCSV,
  type HistoriquePeriod,
} from '../lib/historique';
import { hasAccess } from '../lib/checkLimits';
import { BoutonRetour } from './BoutonRetour';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { InventaireView } from './InventaireView';
import { getEmployeRoleLabel, formatMontantExactFr, getAccord } from '../lib/accord';
import {
  buildSaleReceiptData,
  canDownloadSaleReceipt,
  findSaleByTicketId,
  type SaleReceiptData,
} from '../lib/receiptPdf';
import { ReceiptActionModal } from './ReceiptActionModal';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { extractTicketIdFromScan } from '../lib/barcode';

interface HistoriqueScreenProps {
  patron: Patron;
  employes: Employe[];
  currentUser?: CurrentUser | null;
  products?: Produit[];
  ventes?: Vente[];
  depenses?: Depense[];
  onBack: () => void;
  onOpenSubscriptionModal: (plan?: 'populaire' | 'pro', reason?: string) => void;
}

const PAGE_SIZE = 100;

export const HistoriqueScreen: React.FC<HistoriqueScreenProps> = ({
  patron,
  employes,
  currentUser = null,
  products = [],
  ventes = [],
  depenses = [],
  onBack,
  onOpenSubscriptionModal,
}) => {
  const [showInventaire, setShowInventaire] = useState(false);
  const [actions, setActions] = useState<HistoriqueAction[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  // Filtres (par défaut : Aujourd'hui pour rester ultra rapide sur téléphone modeste)
  const [selectedType, setSelectedType] = useState<string>('all');
  const [selectedActor, setSelectedActor] = useState<string>('all');
  const [selectedPeriod, setSelectedPeriod] = useState<HistoriquePeriod>('today');
  const [searchQuery, setSearchQuery] = useState('');

  // Reçu / Facture / Imprimer + Scanner QR reçu
  const [receiptModalData, setReceiptModalData] = useState<SaleReceiptData | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);

  const activeBoutiqueId = getActiveBoutiqueId(patron);

  const loadFirstPage = async (periodToLoad: HistoriquePeriod = selectedPeriod) => {
    setIsLoading(true);
    const res = await getHistoriqueActionsPage(patron.id, activeBoutiqueId, {
      period: periodToLoad,
      limit: PAGE_SIZE,
      offset: 0,
    });
    setActions(res.items);
    setHasMore(res.hasMore);
    setIsLoading(false);
  };

  const handleLoadMore = async () => {
    if (isLoadingMore || !hasMore) return;
    setIsLoadingMore(true);
    const res = await getHistoriqueActionsPage(patron.id, activeBoutiqueId, {
      period: selectedPeriod,
      limit: PAGE_SIZE,
      offset: actions.length,
    });
    setActions((prev) => {
      const seen = new Set(prev.map((a) => a.id));
      return [...prev, ...res.items.filter((a) => !seen.has(a.id))];
    });
    setHasMore(res.hasMore);
    setIsLoadingMore(false);
  };

  // Charger les actions selon la période et écouter en Realtime
  useEffect(() => {
    loadFirstPage(selectedPeriod);
  }, [patron.id, activeBoutiqueId, selectedPeriod]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        loadFirstPage(selectedPeriod);
      }, 1000);
    };

    const channel = supabase
      .channel(`historique_realtime_${activeBoutiqueId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'historique_actions',
          filter: `boutique_id=eq.${activeBoutiqueId}`,
        },
        scheduleReload
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [patron.id, activeBoutiqueId, selectedPeriod]);

  // Ouvre le reçu / facture d'une vente (sans aucune limite de 24h)
  const openSaleReceiptFromSale = async (sale: Vente) => {
    const actor: CurrentUser = currentUser || {
      id: patron.id,
      nom: patron.nom,
      role: 'patron',
      genre: patron.genre,
    };
    if (!canDownloadSaleReceipt(actor, sale, activeBoutiqueId)) {
      setScanFeedback("Vous n'avez pas accès à ce reçu.");
      return;
    }
    const localFallbackSale = (await db.ventes.get(sale.id)) || null;
    const sellerRoleLabel =
      sale.vendu_par_id === patron.id ? getAccord(sale.vendu_par_genre).titrePatron : 'Vendeur';
    const data = buildSaleReceiptData(sale, {
      nomBoutique: patron.nom_boutique || 'MA BOUTIQUE',
      boutiqueAdresse: patron.adresse,
      boutiqueTelephone: patron.telephone,
      allSales: ventes,
      localFallbackSale,
      sellerRoleLabel,
    });
    setReceiptModalData(data);
  };

  // Retrouve la vente associée à une ligne d'historique (par ticket_id ou rapprochement sûr date/montant/boutique)
  const resolveSaleForAction = async (act: HistoriqueAction): Promise<Vente | null> => {
    const actor: CurrentUser = currentUser || {
      id: patron.id,
      nom: patron.nom,
      role: 'patron',
      genre: patron.genre,
    };

    const scopedSales = ventes.filter((v) => {
      const sameBtq = v.boutique_id ? v.boutique_id === activeBoutiqueId : v.patron_id === activeBoutiqueId;
      return sameBtq && v.status !== 'supprimée' && !v.is_deleted;
    });

    if (act.ticket_id) {
      const direct = scopedSales.find((s) => s.ticket_id === act.ticket_id || s.id === act.ticket_id);
      if (direct && canDownloadSaleReceipt(actor, direct, activeBoutiqueId)) return direct;
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const { data } = await supabase
          .from('ventes')
          .select('*')
          .eq('boutique_id', activeBoutiqueId)
          .eq('ticket_id', act.ticket_id)
          .limit(5);
        if (Array.isArray(data) && data.length > 0) {
          const found = data[0] as Vente;
          if (canDownloadSaleReceipt(actor, found, activeBoutiqueId)) return found;
        }
      }
      const localByTicket = await db.ventes
        .filter((s) => (s.ticket_id === act.ticket_id || s.id === act.ticket_id) && (s.boutique_id ? s.boutique_id === activeBoutiqueId : s.patron_id === activeBoutiqueId))
        .first();
      if (localByTicket && canDownloadSaleReceipt(actor, localByTicket, activeBoutiqueId)) return localByTicket;
    }

    // Rapprochement pour anciennes lignes créées avant l'ajout de ticket_id (même boutique, montant proche, date proche < 3 min)
    const actMs = new Date(act.created_at).getTime();
    const candidates = scopedSales
      .filter((s) => {
        if (!canDownloadSaleReceipt(actor, s, activeBoutiqueId)) return false;
        const saleMs = new Date(s.date).getTime();
        if (!Number.isFinite(saleMs) || !Number.isFinite(actMs)) return false;
        return Math.abs(saleMs - actMs) <= 3 * 60 * 1000;
      })
      .sort((a, b) => Math.abs(new Date(a.date).getTime() - actMs) - Math.abs(new Date(b.date).getTime() - actMs));

    if (candidates.length > 0) {
      if (act.montant !== undefined && act.montant !== null) {
        const exactAmt = candidates.find((c) => Math.abs((Number(c.montant_total) || 0) - Number(act.montant)) < 1);
        if (exactAmt) return exactAmt;
      }
      return candidates[0];
    }

    // Fallback en lecture seule depuis la ligne historique (toujours vérifié par boutique)
    if (act.action_type === 'vente') {
      const synthetic: Vente = {
        id: act.ticket_id || act.id,
        ticket_id: act.ticket_id || act.id,
        boutique_id: act.boutique_id || activeBoutiqueId,
        patron_id: act.patron_id,
        produit_id: '',
        produit_nom: act.description.replace(/^Vente\s+/i, '').slice(0, 60) || 'Vente',
        qte: 1,
        montant_total: Number(act.montant) || 0,
        est_credit: act.description.toLowerCase().includes('crédit'),
        reste_a_payer: 0,
        vendu_par_id: act.employe_id || patron.id,
        employee_id: act.employe_id || null,
        vendu_par_nom: act.employe_nom || patron.nom,
        date: act.created_at,
        status: 'active',
        synced: true,
      };
      if (canDownloadSaleReceipt(actor, synthetic, activeBoutiqueId)) {
        return synthetic;
      }
    }
    return null;
  };

  // Scan QR code d'un ticket -> ouvre directement cet achat (isolation stricte par boutique_id et rôle)
  const handleQrTicketDetected = async (rawCode: string) => {
    setScannerOpen(false);
    setScanFeedback(null);
    const actor: CurrentUser = currentUser || {
      id: patron.id,
      nom: patron.nom,
      role: 'patron',
      genre: patron.genre,
    };

    let found = findSaleByTicketId(rawCode, ventes, actor, activeBoutiqueId);
    const ticketId = extractTicketIdFromScan(rawCode);

    if (!found && ticketId && typeof navigator !== 'undefined' && navigator.onLine) {
      const { data } = await supabase
        .from('ventes')
        .select('*')
        .eq('boutique_id', activeBoutiqueId)
        .eq('ticket_id', ticketId)
        .limit(5);
      if (Array.isArray(data) && data.length > 0) {
        const candidate = data[0] as Vente;
        if (canDownloadSaleReceipt(actor, candidate, activeBoutiqueId)) {
          found = candidate;
        }
      }
    }

    if (!found && ticketId) {
      const localList = await db.ventes
        .filter((s) => (s.boutique_id ? s.boutique_id === activeBoutiqueId : s.patron_id === activeBoutiqueId))
        .toArray();
      found = findSaleByTicketId(rawCode, localList, actor, activeBoutiqueId);
    }

    if (found) {
      setSearchQuery(ticketId || '');
      await openSaleReceiptFromSale(found);
    } else {
      setScanFeedback("Ticket introuvable dans cette boutique (ou accès non autorisé).");
    }
  };

  // Filtrage côté client (en plus du filtre période serveur)
  const filteredActions = useMemo(() => {
    const startIso = getHistoriquePeriodStartIso(selectedPeriod);
    return actions.filter((act) => {
      if (selectedType !== 'all' && act.action_type !== selectedType) {
        return false;
      }
      if (selectedActor === 'patron') {
        if (act.employe_id) return false;
      } else if (selectedActor !== 'all') {
        if (act.employe_id !== selectedActor) return false;
      }
      if (startIso && act.created_at < startIso) {
        return false;
      }
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const descMatch = act.description.toLowerCase().includes(query);
        const actorMatch = (act.employe_nom || 'Patron').toLowerCase().includes(query);
        const typeMatch = act.action_type.toLowerCase().includes(query);
        const ticketMatch = (act.ticket_id || '').toLowerCase().includes(query);
        if (!descMatch && !actorMatch && !typeMatch && !ticketMatch) return false;
      }
      return true;
    });
  }, [actions, selectedType, selectedActor, selectedPeriod, searchQuery]);

  // Export CSV
  const handleExportCSV = () => {
    exportHistoriqueCSV(filteredActions, patron.nom_boutique || 'Efa');
  };

  // Export Compta Avancé (Feature Pro)
  const handleAdvancedExport = () => {
    if (!hasAccess(patron, 'advanced_export')) {
      onOpenSubscriptionModal('pro', 'Export comptable avancé avec journal des écritures & TVA');
      return;
    }
    // Si abonné Pro
    exportHistoriqueCSV(actions, (patron.nom_boutique || 'Efa') + '_GrandLivre');
  };

  const getActionBadge = (type: ActionType) => {
    switch (type) {
      case 'vente':
        return {
          label: 'Vente',
          icon: <ShoppingCart className="w-3.5 h-3.5" />,
          color: 'bg-emerald-100 text-emerald-800 border-emerald-300',
        };
      case 'ajout_stock':
        return {
          label: 'Ajout stock',
          icon: <PackagePlus className="w-3.5 h-3.5" />,
          color: 'bg-amber-100 text-amber-800 border-amber-300',
        };
      case 'modif_stock':
        return {
          label: 'Modif stock',
          icon: <Edit3 className="w-3.5 h-3.5" />,
          color: 'bg-blue-100 text-blue-800 border-blue-300',
        };
      case 'suppression':
        return {
          label: 'Suppression',
          icon: <Trash2 className="w-3.5 h-3.5" />,
          color: 'bg-red-100 text-red-800 border-red-300',
        };
      case 'connexion':
        return {
          label: 'Connexion',
          icon: <LogIn className="w-3.5 h-3.5" />,
          color: 'bg-purple-100 text-purple-800 border-purple-300',
        };
      case 'deconnexion':
        return {
          label: 'Déconnexion',
          icon: <LogOut className="w-3.5 h-3.5" />,
          color: 'bg-gray-100 text-gray-800 border-gray-300',
        };
      case 'creation_employe':
        return {
          label: 'Création employé',
          icon: <UserPlus className="w-3.5 h-3.5" />,
          color: 'bg-indigo-100 text-indigo-800 border-indigo-300',
        };
      case 'blocage_employe':
        return {
          label: 'Blocage',
          icon: <ShieldAlert className="w-3.5 h-3.5" />,
          color: 'bg-rose-100 text-rose-800 border-rose-300',
        };
      case 'remboursement_dette':
        return {
          label: 'Dettes',
          icon: <span className="text-xs">💰</span>,
          color: 'bg-emerald-100 text-emerald-900 border-emerald-400 font-black',
        };
      case 'depense':
        return {
          label: 'Dépense',
          icon: <span className="text-xs">💸</span>,
          color: 'bg-rose-100 text-rose-900 border-rose-300 font-black',
        };
      case 'achat_marchandise':
        return {
          label: 'Achat de Marchandise',
          icon: <span className="text-xs">📦</span>,
          color: 'bg-blue-100 text-blue-900 border-blue-400 font-black',
        };
      case 'apport_patron':
        return {
          label: 'Apport Patron',
          icon: <span className="text-xs">💵</span>,
          color: 'bg-emerald-100 text-emerald-900 border-emerald-400 font-black',
        };
      case 'credit':
        return {
          label: 'Crédit accordé',
          icon: <span className="text-xs">📝</span>,
          color: 'bg-orange-100 text-orange-900 border-orange-300 font-black',
        };
      default:
        return {
          label: type,
          icon: <Clock className="w-3.5 h-3.5" />,
          color: 'bg-gray-100 text-gray-800 border-gray-200',
        };
    }
  };

  useEffect(() => {
    setShowInventaire(false);
  }, [activeBoutiqueId]);

  if (showInventaire) {
    return (
      <InventaireView
        patron={patron}
        currentUser={currentUser}
        products={products}
        ventes={ventes}
        depenses={depenses}
        onBackToHistorique={() => setShowInventaire(false)}
      />
    );
  }

  return (
    <div className="space-y-6 pb-28 select-none relative pt-2">
      {/* CORRECTION 3: Bouton Retour tactile mobile responsive */}
      <BoutonRetour onBack={onBack} />

      {/* En-tête avec bouton retour */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pl-14 sm:pl-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="hidden sm:inline-flex min-h-[44px] px-4 py-2 rounded-2xl bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 font-black text-sm items-center gap-2 transition"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Retour</span>
          </button>
          <div>
            <h2 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight">
              HISTORIQUE COMPLET DES ACTIONS
            </h2>
            <p className="text-xs sm:text-sm font-bold text-gray-500">
              Traçabilité certifiée : ventes, stock, connexions et suppressions
            </p>
          </div>
        </div>

        {/* Boutons Inventaire, Export CSV & Export Pro */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowInventaire(true)}
            className="min-h-[44px] px-4 py-2.5 rounded-2xl bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-95 text-white font-black text-xs sm:text-sm flex items-center gap-2 shadow-sm transition cursor-pointer"
          >
            <ClipboardCheck className="w-4 h-4 stroke-[2.5]" />
            <span>Inventaire</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            className="min-h-[44px] px-4 py-2.5 rounded-2xl bg-[#00B894] hover:bg-emerald-600 active:scale-95 text-white font-black text-xs sm:text-sm flex items-center gap-2 shadow-sm transition"
          >
            <Download className="w-4 h-4 stroke-[2.5]" />
            <span>Exporter CSV ({filteredActions.length})</span>
          </button>

          {/* Bouton Export Compta Avancé PRO */}
          <button
            type="button"
            onClick={handleAdvancedExport}
            className="min-h-[44px] px-4 py-2.5 rounded-2xl bg-amber-500/20 hover:bg-amber-500/30 active:scale-95 text-amber-900 border-2 border-amber-400 font-black text-xs sm:text-sm flex items-center gap-1.5 transition opacity-80 hover:opacity-100"
          >
            <Lock className="w-4 h-4 text-amber-700" />
            <span>Export Compta Avancé</span>
            <span className="bg-amber-400 text-amber-950 text-[10px] px-1.5 py-0.2 rounded font-black uppercase">
              PRO
            </span>
          </button>
        </div>
      </div>

      {/* Cartes récapitulatives rapides */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-sm">
          <span className="text-xs font-black text-gray-400 uppercase">Total actions</span>
          <p className="text-2xl font-black text-gray-900 mt-1">{actions.length}</p>
        </div>
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 shadow-sm">
          <span className="text-xs font-black text-emerald-700 uppercase">Ventes enregistrées</span>
          <p className="text-2xl font-black text-emerald-800 mt-1">
            {actions.filter((a) => a.action_type === 'vente').length}
          </p>
        </div>
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 shadow-sm">
          <span className="text-xs font-black text-amber-700 uppercase">Mouvements Stock</span>
          <p className="text-2xl font-black text-amber-800 mt-1">
            {actions.filter((a) => a.action_type === 'ajout_stock' || a.action_type === 'modif_stock').length}
          </p>
        </div>
        <div className="p-4 rounded-2xl bg-purple-50 border border-purple-200 shadow-sm">
          <span className="text-xs font-black text-purple-700 uppercase">Équipe & Sécurité</span>
          <p className="text-2xl font-black text-purple-800 mt-1">
            {actions.filter((a) => ['connexion', 'creation_employe', 'blocage_employe'].includes(a.action_type)).length}
          </p>
        </div>
      </div>

      {/* Barre de filtres complets */}
      <div className="bg-white rounded-3xl p-4 sm:p-5 border border-gray-200 shadow-sm space-y-4">
        <div className="flex items-center gap-2 text-sm font-black text-gray-800">
          <Filter className="w-4 h-4 text-[#6C5CE7]" />
          <span>Filtres de recherche :</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Recherche mot-clé + icône discrète scan QR reçu */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher description ou N° ticket..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-gray-300 text-xs sm:text-sm font-bold text-gray-800 focus:outline-none focus:border-[#6C5CE7]"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setScanFeedback(null);
                setScannerOpen(true);
              }}
              title="Scanner le QR code d'un ticket"
              aria-label="Scanner le QR code d'un ticket"
              className="min-h-[40px] w-[40px] rounded-xl bg-gray-100 hover:bg-gray-200 border border-gray-300 text-gray-700 flex items-center justify-center shrink-0 transition cursor-pointer"
            >
              <ScanBarcode className="w-4 h-4" />
            </button>
          </div>

          {/* Type d'action */}
          <div>
            <select
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-gray-300 text-xs sm:text-sm font-bold text-gray-800 bg-white focus:outline-none focus:border-[#6C5CE7]"
            >
              <option value="all">Toutes les actions</option>
              <option value="vente">🛒 Vente</option>
              <option value="depense">💸 Dépense</option>
              <option value="achat_marchandise">📦 Achat de Marchandise</option>
              <option value="apport_patron">💵 Apport Patron</option>
              <option value="credit">📝 Crédit accordé</option>
              <option value="remboursement_dette">💰 Dettes remboursées</option>
              <option value="ajout_stock">📦 Ajout de stock</option>
              <option value="modif_stock">✏️ Modif stock</option>
              <option value="suppression">🗑️ Suppression</option>
              <option value="connexion">🔑 Connexion</option>
              <option value="creation_employe">👤 Création employé</option>
              <option value="blocage_employe">🚫 Blocage employé</option>
            </select>
          </div>

          {/* Acteur (Qui) */}
          <div>
            <select
              value={selectedActor}
              onChange={(e) => setSelectedActor(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-gray-300 text-xs sm:text-sm font-bold text-gray-800 bg-white focus:outline-none focus:border-[#6C5CE7]"
            >
              <option value="all">Tous les utilisateurs</option>
              <option value="patron">👑 Patron ({patron.nom})</option>
              {employes.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  👤 {emp.nom} ({getEmployeRoleLabel(emp.role, emp.genre)})
                </option>
              ))}
            </select>
          </div>

          {/* Période */}
          <div>
            <select
              value={selectedPeriod}
              onChange={(e) => setSelectedPeriod(e.target.value as HistoriquePeriod)}
              className="w-full px-3 py-2.5 rounded-xl border border-gray-300 text-xs sm:text-sm font-bold text-gray-800 bg-white focus:outline-none focus:border-[#6C5CE7]"
            >
              <option value="today">Aujourd'hui</option>
              <option value="7days">7 derniers jours</option>
              <option value="30days">30 derniers jours</option>
              <option value="3months">3 mois</option>
              <option value="6months">6 mois</option>
              <option value="12months">12 mois</option>
              <option value="all">Toutes les dates</option>
            </select>
          </div>
        </div>

        {scanFeedback && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold flex items-center justify-between gap-2">
            <span>{scanFeedback}</span>
            <button
              type="button"
              onClick={() => setScanFeedback(null)}
              className="underline font-black"
            >
              OK
            </button>
          </div>
        )}
      </div>

      {/* TABLEAU DES ACTIONS */}
      <div className="bg-white rounded-3xl border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="p-12 text-center text-gray-400 font-bold">
            Chargement de l'historique...
          </div>
        ) : filteredActions.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Clock className="w-10 h-10 text-gray-300 mx-auto" />
            <p className="text-base font-black text-gray-600">Aucune action trouvée</p>
            <p className="text-xs font-bold text-gray-400">
              Les ventes, mouvements de stock et connexions apparaîtront automatiquement ici.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200 text-gray-600 font-black uppercase text-[11px] tracking-wider">
                  <th className="py-3 px-4">Date & Heure</th>
                  <th className="py-3 px-3">Action</th>
                  <th className="py-3 px-4">Qui</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4 text-right">Montant</th>
                  <th className="py-3 px-3 text-center">Reçu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 font-medium">
                {filteredActions.map((act) => {
                  const badge = getActionBadge(act.action_type);
                  const isPatronActor = !act.employe_id;
                  const canShowReceiptBtn = act.action_type === 'vente';

                  return (
                    <tr key={act.id} className="hover:bg-gray-50/80 transition">
                      {/* Date exacte synchronisée locale */}
                      <td className="py-3.5 px-4 font-mono font-bold text-gray-700 whitespace-nowrap">
                        {formatLocalDate(act.created_at)}
                      </td>

                      {/* Type d'action */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-black border ${badge.color}`}
                        >
                          {badge.icon}
                          <span>{badge.label}</span>
                        </span>
                      </td>

                      {/* Qui */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-bold">
                          {isPatronActor ? (
                            <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200">
                              <span>👑 Patron</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-purple-700 bg-purple-50 px-2 py-0.5 rounded-lg border border-purple-200">
                              <span>👤 {act.employe_nom || 'Employé(e)'}</span>
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Description */}
                      <td className="py-3.5 px-4 font-bold text-gray-900 max-w-md">
                        {act.action_type === 'remboursement_dette' ? (
                          <div className="flex items-center gap-1.5 text-emerald-900">
                            <span className="text-base flex-shrink-0">💰</span>
                            <span>{act.description}</span>
                          </div>
                        ) : (
                          act.description
                        )}
                      </td>

                      {/* Montant */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap font-black">
                        {act.montant !== undefined && act.montant !== null ? (
                          <span className="text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-xl">
                            {formatMontantExactFr(act.montant)} F CFA
                          </span>
                        ) : (
                          <span className="text-gray-300">-</span>
                        )}
                      </td>

                      {/* Bouton Ticket / Facture / Imprimer / PDF (sans limite de 24h) */}
                      <td className="py-3.5 px-3 text-center whitespace-nowrap">
                        {canShowReceiptBtn ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const sale = await resolveSaleForAction(act);
                              if (sale) {
                                await openSaleReceiptFromSale(sale);
                              } else {
                                setScanFeedback("Reçu indisponible pour cette action.");
                              }
                            }}
                            title="Ticket / Facture / Imprimer"
                            aria-label="Ticket / Facture / Imprimer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#0984E3] border border-blue-200 text-xs font-black transition cursor-pointer"
                          >
                            <Receipt className="w-3.5 h-3.5" />
                            <span>Reçu</span>
                          </button>
                        ) : (
                          <span className="text-gray-300">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination : Charger plus (100 par page) */}
        {hasMore && !isLoading && (
          <div className="p-4 border-t border-gray-100 flex justify-center">
            <button
              type="button"
              onClick={handleLoadMore}
              disabled={isLoadingMore}
              className="min-h-[42px] px-6 py-2 rounded-2xl bg-gray-100 hover:bg-gray-200 disabled:opacity-60 text-gray-800 font-black text-sm flex items-center gap-2 transition cursor-pointer"
            >
              {isLoadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{isLoadingMore ? 'Chargement...' : 'Charger plus'}</span>
            </button>
          </div>
        )}
      </div>

      <ReceiptActionModal
        open={receiptModalData !== null}
        data={receiptModalData}
        onClose={() => setReceiptModalData(null)}
      />

      <BarcodeScannerModal
        open={scannerOpen}
        title="Scanner le QR d'un reçu"
        placeholder="Coller le numéro de ticket..."
        onClose={() => setScannerOpen(false)}
        onDetected={handleQrTicketDetected}
      />
    </div>
  );
};
