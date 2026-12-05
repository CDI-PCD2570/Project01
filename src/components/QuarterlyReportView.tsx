import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FolderKanban,
  ListChecks,
  Printer,
  RotateCcw,
  Search,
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

type QuarterKey = 'ALL' | 'Q1' | 'Q2' | 'Q3' | 'Q4';

interface QuarterMeta {
  key: Exclude<QuarterKey, 'ALL'>;
  num: 1 | 2 | 3 | 4;
  shortLabel: string;
  label: string;
  monthsLabel: string;
  months: number[]; // 0-indexed JS months
  targetDisbursementPct: number;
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

function getDateFiscalInfo(dateStr: string | undefined | null): { fiscalYearBE: string; quarter: Exclude<QuarterKey, 'ALL'> } | null {
  const d = parseDateSafe(dateStr);
  if (!d) return null;
  const m = d.getMonth();
  const adYear = d.getFullYear();
  const fyAd = m >= 9 ? adYear + 1 : adYear;
  const fiscalYearBE = String(fyAd + 543);
  const quarter: Exclude<QuarterKey, 'ALL'> =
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
  if (quarter === 'Q3') {
    return [new Date(fyAd, 3, 1, 0, 0, 0).getTime(), new Date(fyAd, 5, 30, 23, 59, 59).getTime()];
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

  const targetMonths = new Set(THAI_QUARTERS.find((q) => q.key === quarter)?.months || []);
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
  if (quarter !== 'ALL' && info.quarter !== quarter) return false;
  return true;
}

function getCurrentFiscalQuarter(): Exclude<QuarterKey, 'ALL'> {
  const m = new Date().getMonth();
  if (m >= 9) return 'Q1';
  if (m <= 2) return 'Q2';
  if (m <= 5) return 'Q3';
  return 'Q4';
}

interface LinkedActivityRow extends ActivityRecord {
  quarterSpent: number;
  cumulativeSpent: number;
  isDelayed: boolean;
  latestNote?: string;
}

interface LinkedProjectRow {
  project: ProjectRecord;
  activities: LinkedActivityRow[];
  totalActivityCount: number;
  quarterSpent: number;
  quarterProgressCount: number;
  avgActivityProgress: number;
  completedActivities: number;
  delayedActivities: number;
  latestProblem: string;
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
  const [collapsedProjectIds, setCollapsedProjectIds] = useState<Record<string, boolean>>({});
  const [reportExclusions, setReportExclusions] = useState<{
    projectIds: string[];
    activityIds: string[];
  }>(() => {
    if (typeof window === 'undefined') return { projectIds: [], activityIds: [] };
    try {
      const raw = window.localStorage.getItem('pms:quarterly_report_exclusions:v1');
      if (!raw) return { projectIds: [], activityIds: [] };
      const parsed = JSON.parse(raw) as { projectIds?: unknown; activityIds?: unknown };
      return {
        projectIds: Array.isArray(parsed?.projectIds)
          ? parsed.projectIds.filter((x): x is string => typeof x === 'string')
          : [],
        activityIds: Array.isArray(parsed?.activityIds)
          ? parsed.activityIds.filter((x): x is string => typeof x === 'string')
          : [],
      };
    } catch {
      return { projectIds: [], activityIds: [] };
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem('pms:quarterly_report_exclusions:v1', JSON.stringify(reportExclusions));
    } catch {
      // ignore storage quota errors
    }
  }, [reportExclusions]);

  const excludedProjectSet = useMemo(
    () => new Set(reportExclusions.projectIds),
    [reportExclusions.projectIds]
  );
  const excludedActivitySet = useMemo(
    () => new Set(reportExclusions.activityIds),
    [reportExclusions.activityIds]
  );
  const excludedCount = reportExclusions.projectIds.length + reportExclusions.activityIds.length;

  const excludeProjectFromReport = (proj: ProjectRecord) => {
    setReportExclusions((prev) =>
      prev.projectIds.includes(proj.projectId)
        ? prev
        : { ...prev, projectIds: [...prev.projectIds, proj.projectId] }
    );
    notify(
      'info',
      'นำแถบโครงการออกจากรายงานผู้บริหารแล้ว',
      `ซ่อน "${proj.name}" เฉพาะหน้ารายงานรายไตรมาส (ข้อมูลจริงในระบบยังคงบันทึกอยู่)`
    );
  };

  const excludeActivityFromReport = (act: ActivityRecord) => {
    setReportExclusions((prev) =>
      prev.activityIds.includes(act.activityId)
        ? prev
        : { ...prev, activityIds: [...prev.activityIds, act.activityId] }
    );
    notify(
      'info',
      'นำแถบกิจกรรมย่อยออกจากรายงานผู้บริหารแล้ว',
      `ซ่อน "${act.name}" เฉพาะหน้ารายงานรายไตรมาส (ข้อมูลจริงในระบบยังคงบันทึกอยู่)`
    );
  };

  const restoreAllReportRows = () => {
    setReportExclusions({ projectIds: [], activityIds: [] });
    notify('success', 'กู้คืนรายการในรายงานรายไตรมาสทั้งหมดแล้ว');
  };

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

  // Base projects filtered by fiscalYear, departmentId, responsibleFilter, search (independent of quarter for 4-quarter matrix)
  const baseProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (fiscalYear && p.fiscalYear !== fiscalYear) return false;
      if (departmentId && p.departmentId !== departmentId) return false;
      if (responsibleFilter) {
        const projMatch = p.responsibleName === responsibleFilter;
        const actMatch = activities.some(
          (a) => a.projectId === p.projectId && a.responsibleName === responsibleFilter
        );
        if (!projMatch && !actMatch) return false;
      }
      if (q) {
        const projHit =
          p.name.toLowerCase().includes(q) ||
          p.projectCode.toLowerCase().includes(q) ||
          (p.departmentName || '').toLowerCase().includes(q) ||
          p.responsibleName.toLowerCase().includes(q);
        const actHit = activities.some(
          (a) =>
            a.projectId === p.projectId &&
            (a.name.toLowerCase().includes(q) ||
              (a.activityCode || '').toLowerCase().includes(q) ||
              (a.responsibleName || '').toLowerCase().includes(q))
        );
        if (!projHit && !actHit) return false;
      }
      return true;
    });
  }, [projects, activities, fiscalYear, departmentId, responsibleFilter, search]);

  const todayMs = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }, []);

  // Helper that computes complete connected Project + Sub-Activity dataset for any quarter ('ALL' | 'Q1'..'Q4')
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
      const rows: LinkedProjectRow[] = [];
      let totalProjects = 0;
      let totalActivities = 0;
      let completedActivities = 0;
      let delayedActivities = 0;
      let totalProjectBudget = 0;
      let totalPlannedActivityBudget = 0;
      let quarterSpent = 0;
      let cumulativeSpent = 0;
      let projectProgressSum = 0;
      let activityProgressSum = 0;
      let completedProjects = 0;
      let delayedProjects = 0;
      let dueSoonProjects = 0;
      const problemsList: { projectId: string; projectName: string; activityName?: string; problem: string; solution: string; reportDate: string }[] = [];

      for (const proj of baseProjects) {
        if (excludedProjectSet.has(proj.projectId)) continue;
        const effFy = fiscalYear || proj.fiscalYear;
        const projActs = (actsByProject.get(proj.projectId) || []).filter(
          (a) =>
            !excludedActivitySet.has(a.activityId) &&
            (!responsibleFilter || a.responsibleName === responsibleFilter || proj.responsibleName === responsibleFilter)
        );
        const projExps = expByProject.get(proj.projectId) || [];
        const projProgs = progByProject.get(proj.projectId) || [];

        const matchedActs: LinkedActivityRow[] = [];
        for (const act of projActs) {
          const actExps = expByActivity.get(act.activityId) || [];
          const actProgs = progByActivity.get(act.activityId) || [];

          const actScheduleHit = doesRangeOverlapQuarter(act.startDate, act.endDate, qKey, effFy);
          const actExpInQuarter = actExps.filter((e) => doesDateMatchQuarter(e.date, qKey, fiscalYear));
          const actProgInQuarter = actProgs.filter((pr) => doesDateMatchQuarter(pr.reportDate, qKey, fiscalYear));

          if (qKey === 'ALL' || actScheduleHit || actExpInQuarter.length > 0 || actProgInQuarter.length > 0) {
            const actQuarterSpent = actExpInQuarter.reduce((s, e) => s + Number(e.amount || 0), 0);
            const actCumSpent = Number(act.spentAmount ?? actExps.reduce((s, e) => s + Number(e.amount || 0), 0));
            const endDt = parseDateSafe(act.endDate);
            const actDelayed =
              Boolean(endDt && endDt.getTime() < todayMs) &&
              act.status !== 'เสร็จสิ้น' &&
              act.progressPercent < 100 &&
              act.status !== 'ระงับ/ชะลอ';

            const latestActProg = (actProgInQuarter[0] || actProgs[0]);
            matchedActs.push({
              ...act,
              quarterSpent: actQuarterSpent,
              cumulativeSpent: actCumSpent,
              isDelayed: actDelayed,
              latestNote: latestActProg?.problem || latestActProg?.achievement || latestActProg?.detail || '',
            });
          }
        }

        const projScheduleHit = doesRangeOverlapQuarter(proj.startDate, proj.endDate, qKey, effFy);
        const projExpInQuarter = projExps.filter((e) => doesDateMatchQuarter(e.date, qKey, fiscalYear));
        const projProgInQuarter = projProgs.filter((pr) => doesDateMatchQuarter(pr.reportDate, qKey, fiscalYear));

        if (
          qKey === 'ALL' ||
          projScheduleHit ||
          matchedActs.length > 0 ||
          projExpInQuarter.length > 0 ||
          projProgInQuarter.length > 0
        ) {
          const pQuarterSpent = projExpInQuarter.reduce((s, e) => s + Number(e.amount || 0), 0);
          const pCumSpent = Number(proj.spentAmount || 0);
          const pBudget = Number(proj.budget || 0);

          const pCompletedActs = matchedActs.filter((a) => a.status === 'เสร็จสิ้น' || a.progressPercent >= 100).length;
          const pDelayedActs = matchedActs.filter((a) => a.isDelayed).length;
          const pAvgActProg =
            matchedActs.length > 0
              ? Math.round((matchedActs.reduce((s, a) => s + Number(a.progressPercent || 0), 0) / matchedActs.length) * 10) / 10
              : proj.progressPercent;

          const relevantProgs = qKey === 'ALL' ? projProgs : projProgInQuarter.length > 0 ? projProgInQuarter : projProgs;
          const problemEntry = relevantProgs.find((pr) => pr.problem && pr.problem.trim());
          if (problemEntry) {
            problemsList.push({
              projectId: proj.projectId,
              projectName: proj.name,
              activityName: problemEntry.activityName,
              problem: problemEntry.problem,
              solution: problemEntry.solution || '',
              reportDate: problemEntry.reportDate,
            });
          }

          rows.push({
            project: proj,
            activities: matchedActs,
            totalActivityCount: projActs.length,
            quarterSpent: pQuarterSpent,
            quarterProgressCount: projProgInQuarter.length,
            avgActivityProgress: pAvgActProg,
            completedActivities: pCompletedActs,
            delayedActivities: pDelayedActs,
            latestProblem: problemEntry?.problem || '',
          });

          totalProjects += 1;
          totalActivities += matchedActs.length;
          completedActivities += pCompletedActs;
          delayedActivities += pDelayedActs;
          totalProjectBudget += pBudget;
          totalPlannedActivityBudget += matchedActs.reduce((s, a) => s + Number(a.budget || 0), 0);
          quarterSpent += pQuarterSpent;
          cumulativeSpent += pCumSpent;
          projectProgressSum += Number(proj.progressPercent || 0);
          for (const a of matchedActs) {
            activityProgressSum += Number(a.progressPercent || 0);
          }
          if (proj.status === 'เสร็จสิ้น' || proj.progressPercent >= 100) completedProjects += 1;
          if (proj.isDelayed) delayedProjects += 1;
          if (proj.isDueSoon) dueSoonProjects += 1;
        }
      }

      const avgProjectProgress = totalProjects > 0 ? Math.round((projectProgressSum / totalProjects) * 10) / 10 : 0;
      const avgActivityProgress =
        totalActivities > 0 ? Math.round((activityProgressSum / totalActivities) * 10) / 10 : avgProjectProgress;
      const spentPercent = totalProjectBudget > 0 ? Math.round((cumulativeSpent / totalProjectBudget) * 1000) / 10 : 0;
      const quarterSpentPercent =
        totalProjectBudget > 0 ? Math.round((quarterSpent / totalProjectBudget) * 1000) / 10 : 0;
      const activityCompletionRate =
        totalActivities > 0 ? Math.round((completedActivities / totalActivities) * 1000) / 10 : 0;

      return {
        rows,
        metrics: {
          totalProjects,
          totalActivities,
          completedActivities,
          delayedActivities,
          totalProjectBudget,
          totalPlannedActivityBudget,
          quarterSpent,
          cumulativeSpent,
          remainingBudget: Math.max(0, totalProjectBudget - cumulativeSpent),
          spentPercent,
          quarterSpentPercent,
          avgProjectProgress,
          avgActivityProgress,
          activityCompletionRate,
          completedProjects,
          delayedProjects,
          dueSoonProjects,
        },
        problemsList,
      };
    };
  }, [baseProjects, activities, expenses, progressLogs, fiscalYear, responsibleFilter, todayMs, excludedProjectSet, excludedActivitySet]);

  const quarterlyComparison = useMemo(
    () =>
      THAI_QUARTERS.map((q) => ({
        meta: q,
        ...buildQuarterDataset(q.key),
      })),
    [buildQuarterDataset]
  );

  const activeData = useMemo(() => buildQuarterDataset(selectedQuarter), [buildQuarterDataset, selectedQuarter]);

  const activeQuarterMeta = useMemo(
    () => THAI_QUARTERS.find((q) => q.key === selectedQuarter) || null,
    [selectedQuarter]
  );

  // Group / Department Breakdown for Active Quarter
  const groupBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        departmentId: string;
        name: string;
        projects: number;
        activities: number;
        completedActivities: number;
        budget: number;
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
        budget: 0,
        quarterSpent: 0,
        cumulativeSpent: 0,
        projectProgressSum: 0,
        activityProgressSum: 0,
        delayedCount: 0,
      });
    }

    for (const row of activeData.rows) {
      const p = row.project;
      const key = p.departmentId || 'OTHER';
      const existing = map.get(key) || {
        departmentId: key,
        name: p.departmentName || 'ไม่ระบุกลุ่มงาน',
        projects: 0,
        activities: 0,
        completedActivities: 0,
        budget: 0,
        quarterSpent: 0,
        cumulativeSpent: 0,
        projectProgressSum: 0,
        activityProgressSum: 0,
        delayedCount: 0,
      };
      existing.projects += 1;
      existing.activities += row.activities.length;
      existing.completedActivities += row.completedActivities;
      existing.budget += Number(p.budget || 0);
      existing.quarterSpent += row.quarterSpent;
      existing.cumulativeSpent += Number(p.spentAmount || 0);
      existing.projectProgressSum += Number(p.progressPercent || 0);
      existing.activityProgressSum += row.activities.reduce((s, a) => s + Number(a.progressPercent || 0), 0);
      if (p.isDelayed || row.delayedActivities > 0) existing.delayedCount += 1;
      map.set(key, existing);
    }

    return Array.from(map.values())
      .filter((g) => g.projects > 0)
      .map((g) => ({
        ...g,
        spentPct: g.budget > 0 ? Math.round((g.cumulativeSpent / g.budget) * 1000) / 10 : 0,
        avgProjectProg: g.projects > 0 ? Math.round((g.projectProgressSum / g.projects) * 10) / 10 : 0,
        avgActivityProg:
          g.activities > 0
            ? Math.round((g.activityProgressSum / g.activities) * 10) / 10
            : g.projects > 0
              ? Math.round((g.projectProgressSum / g.projects) * 10) / 10
              : 0,
      }))
      .sort((a, b) => b.budget - a.budget);
  }, [activeData.rows, departments]);

  // Executive Analytical Summary (Dynamic, grounded directly in real data)
  const executiveAnalysis = useMemo(() => {
    const m = activeData.metrics;
    const qTitle = activeQuarterMeta ? activeQuarterMeta.label : 'ทั้งปีงบประมาณ (ไตรมาส 1–4)';
    const targetPct = activeQuarterMeta ? activeQuarterMeta.targetDisbursementPct : 100;

    if (m.totalProjects === 0) {
      return {
        executionNarrative: `ยังไม่พบโครงการหรือกิจกรรมย่อยที่ดำเนินงานในช่วง ${qTitle} ตามเงื่อนไขที่กรองอยู่`,
        budgetNarrative: 'ยังไม่มีข้อมูลการเบิกจ่ายและงบประมาณสำหรับประเมินผลในช่วงเวลานี้',
        groupNarrative: 'กรุณาปรับตัวกรองปีงบประมาณ กลุ่มงาน หรือเลือกไตรมาสอื่นเพื่อดูผลวิเคราะห์',
        riskNarrative: 'ไม่พบประเด็นความเสี่ยงเนื่องจากไม่มีรายการโครงการในช่วงที่เลือก',
        recommendations: ['ตรวจสอบช่วงวันที่เริ่มต้น–สิ้นสุดของโครงการและกิจกรรมย่อยให้สอดคล้องกับปีงบประมาณ'],
        budgetPaceStatus: 'neutral' as 'on_track' | 'watch' | 'lagging' | 'neutral',
      };
    }

    const projectsWithoutActs = activeData.rows.filter((r) => r.totalActivityCount === 0).length;
    const gap = Math.round((m.avgProjectProgress - m.avgActivityProgress) * 10) / 10;
    let alignmentNote = '';
    if (m.totalActivities === 0) {
      alignmentNote = 'ยังไม่มีกิจกรรมย่อยเชื่อมโยงกับโครงการในช่วงเวลานี้ ควรบันทึกกิจกรรมย่อยเพื่อใช้ติดตามผลเชิงลึก';
    } else if (Math.abs(gap) <= 5) {
      alignmentNote = `ความก้าวหน้าภาพรวมโครงการ (${m.avgProjectProgress}%) สอดคล้องกับค่าเฉลี่ยกิจกรรมย่อย (${m.avgActivityProgress}%)`;
    } else if (gap > 5) {
      alignmentNote = `ความก้าวหน้าโครงการหลัก (${m.avgProjectProgress}%) สูงกว่าค่าเฉลี่ยกิจกรรมย่อย (${m.avgActivityProgress}%) ควรเร่งปิดกิจกรรมย่อยที่ค้างอยู่`;
    } else {
      alignmentNote = `กิจกรรมย่อยคืบหน้าเฉลี่ย ${m.avgActivityProgress}% ขณะที่ภาพรวมโครงการอยู่ที่ ${m.avgProjectProgress}%`;
    }

    const executionNarrative = `ใน${qTitle} มีโครงการที่ดำเนินงาน ${formatNumber(m.totalProjects)} โครงการ เชื่อมโยงกับกิจกรรมย่อย ${formatNumber(m.totalActivities)} กิจกรรม (ดำเนินการเสร็จสิ้นแล้ว ${formatNumber(m.completedActivities)} กิจกรรม คิดเป็น ${m.activityCompletionRate}%) ${alignmentNote}${
      projectsWithoutActs > 0 ? ` และมี ${formatNumber(projectsWithoutActs)} โครงการที่ยังไม่ได้กำหนดกิจกรรมย่อย` : ''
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

    const budgetNarrative = `งบประมาณโครงการในไตรมาสนี้รวม ${formatCurrency(m.totalProjectBudget)} บาท (จัดสรรในกิจกรรมย่อย ${formatCurrency(m.totalPlannedActivityBudget)} บาท) มีการเบิกจ่ายจริงเฉพาะในไตรมาสนี้ ${formatCurrency(m.quarterSpent)} บาท (${m.quarterSpentPercent}%) และเบิกจ่ายสะสมรวม ${formatCurrency(m.cumulativeSpent)} บาท (${m.spentPercent}%) คงเหลือ ${formatCurrency(m.remainingBudget)} บาท — ${budgetPaceText}`;

    const topGroup = [...groupBreakdown].sort((a, b) => b.avgActivityProg - a.avgActivityProg)[0];
    const laggingGroup = [...groupBreakdown].sort((a, b) => b.delayedCount - a.delayedCount || a.spentPct - b.spentPct)[0];
    const groupNarrative = topGroup
      ? `กลุ่มงานที่มีผลความก้าวหน้าเฉลี่ยกิจกรรมย่อยสูงสุดคือ "${topGroup.name}" (${topGroup.avgActivityProg}%, เบิกจ่าย ${topGroup.spentPct}% จากงบ ${formatCurrency(topGroup.budget)} บาท)${
          laggingGroup && laggingGroup.departmentId !== topGroup.departmentId && laggingGroup.delayedCount > 0
            ? ` ขณะที่ "${laggingGroup.name}" มีรายการล่าช้า ${laggingGroup.delayedCount} รายการ ควรกำกับติดตามใกล้ชิด`
            : ''
        }`
      : 'ยังไม่มีการแบ่งกลุ่มงานสำหรับวิเคราะห์';

    const riskNarrative =
      m.delayedProjects > 0 || m.delayedActivities > 0 || activeData.problemsList.length > 0
        ? `พบโครงการล่าช้าเกินกำหนด ${formatNumber(m.delayedProjects)} โครงการ, กิจกรรมย่อยล่าช้า ${formatNumber(m.delayedActivities)} กิจกรรม และโครงการใกล้ครบกำหนดใน 14 วัน ${formatNumber(m.dueSoonProjects)} โครงการ${
            activeData.problemsList.length > 0
              ? ` พร้อมบันทึกปัญหา/อุปสรรคจากภาคสนาม ${activeData.problemsList.length} ประเด็น`
              : ''
          }`
        : `ผลการดำเนินงานทุกรายการใน${qTitle} เป็นไปตามกรอบเวลา ไม่พบโครงการหรือกิจกรรมย่อยที่ล่าช้าเกินกำหนด`;

    const recommendations: string[] = [];
    if (m.delayedProjects > 0 || m.delayedActivities > 0) {
      recommendations.push(
        `เร่งติดตามโครงการ/กิจกรรมย่อยที่เลยกำหนด (${formatNumber(m.delayedProjects)} โครงการ / ${formatNumber(m.delayedActivities)} กิจกรรม) เพื่อปรับแผนดำเนินงานหรือขอขยายระยะเวลา`
      );
    }
    if (budgetPaceStatus !== 'on_track' && m.remainingBudget > 0) {
      recommendations.push(
        `ผลักดันการเบิกจ่ายงบประมาณคงเหลือ ${formatCurrency(m.remainingBudget)} บาท ของโครงการที่ดำเนินกิจกรรมเสร็จแล้วให้ส่งเอกสารเบิกจ่ายภายในสิ้นไตรมาส`
      );
    }
    if (projectsWithoutActs > 0) {
      recommendations.push(
        `กำชับผู้รับผิดชอบโครงการที่ยังไม่มีกิจกรรมย่อย (${formatNumber(projectsWithoutActs)} โครงการ) ให้บันทึกแผนกิจกรรมย่อยเพื่อใช้วัดผลเฉลี่ยโครงการหลักอย่างแม่นยำ`
      );
    }
    if (m.dueSoonProjects > 0) {
      recommendations.push(
        `แจ้งเตือนล่วงหน้าแก่กลุ่มงานที่มีโครงการใกล้ครบกำหนดภายใน 14 วัน (${formatNumber(m.dueSoonProjects)} โครงการ) เพื่อเตรียมสรุปผลลัพธ์และแนบหลักฐาน`
      );
    }
    if (recommendations.length === 0) {
      recommendations.push('รักษามาตรฐานการกำกับติดตามและบันทึกความก้าวหน้ากิจกรรมย่อยอย่างต่อเนื่อง เพื่อเตรียมสรุปผลประจำปีงบประมาณ');
    }

    return {
      executionNarrative,
      budgetNarrative,
      groupNarrative,
      riskNarrative,
      recommendations,
      budgetPaceStatus,
    };
  }, [activeData, activeQuarterMeta, groupBreakdown]);

  const toggleProjectExpand = (projectId: string) => {
    setCollapsedProjectIds((prev) => ({ ...prev, [projectId]: !prev[projectId] }));
  };

  const setAllExpanded = (expanded: boolean) => {
    if (expanded) {
      setCollapsedProjectIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const r of activeData.rows) next[r.project.projectId] = true;
      setCollapsedProjectIds(next);
    }
  };

  const handleExportCsv = () => {
    const headers = [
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
      'งบประมาณ (บาท)',
      'เบิกจ่ายในไตรมาส (บาท)',
      'เบิกจ่ายสะสม (บาท)',
      'ความก้าวหน้า (%)',
      'สถานะ',
    ];

    const qLabel = activeQuarterMeta ? activeQuarterMeta.shortLabel : 'ทั้งปีงบประมาณ';
    const csvRows: string[][] = [headers];
    for (const row of activeData.rows) {
      const p = row.project;
      if (row.activities.length === 0) {
        csvRows.push([
          qLabel,
          p.fiscalYear,
          p.projectCode,
          p.name,
          p.departmentName || '',
          '-',
          '(ไม่มีกิจกรรมย่อยในไตรมาสนี้)',
          p.responsibleName,
          p.startDate,
          p.endDate,
          String(p.budget || 0),
          String(row.quarterSpent),
          String(p.spentAmount || 0),
          String(p.progressPercent || 0),
          p.isDelayed ? 'ล่าช้า' : p.status,
        ]);
      } else {
        for (const a of row.activities) {
          csvRows.push([
            qLabel,
            p.fiscalYear,
            p.projectCode,
            p.name,
            p.departmentName || '',
            a.activityCode || '-',
            a.name,
            a.responsibleName || p.responsibleName,
            a.startDate,
            a.endDate,
            String(a.budget || 0),
            String(a.quarterSpent),
            String(a.cumulativeSpent),
            String(a.progressPercent || 0),
            a.isDelayed ? 'ล่าช้า' : a.status,
          ]);
        }
      }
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
    ...quarterlyComparison.map((q) => Math.max(q.metrics.totalProjectBudget, q.metrics.quarterSpent))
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

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportCsv}
              className="btn-pastel btn-secondary min-h-[42px] px-4 py-2 text-sm"
            >
              <Download className="w-4 h-4 btn-icon" />
              ส่งออก CSV
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="btn-pastel btn-purple min-h-[42px] px-5 py-2 text-sm"
            >
              <Printer className="w-4 h-4 btn-icon" />
              พิมพ์รายงานผู้บริหาร (A4)
            </button>
          </div>
        </div>

        {/* 4-Quarter Segmented Selector + Master Filters */}
        <div className="pastel-card p-4 sm:p-5 space-y-4">
          <div>
            <p className="text-xs font-medium text-[#515D7D] mb-2">
              เลือกช่วงไตรมาสตามปีงบประมาณ (ต.ค.–ก.ย.)
            </p>
            <div className="flex flex-wrap gap-1.5 p-1.5 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8]">
              <button
                type="button"
                onClick={() => setSelectedQuarter('ALL')}
                className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-mitr font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedQuarter === 'ALL'
                    ? 'bg-[#1C2B4F] text-[#F3F0E6] shadow-sm'
                    : 'text-[#515D7D] hover:text-[#1C2B4F] hover:bg-white'
                }`}
              >
                ทั้งหมด (4 ไตรมาส)
              </button>
              {THAI_QUARTERS.map((q) => {
                const active = selectedQuarter === q.key;
                return (
                  <button
                    key={q.key}
                    type="button"
                    onClick={() => setSelectedQuarter(q.key)}
                    className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-mitr font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#F26B1D] text-white shadow-sm'
                        : 'text-[#515D7D] hover:text-[#1C2B4F] hover:bg-white'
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
                  <span>โครงการ · กิจกรรมย่อยที่เชื่อมโยง</span>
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
                  <span>การเบิกจ่ายในไตรมาส / สะสมรวม</span>
                  <Wallet className="w-4 h-4 text-[#F26B1D]" />
                </div>
                <p className="font-mitr font-semibold text-2xl text-[#F26B1D] tabular-nums">
                  {formatCurrency(activeData.metrics.quarterSpent)} บ.
                </p>
                <p className="text-xs text-[#515D7D] tabular-nums">
                  สะสม {formatCurrency(activeData.metrics.cumulativeSpent)} / {formatCurrency(activeData.metrics.totalProjectBudget)} บ. ({activeData.metrics.spentPercent}%)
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

            {/* 4-Quarter Comparison Matrix (Interactive: click any quarter to focus) */}
            <div className="pastel-card p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                    เปรียบเทียบผลการดำเนินงานทั้ง 4 ไตรมาส
                  </h3>
                  <p className="text-xs text-[#515D7D]">
                    คลิกที่ไตรมาสเพื่อสลับดูรายละเอียดและรายการเชื่อมต่อโครงการ–กิจกรรมย่อยของไตรมาสนั้น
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
                    Math.round((metrics.totalProjectBudget / maxQuarterBudget) * 100)
                  );
                  const spentBarWidth =
                    metrics.totalProjectBudget > 0
                      ? Math.min(100, Math.round((metrics.quarterSpent / metrics.totalProjectBudget) * 100))
                      : 0;
                  return (
                    <button
                      key={meta.key}
                      type="button"
                      onClick={() => setSelectedQuarter(meta.key)}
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
                          <span className="text-[#515D7D]">งบโครงการรวม</span>
                          <span className="font-medium text-[#1C2B4F]">
                            {formatCurrency(metrics.totalProjectBudget)} บ.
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
                            style={{ width: `${metrics.totalProjectBudget > 0 ? budgetBarWidth : 0}%` }}
                          >
                            <div
                              className="h-full rounded-full bg-[#F26B1D]"
                              style={{ width: `${spentBarWidth}%` }}
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-[#515D7D] tabular-nums">
                          เป้าเบิกจ่ายสะสมไตรมาส: {meta.targetDisbursementPct}% · ล่าช้า {metrics.delayedActivities} กิจกรรม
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
                        <th className="py-2.5 px-3 font-medium text-right">งบประมาณรวม</th>
                        <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายไตรมาสนี้</th>
                        <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายสะสม</th>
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
                          <td className="py-3 px-3 text-right">{formatCurrency(g.budget)}</td>
                          <td className="py-3 px-3 text-right text-[#F26B1D] font-medium">
                            {formatCurrency(g.quarterSpent)}
                          </td>
                          <td className="py-3 px-3 text-right">
                            {formatCurrency(g.cumulativeSpent)} ({g.spentPct}%)
                          </td>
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

            {/* Connected Project -> Sub-Activity Hierarchy Table */}
            <div className="pastel-card p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                    บัญชีเชื่อมโยงโครงการและกิจกรรมย่อย ({activeQuarterMeta ? activeQuarterMeta.label : 'ทั้งปีงบประมาณ'})
                  </h3>
                  <p className="text-xs text-[#515D7D]">
                    แสดงโครงการหลักพร้อมกิจกรรมย่อยที่อยู่ในกรอบเวลาหรือมีการเบิกจ่าย/รายงานผลในไตรมาสที่เลือก · ปุ่มลบในตารางใช้คัดกรองเฉพาะหน้ารายงานผู้บริหารเท่านั้น ข้อมูลจริงในระบบยังคงอยู่ครบถ้วน
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 no-print">
                  {excludedCount > 0 && (
                    <button
                      type="button"
                      onClick={restoreAllReportRows}
                      className="btn-pastel btn-warning px-3 py-1.5 text-xs"
                    >
                      <RotateCcw className="w-3.5 h-3.5 btn-icon" />
                      กู้คืนรายการที่นำออก ({excludedCount})
                    </button>
                  )}
                  {activeData.rows.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setAllExpanded(true)}
                        className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                      >
                        ขยายทั้งหมด
                      </button>
                      <button
                        type="button"
                        onClick={() => setAllExpanded(false)}
                        className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                      >
                        ย่อทั้งหมด
                      </button>
                    </>
                  )}
                </div>
              </div>

              {activeData.rows.length === 0 ? (
                <div className="py-12 text-center space-y-3 border-t border-[#DFD9C8]">
                  <p className="font-mitr text-sm text-[#1C2B4F]">
                    ไม่มีรายการโครงการและกิจกรรมย่อยในช่วง {activeQuarterMeta ? activeQuarterMeta.label : 'ที่เลือก'}
                  </p>
                  <p className="text-xs text-[#515D7D]">
                    ลองเปลี่ยนตัวกรองไตรมาส เลือก “ทั้งหมด (4 ไตรมาส)” หรือกู้คืนรายการที่นำออกจากรายงาน
                  </p>
                  {excludedCount > 0 && (
                    <button
                      type="button"
                      onClick={restoreAllReportRows}
                      className="btn-pastel btn-secondary px-4 py-2 text-xs mx-auto"
                    >
                      <RotateCcw className="w-3.5 h-3.5 btn-icon" />
                      กู้คืนรายการที่นำออก ({excludedCount})
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[1000px] text-sm tabular-nums">
                    <thead>
                      <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                        <th className="py-2.5 px-3 font-medium">รหัส / โครงการและกิจกรรมย่อย</th>
                        <th className="py-2.5 px-3 font-medium">กลุ่มงาน · ผู้รับผิดชอบ</th>
                        <th className="py-2.5 px-3 font-medium">ระยะเวลา</th>
                        <th className="py-2.5 px-3 font-medium text-right">งบประมาณ</th>
                        <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายไตรมาส</th>
                        <th className="py-2.5 px-3 font-medium text-right">เบิกจ่ายสะสม</th>
                        <th className="py-2.5 px-3 font-medium text-right">ก้าวหน้า</th>
                        <th className="py-2.5 px-3 font-medium">สถานะ</th>
                        <th className="py-2.5 px-3 font-medium text-right no-print">นำออกจากรายงาน</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DFD9C8]/70">
                      {activeData.rows.map((row) => {
                        const p = row.project;
                        const isCollapsed = Boolean(collapsedProjectIds[p.projectId]);
                        return (
                          <React.Fragment key={p.projectId}>
                            <tr className="bg-[#FAF8F2]/85 hover:bg-[#FAF8F2] transition-colors">
                              <td className="py-3 px-3">
                                <div className="flex items-start gap-2">
                                  <button
                                    type="button"
                                    onClick={() => toggleProjectExpand(p.projectId)}
                                    className="mt-0.5 text-[#515D7D] hover:text-[#1C2B4F] cursor-pointer shrink-0"
                                    aria-label={isCollapsed ? 'ขยายกิจกรรมย่อย' : 'ย่อกิจกรรมย่อย'}
                                  >
                                    {isCollapsed ? (
                                      <ChevronRight className="w-4 h-4" />
                                    ) : (
                                      <ChevronDown className="w-4 h-4" />
                                    )}
                                  </button>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-xs text-[#515D7D]">{p.projectCode}</span>
                                      <span className="text-xs text-[#515D7D]">· ปี {p.fiscalYear}</span>
                                      <span className="text-xs text-[#515D7D]">
                                        · กิจกรรมย่อย {row.activities.length} รายการ
                                      </span>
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
                                </div>
                              </td>
                              <td className="py-3 px-3 text-xs">
                                <p className="font-medium text-[#1C2B4F]">{p.departmentName}</p>
                                <p className="text-[#515D7D] mt-0.5">{p.responsibleName}</p>
                              </td>
                              <td className="py-3 px-3 text-xs text-[#515D7D]">
                                {formatThaiDate(p.startDate)} – {formatThaiDate(p.endDate)}
                              </td>
                              <td className="py-3 px-3 text-right font-medium text-[#1C2B4F]">
                                {formatCurrency(p.budget)}
                              </td>
                              <td className="py-3 px-3 text-right font-medium text-[#F26B1D]">
                                {formatCurrency(row.quarterSpent)}
                              </td>
                              <td className="py-3 px-3 text-right text-[#1C2B4F]">
                                {formatCurrency(p.spentAmount)}
                              </td>
                              <td className="py-3 px-3 text-right font-mitr font-semibold text-[#1C2B4F]">
                                {p.progressPercent}%
                              </td>
                              <td className="py-3 px-3">
                                <StatusIndicator status={p.isDelayed ? 'ล่าช้า' : p.status} />
                              </td>
                              <td className="py-3 px-3 text-right no-print">
                                <button
                                  type="button"
                                  onClick={() => excludeProjectFromReport(p)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#C83E2B] hover:bg-[#C83E2B]/10 transition-colors cursor-pointer whitespace-nowrap"
                                  title="ลบแถบโครงการนี้เฉพาะหน้ารายงานผู้บริหาร (ไม่ลบข้อมูลจริง)"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  ลบจากรายงาน
                                </button>
                              </td>
                            </tr>

                            {!isCollapsed &&
                              (row.activities.length === 0 ? (
                                <tr>
                                  <td colSpan={9} className="py-2.5 pl-10 pr-3 text-xs text-[#515D7D]">
                                    ไม่มีกิจกรรมย่อยในไตรมาสที่เลือก (โครงการมีกิจกรรมย่อยทั้งหมด {row.totalActivityCount} รายการ)
                                  </td>
                                </tr>
                              ) : (
                                row.activities.map((act) => (
                                  <tr key={act.activityId} className="hover:bg-[#FAF8F2]/50 transition-colors">
                                    <td className="py-2.5 pl-10 pr-3 text-xs">
                                      <p className="font-medium text-[#1C2B4F]">
                                        {act.activityCode ? `${act.activityCode} · ` : ''}
                                        {act.name}
                                      </p>
                                      {act.latestNote && (
                                        <p className="text-[11px] text-[#515D7D] mt-0.5 line-clamp-1">
                                          บันทึกความคืบหน้า: {act.latestNote}
                                        </p>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3 text-xs text-[#515D7D]">
                                      {act.responsibleName || p.responsibleName}
                                    </td>
                                    <td className="py-2.5 px-3 text-xs text-[#515D7D]">
                                      {formatThaiDate(act.startDate)} – {formatThaiDate(act.endDate)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right text-xs text-[#515D7D]">
                                      {formatCurrency(act.budget)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right text-xs text-[#F26B1D]">
                                      {formatCurrency(act.quarterSpent)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right text-xs text-[#515D7D]">
                                      {formatCurrency(act.cumulativeSpent)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right text-xs font-medium text-[#1E7E62]">
                                      {act.progressPercent}%
                                    </td>
                                    <td className="py-2.5 px-3 text-xs">
                                      <StatusIndicator status={act.isDelayed ? 'ล่าช้า' : act.status} />
                                    </td>
                                    <td className="py-2.5 px-3 text-right no-print">
                                      <button
                                        type="button"
                                        onClick={() => excludeActivityFromReport(act)}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[#C83E2B] hover:bg-[#C83E2B]/10 transition-colors cursor-pointer whitespace-nowrap"
                                        title="ลบแถบกิจกรรมย่อยนี้เฉพาะหน้ารายงานผู้บริหาร (ไม่ลบข้อมูลจริง)"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        ลบแถบ
                                      </button>
                                    </td>
                                  </tr>
                                ))
                              ))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Official Government A4 Executive Print Sheet (งานสารบรรณ) */}
      <div className="hidden print:block print-only-sheet font-sarabun text-[12px] leading-[1.48] text-[#111]">
        {/* Letterhead */}
        <div className="print-keep-together flex items-start gap-4 border-b-2 border-[#1C2B4F] pb-3 mb-4">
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
            กลุ่มงาน: {selectedDeptName} · ผู้รับผิดชอบ: {responsibleFilter || 'ทั้งหมด'}
          </p>
        </div>

        {/* Section 1: Summary Table */}
        <div className="mb-4 print-keep-together">
          <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
            1. สรุปภาพรวมผลดำเนินงานและการเบิกจ่าย
          </h4>
          <table className="w-full border-collapse border border-[#777] text-[11.5px] tabular-nums">
            <tbody>
              <tr>
                <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold w-1/4">
                  โครงการในไตรมาส
                </td>
                <td className="border border-[#777] px-2.5 py-1.5 w-1/4">
                  {formatNumber(activeData.metrics.totalProjects)} โครงการ
                </td>
                <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold w-1/4">
                  งบประมาณโครงการรวม
                </td>
                <td className="border border-[#777] px-2.5 py-1.5 w-1/4 text-right font-semibold">
                  {formatCurrency(activeData.metrics.totalProjectBudget)} บาท
                </td>
              </tr>
              <tr>
                <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">
                  กิจกรรมย่อยเชื่อมโยง
                </td>
                <td className="border border-[#777] px-2.5 py-1.5">
                  {formatNumber(activeData.metrics.totalActivities)} กิจกรรม (เสร็จ{' '}
                  {formatNumber(activeData.metrics.completedActivities)})
                </td>
                <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">
                  เบิกจ่ายเฉพาะไตรมาสนี้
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

        {/* Section 3: 4-Quarter Comparison */}
        <div className="mb-4 print-keep-together">
          <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
            3. ตารางเปรียบเทียบผลดำเนินงานทั้ง 4 ไตรมาส (ปีงบประมาณ ต.ค.–ก.ย.)
          </h4>
          <table className="w-full border-collapse border border-[#777] text-[11px] tabular-nums">
            <thead>
              <tr className="bg-[#EFEFEA]">
                <th className="border border-[#777] px-2 py-1 text-left">ไตรมาส</th>
                <th className="border border-[#777] px-2 py-1 text-center">โครงการ / กิจกรรมย่อย</th>
                <th className="border border-[#777] px-2 py-1 text-right">งบโครงการ (บาท)</th>
                <th className="border border-[#777] px-2 py-1 text-right">เบิกจ่ายในไตรมาส (บาท)</th>
                <th className="border border-[#777] px-2 py-1 text-center">ก้าวหน้าเฉลี่ยกิจกรรม</th>
                <th className="border border-[#777] px-2 py-1 text-center">ล่าช้า</th>
              </tr>
            </thead>
            <tbody>
              {quarterlyComparison.map(({ meta, metrics }) => (
                <tr key={meta.key}>
                  <td className="border border-[#777] px-2 py-1 font-semibold">{meta.label}</td>
                  <td className="border border-[#777] px-2 py-1 text-center">
                    {formatNumber(metrics.totalProjects)} / {formatNumber(metrics.totalActivities)}
                  </td>
                  <td className="border border-[#777] px-2 py-1 text-right">
                    {formatCurrency(metrics.totalProjectBudget)}
                  </td>
                  <td className="border border-[#777] px-2 py-1 text-right">
                    {formatCurrency(metrics.quarterSpent)}
                  </td>
                  <td className="border border-[#777] px-2 py-1 text-center">
                    {metrics.avgActivityProgress}%
                  </td>
                  <td className="border border-[#777] px-2 py-1 text-center">
                    {formatNumber(metrics.delayedActivities)} กิจกรรม
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Section 4: Connected Projects & Sub-Activities */}
        <div className="mb-5">
          <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
            4. รายละเอียดโครงการและกิจกรรมย่อยที่เชื่อมโยง ({activeData.rows.length} โครงการ)
          </h4>
          {activeData.rows.length === 0 ? (
            <p className="text-[11px] text-[#444]">- ไม่มีโครงการในเงื่อนไขที่เลือก -</p>
          ) : (
            <table className="w-full border-collapse border border-[#777] text-[10.5px] tabular-nums">
              <thead>
                <tr className="bg-[#EFEFEA]">
                  <th className="border border-[#777] px-2 py-1 text-left">โครงการ / กิจกรรมย่อย</th>
                  <th className="border border-[#777] px-2 py-1 text-left w-32">กลุ่มงาน/ผู้รับผิดชอบ</th>
                  <th className="border border-[#777] px-2 py-1 text-right w-22">งบประมาณ</th>
                  <th className="border border-[#777] px-2 py-1 text-right w-22">เบิกจ่ายไตรมาส</th>
                  <th className="border border-[#777] px-1.5 py-1 text-center w-14">ก้าวหน้า</th>
                  <th className="border border-[#777] px-2 py-1 text-center w-20">สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {activeData.rows.map((row, idx) => {
                  const p = row.project;
                  return (
                    <React.Fragment key={p.projectId}>
                      <tr className="bg-[#F8F8F6]">
                        <td className="border border-[#777] px-2 py-1 font-semibold">
                          {idx + 1}. {p.projectCode} {p.name}
                        </td>
                        <td className="border border-[#777] px-2 py-1">
                          {p.departmentName}
                        </td>
                        <td className="border border-[#777] px-2 py-1 text-right font-semibold">
                          {formatCurrency(p.budget)}
                        </td>
                        <td className="border border-[#777] px-2 py-1 text-right font-semibold">
                          {formatCurrency(row.quarterSpent)}
                        </td>
                        <td className="border border-[#777] px-1.5 py-1 text-center font-semibold">
                          {p.progressPercent}%
                        </td>
                        <td className="border border-[#777] px-2 py-1 text-center">
                          {p.isDelayed ? 'ล่าช้า' : p.status}
                        </td>
                      </tr>
                      {row.activities.map((act) => (
                        <tr key={act.activityId}>
                          <td className="border border-[#777] pl-5 pr-2 py-1 text-[#222]">
                            - {act.activityCode ? `${act.activityCode} ` : ''}
                            {act.name}
                          </td>
                          <td className="border border-[#777] px-2 py-1 text-[#333]">
                            {act.responsibleName || p.responsibleName}
                          </td>
                          <td className="border border-[#777] px-2 py-1 text-right">
                            {formatCurrency(act.budget)}
                          </td>
                          <td className="border border-[#777] px-2 py-1 text-right">
                            {formatCurrency(act.quarterSpent)}
                          </td>
                          <td className="border border-[#777] px-1.5 py-1 text-center">
                            {act.progressPercent}%
                          </td>
                          <td className="border border-[#777] px-2 py-1 text-center">
                            {act.isDelayed ? 'ล่าช้า' : act.status}
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Signature Block */}
        <div className="print-keep-together flex justify-end pt-4 text-center text-[12px]">
          <div className="w-72 space-y-6">
            <p>ลงชื่อ ...................................................... ผู้รายงาน</p>
            <div>
              <p className="whitespace-pre">(                                        )</p>
              <p className="text-[11px] text-[#444]">{settings.schoolName}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
