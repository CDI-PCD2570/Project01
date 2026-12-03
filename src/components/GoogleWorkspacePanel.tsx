import React, { useState } from 'react';
import {
  CheckCircle2,
  Database,
  DownloadCloud,
  ExternalLink,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  Table2,
  Unlink,
} from 'lucide-react';
import { apiFetch, formatThaiDateTime } from '../lib/api';
import { GoogleUnauthorizedDomainError, googleSignIn, googleSignOut } from '../lib/googleAuth';
import type { GoogleAuthSnapshot } from '../lib/googleAuth';
import type { PublicSettings, UserRecord } from '../types';
import { ConfirmationModal } from './UiKit';

export function GoogleSignInButton({
  onClick,
  disabled,
  label = 'Sign in with Google',
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-2.5 px-4 py-2 rounded-xl bg-white border border-[#DADCE0] hover:bg-[#F8F9FA] active:bg-[#EFEFF1] text-[#3C4043] text-xs font-medium shadow-xs transition-all cursor-pointer disabled:opacity-60"
    >
      <span className="w-4 h-4 shrink-0 inline-block" aria-hidden="true">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-full h-full block">
          <path
            fill="#EA4335"
            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
          />
          <path
            fill="#4285F4"
            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
          />
          <path
            fill="#FBBC05"
            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
          />
          <path
            fill="#34A853"
            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
          />
          <path fill="none" d="M0 0h48v48H0z" />
        </svg>
      </span>
      <span>{label}</span>
    </button>
  );
}

export function GoogleWorkspacePanel({
  user,
  settings,
  googleAuth,
  onSettingsSaved,
  onDataRestored,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  googleAuth: GoogleAuthSnapshot;
  onSettingsSaved: (updated: PublicSettings) => void;
  onDataRestored?: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [signingIn, setSigningIn] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [showManualIds, setShowManualIds] = useState(false);
  const [manualSheetId, setManualSheetId] = useState(settings.googleSheetId || '');
  const [manualFolderId, setManualFolderId] = useState(settings.googleDriveFolderId || '');
  const [domainErrorInfo, setDomainErrorInfo] = useState<{ hostname: string; consoleUrl: string } | null>(null);

  const [confirmMode, setConfirmMode] = useState<
    null | 'provision' | 'sync' | 'import' | 'manualImport' | 'manualOverwrite' | 'disconnect'
  >(null);

  const hasTargets = Boolean(settings.googleSheetId && settings.googleDriveFolderId);

  const handleSignIn = async () => {
    setSigningIn(true);
    setDomainErrorInfo(null);
    try {
      await googleSignIn();
      notify('success', 'เชื่อมต่อบัญชี Google สำเร็จ', 'พร้อมซิงค์ข้อมูลอัตโนมัติไปยัง Google Sheets และ Google Drive');
    } catch (err) {
      if (err instanceof GoogleUnauthorizedDomainError) {
        setDomainErrorInfo({ hostname: err.hostname, consoleUrl: err.consoleUrl });
      }
      notify(
        'error',
        'เชื่อมต่อบัญชี Google ไม่สำเร็จ',
        err instanceof Error ? err.message : 'กรุณาอนุญาตการเปิดหน้าต่างป๊อปอัปและลองใหม่อีกครั้ง'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await googleSignOut();
    notify('info', 'ออกจากบัญชี Google แล้ว');
  };

  const executeConfirmedAction = async () => {
    const mode = confirmMode;
    setConfirmMode(null);
    if (!mode) return;

    setBusyAction(true);
    try {
      if (mode === 'provision' || mode === 'manualOverwrite') {
        const res = await apiFetch<{
          settings: PublicSettings;
          createdSheet: boolean;
          createdFolder: boolean;
          importedFromSheet?: boolean;
          syncedFilesCount: number;
        }>('/api/google/provision', {
          method: 'POST',
          body: JSON.stringify(
            mode === 'manualOverwrite'
              ? { sheetId: manualSheetId.trim(), folderId: manualFolderId.trim(), mode: 'overwrite' }
              : { mode: 'auto' }
          ),
        });
        if (!res.success || !res.data) {
          notify('error', 'สร้าง/เชื่อมต่อ Google Workspace ไม่สำเร็จ', res.message);
          return;
        }
        onSettingsSaved(res.data.settings);
        setManualSheetId(res.data.settings.googleSheetId || '');
        setManualFolderId(res.data.settings.googleDriveFolderId || '');
        setShowManualIds(false);
        if (res.data.importedFromSheet && onDataRestored) {
          await onDataRestored();
        }
        notify('success', res.data.importedFromSheet ? 'นำเข้าข้อมูลจาก Google Sheet สำเร็จ' : 'บันทึกไปยัง Google Sheets & Drive สำเร็จ', res.message);
      } else if (mode === 'import' || mode === 'manualImport') {
        const res = await apiFetch<{
          settings: PublicSettings;
          counts: { projects: number; activities: number; expenses: number; files: number };
        }>('/api/google/import', {
          method: 'POST',
          body: JSON.stringify(
            mode === 'manualImport'
              ? { sheetId: manualSheetId.trim(), folderId: manualFolderId.trim() }
              : {}
          ),
        });
        if (!res.success || !res.data) {
          notify('error', 'ดึงข้อมูลจาก Google Sheet ไม่สำเร็จ', res.message);
          return;
        }
        onSettingsSaved(res.data.settings);
        setManualSheetId(res.data.settings.googleSheetId || '');
        setManualFolderId(res.data.settings.googleDriveFolderId || '');
        setShowManualIds(false);
        if (onDataRestored) {
          await onDataRestored();
        }
        notify('success', 'ดึงข้อมูลจาก Google Sheet กลับเข้าระบบสำเร็จ', res.message);
      } else if (mode === 'sync') {
        const res = await apiFetch<{
          settings: PublicSettings;
          importedFromSheet?: boolean;
          syncedFilesCount: number;
        }>('/api/google/sync', {
          method: 'POST',
        });
        if (!res.success || !res.data) {
          notify('error', 'ซิงค์ข้อมูลไม่สำเร็จ', res.message);
          return;
        }
        onSettingsSaved(res.data.settings);
        if (res.data.importedFromSheet && onDataRestored) {
          await onDataRestored();
        }
        notify(
          'success',
          res.data.importedFromSheet ? 'ดึงข้อมูลจาก Google Sheet สำเร็จ' : 'ซิงค์ข้อมูลสำเร็จ',
          res.message
        );
      } else if (mode === 'disconnect') {
        const res = await apiFetch<PublicSettings>('/api/google/disconnect', { method: 'POST' });
        if (!res.success || !res.data) {
          notify('error', 'ยกเลิกไม่สำเร็จ', res.message);
          return;
        }
        onSettingsSaved(res.data);
        setManualSheetId('');
        setManualFolderId('');
        notify('info', 'ยกเลิกการเชื่อมต่อ Google Sheet & Drive แล้ว');
      }
    } finally {
      setBusyAction(false);
    }
  };

  const confirmCopy = (() => {
    if (confirmMode === 'provision') {
      return {
        title: 'ยืนยันสร้าง/เชื่อมต่อ Google Sheet และ Google Drive',
        message:
          'ระบบจะสร้างหรือตรวจสอบโฟลเดอร์ Google Drive และไฟล์ Google Sheets (10 แท็บ) ในบัญชี Google ของท่าน หาก Sheet เดิมมีข้อมูลอยู่แล้วและระบบยังว่าง ระบบจะนำเข้าข้อมูลเดิมกลับมาให้อัตโนมัติ ต้องการดำเนินการหรือไม่?',
        label: 'ยืนยันเชื่อมต่อ',
        tone: 'primary' as const,
      };
    }
    if (confirmMode === 'sync') {
      return {
        title: 'ยืนยันบันทึกข้อมูลจากเว็บขึ้น Google Sheets',
        message:
          'ระบบจะอัปเดตข้อมูลทั้ง 10 แท็บใน Google Sheets ให้ตรงกับข้อมูลล่าสุดในเว็บ และอัปโหลดเอกสารที่ยังไม่มีขึ้น Google Drive ต้องการดำเนินการหรือไม่?',
        label: 'ยืนยันซิงค์ข้อมูล',
        tone: 'primary' as const,
      };
    }
    if (confirmMode === 'import' || confirmMode === 'manualImport') {
      return {
        title: 'ยืนยันดึงข้อมูลจาก Google Sheet กลับเข้าสู่ระบบ',
        message:
          'ระบบจะอ่านข้อมูลทั้งหมด (การตั้งค่า ฝ่ายงาน ผู้ใช้ โครงการ กิจกรรม เบิกจ่าย ความก้าวหน้า รายงาน และไฟล์) จาก Google Sheet ที่ระบุมาแทนที่ข้อมูลในเว็บ (รหัสผ่านเดิมของผู้ใช้จะยังคงอยู่) ต้องการดำเนินการหรือไม่?',
        label: 'ดึงข้อมูลเข้าสู่ระบบ',
        tone: 'primary' as const,
      };
    }
    if (confirmMode === 'manualOverwrite') {
      return {
        title: 'ยืนยันเชื่อมต่อและเขียนข้อมูลจากเว็บทับลง Sheet ที่ระบุ',
        message:
          'ระบบจะตรวจสอบสิทธิ์เข้าถึง Sheet ID และ Folder ID ที่ระบุ แล้วเขียนข้อมูลจากเว็บแอปปัจจุบันทับลงใน Google Sheet ดังกล่าว ต้องการดำเนินการหรือไม่?',
        label: 'ยืนยันเขียนข้อมูลขึ้น Sheet',
        tone: 'warning' as const,
      };
    }
    return {
      title: 'ยืนยันยกเลิกการผูก Google Sheet และ Google Drive',
      message:
        'ระบบจะลบการเชื่อมต่อ Sheet ID และ Folder ID ออกจากระบบ (ไฟล์และชีตใน Google Drive ของท่านจะไม่ถูกลบ) ต้องการดำเนินการหรือไม่?',
      label: 'ยกเลิกการเชื่อมต่อ',
      tone: 'danger' as const,
    };
  })();

  return (
    <div className="pastel-card p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-green flex items-center justify-center text-white shrink-0">
            <Database className="w-6 h-6" />
          </div>
          <div>
            <h3 className="font-mitr font-semibold text-base text-[#262626]">
              ฐานข้อมูล Google Sheets & คลังไฟล์ Google Drive
            </h3>
            <p className="text-xs text-[#777777] mt-0.5 leading-relaxed">
              รองรับทั้งการบันทึกอัตโนมัติขึ้น Google Sheets / Google Drive และการดึงข้อมูลเดิมจาก Google Sheets กลับเข้าสู่ระบบได้ตลอดเวลา
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!googleAuth.connected ? (
            <GoogleSignInButton
              onClick={handleSignIn}
              disabled={signingIn}
              label={signingIn ? 'กำลังเชื่อมต่อ...' : 'Sign in with Google'}
            />
          ) : (
            <div className="flex items-center gap-2 bg-[#F8F8F6] border border-[#ECECEC] px-3 py-1.5 rounded-xl">
              <CheckCircle2 className="w-4 h-4 text-[#26B96E] shrink-0" />
              <span className="text-xs text-[#262626] font-medium truncate max-w-[200px]">
                {googleAuth.user?.email || 'เชื่อมต่อ Google แล้ว'}
              </span>
              <button
                type="button"
                onClick={handleSignOut}
                className="text-[11px] text-[#777777] hover:text-[#D12E73] ml-1 cursor-pointer"
              >
                ออก
              </button>
            </div>
          )}
        </div>
      </div>

      {domainErrorInfo && (
        <div className="rounded-[16px] bg-rose-50 border border-rose-200 p-4 space-y-2 text-xs text-rose-900">
          <p className="font-mitr font-medium text-sm text-rose-800">
            โดเมนปัจจุบันยังไม่ได้รับอนุญาตให้เข้าสู่ระบบ Google (auth/unauthorized-domain)
          </p>
          <p className="leading-relaxed">
            กรุณาเปิด <strong>Firebase Console &rarr; Authentication &rarr; Settings &rarr; Authorized domains</strong> แล้วเพิ่มโดเมนนี้:{' '}
            <code className="px-2 py-0.5 rounded-md bg-white border border-rose-200 font-mono text-[11px] select-all">
              {domainErrorInfo.hostname}
            </code>
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(domainErrorInfo.hostname);
                notify('info', 'คัดลอกชื่อโดเมนแล้ว', domainErrorInfo.hostname);
              }}
              className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
            >
              คัดลอกโดเมน
            </button>
            <a
              href={domainErrorInfo.consoleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-pastel btn-danger px-3 py-1.5 text-xs"
            >
              เปิดตั้งค่า Firebase Authorized Domains
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      )}

      {/* Current Linked Google Sheet & Folder Status */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="rounded-[16px] bg-[#F8F8F6] border border-[#ECECEC] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/12 text-emerald-600 flex items-center justify-center shrink-0">
              <Table2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#262626]">Google Sheets (ฐานข้อมูล 10 แท็บ)</p>
              <p className="text-[11px] text-[#777777] truncate">
                {settings.googleSheetId ? `ID: ${settings.googleSheetId}` : 'ยังไม่ได้สร้างหรือเชื่อมต่อ Google Sheet'}
              </p>
            </div>
          </div>
          {settings.googleSheetUrl && (
            <a
              href={settings.googleSheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-pastel btn-secondary px-3 py-1.5 text-xs shrink-0"
            >
              เปิด Sheet
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>

        <div className="rounded-[16px] bg-[#F8F8F6] border border-[#ECECEC] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-sky-500/12 text-sky-600 flex items-center justify-center shrink-0">
              <FolderOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#262626]">Google Drive (คลังเอกสารโครงการ)</p>
              <p className="text-[11px] text-[#777777] truncate">
                {settings.googleDriveFolderId
                  ? `Folder ID: ${settings.googleDriveFolderId}`
                  : 'ยังไม่ได้สร้างโฟลเดอร์ Google Drive'}
              </p>
            </div>
          </div>
          {settings.googleDriveFolderUrl && (
            <a
              href={settings.googleDriveFolderUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-pastel btn-secondary px-3 py-1.5 text-xs shrink-0"
            >
              เปิด Drive
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="text-xs text-[#777777]">
          {hasTargets && !googleAuth.connected
            ? 'หากรีเฟรชหน้าเว็บ กรุณากด “Sign in with Google” เพื่อเปิดใช้การซิงค์อัตโนมัติไปยัง Google Sheets ต่อเนื่อง'
            : settings.googleLastSyncedAt
              ? `ซิงค์ล่าสุด: ${formatThaiDateTime(settings.googleLastSyncedAt)}`
              : 'เชื่อมต่อบัญชี Google แล้วกดสร้างอัตโนมัติได้เลย (ไม่ต้องตั้งค่า ID เอง)'}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {googleAuth.connected && !hasTargets && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmMode('provision')}
              className="btn-pastel btn-success px-4 py-2 text-xs"
            >
              {busyAction ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
              สร้าง Google Sheet & Drive อัตโนมัติ
            </button>
          )}

          {googleAuth.connected && hasTargets && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmMode('sync')}
              className="btn-pastel btn-primary px-4 py-2 text-xs"
            >
              {busyAction ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              บันทึกขึ้น Google Sheet เดี๋ยวนี้
            </button>
          )}

          {googleAuth.connected && settings.googleSheetId && user.role === 'admin' && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmMode('import')}
              className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
            >
              <DownloadCloud className="w-3.5 h-3.5 text-[#745CE9]" />
              ดึงข้อมูลจาก Sheet เข้าระบบ
            </button>
          )}

          {googleAuth.connected && (
            <button
              type="button"
              onClick={() => setShowManualIds((v) => !v)}
              className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
            >
              <Link2 className="w-3.5 h-3.5" />
              กำหนด Sheet / Folder ID เอง
            </button>
          )}

          {user.role === 'admin' && (settings.googleSheetId || settings.googleDriveFolderId) && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmMode('disconnect')}
              className="btn-pastel btn-danger px-3.5 py-2 text-xs"
            >
              <Unlink className="w-3.5 h-3.5" />
              ยกเลิกการเชื่อม
            </button>
          )}
        </div>
      </div>

      {/* Optional Manual Sheet / Folder ID Form */}
      {showManualIds && googleAuth.connected && (
        <div className="p-4 rounded-[16px] bg-[#F8F8F6] border border-[#ECECEC] space-y-3">
          <p className="text-xs font-medium text-[#262626]">
            เชื่อมกับ Google Sheet ID หรือ Google Drive Folder ID ที่มีอยู่แล้ว
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={manualSheetId}
              onChange={(e) => setManualSheetId(e.target.value)}
              placeholder="Google Sheet ID (เช่น 1BxiMVs0...)"
              className="px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-white text-xs"
            />
            <input
              type="text"
              value={manualFolderId}
              onChange={(e) => setManualFolderId(e.target.value)}
              placeholder="Google Drive Folder ID (เช่น 1AbCdeF...)"
              className="px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-white text-xs"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowManualIds(false)}
              className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
            >
              ปิด
            </button>
            {user.role === 'admin' && manualSheetId.trim() && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setConfirmMode('manualImport')}
                className="btn-pastel btn-primary px-4 py-1.5 text-xs"
              >
                <DownloadCloud className="w-3.5 h-3.5" />
                ดึงข้อมูลจาก Sheet เข้าสู่ระบบ
              </button>
            )}
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmMode('manualOverwrite')}
              className="btn-pastel btn-success px-4 py-1.5 text-xs"
            >
              บันทึกข้อมูลจากเว็บขึ้น Sheet
            </button>
          </div>
        </div>
      )}

      <ConfirmationModal
        open={Boolean(confirmMode)}
        onClose={() => setConfirmMode(null)}
        onConfirm={executeConfirmedAction}
        title={confirmCopy.title}
        message={confirmCopy.message}
        confirmLabel={confirmCopy.label}
        tone={confirmCopy.tone}
      />
    </div>
  );
}

