import crypto from 'node:crypto';
import path from 'node:path';
import { BANGKOK_OFFSET_MS, FILE_STORAGE_ROOT, SESSION_SECRET } from './config.ts';

export function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function scryptAsync(plain: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(plain, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export async function hashPasswordAsync(plain: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(plain, salt)).toString('hex');
  return `${salt}:${derived}`;
}

export async function verifyPasswordHashAsync(plain: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = await scryptAsync(plain, salt);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function createSignedToken(userId: string, ttlMs: number): string {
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

export function verifySignedToken(token: string): { sid: string; uid: string; exp: number } | null {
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

export function sanitizeSegment(name: string, fallback: string): string {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '_')
    .trim();
  return cleaned.slice(0, 80) || fallback;
}

export function safeResolveStoragePath(relativeFolderPath: string, fileName: string): string {
  const parts = String(relativeFolderPath || '')
    .split('/')
    .map((p) => sanitizeSegment(p, 'folder'))
    .filter(Boolean);
  const safeFile = sanitizeSegment(fileName, 'file');
  const targetDir = path.resolve(FILE_STORAGE_ROOT, ...parts);
  if (!targetDir.startsWith(FILE_STORAGE_ROOT + path.sep) && targetDir !== FILE_STORAGE_ROOT) {
    throw new Error('Invalid folder path');
  }
  const targetFile = path.resolve(targetDir, safeFile);
  if (!targetFile.startsWith(FILE_STORAGE_ROOT + path.sep)) {
    throw new Error('Invalid file path');
  }
  return targetFile;
}

export function csvEscape(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv<T extends Record<string, unknown>>(
  rows: T[],
  columns: { key: keyof T; label: string }[]
): string {
  const header = columns.map((c) => csvEscape(c.label)).join(',');
  const lines = rows.map((row) => columns.map((c) => csvEscape(row[c.key])).join(','));
  return '\uFEFF' + [header, ...lines].join('\r\n');
}

export function parseLocalDateMs(dateStr: string | undefined): number | null {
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

export function getLocalTodayMs(): number {
  const bkk = new Date(Date.now() + BANGKOK_OFFSET_MS);
  return Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate()) - BANGKOK_OFFSET_MS;
}

export function parseThaiShortOrIsoDate(raw: unknown): { iso: string; error?: string } {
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

export function detectImageMimeType(buf: Buffer, fallback = 'image/png'): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  const head = buf.subarray(0, 256).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return fallback;
}
