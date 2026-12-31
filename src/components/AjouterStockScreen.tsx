import React, { useState, useRef } from 'react';
import {
  Camera,
  Image as ImageIcon,
  Sparkles,
  Check,
  Plus,
  Minus,
  ArrowLeft,
  TrendingUp,
  Package,
  RefreshCw,
  BellRing,
  Lock,
  SlidersHorizontal,
  Calculator,
  Archive,
  Loader2,
} from 'lucide-react';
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
import { PrixCalculatriceModal } from './PrixCalculatriceModal';
import { normalizeBarcode } from '../lib/barcode';
import {
  canAddArticle,
  getArticleLimitInfo,
  checkCanAddProduct,
  getLimites,
  getTotalProductsCountByPatron,
  getEffectivePlanSync,
  getArticleLimitMessage,
} from '../lib/checkLimits';
import { getMainStoreId } from '../lib/mesBoutiques';
import { checkProductQuota, uploadProductImage } from '../lib/productStorage';
import { normalizePlanForCompression, type ProductPlan } from '../lib/productCompressor';
import { supabase } from '../lib/supabase';
import { upsertProduitSafely } from '../lib/supabaseHelper';
import {
  takePhotoFromCamera,
  pickPhotoFromGallery,
  pickPhotoInApp,
  persistFormState,
  restoreFormState,
  clearFormState,
} from '../lib/camera';

interface AjouterStockScreenProps {
  patron: Patron;
  products?: Produit[];
  onBack: () => void;
  onProductAdded: () => void;
  onOpenSubscriptionModal?: (plan?: 'populaire' | 'populaire_avance' | 'pro', reason?: string) => void;
}

export const AjouterStockScreen: React.FC<AjouterStockScreenProps> = ({
  patron,
  products = [],
  onBack,
  onProductAdded,
  onOpenSubscriptionModal,
}) => {
  const [nom, setNom] = useState('');
  const [categorie, setCategorie] = useState('');
  const [codeBarre, setCodeBarre] = useState('');
  const [prixAchat, setPrixAchat] = useState('');
  const [prixVente, setPrixVente] = useState('');
  const [stockQte, setStockQte] = useState('10');
  const [seuilAlerte, setSeuilAlerte] = useState<number>(5); // Correction 2: seuil alerte par défaut 5
  const [seuilGros, setSeuilGros] = useState('');
  const [prixGros, setPrixGros] = useState('');
  const [prix075, setPrix075] = useState('');
  const [prix05, setPrix05] = useState('');
  const [prix025, setPrix025] = useState('');
  const [showAdvancedModal, setShowAdvancedModal] = useState(false);
  const [showCalcModal, setShowCalcModal] = useState(false);
  const [photoUrl, setPhotoUrl] = useState<string>(
    'https://images.unsplash.com/photo-1578587018452-892bacefd3f2?auto=format&fit=crop&w=600&q=80'
  );

  // Correction 1: Génération 4 images EFA
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedImages, setGeneratedImages] = useState<string[]>([]);
  const [generationSeed, setGenerationSeed] = useState(Date.now());

  const [isLoading, setIsLoading] = useState(false);
  const saveLockRef = useRef(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Restauration automatique du formulaire si déchargé par l'OS Android
  React.useEffect(() => {
    const draft = restoreFormState<{
      nom?: string;
      prixAchat?: string;
      prixVente?: string;
      stockQte?: string;
      seuilAlerte?: number;
      photoUrl?: string;
    }>('ajouter_stock');

    if (draft) {
      if (draft.nom) setNom(draft.nom);
      if (draft.prixAchat) setPrixAchat(draft.prixAchat);
      if (draft.prixVente) setPrixVente(draft.prixVente);
      if (draft.stockQte) setStockQte(draft.stockQte);
      if (draft.seuilAlerte !== undefined) setSeuilAlerte(draft.seuilAlerte);
      if (draft.photoUrl) setPhotoUrl(draft.photoUrl);
    }
  }, []);

  const [sharedProductCount, setSharedProductCount] = useState<number>(() =>
    products.filter((p) => p.status !== 'deleted' && !p.is_deleted).length
  );

  React.useEffect(() => {
    let active = true;
    getTotalProductsCountByPatron(patron)
      .then((cnt) => {
        if (active) setSharedProductCount(cnt);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [patron, products]);

  // Marge auto calculée (sans arrondi entier)
  const parsedAchat = parseDecimalInput(prixAchat);
  const parsedVente = parseDecimalInput(prixVente);
  const numAchat = isNaN(parsedAchat) ? 0 : round2(Math.max(0, parsedAchat));
  const numVente = isNaN(parsedVente) ? 0 : round2(Math.max(0, parsedVente));
  const marge = round2(numVente - numAchat);
  const activeProducts = products.filter((p) => p.status !== 'deleted' && !p.is_deleted);
  const currentLimites = getLimites(getEffectivePlanSync(patron));
  const totalPatronArticles = Math.max(activeProducts.length, sharedProductCount);
  const isLimitReached = !canAddArticle(patron, totalPatronArticles);

  // Capture CAMÉRA in-app Capacitor
  const handleCamera = async () => {
    const currentForm = {
      nom,
      prixAchat,
      prixVente,
      stockQte,
      seuilAlerte,
      photoUrl,
    };
    const photo = await takePhotoFromCamera({
      formKey: 'ajouter_stock',
      formData: currentForm,
    });
    if (photo) {
      setPhotoUrl(photo);
      setGeneratedImages([]);
    }
  };

  // Sélection GALERIE in-app Capacitor
  const handleGallery = async () => {
    const currentForm = {
      nom,
      prixAchat,
      prixVente,
      stockQte,
      seuilAlerte,
      photoUrl,
    };
    const photo = await pickPhotoFromGallery({
      formKey: 'ajouter_stock',
      formData: currentForm,
    });
    if (photo) {
      setPhotoUrl(photo);
      setGeneratedImages([]);
    }
  };

  const handlePickPhoto = handleCamera;

  // Correction 1: Générer 4 images avec EFA via Pollinations API
  const handleGenerateImages = (seedOffset = 0) => {
    if (!nom.trim()) {
      setFeedback("Tape d'abord le nom du produit (ex: Robe wax rouge)");
      speakFrench("Indique d'abord le nom du produit pour que je puisse générer les photos");
      return;
    }

    setIsGenerating(true);
    setFeedback(null);
    const newSeed = Date.now() + seedOffset;
    setGenerationSeed(newSeed);

    const promptText = `${nom.trim()} product photo white background e-commerce professional studio lighting`;
    const encodedPrompt = encodeURIComponent(promptText);

    // 4 variations de seed
    const variations = [
      `https://image.pollinations.ai/prompt/${encodedPrompt}?width=500&height=500&nologo=true&seed=${newSeed + 1}`,
      `https://image.pollinations.ai/prompt/${encodedPrompt}?width=500&height=500&nologo=true&seed=${newSeed + 2}`,
      `https://image.pollinations.ai/prompt/${encodedPrompt}?width=500&height=500&nologo=true&seed=${newSeed + 3}`,
      `https://image.pollinations.ai/prompt/${encodedPrompt}?width=500&height=500&nologo=true&seed=${newSeed + 4}`,
    ];

    setGeneratedImages(variations);
    speakFrench('Voici 4 propositions photos créées par EFA. Choisis celle qui te plaît !');
    setIsGenerating(false);
  };

  const handleSelectGeneratedImage = (url: string) => {
    setPhotoUrl(url);
    setGeneratedImages([]);
    speakFrench('Photo sélectionnée pour le produit !');
  };

  const saveProduct = async (enMagasin: boolean) => {
    if (saveLockRef.current || isLoading) return;
    if (!nom.trim()) {
      setFeedback('Donne un nom au produit.');
      return;
    }
    if (!categorie.trim()) {
      setFeedback('La catégorie est obligatoire (Ex : Boisson, Vêtement, Cosmétique...).');
      return;
    }
    if (numVente <= 0) {
      setFeedback('Indique le prix de vente.');
      return;
    }

    // Verrou synchrone AVANT tout appel async (empêche tout double clic et le contournement 8/7)
    saveLockRef.current = true;
    setIsLoading(true);
    setFeedback(null);

    const userPlan = normalizePlanForCompression(patron.subscription_status);
    const mainStoreId = getMainStoreId(patron);

    const prodId = 'prod-' + Date.now();
    let finalPhotoUrl = photoUrl;

    try {
      // GARDE-FOU STRICT : Quota TOTAL PAR PATRON avec checkCanAddProduct() (exécuté SOUS le verrou, AVANT upload)
      const quotaCheck = await checkCanAddProduct(patron);
      if (!quotaCheck.allowed) {
        const msg = quotaCheck.message || `Limite de ${quotaCheck.maxLimit} articles atteinte pour votre compte.`;
        setFeedback(msg);
        speakFrench(msg);
        alert(msg);
        if (onOpenSubscriptionModal) {
          onOpenSubscriptionModal(
            quotaCheck.plan === 'essai'
              ? 'populaire'
              : quotaCheck.plan === 'populaire'
              ? 'populaire_avance'
              : 'pro',
            msg
          );
        }
        return;
      }

      // D'ABORD uploader le vrai fichier vers le bucket 'efa-photos'
      if (photoUrl) {
        try {
          const uploaded = await uploadProductImage(photoUrl, patron.id, prodId, userPlan);
          if (uploaded) finalPhotoUrl = uploaded;
        } catch (uploadErr) {
          console.warn('[AjouterStock] Note upload image, fallback photo locale:', uploadErr);
        }
      }

      const parsedQte = parseDecimalInput(stockQte);
      const numQte = isNaN(parsedQte) ? 1 : round2(Math.max(0, parsedQte));
      const parsedSeuilGros = seuilGros.trim() ? parseDecimalInput(seuilGros) : NaN;
      const parsedPrixGros = prixGros.trim() ? parseDecimalInput(prixGros) : NaN;
      const validWholesale = !isNaN(parsedSeuilGros) && parsedSeuilGros > 0 && !isNaN(parsedPrixGros) && parsedPrixGros > 0;
      const prix075Val = normalizeOptionalPositivePrice(prix075);
      const prix05Val = normalizeOptionalPositivePrice(prix05);
      const prix025Val = normalizeOptionalPositivePrice(prix025);

      const newProduit: Produit = {
        id: prodId,
        boutique_id: patron.id,
        patron_id: mainStoreId || patron.id,
        nom: nom.trim(),
        categorie: categorie.trim(),
        code_barre: normalizeBarcode(codeBarre) || null,
        photo_url: finalPhotoUrl,
        prix_achat: numAchat,
        prix_vente: numVente,
        stock_qte: numQte,
        seuil_alerte: seuilAlerte,
        seuil_gros: validWholesale ? round2(parsedSeuilGros) : null,
        prix_gros: validWholesale ? round2(parsedPrixGros) : null,
        prix_075: prix075Val,
        prix_05: prix05Val,
        prix_025: prix025Val,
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
            nom: newProduit.nom,
            categorie: newProduit.categorie,
            code_barre: newProduit.code_barre ?? null,
            prix_vente: newProduit.prix_vente,
            prix_achat: newProduit.prix_achat,
            stock_qte: newProduit.stock_qte,
            seuil_alerte: newProduit.seuil_alerte,
            seuil_gros: newProduit.seuil_gros,
            prix_gros: newProduit.prix_gros,
            prix_075: newProduit.prix_075,
            prix_05: newProduit.prix_05,
            prix_025: newProduit.prix_025,
            photo_url: finalPhotoUrl,
            en_magasin: enMagasin,
            created_at: newProduit.created_at,
          },
          patron
        );
        newProduit.patron_id = resolvedPatronId || patron.id;

        if (insertErr) {
          console.error('[AjouterStock] Erreur Supabase:', insertErr);
          if (String(insertErr?.code || '') !== '23503') {
            setFeedback(`Erreur Supabase: ${insertErr.message}`);
            speakFrench("Échec de l'enregistrement sur Supabase");
            saveLockRef.current = false;
            setIsLoading(false);
            return;
          }
        }
      }

      // 2. Cache local Dexie
      await db.produits.put(newProduit);
      await queueSyncItem('produits', 'insert', prodId, newProduit);

      // MODIF 1: Log historique ajout stock
      logAction({
        patron_id: patron.id,
        action_type: 'ajout_stock',
        description: `Ajout nouveau produit ${newProduit.nom} (${formatQtyFr(newProduit.stock_qte)} unités à ${formatMontantExactFr(newProduit.prix_vente)}F)`,
        montant: newProduit.stock_qte * newProduit.prix_vente,
      }).catch(console.error);

      const fractionAuditNew = buildFractionPriceAuditChanges(
        { prix_075: null, prix_05: null, prix_025: null },
        { prix_075: prix075Val, prix_05: prix05Val, prix_025: prix025Val }
      );
      for (const changeMsg of fractionAuditNew) {
        logAuditEvent({
          boutique_id: patron.id,
          patron_id: mainStoreId || patron.id,
          employe_id: null,
          employe_nom: patron.nom,
          employe_role: 'patron',
          action: 'prix_fraction_modifie',
          details: `${newProduit.nom} — ${changeMsg}`,
        });
      }

      if (enMagasin) {
        speakFrench(`Produit ${newProduit.nom} mis en magasin.`);
        setFeedback(`Produit "${newProduit.nom}" mis en magasin (masqué de Vendre) !`);
      } else {
        speakFrench(`Produit ${newProduit.nom} ajouté avec succès au stock !`);
        setFeedback(`Produit "${newProduit.nom}" ajouté avec succès !`);
      }

      clearFormState('ajouter_stock');
      setNom('');
      setCategorie('');
      setCodeBarre('');
      setPrixAchat('');
      setPrixVente('');
      setStockQte('10');
      setSeuilAlerte(5);
      setSeuilGros('');
      setPrixGros('');
      setPrix075('');
      setPrix05('');
      setPrix025('');

      setTimeout(() => {
        onProductAdded();
      }, 900);
    } catch (err) {
      console.error('Erreur ajout stock:', err);
      setFeedback("Erreur lors de l'enregistrement.");
    } finally {
      saveLockRef.current = false;
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveProduct(false);
  };

  return (
    <div className="space-y-6 pb-28 select-none">
      {/* Header avec retour */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Retour</span>
        </button>

        <h2 className="text-2xl font-black text-gray-900">
          AJOUTER UN PRODUIT
        </h2>
      </div>

      {feedback && (
        <div className="p-4 rounded-2xl bg-amber-100 border-2 border-amber-400 text-amber-900 font-black text-center text-lg flex items-center justify-center gap-2">
          <span>{feedback}</span>
        </div>
      )}

      {/* Bannière Limite Articles Atteinte (partagée sur toutes les boutiques du patron) */}
      {isLimitReached && (
        <div className="p-4 sm:p-5 rounded-3xl bg-amber-50 border-2 border-amber-300 text-amber-950 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-200 text-amber-900 flex items-center justify-center font-black shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h4 className="font-black text-sm sm:text-base">
                {getArticleLimitMessage(currentLimites.plan)}
              </h4>
              <p className="text-xs font-semibold text-amber-800">
                Supprimez un produit ou passez à un plan supérieur. ({totalPatronArticles} / {currentLimites.maxArticles} utilisés sur toutes vos boutiques)
              </p>
            </div>
          </div>
          {onOpenSubscriptionModal && currentLimites.plan !== 'pro' && (
            <button
              type="button"
              onClick={() =>
                onOpenSubscriptionModal(
                  currentLimites.plan === 'essai'
                    ? 'populaire'
                    : currentLimites.plan === 'populaire'
                    ? 'populaire_avance'
                    : 'pro',
                  "Augmenter votre limite d'articles"
                )
              }
              className="px-4 py-2 rounded-xl bg-[#0A53FF] hover:bg-blue-700 active:scale-95 text-white font-black text-xs shadow-md transition cursor-pointer shrink-0"
            >
              {currentLimites.plan === 'essai'
                ? 'Passer à Populaire (150)'
                : currentLimites.plan === 'populaire'
                ? 'Passer à Populaire Avancé (400)'
                : 'Passer à Pro Premium (1 000) 👑'}
            </button>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="bg-white rounded-3xl p-6 border-2 border-gray-200 shadow-sm space-y-6">
        {/* Nom du produit en premier pour permettre la génération photo */}
        <div>
          <label className="block text-base font-black text-gray-800 mb-1 flex items-center gap-2">
            <Package className="w-5 h-5 text-[#E17055]" />
            1. Nom de l'article :
          </label>
          <input
            type="text"
            required
            placeholder="Ex : Robe wax rouge, Chemise coton, Sandales..."
            value={nom}
            onChange={(e) => setNom(e.target.value)}
            className="w-full text-xl font-bold p-4 rounded-2xl border-2 border-gray-300 focus:border-[#E17055] focus:outline-none bg-gray-50 text-gray-900"
          />
        </div>

        {/* Catégorie obligatoire, vide par défaut */}
        <div>
          <label className="block text-base font-black text-gray-800 mb-1">
            Catégorie * :
          </label>
          <input
            type="text"
            required
            placeholder="Ex : Boisson, Vêtement, Cosmétique..."
            value={categorie}
            onChange={(e) => setCategorie(e.target.value)}
            className="w-full text-lg font-bold p-3.5 rounded-2xl border-2 border-gray-300 focus:border-[#E17055] focus:outline-none bg-gray-50 text-gray-900"
          />
        </div>

        {/* Code-barres / QR optionnel */}
        <div>
          <label className="block text-sm font-black text-gray-700 mb-1">
            Code-barres / QR (optionnel) :
          </label>
          <input
            type="text"
            placeholder="Ex : 6194001234567"
            value={codeBarre}
            onChange={(e) => setCodeBarre(e.target.value)}
            className="w-full text-base font-bold font-mono p-3 rounded-2xl border border-gray-300 focus:border-[#E17055] focus:outline-none bg-gray-50 text-gray-900"
          />
        </div>

        {/* CORRECTION 1 : 3 OPTIONS PHOTO EN LIGNE */}
        <div>
          <label className="block text-base font-black text-gray-800 mb-2">
            2. Photo du produit (3 options faciles) :
          </label>

          <div className="flex flex-col sm:flex-row items-center gap-4 mb-4">
            <div className="relative w-32 h-32 rounded-2xl overflow-hidden border-4 border-[#E17055] shadow-md flex-shrink-0 bg-gray-100">
              <img
                src={photoUrl}
                alt="Aperçu produit"
                className="w-full h-full object-cover"
              />
            </div>

            <div className="w-full space-y-2">
              <div className="grid grid-cols-2 gap-2">
                {/* Bouton 1 : Caméra */}
                <button
                  type="button"
                  onClick={handleCamera}
                  className="min-h-[52px] p-3 rounded-2xl bg-teal-600 hover:bg-teal-700 active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-sm cursor-pointer text-center transition touch-manipulation border border-teal-500/20"
                >
                  <Camera className="w-4 h-4 stroke-[2.5]" />
                  <span>Caméra</span>
                </button>

                {/* Bouton 2 : Galerie */}
                <button
                  type="button"
                  onClick={handleGallery}
                  className="min-h-[52px] p-3 rounded-2xl bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-sm cursor-pointer text-center transition touch-manipulation border border-indigo-500/20"
                >
                  <ImageIcon className="w-4 h-4 stroke-[2.5]" />
                  <span>Galerie</span>
                </button>
              </div>

              {/* Option IA : GÉNÉRER AVEC EFA ✨ */}
              <button
                type="button"
                onClick={() => handleGenerateImages(0)}
                disabled={isGenerating}
                className="w-full min-h-[46px] p-2.5 rounded-2xl bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow text-center transition touch-manipulation"
              >
                <Sparkles className="w-4 h-4 stroke-[2.5]" />
                <span>GÉNÉRER AVEC EFA ✨</span>
              </button>
            </div>
          </div>

          {/* Grille 2x2 des 4 images générées par EFA */}
          {generatedImages.length > 0 && (
            <div className="p-4 rounded-3xl bg-purple-50 border-2 border-purple-300 space-y-3 animate-in fade-in">
              <div className="flex items-center justify-between">
                <span className="text-sm font-black text-purple-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#6C5CE7]" />
                  4 photos générées par EFA pour "{nom}" :
                </span>
                <button
                  type="button"
                  onClick={() => handleGenerateImages(100)}
                  className="px-3 py-1.5 rounded-xl bg-purple-200 hover:bg-purple-300 text-purple-900 text-xs font-black flex items-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Régénérer 4 autres</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {generatedImages.map((imgUrl, idx) => (
                  <div
                    key={idx}
                    className="bg-white rounded-2xl p-2 border-2 border-purple-200 flex flex-col items-center gap-2 shadow-sm"
                  >
                    <div className="w-full aspect-square rounded-xl overflow-hidden bg-gray-100">
                      <img
                        src={imgUrl}
                        alt={`Proposition ${idx + 1}`}
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectGeneratedImage(imgUrl)}
                      className="w-full py-2 px-3 rounded-xl bg-[#00B894] hover:bg-emerald-600 active:scale-95 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1 shadow"
                    >
                      <Check className="w-4 h-4 stroke-[3]" />
                      <span>CHOISIR</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Prix achat, Calculatrice discrète & Prix vente */}
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-black text-gray-800 mb-1">
              Prix d'achat (F CFA) :
            </label>
            <input
              type="number"
              min={0}
              placeholder="Ex : 3000"
              value={prixAchat}
              onChange={(e) => setPrixAchat(e.target.value)}
              className="w-full text-2xl font-black p-4 rounded-2xl border-2 border-gray-300 focus:border-[#E17055] focus:outline-none bg-gray-50 text-gray-900"
            />
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setShowCalcModal(true)}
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
              value={prixVente}
              onChange={(e) => setPrixVente(e.target.value)}
              className="w-full text-2xl font-black p-4 rounded-2xl border-2 border-[#00B894] focus:outline-none bg-emerald-50/40 text-emerald-900"
            />
          </div>
        </div>

        {/* Stock initial & CORRECTION 2 : SEUIL ALERTE BAS AJUSTABLE */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-black text-gray-800 mb-1">
              Quantité en stock reçue :
            </label>
            <input
              type="text"
              inputMode="decimal"
              required
              value={stockQte}
              onChange={(e) => setStockQte(e.target.value.replace(/[^0-9.,]/g, ''))}
              className="w-full text-2xl font-black p-4 rounded-2xl border-2 border-gray-300 focus:border-[#E17055] focus:outline-none bg-gray-50 text-gray-900"
            />
          </div>

          <div>
            <label className="block text-sm font-black text-gray-800 mb-1 flex items-center gap-1.5">
              <BellRing className="w-4 h-4 text-red-500" />
              <span>Seuil alerte stock bas :</span>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSeuilAlerte((s) => Math.max(1, s - 1))}
                className="w-12 h-14 rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-xl flex items-center justify-center active:scale-95"
              >
                <Minus className="w-5 h-5 stroke-[3]" />
              </button>
              <div className="flex-1 text-center bg-red-50 border-2 border-red-300 rounded-2xl h-14 flex items-center justify-center">
                <span className="text-2xl font-black text-red-700">{seuilAlerte}</span>
                <span className="text-xs font-bold text-red-500 ml-1.5">unités</span>
              </div>
              <button
                type="button"
                onClick={() => setSeuilAlerte((s) => s + 1)}
                className="w-12 h-14 rounded-2xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-black text-xl flex items-center justify-center active:scale-95"
              >
                <Plus className="w-5 h-5 stroke-[3]" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 mt-1">
              <p className="text-[11px] font-bold text-gray-400">
                Alerte rouge quand il reste {seuilAlerte} pièce(s) ou moins.
              </p>
              <button
                type="button"
                onClick={() => setShowAdvancedModal(true)}
                className="inline-flex items-center gap-1 text-xs font-black text-[#6C5CE7] hover:underline shrink-0 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>
                  Avancé
                  {Number(parseDecimalInput(seuilGros)) > 0 && Number(parseDecimalInput(prixGros)) > 0
                    ? ` (Gros dès ${seuilGros})`
                    : ''}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* MARGE AUTO CALCULÉE VERTE */}
        {numVente > 0 && (
          <div className="p-4 rounded-2xl bg-emerald-50 border-2 border-emerald-400 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-6 h-6 text-[#00B894]" />
              <span className="text-base font-black text-emerald-900">
                BÉNÉFICE PAR PIÈCE :
              </span>
            </div>
            <span
              className={`text-2xl font-black ${
                marge >= 0 ? 'text-[#00B894]' : 'text-red-600'
              }`}
            >
              {marge >= 0 ? `+${marge.toLocaleString('fr-FR')} F` : `${marge.toLocaleString('fr-FR')} F`}
            </span>
          </div>
        )}

        {/* BOUTONS DU BAS : ENREGISTRER (orange -> Boutique) & METTRE EN MAGASIN (gris) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
          <button
            type="submit"
            disabled={isLoading || isLimitReached}
            className={`w-full min-h-[72px] py-4 px-5 rounded-2xl font-black text-lg sm:text-xl flex items-center justify-center gap-2.5 shadow-xl transition border-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
              isLimitReached
                ? 'bg-gray-200 border-gray-300 text-gray-400 cursor-not-allowed opacity-80'
                : 'bg-[#E17055] hover:bg-orange-600 active:scale-95 text-white shadow-orange-500/25 border-orange-500'
            }`}
          >
            {isLimitReached ? (
              <>
                <Lock className="w-6 h-6 stroke-[2.5]" />
                <span>LIMITE ATTEINTE</span>
              </>
            ) : (
              <>
                {isLoading ? (
                  <Loader2 className="w-7 h-7 animate-spin shrink-0" />
                ) : (
                  <Plus className="w-7 h-7 stroke-[3] shrink-0" />
                )}
                <span>{isLoading ? 'Enregistrement...' : 'ENREGISTRER'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isLoading || isLimitReached}
            onClick={() => saveProduct(true)}
            className={`w-full min-h-[72px] py-4 px-5 rounded-2xl font-black text-lg flex items-center justify-center gap-2.5 shadow-lg transition border-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
              isLimitReached
                ? 'bg-gray-200 border-gray-300 text-gray-400 cursor-not-allowed opacity-80'
                : 'bg-gray-600 hover:bg-gray-700 active:scale-95 text-white border-gray-500'
            }`}
          >
            {isLoading ? (
              <Loader2 className="w-6 h-6 animate-spin shrink-0" />
            ) : (
              <Archive className="w-6 h-6 shrink-0" />
            )}
            <span>{isLoading ? 'Enregistrement...' : 'Mettre en magasin'}</span>
          </button>
        </div>
      </form>

      {/* MINI MODAL AVANCÉ : PRIX DE GROS + PRIX PAR FRACTION OPTIONNELS */}
      {showAdvancedModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div className="w-full max-w-sm bg-white rounded-3xl p-5 sm:p-6 shadow-2xl border-2 border-[#6C5CE7] space-y-4 my-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-2">
              <h4 className="text-lg font-black text-gray-900 flex items-center gap-2">
                <SlidersHorizontal className="w-5 h-5 text-[#6C5CE7]" />
                <span>Options avancées</span>
              </h4>
              <button
                type="button"
                onClick={() => setShowAdvancedModal(false)}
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
                  value={seuilGros}
                  onChange={(e) => setSeuilGros(e.target.value.replace(/[^0-9.,]/g, ''))}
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
                  value={prixGros}
                  onChange={(e) => setPrixGros(e.target.value.replace(/[^0-9.,]/g, ''))}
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
                    value={prix075}
                    onChange={(e) => setPrix075(e.target.value.replace(/[^0-9.,]/g, ''))}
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
                    value={prix05}
                    onChange={(e) => setPrix05(e.target.value.replace(/[^0-9.,]/g, ''))}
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
                    value={prix025}
                    onChange={(e) => setPrix025(e.target.value.replace(/[^0-9.,]/g, ''))}
                    className="w-full text-base font-black p-2.5 rounded-2xl border-2 border-gray-300 focus:border-[#6C5CE7] focus:outline-none bg-gray-50 text-gray-900"
                  />
                </div>
              </div>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setSeuilGros('');
                  setPrixGros('');
                  setPrix075('');
                  setPrix05('');
                  setPrix025('');
                }}
                className="px-4 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs"
              >
                Effacer
              </button>
              <button
                type="button"
                onClick={() => setShowAdvancedModal(false)}
                className="flex-1 py-2.5 rounded-2xl bg-[#6C5CE7] hover:bg-purple-700 text-white font-black text-sm shadow"
              >
                Valider
              </button>
            </div>
          </div>
        </div>
      )}

      {showCalcModal && (
        <PrixCalculatriceModal
          initialPrixAchat={prixAchat}
          boutiqueId={patron.id}
          onClose={() => setShowCalcModal(false)}
          onApply={({ coutTotalReel, prixVenteConseille }) => {
            setPrixAchat(String(coutTotalReel));
            if (prixVenteConseille > 0) setPrixVente(String(prixVenteConseille));
            setShowCalcModal(false);
          }}
        />
      )}
    </div>
  );
};
