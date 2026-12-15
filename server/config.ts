import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { UserRecord } from '../src/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);

export const DATA_DIR = IS_VERCEL
  ? path.resolve('/tmp', 'pms_data')
  : path.resolve(ROOT_DIR, 'data');

export const SQLITE_DB_FILE = path.join(DATA_DIR, 'pms.sqlite');
export const LEGACY_DB_JSON_FILE = path.join(DATA_DIR, 'db.json');
export const LEGACY_SESSIONS_JSON_FILE = path.join(DATA_DIR, 'sessions.json');
export const DRIVE_ROOT = path.resolve(DATA_DIR, 'drive_storage');
export const DRIVE_VIEW_CACHE_DIR = path.resolve(DATA_DIR, 'drive_view_cache');
export const TEMP_UPLOAD_DIR = path.resolve(DATA_DIR, 'tmp_uploads');
export const TEMP_BACKUP_DIR = path.resolve(DATA_DIR, 'tmp_backups');

export const SESSION_SECRET =
  (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

export const KV_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '')
  .trim()
  .replace(/\/+$/, '');
export const KV_TOKEN = (
  process.env.KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN ||
  ''
).trim();
export const HAS_KV = Boolean(KV_URL && KV_TOKEN);
export const KV_DB_KEY = 'pms:db:v2';
export const KV_SESSIONS_KEY = 'pms:sessions:v2';
export const KV_FILE_PREFIX = 'pms:file:v2:';
export const KV_MAX_FILE_BYTES = 2 * 1024 * 1024;

export const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

export const DEFAULT_SECTION_PASSCODE_HASH =
  'pms2569accesssalt:4206604d5063d852471d8f0d38e2b75681bfc967523393d6da9b2ab61e1d8bed64cc18cad516d72f6d81fb93d92a11adc58038d28f9ec8bf7b3506bbb7fa0a5e';

export const PUBLIC_GUEST_ACTOR: UserRecord = {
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

export const PROTECTED_ACCESS_ACTOR: UserRecord = {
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

export function getEnvAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || '').trim();
}

export function getGoogleShareEmail(): string {
  return (process.env.GOOGLE_SHARE_EMAIL || '').trim();
}

export function isLikelyGoogleId(id: string | undefined): boolean {
  const val = String(id || '').trim();
  return /^[a-zA-Z0-9_-]{12,}$/.test(val);
}

export function ensureDirectories(): void {
  for (const dir of [DATA_DIR, DRIVE_ROOT, DRIVE_VIEW_CACHE_DIR, TEMP_UPLOAD_DIR, TEMP_BACKUP_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}
