import type { ApiResponse } from '../types';
import { getGoogleAccessToken } from './googleAuth';

// Strictly in-memory token store (never localStorage or sessionStorage)
let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const headers = new Headers(options.headers || {});
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const googleToken = getGoogleAccessToken();
  if (googleToken && !headers.has('X-Google-Access-Token')) {
    headers.set('X-Google-Access-Token', googleToken);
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

export async function apiUpload<T = unknown>(
  url: string,
  formData: FormData
): Promise<ApiResponse<T>> {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const googleToken = getGoogleAccessToken();
  if (googleToken) {
    headers.set('X-Google-Access-Token', googleToken);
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
  const googleToken = getGoogleAccessToken();
  if (googleToken) {
    headers.set('X-Google-Access-Token', googleToken);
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
