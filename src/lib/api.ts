import type { ApiResponse } from '../types';

let authToken: string | null = null;

// In-memory SWR GET cache + in-flight deduplication for zero-latency tab navigation
const getCache = new Map<string, { data: unknown; ts: number; stale?: boolean }>();
const inflightGets = new Map<string, Promise<ApiResponse<unknown>>>();

const STARTUP_SNAPSHOT_KEY = 'pms:startup_snapshot:v1';
const AUTH_TOKEN_STORAGE_KEY = 'pms:auth_token:v1';
let mutationRevisionHandler: ((revision: string) => void) | null = null;

export function registerMutationRevisionHandler(handler: (revision: string) => void): void {
  mutationRevisionHandler = handler;
}

export function clearStartupSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STARTUP_SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

export function readStartupSnapshot<T extends object>(): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STARTUP_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T & {
      settings?: { schoolName?: string };
      projects?: unknown[];
    };
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      Array.isArray(parsed.projects) &&
      parsed.projects.length === 0 &&
      parsed.settings?.schoolName === 'โรงเรียนตัวอย่างราชการไทย'
    ) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

export function writeStartupSnapshot(payload: unknown): void {
  if (typeof window === 'undefined' || !payload || typeof payload !== 'object') return;
  try {
    const typed = payload as {
      settings?: { schoolName?: string };
      projects?: unknown[];
    };
    if (
      Array.isArray(typed.projects) &&
      typed.projects.length === 0 &&
      typed.settings?.schoolName === 'โรงเรียนตัวอย่างราชการไทย'
    ) {
      return;
    }
    window.localStorage.setItem(STARTUP_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // ignore quota errors
  }
}

export function patchStartupSnapshot(partial: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = readStartupSnapshot<Record<string, unknown>>();
    if (!existing) return;
    window.localStorage.setItem(STARTUP_SNAPSHOT_KEY, JSON.stringify({ ...existing, ...partial }));
  } catch {
    // ignore storage errors
  }
}

export function readStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getCachedApiData<T>(url: string): T | undefined {
  return getCache.has(url) ? (getCache.get(url)!.data as T) : undefined;
}

export function setCachedApiData(url: string, data: unknown, options?: { stale?: boolean }): void {
  if (data !== undefined) {
    getCache.set(url, {
      data,
      ts: options?.stale ? 0 : Date.now(),
      stale: Boolean(options?.stale),
    });
  }
}

export function isApiCacheFresh(url: string, maxAgeMs = 4000): boolean {
  const entry = getCache.get(url);
  return Boolean(entry && !entry.stale && Date.now() - entry.ts < maxAgeMs);
}

export function invalidateApiCache(prefix?: string): void {
  if (!prefix) {
    for (const [key, entry] of getCache.entries()) {
      getCache.set(key, { data: entry.data, ts: 0, stale: true });
    }
    return;
  }
  for (const [key, entry] of getCache.entries()) {
    if (key.startsWith(prefix)) {
      getCache.set(key, { data: entry.data, ts: 0, stale: true });
    }
  }
}

export function clearApiCache(): void {
  getCache.clear();
  inflightGets.clear();
}

export function setAuthToken(token: string | null): void {
  if (token !== authToken) {
    clearApiCache();
  }
  authToken = token;
  if (typeof window !== 'undefined') {
    try {
      if (token) {
        window.sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      } else {
        window.sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function getAuthToken(): string | null {
  return authToken;
}

export function preloadApiGet<T = unknown>(url: string): void {
  const entry = getCache.get(url);
  if ((entry && !entry.stale) || inflightGets.has(url)) return;
  void apiFetch<T>(url);
}

async function executeApiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 45000);

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: options.signal ?? controller.signal,
    });
    const text = await res.text();
    let json: ApiResponse<T>;
    try {
      json = JSON.parse(text) as ApiResponse<T>;
    } catch {
      return {
        success: false,
        message: res.ok
          ? 'รูปแบบข้อมูลจากเซิร์ฟเวอร์ไม่ถูกต้อง'
          : `เซิร์ฟเวอร์ตอบกลับผิดปกติ (${res.status})`,
      };
    }

    if (!res.ok && json.success !== false) {
      return {
        success: false,
        message: json.message || `เกิดข้อผิดพลาด (${res.status})`,
      };
    }

    if (json.success) {
      if (method === 'GET' && json.data !== undefined) {
        getCache.set(url, { data: json.data, ts: Date.now(), stale: false });
      } else if (method !== 'GET') {
        const nextRevision = res.headers.get('X-DB-Revision');
        if (nextRevision && mutationRevisionHandler) {
          mutationRevisionHandler(nextRevision);
        }
        invalidateApiCache();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('app:mutation'));
        }
      }
    }
    return json;
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      success: false,
      message: isAbort
        ? 'การเชื่อมต่อเซิร์ฟเวอร์ใช้เวลานานเกินไป'
        : 'ไม่สามารถติดต่อเซิร์ฟเวอร์ได้ กรุณาตรวจสอบการเชื่อมต่อ',
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const method = (options.method || 'GET').toUpperCase();
  const isDedupableGet = method === 'GET' && !options.signal && !url.startsWith('/api/realtime/');
  if (isDedupableGet) {
    const existing = inflightGets.get(url);
    if (existing) {
      return existing as Promise<ApiResponse<T>>;
    }
    const promise = executeApiFetch<T>(url, options).finally(() => {
      if (inflightGets.get(url) === promise) {
        inflightGets.delete(url);
      }
    });
    inflightGets.set(url, promise as Promise<ApiResponse<unknown>>);
    return promise;
  }
  return executeApiFetch<T>(url, options);
}

export async function apiUpload<T = unknown>(
  url: string,
  formData: FormData
): Promise<ApiResponse<T>> {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      signal: controller.signal,
    });
    const text = await res.text();
    const json = JSON.parse(text) as ApiResponse<T>;
    if (!res.ok && json.success !== false) {
      return { success: false, message: json.message || `อัปโหลดไฟล์ไม่สำเร็จ (${res.status})` };
    }
    if (json.success) {
      const nextRevision = res.headers.get('X-DB-Revision');
      if (nextRevision && mutationRevisionHandler) {
        mutationRevisionHandler(nextRevision);
      }
      invalidateApiCache();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('app:mutation'));
      }
    }
    return json;
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      success: false,
      message: isAbort
        ? 'การอัปโหลดไฟล์ใช้เวลานานเกินไป'
        : 'ไม่สามารถติดต่อเซิร์ฟเวอร์เพื่ออัปโหลดไฟล์ได้',
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function fetchProtectedBlob(url: string): Promise<{ blob: Blob; filename?: string }> {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 120000);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      const rawErr = await res.text().catch(() => '');
      let message = '';
      if (rawErr) {
        try {
          const parsed = JSON.parse(rawErr) as { message?: string };
          message = parsed.message || '';
        } catch {
          message = '';
        }
      }
      throw new Error(message || `ไม่สามารถดาวน์โหลดไฟล์ได้ (HTTP ${res.status})`);
    }
    const disp = res.headers.get('Content-Disposition') || '';
    let filename: string | undefined;
    const utf8Match = disp.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      filename = decodeURIComponent(utf8Match[1]);
    } else {
      const plainMatch = disp.match(/filename="?([^";]+)"?/i);
      if (plainMatch?.[1]) filename = plainMatch[1];
    }
    const blob = await res.blob();
    return { blob, filename };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('การดาวน์โหลดไฟล์ใช้เวลานานเกินไป');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}

const currencyFormatter = new Intl.NumberFormat('th-TH', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const numberFormatter = new Intl.NumberFormat('th-TH');
const thaiDateFormatter = new Intl.DateTimeFormat('th-TH', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});
const thaiDateTimeFormatter = new Intl.DateTimeFormat('th-TH', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const thaiDateCache = new Map<string, string>();
const thaiDateTimeCache = new Map<string, string>();

export function formatCurrency(amount: number | undefined | null): string {
  return currencyFormatter.format(Number(amount || 0));
}

export function formatNumber(val: number | undefined | null): string {
  return numberFormatter.format(Number(val || 0));
}

export function formatThaiDate(isoOrDate: string | undefined | null): string {
  if (!isoOrDate) return '-';
  const cached = thaiDateCache.get(isoOrDate);
  if (cached !== undefined) return cached;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate;
  const formatted = thaiDateFormatter.format(d);
  if (thaiDateCache.size > 1000) thaiDateCache.clear();
  thaiDateCache.set(isoOrDate, formatted);
  return formatted;
}

export function formatThaiDateTime(iso: string | undefined | null): string {
  if (!iso) return '-';
  const cached = thaiDateTimeCache.get(iso);
  if (cached !== undefined) return cached;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const formatted = thaiDateTimeFormatter.format(d);
  if (thaiDateTimeCache.size > 1000) thaiDateTimeCache.clear();
  thaiDateTimeCache.set(iso, formatted);
  return formatted;
}

export function formatBytes(bytes: number | undefined): string {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}
