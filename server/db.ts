import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ActivityRecord,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  LogRecord,
  ProgressRecord,
  ProjectRecord,
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
  ReportRecord,
  UserRole,
} from '../src/types.ts';
import {
  DRIVE_ROOT,
  DRIVE_VIEW_CACHE_DIR,
  HAS_KV,
  IS_VERCEL,
  KV_DB_KEY,
  KV_FILE_PREFIX,
  KV_SESSIONS_KEY,
  KV_TOKEN,
  KV_URL,
  LEGACY_DB_JSON_FILE,
  LEGACY_SESSIONS_JSON_FILE,
  SQLITE_DB_FILE,
  ensureDirectories,
  getEnvAdminPassword,
  isLikelyGoogleId,
} from './config.ts';
import type { DatabaseSchema, InternalSettings, InternalUser, SessionEntry } from './types.ts';
import { hashPassword, nowIso, safeResolveDrivePath } from './utils.ts';

// ============================================================================
// OPTIONAL UPSTASH / VERCEL KV HELPERS
// ============================================================================
async function kvCommand<T = unknown>(args: (string | number)[]): Promise<T | null> {
  if (!HAS_KV) return null;
  try {
    const res = await fetch(KV_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KV_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: T; error?: string };
    if (json.error) return null;
    return json.result ?? null;
  } catch {
    return null;
  }
}

export async function kvGetString(key: string): Promise<string | null> {
  const result = await kvCommand<unknown>(['GET', key]);
  return typeof result === 'string' ? result : null;
}

export async function kvSetString(key: string, value: string): Promise<void> {
  await kvCommand(['SET', key, value]);
}

export async function kvDelKey(key: string): Promise<void> {
  await kvCommand(['DEL', key]);
}

// ============================================================================
// DEFAULT CLEAN DATABASE SEED (Reset State)
// ============================================================================
export function createDefaultDb(): DatabaseSchema {
  const createdAt = nowIso();
  const defaultDepts: DepartmentRecord[] = [
    {
      departmentId: 'DEPT-01',
      name: 'บริหารวิชาการ',
      description: 'งานพัฒนาหลักสูตร การจัดการเรียนการสอน และงานวิจัยพัฒนาคุณภาพผู้เรียน',
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    },
    {
      departmentId: 'DEPT-02',
      name: 'บริหารงบประมาณ',
      description: 'งานแผนงาน งบประมาณ การเงิน บัญชี และพัสดุ',
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    },
    {
      departmentId: 'DEPT-03',
      name: 'บริหารงานบุคคล',
      description: 'งานอัตรากำลัง การพัฒนาบุคลากร และสวัสดิการข้าราชการครูและบุคลากร',
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    },
    {
      departmentId: 'DEPT-04',
      name: 'บริหารทั่วไป',
      description: 'งานอาคารสถานที่ ธุรการ เทคโนโลยีสารสนเทศ และกิจการนักเรียน',
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    },
  ];

  const envAdminPass = getEnvAdminPassword();
  const defaultAdmin: InternalUser = {
    userId: 'USR-ADMIN',
    username: 'admin',
    passwordHash: envAdminPass ? hashPassword(envAdminPass) : '',
    fullName: 'ผู้ดูแลระบบกลาง',
    position: 'นักวิชาการคอมพิวเตอร์ / ผู้ดูแลระบบ',
    departmentId: 'DEPT-04',
    role: 'admin',
    status: 'active',
    createdAt,
    updatedAt: createdAt,
  };

  const envSheetId = isLikelyGoogleId(process.env.SHEET_ID) ? (process.env.SHEET_ID || '').trim() : '';
  const envFolderId = isLikelyGoogleId(process.env.FOLDER_ID) ? (process.env.FOLDER_ID || '').trim() : '';

  return {
    settings: {
      systemName: 'ระบบบริหารจัดการโครงการ',
      schoolName: 'โรงเรียนตัวอย่างราชการไทย',
      address: '99 ถนนราชดำเนิน แขวงบวรนิเวศ เขตพระนคร กรุงเทพมหานคร 10200',
      affiliation: 'สำนักงานคณะกรรมการการศึกษาขั้นพื้นฐาน',
      logoUrl: '',
      bannerUrl: '',
      executiveName: 'ดร.สมชาย พัฒนากิจ',
      defaultFiscalYear: '2569',
      footerText: 'กลุ่มงานนโยบายและแผน · ระบบบริหารจัดการโครงการภาครัฐและสถานศึกษา',
      fiscalYears: ['2568', '2569', '2570'],
      budgetTypes: ['เงินงบประมาณแผ่นดิน', 'เงินอุดหนุนรายหัว', 'เงินรายได้สถานศึกษา', 'เงินบริจาค/อื่น ๆ'],
      expenseCategories: ['ค่าตอบแทน', 'ค่าใช้สอย', 'ค่าวัสดุ', 'ค่าครุภัณฑ์', 'ค่าสาธารณูปโภค', 'อื่น ๆ'],
      projectStatuses: ['ยังไม่เริ่ม', 'กำลังดำเนินงาน', 'เสร็จสิ้น', 'ระงับ/ชะลอ'],
      adminPasswordHash: envAdminPass ? hashPassword(envAdminPass) : '',
      googleSheetId: envSheetId,
      googleSheetUrl: envSheetId ? `https://docs.google.com/spreadsheets/d/${envSheetId}/edit` : '',
      googleDriveFolderId: envFolderId,
      googleDriveFolderUrl: envFolderId ? `https://drive.google.com/drive/folders/${envFolderId}` : '',
      googleLastSyncedAt: '',
      googleDisconnected: false,
      projectStatusSheetUrl: '',
      projectStatusSheetSyncedAt: '',
      externalUpdateWebAppUrl: '',
      updatedAt: createdAt,
    },
    users: [defaultAdmin],
    departments: defaultDepts,
    projects: [],
    activities: [],
    expenses: [],
    progress: [],
    reports: [],
    files: [],
    logs: [],
    projectStatuses: [],
  };
}

// ============================================================================
// RELATIONAL SQLITE ENGINE (node:sqlite)
// ============================================================================
let sqliteConn: DatabaseSync | null = null;
let cachedDb: DatabaseSchema | null = null;
let dbVersion = 1;
let storageReady = false;
let storageInitPromise: Promise<void> | null = null;
let lastKvSyncAt = 0;

export const sessionStore = new Map<string, SessionEntry>();
export const revokedTokens = new Map<string, number>();

const dbVersionListeners = new Set<() => void>();
export function onDbVersionBump(listener: () => void): () => void {
  dbVersionListeners.add(listener);
  return () => dbVersionListeners.delete(listener);
}

export function getDbVersion(): number {
  return dbVersion;
}

export function bumpDbVersion(): void {
  dbVersion += 1;
  for (const fn of dbVersionListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function isStorageReady(): boolean {
  return storageReady;
}

export function getCachedDbRef(): DatabaseSchema | null {
  return cachedDb;
}

function getSqlite(): DatabaseSync {
  if (sqliteConn) return sqliteConn;
  ensureDirectories();
  const conn = new DatabaseSync(SQLITE_DB_FILE);
  conn.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
  `);
  initSchema(conn);
  sqliteConn = conn;
  return conn;
}

function initSchema(conn: DatabaseSync): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      systemName TEXT NOT NULL,
      schoolName TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      affiliation TEXT NOT NULL DEFAULT '',
      logoUrl TEXT NOT NULL DEFAULT '',
      bannerUrl TEXT NOT NULL DEFAULT '',
      executiveName TEXT NOT NULL DEFAULT '',
      defaultFiscalYear TEXT NOT NULL DEFAULT '2569',
      footerText TEXT NOT NULL DEFAULT '',
      fiscalYearsJson TEXT NOT NULL DEFAULT '[]',
      budgetTypesJson TEXT NOT NULL DEFAULT '[]',
      expenseCategoriesJson TEXT NOT NULL DEFAULT '[]',
      projectStatusesJson TEXT NOT NULL DEFAULT '[]',
      adminPasswordHash TEXT NOT NULL DEFAULT '',
      googleSheetId TEXT NOT NULL DEFAULT '',
      googleSheetUrl TEXT NOT NULL DEFAULT '',
      googleDriveFolderId TEXT NOT NULL DEFAULT '',
      googleDriveFolderUrl TEXT NOT NULL DEFAULT '',
      googleLastSyncedAt TEXT NOT NULL DEFAULT '',
      googleDisconnected INTEGER NOT NULL DEFAULT 0,
      projectStatusSheetUrl TEXT NOT NULL DEFAULT '',
      projectStatusSheetSyncedAt TEXT NOT NULL DEFAULT '',
      externalUpdateWebAppUrl TEXT NOT NULL DEFAULT '',
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS departments (
      departmentId TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      userId TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      passwordHash TEXT NOT NULL DEFAULT '',
      fullName TEXT NOT NULL,
      position TEXT NOT NULL DEFAULT '',
      departmentId TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expiresAt);

    CREATE TABLE IF NOT EXISTS projects (
      projectId TEXT PRIMARY KEY,
      projectCode TEXT NOT NULL,
      name TEXT NOT NULL,
      fiscalYear TEXT NOT NULL,
      planName TEXT NOT NULL DEFAULT '',
      departmentId TEXT NOT NULL,
      responsibleUserId TEXT NOT NULL DEFAULT '',
      responsibleName TEXT NOT NULL DEFAULT '',
      coResponsible TEXT NOT NULL DEFAULT '',
      rationale TEXT NOT NULL DEFAULT '',
      objectives TEXT NOT NULL DEFAULT '',
      quantitativeTarget TEXT NOT NULL DEFAULT '',
      qualitativeTarget TEXT NOT NULL DEFAULT '',
      targetGroup TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      startDate TEXT NOT NULL,
      endDate TEXT NOT NULL,
      budget REAL NOT NULL DEFAULT 0,
      budgetSource TEXT NOT NULL DEFAULT '',
      kpi TEXT NOT NULL DEFAULT '',
      expectedOutcome TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'กำลังดำเนินงาน',
      progressPercent REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      approvalStatus TEXT NOT NULL DEFAULT 'รอตรวจสอบ',
      reviewComment TEXT NOT NULL DEFAULT '',
      reviewedBy TEXT NOT NULL DEFAULT '',
      reviewedAt TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      createdBy TEXT NOT NULL DEFAULT '',
      updatedBy TEXT NOT NULL DEFAULT '',
      sortOrder INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_projects_dept ON projects(departmentId);
    CREATE INDEX IF NOT EXISTS idx_projects_fy ON projects(fiscalYear);

    CREATE TABLE IF NOT EXISTS activities (
      activityId TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      activityCode TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      responsibleName TEXT NOT NULL DEFAULT '',
      startDate TEXT NOT NULL,
      endDate TEXT NOT NULL,
      budget REAL NOT NULL DEFAULT 0,
      result TEXT NOT NULL DEFAULT '',
      progressPercent REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'กำลังดำเนินงาน',
      notes TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (projectId) REFERENCES projects(projectId) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_activities_project ON activities(projectId);

    CREATE TABLE IF NOT EXISTS expenses (
      expenseId TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      activityId TEXT NOT NULL DEFAULT '',
      itemNo TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      docNo TEXT NOT NULL DEFAULT '',
      requester TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'เบิกจ่ายแล้ว',
      notes TEXT NOT NULL DEFAULT '',
      attachmentFileId TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      createdBy TEXT NOT NULL DEFAULT '',
      sortOrder INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (projectId) REFERENCES projects(projectId) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_expenses_project ON expenses(projectId);
    CREATE INDEX IF NOT EXISTS idx_expenses_activity ON expenses(activityId);

    CREATE TABLE IF NOT EXISTS progress (
      progressId TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      activityId TEXT NOT NULL DEFAULT '',
      activityName TEXT NOT NULL DEFAULT '',
      reportDate TEXT NOT NULL,
      detail TEXT NOT NULL,
      achievement TEXT NOT NULL DEFAULT '',
      problem TEXT NOT NULL DEFAULT '',
      solution TEXT NOT NULL DEFAULT '',
      progressPercent REAL NOT NULL DEFAULT 0,
      recordedBy TEXT NOT NULL DEFAULT '',
      recordedByName TEXT NOT NULL DEFAULT '',
      imageFileIdsJson TEXT NOT NULL DEFAULT '[]',
      attachmentFileIdsJson TEXT NOT NULL DEFAULT '[]',
      reviewComment TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (projectId) REFERENCES projects(projectId) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_progress_project ON progress(projectId);

    CREATE TABLE IF NOT EXISTS reports (
      reportId TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      title TEXT NOT NULL,
      docNumber TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      kpiResult TEXT NOT NULL DEFAULT '',
      problems TEXT NOT NULL DEFAULT '',
      recommendations TEXT NOT NULL DEFAULT '',
      activityImageIdsJson TEXT NOT NULL DEFAULT '[]',
      attachmentFileIdsJson TEXT NOT NULL DEFAULT '[]',
      preparedBy TEXT NOT NULL DEFAULT '',
      approvedBy TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ฉบับร่าง',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (projectId) REFERENCES projects(projectId) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(projectId);

    CREATE TABLE IF NOT EXISTS files (
      fileId TEXT PRIMARY KEY,
      projectId TEXT NOT NULL DEFAULT '',
      departmentId TEXT NOT NULL DEFAULT '',
      fiscalYear TEXT NOT NULL DEFAULT '',
      folderPath TEXT NOT NULL DEFAULT '',
      originalName TEXT NOT NULL,
      mimeType TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'document',
      uploadedBy TEXT NOT NULL DEFAULT '',
      uploadedByName TEXT NOT NULL DEFAULT '',
      driveFileId TEXT NOT NULL DEFAULT '',
      driveWebViewLink TEXT NOT NULL DEFAULT '',
      driveFolderId TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_files_project ON files(projectId);

    CREATE TABLE IF NOT EXISTS file_blobs (
      fileId TEXT PRIMARY KEY,
      data BLOB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS logs (
      logId TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      userId TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      userFullName TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      recordId TEXT NOT NULL DEFAULT '',
      sortOrder INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS project_statuses (
      statusId TEXT PRIMARY KEY,
      itemOrder INTEGER NOT NULL DEFAULT 1,
      fiscalYear TEXT NOT NULL DEFAULT '2569',
      linkedProjectId TEXT NOT NULL DEFAULT '',
      linkedActivityId TEXT NOT NULL DEFAULT '',
      subActivityName TEXT NOT NULL DEFAULT '',
      subActivitiesJson TEXT NOT NULL DEFAULT '[]',
      planProjectActivity TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      target TEXT NOT NULL DEFAULT '',
      budget REAL NOT NULL DEFAULT 0,
      implementingUnit TEXT NOT NULL DEFAULT '',
      q1 INTEGER NOT NULL DEFAULT 0,
      q2 INTEGER NOT NULL DEFAULT 0,
      q3 INTEGER NOT NULL DEFAULT 0,
      q4 INTEGER NOT NULL DEFAULT 0,
      approvalDate TEXT NOT NULL DEFAULT '',
      approvalStatus TEXT NOT NULL DEFAULT 'ยังไม่ขออนุมัติ',
      isLoan INTEGER NOT NULL DEFAULT 0,
      isProcurement INTEGER NOT NULL DEFAULT 0,
      isHiredOperation INTEGER NOT NULL DEFAULT 0,
      isActivityCompleted INTEGER NOT NULL DEFAULT 0,
      refundRemaining INTEGER NOT NULL DEFAULT 0,
      refundBudget INTEGER NOT NULL DEFAULT 0,
      recordedInBpm INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      createdBy TEXT NOT NULL DEFAULT '',
      updatedBy TEXT NOT NULL DEFAULT ''
    );
  `);
}

function safeParseJsonArray<T = string>(raw: unknown, fallback: T[] = []): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function sanitizeAssetUrl(url: string | undefined): string {
  const val = String(url || '').trim();
  if (!val) return '';
  if (val === '/assets/school-logo.svg' || val === '/assets/school-banner.svg') return '';
  return val;
}

function readDbFromSqlite(conn: DatabaseSync): DatabaseSchema | null {
  const settingsRow = conn.prepare('SELECT * FROM settings WHERE id = 1').get() as
    | Record<string, unknown>
    | undefined;
  if (!settingsRow) return null;

  const settings: InternalSettings = {
    systemName: String(settingsRow.systemName || 'ระบบบริหารจัดการโครงการ'),
    schoolName: String(settingsRow.schoolName || 'โรงเรียนตัวอย่างราชการไทย'),
    address: String(settingsRow.address || ''),
    affiliation: String(settingsRow.affiliation || ''),
    logoUrl: sanitizeAssetUrl(String(settingsRow.logoUrl || '')),
    bannerUrl: sanitizeAssetUrl(String(settingsRow.bannerUrl || '')),
    executiveName: String(settingsRow.executiveName || ''),
    defaultFiscalYear: String(settingsRow.defaultFiscalYear || '2569'),
    footerText: String(settingsRow.footerText || ''),
    fiscalYears: safeParseJsonArray<string>(settingsRow.fiscalYearsJson, ['2568', '2569', '2570']),
    budgetTypes: safeParseJsonArray<string>(settingsRow.budgetTypesJson, []),
    expenseCategories: safeParseJsonArray<string>(settingsRow.expenseCategoriesJson, []),
    projectStatuses: safeParseJsonArray<string>(settingsRow.projectStatusesJson, []),
    adminPasswordHash: String(settingsRow.adminPasswordHash || ''),
    googleSheetId: String(settingsRow.googleSheetId || ''),
    googleSheetUrl: String(settingsRow.googleSheetUrl || ''),
    googleDriveFolderId: String(settingsRow.googleDriveFolderId || ''),
    googleDriveFolderUrl: String(settingsRow.googleDriveFolderUrl || ''),
    googleLastSyncedAt: String(settingsRow.googleLastSyncedAt || ''),
    googleDisconnected: Boolean(settingsRow.googleDisconnected),
    projectStatusSheetUrl: String(settingsRow.projectStatusSheetUrl || ''),
    projectStatusSheetSyncedAt: String(settingsRow.projectStatusSheetSyncedAt || ''),
    externalUpdateWebAppUrl: String(settingsRow.externalUpdateWebAppUrl || ''),
    updatedAt: String(settingsRow.updatedAt || nowIso()),
  };

  const departments = conn
    .prepare('SELECT * FROM departments ORDER BY rowid ASC')
    .all() as unknown as DepartmentRecord[];

  const users = (conn.prepare('SELECT * FROM users ORDER BY rowid ASC').all() as unknown as Record<string, unknown>[]).map(
    (u): InternalUser => ({
      userId: String(u.userId),
      username: String(u.username),
      passwordHash: String(u.passwordHash || ''),
      fullName: String(u.fullName),
      position: String(u.position || ''),
      departmentId: String(u.departmentId || ''),
      role: (u.role as UserRole) || 'user',
      status: u.status === 'inactive' ? 'inactive' : 'active',
      createdAt: String(u.createdAt),
      updatedAt: String(u.updatedAt),
    })
  );

  const projects = (
    conn.prepare('SELECT * FROM projects ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((p): ProjectRecord => ({
    projectId: String(p.projectId),
    projectCode: String(p.projectCode),
    name: String(p.name),
    fiscalYear: String(p.fiscalYear),
    planName: String(p.planName || ''),
    departmentId: String(p.departmentId),
    responsibleUserId: String(p.responsibleUserId || ''),
    responsibleName: String(p.responsibleName || ''),
    coResponsible: String(p.coResponsible || ''),
    rationale: String(p.rationale || ''),
    objectives: String(p.objectives || ''),
    quantitativeTarget: String(p.quantitativeTarget || ''),
    qualitativeTarget: String(p.qualitativeTarget || ''),
    targetGroup: String(p.targetGroup || ''),
    location: String(p.location || ''),
    startDate: String(p.startDate),
    endDate: String(p.endDate),
    budget: Number(p.budget || 0),
    budgetSource: String(p.budgetSource || ''),
    kpi: String(p.kpi || ''),
    expectedOutcome: String(p.expectedOutcome || ''),
    status: String(p.status || 'กำลังดำเนินงาน'),
    progressPercent: Number(p.progressPercent || 0),
    notes: String(p.notes || ''),
    approvalStatus: (p.approvalStatus as ProjectRecord['approvalStatus']) || 'รอตรวจสอบ',
    reviewComment: String(p.reviewComment || ''),
    reviewedBy: String(p.reviewedBy || ''),
    reviewedAt: String(p.reviewedAt || ''),
    createdAt: String(p.createdAt),
    updatedAt: String(p.updatedAt),
    createdBy: String(p.createdBy || ''),
    updatedBy: String(p.updatedBy || ''),
  }));

  const activities = (
    conn.prepare('SELECT * FROM activities ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((a): ActivityRecord => ({
    activityId: String(a.activityId),
    projectId: String(a.projectId),
    activityCode: String(a.activityCode || ''),
    name: String(a.name),
    description: String(a.description || ''),
    responsibleName: String(a.responsibleName || ''),
    startDate: String(a.startDate),
    endDate: String(a.endDate),
    budget: Number(a.budget || 0),
    result: String(a.result || ''),
    progressPercent: Number(a.progressPercent || 0),
    status: String(a.status || 'กำลังดำเนินงาน'),
    notes: String(a.notes || ''),
    createdAt: String(a.createdAt),
    updatedAt: String(a.updatedAt),
  }));

  const expenses = (
    conn.prepare('SELECT * FROM expenses ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((e): ExpenseRecord => ({
    expenseId: String(e.expenseId),
    projectId: String(e.projectId),
    activityId: String(e.activityId || ''),
    itemNo: String(e.itemNo || ''),
    date: String(e.date),
    description: String(e.description),
    category: String(e.category),
    amount: Number(e.amount || 0),
    docNo: String(e.docNo || ''),
    requester: String(e.requester || ''),
    status: (e.status as ExpenseRecord['status']) || 'เบิกจ่ายแล้ว',
    notes: String(e.notes || ''),
    attachmentFileId: String(e.attachmentFileId || ''),
    createdAt: String(e.createdAt),
    createdBy: String(e.createdBy || ''),
  }));

  const progress = (
    conn.prepare('SELECT * FROM progress ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((pr): ProgressRecord => ({
    progressId: String(pr.progressId),
    projectId: String(pr.projectId),
    activityId: String(pr.activityId || ''),
    activityName: String(pr.activityName || ''),
    reportDate: String(pr.reportDate),
    detail: String(pr.detail),
    achievement: String(pr.achievement || ''),
    problem: String(pr.problem || ''),
    solution: String(pr.solution || ''),
    progressPercent: Number(pr.progressPercent || 0),
    recordedBy: String(pr.recordedBy || ''),
    recordedByName: String(pr.recordedByName || ''),
    imageFileIds: safeParseJsonArray<string>(pr.imageFileIdsJson, []),
    attachmentFileIds: safeParseJsonArray<string>(pr.attachmentFileIdsJson, []),
    reviewComment: String(pr.reviewComment || ''),
    createdAt: String(pr.createdAt),
  }));

  const reports = (
    conn.prepare('SELECT * FROM reports ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((r): ReportRecord => ({
    reportId: String(r.reportId),
    projectId: String(r.projectId),
    title: String(r.title),
    docNumber: String(r.docNumber || ''),
    summary: String(r.summary || ''),
    kpiResult: String(r.kpiResult || ''),
    problems: String(r.problems || ''),
    recommendations: String(r.recommendations || ''),
    activityImageIds: safeParseJsonArray<string>(r.activityImageIdsJson, []),
    attachmentFileIds: safeParseJsonArray<string>(r.attachmentFileIdsJson, []),
    preparedBy: String(r.preparedBy || ''),
    approvedBy: String(r.approvedBy || ''),
    status: (r.status as ReportRecord['status']) || 'ฉบับร่าง',
    createdAt: String(r.createdAt),
    updatedAt: String(r.updatedAt),
  }));

  const files = (
    conn.prepare('SELECT * FROM files ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((f): FileRecord => ({
    fileId: String(f.fileId),
    projectId: String(f.projectId || ''),
    departmentId: String(f.departmentId || ''),
    fiscalYear: String(f.fiscalYear || ''),
    folderPath: String(f.folderPath || ''),
    originalName: String(f.originalName),
    mimeType: String(f.mimeType || 'application/octet-stream'),
    size: Number(f.size || 0),
    category: (f.category as FileRecord['category']) || 'document',
    uploadedBy: String(f.uploadedBy || ''),
    uploadedByName: String(f.uploadedByName || ''),
    driveFileId: String(f.driveFileId || ''),
    driveWebViewLink: String(f.driveWebViewLink || ''),
    driveFolderId: String(f.driveFolderId || ''),
    createdAt: String(f.createdAt),
  }));

  const logs = (
    conn.prepare('SELECT * FROM logs ORDER BY sortOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((l): LogRecord => ({
    logId: String(l.logId),
    timestamp: String(l.timestamp),
    userId: String(l.userId || ''),
    username: String(l.username || ''),
    userFullName: String(l.userFullName || ''),
    action: String(l.action),
    detail: String(l.detail || ''),
    recordId: String(l.recordId || ''),
  }));

  const projectStatuses = (
    conn.prepare('SELECT * FROM project_statuses ORDER BY itemOrder ASC, rowid ASC').all() as unknown as Record<string, unknown>[]
  ).map((ps): ProjectStatusRecord => ({
    statusId: String(ps.statusId),
    itemOrder: Number(ps.itemOrder || 1),
    fiscalYear: String(ps.fiscalYear || '2569'),
    linkedProjectId: String(ps.linkedProjectId || ''),
    linkedActivityId: String(ps.linkedActivityId || ''),
    subActivityName: String(ps.subActivityName || ''),
    subActivities: safeParseJsonArray<ProjectStatusSubActivity>(ps.subActivitiesJson, []),
    planProjectActivity: String(ps.planProjectActivity),
    unit: String(ps.unit || ''),
    target: String(ps.target || ''),
    budget: Number(ps.budget || 0),
    implementingUnit: String(ps.implementingUnit || ''),
    q1: Boolean(ps.q1),
    q2: Boolean(ps.q2),
    q3: Boolean(ps.q3),
    q4: Boolean(ps.q4),
    approvalDate: String(ps.approvalDate || ''),
    approvalStatus: (ps.approvalStatus as ProjectStatusApproval) || 'ยังไม่ขออนุมัติ',
    isLoan: Boolean(ps.isLoan),
    isProcurement: Boolean(ps.isProcurement),
    isHiredOperation: Boolean(ps.isHiredOperation),
    isActivityCompleted: Boolean(ps.isActivityCompleted),
    refundRemaining: Boolean(ps.refundRemaining),
    refundBudget: Boolean(ps.refundBudget),
    recordedInBpm: Boolean(ps.recordedInBpm),
    notes: String(ps.notes || ''),
    createdAt: String(ps.createdAt),
    updatedAt: String(ps.updatedAt),
    createdBy: String(ps.createdBy || ''),
    updatedBy: String(ps.updatedBy || ''),
  }));

  return {
    settings,
    users,
    departments,
    projects,
    activities,
    expenses,
    progress,
    reports,
    files,
    logs,
    projectStatuses,
  };
}

export function writeDbToSqlite(db: DatabaseSchema): void {
  const conn = getSqlite();
  conn.exec('BEGIN IMMEDIATE');
  try {
    conn.exec(`
      DELETE FROM project_statuses;
      DELETE FROM logs;
      DELETE FROM files;
      DELETE FROM reports;
      DELETE FROM progress;
      DELETE FROM expenses;
      DELETE FROM activities;
      DELETE FROM projects;
      DELETE FROM users;
      DELETE FROM departments;
      DELETE FROM settings;
    `);

    const s = db.settings;
    conn
      .prepare(
        `INSERT INTO settings (
          id, systemName, schoolName, address, affiliation, logoUrl, bannerUrl, executiveName,
          defaultFiscalYear, footerText, fiscalYearsJson, budgetTypesJson, expenseCategoriesJson,
          projectStatusesJson, adminPasswordHash, googleSheetId, googleSheetUrl, googleDriveFolderId,
          googleDriveFolderUrl, googleLastSyncedAt, googleDisconnected, projectStatusSheetUrl,
          projectStatusSheetSyncedAt, externalUpdateWebAppUrl, updatedAt
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        s.systemName,
        s.schoolName,
        s.address || '',
        s.affiliation || '',
        s.logoUrl || '',
        s.bannerUrl || '',
        s.executiveName || '',
        s.defaultFiscalYear || '2569',
        s.footerText || '',
        JSON.stringify(s.fiscalYears || []),
        JSON.stringify(s.budgetTypes || []),
        JSON.stringify(s.expenseCategories || []),
        JSON.stringify(s.projectStatuses || []),
        s.adminPasswordHash || '',
        s.googleSheetId || '',
        s.googleSheetUrl || '',
        s.googleDriveFolderId || '',
        s.googleDriveFolderUrl || '',
        s.googleLastSyncedAt || '',
        s.googleDisconnected ? 1 : 0,
        s.projectStatusSheetUrl || '',
        s.projectStatusSheetSyncedAt || '',
        s.externalUpdateWebAppUrl || '',
        s.updatedAt || nowIso()
      );

    const insertDept = conn.prepare(
      `INSERT INTO departments (departmentId, name, description, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const d of db.departments) {
      insertDept.run(d.departmentId, d.name, d.description || '', d.status || 'active', d.createdAt, d.updatedAt);
    }

    const insertUser = conn.prepare(
      `INSERT INTO users (userId, username, passwordHash, fullName, position, departmentId, role, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const u of db.users) {
      insertUser.run(
        u.userId,
        u.username,
        u.passwordHash || '',
        u.fullName,
        u.position || '',
        u.departmentId || '',
        u.role || 'user',
        u.status || 'active',
        u.createdAt,
        u.updatedAt
      );
    }

    const insertProject = conn.prepare(
      `INSERT INTO projects (
        projectId, projectCode, name, fiscalYear, planName, departmentId, responsibleUserId,
        responsibleName, coResponsible, rationale, objectives, quantitativeTarget, qualitativeTarget,
        targetGroup, location, startDate, endDate, budget, budgetSource, kpi, expectedOutcome,
        status, progressPercent, notes, approvalStatus, reviewComment, reviewedBy, reviewedAt,
        createdAt, updatedAt, createdBy, updatedBy, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.projects.forEach((p, idx) => {
      insertProject.run(
        p.projectId,
        p.projectCode,
        p.name,
        p.fiscalYear,
        p.planName || '',
        p.departmentId,
        p.responsibleUserId || '',
        p.responsibleName || '',
        p.coResponsible || '',
        p.rationale || '',
        p.objectives || '',
        p.quantitativeTarget || '',
        p.qualitativeTarget || '',
        p.targetGroup || '',
        p.location || '',
        p.startDate,
        p.endDate,
        Number(p.budget || 0),
        p.budgetSource || '',
        p.kpi || '',
        p.expectedOutcome || '',
        p.status || 'กำลังดำเนินงาน',
        Number(p.progressPercent || 0),
        p.notes || '',
        p.approvalStatus || 'รอตรวจสอบ',
        p.reviewComment || '',
        p.reviewedBy || '',
        p.reviewedAt || '',
        p.createdAt,
        p.updatedAt,
        p.createdBy || '',
        p.updatedBy || '',
        idx
      );
    });

    const projectIdSet = new Set(db.projects.map((p) => p.projectId));

    const insertAct = conn.prepare(
      `INSERT INTO activities (
        activityId, projectId, activityCode, name, description, responsibleName,
        startDate, endDate, budget, result, progressPercent, status, notes,
        createdAt, updatedAt, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.activities.forEach((a, idx) => {
      if (!projectIdSet.has(a.projectId)) return;
      insertAct.run(
        a.activityId,
        a.projectId,
        a.activityCode || '',
        a.name,
        a.description || '',
        a.responsibleName || '',
        a.startDate,
        a.endDate,
        Number(a.budget || 0),
        a.result || '',
        Number(a.progressPercent || 0),
        a.status || 'กำลังดำเนินงาน',
        a.notes || '',
        a.createdAt,
        a.updatedAt,
        idx
      );
    });

    const insertExp = conn.prepare(
      `INSERT INTO expenses (
        expenseId, projectId, activityId, itemNo, date, description, category,
        amount, docNo, requester, status, notes, attachmentFileId, createdAt, createdBy, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.expenses.forEach((e, idx) => {
      if (!projectIdSet.has(e.projectId)) return;
      insertExp.run(
        e.expenseId,
        e.projectId,
        e.activityId || '',
        e.itemNo || '',
        e.date,
        e.description,
        e.category,
        Number(e.amount || 0),
        e.docNo || '',
        e.requester || '',
        e.status || 'เบิกจ่ายแล้ว',
        e.notes || '',
        e.attachmentFileId || '',
        e.createdAt,
        e.createdBy || '',
        idx
      );
    });

    const insertProg = conn.prepare(
      `INSERT INTO progress (
        progressId, projectId, activityId, activityName, reportDate, detail, achievement,
        problem, solution, progressPercent, recordedBy, recordedByName, imageFileIdsJson,
        attachmentFileIdsJson, reviewComment, createdAt, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.progress.forEach((pr, idx) => {
      if (!projectIdSet.has(pr.projectId)) return;
      insertProg.run(
        pr.progressId,
        pr.projectId,
        pr.activityId || '',
        pr.activityName || '',
        pr.reportDate,
        pr.detail,
        pr.achievement || '',
        pr.problem || '',
        pr.solution || '',
        Number(pr.progressPercent || 0),
        pr.recordedBy || '',
        pr.recordedByName || '',
        JSON.stringify(pr.imageFileIds || []),
        JSON.stringify(pr.attachmentFileIds || []),
        pr.reviewComment || '',
        pr.createdAt,
        idx
      );
    });

    const insertRpt = conn.prepare(
      `INSERT INTO reports (
        reportId, projectId, title, docNumber, summary, kpiResult, problems, recommendations,
        activityImageIdsJson, attachmentFileIdsJson, preparedBy, approvedBy, status,
        createdAt, updatedAt, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.reports.forEach((r, idx) => {
      if (!projectIdSet.has(r.projectId)) return;
      insertRpt.run(
        r.reportId,
        r.projectId,
        r.title,
        r.docNumber || '',
        r.summary || '',
        r.kpiResult || '',
        r.problems || '',
        r.recommendations || '',
        JSON.stringify(r.activityImageIds || []),
        JSON.stringify(r.attachmentFileIds || []),
        r.preparedBy || '',
        r.approvedBy || '',
        r.status || 'ฉบับร่าง',
        r.createdAt,
        r.updatedAt,
        idx
      );
    });

    const insertFile = conn.prepare(
      `INSERT INTO files (
        fileId, projectId, departmentId, fiscalYear, folderPath, originalName, mimeType,
        size, category, uploadedBy, uploadedByName, driveFileId, driveWebViewLink,
        driveFolderId, createdAt, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.files.forEach((f, idx) => {
      insertFile.run(
        f.fileId,
        f.projectId || '',
        f.departmentId || '',
        f.fiscalYear || '',
        f.folderPath || '',
        f.originalName,
        f.mimeType || 'application/octet-stream',
        Number(f.size || 0),
        f.category || 'document',
        f.uploadedBy || '',
        f.uploadedByName || '',
        f.driveFileId || '',
        f.driveWebViewLink || '',
        f.driveFolderId || '',
        f.createdAt,
        idx
      );
    });

    const insertLog = conn.prepare(
      `INSERT INTO logs (logId, timestamp, userId, username, userFullName, action, detail, recordId, sortOrder)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.logs.slice(0, 5000).forEach((l, idx) => {
      insertLog.run(
        l.logId,
        l.timestamp,
        l.userId || '',
        l.username || '',
        l.userFullName || '',
        l.action,
        l.detail || '',
        l.recordId || '',
        idx
      );
    });

    const insertStatus = conn.prepare(
      `INSERT INTO project_statuses (
        statusId, itemOrder, fiscalYear, linkedProjectId, linkedActivityId, subActivityName,
        subActivitiesJson, planProjectActivity, unit, target, budget, implementingUnit,
        q1, q2, q3, q4, approvalDate, approvalStatus, isLoan, isProcurement, isHiredOperation,
        isActivityCompleted, refundRemaining, refundBudget, recordedInBpm, notes,
        createdAt, updatedAt, createdBy, updatedBy
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ps of db.projectStatuses || []) {
      insertStatus.run(
        ps.statusId,
        Number(ps.itemOrder || 1),
        ps.fiscalYear || '2569',
        ps.linkedProjectId || '',
        ps.linkedActivityId || '',
        ps.subActivityName || '',
        JSON.stringify(ps.subActivities || []),
        ps.planProjectActivity,
        ps.unit || '',
        ps.target || '',
        Number(ps.budget || 0),
        ps.implementingUnit || '',
        ps.q1 ? 1 : 0,
        ps.q2 ? 1 : 0,
        ps.q3 ? 1 : 0,
        ps.q4 ? 1 : 0,
        ps.approvalDate || '',
        ps.approvalStatus || 'ยังไม่ขออนุมัติ',
        ps.isLoan ? 1 : 0,
        ps.isProcurement ? 1 : 0,
        ps.isHiredOperation ? 1 : 0,
        ps.isActivityCompleted ? 1 : 0,
        ps.refundRemaining ? 1 : 0,
        ps.refundBudget ? 1 : 0,
        ps.recordedInBpm ? 1 : 0,
        ps.notes || '',
        ps.createdAt,
        ps.updatedAt,
        ps.createdBy || '',
        ps.updatedBy || ''
      );
    }

    conn.exec('COMMIT');
  } catch (err) {
    try {
      conn.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}

// ============================================================================
// FILE BLOB PERSISTENCE (SQLite + Disk + Optional KV)
// ============================================================================
export function saveFileBlob(fileId: string, buf: Buffer): void {
  const conn = getSqlite();
  conn
    .prepare('INSERT OR REPLACE INTO file_blobs (fileId, data) VALUES (?, ?)')
    .run(fileId, new Uint8Array(buf));
}

export function loadFileBlob(fileId: string): Buffer | null {
  const conn = getSqlite();
  const row = conn.prepare('SELECT data FROM file_blobs WHERE fileId = ?').get(fileId) as
    | { data?: Uint8Array }
    | undefined;
  if (!row?.data) return null;
  return Buffer.from(row.data);
}

export function deleteFileBlob(fileId: string): void {
  const conn = getSqlite();
  conn.prepare('DELETE FROM file_blobs WHERE fileId = ?').run(fileId);
}

// ============================================================================
// SESSION PERSISTENCE
// ============================================================================
export function loadSessionsFromSqlite(): void {
  const conn = getSqlite();
  const now = Date.now();
  conn.prepare('DELETE FROM sessions WHERE expiresAt <= ?').run(now);
  const rows = conn.prepare('SELECT token, userId, expiresAt FROM sessions WHERE expiresAt > ?').all(now) as unknown as SessionEntry[];
  sessionStore.clear();
  for (const s of rows) {
    sessionStore.set(s.token, s);
  }
}

export async function persistSessions(removedToken?: string): Promise<void> {
  const conn = getSqlite();
  const now = Date.now();
  const valid: SessionEntry[] = [];
  for (const [tok, entry] of sessionStore.entries()) {
    if (entry.expiresAt <= now || (removedToken && tok === removedToken)) {
      sessionStore.delete(tok);
    } else {
      valid.push(entry);
    }
  }
  conn.exec('BEGIN IMMEDIATE');
  try {
    conn.exec('DELETE FROM sessions');
    const stmt = conn.prepare('INSERT INTO sessions (token, userId, expiresAt) VALUES (?, ?, ?)');
    for (const s of valid) {
      stmt.run(s.token, s.userId, s.expiresAt);
    }
    conn.exec('COMMIT');
  } catch (err) {
    try {
      conn.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  if (HAS_KV) {
    await kvSetString(KV_SESSIONS_KEY, JSON.stringify(valid));
  }
}

// ============================================================================
// LOAD, SAVE & FULL DATABASE RESET
// ============================================================================
let kvWriteInFlight: Promise<void> | null = null;
let kvWritePendingSerialized: string | null = null;

function scheduleAsyncKvWrite(serialized: string): void {
  if (!HAS_KV) return;
  kvWritePendingSerialized = serialized;
  if (kvWriteInFlight) return;

  kvWriteInFlight = (async () => {
    try {
      while (kvWritePendingSerialized !== null) {
        const payload = kvWritePendingSerialized;
        kvWritePendingSerialized = null;
        await kvSetString(KV_DB_KEY, payload);
      }
    } finally {
      kvWriteInFlight = null;
      if (kvWritePendingSerialized !== null) {
        const nextPayload = kvWritePendingSerialized;
        kvWritePendingSerialized = null;
        scheduleAsyncKvWrite(nextPayload);
      }
    }
  })();
}

export function loadDb(): DatabaseSchema {
  if (cachedDb) return cachedDb;
  const conn = getSqlite();
  let db = readDbFromSqlite(conn);
  if (!db) {
    db = createDefaultDb();
    writeDbToSqlite(db);
  }
  cachedDb = db;
  return db;
}

export async function persistDb(
  db: DatabaseSchema,
  options?: { skipTimestampUpdate?: boolean }
): Promise<void> {
  if (!options?.skipTimestampUpdate) {
    db.settings.updatedAt = nowIso();
  }
  cachedDb = db;
  bumpDbVersion();
  writeDbToSqlite(db);

  if (HAS_KV) {
    const serialized = JSON.stringify(db);
    if (IS_VERCEL) {
      await kvSetString(KV_DB_KEY, serialized);
    } else {
      scheduleAsyncKvWrite(serialized);
    }
  }
}

function clearDirectoryContents(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, entry);
    fs.rmSync(full, { recursive: true, force: true });
  }
}

export async function resetDatabaseToCleanState(): Promise<DatabaseSchema> {
  ensureDirectories();

  // Remove legacy JSON files from the previous architecture
  for (const legacyFile of [LEGACY_DB_JSON_FILE, LEGACY_SESSIONS_JSON_FILE]) {
    if (fs.existsSync(legacyFile)) {
      try {
        fs.unlinkSync(legacyFile);
      } catch {
        // ignore
      }
    }
  }

  // Clear local file storage & caches
  clearDirectoryContents(DRIVE_ROOT);
  clearDirectoryContents(DRIVE_VIEW_CACHE_DIR);

  const conn = getSqlite();
  conn.exec('DELETE FROM file_blobs; DELETE FROM sessions;');
  sessionStore.clear();
  revokedTokens.clear();

  const freshDb = createDefaultDb();
  writeDbToSqlite(freshDb);
  cachedDb = freshDb;
  bumpDbVersion();

  if (HAS_KV) {
    await kvSetString(KV_DB_KEY, JSON.stringify(freshDb));
    await kvSetString(KV_SESSIONS_KEY, '[]');
  }

  return freshDb;
}

export async function deleteStoredFileArtifacts(file: FileRecord): Promise<void> {
  try {
    const absPath = safeResolveDrivePath(file.folderPath, `${file.fileId}_${file.originalName}`);
    if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
  } catch {
    // ignore
  }
  try {
    deleteFileBlob(file.fileId);
  } catch {
    // ignore
  }
  if (HAS_KV) {
    await kvDelKey(`${KV_FILE_PREFIX}${file.fileId}`);
  }
}

export async function syncDbFromKv(force = false): Promise<void> {
  if (!HAS_KV) return;
  const now = Date.now();
  if (!force && cachedDb && (!IS_VERCEL || now - lastKvSyncAt < 2500)) {
    return;
  }
  lastKvSyncAt = now;
  const remoteDbRaw = await kvGetString(KV_DB_KEY);
  if (remoteDbRaw) {
    try {
      const parsed = JSON.parse(remoteDbRaw) as DatabaseSchema;
      if (!Array.isArray(parsed.projectStatuses)) parsed.projectStatuses = [];
      cachedDb = parsed;
      bumpDbVersion();
      writeDbToSqlite(parsed);
    } catch {
      // ignore malformed remote json
    }
  }
}

export async function initStorage(): Promise<void> {
  if (!storageInitPromise) {
    storageInitPromise = (async () => {
      ensureDirectories();

      // If legacy db.json exists from the old system and SQLite is not yet initialized,
      // remove legacy db.json so the redesigned SQLite system starts cleanly reset.
      if (fs.existsSync(LEGACY_DB_JSON_FILE)) {
        try {
          fs.unlinkSync(LEGACY_DB_JSON_FILE);
        } catch {
          // ignore
        }
      }
      if (fs.existsSync(LEGACY_SESSIONS_JSON_FILE)) {
        try {
          fs.unlinkSync(LEGACY_SESSIONS_JSON_FILE);
        } catch {
          // ignore
        }
      }

      loadSessionsFromSqlite();

      let db: DatabaseSchema;
      if (HAS_KV) {
        const remoteDbRaw = await kvGetString(KV_DB_KEY);
        if (remoteDbRaw) {
          try {
            const parsed = JSON.parse(remoteDbRaw) as DatabaseSchema;
            if (!Array.isArray(parsed.projectStatuses)) parsed.projectStatuses = [];
            writeDbToSqlite(parsed);
            cachedDb = parsed;
            db = parsed;
          } catch {
            db = loadDb();
          }
        } else {
          db = loadDb();
          await kvSetString(KV_DB_KEY, JSON.stringify(db));
        }

        const remoteSessionsRaw = await kvGetString(KV_SESSIONS_KEY);
        if (remoteSessionsRaw) {
          try {
            const arr = JSON.parse(remoteSessionsRaw) as SessionEntry[];
            const now = Date.now();
            for (const s of arr) {
              if (s && s.token && s.expiresAt > now) {
                sessionStore.set(s.token, s);
              }
            }
          } catch {
            // ignore
          }
        }
      } else {
        db = loadDb();
      }

      cachedDb = db;
      storageReady = true;
    })();
  }
  await storageInitPromise;
}
