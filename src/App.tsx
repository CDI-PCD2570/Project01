import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderKanban,
  FolderOpen,
  History,
  LayoutDashboard,
  ListChecks,
  Lock,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  apiFetch,
  getAuthToken,
  preloadApiGet,
  setAuthToken,
  setCachedApiData,
} from './lib/api';
import {
  emitRealtimeRefresh,
  setLastKnownRevision,
  startRealtimeSync,
  stopRealtimeSync,
} from './lib/realtime';
import type { DashboardData, DepartmentRecord, PublicSettings, UserRecord } from './types';
import { AdminUnlockPanel, LoginView } from './components/LoginView';
import { ConfirmationModal, LoadingOverlay, Modal, SkeletonCards, SkeletonTable, ToastContainer } from './components/UiKit';
import type { ToastItem } from './components/UiKit';

const DashboardView = lazy(() => import('./components/DashboardView').then((m) => ({ default: m.DashboardView })));
const ProjectsView = lazy(() => import('./components/ProjectsView').then((m) => ({ default: m.ProjectsView })));
const ProjectDetailView = lazy(() =>
  import('./components/ProjectDetailView').then((m) => ({ default: m.ProjectDetailView }))
);
const ActivitiesView = lazy(() =>
  import('./components/OperationsViews').then((m) => ({ default: m.ActivitiesView }))
);
const BudgetsView = lazy(() => import('./components/OperationsViews').then((m) => ({ default: m.BudgetsView })));
const ExpensesView = lazy(() => import('./components/OperationsViews').then((m) => ({ default: m.ExpensesView })));
const ProgressView = lazy(() => import('./components/OperationsViews').then((m) => ({ default: m.ProgressView })));
const FilesView = lazy(() => import('./components/OperationsViews').then((m) => ({ default: m.FilesView })));
const ReportsView = lazy(() => import('./components/ReportsView').then((m) => ({ default: m.ReportsView })));
const DepartmentsView = lazy(() =>
  import('./components/AdminViews').then((m) => ({ default: m.DepartmentsView }))
);
const SettingsView = lazy(() => import('./components/AdminViews').then((m) => ({ default: m.SettingsView })));
const LogsView = lazy(() => import('./components/AdminViews').then((m) => ({ default: m.LogsView })));

type ActiveView =
  | 'dashboard'
  | 'projects'
  | 'project-detail'
  | 'activities'
  | 'budgets'
  | 'expenses'
  | 'progress'
  | 'reports'
  | 'files'
  | 'departments'
  | 'settings'
  | 'logs';

const PUBLIC_USER: UserRecord = {
  userId: 'PUBLIC-USER',
  username: 'public',
  fullName: 'ผู้ใช้งานทั่วไป',
  position: 'ผู้ปฏิบัติงาน',
  departmentId: '',
  departmentName: 'ทุกฝ่ายงาน',
  role: 'user',
  status: 'active',
  createdAt: '',
  updatedAt: '',
};

function preloadViewAssets(viewId: ActiveView, isAdmin: boolean): void {
  switch (viewId) {
    case 'dashboard':
      void import('./components/DashboardView');
      preloadApiGet('/api/dashboard?');
      break;
    case 'projects':
      void import('./components/ProjectsView');
      preloadApiGet('/api/projects');
      break;
    case 'project-detail':
      void import('./components/ProjectDetailView');
      break;
    case 'activities':
      void import('./components/OperationsViews');
      preloadApiGet('/api/activities');
      preloadApiGet('/api/projects');
      break;
    case 'budgets':
      void import('./components/OperationsViews');
      preloadApiGet('/api/projects');
      break;
    case 'expenses':
      void import('./components/OperationsViews');
      preloadApiGet('/api/expenses');
      preloadApiGet('/api/projects');
      preloadApiGet('/api/activities');
      break;
    case 'progress':
      void import('./components/OperationsViews');
      preloadApiGet('/api/progress');
      preloadApiGet('/api/projects');
      break;
    case 'files':
      void import('./components/OperationsViews');
      preloadApiGet('/api/files');
      preloadApiGet('/api/projects');
      break;
    case 'reports':
      void import('./components/ReportsView');
      preloadApiGet('/api/projects');
      break;
    case 'departments':
      void import('./components/AdminViews');
      preloadApiGet('/api/departments');
      break;
    case 'settings':
      void import('./components/AdminViews');
      break;
    case 'logs':
      void import('./components/AdminViews');
      if (isAdmin) preloadApiGet('/api/logs');
      break;
  }
}

interface MenuItem {
  id: ActiveView;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  activeGrad: string;
  pastelBg: string;
  accentText: string;
  adminOnly?: boolean;
}

const MENU_ITEMS: MenuItem[] = [
  {
    id: 'dashboard',
    label: 'หน้าแรก / Dashboard',
    icon: LayoutDashboard,
    activeGrad: 'grad-orange text-white shadow-[0_8px_18px_-4px_rgba(255,138,36,0.4)]',
    pastelBg: 'hover:bg-[#FF8A24]/10',
    accentText: 'text-[#FF8A24]',
  },
  {
    id: 'projects',
    label: 'จัดการโครงการ',
    icon: FolderKanban,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.4)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
  },
  {
    id: 'activities',
    label: 'กิจกรรมย่อย',
    icon: ListChecks,
    activeGrad: 'grad-orange text-white shadow-[0_8px_18px_-4px_rgba(255,138,36,0.4)]',
    pastelBg: 'hover:bg-[#FF8A24]/10',
    accentText: 'text-[#FF8A24]',
  },
  {
    id: 'budgets',
    label: 'งบประมาณโครงการ',
    icon: Wallet,
    activeGrad: 'grad-green text-white shadow-[0_8px_18px_-4px_rgba(38,185,110,0.4)]',
    pastelBg: 'hover:bg-[#26B96E]/10',
    accentText: 'text-[#26B96E]',
  },
  {
    id: 'expenses',
    label: 'ทะเบียนเบิกจ่าย',
    icon: Receipt,
    activeGrad: 'grad-blue text-white shadow-[0_8px_18px_-4px_rgba(55,123,234,0.4)]',
    pastelBg: 'hover:bg-[#377BEA]/10',
    accentText: 'text-[#377BEA]',
  },
  {
    id: 'progress',
    label: 'ติดตามความก้าวหน้า',
    icon: TrendingUp,
    activeGrad: 'grad-teal text-white shadow-[0_8px_18px_-4px_rgba(32,191,193,0.4)]',
    pastelBg: 'hover:bg-[#20BFC1]/10',
    accentText: 'text-[#20BFC1]',
  },
  {
    id: 'reports',
    label: 'รายงานผลโครงการ',
    icon: FileText,
    activeGrad: 'grad-pink text-white shadow-[0_8px_18px_-4px_rgba(237,67,139,0.4)]',
    pastelBg: 'hover:bg-[#ED438B]/10',
    accentText: 'text-[#ED438B]',
  },
  {
    id: 'files',
    label: 'คลังเอกสารโครงการ',
    icon: FolderOpen,
    activeGrad: 'grad-teal text-white shadow-[0_8px_18px_-4px_rgba(32,191,193,0.4)]',
    pastelBg: 'hover:bg-[#20BFC1]/10',
    accentText: 'text-[#20BFC1]',
  },
  {
    id: 'departments',
    label: 'ฝ่ายงาน / กลุ่มงาน',
    icon: Building2,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.4)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
  },
  {
    id: 'settings',
    label: 'ตั้งค่า & สำรองข้อมูล',
    icon: SettingsIcon,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.35)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
    adminOnly: true,
  },
  {
    id: 'logs',
    label: 'Audit Log ระบบ',
    icon: History,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.35)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
    adminOnly: true,
  },
];

interface StartupPayload {
  settings: PublicSettings;
  departments: DepartmentRecord[];
  users: UserRecord[];
  notifications: DashboardData['notifications'];
  dashboard: DashboardData;
  authUser: UserRecord | null;
  isAdmin: boolean;
  revision?: string;
}

export default function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [adminUser, setAdminUser] = useState<UserRecord | null>(null);
  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>('dashboard');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [reportProjectId, setReportProjectId] = useState<string | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState<DashboardData['notifications']>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [googleConfirmMode, setGoogleConfirmMode] = useState<null | 'provision' | 'sync'>(null);
  const [googleSyncing, setGoogleSyncing] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  const isAdmin = Boolean(adminUser);
  const activeActor = adminUser || PUBLIC_USER;

  const notify = useCallback(
    (type: ToastItem['type'], title: string, message?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, type, title, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const applyStartupPayload = useCallback((data: StartupPayload) => {
    setSettings(data.settings);
    setDepartments(data.departments);
    setUsers(data.users);
    setNotifications(data.notifications);
    setCachedApiData('/api/dashboard?', data.dashboard);
    setCachedApiData('/api/departments', data.departments);
    setCachedApiData('/api/users', data.users);
    if (data.isAdmin && data.authUser) {
      setAdminUser(data.authUser);
    }
    if (data.revision) {
      setLastKnownRevision(data.revision);
    }
  }, []);

  const loadStartup = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        setBootLoading(true);
        setBootError(null);
      }
      let lastError = 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้';

      for (let attempt = 0; attempt < (silent ? 1 : 3); attempt++) {
        try {
          const res = await apiFetch<StartupPayload>('/api/startup');
          if (res.success && res.data) {
            applyStartupPayload(res.data);
            if (!silent) setBootLoading(false);
            return;
          }
          lastError = res.message || lastError;
        } catch {
          lastError = 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์';
        }
        if (!silent && attempt < 2) {
          await new Promise((r) => setTimeout(r, 700));
        }
      }

      if (!silent) {
        setBootError(lastError);
        setBootLoading(false);
      }
    },
    [applyStartupPayload]
  );

  useEffect(() => {
    void loadStartup();
  }, [loadStartup]);

  // Preload view bundles unobtrusively right after startup so tab navigation is instant
  useEffect(() => {
    if (bootLoading || bootError) return;
    void import('./components/DashboardView');

    const prefetchAll = () => {
      void import('./components/ProjectsView');
      void import('./components/OperationsViews');
      void import('./components/ReportsView');
      void import('./components/ProjectDetailView');
      void import('./components/AdminViews');
      preloadApiGet('/api/projects');
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(prefetchAll, { timeout: 900 });
      return () => w.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(prefetchAll, 250);
    return () => window.clearTimeout(timer);
  }, [bootLoading, bootError]);

  const loadAppContext = useCallback(async () => {
    const res = await apiFetch<{
      settings: PublicSettings;
      departments: DepartmentRecord[];
      users: UserRecord[];
      notifications: DashboardData['notifications'];
      revision?: string;
    }>('/api/app-context');
    if (res.success && res.data) {
      setSettings(res.data.settings);
      setDepartments(res.data.departments);
      setUsers(res.data.users);
      setNotifications(res.data.notifications);
      setCachedApiData('/api/departments', res.data.departments);
      setCachedApiData('/api/users', res.data.users);
      if (res.data.revision) {
        setLastKnownRevision(res.data.revision);
      }
    }
  }, []);

  useEffect(() => {
    if (bootLoading || bootError) return;
    const token = isAdmin ? getAuthToken() : null;
    startRealtimeSync(token, async () => {
      await loadStartup({ silent: true });
      emitRealtimeRefresh();
    });
    return () => {
      stopRealtimeSync();
    };
  }, [bootLoading, bootError, isAdmin, loadStartup]);

  const handleAdminUnlockSuccess = async (user: UserRecord, latestSettings: PublicSettings) => {
    setAdminUser(user);
    setSettings(latestSettings);
    setAdminModalOpen(false);
    setProfileOpen(false);
    await loadAppContext();
    emitRealtimeRefresh();
  };

  const handleLockAdmin = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setAuthToken(null);
    setAdminUser(null);
    setProfileOpen(false);
    setNotifOpen(false);
    if (activeView === 'settings' || activeView === 'logs') {
      setActiveView('dashboard');
    }
    await loadStartup({ silent: true });
    emitRealtimeRefresh();
    notify('info', 'ล็อกสิทธิ์ผู้ดูแลระบบแล้ว', 'กลับสู่โหมดผู้ใช้งานทั่วไป');
  };

  const executeHeaderGoogleAction = async () => {
    const mode = googleConfirmMode;
    setGoogleConfirmMode(null);
    if (!mode) return;
    setGoogleSyncing(true);
    try {
      const endpoint = mode === 'provision' ? '/api/google/provision' : '/api/google/sync';
      const res = await apiFetch<{ settings: PublicSettings; importedFromSheet?: boolean }>(endpoint, {
        method: 'POST',
        body: mode === 'provision' ? JSON.stringify({ mode: 'auto' }) : undefined,
      });
      if (!res.success || !res.data) {
        notify('error', 'ดำเนินการ Google Sheets & Drive ไม่สำเร็จ', res.message);
        return;
      }
      setSettings(res.data.settings);
      if (res.data.importedFromSheet) {
        await loadStartup({ silent: true });
        emitRealtimeRefresh();
      }
      notify(
        'success',
        res.data.importedFromSheet
          ? 'ดึงข้อมูลจาก Google Sheet สำเร็จ'
          : 'บันทึกข้อมูลไปยัง Google Sheets & Drive สำเร็จ',
        res.message
      );
    } finally {
      setGoogleSyncing(false);
    }
  };

  const openProjectDetail = (projectId: string) => {
    setSelectedProjectId(projectId);
    setActiveView('project-detail');
    setNotifOpen(false);
    setMobileMenuOpen(false);
  };

  const openReportForProject = (projectId: string) => {
    setReportProjectId(projectId);
    setActiveView('reports');
  };

  const navigateTo = (view: string) => {
    const v = view as ActiveView;
    setActiveView(v);
    setMobileMenuOpen(false);
    setNotifOpen(false);
    setProfileOpen(false);
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#F8F8F6]">
        <LoadingOverlay visible={true} label="กำลังเชื่อมต่อระบบบริหารจัดการโครงการ..." />
      </div>
    );
  }

  if (bootError || !settings) {
    return (
      <div className="min-h-screen bg-[#F8F8F6] flex items-center justify-center p-4">
        <div className="pastel-card max-w-md w-full p-7 text-center space-y-4 animate-modal-in">
          <div className="w-14 h-14 rounded-2xl grad-pink text-white flex items-center justify-center mx-auto">
            <Building2 className="w-7 h-7" />
          </div>
          <h2 className="font-mitr font-semibold text-lg text-[#262626]">ไม่สามารถเชื่อมต่อระบบได้ชั่วคราว</h2>
          <p className="text-sm text-[#777777] leading-relaxed">
            {bootError || 'เซิร์ฟเวอร์กำลังเริ่มต้นหรือยังไม่พร้อมให้บริการในขณะนี้'}
          </p>
          <button
            type="button"
            onClick={() => void loadStartup()}
            className="btn-pastel btn-primary px-6 py-3 text-sm w-full"
          >
            ลองเชื่อมต่ออีกครั้ง
          </button>
        </div>
      </div>
    );
  }

  const roleTitle = isAdmin ? 'ผู้ดูแลระบบ (Admin)' : 'ใช้งานได้ทุกส่วนงานทั่วไป';

  const SidebarContent = (isMobile: boolean) => (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 px-4 py-5 border-b border-[#ECECEC]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#F8F8F6] border border-[#ECECEC] overflow-hidden shrink-0 flex items-center justify-center">
            {settings.logoUrl ? (
              <img
                src={settings.logoUrl}
                alt={settings.schoolName}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <Building2 className="w-5 h-5 text-[#745CE9]" />
            )}
          </div>
          {(!sidebarCollapsed || isMobile) && (
            <div className="min-w-0">
              <p className="font-mitr font-semibold text-sm text-[#262626] truncate">{settings.systemName}</p>
              <p className="text-[11px] text-[#777777] truncate">ปีงบประมาณ {settings.defaultFiscalYear}</p>
            </div>
          )}
        </div>
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="p-1.5 rounded-xl bg-[#F8F8F6] text-[#777777] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="hidden lg:flex p-1.5 rounded-xl bg-[#F8F8F6] hover:bg-[#ECECEC] text-[#777777] cursor-pointer"
            title={sidebarCollapsed ? 'ขยายเมนู' : 'ย่อเมนู'}
          >
            {sidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto p-3 space-y-1">
        {MENU_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive =
            activeView === item.id || (activeView === 'project-detail' && item.id === 'projects');
          const showLock = item.adminOnly && !isAdmin;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigateTo(item.id)}
              onMouseEnter={() => preloadViewAssets(item.id, isAdmin)}
              onFocus={() => preloadViewAssets(item.id, isAdmin)}
              title={sidebarCollapsed && !isMobile ? item.label : undefined}
              className={`sidebar-item w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-[14px] text-sm font-mitr font-medium cursor-pointer ${
                isActive ? item.activeGrad : `text-[#262626] ${item.pastelBg}`
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon className={`sidebar-icon w-5 h-5 shrink-0 ${isActive ? 'text-white' : item.accentText}`} />
                {(!sidebarCollapsed || isMobile) && (
                  <span className="sidebar-label truncate text-left">{item.label}</span>
                )}
              </span>
              {showLock && (!sidebarCollapsed || isMobile) && (
                <Lock className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-white/90' : 'text-[#777777]'}`} />
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#ECECEC]">
        {isAdmin ? (
          <button
            type="button"
            onClick={handleLockAdmin}
            className="sidebar-item w-full flex items-center gap-3 px-3.5 py-2.5 rounded-[14px] text-sm font-mitr font-medium text-[#D12E73] hover:bg-[#ED438B]/10 cursor-pointer"
          >
            <LogOut className="sidebar-icon w-5 h-5 shrink-0" />
            {(!sidebarCollapsed || isMobile) && <span className="sidebar-label">ล็อกสิทธิ์ Admin</span>}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              setAdminModalOpen(true);
            }}
            className="sidebar-item w-full flex items-center gap-3 px-3.5 py-2.5 rounded-[14px] text-sm font-mitr font-medium text-[#745CE9] hover:bg-[#745CE9]/10 cursor-pointer"
          >
            <ShieldCheck className="sidebar-icon w-5 h-5 shrink-0" />
            {(!sidebarCollapsed || isMobile) && <span className="sidebar-label">ปลดล็อกสิทธิ์ Admin</span>}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8F8F6] flex">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />

      {/* Desktop / Tablet Sidebar */}
      <aside
        className={`no-print hidden md:flex flex-col bg-white border-r border-[#ECECEC] shadow-[4px_0_24px_-12px_rgba(38,38,38,0.08)] sticky top-0 h-screen shrink-0 transition-all duration-200 ${
          sidebarCollapsed ? 'w-20' : 'w-64'
        }`}
      >
        {SidebarContent(false)}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen && (
        <div
          className="no-print fixed inset-0 z-50 bg-[#262626]/40 md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <aside className="w-72 h-full bg-white shadow-2xl animate-toast-in">
            {SidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Floating White Rounded Header */}
        <header className="no-print sticky top-3 z-30 mx-3 sm:mx-6 mt-3">
          <div className="bg-white border border-[#ECECEC] rounded-[20px] shadow-[0_10px_30px_-10px_rgba(38,38,38,0.08)] px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="md:hidden p-2 rounded-xl bg-[#F8F8F6] text-[#262626] cursor-pointer"
                aria-label="เปิดเมนู"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="w-10 h-10 rounded-xl bg-[#F8F8F6] border border-[#ECECEC] overflow-hidden shrink-0 hidden sm:flex items-center justify-center">
                {settings.logoUrl ? (
                  <img
                    src={settings.logoUrl}
                    alt={settings.schoolName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Building2 className="w-5 h-5 text-[#745CE9]" />
                )}
              </div>
              <div className="min-w-0">
                <h1 className="font-mitr font-semibold text-sm sm:text-base text-[#262626] truncate">
                  {settings.schoolName}
                </h1>
                <p className="text-[11px] text-[#777777] truncate">{settings.systemName}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0 relative">
              {/* Server-Side Google Sheets & Drive Quick Sync (Admin only) */}
              {isAdmin && settings.googleConfigured && (
                <div className="hidden md:flex items-center">
                  {!settings.googleSheetId || !settings.googleDriveFolderId ? (
                    <button
                      type="button"
                      disabled={googleSyncing}
                      onClick={() => setGoogleConfirmMode('provision')}
                      className="btn-pastel btn-success px-3.5 py-2 text-xs"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${googleSyncing ? 'animate-spin' : ''}`} />
                      {googleSyncing ? 'กำลังสร้าง...' : 'สร้าง Sheet & Drive'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={googleSyncing}
                      onClick={() => setGoogleConfirmMode('sync')}
                      className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
                      title="ซิงค์ข้อมูลไปยัง Google Sheets & Drive"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-[#26B96E] ${googleSyncing ? 'animate-spin' : ''}`} />
                      {googleSyncing ? 'กำลังซิงค์...' : 'ซิงค์ Google Sheet'}
                    </button>
                  )}
                </div>
              )}

              {/* Notification Bell */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen((v) => !v);
                    setProfileOpen(false);
                  }}
                  className="w-10 h-10 rounded-xl bg-[#F8F8F6] hover:bg-[#ECECEC] flex items-center justify-center text-[#262626] transition-colors relative cursor-pointer"
                  aria-label="การแจ้งเตือน"
                >
                  <Bell className="w-4.5 h-4.5" />
                  {notifications.length > 0 && (
                    <span className="absolute -top-1 -right-1 w-4.5 h-4.5 rounded-full grad-pink text-white text-[10px] font-mitr flex items-center justify-center tabular-nums">
                      {notifications.length}
                    </span>
                  )}
                </button>
                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-80 bg-white border border-[#ECECEC] rounded-[20px] shadow-[0_18px_45px_-12px_rgba(38,38,38,0.18)] p-4 z-50 animate-modal-in">
                    <p className="font-mitr font-medium text-sm text-[#262626] mb-2">การแจ้งเตือนล่าสุด</p>
                    {notifications.length === 0 ? (
                      <p className="text-xs text-[#777777] py-4 text-center">ไม่มีรายการแจ้งเตือนเร่งด่วน</p>
                    ) : (
                      <div className="divide-y divide-[#ECECEC] max-h-64 overflow-y-auto">
                        {notifications.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => n.projectId && openProjectDetail(n.projectId)}
                            className="w-full text-left py-2.5 px-1 hover:bg-[#F8F8F6] rounded-lg cursor-pointer"
                          >
                            <p className="text-xs font-medium text-[#262626]">{n.title}</p>
                            <p className="text-[11px] text-[#777777] truncate mt-0.5">{n.detail}</p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Admin / Public Mode Control */}
              {isAdmin ? (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen((v) => !v);
                      setNotifOpen(false);
                    }}
                    className="flex items-center gap-2.5 pl-2 pr-3 py-1.5 rounded-xl bg-[#F8F8F6] hover:bg-[#ECECEC]/70 transition-colors cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-lg grad-purple text-white font-mitr font-semibold text-xs flex items-center justify-center shrink-0">
                      {activeActor.fullName.slice(0, 1)}
                    </div>
                    <div className="hidden sm:block text-left max-w-[160px]">
                      <p className="text-xs font-medium text-[#262626] truncate">{activeActor.fullName}</p>
                      <p className="text-[10px] text-[#745CE9] truncate font-medium">{roleTitle}</p>
                    </div>
                    <ChevronDown className="w-3.5 h-3.5 text-[#777777]" />
                  </button>

                  {profileOpen && (
                    <div className="absolute right-0 mt-2 w-60 bg-white border border-[#ECECEC] rounded-[18px] shadow-[0_18px_45px_-12px_rgba(38,38,38,0.18)] p-3 z-50 animate-modal-in">
                      <div className="px-2 py-2 border-b border-[#ECECEC]">
                        <p className="font-mitr font-medium text-sm text-[#262626]">{activeActor.fullName}</p>
                        <p className="text-xs text-[#777777]">{activeActor.departmentName}</p>
                        <p className="text-[11px] text-[#745CE9] mt-0.5">{roleTitle}</p>
                      </div>
                      <button
                        type="button"
                        onClick={handleLockAdmin}
                        className="w-full mt-2 flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-[#D12E73] hover:bg-[#ED438B]/10 cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        ล็อกสิทธิ์ผู้ดูแลระบบ
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAdminModalOpen(true)}
                  className="btn-pastel btn-secondary px-3.5 py-2 text-xs"
                  title="ยืนยันตัวตนผู้ดูแลระบบเพื่อแก้ไขฝ่ายงาน ตั้งค่า สำรองข้อมูล และ Audit Log"
                >
                  <ShieldCheck className="w-4 h-4 text-[#745CE9]" />
                  <span className="hidden sm:inline">เข้าสู่ระบบ Admin</span>
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Main Content Viewport */}
        <main className="flex-1 p-3 sm:p-6">
          <Suspense
            fallback={
              <div className="space-y-5">
                <SkeletonCards count={4} />
                <SkeletonTable rows={5} />
              </div>
            }
          >
            {activeView === 'dashboard' && (
              <DashboardView
                user={activeActor}
                settings={settings}
                departments={departments}
                onOpenProject={openProjectDetail}
                onNavigate={navigateTo}
                notify={notify}
              />
            )}
            {activeView === 'projects' && (
              <ProjectsView
                user={activeActor}
                settings={settings}
                departments={departments}
                users={users}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'project-detail' && selectedProjectId && (
              <ProjectDetailView
                projectId={selectedProjectId}
                user={activeActor}
                settings={settings}
                departments={departments}
                users={users}
                onBack={() => navigateTo('projects')}
                onOpenReportPrint={openReportForProject}
                notify={notify}
              />
            )}
            {activeView === 'activities' && (
              <ActivitiesView
                user={activeActor}
                settings={settings}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'budgets' && (
              <BudgetsView
                user={activeActor}
                settings={settings}
                departments={departments}
                onOpenProject={openProjectDetail}
              />
            )}
            {activeView === 'expenses' && (
              <ExpensesView
                user={activeActor}
                settings={settings}
                departments={departments}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'progress' && (
              <ProgressView
                user={activeActor}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'reports' && (
              <ReportsView
                initialProjectId={reportProjectId}
                user={activeActor}
                settings={settings}
                notify={notify}
              />
            )}
            {activeView === 'files' && <FilesView user={activeActor} settings={settings} notify={notify} />}
            {activeView === 'departments' && (
              <DepartmentsView
                isAdmin={isAdmin}
                onRequireAdmin={() => setAdminModalOpen(true)}
                onDepartmentsChanged={loadAppContext}
                notify={notify}
              />
            )}
            {activeView === 'settings' &&
              (isAdmin && adminUser ? (
                <SettingsView
                  user={adminUser}
                  settings={settings}
                  onSettingsSaved={(updated) => setSettings(updated)}
                  onDataRestored={loadAppContext}
                  notify={notify}
                />
              ) : (
                <LoginView
                  settings={settings}
                  onLoginSuccess={handleAdminUnlockSuccess}
                  onSettingsUpdated={() => loadStartup({ silent: true })}
                  onCancel={() => navigateTo('dashboard')}
                  notify={notify}
                />
              ))}
            {activeView === 'logs' &&
              (isAdmin ? (
                <LogsView />
              ) : (
                <LoginView
                  settings={settings}
                  onLoginSuccess={handleAdminUnlockSuccess}
                  onSettingsUpdated={() => loadStartup({ silent: true })}
                  onCancel={() => navigateTo('dashboard')}
                  notify={notify}
                />
              ))}
          </Suspense>
        </main>

        <Modal
          open={adminModalOpen}
          onClose={() => setAdminModalOpen(false)}
          title="เข้าสู่ระบบผู้ดูแลระบบ (Admin)"
          size="compact"
          maxWidth="max-w-lg"
        >
          <AdminUnlockPanel
            settings={settings}
            onLoginSuccess={handleAdminUnlockSuccess}
            onSettingsUpdated={() => loadStartup({ silent: true })}
            onCancel={() => setAdminModalOpen(false)}
            notify={notify}
          />
        </Modal>

        <ConfirmationModal
          open={Boolean(googleConfirmMode)}
          onClose={() => setGoogleConfirmMode(null)}
          onConfirm={executeHeaderGoogleAction}
          title={
            googleConfirmMode === 'provision'
              ? 'สร้าง Google Sheet และ Google Drive อัตโนมัติ'
              : 'ซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive'
          }
          message={
            googleConfirmMode === 'provision'
              ? 'ระบบจะสร้างไฟล์ Google Sheets (10 แท็บ) และโฟลเดอร์ Google Drive (ฝ่ายงาน > ปีงบประมาณ > โครงการ) โดยอัตโนมัติ พร้อมนำข้อมูลและไฟล์เอกสารทั้งหมดเข้าไปจัดเก็บ ต้องการดำเนินการหรือไม่?'
              : 'ระบบจะอัปเดตข้อมูลทั้ง 10 แท็บใน Google Sheets ให้ตรงกับข้อมูลล่าสุด และอัปโหลดเอกสารที่ยังไม่มีขึ้น Google Drive ต้องการดำเนินการหรือไม่?'
          }
          confirmLabel={googleConfirmMode === 'provision' ? 'สร้างและซิงค์ข้อมูล' : 'ยืนยันซิงค์ข้อมูล'}
          tone="primary"
        />

        {/* Clean Footer */}
        <footer className="no-print px-6 py-4 text-center text-xs text-[#777777] border-t border-[#ECECEC] bg-white/60">
          {settings.footerText}
        </footer>
      </div>
    </div>
  );
}
