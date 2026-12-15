import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityRecord,
  DashboardData,
  DepartmentRecord,
  ProjectRecord,
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
  PublicSettings,
  UserRecord,
  UserRole,
} from '../src/types.ts';
import {
  BANGKOK_OFFSET_MS,
  DEFAULT_SECTION_PASSCODE_HASH,
  HAS_KV,
  IS_VERCEL,
  ROOT_DIR,
  getEnvAdminPassword,
  isLikelyGoogleId,
} from './config.ts';
import { getDbVersion, onDbVersionBump } from './db.ts';
import { DEFAULT_GOOGLE_SHEET_ID, getServerGoogleSyncMode } from './googleWorkspace.ts';
import type { DatabaseSchema, InternalSettings, InternalUser } from './types.ts';
import {
  generateId,
  getLocalTodayMs,
  nowIso,
  parseLocalDateMs,
  parseThaiShortOrIsoDate,
  verifyPasswordHashAsync,
} from './utils.ts';

// ============================================================================
// SETTINGS & ASSET SANITIZATION HELPERS
// ============================================================================
const REMOVED_DEFAULT_ASSETS = new Set([
  '/src/assets/images/gov_emblem_logo_1796219211606.jpg',
  '/src/assets/images/gov_school_banner_1796219210864.jpg',
]);

export function sanitizeAssetUrl(url: string | undefined): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  if (trimmed === '/assets/school-logo.svg' || trimmed === '/assets/school-banner.svg') return '';
  if (REMOVED_DEFAULT_ASSETS.has(trimmed)) {
    const diskPath = path.join(ROOT_DIR, trimmed.replace(/^\/+/, ''));
    if (!fs.existsSync(diskPath)) return '';
  }
  return trimmed;
}

export function getEffectiveGoogleSheetId(settings: InternalSettings): string {
  if (settings.googleDisconnected) return '';
  const stored = (settings.googleSheetId || '').trim();
  if (isLikelyGoogleId(stored)) return stored;
  const envVal = (process.env.SHEET_ID || '').trim();
  if (isLikelyGoogleId(envVal)) return envVal;
  return DEFAULT_GOOGLE_SHEET_ID;
}

export function getEffectiveGoogleFolderId(settings: InternalSettings): string {
  if (settings.googleDisconnected) return '';
  const stored = (settings.googleDriveFolderId || '').trim();
  if (isLikelyGoogleId(stored)) return stored;
  const envVal = (process.env.FOLDER_ID || '').trim();
  return isLikelyGoogleId(envVal) ? envVal : '';
}

export function sanitizeUser(u: InternalUser, departments: DepartmentRecord[]): UserRecord {
  const dept = departments.find((d) => d.departmentId === u.departmentId);
  return {
    userId: u.userId,
    username: u.username,
    fullName: u.fullName,
    position: u.position,
    departmentId: u.departmentId,
    departmentName: dept?.name || '-',
    role: u.role,
    status: u.status,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export function toPublicSettings(db: DatabaseSchema): PublicSettings {
  const s = db.settings;
  const hasAdminPassword = Boolean(s.adminPasswordHash || getEnvAdminPassword());
  const sheetId = getEffectiveGoogleSheetId(s);
  const folderId = getEffectiveGoogleFolderId(s);
  const syncMode = getServerGoogleSyncMode();
  return {
    systemName: s.systemName,
    schoolName: s.schoolName,
    address: s.address,
    affiliation: s.affiliation,
    logoUrl: sanitizeAssetUrl(s.logoUrl),
    bannerUrl: sanitizeAssetUrl(s.bannerUrl),
    executiveName: s.executiveName,
    defaultFiscalYear: s.defaultFiscalYear,
    footerText: s.footerText,
    fiscalYears: s.fiscalYears,
    budgetTypes: s.budgetTypes,
    expenseCategories: s.expenseCategories,
    projectStatuses: s.projectStatuses,
    hasAdminPassword,
    needsAdminSetup: !hasAdminPassword,
    isEphemeralServerless: IS_VERCEL && !HAS_KV && syncMode === 'unconfigured',
    googleSheetId: sheetId,
    googleSheetUrl: sheetId ? s.googleSheetUrl || `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : '',
    googleDriveFolderId: folderId,
    googleDriveFolderUrl: folderId
      ? s.googleDriveFolderUrl || `https://drive.google.com/drive/folders/${folderId}`
      : '',
    googleLastSyncedAt: s.googleLastSyncedAt || '',
    googleSyncMode: syncMode,
    googleConfigured: syncMode !== 'unconfigured',
    googleDisconnected: Boolean(s.googleDisconnected),
    projectStatusSheetUrl: s.projectStatusSheetUrl || '',
    projectStatusSheetSyncedAt: s.projectStatusSheetSyncedAt || '',
    externalUpdateWebAppUrl: s.externalUpdateWebAppUrl || '',
    updatedAt: s.updatedAt,
  };
}

export function getDbRevision(db: DatabaseSchema): string {
  return [
    db.settings.updatedAt || '',
    db.projects.length,
    db.activities.length,
    db.expenses.length,
    db.progress.length,
    db.reports.length,
    db.files.length,
    db.departments.length,
    db.users.length,
    db.logs.length,
    (db.projectStatuses || []).length,
  ].join('|');
}

export function addAuditLog(
  db: DatabaseSchema,
  actor: { userId: string; username: string; fullName: string },
  action: string,
  detail: string,
  recordId: string
): void {
  db.logs.unshift({
    logId: generateId('LOG'),
    timestamp: nowIso(),
    userId: actor.userId,
    username: actor.username,
    userFullName: actor.fullName,
    action,
    detail,
    recordId,
  });
  if (db.logs.length > 5000) {
    db.logs = db.logs.slice(0, 5000);
  }
}

// ============================================================================
// PROJECT METRIC INDEXING & MEMOIZATION
// ============================================================================
export function buildProjectMetricIndexes(db: DatabaseSchema) {
  const deptMap = new Map<string, string>();
  for (const d of db.departments) deptMap.set(d.departmentId, d.name);

  const actStats = new Map<string, { count: number; budget: number }>();
  for (const a of db.activities) {
    const cur = actStats.get(a.projectId);
    const b = Number(a.budget || 0);
    if (cur) {
      cur.count += 1;
      cur.budget += b;
    } else {
      actStats.set(a.projectId, { count: 1, budget: b });
    }
  }

  const expStats = new Map<string, { count: number; spent: number }>();
  for (const e of db.expenses) {
    const cur = expStats.get(e.projectId);
    const amt = Number(e.amount || 0);
    if (cur) {
      cur.count += 1;
      cur.spent += amt;
    } else {
      expStats.set(e.projectId, { count: 1, spent: amt });
    }
  }

  const fileCounts = new Map<string, number>();
  for (const f of db.files) {
    if (f.projectId) {
      fileCounts.set(f.projectId, (fileCounts.get(f.projectId) || 0) + 1);
    }
  }

  const todayMs = getLocalTodayMs();

  return { deptMap, actStats, expStats, fileCounts, todayMs };
}

export function computeProjectMetricsWithIndex(
  project: ProjectRecord,
  idx: ReturnType<typeof buildProjectMetricIndexes>
): ProjectRecord {
  const act = idx.actStats.get(project.projectId);
  const exp = idx.expStats.get(project.projectId);
  const activityBudgetTotal = act?.budget || 0;
  const spentAmount = exp?.spent || 0;
  const budget = Number(project.budget || 0);
  const remainingBudget = Math.max(0, budget - spentAmount);
  const spentPercent = budget > 0 ? Math.min(100, Math.round((spentAmount / budget) * 1000) / 10) : 0;

  const endMs = parseLocalDateMs(project.endDate);
  const isCompleted = project.status === 'เสร็จสิ้น';
  let isDelayed = false;
  let isDueSoon = false;
  if (endMs !== null && !isCompleted && project.status !== 'ระงับ/ชะลอ') {
    const diffDays = Math.round((endMs - idx.todayMs) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) isDelayed = true;
    else if (diffDays <= 14) isDueSoon = true;
  }

  return {
    ...project,
    departmentName: idx.deptMap.get(project.departmentId) || '-',
    activityBudgetTotal,
    spentAmount,
    remainingBudget,
    spentPercent,
    activityCount: act?.count || 0,
    expenseCount: exp?.count || 0,
    fileCount: idx.fileCounts.get(project.projectId) || 0,
    isDelayed,
    isDueSoon,
  };
}

export function computeAllProjectMetrics(projects: ProjectRecord[], db: DatabaseSchema): ProjectRecord[] {
  if (projects.length === 0) return [];
  const idx = buildProjectMetricIndexes(db);
  return projects.map((p) => computeProjectMetricsWithIndex(p, idx));
}

export function computeProjectMetrics(project: ProjectRecord, db: DatabaseSchema): ProjectRecord {
  const dept = db.departments.find((d) => d.departmentId === project.departmentId);
  let activityBudgetTotal = 0;
  let activityCount = 0;
  for (const a of db.activities) {
    if (a.projectId === project.projectId) {
      activityCount += 1;
      activityBudgetTotal += Number(a.budget || 0);
    }
  }
  let spentAmount = 0;
  let expenseCount = 0;
  for (const e of db.expenses) {
    if (e.projectId === project.projectId) {
      expenseCount += 1;
      spentAmount += Number(e.amount || 0);
    }
  }
  let fileCount = 0;
  for (const f of db.files) {
    if (f.projectId === project.projectId) fileCount += 1;
  }

  const budget = Number(project.budget || 0);
  const remainingBudget = Math.max(0, budget - spentAmount);
  const spentPercent = budget > 0 ? Math.min(100, Math.round((spentAmount / budget) * 1000) / 10) : 0;

  const todayMs = getLocalTodayMs();
  const endMs = parseLocalDateMs(project.endDate);
  const isCompleted = project.status === 'เสร็จสิ้น';
  let isDelayed = false;
  let isDueSoon = false;
  if (endMs !== null && !isCompleted && project.status !== 'ระงับ/ชะลอ') {
    const diffDays = Math.round((endMs - todayMs) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) isDelayed = true;
    else if (diffDays <= 14) isDueSoon = true;
  }

  return {
    ...project,
    departmentName: dept?.name || '-',
    activityBudgetTotal,
    spentAmount,
    remainingBudget,
    spentPercent,
    activityCount,
    expenseCount,
    fileCount,
    isDelayed,
    isDueSoon,
  };
}

let enrichedCacheVersion = -1;
let enrichedCacheTodayMs = -1;
let enrichedProjectsCache: ProjectRecord[] = [];
let enrichedProjectsMapCache = new Map<string, ProjectRecord>();

onDbVersionBump(() => {
  enrichedCacheVersion = -1;
});

export function getMemoizedEnrichedProjects(db: DatabaseSchema): {
  list: ProjectRecord[];
  byId: Map<string, ProjectRecord>;
} {
  const version = getDbVersion();
  const todayMs = getLocalTodayMs();
  if (enrichedCacheVersion !== version || enrichedCacheTodayMs !== todayMs) {
    const list = computeAllProjectMetrics(db.projects, db);
    const byId = new Map<string, ProjectRecord>();
    for (const p of list) {
      byId.set(p.projectId, p);
    }
    enrichedProjectsCache = list;
    enrichedProjectsMapCache = byId;
    enrichedCacheVersion = version;
    enrichedCacheTodayMs = todayMs;
  }
  return { list: enrichedProjectsCache, byId: enrichedProjectsMapCache };
}

// ============================================================================
// NOTIFICATIONS, DASHBOARD & STARTUP PAYLOAD BUILDERS
// ============================================================================
export function buildScheduleCountdown(
  startDate: string | undefined,
  endDate: string | undefined,
  status: string,
  progressPercent: number,
  todayMs: number,
  nowMs: number
): {
  type: 'warning' | 'danger';
  daysRemaining: number;
  sortKey: number;
  daysLabel: string;
  headlineTag: string;
  targetDate: string;
} | null {
  if (status === 'เสร็จสิ้น' || status === 'ระงับ/ชะลอ') return null;

  const msPerDay = 1000 * 60 * 60 * 24;
  const msPerHour = 1000 * 60 * 60;
  const startMs = parseLocalDateMs(startDate);
  const endMs = parseLocalDateMs(endDate);
  const startDiff = startMs !== null ? Math.round((startMs - todayMs) / msPerDay) : null;
  const endDiff = endMs !== null ? Math.round((endMs - todayMs) / msPerDay) : null;

  if (endDiff !== null && endDiff < 0) {
    const overdue = Math.abs(endDiff);
    return {
      type: 'danger',
      daysRemaining: endDiff,
      sortKey: endDiff,
      daysLabel: `เลยกำหนด ${overdue} วัน`,
      headlineTag: 'เลยกำหนดสิ้นสุด',
      targetDate: String(endDate || ''),
    };
  }

  if (endDiff !== null && endDiff === 0) {
    return {
      type: 'warning',
      daysRemaining: 0,
      sortKey: 0,
      daysLabel: 'ครบกำหนดวันนี้',
      headlineTag: 'ครบกำหนดวันนี้',
      targetDate: String(endDate || ''),
    };
  }

  const msToStart = startMs !== null ? startMs - nowMs : null;
  if (
    startDiff !== null &&
    startDiff >= 0 &&
    startDiff <= 14 &&
    (startDiff > 0 || Number(progressPercent || 0) < 100)
  ) {
    const isWithin24Hours = msToStart !== null && msToStart > 0 && msToStart <= msPerDay;
    let startPart: string;
    let headlineTag: string;
    let sortKey = startDiff;

    if (isWithin24Hours && msToStart !== null) {
      if (msToStart < msPerDay) {
        const hoursLeft = Math.floor(msToStart / msPerHour);
        const minsLeft = Math.max(1, Math.floor((msToStart % msPerHour) / (1000 * 60)));
        startPart =
          hoursLeft >= 1
            ? `ไม่ถึง 24 ชม. จะถึงวันเริ่มงาน (อีก ${hoursLeft} ชม.)`
            : `ไม่ถึง 1 ชม. จะถึงวันเริ่มงาน (อีก ${minsLeft} นาที)`;
        headlineTag = 'ไม่ถึง 24 ชั่วโมง จะถึงวันเริ่มงาน';
      } else {
        startPart = 'อีก 1 วันถึงวันเริ่มงาน (24 ชม.)';
        headlineTag = 'อีก 1 วันถึงวันเริ่มงาน';
      }
      sortKey = 0.5;
    } else if (startDiff === 0) {
      startPart = 'เริ่มดำเนินงานวันนี้';
      headlineTag = 'เริ่มดำเนินงานวันนี้';
    } else {
      startPart = `อีก ${startDiff} วันถึงวันเริ่มงาน`;
      headlineTag = `ใกล้เริ่มดำเนินงาน (อีก ${startDiff} วัน)`;
    }

    const endPart = endDiff !== null && endDiff > 0 ? ` · อีก ${endDiff} วันครบกำหนด` : '';
    return {
      type: 'warning',
      daysRemaining: startDiff,
      sortKey,
      daysLabel: `${startPart}${endPart}`,
      headlineTag,
      targetDate: String(startDate || endDate || ''),
    };
  }

  const msToEnd = endMs !== null ? endMs - nowMs : null;
  if (endDiff !== null && endDiff > 0 && endDiff <= 14) {
    if (msToEnd !== null && msToEnd > 0 && msToEnd < msPerDay) {
      const hoursLeft = Math.floor(msToEnd / msPerHour);
      const minsLeft = Math.max(1, Math.floor((msToEnd % msPerHour) / (1000 * 60)));
      const label =
        hoursLeft >= 1
          ? `ไม่ถึง 24 ชม. จะครบกำหนด (อีก ${hoursLeft} ชม.)`
          : `ไม่ถึง 1 ชม. จะครบกำหนด (อีก ${minsLeft} นาที)`;
      return {
        type: 'warning',
        daysRemaining: endDiff,
        sortKey: 0.5,
        daysLabel: label,
        headlineTag: 'ไม่ถึง 24 ชั่วโมง จะครบกำหนด',
        targetDate: String(endDate || ''),
      };
    }
    return {
      type: 'warning',
      daysRemaining: endDiff,
      sortKey: endDiff,
      daysLabel: `อีก ${endDiff} วันครบกำหนด`,
      headlineTag: `ใกล้ครบกำหนด (อีก ${endDiff} วัน)`,
      targetDate: String(endDate || ''),
    };
  }

  return null;
}

export function buildNotificationsForProjects(
  enriched: ProjectRecord[],
  activities: ActivityRecord[],
  _userRole: UserRole
): DashboardData['notifications'] {
  const nowMs = Date.now();
  const todayMs = getLocalTodayMs();
  const projectMap = new Map(enriched.map((p) => [p.projectId, p]));
  const scheduleItems: (DashboardData['notifications'][number] & { sortKey: number })[] = [];

  for (const act of activities) {
    const proj = projectMap.get(act.projectId);
    if (!proj) continue;
    const countdown = buildScheduleCountdown(
      act.startDate,
      act.endDate,
      act.status,
      Number(act.progressPercent || 0),
      todayMs,
      nowMs
    );
    if (!countdown) continue;
    scheduleItems.push({
      id: `act-${act.activityId}`,
      kind: 'activity',
      type: countdown.type,
      title: `กิจกรรมย่อย: ${act.name}`,
      detail: `${countdown.daysLabel} · โครงการ "${proj.name}"`,
      daysLabel: countdown.daysLabel,
      daysRemaining: countdown.daysRemaining,
      targetDate: countdown.targetDate,
      startDate: act.startDate,
      endDate: act.endDate,
      projectId: proj.projectId,
      projectName: proj.name,
      activityId: act.activityId,
      activityName: act.name,
      responsibleName: act.responsibleName || proj.responsibleName,
      departmentName: proj.departmentName,
      progressPercent: Number(act.progressPercent || 0),
      sortKey: countdown.sortKey,
    });
  }

  for (const p of enriched) {
    const countdown = buildScheduleCountdown(
      p.startDate,
      p.endDate,
      p.status,
      Number(p.progressPercent || 0),
      todayMs,
      nowMs
    );
    if (!countdown) continue;
    scheduleItems.push({
      id: `proj-${p.projectId}`,
      kind: 'project',
      type: countdown.type,
      title: `โครงการ: ${p.name}`,
      detail: `${countdown.daysLabel} · ${p.departmentName || ''}`,
      daysLabel: countdown.daysLabel,
      daysRemaining: countdown.daysRemaining,
      targetDate: countdown.targetDate,
      startDate: p.startDate,
      endDate: p.endDate,
      projectId: p.projectId,
      projectName: p.name,
      responsibleName: p.responsibleName,
      departmentName: p.departmentName,
      progressPercent: Number(p.progressPercent || 0),
      sortKey: countdown.sortKey,
    });
  }

  scheduleItems.sort((a, b) => a.sortKey - b.sortKey);
  const notifications: DashboardData['notifications'] = scheduleItems
    .slice(0, 40)
    .map(({ sortKey: _s, ...item }) => item);

  let reviewCount = 0;
  for (const p of enriched) {
    if (p.approvalStatus === 'รอตรวจสอบ' && reviewCount < 10) {
      reviewCount += 1;
      notifications.push({
        id: `review-${p.projectId}`,
        kind: 'review',
        type: 'info',
        title: `รอตรวจสอบโครงการ: ${p.name}`,
        detail: `${p.departmentName || '-'} · ผู้รับผิดชอบ ${p.responsibleName || '-'}`,
        daysLabel: 'รอตรวจสอบ',
        projectId: p.projectId,
        projectName: p.name,
        responsibleName: p.responsibleName,
        departmentName: p.departmentName,
        progressPercent: Number(p.progressPercent || 0),
        startDate: p.startDate,
        endDate: p.endDate,
      });
    }
  }
  return notifications;
}

export function buildDashboardPayload(
  db: DatabaseSchema,
  options: { fiscalYear?: string; departmentId?: string; status?: string; user: UserRecord }
): DashboardData {
  const fiscalYearFilter = String(options.fiscalYear || '').trim();
  const departmentFilter = String(options.departmentId || '').trim();
  const statusFilter = String(options.status || '').trim();

  let enriched = getMemoizedEnrichedProjects(db).list;
  if (fiscalYearFilter || departmentFilter || statusFilter) {
    enriched = enriched.filter((p) => {
      if (fiscalYearFilter && p.fiscalYear !== fiscalYearFilter) return false;
      if (departmentFilter && p.departmentId !== departmentFilter) return false;
      if (statusFilter && p.status !== statusFilter) return false;
      return true;
    });
  }

  const totalProjects = enriched.length;
  let inProgressProjects = 0;
  let completedProjects = 0;
  let totalBudget = 0;
  let totalSpent = 0;
  const delayedProjectsList: ProjectRecord[] = [];
  const dueSoonProjectsList: ProjectRecord[] = [];
  const deptAgg = new Map<string, { count: number; budget: number; spent: number }>();
  const statusMap = new Map<string, number>();
  for (const st of db.settings.projectStatuses) statusMap.set(st, 0);

  for (const p of enriched) {
    if (p.status === 'กำลังดำเนินงาน') inProgressProjects += 1;
    else if (p.status === 'เสร็จสิ้น') completedProjects += 1;
    if (p.isDelayed) delayedProjectsList.push(p);
    if (p.isDueSoon) dueSoonProjectsList.push(p);

    const b = Number(p.budget || 0);
    const s = Number(p.spentAmount || 0);
    totalBudget += b;
    totalSpent += s;

    const curDept = deptAgg.get(p.departmentId);
    if (curDept) {
      curDept.count += 1;
      curDept.budget += b;
      curDept.spent += s;
    } else {
      deptAgg.set(p.departmentId, { count: 1, budget: b, spent: s });
    }
    statusMap.set(p.status, (statusMap.get(p.status) || 0) + 1);
  }

  const remainingBudget = Math.max(0, totalBudget - totalSpent);
  const spentPercent = totalBudget > 0 ? Math.round((totalSpent / totalBudget) * 1000) / 10 : 0;

  const byDepartment = db.departments.map((d) => {
    const agg = deptAgg.get(d.departmentId);
    return {
      departmentId: d.departmentId,
      name: d.name,
      count: agg?.count || 0,
      budget: agg?.budget || 0,
      spent: agg?.spent || 0,
    };
  });

  const byStatus = Array.from(statusMap.entries()).map(([status, count]) => ({ status, count }));

  const actSpentMap = new Map<string, number>();
  for (const exp of db.expenses) {
    if (exp.activityId) {
      actSpentMap.set(exp.activityId, (actSpentMap.get(exp.activityId) || 0) + Number(exp.amount || 0));
    }
  }

  const visibleProjectIds = new Set(enriched.map((p) => p.projectId));
  const activitiesByProject = new Map<string, ActivityRecord[]>();
  for (const act of db.activities) {
    if (!visibleProjectIds.has(act.projectId)) continue;
    const list = activitiesByProject.get(act.projectId) || [];
    list.push({
      ...act,
      spentAmount: actSpentMap.get(act.activityId) || 0,
    });
    activitiesByProject.set(act.projectId, list);
  }

  const budgetVsActual = enriched.map((p) => ({
    projectId: p.projectId,
    projectCode: p.projectCode,
    name: p.name,
    departmentName: p.departmentName,
    status: p.isDelayed ? 'ล่าช้า' : p.status,
    budget: Number(p.budget || 0),
    spent: Number(p.spentAmount || 0),
    remainingBudget: Number(p.remainingBudget || 0),
    progressPercent: Number(p.progressPercent || 0),
    activityCount: p.activityCount || 0,
  }));

  const filteredExpenses = db.expenses.filter((e) => visibleProjectIds.has(e.projectId));

  const monthNames = ['ต.ค.', 'พ.ย.', 'ธ.ค.', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.'];
  const monthTotals = new Array(12).fill(0);
  for (const exp of filteredExpenses) {
    if (!exp.date) continue;
    const d = new Date(exp.date);
    if (Number.isNaN(d.getTime())) continue;
    const calMonth = d.getMonth();
    const fiscalIdx = (calMonth + 3) % 12;
    monthTotals[fiscalIdx] += Number(exp.amount || 0);
  }
  const monthlyExpenses = monthNames.map((month, idx) => ({ month, amount: monthTotals[idx] }));

  const recentProjects = [...enriched]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((p) => ({
      ...p,
      activities: activitiesByProject.get(p.projectId) || [],
    }));

  const projectNameMap = new Map(db.projects.map((p) => [p.projectId, p.name]));
  const recentExpenses = [...filteredExpenses]
    .sort((a, b) => (b.date || b.createdAt).localeCompare(a.date || a.createdAt))
    .slice(0, 12)
    .map((e) => ({
      ...e,
      projectName: projectNameMap.get(e.projectId) || '-',
    }));

  const notifications = buildNotificationsForProjects(enriched, db.activities, options.user.role);

  return {
    summary: {
      totalProjects,
      inProgressProjects,
      completedProjects,
      delayedProjects: delayedProjectsList.length,
      totalBudget,
      totalSpent,
      remainingBudget,
      spentPercent,
    },
    charts: {
      byDepartment,
      byStatus,
      budgetVsActual,
      monthlyExpenses,
    },
    lists: {
      recentProjects,
      dueSoonProjects: [...dueSoonProjectsList].sort((a, b) => a.endDate.localeCompare(b.endDate)),
      delayedProjects: [...delayedProjectsList].sort((a, b) => a.endDate.localeCompare(b.endDate)),
      recentExpenses,
    },
    notifications,
  };
}

export function buildEnrichedActivitiesList(db: DatabaseSchema, filterProjectId = '') {
  const visibleProjects = new Map<string, ProjectRecord>();
  for (const p of db.projects) {
    visibleProjects.set(p.projectId, p);
  }

  const actSpentMap = new Map<string, number>();
  for (const e of db.expenses) {
    if (e.activityId) {
      actSpentMap.set(e.activityId, (actSpentMap.get(e.activityId) || 0) + Number(e.amount || 0));
    }
  }

  return db.activities
    .filter((a) => visibleProjects.has(a.projectId) && (!filterProjectId || a.projectId === filterProjectId))
    .map((a) => ({
      ...a,
      projectName: visibleProjects.get(a.projectId)?.name || '-',
      spentAmount: actSpentMap.get(a.activityId) || 0,
    }));
}

export function buildStartupPayload(
  db: DatabaseSchema,
  isAdmin: boolean,
  actor: UserRecord,
  fy: string,
  dept: string,
  st: string
) {
  const usersList = db.users.map((u) => sanitizeUser(u, db.departments));
  const visibleUsers = isAdmin ? usersList : usersList.filter((u) => u.status === 'active');
  const dashboard = buildDashboardPayload(db, {
    fiscalYear: fy,
    departmentId: dept,
    status: st,
    user: actor,
  });

  return {
    success: true,
    message: 'สำเร็จ',
    data: {
      settings: toPublicSettings(db),
      departments: db.departments,
      users: visibleUsers,
      notifications: dashboard.notifications,
      dashboard,
      projects: getMemoizedEnrichedProjects(db).list,
      activities: buildEnrichedActivitiesList(db),
      projectStatuses: [...(db.projectStatuses || [])].sort(
        (a, b) => Number(a.itemOrder || 0) - Number(b.itemOrder || 0) || a.createdAt.localeCompare(b.createdAt)
      ),
      authUser: isAdmin ? actor : null,
      isAdmin,
      revision: getDbRevision(db),
    },
  };
}

// ============================================================================
// ACCESS CONTROL & PROJECT VALIDATION / PROGRESS RULES
// ============================================================================
export function isOpenOperationalActor(user: UserRecord): boolean {
  return user.role === 'admin';
}

export function canViewProject(_user: UserRecord, _project: ProjectRecord): boolean {
  return true;
}

export function canMutateProject(user: UserRecord, project: ProjectRecord): boolean {
  if (isOpenOperationalActor(user)) return true;
  if (user.role === 'head' && project.departmentId === user.departmentId) return true;
  return (
    project.responsibleUserId === user.userId ||
    project.createdBy === user.userId ||
    (project.coResponsible || '').includes(user.fullName)
  );
}

export async function verifyAdminPasswordAsync(plain: string, db: DatabaseSchema): Promise<boolean> {
  if (db.settings.adminPasswordHash) {
    return verifyPasswordHashAsync(plain, db.settings.adminPasswordHash);
  }
  const envAdminPass = getEnvAdminPassword();
  if (envAdminPass) {
    return plain === envAdminPass;
  }
  return false;
}

export function validateProjectPayload(body: Record<string, unknown>): string | null {
  const name = String(body.name || '').trim();
  const projectCode = String(body.projectCode || '').trim();
  const fiscalYear = String(body.fiscalYear || '').trim();
  const departmentId = String(body.departmentId || '').trim();
  const startDate = String(body.startDate || '').trim();
  const endDate = String(body.endDate || '').trim();
  const budget = Number(body.budget);
  const progressPercent = Number(body.progressPercent ?? 0);

  if (!name || !projectCode || !fiscalYear || !departmentId || !startDate || !endDate) {
    return 'กรุณากรอกข้อมูลสำคัญของโครงการ (รหัส, ชื่อโครงการ, ปีงบประมาณ, กลุ่มงาน, วันเริ่ม-สิ้นสุด) ให้ครบถ้วน';
  }
  if (Number.isNaN(budget) || budget < 0) {
    return 'งบประมาณที่ได้รับต้องเป็นตัวเลขและต้องไม่ติดลบ';
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    return 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0 ถึง 100';
  }
  if (endDate < startDate) {
    return 'วันที่สิ้นสุดโครงการต้องไม่น้อยกว่าวันที่เริ่มต้น';
  }
  return null;
}

export function deriveStatusFromPercent(currentStatus: string, percent: number): string {
  if (percent >= 100) return 'เสร็จสิ้น';
  if (percent > 0 && (currentStatus === 'ยังไม่เริ่ม' || currentStatus === 'เสร็จสิ้น')) {
    return 'กำลังดำเนินงาน';
  }
  if (percent === 0 && currentStatus === 'เสร็จสิ้น') {
    return 'กำลังดำเนินงาน';
  }
  return currentStatus || 'กำลังดำเนินงาน';
}

export function syncProjectProgressFromHistory(
  db: DatabaseSchema,
  project: ProjectRecord,
  actorUserId: string,
  affectedActivityIds: string[] = []
): void {
  const uniqueAffected = Array.from(new Set(affectedActivityIds.map((id) => String(id || '').trim()).filter(Boolean)));
  const now = nowIso();

  for (const actId of uniqueAffected) {
    const act = db.activities.find((a) => a.activityId === actId && a.projectId === project.projectId);
    if (!act) continue;
    const actEntries = db.progress
      .filter((pr) => pr.projectId === project.projectId && pr.activityId === actId)
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || b.createdAt.localeCompare(a.createdAt));

    if (actEntries.length > 0) {
      act.progressPercent = Math.min(100, Math.max(0, Number(actEntries[0].progressPercent || 0)));
    } else {
      act.progressPercent = 0;
    }
    act.status = deriveStatusFromPercent(act.status, act.progressPercent);
    act.updatedAt = now;
  }

  const projectActivities = db.activities.filter((a) => a.projectId === project.projectId);
  const overallEntries = db.progress
    .filter((pr) => pr.projectId === project.projectId && !pr.activityId)
    .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || b.createdAt.localeCompare(a.createdAt));
  const hasSubActivityProgress =
    uniqueAffected.length > 0 ||
    db.progress.some((pr) => pr.projectId === project.projectId && Boolean(pr.activityId)) ||
    projectActivities.some((a) => Number(a.progressPercent || 0) > 0);

  if (projectActivities.length > 0 && (hasSubActivityProgress || overallEntries.length === 0)) {
    const totalPercent = projectActivities.reduce((sum, a) => sum + Number(a.progressPercent || 0), 0);
    project.progressPercent = Math.min(100, Math.max(0, Math.round(totalPercent / projectActivities.length)));
  } else if (overallEntries.length > 0) {
    project.progressPercent = Math.min(100, Math.max(0, Number(overallEntries[0].progressPercent || 0)));
  } else {
    const anyEntries = db.progress
      .filter((pr) => pr.projectId === project.projectId)
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || b.createdAt.localeCompare(a.createdAt));
    project.progressPercent =
      anyEntries.length > 0 ? Math.min(100, Math.max(0, Number(anyEntries[0].progressPercent || 0))) : 0;
  }

  project.status = deriveStatusFromPercent(project.status, project.progressPercent);
  project.updatedAt = now;
  project.updatedBy = actorUserId;
}

// ============================================================================
// PROJECT STATUSES DOMAIN HELPERS
// ============================================================================
export const ALLOWED_PROJECT_STATUS_APPROVALS: ProjectStatusApproval[] = [
  'ยังไม่ขออนุมัติ',
  'รออนุมัติ',
  'อนุมัติแล้ว',
  'ไม่อนุมัติ',
];

export function getQuarterCoverageFromDates(startDate: string, endDate: string): {
  q1: boolean;
  q2: boolean;
  q3: boolean;
  q4: boolean;
} {
  const sMs = parseLocalDateMs(startDate);
  const eMs = parseLocalDateMs(endDate) ?? sMs;
  if (sMs === null || eMs === null) {
    return { q1: false, q2: false, q3: false, q4: false };
  }
  const start = new Date(Math.min(sMs, eMs) + BANGKOK_OFFSET_MS);
  const end = new Date(Math.max(sMs, eMs) + BANGKOK_OFFSET_MS);
  const res = { q1: false, q2: false, q3: false, q4: false };
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const limit = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
  let guard = 0;
  while (cursor.getTime() <= limit.getTime() && guard < 48) {
    const m = cursor.getUTCMonth();
    if (m >= 9) res.q1 = true;
    else if (m <= 2) res.q2 = true;
    else if (m <= 5) res.q3 = true;
    else res.q4 = true;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    guard += 1;
  }
  return res;
}

export function sanitizeProjectStatusSubActivities(raw: unknown): ProjectStatusSubActivity[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectStatusSubActivity[] = [];
  for (let i = 0; i < raw.length && out.length < 200; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const name = String(obj.name || '').trim().slice(0, 500);
    if (!name) continue;
    const rawBudget = Number(obj.budget || 0);
    const approvalCandidate = String(obj.approvalStatus || '').trim() as ProjectStatusApproval;
    const approvalStatus = ALLOWED_PROJECT_STATUS_APPROVALS.includes(approvalCandidate)
      ? approvalCandidate
      : 'ยังไม่ขออนุมัติ';
    const rawId = String(obj.subActivityId || '').trim().slice(0, 60);
    const rawApprovalDate = String(obj.approvalDate || '').trim().slice(0, 30);
    const parsedSubDate = rawApprovalDate ? parseThaiShortOrIsoDate(rawApprovalDate).iso : '';
    out.push({
      subActivityId: rawId || generateId('SUB'),
      linkedActivityId: String(obj.linkedActivityId || '').trim().slice(0, 60),
      name,
      unit: String(obj.unit || '').trim().slice(0, 120),
      target: String(obj.target || '').trim().slice(0, 120),
      budget: Number.isFinite(rawBudget) && rawBudget >= 0 ? rawBudget : 0,
      implementingUnit: String(obj.implementingUnit || '').trim().slice(0, 200),
      q1: Boolean(obj.q1),
      q2: Boolean(obj.q2),
      q3: Boolean(obj.q3),
      q4: Boolean(obj.q4),
      approvalDate: parsedSubDate,
      approvalStatus,
      isLoan: Boolean(obj.isLoan),
      isProcurement: Boolean(obj.isProcurement),
      isHiredOperation: Boolean(obj.isHiredOperation),
      isCompleted: Boolean(obj.isCompleted),
      refundRemaining: Boolean(obj.refundRemaining),
      refundBudget: Boolean(obj.refundBudget),
      recordedInBpm: Boolean(obj.recordedInBpm),
      notes: String(obj.notes || '').trim().slice(0, 1000),
    });
  }
  return out;
}

export function buildSubActivitiesFromProject(db: DatabaseSchema, projectId: string): ProjectStatusSubActivity[] {
  if (!projectId) return [];
  const list = (db.activities || [])
    .filter((a) => a.projectId === projectId)
    .sort((a, b) => (a.startDate || a.createdAt || '').localeCompare(b.startDate || b.createdAt || ''));
  return list.map((a) => {
    const q = getQuarterCoverageFromDates(a.startDate, a.endDate);
    return {
      subActivityId: `SUB-${a.activityId}`,
      linkedActivityId: a.activityId,
      name: a.name || '',
      unit: 'กิจกรรม',
      target: '1',
      budget: Number(a.budget || 0),
      implementingUnit: a.responsibleName || '',
      q1: q.q1,
      q2: q.q2,
      q3: q.q3,
      q4: q.q4,
      approvalStatus: 'ยังไม่ขออนุมัติ',
      isCompleted: a.status === 'เสร็จสิ้น' || Number(a.progressPercent || 0) >= 100,
      recordedInBpm: false,
      notes: a.notes || a.description || '',
    };
  });
}

export function sanitizeProjectStatusFields(
  b: Record<string, unknown>,
  existing?: ProjectStatusRecord
): { error?: string; values?: Partial<ProjectStatusRecord> } {
  const hasPlan = b.planProjectActivity !== undefined;
  const planProjectActivity = hasPlan
    ? String(b.planProjectActivity || '').trim().slice(0, 1000)
    : existing?.planProjectActivity || '';
  if (!existing && !planProjectActivity) {
    return { error: 'กรุณาระบุชื่อแผนงานงบประมาณ / ผลผลิต / โครงการ / กิจกรรม' };
  }
  if (hasPlan && !planProjectActivity) {
    return { error: 'ชื่อแผนงานงบประมาณ / ผลผลิต / โครงการ / กิจกรรม ต้องไม่เว้นว่าง' };
  }

  let budget = existing?.budget ?? 0;
  if (b.budget !== undefined) {
    const num = Number(b.budget);
    if (!Number.isFinite(num) || num < 0) {
      return { error: 'งบประมาณต้องเป็นตัวเลขที่ถูกต้องและไม่ติดลบ' };
    }
    budget = num;
  }

  let approvalStatus: ProjectStatusApproval = existing?.approvalStatus || 'ยังไม่ขออนุมัติ';
  if (b.approvalStatus !== undefined) {
    const candidate = String(b.approvalStatus || '').trim() as ProjectStatusApproval;
    if (!ALLOWED_PROJECT_STATUS_APPROVALS.includes(candidate)) {
      return { error: 'สถานะการอนุมัติดำเนินงานไม่ถูกต้อง' };
    }
    approvalStatus = candidate;
  }

  let approvalDate = existing?.approvalDate || '';
  if (b.approvalDate !== undefined) {
    const rawDate = String(b.approvalDate || '').trim().slice(0, 30);
    if (rawDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      return { error: 'รูปแบบวัน เดือน ปี ไม่ถูกต้อง' };
    }
    approvalDate = rawDate;
  }

  let itemOrder = existing?.itemOrder ?? 1;
  if (b.itemOrder !== undefined) {
    const ord = Number(b.itemOrder);
    if (!Number.isFinite(ord) || ord < 0) {
      return { error: 'ลำดับรายการไม่ถูกต้อง' };
    }
    itemOrder = Math.floor(ord);
  }

  return {
    values: {
      itemOrder,
      fiscalYear: b.fiscalYear !== undefined ? String(b.fiscalYear || '').trim().slice(0, 20) : existing?.fiscalYear || '2569',
      linkedProjectId:
        b.linkedProjectId !== undefined
          ? String(b.linkedProjectId || '').trim().slice(0, 60)
          : existing?.linkedProjectId || '',
      linkedActivityId:
        b.linkedActivityId !== undefined
          ? String(b.linkedActivityId || '').trim().slice(0, 60)
          : existing?.linkedActivityId || '',
      subActivityName:
        b.subActivityName !== undefined
          ? String(b.subActivityName || '').trim().slice(0, 500)
          : existing?.subActivityName || '',
      subActivities:
        b.subActivities !== undefined
          ? sanitizeProjectStatusSubActivities(b.subActivities)
          : existing?.subActivities || [],
      planProjectActivity,
      unit: b.unit !== undefined ? String(b.unit || '').trim().slice(0, 120) : existing?.unit || '',
      target: b.target !== undefined ? String(b.target || '').trim().slice(0, 120) : existing?.target || '',
      budget,
      implementingUnit:
        b.implementingUnit !== undefined
          ? String(b.implementingUnit || '').trim().slice(0, 200)
          : existing?.implementingUnit || '',
      q1: b.q1 !== undefined ? Boolean(b.q1) : existing?.q1 ?? false,
      q2: b.q2 !== undefined ? Boolean(b.q2) : existing?.q2 ?? false,
      q3: b.q3 !== undefined ? Boolean(b.q3) : existing?.q3 ?? false,
      q4: b.q4 !== undefined ? Boolean(b.q4) : existing?.q4 ?? false,
      approvalDate,
      approvalStatus,
      isLoan: b.isLoan !== undefined ? Boolean(b.isLoan) : existing?.isLoan ?? false,
      isProcurement: b.isProcurement !== undefined ? Boolean(b.isProcurement) : existing?.isProcurement ?? false,
      isHiredOperation:
        b.isHiredOperation !== undefined ? Boolean(b.isHiredOperation) : existing?.isHiredOperation ?? false,
      isActivityCompleted:
        b.isActivityCompleted !== undefined ? Boolean(b.isActivityCompleted) : existing?.isActivityCompleted ?? false,
      refundRemaining:
        b.refundRemaining !== undefined ? Boolean(b.refundRemaining) : existing?.refundRemaining ?? false,
      refundBudget: b.refundBudget !== undefined ? Boolean(b.refundBudget) : existing?.refundBudget ?? false,
      recordedInBpm: b.recordedInBpm !== undefined ? Boolean(b.recordedInBpm) : existing?.recordedInBpm ?? false,
      notes: b.notes !== undefined ? String(b.notes || '').trim().slice(0, 2000) : existing?.notes || '',
    },
  };
}

export function parseExternalApprovalStatus(raw: unknown): { status?: ProjectStatusApproval; error?: string } {
  const val = String(raw ?? '').trim();
  if (!val || val === 'ยังไม่ขออนุมัติ') return { status: 'ยังไม่ขออนุมัติ' };
  if (val === 'อยู่ระหว่างขอดำฯ' || val === 'รออนุมัติ') return { status: 'รออนุมัติ' };
  if (val === 'อนุมัติดำเนินงานแล้ว' || val === 'อนุมัติแล้ว') return { status: 'อนุมัติแล้ว' };
  if (val === 'ไม่อนุมัติ') return { status: 'ไม่อนุมัติ' };
  return { error: 'สถานะการอนุมัติไม่ถูกต้อง' };
}

export async function verifyExternalUpdatePin(passcode: string, db: DatabaseSchema): Promise<boolean> {
  const envExternalPin = (process.env.EXTERNAL_UPDATE_PIN || '').trim();
  if (envExternalPin) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envExternalPin);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const envSectionCode = (process.env.SECTION_ACCESS_CODE || '').trim();
  if (envSectionCode) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envSectionCode);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  if (await verifyPasswordHashAsync(passcode, DEFAULT_SECTION_PASSCODE_HASH)) {
    return true;
  }
  const envAdminPass = getEnvAdminPassword();
  if (envAdminPass) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envAdminPass);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  if (db.settings.adminPasswordHash) {
    if (await verifyPasswordHashAsync(passcode, db.settings.adminPasswordHash)) return true;
  }
  return false;
}
