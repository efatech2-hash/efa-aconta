import React, { useEffect, useRef, useState } from 'react';
import { Camera, X, Keyboard } from 'lucide-react';
import { normalizeBarcode } from '../lib/barcode';

interface BarcodeScannerModalProps {
  open: boolean;
  title?: string;
  placeholder?: string;
  onClose: () => void;
  onDetected: (code: string) => void;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  open,
  title = 'Scanner un code-barres ou QR',
  placeholder = 'Saisir ou coller le code...',
  onClose,
  onDetected,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const handledRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [manualCode, setManualCode] = useState('');

  const stopCamera = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {}
      });
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }

    handledRef.current = false;
    setCameraError(null);
    setManualCode('');

    let cancelled = false;

    const startCamera = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "La caméra n'est pas disponible sur cet appareil. Saisissez le code ci-dessous ou utilisez une douchette."
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraActive(true);

        const DetectorCtor = (window as any).BarcodeDetector;
        if (!DetectorCtor) {
          setCameraError(
            'La lecture automatique caméra n’est pas prise en charge par ce navigateur. Saisissez le code ci-dessous ou utilisez une douchette infrarouge.'
          );
          return;
        }

        const detector = new DetectorCtor({
          formats: ['qr_code', 'ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'itf'],
        });

        let busy = false;
        const tick = async () => {
          if (cancelled || handledRef.current) return;
          const video = videoRef.current;
          if (video && video.readyState >= 2 && !busy) {
            busy = true;
            try {
              const results = await detector.detect(video);
              if (Array.isArray(results) && results.length > 0) {
                const raw = normalizeBarcode(results[0]?.rawValue);
                if (raw && !handledRef.current) {
                  handledRef.current = true;
                  stopCamera();
                  onDetected(raw);
                  return;
                }
              }
            } catch {
              // Ignorer erreur transitoire de frame
            } finally {
              busy = false;
            }
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err: any) {
        if (cancelled) return;
        const name = String(err?.name || '');
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Accès à la caméra refusé. Autorisez la caméra dans les réglages ou saisissez le code ci-dessous.'
          );
        } else {
          setCameraError(
            "Impossible d'ouvrir la caméra. Saisissez le code manuellement ci-dessous ou utilisez une douchette."
          );
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, onDetected]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeBarcode(manualCode);
    if (!cleaned) return;
    stopCamera();
    onDetected(cleaned);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-md overflow-hidden shadow-2xl border border-gray-200">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-emerald-600" />
            <h3 className="text-base font-black text-gray-900">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Fermer le scanner"
            className="w-9 h-9 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="relative w-full aspect-video bg-gray-900 rounded-2xl overflow-hidden flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-20'}`}
            />
            {cameraActive && !cameraError && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div className="w-48 h-28 border-2 border-emerald-400 rounded-xl shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]" />
              </div>
            )}
            {!cameraActive && !cameraError && (
              <p className="absolute text-white/80 text-xs font-bold">Ouverture de la caméra...</p>
            )}
          </div>

          {cameraError && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold">
              {cameraError}
            </div>
          )}

          <form onSubmit={handleManualSubmit} className="space-y-2.5">
            <label className="flex items-center gap-1.5 text-xs font-black text-gray-700">
              <Keyboard className="w-4 h-4 text-gray-500" />
              <span>Ou saisir le code manuellement</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder={placeholder}
                className="flex-1 min-h-[42px] px-3 rounded-xl border border-gray-300 text-sm font-bold text-gray-900 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={!normalizeBarcode(manualCode)}
                className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black text-sm"
              >
                Valider
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
