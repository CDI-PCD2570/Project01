import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Printer, Smartphone, X } from 'lucide-react';

export function triggerA4Print(onUnavailable?: () => void): void {
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    onUnavailable?.();
    return;
  }
  try {
    window.print();
  } catch {
    onUnavailable?.();
  }
}

export function A4PreviewModal({
  open,
  onClose,
  title,
  subtitle,
  onPrint,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  onPrint: () => void;
  children: React.ReactNode;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const paperRef = useRef<HTMLDivElement | null>(null);
  const [fitToWidth, setFitToWidth] = useState(true);
  const [scale, setScale] = useState(1);
  const [paperHeight, setPaperHeight] = useState(1123);

  useEffect(() => {
    if (!open) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    document.body.classList.add('a4-preview-open');

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.classList.remove('a4-preview-open');
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const A4_WIDTH_PX = 794;

    const recalc = () => {
      const vp = viewportRef.current;
      const paper = paperRef.current;
      if (vp) {
        const avail = Math.max(260, vp.clientWidth - 24);
        const nextScale = fitToWidth ? Math.min(1, avail / A4_WIDTH_PX) : 1;
        setScale(nextScale);
      }
      if (paper) {
        setPaperHeight(Math.max(400, paper.scrollHeight));
      }
    };

    recalc();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalc) : null;
    if (ro) {
      if (viewportRef.current) ro.observe(viewportRef.current);
      if (paperRef.current) ro.observe(paperRef.current);
    }
    window.addEventListener('resize', recalc);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', recalc);
    };
  }, [open, fitToWidth, children]);

  if (!open || typeof document === 'undefined') return null;

  const A4_WIDTH_PX = 794;
  const scaledWidth = Math.round(A4_WIDTH_PX * scale);
  const scaledHeight = Math.round(paperHeight * scale);

  return createPortal(
    <div
      id="a4-print-portal"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[95] flex flex-col bg-[#1C2B4F]/85 backdrop-blur-xs"
    >
      {/* Top Action Bar (hidden during print) */}
      <div className="no-print bg-[#FAF8F2] border-b border-[#DFD9C8] px-3 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="min-w-0 flex-1">
          <h3 className="font-mitr font-semibold text-sm sm:text-base text-[#1C2B4F] truncate">
            {title}
          </h3>
          {subtitle && (
            <p className="text-[11px] sm:text-xs text-[#515D7D] truncate">{subtitle}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setFitToWidth((v) => !v)}
            className="btn-pastel btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
            title={fitToWidth ? 'แสดงขนาดจริง 100%' : 'ย่อพอดีหน้าจอ'}
          >
            {fitToWidth ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
            <span>{fitToWidth ? 'ขยาย 100%' : 'พอดีจอ'}</span>
          </button>

          <button
            type="button"
            onClick={onPrint}
            className="btn-pastel btn-danger min-h-[40px] px-4 py-1.5 text-xs sm:text-sm"
          >
            <Printer className="w-4 h-4" />
            <span>สั่งพิมพ์ / บันทึก PDF (A4)</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] px-3 py-1.5 rounded-xl bg-white hover:bg-[#F3F0E6] border border-[#DFD9C8] text-xs font-mitr font-medium text-[#515D7D] hover:text-[#1C2B4F] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            aria-label="ปิดตัวอย่าง A4"
          >
            <X className="w-4 h-4" />
            <span className="hidden sm:inline">ปิด</span>
          </button>
        </div>
      </div>

      {/* Mobile / Tablet Print Tip */}
      <div className="no-print bg-[#FFF7ED] border-b border-[#FED7AA] px-3 sm:px-6 py-1.5 text-[11px] text-[#9A3412] flex items-center justify-center gap-1.5 text-center shrink-0">
        <Smartphone className="w-3.5 h-3.5 shrink-0" />
        <span>
          รองรับขนาดกระดาษ A4 แนวตั้งอัตโนมัติ บนมือถือ/แท็บเล็ตสามารถกด “สั่งพิมพ์ / บันทึก PDF (A4)” หรือเมนูแชร์ของเบราว์เซอร์ &gt; พิมพ์ เพื่อบันทึกเป็นไฟล์ PDF
        </span>
      </div>

      {/* Scrollable A4 Paper Viewport */}
      <div
        ref={viewportRef}
        className="a4-preview-scroll flex-1 min-h-0 overflow-auto overscroll-contain p-3 sm:p-6 flex justify-center items-start"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <div
          className="a4-preview-scale-box shrink-0"
          style={{
            width: `${scaledWidth}px`,
            height: `${scaledHeight}px`,
            overflow: 'hidden',
          }}
        >
          <div
            ref={paperRef}
            className="a4-preview-paper bg-white text-[#111111] shadow-[0_20px_50px_-12px_rgba(0,0,0,0.45)] rounded-[4px]"
            style={{
              width: `${A4_WIDTH_PX}px`,
              padding: '44px 42px 48px 54px',
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
