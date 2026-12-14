import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Info,
  Loader2,
  PauseCircle,
  X,
  XCircle,
} from 'lucide-react';

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  title: string;
  message?: string;
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2.5 max-w-sm w-full pointer-events-none px-4 sm:px-0 no-print">
      {toasts.map((t) => {
        const tone =
          t.type === 'success'
            ? { bg: 'bg-white border-[#1E7E62]/30', iconBg: 'grad-green', Icon: CheckCircle2 }
            : t.type === 'error'
              ? { bg: 'bg-white border-[#C83E2B]/30', iconBg: 'grad-pink', Icon: XCircle }
              : t.type === 'warning'
                ? { bg: 'bg-white border-[#F26B1D]/35', iconBg: 'grad-orange', Icon: AlertTriangle }
                : { bg: 'bg-white border-[#1C2B4F]/25', iconBg: 'grad-blue', Icon: Info };

        const Icon = tone.Icon;
        return (
          <div
            key={t.id}
            className={`pointer-events-auto animate-toast-in ${tone.bg} border rounded-[18px] p-3.5 shadow-[0_14px_34px_-8px_rgba(28,43,79,0.18)] flex items-start gap-3`}
          >
            <div className={`${tone.iconBg} w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0`}>
              <Icon className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-mitr font-medium text-sm text-[#1C2B4F] leading-snug">{t.title}</p>
              {t.message && <p className="text-xs text-[#515D7D] mt-0.5 leading-relaxed">{t.message}</p>}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="text-[#515D7D] hover:text-[#1C2B4F] p-1 rounded-lg transition-colors cursor-pointer"
              aria-label="ปิดการแจ้งเตือน"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function LoadingOverlay({ visible, label = 'กำลังประมวลผลข้อมูล...' }: { visible: boolean; label?: string }) {
  if (!visible) return null;
  return (
    <div className="fixed inset-0 z-[90] bg-[#F3F0E6]/80 backdrop-blur-xs flex items-center justify-center no-print">
      <div className="bg-white border border-[#DFD9C8] rounded-[22px] px-7 py-5 shadow-[0_18px_45px_-12px_rgba(28,43,79,0.18)] flex items-center gap-4 animate-modal-in">
        <div className="w-10 h-10 rounded-xl grad-purple flex items-center justify-center text-white">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
        <div>
          <p className="font-mitr font-medium text-[#1C2B4F] text-sm">{label}</p>
          <p className="text-xs text-[#515D7D] mt-0.5">โปรดรอสักครู่...</p>
        </div>
      </div>
    </div>
  );
}

export function SkeletonCards({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="pastel-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="w-12 h-12 rounded-2xl skeleton-shimmer" />
            <div className="w-16 h-4 rounded-lg skeleton-shimmer" />
          </div>
          <div className="w-28 h-8 rounded-lg skeleton-shimmer" />
          <div className="w-36 h-4 rounded-lg skeleton-shimmer" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonTable({ rows = 5 }: { rows?: number }) {
  return (
    <div className="pastel-card p-6 space-y-3">
      <div className="w-48 h-6 rounded-lg skeleton-shimmer mb-4" />
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="h-11 rounded-xl skeleton-shimmer w-full" />
      ))}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-2xl',
  size = 'full',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  size?: 'full' | 'compact';
  children: React.ReactNode;
}) {
  const isCompact = size === 'compact';

  useEffect(() => {
    if (!open) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  if (isCompact) {
    return createPortal(
      <div
        className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-5 bg-[#1C2B4F]/45 overflow-auto overscroll-contain no-print"
        style={{ WebkitOverflowScrolling: 'touch' }}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className={`w-full ${maxWidth} bg-white border border-[#DFD9C8] rounded-[24px] shadow-[0_24px_60px_-12px_rgba(28,43,79,0.28)] animate-modal-in my-auto max-h-[92dvh] flex flex-col overflow-hidden`}
        >
          <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 sm:py-5 border-b border-[#DFD9C8] bg-[#FAF8F2] shrink-0">
            <div className="min-w-0">
              <h3 className="font-mitr font-semibold text-base sm:text-lg text-[#1C2B4F]">{title}</h3>
              {subtitle && <p className="text-xs text-[#515D7D] mt-0.5">{subtitle}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-w-[40px] min-h-[40px] rounded-xl bg-white hover:bg-[#F3F0E6] border border-[#DFD9C8] flex items-center justify-center text-[#515D7D] hover:text-[#1C2B4F] transition-colors cursor-pointer shrink-0"
              aria-label="ปิดหน้าต่าง"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div
            className="p-4 sm:p-6 overflow-auto overscroll-contain flex-1"
            style={{ WebkitOverflowScrolling: 'touch' }}
          >
            {children}
          </div>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[80] w-screen h-[100dvh] flex flex-col bg-[#F3F0E6] overflow-hidden animate-modal-in no-print"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 lg:px-8 py-3.5 sm:py-4 border-b border-[#DFD9C8] bg-[#FAF8F2] shrink-0">
        <div className="min-w-0 flex-1">
          <h3 className="font-mitr font-semibold text-base sm:text-xl text-[#1C2B4F] leading-snug break-words">
            {title}
          </h3>
          {subtitle && (
            <p className="text-xs sm:text-sm text-[#515D7D] mt-0.5 leading-snug break-words">
              {subtitle}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-3 sm:px-4 py-2 rounded-xl bg-white hover:bg-[#F3F0E6] border border-[#DFD9C8] text-xs sm:text-sm font-mitr font-medium text-[#515D7D] hover:text-[#1C2B4F] transition-colors cursor-pointer shrink-0"
          aria-label="ปิดหน้าต่าง"
        >
          <X className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">ปิดหน้าต่าง</span>
        </button>
      </div>
      <div
        className="flex-1 min-h-0 w-full overflow-x-auto overflow-y-auto overscroll-contain px-3 py-4 sm:px-6 sm:py-6 lg:px-10 lg:py-8"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <div className="w-full min-w-0 bg-white border border-[#DFD9C8] rounded-[20px] p-4 sm:p-6 lg:p-8 shadow-[0_8px_24px_-12px_rgba(28,43,79,0.08)]">
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}

export function ConfirmationModal({
  open,
  onClose,
  onConfirm,
  title = 'ยืนยันการดำเนินการ',
  message,
  confirmLabel = 'ยืนยันการลบ',
  tone = 'danger',
  loading = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title?: string;
  message: string;
  confirmLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  loading?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth="max-w-md" size="compact">
      <div className="space-y-5">
        <div className="flex items-start gap-3.5">
          <div
            className={`w-11 h-11 rounded-2xl flex items-center justify-center text-white shrink-0 ${
              tone === 'danger' ? 'grad-pink' : tone === 'warning' ? 'grad-orange' : 'grad-blue'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <p className="text-sm text-[#1C2B4F] leading-relaxed pt-1">{message}</p>
        </div>
        <div className="flex flex-wrap-reverse sm:flex-nowrap items-center justify-end gap-2.5 sm:gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="btn-pastel btn-secondary min-h-[44px] px-4 py-2.5 text-sm w-full sm:w-auto"
          >
            ยกเลิก
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className={`btn-pastel min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto ${
              tone === 'danger' ? 'btn-danger' : tone === 'warning' ? 'btn-warning' : 'btn-primary'
            }`}
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function StatusIndicator({ status }: { status: string }) {
  if (status === 'เสร็จสิ้น' || status === 'ผ่านการตรวจสอบ' || status === 'เบิกจ่ายแล้ว' || status === 'อนุมัติแล้ว' || status === 'active') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E7E62]">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>{status === 'active' ? 'ใช้งานปกติ' : status}</span>
      </span>
    );
  }
  if (status === 'กำลังดำเนินงาน' || status === 'รอตรวจสอบ' || status === 'รออนุมัติ' || status === 'เสนอรายงาน') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1C2B4F]">
        <Clock className="w-3.5 h-3.5 shrink-0 text-[#F26B1D]" />
        <span>{status}</span>
      </span>
    );
  }
  if (status === 'ขอให้แก้ไข' || status === 'ล่าช้า' || status === 'ระงับ/ชะลอ' || status === 'inactive') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#C83E2B]">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>{status === 'inactive' ? 'ปิดใช้งาน' : status}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#515D7D]">
      <PauseCircle className="w-3.5 h-3.5 shrink-0" />
      <span>{status || '-'}</span>
    </span>
  );
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  onPageChange: (p: number) => void;
}) {
  if (totalItems === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#DFD9C8] mt-4">
      <p className="text-xs text-[#515D7D] tabular-nums">
        แสดงหน้า {page} จาก {totalPages} (ทั้งหมด {totalItems.toLocaleString('th-TH')} รายการ)
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page <= 1}
          className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          ก่อนหน้า
        </button>
        <button
          type="button"
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          disabled={page >= totalPages}
          className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
        >
          ถัดไป
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

const processedLogoCache = new Map<string, string>();

function stripWhiteBorderBackground(img: HTMLImageElement): string | null {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return null;
  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, cw, ch);

  const imageData = ctx.getImageData(0, 0, cw, ch);
  const d = imageData.data;
  const total = cw * ch;

  const isNearWhite = (idx: number): boolean => {
    const p = idx * 4;
    const a = d[p + 3];
    if (a < 30) return true;
    const r = d[p];
    const g = d[p + 1];
    const b = d[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    return minC >= 224 && maxC - minC <= 34;
  };

  // Check if any border corner/edge is near-white; if already transparent edges, keep crisp
  let hasOpaqueWhiteBorder = false;
  for (let x = 0; x < cw; x += 2) {
    const topP = x * 4;
    const botP = ((ch - 1) * cw + x) * 4;
    if ((d[topP + 3] > 200 && isNearWhite(x)) || (d[botP + 3] > 200 && isNearWhite((ch - 1) * cw + x))) {
      hasOpaqueWhiteBorder = true;
      break;
    }
  }
  if (!hasOpaqueWhiteBorder) return null;

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueue = (idx: number) => {
    if (!visited[idx] && isNearWhite(idx)) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < cw; x++) {
    enqueue(x);
    enqueue((ch - 1) * cw + x);
  }
  for (let y = 0; y < ch; y++) {
    enqueue(y * cw);
    enqueue(y * cw + (cw - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const p = idx * 4;
    d[p + 3] = 0;

    const x = idx % cw;
    const y = (idx - x) / cw;
    if (x > 0) enqueue(idx - 1);
    if (x + 1 < cw) enqueue(idx + 1);
    if (y > 0) enqueue(idx - cw);
    if (y + 1 < ch) enqueue(idx + cw);
  }

  // Softly feather 1px light fringe touching cleared background pixels
  for (let idx = 0; idx < total; idx++) {
    if (visited[idx]) continue;
    const p = idx * 4;
    if (d[p + 3] === 0) continue;
    const x = idx % cw;
    const y = (idx - x) / cw;
    const touchesCleared =
      (x > 0 && visited[idx - 1]) ||
      (x + 1 < cw && visited[idx + 1]) ||
      (y > 0 && visited[idx - cw]) ||
      (y + 1 < ch && visited[idx + cw]);
    if (touchesCleared) {
      const lum = (d[p] + d[p + 1] + d[p + 2]) / 3;
      if (lum > 185) {
        d[p + 3] = Math.round(d[p + 3] * Math.max(0.12, (255 - lum) / 70));
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

const LOGO_STORAGE_PREFIX = 'pms:logo:';

function readCachedLogo(src: string): string | undefined {
  const mem = processedLogoCache.get(src);
  if (mem) return mem;
  if (typeof window === 'undefined' || !src) return undefined;
  const key = `${LOGO_STORAGE_PREFIX}${src}`;
  try {
    const stored = window.localStorage.getItem(key) || window.sessionStorage.getItem(key);
    if (stored) {
      processedLogoCache.set(src, stored);
      return stored;
    }
  } catch {
    // ignore storage access issues
  }
  return undefined;
}

export function TransparentLogo({
  src,
  alt,
  className = 'w-10 h-10 object-contain',
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [resolvedSrc, setResolvedSrc] = React.useState<string>(() => readCachedLogo(src) || src);

  useEffect(() => {
    if (!src) return;
    const cached = readCachedLogo(src);
    if (cached) {
      setResolvedSrc(cached);
      return;
    }
    setResolvedSrc(src);

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (cancelled) return;
      try {
        const cleaned = stripWhiteBorderBackground(img);
        if (cleaned) {
          if (processedLogoCache.size > 40) processedLogoCache.clear();
          processedLogoCache.set(src, cleaned);
          if (cleaned.length < 180000 && typeof window !== 'undefined') {
            const key = `${LOGO_STORAGE_PREFIX}${src}`;
            try {
              window.localStorage.setItem(key, cleaned);
            } catch {
              try {
                window.sessionStorage.setItem(key, cleaned);
              } catch {
                // ignore storage quota
              }
            }
          }
          setResolvedSrc(cleaned);
        } else {
          processedLogoCache.set(src, src);
        }
      } catch {
        // Cross-origin image cannot read pixel data; fall back to raw src cleanly
      }
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      className={`bg-transparent select-none ${className}`}
    />
  );
}

