import React, { useState, useEffect, useCallback } from 'react';
import { Lock, Shield, User, Delete, Check, AlertCircle, ArrowRight, RefreshCw, KeyRound } from 'lucide-react';
import type { Patron, Employe, CurrentUser } from '../lib/types';
import {
  verifyUserPinForBoutique,
  checkBruteForceStatus,
  registerFailedAttempt,
  resetFailedAttempts,
  PIN_LOCKOUT_MESSAGE,
} from '../lib/security';
import { logAuditEvent, formatAuditHourLome } from '../lib/auditLogs';
import { speakFrench } from '../lib/speech';
import { getEmployeRoleLabel, normalizeEmployeRole } from '../lib/accord';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import {
  isBoutiqueBlockedRecord,
  checkBoutiqueBlockedRemote,
  BOUTIQUE_BLOCKED_MESSAGE,
} from '../lib/boutiqueBlock';

interface PinLockScreenProps {
  patron: Patron;
  employes: Employe[];
  currentUser?: CurrentUser | null;
  onUnlock: (user: CurrentUser) => void;
  onSwitchUser?: (newUser: CurrentUser) => void;
}

export const PinLockScreen: React.FC<PinLockScreenProps> = ({
  patron,
  employes,
  currentUser,
  onUnlock,
  onSwitchUser,
}) => {
  const activeBoutiqueId = patron.id;
  const mainPatronId = patron.parentId || patron.ownerId || (patron as any).patron_id || patron.id;
  const boutiqueEmployes = employes.filter((e) =>
    e.boutique_id
      ? e.boutique_id === activeBoutiqueId
      : !e.patron_id || e.patron_id === mainPatronId || e.patron_id === activeBoutiqueId
  );

  // Utilisateur actuellement sélectionné pour le déverrouillage
  const [selectedUser, setSelectedUser] = useState<{
    id: string;
    nom: string;
    role: 'patron' | 'vendeuse' | 'vendeur' | 'caissier' | 'gerant';
    genre: 'femme' | 'homme';
    photo_url?: string;
    pin_hash: string;
    pin_code?: string;
    code_pin?: string;
    autoriser_negociation?: boolean;
  }>(() => {
    if (currentUser) {
      if (currentUser.role === 'patron') {
        return {
          id: patron.id,
          nom: patron.nom,
          role: 'patron',
          genre: patron.genre || 'femme',
          photo_url: patron.photo_url || patron.photo_profil,
          pin_hash: patron.pin_hash,
          pin_code: patron.pin_code,
          code_pin: patron.code_pin || patron.pin_code,
        };
      }
      const foundEmp = boutiqueEmployes.find((e) => e.id === currentUser.id);
      const isBlocked = foundEmp?.is_blocked || foundEmp?.status === 'blocked' || (foundEmp?.status as any) === 'bloqué' || foundEmp?.is_active === false;
      const isDeleted = foundEmp?.is_deleted || foundEmp?.status === 'deleted';
      if (foundEmp && !isBlocked && !isDeleted) {
        return {
          id: foundEmp.id,
          nom: foundEmp.nom,
          role: normalizeEmployeRole(foundEmp.role),
          genre: foundEmp.genre || 'femme',
          photo_url: foundEmp.photo_url,
          pin_hash: foundEmp.pin_hash,
          pin_code: foundEmp.pin_code,
          code_pin: foundEmp.code_pin,
          autoriser_negociation: Boolean(foundEmp.autoriser_negociation),
        };
      }
    }
    // Par défaut, Patron
    return {
      id: patron.id,
      nom: patron.nom,
      role: 'patron',
      genre: patron.genre || 'femme',
      photo_url: patron.photo_url || patron.photo_profil,
      pin_hash: patron.pin_hash,
      pin_code: patron.pin_code,
      code_pin: patron.code_pin || patron.pin_code,
    };
  });

  const [enteredPin, setEnteredPin] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isSwitching, setIsSwitching] = useState(false);
  const [bruteForceInfo, setBruteForceInfo] = useState(() =>
    checkBruteForceStatus(activeBoutiqueId, selectedUser.id)
  );

  useEffect(() => {
    setBruteForceInfo(checkBruteForceStatus(activeBoutiqueId, selectedUser.id));
  }, [activeBoutiqueId, selectedUser.id]);

  useEffect(() => {
    if (!bruteForceInfo.isLocked) return;
    const timer = setInterval(() => {
      setBruteForceInfo(checkBruteForceStatus(activeBoutiqueId, selectedUser.id));
    }, 1000);
    return () => clearInterval(timer);
  }, [bruteForceInfo.isLocked, activeBoutiqueId, selectedUser.id]);

  // Garder la photo et le nom à jour dès que Supabase recharge patron / employés
  useEffect(() => {
    setSelectedUser((prev) => {
      if (prev.role === 'patron') {
        const freshPhoto = patron.photo_url || patron.photo_profil;
        if (
          prev.id === patron.id &&
          prev.nom === patron.nom &&
          prev.photo_url === freshPhoto
        ) {
          return prev;
        }
        return {
          ...prev,
          id: patron.id,
          nom: patron.nom,
          genre: patron.genre || prev.genre,
          photo_url: freshPhoto,
          pin_hash: patron.pin_hash || prev.pin_hash,
          pin_code: patron.pin_code || prev.pin_code,
          code_pin: patron.code_pin || patron.pin_code || prev.code_pin,
        };
      }
      const freshEmp = boutiqueEmployes.find((e) => e.id === prev.id);
      if (
        freshEmp &&
        (prev.photo_url !== freshEmp.photo_url ||
          prev.nom !== freshEmp.nom ||
          prev.pin_hash !== freshEmp.pin_hash ||
          prev.pin_code !== freshEmp.pin_code ||
          prev.code_pin !== freshEmp.code_pin)
      ) {
        return {
          ...prev,
          nom: freshEmp.nom,
          photo_url: freshEmp.photo_url,
          pin_hash: freshEmp.pin_hash || prev.pin_hash,
          pin_code: freshEmp.pin_code || prev.pin_code,
          code_pin: freshEmp.code_pin || prev.code_pin,
        };
      }
      return prev;
    });
  }, [patron.id, patron.nom, patron.photo_url, patron.photo_profil, patron.genre, patron.pin_hash, patron.pin_code, patron.code_pin, employes]);

  // Vérification du code PIN quand 4 chiffres sont tapés
  const verifyEnteredPin = useCallback(
    async (pinToVerify: string) => {
      if (pinToVerify.length !== 4) return;
      const bfStatus = checkBruteForceStatus(activeBoutiqueId, selectedUser.id);
      setBruteForceInfo(bfStatus);
      if (bfStatus.isLocked) {
        setErrorMsg(PIN_LOCKOUT_MESSAGE);
        setEnteredPin('');
        return;
      }
      setIsVerifying(true);
      setErrorMsg(null);

      // Blocage Super Admin : vérifié AVANT le PIN (ni fuite sur la validité du PIN, ni brute force)
      if (isBoutiqueBlockedRecord(patron)) {
        setErrorMsg(BOUTIQUE_BLOCKED_MESSAGE);
        speakFrench('Cette boutique est temporairement bloquée.');
        setEnteredPin('');
        setIsVerifying(false);
        return;
      }
      const remoteBlockCheck = await checkBoutiqueBlockedRemote(activeBoutiqueId, supabase);
      if (remoteBlockCheck.blocked) {
        setErrorMsg(BOUTIQUE_BLOCKED_MESSAGE);
        speakFrench('Cette boutique est temporairement bloquée.');
        setEnteredPin('');
        setIsVerifying(false);
        return;
      }

      let remoteEmpData: any = null;
      if (selectedUser.role !== 'patron') {
        // Vérification DIRECTE EN SUPABASE (multi-téléphones / temps réel)
        try {
          if (typeof navigator !== 'undefined' && navigator.onLine) {
            const { data: remoteEmp, error: remoteEmpErr } = await supabase
              .from('employes')
              .select('id, boutique_id, patron_id, pin_hash, pin_code, code_pin, status, is_active, role, genre, autoriser_negociation')
              .eq('id', selectedUser.id)
              .maybeSingle();

            if (!remoteEmpErr && remoteEmp) {
              remoteEmpData = remoteEmp;
              const isRemoteBlocked =
                remoteEmp.status === 'blocked' ||
                remoteEmp.status === 'bloqué' ||
                remoteEmp.status === 'deleted' ||
                remoteEmp.is_active === false;

              if (isRemoteBlocked) {
                setErrorMsg("Compte bloqué. Vous êtes bloqué pour le moment.");
                speakFrench("Compte bloqué par le patron.");
                setEnteredPin('');
                setIsVerifying(false);
                return;
              }
            } else if (!remoteEmpErr && !remoteEmp) {
              setErrorMsg("Compte employé introuvable ou supprimé.");
              speakFrench("Compte employé supprimé.");
              setEnteredPin('');
              setIsVerifying(false);
              return;
            }
          }
        } catch (err) {
          console.warn('[PinLock] Erreur vérification statut Supabase:', err);
        }

        const emp = boutiqueEmployes.find((e) => e.id === selectedUser.id);
        const isBlocked = emp?.is_blocked || emp?.status === 'blocked' || (emp?.status as any) === 'bloqué' || emp?.is_active === false;
        const isDeleted = emp?.is_deleted || emp?.status === 'deleted';
        if (isBlocked || isDeleted) {
          setErrorMsg("Compte bloqué. Vous êtes bloqué pour le moment.");
          speakFrench("Compte bloqué par le patron.");
          setEnteredPin('');
          setIsVerifying(false);
          return;
        }
      }

      try {
        const localEmp = boutiqueEmployes.find((e) => e.id === selectedUser.id);
        const resolvedEmpRecord =
          selectedUser.role !== 'patron'
            ? {
                id: selectedUser.id,
                boutique_id: remoteEmpData?.boutique_id ?? localEmp?.boutique_id ?? activeBoutiqueId,
                patron_id: remoteEmpData?.patron_id ?? localEmp?.patron_id ?? mainPatronId,
                pin_code: remoteEmpData?.pin_code ?? localEmp?.pin_code ?? selectedUser.pin_code,
                code_pin: remoteEmpData?.code_pin ?? localEmp?.code_pin ?? selectedUser.code_pin,
                pin_hash: remoteEmpData?.pin_hash ?? localEmp?.pin_hash ?? selectedUser.pin_hash,
                status: remoteEmpData?.status ?? localEmp?.status,
                is_active: remoteEmpData?.is_active ?? localEmp?.is_active,
                is_blocked: localEmp?.is_blocked,
                is_deleted: localEmp?.is_deleted,
              }
            : null;

        const verification = await verifyUserPinForBoutique({
          pin: pinToVerify,
          role: selectedUser.role === 'patron' ? 'patron' : 'vendeuse',
          userId: selectedUser.id,
          activeBoutiqueId,
          mainPatronId,
          patronPinCode: selectedUser.role === 'patron' ? (selectedUser.pin_code || patron.pin_code) : undefined,
          patronCodePin: selectedUser.role === 'patron' ? (selectedUser.code_pin || patron.code_pin || patron.pin_code) : undefined,
          patronPinHash: selectedUser.role === 'patron' ? (selectedUser.pin_hash || patron.pin_hash) : undefined,
          employeRecord: selectedUser.role !== 'patron' ? (localEmp || remoteEmpData ? resolvedEmpRecord : null) : null,
        });

        const isMatch = verification.matched;

        if (isMatch) {
          resetFailedAttempts(activeBoutiqueId, selectedUser.id);
          setBruteForceInfo(checkBruteForceStatus(activeBoutiqueId, selectedUser.id));
          localStorage.setItem('efa_aconta_locked', 'false');
          logAuditEvent({
            boutique_id: activeBoutiqueId,
            patron_id: mainPatronId,
            employe_id: selectedUser.role === 'patron' ? null : selectedUser.id,
            employe_nom: selectedUser.nom,
            employe_role: selectedUser.role,
            action: 'connexion_reussie',
            details: `Connexion réussie, Boutique ${patron.nom_boutique || activeBoutiqueId}, ${selectedUser.nom}, ${formatAuditHourLome()}`,
          });
          const unlockedUser: CurrentUser = {
            id: selectedUser.id,
            nom: selectedUser.nom,
            role:
              selectedUser.role === 'patron'
                ? 'patron'
                : normalizeEmployeRole(remoteEmpData?.role ?? localEmp?.role ?? selectedUser.role),
            genre: remoteEmpData?.genre ?? localEmp?.genre ?? selectedUser.genre,
            photo_url: selectedUser.photo_url,
            autoriser_negociation:
              selectedUser.role === 'patron'
                ? true
                : Boolean(
                    remoteEmpData?.autoriser_negociation ??
                      localEmp?.autoriser_negociation ??
                      selectedUser.autoriser_negociation
                  ),
          };
          localStorage.setItem('efa_active_user_id', selectedUser.id);
          if (selectedUser.role === 'patron') {
            localStorage.setItem('efa_patron_pin', pinToVerify);
            sessionStorage.setItem('efa_patron_pin', pinToVerify);
            patron.pin_code = pinToVerify;
            patron.code_pin = pinToVerify;
            db.patrons.update(patron.id, { pin_code: pinToVerify, code_pin: pinToVerify }).catch(() => {});
          }
          speakFrench(`Bonjour ${selectedUser.nom}, session déverrouillée`);

          // Mise à jour de l'activité de cet appareil
          try {
            const currentDeviceId = localStorage.getItem('efa_device_id');
            if (currentDeviceId) {
              await supabase
                .from('efa_devices')
                .update({ last_seen: new Date().toISOString() })
                .eq('boutique_id', patron.id)
                .eq('device_id', currentDeviceId);
            }
          } catch (deviceUpdateErr) {
            console.warn('[PinLock] Activité appareil non synchronisée:', deviceUpdateErr);
          }

          onUnlock(unlockedUser);
        } else {
          const bfUpdate = registerFailedAttempt(activeBoutiqueId, selectedUser.id);
          setBruteForceInfo(bfUpdate);
          logAuditEvent({
            boutique_id: activeBoutiqueId,
            patron_id: mainPatronId,
            employe_id: selectedUser.role === 'patron' ? null : selectedUser.id,
            employe_nom: selectedUser.nom,
            employe_role: selectedUser.role,
            action: 'pin_faux',
            details: `PIN faux, Boutique ${patron.nom_boutique || activeBoutiqueId}, Employé ${selectedUser.nom}, ${formatAuditHourLome()}`,
          });
          try {
            if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
              navigator.vibrate(200);
            }
          } catch {}
          if (bfUpdate.isLocked) {
            setErrorMsg(PIN_LOCKOUT_MESSAGE);
            speakFrench(PIN_LOCKOUT_MESSAGE);
          } else {
            setErrorMsg('Code incorrect');
          }
          setEnteredPin('');
        }
      } catch (err) {
        console.error('Erreur vérification PIN:', err);
        setErrorMsg('Erreur de vérification.');
        setEnteredPin('');
      } finally {
        setIsVerifying(false);
      }
    },
    [selectedUser, patron, employes, boutiqueEmployes, activeBoutiqueId, mainPatronId, onUnlock]
  );

  // Écoute clavier physique sur desktop ou mobile
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isVerifying) return;
      if (/^[0-9]$/.test(e.key)) {
        if (enteredPin.length < 4) {
          const next = enteredPin + e.key;
          setEnteredPin(next);
          if (next.length === 4) {
            verifyEnteredPin(next);
          }
        }
      } else if (e.key === 'Backspace') {
        setEnteredPin((prev) => prev.slice(0, -prev.length ? -1 : 0));
        setErrorMsg(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enteredPin, isVerifying, verifyEnteredPin]);

  const handleDigitPress = (digit: string) => {
    if (isVerifying || bruteForceInfo.isLocked) return;
    if (enteredPin.length < 4) {
      const next = enteredPin + digit;
      setEnteredPin(next);
      setErrorMsg(null);
      if (next.length === 4) {
        verifyEnteredPin(next);
      }
    }
  };

  const handleBackspace = () => {
    if (isVerifying) return;
    setEnteredPin((prev) => prev.slice(0, -1));
    setErrorMsg(null);
  };

  const handleClear = () => {
    if (isVerifying) return;
    setEnteredPin('');
    setErrorMsg(null);
  };

  return (
    <div className="fixed inset-0 z-[99999] bg-[#0A53FF] text-white flex flex-col justify-between p-4 sm:p-6 select-none overflow-y-auto">
      {/* Header avec Logo EFA ACONTA */}
      <div className="w-full max-w-md mx-auto flex items-center justify-between pt-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="group focus:outline-none transition-transform active:scale-95 cursor-pointer"
            title="EFA ACONTA"
            aria-label="Logo EFA ACONTA"
          >
            <img
              src="/logo.png"
              alt="EFA ACONTA"
              className="h-8 sm:h-9 w-auto rounded-full object-contain drop-shadow-lg shadow-black/20 group-hover:scale-105 transition"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/logo-efa.png';
              }}
            />
          </button>
          <div>
            <h1 className="text-lg font-black tracking-wider leading-none">EFA ACONTA</h1>
            <p className="text-[11px] font-bold text-blue-200 uppercase tracking-widest mt-0.5">
              {patron.nom_boutique || 'Gestion Caisse Sécurisée'}
            </p>
          </div>
        </div>

        <div className="px-3 py-1 rounded-full bg-blue-700/60 border border-blue-400/40 text-xs font-black flex items-center gap-1.5 shadow-sm">
          <Lock className="w-3.5 h-3.5 text-blue-200" />
          <span>VERROUILLÉ</span>
        </div>
      </div>

      {/* Message discret rouge en haut si l'employé sélectionné est bloqué */}
      {selectedUser.role !== 'patron' && boutiqueEmployes.some((e) => e.id === selectedUser.id && (e.is_blocked || e.status === 'blocked' || (e.status as any) === 'bloqué' || e.is_active === false || e.is_deleted || e.status === 'deleted')) && (
        <div className="w-full max-w-md mx-auto mt-2 py-2 px-4 rounded-full bg-red-600 text-white text-xs font-black flex items-center justify-center gap-2 shadow-lg border border-red-400 animate-in fade-in">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>Vous êtes bloqué pour le moment</span>
        </div>
      )}

      {/* Carte centrale Utilisateur & PIN */}
      <div className="w-full max-w-sm mx-auto my-auto py-4 flex flex-col items-center text-center space-y-4">
        {/* Avatar de l'utilisateur actif */}
        <div className="relative group">
          {selectedUser.photo_url ? (
            <img
              src={selectedUser.photo_url}
              alt={selectedUser.nom}
              className="w-20 h-20 rounded-3xl object-cover border-4 border-white shadow-2xl mx-auto"
            />
          ) : (
            <div className="w-20 h-20 rounded-3xl bg-white text-[#0A53FF] flex items-center justify-center font-black text-3xl shadow-2xl mx-auto border-4 border-white">
              {selectedUser.role === 'patron' ? '👑' : selectedUser.nom.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="absolute -bottom-2 -right-2 bg-yellow-400 text-yellow-950 p-1.5 rounded-full shadow-md text-xs font-black">
            <KeyRound className="w-4 h-4" />
          </div>
        </div>

        <div>
          <h2 className="text-2xl font-black tracking-tight">{selectedUser.nom}</h2>
          <p className="text-xs font-black uppercase text-blue-200 tracking-wider">
            {selectedUser.role === 'patron'
              ? '👑 Patron (Accès Total)'
              : `👤 ${getEmployeRoleLabel(selectedUser.role, selectedUser.genre)}`}
          </p>
        </div>

        {/* Message d'erreur */}
        {errorMsg ? (
          <div className="p-2.5 px-4 rounded-2xl bg-red-500 text-white font-black text-xs flex items-center gap-2 shadow-lg animate-bounce">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        ) : (
          <p className="text-xs font-bold text-blue-100">
            Tape ton code secret à 4 chiffres pour continuer
          </p>
        )}

        {/* Indicateur des 4 chiffres PIN */}
        <div className="flex items-center justify-center gap-4 py-2">
          {[0, 1, 2, 3].map((idx) => {
            const hasChar = enteredPin.length > idx;
            return (
              <div
                key={idx}
                className={`w-5 h-5 rounded-full transition-all duration-200 ${
                  hasChar
                    ? 'bg-yellow-300 scale-125 shadow-lg shadow-yellow-300/50'
                    : 'bg-blue-800/80 border-2 border-blue-400/40'
                }`}
              />
            );
          })}
        </div>

        {/* CLAVIER NUMÉRIQUE TACTILE (0 à 9, Effacer, Vider) */}
        <div className="grid grid-cols-3 gap-3 w-full max-w-[280px] pt-1">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={isVerifying}
              onClick={() => handleDigitPress(digit)}
              className="h-16 rounded-2xl bg-white/10 hover:bg-white/20 active:bg-white/30 text-white font-black text-2xl flex items-center justify-center shadow-md border border-white/10 active:scale-90 transition-all cursor-pointer touch-manipulation"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            disabled={isVerifying || enteredPin.length === 0}
            onClick={handleClear}
            className="h-16 rounded-2xl bg-white/5 hover:bg-white/15 text-blue-200 font-bold text-xs flex items-center justify-center border border-white/10 active:scale-90 transition-all cursor-pointer touch-manipulation"
          >
            Vider
          </button>
          <button
            type="button"
            disabled={isVerifying}
            onClick={() => handleDigitPress('0')}
            className="h-16 rounded-2xl bg-white/10 hover:bg-white/20 active:bg-white/30 text-white font-black text-2xl flex items-center justify-center shadow-md border border-white/10 active:scale-90 transition-all cursor-pointer touch-manipulation"
          >
            0
          </button>
          <button
            type="button"
            disabled={isVerifying || enteredPin.length === 0}
            onClick={handleBackspace}
            className="h-16 rounded-2xl bg-white/10 hover:bg-white/20 active:bg-white/30 text-white font-bold text-lg flex items-center justify-center border border-white/10 active:scale-90 transition-all cursor-pointer touch-manipulation"
            title="Effacer"
          >
            <Delete className="w-6 h-6 stroke-[2.5]" />
          </button>
        </div>

        {/* Bouton Changer d'utilisateur si quelqu'un d'autre prend la caisse */}
        <div className="pt-2">
          <button
            type="button"
            onClick={() => setIsSwitching(!isSwitching)}
            className="text-xs font-bold text-blue-200 hover:text-white underline inline-flex items-center gap-1 cursor-pointer transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Changer d'utilisateur ({boutiqueEmployes.length + 1} profil(s))</span>
          </button>

          {/* Liste déroulante des utilisateurs disponibles */}
          {isSwitching && (
            <div className="mt-3 p-2 bg-blue-900/90 rounded-2xl border border-blue-400/30 space-y-1 max-w-[280px] mx-auto animate-in fade-in duration-150">
              {/* Option Patron */}
              <button
                type="button"
                onClick={() => {
                  setSelectedUser({
                    id: patron.id,
                    nom: patron.nom,
                    role: 'patron',
                    genre: patron.genre || 'femme',
                    photo_url: patron.photo_url || patron.photo_profil,
                    pin_hash: patron.pin_hash,
                    pin_code: patron.pin_code,
                    code_pin: patron.code_pin || patron.pin_code,
                  });
                  setEnteredPin('');
                  setErrorMsg(null);
                  setIsSwitching(false);
                }}
                className={`w-full p-2 rounded-xl text-left font-bold text-xs flex items-center gap-2 transition ${
                  selectedUser.id === patron.id ? 'bg-yellow-400 text-yellow-950 font-black' : 'hover:bg-blue-800'
                }`}
              >
                <span>👑</span>
                <span className="truncate">{patron.nom} (Patron)</span>
              </button>

              {/* Options Employés */}
              {boutiqueEmployes.map((emp) => {
                const isBlocked = emp.is_blocked || emp.status === 'blocked' || (emp.status as any) === 'bloqué' || emp.is_active === false || emp.is_deleted || emp.status === 'deleted';
                return (
                  <button
                    key={emp.id}
                    type="button"
                    onClick={() => {
                      if (isBlocked) {
                        setErrorMsg("Compte bloqué. Vous êtes bloqué pour le moment.");
                        speakFrench("Compte bloqué par le patron.");
                        return;
                      }
                      setSelectedUser({
                        id: emp.id,
                        nom: emp.nom,
                        role: normalizeEmployeRole(emp.role),
                        genre: emp.genre || 'femme',
                        photo_url: emp.photo_url,
                        pin_hash: emp.pin_hash,
                        pin_code: emp.pin_code,
                        code_pin: emp.code_pin,
                        autoriser_negociation: Boolean(emp.autoriser_negociation),
                      });
                      setEnteredPin('');
                      setErrorMsg(null);
                      setIsSwitching(false);
                    }}
                    className={`w-full p-2 rounded-xl text-left font-bold text-xs flex items-center justify-between transition ${
                      selectedUser.id === emp.id ? 'bg-yellow-400 text-yellow-950 font-black' : 'hover:bg-blue-800'
                    } ${isBlocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    <div className="flex items-center gap-2 truncate">
                      <span>👤</span>
                      <span className="truncate">{emp.nom} ({getEmployeRoleLabel(emp.role, emp.genre)})</span>
                    </div>
                    {isBlocked && (
                      <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-black shrink-0">
                        Bloqué
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bas de page avec statut sécurisé */}
      <div className="text-center text-[11px] font-bold text-blue-200/80 pb-2">
        Sécurité EFA ACONTA • Déverrouillage hors-ligne actif (Mode Avion disponible)
      </div>
    </div>
  );
};

export default PinLockScreen;
