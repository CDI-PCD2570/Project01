import React, { useEffect } from 'react';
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
  size,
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
  const isCompact = size === 'compact' || (size !== 'full' && maxWidth === 'max-w-md');

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  if (isCompact) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#1C2B4F]/45 overflow-y-auto overscroll-contain no-print"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className={`w-full ${maxWidth} bg-white border border-[#DFD9C8] rounded-[24px] shadow-[0_24px_60px_-12px_rgba(28,43,79,0.28)] animate-modal-in my-auto max-h-[92vh] flex flex-col`}
        >
          <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[#DFD9C8] bg-[#FAF8F2] rounded-t-[24px] shrink-0">
            <div>
              <h3 className="font-mitr font-semibold text-lg text-[#1C2B4F]">{title}</h3>
              {subtitle && <p className="text-xs text-[#515D7D] mt-0.5">{subtitle}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 rounded-xl bg-white hover:bg-[#F3F0E6] border border-[#DFD9C8] flex items-center justify-center text-[#515D7D] hover:text-[#1C2B4F] transition-colors cursor-pointer shrink-0"
              aria-label="ปิดหน้าต่าง"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-6 overflow-y-auto overscroll-contain flex-1">{children}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#1C2B4F]/45 sm:p-2 no-print"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full h-full bg-white border border-[#DFD9C8] sm:rounded-[20px] shadow-[0_24px_60px_-12px_rgba(28,43,79,0.28)] animate-modal-in flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-4 sm:px-8 py-4 border-b border-[#DFD9C8] bg-[#FAF8F2] shrink-0">
          <div className="min-w-0">
            <h3 className="font-mitr font-semibold text-lg sm:text-xl text-[#1C2B4F] truncate">{title}</h3>
            {subtitle && <p className="text-xs sm:text-sm text-[#515D7D] mt-0.5 truncate">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-[#F3F0E6] border border-[#DFD9C8] text-xs sm:text-sm font-mitr font-medium text-[#515D7D] hover:text-[#1C2B4F] transition-colors cursor-pointer shrink-0"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="w-4 h-4" />
            <span className="hidden sm:inline">ปิดหน้าต่าง</span>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-8 py-5 sm:py-6">
          <div className="w-full">{children}</div>
        </div>
      </div>
    </div>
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
    <Modal open={open} onClose={onClose} title={title} maxWidth="max-w-md">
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
        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
          >
            ยกเลิก
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className={`btn-pastel px-5 py-2.5 text-sm ${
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
