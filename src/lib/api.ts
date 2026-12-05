import type { ApiResponse } from '../types';

// Strictly in-memory token store (never localStorage or sessionStorage)
let authToken: string | null = null;

// In-memory SWR GET cache + in-flight deduplication for zero-latency tab navigation
const getCache = new Map<string, { data: unknown; ts: number; stale?: boolean }>();
const inflightGets = new Map<string, Promise<ApiResponse<unknown>>>();

const STARTUP_SNAPSHOT_KEY = 'pms:startup_snapshot:v1';

interface BootWindow extends Window {
  __PMS_BOOT_PROMISE__?: Promise<ApiResponse<unknown> | null>;
}

export interface PublicStartupSnapshot<T = Record<string, unknown>> {
  data: T;
  savedAt: number;
}

export function clearStartupSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STARTUP_SNAPSHOT_KEY);
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function readStartupSnapshot<T extends object>(): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STARTUP_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicStartupSnapshot<Record<string, unknown>>;
    if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
      clearStartupSnapshot();
      return null;
    }
    const d = parsed.data;
    if (!d.settings || !d.dashboard || !Array.isArray(d.departments) || !Array.isArray(d.users)) {
      clearStartupSnapshot();
      return null;
    }
    // Enforce public-only boundary: never hydrate admin session state from localStorage
    return {
      ...d,
      authUser: null,
      isAdmin: false,
    } as T;
  } catch {
    clearStartupSnapshot();
    return null;
  }
}

export function writeStartupSnapshot(payload: {
  settings: unknown;
  departments: unknown[];
  users: unknown[];
  notifications: unknown[];
  dashboard: unknown;
  projects?: unknown[];
  activities?: unknown[];
  revision?: string;
}): void {
  if (typeof window === 'undefined') return;
  try {
    const publicOnly = {
      settings: payload.settings,
      departments: payload.departments,
      users: payload.users,
      notifications: payload.notifications,
      dashboard: payload.dashboard,
      projects: payload.projects,
      activities: payload.activities,
      revision: payload.revision,
    };
    window.localStorage.setItem(
      STARTUP_SNAPSHOT_KEY,
      JSON.stringify({ data: publicOnly, savedAt: Date.now() })
    );
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function patchStartupSnapshot(partial: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = readStartupSnapshot<Record<string, unknown>>();
    if (!existing) return;
    const next = {
      ...existing,
      ...partial,
      authUser: undefined,
      isAdmin: undefined,
    };
    delete next.authUser;
    delete next.isAdmin;
    window.localStorage.setItem(
      STARTUP_SNAPSHOT_KEY,
      JSON.stringify({ data: next, savedAt: Date.now() })
    );
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function getCachedApiData<T>(url: string): T | undefined {
  return getCache.has(url) ? (getCache.get(url)!.data as T) : undefined;
}

export function setCachedApiData(url: string, data: unknown): void {
  if (data !== undefined) {
    getCache.set(url, { data, ts: Date.now(), stale: false });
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

  // Consume early parallel <head> boot fetch once for unauthenticated initial startup
  if (!authToken && method === 'GET' && url === '/api/startup' && typeof window !== 'undefined') {
    const bw = window as BootWindow;
    const bootPromise = bw.__PMS_BOOT_PROMISE__;
    if (bootPromise) {
      delete bw.__PMS_BOOT_PROMISE__;
      try {
        const bootJson = (await bootPromise) as ApiResponse<T> | null;
        if (bootJson && bootJson.success && bootJson.data !== undefined) {
          getCache.set(url, { data: bootJson.data, ts: Date.now(), stale: false });
          return bootJson;
        }
      } catch {
        // fall through to standard fetch
      }
    }
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 30000);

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

    if (json.success && !url.startsWith('/api/realtime/')) {
      if (method === 'GET' && json.data !== undefined) {
        getCache.set(url, { data: json.data, ts: Date.now(), stale: false });
      } else if (method !== 'GET') {
        invalidateApiCache();
        clearStartupSnapshot();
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
    let json: ApiResponse<T>;
    try {
      json = JSON.parse(text) as ApiResponse<T>;
    } catch {
      return {
        success: false,
        message: res.ok
          ? 'รูปแบบข้อมูลจากเซิร์ฟเวอร์ไม่ถูกต้อง'
          : `อัปโหลดไฟล์ไม่สำเร็จ (${res.status})`,
      };
    }

    if (!res.ok && json.success !== false) {
      return {
        success: false,
        message: json.message || `อัปโหลดไฟล์ไม่สำเร็จ (${res.status})`,
      };
    }
    if (json.success) {
      invalidateApiCache();
      clearStartupSnapshot();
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
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'ไม่สามารถดาวน์โหลดไฟล์ได้' }));
    throw new Error(err.message || 'ไม่สามารถดาวน์โหลดไฟล์ได้');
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
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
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
