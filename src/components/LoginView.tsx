import React, { useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { PublicSettings, UserRecord } from '../types';

export function AdminUnlockPanel({
  settings,
  onLoginSuccess,
  onSettingsUpdated,
  onCancel,
  subtitle,
  notify,
}: {
  settings: PublicSettings;
  onLoginSuccess: (user: UserRecord, settings: PublicSettings) => void | Promise<void>;
  onSettingsUpdated: () => Promise<void>;
  onCancel?: () => void;
  subtitle?: string;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // First-run Admin setup state (only shown when needsAdminSetup === true)
  const [setupFullName, setSetupFullName] = useState('ผู้ดูแลระบบกลาง');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupLoading, setSetupLoading] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    if (!username.trim() || !password) {
      const msg = 'ต้องระบุทั้งชื่อผู้ใช้งานและรหัสผ่านผู้ดูแลระบบ';
      setLoginError(msg);
      notify('warning', 'กรุณากรอกข้อมูลให้ครบถ้วน', msg);
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        token?: string;
        user?: UserRecord;
        settings?: PublicSettings;
        needsAdminSetup?: boolean;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password, role: 'admin' }),
      });
      if (!res.success || !res.data?.token || !res.data.user || !res.data.settings) {
        const msg = res.message || 'ชื่อผู้ใช้หรือรหัสผ่านผู้ดูแลระบบไม่ถูกต้อง';
        setLoginError(msg);
        notify('error', 'ปลดล็อกสิทธิ์ Admin ไม่สำเร็จ', msg);
        if (res.data?.needsAdminSetup) {
          await onSettingsUpdated();
        }
        return;
      }
      setAuthToken(res.data.token);
      notify('success', 'ปลดล็อกสิทธิ์ผู้ดูแลระบบสำเร็จ', `ยินดีต้อนรับ ${res.data.user.fullName}`);
      await onLoginSuccess(res.data.user, res.data.settings);
    } catch {
      const msg = 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ได้';
      setLoginError(msg);
      notify('error', 'เกิดข้อผิดพลาด', msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleFirstRunSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    if (setupPassword.trim().length < 6) {
      const msg = 'รหัสผ่าน Admin ต้องมีความยาวอย่างน้อย 6 ตัวอักษร';
      setLoginError(msg);
      notify('warning', 'รหัสผ่านสั้นเกินไป', msg);
      return;
    }
    if (setupPassword.trim() !== setupConfirm.trim()) {
      const msg = 'กรุณากรอกยืนยันรหัสผ่านให้ตรงกัน';
      setLoginError(msg);
      notify('warning', 'รหัสผ่านไม่ตรงกัน', msg);
      return;
    }
    setSetupLoading(true);
    try {
      const res = await apiFetch<{ token?: string; user?: UserRecord; settings?: PublicSettings }>(
        '/api/auth/setup-admin',
        {
          method: 'POST',
          body: JSON.stringify({ password: setupPassword.trim(), fullName: setupFullName.trim() }),
        }
      );
      if (!res.success) {
        setLoginError(res.message || 'ไม่สามารถตั้งค่าระบบได้');
        notify('error', 'ตั้งค่าไม่สำเร็จ', res.message);
        return;
      }
      if (res.data?.token && res.data.user && res.data.settings) {
        setAuthToken(res.data.token);
        notify('success', 'ตั้งค่าผู้ดูแลระบบเรียบร้อย', `ยินดีต้อนรับ ${res.data.user.fullName}`);
        await onLoginSuccess(res.data.user, res.data.settings);
        return;
      }
      notify('success', 'ตั้งค่าผู้ดูแลระบบเรียบร้อย', 'สามารถเข้าสู่ระบบด้วยชื่อผู้ใช้ admin และรหัสผ่านที่ตั้งไว้');
      setUsername('admin');
      setPassword('');
      await onSettingsUpdated();
    } catch {
      const msg = 'ไม่สามารถตั้งค่าระบบได้';
      setLoginError(msg);
      notify('error', 'เกิดข้อผิดพลาด', msg);
    } finally {
      setSetupLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {settings.isEphemeralServerless && (
        <div className="rounded-[16px] border border-amber-200 bg-amber-50/90 p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <p className="font-semibold">โหมด Serverless ชั่วคราว (ยังไม่ได้เชื่อมต่อ Vercel KV / Upstash)</p>
            <p className="text-amber-800/90 mt-0.5">
              แนะนำให้ตั้งค่า <span className="font-mono font-semibold">ADMIN_PASSWORD</span> และเชื่อมต่อ{' '}
              <span className="font-mono font-semibold">KV_REST_API_URL</span> /{' '}
              <span className="font-mono font-semibold">KV_REST_API_TOKEN</span> ในหน้าตั้งค่า Vercel เพื่อให้ข้อมูลคงอยู่ถาวร
            </p>
          </div>
        </div>
      )}

      {loginError && (
        <div className="rounded-[16px] border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <p className="font-semibold">ยืนยันตัวตนไม่สำเร็จ</p>
            <p className="mt-0.5">{loginError}</p>
          </div>
        </div>
      )}

      {settings.needsAdminSetup ? (
        <form onSubmit={handleFirstRunSetup} className="space-y-4">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-2xl grad-purple flex items-center justify-center text-white shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-mitr font-semibold text-lg text-[#262626]">ตั้งค่าผู้ดูแลระบบครั้งแรก</h2>
              <p className="text-xs text-[#777777]">
                กรุณากำหนดรหัสผ่านสำหรับบัญชีผู้ดูแลระบบกลาง (Username: admin)
              </p>
            </div>
          </div>

          <div className="space-y-3.5 pt-1">
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">ชื่อ-นามสกุล ผู้ดูแลระบบ</label>
              <input
                type="text"
                value={setupFullName}
                onChange={(e) => setSetupFullName(e.target.value)}
                className="w-full px-4 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">
                กำหนดรหัสผ่าน Admin (อย่างน้อย 6 ตัวอักษร)
              </label>
              <input
                type="password"
                value={setupPassword}
                onChange={(e) => setSetupPassword(e.target.value)}
                placeholder="กรอกรหัสผ่านใหม่"
                className="w-full px-4 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">ยืนยันรหัสผ่าน Admin</label>
              <input
                type="password"
                value={setupConfirm}
                onChange={(e) => setSetupConfirm(e.target.value)}
                placeholder="กรอกรหัสผ่านอีกครั้ง"
                className="w-full px-4 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm"
                required
              />
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
              >
                ยกเลิก
              </button>
            )}
            <button
              type="submit"
              disabled={setupLoading}
              className="btn-pastel btn-purple px-5 py-2.5 text-sm flex-1 sm:flex-none"
            >
              {setupLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 btn-icon" />}
              บันทึกและปลดล็อกสิทธิ์ Admin
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={handleLogin} className="space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl grad-purple flex items-center justify-center text-white shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-mitr font-semibold text-lg text-[#262626]">
                ยืนยันสิทธิ์ผู้ดูแลระบบ (Admin)
              </h2>
              <p className="text-xs text-[#777777] mt-0.5 leading-relaxed">
                {subtitle ||
                  'ส่วนงานจัดการฝ่ายงาน (เพิ่ม/แก้ไข/ลบ), ตั้งค่าระบบ, สำรองข้อมูล และ Audit Log สงวนสิทธิ์เฉพาะผู้ดูแลระบบ'}
              </p>
            </div>
          </div>

          <div className="space-y-3.5 pt-1">
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">
                ชื่อผู้ใช้งาน Admin (Username)
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setLoginError(null);
                }}
                placeholder="admin"
                autoComplete="username"
                className="w-full px-4 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">รหัสผ่านผู้ดูแลระบบ (Password)</label>
              <div className="relative">
                <input
                  type={showPass ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setLoginError(null);
                  }}
                  placeholder="กรอกรหัสผ่าน Admin"
                  autoComplete="current-password"
                  className="w-full pl-4 pr-11 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-[#777777] hover:text-[#262626] cursor-pointer"
                  aria-label="แสดงหรือซ่อนรหัสผ่าน"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
              >
                กลับไปใช้งานทั่วไป
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="btn-pastel btn-purple px-5 py-2.5 text-sm flex-1 sm:flex-none"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 btn-icon" />}
              ปลดล็อกสิทธิ์ Admin
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function LoginView(props: {
  settings: PublicSettings;
  onLoginSuccess: (user: UserRecord, settings: PublicSettings) => void | Promise<void>;
  onSettingsUpdated: () => Promise<void>;
  onCancel?: () => void;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  return (
    <div className="max-w-lg mx-auto py-8">
      <div className="pastel-card p-6 sm:p-8 animate-content-in">
        <AdminUnlockPanel {...props} />
      </div>
    </div>
  );
}
