import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  Pencil,
  Plus,
  Minus,
  Trash2,
  Package,
  AlertTriangle,
  Check,
  Camera,
  Image as ImageIcon,
  Sparkles,
  TrendingUp,
  Tag,
  DollarSign,
  Layers,
  BellRing,
  Lock,
  SlidersHorizontal,
  PackagePlus,
  Calculator,
  BookMarked,
  Store,
  Archive,
  Search,
  ScanBarcode,
  Loader2,
} from 'lucide-react';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { findProductByBarcode, normalizeBarcode, useHardwareBarcodeScanner } from '../lib/barcode';
import type { Patron, Produit } from '../lib/types';
import { db } from '../lib/db';
import { queueSyncItem } from '../lib/sync';
import { speakFrench } from '../lib/speech';
import { logAction } from '../lib/historique';
import { logAuditEvent } from '../lib/auditLogs';
import {
  formatQtyFr,
  formatMontantExactFr,
  parseDecimalInput,
  round2,
  normalizeOptionalPositivePrice,
  buildFractionPriceAuditChanges,
} from '../lib/accord';
import {
  canAddArticle,
  getArticleLimitInfo,
  checkCanAddProduct,
  getLimites,
  getTotalProductsCountByPatron,
  getArticleLimitMessage,
} from '../lib/checkLimits';
import {
  isProActive,
  getMainStoreId,
} from '../lib/mesBoutiques';
import { BoutonRetour } from './BoutonRetour';
import { NouvelArrivageModal } from './NouvelArrivageModal';
import { PrixCalculatriceModal } from './PrixCalculatriceModal';
import { FournisseursScreen } from './FournisseursScreen';
import {
  isProductEnMagasin,
  filterProductsForStock,
  type StockVisibilityFilter,
} from '../lib/fournisseurs';
import { deleteProductWithStorageCleanup } from '../lib/productDelete';
import { checkProductQuota, uploadProductImage } from '../lib/productStorage';
import { normalizePlanForCompression, type ProductPlan } from '../lib/productCompressor';
import { supabase } from '../lib/supabase';
import { upsertProduitSafely } from '../lib/supabaseHelper';
import { getOptimizedProductImageUrl } from '../lib/imageUtils';
import {
  takePhotoFromCamera,
  pickPhotoFromGallery,
  pickPhotoInApp,
  persistFormState,
  restoreFormState,
  clearFormState,
} from '../lib/camera';

const STOCK_PAGE_SIZE = 30;
const stockFetchCache = new Map<string, number>();

interface StockProductCardProps {
  p: Produit;
  isBas: boolean;
  onEdit: (p: Produit) => void;
  onAdjustQte: (p: Produit, delta: number) => void;
  onPutInBoutique: (p: Produit) => void;
}

const StockProductCard = React.memo<StockProductCardProps>(({ p, isBas, onEdit, onAdjustQte, onPutInBoutique }) => {
  const marge = p.prix_vente - p.prix_achat;
  const imgSrc = getOptimizedProductImageUrl(p.photo_url, 360);
  const enMagasin = isProductEnMagasin(p);

  return (
    <div
      className={`bg-white rounded-3xl border-2 overflow-hidden shadow-sm hover:shadow-md transition flex flex-col justify-between ${
        isBas
          ? 'border-red-400 ring-2 ring-red-100'
          : 'border-gray-200'
      }`}
    >
      {/* Conteneur Image avec bouton Modifier rouge #EF4444 */}
      <div className="relative w-full aspect-square bg-gray-100 overflow-hidden">
        <img
          src={imgSrc}
          alt={p.nom}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover"
        />

        {/* Badge statut stock en haut à gauche */}
        <div className="absolute top-2 left-2 z-10 flex flex-col items-start gap-1">
          {p.stock_qte <= 0 ? (
            <span className="px-2.5 py-1 rounded-full bg-red-600 text-white font-black text-xs shadow">
              RUPTURE
            </span>
          ) : isBas ? (
            <span className="px-2.5 py-1 rounded-full bg-amber-500 text-white font-black text-xs shadow flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" />
              STOCK BAS ({formatQtyFr(p.stock_qte)})
            </span>
          ) : (
            <span className="px-2.5 py-1 rounded-full bg-emerald-600 text-white font-black text-xs shadow">
              {formatQtyFr(p.stock_qte)} en stock
            </span>
          )}
          {enMagasin && (
            <span className="px-2.5 py-0.5 rounded-full bg-gray-700 text-white font-black text-[10px] uppercase shadow flex items-center gap-1 border border-white/40">
              <Archive className="w-3 h-3" />
              <span>En magasin</span>
            </span>
          )}
        </div>

        {/* CORRECTION 5 : BOUTON ROND ROUGE #EF4444 ANGLE HAUT DROIT AVEC ICÔNE CRAYON ✏️ */}
        <button
          type="button"
          onClick={() => onEdit(p)}
          style={{
            position: 'absolute',
            top: '8px',
            right: '8px',
            zIndex: 10,
            width: '32px',
            height: '32px',
            borderRadius: '50%',
            backgroundColor: '#EF4444',
          }}
          className="text-white flex items-center justify-center shadow-lg hover:bg-red-600 active:scale-90 transition cursor-pointer border-2 border-white"
          title="Modifier l'article"
        >
          <Pencil className="w-4 h-4 stroke-[2.5]" />
        </button>

        {/* Prix de vente en bas de l'image */}
        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between pointer-events-none">
          <span className="px-2.5 py-1 rounded-xl bg-black/75 backdrop-blur-sm text-white font-black text-sm">
            {p.prix_vente.toLocaleString('fr-FR')} F
          </span>
          {p.categorie && (
            <span className="px-2 py-0.5 rounded-lg bg-white/90 text-gray-800 font-bold text-[10px] uppercase">
              {p.categorie}
            </span>
          )}
        </div>
      </div>

      {/* Détails & Réajustement direct de quantité */}
      <div className="p-3.5 space-y-2.5 flex-1 flex flex-col justify-between">
        <div>
          <h4 className="font-black text-base text-gray-900 line-clamp-1">
            {p.nom}
          </h4>
          <div className="flex items-center justify-between text-xs font-bold text-gray-500 mt-0.5">
            <span>Achat: {p.prix_achat.toLocaleString('fr-FR')} F</span>
            <span className={marge >= 0 ? 'text-emerald-600' : 'text-red-500'}>
              Marge: +{marge.toLocaleString('fr-FR')} F
            </span>
          </div>
        </div>

        {/* Réajustement direct +/- depuis la carte */}
        <div className="flex items-center justify-between gap-1 w-full mt-2 px-1.5 py-1 bg-gray-50 rounded-lg min-w-0">
          <span className="text-[10px] sm:text-xs font-bold text-gray-500 uppercase truncate">
            <span className="hidden sm:inline">QUANTITÉ :</span>
            <span className="sm:hidden">QTÉ:</span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onAdjustQte(p, -1)}
              className="w-7 h-7 flex items-center justify-center bg-white border border-gray-300 rounded-full font-black text-sm active:scale-90 transition cursor-pointer hover:bg-gray-100"
              title="Diminuer d'une unité (-1)"
            >
              −
            </button>
            <span className={`min-w-[1.5rem] px-0.5 text-center font-black text-sm ${isBas ? 'text-red-600' : 'text-gray-900'}`}>
              {formatQtyFr(p.stock_qte)}
            </span>
            <button
              type="button"
              onClick={() => onAdjustQte(p, 1)}
              className="w-7 h-7 flex items-center justify-center bg-white border border-gray-300 rounded-full font-black text-sm active:scale-90 transition cursor-pointer hover:bg-gray-100"
              title="Augmenter d'une unité (+1)"
            >
              +
            </button>
          </div>
        </div>

        {/* Bouton rapide direct si le produit est en magasin */}
        {enMagasin && (
          <button
            type="button"
            onClick={() => onPutInBoutique(p)}
            className="w-full py-2 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-black text-[11px] sm:text-xs flex items-center justify-center gap-1.5 shadow-sm transition cursor-pointer"
          >
            <Store className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Mettre en boutique</span>
          </button>
        )}
      </div>
    </div>
  );
});

interface StockScreenProps {
  patron: Patron;
  products: Produit[];
  currentUserName?: string;
  onBack: () => void;
  onRefresh: () => void;
  onOpenAddProduct?: () => void;
  onOpenSubscriptionModal?: (plan?: 'populaire' | 'populaire_avance' | 'pro', reason?: string) => void;
}

export const StockScreen: React.FC<StockScreenProps> = ({
  patron,
  products,
  currentUserName,
  onBack,
  onRefresh,
  onOpenSubscriptionModal,
}) => {
  const [showNouvelArrivage, setShowNouvelArrivage] = useState(false);
  const [showFournisseurs, setShowFournisseurs] = useState(false);
  const [stockFilter, setStockFilter] = useState<StockVisibilityFilter>('tous');
  const [searchQuery, setSearchQuery] = useState('');
  const [productToPutInBoutique, setProductToPutInBoutique] = useState<Produit | null>(null);
  // Modal Édition
  const [editingProduct, setEditingProduct] = useState<Produit | null>(null);
  const [editNom, setEditNom] = useState('');
  const [editCategorie, setEditCategorie] = useState('');
  const [editCodeBarre, setEditCodeBarre] = useState('');
  const [editPrixAchat, setEditPrixAchat] = useState('');
  const [editPrixVente, setEditPrixVente] = useState('');
  const [editStockQte, setEditStockQte] = useState('');
  const [editSeuilAlerte, setEditSeuilAlerte] = useState<number>(5);
  const [editSeuilGros, setEditSeuilGros] = useState<string>('');
  const [editPrixGros, setEditPrixGros] = useState<string>('');
  const [editPrix075, setEditPrix075] = useState<string>('');
  const [editPrix05, setEditPrix05] = useState<string>('');
  const [editPrix025, setEditPrix025] = useState<string>('');
  const [editPhotoUrl, setEditPhotoUrl] = useState('');

  // Modal Confirmation Suppression
  const [productToDelete, setProductToDelete] = useState<Produit | null>(null);

  // Modal Ajout Nouveau Produit
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [newNom, setNewNom] = useState('');
  const [newCategorie, setNewCategorie] = useState('');
  const [newCodeBarre, setNewCodeBarre] = useState('');
  const [newPrixAchat, setNewPrixAchat] = useState('');
  const [newPrixVente, setNewPrixVente] = useState('');
  const [newStockQte, setNewStockQte] = useState('10');
  const [newSeuilAlerte, setNewSeuilAlerte] = useState(5);
  const [newSeuilGros, setNewSeuilGros] = useState<string>('');
  const [newPrixGros, setNewPrixGros] = useState<string>('');
  const [newPrix075, setNewPrix075] = useState<string>('');
  const [newPrix05, setNewPrix05] = useState<string>('');
  const [newPrix025, setNewPrix025] = useState<string>('');
  const [advancedModalMode, setAdvancedModalMode] = useState<'new' | 'edit' | null>(null);
  const [calcModalMode, setCalcModalMode] = useState<'new' | 'edit' | null>(null);
  const [newPhotoUrl, setNewPhotoUrl] = useState(
    'https://images.unsplash.com/photo-1578587018452-892bacefd3f2?auto=format&fit=crop&w=600&q=80'
  );

  const [feedback, setFeedback] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const saveLockRef = useRef(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deleteLockRef = useRef(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [visibleNormalCount, setVisibleNormalCount] = useState<number>(STOCK_PAGE_SIZE);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  // COMPTE PARTAGÉ PAR PATRON : Total produits actifs sur TOUTES les boutiques du patron (Principale + Boutique 2 + Boutique 3)
  const isPro = isProActive(patron);
  const mainStoreId = getMainStoreId(patron);
  const userPlan: ProductPlan = normalizePlanForCompression(patron.subscription_status);
  const currentLimites = getLimites(isPro ? 'pro' : (patron.subscription_status || 'essai'));
  const maxArticlesPlan = currentLimites.maxArticles;
  const activeProducts = useMemo(
    () => products.filter((p) => p.status !== 'deleted' && !p.is_deleted),
    [products]
  );
  const [sharedProductCount, setSharedProductCount] = useState<number>(activeProducts.length);

  useEffect(() => {
    let mounted = true;
    getTotalProductsCountByPatron(patron)
      .then((cnt) => {
        if (mounted) setSharedProductCount(cnt);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [patron, products]);

  const currentTotalArticles = Math.max(activeProducts.length, sharedProductCount);
  const quotaPercent = Math.min(100, Math.round((currentTotalArticles / maxArticlesPlan) * 100));

  // Chargement direct des produits depuis Supabase pour cette boutique (avec cache 45s anti-doublon ; Realtime App tient le stock à jour)
  useEffect(() => {
    const lastFetched = stockFetchCache.get(patron.id) || 0;
    if (Date.now() - lastFetched < 45000) {
      return;
    }

    async function loadFreshProductsFromSupabase() {
      try {
        const { data, error } = await supabase
          .from('produits')
          .select('*')
          .or(`boutique_id.eq.${patron.id},and(boutique_id.is.null,patron_id.eq.${patron.id})`)
          .order('created_at', { ascending: false });

        if (!error && data) {
          stockFetchCache.set(patron.id, Date.now());
          const fresh = data
            .filter((p: any) => p.status !== 'deleted' && p.is_deleted !== true)
            .map((p: any) => ({
              id: p.id,
              boutique_id: patron.id,
              patron_id: p.patron_id || mainStoreId || patron.id,
              nom: p.nom,
              prix_achat: Number(p.prix_achat) || 0,
              prix_vente: Number(p.prix_vente) || 0,
              stock_qte: round2(Number(p.stock_qte) || 0),
              seuil_alerte: Number(p.seuil_alerte) ?? 5,
              seuil_gros: p.seuil_gros !== null && p.seuil_gros !== undefined && Number(p.seuil_gros) > 0 ? round2(Number(p.seuil_gros)) : null,
              prix_gros: p.prix_gros !== null && p.prix_gros !== undefined && Number(p.prix_gros) > 0 ? round2(Number(p.prix_gros)) : null,
              prix_075: p.prix_075 !== null && p.prix_075 !== undefined && Number(p.prix_075) > 0 ? round2(Number(p.prix_075)) : null,
              prix_05: p.prix_05 !== null && p.prix_05 !== undefined && Number(p.prix_05) > 0 ? round2(Number(p.prix_05)) : null,
              prix_025: p.prix_025 !== null && p.prix_025 !== undefined && Number(p.prix_025) > 0 ? round2(Number(p.prix_025)) : null,
              categorie: p.categorie || '',
              code_barre: p.code_barre ?? null,
              photo_url: p.photo_url || '',
              en_magasin: Boolean(p.en_magasin),
              status: p.status || 'active',
              is_deleted: Boolean(p.is_deleted),
              synced: true,
              created_at: p.created_at || new Date().toISOString(),
            }));

          const hasChanged =
            fresh.length !== activeProducts.length ||
            fresh.some((f, idx) => {
              const cur = activeProducts[idx];
              return (
                !cur ||
                cur.id !== f.id ||
                cur.stock_qte !== f.stock_qte ||
                cur.prix_vente !== f.prix_vente ||
                cur.nom !== f.nom ||
                cur.prix_075 !== f.prix_075 ||
                cur.prix_05 !== f.prix_05 ||
                cur.prix_025 !== f.prix_025 ||
                cur.prix_gros !== f.prix_gros ||
                cur.seuil_gros !== f.seuil_gros ||
                Boolean(cur.en_magasin) !== Boolean(f.en_magasin)
              );
            });

          if (hasChanged) {
            await db.produits.where('boutique_id').equals(patron.id).delete().catch(() => {});
            if (fresh.length > 0) {
              await db.produits.bulkPut(fresh);
            }
            onRefresh();
          }
        }
      } catch (err) {
        console.warn('[StockScreen] Erreur chargement Supabase:', err);
      }
    }
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      loadFreshProductsFromSupabase();
    }
  }, [patron.id]);

  // Filtrage Tous / Boutique / En magasin combiné avec recherche
  const { items: filteredStockProducts, counts: stockCounts } = useMemo(
    () => filterProductsForStock(activeProducts, stockFilter, searchQuery),
    [activeProducts, stockFilter, searchQuery]
  );

  useEffect(() => {
    setVisibleNormalCount(STOCK_PAGE_SIZE);
  }, [stockFilter, searchQuery]);

  // Séparation stock bas et stock normal mémoïsée (produits filtrés)
  const stockBasProducts = useMemo(
    () =>
      filteredStockProducts.filter((p) => {
        const seuil = p.seuil_alerte ?? 5;
        return p.stock_qte <= seuil;
      }),
    [filteredStockProducts]
  );

  const stockNormalProducts = useMemo(
    () =>
      filteredStockProducts.filter((p) => {
        const seuil = p.seuil_alerte ?? 5;
        return p.stock_qte > seuil;
      }),
    [filteredStockProducts]
  );

  const displayedNormalProducts = useMemo(
    () => stockNormalProducts.slice(0, visibleNormalCount),
    [stockNormalProducts, visibleNormalCount]
  );

  useEffect(() => {
    if (visibleNormalCount >= stockNormalProducts.length) return;
    const node = loadMoreRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleNormalCount((prev) =>
            Math.min(stockNormalProducts.length, prev + STOCK_PAGE_SIZE)
          );
        }
      },
      { rootMargin: '250px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visibleNormalCount, stockNormalProducts.length]);

  // Ouvrir la modal d'édition
  const handleOpenEdit = useCallback((p: Produit) => {
    setEditingProduct(p);
    setEditNom(p.nom);
    setEditCategorie(p.categorie || '');
    setEditCodeBarre(p.code_barre || '');
    setEditPrixAchat(p.prix_achat.toString());
    setEditPrixVente(p.prix_vente.toString());
    setEditStockQte(formatQtyFr(p.stock_qte));
    setEditSeuilAlerte(p.seuil_alerte ?? 5);
    setEditSeuilGros(p.seuil_gros && Number(p.seuil_gros) > 0 ? formatQtyFr(p.seuil_gros) : '');
    setEditPrixGros(p.prix_gros && Number(p.prix_gros) > 0 ? String(p.prix_gros) : '');
    setEditPrix075(p.prix_075 && Number(p.prix_075) > 0 ? String(p.prix_075) : '');
    setEditPrix05(p.prix_05 && Number(p.prix_05) > 0 ? String(p.prix_05) : '');
    setEditPrix025(p.prix_025 && Number(p.prix_025) > 0 ? String(p.prix_025) : '');
    setEditPhotoUrl(p.photo_url || '');

    // Restauration d'un brouillon d'édition si l'OS avait déchargé la vue
    const draft = restoreFormState<any>(`edit_product_${p.id}`);
    if (draft) {
      if (draft.nom) setEditNom(draft.nom);
      if (draft.categorie) setEditCategorie(draft.categorie);
      if (draft.prix_achat) setEditPrixAchat(draft.prix_achat);
      if (draft.prix_vente) setEditPrixVente(draft.prix_vente);
      if (draft.stock_qte) setEditStockQte(draft.stock_qte);
      if (draft.seuil_alerte !== undefined) setEditSeuilAlerte(draft.seuil_alerte);
      if (draft.photo_url) setEditPhotoUrl(draft.photo_url);
    }
  }, []);

  // Reçoit un code-barres inconnu transmis depuis Vendre -> pré-remplit la fiche d'ajout
  useEffect(() => {
    try {
      const pending = sessionStorage.getItem('efa_pending_barcode');
      if (pending) {
        sessionStorage.removeItem('efa_pending_barcode');
        setNewCodeBarre(normalizeBarcode(pending));
        setIsAddingNew(true);
      }
    } catch {}
  }, []);

  // Scan code-barres / QR dans Stock : ouvre l'édition si connu, sinon propose la création avec code pré-rempli
  const handleStockBarcodeDetected = useCallback(
    (rawCode: string) => {
      setScannerOpen(false);
      const code = normalizeBarcode(rawCode);
      if (!code) return;
      const found = findProductByBarcode(activeProducts, code);
      if (found) {
        handleOpenEdit(found);
      } else {
        setNewCodeBarre(code);
        setIsAddingNew(true);
        setFeedback(`Produit non trouvé (${code}) — créez sa fiche ci-dessous.`);
      }
    },
    [activeProducts, handleOpenEdit]
  );

  useHardwareBarcodeScanner(handleStockBarcodeDetected, {
    enabled: !editingProduct && !isAddingNew && !showNouvelArrivage && !showFournisseurs && !scannerOpen,
  });

  // Capture CAMÉRA in-app Capacitor pour l'édition de produit
  const handleCameraEditPhoto = async () => {
    const formData = {
      productId: editingProduct?.id,
      nom: editNom,
      categorie: editCategorie,
      prix_achat: editPrixAchat,
      prix_vente: editPrixVente,
      stock_qte: editStockQte,
      seuil_alerte: editSeuilAlerte,
      photo_url: editPhotoUrl,
    };
    const photo = await takePhotoFromCamera({
      formKey: `edit_product_${editingProduct?.id || 'active'}`,
      formData,
    });
    if (photo) {
      setEditPhotoUrl(photo);
    }
  };

  // Sélection GALERIE in-app Capacitor pour l'édition de produit
  const handleGalleryEditPhoto = async () => {
    const formData = {
      productId: editingProduct?.id,
      nom: editNom,
      categorie: editCategorie,
      prix_achat: editPrixAchat,
      prix_vente: editPrixVente,
      stock_qte: editStockQte,
      seuil_alerte: editSeuilAlerte,
      photo_url: editPhotoUrl,
    };
    const photo = await pickPhotoFromGallery({
      formKey: `edit_product_${editingProduct?.id || 'active'}`,
      formData,
    });
    if (photo) {
      setEditPhotoUrl(photo);
    }
  };

  const handlePickEditPhoto = handleCameraEditPhoto;

  // Capture CAMÉRA in-app Capacitor pour nouvel article rapide
  const handleCameraNewPhoto = async () => {
    const formData = {
      nom: newNom,
      categorie: newCategorie,
      prix_achat: newPrixAchat,
      prix_vente: newPrixVente,
      stock_qte: newStockQte,
      seuil_alerte: newSeuilAlerte,
      photo_url: newPhotoUrl,
    };
    const photo = await takePhotoFromCamera({
      formKey: 'quick_add_product',
      formData,
    });
    if (photo) {
      setNewPhotoUrl(photo);
    }
  };

  // Sélection GALERIE in-app Capacitor pour nouvel article rapide
  const handleGalleryNewPhoto = async () => {
    const formData = {
      nom: newNom,
      categorie: newCategorie,
      prix_achat: newPrixAchat,
      prix_vente: newPrixVente,
      stock_qte: newStockQte,
      seuil_alerte: newSeuilAlerte,
      photo_url: newPhotoUrl,
    };
    const photo = await pickPhotoFromGallery({
      formKey: 'quick_add_product',
      formData,
    });
    if (photo) {
      setNewPhotoUrl(photo);
    }
  };

  const handlePickNewPhoto = handleCameraNewPhoto;

  // Réajustement direct de la quantité depuis la carte (+/-)
  const handleQuickAdjustQte = useCallback(async (p: Produit, delta: number) => {
    const newQte = round2(Math.max(0, (Number(p.stock_qte) || 0) + delta));
    try {
      stockFetchCache.delete(patron.id);
      await db.produits.update(p.id, { stock_qte: newQte });
      await queueSyncItem('produits', 'update', p.id, { stock_qte: newQte });

      // MODIF 1: Log historique modif stock
      logAction({
        patron_id: patron.id,
        action_type: 'modif_stock',
        description: `Ajustement rapide stock ${p.nom} (${delta > 0 ? '+' : ''}${formatQtyFr(delta)}, nouvelle qté: ${formatQtyFr(newQte)})`,
      }).catch(console.error);

      logAuditEvent({
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        employe_id: null,
        employe_nom: currentUserName || patron.nom,
        employe_role: currentUserName && currentUserName !== patron.nom ? 'gerant' : 'patron',
        action: 'stock_modifie',
        details: `Stock ${p.nom} : ${formatQtyFr(Number(p.stock_qte) || 0)} → ${formatQtyFr(newQte)}`,
      });

      onRefresh();
      if (delta > 0) {
        speakFrench(`+1 pour ${p.nom}. Reste ${formatQtyFr(newQte)}.`);
      } else {
        speakFrench(`-1 pour ${p.nom}. Reste ${formatQtyFr(newQte)}.`);
      }
    } catch (err) {
      console.error('Erreur ajustement stock:', err);
    }
  }, [patron.id, onRefresh]);

  // Enregistrer les modifications de l'article (Bouton Enregistrer bleu = Boutique, bouton gris = En magasin)
  const saveEditProduct = async (targetEnMagasin: boolean) => {
    if (!editingProduct || saveLockRef.current || isSaving) return;

    if (!editNom.trim()) {
      alert('Le nom de l\'article est obligatoire.');
      return;
    }
    if (!editCategorie.trim()) {
      alert('La catégorie est obligatoire (Ex : Boisson, Vêtement, Cosmétique...).');
      return;
    }

    const parsedVente = parseDecimalInput(editPrixVente);
    const parsedAchat = parseDecimalInput(editPrixAchat);
    const parsedQte = parseDecimalInput(editStockQte);
    const parsedSeuilGros = editSeuilGros.trim() ? parseDecimalInput(editSeuilGros) : NaN;
    const parsedPrixGros = editPrixGros.trim() ? parseDecimalInput(editPrixGros) : NaN;

    const numVente = round2(parsedVente);
    const numAchat = isNaN(parsedAchat) ? 0 : round2(Math.max(0, parsedAchat));
    const numQte = round2(parsedQte);
    const seuilGrosVal = !isNaN(parsedSeuilGros) && parsedSeuilGros > 0 ? round2(parsedSeuilGros) : null;
    const prixGrosVal = !isNaN(parsedPrixGros) && parsedPrixGros > 0 ? round2(parsedPrixGros) : null;
    const prix075Val = normalizeOptionalPositivePrice(editPrix075);
    const prix05Val = normalizeOptionalPositivePrice(editPrix05);
    const prix025Val = normalizeOptionalPositivePrice(editPrix025);

    if (isNaN(parsedVente) || numVente <= 0) {
      alert('Prix de vente invalide');
      return;
    }
    if (isNaN(parsedQte) || numQte < 0) {
      alert('Quantité invalide');
      return;
    }

    const wasEnMagasin = isProductEnMagasin(editingProduct);
    saveLockRef.current = true;
    setIsSaving(true);
    try {
      const updatedFields: Partial<Produit> = {
        nom: editNom.trim(),
        categorie: editCategorie.trim(),
        code_barre: normalizeBarcode(editCodeBarre) || null,
        prix_vente: numVente,
        prix_achat: numAchat,
        stock_qte: numQte,
        seuil_alerte: editSeuilAlerte,
        seuil_gros: seuilGrosVal && prixGrosVal ? seuilGrosVal : null,
        prix_gros: seuilGrosVal && prixGrosVal ? prixGrosVal : null,
        prix_075: prix075Val,
        prix_05: prix05Val,
        prix_025: prix025Val,
        photo_url: editPhotoUrl,
        en_magasin: targetEnMagasin,
      };

      await db.produits.update(editingProduct.id, updatedFields);
      await queueSyncItem('produits', 'update', editingProduct.id, updatedFields);

      // MODIF 1: Log historique modif stock
      logAction({
        patron_id: patron.id,
        action_type: 'modif_stock',
        description: `Modification article ${editNom.trim()} (Prix: ${formatMontantExactFr(numVente)}F, Stock: ${formatQtyFr(numQte)})`,
        montant: numVente,
      }).catch(console.error);

      logAuditEvent({
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        employe_id: null,
        employe_nom: currentUserName || patron.nom,
        employe_role: currentUserName && currentUserName !== patron.nom ? 'gerant' : 'patron',
        action: 'stock_modifie',
        details: `Modification article ${editNom.trim()} (Stock ${formatQtyFr(Number(editingProduct.stock_qte) || 0)} → ${formatQtyFr(numQte)}, Prix ${formatMontantExactFr(numVente)}F)`,
        montant: numVente,
      });

      const fractionAuditChanges = buildFractionPriceAuditChanges(
        {
          prix_075: editingProduct.prix_075,
          prix_05: editingProduct.prix_05,
          prix_025: editingProduct.prix_025,
        },
        {
          prix_075: prix075Val,
          prix_05: prix05Val,
          prix_025: prix025Val,
        }
      );
      for (const changeMsg of fractionAuditChanges) {
        logAuditEvent({
          boutique_id: patron.id,
          patron_id: mainStoreId || patron.id,
          employe_id: null,
          employe_nom: currentUserName || patron.nom,
          employe_role: currentUserName && currentUserName !== patron.nom ? 'gerant' : 'patron',
          action: 'prix_fraction_modifie',
          details: `${editNom.trim()} — ${changeMsg}`,
        });
      }

      if (wasEnMagasin && !targetEnMagasin) {
        speakFrench(`Article ${editNom} mis en boutique. Il est maintenant disponible dans Vendre.`);
        setFeedback(`"${editNom}" est maintenant en boutique et visible dans Vendre !`);
      } else if (!wasEnMagasin && targetEnMagasin) {
        speakFrench(`Article ${editNom} remis en magasin.`);
        setFeedback(`"${editNom}" a été remis en magasin (masqué de Vendre).`);
      } else if (targetEnMagasin) {
        speakFrench(`Article ${editNom} mis à jour en magasin.`);
        setFeedback(`Article "${editNom}" mis à jour (toujours en magasin).`);
      } else {
        speakFrench(`Article ${editNom} mis à jour avec succès.`);
        setFeedback(`Article "${editNom}" modifié avec succès !`);
      }
      if (editingProduct) {
        clearFormState(`edit_product_${editingProduct.id}`);
      }
      setEditingProduct(null);
      stockFetchCache.delete(patron.id);
      onRefresh();
    } catch (err) {
      console.error('Erreur update produit:', err);
      alert('Erreur lors de la mise à jour.');
    } finally {
      saveLockRef.current = false;
      setIsSaving(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveEditProduct(false);
  };

  // Déplacement rapide en 1 clic (+ confirmation) : En magasin -> Boutique
  const handleConfirmPutInBoutique = async () => {
    if (!productToPutInBoutique || saveLockRef.current || isSaving) return;
    const prod = productToPutInBoutique;
    saveLockRef.current = true;
    setIsSaving(true);
    try {
      await db.produits.update(prod.id, { en_magasin: false });
      await queueSyncItem('produits', 'update', prod.id, { en_magasin: false });

      logAction({
        patron_id: patron.id,
        action_type: 'modif_stock',
        description: `Article ${prod.nom} déplacé du magasin vers la boutique`,
      }).catch(console.error);

      logAuditEvent({
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        employe_id: null,
        employe_nom: currentUserName || patron.nom,
        employe_role: currentUserName && currentUserName !== patron.nom ? 'gerant' : 'patron',
        action: 'stock_modifie',
        details: `Déplacé en boutique : ${prod.nom}`,
      });

      speakFrench(`${prod.nom} est maintenant en boutique.`);
      setFeedback(`"${prod.nom}" est maintenant en boutique et visible dans Vendre !`);
      setProductToPutInBoutique(null);
      stockFetchCache.delete(patron.id);
      onRefresh();
    } catch (err) {
      console.error('Erreur déplacement vers boutique:', err);
      alert('Erreur lors du déplacement vers la boutique.');
    } finally {
      saveLockRef.current = false;
      setIsSaving(false);
    }
  };

  // Confirmer suppression de l'article (Bouton Supprimer rouge outline)
  const handleConfirmDelete = async () => {
    if (!productToDelete || deleteLockRef.current || isDeleting) return;
    deleteLockRef.current = true;
    setIsDeleting(true);
    try {
      // 1. Suppression préalable de l'image dans Supabase Storage 'efa-photos' puis DB
      await deleteProductWithStorageCleanup({
        userId: patron.id,
        produitId: productToDelete.id,
        nomProduit: productToDelete.nom,
        stockQte: productToDelete.stock_qte,
        photoUrl: productToDelete.photo_url,
      });

      speakFrench(`Article ${productToDelete.nom} supprimé du stock.`);
      setFeedback(`Article "${productToDelete.nom}" supprimé du stock.`);
      setProductToDelete(null);
      setEditingProduct(null);
      stockFetchCache.delete(patron.id);
      onRefresh();
    } catch (err) {
      console.error('Erreur suppression produit:', err);
      alert('Erreur lors de la suppression.');
    } finally {
      deleteLockRef.current = false;
      setIsDeleting(false);
    }
  };

  // Enregistrer un nouveau produit (enMagasin=false : Boutique+Vendre, enMagasin=true : En magasin uniquement)
  const saveNewProduct = async (enMagasin: boolean) => {
    if (saveLockRef.current || isSaving) return;
    if (!newNom.trim()) {
      alert('Le nom du produit est obligatoire.');
      return;
    }
    if (!newCategorie.trim()) {
      alert('La catégorie est obligatoire (Ex : Boisson, Vêtement, Cosmétique...).');
      return;
    }

    const parsedVente = parseDecimalInput(newPrixVente);
    const parsedAchat = parseDecimalInput(newPrixAchat);
    const parsedQte = parseDecimalInput(newStockQte);
    const parsedSeuilGros = newSeuilGros.trim() ? parseDecimalInput(newSeuilGros) : NaN;
    const parsedPrixGros = newPrixGros.trim() ? parseDecimalInput(newPrixGros) : NaN;

    const numVente = round2(parsedVente);
    const numAchat = isNaN(parsedAchat) ? 0 : round2(Math.max(0, parsedAchat));
    const numQte = isNaN(parsedQte) ? 0 : round2(Math.max(0, parsedQte));
    const seuilGrosVal = !isNaN(parsedSeuilGros) && parsedSeuilGros > 0 ? round2(parsedSeuilGros) : null;
    const prixGrosVal = !isNaN(parsedPrixGros) && parsedPrixGros > 0 ? round2(parsedPrixGros) : null;
    const prix075Val = normalizeOptionalPositivePrice(newPrix075);
    const prix05Val = normalizeOptionalPositivePrice(newPrix05);
    const prix025Val = normalizeOptionalPositivePrice(newPrix025);

    if (isNaN(parsedVente) || numVente <= 0) {
      alert('Prix de vente requis');
      return;
    }

    // Verrou synchrone AVANT tout appel async (empêche tout double clic et le contournement 8/7)
    saveLockRef.current = true;
    setIsSaving(true);
    try {
      // 1. Quota check STRICT TOTAL PAR PATRON avec checkCanAddProduct() (getLimites)
      const quotaCheck = await checkCanAddProduct(patron);
      if (!quotaCheck.allowed) {
        alert(quotaCheck.message || `Limite de ${quotaCheck.maxLimit} articles atteinte pour votre compte.`);
        if (onOpenSubscriptionModal) {
          onOpenSubscriptionModal(quotaCheck.plan === 'essai' ? 'populaire' : 'pro', quotaCheck.message);
        }
        return;
      }
      const prodId = 'prod-' + Date.now();
      let finalPhoto = newPhotoUrl || '';

      // 2. D'ABORD uploader le vrai fichier dans le bucket 'efa-photos'
      if (newPhotoUrl) {
        try {
          const uploaded = await uploadProductImage(newPhotoUrl, patron.id, prodId, userPlan);
          if (uploaded) finalPhoto = uploaded;
        } catch (uploadErr) {
          console.warn('[StockScreen] Note upload image, fallback photo locale:', uploadErr);
        }
      }

      const newProd: Produit = {
        id: prodId,
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        nom: newNom.trim(),
        categorie: newCategorie.trim(),
        code_barre: normalizeBarcode(newCodeBarre) || null,
        prix_vente: numVente,
        prix_achat: numAchat,
        stock_qte: numQte,
        seuil_alerte: newSeuilAlerte,
        seuil_gros: seuilGrosVal && prixGrosVal ? seuilGrosVal : null,
        prix_gros: seuilGrosVal && prixGrosVal ? prixGrosVal : null,
        prix_075: prix075Val,
        prix_05: prix05Val,
        prix_025: prix025Val,
        photo_url: finalPhoto,
        en_magasin: enMagasin,
        created_at: new Date().toISOString(),
      };

      // 1. Vérifier que patron_id existe dans `patrons` (sinon utilise patron actuel) + upsert `produits` & `aconta_produits`
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const { error: insertErr, resolvedPatronId } = await upsertProduitSafely(
          {
            id: prodId,
            boutique_id: patron.id,
            patron_id: mainStoreId || patron.id,
            nom: newProd.nom,
            categorie: newProd.categorie,
            code_barre: newProd.code_barre ?? null,
            prix_vente: newProd.prix_vente,
            prix_achat: newProd.prix_achat,
            stock_qte: newProd.stock_qte,
            seuil_alerte: newProd.seuil_alerte,
            seuil_gros: newProd.seuil_gros,
            prix_gros: newProd.prix_gros,
            prix_075: newProd.prix_075,
            prix_05: newProd.prix_05,
            prix_025: newProd.prix_025,
            photo_url: finalPhoto,
            en_magasin: enMagasin,
            created_at: newProd.created_at,
          },
          patron
        );
        newProd.patron_id = resolvedPatronId || patron.id;

        if (insertErr) {
          console.error('[StockScreen] Erreur Supabase:', insertErr);
          if (String(insertErr?.code || '') !== '23503') {
            alert(`Erreur Supabase: ${insertErr.message}`);
            saveLockRef.current = false;
            setIsSaving(false);
            return;
          }
        }
      }

      // 2. Cache local Dexie
      await db.produits.put(newProd);
      await queueSyncItem('produits', 'insert', newProd.id, newProd);

      // Log historique ajout stock
      logAction({
        patron_id: patron.id,
        action_type: 'ajout_stock',
        description: `Ajout article ${newProd.nom} (${numQte} unités à ${numVente}F)`,
        montant: numQte * numVente,
      }).catch(console.error);

      logAuditEvent({
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        employe_id: null,
        employe_nom: currentUserName || patron.nom,
        employe_role: currentUserName && currentUserName !== patron.nom ? 'gerant' : 'patron',
        action: 'stock_ajoute',
        details: `Ajout article ${newProd.nom} (0 → ${formatQtyFr(numQte)}, Prix ${formatMontantExactFr(numVente)}F)`,
        montant: numQte * numVente,
      });

      const fractionAuditNew = buildFractionPriceAuditChanges(
        { prix_075: null, prix_05: null, prix_025: null },
        { prix_075: prix075Val, prix_05: prix05Val, prix_025: prix025Val }
      );
      for (const changeMsg of fractionAuditNew) {
        logAuditEvent({
          boutique_id: patron.id,
          patron_id: mainStoreId || patron.id,
          employe_id: null,
          employe_nom: currentUserName || patron.nom,
          employe_role: currentUserName && currentUserName !== patron.nom ? 'gerant' : 'patron',
          action: 'prix_fraction_modifie',
          details: `${newProd.nom} — ${changeMsg}`,
        });
      }

      if (enMagasin) {
        speakFrench(`Article ${newProd.nom} mis en magasin.`);
        setFeedback(`Article "${newProd.nom}" mis en magasin (visible dans Stock, masqué dans Vendre) !`);
      } else {
        speakFrench(`Article ${newProd.nom} ajouté au stock.`);
        setFeedback(`Article "${newProd.nom}" ajouté avec succès !`);
      }
      clearFormState('quick_add_product');
      setIsAddingNew(false);
      setNewNom('');
      setNewCategorie('');
      setNewCodeBarre('');
      setNewPrixAchat('');
      setNewPrixVente('');
      setNewStockQte('10');
      setNewSeuilGros('');
      setNewPrixGros('');
      setNewPrix075('');
      setNewPrix05('');
      setNewPrix025('');
      setNewPhotoUrl('');
      stockFetchCache.delete(patron.id);
      onRefresh();
    } catch (err) {
      console.error('Erreur ajout produit:', err);
    } finally {
      saveLockRef.current = false;
      setIsSaving(false);
    }
  };

  const handleSaveNewProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveNewProduct(false);
  };

  // Rendu d'une carte produit mémoïsée
  const renderProductCard = (p: Produit, isBas: boolean) => (
    <StockProductCard
      key={p.id}
      p={p}
      isBas={isBas}
      onEdit={handleOpenEdit}
      onAdjustQte={handleQuickAdjustQte}
      onPutInBoutique={(prod) => setProductToPutInBoutique(prod)}
    />
  );

  if (showFournisseurs) {
    return (
      <FournisseursScreen
        patron={patron}
        onBack={() => setShowFournisseurs(false)}
      />
    );
  }

  return (
    <div className="space-y-6 pb-28 select-none relative pt-2">
      {/* CORRECTION 3: Bouton Retour tactile mobile responsive */}
      <BoutonRetour onBack={onBack} />

      {/* Header */}
      <div className="flex items-center justify-between gap-3 pl-14 sm:pl-0">
        <button
          type="button"
          onClick={onBack}
          className="btn hidden sm:inline-flex items-center justify-center gap-2 px-4 py-2 min-h-[44px] rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Retour</span>
        </button>

        <h2 className="text-xl sm:text-2xl font-black text-gray-900 text-right">
          GESTION DU STOCK
        </h2>
      </div>

      {feedback && (
        <div className="p-4 rounded-2xl bg-emerald-100 border-2 border-emerald-400 text-emerald-800 font-black text-center text-base flex items-center justify-center gap-2 animate-in fade-in">
          <Check className="w-5 h-5 stroke-[3]" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Barre d'action rapide & Statistiques */}
      <div className="bg-gradient-to-r from-emerald-600 to-teal-700 rounded-3xl p-6 text-white shadow-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <span className="text-xs font-black uppercase tracking-wider text-emerald-200">
            Inventaire Boutique
          </span>
          <h3 className="text-2xl sm:text-3xl font-black">
            {activeProducts.length} Articles en catalogue
          </h3>

          {/* QUOTA UTILISÉ AVEC BARRE DE PROGRESSION (PARTAGÉ TOUTES BOUTIQUES) */}
          <div className="mt-3 space-y-2 w-full max-w-sm">
            <div className="flex items-center justify-between text-xs font-black">
              <span className="flex items-center gap-1.5 text-emerald-100">
                <Package className="w-3.5 h-3.5 text-amber-300" />
                <span>{currentTotalArticles} / {maxArticlesPlan} produits actifs (toutes boutiques)</span>
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                  quotaPercent >= 100
                    ? 'bg-red-500 text-white animate-pulse'
                    : quotaPercent >= 80
                    ? 'bg-amber-400 text-amber-950'
                    : 'bg-emerald-500/50 text-white'
                }`}
              >
                {quotaPercent}%
              </span>
            </div>

            {/* Barre de progression : verte si <80%, orange si >=80%, rouge si 100% */}
            <div className="w-full bg-black/25 rounded-full h-3 overflow-hidden p-0.5 border border-white/20">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  quotaPercent >= 100
                    ? 'bg-red-500'
                    : quotaPercent >= 80
                    ? 'bg-amber-400'
                    : 'bg-emerald-300'
                }`}
                style={{ width: `${quotaPercent}%` }}
              />
            </div>

            {/* Si limite atteinte (100%), bouton "Augmenter mon plan" */}
            {quotaPercent >= 100 && (
              <div className="pt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenSubscriptionModal?.(currentLimites.plan === 'essai' ? 'populaire' : 'pro', 'Limite de produits atteinte')}
                  className="px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs inline-flex items-center gap-1.5 shadow-md active:scale-95 transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 fill-amber-600" />
                  <span>Augmenter mon plan</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2.5 w-full sm:w-auto sm:justify-end">
          <button
            type="button"
            onClick={() => setShowFournisseurs(true)}
            className="btn min-h-[50px] px-5 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-black text-base inline-flex items-center justify-center gap-2 shadow-lg transition active:scale-95 cursor-pointer border-2 border-white/25"
          >
            <BookMarked className="w-5 h-5 stroke-[2.5] text-amber-300" />
            <span>Fournisseurs</span>
          </button>

          {activeProducts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowNouvelArrivage(true)}
              className="btn min-h-[50px] px-5 py-3 rounded-2xl bg-[#0984E3] hover:bg-[#0873c4] text-white font-black text-base inline-flex items-center justify-center gap-2 shadow-lg transition active:scale-95 cursor-pointer border-2 border-blue-300"
            >
              <PackagePlus className="w-5 h-5 stroke-[2.5]" />
              <span>Nouvel Arrivage</span>
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              if (!canAddArticle(patron, currentTotalArticles)) {
                const limitMsg = getArticleLimitMessage(currentLimites.plan);
                const targetPlan =
                  currentLimites.plan === 'essai'
                    ? 'populaire'
                    : currentLimites.plan === 'populaire'
                    ? 'populaire_avance'
                    : 'pro';
                alert(limitMsg);
                if (onOpenSubscriptionModal) {
                  onOpenSubscriptionModal(targetPlan, limitMsg);
                }
                return;
              }
              setIsAddingNew(true);
            }}
            className={`btn min-h-[50px] px-6 py-3 rounded-2xl font-black text-base inline-flex items-center justify-center gap-2 shadow-lg transition active:scale-95 cursor-pointer ${
              canAddArticle(patron, currentTotalArticles)
                ? 'bg-white hover:bg-emerald-50 text-emerald-800'
                : 'bg-amber-100 hover:bg-amber-200 text-amber-950 border-2 border-amber-300 ring-2 ring-amber-400 opacity-90'
            }`}
          >
            {canAddArticle(patron, currentTotalArticles) ? (
              <>
                <Plus className="w-6 h-6 stroke-[3] text-emerald-600" />
                <span>+ AJOUTER UN ARTICLE</span>
              </>
            ) : (
              <>
                <Lock className="w-5 h-5 text-amber-700" />
                <span>+ AJOUTER ARTICLE</span>
                <span className="bg-amber-400 text-amber-950 text-[10px] px-2 py-0.5 rounded-full font-black uppercase shadow-sm">
                  {currentLimites.plan === 'essai'
                    ? 'POPULAIRE'
                    : currentLimites.plan === 'populaire'
                    ? 'AVANCÉ'
                    : 'PRO'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* BARRE DE FILTRES TOUS / BOUTIQUE / EN MAGASIN + RECHERCHE */}
      {activeProducts.length > 0 && (
        <div className="bg-white rounded-2xl border-2 border-gray-200 p-3 shadow-xs space-y-2.5">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'tous' as StockVisibilityFilter, label: `Tous (${stockCounts.tous})` },
                { id: 'boutique' as StockVisibilityFilter, label: `Boutique (${stockCounts.boutique})` },
                { id: 'magasin' as StockVisibilityFilter, label: `En magasin (${stockCounts.magasin})` },
              ]
            ).map((tab) => {
              const active = stockFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStockFilter(tab.id)}
                  className={`px-3.5 py-2 rounded-xl font-black text-xs sm:text-sm transition cursor-pointer active:scale-95 ${
                    active
                      ? tab.id === 'magasin'
                        ? 'bg-gray-700 text-white shadow'
                        : 'bg-emerald-600 text-white shadow'
                      : 'bg-gray-100 hover:bg-gray-200 text-gray-700'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher un article dans le stock..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-200 bg-gray-50 text-sm font-bold text-gray-900 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              title="Scanner un code-barres"
              aria-label="Scanner un code-barres"
              className="w-10 h-10 rounded-xl bg-gray-100 hover:bg-gray-200 border border-gray-300 text-gray-700 flex items-center justify-center shrink-0 transition cursor-pointer"
            >
              <ScanBarcode className="w-4 h-4" />
            </button>
          </div>
          <BarcodeScannerModal
            open={scannerOpen}
            title="Scanner un article"
            placeholder="Saisir le code-barres..."
            onClose={() => setScannerOpen(false)}
            onDetected={handleStockBarcodeDetected}
          />
        </div>
      )}

      {/* AFFICHAGE DU STOCK OU MESSAGE VIDE */}
      {activeProducts.length === 0 ? (
        <div className="min-h-[50vh] flex flex-col items-center justify-center text-center p-6 sm:p-12 bg-emerald-50/50 border-2 border-dashed border-emerald-300 rounded-3xl my-6 space-y-4 animate-in fade-in">
          <Package className="w-16 h-16 text-emerald-400 mx-auto" />
          <button
            type="button"
            onClick={() => {
              if (!canAddArticle(patron, currentTotalArticles)) {
                const limitMsg = getArticleLimitMessage(currentLimites.plan);
                alert(limitMsg);
                if (onOpenSubscriptionModal) {
                  onOpenSubscriptionModal(
                    currentLimites.plan === 'essai'
                      ? 'populaire'
                      : currentLimites.plan === 'populaire'
                      ? 'populaire_avance'
                      : 'pro',
                    limitMsg
                  );
                }
                return;
              }
              setIsAddingNew(true);
            }}
            className="text-xl sm:text-2xl md:text-3xl font-black text-[#10B981] hover:underline cursor-pointer transition p-2 max-w-2xl leading-relaxed focus:outline-none"
          >
            📦 Aucun article en stock. Cliquez ici pour enregistrer votre premier article →
          </button>
        </div>
      ) : filteredStockProducts.length === 0 ? (
        <div className="text-center py-10 p-6 bg-gray-50 rounded-3xl border-2 border-dashed border-gray-300 space-y-2">
          <Archive className="w-10 h-10 text-gray-400 mx-auto" />
          <p className="text-base font-black text-gray-700">
            Aucun article dans ce filtre.
          </p>
          <button
            type="button"
            onClick={() => {
              setStockFilter('tous');
              setSearchQuery('');
            }}
            className="text-sm font-black text-emerald-700 hover:underline cursor-pointer"
          >
            Afficher tous les articles ({stockCounts.tous})
          </button>
        </div>
      ) : (
        <>
          {/* SECTION 1 : STOCK BAS (SI PRÉSENT) */}
          {stockBasProducts.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-full bg-red-500 animate-ping" />
                <h3 className="text-lg sm:text-xl font-black text-red-600 flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-red-500" />
                  <span>STOCK BAS & ALERTES ({stockBasProducts.length})</span>
                </h3>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-3 gap-2 sm:gap-4">
                {stockBasProducts.map((p) => renderProductCard(p, true))}
              </div>
            </div>
          )}

          {/* SECTION 2 : STOCK NORMAL */}
          <div className="space-y-3">
            <h3 className="text-lg sm:text-xl font-black text-gray-900 flex items-center gap-2">
              <Package className="w-5 h-5 text-emerald-600" />
              <span>STOCK NORMAL ({stockNormalProducts.length})</span>
            </h3>

            {stockNormalProducts.length === 0 ? (
              <div className="text-center py-8 p-4 bg-gray-50 rounded-2xl border border-gray-200">
                <p className="text-sm font-bold text-gray-500">
                  Tous les articles affichés sont en alerte stock bas.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-2 sm:gap-4">
                  {displayedNormalProducts.map((p) => renderProductCard(p, false))}
                </div>
                {visibleNormalCount < stockNormalProducts.length && (
                  <div ref={loadMoreRef} className="pt-2 flex justify-center">
                    <button
                      type="button"
                      onClick={() =>
                        setVisibleNormalCount((prev) =>
                          Math.min(stockNormalProducts.length, prev + STOCK_PAGE_SIZE)
                        )
                      }
                      className="px-5 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-800 font-black text-xs sm:text-sm border border-gray-200 transition cursor-pointer"
                    >
                      Afficher plus ({stockNormalProducts.length - visibleNormalCount} restant(s))
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}

      {/* MODAL ÉDITION ARTICLE (CORRECTION 5) */}
      {editingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border-4 border-[#0984E3] space-y-5 my-8 max-h-[90vh] overflow-y-auto">
            {/* Titre Modal */}
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-xl bg-blue-100 text-[#0984E3] flex items-center justify-center">
                  <Pencil className="w-5 h-5 stroke-[2.5]" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-gray-900">
                    MODIFIER L'ARTICLE
                  </h3>
                  <p className="text-xs font-bold text-gray-500">
                    Mets à jour les informations ou supprime du stock
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="p-2 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              {/* Nom du produit */}
              <div>
                <label className="block text-sm font-black text-gray-800 mb-1">
                  Nom de l'article :
                </label>
                <input
                  type="text"
                  required
                  value={editNom}
                  onChange={(e) => setEditNom(e.target.value)}
                  className="w-full text-lg font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              {/* Catégorie */}
              <div>
                <label className="block text-sm font-black text-gray-800 mb-1 flex items-center gap-1.5">
                  <Tag className="w-4 h-4 text-gray-500" />
                  <span>Catégorie * :</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex : Boisson, Vêtement, Cosmétique..."
                  value={editCategorie}
                  onChange={(e) => setEditCategorie(e.target.value)}
                  className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-600 mb-1">
                  Code-barres / QR (optionnel) :
                </label>
                <input
                  type="text"
                  placeholder="Ex : 6194001234567"
                  value={editCodeBarre}
                  onChange={(e) => setEditCodeBarre(e.target.value)}
                  className="w-full text-sm font-bold p-2.5 rounded-2xl border border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900 font-mono"
                />
              </div>

              {/* Quantité & Seuil alerte */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1">
                    Quantité en stock :
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={editStockQte}
                    onChange={(e) => setEditStockQte(e.target.value.replace(/[^0-9.,]/g, ''))}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-[#0984E3] focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1 flex items-center gap-1">
                    <BellRing className="w-4 h-4 text-red-500" />
                    <span>Seuil alerte stock bas :</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={editSeuilAlerte}
                    onChange={(e) => setEditSeuilAlerte(parseInt(e.target.value, 10) || 1)}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-red-400 focus:outline-none bg-gray-50 text-gray-900"
                  />
                  <div className="flex justify-end mt-1.5">
                    <button
                      type="button"
                      onClick={() => setAdvancedModalMode('edit')}
                      className="inline-flex items-center gap-1 text-xs font-black text-[#6C5CE7] hover:underline cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>
                        Avancé
                        {Number(parseDecimalInput(editSeuilGros)) > 0 && Number(parseDecimalInput(editPrixGros)) > 0
                          ? ` (Gros dès ${editSeuilGros})`
                          : ''}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Prix Achat, Calculatrice discrète & Prix Vente */}
              <div className="space-y-2.5">
                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1">
                    Prix d'achat (F CFA) :
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={editPrixAchat}
                    onChange={(e) => setEditPrixAchat(e.target.value)}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-gray-500 focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>

                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setCalcModalMode('edit')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#0984E3] border border-blue-200 text-xs font-black transition cursor-pointer"
                  >
                    <Calculator className="w-3.5 h-3.5" />
                    <span>🧮 Calculatrice de prix</span>
                  </button>
                </div>

                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1">
                    Prix de vente (F CFA) :
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={editPrixVente}
                    onChange={(e) => setEditPrixVente(e.target.value)}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-[#00B894] focus:outline-none bg-emerald-50/40 text-emerald-950"
                  />
                </div>
              </div>

              {/* Photo & Upload */}
              <div>
                <label className="block text-sm font-black text-gray-800 mb-2 flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-gray-600" />
                  <span>Photo de l'article :</span>
                </label>
                <div className="space-y-3">
                  {editPhotoUrl && (
                    <div className="flex items-center gap-3">
                      <img
                        src={editPhotoUrl}
                        alt="Aperçu"
                        loading="lazy"
                        decoding="async"
                        className="w-20 h-20 rounded-2xl object-cover border-2 border-gray-300 shadow-sm flex-shrink-0"
                      />
                      <span className="text-xs font-bold text-gray-500">Photo actuelle</span>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleCameraEditPhoto}
                      className="min-h-[48px] bg-teal-600 hover:bg-teal-700 active:scale-95 text-white p-3 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer shadow-sm transition touch-manipulation border border-teal-500/20"
                    >
                      <Camera className="w-4 h-4 stroke-[2.5]" />
                      <span>Caméra</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleGalleryEditPhoto}
                      className="min-h-[48px] bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-95 text-white p-3 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer shadow-sm transition touch-manipulation border border-indigo-500/20"
                    >
                      <ImageIcon className="w-4 h-4 stroke-[2.5]" />
                      <span>Galerie</span>
                    </button>
                  </div>
                  {editPhotoUrl && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setEditPhotoUrl('')}
                        className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-2xl text-xs font-bold border border-red-200 transition active:scale-95 cursor-pointer touch-manipulation"
                      >
                        Retirer la photo
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* BOUTONS DU BAS : ENREGISTRER (bleu -> Boutique), RESTER/REMETTRE EN MAGASIN (gris), SUPPRIMER ARTICLE (rouge outline) */}
              <div className="pt-4 border-t border-gray-200 space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* 1. Bouton Enregistrer (bleu -> visible dans Vendre / Boutique) */}
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="btn min-h-[54px] px-4 py-3 rounded-2xl bg-[#0984E3] hover:bg-blue-600 active:scale-95 text-white font-black text-base inline-flex items-center justify-center gap-2 shadow-lg shadow-blue-500/25 transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {isSaving ? (
                      <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    ) : (
                      <Check className="w-5 h-5 stroke-[3] shrink-0" />
                    )}
                    <span>{isSaving ? 'Enregistrement...' : 'ENREGISTRER'}</span>
                  </button>

                  {/* 2. Bouton gris : Rester en magasin / Remettre en magasin */}
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => saveEditProduct(true)}
                    className="btn min-h-[54px] px-4 py-3 rounded-2xl bg-gray-600 hover:bg-gray-700 active:scale-95 text-white font-black text-sm sm:text-base inline-flex items-center justify-center gap-2 shadow-md transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {isSaving ? (
                      <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    ) : (
                      <Archive className="w-5 h-5 shrink-0" />
                    )}
                    <span>
                      {isSaving
                        ? 'Enregistrement...'
                        : isProductEnMagasin(editingProduct)
                        ? 'Rester en magasin'
                        : 'Remettre en magasin'}
                    </span>
                  </button>
                </div>

                {/* 3. Bouton Supprimer article (rouge outline avec confirm) */}
                <button
                  type="button"
                  onClick={() => setProductToDelete(editingProduct)}
                  className="btn w-full min-h-[50px] px-6 py-2.5 rounded-2xl border-2 border-[#EF4444] text-[#EF4444] hover:bg-red-50 active:scale-95 font-black text-sm sm:text-base inline-flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <Trash2 className="w-5 h-5 stroke-[2.5]" />
                  <span>SUPPRIMER ARTICLE</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL CONFIRMATION SUPPRESSION ARTICLE */}
      {productToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-red-100 text-red-600 mx-auto flex items-center justify-center">
              <AlertTriangle className="w-10 h-10 stroke-[2.5]" />
            </div>

            <h3 className="text-2xl font-black text-gray-900">
              SUPPRIMER CET ARTICLE ?
            </h3>

            <p className="text-sm font-bold text-gray-600">
              Vraiment supprimer <strong>"{productToDelete.nom}"</strong> du stock ? Cette action est irréversible.
            </p>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setProductToDelete(null)}
                className="btn min-h-[50px] p-3 rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-sm disabled:opacity-60"
              >
                Annuler
              </button>

              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="btn min-h-[50px] p-3 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-black text-sm shadow-md inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isDeleting ? 'Suppression...' : 'Oui, Supprimer'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CONFIRMATION METTRE EN BOUTIQUE (1 clic depuis la carte Stock) */}
      {productToPutInBoutique && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border-4 border-emerald-500 text-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center">
              <Store className="w-9 h-9 stroke-[2.5]" />
            </div>

            <h3 className="text-xl sm:text-2xl font-black text-gray-900">
              METTRE EN BOUTIQUE ?
            </h3>

            <p className="text-sm font-bold text-gray-600">
              Déplacer <strong>"{productToPutInBoutique.nom}"</strong> du magasin vers la boutique ? Il deviendra visible et vendable dans <strong>Vendre</strong>.
            </p>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setProductToPutInBoutique(null)}
                className="btn min-h-[50px] p-3 rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-sm cursor-pointer disabled:opacity-60"
              >
                Annuler
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={handleConfirmPutInBoutique}
                className="btn min-h-[50px] p-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow-md cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isSaving ? 'Enregistrement...' : 'Oui, mettre'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL AJOUT RAPIDE NOUVEL ARTICLE */}
      {isAddingNew && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border-4 border-emerald-500 space-y-5 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-600 flex items-center justify-center">
                  <Plus className="w-6 h-6 stroke-[3]" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-gray-900">
                    NOUVEL ARTICLE AU STOCK
                  </h3>
                  <p className="text-xs font-bold text-gray-500">
                    Enregistre un produit avec photo et prix
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddingNew(false)}
                className="p-2 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveNewProduct} className="space-y-4">
              <div>
                <label className="block text-sm font-black text-gray-800 mb-1">
                  Nom du produit :
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex : Robe Wax Rouge, Sandales..."
                  value={newNom}
                  onChange={(e) => setNewNom(e.target.value)}
                  className="w-full text-lg font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-emerald-500 focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-sm font-black text-gray-800 mb-1">
                  Catégorie * :
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex : Boisson, Vêtement, Cosmétique..."
                  value={newCategorie}
                  onChange={(e) => setNewCategorie(e.target.value)}
                  className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 focus:border-emerald-500 focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-600 mb-1">
                  Code-barres / QR (optionnel) :
                </label>
                <input
                  type="text"
                  placeholder="Ex : 6194001234567"
                  value={newCodeBarre}
                  onChange={(e) => setNewCodeBarre(e.target.value)}
                  className="w-full text-sm font-bold p-2.5 rounded-2xl border border-gray-300 focus:border-emerald-500 focus:outline-none bg-gray-50 text-gray-900 font-mono"
                />
              </div>

              <div className="space-y-2.5">
                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1">
                    Prix d'achat (F CFA) :
                  </label>
                  <input
                    type="number"
                    min={0}
                    placeholder="Ex : 3000"
                    value={newPrixAchat}
                    onChange={(e) => setNewPrixAchat(e.target.value)}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-emerald-500 focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>

                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setCalcModalMode('new')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#0984E3] border border-blue-200 text-xs font-black transition cursor-pointer"
                  >
                    <Calculator className="w-3.5 h-3.5" />
                    <span>🧮 Calculatrice de prix</span>
                  </button>
                </div>

                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1">
                    Prix de vente (F CFA) :
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    placeholder="Ex : 5000"
                    value={newPrixVente}
                    onChange={(e) => setNewPrixVente(e.target.value)}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-[#00B894] focus:outline-none bg-emerald-50/40 text-emerald-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1">
                    Quantité reçue :
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={newStockQte}
                    onChange={(e) => setNewStockQte(e.target.value.replace(/[^0-9.,]/g, ''))}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-emerald-500 focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>

                <div>
                  <label className="block text-sm font-black text-gray-800 mb-1 flex items-center gap-1">
                    <BellRing className="w-4 h-4 text-red-500" />
                    <span>Seuil alerte stock bas :</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={newSeuilAlerte}
                    onChange={(e) => setNewSeuilAlerte(parseInt(e.target.value, 10) || 1)}
                    className="w-full text-xl font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-red-400 focus:outline-none bg-gray-50 text-gray-900"
                  />
                  <div className="flex justify-end mt-1.5">
                    <button
                      type="button"
                      onClick={() => setAdvancedModalMode('new')}
                      className="inline-flex items-center gap-1 text-xs font-black text-[#6C5CE7] hover:underline cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>
                        Avancé
                        {Number(parseDecimalInput(newSeuilGros)) > 0 && Number(parseDecimalInput(newPrixGros)) > 0
                          ? ` (Gros dès ${newSeuilGros})`
                          : ''}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-sm font-black text-gray-800 mb-2 flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-gray-600" />
                  <span>Photo du produit :</span>
                </label>
                <div className="space-y-3">
                  {newPhotoUrl && (
                    <div className="flex items-center gap-3">
                      <img
                        src={newPhotoUrl}
                        alt="Aperçu"
                        loading="lazy"
                        decoding="async"
                        className="w-20 h-20 rounded-2xl object-cover border-2 border-emerald-400 shadow-sm flex-shrink-0"
                      />
                      <span className="text-xs font-bold text-emerald-700">Photo sélectionnée</span>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleCameraNewPhoto}
                      className="min-h-[48px] bg-teal-600 hover:bg-teal-700 active:scale-95 text-white p-3 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer shadow-sm transition touch-manipulation border border-teal-500/20"
                    >
                      <Camera className="w-4 h-4 stroke-[2.5]" />
                      <span>Caméra</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleGalleryNewPhoto}
                      className="min-h-[48px] bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-95 text-white p-3 rounded-2xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer shadow-sm transition touch-manipulation border border-indigo-500/20"
                    >
                      <ImageIcon className="w-4 h-4 stroke-[2.5]" />
                      <span>Galerie</span>
                    </button>
                  </div>
                  {newPhotoUrl && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setNewPhotoUrl('')}
                        className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-2xl text-xs font-bold border border-red-200 transition active:scale-95 cursor-pointer touch-manipulation"
                      >
                        Retirer la photo
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-gray-200 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="submit"
                  disabled={isSaving}
                  className="btn w-full min-h-[56px] px-4 py-3 rounded-2xl bg-[#00B894] hover:bg-emerald-600 active:scale-95 text-white font-black text-base sm:text-lg inline-flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSaving ? (
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  ) : (
                    <Plus className="w-5 h-5 stroke-[3] shrink-0" />
                  )}
                  <span>{isSaving ? 'Enregistrement...' : 'ENREGISTRER'}</span>
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => saveNewProduct(true)}
                  className="btn w-full min-h-[56px] px-4 py-3 rounded-2xl bg-gray-600 hover:bg-gray-700 active:scale-95 text-white font-black text-base inline-flex items-center justify-center gap-2 shadow-md transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSaving ? (
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  ) : (
                    <Archive className="w-5 h-5 shrink-0" />
                  )}
                  <span>{isSaving ? 'Enregistrement...' : 'Mettre en magasin'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MINI MODAL AVANCÉ : PRIX DE GROS + PRIX PAR FRACTION OPTIONNELS */}
      {advancedModalMode && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div className="w-full max-w-sm bg-white rounded-3xl p-5 sm:p-6 shadow-2xl border-2 border-[#6C5CE7] space-y-4 my-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-2">
              <h4 className="text-lg font-black text-gray-900 flex items-center gap-2">
                <SlidersHorizontal className="w-5 h-5 text-[#6C5CE7]" />
                <span>Options avancées</span>
              </h4>
              <button
                type="button"
                onClick={() => setAdvancedModalMode(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
              >
                ✕
              </button>
            </div>
            <p className="text-xs font-bold text-gray-500">
              Facultatif : laissez vide si ce produit n'a pas de prix de gros ni de prix par fraction.
            </p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  Prix de gros à partir de (quantité)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 5"
                  value={advancedModalMode === 'edit' ? editSeuilGros : newSeuilGros}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9.,]/g, '');
                    if (advancedModalMode === 'edit') setEditSeuilGros(v);
                    else setNewSeuilGros(v);
                  }}
                  className="w-full text-lg font-black p-3 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>
              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  Prix de gros (par unité)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Ex : 2450"
                  value={advancedModalMode === 'edit' ? editPrixGros : newPrixGros}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9.,]/g, '');
                    if (advancedModalMode === 'edit') setEditPrixGros(v);
                    else setNewPrixGros(v);
                  }}
                  className="w-full text-lg font-black p-3 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div className="pt-3 border-t border-gray-200 space-y-2.5">
                <p className="text-xs font-black text-[#6C5CE7]">
                  Prix par fraction (optionnel, prix total exact) :
                </p>
                <div>
                  <label className="block text-xs font-black text-gray-700 mb-1">
                    Prix pour 0,75 (Trois quarts)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 8000"
                    value={advancedModalMode === 'edit' ? editPrix075 : newPrix075}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9.,]/g, '');
                      if (advancedModalMode === 'edit') setEditPrix075(v);
                      else setNewPrix075(v);
                    }}
                    className="w-full text-base font-black p-2.5 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-black text-gray-700 mb-1">
                    Prix pour 0,5 (Demi)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 5500"
                    value={advancedModalMode === 'edit' ? editPrix05 : newPrix05}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9.,]/g, '');
                      if (advancedModalMode === 'edit') setEditPrix05(v);
                      else setNewPrix05(v);
                    }}
                    className="w-full text-base font-black p-2.5 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-black text-gray-700 mb-1">
                    Prix pour 0,25 (Quart)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex : 3000"
                    value={advancedModalMode === 'edit' ? editPrix025 : newPrix025}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9.,]/g, '');
                      if (advancedModalMode === 'edit') setEditPrix025(v);
                      else setNewPrix025(v);
                    }}
                    className="w-full text-base font-black p-2.5 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>
              </div>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  if (advancedModalMode === 'edit') {
                    setEditSeuilGros('');
                    setEditPrixGros('');
                    setEditPrix075('');
                    setEditPrix05('');
                    setEditPrix025('');
                  } else {
                    setNewSeuilGros('');
                    setNewPrixGros('');
                    setNewPrix075('');
                    setNewPrix05('');
                    setNewPrix025('');
                  }
                }}
                className="px-4 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs"
              >
                Effacer
              </button>
              <button
                type="button"
                onClick={() => setAdvancedModalMode(null)}
                className="flex-1 py-2.5 rounded-2xl bg-[#6C5CE7] hover:bg-purple-700 text-white font-black text-sm shadow"
              >
                Valider
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CALCULATRICE DE PRIX OPTIONNELLE (par-dessus le modal produit) */}
      {calcModalMode && (
        <PrixCalculatriceModal
          initialPrixAchat={calcModalMode === 'edit' ? editPrixAchat : newPrixAchat}
          boutiqueId={patron.id}
          onClose={() => setCalcModalMode(null)}
          onApply={({ coutTotalReel, prixVenteConseille }) => {
            if (calcModalMode === 'edit') {
              setEditPrixAchat(String(coutTotalReel));
              if (prixVenteConseille > 0) setEditPrixVente(String(prixVenteConseille));
            } else {
              setNewPrixAchat(String(coutTotalReel));
              if (prixVenteConseille > 0) setNewPrixVente(String(prixVenteConseille));
            }
            setCalcModalMode(null);
          }}
        />
      )}
      {showNouvelArrivage && (
        <NouvelArrivageModal
          patron={patron}
          products={activeProducts}
          actorName={currentUserName}
          onClose={() => setShowNouvelArrivage(false)}
          onSaved={(updatedCount) => {
            setShowNouvelArrivage(false);
            stockFetchCache.delete(patron.id);
            setFeedback(`${updatedCount} produit${updatedCount > 1 ? 's' : ''} mis à jour !`);
            speakFrench(`Nouvel arrivage enregistré. ${updatedCount} produit${updatedCount > 1 ? 's' : ''} mis à jour.`);
            onRefresh();
          }}
        />
      )}
    </div>
  );
};
