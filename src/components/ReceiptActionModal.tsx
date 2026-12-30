import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, Download, Share2, FileText, Receipt, Loader2 } from 'lucide-react';
import {
  generateReceiptQrDataUrl,
  generateSaleInvoicePDF,
  generateSaleTicketPDFWithQR,
  printSaleDocument,
  buildReceiptShareMessage,
  type SaleReceiptData,
} from '../lib/receiptPdf';
import { formatMontantExactFr } from '../lib/accord';

type DocFormat = '80mm' | '58mm' | 'a4';

interface ReceiptActionModalProps {
  open: boolean;
  data: SaleReceiptData | null;
  onClose: () => void;
}

export const ReceiptActionModal: React.FC<ReceiptActionModalProps> = ({ open, data, onClose }) => {
  const [format, setFormat] = useState<DocFormat>('80mm');
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState<'print' | 'pdf' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!open || !data?.ticketId) {
      setQrUrl(null);
      return;
    }
    setFeedback(null);
    let active = true;
    generateReceiptQrDataUrl(data.ticketId).then((url) => {
      if (active) setQrUrl(url);
    });
    return () => {
      active = false;
    };
  }, [open, data?.ticketId]);

  if (!open || !data) return null;

  const isInvoice = format === 'a4';

  const handlePrint = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setIsBusy('print');
    setFeedback(null);
    try {
      const res = await printSaleDocument(data, format);
      if (!res.ok) {
        setFeedback({ type: 'err', text: res.error || "L'impression a échoué." });
      }
    } finally {
      busyRef.current = false;
      setIsBusy(null);
    }
  };

  const handlePdf = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setIsBusy('pdf');
    setFeedback(null);
    try {
      const res = isInvoice
        ? await generateSaleInvoicePDF(data)
        : await generateSaleTicketPDFWithQR(data, format === '58mm' ? 58 : 80);
      res.pdfDoc.save(res.fileName);
      setFeedback({ type: 'ok', text: `PDF prêt : ${res.fileName}` });
    } catch {
      setFeedback({ type: 'err', text: 'Impossible de générer le PDF.' });
    } finally {
      busyRef.current = false;
      setIsBusy(null);
    }
  };

  const shareText = buildReceiptShareMessage(data, isInvoice ? 'facture' : 'ticket');
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(shareText)}`;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl border border-gray-200 overflow-hidden">
        {/* En-tête */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
          <div>
            <h3 className="text-base font-black text-gray-900">
              {isInvoice ? 'Facture client' : 'Ticket de caisse'}
            </h3>
            <p className="text-xs font-bold text-gray-500">N° {data.ticketId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="w-9 h-9 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Choix du format */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setFormat('80mm')}
              className={`min-h-[40px] px-2 py-2 rounded-xl text-xs font-black flex items-center justify-center gap-1 transition cursor-pointer ${
                format === '80mm'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>Ticket 80mm</span>
            </button>
            <button
              type="button"
              onClick={() => setFormat('58mm')}
              className={`min-h-[40px] px-2 py-2 rounded-xl text-xs font-black flex items-center justify-center gap-1 transition cursor-pointer ${
                format === '58mm'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>Ticket 58mm</span>
            </button>
            <button
              type="button"
              onClick={() => setFormat('a4')}
              className={`min-h-[40px] px-2 py-2 rounded-xl text-xs font-black flex items-center justify-center gap-1 transition cursor-pointer ${
                format === 'a4'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Facture A4</span>
            </button>
          </div>

          {/* Aperçu résumé */}
          <div className="p-3.5 rounded-2xl bg-gray-50 border border-gray-200 space-y-2 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-black text-gray-900 text-sm">{data.nomBoutique}</p>
                {data.boutiqueAdresse && (
                  <p className="font-bold text-gray-500">{data.boutiqueAdresse}</p>
                )}
                {data.boutiqueTelephone && (
                  <p className="font-bold text-gray-500">Tél : {data.boutiqueTelephone}</p>
                )}
              </div>
              {qrUrl && (
                <img
                  src={qrUrl}
                  alt="QR du ticket"
                  className="w-16 h-16 rounded-lg border border-gray-200 bg-white p-0.5 shrink-0"
                />
              )}
            </div>

            <div className="border-t border-gray-200 pt-2 space-y-1 max-h-36 overflow-y-auto">
              {data.items.map((item, idx) => (
                <div key={idx} className="flex justify-between gap-2 font-bold text-gray-800">
                  <span className="truncate">{item.produit_nom}</span>
                  <span className="shrink-0">
                    {item.sous_total !== null ? `${formatMontantExactFr(item.sous_total)} F` : '-'}
                  </span>
                </div>
              ))}
            </div>

            <div className="border-t border-gray-200 pt-2 flex justify-between items-center text-sm font-black text-emerald-800">
              <span>TOTAL</span>
              <span>{data.total !== null ? `${formatMontantExactFr(data.total)} F CFA` : '-'}</span>
            </div>

            {data.estCredit && (
              <p className="text-[11px] font-bold text-amber-800">
                Vente à crédit
                {data.resteAPayer !== null ? ` • Reste : ${formatMontantExactFr(data.resteAPayer)} F` : ''}
              </p>
            )}
          </div>

          {/* 3 boutons côte à côte : Imprimer | PDF | Partager */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={handlePrint}
              disabled={isBusy !== null}
              className="min-h-[44px] px-2 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              {isBusy === 'print' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
              <span>Imprimer</span>
            </button>

            <button
              type="button"
              onClick={handlePdf}
              disabled={isBusy !== null}
              className="min-h-[44px] px-2 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              {isBusy === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>PDF</span>
            </button>

            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-2 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-800 font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition"
            >
              <Share2 className="w-4 h-4" />
              <span>Partager</span>
            </a>
          </div>

          {feedback && (
            <p
              className={`text-xs font-bold text-center ${
                feedback.type === 'ok' ? 'text-emerald-700' : 'text-rose-600'
              }`}
            >
              {feedback.text}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
