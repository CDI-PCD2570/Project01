import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Link2,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatCurrency } from '../lib/api';
import type {
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
  PublicSettings,
} from '../types';

export type ExternalApprovalOption =
  | 'ยังไม่ขออนุมัติ'
  | 'อยู่ระหว่างขอดำฯ'
  | 'อนุมัติดำเนินงานแล้ว';

const EXTERNAL_APPROVAL_CHOICES: {
  value: ExternalApprovalOption;
  label: string;
  hint: string;
}[] = [
  { value: 'ยังไม่ขออนุมัติ', label: 'ยังไม่ขออนุมัติ', hint: 'ยังไม่ได้ยื่นขออนุมัติ' },
  { value: 'อยู่ระหว่างขอดำฯ', label: 'อยู่ระหว่างขอดำฯ', hint: 'เสนอขออนุมัติดำเนินงาน' },
  { value: 'อนุมัติดำเนินงานแล้ว', label: 'อนุมัติดำเนินงานแล้ว', hint: 'ได้รับอนุมัติเรียบร้อย' },
];

const CHECKLIST_ITEMS: {
  key:
    | 'isLoan'
    | 'isProcurement'
    | 'isHiredOperation'
    | 'isActivityCompleted'
    | 'refundRemaining'
    | 'refundBudget'
    | 'recordedInBpm';
  colLabel: string;
  label: string;
  description: string;
}[] = [
  { key: 'isLoan', colLabel: 'Col Z', label: 'ยืมเงิน', description: 'จัดทำสัญญายืมเงินโครงการแล้ว' },
  { key: 'isProcurement', colLabel: 'Col AA', label: 'จัดซื้อ/จัดจ้าง', description: 'ดำเนินการจัดซื้อหรือจัดจ้างแล้ว' },
  { key: 'isHiredOperation', colLabel: 'Col AB', label: 'จ้างดำเนินงาน', description: 'ดำเนินการจ้างเหมา/จัดจ้างดำเนินงานแล้ว' },
  { key: 'isActivityCompleted', colLabel: 'Col AC', label: 'ดำเนินกิจกรรมแล้ว', description: 'จัดกิจกรรม/อบรมเสร็จสิ้นตามแผนแล้ว' },
  { key: 'refundRemaining', colLabel: 'Col AD', label: 'คืนเงิน (เหลือจ่าย)', description: 'ส่งคืนเงินเหลือจ่ายเรียบร้อยแล้ว' },
  { key: 'refundBudget', colLabel: 'Col AE', label: 'คืนเงิน (งบประมาณ)', description: 'ส่งคืนงบประมาณโครงการแล้ว' },
  {
    key: 'recordedInBpm',
    colLabel: 'Col AF',
    label: 'บันทึกผลการดำเนินงานในระบบ BPM',
    description: 'บันทึกผลและหลักฐานลงระบบ BPM เรียบร้อยแล้ว',
  },
];

const WEB_APP_URL_STORAGE_KEY = 'pms:external-gas-webapp-url';

function mapInternalApprovalToExternal(status?: ProjectStatusApproval): ExternalApprovalOption {
  if (status === 'อนุมัติแล้ว') return 'อนุมัติดำเนินงานแล้ว';
  if (status === 'รออนุมัติ') return 'อยู่ระหว่างขอดำฯ';
  return 'ยังไม่ขออนุมัติ';
}

function mapExternalApprovalToInternal(status: ExternalApprovalOption): ProjectStatusApproval {
  if (status === 'อนุมัติดำเนินงานแล้ว') return 'อนุมัติแล้ว';
  if (status === 'อยู่ระหว่างขอดำฯ') return 'รออนุมัติ';
  return 'ยังไม่ขออนุมัติ';
}

function isoToThaiShortDate(iso?: string): string {
  const raw = String(iso || '').trim();
  if (!raw) return '';
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(raw)) return raw;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return raw;
  const yearCe = Number(m[1]);
  const beShort = String((yearCe + 543) % 100).padStart(2, '0');
  return `${m[3]}/${m[2]}/${beShort}`;
}

function thaiShortDateToIso(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const m = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) return '';
  const dd = m[1].padStart(2, '0');
  const mm = m[2].padStart(2, '0');
  let yy = Number(m[3]);
  if (yy < 100) yy = 2500 + yy - 543;
  else if (yy >= 2400) yy -= 543;
  return `${String(yy).padStart(4, '0')}-${mm}-${dd}`;
}

function isValidThaiShortDateInput(raw: string): boolean {
  const text = String(raw || '').trim();
  if (!text) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return true;
  const m = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) return false;
  const day = Number(m[1]);
  const month = Number(m[2]);
  let year = Number(m[3]);
  if (year < 100) year = 2500 + year - 543;
  else if (year >= 2400) year -= 543;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function isValidGoogleWebAppUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'script.google.com' || parsed.hostname === 'script.googleusercontent.com')
    );
  } catch {
    return false;
  }
}

export interface ExternalUpdateTargetSelection {
  statusId: string;
  subActivityId?: string;
}

interface ExternalStatusUpdateModalProps {
  open: boolean;
  onClose: () => void;
  items: ProjectStatusRecord[];
  initialTarget: ExternalUpdateTargetSelection | null;
  settings: PublicSettings;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
  onUpdated: (updatedItem: ProjectStatusRecord) => Promise<void> | void;
}

export function ExternalStatusUpdateModal({
  open,
  onClose,
  items,
  initialTarget,
  settings,
  notify,
  onUpdated,
}: ExternalStatusUpdateModalProps) {
  const targetOptions = useMemo(() => {
    const list: {
      value: string;
      statusId: string;
      subActivityId: string;
      label: string;
      parent: ProjectStatusRecord;
      sub?: ProjectStatusSubActivity;
    }[] = [];

    items.forEach((row, idx) => {
      const orderNum = row.itemOrder || idx + 1;
      list.push({
        value: row.statusId,
        statusId: row.statusId,
        subActivityId: '',
        label: `${orderNum}. ${row.planProjectActivity}`,
        parent: row,
      });
      (row.subActivities || []).forEach((sub, subIdx) => {
        list.push({
          value: `${row.statusId}::${sub.subActivityId}`,
          statusId: row.statusId,
          subActivityId: sub.subActivityId,
          label: `   ↳ ${orderNum}.${subIdx + 1} ${sub.name}`,
          parent: row,
          sub,
        });
      });
    });

    return list;
  }, [items]);

  const [selectedValue, setSelectedValue] = useState('');
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);

  const [approvalStatus, setApprovalStatus] = useState<ExternalApprovalOption>('ยังไม่ขออนุมัติ');
  const [approvalDateText, setApprovalDateText] = useState('');
  const [isLoan, setIsLoan] = useState(false);
  const [isProcurement, setIsProcurement] = useState(false);
  const [isHiredOperation, setIsHiredOperation] = useState(false);
  const [isActivityCompleted, setIsActivityCompleted] = useState(false);
  const [refundRemaining, setRefundRemaining] = useState(false);
  const [refundBudget, setRefundBudget] = useState(false);
  const [recordedInBpm, setRecordedInBpm] = useState(false);
  const [notes, setNotes] = useState('');

  const [showWebAppConfig, setShowWebAppConfig] = useState(false);
  const [webAppUrl, setWebAppUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setPasscode('');

    let savedUrl = settings.externalUpdateWebAppUrl || '';
    if (!savedUrl && typeof window !== 'undefined') {
      try {
        savedUrl = window.localStorage.getItem(WEB_APP_URL_STORAGE_KEY) || '';
      } catch {
        savedUrl = '';
      }
    }
    setWebAppUrl(savedUrl);

    if (initialTarget?.statusId) {
      const key = initialTarget.subActivityId
        ? `${initialTarget.statusId}::${initialTarget.subActivityId}`
        : initialTarget.statusId;
      const found = targetOptions.find((o) => o.value === key) || targetOptions.find((o) => o.statusId === initialTarget.statusId);
      if (found) {
        setSelectedValue(found.value);
        return;
      }
    }
    if (targetOptions.length > 0) {
      setSelectedValue(targetOptions[0].value);
    } else {
      setSelectedValue('');
    }
  }, [open, initialTarget, targetOptions, settings.externalUpdateWebAppUrl]);

  const activeTarget = useMemo(
    () => targetOptions.find((o) => o.value === selectedValue) || null,
    [targetOptions, selectedValue]
  );

  // Sync form fields whenever the selected project / sub-activity changes
  useEffect(() => {
    if (!open || !activeTarget) return;
    setErrorMsg('');
    if (activeTarget.sub) {
      const s = activeTarget.sub;
      setApprovalStatus(mapInternalApprovalToExternal(s.approvalStatus || activeTarget.parent.approvalStatus));
      setApprovalDateText(isoToThaiShortDate(s.approvalDate || ''));
      setIsLoan(Boolean(s.isLoan));
      setIsProcurement(Boolean(s.isProcurement));
      setIsHiredOperation(Boolean(s.isHiredOperation));
      setIsActivityCompleted(Boolean(s.isCompleted));
      setRefundRemaining(Boolean(s.refundRemaining));
      setRefundBudget(Boolean(s.refundBudget));
      setRecordedInBpm(Boolean(s.recordedInBpm));
      setNotes(s.notes || '');
    } else {
      const p = activeTarget.parent;
      setApprovalStatus(mapInternalApprovalToExternal(p.approvalStatus));
      setApprovalDateText(isoToThaiShortDate(p.approvalDate));
      setIsLoan(Boolean(p.isLoan));
      setIsProcurement(Boolean(p.isProcurement));
      setIsHiredOperation(Boolean(p.isHiredOperation));
      setIsActivityCompleted(Boolean(p.isActivityCompleted));
      setRefundRemaining(Boolean(p.refundRemaining));
      setRefundBudget(Boolean(p.refundBudget));
      setRecordedInBpm(Boolean(p.recordedInBpm));
      setNotes(p.notes || '');
    }
  }, [open, activeTarget]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose, submitting]);

  if (!open || typeof document === 'undefined') return null;

  const toggleValues: Record<(typeof CHECKLIST_ITEMS)[number]['key'], boolean> = {
    isLoan,
    isProcurement,
    isHiredOperation,
    isActivityCompleted,
    refundRemaining,
    refundBudget,
    recordedInBpm,
  };

  const handleToggleChange = (key: (typeof CHECKLIST_ITEMS)[number]['key'], next: boolean) => {
    switch (key) {
      case 'isLoan':
        setIsLoan(next);
        break;
      case 'isProcurement':
        setIsProcurement(next);
        break;
      case 'isHiredOperation':
        setIsHiredOperation(next);
        break;
      case 'isActivityCompleted':
        setIsActivityCompleted(next);
        break;
      case 'refundRemaining':
        setRefundRemaining(next);
        break;
      case 'refundBudget':
        setRefundBudget(next);
        break;
      case 'recordedInBpm':
        setRecordedInBpm(next);
        break;
    }
  };

  const readOnlySummary = activeTarget
    ? activeTarget.sub
      ? {
          kindLabel: `กิจกรรมย่อยภายใต้โครงการ: ${activeTarget.parent.planProjectActivity}`,
          isSub: true,
          title: activeTarget.sub.name,
          unit: activeTarget.sub.unit || activeTarget.parent.unit || '-',
          target: activeTarget.sub.target || '-',
          budget: Number(activeTarget.sub.budget || 0),
          implementingUnit: activeTarget.sub.implementingUnit || activeTarget.parent.implementingUnit || '-',
        }
      : {
          kindLabel: `โครงการหลัก · ปีงบประมาณ ${activeTarget.parent.fiscalYear || '-'}`,
          isSub: false,
          title: activeTarget.parent.planProjectActivity,
          unit: activeTarget.parent.unit || '-',
          target: activeTarget.parent.target || '-',
          budget: Number(activeTarget.parent.budget || 0),
          implementingUnit: activeTarget.parent.implementingUnit || '-',
        }
    : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!activeTarget) {
      setErrorMsg('กรุณาเลือกโครงการหรือกิจกรรมย่อยที่ต้องการอัปเดต');
      return;
    }

    const trimmedPin = passcode.trim();
    if (!trimmedPin) {
      setErrorMsg('กรุณากรอกรหัสยืนยันการแก้ไข (Passcode / PIN) ก่อนกดบันทึก');
      notify('warning', 'กรุณากรอก Passcode / PIN', 'บังคับกรอกรหัสยืนยันการแก้ไขก่อนบันทึกข้อมูล');
      return;
    }

    const trimmedDate = approvalDateText.trim();
    if (trimmedDate && !isValidThaiShortDateInput(trimmedDate)) {
      setErrorMsg('รูปแบบวันที่อนุมัติดำเนินงานไม่ถูกต้อง กรุณาใช้รูปแบบ วว/ดด/ปป เช่น 10/10/69');
      return;
    }

    const trimmedWebAppUrl = webAppUrl.trim();
    if (trimmedWebAppUrl && !isValidGoogleWebAppUrl(trimmedWebAppUrl)) {
      setErrorMsg('Web App URL ต้องขึ้นต้นด้วย https://script.google.com/ เท่านั้น');
      return;
    }

    if (typeof window !== 'undefined') {
      try {
        if (trimmedWebAppUrl) {
          window.localStorage.setItem(WEB_APP_URL_STORAGE_KEY, trimmedWebAppUrl);
        } else {
          window.localStorage.removeItem(WEB_APP_URL_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }

    const payload = {
      action: 'externalStatusUpdate',
      statusId: activeTarget.statusId,
      linkedProjectId: activeTarget.parent.linkedProjectId || '',
      subActivityId: activeTarget.subActivityId || '',
      projectName: activeTarget.parent.planProjectActivity,
      subActivityName: activeTarget.sub?.name || '',
      passcode: trimmedPin,
      approvalDate: trimmedDate,
      approvalDateIso: thaiShortDateToIso(trimmedDate),
      approvalStatus,
      normalizedApprovalStatus: mapExternalApprovalToInternal(approvalStatus),
      isLoan,
      isProcurement,
      isHiredOperation,
      isActivityCompleted,
      refundRemaining,
      refundBudget,
      recordedInBpm,
      notes: notes.trim(),
    };

    setSubmitting(true);
    try {
      // Primary POST using Content-Type: text/plain;charset=utf-8 to avoid CORS preflight
      const resp = await fetch('/api/project-statuses/external-update', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(payload),
      });

      const json = (await resp.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        data?: { item?: ProjectStatusRecord; googleSynced?: boolean };
      } | null;

      if (!resp.ok || !json?.success || !json.data?.item) {
        const msg = json?.message || 'ไม่สามารถบันทึกการอัปเดตสถานะได้';
        setErrorMsg(msg);
        notify('error', resp.status === 401 ? 'รหัสยืนยันไม่ถูกต้อง' : 'บันทึกไม่สำเร็จ', msg);
        return;
      }

      // Optional external Google Apps Script Web App POST (text/plain avoids CORS OPTIONS preflight)
      let externalGasNote = '';
      if (trimmedWebAppUrl) {
        try {
          const gasResp = await fetch(trimmedWebAppUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'text/plain;charset=utf-8',
            },
            body: JSON.stringify(payload),
          });
          const gasJson = (await gasResp.json().catch(() => null)) as {
            success?: boolean;
            message?: string;
          } | null;
          if (gasJson && gasJson.success === false) {
            externalGasNote = gasJson.message
              ? ` (หมายเหตุ Web App ภายนอก: ${gasJson.message})`
              : ' (บันทึกในระบบหลักแล้ว แต่ Web App ภายนอกไม่พบแถวที่ตรงกัน)';
          } else {
            externalGasNote = ' และส่งข้อมูลไปยัง Web App URL ภายนอกแล้ว';
          }
        } catch {
          externalGasNote = ' (บันทึกในระบบหลักแล้ว แต่ไม่สามารถติดต่อ Web App URL ภายนอกได้)';
        }
      }

      await onUpdated(json.data.item);
      notify(
        'success',
        'อัปเดตสถานะโครงการสำเร็จ',
        `${json.message || 'บันทึกข้อมูลคอลัมน์ X–AG เรียบร้อยแล้ว'}${externalGasNote}`
      );
      onClose();
    } catch {
      const msg = 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อบันทึกข้อมูลได้ กรุณาลองใหม่อีกครั้ง';
      setErrorMsg(msg);
      notify('error', 'เกิดข้อผิดพลาดในการเชื่อมต่อ', msg);
    } finally {
      setSubmitting(false);
    }
  };

  const completedChecklistCount = CHECKLIST_ITEMS.filter((c) => toggleValues[c.key]).length;

  return createPortal(
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center p-3 sm:p-5 bg-[#1E3A8A]/40 backdrop-blur-md overflow-y-auto overscroll-contain no-print"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="อัปเดตสถานะโครงการ (สำหรับผู้รับผิดชอบ/บุคคลภายนอก)"
    >
      <div className="w-full max-w-3xl my-auto rounded-[28px] bg-[#FAF8F5]/95 backdrop-blur-2xl border border-white/80 shadow-[0_28px_80px_-15px_rgba(30,58,138,0.35)] overflow-hidden flex flex-col max-h-[94dvh] animate-modal-in">
        {/* Executive Indigo Glass Header */}
        <div className="relative px-5 sm:px-7 py-4 sm:py-5 bg-gradient-to-r from-[#1E3A8A] via-[#1E40AF] to-[#2563EB] text-white shrink-0">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-white/15 backdrop-blur-md border border-white/25 flex items-center justify-center shrink-0 shadow-inner">
                <Edit3 className="w-5 h-5 text-white" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-mitr font-semibold text-base sm:text-lg leading-snug">
                    อัปเดตสถานะโครงการ
                  </h3>
                  <span className="px-2.5 py-0.5 rounded-full bg-white/15 border border-white/25 text-[11px] font-medium text-white/95">
                    สำหรับผู้รับผิดชอบ / บุคคลภายนอก
                  </span>
                </div>
                <p className="text-xs text-blue-100 mt-1">
                  บันทึกข้อมูลความคืบหน้าและสถานะการเบิกจ่าย (Google Sheets คอลัมน์ X – AG) พร้อมอัปเดตตารางทันที
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 border border-white/25 flex items-center justify-center text-white transition-colors cursor-pointer shrink-0 disabled:opacity-50"
              aria-label="ปิดหน้าต่าง"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-5">
          {/* Target Selector */}
          <div className="rounded-2xl bg-white/85 backdrop-blur-md border border-[#1E3A8A]/12 p-4 shadow-[0_8px_24px_-12px_rgba(30,58,138,0.1)] space-y-2">
            <label className="block text-xs font-mitr font-medium text-[#1E3A8A]">
              เลือกรายการโครงการ / กิจกรรมย่อยที่ต้องการรายงานผล
            </label>
            <div className="relative">
              <select
                value={selectedValue}
                onChange={(e) => setSelectedValue(e.target.value)}
                disabled={submitting || targetOptions.length === 0}
                className="w-full appearance-none pl-3.5 pr-9 py-2.5 rounded-xl border border-[#1E3A8A]/20 bg-[#FAF8F5] text-xs sm:text-sm font-medium text-[#1E3A8A] focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/20 cursor-pointer"
              >
                {targetOptions.length === 0 ? (
                  <option value="">ไม่พบรายการโครงการในตาราง</option>
                ) : (
                  targetOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))
                )}
              </select>
              <ChevronDown className="w-4 h-4 text-[#1E3A8A] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          {/* Read-only Summary Panel */}
          {readOnlySummary && (
            <div className="rounded-2xl bg-gradient-to-br from-white/95 to-[#EFF6FF]/70 backdrop-blur-md border border-[#2563EB]/20 p-4 sm:p-5 shadow-[0_12px_30px_-14px_rgba(30,58,138,0.18)] space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                      readOnlySummary.isSub
                        ? 'bg-[#2563EB]/10 text-[#1E3A8A] border border-[#2563EB]/25'
                        : 'bg-[#1E3A8A] text-white'
                    }`}
                  >
                    <ShieldCheck className="w-3 h-3" />
                    {readOnlySummary.isSub ? 'ข้อมูลกิจกรรมย่อย (Read-only)' : 'ข้อมูลโครงการหลัก (Read-only)'}
                  </span>
                  {readOnlySummary.isSub && (
                    <p className="text-[11px] text-[#475569] mt-1.5 leading-snug">
                      {readOnlySummary.kindLabel}
                    </p>
                  )}
                  <h4 className="font-mitr font-semibold text-sm sm:text-base text-[#1E3A8A] mt-1 leading-snug">
                    {readOnlySummary.title}
                  </h4>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                <div className="rounded-xl bg-[#FAF8F5]/90 border border-[#1E3A8A]/10 px-3 py-2">
                  <span className="block text-[10px] text-[#64748B]">หน่วยนับ</span>
                  <span className="block text-xs sm:text-sm font-medium text-[#1E3A8A] mt-0.5 break-words">
                    {readOnlySummary.unit}
                  </span>
                </div>
                <div className="rounded-xl bg-[#FAF8F5]/90 border border-[#1E3A8A]/10 px-3 py-2">
                  <span className="block text-[10px] text-[#64748B]">เป้าหมาย</span>
                  <span className="block text-xs sm:text-sm font-medium text-[#1E3A8A] mt-0.5 break-words">
                    {readOnlySummary.target}
                  </span>
                </div>
                <div className="rounded-xl bg-[#FAF8F5]/90 border border-[#1E3A8A]/10 px-3 py-2">
                  <span className="block text-[10px] text-[#64748B]">งบประมาณ</span>
                  <span className="block text-xs sm:text-sm font-semibold text-[#2563EB] mt-0.5">
                    {formatCurrency(readOnlySummary.budget)} บ.
                  </span>
                </div>
                <div className="rounded-xl bg-[#FAF8F5]/90 border border-[#1E3A8A]/10 px-3 py-2">
                  <span className="block text-[10px] text-[#64748B]">หน่วยดำเนินการ</span>
                  <span className="block text-xs sm:text-sm font-medium text-[#1E3A8A] mt-0.5 break-words">
                    {readOnlySummary.implementingUnit}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Mandatory Passcode / PIN */}
          <div className="rounded-2xl bg-white/90 backdrop-blur-md border border-[#1E3A8A]/15 p-4 shadow-[0_8px_24px_-12px_rgba(30,58,138,0.12)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-mitr font-medium text-[#1E3A8A]">
                <KeyRound className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>
                  รหัสยืนยันการแก้ไข (Passcode / PIN) <span className="text-[#DC2626]">*</span>
                </span>
              </label>
              <span className="text-[11px] text-[#64748B]">จำเป็นต้องกรอกก่อนกดบันทึก</span>
            </div>
            <div className="relative">
              <input
                type={showPasscode ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => {
                  setPasscode(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="กรอกรหัส Passcode / PIN สำหรับผู้รับผิดชอบโครงการ"
                autoComplete="off"
                className="w-full pl-3.5 pr-10 py-2.5 rounded-xl border border-[#1E3A8A]/20 bg-[#FAF8F5] text-sm text-[#1E3A8A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/20"
              />
              <button
                type="button"
                onClick={() => setShowPasscode((prev) => !prev)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#64748B] hover:text-[#1E3A8A] cursor-pointer"
                aria-label={showPasscode ? 'ซ่อนรหัสยืนยัน' : 'แสดงรหัสยืนยัน'}
              >
                {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Inline Error Banner */}
          {errorMsg && (
            <div className="rounded-xl border border-[#DC2626]/30 bg-[#FEF2F2] px-4 py-3 flex items-start gap-2.5 text-xs text-[#991B1B]">
              <AlertCircle className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />
              <span className="leading-relaxed font-medium">{errorMsg}</span>
            </div>
          )}

          {/* Columns X & Y: Approval Status + Date */}
          <div className="rounded-2xl bg-white/85 backdrop-blur-md border border-[#1E3A8A]/12 p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-[#1E3A8A]/10 pb-2.5">
              <h5 className="font-mitr font-medium text-sm text-[#1E3A8A]">
                1. สถานะและวันที่อนุมัติดำเนินงาน (คอลัมน์ X – Y)
              </h5>
              <span className="text-[11px] text-[#64748B]">Col X – Col Y</span>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-2">
                สถานะการอนุมัติ (Col Y)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {EXTERNAL_APPROVAL_CHOICES.map((opt) => {
                  const active = approvalStatus === opt.value;
                  return (
                    <label
                      key={opt.value}
                      className={`relative flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                        active
                          ? 'bg-gradient-to-br from-[#1E3A8A] to-[#2563EB] text-white border-[#1E3A8A] shadow-[0_8px_18px_-6px_rgba(37,99,235,0.45)]'
                          : 'bg-[#FAF8F5] text-[#1E3A8A] border-[#1E3A8A]/15 hover:border-[#2563EB]/40'
                      }`}
                    >
                      <input
                        type="radio"
                        name="externalApprovalStatus"
                        value={opt.value}
                        checked={active}
                        onChange={() => setApprovalStatus(opt.value)}
                        className="sr-only"
                      />
                      <span
                        className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          active ? 'border-white bg-white/20' : 'border-[#94A3B8] bg-white'
                        }`}
                      >
                        {active && <span className="w-2 h-2 rounded-full bg-white" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block font-mitr font-medium text-xs sm:text-[13px] leading-tight">
                          {opt.label}
                        </span>
                        <span
                          className={`block text-[10px] mt-0.5 ${
                            active ? 'text-blue-100' : 'text-[#64748B]'
                          }`}
                        >
                          {opt.hint}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="block text-xs font-medium text-[#334155]">
                  วันที่อนุมัติดำเนินงาน (Col X · รูปแบบ วว/ดด/ปป เช่น 10/10/69)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    const dd = String(now.getDate()).padStart(2, '0');
                    const mm = String(now.getMonth() + 1).padStart(2, '0');
                    const yy = String((now.getFullYear() + 543) % 100).padStart(2, '0');
                    setApprovalDateText(`${dd}/${mm}/${yy}`);
                  }}
                  className="text-[11px] font-medium text-[#2563EB] hover:text-[#1E3A8A] hover:underline cursor-pointer"
                >
                  ใช้วันที่วันนี้
                </button>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Calendar className="w-4 h-4 text-[#2563EB] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={approvalDateText}
                    onChange={(e) => setApprovalDateText(e.target.value)}
                    placeholder="วว/ดด/ปป เช่น 10/10/69"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[#1E3A8A]/20 bg-[#FAF8F5] text-sm text-[#1E3A8A] tabular-nums focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <label
                  className="relative inline-flex items-center justify-center px-3 py-2.5 rounded-xl border border-[#1E3A8A]/20 bg-white hover:bg-[#EFF6FF] text-xs font-medium text-[#1E3A8A] cursor-pointer shrink-0 transition-colors"
                  title="เลือกจากปฏิทิน"
                >
                  <Calendar className="w-4 h-4 text-[#2563EB] mr-1.5" />
                  <span>ปฏิทิน</span>
                  <input
                    type="date"
                    value={thaiShortDateToIso(approvalDateText)}
                    onChange={(e) => setApprovalDateText(isoToThaiShortDate(e.target.value))}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                    aria-label="เลือกวันที่อนุมัติดำเนินงานจากปฏิทิน"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Columns Z - AF: 7 Interactive Toggle Switches */}
          <div className="rounded-2xl bg-white/85 backdrop-blur-md border border-[#1E3A8A]/12 p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 border-b border-[#1E3A8A]/10 pb-2.5">
              <h5 className="font-mitr font-medium text-sm text-[#1E3A8A]">
                2. ขั้นตอนการดำเนินงานและการเงิน (คอลัมน์ Z – AF)
              </h5>
              <span className="px-2.5 py-0.5 rounded-full bg-[#EFF6FF] text-[#1E3A8A] text-[11px] font-medium tabular-nums">
                ดำเนินการแล้ว {completedChecklistCount} / 7 รายการ
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {CHECKLIST_ITEMS.map((item, idx) => {
                const checked = toggleValues[item.key];
                const isBpm = item.key === 'recordedInBpm';
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    onClick={() => handleToggleChange(item.key, !checked)}
                    className={`flex items-center justify-between gap-3 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      isBpm ? 'sm:col-span-2' : ''
                    } ${
                      checked
                        ? 'bg-[#EFF6FF]/90 border-[#2563EB]/45 shadow-[0_6px_16px_-8px_rgba(37,99,235,0.35)]'
                        : 'bg-[#FAF8F5]/80 border-[#1E3A8A]/12 hover:border-[#2563EB]/30'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-white border border-[#1E3A8A]/15 text-[10px] font-semibold text-[#1E3A8A] tabular-nums">
                          {item.colLabel}
                        </span>
                        <span className="font-mitr font-medium text-xs sm:text-[13px] text-[#1E3A8A] truncate">
                          {idx + 1}. {item.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#64748B] mt-0.5 truncate">{item.description}</p>
                    </div>

                    <span
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                        checked ? 'bg-[#2563EB]' : 'bg-[#CBD5E1]'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          checked ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Column AG: Notes / Progress Details */}
          <div className="rounded-2xl bg-white/85 backdrop-blur-md border border-[#1E3A8A]/12 p-4 sm:p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-mitr font-medium text-[#1E3A8A]">
                <FileText className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>3. หมายเหตุ / รายละเอียดความคืบหน้า (คอลัมน์ AG)</span>
              </label>
              <span className="text-[11px] text-[#64748B]">Col AG</span>
            </div>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="บันทึกรายละเอียดความคืบหน้า เอกสารอ้างอิง การส่งคืนเงิน หรือปัญหาอุปสรรค..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#1E3A8A]/20 bg-[#FAF8F5] text-sm text-[#1E3A8A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          {/* Optional External Google Apps Script Web App URL */}
          <div className="rounded-2xl bg-white/75 border border-[#1E3A8A]/12 px-4 py-3">
            <button
              type="button"
              onClick={() => setShowWebAppConfig((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 text-xs font-medium text-[#475569] hover:text-[#1E3A8A] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>ตั้งค่า Google Apps Script Web App URL เพิ่มเติม (ถ้ามี)</span>
              </span>
              <span className="text-[11px] text-[#2563EB]">
                {showWebAppConfig ? 'ซ่อน' : webAppUrl ? 'ตั้งค่าไว้แล้ว' : 'ใช้ระบบหลักอัตโนมัติ'}
              </span>
            </button>
            {showWebAppConfig && (
              <div className="mt-2.5 space-y-1.5">
                <input
                  type="url"
                  value={webAppUrl}
                  onChange={(e) => setWebAppUrl(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec (เว้นว่างเพื่อใช้ฐานข้อมูลและชีตหลักของระบบ)"
                  className="w-full px-3 py-2 rounded-xl border border-[#1E3A8A]/20 bg-[#FAF8F5] text-xs text-[#1E3A8A] focus:outline-none focus:border-[#2563EB]"
                />
                <p className="text-[11px] text-[#64748B]">
                  ระบบจะส่งคำขอแบบ POST (Content-Type: text/plain;charset=utf-8) ไปยังฐานข้อมูลและ Google Sheet หลักทันที และหากระบุ Web App URL ด้านบน ระบบจะส่งต่อไปยังลิงก์ดังกล่าวด้วยโดยไม่ติด CORS Preflight
                </p>
              </div>
            )}
          </div>

          {/* Action Footer */}
          <div className="flex flex-wrap-reverse sm:flex-nowrap items-center justify-end gap-3 pt-2 border-t border-[#1E3A8A]/12">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl border border-[#1E3A8A]/20 bg-white hover:bg-[#F1F5F9] text-sm font-mitr font-medium text-[#334155] transition-colors cursor-pointer w-full sm:w-auto disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={submitting || !activeTarget}
              className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#1E3A8A] to-[#2563EB] hover:from-[#172E6E] hover:to-[#1D4ED8] text-white text-sm font-mitr font-medium shadow-[0_10px_24px_-6px_rgba(37,99,235,0.45)] transition-all cursor-pointer w-full sm:w-auto disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>กำลังบันทึกข้อมูล...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>บันทึกการอัปเดตสถานะ</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
