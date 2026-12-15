import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  FileText,
  FolderKanban,
  FolderOpen,
  History,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Lock,
  Menu,
  Receipt,
  RefreshCw,
  Settings as SettingsIcon,
  TrendingUp,
  Unlock,
  Wallet,
  X,
} from 'lucide-react';
import {
  apiFetch,
  clearApiCache,
  formatThaiDate,
  getAuthToken,
  patchStartupSnapshot,
  preloadApiGet,
  readStartupSnapshot,
  readStoredAuthToken,
  setAuthToken,
  setCachedApiData,
  writeStartupSnapshot,
} from './lib/api';
import {
  emitRealtimeRefresh,
  setLastKnownRevision,
  startRealtimeSync,
  stopRealtimeSync,
} from './lib/realtime';
import type {
  ActivityRecord,
  DashboardData,
  DepartmentRecord,
  ProjectRecord,
  ProjectStatusRecord,
  PublicSettings,
  UserRecord,
} from './types';
import { DashboardView } from './components/DashboardView';
import { LoginView, PasscodeUnlockPanel } from './components/LoginView';
import { ConfirmationModal, Modal, SkeletonCards, SkeletonTable, ToastContainer, TransparentLogo } from './components/UiKit';
import type { ToastItem } from './components/UiKit';

const MODULE_RELOAD_GUARD_KEY = 'pms:module_reload_at';

function isDynamicImportError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    msg.includes('ChunkLoadError')
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const mod = await importer();
        if (typeof window !== 'undefined') {
          try {
            window.sessionStorage.removeItem(MODULE_RELOAD_GUARD_KEY);
          } catch {
            // ignore storage errors
          }
        }
        return mod;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        }
      }
    }
    if (typeof window !== 'undefined' && isDynamicImportError(lastErr)) {
      try {
        const prevReloadAt = Number(window.sessionStorage.getItem(MODULE_RELOAD_GUARD_KEY) || '0');
        const now = Date.now();
        if (!prevReloadAt || now - prevReloadAt > 15000) {
          window.sessionStorage.setItem(MODULE_RELOAD_GUARD_KEY, String(now));
          window.location.reload();
          return await new Promise<{ default: T }>(() => undefined);
        }
      } catch {
        // fall through to ErrorBoundary
      }
    }
    throw lastErr;
  });
}

function safePreload(importer: () => Promise<unknown>): void {
  void importer().catch(() => undefined);
}

interface ViewErrorBoundaryProps {
  resetKey: string;
  children: React.ReactNode;
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class ViewErrorBoundary extends React.Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  constructor(props: ViewErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ViewErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : 'ไม่สามารถโหลดหน้าจอนี้ได้ชั่วคราว',
    };
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="pastel-card p-8 text-center space-y-4 max-w-lg mx-auto my-6">
          <div className="w-12 h-12 rounded-2xl bg-[#FDECE9] text-[#C83E2B] flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
              ไม่สามารถโหลดหน้าจอนี้ได้ชั่วคราว
            </h3>
            <p className="text-xs text-[#515D7D] leading-relaxed">
              อาจเกิดจากการอัปเดตระบบหรือการเชื่อมต่อขัดข้องชั่วขณะ กรุณากดลองใหม่อีกครั้ง
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              className="btn-pastel btn-secondary px-4 py-2 text-xs sm:text-sm"
            >
              <RefreshCw className="w-4 h-4 btn-icon" />
              <span>ลองเปิดหน้านี้อีกครั้ง</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-pastel btn-primary px-4 py-2 text-xs sm:text-sm"
            >
              <span>รีเฟรชหน้าเว็บ</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const ProjectsView = lazyWithRetry(() =>
  import('./components/ProjectsView').then((m) => ({ default: m.ProjectsView }))
);
const ProjectStatusView = lazyWithRetry(() =>
  import('./components/ProjectStatusView').then((m) => ({ default: m.ProjectStatusView }))
);
const ProjectDetailView = lazyWithRetry(() =>
  import('./components/ProjectDetailView').then((m) => ({ default: m.ProjectDetailView }))
);
const ActivitiesView = lazyWithRetry(() =>
  import('./components/OperationsViews').then((m) => ({ default: m.ActivitiesView }))
);
const BudgetsView = lazyWithRetry(() =>
  import('./components/OperationsViews').then((m) => ({ default: m.BudgetsView }))
);
const ExpensesView = lazyWithRetry(() =>
  import('./components/OperationsViews').then((m) => ({ default: m.ExpensesView }))
);
const ProgressView = lazyWithRetry(() =>
  import('./components/OperationsViews').then((m) => ({ default: m.ProgressView }))
);
const QuarterlyReportView = lazyWithRetry(() =>
  import('./components/QuarterlyReportView').then((m) => ({ default: m.QuarterlyReportView }))
);
const FilesView = lazyWithRetry(() =>
  import('./components/OperationsViews').then((m) => ({ default: m.FilesView }))
);
const ReportsView = lazyWithRetry(() =>
  import('./components/ReportsView').then((m) => ({ default: m.ReportsView }))
);
const DepartmentsView = lazyWithRetry(() =>
  import('./components/AdminViews').then((m) => ({ default: m.DepartmentsView }))
);
const SettingsView = lazyWithRetry(() =>
  import('./components/AdminViews').then((m) => ({ default: m.SettingsView }))
);
const LogsView = lazyWithRetry(() =>
  import('./components/AdminViews').then((m) => ({ default: m.LogsView }))
);

type ActiveView =
  | 'dashboard'
  | 'projects'
  | 'project-status'
  | 'project-detail'
  | 'activities'
  | 'budgets'
  | 'expenses'
  | 'progress'
  | 'quarterly'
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
  departmentName: 'ทุกกลุ่มงาน',
  role: 'user',
  status: 'active',
  createdAt: '',
  updatedAt: '',
};

function preloadViewAssets(viewId: ActiveView, isAdmin: boolean): void {
  switch (viewId) {
    case 'dashboard':
      preloadApiGet('/api/dashboard?');
      break;
    case 'projects':
      safePreload(() => import('./components/ProjectsView'));
      preloadApiGet('/api/projects');
      break;
    case 'project-status':
      safePreload(() => import('./components/ProjectStatusView'));
      preloadApiGet('/api/project-statuses');
      break;
    case 'project-detail':
      safePreload(() => import('./components/ProjectDetailView'));
      break;
    case 'activities':
      safePreload(() => import('./components/OperationsViews'));
      preloadApiGet('/api/activities');
      preloadApiGet('/api/projects');
      break;
    case 'budgets':
      safePreload(() => import('./components/OperationsViews'));
      preloadApiGet('/api/projects');
      break;
    case 'expenses':
      safePreload(() => import('./components/OperationsViews'));
      preloadApiGet('/api/expenses');
      preloadApiGet('/api/projects');
      preloadApiGet('/api/activities');
      break;
    case 'progress':
      safePreload(() => import('./components/OperationsViews'));
      preloadApiGet('/api/progress');
      preloadApiGet('/api/projects');
      preloadApiGet('/api/activities');
      break;
    case 'quarterly':
      safePreload(() => import('./components/QuarterlyReportView'));
      preloadApiGet('/api/projects');
      preloadApiGet('/api/activities');
      preloadApiGet('/api/expenses');
      preloadApiGet('/api/progress');
      break;
    case 'files':
      safePreload(() => import('./components/OperationsViews'));
      preloadApiGet('/api/files');
      preloadApiGet('/api/projects');
      break;
    case 'reports':
      safePreload(() => import('./components/ReportsView'));
      preloadApiGet('/api/projects');
      break;
    case 'departments':
      safePreload(() => import('./components/AdminViews'));
      if (isAdmin) preloadApiGet('/api/departments');
      break;
    case 'settings':
      safePreload(() => import('./components/AdminViews'));
      break;
    case 'logs':
      safePreload(() => import('./components/AdminViews'));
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
    id: 'project-status',
    label: 'สถานะโครงการ',
    icon: ClipboardCheck,
    activeGrad: 'grad-teal text-white shadow-[0_8px_18px_-4px_rgba(32,191,193,0.4)]',
    pastelBg: 'hover:bg-[#20BFC1]/10',
    accentText: 'text-[#20BFC1]',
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
    id: 'quarterly',
    label: 'รายงานรายไตรมาส',
    icon: BarChart3,
    activeGrad: 'grad-purple text-white shadow-[0_8px_18px_-4px_rgba(116,92,233,0.4)]',
    pastelBg: 'hover:bg-[#745CE9]/10',
    accentText: 'text-[#745CE9]',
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
    adminOnly: true,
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

const thaiFullDateFormatter = new Intl.DateTimeFormat('th-TH', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const thaiShortDateFormatter = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const thaiTimeFormatter = new Intl.DateTimeFormat('th-TH', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const LiveThaiClock = React.memo(function LiveThaiClock({
  mode,
}: {
  mode: 'sidebar-full' | 'sidebar-mini' | 'header';
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const dateText = thaiFullDateFormatter.format(now);
  const timeText = thaiTimeFormatter.format(now);

  if (mode === 'sidebar-mini') {
    return (
      <div
        className="rounded-[14px] border py-2 px-1 flex flex-col items-center justify-center text-center bg-white/10 border-white/12"
        title={`${dateText} · ${timeText} น.`}
      >
        <Clock className="w-4 h-4 mb-0.5 text-[#F26B1D]" />
        <span className="text-[11px] font-mitr font-semibold tabular-nums text-[#F3F0E6]">
          {timeText.slice(0, 5)}
        </span>
      </div>
    );
  }

  if (mode === 'sidebar-full') {
    return (
      <div className="rounded-[14px] border px-3.5 py-2.5 space-y-1 bg-white/10 border-white/12">
        <div className="flex items-center gap-2 text-[#F26B1D]">
          <Clock className="w-4 h-4 shrink-0" />
          <span className="font-mitr font-semibold text-sm tabular-nums text-[#F3F0E6]">
            {timeText} น.
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] leading-snug text-[#F3F0E6]/75">
          <CalendarDays className="w-3.5 h-3.5 shrink-0 text-[#F26B1D]" />
          <span className="truncate">{dateText}</span>
        </div>
      </div>
    );
  }

  const shortDateText = thaiShortDateFormatter.format(now);
  return (
    <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-[#FAF8F2] border border-[#DFD9C8]">
      <div className="w-8 h-8 rounded-lg bg-[#1C2B4F] text-[#F26B1D] flex items-center justify-center shrink-0">
        <Clock className="w-4 h-4" />
      </div>
      <div className="text-left">
        <p className="text-xs font-mitr font-semibold text-[#1C2B4F] tabular-nums leading-tight">
          {timeText} น.
        </p>
        <p className="text-[11px] text-[#515D7D] leading-tight hidden sm:block">
          {dateText}
        </p>
        <p className="text-[10px] text-[#515D7D] leading-tight sm:hidden">
          {shortDateText}
        </p>
      </div>
    </div>
  );
});

interface StartupPayload {
  settings: PublicSettings;
  departments: DepartmentRecord[];
  users: UserRecord[];
  notifications: DashboardData['notifications'];
  dashboard: DashboardData;
  projects?: ProjectRecord[];
  activities?: ActivityRecord[];
  projectStatuses?: ProjectStatusRecord[];
  authUser: UserRecord | null;
  isAdmin: boolean;
  revision?: string;
}

export default function App() {
  const initialSnapRef = useRef<StartupPayload | null>(readStartupSnapshot<StartupPayload>());

  const [unlockedActor, setUnlockedActor] = useState<UserRecord | null>(null);
  const [unlockModalOpen, setUnlockModalOpen] = useState(false);
  const pendingUnlockActionRef = useRef<(() => void) | null>(null);

  const [settings, setSettings] = useState<PublicSettings | null>(
    () => initialSnapRef.current?.settings ?? null
  );
  const [departments, setDepartments] = useState<DepartmentRecord[]>(
    () => initialSnapRef.current?.departments ?? []
  );
  const [users, setUsers] = useState<UserRecord[]>(
    () => initialSnapRef.current?.users ?? []
  );
  const [bootLoading, setBootLoading] = useState<boolean>(() => !initialSnapRef.current);
  const [bootError, setBootError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>('dashboard');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectDetailTab, setProjectDetailTab] = useState<'info' | 'activities'>('info');
  const [projectDetailTabKey, setProjectDetailTabKey] = useState(0);
  const [reportProjectId, setReportProjectId] = useState<string | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifFilter, setNotifFilter] = useState<'all' | 'activity' | 'project'>('all');
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const notifPanelRef = useRef<HTMLDivElement | null>(null);
  const [notifications, setNotifications] = useState<DashboardData['notifications']>(
    () => initialSnapRef.current?.notifications ?? []
  );
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [googleConfirmMode, setGoogleConfirmMode] = useState<null | 'provision' | 'sync'>(null);
  const [googleSyncing, setGoogleSyncing] = useState(false);

  useEffect(() => {
    if (!notifOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        notifContainerRef.current?.contains(target) ||
        notifPanelRef.current?.contains(target)
      ) {
        return;
      }
      setNotifOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [notifOpen]);

  const protectedUnlocked = Boolean(unlockedActor);
  const isAdmin = unlockedActor?.role === 'admin';
  const activeActor = unlockedActor || PUBLIC_USER;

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

  const requestUnlock = useCallback(
    (onUnlocked?: () => void): boolean => {
      if (unlockedActor) {
        onUnlocked?.();
        return true;
      }
      pendingUnlockActionRef.current = onUnlocked || null;
      setUnlockModalOpen(true);
      return false;
    },
    [unlockedActor]
  );

  const applyStartupPayload = useCallback((data: StartupPayload) => {
    setSettings(data.settings);
    setDepartments(data.departments);
    setUsers(data.users);
    setNotifications(data.notifications);
    setCachedApiData('/api/dashboard?', data.dashboard);
    setCachedApiData('/api/departments', data.departments);
    setCachedApiData('/api/users', data.users);
    if (data.projects) {
      setCachedApiData('/api/projects', data.projects);
    }
    if (data.activities) {
      setCachedApiData('/api/activities', data.activities);
    }
    if (data.projectStatuses) {
      setCachedApiData('/api/project-statuses', data.projectStatuses);
    }
    if (data.revision) {
      setLastKnownRevision(data.revision);
    }
    if (data.authUser) {
      setUnlockedActor(data.authUser);
    }
    writeStartupSnapshot(data);
  }, []);

  const loadStartup = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        setBootLoading(true);
        setBootError(null);
      }
      let lastError = 'ไม่สามารถโหลดข้อมูลจากเซิร์ฟเวอร์และ Google Sheet ได้';

      for (let attempt = 0; attempt < (silent ? 1 : 2); attempt++) {
        try {
          const res = await apiFetch<StartupPayload>('/api/startup');
          if (res.success && res.data) {
            applyStartupPayload(res.data);
            if (!silent) setBootLoading(false);
            return;
          }
          lastError = res.message || lastError;
        } catch (err) {
          lastError = err instanceof Error ? err.message : lastError;
        }
        if (!silent && attempt < 1) {
          await new Promise((r) => setTimeout(r, 500));
        }
      }

      if (!silent) {
        setBootError(lastError);
        setBootLoading(false);
      }
    },
    [applyStartupPayload]
  );

  // Restore session token (if unlocked earlier in this browser tab) & boot startup immediately
  useEffect(() => {
    const storedToken = readStoredAuthToken();
    if (storedToken) {
      setAuthToken(storedToken);
      void apiFetch<{ user: UserRecord; isAdmin: boolean; settings: PublicSettings }>('/api/auth/me').then((res) => {
        if (res.success && res.data?.user) {
          setUnlockedActor(res.data.user);
        } else {
          setAuthToken(null);
          setUnlockedActor(null);
        }
      });
    }

    if (initialSnapRef.current) {
      applyStartupPayload(initialSnapRef.current);
      setBootLoading(false);
      void loadStartup({ silent: true });
    } else {
      void loadStartup();
    }
  }, [applyStartupPayload, loadStartup]);

  // Preload lazy JS chunks unobtrusively during browser idle time
  useEffect(() => {
    if (bootLoading || bootError || !settings) return;

    const prefetchSecondary = () => {
      safePreload(() => import('./components/ProjectsView'));
      safePreload(() => import('./components/ProjectStatusView'));
      safePreload(() => import('./components/OperationsViews'));
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(prefetchSecondary, { timeout: 2500 });
      return () => w.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(prefetchSecondary, 1200);
    return () => window.clearTimeout(timer);
  }, [bootLoading, bootError, settings]);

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
      patchStartupSnapshot({
        settings: res.data.settings,
        departments: res.data.departments,
        users: res.data.users,
        notifications: res.data.notifications,
      });
      if (res.data.revision) {
        setLastKnownRevision(res.data.revision);
      }
    }
  }, []);

  useEffect(() => {
    if (bootLoading || bootError || !settings) return;
    let lastContextRefreshAt = Date.now();
    const onMutation = () => {
      lastContextRefreshAt = Date.now();
      void loadAppContext();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastContextRefreshAt > 60000) {
        lastContextRefreshAt = Date.now();
        void loadAppContext();
      }
    };
    window.addEventListener('app:mutation', onMutation);
    document.addEventListener('visibilitychange', onVisibility);
    startRealtimeSync(getAuthToken(), async () => {
      lastContextRefreshAt = Date.now();
      await loadStartup({ silent: true });
      emitRealtimeRefresh();
    });
    return () => {
      window.removeEventListener('app:mutation', onMutation);
      document.removeEventListener('visibilitychange', onVisibility);
      stopRealtimeSync();
    };
  }, [bootLoading, bootError, settings, unlockedActor, loadStartup, loadAppContext]);

  const handleUnlockSuccess = (user: UserRecord, nextSettings: PublicSettings) => {
    setUnlockedActor(user);
    setSettings(nextSettings);
    setUnlockModalOpen(false);
    const pending = pendingUnlockActionRef.current;
    pendingUnlockActionRef.current = null;
    pending?.();
    void loadAppContext();
  };

  const handleLockAccess = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout error
    }
    setAuthToken(null);
    clearApiCache();
    setUnlockedActor(null);
    const currentMenu = MENU_ITEMS.find((m) => m.id === activeView);
    if (currentMenu?.adminOnly) {
      setActiveView('dashboard');
    }
    notify('info', 'ล็อกสิทธิ์ผู้ดูแลระบบเรียบร้อยแล้ว');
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

  const openProjectDetail = (projectId: string, initialTab: 'info' | 'activities' = 'info') => {
    preloadApiGet(`/api/projects/${projectId}`);
    setSelectedProjectId(projectId);
    setProjectDetailTab(initialTab);
    setProjectDetailTabKey((k) => k + 1);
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
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen flex bg-[#F3F0E6]">
        <aside className="hidden md:flex flex-col w-64 bg-[#1C2B4F] border-r border-[#152240] p-4 gap-3 shrink-0">
          <div className="h-12 rounded-2xl bg-white/10" />
          <div className="space-y-2 pt-2">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-10 rounded-[14px] bg-white/8" />
            ))}
          </div>
        </aside>
        <div className="flex-1 min-w-0 flex flex-col">
          <header className="mx-3 sm:mx-6 mt-3">
            <div className="bg-white border border-[#DFD9C8] rounded-[20px] px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl skeleton-shimmer" />
                <div className="space-y-1.5">
                  <div className="w-40 h-4 rounded-md skeleton-shimmer" />
                  <div className="w-28 h-3 rounded-md skeleton-shimmer" />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-24 h-9 rounded-xl skeleton-shimmer" />
                <div className="w-10 h-10 rounded-xl skeleton-shimmer" />
              </div>
            </div>
          </header>
          <main className="flex-1 p-3 sm:p-6 space-y-5">
            <SkeletonCards count={4} />
            <SkeletonTable rows={5} />
          </main>
        </div>
      </div>
    );
  }

  if (bootError || !settings) {
    return (
      <div className="min-h-screen bg-[#F3F0E6] flex items-center justify-center p-4">
        <div className="pastel-card max-w-md w-full p-7 text-center space-y-4 animate-modal-in">
          <div className="w-14 h-14 rounded-2xl grad-pink text-white flex items-center justify-center mx-auto">
            <Building2 className="w-7 h-7" />
          </div>
          <h2 className="font-mitr font-semibold text-lg text-[#1C2B4F]">ไม่สามารถเชื่อมต่อฐานข้อมูลได้ชั่วคราว</h2>
          <p className="text-sm text-[#515D7D] leading-relaxed">
            {bootError || 'กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่อีกครั้ง'}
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

  const SidebarContent = (isMobile: boolean) => {
    const isCollapsed = sidebarCollapsed && !isMobile;
    return (
      <div className="flex flex-col h-full">
        <div
          className={`flex items-center border-b border-white/12 ${
            isCollapsed ? 'justify-center px-3 py-4' : 'justify-between gap-2.5 px-4 py-4'
          }`}
        >
          {!isCollapsed && (
            <div className="flex items-center gap-3 min-w-0">
              {settings.logoUrl ? (
                <TransparentLogo
                  src={settings.logoUrl}
                  alt={settings.schoolName}
                  className="w-10 h-10 object-contain shrink-0 drop-shadow-[0_2px_6px_rgba(0,0,0,0.28)]"
                />
              ) : (
                <Building2 className="w-7 h-7 text-[#F26B1D] shrink-0" />
              )}
              <div className="min-w-0">
                <p className="font-mitr font-semibold text-sm truncate text-[#F3F0E6]">
                  {settings.systemName}
                </p>
              </div>
            </div>
          )}
          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 transition-colors cursor-pointer bg-white/10 hover:bg-white/20 border-white/15 text-[#F3F0E6]"
              aria-label="ปิดเมนู"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              className={`hidden md:flex items-center justify-center shrink-0 border transition-colors cursor-pointer ${
                isCollapsed
                  ? 'w-11 h-11 rounded-[14px] bg-white/10 hover:bg-[#F26B1D] border-white/15 text-[#F3F0E6]'
                  : 'w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 border-white/15 text-[#F3F0E6]'
              }`}
              title={isCollapsed ? 'ขยายเมนู' : 'ย่อเมนู'}
              aria-label={isCollapsed ? 'ขยายเมนู' : 'ย่อเมนู'}
            >
              {isCollapsed ? <ChevronRight className="w-4.5 h-4.5" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {MENU_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive =
              activeView === item.id || (activeView === 'project-detail' && item.id === 'projects');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                onMouseEnter={() => preloadViewAssets(item.id, isAdmin)}
                onFocus={() => preloadViewAssets(item.id, isAdmin)}
                onTouchStart={() => preloadViewAssets(item.id, isAdmin)}
                title={isCollapsed ? item.label : undefined}
                className={`sidebar-item w-full flex items-center rounded-[14px] text-sm font-mitr font-medium cursor-pointer ${
                  isCollapsed ? 'justify-center px-0 py-2.5' : 'justify-between gap-2 px-3.5 py-2.5'
                } ${
                  isActive
                    ? 'bg-[#F26B1D] text-white'
                    : 'text-[#F3F0E6]/85 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className={`flex items-center min-w-0 ${isCollapsed ? 'justify-center' : 'gap-3'}`}>
                  <Icon
                    className={`sidebar-icon w-5 h-5 shrink-0 ${
                      isActive ? 'text-white' : 'text-[#F3F0E6]/80'
                    }`}
                  />
                  {!isCollapsed && (
                    <span className="sidebar-label truncate text-left">{item.label}</span>
                  )}
                </span>
                {!isCollapsed && item.adminOnly && !isAdmin && (
                  <Lock className="w-3.5 h-3.5 text-[#F3F0E6]/50 shrink-0" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Live Real-Time Date, Time & Thai Year */}
        <div className="p-3 border-t border-white/12">
          <LiveThaiClock mode={isCollapsed ? 'sidebar-mini' : 'sidebar-full'} />
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex bg-[#F3F0E6] print-layout-root">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />

      {/* Desktop / Tablet Sidebar */}
      <aside
        className={`no-print hidden md:flex flex-col border-r shadow-[4px_0_24px_-12px_rgba(38,38,38,0.08)] sticky top-0 h-screen shrink-0 transition-all duration-200 bg-[#1C2B4F] border-[#152240] ${
          sidebarCollapsed ? 'w-20' : 'w-64'
        }`}
      >
        {SidebarContent(false)}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen && (
        <div
          className="no-print fixed inset-0 z-50 bg-[#1C2B4F]/50 md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <aside className="w-72 h-full shadow-2xl animate-toast-in bg-[#1C2B4F]">
            {SidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Floating White Rounded Header */}
        <header className="no-print sticky top-3 z-30 mx-3 sm:mx-6 mt-3">
          <div className="bg-white border border-[#DFD9C8] rounded-[20px] shadow-[0_10px_30px_-10px_rgba(28,43,79,0.1)] px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="md:hidden p-2 rounded-xl bg-[#F3F0E6] text-[#1C2B4F] cursor-pointer"
                aria-label="เปิดเมนู"
              >
                <Menu className="w-5 h-5" />
              </button>
              {settings.logoUrl ? (
                <TransparentLogo
                  src={settings.logoUrl}
                  alt={settings.schoolName}
                  className="w-10 h-10 object-contain shrink-0 hidden sm:block"
                />
              ) : (
                <Building2 className="w-6 h-6 text-[#1C2B4F] shrink-0 hidden sm:block" />
              )}
              <div className="min-w-0">
                <h1 className="font-mitr font-semibold text-sm sm:text-base text-[#1C2B4F] truncate">
                  {settings.schoolName}
                </h1>
                <p className="text-[11px] text-[#515D7D] truncate">{settings.systemName}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0 relative">
              {/* Unlock / Lock Admin Mode */}
              {protectedUnlocked ? (
                <button
                  type="button"
                  onClick={() => void handleLockAccess()}
                  className="btn-pastel btn-secondary px-3 py-2 text-xs"
                  title="ล็อกสิทธิ์แก้ไขและจัดการระบบ"
                >
                  <Unlock className="w-3.5 h-3.5 text-[#1E7E62]" />
                  <span className="hidden sm:inline">ปลดล็อกแล้ว · ล็อกสิทธิ์</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => requestUnlock()}
                  className="btn-pastel btn-primary px-3 py-2 text-xs"
                  title="ปลดล็อกรหัสผ่านเพื่อแก้ไขและจัดการระบบ"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">ปลดล็อกจัดการระบบ</span>
                </button>
              )}

              {/* Server-Side Google Sheets & Drive Quick Sync (Admin unlocked) */}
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
                      <RefreshCw className={`w-3.5 h-3.5 text-[#1E7E62] ${googleSyncing ? 'animate-spin' : ''}`} />
                      {googleSyncing ? 'กำลังซิงค์...' : 'ซิงค์ Google Sheet'}
                    </button>
                  )}
                </div>
              )}

              {/* Notification Bell & Responsive Portal Panel (Mobile / Tablet / PC) */}
              <div ref={notifContainerRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen((prev) => {
                      const next = !prev;
                      if (next) {
                        void loadAppContext();
                        for (const item of notifications.slice(0, 6)) {
                          if (item.projectId) preloadApiGet(`/api/projects/${item.projectId}`);
                        }
                      }
                      return next;
                    });
                  }}
                  className="min-w-[44px] min-h-[44px] rounded-xl bg-[#FAF8F2] hover:bg-[#F3F0E6] border border-[#DFD9C8] flex items-center justify-center text-[#1C2B4F] transition-colors relative cursor-pointer"
                  aria-label="การแจ้งเตือนกำหนดดำเนินงาน"
                  aria-expanded={notifOpen}
                >
                  <Bell className="w-4.5 h-4.5" />
                  {notifications.length > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-[#F26B1D] text-white text-[10px] font-mitr flex items-center justify-center tabular-nums">
                      {notifications.length > 99 ? '99+' : notifications.length}
                    </span>
                  )}
                </button>
                {notifOpen &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <>
                      <div
                        className="no-print fixed inset-0 bg-[#1C2B4F]/35 sm:bg-transparent z-[90]"
                        onClick={() => setNotifOpen(false)}
                        aria-hidden="true"
                      />
                      <div
                        ref={notifPanelRef}
                        role="dialog"
                        aria-label="แจ้งเตือนกำหนดดำเนินงาน"
                        className="no-print fixed inset-x-3 top-[74px] max-h-[calc(100dvh-90px)] sm:inset-x-auto sm:right-6 sm:top-[84px] sm:w-[460px] sm:max-h-[78vh] bg-white border border-[#DFD9C8] rounded-[22px] shadow-[0_22px_50px_-12px_rgba(28,43,79,0.28)] flex flex-col overflow-hidden z-[95] animate-modal-in"
                      >
                        <div className="px-4 py-3.5 border-b border-[#DFD9C8] bg-[#FAF8F2] flex items-center justify-between gap-2 shrink-0">
                          <div>
                            <p className="font-mitr font-semibold text-sm text-[#1C2B4F]">
                              แจ้งเตือนกำหนดดำเนินงาน ({notifications.length})
                            </p>
                            <p className="text-[11px] text-[#515D7D]">
                              กดที่รายการเพื่อเปิดดูโครงการหรือกิจกรรมย่อยได้ทันที
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setNotifOpen(false)}
                            className="min-w-[38px] min-h-[38px] rounded-lg bg-white border border-[#DFD9C8] flex items-center justify-center text-[#515D7D] hover:text-[#1C2B4F] cursor-pointer"
                            aria-label="ปิดการแจ้งเตือน"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>

                        {(() => {
                          const activityCount = notifications.filter((n) => n.kind === 'activity').length;
                          const projectCount = notifications.filter((n) => n.kind !== 'activity').length;
                          const visibleNotifs = notifications.filter((n) => {
                            if (notifFilter === 'activity') return n.kind === 'activity';
                            if (notifFilter === 'project') return n.kind !== 'activity';
                            return true;
                          });
                          return (
                            <>
                              <div className="px-3 py-2 border-b border-[#DFD9C8] flex items-center gap-1.5 bg-white shrink-0 overflow-x-auto">
                                {[
                                  { id: 'all' as const, label: 'ทั้งหมด', count: notifications.length },
                                  { id: 'activity' as const, label: 'กิจกรรมย่อย', count: activityCount },
                                  { id: 'project' as const, label: 'โครงการ', count: projectCount },
                                ].map((t) => {
                                  const active = notifFilter === t.id;
                                  return (
                                    <button
                                      key={t.id}
                                      type="button"
                                      onClick={() => setNotifFilter(t.id)}
                                      className={`px-3 py-1.5 rounded-lg text-xs font-mitr whitespace-nowrap cursor-pointer transition-colors tabular-nums min-h-[36px] ${
                                        active
                                          ? 'bg-[#1C2B4F] text-white'
                                          : 'text-[#515D7D] hover:bg-[#FAF8F2] hover:text-[#1C2B4F]'
                                      }`}
                                    >
                                      {t.label} ({t.count})
                                    </button>
                                  );
                                })}
                              </div>

                              {visibleNotifs.length === 0 ? (
                                <div className="py-10 px-4 text-center space-y-1.5">
                                  <CheckCircle2 className="w-8 h-8 text-[#1E7E62] mx-auto" />
                                  <p className="text-sm font-medium text-[#1C2B4F]">
                                    ไม่มีรายการใกล้ถึงกำหนดในหมวดนี้
                                  </p>
                                  <p className="text-xs text-[#515D7D]">
                                    โครงการและกิจกรรมย่อยทั้งหมดอยู่ภายในกรอบเวลาปกติ
                                  </p>
                                </div>
                              ) : (
                                <div className="divide-y divide-[#DFD9C8] overflow-y-auto flex-1 overscroll-contain">
                                  {visibleNotifs.map((n) => {
                                    const toneColor =
                                      n.type === 'danger'
                                        ? 'text-[#C83E2B]'
                                        : n.type === 'warning'
                                          ? 'text-[#D95B12]'
                                          : 'text-[#1C2B4F]';
                                    const kindText =
                                      n.kind === 'activity'
                                        ? 'กิจกรรมย่อย'
                                        : n.kind === 'review'
                                          ? 'รอตรวจสอบ'
                                          : 'โครงการ';
                                    return (
                                      <button
                                        key={n.id}
                                        type="button"
                                        onMouseEnter={() => n.projectId && preloadApiGet(`/api/projects/${n.projectId}`)}
                                        onClick={() => {
                                          if (n.projectId) {
                                            openProjectDetail(
                                              n.projectId,
                                              n.kind === 'activity' ? 'activities' : 'info'
                                            );
                                          } else {
                                            setNotifOpen(false);
                                          }
                                        }}
                                        className="w-full text-left px-4 py-3.5 hover:bg-[#FAF8F2] transition-colors flex items-start gap-3 cursor-pointer min-h-[60px]"
                                      >
                                        <div
                                          className={`mt-0.5 shrink-0 ${
                                            n.type === 'danger'
                                              ? 'text-[#C83E2B]'
                                              : n.type === 'warning'
                                                ? 'text-[#F26B1D]'
                                                : 'text-[#1C2B4F]'
                                          }`}
                                        >
                                          {n.type === 'danger' ? (
                                            <AlertTriangle className="w-4 h-4" />
                                          ) : (
                                            <Clock className="w-4 h-4" />
                                          )}
                                        </div>
                                        <div className="flex-1 min-w-0 space-y-0.5">
                                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                                            <span className="font-semibold text-[#515D7D]">{kindText}</span>
                                            {n.daysLabel && (
                                              <>
                                                <span className="text-[#DFD9C8]">·</span>
                                                <span className={`font-mitr font-medium tabular-nums ${toneColor}`}>
                                                  {n.daysLabel}
                                                </span>
                                              </>
                                            )}
                                            {n.progressPercent !== undefined && (
                                              <>
                                                <span className="text-[#DFD9C8]">·</span>
                                                <span className="text-[#515D7D] tabular-nums">
                                                  คืบหน้า {n.progressPercent}%
                                                </span>
                                              </>
                                            )}
                                          </div>
                                          <p className="text-xs sm:text-sm font-medium text-[#1C2B4F] leading-snug break-words">
                                            {n.activityName || n.projectName || n.title}
                                          </p>
                                          <p className="text-[11px] text-[#515D7D] truncate">
                                            {n.kind === 'activity' && n.projectName
                                              ? `โครงการ: ${n.projectName}`
                                              : n.departmentName || n.detail}
                                            {n.responsibleName ? ` · ${n.responsibleName}` : ''}
                                          </p>
                                          {(n.startDate || n.endDate) && (
                                            <p className="text-[11px] text-[#515D7D] tabular-nums">
                                              กำหนดการ: {formatThaiDate(n.startDate)} – {formatThaiDate(n.endDate)}
                                            </p>
                                          )}
                                        </div>
                                        <div className="shrink-0 flex items-center gap-0.5 text-[11px] font-mitr font-medium text-[#F26B1D] mt-1">
                                          <span className="hidden sm:inline">เข้าดู</span>
                                          <ChevronRight className="w-4 h-4" />
                                        </div>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </>,
                    document.body
                  )}
              </div>

              {/* Live Real-Time Date, Time & Year Display */}
              <LiveThaiClock mode="header" />
            </div>
          </div>
        </header>

        {/* Main Content Viewport */}
        <main className="flex-1 p-3 sm:p-6 space-y-5">
          <ViewErrorBoundary resetKey={`${activeView}:${selectedProjectId || ''}`}>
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
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'project-status' && (
              <ProjectStatusView
                settings={settings}
                departments={departments}
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                notify={notify}
              />
            )}
            {activeView === 'project-detail' && selectedProjectId && (
              <ProjectDetailView
                projectId={selectedProjectId}
                initialTab={projectDetailTab}
                tabRequestKey={projectDetailTabKey}
                user={activeActor}
                settings={settings}
                departments={departments}
                users={users}
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                onBack={() => navigateTo('projects')}
                onOpenReportPrint={openReportForProject}
                notify={notify}
              />
            )}
            {activeView === 'activities' && (
              <ActivitiesView
                user={activeActor}
                settings={settings}
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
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
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'progress' && (
              <ProgressView
                user={activeActor}
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'quarterly' && (
              <QuarterlyReportView
                user={activeActor}
                settings={settings}
                departments={departments}
                onOpenProject={openProjectDetail}
                notify={notify}
              />
            )}
            {activeView === 'reports' && (
              <ReportsView
                initialProjectId={reportProjectId}
                user={activeActor}
                settings={settings}
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                notify={notify}
              />
            )}
            {activeView === 'files' && (
              <FilesView
                user={activeActor}
                settings={settings}
                isUnlocked={protectedUnlocked}
                onRequireUnlock={requestUnlock}
                notify={notify}
              />
            )}
            {activeView === 'departments' &&
              (isAdmin ? (
                <DepartmentsView
                  onDepartmentsChanged={loadAppContext}
                  notify={notify}
                />
              ) : (
                <LoginView
                  sectionLabel="จัดการฝ่ายงาน / กลุ่มงาน"
                  onLoginSuccess={handleUnlockSuccess}
                  onCancel={() => navigateTo('dashboard')}
                  notify={notify}
                />
              ))}
            {activeView === 'settings' &&
              (isAdmin ? (
                <SettingsView
                  user={activeActor}
                  settings={settings}
                  onSettingsSaved={(updated) => setSettings(updated)}
                  onDataRestored={loadAppContext}
                  notify={notify}
                />
              ) : (
                <LoginView
                  sectionLabel="ตั้งค่าระบบและเชื่อมต่อ Google Sheets & Drive"
                  onLoginSuccess={handleUnlockSuccess}
                  onCancel={() => navigateTo('dashboard')}
                  notify={notify}
                />
              ))}
            {activeView === 'logs' &&
              (isAdmin ? (
                <LogsView />
              ) : (
                <LoginView
                  sectionLabel="Audit Log ระบบ"
                  onLoginSuccess={handleUnlockSuccess}
                  onCancel={() => navigateTo('dashboard')}
                  notify={notify}
                />
              ))}
            </Suspense>
          </ViewErrorBoundary>
        </main>

        {/* Passcode Unlock Modal */}
        <Modal
          open={unlockModalOpen}
          onClose={() => {
            setUnlockModalOpen(false);
            pendingUnlockActionRef.current = null;
          }}
          title="ปลดล็อกสิทธิ์แก้ไขและจัดการระบบ"
        >
          <PasscodeUnlockPanel
            onLoginSuccess={handleUnlockSuccess}
            onCancel={() => {
              setUnlockModalOpen(false);
              pendingUnlockActionRef.current = null;
            }}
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
              ? 'ระบบจะสร้างไฟล์ Google Sheets (11 แท็บ รวมสถานะโครงการ) และโฟลเดอร์ Google Drive (ฝ่ายงาน > ปีงบประมาณ > โครงการ) โดยอัตโนมัติ พร้อมนำข้อมูลและไฟล์เอกสารทั้งหมดเข้าไปจัดเก็บ ต้องการดำเนินการหรือไม่?'
              : 'ระบบจะอัปเดตข้อมูลทั้ง 11 แท็บใน Google Sheets (รวมสถานะโครงการ) ให้ตรงกับข้อมูลล่าสุด และอัปโหลดเอกสารที่ยังไม่มีขึ้น Google Drive ต้องการดำเนินการหรือไม่?'
          }
          confirmLabel={googleConfirmMode === 'provision' ? 'สร้างและซิงค์ข้อมูล' : 'ยืนยันซิงค์ข้อมูล'}
          tone="primary"
        />

        {/* Clean Footer */}
        <footer className="no-print px-6 py-4 text-center text-xs text-[#515D7D] border-t border-[#DFD9C8] bg-[#FAF8F2]/80">
          {settings.footerText}
        </footer>
      </div>
    </div>
  );
}
