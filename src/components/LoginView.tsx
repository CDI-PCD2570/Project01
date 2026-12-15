import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Loader2, Lock } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { PublicSettings, UserRecord } from '../types';

interface PasscodeUnlockProps {
  sectionLabel?: string;
  cancelLabel?: string;
  onLoginSuccess: (user: UserRecord, settings: PublicSettings) => void;
  onCancel?: () => void;
  notify?: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}

export function PasscodeUnlockPanel({
  sectionLabel,
  cancelLabel = 'ยกเลิก',
  onLoginSuccess,
  onCancel,
  notify,
}: PasscodeUnlockProps) {
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed) {
      setError('กรุณากรอกรหัสผ่านเพื่อปลดล็อกสิทธิ์จัดการระบบ');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{
        token: string;
        user: UserRecord;
        settings: PublicSettings;
      }>('/api/access/unlock', {
        method: 'POST',
        body: JSON.stringify({ passcode: trimmed }),
      });

      if (!res.success || !res.data) {
        const msg = res.message || 'รหัสผ่านไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง';
        setError(msg);
        notify?.('error', 'ยืนยันรหัสผ่านไม่สำเร็จ', msg);
        return;
      }

      setAuthToken(res.data.token);
      setPasscode('');
      notify?.('success', 'ปลดล็อกสิทธิ์จัดการระบบแล้ว', 'สามารถเพิ่ม แก้ไข ลบข้อมูล และจัดการระบบได้ทันที');
      onLoginSuccess(res.data.user, res.data.settings);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-start gap-3 rounded-[16px] bg-[#FAF8F2] border border-[#DFD9C8] p-3.5">
        <div className="w-10 h-10 rounded-xl bg-[#1C2B4F] text-[#F26B1D] flex items-center justify-center shrink-0">
          <KeyRound className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <p className="font-mitr font-medium text-sm text-[#1C2B4F]">
            ยืนยันรหัสผ่าน{sectionLabel ? `เพื่อเข้าใช้งาน "${sectionLabel}"` : 'ผู้มีสิทธิ์จัดการระบบ'}
          </p>
          <p className="text-xs text-[#515D7D] mt-0.5 leading-relaxed">
            การดูรายงานและภาพรวมเปิดให้เข้าถึงได้ทันที แต่การเพิ่ม แก้ไข ลบข้อมูล หรือจัดการระบบ ต้องกรอกรหัสผ่านปลดล็อกก่อน
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-[#1C2B4F] mb-1.5">
          รหัสผ่านปลดล็อกสิทธิ์แก้ไขและจัดการระบบ
        </label>
        <div className="relative">
          <input
            type={showPasscode ? 'text' : 'password'}
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="กรอกรหัสผ่าน..."
            autoFocus
            className="w-full pl-3.5 pr-11 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none focus:border-[#1C2B4F]"
            required
          />
          <button
            type="button"
            onClick={() => setShowPasscode((v) => !v)}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#515D7D] hover:text-[#1C2B4F] cursor-pointer"
            aria-label={showPasscode ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
          >
            {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-2">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="btn-pastel btn-secondary px-4 py-2.5 text-xs w-full sm:w-auto"
          >
            {cancelLabel}
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="btn-pastel btn-primary px-5 py-2.5 text-xs w-full sm:w-auto justify-center"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
          {submitting ? 'กำลังตรวจสอบ...' : 'ปลดล็อกสิทธิ์เข้าใช้งาน'}
        </button>
      </div>
    </form>
  );
}

export function LoginView({
  sectionLabel,
  onLoginSuccess,
  onCancel,
  notify,
}: PasscodeUnlockProps) {
  return (
    <div className="pastel-card max-w-lg mx-auto my-6 p-6 sm:p-7 space-y-5 animate-modal-in">
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#DFD9C8]">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#F26B1D]/15 text-[#F26B1D] flex items-center justify-center">
            <Lock className="w-4.5 h-4.5" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-base text-[#1C2B4F]">
              ส่วนผู้ดูแลระบบ / เจ้าหน้าที่
            </h2>
            {sectionLabel && (
              <p className="text-xs text-[#515D7D]">{sectionLabel}</p>
            )}
          </div>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            กลับหน้าหลัก
          </button>
        )}
      </div>

      <PasscodeUnlockPanel
        sectionLabel={sectionLabel}
        cancelLabel="กลับหน้าหลัก"
        onLoginSuccess={onLoginSuccess}
        onCancel={onCancel}
        notify={notify}
      />
    </div>
  );
}
