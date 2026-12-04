import React, { useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { PublicSettings, UserRecord } from '../types';

export function PasscodeUnlockPanel({
  sectionLabel,
  heading,
  description,
  cancelLabel,
  onLoginSuccess,
  onCancel,
  notify,
}: {
  sectionLabel?: string;
  heading?: string;
  description?: string;
  cancelLabel?: string;
  onLoginSuccess: (user: UserRecord, settings: PublicSettings) => void | Promise<void>;
  onCancel?: () => void;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [passcode, setPasscode] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockError(null);
    if (!passcode.trim()) {
      const msg = 'กรุณากรอกรหัสผ่านเข้าใช้งาน';
      setUnlockError(msg);
      notify('warning', 'กรุณากรอกรหัสผ่าน', msg);
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        token?: string;
        user?: UserRecord;
        settings?: PublicSettings;
      }>('/api/access/unlock', {
        method: 'POST',
        body: JSON.stringify({ passcode: passcode.trim() }),
      });
      if (!res.success || !res.data?.token || !res.data.user || !res.data.settings) {
        const msg = res.message || 'รหัสผ่านไม่ถูกต้อง';
        setUnlockError(msg);
        notify('error', 'รหัสผ่านไม่ถูกต้อง', msg);
        return;
      }
      setAuthToken(res.data.token);
      notify('success', 'ยืนยันรหัสผ่านเรียบร้อย', `เปิดใช้งาน${sectionLabel ? `ส่วน${sectionLabel}` : 'ส่วนจัดการระบบ'}แล้ว`);
      await onLoginSuccess(res.data.user, res.data.settings);
    } catch {
      const msg = 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ได้';
      setUnlockError(msg);
      notify('error', 'เกิดข้อผิดพลาด', msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {unlockError && (
        <div className="rounded-[16px] border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <p className="font-semibold">รหัสผ่านไม่ถูกต้อง</p>
            <p className="mt-0.5">{unlockError}</p>
          </div>
        </div>
      )}

      <form onSubmit={handleUnlock} className="space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[#1C2B4F] flex items-center justify-center text-[#F3F0E6] shrink-0">
            <Lock className="w-5 h-5 text-[#F26B1D]" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-lg text-[#1C2B4F]">
              {heading ||
                (sectionLabel
                  ? `เข้าใช้งานส่วน${sectionLabel}`
                  : 'ยืนยันรหัสผ่านเพื่อแก้ไข เปลี่ยนแปลง หรือลบข้อมูล')}
            </h2>
            <p className="text-xs text-[#515D7D] mt-0.5 leading-relaxed">
              {description ||
                'การเพิ่ม แก้ไข เปลี่ยนแปลง ลบข้อมูล และเข้าถึงส่วนฝ่ายงาน ตั้งค่า & สำรองข้อมูล และ Audit Log ต้องระบุรหัสผ่านก่อนดำเนินการ'}
            </p>
          </div>
        </div>

        <div className="pt-1">
          <label className="block text-xs font-medium text-[#1C2B4F] mb-1.5">รหัสผ่านเข้าใช้งาน</label>
          <div className="relative">
            <input
              type={showPass ? 'text' : 'password'}
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={passcode}
              onChange={(e) => {
                setPasscode(e.target.value);
                setUnlockError(null);
              }}
              placeholder="กรอกรหัสผ่าน 4 หลัก"
              className="w-full pl-4 pr-11 py-3 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-[#1C2B4F] focus:bg-white focus:border-[#F26B1D] focus:outline-none text-sm tracking-widest"
              required
            />
            <button
              type="button"
              onClick={() => setShowPass((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-[#515D7D] hover:text-[#1C2B4F] cursor-pointer"
              aria-label="แสดงหรือซ่อนรหัสผ่าน"
            >
              {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
            >
              {cancelLabel || 'กลับหน้าแรก'}
            </button>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="btn-pastel btn-primary px-5 py-2.5 text-sm flex-1 sm:flex-none"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4 btn-icon" />}
            ยืนยันรหัสผ่าน
          </button>
        </div>
      </form>
    </div>
  );
}

export const AdminUnlockPanel = PasscodeUnlockPanel;

export function LoginView(props: {
  sectionLabel?: string;
  onLoginSuccess: (user: UserRecord, settings: PublicSettings) => void | Promise<void>;
  onCancel?: () => void;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  return (
    <div className="max-w-lg mx-auto py-8">
      <div className="pastel-card p-6 sm:p-8 animate-content-in">
        <PasscodeUnlockPanel {...props} />
      </div>
    </div>
  );
}
