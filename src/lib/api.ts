import type { ApiResponse } from '../types';

// Strictly in-memory token store (never localStorage or sessionStorage)
let authToken: string | null = null;

// In-memory SWR GET cache + in-flight deduplication for zero-latency tab navigation
const getCache = new Map<string, { data: unknown; ts: number }>();
const inflightGets = new Map<string, Promise<ApiResponse<unknown>>>();

export function getCachedApiData<T>(url: string): T | undefined {
  return getCache.has(url) ? (getCache.get(url)!.data as T) : undefined;
}

export function setCachedApiData(url: string, data: unknown): void {
  if (data !== undefined) {
    getCache.set(url, { data, ts: Date.now() });
  }
}

export function isApiCacheFresh(url: string, maxAgeMs = 4000): boolean {
  const entry = getCache.get(url);
  return Boolean(entry && Date.now() - entry.ts < maxAgeMs);
}

export function invalidateApiCache(prefix?: string): void {
  if (!prefix) {
    getCache.clear();
    return;
  }
  for (const key of Array.from(getCache.keys())) {
    if (key.startsWith(prefix)) {
      getCache.delete(key);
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
  if (getCache.has(url) || inflightGets.has(url)) return;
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
        getCache.set(url, { data: json.data, ts: Date.now() });
      } else if (method !== 'GET') {
        invalidateApiCache();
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

export function formatCurrency(amount: number | undefined | null): string {
  const num = Number(amount || 0);
  return num.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatNumber(val: number | undefined | null): string {
  return Number(val || 0).toLocaleString('th-TH');
}

export function formatThaiDate(isoOrDate: string | undefined | null): string {
  if (!isoOrDate) return '-';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate;
  return d.toLocaleDateString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatThaiDateTime(iso: string | undefined | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes: number | undefined): string {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}
