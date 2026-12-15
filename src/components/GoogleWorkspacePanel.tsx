import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Copy,
  Database,
  Download,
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
import type { PublicSettings, UserRecord } from '../types';
import { ConfirmationModal } from './UiKit';

export function GoogleWorkspacePanel({
  user,
  settings,
  onSettingsSaved,
  onDataRestored,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  onSettingsSaved: (updated: PublicSettings) => void;
  onDataRestored?: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [busyAction, setBusyAction] = useState(false);
  const [showManualIds, setShowManualIds] = useState(false);
  const [manualSheetId, setManualSheetId] = useState(settings.googleSheetId || '');
  const [manualFolderId, setManualFolderId] = useState(settings.googleDriveFolderId || '');
  const [showScriptGuide, setShowScriptGuide] = useState(!settings.googleConfigured);
  const [appsScriptCode, setAppsScriptCode] = useState('');
  const [loadingScript, setLoadingScript] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [needsScriptUpdate, setNeedsScriptUpdate] = useState(false);

  const [confirmMode, setConfirmMode] = useState<
    null | 'provision' | 'sync' | 'import' | 'manualImport' | 'manualOverwrite' | 'disconnect'
  >(null);

  const syncMode = settings.googleSyncMode || 'unconfigured';
  const isConfigured = Boolean(settings.googleConfigured);
  const hasTargets = Boolean(settings.googleSheetId && settings.googleDriveFolderId);

  useEffect(() => {
    setManualSheetId(settings.googleSheetId || '');
    setManualFolderId(settings.googleDriveFolderId || '');
  }, [settings.googleSheetId, settings.googleDriveFolderId]);

  const loadAppsScript = async (): Promise<string> => {
    if (appsScriptCode) return appsScriptCode;
    setLoadingScript(true);
    try {
      const res = await apiFetch<{ script: string }>('/api/google/apps-script');
      if (res.success && res.data?.script) {
        setAppsScriptCode(res.data.script);
        return res.data.script;
      }
      notify('error', 'ไม่สามารถโหลดโค้ด Google Apps Script ได้', res.message);
      return '';
    } finally {
      setLoadingScript(false);
    }
  };

  useEffect(() => {
    if (user.role === 'admin' && showScriptGuide && !appsScriptCode) {
      loadAppsScript();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.role, showScriptGuide]);

  useEffect(() => {
    if (user.role !== 'admin' || syncMode !== 'apps-script') return;
    let cancelled = false;
    void apiFetch<{ appsScriptSupportsProjectStatuses?: boolean }>('/api/google/status?check=1').then((res) => {
      if (!cancelled && res.success && res.data?.appsScriptSupportsProjectStatuses === false) {
        setNeedsScriptUpdate(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user.role, syncMode]);

  const handleCopyScript = async () => {
    const code = await loadAppsScript();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedScript(true);
      notify('success', 'คัดลอกโค้ด Google Apps Script (Code.gs) แล้ว');
      setTimeout(() => setCopiedScript(false), 2500);
    } catch {
      notify('warning', 'กรุณาคัดลอกจากกล่องโค้ดด้านล่างด้วยตนเอง');
    }
  };

  const handleDownloadScript = async () => {
    const code = await loadAppsScript();
    if (!code) return;
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Code.gs';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notify('success', 'ดาวน์โหลดไฟล์ Code.gs เรียบร้อยแล้ว');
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
          notify('error', 'สร้าง/เชื่อมต่อ Google Sheets ไม่สำเร็จ', res.message);
          return;
        }
        onSettingsSaved(res.data.settings);
        setShowManualIds(false);
        if (res.data.importedFromSheet && onDataRestored) {
          await onDataRestored();
        }
        notify(
          'success',
          res.data.importedFromSheet ? 'นำเข้าข้อมูลจาก Google Sheet สำเร็จ' : 'บันทึกไปยัง Google Sheets & Drive สำเร็จ',
          res.message
        );
      } else if (mode === 'import' || mode === 'manualImport') {
        const res = await apiFetch<{
          settings: PublicSettings;
          counts: { projects: number; activities: number; expenses: number; files: number; projectStatuses?: number };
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
        title: 'ยืนยันสร้าง Google Sheet และ Google Drive อัตโนมัติ',
        message:
          'ระบบจะสร้างหรือตรวจสอบโฟลเดอร์ Google Drive และไฟล์ Google Sheets (11 แท็บ รวมสถานะโครงการ) ในบัญชีเจ้าของสคริปต์/บริการโดยไม่ต้องล็อกอิน Google Account หาก Sheet เดิมมีข้อมูลอยู่แล้วและระบบยังว่าง ระบบจะนำเข้าข้อมูลเดิมกลับมาให้อัตโนมัติ ต้องการดำเนินการหรือไม่?',
        label: 'สร้างและเชื่อมต่ออัตโนมัติ',
        tone: 'primary' as const,
      };
    }
    if (confirmMode === 'sync') {
      return {
        title: 'ยืนยันบันทึกข้อมูลจากเว็บขึ้น Google Sheets',
        message:
          'ระบบจะอัปเดตข้อมูลทั้ง 11 แท็บใน Google Sheets (รวมแท็บ ProjectStatuses / สถานะโครงการ) ให้ตรงกับข้อมูลล่าสุดในเว็บ และอัปโหลดเอกสารที่ยังไม่มีขึ้น Google Drive ต้องการดำเนินการหรือไม่?',
        label: 'ยืนยันซิงค์ข้อมูล',
        tone: 'primary' as const,
      };
    }
    if (confirmMode === 'import' || confirmMode === 'manualImport') {
      return {
        title: 'ยืนยันดึงข้อมูลจาก Google Sheet กลับเข้าสู่ระบบ',
        message:
          'ระบบจะอ่านข้อมูลทั้งหมด (การตั้งค่า ฝ่ายงาน ผู้ใช้ โครงการ กิจกรรม เบิกจ่าย ความก้าวหน้า รายงาน ไฟล์ และสถานะโครงการ) จาก Google Sheet มาแทนที่ข้อมูลในเว็บ (รหัสผ่านเดิมของผู้ใช้จะยังคงอยู่) ต้องการดำเนินการหรือไม่?',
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
            <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
              ฐานข้อมูล Google Sheets & คลังไฟล์ Google Drive (เชื่อมต่ออัตโนมัติ)
            </h3>
            <p className="text-xs text-[#515D7D] mt-0.5 leading-relaxed">
              ยกเลิกการล็อกอิน Google Account บนหน้าเว็บแล้ว — ระบบซิงค์ข้อมูลอัตโนมัติระดับเซิร์ฟเวอร์ไปยัง Google Sheets (11 แท็บ รวมสถานะโครงการ) และ Google Drive
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isConfigured ? (
            <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl">
              <CheckCircle2 className="w-4 h-4 text-[#1E7E62] shrink-0" />
              <span className="text-xs text-emerald-900 font-medium">
                {syncMode === 'apps-script'
                  ? 'เชื่อมต่อ Google Apps Script แล้ว (ซิงค์อัตโนมัติ)'
                  : 'เชื่อมต่อ Service Account แล้ว (ซิงค์อัตโนมัติ)'}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl">
              <Code2 className="w-4 h-4 text-amber-600 shrink-0" />
              <span className="text-xs text-amber-900 font-medium">รอผูกสคริปต์ฝั่งเซิร์ฟเวอร์</span>
            </div>
          )}
        </div>
      </div>

      {/* Current Linked Google Sheet & Folder Status */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="rounded-[16px] bg-[#FAF8F2] border border-[#DFD9C8] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/12 text-emerald-600 flex items-center justify-center shrink-0">
              <Table2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#1C2B4F]">Google Sheets (ฐานข้อมูล 11 แท็บ รวมสถานะโครงการ)</p>
              <p className="text-[11px] text-[#515D7D] truncate">
                {settings.googleSheetId ? `ID: ${settings.googleSheetId}` : 'ยังไม่ได้สร้างหรือผูก Google Sheet'}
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

        <div className="rounded-[16px] bg-[#FAF8F2] border border-[#DFD9C8] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-sky-500/12 text-sky-600 flex items-center justify-center shrink-0">
              <FolderOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#1C2B4F]">Google Drive (คลังเอกสารโครงการ)</p>
              <p className="text-[11px] text-[#515D7D] truncate">
                {settings.googleDriveFolderId
                  ? `Folder ID: ${settings.googleDriveFolderId}`
                  : 'ยังไม่ได้สร้างหรือผูกโฟลเดอร์ Google Drive'}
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

      {/* Notice if deployed Google Apps Script has not been updated to 11-tab ProjectStatuses version */}
      {user.role === 'admin' && needsScriptUpdate && (
        <div className="rounded-[16px] bg-amber-50 border border-amber-200 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-amber-950 space-y-1 max-w-3xl">
            <p className="font-mitr font-medium">
              Google Apps Script ที่ติดตั้งไว้อยู่ในเวอร์ชันเดิม (ยังไม่มีแท็บสถานะโครงการ ProjectStatuses)
            </p>
            <p className="text-amber-900/90 leading-relaxed">
              กรุณาคัดลอกโค้ด <strong>Code.gs</strong> เวอร์ชันใหม่ไปวางทับใน{' '}
              <strong>script.google.com</strong> แล้วกด <strong>Run &rarr; setupAutoSheetAndDrive</strong> และ{' '}
              <strong>Deploy &rarr; Manage deployments &rarr; Edit &rarr; New version</strong> เพื่อให้เพิ่มแท็บ{' '}
              <strong>ProjectStatuses</strong> ใน Google Sheet ID:{' '}
              <code className="px-1 py-0.5 rounded bg-white border border-amber-200">
                {settings.googleSheetId || '1nhWxd5HF1lJZQgKjkdWD3_vBCQoaJ3XEDzZossSK-N8'}
              </code>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowScriptGuide(true)}
            className="btn-pastel btn-warning px-3.5 py-2 text-xs shrink-0"
          >
            <Code2 className="w-3.5 h-3.5" />
            เปิดโค้ด Code.gs เพื่ออัปเดต
          </button>
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="text-xs text-[#515D7D]">
          {settings.googleLastSyncedAt
            ? `ซิงค์ล่าสุด: ${formatThaiDateTime(settings.googleLastSyncedAt)}`
            : isConfigured
              ? 'กดสร้าง/ซิงค์อัตโนมัติได้ทันทีโดยไม่ต้องล็อกอิน Google Account'
              : 'ติดตั้ง Google Apps Script (Code.gs) ด้านล่างเพียงครั้งเดียว เพื่อให้ระบบสร้าง Sheet และซิงค์ข้อมูลอัตโนมัติ'}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isConfigured && !hasTargets && (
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

          {isConfigured && hasTargets && (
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

          {isConfigured && (hasTargets || syncMode === 'apps-script') && user.role === 'admin' && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmMode('import')}
              className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
            >
              <DownloadCloud className="w-3.5 h-3.5 text-[#1C2B4F]" />
              ดึงข้อมูลจาก Sheet เข้าระบบ
            </button>
          )}

          {syncMode === 'service-account' && (
            <button
              type="button"
              onClick={() => setShowManualIds((v) => !v)}
              className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
            >
              <Link2 className="w-3.5 h-3.5" />
              กำหนด Sheet / Folder ID เอง
            </button>
          )}

          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => setShowScriptGuide((v) => !v)}
              className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
            >
              <Code2 className="w-3.5 h-3.5 text-[#1C2B4F]" />
              {showScriptGuide ? 'ซ่อนสคริปต์สร้างอัตโนมัติ (Code.gs)' : 'ดูสคริปต์สร้าง Google Sheet อัตโนมัติ'}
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

      {/* Optional Manual Sheet / Folder ID Form (Service Account mode only) */}
      {showManualIds && syncMode === 'service-account' && (
        <div className="p-4 rounded-[16px] bg-[#FAF8F2] border border-[#DFD9C8] space-y-3">
          <p className="text-xs font-medium text-[#1C2B4F]">
            เชื่อมกับ Google Sheet ID หรือ Google Drive Folder ID ที่มีอยู่แล้ว
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={manualSheetId}
              onChange={(e) => setManualSheetId(e.target.value)}
              placeholder="Google Sheet ID (เช่น 1BxiMVs0...)"
              className="px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-white text-xs"
            />
            <input
              type="text"
              value={manualFolderId}
              onChange={(e) => setManualFolderId(e.target.value)}
              placeholder="Google Drive Folder ID (เช่น 1AbCdeF...)"
              className="px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-white text-xs"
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

      {/* Zero-Login Google Apps Script Auto-Creator Panel */}
      {showScriptGuide && user.role === 'admin' && (
        <div className="rounded-[18px] bg-[#FAF8F2] border border-[#DFD9C8] p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-mitr font-medium text-sm text-[#1C2B4F]">
                สคริปต์สร้าง Google Sheet & Google Drive อัตโนมัติ (ไม่ต้องล็อกอิน Google Account)
              </h4>
              <p className="text-xs text-[#515D7D] mt-0.5">
                ใช้ Google Apps Script สร้างไฟล์ Google Sheets ครบ 11 แท็บ (รวมแท็บ ProjectStatuses) และโฟลเดอร์ Google Drive ในบัญชีของท่านครั้งเดียว (หากเคยติดตั้งสคริปต์ไว้แล้ว ให้คัดลอกโค้ดใหม่ไปวางทับและ Deploy เวอร์ชันใหม่เพื่อให้ซิงค์แท็บสถานะโครงการอัตโนมัติ)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loadingScript}
                onClick={handleCopyScript}
                className="btn-pastel btn-primary px-3.5 py-1.5 text-xs"
              >
                {copiedScript ? <ClipboardCheck className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedScript ? 'คัดลอกแล้ว' : 'คัดลอกโค้ด Code.gs'}
              </button>
              <button
                type="button"
                disabled={loadingScript}
                onClick={handleDownloadScript}
                className="btn-pastel btn-secondary px-3.5 py-1.5 text-xs"
              >
                <Download className="w-3.5 h-3.5" />
                ดาวน์โหลด Code.gs
              </button>
              <a
                href="https://script.google.com/home/start"
                target="_blank"
                rel="noopener noreferrer"
                className="btn-pastel btn-success px-3.5 py-1.5 text-xs"
              >
                เปิด script.google.com
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          <ol className="list-decimal list-inside space-y-1 text-xs text-[#424E6E] leading-relaxed">
            <li>
              กด <strong>เปิด script.google.com</strong> แล้วสร้าง <strong>New project</strong> จากนั้นคัดลอกโค้ด{' '}
              <code className="px-1.5 py-0.5 rounded bg-white border border-[#DFD9C8]">Code.gs</code> ด้านล่างไปวางทับทั้งหมดแล้วกดบันทึก
            </li>
            <li>
              เลือกฟังก์ชัน{' '}
              <code className="px-1.5 py-0.5 rounded bg-white border border-[#DFD9C8]">setupAutoSheetAndDrive</code>{' '}
              ด้านบน แล้วกด <strong>Run</strong> (อนุญาตสิทธิ์ครั้งเดียว ระบบจะสร้าง Google Sheets 11 แท็บ รวม ProjectStatuses และโฟลเดอร์ Google Drive ให้อัตโนมัติ)
            </li>
            <li>
              กด <strong>Deploy &rarr; New deployment</strong> เลือกประเภท <strong>Web app</strong> (Execute as: <strong>Me</strong>, Who has access: <strong>Anyone</strong>)
            </li>
            <li>
              นำ <strong>Web app URL</strong> ที่ได้ไปตั้งค่าในตัวแปรสภาพแวดล้อมของเซิร์ฟเวอร์{' '}
              <code className="px-1.5 py-0.5 rounded bg-white border border-[#DFD9C8]">GOOGLE_APPS_SCRIPT_URL</code>{' '}
              (เช่นใน Environment Variables ของโฮสต์ / Vercel / <code className="px-1.5 py-0.5 rounded bg-white border border-[#DFD9C8]">.env</code>)
            </li>
          </ol>

          <div className="rounded-[12px] bg-[#1F232B] text-[#E6EDF3] p-3 text-[11px] font-mono overflow-x-auto max-h-60">
            {loadingScript ? (
              <div className="flex items-center gap-2 py-6 justify-center text-[#A0AEC0]">
                <Loader2 className="w-4 h-4 animate-spin" />
                กำลังโหลดโค้ด Google Apps Script...
              </div>
            ) : (
              <pre className="whitespace-pre leading-relaxed">{appsScriptCode}</pre>
            )}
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
