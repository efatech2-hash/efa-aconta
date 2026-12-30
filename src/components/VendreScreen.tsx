import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ShoppingBag,
  ShoppingCart,
  Check,
  Plus,
  Minus,
  Trash2,
  User,
  CreditCard,
  ArrowLeft,
  AlertTriangle,
  AlertCircle,
  FileText,
  Share2,
  Download,
  Sparkles,
  ScanBarcode,
  Printer,
  Loader2,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import type { Produit, Patron, VenteItem, CurrentUser, Credit } from '../lib/types';
import { db } from '../lib/db';
import { queueSyncItem } from '../lib/sync';
import { speakFrench } from '../lib/speech';
import { generateSaleTicketPDF, type SaleReceiptData } from '../lib/receiptPdf';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { ReceiptActionModal } from './ReceiptActionModal';
import { findProductByBarcode, useHardwareBarcodeScanner } from '../lib/barcode';
import {
  getAccord,
  getEmployeRoleLabel,
  formatQtyFr,
  formatMontantExactFr,
  parseDecimalInput,
  round2,
  getEffectiveLinePricing,
  type FractionLabel,
} from '../lib/accord';
import { VocalInput } from './VocalInput';
import { logAction } from '../lib/historique';
import { logAuditEvent } from '../lib/auditLogs';
import { BoutonRetour } from './BoutonRetour';
import { isBoutiquePro } from '../lib/checkLimits';
import { supabase } from '../lib/supabase';
import { getActiveBoutiqueId } from '../lib/deviceAuth';
import { generatePrefixedId } from '../lib/uuid';
import { getOptimizedProductImageUrl } from '../lib/imageUtils';
import {
  ensurePatronExistsInSupabase,
  resolveMainPatronId,
  buildCreditSupabasePayload,
  atomicDecrementProductStock,
  restoreProductStock,
} from '../lib/supabaseHelper';

interface VendreScreenProps {
  patron: Patron;
  currentUser: CurrentUser;
  products: Produit[];
  onBack: () => void;
  onSaleCompleted: () => void;
  onSilentRefresh?: () => void;
  onGoToStock?: () => void;
  onOpenSubscriptionModal?: (plan?: 'populaire' | 'pro', reason?: string) => void;
}

interface CartItem extends VenteItem {
  stockMax: number;
  prix_vente_base: number;
  seuil_gros?: number | null;
  prix_gros?: number | null;
  prix_075?: number | null;
  prix_05?: number | null;
  prix_025?: number | null;
  isWholesale?: boolean;
  isFractionPrice?: boolean;
  fractionPrice?: number | null;
  fractionLabel?: FractionLabel | null;
  qtyInput?: string;
}

const VENDRE_PAGE_SIZE = 24;
const QUICK_QTYS = [0.25, 0.5, 1, 2];

interface VendreProductTileProps {
  prod: Produit;
  onAdd: (prod: Produit) => void;
}

const VendreProductTile = React.memo<VendreProductTileProps>(({ prod, onAdd }) => {
  const seuil = prod.seuil_alerte ?? 5;
  const isStockBas = prod.stock_qte <= seuil;
  const isRupture = prod.stock_qte <= 0;
  const imgSrc = getOptimizedProductImageUrl(prod.photo_url, 320);

  return (
    <button
      type="button"
      disabled={isRupture}
      onClick={() => onAdd(prod)}
      className={`relative p-3 rounded-2xl border-2 text-left transition transform active:scale-95 flex flex-col justify-between bg-white ${
        isRupture
          ? 'opacity-50 border-gray-200 cursor-not-allowed'
          : isStockBas
          ? 'border-red-400 hover:border-red-500 shadow-md ring-2 ring-red-100'
          : 'border-gray-200 hover:border-[#6C5CE7] hover:shadow-md'
      }`}
    >
      <div className="relative mb-2 w-full aspect-square rounded-xl overflow-hidden bg-gray-100">
        <img
          src={imgSrc}
          alt={prod.nom}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover"
        />

        {isStockBas && !isRupture && (
          <span className="absolute top-1 left-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-red-600 text-white animate-pulse shadow">
            ⚠️ Stock bas ({formatQtyFr(prod.stock_qte)})
          </span>
        )}

        {isRupture && (
          <span className="absolute inset-0 bg-black/60 flex items-center justify-center text-white text-xs font-black">
            ÉPUISÉ
          </span>
        )}

        {!isStockBas && !isRupture && (
          <span className="absolute top-1 right-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-gray-900/80 text-white">
            {formatQtyFr(prod.stock_qte)} dispo
          </span>
        )}
      </div>

      <div>
        <h4 className="font-black text-sm sm:text-base text-gray-900 line-clamp-1">
          {prod.nom}
        </h4>
        <p className="text-base font-black text-[#00B894] mt-0.5">
          {formatMontantExactFr(prod.prix_vente)} F
        </p>
        {Number(prod.seuil_gros) > 0 && Number(prod.prix_gros) > 0 && (
          <p className="text-[10px] font-bold text-[#6C5CE7] mt-0.5 line-clamp-1">
            Gros dès {formatQtyFr(prod.seuil_gros)} : {formatMontantExactFr(prod.prix_gros)} F
          </p>
        )}
      </div>
    </button>
  );
});

export const VendreScreen: React.FC<VendreScreenProps> = ({
  patron,
  currentUser,
  products,
  onBack,
  onSaleCompleted,
  onSilentRefresh,
  onGoToStock,
  onOpenSubscriptionModal,
}) => {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [clientNom, setClientNom] = useState<string>('');
  const [estCredit, setEstCredit] = useState<boolean>(false);
  const [resteAPayer, setResteAPayer] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [visibleCount, setVisibleCount] = useState<number>(VENDRE_PAGE_SIZE);
  const [isBlockedUser, setIsBlockedUser] = useState<boolean>(false);
  const [canNegotiate, setCanNegotiate] = useState<boolean>(
    currentUser.role === 'patron' || Boolean(currentUser.autoriser_negociation)
  );
  const [saleError, setSaleError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null);
  const [receiptModalData, setReceiptModalData] = useState<SaleReceiptData | null>(null);
  const saleLockRef = useRef<boolean>(false);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  // Vérification si employé bloqué/supprimé + autorisation négociation en direct
  useEffect(() => {
    if (currentUser.role === 'patron') {
      setCanNegotiate(true);
      return;
    }
    setCanNegotiate(Boolean(currentUser.autoriser_negociation));
    db.employes.get(currentUser.id).then((emp) => {
      if (emp) {
        if (emp.is_blocked || emp.status === 'blocked' || emp.is_active === false || emp.is_deleted || emp.status === 'deleted') {
          setIsBlockedUser(true);
        }
        setCanNegotiate(Boolean(emp.autoriser_negociation));
      }
    }).catch(console.error);
  }, [currentUser.id, currentUser.role, currentUser.autoriser_negociation]);

  const accord = useMemo(() => getAccord(currentUser.genre), [currentUser.genre]);
  const sellerRoleLabel = useMemo(
    () =>
      currentUser.role === 'patron'
        ? accord.titrePatron
        : getEmployeRoleLabel(currentUser.role, currentUser.genre),
    [currentUser.role, currentUser.genre, accord.titrePatron]
  );

  // Filtrage mémoïsé : exclut strictement les articles "En magasin" de Vendre
  const boutiqueProducts = useMemo(
    () => products.filter((p) => !Boolean(p.en_magasin)),
    [products]
  );

  // Filtrage mémoïsé des produits par recherche manuelle ou vocale (Boutique uniquement)
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return boutiqueProducts;
    return boutiqueProducts.filter((p) => p.nom.toLowerCase().includes(q));
  }, [boutiqueProducts, searchQuery]);

  // Réinitialiser la pagination lorsque la recherche change
  useEffect(() => {
    setVisibleCount(VENDRE_PAGE_SIZE);
  }, [searchQuery]);

  const displayedProducts = useMemo(
    () => filteredProducts.slice(0, visibleCount),
    [filteredProducts, visibleCount]
  );

  // Chargement progressif automatique au scroll sur le sentinel
  useEffect(() => {
    if (visibleCount >= filteredProducts.length) return;
    const node = loadMoreRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => Math.min(filteredProducts.length, prev + VENDRE_PAGE_SIZE));
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visibleCount, filteredProducts.length]);

  // Traitement retour de la recherche vocale (Boutique uniquement)
  const handleVoiceSearchResult = useCallback((transcript: string) => {
    const term = transcript.trim().toLowerCase();
    const matching = boutiqueProducts.filter((p) =>
      p.nom.toLowerCase().includes(term)
    );
    if (matching.length === 1) {
      speakFrench(`Produit ${matching[0].nom} trouvé`);
    } else if (matching.length > 1) {
      speakFrench(`${matching.length} produits trouvés`);
    } else {
      speakFrench(`Aucun produit trouvé pour ${transcript}`);
    }
  }, [boutiqueProducts]);
  const [generatedTicket, setGeneratedTicket] = useState<{
    ticketId: string;
    pdfBlobUrl: string;
    pdfDoc: jsPDF;
    clientNom: string;
    total: number;
    items: CartItem[];
    dateStr: string;
    estCredit: boolean;
    reste: number;
  } | null>(null);

  // Recalcule une ligne du panier avec prix par fraction exact et prix de gros automatique (sans arrondi entier)
  const buildUpdatedCartItem = useCallback((item: CartItem, nextQty: number, nextInput?: string): CartItem => {
    const cleanQty = round2(nextQty);
    const pricing = getEffectiveLinePricing(
      {
        prix_vente: item.prix_vente_base,
        seuil_gros: item.seuil_gros,
        prix_gros: item.prix_gros,
        prix_075: item.prix_075,
        prix_05: item.prix_05,
        prix_025: item.prix_025,
      },
      cleanQty
    );
    const crossedBoundary =
      Boolean(item.isWholesale) !== pricing.isWholesale ||
      Boolean(item.isFractionPrice) !== pricing.isFractionPrice ||
      item.fractionLabel !== pricing.fractionLabel;

    let clampedUnitPrice: number;
    let nextSousTotal: number;

    if (pricing.isFractionPrice) {
      const canPatronOverride = currentUser.role === 'patron' && !crossedBoundary && Math.abs(item.prix_unitaire_negocie - pricing.unitPrice) >= 0.01;
      clampedUnitPrice = canPatronOverride ? item.prix_unitaire_negocie : pricing.unitPrice;
      nextSousTotal = canPatronOverride ? round2(cleanQty * clampedUnitPrice) : pricing.lineTotal;
    } else {
      const finalUnitPrice = !canNegotiate || crossedBoundary
        ? pricing.unitPrice
        : item.prix_unitaire_negocie;
      clampedUnitPrice =
        pricing.isWholesale && currentUser.role !== 'patron' && Number(item.prix_gros) > 0
          ? Math.max(round2(Number(item.prix_gros)), finalUnitPrice)
          : finalUnitPrice;
      nextSousTotal = round2(cleanQty * clampedUnitPrice);
    }

    return {
      ...item,
      qte: cleanQty,
      qtyInput: nextInput !== undefined ? nextInput : formatQtyFr(cleanQty),
      prix_unitaire_negocie: clampedUnitPrice,
      isWholesale: pricing.isWholesale,
      isFractionPrice: pricing.isFractionPrice,
      fractionPrice: pricing.fractionPrice,
      fractionLabel: pricing.fractionLabel,
      sous_total: nextSousTotal,
    };
  }, [canNegotiate, currentUser.role]);

  // Ajout d'un produit au panier (refuse strictement les produits En magasin)
  const handleAddToCart = useCallback((prod: Produit) => {
    if (Boolean(prod.en_magasin)) {
      speakFrench('Cet article est en magasin. Déplace-le en boutique pour le vendre.');
      return;
    }
    const prodStock = round2(Number(prod.stock_qte) || 0);
    if (prodStock <= 0) {
      speakFrench('Attention, ce produit est en rupture de stock.');
      return;
    }

    setSaleError(null);
    setCart((prev) => {
      const existing = prev.find((item) => item.produit_id === prod.id);
      if (existing) {
        const nextQty = round2(existing.qte + 1);
        if (nextQty > prodStock + 1e-9) {
          const msg = `Stock insuffisant, il reste ${formatQtyFr(prodStock)}`;
          setSaleError(msg);
          speakFrench(msg);
          return prev;
        }
        return prev.map((item) =>
          item.produit_id === prod.id
            ? buildUpdatedCartItem({ ...item, stockMax: prodStock }, nextQty)
            : item
        );
      } else {
        const initialQty = prodStock >= 1 ? 1 : prodStock;
        const pricing = getEffectiveLinePricing(prod, initialQty);
        return [
          ...prev,
          {
            id: 'item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
            produit_id: prod.id,
            produit_nom: prod.nom,
            qte: initialQty,
            qtyInput: formatQtyFr(initialQty),
            prix_vente_base: round2(Number(prod.prix_vente) || 0),
            seuil_gros: prod.seuil_gros ?? null,
            prix_gros: prod.prix_gros ?? null,
            prix_075: prod.prix_075 ?? null,
            prix_05: prod.prix_05 ?? null,
            prix_025: prod.prix_025 ?? null,
            isWholesale: pricing.isWholesale,
            isFractionPrice: pricing.isFractionPrice,
            fractionPrice: pricing.fractionPrice,
            fractionLabel: pricing.fractionLabel,
            prix_unitaire_negocie: pricing.unitPrice,
            sous_total: pricing.lineTotal,
            stockMax: prodStock,
          },
        ];
      }
    });

    speakFrench(`${prod.nom} ajouté au panier`);
  }, [buildUpdatedCartItem]);

  // Scan code-barres / QR (douchette infrarouge ou caméra) : ajoute directement au panier si connu
  const handleBarcodeDetected = useCallback(
    (rawCode: string) => {
      setScannerOpen(false);
      const found = findProductByBarcode(boutiqueProducts, rawCode);
      if (found) {
        setUnknownBarcode(null);
        handleAddToCart(found);
      } else {
        setUnknownBarcode(rawCode);
        speakFrench("Ce produit n'existe pas encore.");
      }
    },
    [boutiqueProducts, handleAddToCart]
  );

  useHardwareBarcodeScanner(handleBarcodeDetected, {
    enabled: !generatedTicket && !scannerOpen && !receiptModalData,
  });

  // Mise à jour de quantité par delta (-1 / +1)
  const handleUpdateQty = useCallback((produitId: string, delta: number) => {
    setSaleError(null);
    setCart((prev) =>
      prev.map((item) => {
        if (item.produit_id !== produitId) return item;
        const rawNext = round2(item.qte + delta);
        if (rawNext <= 0) return item;
        if (rawNext > item.stockMax + 1e-9) {
          setSaleError(`Stock insuffisant, il reste ${formatQtyFr(item.stockMax)}`);
          return item;
        }
        return buildUpdatedCartItem(item, rawNext);
      })
    );
  }, [buildUpdatedCartItem]);

  // Bouton rapide quantité décimale (0,25 | 0,5 | 1 | 2)
  const handleSetQuickQty = useCallback((produitId: string, qty: number) => {
    const cleanQty = round2(qty);
    setSaleError(null);
    setCart((prev) =>
      prev.map((item) => {
        if (item.produit_id !== produitId) return item;
        if (cleanQty > item.stockMax + 1e-9) {
          setSaleError(`Stock insuffisant, il reste ${formatQtyFr(item.stockMax)}`);
          return item;
        }
        return buildUpdatedCartItem(item, cleanQty);
      })
    );
  }, [buildUpdatedCartItem]);

  // Saisie manuelle décimale ("0,5" ou "0.5")
  const handleManualQtyChange = useCallback((produitId: string, rawVal: string) => {
    const sanitized = rawVal.replace(/[^0-9.,]/g, '');
    setSaleError(null);
    setCart((prev) =>
      prev.map((item) => {
        if (item.produit_id !== produitId) return item;
        const parsed = parseDecimalInput(sanitized);
        if (sanitized === '' || isNaN(parsed)) {
          return { ...item, qtyInput: sanitized };
        }
        const cleanQty = round2(parsed);
        if (cleanQty <= 0) {
          return { ...item, qtyInput: sanitized };
        }
        if (cleanQty > item.stockMax + 1e-9) {
          setSaleError(`Stock insuffisant, il reste ${formatQtyFr(item.stockMax)}`);
          return { ...item, qtyInput: sanitized, qte: cleanQty };
        }
        return buildUpdatedCartItem(item, cleanQty, sanitized);
      })
    );
  }, [buildUpdatedCartItem]);

  // NÉGOCIATION DE PRIX : autorisée UNIQUEMENT pour Patron ou employé autorisé par Patron
  const handleUpdatePrice = useCallback((produitId: string, newPriceStr: string) => {
    if (!canNegotiate) return;
    const parsed = parseDecimalInput(newPriceStr);
    const rawNewPrice = isNaN(parsed) ? 0 : round2(Math.max(0, parsed));
    setCart((prev) =>
      prev.map((item) => {
        if (item.produit_id === produitId) {
          // Employé (Vendeur, Caissier, Gérant) : interdiction stricte de négocier / baisser un prix fraction fixé
          if (item.isFractionPrice && currentUser.role !== 'patron') {
            return item;
          }
          const minAllowed =
            item.isWholesale && currentUser.role !== 'patron' && Number(item.prix_gros) > 0
              ? round2(Number(item.prix_gros))
              : 0;
          const newPrice = Math.max(minAllowed, rawNewPrice);
          return {
            ...item,
            prix_unitaire_negocie: newPrice,
            sous_total: round2(item.qte * newPrice),
          };
        }
        return item;
      })
    );
  }, [canNegotiate, currentUser.role]);

  const handleRemoveItem = useCallback((produitId: string) => {
    setSaleError(null);
    setCart((prev) => prev.filter((item) => item.produit_id !== produitId));
  }, []);

  // Total général panier mémoïsé (exact, sans arrondi entier)
  const totalGeneral = useMemo(
    () => round2(cart.reduce((sum, item) => sum + item.sous_total, 0)),
    [cart]
  );

  // Génération du Ticket PDF via le modèle partagé unique (src/lib/receiptPdf.ts)
  const generateTicketPDF = (ticketId: string, isCreditSale: boolean, reste: number): { pdfDoc: jsPDF; pdfBlobUrl: string } => {
    const safeReste = isCreditSale ? Math.min(totalGeneral, Math.max(0, reste)) : 0;
    const { pdfDoc, pdfBlobUrl } = generateSaleTicketPDF({
      ticketId,
      nomBoutique: patron.nom_boutique || 'MA BOUTIQUE',
      boutiqueAdresse: patron.adresse,
      boutiqueTelephone: patron.telephone,
      dateIso: new Date().toISOString(),
      sellerLabel: sellerRoleLabel,
      sellerName: currentUser.nom,
      clientNom: clientNom.trim(),
      items: cart.map((item) => ({
        produit_nom: item.produit_nom,
        qte: item.qte,
        prix_unitaire_negocie: item.prix_unitaire_negocie,
        sous_total: item.sous_total,
        isFractionPrice: Boolean(item.isFractionPrice),
      })),
      total: totalGeneral,
      estCredit: isCreditSale,
      montantPaye: isCreditSale ? round2(Math.max(0, totalGeneral - safeReste)) : totalGeneral,
      resteAPayer: safeReste,
    });
    return { pdfDoc, pdfBlobUrl };
  };

  // Validation finale du Panier (Réponse instantanée après réservation atomique du stock + verrou anti-double-clic)
  const handleFinalSale = async (creditMode: boolean) => {
    if (cart.length === 0 || isLoading || saleLockRef.current) return;
    saleLockRef.current = true;

    // Check avant vente : si l'employé est bloqué ou supprimé
    if (currentUser.role !== 'patron') {
      const emp = await db.employes.get(currentUser.id);
      const isBlocked = emp?.is_blocked || emp?.status === 'blocked' || emp?.is_active === false || emp?.is_deleted || emp?.status === 'deleted';
      if (isBlocked) {
        setIsBlockedUser(true);
        speakFrench("Vous êtes bloqué pour le moment. Vente impossible.");
        return;
      }
    }

    setSaleError(null);

    // Vérification stricte des quantités décimales et du stock disponible avant enregistrement
    for (const item of cart) {
      const cleanQty = round2(item.qte);
      if (!Number.isFinite(cleanQty) || cleanQty <= 0) {
        const msg = `Quantité invalide pour ${item.produit_nom}.`;
        setSaleError(msg);
        return;
      }
      const prod = products.find((p) => p.id === item.produit_id);
      const available = round2(Number(prod?.stock_qte ?? item.stockMax) || 0);
      if (cleanQty > available + 1e-9) {
        const msg = `Stock insuffisant, il reste ${formatQtyFr(available)}`;
        setSaleError(msg);
        speakFrench(msg);
        return;
      }
    }

    setIsLoading(true);

    const cartSnapshot = cart.map((item) => {
      const cleanQty = round2(item.qte);
      const pricing = getEffectiveLinePricing(
        {
          prix_vente: item.prix_vente_base,
          seuil_gros: item.seuil_gros,
          prix_gros: item.prix_gros,
          prix_075: item.prix_075,
          prix_05: item.prix_05,
          prix_025: item.prix_025,
        },
        cleanQty
      );

      let finalUnitPrice: number;
      let finalSousTotal: number;

      if (pricing.isFractionPrice) {
        if (currentUser.role !== 'patron') {
          finalUnitPrice = pricing.unitPrice;
          finalSousTotal = pricing.lineTotal;
        } else {
          const isUnmodified = Math.abs(item.prix_unitaire_negocie - pricing.unitPrice) < 0.01;
          finalUnitPrice = isUnmodified ? pricing.unitPrice : item.prix_unitaire_negocie;
          finalSousTotal = isUnmodified ? pricing.lineTotal : round2(cleanQty * finalUnitPrice);
        }
      } else {
        finalUnitPrice = !canNegotiate
          ? pricing.unitPrice
          : pricing.isWholesale && currentUser.role !== 'patron' && Number(item.prix_gros) > 0
          ? Math.max(round2(Number(item.prix_gros)), item.prix_unitaire_negocie)
          : item.prix_unitaire_negocie;
        finalSousTotal = round2(cleanQty * finalUnitPrice);
      }

      return {
        ...item,
        qte: cleanQty,
        isWholesale: pricing.isWholesale,
        isFractionPrice: pricing.isFractionPrice,
        fractionPrice: pricing.fractionPrice,
        fractionLabel: pricing.fractionLabel,
        prix_unitaire_negocie: finalUnitPrice,
        sous_total: finalSousTotal,
      };
    });
    const totalSnapshot = round2(cartSnapshot.reduce((sum, item) => sum + item.sous_total, 0));
    const clientNomSnapshot = clientNom.trim();
    const ticketId = generatePrefixedId('tck');
    const nowIso = new Date().toISOString();
    const rawParsedReste = parseDecimalInput(resteAPayer);
    const parsedReste = creditMode
      ? round2(Math.min(totalSnapshot, Math.max(0, isNaN(rawParsedReste) || rawParsedReste <= 0 ? totalSnapshot : rawParsedReste)))
      : 0;

    // RÈGLE 1 & 3 : patron_id = patron principal (Boutique 1), boutique_id = boutique active (btq_... ou btq_sub_...)
    const activeBoutiqueId = getActiveBoutiqueId(patron);
    const mainPatronId = (await resolveMainPatronId(patron)) || patron.id;
    const isOnlineGlobal = typeof navigator !== 'undefined' && navigator.onLine;

    const reservedStockItems: Array<{ productId: string; qty: number; newStock: number; offlineQueued?: boolean }> = [];

    try {
      // PHASE 1 : RÉSERVATION ATOMIQUE DU STOCK POUR TOUS LES ARTICLES AVANT TOUTE VENTE OU CAISSE
      // Empêche 2 vendeurs simultanés de vendre le dernier article en double
      const confirmedStockMap = new Map<string, { newStock: number; offlineQueued?: boolean }>();
      for (const item of cartSnapshot) {
        const resStock = await atomicDecrementProductStock({
          productId: item.produit_id,
          boutiqueId: activeBoutiqueId,
          qty: item.qte,
          productName: item.produit_nom,
        });

        if (!resStock.success) {
          for (const prev of reservedStockItems) {
            await restoreProductStock({
              productId: prev.productId,
              boutiqueId: activeBoutiqueId,
              qty: prev.qty,
            });
          }
          const errMsg = resStock.error || `Stock insuffisant pour ${item.produit_nom}.`;
          setSaleError(errMsg);
          speakFrench(errMsg);
          try {
            onSaleCompleted();
          } catch {}
          return;
        }

        const confirmedNewStock = typeof resStock.newStock === 'number'
          ? round2(resStock.newStock)
          : round2(Math.max(0, (Number(products.find((p) => p.id === item.produit_id)?.stock_qte) || 0) - item.qte));

        reservedStockItems.push({
          productId: item.produit_id,
          qty: item.qte,
          newStock: confirmedNewStock,
          offlineQueued: resStock.offlineQueued,
        });
        confirmedStockMap.set(item.produit_id, {
          newStock: confirmedNewStock,
          offlineQueued: resStock.offlineQueued,
        });
      }

      // PHASE 2 : Préparer les enregistrements & écrire IMMÉDIATEMENT dans le cache local Dexie
      let firstVenteId = '';
      let remainingCreditToAssign = parsedReste;
      const preparedSales: Array<{
        venteId: string;
        saleRecord: any;
        rowVente: any;
        rowTransaction: any;
        produitId: string;
        newStock: number;
        offlineQueued?: boolean;
      }> = [];

      for (let idx = 0; idx < cartSnapshot.length; idx++) {
        const item = cartSnapshot[idx];
        const venteId = generatePrefixedId('vte');
        if (!firstVenteId) firstVenteId = venteId;

        const itemReste = creditMode
          ? (cartSnapshot.length === 1
              ? parsedReste
              : Math.min(item.sous_total, Math.max(0, remainingCreditToAssign)))
          : 0;
        if (creditMode) {
          remainingCreditToAssign = Math.max(0, remainingCreditToAssign - itemReste);
        }

        const resolvedClient = clientNomSnapshot || (creditMode ? 'Sans nom' : 'Client Comptant');
        const stockMeta = confirmedStockMap.get(item.produit_id);
        const currentProd = products.find((p) => p.id === item.produit_id);
        const newStock = stockMeta?.newStock ?? round2(Math.max(0, (Number(currentProd?.stock_qte) || 0) - item.qte));

        const saleRecord = {
          id: venteId,
          ticket_id: ticketId,
          patron_id: mainPatronId,
          boutique_id: activeBoutiqueId,
          produit_id: item.produit_id,
          produit_nom: item.produit_nom,
          qte: item.qte,
          montant_total: item.sous_total,
          client_nom: resolvedClient,
          est_credit: creditMode,
          reste_a_payer: itemReste,
          status: 'active' as const,
          is_deleted: false,
          vendu_par_id: currentUser.id,
          employee_id: currentUser.role === 'patron' ? null : currentUser.id,
          vendu_par_nom: currentUser.nom,
          vendu_par_genre: currentUser.genre,
          date: nowIso,
          synced: isOnlineGlobal,
          items: cartSnapshot,
        };

        const rowVente = {
          id: venteId,
          ticket_id: ticketId,
          patron_id: mainPatronId,
          boutique_id: activeBoutiqueId,
          produit_id: item.produit_id,
          produit_nom: item.produit_nom,
          qte: item.qte,
          montant_total: item.sous_total,
          client_nom: resolvedClient,
          est_credit: creditMode,
          reste_a_payer: itemReste,
          status: 'active',
          is_deleted: false,
          vendu_par_id: currentUser.id,
          employee_id: currentUser.role === 'patron' ? null : currentUser.id,
          vendu_par_nom: currentUser.nom,
          vendu_par_genre: currentUser.genre,
          date: nowIso,
          synced: isOnlineGlobal,
        };

        const rowTransaction = {
          id: venteId,
          ticket_id: ticketId,
          patron_id: mainPatronId,
          boutique_id: activeBoutiqueId,
          produit_id: item.produit_id,
          produit_nom: item.produit_nom,
          qte: item.qte,
          quantite: item.qte,
          montant: item.sous_total,
          montant_total: item.sous_total,
          client_nom: resolvedClient,
          est_credit: creditMode,
          reste_a_payer: itemReste,
          type: 'vente',
          status: 'active',
          is_deleted: false,
          vendu_par_nom: currentUser.nom,
          date: nowIso,
        };

        preparedSales.push({
          venteId,
          saleRecord,
          rowVente,
          rowTransaction,
          produitId: item.produit_id,
          newStock,
          offlineQueued: stockMeta?.offlineQueued,
        });
      }

      // Écriture locale Dexie immédiate pour toutes les lignes + stock local
      await Promise.all([
        db.ventes.bulkPut(preparedSales.map((s) => s.saleRecord)),
        ...preparedSales.map((s) => db.produits.update(s.produitId, { stock_qte: s.newStock })),
      ]);

      // Crédit local Dexie immédiat si besoin
      let preparedCredit: { creditId: string; creditRecord: Credit; payload: any } | null = null;
      if (creditMode && parsedReste > 0) {
        const creditId = (cartSnapshot.length === 1 && firstVenteId) ? firstVenteId : ticketId;
        const montantPayeInitial = Math.max(0, totalSnapshot - parsedReste);
        const supabaseCreditPayload = buildCreditSupabasePayload({
          id: creditId,
          patron_id: mainPatronId,
          boutique_id: activeBoutiqueId,
          client_nom: clientNomSnapshot || 'Sans nom',
          montant_total: totalSnapshot,
          montant_paye: montantPayeInitial,
          reste_a_payer: parsedReste,
          dernier_paiement: nowIso,
        });
        const creditRecord: Credit = {
          id: creditId,
          sale_id: cartSnapshot.length === 1 ? firstVenteId : ticketId,
          patron_id: mainPatronId,
          boutique_id: activeBoutiqueId,
          client_nom: clientNomSnapshot || 'Sans nom',
          montant_initial: totalSnapshot,
          montant_total: totalSnapshot,
          montant_paye: montantPayeInitial,
          reste_a_payer: parsedReste,
          telephone: '',
          dernier_paiement: nowIso,
          status: 'en_cours',
          statut: 'en_cours',
          synced: isOnlineGlobal,
        };
        await db.credits.put(creditRecord);
        preparedCredit = { creditId, creditRecord, payload: supabaseCreditPayload };
      }

      // Solde local Dexie optimiste immédiat pour cette boutique uniquement
      const montantEntreEnCaisse = creditMode ? round2(Math.max(0, totalSnapshot - parsedReste)) : totalSnapshot;
      if (montantEntreEnCaisse > 0) {
        const optimisticSolde = round2((Number(patron.solde) || 0) + montantEntreEnCaisse);
        patron.solde = optimisticSolde;
        try {
          await db.patrons.update(activeBoutiqueId, { solde: optimisticSolde });
          if (patron.id !== activeBoutiqueId) {
            await db.patrons.update(patron.id, { solde: optimisticSolde });
          }
        } catch {}
      }

      // PHASE 3 : RETOUR UTILISATEUR INSTANTANÉ (Ticket PDF + Voix + Libération bouton)
      const { pdfDoc, pdfBlobUrl } = generateTicketPDF(ticketId, creditMode, parsedReste);
      setGeneratedTicket({
        ticketId,
        pdfDoc,
        pdfBlobUrl,
        clientNom: clientNomSnapshot || (creditMode ? 'Client Crédit' : 'Client Comptant'),
        total: totalSnapshot,
        items: cartSnapshot,
        dateStr: new Date().toLocaleDateString('fr-FR'),
        estCredit: creditMode,
        reste: parsedReste,
      });
      setIsLoading(false);

      const messageVocal = creditMode
        ? `Vente à crédit enregistrée pour un total de ${totalSnapshot.toLocaleString('fr-FR')} francs. Ticket PDF prêt !`
        : `Vente comptant de ${totalSnapshot.toLocaleString('fr-FR')} francs enregistrée avec succès. Ticket PDF prêt !`;
      speakFrench(messageVocal);

      // PHASE 4 : SYNCHRONISATION DISTANTE SUPABASE PARALLÈLE EN ARRIÈRE-PLAN (sans bloquer la caisse)
      void (async () => {
        try {
          if (isOnlineGlobal) {
            await ensurePatronExistsInSupabase(mainPatronId, patron);
          }

          await Promise.all(
            preparedSales.map(async (s) => {
              let onlineSaved = false;
              if (isOnlineGlobal) {
                try {
                  const [txAttempt, vAttempt] = await Promise.all([
                    (async () => {
                      let resTx: any = await supabase.from('transactions').upsert(s.rowTransaction, { onConflict: 'id' });
                      if (resTx?.error && (resTx.error.code === 'PGRST204' || resTx.error.code === '42703' || String(resTx.error.message || '').includes('reste_a_payer'))) {
                        const fallbackTx: any = { ...s.rowTransaction };
                        delete fallbackTx.reste_a_payer;
                        resTx = await supabase.from('transactions').upsert(fallbackTx, { onConflict: 'id' });
                      }
                      return resTx;
                    })(),
                    (async () => {
                      const resV = await supabase.from('ventes').upsert(s.rowVente, { onConflict: 'id' });
                      if (resV?.error && (resV.error.code === 'PGRST204' || resV.error.code === '42703')) {
                        const fallbackVente: any = { ...s.rowVente };
                        delete fallbackVente.employee_id;
                        return await supabase.from('ventes').upsert(fallbackVente, { onConflict: 'id' });
                      }
                      return resV;
                    })(),
                  ]);
                  const isTxSuccess = !txAttempt?.error || txAttempt?.status === 409 || txAttempt?.error?.code === '23505';
                  const isVSuccess = !vAttempt?.error || vAttempt?.status === 409 || vAttempt?.error?.code === '23505';
                  if (isTxSuccess && isVSuccess) {
                    onlineSaved = true;
                  }
                } catch (ventErr) {
                  console.warn('[VendreScreen] Note insertion vente transactions Supabase:', ventErr);
                }
              }

              if (!onlineSaved) {
                await db.ventes.update(s.venteId, { synced: false });
                await queueSyncItem('ventes', 'insert', s.venteId, s.rowVente);
                await queueSyncItem('transactions', 'insert', s.venteId, s.rowTransaction);
                if (s.offlineQueued || !isOnlineGlobal) {
                  await queueSyncItem('produits', 'update', s.produitId, { stock_qte: s.newStock });
                }
              } else {
                await db.ventes.update(s.venteId, { synced: true });
              }
            })
          );

          const postWriteTasks: Promise<any>[] = [];

          if (preparedCredit) {
            postWriteTasks.push(
              (async () => {
                let creditOnlineSaved = false;
                if (isOnlineGlobal) {
                  try {
                    const resCred: any = await supabase
                      .from('credits')
                      .upsert(preparedCredit.payload, { onConflict: 'id' });
                    if (!resCred?.error || resCred?.status === 409 || resCred?.error?.code === '23505') {
                      creditOnlineSaved = true;
                    }
                  } catch (cErr) {
                    console.warn('[VendreScreen] Note crédit Supabase:', cErr);
                  }
                }
                if (!creditOnlineSaved) {
                  await db.credits.update(preparedCredit.creditId, { synced: false });
                  await queueSyncItem('credits', 'insert', preparedCredit.creditId, preparedCredit.payload);
                } else {
                  await db.credits.update(preparedCredit.creditId, { synced: true });
                }
              })()
            );
          }

          if (montantEntreEnCaisse > 0 && isOnlineGlobal) {
            postWriteTasks.push(
              (async () => {
                try {
                  const { data: btqData } = await supabase
                    .from('boutiques')
                    .select('solde')
                    .eq('id', activeBoutiqueId)
                    .maybeSingle();
                  let currentSolde = btqData?.solde !== null && btqData?.solde !== undefined && !isNaN(Number(btqData.solde))
                    ? Number(btqData.solde)
                    : NaN;
                  if (isNaN(currentSolde)) {
                    const { data: pData } = await supabase
                      .from('patrons')
                      .select('solde')
                      .eq('id', activeBoutiqueId)
                      .maybeSingle();
                    currentSolde = pData?.solde !== null && pData?.solde !== undefined && !isNaN(Number(pData.solde))
                      ? Number(pData.solde)
                      : 0;
                  }
                  const finalNewSolde = currentSolde + montantEntreEnCaisse;
                  await Promise.all([
                    supabase.from('boutiques').update({ solde: finalNewSolde }).eq('id', activeBoutiqueId),
                    supabase.from('patrons').update({ solde: finalNewSolde }).eq('id', activeBoutiqueId),
                  ]);
                  patron.solde = finalNewSolde;
                  await db.patrons.update(activeBoutiqueId, { solde: finalNewSolde });
                  if (patron.id !== activeBoutiqueId) {
                    await db.patrons.update(patron.id, { solde: finalNewSolde });
                  }
                } catch (sErr) {
                  console.warn('[VendreScreen] Note mise à jour solde caisse Supabase:', sErr);
                }
              })()
            );
          }

          const saleDescription = cartSnapshot.length === 1
            ? `Vente ${formatQtyFr(cartSnapshot[0].qte)}x ${cartSnapshot[0].produit_nom} à ${formatMontantExactFr(cartSnapshot[0].sous_total)}F par ${currentUser.role === 'patron' ? 'Patron' : (currentUser.prenom || currentUser.nom)}`
            : `Vente panier (${cartSnapshot.map((c) => `${formatQtyFr(c.qte)}x ${c.produit_nom}`).join(', ')}) total ${formatMontantExactFr(totalSnapshot)}F par ${currentUser.role === 'patron' ? 'Patron' : (currentUser.prenom || currentUser.nom)}`;

          postWriteTasks.push(
            logAction({
              patron_id: mainPatronId,
              boutique_id: activeBoutiqueId,
              user_id: currentUser.id,
              employe_id: currentUser.role === 'patron' ? null : currentUser.id,
              employe_nom: currentUser.role === 'patron' ? undefined : (currentUser.prenom || currentUser.nom),
              action_type: 'vente',
              description: saleDescription,
              montant: totalSnapshot,
              ticket_id: ticketId,
            }).catch(console.error)
          );

          logAuditEvent({
            boutique_id: activeBoutiqueId,
            patron_id: mainPatronId,
            employe_id: currentUser.role === 'patron' ? null : currentUser.id,
            employe_nom: currentUser.prenom || currentUser.nom,
            employe_role: currentUser.role,
            action: 'vente_creee',
            details: saleDescription,
            montant: totalSnapshot,
          });

          await Promise.allSettled(postWriteTasks);
          if (onSilentRefresh) {
            onSilentRefresh();
          } else {
            onSaleCompleted();
          }
        } catch (bgErr) {
          console.warn('[VendreScreen] Erreur sync arrière-plan vente:', bgErr);
        }
      })();
    } catch (err) {
      console.error('Erreur vente panier:', err);
      speakFrench('Erreur lors de la vente.');
      setSaleError("Erreur lors de l'enregistrement de la vente. Veuillez réessayer.");
    } finally {
      saleLockRef.current = false;
      setIsLoading(false);
    }
  };

  const handleDownloadPDF = () => {
    if (generatedTicket) {
      generatedTicket.pdfDoc.save(`Ticket-${generatedTicket.ticketId}.pdf`);
    }
  };

  const handleShareWhatsAppTicket = () => {
    if (!generatedTicket) return;
    const itemsSummary = generatedTicket.items
      .map((it) => `• ${formatQtyFr(it.qte)}x ${it.produit_nom} = ${formatMontantExactFr(it.sous_total)} F`)
      .join('\n');

    const msg = encodeURIComponent(
      `🧾 *TICKET DE CAISSE - ${patron.nom_boutique}*\n` +
      `Ticket N°: ${generatedTicket.ticketId}\n` +
      `Client: ${generatedTicket.clientNom}\n` +
      `${sellerRoleLabel}: ${currentUser.nom}\n\n` +
      `*Détails articles:*\n${itemsSummary}\n\n` +
      `*TOTAL:* ${formatMontantExactFr(generatedTicket.total)} F CFA\n` +
      (generatedTicket.estCredit ? `⚠️ Crédit restant: ${formatMontantExactFr(generatedTicket.reste)} F\n` : `✅ Payé comptant\n`) +
      `\nMerci pour votre fidélité !`
    );

    window.open(`https://api.whatsapp.com/send?text=${msg}`, '_blank');
  };

  return (
    <div className="space-y-6 pb-28 select-none relative pt-2">
      {/* CORRECTION 3: Bouton Retour tactile mobile responsive */}
      <BoutonRetour onBack={onBack} />

      {/* Message en haut rouge discret si l'employé est bloqué */}
      {isBlockedUser && (
        <div className="p-2.5 px-4 rounded-2xl bg-red-600 text-white font-bold text-xs sm:text-sm flex items-center justify-between shadow-md border border-red-400 animate-in fade-in">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>Vous êtes bloqué pour le moment</span>
          </div>
          <span className="text-[10px] bg-red-700/80 px-2 py-0.5 rounded-full font-black">
            Vente interdite
          </span>
        </div>
      )}

      {/* Alerte Stock insuffisant / vente concurrente refusée */}
      {saleError && (
        <div className="p-3.5 px-4 rounded-2xl bg-red-50 text-red-800 font-bold text-xs sm:text-sm flex items-center justify-between gap-2 shadow-sm border-2 border-red-300 animate-in fade-in">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0" />
            <span>{saleError}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaleError(null)}
            className="text-xs font-black text-red-700 underline flex-shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between pl-14 sm:pl-0">
        <button
          type="button"
          onClick={onBack}
          className="hidden sm:inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Retour</span>
        </button>

        <h2 className="text-xl sm:text-2xl font-black text-gray-900">
          VENTE MULTI-ARTICLES (PANIER)
        </h2>
      </div>

      {/* MODAL DU TICKET PDF SUCCÈS CORRECTION 7 */}
      {generatedTicket && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl border-4 border-[#00B894] text-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center shadow">
              <Check className="w-9 h-9 stroke-[3]" />
            </div>

            <h3 className="text-2xl font-black text-gray-900">
              VENTE ENREGISTRÉE !
            </h3>
            <p className="text-sm font-bold text-gray-500">
              Ticket N° <span className="font-mono text-gray-900">{generatedTicket.ticketId}</span>
            </p>

            <div className="p-4 rounded-2xl bg-gray-50 border border-gray-200 text-left space-y-1">
              <div className="flex justify-between font-bold text-sm text-gray-600">
                <span>Total réglé :</span>
                <span className="font-black text-gray-900 text-base">
                  {formatMontantExactFr(generatedTicket.total)} F CFA
                </span>
              </div>
              <div className="flex justify-between font-bold text-xs text-gray-500">
                <span>Articles :</span>
                <span>{generatedTicket.items.length} article(s)</span>
              </div>
              <div className="flex justify-between font-bold text-xs text-gray-500">
                <span>Client :</span>
                <span>{generatedTicket.clientNom}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  const safeReste = generatedTicket.estCredit
                    ? Math.min(generatedTicket.total, Math.max(0, generatedTicket.reste))
                    : 0;
                  setReceiptModalData({
                    ticketId: generatedTicket.ticketId,
                    nomBoutique: patron.nom_boutique || 'MA BOUTIQUE',
                    boutiqueAdresse: patron.adresse,
                    boutiqueTelephone: patron.telephone,
                    dateIso: new Date().toISOString(),
                    sellerLabel: sellerRoleLabel,
                    sellerName: currentUser.nom,
                    clientNom: generatedTicket.clientNom,
                    items: generatedTicket.items.map((it) => ({
                      produit_nom: it.produit_nom,
                      qte: it.qte,
                      prix_unitaire_negocie: it.prix_unitaire_negocie,
                      sous_total: it.sous_total,
                      isFractionPrice: Boolean(it.isFractionPrice),
                    })),
                    total: generatedTicket.total,
                    estCredit: generatedTicket.estCredit,
                    montantPaye: round2(Math.max(0, generatedTicket.total - safeReste)),
                    resteAPayer: safeReste,
                  });
                }}
                className="min-h-[60px] p-3 rounded-2xl bg-[#0984E3] hover:bg-blue-600 active:scale-95 text-white font-black text-sm flex items-center justify-center gap-2 shadow"
              >
                <Printer className="w-5 h-5 stroke-[2.5]" />
                <span>IMPRIMER / FACTURE / PDF</span>
              </button>

              <button
                type="button"
                onClick={handleShareWhatsAppTicket}
                className="min-h-[60px] p-3 rounded-2xl bg-[#25D366] hover:bg-emerald-600 active:scale-95 text-white font-black text-sm flex items-center justify-center gap-2 shadow"
              >
                <Share2 className="w-5 h-5 stroke-[2.5]" />
                <span>PARTAGER REÇU WHATSAPP</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setGeneratedTicket(null);
                setCart([]);
                setClientNom('');
                onSaleCompleted();
              }}
              className="w-full min-h-[60px] rounded-2xl bg-[#00B894] hover:bg-emerald-600 text-white font-black text-lg flex items-center justify-center gap-2 shadow-md transition"
            >
              <ShoppingCart className="w-6 h-6" />
              <span>NOUVELLE VENTE</span>
            </button>
          </div>
        </div>
      )}

      {/* CORRECTION 4: MESSAGE VIDE VERT + REDIRECTION VERS STOCK */}
      {boutiqueProducts.length === 0 ? (
        <div className="min-h-[55vh] flex flex-col items-center justify-center text-center p-6 sm:p-12 bg-emerald-50/50 border-2 border-dashed border-emerald-300 rounded-3xl my-6 animate-in fade-in">
          {currentUser.role === 'patron' && onGoToStock ? (
            <button
              type="button"
              onClick={onGoToStock}
              className="text-xl sm:text-2xl md:text-3xl font-black text-[#10B981] hover:underline cursor-pointer transition p-4 max-w-2xl leading-relaxed focus:outline-none"
            >
              📦 Aucun article en stock. Cliquez ici pour enregistrer vos articles dans Stock →
            </button>
          ) : (
            <p className="text-lg sm:text-2xl font-black text-[#10B981] p-4 max-w-2xl leading-relaxed">
              📦 Aucun article en stock pour le moment. Demandez au Patron d'ajouter les articles.
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* COLONNE GAUCHE (7 cols) : GRILLE DES PRODUITS */}
        <div className="lg:col-span-7 space-y-4">
          {/* MODIF 4 & CORRECTION 4: BARRE DE RECHERCHE + MICRO VOCAL PRO + ICÔNE DISCRÈTE SCAN */}
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <VocalInput
                  value={searchQuery}
                  onChange={setSearchQuery}
                  onResult={handleVoiceSearchResult}
                  isPro={isBoutiquePro(patron)}
                  onUpgradeRequired={() => {
                    if (onOpenSubscriptionModal) {
                      onOpenSubscriptionModal('pro', "La reconnaissance vocale est réservée à l'offre Boutique Pro");
                    }
                  }}
                  placeholder="🔍 Recherche un article ou touche le micro..."
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setUnknownBarcode(null);
                  setScannerOpen(true);
                }}
                title="Scanner un code-barres"
                aria-label="Scanner un code-barres"
                className="w-11 h-11 rounded-2xl bg-gray-100 hover:bg-gray-200 border border-gray-300 text-gray-700 flex items-center justify-center shrink-0 transition cursor-pointer"
              >
                <ScanBarcode className="w-5 h-5" />
              </button>
            </div>
            {unknownBarcode && (
              <div className="p-2.5 px-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center justify-between gap-2">
                <span>
                  Ce produit n'existe pas encore (code : <span className="font-mono">{unknownBarcode}</span>).
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {onGoToStock && (currentUser.role === 'patron' || currentUser.role === 'gerant') && (
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          sessionStorage.setItem('efa_pending_barcode', unknownBarcode);
                        } catch {}
                        setUnknownBarcode(null);
                        onGoToStock();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-black"
                    >
                      L'enregistrer
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setUnknownBarcode(null)}
                    className="underline font-black"
                  >
                    OK
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between">
            <label className="text-base font-black text-gray-800">
              1. Touche un article pour l'ajouter au panier :
            </label>
            <span className="text-xs font-bold text-gray-400">
              {filteredProducts.length} sur {boutiqueProducts.length} produit(s)
            </span>
          </div>

          {filteredProducts.length === 0 ? (
            <div className="p-8 text-center bg-gray-50 border-2 border-dashed border-gray-300 rounded-3xl space-y-3">
              <p className="text-base font-black text-gray-600">
                Aucun produit ne correspond à « {searchQuery} »
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="px-4 py-2 bg-purple-100 hover:bg-purple-200 text-[#6C5CE7] font-black rounded-xl text-sm transition"
              >
                Effacer la recherche
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {displayedProducts.map((prod) => (
                  <VendreProductTile
                    key={prod.id}
                    prod={prod}
                    onAdd={handleAddToCart}
                  />
                ))}
              </div>
              {visibleCount < filteredProducts.length && (
                <div ref={loadMoreRef} className="pt-2 flex justify-center">
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleCount((prev) =>
                        Math.min(filteredProducts.length, prev + VENDRE_PAGE_SIZE)
                      )
                    }
                    className="px-5 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-800 font-black text-xs sm:text-sm border border-gray-200 transition cursor-pointer"
                  >
                    Afficher plus ({filteredProducts.length - visibleCount} restant(s))
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* COLONNE DROITE (5 cols) : PANIER DÉTAILLÉ + NÉGOCIATION + TICKET */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white rounded-3xl p-5 border-2 border-gray-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-6 h-6 text-[#6C5CE7]" />
                <h3 className="text-xl font-black text-gray-900">
                  PANIER EN COURS
                </h3>
              </div>
              <span className="text-xs font-black px-2.5 py-1 rounded-full bg-purple-100 text-[#6C5CE7]">
                {cart.length} ligne(s)
              </span>
            </div>

            {/* Liste des articles du panier */}
            {cart.length === 0 ? (
              <div className="text-center py-10 font-bold text-gray-400">
                <ShoppingBag className="w-12 h-12 mx-auto text-gray-300 mb-2" />
                <p>Le panier est vide.</p>
                <p className="text-xs text-gray-400 mt-1">Touche un article à gauche pour l'ajouter.</p>
              </div>
            ) : (
              <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                {cart.map((item) => (
                  <div
                    key={item.produit_id}
                    className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <h5 className="font-black text-base text-gray-900 line-clamp-1">
                          {item.produit_nom}
                        </h5>
                        {item.isWholesale && (
                          <span className="inline-block text-[10px] font-black text-[#6C5CE7] bg-purple-100 px-2 py-0.5 rounded-full mt-0.5">
                            Prix de gros appliqué
                          </span>
                        )}
                        {item.isFractionPrice && (
                          <span className="inline-block text-[10px] font-black text-amber-800 bg-amber-100 px-2 py-0.5 rounded-full mt-0.5">
                            Prix {item.fractionLabel} fixé : {formatMontantExactFr(item.fractionPrice ?? item.sous_total)} F
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(item.produit_id)}
                        className="p-1 text-red-500 hover:bg-red-50 rounded-lg transition shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Quantité décimale (-/saisie/+) et Prix unitaire (fixe ou négociable selon autorisation) */}
                    <div className="grid grid-cols-2 gap-2 items-center">
                      {/* Contrôle quantité */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleUpdateQty(item.produit_id, -1)}
                          className="w-7 h-8 rounded-xl bg-gray-200 hover:bg-gray-300 flex items-center justify-center font-black shrink-0"
                        >
                          <Minus className="w-3.5 h-3.5 stroke-[3]" />
                        </button>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={item.qtyInput !== undefined ? item.qtyInput : formatQtyFr(item.qte)}
                          onChange={(e) => handleManualQtyChange(item.produit_id, e.target.value)}
                          onBlur={() => {
                            const parsed = parseDecimalInput(item.qtyInput ?? '');
                            if (isNaN(parsed) || parsed <= 0) {
                              handleSetQuickQty(item.produit_id, item.stockMax >= 1 ? 1 : item.stockMax);
                            }
                          }}
                          className="w-12 text-center py-1 px-1 rounded-xl border border-gray-300 font-black text-sm bg-white text-gray-900 focus:outline-none focus:border-[#6C5CE7]"
                          title="Quantité (ex : 0,5)"
                        />
                        <button
                          type="button"
                          onClick={() => handleUpdateQty(item.produit_id, 1)}
                          className="w-7 h-8 rounded-xl bg-gray-200 hover:bg-gray-300 flex items-center justify-center font-black shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5 stroke-[3]" />
                        </button>
                      </div>

                      {/* PRIX UNITAIRE : éditable uniquement si Patron ou employé autorisé (verrouillé si prix fraction fixé pour employé) */}
                      <div>
                        {item.isFractionPrice && currentUser.role !== 'patron' ? (
                          <div
                            className="w-full text-right py-1 px-2 rounded-xl border border-amber-300 font-black text-xs bg-amber-50 text-amber-900"
                            title="Prix par fraction fixé (non négociable)"
                          >
                            {formatMontantExactFr(item.fractionPrice ?? item.sous_total)} F (fixe)
                          </div>
                        ) : canNegotiate ? (
                          <div className="relative">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={item.prix_unitaire_negocie}
                              onChange={(e) => handleUpdatePrice(item.produit_id, e.target.value)}
                              className="w-full text-right pr-6 py-1 px-2 rounded-xl border border-gray-300 font-black text-sm bg-white text-gray-900 focus:outline-none focus:border-[#6C5CE7]"
                              title="Prix unitaire négocié"
                            />
                            <span className="absolute right-2 top-1.5 text-xs font-bold text-gray-400">
                              F
                            </span>
                          </div>
                        ) : (
                          <div className="w-full text-right py-1 px-2 rounded-xl border border-gray-200 font-black text-sm bg-gray-100 text-gray-700">
                            {formatMontantExactFr(item.prix_unitaire_negocie)} F
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Boutons rapides quantités décimales */}
                    <div className="flex items-center gap-1.5">
                      {QUICK_QTYS.map((q) => {
                        const isActive = Math.abs(item.qte - q) < 1e-6;
                        return (
                          <button
                            key={q}
                            type="button"
                            onClick={() => handleSetQuickQty(item.produit_id, q)}
                            className={`flex-1 py-1 rounded-lg text-xs font-black border transition ${
                              isActive
                                ? 'bg-[#6C5CE7] text-white border-[#6C5CE7]'
                                : 'bg-white text-gray-700 border-gray-300 hover:border-[#6C5CE7]'
                            }`}
                          >
                            {formatQtyFr(q)}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex justify-between text-xs font-bold text-gray-500 pt-1 border-t border-gray-200/60">
                      <span>
                        {item.isFractionPrice
                          ? `Sous-total (${formatQtyFr(item.qte)}) :`
                          : `Sous-total (${formatQtyFr(item.qte)} x ${formatMontantExactFr(item.prix_unitaire_negocie)} F) :`}
                      </span>
                      <span className="font-black text-[#00B894] text-sm">
                        {formatMontantExactFr(item.sous_total)} F
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* UN SEUL CHAMP CLIENT NOM POUR TOUT LE PANIER */}
            <div>
              <label className="block text-xs font-black uppercase text-gray-500 mb-1 flex items-center gap-1">
                <User className="w-3.5 h-3.5" />
                <span>Client (recommandé si crédit) :</span>
              </label>
              <input
                type="text"
                placeholder="Ex : Koffi, Akossiwa, Maman Kodjo..."
                value={clientNom}
                onChange={(e) => setClientNom(e.target.value)}
                className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-200 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
              />
            </div>

            {/* Mode crédit : Reste à payer */}
            {estCredit && (
              <div className="p-3 rounded-2xl bg-orange-50 border border-orange-300 space-y-2 animate-in fade-in">
                <label className="block text-xs font-black uppercase text-orange-800">
                  Reste à payer (F CFA) :
                </label>
                <input
                  type="number"
                  placeholder={`Montant restant (défaut : ${totalGeneral} F)`}
                  value={resteAPayer}
                  onChange={(e) => setResteAPayer(e.target.value)}
                  className="w-full text-lg font-black p-2.5 rounded-xl border border-orange-300 bg-white text-orange-950"
                />
              </div>
            )}

            {/* TOTAL GÉNÉRAL DU PANIER */}
            <div className="p-4 rounded-2xl bg-gray-100 flex items-center justify-between">
              <span className="text-base font-black text-gray-700">TOTAL PANIER :</span>
              <span className="text-2xl sm:text-3xl font-black text-gray-900">
                {formatMontantExactFr(totalGeneral)} F CFA
              </span>
            </div>

            {/* LES 2 BOUTONS FINAUX GÉANTS */}
            <div className="grid grid-cols-1 gap-3 pt-2">
              <button
                type="button"
                disabled={isLoading || cart.length === 0 || isBlockedUser}
                onClick={() => handleFinalSale(false)}
                className="min-h-[80px] p-4 rounded-2xl bg-[#00B894] hover:bg-emerald-600 active:scale-95 text-white font-black text-xl flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition disabled:opacity-50"
              >
                {isLoading ? (
                  <Loader2 className="w-7 h-7 animate-spin" />
                ) : (
                  <Check className="w-7 h-7 stroke-[3]" />
                )}
                <span>
                  {isBlockedUser
                    ? 'COMPTE BLOQUÉ (VENTE IMPOSSIBLE)'
                    : isLoading
                    ? 'Enregistrement...'
                    : 'VENDRE COMPTANT'}
                </span>
              </button>

              <button
                type="button"
                disabled={isLoading || cart.length === 0 || isBlockedUser}
                onClick={() => {
                  if (!estCredit) {
                    setEstCredit(true);
                  } else {
                    handleFinalSale(true);
                  }
                }}
                className="min-h-[80px] p-4 rounded-2xl bg-[#E17055] hover:bg-orange-600 active:scale-95 text-white font-black text-xl flex items-center justify-center gap-2 shadow-lg shadow-orange-500/25 transition disabled:opacity-50"
              >
                {isLoading ? (
                  <Loader2 className="w-7 h-7 animate-spin" />
                ) : (
                  <CreditCard className="w-7 h-7 stroke-[2.5]" />
                )}
                <span>
                  {isBlockedUser
                    ? 'COMPTE BLOQUÉ'
                    : isLoading
                    ? 'Enregistrement...'
                    : estCredit
                    ? 'VALIDER VENTE CRÉDIT'
                    : 'VENDRE À CRÉDIT'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    )}

    <BarcodeScannerModal
      open={scannerOpen}
      title="Scanner un produit"
      placeholder="Saisir le code-barres..."
      onClose={() => setScannerOpen(false)}
      onDetected={handleBarcodeDetected}
    />

    <ReceiptActionModal
      open={receiptModalData !== null}
      data={receiptModalData}
      onClose={() => setReceiptModalData(null)}
    />
  </div>
);
};
