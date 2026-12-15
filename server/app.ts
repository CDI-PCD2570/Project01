import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import JSZip from 'jszip';
import multer from 'multer';
import type {
  ActivityRecord,
  ApprovalStatus,
  DashboardData,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  LogRecord,
  ProgressRecord,
  ProjectRecord,
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
  PublicSettings,
  ReportRecord,
  UserRecord,
  UserRole,
} from '../src/types.ts';
import { APPS_SCRIPT_TEMPLATE } from './googleAppsScriptTemplate.ts';
import {
  DEFAULT_GOOGLE_SHEET_ID,
  createDatabaseSpreadsheet,
  downloadFileFromDrive,
  ensureDriveFolder,
  ensureProjectDriveHierarchy,
  findExistingAppRootFolder,
  findExistingAppSpreadsheet,
  gasDownloadFile,
  gasImport,
  gasInspect,
  gasProvision,
  gasSync,
  gasTrashFile,
  gasUploadFile,
  getServerGoogleSyncMode,
  getServiceAccountAccessToken,
  inspectSpreadsheetHasData,
  readDatabaseFromSheets,
  shareDriveFileWithEmail,
  syncDatabaseToSheets,
  trashDriveFile,
  uploadFileToDrive,
  verifyDriveFolder,
  verifySpreadsheet,
} from './googleWorkspace.ts';
import type { SyncableDbView } from './googleWorkspace.ts';
import {
  fetchCsvFromGoogleSheetUrl,
  parseGoogleSheetLocation,
  parseProjectStatusCsv,
} from './projectStatusSheet.ts';

dotenv.config();

// ============================================================================
// CONFIGURATION (Server-side only — never sent to client)
// ============================================================================
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);

function getEnvAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || '').trim();
}
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const KV_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const KV_TOKEN = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const HAS_KV = Boolean(KV_URL && KV_TOKEN);
const KV_DB_KEY = 'pms:db:v1';
const KV_SESSIONS_KEY = 'pms:sessions:v1';
const KV_FILE_PREFIX = 'pms:file:v1:';
const KV_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2MB per file for optional KV mirroring

export const DATA_DIR = IS_VERCEL ? path.resolve('/tmp', 'pms_data') : path.resolve(ROOT_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const DRIVE_ROOT = path.resolve(DATA_DIR, 'drive_storage');
const TEMP_UPLOAD_DIR = path.resolve(DATA_DIR, 'tmp_uploads');
const TEMP_BACKUP_DIR = path.resolve(DATA_DIR, 'tmp_backups');

// ============================================================================
// INTERNAL TYPES & DATABASE SCHEMA
// ============================================================================
interface InternalUser extends UserRecord {
  passwordHash: string;
}

interface InternalSettings {
  systemName: string;
  schoolName: string;
  address: string;
  affiliation: string;
  logoUrl: string;
  bannerUrl: string;
  executiveName: string;
  defaultFiscalYear: string;
  footerText: string;
  fiscalYears: string[];
  budgetTypes: string[];
  expenseCategories: string[];
  projectStatuses: string[];
  adminPasswordHash: string;
  googleSheetId?: string;
  googleSheetUrl?: string;
  googleDriveFolderId?: string;
  googleDriveFolderUrl?: string;
  googleLastSyncedAt?: string;
  googleDisconnected?: boolean;
  projectStatusSheetUrl?: string;
  projectStatusSheetSyncedAt?: string;
  externalUpdateWebAppUrl?: string;
  updatedAt: string;
}

interface DatabaseSchema {
  settings: InternalSettings;
  users: InternalUser[];
  departments: DepartmentRecord[];
  projects: ProjectRecord[];
  activities: ActivityRecord[];
  expenses: ExpenseRecord[];
  progress: ProgressRecord[];
  reports: ReportRecord[];
  files: FileRecord[];
  logs: LogRecord[];
  projectStatuses: ProjectStatusRecord[];
}

interface SessionEntry {
  token: string;
  userId: string;
  expiresAt: number;
}

interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
  authToken?: string;
  isAdmin?: boolean;
}

const PUBLIC_GUEST_ACTOR: UserRecord = {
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

const PROTECTED_ACCESS_ACTOR: UserRecord = {
  userId: 'PROTECTED-ACCESS',
  username: 'manager',
  fullName: 'ผู้มีสิทธิ์จัดการระบบ',
  position: 'เจ้าหน้าที่จัดการระบบ',
  departmentId: '',
  departmentName: 'ทุกกลุ่มงาน',
  role: 'admin',
  status: 'active',
  createdAt: '',
  updatedAt: '',
};

const DEFAULT_SECTION_PASSCODE_HASH =
  'pms2569accesssalt:4206604d5063d852471d8f0d38e2b75681bfc967523393d6da9b2ab61e1d8bed64cc18cad516d72f6d81fb93d92a11adc58038d28f9ec8bf7b3506bbb7fa0a5e';
const unlockAttemptTracker = new Map<string, { fails: number; blockedUntil: number }>();
const revokedTokens = new Map<string, number>();

// ============================================================================
// UTILITY FUNCTIONS & CRYPTO HELPERS
// ============================================================================
export function ensureDirectories(): void {
  for (const dir of [DATA_DIR, DRIVE_ROOT, TEMP_UPLOAD_DIR, TEMP_BACKUP_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
}

function scryptAsync(plain: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(plain, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

async function hashPasswordAsync(plain: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(plain, salt)).toString('hex');
  return `${salt}:${derived}`;
}

async function verifyPasswordHashAsync(plain: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = await scryptAsync(plain, salt);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function sanitizeSegment(name: string, fallback: string): string {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '_')
    .trim();
  return cleaned.slice(0, 80) || fallback;
}

function safeResolveDrivePath(relativeFolderPath: string, fileName: string): string {
  const parts = relativeFolderPath
    .split('/')
    .map((p) => sanitizeSegment(p, 'folder'))
    .filter(Boolean);
  const safeFile = sanitizeSegment(fileName, 'file');
  const targetDir = path.resolve(DRIVE_ROOT, ...parts);
  if (!targetDir.startsWith(DRIVE_ROOT + path.sep) && targetDir !== DRIVE_ROOT) {
    throw new Error('Invalid folder path');
  }
  const targetFile = path.resolve(targetDir, safeFile);
  if (!targetFile.startsWith(DRIVE_ROOT + path.sep)) {
    throw new Error('Invalid file path');
  }
  return targetFile;
}

function nowIso(): string {
  return new Date().toISOString();
}

function csvEscape(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv<T extends Record<string, unknown>>(rows: T[], columns: { key: keyof T; label: string }[]): string {
  const header = columns.map((c) => csvEscape(c.label)).join(',');
  const lines = rows.map((row) => columns.map((c) => csvEscape(row[c.key])).join(','));
  return '\uFEFF' + [header, ...lines].join('\r\n');
}

// ============================================================================
// OPTIONAL UPSTASH / VERCEL KV REST PERSISTENCE (For Vercel Serverless)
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

async function kvGetString(key: string): Promise<string | null> {
  const result = await kvCommand<unknown>(['GET', key]);
  return typeof result === 'string' ? result : null;
}

async function kvSetString(key: string, value: string): Promise<void> {
  await kvCommand(['SET', key, value]);
}

async function kvDelKey(key: string): Promise<void> {
  await kvCommand(['DEL', key]);
}

// ============================================================================
// SIGNED SESSION TOKENS (Cross-instance verification on Serverless)
// ============================================================================
function createSignedToken(userId: string, ttlMs: number): string {
  const payload = Buffer.from(
    JSON.stringify({
      sid: crypto.randomBytes(16).toString('hex'),
      uid: userId,
      exp: Date.now() + ttlMs,
    }),
    'utf-8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedToken(token: string): { sid: string; uid: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      sid?: string;
      uid?: string;
      exp?: number;
    };
    if (!parsed.sid || !parsed.uid || !parsed.exp || parsed.exp <= Date.now()) return null;
    return { sid: parsed.sid, uid: parsed.uid, exp: parsed.exp };
  } catch {
    return null;
  }
}

// ============================================================================
// DATABASE INITIALIZATION & PERSISTENCE
// ============================================================================
function createDefaultDb(): DatabaseSchema {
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
      googleSheetId: isLikelyGoogleId(process.env.SHEET_ID)
        ? (process.env.SHEET_ID || '').trim()
        : DEFAULT_GOOGLE_SHEET_ID,
      googleSheetUrl: isLikelyGoogleId(process.env.SHEET_ID)
        ? `https://docs.google.com/spreadsheets/d/${(process.env.SHEET_ID || '').trim()}/edit`
        : `https://docs.google.com/spreadsheets/d/${DEFAULT_GOOGLE_SHEET_ID}/edit`,
      googleDriveFolderId: isLikelyGoogleId(process.env.FOLDER_ID) ? (process.env.FOLDER_ID || '').trim() : '',
      googleDriveFolderUrl: isLikelyGoogleId(process.env.FOLDER_ID)
        ? `https://drive.google.com/drive/folders/${(process.env.FOLDER_ID || '').trim()}`
        : '',
      googleLastSyncedAt: '',
      googleDisconnected: false,
      projectStatusSheetUrl: '',
      projectStatusSheetSyncedAt: '',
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

let cachedDb: DatabaseSchema | null = null;
let cachedDbMtimeMs = -1;
let lastStatCheckAt = 0;
let lastKvSyncAt = 0;
let dbVersion = 1;
const sessionStore = new Map<string, SessionEntry>();
let storageInitPromise: Promise<void> | null = null;
let storageReady = false;

// Coalesced non-blocking disk & KV persistence queue for zero-delay mutations
let diskWriteInFlight: Promise<void> | null = null;
let diskWritePendingDb: DatabaseSchema | null = null;
let kvWriteInFlight: Promise<void> | null = null;
let kvWritePendingSerialized: string | null = null;

// Per-dbVersion memoized computed data & pre-serialized/pre-gzipped HTTP response cache
let enrichedCacheVersion = -1;
let enrichedCacheTodayMs = -1;
let enrichedProjectsCache: ProjectRecord[] = [];
let enrichedProjectsMapCache = new Map<string, ProjectRecord>();
let responseCacheVersion = -1;
const responsePayloadCache = new Map<string, { raw: string; gz?: Buffer; br?: Buffer; etag: string }>();

function getTimeBucket(): number {
  return Math.floor(Date.now() / 60000);
}

function bumpDbVersion(): void {
  dbVersion += 1;
  if (responseCacheVersion !== dbVersion) {
    responsePayloadCache.clear();
    responseCacheVersion = dbVersion;
  }
}

function getMemoizedEnrichedProjects(db: DatabaseSchema): {
  list: ProjectRecord[];
  byId: Map<string, ProjectRecord>;
} {
  const todayMs = getLocalTodayMs();
  if (enrichedCacheVersion !== dbVersion || enrichedCacheTodayMs !== todayMs) {
    const list = computeAllProjectMetrics(db.projects, db);
    const byId = new Map<string, ProjectRecord>();
    for (const p of list) {
      byId.set(p.projectId, p);
    }
    enrichedProjectsCache = list;
    enrichedProjectsMapCache = byId;
    enrichedCacheVersion = dbVersion;
    enrichedCacheTodayMs = todayMs;
  }
  return { list: enrichedProjectsCache, byId: enrichedProjectsMapCache };
}

function computeStableEtag(db: DatabaseSchema | null, rawLength: number, timeBucket?: number): string {
  const rev = db ? getDbRevision(db) : `v${dbVersion}`;
  const seed = timeBucket !== undefined ? `${rev}:${timeBucket}` : rev;
  const hash = crypto.createHash('sha1').update(seed).digest('base64url').slice(0, 12);
  return `W/"${hash}-${rawLength}"`;
}

function sendCachedJson(
  req: Request,
  res: Response,
  cacheKey: string,
  computeBody: () => unknown,
  options?: { timeSensitive?: boolean }
): void {
  if (responseCacheVersion !== dbVersion) {
    responsePayloadCache.clear();
    responseCacheVersion = dbVersion;
  }
  const timeBucket = options?.timeSensitive ? getTimeBucket() : undefined;
  const effectiveKey = timeBucket !== undefined ? `${cacheKey}:tb=${timeBucket}` : cacheKey;
  let entry = responsePayloadCache.get(effectiveKey);
  if (!entry) {
    const raw = JSON.stringify(computeBody());
    const etag = computeStableEtag(cachedDb, raw.length, timeBucket);
    entry = { raw, etag };
    if (responsePayloadCache.size > 200) {
      const firstKey = responsePayloadCache.keys().next().value;
      if (firstKey) responsePayloadCache.delete(firstKey);
    }
    responsePayloadCache.set(effectiveKey, entry);
  }

  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch === entry.etag) {
    res.status(304).end();
    return;
  }

  res.setHeader('ETag', entry.etag);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (acceptEncoding.includes('br') && entry.raw.length >= 2048) {
    if (!entry.br) {
      entry.br = zlib.brotliCompressSync(entry.raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 3 },
      });
    }
    res.setHeader('Content-Encoding', 'br');
    res.setHeader('Vary', 'Accept-Encoding');
    res.send(entry.br);
    return;
  }
  if (acceptEncoding.includes('gzip') && entry.raw.length >= 2048) {
    if (!entry.gz) {
      entry.gz = zlib.gzipSync(entry.raw, { level: 1 });
    }
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.send(entry.gz);
    return;
  }
  res.send(entry.raw);
}

function writeDbLocal(db: DatabaseSchema): void {
  ensureDirectories();
  const tmpFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
  try {
    cachedDbMtimeMs = fs.statSync(DB_FILE).mtimeMs;
    lastStatCheckAt = Date.now();
  } catch {
    cachedDbMtimeMs = -1;
  }
}

function scheduleAsyncDiskWrite(db: DatabaseSchema): void {
  diskWritePendingDb = db;
  if (diskWriteInFlight) return;

  diskWriteInFlight = (async () => {
    while (diskWritePendingDb) {
      const target = diskWritePendingDb;
      diskWritePendingDb = null;
      try {
        ensureDirectories();
        const serialized = JSON.stringify(target);
        const tmpFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpFile, serialized, 'utf-8');
        await fs.promises.rename(tmpFile, DB_FILE);
        try {
          const stat = await fs.promises.stat(DB_FILE);
          cachedDbMtimeMs = stat.mtimeMs;
          lastStatCheckAt = Date.now();
        } catch {
          cachedDbMtimeMs = -1;
        }
      } catch {
        // fallback handled on next write
      }
    }
  })().finally(() => {
    diskWriteInFlight = null;
    if (diskWritePendingDb) {
      const next = diskWritePendingDb;
      diskWritePendingDb = null;
      scheduleAsyncDiskWrite(next);
    }
  });
}

function scheduleAsyncKvWrite(serialized: string): void {
  if (!HAS_KV) return;
  kvWritePendingSerialized = serialized;
  if (kvWriteInFlight) return;

  kvWriteInFlight = (async () => {
    while (kvWritePendingSerialized !== null) {
      const payload = kvWritePendingSerialized;
      kvWritePendingSerialized = null;
      await kvSetString(KV_DB_KEY, payload);
    }
  })().finally(() => {
    kvWriteInFlight = null;
    if (kvWritePendingSerialized !== null) {
      const next = kvWritePendingSerialized;
      kvWritePendingSerialized = null;
      scheduleAsyncKvWrite(next);
    }
  });
}

export function loadDb(): DatabaseSchema {
  if (!IS_VERCEL && cachedDb) {
    const now = Date.now();
    if (now - lastStatCheckAt < 2000) {
      return cachedDb;
    }
    lastStatCheckAt = now;
    try {
      const stat = fs.statSync(DB_FILE);
      if (cachedDbMtimeMs === stat.mtimeMs) {
        return cachedDb;
      }
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as DatabaseSchema;
      if (!Array.isArray(parsed.projectStatuses)) parsed.projectStatuses = [];
      cachedDb = parsed;
      cachedDbMtimeMs = stat.mtimeMs;
      bumpDbVersion();
      return parsed;
    } catch {
      return cachedDb;
    }
  }

  ensureDirectories();
  if (!fs.existsSync(DB_FILE)) {
    const fresh = createDefaultDb();
    writeDbLocal(fresh);
    cachedDb = fresh;
    bumpDbVersion();
    return fresh;
  }
  try {
    const stat = fs.statSync(DB_FILE);
    lastStatCheckAt = Date.now();
    if (cachedDb && cachedDbMtimeMs === stat.mtimeMs) {
      return cachedDb;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as DatabaseSchema;
    if (!Array.isArray(parsed.projectStatuses)) parsed.projectStatuses = [];
    cachedDb = parsed;
    cachedDbMtimeMs = stat.mtimeMs;
    bumpDbVersion();
    return parsed;
  } catch {
    if (cachedDb) return cachedDb;
    const fresh = createDefaultDb();
    writeDbLocal(fresh);
    cachedDb = fresh;
    bumpDbVersion();
    return fresh;
  }
}

function isLikelyGoogleId(id: string | undefined): boolean {
  const trimmed = String(id || '').trim();
  return /^[a-zA-Z0-9_-]{12,}$/.test(trimmed);
}

function getEffectiveGoogleSheetId(settings: InternalSettings): string {
  if (settings.googleDisconnected) return '';
  const stored = (settings.googleSheetId || '').trim();
  if (isLikelyGoogleId(stored)) return stored;
  const envVal = (process.env.SHEET_ID || '').trim();
  if (isLikelyGoogleId(envVal)) return envVal;
  return DEFAULT_GOOGLE_SHEET_ID;
}

function getEffectiveGoogleFolderId(settings: InternalSettings): string {
  if (settings.googleDisconnected) return '';
  const stored = (settings.googleDriveFolderId || '').trim();
  if (isLikelyGoogleId(stored)) return stored;
  const envVal = (process.env.FOLDER_ID || '').trim();
  return isLikelyGoogleId(envVal) ? envVal : '';
}

function getGoogleShareEmail(): string {
  return (process.env.GOOGLE_SHARE_EMAIL || '').trim();
}

const REMOVED_DEFAULT_ASSETS = new Set([
  '/src/assets/images/gov_emblem_logo_1796219211606.jpg',
  '/src/assets/images/gov_school_banner_1796219210864.jpg',
]);

function sanitizeAssetUrl(url: string | undefined): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  if (REMOVED_DEFAULT_ASSETS.has(trimmed)) {
    const diskPath = path.join(ROOT_DIR, trimmed.replace(/^\/+/, ''));
    if (!fs.existsSync(diskPath)) return '';
  }
  return trimmed;
}

function buildSyncableDbView(db: DatabaseSchema): SyncableDbView {
  return {
    settings: {
      systemName: db.settings.systemName,
      schoolName: db.settings.schoolName,
      address: db.settings.address,
      affiliation: db.settings.affiliation,
      logoUrl: sanitizeAssetUrl(db.settings.logoUrl),
      bannerUrl: sanitizeAssetUrl(db.settings.bannerUrl),
      executiveName: db.settings.executiveName,
      defaultFiscalYear: db.settings.defaultFiscalYear,
      footerText: db.settings.footerText,
      fiscalYears: db.settings.fiscalYears,
      budgetTypes: db.settings.budgetTypes,
      expenseCategories: db.settings.expenseCategories,
      projectStatuses: db.settings.projectStatuses,
      googleSheetId: getEffectiveGoogleSheetId(db.settings),
      googleDriveFolderId: getEffectiveGoogleFolderId(db.settings),
      projectStatusSheetUrl: db.settings.projectStatusSheetUrl || '',
      projectStatusSheetSyncedAt: db.settings.projectStatusSheetSyncedAt || '',
      updatedAt: db.settings.updatedAt,
    },
    users: db.users.map((u) => sanitizeUser(u, db.departments)),
    departments: db.departments,
    projects: getMemoizedEnrichedProjects(db).list,
    activities: db.activities,
    expenses: db.expenses,
    progress: db.progress,
    reports: db.reports,
    files: db.files,
    logs: db.logs,
    projectStatuses: db.projectStatuses || [],
  };
}

async function ensureServiceAccountTargets(
  saToken: string,
  db: DatabaseSchema,
  options?: { forceCreate?: boolean; manualFolderId?: string; manualSheetId?: string }
): Promise<{
  folderId: string;
  folderUrl: string;
  sheetId: string;
  sheetUrl: string;
  createdFolder: boolean;
  createdSheet: boolean;
}> {
  let createdFolder = false;
  let createdSheet = false;
  const shareEmail = getGoogleShareEmail();

  const manualFolderId = String(options?.manualFolderId || '').trim();
  const existingFolderId = !options?.forceCreate ? getEffectiveGoogleFolderId(db.settings) : '';
  let folderId = '';
  let folderUrl = db.settings.googleDriveFolderUrl || '';

  if (manualFolderId) {
    const verified = await verifyDriveFolder(saToken, manualFolderId);
    folderId = verified.id;
    folderUrl = verified.webViewLink;
  } else if (existingFolderId) {
    try {
      const verified = await verifyDriveFolder(saToken, existingFolderId);
      folderId = verified.id;
      folderUrl = verified.webViewLink;
    } catch {
      // Stale folder ID: rediscover or recreate
    }
  }

  if (!folderId) {
    const rootName = `ระบบบริหารจัดการโครงการ - ${db.settings.schoolName || 'หน่วยงาน'}`;
    const discoveredFolder = !options?.forceCreate ? await findExistingAppRootFolder(saToken, rootName) : null;
    if (discoveredFolder) {
      folderId = discoveredFolder.id;
      folderUrl = discoveredFolder.webViewLink;
    } else {
      const folder = await ensureDriveFolder(saToken, rootName, undefined, { pmsAppRoot: 'true' });
      folderId = folder.id;
      folderUrl = folder.webViewLink;
      createdFolder = true;
      if (shareEmail) {
        await shareDriveFileWithEmail(saToken, folderId, shareEmail);
      }
    }
  }

  const manualSheetId = String(options?.manualSheetId || '').trim();
  const existingSheetId = !options?.forceCreate ? getEffectiveGoogleSheetId(db.settings) : '';
  let sheetId = '';
  let sheetUrl = db.settings.googleSheetUrl || '';

  if (manualSheetId) {
    const verified = await verifySpreadsheet(saToken, manualSheetId);
    sheetId = verified.spreadsheetId;
    sheetUrl = verified.spreadsheetUrl;
  } else if (existingSheetId) {
    try {
      const verified = await verifySpreadsheet(saToken, existingSheetId);
      sheetId = verified.spreadsheetId;
      sheetUrl = verified.spreadsheetUrl;
    } catch {
      // Stale sheet ID: rediscover or recreate
    }
  }

  if (!sheetId && !options?.forceCreate) {
    const discoveredSheet = await findExistingAppSpreadsheet(saToken, folderId);
    if (discoveredSheet) {
      sheetId = discoveredSheet.spreadsheetId;
      sheetUrl = discoveredSheet.spreadsheetUrl;
    }
  }

  if (!sheetId) {
    const sheetTitle = `ฐานข้อมูล_${db.settings.systemName || 'ระบบบริหารจัดการโครงการ'}_${db.settings.schoolName || ''}`;
    const created = await createDatabaseSpreadsheet(saToken, sheetTitle, folderId);
    sheetId = created.spreadsheetId;
    sheetUrl = created.spreadsheetUrl;
    createdSheet = true;
    if (shareEmail) {
      await shareDriveFileWithEmail(saToken, sheetId, shareEmail);
    }
  }

  return { folderId, folderUrl, sheetId, sheetUrl, createdFolder, createdSheet };
}

async function syncDbSnapshotToGoogleServer(snapshotView: SyncableDbView, targetDb?: DatabaseSchema): Promise<boolean> {
  const checkDb = targetDb || loadDb();
  if (checkDb.settings.googleDisconnected) return true;
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') return true;
  // Never overwrite a populated remote Google Sheet with an unseeded default template
  const isUnseededDefault =
    snapshotView.projects.length === 0 &&
    snapshotView.activities.length === 0 &&
    snapshotView.expenses.length === 0 &&
    (snapshotView.projectStatuses || []).length === 0 &&
    snapshotView.settings.schoolName === 'โรงเรียนตัวอย่างราชการไทย' &&
    !snapshotView.settings.googleSheetId;
  if (isUnseededDefault) return true;

  try {
    let sheetId = '';
    let sheetUrl = '';
    let folderId = '';
    let folderUrl = '';
    let syncedAt = '';

    if (mode === 'apps-script') {
      const synced = await gasSync(snapshotView);
      sheetId = synced.sheetId || '';
      sheetUrl = synced.sheetUrl || '';
      folderId = synced.folderId || '';
      folderUrl = synced.folderUrl || '';
      syncedAt = nowIso();
    } else if (mode === 'service-account') {
      const saToken = await getServiceAccountAccessToken();
      let targetSheetId = getEffectiveGoogleSheetId(checkDb.settings);
      if (!targetSheetId) {
        const targets = await ensureServiceAccountTargets(saToken, checkDb);
        targetSheetId = targets.sheetId;
        sheetId = targets.sheetId;
        sheetUrl = targets.sheetUrl;
        folderId = targets.folderId;
        folderUrl = targets.folderUrl;
      }
      if (targetSheetId) {
        await syncDatabaseToSheets(saToken, targetSheetId, snapshotView);
        syncedAt = nowIso();
      }
    }

    if (syncedAt) {
      const liveDb = targetDb || loadDb();
      if (sheetId) liveDb.settings.googleSheetId = sheetId;
      if (sheetUrl) liveDb.settings.googleSheetUrl = sheetUrl;
      if (folderId) liveDb.settings.googleDriveFolderId = folderId;
      if (folderUrl) liveDb.settings.googleDriveFolderUrl = folderUrl;
      liveDb.settings.googleLastSyncedAt = syncedAt;
      cachedDb = liveDb;
      bumpDbVersion();
      try {
        writeDbLocal(liveDb);
      } catch {
        scheduleAsyncDiskWrite(liveDb);
      }
      if (HAS_KV) {
        scheduleAsyncKvWrite(JSON.stringify(liveDb));
      }
    }
    return true;
  } catch (err) {
    // Do not fail primary save if Google sync encounters a temporary error
    console.error('[GoogleSync] Sync failed:', err);
    return false;
  }
}

async function syncDbToGoogleServer(db: DatabaseSchema): Promise<boolean> {
  return syncDbSnapshotToGoogleServer(buildSyncableDbView(db), db);
}

const realtimeSubscribers = new Set<Response>();
let realtimeWatcherTimer: ReturnType<typeof setInterval> | null = null;
let lastRemoteCheckAt = 0;
let activeRemotePullPromise: Promise<boolean> | null = null;
let activeGoogleSyncCount = 0;
let googleSyncPending = false;
let googleSyncWorker: Promise<void> | null = null;
let googleSyncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let immediateGoogleSyncQueue: Promise<void> = Promise.resolve();

async function drainPendingBackgroundGoogleSync(): Promise<void> {
  googleSyncPending = false;
  if (googleSyncDebounceTimer) {
    clearTimeout(googleSyncDebounceTimer);
    googleSyncDebounceTimer = null;
  }
  if (googleSyncWorker) {
    await googleSyncWorker;
  }
}

function flushBackgroundGoogleSync(): Promise<void> {
  if (googleSyncDebounceTimer) {
    clearTimeout(googleSyncDebounceTimer);
    googleSyncDebounceTimer = null;
  }
  if (googleSyncWorker) return googleSyncWorker;
  if (!googleSyncPending) return Promise.resolve();

  googleSyncWorker = (async () => {
    while (googleSyncPending) {
      googleSyncPending = false;
      const currentDb = loadDb();
      if (currentDb.settings.googleDisconnected || getServerGoogleSyncMode() === 'unconfigured') {
        break;
      }
      activeGoogleSyncCount += 1;
      try {
        await syncDbSnapshotToGoogleServer(buildSyncableDbView(currentDb));
        lastRemoteCheckAt = Date.now();
      } finally {
        activeGoogleSyncCount = Math.max(0, activeGoogleSyncCount - 1);
      }
    }
  })().finally(() => {
    googleSyncWorker = null;
  });

  return googleSyncWorker;
}

function scheduleBackgroundGoogleSync(delayMs = 40): void {
  googleSyncPending = true;
  if (googleSyncWorker) return;
  if (googleSyncDebounceTimer) clearTimeout(googleSyncDebounceTimer);
  googleSyncDebounceTimer = setTimeout(() => {
    googleSyncDebounceTimer = null;
    void flushBackgroundGoogleSync();
  }, delayMs);
}

function syncLatestDbToGoogleImmediate(): Promise<boolean> {
  const run = immediateGoogleSyncQueue.then(async () => {
    await drainPendingBackgroundGoogleSync();
    const latestDb = loadDb();
    if (latestDb.settings.googleDisconnected || getServerGoogleSyncMode() === 'unconfigured') {
      return true;
    }
    activeGoogleSyncCount += 1;
    try {
      const ok = await syncDbToGoogleServer(latestDb);
      lastRemoteCheckAt = Date.now();
      if (!ok) {
        scheduleBackgroundGoogleSync(2000);
      }
      return ok;
    } finally {
      activeGoogleSyncCount = Math.max(0, activeGoogleSyncCount - 1);
    }
  });
  immediateGoogleSyncQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function getDbRevision(db: DatabaseSchema): string {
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

function broadcastRealtimeUpdate(db: DatabaseSchema, source: 'local' | 'remote'): void {
  if (realtimeSubscribers.size === 0) return;
  const payload = JSON.stringify({
    revision: getDbRevision(db),
    updatedAt: db.settings.updatedAt,
    googleLastSyncedAt: db.settings.googleLastSyncedAt || '',
    source,
  });
  for (const res of Array.from(realtimeSubscribers)) {
    try {
      res.write(`event: db:updated\ndata: ${payload}\n\n`);
    } catch {
      realtimeSubscribers.delete(res);
    }
  }
}

async function pullLatestFromGoogleIfStale(options?: { maxAgeMs?: number; force?: boolean }): Promise<boolean> {
  const mode = getServerGoogleSyncMode();
  const currentDb = loadDb();
  if (mode === 'unconfigured' || currentDb.settings.googleDisconnected) return false;
  if (activeGoogleSyncCount > 0 || googleSyncPending) return false;

  const maxAgeMs = options?.maxAgeMs ?? 3500;
  if (!options?.force && Date.now() - lastRemoteCheckAt < maxAgeMs) {
    return false;
  }
  if (activeRemotePullPromise) {
    return activeRemotePullPromise;
  }

  activeRemotePullPromise = (async () => {
    try {
      lastRemoteCheckAt = Date.now();
      const db = loadDb();
      if (db.settings.googleDisconnected || activeGoogleSyncCount > 0 || googleSyncPending) return false;

      const localLooksFresh =
        db.projects.length === 0 &&
        db.activities.length === 0 &&
        db.expenses.length === 0 &&
        (db.projectStatuses || []).length === 0 &&
        db.settings.schoolName === 'โรงเรียนตัวอย่างราชการไทย';
      const localUpdatedMs = Date.parse(db.settings.updatedAt || '');

      if (mode === 'apps-script') {
        const targetSheetId = getEffectiveGoogleSheetId(db.settings);
        const targetFolderId = getEffectiveGoogleFolderId(db.settings);
        const info = await gasInspect(targetSheetId, targetFolderId);
        const remoteMs = Date.parse(info.remoteUpdatedAt || '');
        const remoteIsNewer =
          Boolean(info.remoteUpdatedAt) &&
          !Number.isNaN(remoteMs) &&
          (Number.isNaN(localUpdatedMs) || remoteMs > localUpdatedMs + 50);

        if (remoteIsNewer || (localLooksFresh && (info.hasProjects || info.hasProjectStatuses || info.hasCustomSettings))) {
          const imported = await gasImport(targetSheetId, targetFolderId);
          applyImportedSheetToDb(
            db,
            imported.data,
            imported.sheetId,
            imported.sheetUrl,
            imported.folderId,
            imported.folderUrl,
            { preserveNonEmptyProjectStatuses: true }
          );
          if (info.remoteUpdatedAt) {
            db.settings.updatedAt = info.remoteUpdatedAt;
          }
          await saveDb(db, { skipAutoGoogleSync: true, skipTimestampUpdate: true, broadcast: false });
          warmStartupCache();
          broadcastRealtimeUpdate(db, 'remote');
          return true;
        }

        if (info.sheetId && (!db.settings.googleSheetId || (localLooksFresh && !info.sheetSchoolName))) {
          db.settings.googleSheetId = info.sheetId;
          db.settings.googleSheetUrl = info.sheetUrl;
          db.settings.googleDriveFolderId = info.folderId;
          db.settings.googleDriveFolderUrl = info.folderUrl;
          if (!info.sheetSchoolName) {
            await syncDbToGoogleServer(db);
          } else {
            await saveDb(db, { skipAutoGoogleSync: true, skipTimestampUpdate: true, broadcast: false });
          }
        }
        return false;
      }

      if (mode === 'service-account') {
        const saToken = await getServiceAccountAccessToken();
        let sheetId = getEffectiveGoogleSheetId(db.settings);
        let sheetUrl = db.settings.googleSheetUrl || '';
        let folderId = getEffectiveGoogleFolderId(db.settings);
        let folderUrl = db.settings.googleDriveFolderUrl || '';

        if (!folderId) {
          const rootName = `ระบบบริหารจัดการโครงการ - ${db.settings.schoolName || 'หน่วยงาน'}`;
          const discoveredFolder = await findExistingAppRootFolder(saToken, rootName);
          if (discoveredFolder) {
            folderId = discoveredFolder.id;
            folderUrl = discoveredFolder.webViewLink;
          }
        }
        if (!sheetId) {
          const discoveredSheet = await findExistingAppSpreadsheet(saToken, folderId || undefined);
          if (discoveredSheet) {
            sheetId = discoveredSheet.spreadsheetId;
            sheetUrl = discoveredSheet.spreadsheetUrl;
          }
        }
        if (!sheetId) return false;

        const info = await inspectSpreadsheetHasData(saToken, sheetId);
        const remoteMs = Date.parse(info.remoteUpdatedAt || '');
        const remoteIsNewer =
          Boolean(info.remoteUpdatedAt) &&
          !Number.isNaN(remoteMs) &&
          (Number.isNaN(localUpdatedMs) || remoteMs > localUpdatedMs + 50);

        if (remoteIsNewer || (localLooksFresh && (info.hasProjects || info.hasProjectStatuses || info.hasCustomSettings))) {
          const imported = await readDatabaseFromSheets(saToken, sheetId);
          applyImportedSheetToDb(db, imported, sheetId, sheetUrl, folderId, folderUrl);
          if (info.remoteUpdatedAt) {
            db.settings.updatedAt = info.remoteUpdatedAt;
          }
          await saveDb(db, { skipAutoGoogleSync: true, skipTimestampUpdate: true, broadcast: false });
          warmStartupCache();
          broadcastRealtimeUpdate(db, 'remote');
          return true;
        }
      }
      return false;
    } catch {
      return false;
    } finally {
      activeRemotePullPromise = null;
    }
  })();

  return activeRemotePullPromise;
}

function ensureRealtimeWatcher(): void {
  if (IS_VERCEL || realtimeWatcherTimer || realtimeSubscribers.size === 0) return;
  realtimeWatcherTimer = setInterval(() => {
    if (realtimeSubscribers.size === 0) {
      if (realtimeWatcherTimer) {
        clearInterval(realtimeWatcherTimer);
        realtimeWatcherTimer = null;
      }
      return;
    }
    pullLatestFromGoogleIfStale({ maxAgeMs: 3500 }).catch(() => {
      // non-fatal background sync check
    });
  }, 4000);
}

async function saveDb(
  db: DatabaseSchema,
  options?: { skipAutoGoogleSync?: boolean; skipTimestampUpdate?: boolean; broadcast?: boolean }
): Promise<boolean> {
  if (!options?.skipTimestampUpdate) {
    db.settings.updatedAt = nowIso();
  }
  cachedDb = db;
  bumpDbVersion();

  writeDbLocal(db);
  if (HAS_KV) {
    await kvSetString(KV_DB_KEY, JSON.stringify(db));
  }

  let googleSynced = true;
  if (!options?.skipAutoGoogleSync && !db.settings.googleDisconnected && getServerGoogleSyncMode() !== 'unconfigured') {
    googleSynced = await syncLatestDbToGoogleImmediate();
  }

  if (options?.broadcast !== false) {
    broadcastRealtimeUpdate(loadDb(), 'local');
  }
  setImmediate(() => {
    warmStartupCache();
  });
  return googleSynced;
}

function loadSessionsLocal(): void {
  ensureDirectories();
  if (!fs.existsSync(SESSIONS_FILE)) return;
  try {
    const arr = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8')) as SessionEntry[];
    const now = Date.now();
    for (const s of arr) {
      if (s && s.token && s.expiresAt > now) {
        sessionStore.set(s.token, s);
      }
    }
  } catch {
    // ignore corrupt session file
  }
}

async function persistSessions(removedToken?: string): Promise<void> {
  ensureDirectories();
  const now = Date.now();
  const merged = new Map<string, SessionEntry>();
  if ((IS_VERCEL || sessionStore.size === 0) && fs.existsSync(SESSIONS_FILE)) {
    try {
      const diskArr = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8')) as SessionEntry[];
      for (const s of diskArr) {
        if (s && s.token && s.expiresAt > now && s.token !== removedToken) {
          merged.set(s.token, s);
        }
      }
    } catch {
      // ignore
    }
  }
  for (const s of sessionStore.values()) {
    if (s && s.token && s.expiresAt > now && s.token !== removedToken) {
      merged.set(s.token, s);
    } else if (s && (s.expiresAt <= now || s.token === removedToken)) {
      sessionStore.delete(s.token);
    }
  }
  const valid = Array.from(merged.values());
  const tmpFile = `${SESSIONS_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(valid), 'utf-8');
  fs.renameSync(tmpFile, SESSIONS_FILE);
  if (HAS_KV) {
    await kvSetString(KV_SESSIONS_KEY, JSON.stringify(valid));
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
      if (IS_VERCEL) {
        writeDbLocal(parsed);
      } else {
        scheduleAsyncDiskWrite(parsed);
      }
    } catch {
      // ignore malformed remote json
    }
  }
}

export async function initStorage(): Promise<void> {
  if (!storageInitPromise) {
    storageInitPromise = (async () => {
      ensureDirectories();
      loadSessionsLocal();

      let db: DatabaseSchema;
      if (HAS_KV) {
        const remoteDbRaw = await kvGetString(KV_DB_KEY);
        if (remoteDbRaw) {
          try {
            const parsed = JSON.parse(remoteDbRaw) as DatabaseSchema;
            if (!Array.isArray(parsed.projectStatuses)) parsed.projectStatuses = [];
            cachedDb = parsed;
            writeDbLocal(parsed);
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

      // Sync with Google Sheets: await initial pull if local DB is empty/unseeded or on serverless
      const mode = getServerGoogleSyncMode();
      if (mode !== 'unconfigured' && !db.settings.googleDisconnected) {
        const localEmptyOrDefault =
          db.projects.length === 0 &&
          db.activities.length === 0 &&
          db.expenses.length === 0 &&
          (db.projectStatuses || []).length === 0 &&
          db.settings.schoolName === 'โรงเรียนตัวอย่างราชการไทย';
        if (IS_VERCEL || localEmptyOrDefault) {
          await Promise.race([
            pullLatestFromGoogleIfStale({ force: true }),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 25000)),
          ]);
        } else {
          pullLatestFromGoogleIfStale({ force: true }).catch(() => {
            // non-fatal background sync
          });
        }
      }

      storageReady = true;
    })();
  }
  await storageInitPromise;
}

function cachePrebuiltJson(key: string, db: DatabaseSchema, payload: unknown, timeBucket?: number): void {
  const effectiveKey = timeBucket !== undefined ? `${key}:tb=${timeBucket}` : key;
  if (responsePayloadCache.has(effectiveKey)) return;
  const raw = JSON.stringify(payload);
  const gz = raw.length >= 2048 ? zlib.gzipSync(raw, { level: 1 }) : undefined;
  const br =
    raw.length >= 2048
      ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 3 } })
      : undefined;
  responsePayloadCache.set(effectiveKey, {
    raw,
    gz,
    br,
    etag: computeStableEtag(db, raw.length, timeBucket),
  });
}

export function warmStartupCache(): void {
  try {
    const db = loadDb();
    if (responseCacheVersion !== dbVersion) {
      responsePayloadCache.clear();
      responseCacheVersion = dbVersion;
    }

    const timeBucket = getTimeBucket();
    const startupPayload = buildStartupPayload(db, false, PUBLIC_GUEST_ACTOR, '', '', '');
    cachePrebuiltJson('startup:0:::', db, startupPayload, timeBucket);

    cachePrebuiltJson(
      'app-context:0',
      db,
      {
        success: true,
        message: 'สำเร็จ',
        data: {
          settings: startupPayload.data.settings,
          departments: startupPayload.data.departments,
          users: startupPayload.data.users,
          notifications: startupPayload.data.notifications,
          isAdmin: false,
          revision: startupPayload.data.revision,
        },
      },
      timeBucket
    );

    cachePrebuiltJson(
      'dashboard:::',
      db,
      {
        success: true,
        message: 'สำเร็จ',
        data: startupPayload.data.dashboard,
      },
      timeBucket
    );
  } catch {
    // non-fatal cache warmup
  }
}

async function resolveFileBuffer(file: FileRecord): Promise<Buffer | null> {
  try {
    const absPath = safeResolveDrivePath(file.folderPath, `${file.fileId}_${file.originalName}`);
    if (fs.existsSync(absPath)) {
      const localBuf = fs.readFileSync(absPath);
      if (localBuf.length > 0) {
        return localBuf;
      }
    }
    if (HAS_KV) {
      const b64 = await kvGetString(`${KV_FILE_PREFIX}${file.fileId}`);
      if (b64) {
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 0) {
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, buf);
          return buf;
        }
      }
    }
    if (file.driveFileId) {
      const mode = getServerGoogleSyncMode();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          let buf: Buffer | null = null;
          if (mode === 'apps-script') {
            buf = await gasDownloadFile(file.driveFileId);
          } else if (mode === 'service-account') {
            const saToken = await getServiceAccountAccessToken();
            buf = await downloadFileFromDrive(saToken, file.driveFileId);
          }
          if (buf && buf.length > 0) {
            fs.mkdirSync(path.dirname(absPath), { recursive: true });
            fs.writeFileSync(absPath, buf);
            return buf;
          }
        } catch {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

// ============================================================================
// DOMAIN HELPERS (Sanitization, Computed Metrics, Audit Logs, Access Control)
// ============================================================================
function sanitizeUser(u: InternalUser, departments: DepartmentRecord[]): UserRecord {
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

function toPublicSettings(db: DatabaseSchema): PublicSettings {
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
    googleDriveFolderUrl: folderId ? s.googleDriveFolderUrl || `https://drive.google.com/drive/folders/${folderId}` : '',
    googleLastSyncedAt: s.googleLastSyncedAt || '',
    googleSyncMode: syncMode,
    googleConfigured: syncMode !== 'unconfigured',
    projectStatusSheetUrl: s.projectStatusSheetUrl || '',
    projectStatusSheetSyncedAt: s.projectStatusSheetSyncedAt || '',
    externalUpdateWebAppUrl: s.externalUpdateWebAppUrl || '',
    updatedAt: s.updatedAt,
  };
}

function addAuditLog(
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

function buildProjectMetricIndexes(db: DatabaseSchema) {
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

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

function parseLocalDateMs(dateStr: string | undefined): number | null {
  const s = String(dateStr || '').trim();
  if (!s) return null;
  const dateOnlyIso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnlyIso) {
    let year = Number(dateOnlyIso[1]);
    if (year >= 2400) year -= 543;
    const ms = Date.UTC(year, Number(dateOnlyIso[2]) - 1, Number(dateOnlyIso[3])) - BANGKOK_OFFSET_MS;
    return Number.isNaN(ms) ? null : ms;
  }
  const naiveIso = /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (naiveIso) {
    let year = Number(naiveIso[1]);
    if (year >= 2400) year -= 543;
    const ms = Date.UTC(year, Number(naiveIso[2]) - 1, Number(naiveIso[3])) - BANGKOK_OFFSET_MS;
    return Number.isNaN(ms) ? null : ms;
  }
  const slashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (slashMatch) {
    let year = Number(slashMatch[3]);
    if (year >= 2400) year -= 543;
    const ms = Date.UTC(year, Number(slashMatch[2]) - 1, Number(slashMatch[1])) - BANGKOK_OFFSET_MS;
    return Number.isNaN(ms) ? null : ms;
  }
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  const bkk = new Date(parsed.getTime() + BANGKOK_OFFSET_MS);
  let year = bkk.getUTCFullYear();
  if (year >= 2400) year -= 543;
  return Date.UTC(year, bkk.getUTCMonth(), bkk.getUTCDate()) - BANGKOK_OFFSET_MS;
}

function getLocalTodayMs(): number {
  const bkk = new Date(Date.now() + BANGKOK_OFFSET_MS);
  return Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate()) - BANGKOK_OFFSET_MS;
}

function computeProjectMetricsWithIndex(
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

function computeAllProjectMetrics(projects: ProjectRecord[], db: DatabaseSchema): ProjectRecord[] {
  if (projects.length === 0) return [];
  const idx = buildProjectMetricIndexes(db);
  return projects.map((p) => computeProjectMetricsWithIndex(p, idx));
}

function computeProjectMetrics(project: ProjectRecord, db: DatabaseSchema): ProjectRecord {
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

function buildScheduleCountdown(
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

    const endPart =
      endDiff !== null && endDiff > 0
        ? ` · อีก ${endDiff} วันครบกำหนด`
        : '';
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

function buildNotificationsForProjects(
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
  const notifications: DashboardData['notifications'] = scheduleItems.slice(0, 40).map(({ sortKey: _s, ...item }) => item);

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

function isOpenOperationalActor(user: UserRecord): boolean {
  return user.role === 'admin';
}

function canViewProject(_user: UserRecord, _project: ProjectRecord): boolean {
  return true;
}

function canMutateProject(user: UserRecord, project: ProjectRecord): boolean {
  if (isOpenOperationalActor(user)) return true;
  if (user.role === 'head' && project.departmentId === user.departmentId) return true;
  return (
    project.responsibleUserId === user.userId ||
    project.createdBy === user.userId ||
    (project.coResponsible || '').includes(user.fullName)
  );
}

async function verifyAdminPasswordAsync(plain: string, db: DatabaseSchema): Promise<boolean> {
  // ลำดับการตรวจ Password Admin:
  // 1. ตรวจว่ามี Password Admin ใน Settings หรือไม่
  // 2. ถ้ามี ให้ใช้ค่าจาก Settings
  // 3. ถ้ายังไม่มี ให้ใช้ ADMIN_PASSWORD (process.env)
  if (db.settings.adminPasswordHash) {
    return verifyPasswordHashAsync(plain, db.settings.adminPasswordHash);
  }
  const envAdminPass = getEnvAdminPassword();
  if (envAdminPass) {
    return plain === envAdminPass;
  }
  return false;
}

// ============================================================================
// EXPRESS MIDDLEWARES
// ============================================================================
const app = express();
app.set('etag', 'strong');
app.use(express.json({ limit: '5mb' }));

app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
  const pathUrl = req.path || '';
  const isRealtimeRoute = pathUrl.startsWith('/realtime/');
  const isGoogleControlRoute = pathUrl.startsWith('/google/');
  const isBrandingAsset = pathUrl.startsWith('/public/branding/');

  if (!isRealtimeRoute && !pathUrl.startsWith('/backup/') && !pathUrl.includes('/download') && !pathUrl.includes('/view') && !isBrandingAsset) {
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) return origJson(body);
      if (req.method !== 'GET' && req.method !== 'HEAD' && cachedDb) {
        res.setHeader('X-DB-Revision', getDbRevision(cachedDb));
      }
      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      if (acceptEncoding.includes('br') || acceptEncoding.includes('gzip')) {
        const raw = JSON.stringify(body);
        if (raw.length >= 2048) {
          if (acceptEncoding.includes('br')) {
            const br = zlib.brotliCompressSync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 2 },
            });
            res.setHeader('Content-Encoding', 'br');
            res.setHeader('Vary', 'Accept-Encoding');
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            return res.send(br);
          }
          const gz = zlib.gzipSync(raw, { level: 1 });
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.send(gz);
        }
      }
      return origJson(body);
    }) as typeof res.json;
  }

  try {
    if (!storageReady) {
      await initStorage();
    } else if (!isRealtimeRoute && !isGoogleControlRoute && !isBrandingAsset) {
      const current = cachedDb || loadDb();
      if (
        current.projects.length === 0 &&
        current.activities.length === 0 &&
        current.expenses.length === 0 &&
        (current.projectStatuses || []).length === 0 &&
        current.settings.schoolName === 'โรงเรียนตัวอย่างราชการไทย' &&
        !current.settings.googleDisconnected &&
        getServerGoogleSyncMode() !== 'unconfigured'
      ) {
        await Promise.race([
          pullLatestFromGoogleIfStale({ maxAgeMs: 5000 }),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 25000)),
        ]);
      }
    }
    next();
  } catch {
    res.status(500).json({ success: false, message: 'ไม่สามารถเริ่มต้นระบบจัดเก็บข้อมูลได้' });
  }
});

async function resolveRequestTokenSession(req: Request): Promise<
  | { status: 'missing' }
  | { status: 'invalid'; token: string }
  | { status: 'valid'; token: string; user: UserRecord; isAdmin: boolean }
> {
  const header = req.headers.authorization || '';
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : queryToken;
  if (!token) {
    return { status: 'missing' };
  }

  const revokedUntil = revokedTokens.get(token);
  if (revokedUntil) {
    if (revokedUntil > Date.now()) {
      return { status: 'invalid', token };
    }
    revokedTokens.delete(token);
  }

  let session = sessionStore.get(token);

  if (!session) {
    loadSessionsLocal();
    session = sessionStore.get(token);
  }

  if (!session && HAS_KV) {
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
        session = sessionStore.get(token);
      } catch {
        // ignore
      }
    }
  }

  let userId = session && session.expiresAt > Date.now() ? session.userId : '';

  if (!userId) {
    const signed = verifySignedToken(token);
    if (signed) {
      userId = signed.uid;
    }
  }

  if (!userId) {
    sessionStore.delete(token);
    return { status: 'invalid', token };
  }

  if (userId === PROTECTED_ACCESS_ACTOR.userId) {
    return {
      status: 'valid',
      token,
      user: PROTECTED_ACCESS_ACTOR,
      isAdmin: true,
    };
  }

  const db = loadDb();
  const user = db.users.find((u) => u.userId === userId);
  if (!user || user.status !== 'active') {
    sessionStore.delete(token);
    return { status: 'invalid', token };
  }

  const safeUser = sanitizeUser(user, db.departments);
  return {
    status: 'valid',
    token,
    user: safeUser,
    isAdmin: safeUser.role === 'admin',
  };
}

async function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  const resolved = await resolveRequestTokenSession(req);
  if (resolved.status === 'valid') {
    req.authUser = resolved.user;
    req.authToken = resolved.token;
    req.isAdmin = resolved.isAdmin;
  } else {
    req.authUser = PUBLIC_GUEST_ACTOR;
    req.isAdmin = false;
  }
  next();
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const resolved = await resolveRequestTokenSession(req);
  if (resolved.status === 'missing') {
    res.status(401).json({ success: false, message: 'กรุณายืนยันรหัสผ่านก่อนแก้ไข เปลี่ยนแปลง หรือลบข้อมูล' });
    return;
  }
  if (resolved.status === 'invalid') {
    res.status(401).json({ success: false, message: 'เซสชันหมดอายุ กรุณากรอกรหัสผ่านใหม่อีกครั้ง' });
    return;
  }
  req.authUser = resolved.user;
  req.authToken = resolved.token;
  req.isAdmin = resolved.isAdmin;
  next();
}

async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const resolved = await resolveRequestTokenSession(req);
  if (resolved.status === 'missing') {
    res.status(401).json({ success: false, message: 'กรุณากรอกรหัสผ่านก่อนแก้ไข เปลี่ยนแปลง ลบข้อมูล หรือเข้าใช้งานส่วนนี้' });
    return;
  }
  if (resolved.status === 'invalid') {
    res.status(401).json({ success: false, message: 'เซสชันหมดอายุ กรุณากรอกรหัสผ่านใหม่อีกครั้ง' });
    return;
  }
  if (!resolved.isAdmin) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์เข้าถึงส่วนนี้' });
    return;
  }
  req.authUser = resolved.user;
  req.authToken = resolved.token;
  req.isAdmin = true;
  next();
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureDirectories();
      cb(null, TEMP_UPLOAD_DIR);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});

// ============================================================================
// PUBLIC / BOOTSTRAP / AUTH ROUTES
// ============================================================================
app.get('/api/bootstrap', (req: Request, res: Response) => {
  sendCachedJson(req, res, 'bootstrap', () => {
    const db = loadDb();
    return {
      success: true,
      message: 'สำเร็จ',
      data: {
        settings: toPublicSettings(db),
        departments: db.departments.filter((d) => d.status === 'active'),
        revision: getDbRevision(db),
      },
    };
  });
});

app.get('/api/public/branding/:fileId', async (req: Request, res: Response) => {
  const db = loadDb();
  const file = db.files.find((f) => f.fileId === req.params.fileId && f.category === 'branding');
  if (!file) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์' });
    return;
  }
  const buf = await resolveFileBuffer(file);
  if (!buf) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์ในพื้นที่จัดเก็บ' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  res.send(buf);
});

app.post('/api/access/unlock', async (req: Request, res: Response) => {
  const passcode = String(req.body?.passcode || '').trim();
  if (!passcode) {
    res.status(400).json({ success: false, message: 'กรุณากรอกรหัสผ่านเข้าใช้งาน' });
    return;
  }

  const clientKey = req.ip || 'default';
  const tracker = unlockAttemptTracker.get(clientKey);
  if (tracker && tracker.blockedUntil > Date.now()) {
    const waitSec = Math.ceil((tracker.blockedUntil - Date.now()) / 1000);
    res.status(429).json({
      success: false,
      message: `กรอกรหัสผ่านผิดหลายครั้ง กรุณารอ ${waitSec} วินาทีแล้วลองใหม่อีกครั้ง`,
    });
    return;
  }

  const valid = await verifyPasswordHashAsync(passcode, DEFAULT_SECTION_PASSCODE_HASH);

  if (!valid) {
    const nextFails = (tracker?.fails || 0) + 1;
    unlockAttemptTracker.set(clientKey, {
      fails: nextFails,
      blockedUntil: nextFails >= 5 ? Date.now() + 15000 : 0,
    });
    res.status(401).json({ success: false, message: 'รหัสผ่านไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง' });
    return;
  }

  unlockAttemptTracker.delete(clientKey);

  const ttlMs = 12 * 60 * 60 * 1000;
  const token = createSignedToken(PROTECTED_ACCESS_ACTOR.userId, ttlMs);
  sessionStore.set(token, {
    token,
    userId: PROTECTED_ACCESS_ACTOR.userId,
    expiresAt: Date.now() + ttlMs,
  });
  await persistSessions();

  const db = loadDb();
  addAuditLog(
    db,
    PROTECTED_ACCESS_ACTOR,
    'ปลดล็อกสิทธิ์แก้ไขและจัดการระบบ',
    'ยืนยันรหัสผ่านเข้าใช้งานสิทธิ์แก้ไข เปลี่ยนแปลง ลบข้อมูล และส่วนจัดการระบบ',
    PROTECTED_ACCESS_ACTOR.userId
  );
  await saveDb(db);

  res.json({
    success: true,
    message: 'ยืนยันรหัสผ่านถูกต้อง',
    data: {
      token,
      user: PROTECTED_ACCESS_ACTOR,
      settings: toPublicSettings(db),
    },
  });
});

app.post('/api/auth/setup-admin', async (req: Request, res: Response) => {
  const db = loadDb();
  if (db.settings.adminPasswordHash || getEnvAdminPassword()) {
    res.status(403).json({ success: false, message: 'ระบบตั้งค่ารหัสผ่าน Admin ไว้เรียบร้อยแล้ว' });
    return;
  }
  const password = String(req.body?.password || '').trim();
  const fullName = String(req.body?.fullName || '').trim() || 'ผู้ดูแลระบบกลาง';
  if (password.length < 6) {
    res.status(400).json({ success: false, message: 'รหัสผ่าน Admin ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    return;
  }
  const hash = await hashPasswordAsync(password);
  db.settings.adminPasswordHash = hash;
  db.settings.updatedAt = nowIso();
  let adminUser = db.users.find((u) => u.role === 'admin' && u.username === 'admin');
  if (adminUser) {
    adminUser.passwordHash = hash;
    adminUser.fullName = fullName;
    adminUser.updatedAt = nowIso();
  } else {
    const now = nowIso();
    adminUser = {
      userId: 'USR-ADMIN',
      username: 'admin',
      passwordHash: hash,
      fullName,
      position: 'ผู้ดูแลระบบ',
      departmentId: db.departments[0]?.departmentId || 'DEPT-04',
      role: 'admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    db.users.unshift(adminUser);
  }

  const ttlMs = 12 * 60 * 60 * 1000;
  const token = createSignedToken(adminUser.userId, ttlMs);
  sessionStore.set(token, {
    token,
    userId: adminUser.userId,
    expiresAt: Date.now() + ttlMs,
  });
  await persistSessions();

  const safeUser = sanitizeUser(adminUser, db.departments);
  addAuditLog(
    db,
    { userId: adminUser.userId, username: adminUser.username, fullName },
    'Setup Admin',
    'ตั้งค่ารหัสผ่านผู้ดูแลระบบครั้งแรก',
    adminUser.userId
  );
  await saveDb(db);
  res.json({
    success: true,
    message: 'ตั้งค่ารหัสผ่านผู้ดูแลระบบสำเร็จ',
    data: {
      token,
      user: safeUser,
      settings: toPublicSettings(db),
    },
  });
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  const username = String(req.body?.username || '').trim();
  const rawPassword = String(req.body?.password || '');
  const trimmedPassword = rawPassword.trim();
  const role = String(req.body?.role || '').trim() as UserRole;

  if (!username || !rawPassword || !role) {
    res.status(400).json({ success: false, message: 'กรุณากรอกชื่อผู้ใช้ รหัสผ่าน และเลือกสิทธิ์การใช้งาน' });
    return;
  }

  const db = loadDb();
  const user = db.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!user) {
    res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    return;
  }
  if (user.status !== 'active') {
    res.status(403).json({ success: false, message: 'บัญชีผู้ใช้งานนี้ถูกปิดการใช้งาน' });
    return;
  }
  if (user.role !== role) {
    res.status(403).json({ success: false, message: 'สิทธิ์การใช้งาน (Role) ไม่ตรงกับข้อมูลในระบบ กรุณาเลือกบทบาทให้ตรงกับบัญชีผู้ใช้' });
    return;
  }

  if (user.role === 'admin' && user.username.toLowerCase() === 'admin' && !db.settings.adminPasswordHash && !getEnvAdminPassword()) {
    res.status(409).json({
      success: false,
      message: 'ระบบยังไม่ได้ตั้งค่ารหัสผ่านผู้ดูแลระบบ (หรือข้อมูลชั่วคราวบน Serverless ถูกรีเซ็ต) กรุณาตั้งค่ารหัสผ่าน Admin ใหม่',
      data: { needsAdminSetup: true },
    });
    return;
  }

  let valid = false;
  if (user.role === 'admin' && user.username.toLowerCase() === 'admin') {
    valid =
      (await verifyAdminPasswordAsync(rawPassword, db)) ||
      (trimmedPassword !== rawPassword && (await verifyAdminPasswordAsync(trimmedPassword, db)));
  } else {
    valid =
      (await verifyPasswordHashAsync(rawPassword, user.passwordHash)) ||
      (trimmedPassword !== rawPassword && (await verifyPasswordHashAsync(trimmedPassword, user.passwordHash)));
  }

  if (!valid) {
    res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    return;
  }

  const ttlMs = 12 * 60 * 60 * 1000;
  const token = createSignedToken(user.userId, ttlMs);
  sessionStore.set(token, {
    token,
    userId: user.userId,
    expiresAt: Date.now() + ttlMs,
  });
  await persistSessions();

  const safeUser = sanitizeUser(user, db.departments);
  addAuditLog(db, safeUser, 'Login', `เข้าสู่ระบบด้วยสิทธิ์ ${role}`, safeUser.userId);
  await saveDb(db);

  res.json({
    success: true,
    message: 'เข้าสู่ระบบสำเร็จ',
    data: {
      token,
      user: safeUser,
      settings: toPublicSettings(db),
    },
  });
});

app.post('/api/auth/logout', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (req.authToken) {
    revokedTokens.set(req.authToken, Date.now() + 12 * 60 * 60 * 1000);
    sessionStore.delete(req.authToken);
    await persistSessions(req.authToken);
  }
  if (req.isAdmin && req.authUser) {
    const db = loadDb();
    addAuditLog(db, req.authUser, 'Logout', 'ล็อกสิทธิ์ผู้ดูแลระบบ (ออกจากโหมด Admin)', req.authUser.userId);
    await saveDb(db);
  }
  res.json({ success: true, message: 'ล็อกสิทธิ์ผู้ดูแลระบบเรียบร้อยแล้ว' });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      user: req.authUser,
      isAdmin: Boolean(req.isAdmin),
      settings: toPublicSettings(db),
    },
  });
});

function buildDashboardPayload(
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

function buildEnrichedActivitiesList(db: DatabaseSchema, filterProjectId = '') {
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

function buildStartupPayload(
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

app.get('/api/startup', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const fy = String(req.query.fiscalYear || '').trim();
  const dept = String(req.query.departmentId || '').trim();
  const st = String(req.query.status || '').trim();
  const isAdmin = Boolean(req.isAdmin);
  const cacheKey = `startup:${isAdmin ? '1' : '0'}:${fy}:${dept}:${st}`;
  sendCachedJson(
    req,
    res,
    cacheKey,
    () => {
      const db = loadDb();
      return buildStartupPayload(db, isAdmin, req.authUser || PUBLIC_GUEST_ACTOR, fy, dept, st);
    },
    { timeSensitive: true }
  );
});

app.get('/api/app-context', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const isAdmin = Boolean(req.isAdmin);
  const cacheKey = `app-context:${isAdmin ? '1' : '0'}`;
  sendCachedJson(
    req,
    res,
    cacheKey,
    () => {
      const db = loadDb();
      const user = req.authUser || PUBLIC_GUEST_ACTOR;
      const usersList = db.users.map((u) => sanitizeUser(u, db.departments));
      const visibleUsers = isAdmin ? usersList : usersList.filter((u) => u.status === 'active');

      const enrichedProjects = getMemoizedEnrichedProjects(db).list;
      const notifications = buildNotificationsForProjects(enrichedProjects, db.activities, user.role);

      return {
        success: true,
        message: 'สำเร็จ',
        data: {
          settings: toPublicSettings(db),
          departments: db.departments,
          users: visibleUsers,
          notifications,
          isAdmin,
          revision: getDbRevision(db),
        },
      };
    },
    { timeSensitive: true }
  );
});

// ============================================================================
// DASHBOARD ROUTE (Single batch read + in-memory pre-indexed aggregation)
// ============================================================================
app.get('/api/dashboard', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const fy = String(req.query.fiscalYear || '').trim();
  const dept = String(req.query.departmentId || '').trim();
  const st = String(req.query.status || '').trim();
  const cacheKey = `dashboard:${fy}:${dept}:${st}`;
  sendCachedJson(
    req,
    res,
    cacheKey,
    () => {
      const db = loadDb();
      const payload = buildDashboardPayload(db, {
        fiscalYear: fy,
        departmentId: dept,
        status: st,
        user: req.authUser || PUBLIC_GUEST_ACTOR,
      });
      return { success: true, message: 'สำเร็จ', data: payload };
    },
    { timeSensitive: true }
  );
});

// ============================================================================
// DEPARTMENTS CRUD (View/Export open; Add/Edit/Delete strictly Admin only)
// ============================================================================
app.get('/api/departments', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'departments', () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: db.departments };
  });
});

app.post('/api/departments', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim();
  const status = req.body?.status === 'inactive' ? 'inactive' : 'active';
  if (!name) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อฝ่ายงาน' });
    return;
  }
  const db = loadDb();
  if (db.departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    res.status(400).json({ success: false, message: 'มีชื่อฝ่ายงานนี้อยู่แล้วในระบบ' });
    return;
  }
  const now = nowIso();
  const dept: DepartmentRecord = {
    departmentId: generateId('DEPT'),
    name,
    description,
    status,
    createdAt: now,
    updatedAt: now,
  };
  db.departments.push(dept);
  addAuditLog(db, req.authUser!, 'เพิ่มฝ่ายงาน', `เพิ่มฝ่ายงาน "${name}"`, dept.departmentId);
  await saveDb(db);
  res.json({ success: true, message: 'เพิ่มฝ่ายงานสำเร็จ', data: dept });
});

app.put('/api/departments/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const dept = db.departments.find((d) => d.departmentId === req.params.id);
  if (!dept) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลฝ่ายงาน' });
    return;
  }
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อฝ่ายงาน' });
    return;
  }
  if (db.departments.some((d) => d.departmentId !== dept.departmentId && d.name.toLowerCase() === name.toLowerCase())) {
    res.status(400).json({ success: false, message: 'มีชื่อฝ่ายงานนี้ซ้ำในระบบ' });
    return;
  }
  dept.name = name;
  dept.description = String(req.body?.description || '').trim();
  dept.status = req.body?.status === 'inactive' ? 'inactive' : 'active';
  dept.updatedAt = nowIso();
  addAuditLog(db, req.authUser!, 'แก้ไขฝ่ายงาน', `แก้ไขฝ่ายงาน "${name}"`, dept.departmentId);
  await saveDb(db);
  res.json({ success: true, message: 'แก้ไขฝ่ายงานสำเร็จ', data: dept });
});

app.delete('/api/departments/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const idx = db.departments.findIndex((d) => d.departmentId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลฝ่ายงาน' });
    return;
  }
  const dept = db.departments[idx];
  const inUse = db.projects.some((p) => p.departmentId === dept.departmentId) || db.users.some((u) => u.departmentId === dept.departmentId);
  if (inUse) {
    res.status(400).json({ success: false, message: 'ไม่สามารถลบฝ่ายงานที่มีผู้ใช้งานหรือโครงการผูกอยู่ได้ (สามารถเปลี่ยนสถานะเป็นปิดใช้งานแทนได้)' });
    return;
  }
  db.departments.splice(idx, 1);
  addAuditLog(db, req.authUser!, 'ลบฝ่ายงาน', `ลบฝ่ายงาน "${dept.name}"`, dept.departmentId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบฝ่ายงานสำเร็จ' });
});

app.get('/api/departments/:id/export', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const targetDeptId = String(req.params.id);
  const dept = db.departments.find((d) => d.departmentId === targetDeptId);
  if (!dept) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลฝ่ายงาน' });
    return;
  }
  const deptProjects = computeAllProjectMetrics(
    db.projects.filter((p) => p.departmentId === targetDeptId),
    db
  );
  const csv = toCsv(deptProjects as unknown as Record<string, unknown>[], [
    { key: 'projectCode', label: 'รหัสโครงการ' },
    { key: 'name', label: 'ชื่อโครงการ' },
    { key: 'fiscalYear', label: 'ปีงบประมาณ' },
    { key: 'responsibleName', label: 'ผู้รับผิดชอบ' },
    { key: 'startDate', label: 'วันเริ่มต้น' },
    { key: 'endDate', label: 'วันสิ้นสุด' },
    { key: 'budget', label: 'งบประมาณที่ได้รับ' },
    { key: 'spentAmount', label: 'ยอดเบิกจ่ายรวม' },
    { key: 'remainingBudget', label: 'งบประมาณคงเหลือ' },
    { key: 'progressPercent', label: 'ความก้าวหน้า (%)' },
    { key: 'status', label: 'สถานะ' },
    { key: 'approvalStatus', label: 'สถานะตรวจสอบ' },
  ]);
  addAuditLog(db, user, 'ดาวน์โหลดข้อมูลฝ่าย', `ส่งออกข้อมูลฝ่าย "${dept.name}"`, dept.departmentId);
  await saveDb(db);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`department_${dept.name}.csv`)}`);
  res.send(csv);
});

// ============================================================================
// USERS CRUD (Admin only for mutations; active directory for dropdowns)
// ============================================================================
app.get('/api/users', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const isAdmin = Boolean(req.isAdmin);
  sendCachedJson(req, res, `users:${isAdmin ? '1' : '0'}`, () => {
    const db = loadDb();
    const list = db.users.map((u) => sanitizeUser(u, db.departments));
    return {
      success: true,
      message: 'สำเร็จ',
      data: isAdmin ? list : list.filter((u) => u.status === 'active'),
    };
  });
});

app.post('/api/users', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const fullName = String(req.body?.fullName || '').trim();
  const position = String(req.body?.position || '').trim();
  const departmentId = String(req.body?.departmentId || '').trim();
  const role = String(req.body?.role || 'user') as UserRole;
  const status = req.body?.status === 'inactive' ? 'inactive' : 'active';

  if (!username || !password || !fullName || !departmentId) {
    res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลผู้ใช้ให้ครบถ้วน' });
    return;
  }
  if (password.length < 4) {
    res.status(400).json({ success: false, message: 'รหัสผ่านต้องมีความยาวอย่างน้อย 4 ตัวอักษร' });
    return;
  }
  if (!['user', 'head', 'admin'].includes(role)) {
    res.status(400).json({ success: false, message: 'สิทธิ์การใช้งานไม่ถูกต้อง' });
    return;
  }

  const db = loadDb();
  if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    res.status(400).json({ success: false, message: 'Username นี้มีผู้ใช้งานแล้ว กรุณาใช้ชื่ออื่น' });
    return;
  }

  const now = nowIso();
  const newUser: InternalUser = {
    userId: generateId('USR'),
    username,
    passwordHash: await hashPasswordAsync(password),
    fullName,
    position,
    departmentId,
    role,
    status,
    createdAt: now,
    updatedAt: now,
  };
  db.users.push(newUser);
  addAuditLog(db, req.authUser!, 'เพิ่มผู้ใช้งาน', `สร้างบัญชี "${username}" (${role})`, newUser.userId);
  await saveDb(db);
  res.json({ success: true, message: 'เพิ่มผู้ใช้งานสำเร็จ', data: sanitizeUser(newUser, db.departments) });
});

app.put('/api/users/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const target = db.users.find((u) => u.userId === req.params.id);
  if (!target) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลผู้ใช้งาน' });
    return;
  }
  const fullName = String(req.body?.fullName || '').trim();
  const position = String(req.body?.position || '').trim();
  const departmentId = String(req.body?.departmentId || '').trim();
  const role = String(req.body?.role || target.role) as UserRole;
  const status = req.body?.status === 'inactive' ? 'inactive' : 'active';

  if (!fullName || !departmentId) {
    res.status(400).json({ success: false, message: 'กรุณากรอกชื่อ-นามสกุล และฝ่ายงานให้ครบถ้วน' });
    return;
  }
  if (!['user', 'head', 'admin'].includes(role)) {
    res.status(400).json({ success: false, message: 'สิทธิ์การใช้งานไม่ถูกต้อง' });
    return;
  }
  if (target.userId === req.authUser!.userId && status === 'inactive') {
    res.status(400).json({ success: false, message: 'ไม่สามารถปิดการใช้งานบัญชีที่กำลังล็อกอินอยู่ได้' });
    return;
  }
  if (target.userId === req.authUser!.userId && role !== 'admin') {
    res.status(400).json({ success: false, message: 'ไม่สามารถลดระดับสิทธิ์บัญชีผู้ดูแลระบบที่กำลังล็อกอินอยู่ได้' });
    return;
  }

  target.fullName = fullName;
  target.position = position;
  target.departmentId = departmentId;
  target.role = role;
  target.status = status;
  target.updatedAt = nowIso();

  addAuditLog(db, req.authUser!, 'แก้ไขผู้ใช้งาน', `อัปเดตข้อมูล "${target.username}" (${role}, ${status})`, target.userId);
  await saveDb(db);
  res.json({ success: true, message: 'แก้ไขข้อมูลผู้ใช้งานสำเร็จ', data: sanitizeUser(target, db.departments) });
});

app.post('/api/users/:id/reset-password', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const target = db.users.find((u) => u.userId === req.params.id);
  if (!target) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลผู้ใช้งาน' });
    return;
  }
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 4) {
    res.status(400).json({ success: false, message: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร' });
    return;
  }
  const hashed = await hashPasswordAsync(newPassword);
  target.passwordHash = hashed;
  target.updatedAt = nowIso();
  if (target.username === 'admin' && target.role === 'admin') {
    db.settings.adminPasswordHash = hashed;
    db.settings.updatedAt = nowIso();
  }
  addAuditLog(db, req.authUser!, 'Reset Password', `รีเซ็ตรหัสผ่านให้ "${target.username}"`, target.userId);
  await saveDb(db);
  res.json({ success: true, message: 'รีเซ็ตรหัสผ่านสำเร็จ' });
});

// ============================================================================
// PROJECTS CRUD + COPY + REVIEW + DETAIL
// ============================================================================
app.get('/api/projects', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'projects', () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: getMemoizedEnrichedProjects(db).list };
  });
});

app.get('/api/projects/:id', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const enriched = getMemoizedEnrichedProjects(db).byId.get(String(req.params.id));
  if (!enriched) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  if (!canViewProject(req.authUser || PUBLIC_GUEST_ACTOR, enriched)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ดูโครงการนี้' });
    return;
  }

  sendCachedJson(req, res, `project-detail:${enriched.projectId}`, () => {
    const liveDb = loadDb();
    const proj = getMemoizedEnrichedProjects(liveDb).byId.get(enriched.projectId) || enriched;
    const actSpentMap = new Map<string, number>();
    const projectExpensesRaw: ExpenseRecord[] = [];
    for (const e of liveDb.expenses) {
      if (e.projectId === proj.projectId) {
        projectExpensesRaw.push(e);
        if (e.activityId) {
          actSpentMap.set(e.activityId, (actSpentMap.get(e.activityId) || 0) + Number(e.amount || 0));
        }
      }
    }

    const activities = liveDb.activities
      .filter((a) => a.projectId === proj.projectId)
      .map((a) => ({ ...a, spentAmount: actSpentMap.get(a.activityId) || 0 }));

    const actMap = new Map(activities.map((a) => [a.activityId, a.name]));
    const fileMap = new Map(liveDb.files.map((f) => [f.fileId, f.originalName]));
    const expenses = projectExpensesRaw.map((e) => ({
      ...e,
      activityName: actMap.get(e.activityId) || '-',
      attachmentFileName: fileMap.get(e.attachmentFileId) || '',
    }));

    const progress = liveDb.progress
      .filter((pr) => pr.projectId === proj.projectId)
      .map((pr) => ({
        ...pr,
        activityId: pr.activityId || '',
        activityName: pr.activityId ? actMap.get(pr.activityId) || pr.activityName || '' : '',
      }))
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate));

    const files = liveDb.files
      .filter((f) => f.projectId === proj.projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const reports = liveDb.reports
      .filter((r) => r.projectId === proj.projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      success: true,
      message: 'สำเร็จ',
      data: {
        project: proj,
        activities,
        expenses,
        progress,
        files,
        reports,
      },
    };
  });
});

function validateProjectPayload(body: Record<string, unknown>) {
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

app.post('/api/projects', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const err = validateProjectPayload(req.body || {});
  if (err) {
    res.status(400).json({ success: false, message: err });
    return;
  }

  const db = loadDb();
  const b = req.body;
  const deptId = String(b.departmentId || user.departmentId || db.departments[0]?.departmentId || '').trim();
  const responsibleUserId = String(b.responsibleUserId || user.userId).trim();
  const respUser = db.users.find((u) => u.userId === responsibleUserId);
  const now = nowIso();

  const newProject: ProjectRecord = {
    projectId: generateId('PRJ'),
    projectCode: String(b.projectCode).trim(),
    name: String(b.name).trim(),
    fiscalYear: String(b.fiscalYear).trim(),
    planName: String(b.planName || '').trim(),
    departmentId: deptId,
    responsibleUserId,
    responsibleName: String(b.responsibleName || respUser?.fullName || user.fullName).trim(),
    coResponsible: String(b.coResponsible || '').trim(),
    rationale: String(b.rationale || '').trim(),
    objectives: String(b.objectives || '').trim(),
    quantitativeTarget: String(b.quantitativeTarget || '').trim(),
    qualitativeTarget: String(b.qualitativeTarget || '').trim(),
    targetGroup: String(b.targetGroup || '').trim(),
    location: String(b.location || '').trim(),
    startDate: String(b.startDate).trim(),
    endDate: String(b.endDate).trim(),
    budget: Number(b.budget),
    budgetSource: String(b.budgetSource || db.settings.budgetTypes[0] || '').trim(),
    kpi: String(b.kpi || '').trim(),
    expectedOutcome: String(b.expectedOutcome || '').trim(),
    status: String(b.status || 'กำลังดำเนินงาน').trim(),
    progressPercent: Number(b.progressPercent ?? 0),
    notes: String(b.notes || '').trim(),
    approvalStatus: 'รอตรวจสอบ',
    reviewComment: '',
    reviewedBy: '',
    reviewedAt: '',
    createdAt: now,
    updatedAt: now,
    createdBy: user.userId,
    updatedBy: user.userId,
  };

  db.projects.unshift(newProject);
  addAuditLog(db, user, 'เพิ่มโครงการ', `สร้างโครงการ "${newProject.name}" (${newProject.projectCode})`, newProject.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'สร้างโครงการสำเร็จ', data: computeProjectMetrics(newProject, db) });
});

app.put('/api/projects/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const project = db.projects.find((p) => p.projectId === req.params.id);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  if (!canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขโครงการนี้' });
    return;
  }

  const err = validateProjectPayload(req.body || {});
  if (err) {
    res.status(400).json({ success: false, message: err });
    return;
  }

  const b = req.body;
  const newBudget = Number(b.budget);
  const currentActsTotal = db.activities
    .filter((a) => a.projectId === project.projectId)
    .reduce((sum, a) => sum + Number(a.budget || 0), 0);
  const currentSpent = db.expenses
    .filter((e) => e.projectId === project.projectId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (newBudget < currentActsTotal) {
    res.status(400).json({
      success: false,
      message: `งบประมาณโครงการต้องไม่น้อยกว่างบกิจกรรมย่อยรวม (${currentActsTotal.toLocaleString()} บาท)`,
    });
    return;
  }
  if (newBudget < currentSpent) {
    res.status(400).json({
      success: false,
      message: `งบประมาณโครงการต้องไม่น้อยกว่ายอดเบิกจ่ายสะสม (${currentSpent.toLocaleString()} บาท)`,
    });
    return;
  }

  project.projectCode = String(b.projectCode).trim();
  project.name = String(b.name).trim();
  project.fiscalYear = String(b.fiscalYear).trim();
  project.planName = String(b.planName || '').trim();
  if (b.departmentId) {
    project.departmentId = String(b.departmentId).trim();
  }
  if (b.responsibleUserId !== undefined) {
    project.responsibleUserId = String(b.responsibleUserId).trim() || project.responsibleUserId;
  }
  project.responsibleName = String(b.responsibleName || project.responsibleName).trim();
  project.coResponsible = String(b.coResponsible || '').trim();
  project.rationale = String(b.rationale || '').trim();
  project.objectives = String(b.objectives || '').trim();
  project.quantitativeTarget = String(b.quantitativeTarget || '').trim();
  project.qualitativeTarget = String(b.qualitativeTarget || '').trim();
  project.targetGroup = String(b.targetGroup || '').trim();
  project.location = String(b.location || '').trim();
  project.startDate = String(b.startDate).trim();
  project.endDate = String(b.endDate).trim();
  project.budget = newBudget;
  project.budgetSource = String(b.budgetSource || '').trim();
  project.kpi = String(b.kpi || '').trim();
  project.expectedOutcome = String(b.expectedOutcome || '').trim();
  project.status = String(b.status || project.status).trim();
  project.progressPercent = Number(b.progressPercent ?? project.progressPercent);
  project.notes = String(b.notes || '').trim();
  project.updatedAt = nowIso();
  project.updatedBy = user.userId;

  addAuditLog(db, user, 'แก้ไขโครงการ', `แก้ไขโครงการ "${project.name}"`, project.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'อัปเดตโครงการสำเร็จ', data: computeProjectMetrics(project, db) });
});

app.post('/api/projects/:id/copy', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const source = db.projects.find((p) => p.projectId === req.params.id);
  if (!source) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการต้นฉบับ' });
    return;
  }
  const now = nowIso();
  const newProjId = generateId('PRJ');
  const copied: ProjectRecord = {
    ...source,
    projectId: newProjId,
    projectCode: `${source.projectCode}-COPY`,
    name: `${source.name} (สำเนา)`,
    departmentId: source.departmentId,
    responsibleUserId: source.responsibleUserId || user.userId,
    responsibleName: source.responsibleName || user.fullName,
    status: 'ยังไม่เริ่ม',
    progressPercent: 0,
    approvalStatus: 'รอตรวจสอบ',
    reviewComment: '',
    reviewedBy: '',
    reviewedAt: '',
    createdAt: now,
    updatedAt: now,
    createdBy: user.userId,
    updatedBy: user.userId,
  };
  db.projects.unshift(copied);

  const sourceActs = db.activities.filter((a) => a.projectId === source.projectId);
  for (const act of sourceActs) {
    db.activities.push({
      ...act,
      activityId: generateId('ACT'),
      projectId: newProjId,
      result: '',
      progressPercent: 0,
      status: 'ยังไม่เริ่ม',
      createdAt: now,
      updatedAt: now,
    });
  }

  addAuditLog(db, user, 'คัดลอกโครงการ', `คัดลอกจาก "${source.name}" เป็น "${copied.name}"`, newProjId);
  await saveDb(db);
  res.json({ success: true, message: 'คัดลอกโครงการสำเร็จ', data: computeProjectMetrics(copied, db) });
});

app.post('/api/projects/:id/review', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const project = db.projects.find((p) => p.projectId === req.params.id);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  const approvalStatus = String(req.body?.approvalStatus || '') as ApprovalStatus;
  const reviewComment = String(req.body?.reviewComment || '').trim();
  if (!['ร่าง', 'รอตรวจสอบ', 'ผ่านการตรวจสอบ', 'ขอให้แก้ไข'].includes(approvalStatus)) {
    res.status(400).json({ success: false, message: 'สถานะการตรวจสอบไม่ถูกต้อง' });
    return;
  }
  project.approvalStatus = approvalStatus;
  project.reviewComment = reviewComment;
  project.reviewedBy = user.fullName;
  project.reviewedAt = nowIso();
  project.updatedAt = nowIso();
  project.updatedBy = user.userId;

  addAuditLog(db, user, 'เปลี่ยนสถานะ', `ตรวจสอบโครงการ "${project.name}" เป็น "${approvalStatus}"`, project.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกผลการตรวจสอบโครงการสำเร็จ', data: computeProjectMetrics(project, db) });
});

app.delete('/api/projects/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.projects.findIndex((p) => p.projectId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  const project = db.projects[idx];
  if (!canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบโครงการนี้' });
    return;
  }

  db.projects.splice(idx, 1);
  db.activities = db.activities.filter((a) => a.projectId !== project.projectId);
  db.expenses = db.expenses.filter((e) => e.projectId !== project.projectId);
  db.progress = db.progress.filter((pr) => pr.projectId !== project.projectId);
  db.reports = db.reports.filter((r) => r.projectId !== project.projectId);

  const projectFiles = db.files.filter((f) => f.projectId === project.projectId);
  for (const f of projectFiles) {
    try {
      const abs = safeResolveDrivePath(f.folderPath, `${f.fileId}_${f.originalName}`);
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
      if (HAS_KV) await kvDelKey(`${KV_FILE_PREFIX}${f.fileId}`);
    } catch {
      // ignore missing file
    }
  }
  db.files = db.files.filter((f) => f.projectId !== project.projectId);

  addAuditLog(db, user, 'ลบโครงการ', `ลบโครงการ "${project.name}" (${project.projectCode})`, project.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบโครงการและข้อมูลที่เกี่ยวข้องสำเร็จ' });
});

// ============================================================================
// ACTIVITIES CRUD
// ============================================================================
app.get('/api/activities', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const projectId = String(req.query.projectId || '').trim();
  sendCachedJson(req, res, `activities:${projectId}`, () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: buildEnrichedActivitiesList(db, projectId) };
  });
});

app.post('/api/activities', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }

  const name = String(b.name || '').trim();
  const startDate = String(b.startDate || '').trim();
  const endDate = String(b.endDate || '').trim();
  const budget = Number(b.budget ?? 0);
  const progressPercent = Number(b.progressPercent ?? 0);

  if (!name || !startDate || !endDate) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อกิจกรรมและวันที่เริ่มต้น-สิ้นสุด' });
    return;
  }
  if (Number.isNaN(budget) || budget < 0) {
    res.status(400).json({ success: false, message: 'งบประมาณกิจกรรมต้องเป็นตัวเลขและไม่ติดลบ' });
    return;
  }
  if (endDate < startDate) {
    res.status(400).json({ success: false, message: 'วันที่สิ้นสุดกิจกรรมต้องไม่น้อยกว่าวันที่เริ่มต้น' });
    return;
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    res.status(400).json({ success: false, message: 'ร้อยละความสำเร็จต้องอยู่ระหว่าง 0 ถึง 100' });
    return;
  }

  const existingActsBudget = db.activities
    .filter((a) => a.projectId === projectId)
    .reduce((sum, a) => sum + Number(a.budget || 0), 0);

  if (existingActsBudget + budget > Number(project.budget || 0)) {
    const avail = Math.max(0, Number(project.budget || 0) - existingActsBudget);
    res.status(400).json({
      success: false,
      message: `งบประมาณกิจกรรมรวมเกินงบโครงการ (คงเหลือจัดสรรได้อีก ${avail.toLocaleString()} บาท)`,
    });
    return;
  }

  const now = nowIso();
  const activity: ActivityRecord = {
    activityId: generateId('ACT'),
    projectId,
    activityCode: String(b.activityCode || `${project.projectCode}-A${db.activities.filter((a) => a.projectId === projectId).length + 1}`).trim(),
    name,
    description: String(b.description || '').trim(),
    responsibleName: String(b.responsibleName || user.fullName).trim(),
    startDate,
    endDate,
    budget,
    result: String(b.result || '').trim(),
    progressPercent,
    status: String(b.status || 'กำลังดำเนินงาน').trim(),
    notes: String(b.notes || '').trim(),
    createdAt: now,
    updatedAt: now,
  };
  db.activities.push(activity);
  syncProjectProgressFromHistory(db, project, user.userId);
  addAuditLog(db, user, 'เพิ่มกิจกรรม', `เพิ่มกิจกรรม "${name}" ในโครงการ ${project.name}`, activity.activityId);
  await saveDb(db);
  res.json({ success: true, message: 'เพิ่มกิจกรรมย่อยสำเร็จ', data: activity });
});

app.put('/api/activities/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const act = db.activities.find((a) => a.activityId === req.params.id);
  if (!act) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลกิจกรรม' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === act.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขกิจกรรมนี้' });
    return;
  }

  const b = req.body || {};
  const name = String(b.name || '').trim();
  const startDate = String(b.startDate || '').trim();
  const endDate = String(b.endDate || '').trim();
  const budget = Number(b.budget ?? 0);
  const progressPercent = Number(b.progressPercent ?? 0);

  if (!name || !startDate || !endDate) {
    res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลกิจกรรมให้ครบถ้วน' });
    return;
  }
  if (Number.isNaN(budget) || budget < 0) {
    res.status(400).json({ success: false, message: 'งบประมาณกิจกรรมต้องเป็นตัวเลขและไม่ติดลบ' });
    return;
  }
  if (endDate < startDate) {
    res.status(400).json({ success: false, message: 'วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น' });
    return;
  }

  const otherActsBudget = db.activities
    .filter((a) => a.projectId === project.projectId && a.activityId !== act.activityId)
    .reduce((sum, a) => sum + Number(a.budget || 0), 0);

  if (otherActsBudget + budget > Number(project.budget || 0)) {
    const avail = Math.max(0, Number(project.budget || 0) - otherActsBudget);
    res.status(400).json({
      success: false,
      message: `งบกิจกรรมรวมเกินงบโครงการ (จัดสรรได้สูงสุด ${avail.toLocaleString()} บาท)`,
    });
    return;
  }

  const actSpent = db.expenses
    .filter((e) => e.activityId === act.activityId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  if (budget < actSpent) {
    res.status(400).json({
      success: false,
      message: `งบกิจกรรมต้องไม่น้อยกว่ายอดเบิกจ่ายแล้วในกิจกรรมนี้ (${actSpent.toLocaleString()} บาท)`,
    });
    return;
  }

  if (b.activityCode !== undefined) {
    act.activityCode = String(b.activityCode || '').trim() || act.activityCode;
  }
  act.name = name;
  if (b.description !== undefined) act.description = String(b.description || '').trim();
  if (b.responsibleName !== undefined) act.responsibleName = String(b.responsibleName || '').trim();
  act.startDate = startDate;
  act.endDate = endDate;
  act.budget = budget;
  if (b.result !== undefined) act.result = String(b.result || '').trim();
  act.progressPercent = Math.min(100, Math.max(0, progressPercent));
  if (b.status !== undefined) act.status = String(b.status || '').trim() || act.status;
  if (b.notes !== undefined) act.notes = String(b.notes || '').trim();
  act.updatedAt = nowIso();

  syncProjectProgressFromHistory(db, project, user.userId);
  addAuditLog(db, user, 'แก้ไขกิจกรรม', `แก้ไขกิจกรรม "${act.name}"`, act.activityId);
  await saveDb(db);
  res.json({ success: true, message: 'แก้ไขกิจกรรมสำเร็จ', data: act });
});

app.delete('/api/activities/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.activities.findIndex((a) => a.activityId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลกิจกรรม' });
    return;
  }
  const act = db.activities[idx];
  const project = db.projects.find((p) => p.projectId === act.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบกิจกรรมนี้' });
    return;
  }
  if (db.expenses.some((e) => e.activityId === act.activityId)) {
    res.status(400).json({ success: false, message: 'ไม่สามารถลบกิจกรรมที่มีรายการเบิกจ่ายผูกอยู่ได้' });
    return;
  }
  db.activities.splice(idx, 1);
  syncProjectProgressFromHistory(db, project, user.userId);
  addAuditLog(db, user, 'ลบกิจกรรม', `ลบกิจกรรม "${act.name}"`, act.activityId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบกิจกรรมสำเร็จ' });
});

// ============================================================================
// EXPENSES CRUD (With auto-recalculation & strict budget guard)
// ============================================================================
app.get('/api/expenses', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'expenses', () => {
    const db = loadDb();
    const visibleProjects = new Map<string, ProjectRecord>();
    for (const p of db.projects) {
      visibleProjects.set(p.projectId, p);
    }
    const actMap = new Map(db.activities.map((a) => [a.activityId, a.name]));
    const fileMap = new Map(db.files.map((f) => [f.fileId, f.originalName]));
    const list = db.expenses
      .filter((e) => visibleProjects.has(e.projectId))
      .map((e) => {
        const proj = visibleProjects.get(e.projectId)!;
        return {
          ...e,
          projectName: proj.name,
          departmentId: proj.departmentId,
          fiscalYear: proj.fiscalYear,
          activityName: actMap.get(e.activityId) || '-',
          attachmentFileName: fileMap.get(e.attachmentFileId) || '',
        };
      })
      .sort((a, b) => (b.date || b.createdAt).localeCompare(a.date || a.createdAt));

    return { success: true, message: 'สำเร็จ', data: list };
  });
});

app.post('/api/expenses', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const activityId = String(b.activityId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }

  const description = String(b.description || '').trim();
  const date = String(b.date || '').trim();
  const category = String(b.category || '').trim();
  const amount = Number(b.amount);

  if (!description || !date || !category) {
    res.status(400).json({ success: false, message: 'กรุณากรอกวันที่ รายละเอียด และประเภทค่าใช้จ่ายให้ครบถ้วน' });
    return;
  }
  if (Number.isNaN(amount) || amount <= 0) {
    res.status(400).json({ success: false, message: 'จำนวนเงินเบิกจ่ายต้องเป็นตัวเลขและมากกว่า 0' });
    return;
  }

  const currentProjectSpent = db.expenses
    .filter((e) => e.projectId === projectId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (currentProjectSpent + amount > Number(project.budget || 0)) {
    const remaining = Math.max(0, Number(project.budget || 0) - currentProjectSpent);
    res.status(400).json({
      success: false,
      message: `ยอดเบิกจ่ายเกินงบประมาณคงเหลือของโครงการ (คงเหลือ ${remaining.toLocaleString()} บาท)`,
    });
    return;
  }

  if (activityId) {
    const act = db.activities.find((a) => a.activityId === activityId && a.projectId === projectId);
    if (!act) {
      res.status(400).json({ success: false, message: 'กิจกรรมที่เลือกไม่ถูกต้อง' });
      return;
    }
    const actSpent = db.expenses
      .filter((e) => e.activityId === activityId)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    if (actSpent + amount > Number(act.budget || 0)) {
      const actRem = Math.max(0, Number(act.budget || 0) - actSpent);
      res.status(400).json({
        success: false,
        message: `ยอดเบิกจ่ายเกินงบประมาณคงเหลือของกิจกรรม "${act.name}" (คงเหลือ ${actRem.toLocaleString()} บาท)`,
      });
      return;
    }
  }

  const expenseCount = db.expenses.filter((e) => e.projectId === projectId).length + 1;
  const expense: ExpenseRecord = {
    expenseId: generateId('EXP'),
    projectId,
    activityId,
    itemNo: String(b.itemNo || `EXP-${String(expenseCount).padStart(3, '0')}`).trim(),
    date,
    description,
    category,
    amount,
    docNo: String(b.docNo || '').trim(),
    requester: String(b.requester || user.fullName).trim(),
    status: (['รออนุมัติ', 'อนุมัติแล้ว', 'เบิกจ่ายแล้ว'].includes(b.status) ? b.status : 'เบิกจ่ายแล้ว') as ExpenseRecord['status'],
    notes: String(b.notes || '').trim(),
    attachmentFileId: String(b.attachmentFileId || '').trim(),
    createdAt: nowIso(),
    createdBy: user.fullName,
  };

  db.expenses.unshift(expense);
  addAuditLog(db, user, 'เพิ่มรายการเบิกจ่าย', `เบิกจ่าย "${description}" จำนวน ${amount.toLocaleString()} บาท`, expense.expenseId);
  await saveDb(db);
  res.json({
    success: true,
    message: 'บันทึกรายการเบิกจ่ายสำเร็จ',
    data: { expense, project: computeProjectMetrics(project, db) },
  });
});

app.put('/api/expenses/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const exp = db.expenses.find((e) => e.expenseId === req.params.id);
  if (!exp) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการเบิกจ่าย' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === exp.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขรายการเบิกจ่ายนี้' });
    return;
  }

  const b = req.body || {};
  const activityId = String(b.activityId ?? exp.activityId).trim();
  const description = String(b.description || '').trim();
  const date = String(b.date || '').trim();
  const category = String(b.category || '').trim();
  const amount = Number(b.amount);

  if (!description || !date || !category) {
    res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลการเบิกจ่ายให้ครบถ้วน' });
    return;
  }
  if (Number.isNaN(amount) || amount <= 0) {
    res.status(400).json({ success: false, message: 'จำนวนเงินต้องเป็นตัวเลขและมากกว่า 0' });
    return;
  }

  const otherSpent = db.expenses
    .filter((e) => e.projectId === project.projectId && e.expenseId !== exp.expenseId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (otherSpent + amount > Number(project.budget || 0)) {
    const rem = Math.max(0, Number(project.budget || 0) - otherSpent);
    res.status(400).json({
      success: false,
      message: `ยอดเบิกจ่ายเกินงบประมาณคงเหลือของโครงการ (บันทึกได้สูงสุด ${rem.toLocaleString()} บาท)`,
    });
    return;
  }

  if (activityId) {
    const act = db.activities.find((a) => a.activityId === activityId && a.projectId === project.projectId);
    if (!act) {
      res.status(400).json({ success: false, message: 'กิจกรรมที่เลือกไม่ถูกต้อง' });
      return;
    }
    const otherActSpent = db.expenses
      .filter((e) => e.activityId === activityId && e.expenseId !== exp.expenseId)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    if (otherActSpent + amount > Number(act.budget || 0)) {
      const rem = Math.max(0, Number(act.budget || 0) - otherActSpent);
      res.status(400).json({
        success: false,
        message: `ยอดเบิกจ่ายเกินงบคงเหลือของกิจกรรม "${act.name}" (สูงสุด ${rem.toLocaleString()} บาท)`,
      });
      return;
    }
  }

  exp.activityId = activityId;
  if (b.itemNo !== undefined) exp.itemNo = String(b.itemNo || '').trim() || exp.itemNo;
  exp.date = date;
  exp.description = description;
  exp.category = category;
  exp.amount = amount;
  if (b.docNo !== undefined) exp.docNo = String(b.docNo || '').trim();
  if (b.requester !== undefined) exp.requester = String(b.requester || '').trim() || exp.requester;
  if (b.status !== undefined && ['รออนุมัติ', 'อนุมัติแล้ว', 'เบิกจ่ายแล้ว'].includes(b.status)) {
    exp.status = b.status as ExpenseRecord['status'];
  }
  if (b.notes !== undefined) exp.notes = String(b.notes || '').trim();
  if (b.attachmentFileId !== undefined) {
    exp.attachmentFileId = String(b.attachmentFileId || '').trim();
  }

  addAuditLog(db, user, 'แก้ไขรายการเบิกจ่าย', `แก้ไข "${description}" จำนวน ${amount.toLocaleString()} บาท`, exp.expenseId);
  await saveDb(db);
  res.json({
    success: true,
    message: 'แก้ไขรายการเบิกจ่ายสำเร็จ',
    data: { expense: exp, project: computeProjectMetrics(project, db) },
  });
});

app.delete('/api/expenses/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.expenses.findIndex((e) => e.expenseId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการเบิกจ่าย' });
    return;
  }
  const exp = db.expenses[idx];
  const project = db.projects.find((p) => p.projectId === exp.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบรายการเบิกจ่ายนี้' });
    return;
  }
  db.expenses.splice(idx, 1);
  addAuditLog(db, user, 'ลบรายการเบิกจ่าย', `ลบ "${exp.description}" จำนวน ${exp.amount.toLocaleString()} บาท`, exp.expenseId);
  await saveDb(db);
  res.json({
    success: true,
    message: 'ลบรายการเบิกจ่ายสำเร็จ',
    data: { project: computeProjectMetrics(project, db) },
  });
});

// ============================================================================
// PROGRESS CRUD & TIMELINE
// ============================================================================
app.get('/api/progress', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'progress', () => {
    const db = loadDb();
    const visibleProjects = new Map<string, ProjectRecord>();
    for (const p of db.projects) {
      visibleProjects.set(p.projectId, p);
    }
    const actMap = new Map<string, string>();
    for (const a of db.activities) {
      actMap.set(a.activityId, a.name);
    }
    const list = db.progress
      .filter((pr) => visibleProjects.has(pr.projectId))
      .map((pr) => ({
        ...pr,
        projectName: visibleProjects.get(pr.projectId)?.name || '-',
        activityId: pr.activityId || '',
        activityName: pr.activityId ? actMap.get(pr.activityId) || pr.activityName || '' : '',
      }))
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate));
    return { success: true, message: 'สำเร็จ', data: list };
  });
});

function deriveStatusFromPercent(currentStatus: string, percent: number): string {
  if (percent >= 100) return 'เสร็จสิ้น';
  if (percent > 0 && (currentStatus === 'ยังไม่เริ่ม' || currentStatus === 'เสร็จสิ้น')) {
    return 'กำลังดำเนินงาน';
  }
  if (percent === 0 && currentStatus === 'เสร็จสิ้น') {
    return 'กำลังดำเนินงาน';
  }
  return currentStatus || 'กำลังดำเนินงาน';
}

function syncProjectProgressFromHistory(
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
    project.progressPercent = anyEntries.length > 0 ? Math.min(100, Math.max(0, Number(anyEntries[0].progressPercent || 0))) : 0;
  }

  project.status = deriveStatusFromPercent(project.status, project.progressPercent);
  project.updatedAt = now;
  project.updatedBy = actorUserId;
}

app.post('/api/progress', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  const activityId = String(b.activityId || '').trim();
  let linkedAct: ActivityRecord | undefined;
  if (activityId) {
    linkedAct = db.activities.find((a) => a.activityId === activityId && a.projectId === projectId);
    if (!linkedAct) {
      res.status(400).json({ success: false, message: 'ไม่พบกิจกรรมย่อยที่เลือกในโครงการนี้' });
      return;
    }
  }

  const reportDate = String(b.reportDate || '').trim();
  const detail = String(b.detail || '').trim();
  const progressPercent = Number(b.progressPercent);
  if (!reportDate || !detail) {
    res.status(400).json({ success: false, message: 'กรุณากรอกวันที่รายงานและรายละเอียดการดำเนินงาน' });
    return;
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    res.status(400).json({ success: false, message: 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0 ถึง 100' });
    return;
  }

  const item: ProgressRecord = {
    progressId: generateId('PRG'),
    projectId,
    activityId: linkedAct ? linkedAct.activityId : '',
    activityName: linkedAct ? linkedAct.name : '',
    reportDate,
    detail,
    achievement: String(b.achievement || '').trim(),
    problem: String(b.problem || '').trim(),
    solution: String(b.solution || '').trim(),
    progressPercent,
    recordedBy: user.userId,
    recordedByName: user.fullName,
    imageFileIds: Array.isArray(b.imageFileIds) ? b.imageFileIds.map(String) : [],
    attachmentFileIds: Array.isArray(b.attachmentFileIds) ? b.attachmentFileIds.map(String) : [],
    reviewComment: '',
    createdAt: nowIso(),
  };

  db.progress.unshift(item);
  syncProjectProgressFromHistory(db, project, user.userId, linkedAct ? [linkedAct.activityId] : []);

  addAuditLog(
    db,
    user,
    'บันทึกความก้าวหน้า',
    `รายงานความก้าวหน้า "${project.name}"${linkedAct ? ` (${linkedAct.name})` : ''} (${progressPercent}%)`,
    item.progressId
  );
  await saveDb(db);
  res.json({
    success: true,
    message: 'บันทึกความก้าวหน้าสำเร็จ',
    data: { ...item, projectName: project.name, activityName: linkedAct?.name || '' },
  });
});

app.put('/api/progress/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const item = db.progress.find((pr) => pr.progressId === req.params.id);
  if (!item) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการความก้าวหน้า' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === item.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขความก้าวหน้านี้' });
    return;
  }

  const b = req.body || {};
  const reportDate = String(b.reportDate || '').trim();
  const detail = String(b.detail || '').trim();
  const progressPercent = Number(b.progressPercent);
  if (!reportDate || !detail) {
    res.status(400).json({ success: false, message: 'กรุณากรอกวันที่รายงานและรายละเอียดการดำเนินงาน' });
    return;
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    res.status(400).json({ success: false, message: 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0 ถึง 100' });
    return;
  }

  const prevActivityId = item.activityId || '';
  if (b.activityId !== undefined) {
    const nextActId = String(b.activityId || '').trim();
    if (!nextActId) {
      item.activityId = '';
      item.activityName = '';
    } else {
      const linkedAct = db.activities.find((a) => a.activityId === nextActId && a.projectId === item.projectId);
      if (!linkedAct) {
        res.status(400).json({ success: false, message: 'ไม่พบกิจกรรมย่อยที่เลือกในโครงการนี้' });
        return;
      }
      item.activityId = linkedAct.activityId;
      item.activityName = linkedAct.name;
    }
  }

  item.reportDate = reportDate;
  item.detail = detail;
  if (b.achievement !== undefined) item.achievement = String(b.achievement || '').trim();
  if (b.problem !== undefined) item.problem = String(b.problem || '').trim();
  if (b.solution !== undefined) item.solution = String(b.solution || '').trim();
  item.progressPercent = progressPercent;
  if (Array.isArray(b.imageFileIds) && b.imageFileIds.length > 0) {
    item.imageFileIds = [...item.imageFileIds, ...b.imageFileIds.map(String)];
  }
  if (Array.isArray(b.attachmentFileIds) && b.attachmentFileIds.length > 0) {
    item.attachmentFileIds = [...item.attachmentFileIds, ...b.attachmentFileIds.map(String)];
  }

  syncProjectProgressFromHistory(
    db,
    project,
    user.userId,
    [prevActivityId, item.activityId || ''].filter(Boolean)
  );
  addAuditLog(db, user, 'แก้ไขความก้าวหน้า', `แก้ไขรายงานความก้าวหน้า "${project.name}" (${progressPercent}%)`, item.progressId);
  await saveDb(db);
  const actName = item.activityId ? db.activities.find((a) => a.activityId === item.activityId)?.name || item.activityName || '' : '';
  res.json({
    success: true,
    message: 'แก้ไขความก้าวหน้าสำเร็จ',
    data: { ...item, projectName: project.name, activityName: actName },
  });
});

app.delete('/api/progress/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.progress.findIndex((pr) => pr.progressId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการความก้าวหน้า' });
    return;
  }
  const item = db.progress[idx];
  const project = db.projects.find((p) => p.projectId === item.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบรายการความก้าวหน้านี้' });
    return;
  }

  db.progress.splice(idx, 1);
  syncProjectProgressFromHistory(db, project, user.userId, item.activityId ? [item.activityId] : []);
  addAuditLog(db, user, 'ลบความก้าวหน้า', `ลบรายงานความก้าวหน้า "${project.name}"`, item.progressId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบรายการความก้าวหน้าสำเร็จ' });
});

app.post('/api/progress/:id/comment', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const item = db.progress.find((pr) => pr.progressId === req.params.id);
  if (!item) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการความก้าวหน้า' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === item.projectId);
  item.reviewComment = String(req.body?.reviewComment ?? '').trim().slice(0, 2000);
  addAuditLog(db, user, 'ตรวจความก้าวหน้า', `ให้ความเห็นความก้าวหน้าโครงการ "${project?.name || item.projectId}"`, item.progressId);
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกความคิดเห็นสำเร็จ', data: item });
});

// ============================================================================
// REPORTS CRUD
// ============================================================================
app.get('/api/reports', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'reports', () => {
    const db = loadDb();
    const visibleProjectIds = new Set(db.projects.map((p) => p.projectId));
    const reports = db.reports.filter((r) => visibleProjectIds.has(r.projectId));
    return { success: true, message: 'สำเร็จ', data: reports };
  });
});

app.post('/api/reports', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }

  const now = nowIso();
  const existing = b.reportId ? db.reports.find((r) => r.reportId === b.reportId && r.projectId === projectId) : null;
  if (existing) {
    if (!req.isAdmin) {
      res.status(401).json({ success: false, message: 'กรุณากรอกรหัสผ่านก่อนแก้ไขหรือเปลี่ยนแปลงรายงานผลโครงการ' });
      return;
    }
    existing.title = String(b.title || existing.title).trim();
    existing.docNumber = String(b.docNumber || '').trim();
    existing.summary = String(b.summary || '').trim();
    existing.kpiResult = String(b.kpiResult || '').trim();
    existing.problems = String(b.problems || '').trim();
    existing.recommendations = String(b.recommendations || '').trim();
    existing.activityImageIds = Array.isArray(b.activityImageIds) ? b.activityImageIds.map(String) : [];
    existing.attachmentFileIds = Array.isArray(b.attachmentFileIds) ? b.attachmentFileIds.map(String) : [];
    existing.preparedBy = String(b.preparedBy || user.fullName).trim();
    existing.approvedBy = String(b.approvedBy || db.settings.executiveName).trim();
    existing.status = (['ฉบับร่าง', 'เสนอรายงาน', 'อนุมัติแล้ว'].includes(b.status) ? b.status : existing.status) as ReportRecord['status'];
    existing.updatedAt = now;
    addAuditLog(db, user, 'แก้ไขรายงานผล', `ปรับปรุงรายงานผลโครงการ "${project.name}"`, existing.reportId);
    await saveDb(db);
    res.json({ success: true, message: 'บันทึกรายงานผลโครงการสำเร็จ', data: existing });
    return;
  }

  const report: ReportRecord = {
    reportId: generateId('RPT'),
    projectId,
    title: String(b.title || `รายงานผลการดำเนินงาน${project.name}`).trim(),
    docNumber: String(b.docNumber || '').trim(),
    summary: String(b.summary || '').trim(),
    kpiResult: String(b.kpiResult || '').trim(),
    problems: String(b.problems || '').trim(),
    recommendations: String(b.recommendations || '').trim(),
    activityImageIds: Array.isArray(b.activityImageIds) ? b.activityImageIds.map(String) : [],
    attachmentFileIds: Array.isArray(b.attachmentFileIds) ? b.attachmentFileIds.map(String) : [],
    preparedBy: String(b.preparedBy || user.fullName).trim(),
    approvedBy: String(b.approvedBy || db.settings.executiveName).trim(),
    status: (['ฉบับร่าง', 'เสนอรายงาน', 'อนุมัติแล้ว'].includes(b.status) ? b.status : 'ฉบับร่าง') as ReportRecord['status'],
    createdAt: now,
    updatedAt: now,
  };
  db.reports.unshift(report);
  addAuditLog(db, user, 'จัดทำรายงานผล', `จัดทำรายงานผลโครงการ "${project.name}"`, report.reportId);
  await saveDb(db);
  res.json({ success: true, message: 'สร้างรายงานผลโครงการสำเร็จ', data: report });
});

// ============================================================================
// FILE MANAGEMENT (Structured Drive Hierarchy: ฝ่ายงาน > ปีงบประมาณ > ชื่อโครงการ)
// ============================================================================
app.get('/api/files', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const projectId = String(req.query.projectId || '').trim();
  sendCachedJson(req, res, `files:${projectId}`, () => {
    const db = loadDb();
    const visibleProjects = new Map<string, ProjectRecord>();
    const allProjectsMap = new Map<string, ProjectRecord>();
    for (const p of db.projects) {
      allProjectsMap.set(p.projectId, p);
      visibleProjects.set(p.projectId, p);
    }
    const deptMap = new Map(db.departments.map((d) => [d.departmentId, d.name]));
    const files = db.files
      .filter((f) => {
        if (f.category === 'branding') return false;
        if (projectId && f.projectId !== projectId) return false;
        return !f.projectId || visibleProjects.has(f.projectId);
      })
      .map((f) => ({
        ...f,
        projectName: allProjectsMap.get(f.projectId)?.name || '-',
        departmentName: deptMap.get(f.departmentId) || '-',
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return { success: true, message: 'สำเร็จ', data: files };
  });
});

app.post('/api/files/upload', requireAuth, upload.single('file'), async (req: AuthenticatedRequest, res: Response) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ success: false, message: 'กรุณาเลือกไฟล์ที่ต้องการอัปโหลด' });
    return;
  }

  const cleanupTemp = () => {
    if (fs.existsSync(uploaded.path)) {
      fs.unlinkSync(uploaded.path);
    }
  };

  try {
    const db = loadDb();
    const user = req.authUser!;
    const projectId = String(req.body?.projectId || '').trim();
    const category = String(req.body?.category || 'document') as FileRecord['category'];

    if (category === 'branding' && !req.isAdmin) {
      cleanupTemp();
      res.status(403).json({ success: false, message: 'เฉพาะ Admin เท่านั้นที่อัปโหลด Logo/Banner ได้' });
      return;
    }

    const originalName = Buffer.from(uploaded.originalname, 'latin1').toString('utf8');
    const fileId = String(req.body?.fileId || generateId('FILE')).trim();
    const requestedFolderPath = String(req.body?.folderPath || '').trim();
    const folderPath =
      category === 'branding'
        ? 'System_Branding'
        : requestedFolderPath || `Projects/${sanitizeSegment(projectId || 'general', 'general')}`;

    const destPath = safeResolveDrivePath(folderPath, `${fileId}_${originalName}`);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.renameSync(uploaded.path, destPath);

    const fileBuffer = fs.readFileSync(destPath);
    if (HAS_KV && uploaded.size <= KV_MAX_FILE_BYTES) {
      await kvSetString(`${KV_FILE_PREFIX}${fileId}`, fileBuffer.toString('base64'));
    }

    const uploadedDrive = await uploadBufferToGoogleServer(db, folderPath, originalName, uploaded.mimetype, fileBuffer);
    const driveFileId = uploadedDrive.driveFileId;
    const driveWebViewLink = uploadedDrive.driveWebViewLink;
    const driveFolderId = uploadedDrive.driveFolderId;

    const record: FileRecord = {
      fileId,
      projectId: category === 'branding' ? '' : projectId,
      departmentId: '',
      fiscalYear: '',
      folderPath,
      originalName,
      mimeType: uploaded.mimetype,
      size: uploaded.size,
      category: ['document', 'image', 'expense', 'progress', 'report', 'branding'].includes(category)
        ? category
        : 'document',
      uploadedBy: user.userId,
      uploadedByName: user.fullName,
      driveFileId,
      driveWebViewLink,
      driveFolderId,
      createdAt: nowIso(),
    };
    db.files.unshift(record);
    await saveDb(db);

    const publicUrl =
      category === 'branding'
        ? driveFileId
          ? `/api/files/drive/${encodeURIComponent(driveFileId)}/view`
          : `/api/public/branding/${encodeURIComponent(fileId)}`
        : undefined;

    res.json({
      success: true,
      message: driveFileId ? 'อัปโหลดไฟล์ไปยัง Google Drive และระบบสำเร็จ' : 'อัปโหลดไฟล์สำเร็จ',
      data: {
        ...record,
        ...(publicUrl ? { publicUrl } : {}),
      },
    });
  } catch {
    cleanupTemp();
    res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดในการจัดเก็บไฟล์' });
  }
});

const driveViewCache = new Map<string, { buf: Buffer; mimeType: string; etag: string }>();
const driveViewInflight = new Map<string, Promise<{ buf: Buffer; mimeType: string; etag: string } | null>>();

function detectImageMimeType(buf: Buffer, fallback = 'image/png'): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return 'image/gif';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  const head = buf.subarray(0, 256).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return fallback;
}

async function resolveDriveViewAsset(
  driveFileId: string
): Promise<{ buf: Buffer; mimeType: string; etag: string } | null> {
  const mem = driveViewCache.get(driveFileId);
  if (mem) return mem;

  const existingPromise = driveViewInflight.get(driveFileId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const db = loadDb();
    const matchedRecord = db.files.find((f) => f.driveFileId === driveFileId);
    let buf: Buffer | null = null;

    if (matchedRecord) {
      buf = await resolveFileBuffer(matchedRecord);
    }

    const viewCacheDir = path.join(DATA_DIR, 'drive_view_cache');
    const diskCachePath = path.join(viewCacheDir, sanitizeSegment(driveFileId, 'drive_asset'));
    if (!buf && fs.existsSync(diskCachePath)) {
      try {
        const diskBuf = fs.readFileSync(diskCachePath);
        if (diskBuf.length > 0) buf = diskBuf;
      } catch {
        // ignore cache read error
      }
    }

    if (!buf) {
      const mode = getServerGoogleSyncMode();
      try {
        if (mode === 'apps-script') {
          buf = await gasDownloadFile(driveFileId);
        } else if (mode === 'service-account') {
          const saToken = await getServiceAccountAccessToken();
          buf = await downloadFileFromDrive(saToken, driveFileId);
        }
      } catch {
        buf = null;
      }
      if (buf && buf.length > 0) {
        fs.promises
          .mkdir(viewCacheDir, { recursive: true })
          .then(() => fs.promises.writeFile(diskCachePath, buf!))
          .catch(() => {});
      }
    }

    if (!buf || buf.length === 0) return null;
    const mimeType = detectImageMimeType(buf, matchedRecord?.mimeType || 'image/png');
    const etag = `W/"drv-${driveFileId}-${buf.length}"`;
    const entry = { buf, mimeType, etag };
    if (driveViewCache.size >= 40) {
      const oldest = driveViewCache.keys().next().value;
      if (oldest) driveViewCache.delete(oldest);
    }
    driveViewCache.set(driveFileId, entry);
    return entry;
  })().finally(() => {
    if (driveViewInflight.get(driveFileId) === promise) {
      driveViewInflight.delete(driveFileId);
    }
  });

  driveViewInflight.set(driveFileId, promise);
  return promise;
}

app.get('/api/files/drive/:driveFileId/view', async (req: Request, res: Response) => {
  const driveFileId = String(req.params.driveFileId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(driveFileId)) {
    res.status(400).json({ success: false, message: 'รหัสไฟล์ไม่ถูกต้อง' });
    return;
  }
  const asset = await resolveDriveViewAsset(driveFileId);
  if (!asset) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์บน Google Drive' });
    return;
  }
  if (req.headers['if-none-match'] === asset.etag) {
    res.status(304).end();
    return;
  }
  res.setHeader('ETag', asset.etag);
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  res.send(asset.buf);
});

app.delete('/api/files/drive/:driveFileId', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const driveFileId = String(req.params.driveFileId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(driveFileId)) {
    res.status(400).json({ success: false, message: 'รหัสไฟล์ไม่ถูกต้อง' });
    return;
  }
  try {
    const mode = getServerGoogleSyncMode();
    if (mode === 'apps-script') {
      await gasTrashFile(driveFileId);
    } else if (mode === 'service-account') {
      const saToken = await getServiceAccountAccessToken();
      await trashDriveFile(saToken, driveFileId);
    }
  } catch {
    // ignore drive trash errors
  }
  res.json({ success: true, message: 'ลบไฟล์บน Drive เรียบร้อย' });
});

app.get('/api/files/:id/view', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const existingFile = db.files.find((f) => f.fileId === req.params.id);
  const file: FileRecord | null = existingFile || (req.query.driveFileId || req.query.name
    ? {
        fileId: String(req.params.id),
        projectId: '',
        departmentId: '',
        fiscalYear: '',
        folderPath: String(req.query.folderPath || ''),
        originalName: String(req.query.name || 'file'),
        mimeType: String(req.query.mime || 'application/octet-stream'),
        size: 0,
        category: 'document',
        uploadedBy: '',
        uploadedByName: '',
        driveFileId: String(req.query.driveFileId || ''),
        createdAt: nowIso(),
      }
    : null);

  if (!file) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์ที่ต้องการ' });
    return;
  }
  const buf = await resolveFileBuffer(file);
  if (!buf) {
    res.status(404).json({ success: false, message: 'ไม่พบตัวไฟล์ในระบบจัดเก็บ' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(buf);
});

app.get('/api/files/:id/download', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const existingFile = db.files.find((f) => f.fileId === req.params.id);
  const file: FileRecord | null = existingFile || (req.query.driveFileId || req.query.name
    ? {
        fileId: String(req.params.id),
        projectId: '',
        departmentId: '',
        fiscalYear: '',
        folderPath: String(req.query.folderPath || ''),
        originalName: String(req.query.name || 'file'),
        mimeType: String(req.query.mime || 'application/octet-stream'),
        size: 0,
        category: 'document',
        uploadedBy: '',
        uploadedByName: '',
        driveFileId: String(req.query.driveFileId || ''),
        createdAt: nowIso(),
      }
    : null);

  if (!file) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์ที่ต้องการ' });
    return;
  }
  const buf = await resolveFileBuffer(file);
  if (!buf) {
    res.status(404).json({ success: false, message: 'ไม่พบตัวไฟล์ในระบบจัดเก็บ' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.send(buf);
});

app.delete('/api/files/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.files.findIndex((f) => f.fileId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลไฟล์' });
    return;
  }
  const file = db.files[idx];
  try {
    const absPath = safeResolveDrivePath(file.folderPath, `${file.fileId}_${file.originalName}`);
    if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    if (HAS_KV) await kvDelKey(`${KV_FILE_PREFIX}${file.fileId}`);
    if (file.driveFileId && !db.settings.googleDisconnected) {
      const mode = getServerGoogleSyncMode();
      if (mode === 'apps-script') {
        await gasTrashFile(file.driveFileId);
      } else if (mode === 'service-account') {
        const saToken = await getServiceAccountAccessToken();
        await trashDriveFile(saToken, file.driveFileId);
      }
    }
  } catch {
    // ignore missing
  }
  db.files.splice(idx, 1);
  addAuditLog(db, user, 'ลบไฟล์', `ลบไฟล์ "${file.originalName}"`, file.fileId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบไฟล์สำเร็จ' });
});

// ============================================================================
// SETTINGS, AUDIT LOGS & BACKUP ZIP (Admin only)
// ============================================================================
app.get('/api/settings', requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  res.json({ success: true, message: 'สำเร็จ', data: toPublicSettings(db) });
});

app.put('/api/settings', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser!;
  const b = req.body || {};

  const systemName = String(b.systemName || '').trim();
  const schoolName = String(b.schoolName || '').trim();
  if (!systemName || !schoolName) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อระบบและชื่อสถานศึกษา/หน่วยงาน' });
    return;
  }

  db.settings.systemName = systemName;
  db.settings.schoolName = schoolName;
  db.settings.address = String(b.address || '').trim();
  db.settings.affiliation = String(b.affiliation || '').trim();
  if (b.logoUrl !== undefined) db.settings.logoUrl = String(b.logoUrl || '').trim();
  if (b.bannerUrl !== undefined) db.settings.bannerUrl = String(b.bannerUrl || '').trim();
  db.settings.executiveName = String(b.executiveName || '').trim();
  db.settings.defaultFiscalYear = String(b.defaultFiscalYear || db.settings.defaultFiscalYear).trim();
  db.settings.footerText = String(b.footerText || '').trim();
  if (b.externalUpdateWebAppUrl !== undefined) {
    const rawWebAppUrl = String(b.externalUpdateWebAppUrl || '').trim();
    if (!rawWebAppUrl) {
      db.settings.externalUpdateWebAppUrl = '';
    } else {
      try {
        const parsedUrl = new URL(rawWebAppUrl);
        if (
          parsedUrl.protocol === 'https:' &&
          (parsedUrl.hostname === 'script.google.com' || parsedUrl.hostname === 'script.googleusercontent.com')
        ) {
          db.settings.externalUpdateWebAppUrl = rawWebAppUrl;
        }
      } catch {
        // ignore invalid external web app url
      }
    }
  }

  if (Array.isArray(b.fiscalYears)) {
    db.settings.fiscalYears = b.fiscalYears.map((v: unknown) => String(v).trim()).filter(Boolean);
  }
  if (Array.isArray(b.budgetTypes)) {
    db.settings.budgetTypes = b.budgetTypes.map((v: unknown) => String(v).trim()).filter(Boolean);
  }
  if (Array.isArray(b.expenseCategories)) {
    db.settings.expenseCategories = b.expenseCategories.map((v: unknown) => String(v).trim()).filter(Boolean);
  }
  if (Array.isArray(b.projectStatuses)) {
    db.settings.projectStatuses = b.projectStatuses.map((v: unknown) => String(v).trim()).filter(Boolean);
  }

  const newAdminPassword = String(b.newAdminPassword || '').trim();
  if (newAdminPassword) {
    if (newAdminPassword.length < 6) {
      res.status(400).json({ success: false, message: 'รหัสผ่าน Admin ใหม่ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
      return;
    }
    const hashed = await hashPasswordAsync(newAdminPassword);
    db.settings.adminPasswordHash = hashed;
    const adminUser = db.users.find((u) => u.username === 'admin' && u.role === 'admin');
    if (adminUser) {
      adminUser.passwordHash = hashed;
      adminUser.updatedAt = nowIso();
    }
  }

  db.settings.updatedAt = nowIso();
  addAuditLog(
    db,
    user,
    'เปลี่ยน Settings',
    newAdminPassword ? 'อัปเดตการตั้งค่าระบบและเปลี่ยนรหัสผ่าน Admin' : 'อัปเดตการตั้งค่าระบบ',
    'SETTINGS'
  );
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกการตั้งค่าระบบสำเร็จ', data: toPublicSettings(db) });
});

app.patch('/api/settings/branding', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser!;
  const b = req.body || {};
  if (b.logoUrl !== undefined) {
    db.settings.logoUrl = String(b.logoUrl || '').trim();
  }
  if (b.bannerUrl !== undefined) {
    db.settings.bannerUrl = String(b.bannerUrl || '').trim();
  }
  db.settings.updatedAt = nowIso();
  addAuditLog(db, user, 'เปลี่ยน Settings', 'อัปเดตภาพ Logo/Banner ของระบบ', 'SETTINGS');
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกภาพระบบเรียบร้อยแล้ว', data: toPublicSettings(db) });
});

app.get('/api/logs', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const limit = Math.min(500, Number(req.query.limit || 250));
  sendCachedJson(req, res, `logs:${limit}`, () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: db.logs.slice(0, limit) };
  });
});

interface BackupJobState {
  jobId: string;
  status: 'building' | 'ready' | 'error';
  totalFiles: number;
  resolvedFiles: number;
  missingFiles: string[];
  filePath: string;
  filename: string;
  zipSize: number;
  createdAt: number;
  error?: string;
}

const backupJobs = new Map<string, BackupJobState>();
const BACKUP_JOB_TTL_MS = 15 * 60 * 1000;
const ALREADY_COMPRESSED_EXTS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.zip',
  '.rar',
  '.7z',
  '.gz',
  '.docx',
  '.xlsx',
  '.pptx',
  '.mp4',
  '.mp3',
  '.avi',
  '.mov',
]);

function cleanupExpiredBackupJobs(): void {
  const cutoff = Date.now() - BACKUP_JOB_TTL_MS;
  for (const [id, job] of backupJobs.entries()) {
    if (job.createdAt < cutoff) {
      backupJobs.delete(id);
      if (job.filePath && fs.existsSync(job.filePath)) {
        fs.promises.unlink(job.filePath).catch(() => {});
      }
    }
  }
  try {
    ensureDirectories();
    for (const entry of fs.readdirSync(TEMP_BACKUP_DIR)) {
      const fullPath = path.join(TEMP_BACKUP_DIR, entry);
      try {
        const st = fs.statSync(fullPath);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function sanitizeZipEntryPath(folderPath: string, fileName: string): string {
  const folderParts = String(folderPath || 'ทั่วไป')
    .split(/[/\\]+/)
    .map((p) => sanitizeSegment(p, 'folder'))
    .filter(Boolean);
  const cleanFile = sanitizeSegment(fileName, 'file');
  return ['drive_files', ...folderParts, cleanFile].join('/');
}

async function buildBackupZipToFile(
  user: UserRecord,
  onProgress?: (update: { totalFiles: number; resolvedFiles: number; missingFiles: string[] }) => void
): Promise<{ filePath: string; filename: string; zipSize: number; missingFiles: string[] }> {
  ensureDirectories();
  cleanupExpiredBackupJobs();

  const db = loadDb();
  const zip = new JSZip();

  const safeUsers = db.users.map((u) => sanitizeUser(u, db.departments));
  const safeSettings = toPublicSettings(db);

  const jsonZipOpts = { compression: 'DEFLATE' as const, compressionOptions: { level: 6 } };
  zip.file('sheets/Settings.json', JSON.stringify(safeSettings, null, 2), jsonZipOpts);
  zip.file('sheets/Users.json', JSON.stringify(safeUsers, null, 2), jsonZipOpts);
  zip.file('sheets/Departments.json', JSON.stringify(db.departments, null, 2), jsonZipOpts);
  zip.file('sheets/Projects.json', JSON.stringify(db.projects, null, 2), jsonZipOpts);
  zip.file('sheets/Activities.json', JSON.stringify(db.activities, null, 2), jsonZipOpts);
  zip.file('sheets/Expenses.json', JSON.stringify(db.expenses, null, 2), jsonZipOpts);
  zip.file('sheets/Progress.json', JSON.stringify(db.progress, null, 2), jsonZipOpts);
  zip.file('sheets/Reports.json', JSON.stringify(db.reports, null, 2), jsonZipOpts);
  zip.file('sheets/Files.json', JSON.stringify(db.files, null, 2), jsonZipOpts);
  zip.file('sheets/Logs.json', JSON.stringify(db.logs, null, 2), jsonZipOpts);
  zip.file('sheets/ProjectStatuses.json', JSON.stringify(db.projectStatuses || [], null, 2), jsonZipOpts);

  zip.file(
    'sheets_csv/Projects.csv',
    toCsv(db.projects as unknown as Record<string, unknown>[], [
      { key: 'projectId', label: 'projectId' },
      { key: 'projectCode', label: 'รหัสโครงการ' },
      { key: 'name', label: 'ชื่อโครงการ' },
      { key: 'fiscalYear', label: 'ปีงบประมาณ' },
      { key: 'departmentId', label: 'departmentId' },
      { key: 'responsibleName', label: 'ผู้รับผิดชอบ' },
      { key: 'budget', label: 'งบประมาณที่ได้รับ' },
      { key: 'status', label: 'สถานะ' },
      { key: 'progressPercent', label: 'ความก้าวหน้า' },
    ]),
    jsonZipOpts
  );
  zip.file(
    'sheets_csv/Expenses.csv',
    toCsv(db.expenses as unknown as Record<string, unknown>[], [
      { key: 'expenseId', label: 'expenseId' },
      { key: 'projectId', label: 'projectId' },
      { key: 'date', label: 'วันที่' },
      { key: 'description', label: 'รายละเอียด' },
      { key: 'category', label: 'ประเภทค่าใช้จ่าย' },
      { key: 'amount', label: 'จำนวนเงิน' },
      { key: 'status', label: 'สถานะ' },
    ]),
    jsonZipOpts
  );
  zip.file(
    'sheets_csv/ProjectStatuses.csv',
    toCsv((db.projectStatuses || []) as unknown as Record<string, unknown>[], [
      { key: 'statusId', label: 'statusId' },
      { key: 'itemOrder', label: 'ลำดับ' },
      { key: 'fiscalYear', label: 'ปีงบประมาณ' },
      { key: 'planProjectActivity', label: 'แผนงานงบประมาณ/ผลผลิต/โครงการ/กิจกรรม' },
      { key: 'unit', label: 'หน่วยนับ' },
      { key: 'target', label: 'เป้าหมาย' },
      { key: 'budget', label: 'งบประมาณ' },
      { key: 'implementingUnit', label: 'หน่วยดำเนินการ' },
      { key: 'q1', label: 'ไตรมาสที่ 1' },
      { key: 'q2', label: 'ไตรมาสที่ 2' },
      { key: 'q3', label: 'ไตรมาสที่ 3' },
      { key: 'q4', label: 'ไตรมาสที่ 4' },
      { key: 'approvalDate', label: 'วัน เดือน ปี' },
      { key: 'approvalStatus', label: 'อนุมัติ/ยังไม่อนุมัติ' },
      { key: 'isLoan', label: 'ยืมเงิน' },
      { key: 'isProcurement', label: 'จัดซื้อ/จัดจ้าง' },
      { key: 'isHiredOperation', label: 'จ้างดำเนินงาน' },
      { key: 'isActivityCompleted', label: 'ดำเนินกิจกรรมแล้ว' },
      { key: 'refundRemaining', label: 'คืนเงินเหลือจ่าย' },
      { key: 'refundBudget', label: 'คืนเงินงบประมาณ' },
      { key: 'recordedInBpm', label: 'บันทึกผลการดำเนินงานในระบบ BPM' },
      { key: 'notes', label: 'หมายเหตุ' },
    ]),
    jsonZipOpts
  );

  const filesSnapshot = [...db.files];
  const totalFiles = filesSnapshot.length;
  let resolvedFiles = 0;
  const missingFiles: string[] = [];
  const includedFiles: Array<{ fileId: string; originalName: string; size: number }> = [];

  onProgress?.({ totalFiles, resolvedFiles: 0, missingFiles: [] });

  const queue = [...filesSnapshot];
  const concurrency = Math.min(5, Math.max(1, queue.length));
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const f = queue.shift();
        if (!f) break;
        const buf = await resolveFileBuffer(f);
        resolvedFiles += 1;
        if (buf && buf.length > 0) {
          const ext = path.extname(f.originalName || '').toLowerCase();
          const useStore = ALREADY_COMPRESSED_EXTS.has(ext);
          const entryPath = sanitizeZipEntryPath(f.folderPath, `${f.fileId}_${f.originalName}`);
          zip.file(entryPath, buf, {
            compression: useStore ? 'STORE' : 'DEFLATE',
            ...(useStore ? {} : { compressionOptions: { level: 1 } }),
          });
          includedFiles.push({ fileId: f.fileId, originalName: f.originalName, size: buf.length });
        } else {
          missingFiles.push(`${f.fileId}: ${f.originalName}`);
        }
        onProgress?.({ totalFiles, resolvedFiles, missingFiles: [...missingFiles] });
      }
    })
  );

  zip.file(
    'sheets/Backup_Manifest.json',
    JSON.stringify(
      {
        createdAt: nowIso(),
        totalFiles,
        includedCount: includedFiles.length,
        missingFiles,
        includedFiles,
      },
      null,
      2
    ),
    jsonZipOpts
  );

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T-]/g, '');
  const filename = `project_backup_${stamp}.zip`;
  const filePath = path.join(TEMP_BACKUP_DIR, `backup_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.zip`);

  await new Promise<void>((resolve, reject) => {
    const outStream = fs.createWriteStream(filePath);
    outStream.on('finish', () => resolve());
    outStream.on('error', reject);
    zip
      .generateNodeStream({ type: 'nodebuffer', streamFiles: true })
      .on('error', reject)
      .pipe(outStream);
  });

  const stat = fs.statSync(filePath);

  try {
    const latestDb = loadDb();
    addAuditLog(latestDb, user, 'สำรองข้อมูล', 'ดาวน์โหลดไฟล์สำรองข้อมูลทั้งระบบ (.zip)', 'BACKUP');
    await saveDb(latestDb);
  } catch {
    // Non-fatal: never abort completed backup ZIP if audit log persistence/sync warns
  }

  return { filePath, filename, zipSize: stat.size, missingFiles };
}

function streamZipFileResponse(res: Response, filePath: string, filename: string, zipSize: number, unlinkAfter = false): void {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', String(zipSize));
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  const readStream = fs.createReadStream(filePath);
  if (unlinkAfter) {
    res.on('close', () => {
      fs.promises.unlink(filePath).catch(() => {});
    });
  }
  readStream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'ไม่สามารถอ่านไฟล์สำรองข้อมูลได้' });
    } else {
      res.end();
    }
  });
  readStream.pipe(res);
}

app.post('/api/backup/jobs', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  cleanupExpiredBackupJobs();
  const db = loadDb();
  const user = req.authUser!;
  const jobId = generateId('BKP');
  const job: BackupJobState = {
    jobId,
    status: 'building',
    totalFiles: db.files.length,
    resolvedFiles: 0,
    missingFiles: [],
    filePath: '',
    filename: '',
    zipSize: 0,
    createdAt: Date.now(),
  };
  backupJobs.set(jobId, job);

  void buildBackupZipToFile(user, ({ totalFiles, resolvedFiles, missingFiles }) => {
    job.totalFiles = totalFiles;
    job.resolvedFiles = resolvedFiles;
    job.missingFiles = missingFiles;
  })
    .then((result) => {
      job.filePath = result.filePath;
      job.filename = result.filename;
      job.zipSize = result.zipSize;
      job.missingFiles = result.missingFiles;
      job.status = 'ready';
    })
    .catch((err) => {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : 'สร้างไฟล์สำรองข้อมูลไม่สำเร็จ';
    });

  res.json({
    success: true,
    message: 'เริ่มสร้างไฟล์สำรองข้อมูลแล้ว',
    data: {
      jobId: job.jobId,
      status: job.status,
      totalFiles: job.totalFiles,
      resolvedFiles: job.resolvedFiles,
      missingFiles: job.missingFiles,
    },
  });
});

app.get('/api/backup/jobs/:jobId', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const job = backupJobs.get(String(req.params.jobId || ''));
  if (!job) {
    res.status(404).json({ success: false, message: 'ไม่พบงานสำรองข้อมูลหรือไฟล์หมดอายุแล้ว' });
    return;
  }
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      jobId: job.jobId,
      status: job.status,
      totalFiles: job.totalFiles,
      resolvedFiles: job.resolvedFiles,
      missingFiles: job.missingFiles,
      filename: job.filename,
      zipSize: job.zipSize,
      error: job.error,
    },
  });
});

app.get('/api/backup/jobs/:jobId/download', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const job = backupJobs.get(String(req.params.jobId || ''));
  if (!job || job.status !== 'ready' || !job.filePath || !fs.existsSync(job.filePath)) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์สำรองข้อมูล กรุณากดสำรองข้อมูลใหม่อีกครั้ง' });
    return;
  }
  streamZipFileResponse(res, job.filePath, job.filename, job.zipSize, false);
});

app.get('/api/backup/download', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.authUser!;
    const result = await buildBackupZipToFile(user);
    streamZipFileResponse(res, result.filePath, result.filename, result.zipSize, true);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'ไม่สามารถสร้างไฟล์สำรองข้อมูลได้',
      });
    }
  }
});

// ============================================================================
// GOOGLE SHEETS & GOOGLE DRIVE AUTO-PROVISIONING AND FULL SYNC (ZERO-LOGIN)
// ============================================================================
async function uploadBufferToGoogleServer(
  db: DatabaseSchema,
  folderPath: string,
  fileName: string,
  mimeType: string,
  fileBuffer: Buffer
): Promise<{ driveFileId: string; driveWebViewLink: string; driveFolderId: string }> {
  if (db.settings.googleDisconnected) {
    return { driveFileId: '', driveWebViewLink: '', driveFolderId: '' };
  }
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    return { driveFileId: '', driveWebViewLink: '', driveFolderId: '' };
  }
  try {
    if (mode === 'apps-script') {
      const uploaded = await gasUploadFile(folderPath, fileName, mimeType, fileBuffer);
      return {
        driveFileId: uploaded.id,
        driveWebViewLink: uploaded.webViewLink,
        driveFolderId: uploaded.folderId,
      };
    }
    const saToken = await getServiceAccountAccessToken();
    let rootFolderId = getEffectiveGoogleFolderId(db.settings);
    if (!rootFolderId) {
      const targets = await ensureServiceAccountTargets(saToken, db);
      rootFolderId = targets.folderId;
      db.settings.googleDriveFolderId = targets.folderId;
      db.settings.googleDriveFolderUrl = targets.folderUrl;
      db.settings.googleSheetId = targets.sheetId;
      db.settings.googleSheetUrl = targets.sheetUrl;
    }
    const driveFolderId = await ensureProjectDriveHierarchy(saToken, rootFolderId, folderPath);
    const uploaded = await uploadFileToDrive(saToken, driveFolderId, fileName, mimeType, fileBuffer);
    return {
      driveFileId: uploaded.id,
      driveWebViewLink: uploaded.webViewLink,
      driveFolderId,
    };
  } catch {
    return { driveFileId: '', driveWebViewLink: '', driveFolderId: '' };
  }
}

async function syncPendingFilesViaServiceAccount(
  db: DatabaseSchema,
  saToken: string,
  rootFolderId: string
): Promise<number> {
  let uploadedCount = 0;
  for (const file of db.files) {
    if (file.driveFileId) continue;
    const buf = await resolveFileBuffer(file);
    if (!buf) continue;
    const targetFolderId = await ensureProjectDriveHierarchy(saToken, rootFolderId, file.folderPath || 'ทั่วไป');
    const uploaded = await uploadFileToDrive(saToken, targetFolderId, file.originalName, file.mimeType, buf);
    file.driveFolderId = targetFolderId;
    file.driveFileId = uploaded.id;
    file.driveWebViewLink = uploaded.webViewLink;
    uploadedCount += 1;
  }
  return uploadedCount;
}

async function syncPendingFilesViaAppsScript(db: DatabaseSchema): Promise<number> {
  let uploadedCount = 0;
  for (const file of db.files) {
    if (file.driveFileId) continue;
    const buf = await resolveFileBuffer(file);
    if (!buf) continue;
    const uploaded = await gasUploadFile(file.folderPath || 'ทั่วไป', file.originalName, file.mimeType, buf);
    file.driveFolderId = uploaded.folderId;
    file.driveFileId = uploaded.id;
    file.driveWebViewLink = uploaded.webViewLink;
    uploadedCount += 1;
  }
  return uploadedCount;
}

function applyImportedSheetToDb(
  db: DatabaseSchema,
  imported: Partial<SyncableDbView>,
  sheetId: string,
  sheetUrl: string,
  folderId: string,
  folderUrl: string,
  options?: { preserveNonEmptyProjectStatuses?: boolean }
): void {
  const now = nowIso();
  if (imported.settings) {
    const s = imported.settings;
    if (s.systemName) db.settings.systemName = s.systemName;
    if (s.schoolName) db.settings.schoolName = s.schoolName;
    db.settings.address = s.address;
    db.settings.affiliation = s.affiliation;
    db.settings.logoUrl = s.logoUrl;
    db.settings.bannerUrl = s.bannerUrl;
    db.settings.executiveName = s.executiveName;
    if (s.defaultFiscalYear) db.settings.defaultFiscalYear = s.defaultFiscalYear;
    db.settings.footerText = s.footerText;
    if (s.fiscalYears.length > 0) db.settings.fiscalYears = s.fiscalYears;
    if (s.budgetTypes.length > 0) db.settings.budgetTypes = s.budgetTypes;
    if (s.expenseCategories.length > 0) db.settings.expenseCategories = s.expenseCategories;
    if (s.projectStatuses.length > 0) db.settings.projectStatuses = s.projectStatuses;
    if (s.projectStatusSheetUrl !== undefined) db.settings.projectStatusSheetUrl = s.projectStatusSheetUrl;
    if (s.projectStatusSheetSyncedAt !== undefined) db.settings.projectStatusSheetSyncedAt = s.projectStatusSheetSyncedAt;
  }

  if (imported.departments && imported.departments.length > 0) {
    db.departments = imported.departments;
  }

  if (imported.users && imported.users.length > 0) {
    const localById = new Map(db.users.map((u) => [u.userId, u]));
    const localByUsername = new Map(db.users.map((u) => [u.username.toLowerCase(), u]));
    const mergedUsers: InternalUser[] = imported.users.map((u) => {
      const existing = localById.get(u.userId) || localByUsername.get(u.username.toLowerCase());
      const fallbackAdminHash =
        u.username.toLowerCase() === 'admin' && u.role === 'admin' ? db.settings.adminPasswordHash : '';
      return {
        ...u,
        passwordHash: existing?.passwordHash || fallbackAdminHash || '',
      };
    });
    for (const localAdmin of db.users) {
      if (
        localAdmin.role === 'admin' &&
        !mergedUsers.some((u) => u.userId === localAdmin.userId || u.username.toLowerCase() === localAdmin.username.toLowerCase())
      ) {
        mergedUsers.unshift(localAdmin);
      }
    }
    db.users = mergedUsers;
  }

  if (imported.projects) db.projects = imported.projects;
  if (imported.activities) db.activities = imported.activities;
  if (imported.expenses) db.expenses = imported.expenses;
  if (imported.progress) db.progress = imported.progress;
  if (imported.reports) db.reports = imported.reports;
  if (imported.files) db.files = imported.files;
  if (imported.logs && imported.logs.length > 0) db.logs = imported.logs;
  if (imported.projectStatuses) {
    if (
      options?.preserveNonEmptyProjectStatuses &&
      imported.projectStatuses.length === 0 &&
      Array.isArray(db.projectStatuses) &&
      db.projectStatuses.length > 0
    ) {
      // Keep local projectStatuses if remote ProjectStatuses sheet is still empty
    } else {
      db.projectStatuses = imported.projectStatuses;
    }
  }
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];

  db.settings.googleDisconnected = false;
  db.settings.googleSheetId = sheetId;
  db.settings.googleSheetUrl = sheetUrl;
  if (folderId) {
    db.settings.googleDriveFolderId = folderId;
    db.settings.googleDriveFolderUrl = folderUrl || `https://drive.google.com/drive/folders/${folderId}`;
  }
  db.settings.googleLastSyncedAt = now;
  db.settings.updatedAt = now;
}

const UNCONFIGURED_GOOGLE_MESSAGE =
  'เซิร์ฟเวอร์ยังไม่ได้ตั้งค่าการเชื่อม Google Sheets อัตโนมัติ (กรุณาตั้งค่า GOOGLE_APPS_SCRIPT_URL หรือ Google Service Account ในตัวแปรสภาพแวดล้อมของเซิร์ฟเวอร์)';

app.get('/api/google/status', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  let appsScriptSupportsProjectStatuses: boolean | undefined;
  let sheetId = '';
  if (req.query.check === '1' && mode === 'apps-script') {
    try {
      const db = loadDb();
      const targetSheetId = getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = getEffectiveGoogleFolderId(db.settings);
      const info = await gasInspect(targetSheetId, targetFolderId);
      appsScriptSupportsProjectStatuses = info.appsScriptSupportsProjectStatuses;
      sheetId = info.sheetId || targetSheetId;
    } catch {
      appsScriptSupportsProjectStatuses = undefined;
    }
  }
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      googleSyncMode: mode,
      googleConfigured: mode !== 'unconfigured',
      defaultSheetId: DEFAULT_GOOGLE_SHEET_ID,
      ...(sheetId ? { sheetId } : {}),
      ...(appsScriptSupportsProjectStatuses !== undefined ? { appsScriptSupportsProjectStatuses } : {}),
    },
  });
});

app.get('/api/google/apps-script', requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: { script: APPS_SCRIPT_TEMPLATE },
  });
});

app.post('/api/google/import', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    res.status(400).json({ success: false, message: UNCONFIGURED_GOOGLE_MESSAGE });
    return;
  }

  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  const b = (req.body || {}) as { sheetId?: string; folderId?: string };

  try {
    if (mode === 'apps-script') {
      const targetSheetId = String(b.sheetId || '').trim() || getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = String(b.folderId || '').trim() || getEffectiveGoogleFolderId(db.settings);
      const imported = await gasImport(targetSheetId, targetFolderId);
      applyImportedSheetToDb(
        db,
        imported.data,
        imported.sheetId,
        imported.sheetUrl,
        imported.folderId,
        imported.folderUrl
      );
      addAuditLog(
        db,
        user,
        'นำเข้าข้อมูลจาก Google Sheet',
        `ดึงข้อมูลจาก Google Sheet (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`,
        'GOOGLE_IMPORT'
      );
      await saveDb(db, { skipAutoGoogleSync: true });
      res.json({
        success: true,
        message: `ดึงข้อมูลจาก Google Sheet สำเร็จ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`,
        data: {
          settings: toPublicSettings(db),
          counts: {
            projects: db.projects.length,
            activities: db.activities.length,
            expenses: db.expenses.length,
            files: db.files.length,
            projectStatuses: (db.projectStatuses || []).length,
          },
        },
      });
      return;
    }

    const targetSheetId = String(b.sheetId || '').trim() || getEffectiveGoogleSheetId(db.settings);
    if (!targetSheetId) {
      res.status(400).json({ success: false, message: 'กรุณาระบุ Google Sheet ID ก่อนดึงข้อมูล' });
      return;
    }

    const saToken = await getServiceAccountAccessToken();
    const verifiedSheet = await verifySpreadsheet(saToken, targetSheetId);
    const imported = await readDatabaseFromSheets(saToken, verifiedSheet.spreadsheetId);

    const candidateFolderId =
      String(b.folderId || '').trim() ||
      imported.settings?.googleDriveFolderId ||
      getEffectiveGoogleFolderId(db.settings);

    let folderId = '';
    let folderUrl = '';
    if (candidateFolderId) {
      try {
        const verifiedFolder = await verifyDriveFolder(saToken, candidateFolderId);
        folderId = verifiedFolder.id;
        folderUrl = verifiedFolder.webViewLink;
      } catch {
        // optional folder
      }
    }

    applyImportedSheetToDb(db, imported, verifiedSheet.spreadsheetId, verifiedSheet.spreadsheetUrl, folderId, folderUrl);
    addAuditLog(db, user, 'นำเข้าข้อมูลจาก Google Sheet', `ดึงข้อมูลจาก Google Sheet "${verifiedSheet.title}"`, 'GOOGLE_IMPORT');
    await saveDb(db, { skipAutoGoogleSync: true });

    res.json({
      success: true,
      message: `ดึงข้อมูลจาก Google Sheet "${verifiedSheet.title}" สำเร็จ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`,
      data: {
        settings: toPublicSettings(db),
        counts: {
          projects: db.projects.length,
          activities: db.activities.length,
          expenses: db.expenses.length,
          files: db.files.length,
          projectStatuses: (db.projectStatuses || []).length,
        },
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถดึงข้อมูลจาก Google Sheets ได้',
    });
  }
});

app.post('/api/google/provision', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    res.status(400).json({ success: false, message: UNCONFIGURED_GOOGLE_MESSAGE });
    return;
  }

  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  const b = (req.body || {}) as {
    forceCreate?: boolean;
    sheetId?: string;
    folderId?: string;
    mode?: 'auto' | 'import' | 'overwrite';
  };

  const localLooksFresh =
    db.projects.length === 0 &&
    db.activities.length === 0 &&
    db.expenses.length === 0 &&
    (db.projectStatuses || []).length === 0;

  try {
    if (mode === 'apps-script') {
      const targetSheetId = String(b.sheetId || '').trim() || getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = String(b.folderId || '').trim() || getEffectiveGoogleFolderId(db.settings);
      const provisioned = await gasProvision(targetSheetId, targetFolderId);
      const { sheetId, sheetUrl, folderId, folderUrl } = provisioned;
      let importedFromSheet = false;
      let syncedFilesCount = 0;

      if (b.mode !== 'overwrite') {
        const sheetInfo = await gasInspect(sheetId, folderId);
        if (b.mode === 'import' || (localLooksFresh && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings))) {
          const imported = await gasImport(sheetId, folderId);
          applyImportedSheetToDb(db, imported.data, sheetId, sheetUrl, folderId, folderUrl);
          importedFromSheet = true;
        }
      }

      if (!importedFromSheet) {
        db.settings.googleDisconnected = false;
        db.settings.googleSheetId = sheetId;
        db.settings.googleSheetUrl = sheetUrl;
        db.settings.googleDriveFolderId = folderId;
        db.settings.googleDriveFolderUrl = folderUrl;
        syncedFilesCount = await syncPendingFilesViaAppsScript(db);
        await gasSync(buildSyncableDbView(db));
        db.settings.googleLastSyncedAt = nowIso();
      }

      addAuditLog(
        db,
        user,
        importedFromSheet ? 'เชื่อมและนำเข้า Google Sheet' : 'สร้างและซิงค์ Google Sheet & Drive',
        importedFromSheet
          ? `นำเข้าข้อมูลจาก Google Sheet (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : `เชื่อมต่อ Sheet ${sheetId} และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
        'GOOGLE_PROVISION'
      );
      await saveDb(db, { skipAutoGoogleSync: true });

      res.json({
        success: true,
        message: importedFromSheet
          ? `ดึงข้อมูลเดิมจาก Google Sheet สำเร็จ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : 'สร้าง/เชื่อมต่อ Google Sheet (11 แท็บ รวมสถานะโครงการ) และซิงค์ข้อมูลเรียบร้อยแล้ว',
        data: {
          settings: toPublicSettings(db),
          createdSheet: true,
          createdFolder: true,
          importedFromSheet,
          syncedFilesCount,
        },
      });
      return;
    }

    const saToken = await getServiceAccountAccessToken();
    const targets = await ensureServiceAccountTargets(saToken, db, {
      forceCreate: b.forceCreate,
      manualFolderId: b.folderId,
      manualSheetId: b.sheetId,
    });
    const { folderId, folderUrl, sheetId, sheetUrl, createdFolder, createdSheet } = targets;
    let importedFromSheet = false;
    let syncedFilesCount = 0;

    if (!createdSheet && b.mode !== 'overwrite') {
      const sheetInfo = await inspectSpreadsheetHasData(saToken, sheetId);
      if (b.mode === 'import' || (localLooksFresh && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings))) {
        const importedData = await readDatabaseFromSheets(saToken, sheetId);
        applyImportedSheetToDb(db, importedData, sheetId, sheetUrl, folderId, folderUrl);
        importedFromSheet = true;
      }
    }

    if (!importedFromSheet) {
      db.settings.googleDisconnected = false;
      db.settings.googleSheetId = sheetId;
      db.settings.googleSheetUrl = sheetUrl;
      db.settings.googleDriveFolderId = folderId;
      db.settings.googleDriveFolderUrl = folderUrl;
      syncedFilesCount = await syncPendingFilesViaServiceAccount(db, saToken, folderId);
      await syncDatabaseToSheets(saToken, sheetId, buildSyncableDbView(db));
      db.settings.googleLastSyncedAt = nowIso();
    }

    addAuditLog(
      db,
      user,
      importedFromSheet ? 'เชื่อมและนำเข้า Google Sheet' : 'สร้างและซิงค์ Google Sheet & Drive',
      importedFromSheet
        ? `นำเข้าข้อมูลจาก Google Sheet (${db.projects.length} โครงการ)`
        : `เชื่อมต่อ Sheet ${sheetId} และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
      'GOOGLE_PROVISION'
    );
    await saveDb(db, { skipAutoGoogleSync: true });

    res.json({
      success: true,
      message: importedFromSheet
        ? `ดึงข้อมูลเดิมจาก Google Sheet สำเร็จ (${db.projects.length} โครงการ)`
        : 'เชื่อมต่อและซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive เรียบร้อยแล้ว',
      data: {
        settings: toPublicSettings(db),
        createdSheet,
        createdFolder,
        importedFromSheet,
        syncedFilesCount,
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถสร้างหรือซิงค์ Google Sheets และ Google Drive ได้',
    });
  }
});

app.post('/api/google/sync', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    res.status(400).json({ success: false, message: UNCONFIGURED_GOOGLE_MESSAGE });
    return;
  }

  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  const localLooksFresh =
    db.projects.length === 0 &&
    db.activities.length === 0 &&
    db.expenses.length === 0 &&
    (db.projectStatuses || []).length === 0;

  try {
    if (mode === 'apps-script') {
      const targetSheetId = getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = getEffectiveGoogleFolderId(db.settings);
      const sheetInfo = await gasInspect(targetSheetId, targetFolderId);
      const { sheetId, sheetUrl, folderId, folderUrl } = sheetInfo;
      let importedFromSheet = false;
      let syncedFilesCount = 0;

      if (localLooksFresh && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings)) {
        const imported = await gasImport(sheetId || targetSheetId, folderId || targetFolderId);
        applyImportedSheetToDb(db, imported.data, sheetId, sheetUrl, folderId, folderUrl);
        importedFromSheet = true;
      } else {
        db.settings.googleDisconnected = false;
        if (sheetId) db.settings.googleSheetId = sheetId;
        if (sheetUrl) db.settings.googleSheetUrl = sheetUrl;
        if (folderId) db.settings.googleDriveFolderId = folderId;
        if (folderUrl) db.settings.googleDriveFolderUrl = folderUrl;
        syncedFilesCount = await syncPendingFilesViaAppsScript(db);
        await gasSync(buildSyncableDbView(db));
        db.settings.googleLastSyncedAt = nowIso();
      }

      addAuditLog(
        db,
        user,
        importedFromSheet ? 'ดึงข้อมูลจาก Google Sheet' : 'ซิงค์ Google Sheet & Drive',
        importedFromSheet
          ? `พบข้อมูลเดิมใน Google Sheet จึงดึงเข้าสู่ระบบ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : `ซิงค์ข้อมูลทั้งหมดขึ้น Google Sheets และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
        'GOOGLE_SYNC'
      );
      await saveDb(db, { skipAutoGoogleSync: true });

      res.json({
        success: true,
        message: importedFromSheet
          ? `พบข้อมูลเดิมใน Google Sheet จึงดึงข้อมูลเข้าระบบเรียบร้อยแล้ว (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : 'ซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive สำเร็จ',
        data: {
          settings: toPublicSettings(db),
          importedFromSheet,
          syncedFilesCount,
        },
      });
      return;
    }

    const saToken = await getServiceAccountAccessToken();
    const targets = await ensureServiceAccountTargets(saToken, db);
    const { folderId, folderUrl, sheetId, sheetUrl } = targets;
    let importedFromSheet = false;
    let syncedFilesCount = 0;

    const sheetInfo = localLooksFresh ? await inspectSpreadsheetHasData(saToken, sheetId) : null;
    if (localLooksFresh && sheetInfo && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings)) {
      const importedData = await readDatabaseFromSheets(saToken, sheetId);
      applyImportedSheetToDb(db, importedData, sheetId, sheetUrl, folderId, folderUrl);
      importedFromSheet = true;
    } else {
      db.settings.googleDisconnected = false;
      db.settings.googleSheetId = sheetId;
      db.settings.googleSheetUrl = sheetUrl;
      db.settings.googleDriveFolderId = folderId;
      db.settings.googleDriveFolderUrl = folderUrl;
      syncedFilesCount = await syncPendingFilesViaServiceAccount(db, saToken, folderId);
      await syncDatabaseToSheets(saToken, sheetId, buildSyncableDbView(db));
      db.settings.googleLastSyncedAt = nowIso();
    }

    addAuditLog(
      db,
      user,
      importedFromSheet ? 'ดึงข้อมูลจาก Google Sheet' : 'ซิงค์ Google Sheet & Drive',
      importedFromSheet
        ? `พบข้อมูลเดิมใน Google Sheet จึงดึงเข้าสู่ระบบ (${db.projects.length} โครงการ)`
        : `ซิงค์ข้อมูลทั้งหมดขึ้น Google Sheets และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
      'GOOGLE_SYNC'
    );
    await saveDb(db, { skipAutoGoogleSync: true });

    res.json({
      success: true,
      message: importedFromSheet
        ? `พบข้อมูลเดิมใน Google Sheet จึงดึงข้อมูลเข้าระบบเรียบร้อยแล้ว (${db.projects.length} โครงการ)`
        : 'ซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive สำเร็จ',
      data: {
        settings: toPublicSettings(db),
        importedFromSheet,
        syncedFilesCount,
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถซิงค์ข้อมูลไปยัง Google Sheets / Drive ได้',
    });
  }
});

app.post('/api/google/disconnect', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  db.settings.googleDisconnected = true;
  db.settings.googleSheetId = '';
  db.settings.googleSheetUrl = '';
  db.settings.googleDriveFolderId = '';
  db.settings.googleDriveFolderUrl = '';
  db.settings.googleLastSyncedAt = '';
  db.settings.updatedAt = nowIso();
  addAuditLog(db, user, 'ยกเลิกการเชื่อม Google Sheet/Drive', 'ยกเลิกการผูก Google Sheet และ Google Drive ออกจากระบบ', 'SETTINGS');
  await saveDb(db, { skipAutoGoogleSync: true });
  res.json({ success: true, message: 'ยกเลิกการเชื่อมต่อฐานข้อมูล Google Sheet และ Drive เรียบร้อยแล้ว', data: toPublicSettings(db) });
});

app.get('/api/realtime/status', async (req: Request, res: Response) => {
  const isForce = req.query.force === '1';
  if (IS_VERCEL) {
    await pullLatestFromGoogleIfStale({ maxAgeMs: isForce ? 2000 : 5000 });
  } else {
    // Always return local revision immediately (<1ms); pull remote Google Sheet in background
    pullLatestFromGoogleIfStale({ maxAgeMs: isForce ? 1500 : 4000 }).catch(() => {
      // non-blocking background refresh
    });
  }
  const db = loadDb();
  const mode = getServerGoogleSyncMode();
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      revision: getDbRevision(db),
      updatedAt: db.settings.updatedAt,
      googleLastSyncedAt: db.settings.googleLastSyncedAt || '',
      googleSyncMode: mode,
      googleConfigured: mode !== 'unconfigured',
    },
  });
});

app.get('/api/realtime/stream', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  realtimeSubscribers.add(res);
  ensureRealtimeWatcher();

  const db = loadDb();
  res.write(
    `event: ready\ndata: ${JSON.stringify({
      revision: getDbRevision(db),
      updatedAt: db.settings.updatedAt,
      googleLastSyncedAt: db.settings.googleLastSyncedAt || '',
    })}\n\n`
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      realtimeSubscribers.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    realtimeSubscribers.delete(res);
    if (realtimeSubscribers.size === 0 && realtimeWatcherTimer) {
      clearInterval(realtimeWatcherTimer);
      realtimeWatcherTimer = null;
    }
  });
});

const ALLOWED_PROJECT_STATUS_APPROVALS: ProjectStatusApproval[] = [
  'ยังไม่ขออนุมัติ',
  'รออนุมัติ',
  'อนุมัติแล้ว',
  'ไม่อนุมัติ',
];

function sanitizeProjectStatusSubActivities(raw: unknown): ProjectStatusSubActivity[] {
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

function buildSubActivitiesFromProject(db: DatabaseSchema, projectId: string): ProjectStatusSubActivity[] {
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

function sanitizeProjectStatusFields(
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

function getQuarterCoverageFromDates(startDate: string, endDate: string): {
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

app.get('/api/project-statuses', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'project-statuses', () => {
    const db = loadDb();
    const list = [...(db.projectStatuses || [])].sort(
      (a, b) => Number(a.itemOrder || 0) - Number(b.itemOrder || 0) || a.createdAt.localeCompare(b.createdAt)
    );
    return { success: true, message: 'สำเร็จ', data: list };
  });
});

app.post('/api/project-statuses', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const body = (req.body || {}) as Record<string, unknown>;
  const { error, values } = sanitizeProjectStatusFields(body);
  if (error || !values) {
    res.status(400).json({ success: false, message: error || 'ข้อมูลไม่ถูกต้อง' });
    return;
  }

  const maxOrder = db.projectStatuses.reduce((max, item) => Math.max(max, Number(item.itemOrder || 0)), 0);
  const now = nowIso();
  const record: ProjectStatusRecord = {
    statusId: generateId('PST'),
    itemOrder: body.itemOrder !== undefined ? Number(values.itemOrder) : maxOrder + 1,
    fiscalYear: values.fiscalYear || db.settings.defaultFiscalYear || '2569',
    linkedProjectId: values.linkedProjectId || '',
    linkedActivityId: values.linkedActivityId || '',
    subActivityName: values.subActivityName || '',
    subActivities: values.subActivities || [],
    planProjectActivity: values.planProjectActivity || '',
    unit: values.unit || '',
    target: values.target || '',
    budget: Number(values.budget || 0),
    implementingUnit: values.implementingUnit || '',
    q1: Boolean(values.q1),
    q2: Boolean(values.q2),
    q3: Boolean(values.q3),
    q4: Boolean(values.q4),
    approvalDate: values.approvalDate || '',
    approvalStatus: values.approvalStatus || 'ยังไม่ขออนุมัติ',
    isLoan: Boolean(values.isLoan),
    isProcurement: Boolean(values.isProcurement),
    isHiredOperation: Boolean(values.isHiredOperation),
    isActivityCompleted: Boolean(values.isActivityCompleted),
    refundRemaining: Boolean(values.refundRemaining),
    refundBudget: Boolean(values.refundBudget),
    recordedInBpm: Boolean(values.recordedInBpm),
    notes: values.notes || '',
    createdAt: now,
    updatedAt: now,
    createdBy: user.userId,
    updatedBy: user.userId,
  };

  db.projectStatuses.push(record);
  addAuditLog(
    db,
    user,
    'เพิ่มสถานะโครงการ',
    `เพิ่มรายการสถานะโครงการ "${record.planProjectActivity.slice(0, 80)}"`,
    record.statusId
  );
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกรายการสถานะโครงการสำเร็จ', data: record });
});

app.post('/api/project-statuses/import-projects', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  let db = loadDb();
  if (db.projects.length === 0) {
    await pullLatestFromGoogleIfStale({ force: true }).catch(() => false);
    db = loadDb();
  }
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const normalizeFy = (v: string) => v.replace(/^พ\.ศ\.\s*/i, '').trim();
  const fiscalYearFilter = normalizeFy(String(req.body?.fiscalYear || ''));

  const existingLinked = new Set(
    db.projectStatuses.map((s) => s.linkedProjectId).filter((id): id is string => Boolean(id))
  );

  // Backfill sub-activities for already-imported project status rows that do not have sub-activities yet
  let updatedSubCount = 0;
  for (const row of db.projectStatuses) {
    if (row.linkedProjectId && (!Array.isArray(row.subActivities) || row.subActivities.length === 0)) {
      const subs = buildSubActivitiesFromProject(db, row.linkedProjectId);
      if (subs.length > 0) {
        row.subActivities = subs;
        row.updatedAt = nowIso();
        row.updatedBy = user.userId;
        updatedSubCount += 1;
      }
    }
  }

  const enrichedProjects = getMemoizedEnrichedProjects(db).list;
  const candidates = enrichedProjects.filter((p) => {
    if (existingLinked.has(p.projectId)) return false;
    if (fiscalYearFilter && normalizeFy(String(p.fiscalYear || '')) !== fiscalYearFilter) return false;
    return true;
  });

  const sortStatuses = (items: ProjectStatusRecord[]) =>
    [...items].sort(
      (a, b) => Number(a.itemOrder || 0) - Number(b.itemOrder || 0) || a.createdAt.localeCompare(b.createdAt)
    );

  if (candidates.length === 0) {
    let googleSynced = true;
    if (updatedSubCount > 0) {
      addAuditLog(
        db,
        user,
        'อัปเดตกิจกรรมย่อยสถานะโครงการ',
        `ดึงรายกิจกรรมย่อยจากทะเบียนโครงการเพิ่มเติมให้สถานะโครงการจำนวน ${updatedSubCount} โครงการ`,
        'PROJECT_STATUS_IMPORT_SUB'
      );
      googleSynced = await saveDb(db);
    } else if (
      db.projectStatuses.length > 0 &&
      !db.settings.googleDisconnected &&
      getServerGoogleSyncMode() !== 'unconfigured'
    ) {
      googleSynced = await syncLatestDbToGoogleImmediate();
    }
    res.json({
      success: true,
      message:
        updatedSubCount > 0
          ? googleSynced
            ? `อัปเดตรายกิจกรรมย่อยเพิ่ม ${updatedSubCount} โครงการ และบันทึกลง Google Sheet สำเร็จ`
            : `อัปเดตรายกิจกรรมย่อยเพิ่ม ${updatedSubCount} โครงการ (ซิงก์ Google Sheet ล้มเหลวชั่วคราว)`
          : db.projectStatuses.length > 0
            ? googleSynced
              ? 'ข้อมูลเป็นปัจจุบันแล้ว และบันทึกลง Google Sheet เรียบร้อย'
              : 'ข้อมูลเป็นปัจจุบันแล้ว (ไม่สามารถซิงก์ Google Sheet ชั่วคราว)'
            : 'ไม่พบโครงการในทะเบียนโครงการสำหรับนำเข้า',
      data: { addedCount: 0, updatedSubCount, items: sortStatuses(db.projectStatuses), googleSynced },
    });
    return;
  }

  let nextOrder = db.projectStatuses.reduce((max, item) => Math.max(max, Number(item.itemOrder || 0)), 0);
  const now = nowIso();
  const added: ProjectStatusRecord[] = [];

  for (const p of candidates) {
    nextOrder += 1;
    const quarters = getQuarterCoverageFromDates(p.startDate, p.endDate);
    const mappedApproval: ProjectStatusApproval =
      p.approvalStatus === 'ผ่านการตรวจสอบ'
        ? 'อนุมัติแล้ว'
        : p.approvalStatus === 'ขอให้แก้ไข'
          ? 'ไม่อนุมัติ'
          : p.approvalStatus === 'รอตรวจสอบ'
            ? 'รออนุมัติ'
            : 'ยังไม่ขออนุมัติ';
    const approvalDate = p.reviewedAt ? p.reviewedAt.slice(0, 10) : '';
    const record: ProjectStatusRecord = {
      statusId: generateId('PST'),
      itemOrder: nextOrder,
      fiscalYear: p.fiscalYear || db.settings.defaultFiscalYear || '2569',
      linkedProjectId: p.projectId,
      linkedActivityId: '',
      subActivityName: '',
      subActivities: buildSubActivitiesFromProject(db, p.projectId),
      planProjectActivity: p.planName ? `${p.planName} / ${p.name}` : p.name,
      unit: p.targetGroup ? 'คน/โครงการ' : 'โครงการ',
      target: p.quantitativeTarget || '1',
      budget: Number(p.budget || 0),
      implementingUnit: p.responsibleName || p.departmentName || '',
      q1: quarters.q1,
      q2: quarters.q2,
      q3: quarters.q3,
      q4: quarters.q4,
      approvalDate,
      approvalStatus: mappedApproval,
      isLoan: false,
      isProcurement: false,
      isHiredOperation: false,
      isActivityCompleted: p.status === 'เสร็จสิ้น' || Number(p.progressPercent || 0) >= 100,
      refundRemaining: false,
      refundBudget: false,
      recordedInBpm: false,
      notes: p.notes || '',
      createdAt: now,
      updatedAt: now,
      createdBy: user.userId,
      updatedBy: user.userId,
    };
    db.projectStatuses.push(record);
    added.push(record);
  }

  addAuditLog(
    db,
    user,
    'นำเข้าสถานะโครงการ',
    `นำเข้าสถานะโครงการจากทะเบียนโครงการจำนวน ${added.length} รายการ`,
    'PROJECT_STATUS_IMPORT'
  );
  const googleSynced = await saveDb(db);
  res.json({
    success: true,
    message: googleSynced
      ? `ดึงข้อมูลจากทะเบียนโครงการและบันทึกลง Google Sheet สำเร็จ (${added.length} รายการ)`
      : `ดึงข้อมูลจากทะเบียนโครงการสำเร็จ (${added.length} รายการ) แต่การซิงก์ Google Sheet ล้มเหลวชั่วคราว`,
    data: {
      addedCount: added.length,
      updatedSubCount,
      items: sortStatuses(db.projectStatuses),
      googleSynced,
    },
  });
});

app.post('/api/project-statuses/connect-sheet', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const body = (req.body || {}) as Record<string, unknown>;
  const rawSheetUrl = String(body.sheetUrl ?? '').trim();
  const rawCsvText = typeof body.csvText === 'string' ? body.csvText : '';
  const saveOnly = Boolean(body.saveOnly);
  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const fiscalYear =
    String(body.fiscalYear || db.settings.defaultFiscalYear || '2570')
      .replace(/^พ\.ศ\.\s*/i, '')
      .trim() || '2570';

  const sortStatuses = (items: ProjectStatusRecord[]) =>
    [...items].sort(
      (a, b) => Number(a.itemOrder || 0) - Number(b.itemOrder || 0) || a.createdAt.localeCompare(b.createdAt)
    );

  if (saveOnly) {
    try {
      if (!rawSheetUrl) {
        db.settings.projectStatusSheetUrl = '';
      } else {
        const loc = parseGoogleSheetLocation(rawSheetUrl);
        db.settings.projectStatusSheetUrl = loc.canonicalUrl;
      }
      addAuditLog(
        db,
        user,
        'บันทึกลิงก์ Google Sheet สถานะโครงการ',
        db.settings.projectStatusSheetUrl
          ? `บันทึกลิงก์ Google Sheet: ${db.settings.projectStatusSheetUrl}`
          : 'ล้างลิงก์ Google Sheet สถานะโครงการ',
        'PROJECT_STATUS_SHEET_LINK'
      );
      const googleSynced = await saveDb(db);
      res.json({
        success: true,
        message: db.settings.projectStatusSheetUrl
          ? 'บันทึกลิงก์ Google Sheet เรียบร้อยแล้ว'
          : 'ล้างลิงก์ Google Sheet เรียบร้อยแล้ว',
        data: {
          sheetUrl: db.settings.projectStatusSheetUrl || '',
          syncedAt: db.settings.projectStatusSheetSyncedAt || '',
          items: sortStatuses(db.projectStatuses),
          googleSynced,
        },
      });
    } catch (err) {
      res.status(400).json({
        success: false,
        message: err instanceof Error ? err.message : 'รูปแบบลิงก์ Google Sheet ไม่ถูกต้อง',
      });
    }
    return;
  }

  try {
    let csvText = rawCsvText;
    let canonicalUrl = db.settings.projectStatusSheetUrl || '';

    if (!csvText.trim()) {
      const targetUrl = rawSheetUrl || canonicalUrl;
      if (!targetUrl) {
        res.status(400).json({ success: false, message: 'กรุณาวางลิงก์ Google Sheet ก่อนเชื่อมต่อข้อมูล' });
        return;
      }
      let saToken: string | undefined;
      if (getServerGoogleSyncMode() === 'service-account') {
        saToken = await getServiceAccountAccessToken().catch(() => undefined);
      }
      const fetched = await fetchCsvFromGoogleSheetUrl(targetUrl, saToken);
      csvText = fetched.csvText;
      canonicalUrl = fetched.location.canonicalUrl;
    } else if (rawSheetUrl) {
      canonicalUrl = parseGoogleSheetLocation(rawSheetUrl).canonicalUrl;
    }

    const parsed = parseProjectStatusCsv(csvText, {
      fiscalYear,
      actorUserId: user.userId,
    });

    const normalizeTitleKey = (t: string) =>
      t
        .replace(/^\[[^\]]+\]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    const now = nowIso();
    let addedCount = 0;
    let updatedCount = 0;

    if (mode === 'replace') {
      const existingByTitle = new Map<string, ProjectStatusRecord>();
      for (const ex of db.projectStatuses) {
        existingByTitle.set(normalizeTitleKey(ex.planProjectActivity), ex);
      }
      db.projectStatuses = parsed.records.map((rec) => {
        const matched = existingByTitle.get(normalizeTitleKey(rec.planProjectActivity));
        return {
          ...rec,
          statusId: matched?.statusId || rec.statusId,
          linkedProjectId: matched?.linkedProjectId || rec.linkedProjectId || '',
          createdAt: matched?.createdAt || now,
          createdBy: matched?.createdBy || user.userId,
        };
      });
      addedCount = db.projectStatuses.length;
    } else {
      const existingByTitle = new Map<string, ProjectStatusRecord>();
      for (const ex of db.projectStatuses) {
        existingByTitle.set(normalizeTitleKey(ex.planProjectActivity), ex);
      }
      let maxOrder = db.projectStatuses.reduce((m, r) => Math.max(m, Number(r.itemOrder || 0)), 0);

      for (const rec of parsed.records) {
        const key = normalizeTitleKey(rec.planProjectActivity);
        const existing = existingByTitle.get(key);
        if (existing) {
          Object.assign(existing, {
            fiscalYear: rec.fiscalYear || existing.fiscalYear,
            unit: rec.unit || existing.unit,
            target: rec.target || existing.target,
            budget: rec.budget > 0 ? rec.budget : existing.budget,
            implementingUnit: rec.implementingUnit || existing.implementingUnit,
            q1: rec.q1,
            q2: rec.q2,
            q3: rec.q3,
            q4: rec.q4,
            approvalDate: rec.approvalDate || existing.approvalDate,
            approvalStatus: rec.approvalStatus,
            isLoan: rec.isLoan,
            isProcurement: rec.isProcurement,
            isHiredOperation: rec.isHiredOperation,
            isActivityCompleted: rec.isActivityCompleted,
            refundRemaining: rec.refundRemaining,
            refundBudget: rec.refundBudget,
            recordedInBpm: rec.recordedInBpm,
            notes: rec.notes || existing.notes,
            subActivities:
              rec.subActivities && rec.subActivities.length > 0
                ? rec.subActivities
                : existing.subActivities || [],
            updatedAt: now,
            updatedBy: user.userId,
          });
          updatedCount += 1;
        } else {
          maxOrder += 1;
          const nextRec: ProjectStatusRecord = {
            ...rec,
            itemOrder: maxOrder,
            createdAt: now,
            updatedAt: now,
            createdBy: user.userId,
            updatedBy: user.userId,
          };
          db.projectStatuses.push(nextRec);
          existingByTitle.set(key, nextRec);
          addedCount += 1;
        }
      }
    }

    if (canonicalUrl) {
      db.settings.projectStatusSheetUrl = canonicalUrl;
    }
    db.settings.projectStatusSheetSyncedAt = now;

    addAuditLog(
      db,
      user,
      'เชื่อมต่อข้อมูล Google Sheet สถานะโครงการ',
      `นำเข้า/อัปเดตสถานะโครงการจากลิงก์ Google Sheet (เพิ่ม ${addedCount}, อัปเดต ${updatedCount}, กิจกรรมย่อย ${parsed.subActivityCount} รายการ)`,
      'PROJECT_STATUS_SHEET_SYNC'
    );
    const googleSynced = await saveDb(db);

    res.json({
      success: true,
      message: googleSynced
        ? `เชื่อมต่อและนำเข้าข้อมูลสำเร็จ (${parsed.records.length} โครงการ / ${parsed.subActivityCount} กิจกรรมย่อย) และบันทึกลงระบบแล้ว`
        : `นำเข้าข้อมูลสำเร็จ (${parsed.records.length} โครงการ / ${parsed.subActivityCount} กิจกรรมย่อย) แต่ซิงก์ฐานข้อมูล Google Sheet ชั่วคราวไม่สำเร็จ`,
      data: {
        addedCount,
        updatedCount,
        subActivityCount: parsed.subActivityCount,
        totalImported: parsed.records.length,
        sheetUrl: db.settings.projectStatusSheetUrl || '',
        syncedAt: db.settings.projectStatusSheetSyncedAt || now,
        items: sortStatuses(db.projectStatuses),
        googleSynced,
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถดึงข้อมูลจาก Google Sheet ได้',
    });
  }
});

app.put('/api/project-statuses/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const body = (req.body || {}) as Record<string, unknown>;
  const reqId = String(req.params.id || '').trim();
  const linkedProjectId = String(body.linkedProjectId || '').trim();

  let item = db.projectStatuses.find((s) => s.statusId === reqId);
  if (!item && linkedProjectId) {
    item = db.projectStatuses.find((s) => s.linkedProjectId === linkedProjectId);
  }

  if (!item) {
    const { error, values } = sanitizeProjectStatusFields(body);
    if (error || !values) {
      res.status(404).json({ success: false, message: 'ไม่พบรายการสถานะโครงการ' });
      return;
    }
    const now = nowIso();
    const maxOrder = db.projectStatuses.reduce((max, row) => Math.max(max, Number(row.itemOrder || 0)), 0);
    const validStatusId =
      reqId && reqId !== 'undefined' && reqId !== 'null' ? reqId : generateId('PST');
    const createdAtRaw = String(body.createdAt || '').trim();
    const record: ProjectStatusRecord = {
      statusId: validStatusId,
      itemOrder: body.itemOrder !== undefined ? Number(values.itemOrder) : maxOrder + 1,
      fiscalYear: values.fiscalYear || db.settings.defaultFiscalYear || '2569',
      linkedProjectId: values.linkedProjectId || '',
      linkedActivityId: values.linkedActivityId || '',
      subActivityName: values.subActivityName || '',
      subActivities: values.subActivities || [],
      planProjectActivity: values.planProjectActivity || '',
      unit: values.unit || '',
      target: values.target || '',
      budget: Number(values.budget || 0),
      implementingUnit: values.implementingUnit || '',
      q1: Boolean(values.q1),
      q2: Boolean(values.q2),
      q3: Boolean(values.q3),
      q4: Boolean(values.q4),
      approvalDate: values.approvalDate || '',
      approvalStatus: values.approvalStatus || 'ยังไม่ขออนุมัติ',
      isLoan: Boolean(values.isLoan),
      isProcurement: Boolean(values.isProcurement),
      isHiredOperation: Boolean(values.isHiredOperation),
      isActivityCompleted: Boolean(values.isActivityCompleted),
      refundRemaining: Boolean(values.refundRemaining),
      refundBudget: Boolean(values.refundBudget),
      recordedInBpm: Boolean(values.recordedInBpm),
      notes: values.notes || '',
      createdAt: createdAtRaw || now,
      updatedAt: now,
      createdBy: user.userId,
      updatedBy: user.userId,
    };
    db.projectStatuses.push(record);
    addAuditLog(
      db,
      user,
      'แก้ไขสถานะโครงการ',
      `บันทึกสถานะโครงการ "${record.planProjectActivity.slice(0, 80)}"`,
      record.statusId
    );
    await saveDb(db);
    res.json({ success: true, message: 'อัปเดตสถานะโครงการสำเร็จ', data: record });
    return;
  }

  const { error, values } = sanitizeProjectStatusFields(body, item);
  if (error || !values) {
    res.status(400).json({ success: false, message: error || 'ข้อมูลไม่ถูกต้อง' });
    return;
  }

  Object.assign(item, values, {
    updatedAt: nowIso(),
    updatedBy: user.userId,
  });

  addAuditLog(
    db,
    user,
    'แก้ไขสถานะโครงการ',
    `ปรับปรุงสถานะโครงการ "${item.planProjectActivity.slice(0, 80)}"`,
    item.statusId
  );
  await saveDb(db);
  res.json({ success: true, message: 'อัปเดตสถานะโครงการสำเร็จ', data: item });
});

function parseThaiShortOrIsoDate(raw: unknown): { iso: string; error?: string } {
  const text = String(raw ?? '').trim().slice(0, 30);
  if (!text || text === '-') return { iso: '' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [y, m, d] = text.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      return { iso: '', error: 'วันที่อนุมัติดำเนินงานไม่ถูกต้อง' };
    }
    return { iso: text };
  }
  const match = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!match) {
    return { iso: '', error: 'รูปแบบวันที่อนุมัติดำเนินงานไม่ถูกต้อง (ใช้รูปแบบ วว/ดด/ปป เช่น 10/10/69)' };
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) {
    year = 2500 + year - 543;
  } else if (year >= 2400) {
    year -= 543;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) {
    return { iso: '', error: 'วันที่อนุมัติดำเนินงานไม่ถูกต้อง (ใช้รูปแบบ วว/ดด/ปป เช่น 10/10/69)' };
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return { iso: '', error: 'วันที่อนุมัติดำเนินงานไม่อยู่ในปฏิทิน (เช่น เดือนที่เลือกไม่มีวันนี้)' };
  }
  return {
    iso: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function parseExternalApprovalStatus(raw: unknown): { status?: ProjectStatusApproval; error?: string } {
  const val = String(raw ?? '').trim();
  if (!val || val === 'ยังไม่ขออนุมัติ') return { status: 'ยังไม่ขออนุมัติ' };
  if (val === 'อยู่ระหว่างขอดำฯ' || val === 'รออนุมัติ') return { status: 'รออนุมัติ' };
  if (val === 'อนุมัติดำเนินงานแล้ว' || val === 'อนุมัติแล้ว') return { status: 'อนุมัติแล้ว' };
  if (val === 'ไม่อนุมัติ') return { status: 'ไม่อนุมัติ' };
  return { error: 'สถานะการอนุมัติไม่ถูกต้อง' };
}

async function verifyExternalUpdatePin(passcode: string, db: DatabaseSchema): Promise<boolean> {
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

app.post(
  '/api/project-statuses/external-update',
  express.text({ type: 'text/plain', limit: '2mb' }),
  async (req: AuthenticatedRequest, res: Response) => {
    let body: Record<string, unknown> = {};
    if (typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body || '{}');
        if (parsed && typeof parsed === 'object') {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        res.status(400).json({ success: false, message: 'รูปแบบข้อมูล JSON ไม่ถูกต้อง' });
        return;
      }
    } else if (req.body && typeof req.body === 'object') {
      body = req.body as Record<string, unknown>;
    }

    const passcode = String(body.passcode || '').trim();
    if (!passcode) {
      res.status(400).json({ success: false, message: 'กรุณากรอกรหัสยืนยันการแก้ไข (Passcode / PIN)' });
      return;
    }

    const clientKey = `ext:${req.ip || 'default'}`;
    const tracker = unlockAttemptTracker.get(clientKey);
    if (tracker && tracker.blockedUntil > Date.now()) {
      const waitSec = Math.ceil((tracker.blockedUntil - Date.now()) / 1000);
      res.status(429).json({
        success: false,
        message: `กรอกรหัสยืนยันผิดหลายครั้ง กรุณารอ ${waitSec} วินาทีแล้วลองใหม่อีกครั้ง`,
      });
      return;
    }

    const db = loadDb();
    const isPinValid = await verifyExternalUpdatePin(passcode, db);
    if (!isPinValid) {
      const nextFails = (tracker?.fails || 0) + 1;
      unlockAttemptTracker.set(clientKey, {
        fails: nextFails,
        blockedUntil: nextFails >= 5 ? Date.now() + 15000 : 0,
      });
      res.status(401).json({
        success: false,
        message: 'รหัสยืนยันการแก้ไข (Passcode / PIN) ไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง',
      });
      return;
    }
    unlockAttemptTracker.delete(clientKey);

    if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
    const statusId = String(body.statusId || '').trim();
    const subActivityId = String(body.subActivityId || '').trim();
    const linkedProjectId = String(body.linkedProjectId || '').trim();

    let item = db.projectStatuses.find((s) => s.statusId === statusId);
    if (!item && linkedProjectId) {
      item = db.projectStatuses.find((s) => s.linkedProjectId === linkedProjectId);
    }
    if (!item) {
      res.status(404).json({ success: false, message: 'ไม่พบรายการโครงการที่ต้องการอัปเดต' });
      return;
    }

    const parsedDate = parseThaiShortOrIsoDate(body.approvalDate);
    if (parsedDate.error) {
      res.status(400).json({ success: false, message: parsedDate.error });
      return;
    }
    const parsedApproval = parseExternalApprovalStatus(body.approvalStatus);
    if (parsedApproval.error || !parsedApproval.status) {
      res.status(400).json({ success: false, message: parsedApproval.error || 'สถานะการอนุมัติไม่ถูกต้อง' });
      return;
    }

    const isLoan = Boolean(body.isLoan);
    const isProcurement = Boolean(body.isProcurement);
    const isHiredOperation = Boolean(body.isHiredOperation);
    const isActivityCompleted = Boolean(body.isActivityCompleted);
    const refundRemaining = Boolean(body.refundRemaining);
    const refundBudget = Boolean(body.refundBudget);
    const recordedInBpm = Boolean(body.recordedInBpm);
    const notes = String(body.notes ?? '').trim().slice(0, 2000);

    const externalActor = {
      userId: 'EXTERNAL-RESPONSIBLE',
      username: 'responsible',
      fullName: 'ผู้รับผิดชอบโครงการ (อัปเดตสถานะ)',
    };

    let targetLabel = item.planProjectActivity;
    if (subActivityId) {
      const subs = Array.isArray(item.subActivities) ? item.subActivities : [];
      const subIdx = subs.findIndex((s) => s.subActivityId === subActivityId);
      if (subIdx === -1) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการกิจกรรมย่อยที่ต้องการอัปเดต' });
        return;
      }
      const existingSub = subs[subIdx];
      subs[subIdx] = {
        ...existingSub,
        approvalDate: parsedDate.iso,
        approvalStatus: parsedApproval.status,
        isLoan,
        isProcurement,
        isHiredOperation,
        isCompleted: isActivityCompleted,
        refundRemaining,
        refundBudget,
        recordedInBpm,
        notes: notes.slice(0, 1000),
      };
      item.subActivities = subs;
      targetLabel = `${item.planProjectActivity} > ${existingSub.name}`;
    } else {
      item.approvalDate = parsedDate.iso;
      item.approvalStatus = parsedApproval.status;
      item.isLoan = isLoan;
      item.isProcurement = isProcurement;
      item.isHiredOperation = isHiredOperation;
      item.isActivityCompleted = isActivityCompleted;
      item.refundRemaining = refundRemaining;
      item.refundBudget = refundBudget;
      item.recordedInBpm = recordedInBpm;
      item.notes = notes;
    }

    item.updatedAt = nowIso();
    item.updatedBy = externalActor.userId;

    addAuditLog(
      db,
      externalActor,
      'อัปเดตสถานะโครงการ (ผู้รับผิดชอบ)',
      `อัปเดตคอลัมน์ X-AG ของ "${targetLabel.slice(0, 90)}" (${parsedApproval.status})`,
      item.statusId
    );

    const googleSynced = await saveDb(db);
    res.json({
      success: true,
      message: googleSynced
        ? 'อัปเดตสถานะโครงการและซิงก์ข้อมูลลง Google Sheet สำเร็จ'
        : 'อัปเดตสถานะโครงการลงระบบเรียบร้อยแล้ว',
      data: {
        item,
        googleSynced,
      },
    });
  }
);

app.delete('/api/project-statuses/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const reqId = String(req.params.id || '').trim();
  const linkedProjectId = String(req.query.linkedProjectId || '').trim();
  let idx = db.projectStatuses.findIndex((s) => s.statusId === reqId);
  if (idx === -1 && linkedProjectId) {
    idx = db.projectStatuses.findIndex((s) => s.linkedProjectId === linkedProjectId);
  }
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการสถานะโครงการ' });
    return;
  }
  const [removed] = db.projectStatuses.splice(idx, 1);
  addAuditLog(
    db,
    user,
    'ลบสถานะโครงการ',
    `ลบรายการสถานะโครงการ "${removed.planProjectActivity.slice(0, 80)}"`,
    removed.statusId
  );
  await saveDb(db);
  res.json({ success: true, message: 'ลบรายการสถานะโครงการสำเร็จ' });
});

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ success: false, message: 'ไม่พบ API Endpoint ที่ร้องขอ' });
});

export default app;
