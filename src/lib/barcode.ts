import { useEffect, useRef } from 'react';
import type { Produit } from './types';

export function normalizeBarcode(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\s+/g, '');
}

/**
 * Détecte si un code scanné correspond à un identifiant de reçu/facture EFA Aconta.
 */
export function extractTicketIdFromScan(raw: string): string | null {
  const code = normalizeBarcode(raw);
  if (!code) return null;
  if (/^FAC-/i.test(code)) {
    return code.replace(/^FAC-/i, '').trim() || null;
  }
  if (/^EFA[-_]?TICKET:/i.test(code)) {
    return code.replace(/^EFA[-_]?TICKET:/i, '').trim() || null;
  }
  return code;
}

export function findProductByBarcode<T extends Pick<Produit, 'code_barre' | 'status' | 'is_deleted'>>(
  products: T[],
  rawCode: string
): T | undefined {
  const target = normalizeBarcode(rawCode).toLowerCase();
  if (!target) return undefined;
  return products.find(
    (p) =>
      p.status !== 'deleted' &&
      p.is_deleted !== true &&
      normalizeBarcode(p.code_barre).toLowerCase() === target
  );
}

/**
 * Écoute discrètement une douchette infrarouge (qui agit comme un clavier rapide + Entrée)
 * sans jamais casser la saisie manuelle normale au clavier.
 */
export function useHardwareBarcodeScanner(
  onScan: (code: string) => void,
  options: { enabled?: boolean; maxInterKeyMs?: number; minLength?: number } = {}
) {
  const { enabled = true, maxInterKeyMs = 65, minLength = 4 } = options;
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let buffer = '';
    let lastKeyTime = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const now = Date.now();
      const delta = now - lastKeyTime;

      if (e.key === 'Enter') {
        if (buffer.length >= minLength && delta <= maxInterKeyMs * 2.5) {
          const code = normalizeBarcode(buffer);
          buffer = '';
          lastKeyTime = 0;
          if (code.length >= minLength) {
            e.preventDefault();
            onScanRef.current(code);
          }
        } else {
          buffer = '';
          lastKeyTime = 0;
        }
        return;
      }

      if (e.key.length === 1) {
        if (delta > maxInterKeyMs) {
          buffer = e.key;
        } else {
          buffer += e.key;
        }
        lastKeyTime = now;
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [enabled, maxInterKeyMs, minLength]);
}
