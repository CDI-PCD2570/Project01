import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { Request, Response } from 'express';
import { IS_VERCEL, PUBLIC_GUEST_ACTOR } from './config.ts';
import { getCachedDbRef, getDbVersion, loadDb, onDbVersionBump } from './db.ts';
import { buildStartupPayload, getDbRevision } from './domain.ts';
import type { DatabaseSchema } from './types.ts';

// ============================================================================
// HTTP RESPONSE CACHE (ETag + Gzip/Brotli Pre-Compression)
// ============================================================================
let responseCacheVersion = -1;
const responsePayloadCache = new Map<string, { raw: string; gz?: Buffer; br?: Buffer; etag: string }>();

onDbVersionBump(() => {
  responsePayloadCache.clear();
  responseCacheVersion = getDbVersion();
});

export function getTimeBucket(): number {
  return Math.floor(Date.now() / 60000);
}

function computeStableEtag(db: DatabaseSchema | null, rawLength: number, timeBucket?: number): string {
  const version = getDbVersion();
  const rev = db ? getDbRevision(db) : `v${version}`;
  const seed = timeBucket !== undefined ? `${rev}:${timeBucket}` : rev;
  const hash = crypto.createHash('sha1').update(seed).digest('base64url').slice(0, 12);
  return `W/"${hash}-${rawLength}"`;
}

export function sendCachedJson(
  req: Request,
  res: Response,
  cacheKey: string,
  computeBody: () => unknown,
  options?: { timeSensitive?: boolean }
): void {
  const version = getDbVersion();
  if (responseCacheVersion !== version) {
    responsePayloadCache.clear();
    responseCacheVersion = version;
  }
  const timeBucket = options?.timeSensitive ? getTimeBucket() : undefined;
  const effectiveKey = timeBucket !== undefined ? `${cacheKey}:tb=${timeBucket}` : cacheKey;
  let entry = responsePayloadCache.get(effectiveKey);
  if (!entry) {
    const raw = JSON.stringify(computeBody());
    const etag = computeStableEtag(getCachedDbRef(), raw.length, timeBucket);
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

export function cachePrebuiltJson(key: string, db: DatabaseSchema, payload: unknown, timeBucket?: number): void {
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
    const version = getDbVersion();
    if (responseCacheVersion !== version) {
      responsePayloadCache.clear();
      responseCacheVersion = version;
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

// ============================================================================
// SERVER-SENT EVENTS (SSE) REALTIME STREAM
// ============================================================================
export const realtimeSubscribers = new Set<Response>();
let realtimeWatcherTimer: ReturnType<typeof setInterval> | null = null;
let remotePullHook: (() => Promise<boolean>) | null = null;

export function registerRemotePullHook(fn: () => Promise<boolean>): void {
  remotePullHook = fn;
}

export function broadcastRealtimeUpdate(db: DatabaseSchema, source: 'local' | 'remote'): void {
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

export function ensureRealtimeWatcher(): void {
  if (IS_VERCEL || realtimeWatcherTimer || realtimeSubscribers.size === 0) return;
  realtimeWatcherTimer = setInterval(() => {
    if (realtimeSubscribers.size === 0) {
      stopRealtimeWatcher();
      return;
    }
    if (remotePullHook) {
      remotePullHook().catch(() => {
        // non-fatal background sync check
      });
    }
  }, 4000);
}

export function stopRealtimeWatcher(): void {
  if (realtimeWatcherTimer) {
    clearInterval(realtimeWatcherTimer);
    realtimeWatcherTimer = null;
  }
}
