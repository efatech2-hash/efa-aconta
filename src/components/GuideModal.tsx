import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, Square, Volume2, X } from 'lucide-react';
import {
  GUIDE_INTRODUCTION,
  GUIDE_STEPS,
  GUIDE_TITLE,
  buildGuideSpeechQueue,
} from '../lib/guideContent';
import { isSpeechSupported, speakFrench, stopFrenchSpeech } from '../lib/speech';

interface GuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const GuideModal: React.FC<GuideModalProps> = ({ isOpen, onClose }) => {
  const [openStepId, setOpenStepId] = useState<string | null>(GUIDE_STEPS[0].id);
  const [playingTarget, setPlayingTarget] = useState<string | null>(null); // 'all' | 'etape-1' ... | null
  const [voiceUnavailable, setVoiceUnavailable] = useState<boolean>(false);
  const sessionRef = useRef<number>(0);

  const stopReading = () => {
    sessionRef.current += 1;
    setPlayingTarget(null);
    stopFrenchSpeech();
  };

  const handleClose = () => {
    stopReading();
    onClose();
  };

  // Arrêt automatique dès que le guide se ferme ou se démonte
  useEffect(() => {
    if (!isOpen) {
      stopReading();
    }
    return () => {
      sessionRef.current += 1;
      stopFrenchSpeech();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const speechAvailable = isSpeechSupported();

  const handleReadStep = (stepId: string, title: string, text: string) => {
    if (playingTarget === stepId) {
      stopReading();
      return;
    }

    if (!speechAvailable) {
      setVoiceUnavailable(true);
      return;
    }

    setVoiceUnavailable(false);
    const currentSession = sessionRef.current + 1;
    sessionRef.current = currentSession;
    setOpenStepId(stepId);
    setPlayingTarget(stepId);

    speakFrench(
      `${title}. ${text}`,
      () => {
        if (sessionRef.current === currentSession) {
          setPlayingTarget(null);
        }
      },
      { ignoreMute: true }
    );
  };

  const handleReadAll = () => {
    if (playingTarget === 'all') {
      stopReading();
      return;
    }

    if (!speechAvailable) {
      setVoiceUnavailable(true);
      return;
    }

    setVoiceUnavailable(false);
    const currentSession = sessionRef.current + 1;
    sessionRef.current = currentSession;
    const queue = buildGuideSpeechQueue();
    setPlayingTarget('all');

    const playAt = (index: number) => {
      if (sessionRef.current !== currentSession) return;
      if (index >= queue.length) {
        setPlayingTarget(null);
        return;
      }

      const item = queue[index];
      if (item.id !== 'intro') {
        setOpenStepId(item.id);
      }

      speakFrench(
        item.text,
        () => {
          if (sessionRef.current !== currentSession) return;
          playAt(index + 1);
        },
        { ignoreMute: true }
      );
    };

    playAt(0);
  };

  const isSpeaking = playingTarget !== null;

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={GUIDE_TITLE}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="bg-white w-full max-w-xl max-h-[90vh] rounded-3xl shadow-2xl border-2 border-amber-300 flex flex-col overflow-hidden">
        {/* En-tête */}
        <div className="px-4 py-3.5 sm:px-5 sm:py-4 bg-gradient-to-r from-amber-300 via-amber-200 to-yellow-200 border-b border-amber-400/60 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-[#1E3A8A] text-amber-300 flex items-center justify-center shrink-0 shadow-sm">
              <BookOpen className="w-5 h-5" />
            </div>
            <h2 className="text-sm sm:text-base font-black text-[#1E3A8A] leading-tight truncate">
              {GUIDE_TITLE}
            </h2>
          </div>

          <button
            type="button"
            onClick={handleClose}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 active:scale-95 text-[#1E3A8A] border border-amber-500/40 font-black text-xs shadow-xs cursor-pointer shrink-0"
            aria-label="Fermer le guide"
          >
            <X className="w-4 h-4 stroke-[2.5]" />
            <span>Fermer</span>
          </button>
        </div>

        {/* Barre audio globale */}
        <div className="px-4 py-3 sm:px-5 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReadAll}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-[#1E3A8A] hover:bg-blue-900 active:scale-95 text-white font-black text-xs sm:text-sm shadow-sm cursor-pointer transition"
          >
            <Volume2 className="w-4 h-4 text-amber-300 shrink-0" />
            <span>Écouter tout le guide</span>
          </button>

          {isSpeaking && (
            <button
              type="button"
              onClick={stopReading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black text-xs sm:text-sm shadow-sm cursor-pointer transition"
            >
              <Square className="w-3.5 h-3.5 fill-white shrink-0" />
              <span>Arrêter</span>
            </button>
          )}

          {(voiceUnavailable || !speechAvailable) && (
            <p className="w-full text-[11px] font-bold text-amber-800">
              La lecture vocale n&apos;est pas disponible sur ce téléphone, vous pouvez lire le guide ci-dessous.
            </p>
          )}
        </div>

        {/* Contenu scrollable */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-3">
          {/* Introduction */}
          <div className="p-3.5 rounded-2xl bg-blue-50 border border-blue-200 text-slate-800">
            <p className="text-xs font-black uppercase tracking-wider text-[#1E3A8A] mb-1">
              Introduction
            </p>
            <p className="text-sm font-semibold leading-relaxed text-slate-700">
              {GUIDE_INTRODUCTION}
            </p>
          </div>

          {/* Étapes 1 à 6 en accordéon */}
          <div className="space-y-2.5">
            {GUIDE_STEPS.map((step) => {
              const isExpanded = openStepId === step.id;
              const isThisPlaying = playingTarget === step.id;

              return (
                <div
                  key={step.id}
                  className={`rounded-2xl border-2 transition overflow-hidden ${
                    isExpanded ? 'border-amber-400 bg-white shadow-sm' : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center gap-2 p-2.5 sm:p-3">
                    <button
                      type="button"
                      onClick={() => setOpenStepId(isExpanded ? null : step.id)}
                      className="flex-1 flex items-center justify-between gap-2 text-left cursor-pointer min-w-0"
                      aria-expanded={isExpanded}
                    >
                      <span className="text-sm font-black text-[#1E3A8A] truncate">
                        {step.title}
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4 text-[#1E3A8A] shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleReadStep(step.id, step.title, step.text)}
                      className={`inline-flex items-center justify-center w-9 h-9 rounded-xl border font-black shrink-0 cursor-pointer transition active:scale-95 ${
                        isThisPlaying
                          ? 'bg-red-600 text-white border-red-600'
                          : 'bg-amber-100 hover:bg-amber-200 text-[#1E3A8A] border-amber-300'
                      }`}
                      title={isThisPlaying ? 'Arrêter la lecture' : `Écouter ${step.title}`}
                      aria-label={isThisPlaying ? `Arrêter ${step.title}` : `Écouter ${step.title}`}
                    >
                      {isThisPlaying ? (
                        <Square className="w-3.5 h-3.5 fill-white" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="px-3.5 pb-3.5 pt-0.5 text-sm font-semibold leading-relaxed text-slate-700 border-t border-amber-100">
                      {step.text}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
