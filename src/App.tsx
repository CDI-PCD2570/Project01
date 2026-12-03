import React, { useCallback, useEffect, useState } from 'react';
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
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  Settings as SettingsIcon,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch, setAuthToken } from './lib/api';
import { initGoogleAuth, subscribeGoogleAuth, googleSignIn, GoogleUnauthorizedDomainError } from './lib/googleAuth';
import type { GoogleAuthSnapshot } from './lib/googleAuth';
import type { DashboardData, DepartmentRecord, PublicSettings, UserRecord, UserRole } from './types';
import { DepartmentsView, LogsView, SettingsView, UsersView } from './components/AdminViews';
import { DashboardView } from './components/DashboardView';
import { GoogleSignInButton } from './components/GoogleWorkspacePanel';
import { LoginView } from './components/LoginView';
import { ActivitiesView, BudgetsView, ExpensesView, FilesView, ProgressView } from './components/OperationsViews';
import { ProjectDetailView } from './components/ProjectDetailView';
import { ProjectsView } from './components/ProjectsView';
import { ReportsView } from './components/ReportsView';
import { ConfirmationModal, LoadingOverlay, ToastContainer } from './components/UiKit';
import type { ToastItem } from './components/UiKit';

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
  | 'users'
  | 'departments'
  | 'settings'
  | 'logs';

interface MenuItem {
  id: ActiveView;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  activeGrad: string;
  pastelBg: string;
  accentText: string;
  roles: UserRole[];
}

const MENU_ITEMS: MenuItem[] = [
  {
    id: 'dashboard',
    label: 'หน้าแรก / Dashboard',
    icon: LayoutDashboard,
    activeGrad: 'grad-orange text-white shadow-[0_8px_18px_-4px_rgba(255,138,36,0.4)]',
    pastelBg: 'hover:bg-[#FF8A24]/10',
    accentText: 'text-[#FF8A24]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'projects',
    label: 'จัดการโครงการ',
    icon: FolderKanban,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.4)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'activities',
    label: 'กิจกรรมย่อย',
    icon: ListChecks,
    activeGrad: 'grad-orange text-white shadow-[0_8px_18px_-4px_rgba(255,138,36,0.4)]',
    pastelBg: 'hover:bg-[#FF8A24]/10',
    accentText: 'text-[#FF8A24]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'budgets',
    label: 'งบประมาณโครงการ',
    icon: Wallet,
    activeGrad: 'grad-green text-white shadow-[0_8px_18px_-4px_rgba(38,185,110,0.4)]',
    pastelBg: 'hover:bg-[#26B96E]/10',
    accentText: 'text-[#26B96E]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'expenses',
    label: 'ทะเบียนเบิกจ่าย',
    icon: Receipt,
    activeGrad: 'grad-blue text-white shadow-[0_8px_18px_-4px_rgba(55,123,234,0.4)]',
    pastelBg: 'hover:bg-[#377BEA]/10',
    accentText: 'text-[#377BEA]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'progress',
    label: 'ติดตามความก้าวหน้า',
    icon: TrendingUp,
    activeGrad: 'grad-teal text-white shadow-[0_8px_18px_-4px_rgba(32,191,193,0.4)]',
    pastelBg: 'hover:bg-[#20BFC1]/10',
    accentText: 'text-[#20BFC1]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'reports',
    label: 'รายงานผลโครงการ',
    icon: FileText,
    activeGrad: 'grad-pink text-white shadow-[0_8px_18px_-4px_rgba(237,67,139,0.4)]',
    pastelBg: 'hover:bg-[#ED438B]/10',
    accentText: 'text-[#ED438B]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'files',
    label: 'คลังเอกสารโครงการ',
    icon: FolderOpen,
    activeGrad: 'grad-teal text-white shadow-[0_8px_18px_-4px_rgba(32,191,193,0.4)]',
    pastelBg: 'hover:bg-[#20BFC1]/10',
    accentText: 'text-[#20BFC1]',
    roles: ['user', 'head', 'admin'],
  },
  {
    id: 'users',
    label: 'ผู้ใช้งานระบบ',
    icon: Users,
    activeGrad: 'grad-blue text-white shadow-[0_8px_18px_-4px_rgba(55,123,234,0.4)]',
    pastelBg: 'hover:bg-[#377BEA]/10',
    accentText: 'text-[#377BEA]',
    roles: ['admin'],
  },
  {
    id: 'departments',
    label: 'ฝ่ายงาน / กลุ่มงาน',
    icon: Building2,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.4)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
    roles: ['admin'],
  },
  {
    id: 'settings',
    label: 'ตั้งค่า & สำรองข้อมูล',
    icon: SettingsIcon,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.35)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
    roles: ['admin'],
  },
  {
    id: 'logs',
    label: 'Audit Log ระบบ',
    icon: History,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.35)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
    roles: ['admin'],
  },
];

export default function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [currentUser, setCurrentUser] = useState<UserRecord | null>(null);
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
  const [googleAuth, setGoogleAuth] = useState<GoogleAuthSnapshot>({
    connected: false,
    user: null,
    accessToken: null,
  });
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [googleConfirmMode, setGoogleConfirmMode] = useState<null | 'provision' | 'sync'>(null);
  const [googleSyncing, setGoogleSyncing] = useState(false);
  const [googleDomainError, setGoogleDomainError] = useState<{ hostname: string; consoleUrl: string } | null>(null);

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

  const loadBootstrap = useCallback(async () => {
    setBootLoading(true);
    setBootError(null);
    let lastError = 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้';

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await apiFetch<{ settings: PublicSettings; departments: DepartmentRecord[] }>('/api/bootstrap');
        if (res.success && res.data) {
          setSettings(res.data.settings);
          setDepartments(res.data.departments);
          setBootLoading(false);
          return;
        }
        lastError = res.message || lastError;
      } catch {
        lastError = 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์';
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    setBootError(lastError);
    setBootLoading(false);
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    const unsubAuth = initGoogleAuth();
    const unsubSnap = subscribeGoogleAuth(setGoogleAuth);
    return () => {
      unsubAuth();
      unsubSnap();
    };
  }, []);

  const loadPostLoginContext = useCallback(async () => {
    const [dRes, uRes, dashRes] = await Promise.all([
      apiFetch<DepartmentRecord[]>('/api/departments'),
      apiFetch<UserRecord[]>('/api/users'),
      apiFetch<DashboardData>('/api/dashboard'),
    ]);
    if (dRes.success && dRes.data) setDepartments(dRes.data);
    if (uRes.success && uRes.data) setUsers(uRes.data);
    if (dashRes.success && dashRes.data) setNotifications(dashRes.data.notifications);
  }, []);

  const handleLoginSuccess = async (user: UserRecord, latestSettings: PublicSettings) => {
    setCurrentUser(user);
    setSettings(latestSettings);
    setActiveView('dashboard');
    await loadPostLoginContext();
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setAuthToken(null);
    setCurrentUser(null);
    setProfileOpen(false);
    setNotifOpen(false);
    setActiveView('dashboard');
    notify('info', 'ออกจากระบบเรียบร้อยแล้ว');
  };

  const handleHeaderGoogleSignIn = async () => {
    setGoogleSigningIn(true);
    setGoogleDomainError(null);
    try {
      await googleSignIn();
      notify('success', 'เชื่อมต่อบัญชี Google สำเร็จ');
      if (!settings?.googleSheetId || !settings?.googleDriveFolderId) {
        setGoogleConfirmMode('provision');
      }
    } catch (err) {
      if (err instanceof GoogleUnauthorizedDomainError) {
        setGoogleDomainError({ hostname: err.hostname, consoleUrl: err.consoleUrl });
      }
      notify(
        'error',
        'เชื่อมต่อบัญชี Google ไม่สำเร็จ',
        err instanceof Error ? err.message : 'กรุณาอนุญาตการเปิดหน้าต่างป๊อปอัปและลองใหม่อีกครั้ง'
      );
    } finally {
      setGoogleSigningIn(false);
    }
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
        await loadPostLoginContext();
      }
      notify(
        'success',
        res.data.importedFromSheet ? 'ดึงข้อมูลจาก Google Sheet สำเร็จ' : 'บันทึกข้อมูลไปยัง Google Sheets & Drive สำเร็จ',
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
            onClick={() => loadBootstrap()}
            className="btn-pastel btn-primary px-6 py-3 text-sm w-full"
          >
            ลองเชื่อมต่ออีกครั้ง
          </button>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
        <LoginView
          settings={settings}
          onLoginSuccess={handleLoginSuccess}
          onSettingsUpdated={loadBootstrap}
          notify={notify}
        />
      </>
    );
  }

  const permittedMenu = MENU_ITEMS.filter((m) => m.roles.includes(currentUser.role));
  const roleTitle =
    currentUser.role === 'admin'
      ? 'ผู้ดูแลระบบ (Admin)'
      : currentUser.role === 'head'
        ? 'หัวหน้าฝ่าย / ผอ.กลุ่ม'
        : 'ผู้ใช้งานทั่วไป';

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
        {permittedMenu.map((item) => {
          const Icon = item.icon;
          const isActive =
            activeView === item.id || (activeView === 'project-detail' && item.id === 'projects');
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigateTo(item.id)}
              title={sidebarCollapsed && !isMobile ? item.label : undefined}
              className={`sidebar-item w-full flex items-center gap-3 px-3.5 py-2.5 rounded-[14px] text-sm font-mitr font-medium cursor-pointer ${
                isActive ? item.activeGrad : `text-[#262626] ${item.pastelBg}`
              }`}
            >
              <Icon className={`sidebar-icon w-5 h-5 shrink-0 ${isActive ? 'text-white' : item.accentText}`} />
              {(!sidebarCollapsed || isMobile) && (
                <span className="sidebar-label truncate text-left">{item.label}</span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#ECECEC]">
        <button
          type="button"
          onClick={handleLogout}
          className="sidebar-item w-full flex items-center gap-3 px-3.5 py-2.5 rounded-[14px] text-sm font-mitr font-medium text-[#D12E73] hover:bg-[#ED438B]/10 cursor-pointer"
        >
          <LogOut className="sidebar-icon w-5 h-5 shrink-0" />
          {(!sidebarCollapsed || isMobile) && <span className="sidebar-label">ออกจากระบบ</span>}
        </button>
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
          className="no-print fixed inset-0 z-50 bg-[#262626]/35 backdrop-blur-xs md:hidden"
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
              {/* Google Sheets & Drive Quick Connect / Sync */}
              <div className="hidden md:flex items-center">
                {!googleAuth.connected ? (
                  <GoogleSignInButton
                    onClick={handleHeaderGoogleSignIn}
                    disabled={googleSigningIn}
                    label={googleSigningIn ? 'กำลังเชื่อมต่อ...' : 'เชื่อมต่อ Google'}
                  />
                ) : !settings.googleSheetId || !settings.googleDriveFolderId ? (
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
                    title={googleAuth.user?.email || 'ซิงค์ข้อมูลไปยัง Google Sheets & Drive'}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-[#26B96E] ${googleSyncing ? 'animate-spin' : ''}`} />
                    {googleSyncing ? 'กำลังซิงค์...' : 'ซิงค์ Google Sheet'}
                  </button>
                )}
              </div>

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

              {/* User Profile Dropdown */}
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
                    {currentUser.fullName.slice(0, 1)}
                  </div>
                  <div className="hidden sm:block text-left max-w-[160px]">
                    <p className="text-xs font-medium text-[#262626] truncate">{currentUser.fullName}</p>
                    <p className="text-[10px] text-[#777777] truncate">{roleTitle}</p>
                  </div>
                  <ChevronDown className="w-3.5 h-3.5 text-[#777777]" />
                </button>

                {profileOpen && (
                  <div className="absolute right-0 mt-2 w-60 bg-white border border-[#ECECEC] rounded-[18px] shadow-[0_18px_45px_-12px_rgba(38,38,38,0.18)] p-3 z-50 animate-modal-in">
                    <div className="px-2 py-2 border-b border-[#ECECEC]">
                      <p className="font-mitr font-medium text-sm text-[#262626]">{currentUser.fullName}</p>
                      <p className="text-xs text-[#777777]">{currentUser.departmentName}</p>
                      <p className="text-[11px] text-[#745CE9] mt-0.5">{roleTitle}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full mt-2 flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-[#D12E73] hover:bg-[#ED438B]/10 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      ออกจากระบบ
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* Google Unauthorized Domain Helper Banner */}
        {googleDomainError && !googleAuth.connected && (
          <div className="no-print mx-3 sm:mx-6 mt-3 rounded-[16px] bg-rose-50 border border-rose-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-900">
            <div className="space-y-1 min-w-0">
              <p className="font-mitr font-medium text-rose-800">
                โดเมน &ldquo;{googleDomainError.hostname}&rdquo; ยังไม่ได้รับอนุญาตใน Firebase Authentication (auth/unauthorized-domain)
              </p>
              <p className="text-rose-700 leading-relaxed">
                เพิ่มชื่อโดเมนนี้ใน Firebase Console &rarr; Authentication &rarr; Settings &rarr; Authorized domains (หากใช้งานบน Vercel ควรเข้าผ่านโดเมนหลักที่อนุญาตไว้)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(googleDomainError.hostname);
                  notify('info', 'คัดลอกโดเมนแล้ว', googleDomainError.hostname);
                }}
                className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
              >
                คัดลอกโดเมน
              </button>
              <a
                href={googleDomainError.consoleUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-pastel btn-danger px-3 py-1.5 text-xs"
              >
                ตั้งค่า Authorized Domains
              </a>
              <button
                type="button"
                onClick={() => setGoogleDomainError(null)}
                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-100 cursor-pointer"
                aria-label="ปิด"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Google Auto-Sync Reconnect Bar (visible on desktop & mobile when OAuth token is not active in session) */}
        {!googleAuth.connected && (settings.googleSheetId || settings.isEphemeralServerless) && (
          <div className="no-print mx-3 sm:mx-6 mt-3 rounded-[16px] bg-white border border-[#ECECEC] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-[0_6px_18px_-10px_rgba(38,38,38,0.08)]">
            <p className="text-xs text-[#262626] leading-relaxed">
              {settings.googleSheetId
                ? 'การเชื่อมต่อ Google Sheets หลุดหลังรีเฟรชหน้าเว็บ — กดเชื่อมต่อบัญชี Google เพื่อให้ทุกการแก้ไขบันทึกขึ้น Sheet อัตโนมัติ'
                : 'เชื่อมต่อบัญชี Google เพื่อซิงค์และสำรองข้อมูลทั้งหมดลง Google Sheets & Google Drive อัตโนมัติ (ป้องกันข้อมูลรีเซ็ตเมื่อเซิร์ฟเวอร์รีสตาร์ท)'}
            </p>
            <GoogleSignInButton
              onClick={handleHeaderGoogleSignIn}
              disabled={googleSigningIn}
              label={googleSigningIn ? 'กำลังเชื่อมต่อ...' : 'เชื่อมต่อ Google'}
            />
          </div>
        )}

        {/* Main Content Viewport */}
        <main className="flex-1 p-3 sm:p-6">
          {activeView === 'dashboard' && (
            <DashboardView
              user={currentUser}
              settings={settings}
              departments={departments}
              onOpenProject={openProjectDetail}
              onNavigate={navigateTo}
              notify={notify}
            />
          )}
          {activeView === 'projects' && (
            <ProjectsView
              user={currentUser}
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
              user={currentUser}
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
              user={currentUser}
              settings={settings}
              onOpenProject={openProjectDetail}
              notify={notify}
            />
          )}
          {activeView === 'budgets' && (
            <BudgetsView
              user={currentUser}
              settings={settings}
              departments={departments}
              onOpenProject={openProjectDetail}
            />
          )}
          {activeView === 'expenses' && (
            <ExpensesView
              user={currentUser}
              settings={settings}
              departments={departments}
              onOpenProject={openProjectDetail}
              notify={notify}
            />
          )}
          {activeView === 'progress' && (
            <ProgressView
              user={currentUser}
              onOpenProject={openProjectDetail}
              notify={notify}
            />
          )}
          {activeView === 'reports' && (
            <ReportsView
              initialProjectId={reportProjectId}
              user={currentUser}
              settings={settings}
              notify={notify}
            />
          )}
          {activeView === 'files' && <FilesView user={currentUser} settings={settings} notify={notify} />}
          {activeView === 'users' && currentUser.role === 'admin' && (
            <UsersView
              departments={departments}
              onUsersChanged={loadPostLoginContext}
              notify={notify}
            />
          )}
          {activeView === 'departments' && currentUser.role === 'admin' && (
            <DepartmentsView
              onDepartmentsChanged={loadPostLoginContext}
              notify={notify}
            />
          )}
          {activeView === 'settings' && currentUser.role === 'admin' && (
            <SettingsView
              user={currentUser}
              settings={settings}
              googleAuth={googleAuth}
              onSettingsSaved={(updated) => setSettings(updated)}
              onDataRestored={loadPostLoginContext}
              notify={notify}
            />
          )}
          {activeView === 'logs' && currentUser.role === 'admin' && <LogsView />}
        </main>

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
              ? 'ระบบจะสร้างไฟล์ Google Sheets (10 แท็บ) และโฟลเดอร์ Google Drive (ฝ่ายงาน > ปีงบประมาณ > โครงการ) ในบัญชี Google ของท่าน พร้อมนำข้อมูลและไฟล์เอกสารทั้งหมดเข้าไปจัดเก็บอัตโนมัติ ต้องการดำเนินการหรือไม่?'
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
