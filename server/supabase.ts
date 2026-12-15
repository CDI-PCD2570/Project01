import type { DatabaseSchema, SessionEntry } from './types.ts';

const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const FILES_BUCKET = 'pms-files';
const IS_PRODUCTION = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.NODE_ENV === 'production');

export const HAS_SUPABASE = Boolean(supabaseUrl && serviceRoleKey);

export function validateSupabaseConfig(): void {
  const missing = [
    !supabaseUrl && 'SUPABASE_URL',
    !serviceRoleKey && 'SUPABASE_SERVICE_ROLE_KEY',
  ].filter(Boolean);
  if (missing.length > 0 && (IS_PRODUCTION || supabaseUrl || serviceRoleKey)) {
    throw new Error(`Missing Supabase environment variables: ${missing.join(', ')}`);
  }
}

function assertConfigured(): void {
  validateSupabaseConfig();
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be configured');
  }
}

async function request<T>(
  path: string,
  options: { method?: string; body?: BodyInit; headers?: HeadersInit; timeoutMs?: number } = {}
): Promise<T | null> {
  assertConfigured();
  const headers = new Headers(options.headers);
  headers.set('apikey', serviceRoleKey);
  headers.set('Authorization', `Bearer ${serviceRoleKey}`);
  if (options.body && !(options.body instanceof Uint8Array)) {
    headers.set('Content-Type', headers.get('Content-Type') || 'application/json');
  }

  const response = await fetch(`${supabaseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body,
    signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
  });
  if (!response.ok) {
    throw new Error(`Supabase request failed (${response.status} ${response.statusText})`);
  }
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }
  return (await response.arrayBuffer()) as T;
}

export async function loadSupabaseDb(): Promise<DatabaseSchema | null> {
  const rows = await request<Array<{ payload: DatabaseSchema }>>(
    '/rest/v1/app_state?id=eq.1&select=payload'
  );
  return rows?.[0]?.payload ?? null;
}

export async function saveSupabaseDb(db: DatabaseSchema): Promise<void> {
  await request('/rest/v1/app_state?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ id: 1, payload: db }]),
  });
}

export async function loadSupabaseSessions(): Promise<SessionEntry[]> {
  const rows = await request<Array<{ token: string; user_id: string; expires_at: number }>>(
    `/rest/v1/app_sessions?expires_at=gt.${Date.now()}&select=token,user_id,expires_at`
  );
  return (rows || []).map((row) => ({
    token: row.token,
    userId: row.user_id,
    expiresAt: Number(row.expires_at),
  }));
}

export async function saveSupabaseSessions(
  sessions: SessionEntry[],
  removedToken?: string
): Promise<void> {
  if (sessions.length > 0) {
    await request('/rest/v1/app_sessions?on_conflict=token', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(
        sessions.map((session) => ({
          token: session.token,
          user_id: session.userId,
          expires_at: session.expiresAt,
        }))
      ),
    });
  }
  await request(`/rest/v1/app_sessions?expires_at=lte.${Date.now()}`, { method: 'DELETE' });
  if (removedToken) {
    await request(`/rest/v1/app_sessions?token=eq.${encodeURIComponent(removedToken)}`, {
      method: 'DELETE',
    });
  }
}

export async function clearSupabaseSessions(): Promise<void> {
  await request('/rest/v1/app_sessions?token=not.is.null', { method: 'DELETE' });
}

export async function saveSupabaseFile(fileId: string, file: Buffer): Promise<void> {
  const path = `/storage/v1/object/${FILES_BUCKET}/${encodeURIComponent(fileId)}`;
  const body = new Uint8Array(file.byteLength);
  body.set(file);
  await request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: new Blob([body]),
    timeoutMs: 60000,
  });
}

export async function loadSupabaseFile(fileId: string): Promise<Buffer | null> {
  const path = `/storage/v1/object/${FILES_BUCKET}/${encodeURIComponent(fileId)}`;
  try {
    const data = await request<ArrayBuffer>(path, { timeoutMs: 60000 });
    return data ? Buffer.from(data) : null;
  } catch (error) {
    if (error instanceof Error && error.message.includes('(404 ')) return null;
    throw error;
  }
}

export async function deleteSupabaseFile(fileId: string): Promise<void> {
  await request(`/storage/v1/object/${FILES_BUCKET}`, {
    method: 'DELETE',
    body: JSON.stringify({ prefixes: [fileId] }),
  });
}

export async function clearSupabaseFiles(fileIds: string[]): Promise<void> {
  for (const fileId of fileIds) {
    await deleteSupabaseFile(fileId);
  }
}
