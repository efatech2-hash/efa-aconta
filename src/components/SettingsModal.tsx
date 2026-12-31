import React, { useState, useEffect, useRef } from 'react';
import {
  KeyRound,
  Shield,
  Smartphone,
  Check,
  X,
  AlertCircle,
  LogOut,
  ToggleLeft,
  ToggleRight,
  Send,
  MessageSquare,
  Pencil,
  Store,
  User,
  Users,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Eye,
  EyeOff,
  Camera,
  Image as ImageIcon,
  Cloud,
  RefreshCw,
  Crown,
  Sparkles,
  CheckCircle2,
  Trash2,
  Laptop,
  Bell,
  FileText,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import { LegalModal, type LegalModalType } from './LegalModals';
import type { Patron, CurrentUser, Employe } from '../lib/types';
import { verifyPin, hashPin } from '../lib/security';
import {
  showNotif,
  NOTIF_ENABLED_KEY,
  NOTIF_HOUR_KEY,
  NOTIF_SETTINGS_EVENT,
} from '../lib/dailyNotification';
import { db } from '../lib/db';
import { queueSyncItem, clearSyncQueue } from '../lib/sync';
import { speakFrench } from '../lib/speech';
import { supabase } from '../lib/supabase';
import { logAction } from '../lib/historique';
import { BoutonRetour } from './BoutonRetour';
import { takePhotoFromCamera, pickPhotoFromGallery } from '../lib/camera';
import { uploadProfilePhoto } from '../lib/productStorage';
import { ensurePatronExistsInSupabase, safeSupabaseWrite } from '../lib/supabaseHelper';
import {
  getBoutiqueDevices,
  disconnectDevice,
  getDeviceId,
  getActiveBoutiqueId,
  DEVICE_LIMITS,
  type EfaDeviceRecord,
} from '../lib/deviceAuth';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  patron: Patron;
  currentUser: CurrentUser;
  employes?: Employe[];
  onLogout: () => void;
  onPatronUpdated: (updated: Patron) => void;
  onOpenSubscriptionModal?: (plan?: 'populaire' | 'pro', reason?: string) => void;
  onDataRefresh?: () => void;
  onNavigate?: (tab: 'home' | 'vendre' | 'mon-argent' | 'stock' | 'ajouter' | 'employes' | 'ambassadrice' | 'mes-ventes' | 'historique' | 'mon-abonnement') => void;
  onOpenMonAbonnementModal?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  patron,
  currentUser,
  employes = [],
  onLogout,
  onPatronUpdated,
  onOpenSubscriptionModal,
  onDataRefresh,
  onNavigate,
  onOpenMonAbonnementModal,
}) => {
  // Paramètres réservés exclusivement à la boutique principale (aucun paramètre pour btq 2/3)
  const isSubStore = patron.type === 'SUB' || Boolean(patron.parentId);

  // Changement de PIN
  const [isChangingPin, setIsChangingPin] = useState(false);
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinFeedback, setPinFeedback] = useState<string | null>(null);
  const [isPinSuccess, setIsPinSuccess] = useState(false);

  // OTP Reset WhatsApp
  const [isOtpResetMode, setIsOtpResetMode] = useState(false);
  const [generatedOtp, setGeneratedOtp] = useState<string | null>(null);
  const [enteredOtp, setEnteredOtp] = useState('');
  const [otpResetNewPin, setOtpResetNewPin] = useState('');
  const [otpFeedback, setOtpFeedback] = useState<string | null>(null);

  // Préférence auto-déconnexion
  const [autoLogout, setAutoLogout] = useState(patron.auto_logout_after_action ?? true);

  // Rappel Quotidien 9h
  const [notifEnabled, setNotifEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem(NOTIF_ENABLED_KEY) !== 'false';
    }
    return true;
  });
  const [notifHour, setNotifHour] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem(NOTIF_HOUR_KEY) || '9';
    }
    return '9';
  });
  const [isTestingNotif, setIsTestingNotif] = useState(false);
  const [testNotifFeedback, setTestNotifFeedback] = useState<string | null>(null);

  // BLOC 1: Profil Patron (photo_profil + nom patron)
  const [patronNom, setPatronNom] = useState(patron.nom);
  const [patronPhotoUrl, setPatronPhotoUrl] = useState<string>(patron.photo_url || '');
  const [isSavingProfilPatron, setIsSavingProfilPatron] = useState(false);
  const saveProfilLockRef = useRef(false);
  const [profilPatronFeedback, setProfilPatronFeedback] = useState<string | null>(null);

  // BLOC 2: Ma Boutique (Nom de la boutique uniquement + bouton Modifier à côté)
  const [boutiqueNom, setBoutiqueNom] = useState(patron.nom_boutique || '');
  const [isSavingBoutiqueBloc, setIsSavingBoutiqueBloc] = useState(false);
  const saveBoutiqueLockRef = useRef(false);
  const [boutiqueBlocFeedback, setBoutiqueBlocFeedback] = useState<string | null>(null);

  // MODIF 6: Modifier Nom employé
  const [editingEmp, setEditingEmp] = useState<Employe | null>(null);
  const [editEmpNom, setEditEmpNom] = useState('');
  const [isSavingEditEmp, setIsSavingEditEmp] = useState(false);
  const saveEditEmpLockRef = useRef(false);
  const [isSavingPin, setIsSavingPin] = useState(false);
  const savePinLockRef = useRef(false);
  const [isSavingOtpReset, setIsSavingOtpReset] = useState(false);
  const saveOtpResetLockRef = useRef(false);

  // Appareils connectés (Multi-devices)
  const [devicesList, setDevicesList] = useState<EfaDeviceRecord[]>([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);
  const [currentDeviceId, setCurrentDeviceId] = useState<string>('');
  const [openLegalModal, setOpenLegalModal] = useState<LegalModalType>(null);

  // Vider la file de synchronisation (anti-blocage 409)
  const [clearQueueMsg, setClearQueueMsg] = useState<string | null>(null);
  const handleClearQueue = async () => {
    const count = await clearSyncQueue();
    setClearQueueMsg(`File vidée (${count} élément${count > 1 ? 's' : ''})`);
    setTimeout(() => setClearQueueMsg(null), 3000);
  };

  useEffect(() => {
    if (isOpen && !isSubStore && patron?.id) {
      const activeBtqId = getActiveBoutiqueId(patron) || patron.id;
      setCurrentDeviceId(getDeviceId());
      setIsLoadingDevices(true);
      getBoutiqueDevices(patron.id)
        .then((devs) => setDevicesList(devs))
        .catch(console.error)
        .finally(() => setIsLoadingDevices(false));

      // Recharger depuis Supabase à chaque ouverture (pas de cache local obsolète)
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        (async () => {
          try {
            const [{ data: remotePat }, { data: remoteBtq }] = await Promise.all([
              supabase.from('patrons').select('*').eq('id', patron.id).maybeSingle(),
              supabase.from('boutiques').select('*').eq('id', activeBtqId).maybeSingle(),
            ]);

            if (remotePat) {
              setPatronNom(remotePat.nom || remoteBtq?.proprietaire || patron.nom || '');
              setPatronPhotoUrl(remotePat.photo_url || remotePat.photo_profil || '');
            } else {
              setPatronNom(remoteBtq?.proprietaire || patron.nom || '');
              setPatronPhotoUrl('');
            }

            if (remoteBtq) {
              setBoutiqueNom(remoteBtq.nom_boutique || remotePat?.nom_boutique || patron.nom_boutique || remoteBtq.nom || '');
            } else if (remotePat) {
              setBoutiqueNom(remotePat.nom_boutique || patron.nom_boutique || '');
            }
          } catch (loadErr) {
            console.warn('[Settings] Note rechargement profil Supabase:', loadErr);
          }
        })();
      } else {
        setPatronNom(patron.nom || '');
        setPatronPhotoUrl(patron.photo_url || patron.photo_profil || '');
        setBoutiqueNom(patron.nom_boutique || '');
      }
    }
  }, [isOpen, isSubStore, patron?.id]);

  const handleDisconnectDevice = async (deviceIdToDisconnect: string) => {
    if (!confirm('Voulez-vous vraiment déconnecter cette session ?')) return;
    try {
      try {
        await supabase
          .from('efa_devices')
          .update({ is_active: false })
          .eq('boutique_id', patron.id)
          .eq('device_id', deviceIdToDisconnect);
      } catch (e) {
        console.warn('Erreur déconnexion appareil supabase:', e);
      }

      try {
        await db.appareils
          .where('patron_id')
          .equals(patron.id)
          .filter((d) => d.device_id === deviceIdToDisconnect)
          .modify({ is_active: false });
      } catch (e) {}

      speakFrench('Déconnecté avec succès');
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch (e) {}
      onClose();
      onLogout();
      if (typeof window !== 'undefined') {
        window.location.href = '/login';
      }
    } catch (err) {
      console.error('Erreur déconnexion session:', err);
    }
  };

  // Zone dangereuse & Suppression compte définitive
  const [isDangerZoneOpen, setIsDangerZoneOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [isDeleteCheckboxChecked, setIsDeleteCheckboxChecked] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  // ÉTATS ET LOGIQUE SYNC CLOUD DIRECT (SANS DEMANDER DE PIN)
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [syncProgress, setSyncProgress] = useState(0);
  const [syncStatusMsg, setSyncStatusMsg] = useState<string | null>(null);
  const [syncToast, setSyncToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // Authentification transparente avec PIN en mémoire / storage
  // Authentification transparente (Zéro Email - accès base direct)
  const handleAuthenticateWithPin = async (_pinValue?: string): Promise<any> => {
    return null;
  };

  // 1. SYNC CLOUD : Patron clique = sync direct, PAS besoin de taper code pin avant
  const handleSyncCloud = async () => {
    if (isSyncingCloud) return;
    setIsSyncingCloud(true);
    setSyncToast(null);
    setSyncStatusMsg("Sauvegarde en cours...");
    setSyncProgress(10);

    try {
      // 1. Lire tout IndexedDB (toutes les tables)
      const [allPatrons, allProduits, allVentes, allDepenses, allCredits, allEmployes, allParrainage, allHistorique] =
        await Promise.all([
          db.patrons.toArray(),
          db.produits.toArray(),
          db.ventes.toArray(),
          db.depenses.toArray(),
          db.credits.toArray(),
          db.employes.toArray(),
          db.parrainage.toArray(),
          db.historiqueActions.toArray(),
        ]);

      const totalItems =
        allPatrons.length +
        allProduits.length +
        allVentes.length +
        allDepenses.length +
        allCredits.length +
        allEmployes.length +
        allParrainage.length +
        allHistorique.length;

      // 2. Vérifier si une session Supabase active existe, sinon tenter de s'authentifier automatiquement
      let currentAuthUser: any = null;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        currentAuthUser = sessionData?.session?.user;
      } catch (e) {
        // ignore
      }

      if (!currentAuthUser) {
        currentAuthUser = await handleAuthenticateWithPin();
      }

      let processed = 0;
      const updateBar = () => {
        processed++;
        const pct = Math.min(95, Math.round((processed / Math.max(1, totalItems)) * 80) + 10);
        setSyncProgress(pct);
      };

      let hadFatalError = false;

      // Helper upsert sécurisé avec gestion gracieuse
      const pushRows = async (table: string, items: any[]): Promise<boolean> => {
        if (!items || items.length === 0) return true;
        for (const item of items) {
          const rowData = { ...item };
          if (table === 'patrons' && currentAuthUser) {
            rowData.auth_id = currentAuthUser.id;
          }
          delete rowData.is_exemple;

          const { error } = await supabase.from(table).upsert(rowData, { onConflict: 'id' });
          if (error) {
            console.warn(`[SYNC CLOUD] Note upsert ${table} id=${item.id}:`, error.message);
            if (table === 'patrons' || table === 'produits') {
              hadFatalError = true;
            }
          }
          updateBar();
        }
        return true;
      };

      await pushRows('patrons', allPatrons);
      await pushRows('employes', allEmployes);
      await pushRows('produits', allProduits);
      await pushRows('ventes', allVentes);
      await pushRows('depenses', allDepenses);
      await pushRows('credits', allCredits);
      await pushRows('parrainage', allParrainage);
      await pushRows('historique_actions', allHistorique);

      // Vérification des compteurs Cloud
      try {
        const { count: patronsCount } = await supabase
          .from('patrons')
          .select('*', { count: 'exact', head: true });
        const { count: produitsCount } = await supabase
          .from('produits')
          .select('*', { count: 'exact', head: true });
        console.log('[SYNC CLOUD] 📊 Compteurs Cloud :', {
          patronsInCloud: patronsCount,
          produitsInCloud: produitsCount,
        });
      } catch (e) {
        // ignore
      }

      if (hadFatalError) {
        setSyncToast({ message: 'Sync échoué', type: 'error' });
        setTimeout(() => setSyncToast(null), 3000);
      } else {
        setSyncProgress(100);
        setSyncToast({ message: 'Sync ok', type: 'success' });
        setTimeout(() => setSyncToast(null), 3000);
        speakFrench('Synchronisation terminée avec succès');
        onDataRefresh?.();
      }
    } catch (err: any) {
      console.warn('[SYNC CLOUD] Note synchronisation :', err?.message || err);
      setSyncToast({ message: 'Sync échoué', type: 'error' });
      setTimeout(() => setSyncToast(null), 3000);
    } finally {
      setIsSyncingCloud(false);
      setSyncStatusMsg(null);
    }
  };

  if (!isOpen || isSubStore) return null;

  // BLOC 1 : Sauvegarde simultanée Photo de profil patron + Nom patron (upload bucket efa-photos + patrons.photo_profil)
  const handleSaveProfilPatron = async () => {
    if (!patronNom.trim() || saveProfilLockRef.current || isSavingProfilPatron) return;
    saveProfilLockRef.current = true;
    setIsSavingProfilPatron(true);
    setProfilPatronFeedback(null);
    const newNom = patronNom.trim();
    const oldNom = patron.nom;

    try {
      let finalPhotoUrl = patronPhotoUrl.trim();
      if (finalPhotoUrl && (finalPhotoUrl.startsWith('data:') || finalPhotoUrl.startsWith('blob:'))) {
        finalPhotoUrl = await uploadProfilePhoto(finalPhotoUrl, patron.id, 'patron');
        setPatronPhotoUrl(finalPhotoUrl);
      }

      const photoVal = finalPhotoUrl || null;
      let savedNom = newNom;
      let savedPhoto: string | undefined = finalPhotoUrl || undefined;

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        await ensurePatronExistsInSupabase(patron.id, patron);
        const { error: patErr } = await safeSupabaseWrite(
          'patrons',
          'update',
          {
            nom: newNom,
            photo_profil: photoVal,
            photo_url: photoVal,
          },
          { column: 'id', value: patron.id }
        );
        if (patErr) {
          throw new Error(patErr.message || 'Erreur mise à jour table patrons');
        }

        await safeSupabaseWrite(
          'boutiques',
          'update',
          {
            proprietaire: newNom,
            updated_at: new Date().toISOString(),
          },
          { column: 'id', value: patron.id }
        );

        // Relecture directe depuis Supabase (méthode exacte employé : upload + UPDATE + relecture)
        try {
          const { data: freshPat } = await supabase
            .from('patrons')
            .select('*')
            .eq('id', patron.id)
            .maybeSingle();
          if (freshPat) {
            savedNom = freshPat.nom || newNom;
            const rereadPhoto = freshPat.photo_url || freshPat.photo_profil || finalPhotoUrl || undefined;
            savedPhoto = rereadPhoto;
            setPatronNom(savedNom);
            setPatronPhotoUrl(rereadPhoto || '');
          }
        } catch {}
      } else {
        await queueSyncItem('patrons', 'update', patron.id, {
          nom: newNom,
          photo_profil: photoVal,
          photo_url: photoVal,
        });
      }

      const updated: Patron = {
        ...patron,
        nom: savedNom,
        photo_url: savedPhoto,
        photo_profil: savedPhoto,
      };

      await db.patrons.update(patron.id, {
        nom: savedNom,
        photo_url: savedPhoto,
        photo_profil: savedPhoto,
      });

      logAction({
        patron_id: patron.id,
        boutique_id: patron.id,
        action_type: 'modif_stock',
        description: `Modification profil patron : nom changé de "${oldNom}" en "${savedNom}"`,
      }).catch(console.error);

      onPatronUpdated(updated);
      onDataRefresh?.();
      setProfilPatronFeedback('Profil modifié avec succès !');
      speakFrench(`Profil patron mis à jour : ${savedNom}`);
      setTimeout(() => setProfilPatronFeedback(null), 3000);
    } catch (err: any) {
      console.error('Erreur sauvegarde profil patron:', err);
      setProfilPatronFeedback(err?.message || 'Erreur lors de la modification');
    } finally {
      saveProfilLockRef.current = false;
      setIsSavingProfilPatron(false);
    }
  };

  const handleCameraPatronPhoto = async () => {
    const photo = await takePhotoFromCamera({
      formKey: 'patron_photo',
      formData: { id: patron.id, nom: patronNom },
    });
    if (photo) {
      setPatronPhotoUrl(photo);
    }
  };

  const handleGalleryPatronPhoto = async () => {
    const photo = await pickPhotoFromGallery({
      formKey: 'patron_photo',
      formData: { id: patron.id, nom: patronNom },
    });
    if (photo) {
      setPatronPhotoUrl(photo);
    }
  };

  const handleRemovePatronPhoto = () => {
    setPatronPhotoUrl('');
  };

  // BLOC 2 : Sauvegarde Nom de la boutique uniquement (UPDATE boutiques SET nom_boutique = ... WHERE id = boutique_actuelle)
  const handleSaveBoutiqueBloc = async () => {
    if (!boutiqueNom.trim() || saveBoutiqueLockRef.current || isSavingBoutiqueBloc) return;
    saveBoutiqueLockRef.current = true;
    setIsSavingBoutiqueBloc(true);
    setBoutiqueBlocFeedback(null);
    const newNom = boutiqueNom.trim();
    const oldNom = patron.nom_boutique;
    const activeBoutiqueId = getActiveBoutiqueId(patron) || patron.id;

    try {
      let savedNom = newNom;

      // Mettre à jour l'UI immédiatement en mémoire & Dexie + localStorage
      await db.patrons.update(patron.id, { nom_boutique: newNom } as any);
      if (activeBoutiqueId !== patron.id) {
        await db.patrons.update(activeBoutiqueId, { nom_boutique: newNom } as any).catch(() => {});
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('currentBoutiqueName', newNom);
        if (localStorage.getItem('deviceStoreId') === activeBoutiqueId) {
          localStorage.setItem('deviceStoreName', newNom);
        }
      }
      onPatronUpdated({ ...patron, nom_boutique: newNom });

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const { error: btqErr } = await safeSupabaseWrite(
          'boutiques',
          'update',
          {
            nom_boutique: newNom,
            updated_at: new Date().toISOString(),
          },
          { column: 'id', value: activeBoutiqueId }
        );
        if (btqErr) {
          throw new Error(btqErr.message || 'Erreur mise à jour table boutiques');
        }

        if (activeBoutiqueId === patron.id) {
          await ensurePatronExistsInSupabase(patron.id, patron);
          await safeSupabaseWrite(
            'patrons',
            'update',
            { nom_boutique: newNom },
            { column: 'id', value: activeBoutiqueId }
          ).catch(() => {});
        }

        // Relecture directe depuis Supabase
        try {
          const { data: freshBtq } = await supabase
            .from('boutiques')
            .select('nom_boutique')
            .eq('id', activeBoutiqueId)
            .maybeSingle();
          if (freshBtq?.nom_boutique) {
            savedNom = freshBtq.nom_boutique;
            setBoutiqueNom(savedNom);
          }
        } catch {}
      } else {
        await queueSyncItem('boutiques', 'update', activeBoutiqueId, {
          nom_boutique: newNom,
        });
        if (activeBoutiqueId === patron.id) {
          await queueSyncItem('patrons', 'update', activeBoutiqueId, {
            nom_boutique: newNom,
          });
        }
      }

      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('currentBoutiqueName', savedNom);
        if (localStorage.getItem('deviceStoreId') === activeBoutiqueId) {
          localStorage.setItem('deviceStoreName', savedNom);
        }
        try {
          const rawDev = localStorage.getItem('efa_device_boutique');
          if (rawDev) {
            const parsedDev = JSON.parse(rawDev);
            if (parsedDev && parsedDev.id === activeBoutiqueId) {
              parsedDev.nom_boutique = savedNom;
              parsedDev.nom_affichage = savedNom;
              localStorage.setItem('efa_device_boutique', JSON.stringify(parsedDev));
            }
          }
        } catch {}
      }

      const updated: Patron = {
        ...patron,
        nom_boutique: savedNom,
      };

      await db.patrons.update(patron.id, {
        nom_boutique: savedNom,
      } as any);

      logAction({
        patron_id: patron.id,
        boutique_id: activeBoutiqueId,
        action_type: 'modif_stock',
        description: `Modification boutique : nom changé de "${oldNom}" en "${savedNom}"`,
      }).catch(console.error);

      onPatronUpdated(updated);
      onDataRefresh?.();
      setBoutiqueBlocFeedback('Nom de la boutique modifié !');
      speakFrench(`Boutique mise à jour : ${savedNom}`);
      setTimeout(() => setBoutiqueBlocFeedback(null), 3000);
    } catch (err: any) {
      console.error('Erreur sauvegarde boutique:', err);
      setBoutiqueBlocFeedback(err?.message || 'Erreur lors de la modification');
    } finally {
      saveBoutiqueLockRef.current = false;
      setIsSavingBoutiqueBloc(false);
    }
  };

  const handleSaveEditEmpNom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmp || !editEmpNom.trim() || saveEditEmpLockRef.current || isSavingEditEmp) return;
    saveEditEmpLockRef.current = true;
    setIsSavingEditEmp(true);
    const newNom = editEmpNom.trim();
    const oldNom = editingEmp.nom;
    try {
      await db.employes.update(editingEmp.id, { nom: newNom });
      await queueSyncItem('employes', 'update', editingEmp.id, { nom: newNom, boutique_id: patron.id });
      try {
        await supabase.from('employes').update({
          nom: newNom,
          boutique_id: patron.id,
          updated_at: new Date().toISOString(),
        }).eq('id', editingEmp.id);
      } catch {}
      logAction({
        patron_id: patron.id,
        boutique_id: patron.id,
        action_type: 'modif_stock',
        description: `Modification employé : "${oldNom}" renommé en "${newNom}"`,
      }).catch(console.error);
      speakFrench(`Employé renommé : ${newNom}`);
      setEditingEmp(null);
      setEditEmpNom('');
      onDataRefresh?.();
    } catch (err) {
      console.error(err);
    } finally {
      saveEditEmpLockRef.current = false;
      setIsSavingEditEmp(false);
    }
  };

  const handleDeleteEmp = async (emp: Employe) => {
    if (!confirm(`Supprimer définitivement l'employé ${emp.nom} ?`)) return;
    try {
      try {
        await supabase.from('employes').delete().eq('id', emp.id);
      } catch {}
      await db.employes.delete(emp.id);
      await queueSyncItem('employes', 'delete', emp.id, { status: 'deleted' });
      logAction({
        patron_id: patron.id,
        boutique_id: patron.id,
        action_type: 'suppression',
        description: `Suppression employé ${emp.nom} depuis Paramètres`,
      }).catch(console.error);
      speakFrench(`Employé ${emp.nom} supprimé`);
      onDataRefresh?.();
    } catch (err) {
      console.error(err);
    }
  };

  const handlePermanentDeleteAccount = async () => {
    if (deleteConfirmationText !== 'SUPPRIMER' || !isDeleteCheckboxChecked) return;
    setIsDeletingAccount(true);
    try {
      try {
        await supabase.from('patrons').delete().eq('id', patron.id);
        await supabase.from('employes').delete().eq('patron_id', patron.id);
      } catch (e) {
        console.warn('Supabase cascade delete:', e);
      }
      await Promise.all([
        db.patrons.clear(),
        db.employes.clear(),
        db.produits.clear(),
        db.ventes.clear(),
        db.depenses.clear(),
        db.credits.clear(),
        db.parrainage.clear(),
        db.logsSuppression.clear(),
        db.syncQueue.clear(),
        db.historiqueActions.clear(),
      ]);
      localStorage.clear();
      alert('Compte supprimé');
      window.location.href = '/';
    } catch (err) {
      console.error('Erreur suppression compte:', err);
      setIsDeletingAccount(false);
    }
  };

  const handleToggleAutoLogout = async () => {
    const nextVal = !autoLogout;
    setAutoLogout(nextVal);
    const updated = { ...patron, auto_logout_after_action: nextVal };
    await db.patrons.update(patron.id, { auto_logout_after_action: nextVal });
    await queueSyncItem('patrons', 'update', patron.id, updated);
    onPatronUpdated(updated);
  };

  const handleToggleNotif = () => {
    const nextVal = !notifEnabled;
    setNotifEnabled(nextVal);
    localStorage.setItem(NOTIF_ENABLED_KEY, nextVal ? 'true' : 'false');
    window.dispatchEvent(new Event(NOTIF_SETTINGS_EVENT));
    if (nextVal && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  };

  const handleChangeNotifHour = (hour: string) => {
    setNotifHour(hour);
    localStorage.setItem(NOTIF_HOUR_KEY, hour);
    window.dispatchEvent(new Event(NOTIF_SETTINGS_EVENT));
  };

  const handleTestNotification = async () => {
    setIsTestingNotif(true);
    setTestNotifFeedback(null);
    try {
      if ('Notification' in window && Notification.permission === 'default') {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          setTestNotifFeedback('Permission refusée par le navigateur (un toast in-app sera affiché)');
        }
      }
      await showNotif();
      setTestNotifFeedback('✅ Notification envoyée avec succès !');
      setTimeout(() => setTestNotifFeedback(null), 4000);
    } catch (e: any) {
      setTestNotifFeedback('Erreur lors du test : ' + (e.message || 'échec'));
    } finally {
      setIsTestingNotif(false);
    }
  };

  // Soumission changement de PIN normal
  const handleChangePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savePinLockRef.current || isSavingPin) return;
    setPinFeedback(null);

    if (newPin.length !== 4 || confirmPin.length !== 4) {
      setPinFeedback('Le code PIN doit comporter 4 chiffres.');
      return;
    }

    if (newPin !== confirmPin) {
      setPinFeedback('Les deux nouveaux codes PIN ne correspondent pas.');
      return;
    }

    savePinLockRef.current = true;
    setIsSavingPin(true);
    try {
      // Récupérer le pin_hash de l'utilisateur actif
      let currentHash = patron.pin_hash;
      if (currentUser.role === 'vendeuse') {
        const emp = await db.employes.get(currentUser.id);
        if (emp) currentHash = emp.pin_hash;
      }

      const isValidOld = await verifyPin(oldPin, currentHash);
      if (!isValidOld) {
        setPinFeedback("L'ancien code PIN est incorrect !");
        speakFrench('Ancien code PIN incorrect');
        return;
      }

      const hashed = await hashPin(newPin);

      if (currentUser.role === 'patron') {
        const updated = { ...patron, pin_hash: hashed, pin_code: newPin, code_pin: newPin };
        await db.patrons.update(patron.id, { pin_hash: hashed, pin_code: newPin, code_pin: newPin });
        localStorage.setItem('efa_patron_pin', newPin);
        sessionStorage.setItem('efa_patron_pin', newPin);
        try {
          await supabase.from('patrons').update({ pin_hash: hashed, pin_code: newPin, code_pin: newPin }).eq('id', patron.id);
        } catch {}
        await queueSyncItem('patrons', 'update', patron.id, updated);
        onPatronUpdated(updated);
      } else {
        await db.employes.update(currentUser.id, { pin_hash: hashed, pin_code: newPin, code_pin: newPin });
        try {
          await supabase.from('employes').update({ pin_hash: hashed, pin_code: newPin, code_pin: newPin }).eq('id', currentUser.id);
        } catch {}
        await queueSyncItem('employes', 'update', currentUser.id, { pin_hash: hashed, pin_code: newPin, code_pin: newPin });
      }

      setIsPinSuccess(true);
      setPinFeedback('Code PIN modifié avec succès !');
      speakFrench('Ton nouveau code PIN est enregistré avec succès.');

      setTimeout(() => {
        setIsChangingPin(false);
        setIsPinSuccess(false);
        setOldPin('');
        setNewPin('');
        setConfirmPin('');
      }, 1500);
    } finally {
      savePinLockRef.current = false;
      setIsSavingPin(false);
    }
  };

  // Envoi OTP simulé sur WhatsApp
  const handleSendOtp = () => {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    setGeneratedOtp(code);
    setIsOtpResetMode(true);
    setOtpFeedback(`Code OTP envoyé sur WhatsApp au ${patron.telephone} : ${code}`);
    speakFrench(`Un code secret a été envoyé sur ton WhatsApp.`);
  };

  const handleValidateOtpReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveOtpResetLockRef.current || isSavingOtpReset) return;
    if (enteredOtp !== generatedOtp) {
      setOtpFeedback('Code OTP incorrect, vérifie tes messages WhatsApp.');
      return;
    }

    if (otpResetNewPin.length !== 4) {
      setOtpFeedback('Le nouveau PIN doit comporter 4 chiffres.');
      return;
    }

    saveOtpResetLockRef.current = true;
    setIsSavingOtpReset(true);
    try {
      const hashed = await hashPin(otpResetNewPin);
      if (currentUser.role === 'patron') {
        const updated = { ...patron, pin_hash: hashed, pin_code: otpResetNewPin, code_pin: otpResetNewPin };
        await db.patrons.update(patron.id, { pin_hash: hashed, pin_code: otpResetNewPin, code_pin: otpResetNewPin });
        localStorage.setItem('efa_patron_pin', otpResetNewPin);
        sessionStorage.setItem('efa_patron_pin', otpResetNewPin);
        try {
          await supabase.from('patrons').update({ pin_hash: hashed, pin_code: otpResetNewPin, code_pin: otpResetNewPin }).eq('id', patron.id);
        } catch {}
        await queueSyncItem('patrons', 'update', patron.id, updated);
        onPatronUpdated(updated);
      } else {
        await db.employes.update(currentUser.id, { pin_hash: hashed, pin_code: otpResetNewPin, code_pin: otpResetNewPin });
        try {
          await supabase.from('employes').update({ pin_hash: hashed, pin_code: otpResetNewPin, code_pin: otpResetNewPin }).eq('id', currentUser.id);
        } catch {}
        await queueSyncItem('employes', 'update', currentUser.id, { pin_hash: hashed, pin_code: otpResetNewPin, code_pin: otpResetNewPin });
      }

      speakFrench('Code PIN réinitialisé avec succès !');
      setOtpFeedback('Succès ! PIN réinitialisé.');

      setTimeout(() => {
        setIsOtpResetMode(false);
        setGeneratedOtp(null);
        setEnteredOtp('');
        setOtpResetNewPin('');
      }, 1500);
    } finally {
      saveOtpResetLockRef.current = false;
      setIsSavingOtpReset(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in select-none">
      {/* CORRECTION 3: Bouton Retour tactile mobile responsive */}
      <BoutonRetour onBack={onClose} />
      <div className="w-full max-w-lg bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border-4 border-gray-200 max-h-[90vh] overflow-y-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-gray-100">
          <div className="flex items-center gap-2">
            <div className="w-10 h-10 rounded-2xl bg-purple-100 text-[#6C5CE7] flex items-center justify-center font-black">
              ⚙️
            </div>
            <div>
              <h3 className="text-xl font-black text-gray-900">
                PARAMÈTRES & SÉCURITÉ
              </h3>
              <p className="text-xs font-bold text-gray-500">
                Profil : {currentUser.nom} ({currentUser.role})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* BOUTON MON ABONNEMENT DANS PARAMÈTRES (Réservé au patron) */}
        {patron && currentUser.role === 'patron' && onOpenMonAbonnementModal && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenMonAbonnementModal();
            }}
            className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 hover:from-amber-500 hover:to-amber-700 text-slate-950 font-black text-sm flex items-center justify-between shadow-md border-2 border-amber-600 transition active:scale-98 cursor-pointer touch-manipulation group"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-slate-950 text-amber-300 flex items-center justify-center shadow-xs">
                <Crown className="w-5 h-5 fill-amber-400 group-hover:scale-110 transition-transform" />
              </div>
              <div className="text-left">
                <div className="leading-tight font-black text-sm text-slate-950">
                  Mon Forfait & Abonnement
                </div>
                <div className="text-[11px] text-slate-900 font-bold">
                  Consulter les jours restants et renouveler
                </div>
              </div>
            </div>
            <div className="px-2.5 py-1 rounded-xl bg-slate-950 text-amber-300 text-xs font-black">
              Voir
            </div>
          </button>
        )}

        {/* Toast discret après synchronisation (check vert 'Sync ok' / croix rouge 'Sync échoué') */}
        {syncToast && (
          <div
            className={`fixed top-4 left-1/2 -translate-x-1/2 z-[100000] px-4 py-2 rounded-full shadow-lg flex items-center gap-2 text-xs font-black transition-all animate-in fade-in slide-in-from-top-2 pointer-events-none ${
              syncToast.type === 'success'
                ? 'bg-emerald-600 text-white shadow-emerald-600/30'
                : 'bg-red-600 text-white shadow-red-600/30'
            }`}
          >
            {syncToast.type === 'success' ? (
              <Check className="w-4 h-4 text-white stroke-[3]" />
            ) : (
              <X className="w-4 h-4 text-white stroke-[3]" />
            )}
            <span>{syncToast.message}</span>
          </div>
        )}


        {/* CORRECTION 8 : TOGGLE AUTO-DÉCONNEXION APRÈS ACTION - COMPACT & LÉGER */}
        <div className="p-3 sm:p-3.5 rounded-xl bg-gray-50/90 border border-gray-200 flex items-center justify-between gap-3">
          <div className="flex-1 min-w-0 pr-2">
            <h4 className="font-extrabold text-xs sm:text-sm text-gray-900 leading-snug">
              Déconnexion auto après chaque vente
            </h4>
            <p className="text-[11px] font-medium text-gray-500 mt-0.5 leading-tight">
              Verrouille automatiquement après chaque vente pour protéger la caisse.
            </p>
          </div>
          <button
            type="button"
            onClick={handleToggleAutoLogout}
            className="focus:outline-none transition transform active:scale-90 shrink-0 cursor-pointer"
            aria-label="Toggle déconnexion auto"
          >
            {autoLogout ? (
              <ToggleRight className="w-8 h-8 text-[#00B894]" />
            ) : (
              <ToggleLeft className="w-8 h-8 text-gray-400" />
            )}
          </button>
        </div>

        {/* SECTION 🔔 RAPPEL QUOTIDIEN (9H MATIN HEURE LOMÉ / UTC) */}
        <div className="p-3 sm:p-3.5 rounded-xl bg-amber-50/80 border border-amber-200/90 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <Bell className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h4 className="font-extrabold text-xs sm:text-sm text-gray-900 leading-snug">
                  🔔 Rappel Quotidien
                </h4>
                <p className="text-[11px] font-medium text-gray-600 mt-0.5 leading-tight">
                  Notification chaque matin pour ouvrir ta caisse et faire le point.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleNotif}
              className="focus:outline-none transition transform active:scale-90 shrink-0 cursor-pointer"
              aria-label="Toggle rappel quotidien"
            >
              {notifEnabled ? (
                <ToggleRight className="w-8 h-8 text-[#00B894]" />
              ) : (
                <ToggleLeft className="w-8 h-8 text-gray-400" />
              )}
            </button>
          </div>

          {notifEnabled && (
            <div className="pt-2 border-t border-amber-200/60 space-y-2.5 animate-in fade-in duration-150">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-gray-700">
                  Heure du rappel :
                </label>
                <select
                  value={notifHour}
                  onChange={(e) => handleChangeNotifHour(e.target.value)}
                  className="bg-white border border-amber-300 rounded-xl px-2.5 py-1.5 text-xs font-black text-gray-800 focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer shadow-xs"
                >
                  <option value="8">8h du matin</option>
                  <option value="9">9h du matin (par défaut)</option>
                  <option value="10">10h du matin</option>
                </select>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  onClick={handleTestNotification}
                  disabled={isTestingNotif}
                  className="w-full py-2.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-98 text-white font-black text-xs flex items-center justify-center gap-2 shadow-xs transition cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>{isTestingNotif ? 'Envoi en cours...' : 'Tester notification maintenant'}</span>
                </button>
              </div>

              {testNotifFeedback && (
                <p className="text-[11px] font-bold text-center text-amber-900 bg-amber-100/90 p-2 rounded-xl border border-amber-300">
                  {testNotifFeedback}
                </p>
              )}
            </div>
          )}
        </div>

        {/* FILE DE SYNCHRONISATION ANTI-BLOCAGE */}
        <div className="p-3 sm:p-3.5 rounded-xl bg-gray-50/90 border border-gray-200 flex items-center justify-between gap-3">
          <div className="flex-1 min-w-0 pr-2">
            <h4 className="font-extrabold text-xs sm:text-sm text-gray-900 leading-snug">
              Synchronisation des données
            </h4>
            <p className="text-[11px] font-medium text-gray-500 mt-0.5 leading-tight">
              {clearQueueMsg || "En cas de conflit ou lenteur réseau, réinitialise la file locale."}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClearQueue}
            className="px-3 py-1.5 rounded-xl bg-gray-200 hover:bg-gray-300 text-gray-800 text-xs font-black transition active:scale-95 cursor-pointer shrink-0"
          >
            Vider la file
          </button>
        </div>

        {/* BLOC 1: PROFIL PATRON (Photo profil + Nom patron -> 1 seul bouton Modifier au bas du bloc) */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-blue-50/60 border border-blue-200 space-y-3">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-blue-600" />
            <h4 className="font-black text-xs sm:text-sm text-gray-900">Mon profil (Patron)</h4>
          </div>

          {/* Photo profil patron avec boutons Caméra / Galerie */}
          <div className="flex items-center gap-3 py-1">
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-blue-100 flex items-center justify-center overflow-hidden border-2 border-blue-300 shrink-0">
              {patronPhotoUrl ? (
                <img src={patronPhotoUrl} alt="Aperçu" className="w-full h-full object-cover" />
              ) : (
                <span className="text-2xl">{patron.genre === 'homme' ? '👨' : '👩'}</span>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <span className="block text-[11px] font-bold text-gray-600 mb-1">
                Photo de profil :
              </span>
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={handleCameraPatronPhoto}
                  className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 active:scale-95 text-xs font-black text-white cursor-pointer flex items-center gap-1.5 shadow-xs transition touch-manipulation border border-teal-500/20"
                >
                  <Camera className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Caméra</span>
                </button>
                <button
                  type="button"
                  onClick={handleGalleryPatronPhoto}
                  className="px-3 py-1.5 rounded-xl bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-95 text-xs font-black text-white cursor-pointer flex items-center gap-1.5 shadow-xs transition touch-manipulation border border-indigo-500/20"
                >
                  <ImageIcon className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Galerie</span>
                </button>
                {patronPhotoUrl && (
                  <button
                    type="button"
                    onClick={handleRemovePatronPhoto}
                    className="px-2 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 text-xs font-bold transition active:scale-95 cursor-pointer border border-red-200"
                  >
                    Retirer
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-gray-600">Nom du patron :</label>
            <input
              type="text"
              required
              value={patronNom}
              onChange={(e) => setPatronNom(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-gray-300 font-bold text-xs sm:text-sm bg-white text-gray-900 focus:outline-none focus:border-blue-600 shadow-xs"
            />
          </div>

          {/* 1 SEUL BOUTON MODIFIER EN BAS DU BLOC 1 */}
          <div className="pt-1 space-y-1.5">
            <button
              type="button"
              onClick={handleSaveProfilPatron}
              disabled={isSavingProfilPatron}
              className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-98 text-white font-black text-xs sm:text-sm shadow-xs transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSavingProfilPatron ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4 stroke-[2.5]" />
              )}
              <span>{isSavingProfilPatron ? 'Modification en cours...' : 'Modifier'}</span>
            </button>
            {profilPatronFeedback && (
              <p className="text-xs font-bold text-emerald-600 flex items-center justify-center gap-1">
                <Check className="w-3.5 h-3.5 stroke-[3]" />
                <span>{profilPatronFeedback}</span>
              </p>
            )}
          </div>
        </div>

        {/* BLOC 2: MA BOUTIQUE (Nom de la boutique + bouton Modifier à côté, sans photo) */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-indigo-50/60 border border-indigo-200 space-y-2.5">
          <div className="flex items-center gap-2">
            <Store className="w-4 h-4 text-indigo-600" />
            <h4 className="font-black text-xs sm:text-sm text-gray-900">Ma boutique</h4>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-gray-600">Nom de la boutique :</label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                required
                value={boutiqueNom}
                onChange={(e) => setBoutiqueNom(e.target.value)}
                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-gray-300 font-bold text-xs sm:text-sm bg-white text-gray-900 focus:outline-none focus:border-indigo-600 shadow-xs"
              />
              <button
                type="button"
                onClick={handleSaveBoutiqueBloc}
                disabled={isSavingBoutiqueBloc}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-black text-xs sm:text-sm shadow-xs transition cursor-pointer flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSavingBoutiqueBloc ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4 stroke-[2.5]" />
                )}
                <span>{isSavingBoutiqueBloc ? '...' : 'Modifier'}</span>
              </button>
            </div>
            {boutiqueBlocFeedback && (
              <p className="text-xs font-bold text-emerald-600 flex items-center gap-1 pt-0.5">
                <Check className="w-3.5 h-3.5 stroke-[3]" />
                <span>{boutiqueBlocFeedback}</span>
              </p>
            )}
          </div>
        </div>

        {/* MODIF 6: SECTION EMPLOYÉS */}
        {employes && employes.length > 0 && (
          <div className="p-4 rounded-2xl bg-purple-50/60 border border-purple-200 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-purple-600" />
                <h4 className="font-black text-sm text-gray-900">Employés ({employes.length})</h4>
              </div>
              <span className="text-[11px] font-bold text-purple-700">Gérer mes employés</span>
            </div>
            <div className="space-y-2">
              {employes.map((emp) => (
                <div
                  key={emp.id}
                  className="p-2.5 rounded-xl bg-white border border-gray-200 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-full bg-purple-100 text-purple-700 flex items-center justify-center font-black text-xs flex-shrink-0">
                      {emp.nom.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-black text-gray-900 truncate">{emp.nom}</p>
                      <p className="text-[10px] font-bold text-gray-400">{emp.phone_full || emp.telephone}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingEmp(emp);
                        setEditEmpNom(emp.nom);
                      }}
                      className="p-2 rounded-lg text-blue-600 hover:text-blue-800 hover:bg-blue-50 transition cursor-pointer"
                      title="Modifier le nom de l'employé"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteEmp(emp)}
                      className="p-2 rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 transition cursor-pointer"
                      title="Supprimer l'employé"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* CORRECTION 9 : CHANGER CODE PIN */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-base font-black text-gray-900 flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-amber-500" />
              <span>Sécurité du Code PIN (4 chiffres)</span>
            </h4>
          </div>

          {!isChangingPin && !isOtpResetMode && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setIsChangingPin(true)}
                className="p-3.5 rounded-2xl bg-purple-50 hover:bg-purple-100 text-[#6C5CE7] font-black text-sm border-2 border-purple-200 flex items-center justify-center gap-2 transition"
              >
                <KeyRound className="w-4 h-4" />
                <span>CHANGER MON CODE PIN</span>
              </button>

              <button
                type="button"
                onClick={handleSendOtp}
                className="p-3.5 rounded-2xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-black text-sm border-2 border-emerald-200 flex items-center justify-center gap-2 transition"
              >
                <MessageSquare className="w-4 h-4 text-emerald-600" />
                <span>PIN OUBLIÉ ? (WHATSAPP OTP)</span>
              </button>
            </div>
          )}

          {/* Formulaire normal de modification de PIN */}
          {isChangingPin && (
            <form onSubmit={handleChangePinSubmit} className="p-4 rounded-2xl bg-purple-50/70 border-2 border-[#6C5CE7] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-black text-purple-900">
                  Modifier ton code PIN :
                </span>
                <button
                  type="button"
                  onClick={() => setIsChangingPin(false)}
                  className="text-xs font-bold text-gray-500 underline"
                >
                  Annuler
                </button>
              </div>

              {pinFeedback && (
                <div
                  className={`p-2.5 rounded-xl text-xs font-bold text-center ${
                    isPinSuccess ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                  }`}
                >
                  {pinFeedback}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Ancien code PIN actuel :
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  placeholder="••••"
                  value={oldPin}
                  onChange={(e) => setOldPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  className="w-full text-center text-xl font-black p-2.5 rounded-xl border border-gray-300 bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    Nouveau PIN (4 ch.) :
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    placeholder="••••"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    className="w-full text-center text-xl font-black p-2.5 rounded-xl border border-gray-300 bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    Confirmer :
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    placeholder="••••"
                    value={confirmPin}
                    onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    className="w-full text-center text-xl font-black p-2.5 rounded-xl border border-gray-300 bg-white"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isSavingPin}
                className="w-full py-3 rounded-xl bg-[#6C5CE7] text-white font-black text-sm flex items-center justify-center gap-2 shadow cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSavingPin ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4 stroke-[3]" />
                )}
                <span>{isSavingPin ? 'Enregistrement...' : 'ENREGISTRER LE NOUVEAU PIN'}</span>
              </button>
            </form>
          )}

          {/* Formulaire Réinitialisation via WhatsApp OTP */}
          {isOtpResetMode && (
            <form onSubmit={handleValidateOtpReset} className="p-4 rounded-2xl bg-emerald-50 border-2 border-emerald-400 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-black text-emerald-950 flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-emerald-600" />
                  Réinitialisation WhatsApp OTP :
                </span>
                <button
                  type="button"
                  onClick={() => setIsOtpResetMode(false)}
                  className="text-xs font-bold text-gray-500 underline"
                >
                  Annuler
                </button>
              </div>

              {otpFeedback && (
                <div className="p-2.5 rounded-xl bg-white border border-emerald-300 text-xs font-black text-emerald-900 text-center">
                  {otpFeedback}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-emerald-900 mb-1">
                  Code OTP reçu (6 chiffres) :
                </label>
                <input
                  type="text"
                  maxLength={6}
                  required
                  placeholder="Code à 6 chiffres"
                  value={enteredOtp}
                  onChange={(e) => setEnteredOtp(e.target.value)}
                  className="w-full text-center text-2xl font-black p-2.5 rounded-xl border border-emerald-300 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-emerald-900 mb-1">
                  Nouveau code PIN à 4 chiffres :
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  placeholder="••••"
                  value={otpResetNewPin}
                  onChange={(e) => setOtpResetNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  className="w-full text-center text-xl font-black p-2.5 rounded-xl border border-emerald-300 bg-white"
                />
              </div>

              <button
                type="submit"
                disabled={isSavingOtpReset}
                className="w-full py-3 rounded-xl bg-emerald-600 text-white font-black text-sm flex items-center justify-center gap-2 shadow cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSavingOtpReset ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4 stroke-[3]" />
                )}
                <span>{isSavingOtpReset ? 'Enregistrement...' : 'RÉINITIALISER MON PIN'}</span>
              </button>
            </form>
          )}
        </div>

        {/* SECTION MES APPAREILS CONNECTÉS / SESSIONS */}
        <div className="p-4 sm:p-5 rounded-3xl bg-white border-2 border-gray-200 shadow-xs space-y-3.5">
          <div className="flex items-center justify-between pb-2 border-b border-gray-100">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center font-black">
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm sm:text-base font-black text-gray-900">
                  Mes appareils & sessions connectées
                </h4>
                <p className="text-[11px] text-gray-500 font-semibold">
                  Accès actifs sur smartphones, tablettes ou ordinateurs
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                setIsLoadingDevices(true);
                const devs = await getBoutiqueDevices(patron.id);
                setDevicesList(devs);
                setIsLoadingDevices(false);
              }}
              className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingDevices ? 'animate-spin' : ''}`} />
              <span>Actualiser</span>
            </button>
          </div>

          {isLoadingDevices ? (
            <p className="text-xs text-gray-400 font-semibold py-2">Chargement des sessions...</p>
          ) : devicesList.length === 0 ? (
            <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 text-xs text-gray-500 text-center font-bold">
              1 appareil connecté (cet appareil actuel)
            </div>
          ) : (
            <div className="space-y-2">
              {devicesList.map((dev) => {
                const isCurrent = dev.device_id === currentDeviceId;
                return (
                  <div
                    key={dev.id || dev.device_id}
                    className="p-3 rounded-xl border border-gray-200 bg-gray-50 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-white border border-gray-200 flex items-center justify-center text-gray-700 shrink-0">
                        {dev.device_name.includes('PC') || dev.device_name.includes('Mac') ? (
                          <Laptop className="w-4 h-4" />
                        ) : (
                          <Smartphone className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-gray-900 truncate">{dev.device_name}</span>
                          {isCurrent && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">
                              Cet appareil
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-gray-400 font-semibold block truncate">
                          Dernière activité : {new Date(dev.last_seen).toLocaleString('fr-FR')}
                        </span>
                      </div>
                    </div>

                    {/* BOUTON ROUGE DECONNEXION DE CETTE SESSION */}
                    <button
                      type="button"
                      onClick={() => handleDisconnectDevice(dev.device_id)}
                      className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black text-xs transition cursor-pointer flex items-center gap-1.5 shadow-xs shrink-0"
                      title="Déconnecter cette session"
                    >
                      <LogOut className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>Déconnecter</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Informations légales (Conditions & Confidentialité) */}
        <div className="rounded-2xl bg-gray-50/90 border border-gray-200 divide-y divide-gray-200 overflow-hidden">
          <button
            type="button"
            onClick={() => setOpenLegalModal('conditions')}
            className="w-full p-3 sm:p-3.5 flex items-center justify-between gap-3 hover:bg-gray-100/80 transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <FileText className="w-4 h-4 text-[#0984E3] shrink-0" />
              <span className="font-extrabold text-xs sm:text-sm text-gray-900">
                Conditions d&apos;utilisation
              </span>
            </div>
            <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => setOpenLegalModal('confidentialite')}
            className="w-full p-3 sm:p-3.5 flex items-center justify-between gap-3 hover:bg-gray-100/80 transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Shield className="w-4 h-4 text-[#6C5CE7] shrink-0" />
              <span className="font-extrabold text-xs sm:text-sm text-gray-900">
                Politique de confidentialité
              </span>
            </div>
            <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />
          </button>
        </div>

        {/* Forcer mise à jour du cache */}
        <div className="pt-2">
          <button
            type="button"
            onClick={async () => {
              try {
                if ('serviceWorker' in navigator) {
                  const regs = await navigator.serviceWorker.getRegistrations();
                  for (const reg of regs) await reg.unregister();
                }
                const cacheNames = await caches.keys();
                for (const name of cacheNames) await caches.delete(name);
              } catch (e) {
                console.warn(e);
              }
              window.location.reload();
            }}
            className="w-full py-3 px-4 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs flex items-center justify-center gap-2 transition"
          >
            <span>🔄 Forcer l'actualisation / Vider le cache</span>
          </button>
        </div>

        {/* BOUTON ROUGE DÉCONNEXION COMPLÈTE DE L'APPAREIL */}
        <div className="pt-4 border-t border-gray-200">
          <button
            type="button"
            onClick={async () => {
              if (window.confirm('Êtes-vous sûr de vouloir déconnecter complètement cet appareil ?')) {
                const devId = getDeviceId();
                try {
                  await supabase
                    .from('efa_devices')
                    .update({ is_active: false })
                    .eq('boutique_id', patron.id)
                    .eq('device_id', devId);
                } catch {}

                try {
                  localStorage.clear();
                  sessionStorage.clear();
                } catch (e) {
                  console.warn(e);
                }

                speakFrench('Appareil déconnecté');
                onClose();
                onLogout();
                if (typeof window !== 'undefined') {
                  window.location.href = '/login';
                }
              }
            }}
            className="w-full min-h-[58px] rounded-2xl bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black text-sm sm:text-base flex items-center justify-center gap-3 shadow-lg shadow-red-500/25 transition cursor-pointer"
          >
            <LogOut className="w-5 h-5 sm:w-6 sm:h-6 stroke-[2.5]" />
            <span>DÉCONNEXION DE L'APPAREIL</span>
          </button>
          <p className="text-[11px] text-gray-500 font-bold mt-2 text-center">
            Efface complètement les données locales de cet appareil et redemande le nom de boutique et mot de passe patron.
          </p>
        </div>

        {/* MODIF 6: ZONE DANGEREUSE CACHÉE (ACCORDION FERMÉ PAR DÉFAUT) */}
        <div className="pt-6 pb-2 text-center border-t border-gray-100">
          <button
            type="button"
            onClick={() => setIsDangerZoneOpen(!isDangerZoneOpen)}
            className="text-[11px] font-bold text-gray-400 hover:text-gray-600 inline-flex items-center gap-1 transition cursor-pointer"
          >
            <span>Zone dangereuse</span>
            {isDangerZoneOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {isDangerZoneOpen && (
            <div className="mt-3 p-4 rounded-2xl bg-red-50/70 border-2 border-red-200 space-y-3 text-left animate-in fade-in duration-150">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <p className="text-xs font-black">
                  Supprimer définitivement mon compte EFA ACONTA
                </p>
              </div>
              <p className="text-[11px] text-red-600 leading-relaxed font-semibold">
                Cette action supprimera toutes vos données (stock, ventes, employés, crédits, historique). Elle est strictement irréversible.
              </p>
              <button
                type="button"
                onClick={() => {
                  setDeleteConfirmationText('');
                  setIsDeleteCheckboxChecked(false);
                  setIsDeleteModalOpen(true);
                }}
                className="w-full py-2.5 px-4 rounded-xl border border-red-500 bg-white hover:bg-red-600 text-red-600 hover:text-white font-black text-xs transition cursor-pointer"
              >
                Supprimer mon compte
              </button>
            </div>
          )}
        </div>
      </div>

      {/* MODIF 6: MODAL ÉDITION NOM EMPLOYÉ */}
      {editingEmp && (
        <div className="fixed inset-0 z-[10000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4 animate-in fade-in zoom-in duration-150">
            <div className="flex items-center justify-between">
              <h4 className="text-lg font-black text-gray-900 flex items-center gap-2">
                <Pencil className="w-5 h-5 text-blue-600" />
                <span>Modifier le nom de l'employé</span>
              </h4>
              <button
                type="button"
                onClick={() => setEditingEmp(null)}
                className="p-2 rounded-full hover:bg-gray-100 text-gray-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditEmpNom} className="space-y-4">
              <div>
                <label className="block text-xs font-black uppercase text-gray-500 mb-1">
                  Nouveau nom de l'employé :
                </label>
                <input
                  type="text"
                  required
                  value={editEmpNom}
                  onChange={(e) => setEditEmpNom(e.target.value)}
                  className="w-full text-lg font-black p-3.5 rounded-2xl border-2 border-gray-300 focus:border-blue-600 focus:outline-none bg-gray-50 text-gray-900"
                />
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingEmp(null)}
                  className="flex-1 py-3 rounded-2xl border border-gray-300 font-bold text-gray-600 hover:bg-gray-50 transition cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSavingEditEmp}
                  className="flex-1 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-black shadow-md transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSavingEditEmp && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{isSavingEditEmp ? 'Enregistrement...' : 'Enregistrer'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODIF 6: MODAL CONFIRMATION SUPPRESSION DÉFINITIVE DU COMPTE */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-[10000] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border-2 border-red-500 space-y-4 animate-in fade-in zoom-in duration-150">
            <div className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="w-6 h-6 flex-shrink-0 stroke-[2.5]" />
              <h4 className="text-base font-black text-red-700">
                ⚠️ ATTENTION - Cette action est IRRÉVERSIBLE
              </h4>
            </div>

            <p className="text-xs text-gray-700 leading-relaxed font-bold">
              Toutes vos données (stock, ventes, employés, historique) seront supprimées définitivement. Tapez{' '}
              <span className="font-mono font-black text-red-600 bg-red-50 px-1 py-0.5 rounded border border-red-200">
                SUPPRIMER
              </span>{' '}
              pour confirmer :
            </p>

            <input
              type="text"
              placeholder="Tapez SUPPRIMER"
              value={deleteConfirmationText}
              onChange={(e) => setDeleteConfirmationText(e.target.value)}
              className="w-full text-center text-lg font-black p-3.5 rounded-2xl border-2 border-red-300 focus:border-red-600 focus:outline-none uppercase tracking-wider"
            />

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-xs text-gray-700 font-bold p-2 rounded-xl bg-gray-50 border border-gray-200">
              <input
                type="checkbox"
                checked={isDeleteCheckboxChecked}
                onChange={(e) => setIsDeleteCheckboxChecked(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
              />
              <span>Je comprends que je perds tout définitivement</span>
            </label>

            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                className="flex-1 py-3 rounded-2xl border border-gray-300 font-bold text-gray-600 hover:bg-gray-50 transition cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={deleteConfirmationText !== 'SUPPRIMER' || !isDeleteCheckboxChecked || isDeletingAccount}
                onClick={handlePermanentDeleteAccount}
                className={`flex-1 py-3 px-2 rounded-2xl font-black text-xs text-white shadow transition ${
                  deleteConfirmationText === 'SUPPRIMER' && isDeleteCheckboxChecked
                    ? 'bg-red-600 hover:bg-red-700 cursor-pointer shadow-red-500/30'
                    : 'bg-gray-300 cursor-not-allowed opacity-60'
                }`}
              >
                {isDeletingAccount ? 'Suppression...' : 'Confirmer suppression définitive'}
              </button>
            </div>
          </div>
        </div>
      )}

      <LegalModal type={openLegalModal} onClose={() => setOpenLegalModal(null)} />
    </div>
  );
};
