import React, { useState } from 'react';
import {
  Building2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogIn,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { PublicSettings, UserRecord, UserRole } from '../types';

export function LoginView({
  settings,
  onLoginSuccess,
  onSettingsUpdated,
  notify,
}: {
  settings: PublicSettings;
  onLoginSuccess: (user: UserRecord, settings: PublicSettings) => void;
  onSettingsUpdated: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('user');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // First-run Admin setup state (only shown when needsAdminSetup === true)
  const [setupFullName, setSetupFullName] = useState('ผู้ดูแลระบบกลาง');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [setupLoading, setSetupLoading] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      notify('warning', 'กรุณากรอกข้อมูลให้ครบถ้วน', 'ต้องระบุทั้งชื่อผู้ใช้งานและรหัสผ่าน');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserRecord; settings: PublicSettings }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password, role }),
      });
      if (!res.success || !res.data) {
        notify('error', 'เข้าสู่ระบบไม่สำเร็จ', res.message);
        return;
      }
      setAuthToken(res.data.token);
      notify('success', 'เข้าสู่ระบบสำเร็จ', `ยินดีต้อนรับ ${res.data.user.fullName}`);
      onLoginSuccess(res.data.user, res.data.settings);
    } catch {
      notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ได้');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFirstRunSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (setupPassword.length < 6) {
      notify('warning', 'รหัสผ่านสั้นเกินไป', 'รหัสผ่าน Admin ต้องมีความยาวอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (setupPassword !== setupConfirm) {
      notify('warning', 'รหัสผ่านไม่ตรงกัน', 'กรุณากรอกยืนยันรหัสผ่านให้ตรงกัน');
      return;
    }
    setSetupLoading(true);
    try {
      const res = await apiFetch('/api/auth/setup-admin', {
        method: 'POST',
        body: JSON.stringify({ password: setupPassword, fullName: setupFullName.trim() }),
      });
      if (!res.success) {
        notify('error', 'ตั้งค่าไม่สำเร็จ', res.message);
        return;
      }
      notify('success', 'ตั้งค่าผู้ดูแลระบบเรียบร้อย', 'สามารถเข้าสู่ระบบด้วยชื่อผู้ใช้ admin และรหัสผ่านที่ตั้งไว้');
      setUsername('admin');
      setRole('admin');
      setPassword('');
      await onSettingsUpdated();
    } catch {
      notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถตั้งค่าระบบได้');
    } finally {
      setSetupLoading(false);
    }
  };

  const roleOptions: { id: UserRole; label: string; desc: string; icon: React.ComponentType<{ className?: string }>; grad: string }[] = [
    { id: 'user', label: 'ผู้ใช้งานทั่วไป', desc: 'จัดการโครงการและเบิกจ่ายของตน', icon: UserCheck, grad: 'grad-blue' },
    { id: 'head', label: 'หัวหน้าฝ่าย / ผอ.กลุ่ม', desc: 'ตรวจติดตามโครงการในฝ่าย', icon: Users, grad: 'grad-teal' },
    { id: 'admin', label: 'ผู้ดูแลระบบ (Admin)', desc: 'บริหารจัดการระบบทั้งหมด', icon: ShieldCheck, grad: 'grad-purple' },
  ];

  return (
    <div className="min-h-screen bg-[#F8F8F6] flex flex-col justify-center items-center p-4 sm:p-6">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch animate-content-in">
        {/* Left Institutional Overview Panel */}
        <div className="lg:col-span-5 pastel-card p-7 sm:p-8 flex flex-col justify-between relative overflow-hidden">
          <div className="space-y-6">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-2xl bg-[#F8F8F6] border border-[#ECECEC] overflow-hidden flex items-center justify-center shrink-0">
                {settings.logoUrl ? (
                  <img
                    src={settings.logoUrl}
                    alt={settings.schoolName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Building2 className="w-8 h-8 text-[#745CE9]" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs text-[#777777] font-medium truncate">{settings.affiliation}</p>
                <h2 className="font-mitr font-semibold text-base text-[#262626] leading-snug mt-0.5">
                  {settings.schoolName}
                </h2>
              </div>
            </div>

            <div className="rounded-[20px] overflow-hidden border border-[#ECECEC] aspect-[16/9] relative bg-[#F8F8F6]">
              {settings.bannerUrl ? (
                <img
                  src={settings.bannerUrl}
                  alt={settings.schoolName}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full grad-purple opacity-80" />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/25 to-transparent flex items-end p-4">
                <div className="text-white">
                  <p className="text-xs opacity-90">ปีงบประมาณปัจจุบัน {settings.defaultFiscalYear}</p>
                  <p className="font-mitr font-medium text-lg leading-tight mt-0.5">{settings.systemName}</p>
                </div>
              </div>
            </div>

            <div className="space-y-2.5 text-sm text-[#777777] leading-relaxed">
              <p className="text-[#262626] font-medium font-mitr text-base">
                บริหารโครงการภาครัฐอย่างโปร่งใส ตรวจสอบได้
              </p>
              <p>
                ครอบคลุมการจัดทำโครงการ กิจกรรมย่อย ควบคุมงบประมาณและเบิกจ่าย ติดตามความก้าวหน้า
                จัดเก็บเอกสารเป็นหมวดหมู่ และออกรายงานราชการขนาด A4
              </p>
            </div>
          </div>

          <div className="pt-6 mt-6 border-t border-[#ECECEC] text-xs text-[#777777] leading-relaxed">
            <p>{settings.address}</p>
            <p className="mt-1">{settings.footerText}</p>
          </div>
        </div>

        {/* Right Login / First-run Setup Card */}
        <div className="lg:col-span-7 pastel-card p-7 sm:p-9 flex flex-col justify-center">
          {settings.needsAdminSetup ? (
            <form onSubmit={handleFirstRunSetup} className="space-y-5">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl grad-purple flex items-center justify-center text-white shrink-0">
                  <KeyRound className="w-6 h-6" />
                </div>
                <div>
                  <h1 className="font-mitr font-semibold text-xl text-[#262626]">
                    ตั้งค่าผู้ดูแลระบบครั้งแรก
                  </h1>
                  <p className="text-sm text-[#777777]">
                    กรุณากำหนดรหัสผ่านสำหรับบัญชีผู้ดูแลระบบกลาง (Username: admin)
                  </p>
                </div>
              </div>

              <div className="space-y-4 pt-2">
                <div>
                  <label className="block text-sm font-medium text-[#262626] mb-1.5">
                    ชื่อ-นามสกุล ผู้ดูแลระบบ
                  </label>
                  <input
                    type="text"
                    value={setupFullName}
                    onChange={(e) => setSetupFullName(e.target.value)}
                    className="w-full px-4 py-3 rounded-[14px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm transition-colors"
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[#262626] mb-1.5">
                    กำหนดรหัสผ่าน Admin (อย่างน้อย 6 ตัวอักษร)
                  </label>
                  <input
                    type="password"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    placeholder="กรอกรหัสผ่านใหม่"
                    className="w-full px-4 py-3 rounded-[14px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm transition-colors"
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[#262626] mb-1.5">
                    ยืนยันรหัสผ่าน Admin
                  </label>
                  <input
                    type="password"
                    value={setupConfirm}
                    onChange={(e) => setSetupConfirm(e.target.value)}
                    placeholder="กรอกรหัสผ่านอีกครั้ง"
                    className="w-full px-4 py-3 rounded-[14px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#745CE9] focus:outline-none text-sm transition-colors"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={setupLoading}
                className="btn-pastel btn-purple w-full py-3.5 text-sm"
              >
                {setupLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 btn-icon" />}
                บันทึกและเปิดใช้งานระบบ
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-6">
              <div>
                <h1 className="font-mitr font-semibold text-2xl text-[#262626]">เข้าสู่ระบบ</h1>
                <p className="text-sm text-[#777777] mt-1">
                  ระบุชื่อผู้ใช้งาน รหัสผ่าน และเลือกบทบาทหน้าที่เพื่อเข้าใช้งาน
                </p>
              </div>

              {/* Role Selection */}
              <div>
                <label className="block text-sm font-medium text-[#262626] mb-2">
                  ระดับสิทธิ์ผู้ใช้งาน (Role)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {roleOptions.map((opt) => {
                    const Icon = opt.icon;
                    const active = role === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRole(opt.id)}
                        className={`text-left p-3.5 rounded-[16px] border transition-all cursor-pointer ${
                          active
                            ? 'border-[#745CE9] bg-[#745CE9]/6 shadow-sm'
                            : 'border-[#ECECEC] bg-[#F8F8F6] hover:bg-white'
                        }`}
                      >
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center text-white mb-2 ${opt.grad}`}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <p className="font-mitr font-medium text-xs text-[#262626]">{opt.label}</p>
                        <p className="text-[11px] text-[#777777] mt-0.5 leading-snug">{opt.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-[#262626] mb-1.5">
                    ชื่อผู้ใช้งาน (Username)
                  </label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="กรอก Username ของท่าน"
                    autoComplete="username"
                    className="w-full px-4 py-3 rounded-[14px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#377BEA] focus:outline-none text-sm transition-colors"
                    required
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-[#262626] mb-1.5">
                    รหัสผ่าน (Password)
                  </label>
                  <div className="relative">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="กรอกรหัสผ่าน"
                      autoComplete="current-password"
                      className="w-full pl-4 pr-12 py-3 rounded-[14px] border border-[#ECECEC] bg-[#F8F8F6] focus:bg-white focus:border-[#377BEA] focus:outline-none text-sm transition-colors"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-[#777777] hover:text-[#262626] cursor-pointer"
                      aria-label="แสดงหรือซ่อนรหัสผ่าน"
                    >
                      {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="btn-pastel btn-primary w-full py-3.5 text-sm"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <LogIn className="w-4 h-4 btn-icon" />
                )}
                เข้าสู่ระบบ
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
