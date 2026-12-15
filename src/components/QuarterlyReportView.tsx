import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderKanban,
  ListChecks,
  Pencil,
  Printer,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  apiFetch,
  formatCurrency,
  formatNumber,
  formatThaiDate,
  formatThaiDateTime,
  getCachedApiData,
  isApiCacheFresh,
  preloadApiGet,
} from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import { RESPONSIBLE_GROUPS } from '../types';
import type {
  ActivityRecord,
  DepartmentRecord,
  ExpenseRecord,
  ProgressRecord,
  ProjectRecord,
  PublicSettings,
  UserRecord,
} from '../types';
import { SkeletonCards, SkeletonTable, StatusIndicator, TransparentLogo } from './UiKit';

type SingleQuarterKey = 'Q1' | 'Q2' | 'Q3' | 'Q4';
type HalfQuarterKey = 'Q1_2' | 'Q3_4';
type QuarterKey = 'ALL' | SingleQuarterKey | HalfQuarterKey;

interface QuarterMeta {
  key: Exclude<QuarterKey, 'ALL'>;
  num?: 1 | 2 | 3 | 4;
  shortLabel: string;
  label: string;
  monthsLabel: string;
  months: number[]; // 0-indexed JS months
  targetDisbursementPct: number;
  isHalfYear?: boolean;
}

const THAI_QUARTERS: QuarterMeta[] = [
  {
    key: 'Q1',
    num: 1,
    shortLabel: 'ไตรมาส 1',
    label: 'ไตรมาส 1 (ต.ค.–ธ.ค.)',
    monthsLabel: 'ตุลาคม – ธันวาคม',
    months: [9, 10, 11],
    targetDisbursementPct: 25,
  },
  {
    key: 'Q2',
    num: 2,
    shortLabel: 'ไตรมาส 2',
    label: 'ไตรมาส 2 (ม.ค.–มี.ค.)',
    monthsLabel: 'มกราคม – มีนาคม',
    months: [0, 1, 2],
    targetDisbursementPct: 50,
  },
  {
    key: 'Q3',
    num: 3,
    shortLabel: 'ไตรมาส 3',
    label: 'ไตรมาส 3 (เม.ย.–มิ.ย.)',
    monthsLabel: 'เมษายน – มิถุนายน',
    months: [3, 4, 5],
    targetDisbursementPct: 75,
  },
  {
    key: 'Q4',
    num: 4,
    shortLabel: 'ไตรมาส 4',
    label: 'ไตรมาส 4 (ก.ค.–ก.ย.)',
    monthsLabel: 'กรกฎาคม – กันยายน',
    months: [6, 7, 8],
    targetDisbursementPct: 100,
  },
];

const THAI_HALF_QUARTERS: QuarterMeta[] = [
  {
    key: 'Q1_2',
    shortLabel: 'ไตรมาส 1–2',
    label: 'ไตรมาส 1–2 (ต.ค.–มี.ค.)',
    monthsLabel: 'ตุลาคม – มีนาคม',
    months: [9, 10, 11, 0, 1, 2],
    targetDisbursementPct: 50,
    isHalfYear: true,
  },
  {
    key: 'Q3_4',
    shortLabel: 'ไตรมาส 3–4',
    label: 'ไตรมาส 3–4 (เม.ย.–ก.ย.)',
    monthsLabel: 'เมษายน – กันยายน',
    months: [3, 4, 5, 6, 7, 8],
    targetDisbursementPct: 100,
    isHalfYear: true,
  },
];

const ALL_QUARTER_METAS: QuarterMeta[] = [...THAI_QUARTERS, ...THAI_HALF_QUARTERS];

const QUARTER_SELECTOR_ORDER: QuarterMeta[] = [
  THAI_QUARTERS[0],
  THAI_QUARTERS[1],
  THAI_HALF_QUARTERS[0],
  THAI_QUARTERS[2],
  THAI_QUARTERS[3],
  THAI_HALF_QUARTERS[1],
];

function parseDateSafe(dateStr: string | undefined | null): Date | null {
  const s = String(dateStr || '').trim();
  if (!s) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (isoMatch) {
    let year = Number(isoMatch[1]);
    if (year >= 2400) year -= 543;
    const dt = new Date(year, Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    dt.setHours(0, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const slashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (slashMatch) {
    let year = Number(slashMatch[3]);
    if (year >= 2400) year -= 543;
    const dt = new Date(year, Number(slashMatch[2]) - 1, Number(slashMatch[1]));
    dt.setHours(0, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed.getFullYear() >= 2400) {
    parsed.setFullYear(parsed.getFullYear() - 543);
  }
  parsed.setHours(0, 0, 0, 0);
  return parsed;
}

function getDateFiscalInfo(dateStr: string | undefined | null): { fiscalYearBE: string; quarter: SingleQuarterKey } | null {
  const d = parseDateSafe(dateStr);
  if (!d) return null;
  const m = d.getMonth();
  const adYear = d.getFullYear();
  const fyAd = m >= 9 ? adYear + 1 : adYear;
  const fiscalYearBE = String(fyAd + 543);
  const quarter: SingleQuarterKey =
    m >= 9 ? 'Q1' : m <= 2 ? 'Q2' : m <= 5 ? 'Q3' : 'Q4';
  return { fiscalYearBE, quarter };
}

function getQuarterBoundsMs(fiscalYearBE: string, quarter: Exclude<QuarterKey, 'ALL'>): [number, number] | null {
  const fyNum = Number(String(fiscalYearBE).replace(/[^\d]/g, ''));
  if (!fyNum || fyNum < 2400) return null;
  const fyAd = fyNum - 543;
  if (quarter === 'Q1') {
    return [new Date(fyAd - 1, 9, 1, 0, 0, 0).getTime(), new Date(fyAd - 1, 11, 31, 23, 59, 59).getTime()];
  }
  if (quarter === 'Q2') {
    return [new Date(fyAd, 0, 1, 0, 0, 0).getTime(), new Date(fyAd, 2, 31, 23, 59, 59).getTime()];
  }
  if (quarter === 'Q1_2') {
    return [new Date(fyAd - 1, 9, 1, 0, 0, 0).getTime(), new Date(fyAd, 2, 31, 23, 59, 59).getTime()];
  }
  if (quarter === 'Q3') {
    return [new Date(fyAd, 3, 1, 0, 0, 0).getTime(), new Date(fyAd, 5, 30, 23, 59, 59).getTime()];
  }
  if (quarter === 'Q3_4') {
    return [new Date(fyAd, 3, 1, 0, 0, 0).getTime(), new Date(fyAd, 8, 30, 23, 59, 59).getTime()];
  }
  return [new Date(fyAd, 6, 1, 0, 0, 0).getTime(), new Date(fyAd, 8, 30, 23, 59, 59).getTime()];
}

function doesRangeOverlapQuarter(
  startStr: string | undefined,
  endStr: string | undefined,
  quarter: QuarterKey,
  fiscalYearFilter: string
): boolean {
  if (quarter === 'ALL') return true;
  const s = parseDateSafe(startStr);
  const e = parseDateSafe(endStr) || s;
  if (!s && !e) return false;
  const start = s || e!;
  const end = e && e.getTime() >= start.getTime() ? e : start;

  if (fiscalYearFilter) {
    const bounds = getQuarterBoundsMs(fiscalYearFilter, quarter);
    if (bounds) {
      return start.getTime() <= bounds[1] && end.getTime() >= bounds[0];
    }
  }

  const targetMonths = new Set(ALL_QUARTER_METAS.find((q) => q.key === quarter)?.months || []);
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const limit = new Date(end.getFullYear(), end.getMonth(), 1);
  let steps = 0;
  while (cursor.getTime() <= limit.getTime() && steps < 60) {
    if (targetMonths.has(cursor.getMonth())) return true;
    cursor.setMonth(cursor.getMonth() + 1);
    steps += 1;
  }
  return false;
}

function doesDateMatchQuarter(
  dateStr: string | undefined,
  quarter: QuarterKey,
  fiscalYearFilter: string
): boolean {
  const info = getDateFiscalInfo(dateStr);
  if (!info) return false;
  if (fiscalYearFilter && info.fiscalYearBE !== fiscalYearFilter) return false;
  if (quarter === 'ALL') return true;
  if (quarter === 'Q1_2') return info.quarter === 'Q1' || info.quarter === 'Q2';
  if (quarter === 'Q3_4') return info.quarter === 'Q3' || info.quarter === 'Q4';
  return info.quarter === quarter;
}

function getQuarterRank(quarter: QuarterKey): number {
  if (quarter === 'Q1') return 1;
  if (quarter === 'Q2' || quarter === 'Q1_2') return 2;
  if (quarter === 'Q3') return 3;
  return 4;
}

function doesDateMatchUpToQuarter(
  dateStr: string | undefined,
  quarter: QuarterKey,
  fiscalYearFilter: string
): boolean {
  const info = getDateFiscalInfo(dateStr);
  if (!info) return false;
  if (fiscalYearFilter && info.fiscalYearBE !== fiscalYearFilter) return false;
  if (quarter === 'ALL') return true;
  return getQuarterRank(info.quarter) <= getQuarterRank(quarter);
}

function getCurrentFiscalQuarter(): SingleQuarterKey {
  const m = new Date().getMonth();
  if (m >= 9) return 'Q1';
  if (m <= 2) return 'Q2';
  if (m <= 5) return 'Q3';
  return 'Q4';
}

type BudgetBasisMode = 'combined' | 'project_only' | 'activity_only';

interface ReportBudgetConfig {
  basisMode: BudgetBasisMode;
  budgetColumnLabel: string;
  showBudgetCol: boolean;
  showQuarterSpentCol: boolean;
  showCumulativeSpentCol: boolean;
  showRemainingCol: boolean;
}

const DEFAULT_REPORT_BUDGET_CONFIG: ReportBudgetConfig = {
  basisMode: 'combined',
  budgetColumnLabel: 'งบประมาณ',
  showBudgetCol: true,
  showQuarterSpentCol: true,
  showCumulativeSpentCol: true,
  showRemainingCol: false,
};

const BUDGET_LABEL_PRESETS = ['งบประมาณ', 'งบที่ได้รับจัดสรร', 'งบประมาณไตรมาส', 'งบดำเนินงาน'] as const;
const BUDGET_CONFIG_STORAGE_KEY = 'pms:quarterly_report_budget_cfg:v1';

function parseBudgetConfig(raw: unknown): ReportBudgetConfig {
  const obj = raw as Partial<ReportBudgetConfig> | null | undefined;
  const basisMode: BudgetBasisMode =
    obj?.basisMode === 'project_only' || obj?.basisMode === 'activity_only' ? obj.basisMode : 'combined';
  const label = typeof obj?.budgetColumnLabel === 'string' && obj.budgetColumnLabel.trim()
    ? obj.budgetColumnLabel.trim().slice(0, 48)
    : DEFAULT_REPORT_BUDGET_CONFIG.budgetColumnLabel;
  return {
    basisMode,
    budgetColumnLabel: label,
    showBudgetCol: typeof obj?.showBudgetCol === 'boolean' ? obj.showBudgetCol : true,
    showQuarterSpentCol: typeof obj?.showQuarterSpentCol === 'boolean' ? obj.showQuarterSpentCol : true,
    showCumulativeSpentCol: typeof obj?.showCumulativeSpentCol === 'boolean' ? obj.showCumulativeSpentCol : true,
    showRemainingCol: typeof obj?.showRemainingCol === 'boolean' ? obj.showRemainingCol : false,
  };
}

interface ReportProjectRow {
  project: ProjectRecord;
  reportBudget: number;
  hasCustomBudget: boolean;
  quarterSpent: number;
  cumulativeSpent: number;
  remainingBudget: number;
  totalActivityCount: number;
  quarterActivityCount: number;
  quarterProgressCount: number;
  latestProblem: string;
  latestSolution: string;
  latestReportDate: string;
}

interface ReportActivityRow extends ActivityRecord {
  projectName: string;
  projectCode: string;
  departmentId: string;
  departmentName: string;
  fiscalYear: string;
  reportBudget: number;
  hasCustomBudget: boolean;
  quarterSpent: number;
  cumulativeSpent: number;
  remainingBudget: number;
  isDelayed: boolean;
  latestNote?: string;
  latestProblem: string;
  latestSolution: string;
  latestReportDate: string;
}

interface ReportSelectionState {
  selectedProjectIds: string[] | null;
  selectedActivityIds: string[] | null;
  projectBudgetOverrides: Record<string, number>;
  activityBudgetOverrides: Record<string, number>;
}

type QuarterSelectionMap = Record<QuarterKey, ReportSelectionState>;

function createEmptySelectionState(): ReportSelectionState {
  return {
    selectedProjectIds: null,
    selectedActivityIds: null,
    projectBudgetOverrides: {},
    activityBudgetOverrides: {},
  };
}

const EMPTY_QUARTER_SELECTION_MAP: QuarterSelectionMap = {
  ALL: createEmptySelectionState(),
  Q1: createEmptySelectionState(),
  Q2: createEmptySelectionState(),
  Q1_2: createEmptySelectionState(),
  Q3: createEmptySelectionState(),
  Q4: createEmptySelectionState(),
  Q3_4: createEmptySelectionState(),
};

const SELECTION_STORAGE_KEY = 'pms:quarterly_report_selection:v2';

function parseBudgetOverrides(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const num = Number(v);
    if (typeof k === 'string' && k && Number.isFinite(num) && num >= 0) {
      result[k] = num;
    }
  }
  return result;
}

function parseSelectionEntry(raw: unknown): ReportSelectionState {
  const obj = raw as {
    selectedProjectIds?: unknown;
    selectedActivityIds?: unknown;
    projectBudgetOverrides?: unknown;
    activityBudgetOverrides?: unknown;
  } | null | undefined;
  return {
    selectedProjectIds: Array.isArray(obj?.selectedProjectIds)
      ? obj.selectedProjectIds.filter((x): x is string => typeof x === 'string')
      : null,
    selectedActivityIds: Array.isArray(obj?.selectedActivityIds)
      ? obj.selectedActivityIds.filter((x): x is string => typeof x === 'string')
      : null,
    projectBudgetOverrides: parseBudgetOverrides(obj?.projectBudgetOverrides),
    activityBudgetOverrides: parseBudgetOverrides(obj?.activityBudgetOverrides),
  };
}

export function QuarterlyReportView({
  user,
  settings,
  departments,
  onOpenProject,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  departments: DepartmentRecord[];
  onOpenProject: (projectId: string, initialTab?: 'info' | 'activities') => void;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const cachedProjects = getCachedApiData<ProjectRecord[]>('/api/projects');
  const cachedActivities = getCachedApiData<ActivityRecord[]>('/api/activities');
  const cachedExpenses = getCachedApiData<ExpenseRecord[]>('/api/expenses');
  const cachedProgress = getCachedApiData<ProgressRecord[]>('/api/progress');

  const [projects, setProjects] = useState<ProjectRecord[]>(() => cachedProjects ?? []);
  const [activities, setActivities] = useState<ActivityRecord[]>(() => cachedActivities ?? []);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(() => cachedExpenses ?? []);
  const [progressLogs, setProgressLogs] = useState<ProgressRecord[]>(() => cachedProgress ?? []);
  const [loading, setLoading] = useState(() => !(cachedProjects && cachedActivities));

  const [selectedQuarter, setSelectedQuarter] = useState<QuarterKey>(() => getCurrentFiscalQuarter());
  const [fiscalYear, setFiscalYear] = useState<string>('');
  const [departmentId, setDepartmentId] = useState<string>(user.role === 'head' ? user.departmentId : '');
  const [responsibleFilter, setResponsibleFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');

  // Independent per-section picker UI controls (no-print)
  const [showProjectPicker, setShowProjectPicker] = useState<boolean>(true);
  const [showActivityPicker, setShowActivityPicker] = useState<boolean>(true);
  const [projectPickerSearch, setProjectPickerSearch] = useState<string>('');
  const [activityPickerSearch, setActivityPickerSearch] = useState<string>('');
  const [activityPickerProjectId, setActivityPickerProjectId] = useState<string>('');
  const [showBudgetCustomizer, setShowBudgetCustomizer] = useState<boolean>(false);
  const [editBudgetValues, setEditBudgetValues] = useState<boolean>(false);

  const [budgetConfig, setBudgetConfig] = useState<ReportBudgetConfig>(() => {
    if (typeof window === 'undefined') return DEFAULT_REPORT_BUDGET_CONFIG;
    try {
      const raw = window.localStorage.getItem(BUDGET_CONFIG_STORAGE_KEY);
      if (!raw) return DEFAULT_REPORT_BUDGET_CONFIG;
      return parseBudgetConfig(JSON.parse(raw));
    } catch {
      return DEFAULT_REPORT_BUDGET_CONFIG;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(BUDGET_CONFIG_STORAGE_KEY, JSON.stringify(budgetConfig));
    } catch {
      // ignore storage quota errors
    }
  }, [budgetConfig]);

  const handlePrintQuarterly = () => {
    try {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
        return;
      }
    } catch {
      // Fallback notification when print dialog cannot open directly
    }
    notify('info', 'ไม่สามารถเปิดหน้าต่างพิมพ์อัตโนมัติ', 'กรุณาใช้เมนูแชร์ หรือจุดสามจุดของเบราว์เซอร์ > พิมพ์ เพื่อบันทึกเป็น PDF');
  };

  const [reportSelectionByQuarter, setReportSelectionByQuarter] = useState<QuarterSelectionMap>(() => {
    if (typeof window === 'undefined') return EMPTY_QUARTER_SELECTION_MAP;
    try {
      const raw = window.localStorage.getItem(SELECTION_STORAGE_KEY);
      if (!raw) return EMPTY_QUARTER_SELECTION_MAP;
      const parsed = JSON.parse(raw) as Partial<Record<QuarterKey, unknown>>;
      return {
        ALL: parseSelectionEntry(parsed?.ALL),
        Q1: parseSelectionEntry(parsed?.Q1),
        Q2: parseSelectionEntry(parsed?.Q2),
        Q1_2: parseSelectionEntry(parsed?.Q1_2),
        Q3: parseSelectionEntry(parsed?.Q3),
        Q4: parseSelectionEntry(parsed?.Q4),
        Q3_4: parseSelectionEntry(parsed?.Q3_4),
      };
    } catch {
      return EMPTY_QUARTER_SELECTION_MAP;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(SELECTION_STORAGE_KEY, JSON.stringify(reportSelectionByQuarter));
    } catch {
      // ignore storage quota errors
    }
  }, [reportSelectionByQuarter]);

  const activeSelection = reportSelectionByQuarter[selectedQuarter];
  const activeQuarterLabelText =
    ALL_QUARTER_METAS.find((q) => q.key === selectedQuarter)?.shortLabel || 'ทั้งปีงบประมาณ';

  const handleSelectQuarter = (nextQuarter: QuarterKey) => {
    setSelectedQuarter(nextQuarter);
    setActivityPickerProjectId('');
  };

  const updateCurrentQuarterSelection = (
    updater: (prevQuarterSelection: ReportSelectionState) => ReportSelectionState
  ) => {
    setReportSelectionByQuarter((prev) => ({
      ...prev,
      [selectedQuarter]: updater(prev[selectedQuarter]),
    }));
  };

  const toggleProjectSelection = (projectId: string, candidateIds: string[]) => {
    updateCurrentQuarterSelection((prev) => {
      const baseList = prev.selectedProjectIds === null ? candidateIds : prev.selectedProjectIds;
      const exists = baseList.includes(projectId);
      const next = exists ? baseList.filter((id) => id !== projectId) : [...baseList, projectId];
      return { ...prev, selectedProjectIds: next };
    });
  };

  const addSingleProjectToReport = (projectId: string, candidateIds: string[]) => {
    if (!projectId) return;
    updateCurrentQuarterSelection((prev) => {
      const baseList = prev.selectedProjectIds === null ? candidateIds : prev.selectedProjectIds;
      if (baseList.includes(projectId)) return prev;
      return { ...prev, selectedProjectIds: [...baseList, projectId] };
    });
  };

  const removeProjectFromReport = (proj: ProjectRecord, candidateIds: string[]) => {
    updateCurrentQuarterSelection((prev) => {
      const baseList = prev.selectedProjectIds === null ? candidateIds : prev.selectedProjectIds;
      return {
        ...prev,
        selectedProjectIds: baseList.filter((id) => id !== proj.projectId),
      };
    });
    notify(
      'info',
      `ลบแถบโครงการออกจาก${activeQuarterLabelText}แล้ว`,
      `ซ่อน "${proj.name}" เฉพาะ${activeQuarterLabelText}ในหน้ารายงานนี้ (ไม่กระทบไตรมาสอื่นและข้อมูลจริงในระบบ)`
    );
  };

  const selectAllProjects = () => {
    updateCurrentQuarterSelection((prev) => ({ ...prev, selectedProjectIds: null }));
    notify('success', `แสดงโครงการทั้งหมดใน${activeQuarterLabelText}แล้ว`);
  };

  const clearAllProjects = () => {
    updateCurrentQuarterSelection((prev) => ({ ...prev, selectedProjectIds: [] }));
  };

  const toggleActivitySelection = (activityId: string, candidateIds: string[]) => {
    updateCurrentQuarterSelection((prev) => {
      const baseList = prev.selectedActivityIds === null ? candidateIds : prev.selectedActivityIds;
      const exists = baseList.includes(activityId);
      const next = exists ? baseList.filter((id) => id !== activityId) : [...baseList, activityId];
      return { ...prev, selectedActivityIds: next };
    });
  };

  const addSingleActivityToReport = (activityId: string, candidateIds: string[]) => {
    if (!activityId) return;
    updateCurrentQuarterSelection((prev) => {
      const baseList = prev.selectedActivityIds === null ? candidateIds : prev.selectedActivityIds;
      if (baseList.includes(activityId)) return prev;
      return { ...prev, selectedActivityIds: [...baseList, activityId] };
    });
  };

  const removeActivityFromReport = (act: ActivityRecord, candidateIds: string[]) => {
    updateCurrentQuarterSelection((prev) => {
      const baseList = prev.selectedActivityIds === null ? candidateIds : prev.selectedActivityIds;
      return {
        ...prev,
        selectedActivityIds: baseList.filter((id) => id !== act.activityId),
      };
    });
    notify(
      'info',
      `ลบแถบกิจกรรมย่อยออกจาก${activeQuarterLabelText}แล้ว`,
      `ซ่อน "${act.name}" เฉพาะ${activeQuarterLabelText}ในหน้ารายงานนี้ (ไม่กระทบไตรมาสอื่นและข้อมูลจริงในระบบ)`
    );
  };

  const selectAllActivities = () => {
    updateCurrentQuarterSelection((prev) => ({ ...prev, selectedActivityIds: null }));
    notify('success', `แสดงกิจกรรมย่อยทั้งหมดใน${activeQuarterLabelText}แล้ว`);
  };

  const clearAllActivities = () => {
    updateCurrentQuarterSelection((prev) => ({ ...prev, selectedActivityIds: [] }));
  };

  const setProjectReportBudgetOverride = (projectId: string, rawValue: string) => {
    updateCurrentQuarterSelection((prev) => {
      const nextOverrides = { ...prev.projectBudgetOverrides };
      if (rawValue.trim() === '') {
        delete nextOverrides[projectId];
      } else {
        const parsed = Number(rawValue);
        if (Number.isFinite(parsed) && parsed >= 0) {
          nextOverrides[projectId] = parsed;
        }
      }
      return { ...prev, projectBudgetOverrides: nextOverrides };
    });
  };

  const setActivityReportBudgetOverride = (activityId: string, rawValue: string) => {
    updateCurrentQuarterSelection((prev) => {
      const nextOverrides = { ...prev.activityBudgetOverrides };
      if (rawValue.trim() === '') {
        delete nextOverrides[activityId];
      } else {
        const parsed = Number(rawValue);
        if (Number.isFinite(parsed) && parsed >= 0) {
          nextOverrides[activityId] = parsed;
        }
      }
      return { ...prev, activityBudgetOverrides: nextOverrides };
    });
  };

  const resetCurrentQuarterBudgetOverrides = () => {
    updateCurrentQuarterSelection((prev) => ({
      ...prev,
      projectBudgetOverrides: {},
      activityBudgetOverrides: {},
    }));
    notify('info', `รีเซ็ตตัวเลขงบประมาณใน${activeQuarterLabelText}เป็นค่าจากระบบแล้ว`);
  };

  const customBudgetOverrideCount =
    Object.keys(activeSelection.projectBudgetOverrides).length +
    Object.keys(activeSelection.activityBudgetOverrides).length;

  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [pRes, aRes, eRes, prRes] = await Promise.all([
        apiFetch<ProjectRecord[]>('/api/projects'),
        apiFetch<ActivityRecord[]>('/api/activities'),
        apiFetch<ExpenseRecord[]>('/api/expenses'),
        apiFetch<ProgressRecord[]>('/api/progress'),
      ]);
      if (pRes.success && pRes.data) setProjects(pRes.data);
      if (aRes.success && aRes.data) setActivities(aRes.data);
      if (eRes.success && eRes.data) setExpenses(eRes.data);
      if (prRes.success && prRes.data) setProgressLogs(prRes.data);
    } catch {
      if (!silent) notify('error', 'โหลดข้อมูลรายงานรายไตรมาสไม่สำเร็จ', 'กรุณาลองใหม่อีกครั้ง');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const allFresh =
      isApiCacheFresh('/api/projects', 4000) &&
      isApiCacheFresh('/api/activities', 4000) &&
      isApiCacheFresh('/api/expenses', 4000) &&
      isApiCacheFresh('/api/progress', 4000);
    if (allFresh) return;
    void loadData(Boolean(cachedProjects && cachedActivities));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRealtimeRefresh(() => {
    void loadData(true);
  });

  const fiscalYearOptions = useMemo(() => {
    const set = new Set<string>(settings.fiscalYears.filter((fy) => fy.trim() !== 'พ.ศ. 2570'));
    projects.forEach((p) => {
      if (p.fiscalYear && p.fiscalYear.trim() !== 'พ.ศ. 2570') set.add(p.fiscalYear);
    });
    return Array.from(set).sort();
  }, [settings.fiscalYears, projects]);

  const responsibleOptions = useMemo(() => {
    const set = new Set<string>(RESPONSIBLE_GROUPS);
    projects.forEach((p) => {
      if (p.responsibleName) set.add(p.responsibleName);
    });
    activities.forEach((a) => {
      if (a.responsibleName) set.add(a.responsibleName);
    });
    return Array.from(set);
  }, [projects, activities]);

  const projectById = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    for (const p of projects) map.set(p.projectId, p);
    return map;
  }, [projects]);

  // Independent filtered candidate Projects (before quarter & individual selection)
  const baseProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (fiscalYear && p.fiscalYear !== fiscalYear) return false;
      if (departmentId && p.departmentId !== departmentId) return false;
      if (responsibleFilter && p.responsibleName !== responsibleFilter) return false;
      if (q) {
        const projHit =
          p.name.toLowerCase().includes(q) ||
          p.projectCode.toLowerCase().includes(q) ||
          (p.departmentName || '').toLowerCase().includes(q) ||
          p.responsibleName.toLowerCase().includes(q);
        if (!projHit) return false;
      }
      return true;
    });
  }, [projects, fiscalYear, departmentId, responsibleFilter, search]);

  // Independent filtered candidate Sub-Activities (before quarter & individual selection)
  const baseActivities = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activities.filter((a) => {
      const parent = projectById.get(a.projectId);
      if (fiscalYear && parent?.fiscalYear !== fiscalYear) return false;
      if (departmentId && parent?.departmentId !== departmentId) return false;
      if (responsibleFilter) {
        const actResp = a.responsibleName || parent?.responsibleName || '';
        if (actResp !== responsibleFilter) return false;
      }
      if (q) {
        const actHit =
          a.name.toLowerCase().includes(q) ||
          (a.activityCode || '').toLowerCase().includes(q) ||
          (a.responsibleName || '').toLowerCase().includes(q) ||
          (parent?.name || '').toLowerCase().includes(q) ||
          (parent?.projectCode || '').toLowerCase().includes(q);
        if (!actHit) return false;
      }
      return true;
    });
  }, [activities, projectById, fiscalYear, departmentId, responsibleFilter, search]);

  const todayMs = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }, []);

  // Build completely decoupled candidate & selected datasets for Projects and Sub-Activities for any quarter
  const buildQuarterDataset = useMemo(() => {
    const actsByProject = new Map<string, ActivityRecord[]>();
    for (const a of activities) {
      const list = actsByProject.get(a.projectId) || [];
      list.push(a);
      actsByProject.set(a.projectId, list);
    }

    const expByProject = new Map<string, ExpenseRecord[]>();
    const expByActivity = new Map<string, ExpenseRecord[]>();
    for (const e of expenses) {
      const pList = expByProject.get(e.projectId) || [];
      pList.push(e);
      expByProject.set(e.projectId, pList);
      if (e.activityId) {
        const aList = expByActivity.get(e.activityId) || [];
        aList.push(e);
        expByActivity.set(e.activityId, aList);
      }
    }

    const progByProject = new Map<string, ProgressRecord[]>();
    const progByActivity = new Map<string, ProgressRecord[]>();
    for (const pr of progressLogs) {
      const pList = progByProject.get(pr.projectId) || [];
      pList.push(pr);
      progByProject.set(pr.projectId, pList);
      if (pr.activityId) {
        const aList = progByActivity.get(pr.activityId) || [];
        aList.push(pr);
        progByActivity.set(pr.activityId, aList);
      }
    }

    return (qKey: QuarterKey) => {
      // 1. Candidate Projects strictly matching this quarter's period/records
      const candidateProjectRows: ReportProjectRow[] = [];
      for (const proj of baseProjects) {
        const effFy = fiscalYear || proj.fiscalYear;
        const projActs = actsByProject.get(proj.projectId) || [];
        const projExps = expByProject.get(proj.projectId) || [];
        const projProgs = progByProject.get(proj.projectId) || [];

        const projScheduleHit = doesRangeOverlapQuarter(proj.startDate, proj.endDate, qKey, effFy);
        const projExpInQuarter = projExps.filter((e) => doesDateMatchQuarter(e.date, qKey, effFy));
        const projProgInQuarter = projProgs.filter((pr) => doesDateMatchQuarter(pr.reportDate, qKey, effFy));
        const quarterActHits = projActs.filter((act) => {
          const actExps = expByActivity.get(act.activityId) || [];
          const actProgs = progByActivity.get(act.activityId) || [];
          return (
            doesRangeOverlapQuarter(act.startDate, act.endDate, qKey, effFy) ||
            actExps.some((e) => doesDateMatchQuarter(e.date, qKey, effFy)) ||
            actProgs.some((pr) => doesDateMatchQuarter(pr.reportDate, qKey, effFy))
          );
        });

        if (
          qKey === 'ALL' ||
          projScheduleHit ||
          projExpInQuarter.length > 0 ||
          projProgInQuarter.length > 0
        ) {
          const pQuarterSpent = projExpInQuarter.reduce((s, e) => s + Number(e.amount || 0), 0);
          const pCumulativeSpent =
            qKey === 'ALL' && !fiscalYear
              ? Number(proj.spentAmount || 0)
              : projExps
                  .filter((e) => doesDateMatchUpToQuarter(e.date, qKey, effFy))
                  .reduce((s, e) => s + Number(e.amount || 0), 0);
          const relevantProgs = qKey === 'ALL' ? projProgs : projProgInQuarter;
          const problemEntry = relevantProgs.find((pr) => pr.problem && pr.problem.trim());
          const qOverrides = reportSelectionByQuarter[qKey]?.projectBudgetOverrides || {};
          const overrideVal = qOverrides[proj.projectId];
          const reportBudget = overrideVal !== undefined ? overrideVal : Number(proj.budget || 0);
          candidateProjectRows.push({
            project: proj,
            reportBudget,
            hasCustomBudget: overrideVal !== undefined,
            quarterSpent: pQuarterSpent,
            cumulativeSpent: pCumulativeSpent,
            remainingBudget: Math.max(0, reportBudget - pCumulativeSpent),
            totalActivityCount: projActs.length,
            quarterActivityCount: quarterActHits.length,
            quarterProgressCount: projProgInQuarter.length,
            latestProblem: problemEntry?.problem || '',
            latestSolution: problemEntry?.solution || '',
            latestReportDate: problemEntry?.reportDate || '',
          });
        }
      }

      // 2. Candidate Sub-Activities strictly matching this quarter's period/records
      const candidateActivityRows: ReportActivityRow[] = [];
      for (const act of baseActivities) {
        const parent = projectById.get(act.projectId);
        const effFy = fiscalYear || parent?.fiscalYear || '';
        const actExps = expByActivity.get(act.activityId) || [];
        const actProgs = progByActivity.get(act.activityId) || [];

        const actScheduleHit = doesRangeOverlapQuarter(act.startDate, act.endDate, qKey, effFy);
        const actExpInQuarter = actExps.filter((e) => doesDateMatchQuarter(e.date, qKey, effFy));
        const actProgInQuarter = actProgs.filter((pr) => doesDateMatchQuarter(pr.reportDate, qKey, effFy));

        if (qKey === 'ALL' || actScheduleHit || actExpInQuarter.length > 0 || actProgInQuarter.length > 0) {
          const actQuarterSpent = actExpInQuarter.reduce((s, e) => s + Number(e.amount || 0), 0);
          const actCumSpent =
            qKey === 'ALL' && !fiscalYear
              ? Number(act.spentAmount ?? actExps.reduce((s, e) => s + Number(e.amount || 0), 0))
              : actExps
                  .filter((e) => doesDateMatchUpToQuarter(e.date, qKey, effFy))
                  .reduce((s, e) => s + Number(e.amount || 0), 0);
          const endDt = parseDateSafe(act.endDate);
          const actDelayed =
            Boolean(endDt && endDt.getTime() < todayMs) &&
            act.status !== 'เสร็จสิ้น' &&
            act.progressPercent < 100 &&
            act.status !== 'ระงับ/ชะลอ';

          const relevantProgs = qKey === 'ALL' ? actProgs : actProgInQuarter;
          const latestActProg = relevantProgs[0];
          const problemEntry = relevantProgs.find((pr) => pr.problem && pr.problem.trim());
          const qActOverrides = reportSelectionByQuarter[qKey]?.activityBudgetOverrides || {};
          const actOverrideVal = qActOverrides[act.activityId];
          const reportBudget = actOverrideVal !== undefined ? actOverrideVal : Number(act.budget || 0);

          candidateActivityRows.push({
            ...act,
            projectName: parent?.name || 'ไม่พบข้อมูลโครงการ',
            projectCode: parent?.projectCode || '-',
            departmentId: parent?.departmentId || 'OTHER',
            departmentName: parent?.departmentName || 'ไม่ระบุกลุ่มงาน',
            fiscalYear: parent?.fiscalYear || '-',
            reportBudget,
            hasCustomBudget: actOverrideVal !== undefined,
            quarterSpent: actQuarterSpent,
            cumulativeSpent: actCumSpent,
            remainingBudget: Math.max(0, reportBudget - actCumSpent),
            isDelayed: actDelayed,
            latestNote: latestActProg?.problem || latestActProg?.achievement || latestActProg?.detail || '',
            latestProblem: problemEntry?.problem || '',
            latestSolution: problemEntry?.solution || '',
            latestReportDate: problemEntry?.reportDate || '',
          });
        }
      }

      // 3. Apply THIS quarter's own independent selection (completely isolated from other quarters)
      const qSelection = reportSelectionByQuarter[qKey];
      const qSelectedProjectSet =
        qSelection.selectedProjectIds === null ? null : new Set(qSelection.selectedProjectIds);
      const qSelectedActivitySet =
        qSelection.selectedActivityIds === null ? null : new Set(qSelection.selectedActivityIds);

      const projectRows =
        qSelectedProjectSet === null
          ? candidateProjectRows
          : candidateProjectRows.filter((r) => qSelectedProjectSet.has(r.project.projectId));

      const activityRows =
        qSelectedActivitySet === null
          ? candidateActivityRows
          : candidateActivityRows.filter((a) => qSelectedActivitySet.has(a.activityId));

      // 4. Compute Executive KPI Metrics from selected Projects & selected Activities for this quarter
      const totalProjects = projectRows.length;
      const totalActivities = activityRows.length;
      const completedActivities = activityRows.filter(
        (a) => a.status === 'เสร็จสิ้น' || a.progressPercent >= 100
      ).length;
      const delayedActivities = activityRows.filter((a) => a.isDelayed).length;

      const totalProjectBudget = projectRows.reduce((s, r) => s + r.reportBudget, 0);
      const totalPlannedActivityBudget = activityRows.reduce((s, a) => s + a.reportBudget, 0);

      // Respect configured budget basis mode (combined / project_only / activity_only)
      const effectiveBudget =
        budgetConfig.basisMode === 'project_only'
          ? totalProjectBudget
          : budgetConfig.basisMode === 'activity_only'
            ? totalPlannedActivityBudget
            : totalProjectBudget + totalPlannedActivityBudget;

      // Deduplicate expenses belonging to selected Projects and/or selected Sub-Activities scoped to quarter period
      const rowProjIdSet = new Set(projectRows.map((r) => r.project.projectId));
      const rowActIdSet = new Set(activityRows.map((a) => a.activityId));
      let quarterSpent = 0;
      let cumulativeSpent = 0;
      for (const e of expenses) {
        const inSelectedProj = rowProjIdSet.has(e.projectId);
        const inSelectedAct = Boolean(e.activityId && rowActIdSet.has(e.activityId));
        if (!inSelectedProj && !inSelectedAct) continue;
        const expParent = projectById.get(e.projectId);
        const effFyExp = fiscalYear || expParent?.fiscalYear || '';
        const amt = Number(e.amount || 0);
        if (qKey === 'ALL' && !fiscalYear) {
          cumulativeSpent += amt;
        } else if (doesDateMatchUpToQuarter(e.date, qKey, effFyExp)) {
          cumulativeSpent += amt;
        }
        if (doesDateMatchQuarter(e.date, qKey, effFyExp)) {
          quarterSpent += amt;
        }
      }

      const projectProgressSum = projectRows.reduce((s, r) => s + Number(r.project.progressPercent || 0), 0);
      const activityProgressSum = activityRows.reduce((s, a) => s + Number(a.progressPercent || 0), 0);

      const completedProjects = projectRows.filter(
        (r) => r.project.status === 'เสร็จสิ้น' || r.project.progressPercent >= 100
      ).length;
      const delayedProjects = projectRows.filter((r) => r.project.isDelayed).length;
      const dueSoonProjects = projectRows.filter((r) => r.project.isDueSoon).length;

      const avgProjectProgress =
        totalProjects > 0 ? Math.round((projectProgressSum / totalProjects) * 10) / 10 : 0;
      const avgActivityProgress =
        totalActivities > 0 ? Math.round((activityProgressSum / totalActivities) * 10) / 10 : 0;
      const spentPercent = effectiveBudget > 0 ? Math.round((cumulativeSpent / effectiveBudget) * 1000) / 10 : 0;
      const quarterSpentPercent = effectiveBudget > 0 ? Math.round((quarterSpent / effectiveBudget) * 1000) / 10 : 0;
      const activityCompletionRate =
        totalActivities > 0 ? Math.round((completedActivities / totalActivities) * 1000) / 10 : 0;

      // Problems from both selected projects and selected sub-activities strictly within this quarter
      const problemsMap = new Map<
        string,
        {
          projectId: string;
          projectName: string;
          activityName?: string;
          problem: string;
          solution: string;
          reportDate: string;
        }
      >();
      for (const row of projectRows) {
        if (row.latestProblem) {
          const key = `${row.project.projectId}::${row.latestProblem}`;
          problemsMap.set(key, {
            projectId: row.project.projectId,
            projectName: row.project.name,
            problem: row.latestProblem,
            solution: row.latestSolution,
            reportDate: row.latestReportDate,
          });
        }
      }
      for (const act of activityRows) {
        if (act.latestProblem) {
          const key = `${act.projectId}::${act.latestProblem}`;
          if (!problemsMap.has(key)) {
            problemsMap.set(key, {
              projectId: act.projectId,
              projectName: act.projectName,
              activityName: act.name,
              problem: act.latestProblem,
              solution: act.latestSolution,
              reportDate: act.latestReportDate,
            });
          }
        }
      }

      return {
        candidateProjectRows,
        candidateActivityRows,
        projectRows,
        activityRows,
        metrics: {
          totalProjects,
          totalActivities,
          completedActivities,
          delayedActivities,
          totalProjectBudget,
          totalPlannedActivityBudget,
          effectiveBudget,
          quarterSpent,
          cumulativeSpent,
          remainingBudget: Math.max(0, effectiveBudget - cumulativeSpent),
          spentPercent,
          quarterSpentPercent,
          avgProjectProgress,
          avgActivityProgress,
          activityCompletionRate,
          completedProjects,
          delayedProjects,
          dueSoonProjects,
        },
        problemsList: Array.from(problemsMap.values()),
      };
    };
  }, [
    activities,
    expenses,
    progressLogs,
    baseProjects,
    baseActivities,
    projectById,
    fiscalYear,
    todayMs,
    reportSelectionByQuarter,
    budgetConfig.basisMode,
  ]);

  const quarterlyComparison = useMemo(
    () =>
      THAI_QUARTERS.map((q) => ({
        meta: q,
        ...buildQuarterDataset(q.key),
      })),
    [buildQuarterDataset]
  );

  const halfYearComparison = useMemo(
    () =>
      THAI_HALF_QUARTERS.map((q) => ({
        meta: q,
        ...buildQuarterDataset(q.key),
      })),
    [buildQuarterDataset]
  );

  const activeData = useMemo(() => buildQuarterDataset(selectedQuarter), [buildQuarterDataset, selectedQuarter]);

  const activeQuarterMeta = useMemo(
    () => ALL_QUARTER_METAS.find((q) => q.key === selectedQuarter) || null,
    [selectedQuarter]
  );

  const candidateProjectIds = useMemo(
    () => activeData.candidateProjectRows.map((r) => r.project.projectId),
    [activeData.candidateProjectRows]
  );
  const candidateActivityIds = useMemo(
    () => activeData.candidateActivityRows.map((a) => a.activityId),
    [activeData.candidateActivityRows]
  );

  const selectedProjectIdSet = useMemo(
    () => new Set(activeData.projectRows.map((r) => r.project.projectId)),
    [activeData.projectRows]
  );
  const selectedActivityIdSet = useMemo(
    () => new Set(activeData.activityRows.map((a) => a.activityId)),
    [activeData.activityRows]
  );

  // Picker filtered lists (inside each picker panel)
  const pickerProjectCandidates = useMemo(() => {
    const q = projectPickerSearch.trim().toLowerCase();
    if (!q) return activeData.candidateProjectRows;
    return activeData.candidateProjectRows.filter(
      ({ project: p }) =>
        p.name.toLowerCase().includes(q) ||
        p.projectCode.toLowerCase().includes(q) ||
        (p.departmentName || '').toLowerCase().includes(q) ||
        p.responsibleName.toLowerCase().includes(q)
    );
  }, [activeData.candidateProjectRows, projectPickerSearch]);

  const pickerActivityParentProjects = useMemo(() => {
    const map = new Map<string, { projectId: string; label: string }>();
    for (const a of activeData.candidateActivityRows) {
      if (!map.has(a.projectId)) {
        map.set(a.projectId, {
          projectId: a.projectId,
          label: `${a.projectCode} · ${a.projectName}`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'th'));
  }, [activeData.candidateActivityRows]);

  const pickerActivityCandidates = useMemo(() => {
    const q = activityPickerSearch.trim().toLowerCase();
    return activeData.candidateActivityRows.filter((a) => {
      if (activityPickerProjectId && a.projectId !== activityPickerProjectId) return false;
      if (q) {
        return (
          a.name.toLowerCase().includes(q) ||
          (a.activityCode || '').toLowerCase().includes(q) ||
          a.projectName.toLowerCase().includes(q) ||
          a.projectCode.toLowerCase().includes(q) ||
          (a.responsibleName || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [activeData.candidateActivityRows, activityPickerSearch, activityPickerProjectId]);

  // Group / Department Breakdown for Active Quarter (combines selected Project & Sub-Activity budgets)
  const groupBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        departmentId: string;
        name: string;
        projects: number;
        activities: number;
        completedActivities: number;
        projectBudget: number;
        activityBudget: number;
        quarterSpent: number;
        cumulativeSpent: number;
        projectProgressSum: number;
        activityProgressSum: number;
        delayedCount: number;
      }
    >();

    for (const d of departments) {
      map.set(d.departmentId, {
        departmentId: d.departmentId,
        name: d.name,
        projects: 0,
        activities: 0,
        completedActivities: 0,
        projectBudget: 0,
        activityBudget: 0,
        quarterSpent: 0,
        cumulativeSpent: 0,
        projectProgressSum: 0,
        activityProgressSum: 0,
        delayedCount: 0,
      });
    }

    const ensureDept = (deptId: string, deptName: string) => {
      const existing = map.get(deptId);
      if (existing) return existing;
      const created = {
        departmentId: deptId,
        name: deptName || 'ไม่ระบุกลุ่มงาน',
        projects: 0,
        activities: 0,
        completedActivities: 0,
        projectBudget: 0,
        activityBudget: 0,
        quarterSpent: 0,
        cumulativeSpent: 0,
        projectProgressSum: 0,
        activityProgressSum: 0,
        delayedCount: 0,
      };
      map.set(deptId, created);
      return created;
    };

    for (const row of activeData.projectRows) {
      const p = row.project;
      const entry = ensureDept(p.departmentId || 'OTHER', p.departmentName || 'ไม่ระบุกลุ่มงาน');
      entry.projects += 1;
      entry.projectBudget += row.reportBudget;
      entry.projectProgressSum += Number(p.progressPercent || 0);
      if (p.isDelayed) entry.delayedCount += 1;
    }

    for (const act of activeData.activityRows) {
      const entry = ensureDept(act.departmentId || 'OTHER', act.departmentName || 'ไม่ระบุกลุ่มงาน');
      entry.activities += 1;
      if (act.status === 'เสร็จสิ้น' || act.progressPercent >= 100) entry.completedActivities += 1;
      entry.activityBudget += act.reportBudget;
      entry.activityProgressSum += Number(act.progressPercent || 0);
      if (act.isDelayed) entry.delayedCount += 1;
    }

    for (const e of expenses) {
      const inSelectedProj = selectedProjectIdSet.has(e.projectId);
      const inSelectedAct = Boolean(e.activityId && selectedActivityIdSet.has(e.activityId));
      if (!inSelectedProj && !inSelectedAct) continue;
      const parent = projectById.get(e.projectId);
      const effFyExp = fiscalYear || parent?.fiscalYear || '';
      const entry = ensureDept(parent?.departmentId || 'OTHER', parent?.departmentName || 'ไม่ระบุกลุ่มงาน');
      const amt = Number(e.amount || 0);
      if (selectedQuarter === 'ALL' && !fiscalYear) {
        entry.cumulativeSpent += amt;
      } else if (doesDateMatchUpToQuarter(e.date, selectedQuarter, effFyExp)) {
        entry.cumulativeSpent += amt;
      }
      if (doesDateMatchQuarter(e.date, selectedQuarter, effFyExp)) {
        entry.quarterSpent += amt;
      }
    }

    return Array.from(map.values())
      .filter((g) => g.projects > 0 || g.activities > 0)
      .map((g) => {
        const budget =
          budgetConfig.basisMode === 'project_only'
            ? g.projectBudget
            : budgetConfig.basisMode === 'activity_only'
              ? g.activityBudget
              : g.projectBudget + g.activityBudget;
        return {
          ...g,
          budget,
          remainingBudget: Math.max(0, budget - g.cumulativeSpent),
          spentPct: budget > 0 ? Math.round((g.cumulativeSpent / budget) * 1000) / 10 : 0,
          avgProjectProg: g.projects > 0 ? Math.round((g.projectProgressSum / g.projects) * 10) / 10 : 0,
          avgActivityProg:
            g.activities > 0
              ? Math.round((g.activityProgressSum / g.activities) * 10) / 10
              : g.projects > 0
                ? Math.round((g.projectProgressSum / g.projects) * 10) / 10
                : 0,
        };
      })
      .sort((a, b) => b.budget - a.budget);
  }, [
    activeData.projectRows,
    activeData.activityRows,
    departments,
    expenses,
    selectedProjectIdSet,
    selectedActivityIdSet,
    projectById,
    selectedQuarter,
    fiscalYear,
    budgetConfig.basisMode,
  ]);

  // Executive Analytical Summary (Dynamic, grounded directly in selected Projects & Sub-Activities)
  const executiveAnalysis = useMemo(() => {
    const m = activeData.metrics;
    const qTitle = activeQuarterMeta ? activeQuarterMeta.label : 'ทั้งปีงบประมาณ (ไตรมาส 1–4)';
    const targetPct = activeQuarterMeta ? activeQuarterMeta.targetDisbursementPct : 100;

    if (m.totalProjects === 0 && m.totalActivities === 0) {
      return {
        executionNarrative: `ยังไม่มีโครงการหรือกิจกรรมย่อยที่คัดเลือกไว้สำหรับช่วง ${qTitle}`,
        budgetNarrative: 'ยังไม่มีข้อมูลการเบิกจ่ายและงบประมาณสำหรับประเมินผลในช่วงเวลานี้',
        groupNarrative: 'กรุณาเลือกรายการโครงการหรือกิจกรรมย่อยเฉพาะราย หรือปรับตัวกรองด้านบนเพื่อดูผลวิเคราะห์',
        riskNarrative: 'ไม่พบประเด็นความเสี่ยงเนื่องจากยังไม่มีรายการที่คัดเลือกในรายงาน',
        recommendations: ['เลือกรายการโครงการหรือกิจกรรมย่อยในส่วนที่ 1 และส่วนที่ 2 เพื่อแสดงผลสรุปสำหรับผู้บริหาร'],
        budgetPaceStatus: 'neutral' as 'on_track' | 'watch' | 'lagging' | 'neutral',
      };
    }

    const projectsWithoutActs = activeData.projectRows.filter((r) => r.totalActivityCount === 0).length;
    const gap = Math.round((m.avgProjectProgress - m.avgActivityProgress) * 10) / 10;
    let alignmentNote = '';
    if (m.totalProjects === 0 && m.totalActivities > 0) {
      alignmentNote = `รายงานฉบับนี้คัดเลือกเฉพาะกิจกรรมย่อยจำนวน ${formatNumber(m.totalActivities)} รายการ มีความก้าวหน้าเฉลี่ย ${m.avgActivityProgress}%`;
    } else if (m.totalActivities === 0) {
      alignmentNote = `รายงานฉบับนี้คัดเลือกเฉพาะระดับโครงการจำนวน ${formatNumber(m.totalProjects)} โครงการ ความก้าวหน้าเฉลี่ย ${m.avgProjectProgress}%`;
    } else if (Math.abs(gap) <= 5) {
      alignmentNote = `ความก้าวหน้าโครงการที่เลือก (${m.avgProjectProgress}%) สอดคล้องกับกิจกรรมย่อยที่เลือก (${m.avgActivityProgress}%)`;
    } else if (gap > 5) {
      alignmentNote = `ความก้าวหน้าโครงการที่เลือก (${m.avgProjectProgress}%) สูงกว่าค่าเฉลี่ยกิจกรรมย่อย (${m.avgActivityProgress}%) ควรเร่งปิดกิจกรรมย่อยที่ค้างอยู่`;
    } else {
      alignmentNote = `กิจกรรมย่อยที่เลือกคืบหน้าเฉลี่ย ${m.avgActivityProgress}% ขณะที่ภาพรวมโครงการที่เลือกอยู่ที่ ${m.avgProjectProgress}%`;
    }

    const executionNarrative = `ใน${qTitle} มีรายการที่คัดเลือกเข้าสู่รายงานผู้บริหารประกอบด้วย โครงการ ${formatNumber(m.totalProjects)} โครงการ และกิจกรรมย่อย ${formatNumber(m.totalActivities)} กิจกรรม (เสร็จสิ้นแล้ว ${formatNumber(m.completedActivities)} กิจกรรม คิดเป็น ${m.activityCompletionRate}%) — ${alignmentNote}${
      projectsWithoutActs > 0 ? ` (มี ${formatNumber(projectsWithoutActs)} โครงการที่ยังไม่ได้กำหนดกิจกรรมย่อย)` : ''
    }`;

    const diffFromTarget = Math.round((m.spentPercent - targetPct) * 10) / 10;
    const budgetPaceStatus: 'on_track' | 'watch' | 'lagging' =
      diffFromTarget >= -5 ? 'on_track' : diffFromTarget >= -20 ? 'watch' : 'lagging';

    const budgetPaceText =
      budgetPaceStatus === 'on_track'
        ? `อยู่ในเกณฑ์ดี เป็นไปตามเป้าหมายสะสมไตรมาส (${targetPct}%)`
        : budgetPaceStatus === 'watch'
          ? `ต่ำกว่าเป้าหมายสะสมไตรมาส (${targetPct}%) อยู่ ${Math.abs(diffFromTarget).toFixed(1)} จุด ควรเร่งรัดการเบิกจ่าย`
          : `ต่ำกว่าเป้าหมายสะสมไตรมาส (${targetPct}%) อย่างมีนัยสำคัญ (${Math.abs(diffFromTarget).toFixed(1)} จุด) ควรติดตามเร่งด่วน`;

    const budgetBasisDetail =
      budgetConfig.basisMode === 'project_only'
        ? `เฉพาะงบโครงการ ${formatCurrency(m.totalProjectBudget)} บาท`
        : budgetConfig.basisMode === 'activity_only'
          ? `เฉพาะงบกิจกรรมย่อย ${formatCurrency(m.totalPlannedActivityBudget)} บาท`
          : `งบโครงการ ${formatCurrency(m.totalProjectBudget)} บาท + งบกิจกรรมย่อย ${formatCurrency(m.totalPlannedActivityBudget)} บาท`;

    const budgetScopeLabel = `${budgetConfig.budgetColumnLabel}รวมเฉพาะที่คัดเลือก ${formatCurrency(m.effectiveBudget)} บาท (${budgetBasisDetail})`;

    const budgetNarrative = `${budgetScopeLabel} มีการเบิกจ่ายจริงเฉพาะในช่วงรายงานนี้ ${formatCurrency(m.quarterSpent)} บาท (${m.quarterSpentPercent}%) และเบิกจ่ายสะสมรวม ${formatCurrency(m.cumulativeSpent)} บาท (${m.spentPercent}%) คงเหลือ ${formatCurrency(m.remainingBudget)} บาท — ${budgetPaceText}`;

    const topGroup = [...groupBreakdown].sort((a, b) => b.avgActivityProg - a.avgActivityProg)[0];
    const laggingGroup = [...groupBreakdown].sort((a, b) => b.delayedCount - a.delayedCount || a.spentPct - b.spentPct)[0];
    const groupNarrative = topGroup
      ? `กลุ่มงานที่มีผลความก้าวหน้าเฉลี่ยสูงสุดคือ "${topGroup.name}" (${topGroup.activities > 0 ? topGroup.avgActivityProg : topGroup.avgProjectProg}%, เบิกจ่าย ${topGroup.spentPct}% จากงบ ${formatCurrency(topGroup.budget)} บาท)${
          laggingGroup && laggingGroup.departmentId !== topGroup.departmentId && laggingGroup.delayedCount > 0
            ? ` ขณะที่ "${laggingGroup.name}" มีรายการล่าช้า ${laggingGroup.delayedCount} รายการ ควรกำกับติดตามใกล้ชิด`
            : ''
        }`
      : 'ยังไม่มีการแบ่งกลุ่มงานสำหรับวิเคราะห์';

    const riskNarrative =
      m.delayedProjects > 0 || m.delayedActivities > 0 || activeData.problemsList.length > 0
        ? `พบโครงการล่าช้าเกินกำหนด ${formatNumber(m.delayedProjects)} โครงการ, กิจกรรมย่อยล่าช้า ${formatNumber(m.delayedActivities)} กิจกรรม และโครงการใกล้ครบกำหนดใน 14 วัน ${formatNumber(m.dueSoonProjects)} โครงการ${
            activeData.problemsList.length > 0
              ? ` พร้อมบันทึกปัญหา/อุปสรรค ${activeData.problemsList.length} ประเด็น`
              : ''
          }`
        : `ผลการดำเนินงานทุกรายการที่คัดเลือกใน${qTitle} เป็นไปตามกรอบเวลา ไม่พบรายการที่ล่าช้าเกินกำหนด`;

    const recommendations: string[] = [];
    if (m.delayedProjects > 0 || m.delayedActivities > 0) {
      recommendations.push(
        `เร่งติดตามโครงการ/กิจกรรมย่อยที่เลยกำหนด (${formatNumber(m.delayedProjects)} โครงการ / ${formatNumber(m.delayedActivities)} กิจกรรม) เพื่อปรับแผนดำเนินงานหรือขอขยายระยะเวลา`
      );
    }
    if (budgetPaceStatus !== 'on_track' && m.remainingBudget > 0) {
      recommendations.push(
        `ผลักดันการเบิกจ่ายงบประมาณคงเหลือ ${formatCurrency(m.remainingBudget)} บาท ของรายการที่ดำเนินการแล้วเสร็จให้ส่งเอกสารเบิกจ่ายภายในสิ้นไตรมาส`
      );
    }
    if (projectsWithoutActs > 0) {
      recommendations.push(
        `กำชับผู้รับผิดชอบโครงการที่ยังไม่มีกิจกรรมย่อย (${formatNumber(projectsWithoutActs)} โครงการ) ให้บันทึกแผนกิจกรรมย่อยเพื่อใช้วัดผลอย่างครบถ้วน`
      );
    }
    if (m.dueSoonProjects > 0) {
      recommendations.push(
        `แจ้งเตือนล่วงหน้าแก่กลุ่มงานที่มีโครงการใกล้ครบกำหนดภายใน 14 วัน (${formatNumber(m.dueSoonProjects)} โครงการ) เพื่อเตรียมสรุปผลลัพธ์และแนบหลักฐาน`
      );
    }
    if (recommendations.length === 0) {
      recommendations.push('รักษามาตรฐานการกำกับติดตามและบันทึกความก้าวหน้าอย่างต่อเนื่อง เพื่อเตรียมสรุปผลประจำปีงบประมาณ');
    }

    return {
      executionNarrative,
      budgetNarrative,
      groupNarrative,
      riskNarrative,
      recommendations,
      budgetPaceStatus,
    };
  }, [activeData, activeQuarterMeta, groupBreakdown, budgetConfig.basisMode, budgetConfig.budgetColumnLabel]);

  const handleExportCsv = () => {
    const headers = [
      'ประเภท',
      'ไตรมาส',
      'ปีงบประมาณ',
      'รหัสโครงการ',
      'ชื่อโครงการ',
      'กลุ่มงาน',
      'รหัสกิจกรรมย่อย',
      'ชื่อกิจกรรมย่อย',
      'ผู้รับผิดชอบ',
      'วันเริ่มต้น',
      'วันสิ้นสุด',
      `${budgetConfig.budgetColumnLabel} (บาท)`,
      'เบิกจ่ายในช่วงรายงาน (บาท)',
      'เบิกจ่ายสะสม (บาท)',
      'คงเหลือ (บาท)',
      'ความก้าวหน้า (%)',
      'สถานะ',
    ];

    const qLabel = activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปีงบประมาณ';
    const csvRows: string[][] = [headers];

    for (const row of activeData.projectRows) {
      const p = row.project;
      csvRows.push([
        'โครงการ',
        qLabel,
        p.fiscalYear,
        p.projectCode,
        p.name,
        p.departmentName || '',
        '-',
        '-',
        p.responsibleName,
        p.startDate,
        p.endDate,
        String(row.reportBudget),
        String(row.quarterSpent),
        String(row.cumulativeSpent),
        String(row.remainingBudget),
        String(p.progressPercent || 0),
        p.isDelayed ? 'ล่าช้า' : p.status,
      ]);
    }

    for (const a of activeData.activityRows) {
      csvRows.push([
        'กิจกรรมย่อย',
        qLabel,
        a.fiscalYear,
        a.projectCode,
        a.projectName,
        a.departmentName,
        a.activityCode || '-',
        a.name,
        a.responsibleName || '-',
        a.startDate,
        a.endDate,
        String(a.reportBudget),
        String(a.quarterSpent),
        String(a.cumulativeSpent),
        String(a.remainingBudget),
        String(a.progressPercent || 0),
        a.isDelayed ? 'ล่าช้า' : a.status,
      ]);
    }

    const csvString =
      '\uFEFF' +
      csvRows
        .map((cols) => cols.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','))
        .join('\r\n');
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `รายงานรายไตรมาส_${selectedQuarter}_${fiscalYear || 'all'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('success', 'ส่งออกไฟล์ CSV สำเร็จ');
  };

  const selectedDeptName = departments.find((d) => d.departmentId === departmentId)?.name || 'ทุกกลุ่มงาน';

  const maxQuarterBudget = Math.max(
    1,
    ...quarterlyComparison.map((q) => Math.max(q.metrics.effectiveBudget, q.metrics.quarterSpent)),
    ...halfYearComparison.map((q) => Math.max(q.metrics.effectiveBudget, q.metrics.quarterSpent))
  );

  return (
    <div className="space-y-6 animate-content-in">
      <div className="no-print space-y-6">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl grad-purple flex items-center justify-center text-white shrink-0">
              <BarChart3 className="w-6 h-6" />
            </div>
            <div>
              <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">
                รายงานรายไตรมาสสำหรับผู้บริหาร
              </h2>
              <p className="text-xs text-[#515D7D]">
                เชื่อมโยงข้อมูลโครงการ กิจกรรมย่อย การเบิกจ่าย และความก้าวหน้ารายไตรมาส พร้อมสรุปผลวิเคราะห์เชิงบริหาร
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setShowBudgetCustomizer((v) => !v)}
              className={`btn-pastel min-h-[44px] px-4 py-2 text-sm flex-1 sm:flex-none ${
                showBudgetCustomizer || customBudgetOverrideCount > 0 ? 'btn-warning' : 'btn-secondary'
              }`}
            >
              <Pencil className="w-4 h-4 btn-icon" />
              ปรับช่องงบประมาณ{customBudgetOverrideCount > 0 ? ` (${customBudgetOverrideCount})` : ''}
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="btn-pastel btn-secondary min-h-[44px] px-4 py-2 text-sm flex-1 sm:flex-none"
            >
              <Download className="w-4 h-4 btn-icon" />
              ส่งออก CSV
            </button>
            <button
              type="button"
              onClick={handlePrintQuarterly}
              className="btn-pastel btn-purple min-h-[44px] px-5 py-2 text-sm flex-1 sm:flex-none"
            >
              <Printer className="w-4 h-4 btn-icon" />
              พิมพ์รายงานผู้บริหาร (A4)
            </button>
          </div>
        </div>

        {/* Budget Customization & Inline Editing Panel (For Report & A4 Print) */}
        {showBudgetCustomizer && (
          <div className="pastel-card p-4 sm:p-5 space-y-4 border-[#F26B1D]/40 bg-[#FFFDF9]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DFD9C8] pb-3">
              <div>
                <h3 className="font-mitr font-semibold text-sm sm:text-base text-[#1C2B4F]">
                  ปรับแต่งช่องงบประมาณสำหรับการรายงานและการพิมพ์ A4
                </h3>
                <p className="text-xs text-[#515D7D]">
                  เปลี่ยนชื่อหัวตาราง เลือกคอลัมน์งบประมาณ กำหนดฐานคำนวณ และแก้ไขตัวเลขงบประมาณเฉพาะในรายงานนี้ (ไม่กระทบข้อมูลจริงในระบบ)
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {customBudgetOverrideCount > 0 && (
                  <button
                    type="button"
                    onClick={resetCurrentQuarterBudgetOverrides}
                    className="px-3 py-1.5 rounded-lg border border-[#DFD9C8] bg-white hover:bg-[#FDECE9] text-xs font-medium text-[#C83E2B] cursor-pointer"
                  >
                    รีเซ็ตตัวเลขงบเป็นค่าจากระบบ ({customBudgetOverrideCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBudgetConfig(DEFAULT_REPORT_BUDGET_CONFIG);
                    notify('info', 'คืนค่าการตั้งค่าช่องงบประมาณเริ่มต้นแล้ว');
                  }}
                  className="px-3 py-1.5 rounded-lg border border-[#DFD9C8] bg-white hover:bg-[#F3F0E6] text-xs font-medium text-[#1C2B4F] cursor-pointer"
                >
                  คืนค่าเริ่มต้น
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* 1. Rename budget column */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#1C2B4F]">
                  ชื่อช่องงบประมาณในรายงาน / พิมพ์ A4
                </label>
                <input
                  type="text"
                  value={budgetConfig.budgetColumnLabel}
                  maxLength={48}
                  onChange={(e) =>
                    setBudgetConfig((prev) => ({
                      ...prev,
                      budgetColumnLabel: e.target.value,
                    }))
                  }
                  onBlur={() => {
                    if (!budgetConfig.budgetColumnLabel.trim()) {
                      setBudgetConfig((prev) => ({
                        ...prev,
                        budgetColumnLabel: DEFAULT_REPORT_BUDGET_CONFIG.budgetColumnLabel,
                      }));
                    }
                  }}
                  placeholder="เช่น งบประมาณ"
                  className="w-full px-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-sm text-[#1C2B4F] focus:border-[#F26B1D] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5">
                  {BUDGET_LABEL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        setBudgetConfig((prev) => ({ ...prev, budgetColumnLabel: preset }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] border cursor-pointer transition-colors ${
                        budgetConfig.budgetColumnLabel === preset
                          ? 'bg-[#1C2B4F] text-[#F3F0E6] border-[#1C2B4F]'
                          : 'bg-white text-[#515D7D] border-[#DFD9C8] hover:bg-[#FAF8F2]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {/* 2. Budget calculation basis */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#1C2B4F]">
                  ฐานคำนวณยอดงบประมาณรวมในสรุป
                </label>
                <div className="flex flex-col gap-1.5">
                  {(
                    [
                      { id: 'combined', label: 'รวมงบโครงการ + กิจกรรมย่อย (ค่าเริ่มต้น)' },
                      { id: 'project_only', label: 'ใช้เฉพาะงบโครงการ (ไม่บวกงบกิจกรรมซ้ำ)' },
                      { id: 'activity_only', label: 'ใช้เฉพาะงบกิจกรรมย่อย' },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.id}
                      className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                        budgetConfig.basisMode === opt.id
                          ? 'bg-white border-[#F26B1D] text-[#1C2B4F] font-medium'
                          : 'bg-[#FAF8F2] border-[#DFD9C8] text-[#515D7D]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="reportBudgetBasisMode"
                        checked={budgetConfig.basisMode === opt.id}
                        onChange={() =>
                          setBudgetConfig((prev) => ({ ...prev, basisMode: opt.id }))
                        }
                        className="accent-[#F26B1D] cursor-pointer"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* 3. Toggle columns & inline value edit mode */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#1C2B4F]">
                  เลือกช่องงบประมาณที่แสดงในการรายงานและการพิมพ์
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { key: 'showBudgetCol', label: budgetConfig.budgetColumnLabel || 'งบประมาณ' },
                      { key: 'showQuarterSpentCol', label: 'เบิกจ่ายช่วงนี้' },
                      { key: 'showCumulativeSpentCol', label: 'เบิกจ่ายสะสม' },
                      { key: 'showRemainingCol', label: 'งบคงเหลือ' },
                    ] as const
                  ).map((col) => (
                    <label
                      key={col.key}
                      className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={budgetConfig[col.key]}
                        onChange={(e) =>
                          setBudgetConfig((prev) => ({
                            ...prev,
                            [col.key]: e.target.checked,
                          }))
                        }
                        className="rounded accent-[#1C2B4F] cursor-pointer"
                      />
                      <span className="truncate">{col.label}</span>
                    </label>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setEditBudgetValues((v) => !v)}
                  className={`w-full mt-1 px-3 py-2 rounded-xl border text-xs font-mitr font-medium flex items-center justify-center gap-2 cursor-pointer transition-colors ${
                    editBudgetValues
                      ? 'bg-[#F26B1D] text-white border-[#F26B1D]'
                      : 'bg-white text-[#1C2B4F] border-[#1C2B4F]/40 hover:bg-[#FAF8F2]'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                  {editBudgetValues
                    ? 'กำลังเปิดแก้ไขตัวเลขงบประมาณในตาราง (คลิกเพื่อปิด)'
                    : 'เปิดช่องแก้ไขตัวเลขงบประมาณในตารางรายงาน'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 4-Quarter + Half-Year Segmented Selector + Master Filters */}
        <div className="pastel-card p-4 sm:p-5 space-y-4">
          <div>
            <p className="text-xs font-medium text-[#515D7D] mb-2">
              เลือกช่วงไตรมาสตามปีงบประมาณ (ต.ค.–ก.ย.) — รองรับรายไตรมาส และรอบครึ่งปี (ไตรมาส 1–2 / ไตรมาส 3–4)
            </p>
            <div className="flex flex-wrap gap-1.5 p-1.5 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8]">
              <button
                type="button"
                onClick={() => handleSelectQuarter('ALL')}
                className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-mitr font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedQuarter === 'ALL'
                    ? 'bg-[#1C2B4F] text-[#F3F0E6] shadow-sm'
                    : 'text-[#515D7D] hover:text-[#1C2B4F] hover:bg-white'
                }`}
              >
                ทั้งหมด (4 ไตรมาส)
              </button>
              {QUARTER_SELECTOR_ORDER.map((q) => {
                const active = selectedQuarter === q.key;
                const activeClass = q.isHalfYear
                  ? 'bg-[#2D4A7C] text-white shadow-sm'
                  : 'bg-[#F26B1D] text-white shadow-sm';
                const idleClass = q.isHalfYear
                  ? 'text-[#2D4A7C] bg-white/80 border border-[#2D4A7C]/20 hover:bg-white'
                  : 'text-[#515D7D] hover:text-[#1C2B4F] hover:bg-white';
                return (
                  <button
                    key={q.key}
                    type="button"
                    onClick={() => handleSelectQuarter(q.key)}
                    className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-mitr font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active ? activeClass : idleClass
                    }`}
                  >
                    {q.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-[#515D7D] mb-1">ปีงบประมาณ</label>
              <select
                value={fiscalYear}
                onChange={(e) => setFiscalYear(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:bg-white focus:outline-none"
              >
                <option value="">ทุกปีงบประมาณ</option>
                {fiscalYearOptions.map((fy) => (
                  <option key={fy} value={fy}>
                    ปีงบประมาณ {fy}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#515D7D] mb-1">กลุ่มงาน</label>
              <select
                value={departmentId}
                disabled={user.role === 'head'}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:bg-white focus:outline-none disabled:opacity-65"
              >
                <option value="">ทุกกลุ่มงาน</option>
                {departments.map((d) => (
                  <option key={d.departmentId} value={d.departmentId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#515D7D] mb-1">ผู้รับผิดชอบ</label>
              <select
                value={responsibleFilter}
                onChange={(e) => setResponsibleFilter(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:bg-white focus:outline-none"
              >
                <option value="">ทุกผู้รับผิดชอบ</option>
                {responsibleOptions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#515D7D] mb-1">ค้นหาโครงการ / กิจกรรมย่อย</label>
              <div className="relative">
                <Search className="w-4 h-4 text-[#515D7D] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="ชื่อ รหัสโครงการ กิจกรรม..."
                  className="w-full pl-9 pr-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setSelectedQuarter(getCurrentFiscalQuarter());
                setFiscalYear('');
                setDepartmentId(user.role === 'head' ? user.departmentId : '');
                setResponsibleFilter('');
                setSearch('');
              }}
              className="btn-pastel btn-secondary min-h-[42px] px-4 py-2 text-sm w-full"
            >
              <RotateCcw className="w-4 h-4 btn-icon" />
              รีเซ็ตตัวกรอง
            </button>
          </div>
        </div>

        {loading ? (
          <div className="space-y-5">
            <SkeletonCards count={4} />
            <SkeletonTable rows={6} />
          </div>
        ) : (
          <>
            {/* Executive KPI Strip (4 Core Cards, Single-Level Depth, Tabular Numerals) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <div className="pastel-card p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-[#515D7D]">
                  <span>โครงการ · กิจกรรมย่อยที่เลือก</span>
                  <FolderKanban className="w-4 h-4 text-[#1C2B4F]" />
                </div>
                <p className="font-mitr font-semibold text-2xl text-[#1C2B4F] tabular-nums">
                  {formatNumber(activeData.metrics.totalProjects)} โครงการ · {formatNumber(activeData.metrics.totalActivities)} กิจกรรม
                </p>
                <p className="text-xs text-[#515D7D] tabular-nums">
                  กิจกรรมย่อยเสร็จสิ้น {formatNumber(activeData.metrics.completedActivities)}/{formatNumber(activeData.metrics.totalActivities)} ({activeData.metrics.activityCompletionRate}%)
                </p>
              </div>

              <div className="pastel-card p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-[#515D7D]">
                  <span>ความก้าวหน้าเฉลี่ยโครงการ / กิจกรรมย่อย</span>
                  <ListChecks className="w-4 h-4 text-[#1E7E62]" />
                </div>
                <p className="font-mitr font-semibold text-2xl text-[#1E7E62] tabular-nums">
                  {activeData.metrics.avgProjectProgress}% / {activeData.metrics.avgActivityProgress}%
                </p>
                <p className="text-xs text-[#515D7D] tabular-nums">
                  โครงการเสร็จสิ้น {formatNumber(activeData.metrics.completedProjects)} โครงการ
                </p>
              </div>

              <div className="pastel-card p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-[#515D7D]">
                  <span>{budgetConfig.budgetColumnLabel}ที่เลือก · เบิกจ่ายช่วงนี้</span>
                  <Wallet className="w-4 h-4 text-[#F26B1D]" />
                </div>
                <p className="font-mitr font-semibold text-2xl text-[#F26B1D] tabular-nums">
                  {formatCurrency(activeData.metrics.effectiveBudget)} บ.
                </p>
                <p className="text-xs text-[#515D7D] tabular-nums">
                  {budgetConfig.basisMode === 'project_only'
                    ? `เฉพาะงบโครงการ`
                    : budgetConfig.basisMode === 'activity_only'
                      ? `เฉพาะงบกิจกรรมย่อย`
                      : `โครงการ ${formatCurrency(activeData.metrics.totalProjectBudget)} + กิจกรรม ${formatCurrency(activeData.metrics.totalPlannedActivityBudget)}`}{' '}
                  · เบิกช่วงนี้ {formatCurrency(activeData.metrics.quarterSpent)} บ. ({activeData.metrics.spentPercent}%)
                </p>
              </div>

              <div className="pastel-card p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-[#515D7D]">
                  <span>สถานะความเสี่ยงและกำหนดการ</span>
                  {activeData.metrics.delayedProjects > 0 || activeData.metrics.delayedActivities > 0 ? (
                    <AlertTriangle className="w-4 h-4 text-[#C83E2B]" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-[#1E7E62]" />
                  )}
                </div>
                <p
                  className={`font-mitr font-semibold text-2xl tabular-nums ${
                    activeData.metrics.delayedProjects + activeData.metrics.delayedActivities > 0
                      ? 'text-[#C83E2B]'
                      : 'text-[#1E7E62]'
                  }`}
                >
                  ล่าช้า {formatNumber(activeData.metrics.delayedProjects)} โครงการ · {formatNumber(activeData.metrics.delayedActivities)} กิจกรรม
                </p>
                <p className="text-xs text-[#515D7D] tabular-nums">
                  ใกล้ครบกำหนดใน 14 วัน {formatNumber(activeData.metrics.dueSoonProjects)} โครงการ
                </p>
              </div>
            </div>

            {/* 4-Quarter + Half-Year Comparison Matrix (Interactive: click any period to focus) */}
            <div className="pastel-card p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                    เปรียบเทียบผลการดำเนินงานทั้ง 4 ไตรมาส และรอบครึ่งปี (ไตรมาส 1–2 / 3–4)
                  </h3>
                  <p className="text-xs text-[#515D7D]">
                    คลิกที่ไตรมาสหรือช่วงไตรมาส 1–2 / 3–4 เพื่อสลับดูรายละเอียดโครงการและกิจกรรมย่อยที่คัดเลือกไว้
                  </p>
                </div>
                <span className="text-xs text-[#515D7D] tabular-nums">
                  {fiscalYear ? `ปีงบประมาณ ${fiscalYear}` : 'รวมทุกปีงบประมาณ'} · {selectedDeptName}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
                {quarterlyComparison.map(({ meta, metrics }) => {
                  const isActive = selectedQuarter === meta.key;
                  const budgetBarWidth = Math.max(
                    4,
                    Math.round((metrics.effectiveBudget / maxQuarterBudget) * 100)
                  );
                  const spentBarWidth =
                    metrics.effectiveBudget > 0
                      ? Math.min(100, Math.round((metrics.quarterSpent / metrics.effectiveBudget) * 100))
                      : 0;
                  return (
                    <button
                      key={meta.key}
                      type="button"
                      onClick={() => handleSelectQuarter(meta.key)}
                      className={`text-left rounded-2xl border p-4 transition-colors cursor-pointer space-y-3 ${
                        isActive
                          ? 'bg-[#FAF8F2] border-[#1C2B4F] ring-1 ring-[#1C2B4F]'
                          : 'bg-white border-[#DFD9C8] hover:bg-[#FAF8F2]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mitr font-semibold text-sm text-[#1C2B4F]">
                          {meta.shortLabel}
                        </span>
                        <span className="text-xs text-[#515D7D]">{meta.monthsLabel}</span>
                      </div>

                      <div className="space-y-1.5 text-xs tabular-nums">
                        <div className="flex justify-between">
                          <span className="text-[#515D7D]">โครงการ / กิจกรรมย่อย</span>
                          <span className="font-medium text-[#1C2B4F]">
                            {formatNumber(metrics.totalProjects)} / {formatNumber(metrics.totalActivities)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#515D7D]">{budgetConfig.budgetColumnLabel}</span>
                          <span className="font-medium text-[#1C2B4F]">
                            {formatCurrency(metrics.effectiveBudget)} บ.
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#515D7D]">เบิกจ่ายในไตรมาส</span>
                          <span className="font-medium text-[#F26B1D]">
                            {formatCurrency(metrics.quarterSpent)} บ.
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#515D7D]">ความก้าวหน้ากิจกรรมย่อย</span>
                          <span className="font-mitr font-semibold text-[#1E7E62]">
                            {metrics.avgActivityProgress}%
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="h-2 rounded-full bg-[#EDE8D8] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#1C2B4F]/25"
                            style={{ width: `${metrics.effectiveBudget > 0 ? budgetBarWidth : 0}%` }}
                          >
                            <div
                              className="h-full rounded-full bg-[#F26B1D]"
                              style={{ width: `${spentBarWidth}%` }}
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-[#515D7D] tabular-nums">
                          เป้าสะสม: {meta.targetDisbursementPct}% · ล่าช้า {metrics.delayedActivities} กิจกรรม
                          {(reportSelectionByQuarter[meta.key].selectedProjectIds !== null ||
                            reportSelectionByQuarter[meta.key].selectedActivityIds !== null) &&
                            ' · เลือกเฉพาะราย'}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Half-Year (Q1-2 & Q3-4) Comparison Strip */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-1">
                {halfYearComparison.map(({ meta, metrics }) => {
                  const isActive = selectedQuarter === meta.key;
                  const budgetBarWidth = Math.max(
                    4,
                    Math.round((metrics.effectiveBudget / maxQuarterBudget) * 100)
                  );
                  const spentBarWidth =
                    metrics.effectiveBudget > 0
                      ? Math.min(100, Math.round((metrics.quarterSpent / metrics.effectiveBudget) * 100))
                      : 0;
                  return (
                    <button
                      key={meta.key}
                      type="button"
                      onClick={() => handleSelectQuarter(meta.key)}
                      className={`text-left rounded-2xl border p-4 transition-colors cursor-pointer space-y-2.5 ${
                        isActive
                          ? 'bg-[#F4F7FC] border-[#2D4A7C] ring-1 ring-[#2D4A7C]'
                          : 'bg-[#FAF8F2]/80 border-[#DFD9C8] hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mitr font-semibold text-sm text-[#2D4A7C]">
                          สรุปรอบครึ่งปี: {meta.shortLabel}
                        </span>
                        <span className="text-xs text-[#515D7D]">{meta.monthsLabel}</span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                        <div>
                          <span className="text-[11px] text-[#515D7D] block">โครงการ / กิจกรรม</span>
                          <span className="font-medium text-[#1C2B4F]">
                            {formatNumber(metrics.totalProjects)} / {formatNumber(metrics.totalActivities)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-[#515D7D] block">{budgetConfig.budgetColumnLabel}</span>
                          <span className="font-medium text-[#1C2B4F]">
                            {formatCurrency(metrics.effectiveBudget)} บ.
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-[#515D7D] block">เบิกจ่ายรอบนี้</span>
                          <span className="font-medium text-[#F26B1D]">
                            {formatCurrency(metrics.quarterSpent)} บ.
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-[#515D7D] block">ก้าวหน้ากิจกรรม</span>
                          <span className="font-mitr font-semibold text-[#1E7E62]">
                            {metrics.avgActivityProgress}%
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="h-2 rounded-full bg-[#EDE8D8] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#2D4A7C]/25"
                            style={{ width: `${metrics.effectiveBudget > 0 ? budgetBarWidth : 0}%` }}
                          >
                            <div
                              className="h-full rounded-full bg-[#2D4A7C]"
                              style={{ width: `${spentBarWidth}%` }}
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-[#515D7D] tabular-nums">
                          เป้าสะสมรอบ {meta.shortLabel}: {meta.targetDisbursementPct}% · ล่าช้า {metrics.delayedActivities} กิจกรรม
                          {(reportSelectionByQuarter[meta.key].selectedProjectIds !== null ||
                            reportSelectionByQuarter[meta.key].selectedActivityIds !== null) &&
                            ' · เลือกเฉพาะราย'}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Executive Analytical Summary */}
            <div className="pastel-card p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DFD9C8] pb-3.5">
                <div>
                  <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                    สรุปผลการวิเคราะห์สำหรับผู้บริหาร
                  </h3>
                  <p className="text-xs text-[#515D7D]">
                    ประมวลผลอัตโนมัติจากข้อมูลโครงการ กิจกรรมย่อย ทะเบียนเบิกจ่าย และรายงานความก้าวหน้า —{' '}
                    {activeQuarterMeta ? activeQuarterMeta.label : 'ทั้งปีงบประมาณ'}
                  </p>
                </div>
                <span
                  className={`text-xs font-medium tabular-nums ${
                    executiveAnalysis.budgetPaceStatus === 'on_track'
                      ? 'text-[#1E7E62]'
                      : executiveAnalysis.budgetPaceStatus === 'watch'
                        ? 'text-[#D95B12]'
                        : executiveAnalysis.budgetPaceStatus === 'lagging'
                          ? 'text-[#C83E2B]'
                          : 'text-[#515D7D]'
                  }`}
                >
                  เกณฑ์เบิกจ่าย:{' '}
                  {executiveAnalysis.budgetPaceStatus === 'on_track'
                    ? 'เป็นไปตามเป้าหมาย'
                    : executiveAnalysis.budgetPaceStatus === 'watch'
                      ? 'ต้องเร่งรัดเบิกจ่าย'
                      : executiveAnalysis.budgetPaceStatus === 'lagging'
                        ? 'ต่ำกว่าเกณฑ์เป้าหมาย'
                        : 'รอข้อมูล'}
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-sm leading-relaxed text-[#1C2B4F]">
                <div className="space-y-4">
                  <div className="pb-3.5 border-b border-[#DFD9C8]/70">
                    <h4 className="font-mitr font-medium text-sm text-[#1C2B4F] mb-1">
                      01. ความคืบหน้าและการเชื่อมโยงโครงการ–กิจกรรมย่อย
                    </h4>
                    <p className="text-[#515D7D] text-xs sm:text-sm leading-relaxed">
                      {executiveAnalysis.executionNarrative}
                    </p>
                  </div>

                  <div>
                    <h4 className="font-mitr font-medium text-sm text-[#1C2B4F] mb-1">
                      02. ประสิทธิภาพการใช้จ่ายและอัตราการเบิกจ่ายงบประมาณ
                    </h4>
                    <p className="text-[#515D7D] text-xs sm:text-sm leading-relaxed">
                      {executiveAnalysis.budgetNarrative}
                    </p>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="pb-3.5 border-b border-[#DFD9C8]/70">
                    <h4 className="font-mitr font-medium text-sm text-[#1C2B4F] mb-1">
                      03. ประสิทธิภาพรายกลุ่มงานและจุดเน้นการกำกับติดตาม
                    </h4>
                    <p className="text-[#515D7D] text-xs sm:text-sm leading-relaxed">
                      {executiveAnalysis.groupNarrative}
                    </p>
                  </div>

                  <div>
                    <h4 className="font-mitr font-medium text-sm text-[#1C2B4F] mb-1">
                      04. ความเสี่ยง อุปสรรค และข้อเสนอแนะเชิงบริหาร
                    </h4>
                    <p className="text-[#515D7D] text-xs sm:text-sm leading-relaxed mb-2">
                      {executiveAnalysis.riskNarrative}
                    </p>
                    <ul className="space-y-1 text-xs sm:text-sm text-[#1C2B4F] list-disc pl-5">
                      {executiveAnalysis.recommendations.map((rec, idx) => (
                        <li key={idx}>{rec}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>

              {activeData.problemsList.length > 0 && (
                <div className="pt-3 border-t border-[#DFD9C8] space-y-2">
                  <h4 className="font-mitr font-medium text-xs text-[#1C2B4F]">
                    ปัญหา/อุปสรรคที่รายงานในรอบติดตาม ({activeData.problemsList.length} รายการ)
                  </h4>
                  <div className="divide-y divide-[#DFD9C8]/60">
                    {activeData.problemsList.slice(0, 6).map((item, idx) => (
                      <div key={idx} className="py-2 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onOpenProject(item.projectId, 'activities')}
                            className="font-medium text-[#1C2B4F] hover:underline cursor-pointer"
                          >
                            {item.projectName}
                          </button>
                          {item.activityName && (
                            <span className="text-[#515D7D]"> · {item.activityName}</span>
                          )}
                          <p className="text-[#C83E2B] mt-0.5">อุปสรรค: {item.problem}</p>
                          {item.solution && (
                            <p className="text-[#1E7E62]">แนวทางแก้ไข: {item.solution}</p>
                          )}
                        </div>
                        <span className="text-[#515D7D] tabular-nums shrink-0">
                          {formatThaiDate(item.reportDate)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Group Quarterly Performance Table */}
            {groupBreakdown.length > 0 && (
              <div className="pastel-card p-5 sm:p-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                    สรุปผลดำเนินงานรายกลุ่มงาน ({activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปี'})
                  </h3>
                  <span className="text-xs text-[#515D7D] tabular-nums">
                    {groupBreakdown.length} กลุ่มงาน
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[780px] text-sm tabular-nums">
                    <thead>
                      <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                        <th className="py-2.5 px-3 font-medium">กลุ่มงาน</th>
                        <th className="py-2.5 px-3 font-medium text-right">โครงการ</th>
                        <th className="py-2.5 px-3 font-medium text-right">กิจกรรมย่อย (เสร็จ/รวม)</th>
                        {budgetConfig.showBudgetCol && (
                          <th className="py-2.5 px-3 font-medium text-right">
                            {budgetConfig.budgetColumnLabel}
                          </th>
                        )}
                        {budgetConfig.showQuarterSpentCol && (
                          <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายช่วงนี้</th>
                        )}
                        {budgetConfig.showCumulativeSpentCol && (
                          <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายสะสม</th>
                        )}
                        {budgetConfig.showRemainingCol && (
                          <th className="py-2.5 px-3 font-medium text-right">คงเหลือ</th>
                        )}
                        <th className="py-2.5 px-3 font-medium text-right">ก้าวหน้าโครงการ</th>
                        <th className="py-2.5 px-3 font-medium text-right">ก้าวหน้ากิจกรรมย่อย</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DFD9C8]/70">
                      {groupBreakdown.map((g) => (
                        <tr key={g.departmentId} className="hover:bg-[#FAF8F2] transition-colors">
                          <td className="py-3 px-3 font-medium text-[#1C2B4F]">
                            {g.name}
                            {g.delayedCount > 0 && (
                              <span className="ml-2 text-xs font-normal text-[#C83E2B]">
                                · ล่าช้า {g.delayedCount}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right">{formatNumber(g.projects)}</td>
                          <td className="py-3 px-3 text-right">
                            {formatNumber(g.completedActivities)}/{formatNumber(g.activities)}
                          </td>
                          {budgetConfig.showBudgetCol && (
                            <td className="py-3 px-3 text-right">{formatCurrency(g.budget)}</td>
                          )}
                          {budgetConfig.showQuarterSpentCol && (
                            <td className="py-3 px-3 text-right text-[#F26B1D] font-medium">
                              {formatCurrency(g.quarterSpent)}
                            </td>
                          )}
                          {budgetConfig.showCumulativeSpentCol && (
                            <td className="py-3 px-3 text-right">
                              {formatCurrency(g.cumulativeSpent)} ({g.spentPct}%)
                            </td>
                          )}
                          {budgetConfig.showRemainingCol && (
                            <td className="py-3 px-3 text-right text-[#1E7E62]">
                              {formatCurrency(g.remainingBudget)}
                            </td>
                          )}
                          <td className="py-3 px-3 text-right font-medium">{g.avgProjectProg}%</td>
                          <td className="py-3 px-3 text-right font-medium text-[#1E7E62]">
                            {g.avgActivityProg}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Section 1: Independent Projects Selection & Table */}
            <div className="pastel-card p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderKanban className="w-4 h-4 text-[#1C2B4F]" />
                    <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                      ส่วนที่ 1: รายการโครงการสำหรับรายงานผู้บริหาร —{' '}
                      {activeQuarterMeta ? activeQuarterMeta.label : 'ทั้งปีงบประมาณ'} (
                      {activeData.metrics.totalProjects}/{activeData.candidateProjectRows.length} โครงการ)
                    </h3>
                  </div>
                  <p className="text-xs text-[#515D7D] mt-0.5">
                    แสดงโครงการที่มีระยะเวลาหรือรายการใน{activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปี'} · การเลือกหรือกด “ลบแถบ” เฉพาะสำหรับ{activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปี'} ไม่กระทบไตรมาสอื่น
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 no-print">
                  <button
                    type="button"
                    onClick={() => setEditBudgetValues((v) => !v)}
                    className={`btn-pastel px-3 py-1.5 text-xs ${
                      editBudgetValues ? 'btn-warning' : 'btn-secondary'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5 btn-icon" />
                    {editBudgetValues ? 'เสร็จสิ้นแก้ไขงบ' : 'แก้ไขงบในรายงาน'}
                  </button>
                  {activeSelection.selectedProjectIds !== null && (
                    <button
                      type="button"
                      onClick={selectAllProjects}
                      className="btn-pastel btn-warning px-3 py-1.5 text-xs"
                    >
                      <RotateCcw className="w-3.5 h-3.5 btn-icon" />
                      แสดงโครงการทั้งหมด
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowProjectPicker((v) => !v)}
                    className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 btn-icon" />
                    {showProjectPicker ? 'ซ่อนตัวเลือกโครงการ' : 'เลือกโครงการเฉพาะราย'}
                    {showProjectPicker ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {showProjectPicker && (
                <div className="no-print rounded-2xl border border-[#DFD9C8] bg-[#FAF8F2] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                      <div className="relative flex-1 min-w-[180px] max-w-xs">
                        <Search className="w-3.5 h-3.5 text-[#515D7D] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={projectPickerSearch}
                          onChange={(e) => setProjectPickerSearch(e.target.value)}
                          placeholder="ค้นหาชื่อหรือรหัสโครงการ..."
                          className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] focus:outline-none"
                        />
                      </div>

                      <select
                        value=""
                        onChange={(e) => addSingleProjectToReport(e.target.value, candidateProjectIds)}
                        className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] focus:outline-none max-w-[260px]"
                      >
                        <option value="">+ เพิ่มโครงการเฉพาะรายจากรายการ...</option>
                        {activeData.candidateProjectRows
                          .filter(({ project: p }) => !selectedProjectIdSet.has(p.projectId))
                          .map(({ project: p }) => (
                            <option key={p.projectId} value={p.projectId}>
                              {p.projectCode} · {p.name}
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-[#515D7D] tabular-nums">
                        เลือกแล้ว {activeData.projectRows.length} / {activeData.candidateProjectRows.length} โครงการ
                      </span>
                      <button
                        type="button"
                        onClick={selectAllProjects}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD9C8] bg-white hover:bg-[#F3F0E6] text-xs font-medium text-[#1C2B4F] cursor-pointer whitespace-nowrap"
                      >
                        เลือกทั้งหมด
                      </button>
                      <button
                        type="button"
                        onClick={clearAllProjects}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD9C8] bg-white hover:bg-[#FDECE9] text-xs font-medium text-[#C83E2B] cursor-pointer whitespace-nowrap"
                      >
                        ล้างที่เลือก
                      </button>
                    </div>
                  </div>

                  {pickerProjectCandidates.length === 0 ? (
                    <p className="text-xs text-[#515D7D] py-2">
                      ไม่พบโครงการตามเงื่อนไขที่ค้นหาในไตรมาสนี้
                    </p>
                  ) : (
                    <div className="max-h-56 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-2 pr-1">
                      {pickerProjectCandidates.map(({ project: p }) => {
                        const checked = selectedProjectIdSet.has(p.projectId);
                        return (
                          <label
                            key={p.projectId}
                            className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                              checked
                                ? 'bg-white border-[#1C2B4F]/40'
                                : 'bg-[#F6F3EA] border-[#DFD9C8]/80 opacity-80 hover:opacity-100'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleProjectSelection(p.projectId, candidateProjectIds)}
                              className="mt-0.5 rounded accent-[#1C2B4F] cursor-pointer shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="font-medium text-[#1C2B4F] truncate">
                                {p.projectCode} · {p.name}
                              </p>
                              <p className="text-[11px] text-[#515D7D] tabular-nums truncate mt-0.5">
                                {p.departmentName} · ปี {p.fiscalYear} · งบ {formatCurrency(p.budget)} บ. · ก้าวหน้า {p.progressPercent}%
                              </p>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {activeData.projectRows.length === 0 ? (
                <div className="py-10 text-center space-y-3 border-t border-[#DFD9C8]">
                  <p className="font-mitr text-sm text-[#1C2B4F]">
                    {activeData.candidateProjectRows.length > 0
                      ? 'ยังไม่ได้เลือกโครงการสำหรับแสดงในรายงานส่วนนี้'
                      : `ไม่มีรายการโครงการในช่วง ${activeQuarterMeta ? activeQuarterMeta.label : 'ที่เลือก'}`}
                  </p>
                  <p className="text-xs text-[#515D7D]">
                    {activeData.candidateProjectRows.length > 0
                      ? 'ติ๊กเลือกโครงการเฉพาะรายจากตัวเลือกด้านบน หรือกดปุ่มแสดงโครงการทั้งหมด'
                      : 'ลองเปลี่ยนตัวกรองไตรมาส ปีงบประมาณ หรือเลือก “ทั้งหมด (4 ไตรมาส)”'}
                  </p>
                  {activeSelection.selectedProjectIds !== null && activeData.candidateProjectRows.length > 0 && (
                    <button
                      type="button"
                      onClick={selectAllProjects}
                      className="btn-pastel btn-secondary px-4 py-2 text-xs mx-auto"
                    >
                      <RotateCcw className="w-3.5 h-3.5 btn-icon" />
                      แสดงโครงการทั้งหมด ({activeData.candidateProjectRows.length})
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[960px] text-sm tabular-nums">
                    <thead>
                      <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                        <th className="py-2.5 px-3 font-medium">รหัส / ชื่อโครงการ</th>
                        <th className="py-2.5 px-3 font-medium">กลุ่มงาน · ผู้รับผิดชอบ</th>
                        <th className="py-2.5 px-3 font-medium">ระยะเวลา</th>
                        {budgetConfig.showBudgetCol && (
                          <th className="py-2.5 px-3 font-medium text-right">
                            {budgetConfig.budgetColumnLabel}
                          </th>
                        )}
                        {budgetConfig.showQuarterSpentCol && (
                          <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายช่วงนี้</th>
                        )}
                        {budgetConfig.showCumulativeSpentCol && (
                          <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายสะสม</th>
                        )}
                        {budgetConfig.showRemainingCol && (
                          <th className="py-2.5 px-3 font-medium text-right">คงเหลือ</th>
                        )}
                        <th className="py-2.5 px-3 font-medium text-right">ก้าวหน้า</th>
                        <th className="py-2.5 px-3 font-medium">สถานะ</th>
                        <th className="py-2.5 px-3 font-medium text-right no-print">จัดการแถบ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DFD9C8]/70">
                      {activeData.projectRows.map((row) => {
                        const p = row.project;
                        return (
                          <tr key={p.projectId} className="hover:bg-[#FAF8F2] transition-colors">
                            <td className="py-3 px-3">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap text-xs text-[#515D7D]">
                                  <span>{p.projectCode}</span>
                                  <span>· ปี {p.fiscalYear}</span>
                                  <span>· กิจกรรมในโครงการ {row.totalActivityCount} รายการ</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => onOpenProject(p.projectId, 'activities')}
                                  onMouseEnter={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                                  className="font-mitr font-medium text-[#1C2B4F] hover:text-[#F26B1D] transition-colors text-left inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <span>{p.name}</span>
                                  <ExternalLink className="w-3.5 h-3.5 opacity-60 shrink-0" />
                                </button>
                              </div>
                            </td>
                            <td className="py-3 px-3 text-xs">
                              <p className="font-medium text-[#1C2B4F]">{p.departmentName}</p>
                              <p className="text-[#515D7D] mt-0.5">{p.responsibleName}</p>
                            </td>
                            <td className="py-3 px-3 text-xs text-[#515D7D]">
                              {formatThaiDate(p.startDate)} – {formatThaiDate(p.endDate)}
                            </td>
                            {budgetConfig.showBudgetCol && (
                              <td className="py-3 px-3 text-right font-medium text-[#1C2B4F]">
                                {editBudgetValues ? (
                                  <div className="inline-flex items-center gap-1 justify-end">
                                    <input
                                      type="number"
                                      min={0}
                                      step="any"
                                      value={row.reportBudget}
                                      onChange={(e) => setProjectReportBudgetOverride(p.projectId, e.target.value)}
                                      className={`w-28 px-2 py-1 rounded-lg border text-right text-xs tabular-nums focus:outline-none ${
                                        row.hasCustomBudget
                                          ? 'border-[#F26B1D] bg-[#FFF8F3] text-[#D95B12] font-semibold'
                                          : 'border-[#DFD9C8] bg-white text-[#1C2B4F]'
                                      }`}
                                    />
                                    {row.hasCustomBudget && (
                                      <button
                                        type="button"
                                        onClick={() => setProjectReportBudgetOverride(p.projectId, '')}
                                        title={`คืนค่าเดิม (${formatCurrency(p.budget)} บ.)`}
                                        className="p-1 rounded text-[#C83E2B] hover:bg-[#FDECE9] cursor-pointer"
                                      >
                                        <RotateCcw className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center gap-1.5 justify-end">
                                    <span className={row.hasCustomBudget ? 'text-[#D95B12] font-semibold' : ''}>
                                      {formatCurrency(row.reportBudget)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setEditBudgetValues(true)}
                                      title="แก้ไขตัวเลขงบประมาณเฉพาะในรายงานนี้"
                                      className="p-1 rounded text-[#515D7D] hover:text-[#F26B1D] hover:bg-[#FAF8F2] cursor-pointer no-print"
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </td>
                            )}
                            {budgetConfig.showQuarterSpentCol && (
                              <td className="py-3 px-3 text-right font-medium text-[#F26B1D]">
                                {formatCurrency(row.quarterSpent)}
                              </td>
                            )}
                            {budgetConfig.showCumulativeSpentCol && (
                              <td className="py-3 px-3 text-right text-[#1C2B4F]">
                                {formatCurrency(row.cumulativeSpent)}
                              </td>
                            )}
                            {budgetConfig.showRemainingCol && (
                              <td className="py-3 px-3 text-right text-[#1E7E62] font-medium">
                                {formatCurrency(row.remainingBudget)}
                              </td>
                            )}
                            <td className="py-3 px-3 text-right font-mitr font-semibold text-[#1C2B4F]">
                              {p.progressPercent}%
                            </td>
                            <td className="py-3 px-3">
                              <StatusIndicator status={p.isDelayed ? 'ล่าช้า' : p.status} />
                            </td>
                            <td className="py-3 px-3 text-right no-print">
                              <button
                                type="button"
                                onClick={() => removeProjectFromReport(p, candidateProjectIds)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#C83E2B] hover:bg-[#C83E2B]/10 transition-colors cursor-pointer whitespace-nowrap"
                                title="ลบแถบโครงการนี้เฉพาะหน้ารายงานผู้บริหาร (ไม่ลบข้อมูลจริง)"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                ลบแถบ
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Section 2: Independent Sub-Activities Selection & Table */}
            <div className="pastel-card p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ListChecks className="w-4 h-4 text-[#1E7E62]" />
                    <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                      ส่วนที่ 2: รายการกิจกรรมย่อยสำหรับรายงานผู้บริหาร —{' '}
                      {activeQuarterMeta ? activeQuarterMeta.label : 'ทั้งปีงบประมาณ'} (
                      {activeData.metrics.totalActivities}/{activeData.candidateActivityRows.length} กิจกรรม)
                    </h3>
                  </div>
                  <p className="text-xs text-[#515D7D] mt-0.5">
                    แสดงกิจกรรมย่อยที่มีระยะเวลาหรือรายการใน{activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปี'} · เลือกแยกคนละส่วนกับโครงการและแยกอิสระเฉพาะ{activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปี'} ไม่กระทบไตรมาสอื่น
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 no-print">
                  <button
                    type="button"
                    onClick={() => setEditBudgetValues((v) => !v)}
                    className={`btn-pastel px-3 py-1.5 text-xs ${
                      editBudgetValues ? 'btn-warning' : 'btn-secondary'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5 btn-icon" />
                    {editBudgetValues ? 'เสร็จสิ้นแก้ไขงบ' : 'แก้ไขงบในรายงาน'}
                  </button>
                  {activeSelection.selectedActivityIds !== null && (
                    <button
                      type="button"
                      onClick={selectAllActivities}
                      className="btn-pastel btn-warning px-3 py-1.5 text-xs"
                    >
                      <RotateCcw className="w-3.5 h-3.5 btn-icon" />
                      แสดงกิจกรรมย่อยทั้งหมด
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowActivityPicker((v) => !v)}
                    className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 btn-icon" />
                    {showActivityPicker ? 'ซ่อนตัวเลือกกิจกรรมย่อย' : 'เลือกกิจกรรมย่อยเฉพาะราย'}
                    {showActivityPicker ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {showActivityPicker && (
                <div className="no-print rounded-2xl border border-[#DFD9C8] bg-[#FAF8F2] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                      <div className="relative flex-1 min-w-[170px] max-w-xs">
                        <Search className="w-3.5 h-3.5 text-[#515D7D] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={activityPickerSearch}
                          onChange={(e) => setActivityPickerSearch(e.target.value)}
                          placeholder="ค้นหาชื่อกิจกรรมย่อย หรือรหัส..."
                          className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] focus:outline-none"
                        />
                      </div>

                      <select
                        value={activityPickerProjectId}
                        onChange={(e) => setActivityPickerProjectId(e.target.value)}
                        className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] focus:outline-none max-w-[230px]"
                      >
                        <option value="">กรองตามโครงการ: ทุกโครงการ</option>
                        {pickerActivityParentProjects.map((p) => (
                          <option key={p.projectId} value={p.projectId}>
                            {p.label}
                          </option>
                        ))}
                      </select>

                      <select
                        value=""
                        onChange={(e) => addSingleActivityToReport(e.target.value, candidateActivityIds)}
                        className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] focus:outline-none max-w-[250px]"
                      >
                        <option value="">+ เพิ่มกิจกรรมย่อยเฉพาะราย...</option>
                        {activeData.candidateActivityRows
                          .filter((a) => !selectedActivityIdSet.has(a.activityId))
                          .map((a) => (
                            <option key={a.activityId} value={a.activityId}>
                              {a.activityCode ? `${a.activityCode} · ` : ''}
                              {a.name} ({a.projectCode})
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-[#515D7D] tabular-nums">
                        เลือกแล้ว {activeData.activityRows.length} / {activeData.candidateActivityRows.length} กิจกรรม
                      </span>
                      <button
                        type="button"
                        onClick={selectAllActivities}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD9C8] bg-white hover:bg-[#F3F0E6] text-xs font-medium text-[#1C2B4F] cursor-pointer whitespace-nowrap"
                      >
                        เลือกทั้งหมด
                      </button>
                      <button
                        type="button"
                        onClick={clearAllActivities}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD9C8] bg-white hover:bg-[#FDECE9] text-xs font-medium text-[#C83E2B] cursor-pointer whitespace-nowrap"
                      >
                        ล้างที่เลือก
                      </button>
                    </div>
                  </div>

                  {pickerActivityCandidates.length === 0 ? (
                    <p className="text-xs text-[#515D7D] py-2">
                      ไม่พบกิจกรรมย่อยตามเงื่อนไขที่ค้นหาในไตรมาสนี้
                    </p>
                  ) : (
                    <div className="max-h-60 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-2 pr-1">
                      {pickerActivityCandidates.map((act) => {
                        const checked = selectedActivityIdSet.has(act.activityId);
                        return (
                          <label
                            key={act.activityId}
                            className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                              checked
                                ? 'bg-white border-[#1E7E62]/45'
                                : 'bg-[#F6F3EA] border-[#DFD9C8]/80 opacity-80 hover:opacity-100'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleActivitySelection(act.activityId, candidateActivityIds)}
                              className="mt-0.5 rounded accent-[#1E7E62] cursor-pointer shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="font-medium text-[#1C2B4F] truncate">
                                {act.activityCode ? `${act.activityCode} · ` : ''}
                                {act.name}
                              </p>
                              <p className="text-[11px] text-[#515D7D] tabular-nums truncate mt-0.5">
                                โครงการ: {act.projectCode} {act.projectName} · ก้าวหน้า {act.progressPercent}%
                              </p>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {activeData.activityRows.length === 0 ? (
                <div className="py-10 text-center space-y-3 border-t border-[#DFD9C8]">
                  <p className="font-mitr text-sm text-[#1C2B4F]">
                    {activeData.candidateActivityRows.length > 0
                      ? 'ยังไม่ได้เลือกกิจกรรมย่อยสำหรับแสดงในรายงานส่วนนี้'
                      : `ไม่มีรายการกิจกรรมย่อยในช่วง ${activeQuarterMeta ? activeQuarterMeta.label : 'ที่เลือก'}`}
                  </p>
                  <p className="text-xs text-[#515D7D]">
                    {activeData.candidateActivityRows.length > 0
                      ? 'ติ๊กเลือกกิจกรรมย่อยเฉพาะรายจากตัวเลือกด้านบน หรือกดปุ่มแสดงกิจกรรมย่อยทั้งหมด'
                      : 'ลองเปลี่ยนตัวกรองไตรมาส ปีงบประมาณ หรือเลือก “ทั้งหมด (4 ไตรมาส)”'}
                  </p>
                  {activeSelection.selectedActivityIds !== null && activeData.candidateActivityRows.length > 0 && (
                    <button
                      type="button"
                      onClick={selectAllActivities}
                      className="btn-pastel btn-secondary px-4 py-2 text-xs mx-auto"
                    >
                      <RotateCcw className="w-3.5 h-3.5 btn-icon" />
                      แสดงกิจกรรมย่อยทั้งหมด ({activeData.candidateActivityRows.length})
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[960px] text-sm tabular-nums">
                    <thead>
                      <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                        <th className="py-2.5 px-3 font-medium">รหัส / กิจกรรมย่อย</th>
                        <th className="py-2.5 px-3 font-medium">กลุ่มงาน · ผู้รับผิดชอบ</th>
                        <th className="py-2.5 px-3 font-medium">ระยะเวลา</th>
                        {budgetConfig.showBudgetCol && (
                          <th className="py-2.5 px-3 font-medium text-right">
                            {budgetConfig.budgetColumnLabel} (กิจกรรม)
                          </th>
                        )}
                        {budgetConfig.showQuarterSpentCol && (
                          <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายช่วงนี้</th>
                        )}
                        {budgetConfig.showCumulativeSpentCol && (
                          <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายสะสม</th>
                        )}
                        {budgetConfig.showRemainingCol && (
                          <th className="py-2.5 px-3 font-medium text-right">คงเหลือ</th>
                        )}
                        <th className="py-2.5 px-3 font-medium text-right">ก้าวหน้า</th>
                        <th className="py-2.5 px-3 font-medium">สถานะ</th>
                        <th className="py-2.5 px-3 font-medium text-right no-print">จัดการแถบ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DFD9C8]/70">
                      {activeData.activityRows.map((act) => (
                        <tr key={act.activityId} className="hover:bg-[#FAF8F2] transition-colors">
                          <td className="py-3 px-3">
                            <div className="min-w-0">
                              <p className="font-mitr font-medium text-[#1C2B4F]">
                                {act.activityCode ? `${act.activityCode} · ` : ''}
                                {act.name}
                              </p>
                              <button
                                type="button"
                                onClick={() => onOpenProject(act.projectId, 'activities')}
                                onMouseEnter={() => preloadApiGet(`/api/projects/${act.projectId}`)}
                                className="text-xs text-[#515D7D] hover:text-[#F26B1D] transition-colors text-left inline-flex items-center gap-1 cursor-pointer mt-0.5"
                              >
                                <span>
                                  โครงการ: {act.projectCode} {act.projectName}
                                </span>
                                <ExternalLink className="w-3 h-3 opacity-60 shrink-0" />
                              </button>
                              {act.latestNote && (
                                <p className="text-[11px] text-[#515D7D] mt-0.5 line-clamp-1">
                                  บันทึกความคืบหน้า: {act.latestNote}
                                </p>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-xs">
                            <p className="font-medium text-[#1C2B4F]">{act.departmentName}</p>
                            <p className="text-[#515D7D] mt-0.5">{act.responsibleName || '-'}</p>
                          </td>
                          <td className="py-3 px-3 text-xs text-[#515D7D]">
                            {formatThaiDate(act.startDate)} – {formatThaiDate(act.endDate)}
                          </td>
                          {budgetConfig.showBudgetCol && (
                            <td className="py-3 px-3 text-right font-medium text-[#1C2B4F]">
                              {editBudgetValues ? (
                                <div className="inline-flex items-center gap-1 justify-end">
                                  <input
                                    type="number"
                                    min={0}
                                    step="any"
                                    value={act.reportBudget}
                                    onChange={(e) => setActivityReportBudgetOverride(act.activityId, e.target.value)}
                                    className={`w-28 px-2 py-1 rounded-lg border text-right text-xs tabular-nums focus:outline-none ${
                                      act.hasCustomBudget
                                        ? 'border-[#F26B1D] bg-[#FFF8F3] text-[#D95B12] font-semibold'
                                        : 'border-[#DFD9C8] bg-white text-[#1C2B4F]'
                                    }`}
                                  />
                                  {act.hasCustomBudget && (
                                    <button
                                      type="button"
                                      onClick={() => setActivityReportBudgetOverride(act.activityId, '')}
                                      title={`คืนค่าเดิม (${formatCurrency(act.budget)} บ.)`}
                                      className="p-1 rounded text-[#C83E2B] hover:bg-[#FDECE9] cursor-pointer"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1.5 justify-end">
                                  <span className={act.hasCustomBudget ? 'text-[#D95B12] font-semibold' : ''}>
                                    {formatCurrency(act.reportBudget)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setEditBudgetValues(true)}
                                    title="แก้ไขตัวเลขงบประมาณเฉพาะในรายงานนี้"
                                    className="p-1 rounded text-[#515D7D] hover:text-[#F26B1D] hover:bg-[#FAF8F2] cursor-pointer no-print"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                </div>
                              )}
                            </td>
                          )}
                          {budgetConfig.showQuarterSpentCol && (
                            <td className="py-3 px-3 text-right font-medium text-[#F26B1D]">
                              {formatCurrency(act.quarterSpent)}
                            </td>
                          )}
                          {budgetConfig.showCumulativeSpentCol && (
                            <td className="py-3 px-3 text-right text-[#1C2B4F]">
                              {formatCurrency(act.cumulativeSpent)}
                            </td>
                          )}
                          {budgetConfig.showRemainingCol && (
                            <td className="py-3 px-3 text-right text-[#1E7E62] font-medium">
                              {formatCurrency(act.remainingBudget)}
                            </td>
                          )}
                          <td className="py-3 px-3 text-right font-mitr font-semibold text-[#1E7E62]">
                            {act.progressPercent}%
                          </td>
                          <td className="py-3 px-3 text-xs">
                            <StatusIndicator status={act.isDelayed ? 'ล่าช้า' : act.status} />
                          </td>
                          <td className="py-3 px-3 text-right no-print">
                            <button
                              type="button"
                              onClick={() => removeActivityFromReport(act, candidateActivityIds)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#C83E2B] hover:bg-[#C83E2B]/10 transition-colors cursor-pointer whitespace-nowrap"
                              title="ลบแถบกิจกรรมย่อยนี้เฉพาะหน้ารายงานผู้บริหาร (ไม่ลบข้อมูลจริง)"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              ลบแถบ
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Official Government A4 Executive Print Sheet (งานสารบรรณ) */}
      {(() => {
        const sheetContent = (
          <div className="print-only-sheet font-sarabun text-[12px] leading-[1.48] text-[#111]">
            {/* Letterhead */}
            <div className="print-keep-together flex items-start gap-3 border-b-2 border-[#1C2B4F] pb-3 mb-4">
              {settings.logoUrl && (
                <TransparentLogo
                  src={settings.logoUrl}
                  alt={settings.schoolName}
                  className="w-14 h-14 object-contain shrink-0"
                />
              )}
              <div className="flex-1 min-w-0">
                <p className="text-[11px] text-[#444]">{settings.affiliation}</p>
                <h2 className="font-mitr font-semibold text-[16px] text-[#111] leading-snug">
                  {settings.schoolName}
                </h2>
                <p className="text-[11px] text-[#444]">{settings.address}</p>
              </div>
              <div className="text-right text-[11px] tabular-nums shrink-0">
                <p className="font-semibold text-[#111]">รายงานสรุปผู้บริหารรายไตรมาส</p>
                <p>ปีงบประมาณ: {fiscalYear || 'ทุกปีงบประมาณ'}</p>
                <p>พิมพ์เมื่อ: {formatThaiDateTime(new Date().toISOString())}</p>
              </div>
            </div>

            <div className="print-keep-together text-center mb-4">
              <h3 className="font-mitr font-semibold text-[15px] text-[#111]">
                รายงานผลการดำเนินงานโครงการและกิจกรรมย่อย —{' '}
                {activeQuarterMeta ? activeQuarterMeta.label : 'สรุปรวม 4 ไตรมาส'}
              </h3>
              <p className="text-[11px] text-[#333] mt-0.5">
                ระยะเวลา: {activeQuarterMeta ? activeQuarterMeta.monthsLabel : 'ตุลาคม – กันยายน (ทั้งปีงบประมาณ)'} · กลุ่มงาน: {selectedDeptName} · ผู้รับผิดชอบ: {responsibleFilter || 'ทั้งหมด'}
              </p>
            </div>

            {/* Section 1: Summary Table */}
            <div className="mb-4 print-keep-together">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                1. สรุปภาพรวมผลดำเนินงานและการเบิกจ่าย
              </h4>
              <table className="w-full print-table-fixed border-collapse border border-[#777] text-[11.5px] tabular-nums">
                <tbody>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold w-1/4">
                      โครงการที่คัดเลือก
                    </td>
                    <td className="border border-[#777] px-2.5 py-1.5 w-1/4">
                      {formatNumber(activeData.metrics.totalProjects)} โครงการ
                    </td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold w-1/4">
                      {budgetConfig.budgetColumnLabel}
                    </td>
                    <td className="border border-[#777] px-2.5 py-1.5 w-1/4 text-right font-semibold">
                      {formatCurrency(activeData.metrics.effectiveBudget)} บาท
                      <span className="block text-[9.5px] font-normal text-[#444]">
                        {budgetConfig.basisMode === 'project_only'
                          ? '(คำนวณเฉพาะงบโครงการ)'
                          : budgetConfig.basisMode === 'activity_only'
                            ? '(คำนวณเฉพาะงบกิจกรรมย่อย)'
                            : `(โครงการ ${formatCurrency(activeData.metrics.totalProjectBudget)} + กิจกรรม ${formatCurrency(activeData.metrics.totalPlannedActivityBudget)})`}
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">
                      กิจกรรมย่อยที่คัดเลือก
                    </td>
                    <td className="border border-[#777] px-2.5 py-1.5">
                      {formatNumber(activeData.metrics.totalActivities)} กิจกรรม (เสร็จ{' '}
                      {formatNumber(activeData.metrics.completedActivities)})
                    </td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">
                      เบิกจ่ายเฉพาะช่วงรายงานนี้
                    </td>
                    <td className="border border-[#777] px-2.5 py-1.5 text-right">
                      {formatCurrency(activeData.metrics.quarterSpent)} บาท
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">
                      ความก้าวหน้าเฉลี่ย
                    </td>
                    <td className="border border-[#777] px-2.5 py-1.5">
                      โครงการ {activeData.metrics.avgProjectProgress}% / กิจกรรมย่อย{' '}
                      {activeData.metrics.avgActivityProgress}%
                    </td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">
                      เบิกจ่ายสะสม / คงเหลือ
                    </td>
                    <td className="border border-[#777] px-2.5 py-1.5 text-right">
                      {formatCurrency(activeData.metrics.cumulativeSpent)} ({activeData.metrics.spentPercent}%) /{' '}
                      {formatCurrency(activeData.metrics.remainingBudget)} บ.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Section 2: Executive Analytical Summary */}
            <div className="mb-4 print-keep-together">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                2. สรุปผลการวิเคราะห์สำหรับผู้บริหาร
              </h4>
              <div className="border border-[#777] p-3 space-y-1.5 text-[11.5px]">
                <p>
                  <strong>ความก้าวหน้าโครงการและกิจกรรมย่อย:</strong> {executiveAnalysis.executionNarrative}
                </p>
                <p>
                  <strong>การเบิกจ่ายงบประมาณ:</strong> {executiveAnalysis.budgetNarrative}
                </p>
                <p>
                  <strong>ผลการดำเนินงานรายกลุ่มงาน:</strong> {executiveAnalysis.groupNarrative}
                </p>
                <p>
                  <strong>ความเสี่ยงและข้อเสนอแนะ:</strong> {executiveAnalysis.riskNarrative}
                </p>
                <ul className="list-disc pl-5 pt-0.5">
                  {executiveAnalysis.recommendations.map((rec, idx) => (
                    <li key={idx}>{rec}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Section 3: 4-Quarter & Half-Year Comparison */}
            <div className="mb-4 print-keep-together">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                3. ตารางเปรียบเทียบผลดำเนินงานรายไตรมาส และรอบครึ่งปี 1–2 / 3–4 (ปีงบประมาณ ต.ค.–ก.ย.)
              </h4>
              <table className="w-full print-table-fixed print-table-compact border-collapse border border-[#777] text-[10.5px] tabular-nums">
                <thead>
                  <tr className="bg-[#EFEFEA]">
                    <th className="border border-[#777] px-1.5 py-1 text-left w-[12%]">ช่วงไตรมาส</th>
                    <th className="border border-[#777] px-1.5 py-1 text-left w-[18%]">ระยะเวลา</th>
                    <th className="border border-[#777] px-1.5 py-1 text-center w-[14%]">โครงการ / กิจกรรม</th>
                    <th className="border border-[#777] px-1.5 py-1 text-right w-[16%]">{budgetConfig.budgetColumnLabel} (บาท)</th>
                    <th className="border border-[#777] px-1.5 py-1 text-right w-[16%]">เบิกจ่าย (บาท)</th>
                    <th className="border border-[#777] px-1.5 py-1 text-center w-[12%]">ก้าวหน้าเฉลี่ย</th>
                    <th className="border border-[#777] px-1.5 py-1 text-center w-[12%]">ล่าช้า</th>
                  </tr>
                </thead>
                <tbody>
                  {quarterlyComparison.map(({ meta, metrics }) => (
                    <tr key={meta.key}>
                      <td className="border border-[#777] px-1.5 py-1 font-semibold">{meta.shortLabel}</td>
                      <td className="border border-[#777] px-1.5 py-1">{meta.monthsLabel}</td>
                      <td className="border border-[#777] px-1.5 py-1 text-center">
                        {formatNumber(metrics.totalProjects)} / {formatNumber(metrics.totalActivities)}
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-right">
                        {formatCurrency(metrics.effectiveBudget)}
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-right">
                        {formatCurrency(metrics.quarterSpent)}
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-center">
                        {metrics.avgActivityProgress}%
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-center">
                        {formatNumber(metrics.delayedActivities)} กิจกรรม
                      </td>
                    </tr>
                  ))}
                  {halfYearComparison.map(({ meta, metrics }) => (
                    <tr key={meta.key} className="bg-[#F6F6F4]">
                      <td className="border border-[#777] px-1.5 py-1 font-semibold">{meta.shortLabel}</td>
                      <td className="border border-[#777] px-1.5 py-1">{meta.monthsLabel}</td>
                      <td className="border border-[#777] px-1.5 py-1 text-center font-semibold">
                        {formatNumber(metrics.totalProjects)} / {formatNumber(metrics.totalActivities)}
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-right font-semibold">
                        {formatCurrency(metrics.effectiveBudget)}
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-right font-semibold">
                        {formatCurrency(metrics.quarterSpent)}
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-center font-semibold">
                        {metrics.avgActivityProgress}%
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-center">
                        {formatNumber(metrics.delayedActivities)} กิจกรรม
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Section 4: Group Quarterly Performance */}
            <div className="mb-4 print-keep-together">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                4. สรุปผลดำเนินงานรายกลุ่มงาน ({activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปี'})
              </h4>
              {groupBreakdown.length === 0 ? (
                <p className="text-[11px] text-[#444]">- ไม่มีข้อมูลรายกลุ่มงานตามรายการที่เลือก -</p>
              ) : (
                <table className="w-full print-table-compact border-collapse border border-[#777] text-[10px] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      <th className="border border-[#777] px-1.5 py-1 text-left">กลุ่มงาน</th>
                      <th className="border border-[#777] px-1 py-1 text-right">โครงการ</th>
                      <th className="border border-[#777] px-1 py-1 text-right">กิจกรรม (เสร็จ/รวม)</th>
                      {budgetConfig.showBudgetCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">
                          {budgetConfig.budgetColumnLabel}
                        </th>
                      )}
                      {budgetConfig.showQuarterSpentCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">เบิกจ่ายช่วงนี้</th>
                      )}
                      {budgetConfig.showCumulativeSpentCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">เบิกจ่ายสะสม</th>
                      )}
                      {budgetConfig.showRemainingCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">คงเหลือ</th>
                      )}
                      <th className="border border-[#777] px-1 py-1 text-center">ก้าวหน้าโครงการ</th>
                      <th className="border border-[#777] px-1 py-1 text-center">ก้าวหน้ากิจกรรม</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupBreakdown.map((g) => (
                      <tr key={g.departmentId}>
                        <td className="border border-[#777] px-1.5 py-1 font-semibold">
                          {g.name}
                          {g.delayedCount > 0 && (
                            <span className="font-normal text-[#444]"> (ล่าช้า {g.delayedCount})</span>
                          )}
                        </td>
                        <td className="border border-[#777] px-1 py-1 text-right">
                          {formatNumber(g.projects)}
                        </td>
                        <td className="border border-[#777] px-1 py-1 text-right">
                          {formatNumber(g.completedActivities)}/{formatNumber(g.activities)}
                        </td>
                        {budgetConfig.showBudgetCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(g.budget)}
                          </td>
                        )}
                        {budgetConfig.showQuarterSpentCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right font-semibold">
                            {formatCurrency(g.quarterSpent)}
                          </td>
                        )}
                        {budgetConfig.showCumulativeSpentCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(g.cumulativeSpent)} ({g.spentPct}%)
                          </td>
                        )}
                        {budgetConfig.showRemainingCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(g.remainingBudget)}
                          </td>
                        )}
                        <td className="border border-[#777] px-1 py-1 text-center">
                          {g.avgProjectProg}%
                        </td>
                        <td className="border border-[#777] px-1 py-1 text-center font-semibold">
                          {g.avgActivityProg}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Section 5.1: Selected Projects (Independent Section) */}
            <div className="mb-4">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                5.1 รายการโครงการที่คัดเลือก ({activeData.projectRows.length} โครงการ)
              </h4>
              {activeData.projectRows.length === 0 ? (
                <p className="text-[11px] text-[#444]">- ไม่มีโครงการที่คัดเลือกในส่วนนี้ -</p>
              ) : (
                <table className="w-full print-table-compact border-collapse border border-[#777] text-[10px] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      <th className="border border-[#777] px-1.5 py-1 text-left">รหัส / ชื่อโครงการ</th>
                      <th className="border border-[#777] px-1.5 py-1 text-left">กลุ่มงาน / ผู้รับผิดชอบ</th>
                      <th className="border border-[#777] px-1.5 py-1 text-left">ระยะเวลา</th>
                      {budgetConfig.showBudgetCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">
                          {budgetConfig.budgetColumnLabel}
                        </th>
                      )}
                      {budgetConfig.showQuarterSpentCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">เบิกจ่ายช่วงนี้</th>
                      )}
                      {budgetConfig.showCumulativeSpentCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">เบิกจ่ายสะสม</th>
                      )}
                      {budgetConfig.showRemainingCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">คงเหลือ</th>
                      )}
                      <th className="border border-[#777] px-1 py-1 text-center">ก้าวหน้า</th>
                      <th className="border border-[#777] px-1.5 py-1 text-center">สถานะ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeData.projectRows.map((row, idx) => {
                      const p = row.project;
                      return (
                        <tr key={p.projectId}>
                          <td className="border border-[#777] px-1.5 py-1 font-semibold">
                            {idx + 1}. {p.projectCode} {p.name}
                          </td>
                          <td className="border border-[#777] px-1.5 py-1">
                            {p.departmentName} ({p.responsibleName})
                          </td>
                          <td className="border border-[#777] px-1.5 py-1">
                            {formatThaiDate(p.startDate)} – {formatThaiDate(p.endDate)}
                          </td>
                          {budgetConfig.showBudgetCol && (
                            <td className="border border-[#777] px-1.5 py-1 text-right">
                              {formatCurrency(row.reportBudget)}
                            </td>
                          )}
                          {budgetConfig.showQuarterSpentCol && (
                            <td className="border border-[#777] px-1.5 py-1 text-right">
                              {formatCurrency(row.quarterSpent)}
                            </td>
                          )}
                          {budgetConfig.showCumulativeSpentCol && (
                            <td className="border border-[#777] px-1.5 py-1 text-right">
                              {formatCurrency(row.cumulativeSpent)}
                            </td>
                          )}
                          {budgetConfig.showRemainingCol && (
                            <td className="border border-[#777] px-1.5 py-1 text-right">
                              {formatCurrency(row.remainingBudget)}
                            </td>
                          )}
                          <td className="border border-[#777] px-1 py-1 text-center font-semibold">
                            {p.progressPercent}%
                          </td>
                          <td className="border border-[#777] px-1.5 py-1 text-center">
                            {p.isDelayed ? 'ล่าช้า' : p.status}
                          </td>
                        </tr>
                      );
                    })}
                    <tr className="bg-[#F6F6F4] font-semibold">
                      <td colSpan={3} className="border border-[#777] px-1.5 py-1 text-right">
                        รวมทั้งหมด ({activeData.projectRows.length} โครงการ)
                      </td>
                      {budgetConfig.showBudgetCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.metrics.totalProjectBudget)}
                        </td>
                      )}
                      {budgetConfig.showQuarterSpentCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.projectRows.reduce((s, r) => s + r.quarterSpent, 0))}
                        </td>
                      )}
                      {budgetConfig.showCumulativeSpentCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.projectRows.reduce((s, r) => s + r.cumulativeSpent, 0))}
                        </td>
                      )}
                      {budgetConfig.showRemainingCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.projectRows.reduce((s, r) => s + r.remainingBudget, 0))}
                        </td>
                      )}
                      <td className="border border-[#777] px-1 py-1 text-center">
                        {activeData.metrics.avgProjectProgress}%
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-center">-</td>
                    </tr>
                  </tbody>
                </table>
              )}
            </div>

            {/* Section 5.2: Selected Sub-Activities (Independent Section) */}
            <div className="mb-5">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                5.2 รายการกิจกรรมย่อยที่คัดเลือก ({activeData.activityRows.length} กิจกรรม)
              </h4>
              {activeData.activityRows.length === 0 ? (
                <p className="text-[11px] text-[#444]">- ไม่มีกิจกรรมย่อยที่คัดเลือกในส่วนนี้ -</p>
              ) : (
                <table className="w-full print-table-compact border-collapse border border-[#777] text-[10px] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      <th className="border border-[#777] px-1.5 py-1 text-left">กิจกรรมย่อย (โครงการ)</th>
                      <th className="border border-[#777] px-1.5 py-1 text-left">กลุ่มงาน / ผู้รับผิดชอบ</th>
                      <th className="border border-[#777] px-1.5 py-1 text-left">ระยะเวลา</th>
                      {budgetConfig.showBudgetCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">
                          {budgetConfig.budgetColumnLabel} (กิจกรรม)
                        </th>
                      )}
                      {budgetConfig.showQuarterSpentCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">เบิกจ่ายช่วงนี้</th>
                      )}
                      {budgetConfig.showCumulativeSpentCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">เบิกจ่ายสะสม</th>
                      )}
                      {budgetConfig.showRemainingCol && (
                        <th className="border border-[#777] px-1.5 py-1 text-right">คงเหลือ</th>
                      )}
                      <th className="border border-[#777] px-1 py-1 text-center">ก้าวหน้า</th>
                      <th className="border border-[#777] px-1.5 py-1 text-center">สถานะ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeData.activityRows.map((act, idx) => (
                      <tr key={act.activityId}>
                        <td className="border border-[#777] px-1.5 py-1">
                          <span className="font-semibold">
                            {idx + 1}. {act.activityCode ? `${act.activityCode} ` : ''}
                            {act.name}
                          </span>
                          <span className="block text-[9px] text-[#444]">
                            โครงการ: {act.projectCode} {act.projectName}
                          </span>
                        </td>
                        <td className="border border-[#777] px-1.5 py-1 text-[#222]">
                          {act.departmentName} ({act.responsibleName || '-'})
                        </td>
                        <td className="border border-[#777] px-1.5 py-1">
                          {formatThaiDate(act.startDate)} – {formatThaiDate(act.endDate)}
                        </td>
                        {budgetConfig.showBudgetCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(act.reportBudget)}
                          </td>
                        )}
                        {budgetConfig.showQuarterSpentCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(act.quarterSpent)}
                          </td>
                        )}
                        {budgetConfig.showCumulativeSpentCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(act.cumulativeSpent)}
                          </td>
                        )}
                        {budgetConfig.showRemainingCol && (
                          <td className="border border-[#777] px-1.5 py-1 text-right">
                            {formatCurrency(act.remainingBudget)}
                          </td>
                        )}
                        <td className="border border-[#777] px-1 py-1 text-center font-semibold">
                          {act.progressPercent}%
                        </td>
                        <td className="border border-[#777] px-1.5 py-1 text-center">
                          {act.isDelayed ? 'ล่าช้า' : act.status}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-[#F6F6F4] font-semibold">
                      <td colSpan={3} className="border border-[#777] px-1.5 py-1 text-right">
                        รวมทั้งหมด ({activeData.activityRows.length} กิจกรรม)
                      </td>
                      {budgetConfig.showBudgetCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.metrics.totalPlannedActivityBudget)}
                        </td>
                      )}
                      {budgetConfig.showQuarterSpentCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.activityRows.reduce((s, a) => s + a.quarterSpent, 0))}
                        </td>
                      )}
                      {budgetConfig.showCumulativeSpentCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.activityRows.reduce((s, a) => s + a.cumulativeSpent, 0))}
                        </td>
                      )}
                      {budgetConfig.showRemainingCol && (
                        <td className="border border-[#777] px-1.5 py-1 text-right">
                          {formatCurrency(activeData.activityRows.reduce((s, a) => s + a.remainingBudget, 0))}
                        </td>
                      )}
                      <td className="border border-[#777] px-1 py-1 text-center">
                        {activeData.metrics.avgActivityProgress}%
                      </td>
                      <td className="border border-[#777] px-1.5 py-1 text-center">-</td>
                    </tr>
                  </tbody>
                </table>
              )}
            </div>

            {/* Signature Block */}
            <div className="print-keep-together flex justify-end pt-4 text-center text-[12px]">
              <div className="w-64 max-w-full space-y-6">
                <p>ลงชื่อ ............................................... ผู้รายงาน</p>
                <div>
                  <p className="whitespace-pre">(                                        )</p>
                  <p className="text-[11px] text-[#444]">{settings.schoolName}</p>
                </div>
              </div>
            </div>
          </div>
        );

        return <div className="hidden print:block">{sheetContent}</div>;
      })()}
    </div>
  );
}
