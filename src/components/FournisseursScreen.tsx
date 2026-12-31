import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  Check,
  ChevronRight,
  Minus,
  Pencil,
  Phone,
  Plus,
  Trash2,
  Wallet,
  AlertTriangle,
  X,
  Calendar,
  Loader2,
} from 'lucide-react';
import type {
  Fournisseur,
  FournisseurLigne,
  FournisseurRemboursement,
  Patron,
} from '../lib/types';
import {
  addFournisseurLigne,
  addFournisseurRemboursement,
  computeFournisseurTotals,
  computeLigneTotal,
  createFournisseur,
  deleteFournisseur,
  deleteFournisseurLigne,
  loadFournisseursData,
  updateFournisseur,
  updateFournisseurLigne,
  validateFournisseurInput,
  validateFournisseurLigneInput,
  validateRemboursement,
} from '../lib/fournisseurs';
import { formatMontantExactFr, formatQtyFr, round2 } from '../lib/accord';
import { getMainStoreId } from '../lib/mesBoutiques';
import { processSyncQueue } from '../lib/sync';
import { BoutonRetour } from './BoutonRetour';

interface FournisseursScreenProps {
  patron: Patron;
  onBack: () => void;
}

function formatDateFr(iso?: string | null): string {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return '-';
  }
}

export const FournisseursScreen: React.FC<FournisseursScreenProps> = ({
  patron,
  onBack,
}) => {
  const boutiqueId = patron.id;
  const patronId = getMainStoreId(patron) || patron.id;

  const [fournisseurs, setFournisseurs] = useState<Fournisseur[]>([]);
  const [lignes, setLignes] = useState<FournisseurLigne[]>([]);
  const [remboursements, setRemboursements] = useState<FournisseurRemboursement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal Fournisseur (ajout / édition)
  const [showFournisseurModal, setShowFournisseurModal] = useState(false);
  const [editingFournisseur, setEditingFournisseur] = useState<Fournisseur | null>(null);
  const [frnNom, setFrnNom] = useState('');
  const [frnTel, setFrnTel] = useState('');
  const [frnError, setFrnError] = useState<string | null>(null);

  // Modal Confirmation suppression fournisseur
  const [fournisseurToDelete, setFournisseurToDelete] = useState<Fournisseur | null>(null);

  // Modal Ligne produit reçu (ajout / édition)
  const [showLigneModal, setShowLigneModal] = useState(false);
  const [editingLigne, setEditingLigne] = useState<FournisseurLigne | null>(null);
  const [ligneProduit, setLigneProduit] = useState('');
  const [ligneQte, setLigneQte] = useState('1');
  const [lignePrix, setLignePrix] = useState('');
  const [ligneError, setLigneError] = useState<string | null>(null);

  // Modal Confirmation suppression ligne
  const [ligneToDelete, setLigneToDelete] = useState<FournisseurLigne | null>(null);

  // Modal Remboursement
  const [showRembModal, setShowRembModal] = useState(false);
  const [rembMontant, setRembMontant] = useState('');
  const [rembNote, setRembNote] = useState('');
  const [rembError, setRembError] = useState<string | null>(null);

  // Verrous anti-double-clic synchrones + états visuels de chargement
  const [isSavingFrn, setIsSavingFrn] = useState(false);
  const saveFrnLockRef = useRef(false);
  const [isSavingLigne, setIsSavingLigne] = useState(false);
  const saveLigneLockRef = useRef(false);
  const [isSavingRemb, setIsSavingRemb] = useState(false);
  const saveRembLockRef = useRef(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deleteLockRef = useRef(false);

  const showNotice = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => {
      setFeedback((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  const refreshData = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await loadFournisseursData(boutiqueId);
      setFournisseurs(data.fournisseurs);
      setLignes(data.lignes);
      setRemboursements(data.remboursements);
    } finally {
      setIsLoading(false);
    }
  }, [boutiqueId]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  const selectedFournisseur = useMemo(
    () => fournisseurs.find((f) => f.id === selectedId) || null,
    [fournisseurs, selectedId]
  );

  const lignesForSelected = useMemo(
    () => lignes.filter((l) => l.fournisseur_id === selectedId),
    [lignes, selectedId]
  );

  const rembForSelected = useMemo(
    () => remboursements.filter((r) => r.fournisseur_id === selectedId),
    [remboursements, selectedId]
  );

  const selectedTotals = useMemo(
    () => computeFournisseurTotals(lignesForSelected, rembForSelected),
    [lignesForSelected, rembForSelected]
  );

  const totalsByFournisseur = useMemo(() => {
    const map = new Map<string, { totalDu: number; dejaRembourse: number; resteAPayer: number }>();
    for (const f of fournisseurs) {
      const fLignes = lignes.filter((l) => l.fournisseur_id === f.id);
      const fRemb = remboursements.filter((r) => r.fournisseur_id === f.id);
      map.set(f.id, computeFournisseurTotals(fLignes, fRemb));
    }
    return map;
  }, [fournisseurs, lignes, remboursements]);

  // Ouvrir ajout / modif fournisseur
  const openAddFournisseur = () => {
    setEditingFournisseur(null);
    setFrnNom('');
    setFrnTel('');
    setFrnError(null);
    setShowFournisseurModal(true);
  };

  const openEditFournisseur = (f: Fournisseur) => {
    setEditingFournisseur(f);
    setFrnNom(f.nom);
    setFrnTel(f.telephone || '');
    setFrnError(null);
    setShowFournisseurModal(true);
  };

  const handleSaveFournisseur = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveFrnLockRef.current || isSavingFrn) return;
    const check = validateFournisseurInput(frnNom, frnTel);
    if (!check.valid) {
      setFrnError(check.error || 'Nom requis.');
      return;
    }

    saveFrnLockRef.current = true;
    setIsSavingFrn(true);
    try {
      if (editingFournisseur) {
        const updated = await updateFournisseur(editingFournisseur, check.nom, check.telephone);
        setFournisseurs((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
        showNotice(`Fournisseur "${updated.nom}" mis à jour.`);
      } else {
        const created = await createFournisseur(boutiqueId, patronId, check.nom, check.telephone);
        setFournisseurs((prev) => [created, ...prev]);
        showNotice(`Fournisseur "${created.nom}" ajouté.`);
      }
      setShowFournisseurModal(false);
      processSyncQueue().catch(() => {});
    } catch (err: any) {
      setFrnError(err?.message || "Erreur lors de l'enregistrement.");
    } finally {
      saveFrnLockRef.current = false;
      setIsSavingFrn(false);
    }
  };

  const handleConfirmDeleteFournisseur = async () => {
    if (!fournisseurToDelete || deleteLockRef.current || isDeleting) return;
    deleteLockRef.current = true;
    setIsDeleting(true);
    try {
      const target = fournisseurToDelete;
      await deleteFournisseur(target);
      setFournisseurs((prev) => prev.filter((f) => f.id !== target.id));
      setLignes((prev) => prev.filter((l) => l.fournisseur_id !== target.id));
      setRemboursements((prev) => prev.filter((r) => r.fournisseur_id !== target.id));
      if (selectedId === target.id) setSelectedId(null);
      showNotice(`Fournisseur "${target.nom}" supprimé.`);
      setFournisseurToDelete(null);
      processSyncQueue().catch(() => {});
    } finally {
      deleteLockRef.current = false;
      setIsDeleting(false);
    }
  };

  // Ouvrir ajout / modif ligne produit
  const openAddLigne = () => {
    setEditingLigne(null);
    setLigneProduit('');
    setLigneQte('1');
    setLignePrix('');
    setLigneError(null);
    setShowLigneModal(true);
  };

  const openEditLigne = (l: FournisseurLigne) => {
    setEditingLigne(l);
    setLigneProduit(l.nom_produit);
    setLigneQte(formatQtyFr(l.quantite));
    setLignePrix(String(l.prix_unitaire));
    setLigneError(null);
    setShowLigneModal(true);
  };

  const handleSaveLigne = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFournisseur || saveLigneLockRef.current || isSavingLigne) return;
    const check = validateFournisseurLigneInput(ligneProduit, ligneQte, lignePrix);
    if (!check.valid) {
      setLigneError(check.error || 'Informations invalides.');
      return;
    }

    saveLigneLockRef.current = true;
    setIsSavingLigne(true);
    try {
      if (editingLigne) {
        const updated = await updateFournisseurLigne(
          editingLigne,
          check.nom_produit,
          check.quantite,
          check.prix_unitaire
        );
        setLignes((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
        showNotice(`Ligne "${updated.nom_produit}" mise à jour.`);
      } else {
        const created = await addFournisseurLigne(
          selectedFournisseur,
          check.nom_produit,
          check.quantite,
          check.prix_unitaire
        );
        setLignes((prev) => [...prev, created]);
        showNotice(`Produit "${created.nom_produit}" ajouté à la fiche.`);
      }
      setShowLigneModal(false);
      processSyncQueue().catch(() => {});
    } catch (err: any) {
      setLigneError(err?.message || "Erreur lors de l'enregistrement.");
    } finally {
      saveLigneLockRef.current = false;
      setIsSavingLigne(false);
    }
  };

  const handleQuickAdjustLigneQte = async (l: FournisseurLigne, delta: number) => {
    const nextQte = round2(Math.max(0, (Number(l.quantite) || 0) + delta));
    const updated = await updateFournisseurLigne(l, l.nom_produit, nextQte, l.prix_unitaire);
    setLignes((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    processSyncQueue().catch(() => {});
  };

  const handleConfirmDeleteLigne = async () => {
    if (!ligneToDelete || deleteLockRef.current || isDeleting) return;
    deleteLockRef.current = true;
    setIsDeleting(true);
    try {
      const target = ligneToDelete;
      await deleteFournisseurLigne(target);
      setLignes((prev) => prev.filter((l) => l.id !== target.id));
      showNotice(`Ligne "${target.nom_produit}" supprimée.`);
      setLigneToDelete(null);
      processSyncQueue().catch(() => {});
    } finally {
      deleteLockRef.current = false;
      setIsDeleting(false);
    }
  };

  // Remboursement
  const openRembModal = () => {
    setRembMontant('');
    setRembNote('');
    setRembError(null);
    setShowRembModal(true);
  };

  const handleSaveRemboursement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFournisseur || saveRembLockRef.current || isSavingRemb) return;
    const check = validateRemboursement(rembMontant, selectedTotals.resteAPayer);
    if (!check.valid) {
      setRembError(check.error || 'Montant invalide.');
      return;
    }

    saveRembLockRef.current = true;
    setIsSavingRemb(true);
    try {
      const created = await addFournisseurRemboursement(
        selectedFournisseur,
        check.montant,
        rembNote
      );
      setRemboursements((prev) => [created, ...prev]);
      setShowRembModal(false);
      showNotice(`Remboursement de ${formatMontantExactFr(created.montant)} F enregistré.`);
      processSyncQueue().catch(() => {});
    } catch (err: any) {
      setRembError(err?.message || "Erreur lors de l'enregistrement.");
    } finally {
      saveRembLockRef.current = false;
      setIsSavingRemb(false);
    }
  };

  const previewLigneTotal = computeLigneTotal(ligneQte, lignePrix);

  // ============================================================================
  // VUE FICHE FOURNISSEUR
  // ============================================================================
  if (selectedFournisseur) {
    return (
      <div className="space-y-5 pb-28 select-none relative pt-2">
        <BoutonRetour onBack={() => setSelectedId(null)} />

        <div className="flex items-center justify-between gap-2 pl-14 sm:pl-0">
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="hidden sm:inline-flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Fournisseurs</span>
          </button>

          <div className="text-right min-w-0">
            <h2 className="text-lg sm:text-2xl font-black text-gray-900 truncate">
              {selectedFournisseur.nom}
            </h2>
            {selectedFournisseur.telephone && (
              <p className="text-xs sm:text-sm font-bold text-gray-500 flex items-center justify-end gap-1">
                <Phone className="w-3.5 h-3.5" />
                <span>{selectedFournisseur.telephone}</span>
              </p>
            )}
          </div>
        </div>

        {feedback && (
          <div className="p-3.5 rounded-2xl bg-emerald-100 border-2 border-emerald-400 text-emerald-800 font-black text-center text-sm flex items-center justify-center gap-2">
            <Check className="w-4 h-4 stroke-[3]" />
            <span>{feedback}</span>
          </div>
        )}

        {/* RÉSUMÉ CLAIR EN GROS (Anti-conflit) */}
        <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-md p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-center">
              <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                Total dû
              </p>
              <p className="text-xl sm:text-2xl font-black text-slate-900 mt-0.5">
                {formatMontantExactFr(selectedTotals.totalDu)} F
              </p>
            </div>

            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-center">
              <p className="text-[11px] font-black uppercase tracking-wider text-emerald-700">
                Déjà remboursé
              </p>
              <p className="text-xl sm:text-2xl font-black text-emerald-700 mt-0.5">
                {formatMontantExactFr(selectedTotals.dejaRembourse)} F
              </p>
            </div>

            <div
              className={`p-3.5 rounded-2xl border-2 text-center ${
                selectedTotals.resteAPayer > 0
                  ? 'bg-red-50 border-red-300'
                  : 'bg-emerald-50 border-emerald-300'
              }`}
            >
              <p
                className={`text-[11px] font-black uppercase tracking-wider ${
                  selectedTotals.resteAPayer > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                Reste à payer
              </p>
              <p
                className={`text-2xl sm:text-3xl font-black mt-0.5 ${
                  selectedTotals.resteAPayer > 0 ? 'text-red-600' : 'text-emerald-600'
                }`}
              >
                {formatMontantExactFr(selectedTotals.resteAPayer)} F
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openAddLigne}
              className="flex-1 min-w-[160px] min-h-[48px] px-4 py-2.5 rounded-2xl bg-[#0984E3] hover:bg-blue-600 active:scale-95 text-white font-black text-sm inline-flex items-center justify-center gap-2 shadow cursor-pointer"
            >
              <Plus className="w-5 h-5 stroke-[3]" />
              <span>Ajouter un produit</span>
            </button>

            <button
              type="button"
              onClick={openRembModal}
              disabled={selectedTotals.resteAPayer <= 0}
              className={`flex-1 min-w-[140px] min-h-[48px] px-4 py-2.5 rounded-2xl font-black text-sm inline-flex items-center justify-center gap-2 shadow transition ${
                selectedTotals.resteAPayer <= 0
                  ? 'bg-gray-200 text-gray-400 cursor-not-allowed'
                  : 'bg-[#00B894] hover:bg-emerald-600 active:scale-95 text-white cursor-pointer'
              }`}
            >
              <Wallet className="w-5 h-5" />
              <span>Rembourser</span>
            </button>

            <button
              type="button"
              onClick={() => openEditFournisseur(selectedFournisseur)}
              className="p-3 min-h-[48px] rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold cursor-pointer"
              title="Modifier nom ou numéro"
              aria-label="Modifier fournisseur"
            >
              <Pencil className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setFournisseurToDelete(selectedFournisseur)}
              className="p-3 min-h-[48px] rounded-2xl bg-red-50 hover:bg-red-100 text-red-600 font-bold cursor-pointer"
              title="Supprimer ce fournisseur"
              aria-label="Supprimer fournisseur"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[11px] font-bold text-slate-500 text-center">
            Cahier indépendant : ne modifie ni votre stock, ni vos ventes, ni votre caisse.
          </p>
        </div>

        {/* LIGNES PRODUITS REÇUS */}
        <div className="bg-white rounded-3xl border-2 border-gray-200 shadow-sm p-4 sm:p-5 space-y-3">
          <h3 className="text-base sm:text-lg font-black text-gray-900">
            Produits reçus ({lignesForSelected.length})
          </h3>

          {lignesForSelected.length === 0 ? (
            <div className="p-6 rounded-2xl bg-gray-50 border border-dashed border-gray-300 text-center space-y-2">
              <p className="text-sm font-bold text-gray-500">
                Aucun produit enregistré pour ce fournisseur.
              </p>
              <button
                type="button"
                onClick={openAddLigne}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0984E3] text-white font-black text-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Ajouter une première ligne</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {lignesForSelected.map((l) => {
                const lineTotal = computeLigneTotal(l.quantite, l.prix_unitaire);
                return (
                  <div
                    key={l.id}
                    className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col gap-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-black text-sm sm:text-base text-slate-900 break-words">
                          {l.nom_produit}
                        </p>
                        <p className="text-xs font-bold text-slate-500">
                          Prix unitaire : {formatMontantExactFr(l.prix_unitaire)} F
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-[10px] font-black uppercase text-slate-400">Total ligne</p>
                        <p className="font-black text-base text-[#1E3A8A]">
                          {formatMontantExactFr(lineTotal)} F
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-bold text-slate-500 uppercase">Qté :</span>
                        <button
                          type="button"
                          onClick={() => handleQuickAdjustLigneQte(l, -1)}
                          className="w-7 h-7 rounded-full bg-white border border-slate-300 flex items-center justify-center font-black cursor-pointer hover:bg-slate-100"
                          aria-label="Diminuer quantité"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="min-w-[2rem] text-center font-black text-sm text-slate-900">
                          {formatQtyFr(l.quantite)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleQuickAdjustLigneQte(l, 1)}
                          className="w-7 h-7 rounded-full bg-white border border-slate-300 flex items-center justify-center font-black cursor-pointer hover:bg-slate-100"
                          aria-label="Augmenter quantité"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditLigne(l)}
                          className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 font-bold text-xs inline-flex items-center gap-1 cursor-pointer hover:bg-slate-100"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Modifier</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setLigneToDelete(l)}
                          className="p-1.5 rounded-xl bg-red-50 border border-red-200 text-red-600 cursor-pointer hover:bg-red-100"
                          aria-label="Supprimer ligne"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* HISTORIQUE DES REMBOURSEMENTS */}
        <div className="bg-white rounded-3xl border-2 border-gray-200 shadow-sm p-4 sm:p-5 space-y-3">
          <h3 className="text-base sm:text-lg font-black text-gray-900">
            Historique des remboursements ({rembForSelected.length})
          </h3>

          {rembForSelected.length === 0 ? (
            <p className="text-sm font-bold text-gray-500 p-4 rounded-2xl bg-gray-50 text-center">
              Aucun remboursement enregistré pour l&apos;instant.
            </p>
          ) : (
            <div className="space-y-2">
              {rembForSelected.map((r) => (
                <div
                  key={r.id}
                  className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-black text-emerald-900 flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5" />
                      <span>{formatDateFr(r.date)}</span>
                    </p>
                    {r.note && (
                      <p className="text-xs font-semibold text-emerald-700 truncate mt-0.5">
                        {r.note}
                      </p>
                    )}
                  </div>
                  <span className="font-black text-base text-emerald-700 shrink-0">
                    - {formatMontantExactFr(r.montant)} F
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* MODAL AJOUT/EDIT LIGNE */}
        {showLigneModal && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <form
              onSubmit={handleSaveLigne}
              className="w-full max-w-md bg-white rounded-3xl p-5 sm:p-6 shadow-2xl border-4 border-[#0984E3] space-y-4"
            >
              <div className="flex items-center justify-between border-b pb-2">
                <h3 className="text-lg font-black text-gray-900">
                  {editingLigne ? 'Modifier la ligne' : 'Produit reçu du fournisseur'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowLigneModal(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  Nom du produit *
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex : Sacs de riz 25kg"
                  value={ligneProduit}
                  onChange={(e) => setLigneProduit(e.target.value)}
                  className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 focus:border-[#0984E3] outline-none bg-gray-50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-black text-gray-700 mb-1">
                    Quantité reçue *
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={ligneQte}
                    onChange={(e) => setLigneQte(e.target.value.replace(/[^0-9.,]/g, ''))}
                    className="w-full text-lg font-black p-3 rounded-2xl border-2 border-gray-300 focus:border-[#0984E3] outline-none bg-gray-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-black text-gray-700 mb-1">
                    Prix unitaire (F) *
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    placeholder="Ex : 10000"
                    value={lignePrix}
                    onChange={(e) => setLignePrix(e.target.value.replace(/[^0-9.,]/g, ''))}
                    className="w-full text-lg font-black p-3 rounded-2xl border-2 border-gray-300 focus:border-[#0984E3] outline-none bg-gray-50"
                  />
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-between">
                <span className="text-xs font-black text-[#1E3A8A] uppercase">
                  Total de la ligne
                </span>
                <span className="text-xl font-black text-[#1E3A8A]">
                  {formatMontantExactFr(previewLigneTotal)} F
                </span>
              </div>

              {ligneError && (
                <p className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-xl p-2.5">
                  {ligneError}
                </p>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowLigneModal(false)}
                  className="px-4 py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSavingLigne}
                  className="flex-1 py-3 rounded-2xl bg-[#0984E3] hover:bg-blue-600 text-white font-black text-sm cursor-pointer shadow inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSavingLigne && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>
                    {isSavingLigne ? 'Enregistrement...' : editingLigne ? 'Enregistrer' : 'Ajouter la ligne'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* MODAL REMBOURSEMENT */}
        {showRembModal && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <form
              onSubmit={handleSaveRemboursement}
              className="w-full max-w-md bg-white rounded-3xl p-5 sm:p-6 shadow-2xl border-4 border-[#00B894] space-y-4"
            >
              <div className="flex items-center justify-between border-b pb-2">
                <h3 className="text-lg font-black text-gray-900">
                  Enregistrer un remboursement
                </h3>
                <button
                  type="button"
                  onClick={() => setShowRembModal(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 rounded-2xl bg-red-50 border border-red-200 flex items-center justify-between">
                <span className="text-xs font-black text-red-700 uppercase">Reste à payer</span>
                <span className="text-xl font-black text-red-600">
                  {formatMontantExactFr(selectedTotals.resteAPayer)} F
                </span>
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  Montant remboursé (F) *
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="Ex : 80000"
                  value={rembMontant}
                  onChange={(e) => {
                    setRembMontant(e.target.value.replace(/[^0-9.,]/g, ''));
                    if (rembError) setRembError(null);
                  }}
                  className="w-full text-2xl font-black p-3 rounded-2xl border-2 border-[#00B894] outline-none bg-emerald-50/40"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">
                  Note (optionnel)
                </label>
                <input
                  type="text"
                  placeholder="Ex : Payé en espèces / Flooz"
                  value={rembNote}
                  onChange={(e) => setRembNote(e.target.value)}
                  className="w-full text-sm font-bold p-3 rounded-2xl border-2 border-gray-300 outline-none bg-gray-50"
                />
              </div>

              {rembError && (
                <p className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-xl p-2.5">
                  {rembError}
                </p>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowRembModal(false)}
                  className="px-4 py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSavingRemb}
                  className="flex-1 py-3 rounded-2xl bg-[#00B894] hover:bg-emerald-600 text-white font-black text-sm cursor-pointer shadow inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSavingRemb && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{isSavingRemb ? 'Enregistrement...' : 'Confirmer le remboursement'}</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* MODAL CONFIRMATION SUPPRESSION LIGNE */}
        {ligneToDelete && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-4 border-red-500 text-center space-y-4">
              <AlertTriangle className="w-12 h-12 text-red-600 mx-auto" />
              <h3 className="text-lg font-black text-gray-900">Supprimer cette ligne ?</h3>
              <p className="text-sm font-bold text-gray-600">
                Retirer <strong>&quot;{ligneToDelete.nom_produit}&quot;</strong> de la fiche ? Le total dû sera recalculé automatiquement.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setLigneToDelete(null)}
                  className="py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer disabled:opacity-60"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={handleConfirmDeleteLigne}
                  className="py-3 rounded-2xl bg-red-600 text-white font-black text-sm cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{isDeleting ? 'Suppression...' : 'Supprimer'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODALS PARTAGÉS FOURNISSEUR (edit / delete) */}
        {showFournisseurModal && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <form
              onSubmit={handleSaveFournisseur}
              className="w-full max-w-md bg-white rounded-3xl p-5 sm:p-6 shadow-2xl border-4 border-[#1E3A8A] space-y-4"
            >
              <div className="flex items-center justify-between border-b pb-2">
                <h3 className="text-lg font-black text-gray-900">Modifier le fournisseur</h3>
                <button
                  type="button"
                  onClick={() => setShowFournisseurModal(false)}
                  className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">Nom *</label>
                <input
                  type="text"
                  required
                  value={frnNom}
                  onChange={(e) => setFrnNom(e.target.value)}
                  className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 outline-none bg-gray-50"
                />
              </div>
              <div>
                <label className="block text-xs font-black text-gray-700 mb-1">Numéro</label>
                <input
                  type="tel"
                  value={frnTel}
                  onChange={(e) => setFrnTel(e.target.value)}
                  className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 outline-none bg-gray-50"
                />
              </div>
              {frnError && (
                <p className="text-xs font-bold text-red-600 bg-red-50 rounded-xl p-2">{frnError}</p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowFournisseurModal(false)}
                  className="px-4 py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSavingFrn}
                  className="flex-1 py-3 rounded-2xl bg-[#1E3A8A] text-white font-black text-sm cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSavingFrn && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{isSavingFrn ? 'Enregistrement...' : 'Enregistrer'}</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {fournisseurToDelete && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-4 border-red-500 text-center space-y-4">
              <AlertTriangle className="w-12 h-12 text-red-600 mx-auto" />
              <h3 className="text-lg font-black text-gray-900">Supprimer ce fournisseur ?</h3>
              <p className="text-sm font-bold text-gray-600">
                Supprimer <strong>&quot;{fournisseurToDelete.nom}&quot;</strong> ainsi que ses lignes et remboursements ?
              </p>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setFournisseurToDelete(null)}
                  className="py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer disabled:opacity-60"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={handleConfirmDeleteFournisseur}
                  className="py-3 rounded-2xl bg-red-600 text-white font-black text-sm cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{isDeleting ? 'Suppression...' : 'Oui, supprimer'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // VUE LISTE DES FOURNISSEURS
  // ============================================================================
  return (
    <div className="space-y-5 pb-28 select-none relative pt-2">
      <BoutonRetour onBack={onBack} />

      <div className="flex items-center justify-between gap-3 pl-14 sm:pl-0">
        <button
          type="button"
          onClick={onBack}
          className="hidden sm:inline-flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-2xl bg-gray-200 hover:bg-gray-300 font-bold text-gray-800 transition cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Stock</span>
        </button>

        <h2 className="text-xl sm:text-2xl font-black text-gray-900 text-right">
          FOURNISSEURS
        </h2>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-2xl bg-emerald-100 border-2 border-emerald-400 text-emerald-800 font-black text-center text-sm flex items-center justify-center gap-2">
          <Check className="w-4 h-4 stroke-[3]" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Bandeau */}
      <div className="bg-gradient-to-r from-[#1E3A8A] to-blue-800 rounded-3xl p-5 text-white shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-amber-300">
            <BookMarked className="w-4 h-4" />
            <span>Cahier de dettes fournisseurs</span>
          </span>
          <h3 className="text-xl sm:text-2xl font-black">
            {fournisseurs.length} fournisseur{fournisseurs.length > 1 ? 's' : ''}
          </h3>
          <p className="text-xs font-semibold text-blue-100">
            Indépendant de votre stock, de vos ventes et de votre caisse.
          </p>
        </div>

        <button
          type="button"
          onClick={openAddFournisseur}
          className="min-h-[48px] px-5 py-3 rounded-2xl bg-amber-400 hover:bg-amber-300 active:scale-95 text-[#1E3A8A] font-black text-sm inline-flex items-center justify-center gap-2 shadow-lg cursor-pointer shrink-0"
        >
          <Plus className="w-5 h-5 stroke-[3]" />
          <span>Ajouter un fournisseur</span>
        </button>
      </div>

      {/* Liste */}
      {isLoading ? (
        <div className="p-8 text-center font-bold text-gray-500">Chargement...</div>
      ) : fournisseurs.length === 0 ? (
        <div className="p-8 rounded-3xl bg-slate-50 border-2 border-dashed border-slate-300 text-center space-y-3">
          <BookMarked className="w-12 h-12 text-slate-400 mx-auto" />
          <p className="text-sm font-bold text-slate-600">
            Aucun fournisseur enregistré pour le moment.
          </p>
          <button
            type="button"
            onClick={openAddFournisseur}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-[#1E3A8A] text-white font-black text-sm cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Ajouter un fournisseur</span>
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {fournisseurs.map((f) => {
            const totals = totalsByFournisseur.get(f.id) || {
              totalDu: 0,
              dejaRembourse: 0,
              resteAPayer: 0,
            };
            return (
              <div
                key={f.id}
                className="bg-white rounded-3xl border-2 border-gray-200 hover:border-[#0984E3] shadow-sm p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition"
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(f.id)}
                  className="flex-1 text-left min-w-0 cursor-pointer"
                >
                  <h4 className="text-base sm:text-lg font-black text-gray-900 truncate">
                    {f.nom}
                  </h4>
                  {f.telephone && (
                    <p className="text-xs font-bold text-gray-500 flex items-center gap-1 mt-0.5">
                      <Phone className="w-3.5 h-3.5" />
                      <span>{f.telephone}</span>
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-black ${
                        totals.resteAPayer > 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      Reste à payer : {formatMontantExactFr(totals.resteAPayer)} F
                    </span>
                  </div>
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditFournisseur(f)}
                    className="p-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 cursor-pointer"
                    title="Modifier"
                    aria-label={`Modifier ${f.nom}`}
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setFournisseurToDelete(f)}
                    className="p-2.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 cursor-pointer"
                    title="Supprimer"
                    aria-label={`Supprimer ${f.nom}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedId(f.id)}
                    className="px-3.5 py-2 rounded-xl bg-[#1E3A8A] text-white font-black text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Ouvrir</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL AJOUT/EDIT FOURNISSEUR */}
      {showFournisseurModal && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleSaveFournisseur}
            className="w-full max-w-md bg-white rounded-3xl p-5 sm:p-6 shadow-2xl border-4 border-[#1E3A8A] space-y-4"
          >
            <div className="flex items-center justify-between border-b pb-2">
              <h3 className="text-lg font-black text-gray-900">
                {editingFournisseur ? 'Modifier le fournisseur' : 'Ajouter un fournisseur'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFournisseurModal(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-black text-gray-700 mb-1">
                Nom du fournisseur *
              </label>
              <input
                type="text"
                required
                placeholder="Ex : Grossiste Adidogomé"
                value={frnNom}
                onChange={(e) => setFrnNom(e.target.value)}
                className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 outline-none bg-gray-50"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-gray-700 mb-1">
                Numéro de téléphone
              </label>
              <input
                type="tel"
                placeholder="Ex : +228 90 00 00 00"
                value={frnTel}
                onChange={(e) => setFrnTel(e.target.value)}
                className="w-full text-base font-bold p-3 rounded-2xl border-2 border-gray-300 outline-none bg-gray-50"
              />
            </div>
            {frnError && (
              <p className="text-xs font-bold text-red-600 bg-red-50 rounded-xl p-2">{frnError}</p>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowFournisseurModal(false)}
                className="px-4 py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isSavingFrn}
                className="flex-1 py-3 rounded-2xl bg-[#1E3A8A] hover:bg-blue-900 text-white font-black text-sm cursor-pointer shadow inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSavingFrn && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {isSavingFrn ? 'Enregistrement...' : editingFournisseur ? 'Enregistrer' : 'Ajouter'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL CONFIRMATION SUPPRESSION FOURNISSEUR */}
      {fournisseurToDelete && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-4 border-red-500 text-center space-y-4">
            <AlertTriangle className="w-12 h-12 text-red-600 mx-auto" />
            <h3 className="text-lg font-black text-gray-900">Supprimer ce fournisseur ?</h3>
            <p className="text-sm font-bold text-gray-600">
              Supprimer <strong>&quot;{fournisseurToDelete.nom}&quot;</strong> ainsi que ses lignes et son historique de remboursements ?
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setFournisseurToDelete(null)}
                className="py-3 rounded-2xl bg-gray-200 text-gray-800 font-black text-sm cursor-pointer disabled:opacity-60"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDeleteFournisseur}
                className="py-3 rounded-2xl bg-red-600 text-white font-black text-sm cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isDeleting ? 'Suppression...' : 'Oui, supprimer'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
