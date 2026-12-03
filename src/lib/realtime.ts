import { useEffect, useRef } from 'react';
import { apiFetch, invalidateApiCache } from './api';

interface RealtimeStatusPayload {
  revision: string;
  updatedAt: string;
  googleLastSyncedAt: string;
  googleSyncMode?: string;
  googleConfigured?: boolean;
}

type RevisionChangeHandler = (revision: string, source: 'sse' | 'poll') => void | Promise<void>;

const refreshSubscribers = new Set<() => void>();

let lastKnownRevision = '';
let activeEventSource: EventSource | null = null;
let reconnectTimer: number | null = null;
let pollTimer: number | null = null;
let sseConnected = false;
let lastStatusCheckAt = 0;
let activeCheckInFlight: Promise<void> | null = null;
let cleanupWindowListeners: (() => void) | null = null;
let activeRunId = 0;

export function setLastKnownRevision(revision: string): void {
  if (revision) {
    lastKnownRevision = revision;
  }
}

export function getLastKnownRevision(): string {
  return lastKnownRevision;
}

export function emitRealtimeRefresh(): void {
  invalidateApiCache();
  for (const cb of Array.from(refreshSubscribers)) {
    try {
      cb();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeRealtimeRefresh(listener: () => void): () => void {
  refreshSubscribers.add(listener);
  return () => {
    refreshSubscribers.delete(listener);
  };
}

export function useRealtimeRefresh(onRefresh: () => void): void {
  const ref = useRef(onRefresh);
  ref.current = onRefresh;

  useEffect(() => {
    return subscribeRealtimeRefresh(() => {
      ref.current();
    });
  }, []);
}

export function stopRealtimeSync(): void {
  activeRunId += 1;
  sseConnected = false;
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (cleanupWindowListeners) {
    cleanupWindowListeners();
    cleanupWindowListeners = null;
  }
}

export function startRealtimeSync(
  token: string | null,
  onRevisionChange: RevisionChangeHandler
): void {
  stopRealtimeSync();
  const runId = activeRunId;

  const handleIncomingRevision = async (revision: string, source: 'sse' | 'poll') => {
    if (!revision || runId !== activeRunId) return;
    if (!lastKnownRevision) {
      lastKnownRevision = revision;
      return;
    }
    if (revision !== lastKnownRevision) {
      lastKnownRevision = revision;
      await onRevisionChange(revision, source);
    }
  };

  const checkStatusNow = async (minGapMs = 1500, forceRemote = false) => {
    if (runId !== activeRunId) return;
    if (Date.now() - lastStatusCheckAt < minGapMs) return;
    if (activeCheckInFlight) return activeCheckInFlight;

    lastStatusCheckAt = Date.now();
    activeCheckInFlight = (async () => {
      try {
        const endpoint = forceRemote ? '/api/realtime/status?force=1' : '/api/realtime/status';
        const res = await apiFetch<RealtimeStatusPayload>(endpoint);
        if (runId !== activeRunId) return;
        if (res.success && res.data?.revision) {
          await handleIncomingRevision(res.data.revision, 'poll');
        }
      } catch {
        // ignore transient network glitches during background check
      } finally {
        activeCheckInFlight = null;
      }
    })();
    return activeCheckInFlight;
  };

  const connectSse = () => {
    if (!token || runId !== activeRunId || typeof EventSource === 'undefined') return;
    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }

    const es = new EventSource(`/api/realtime/stream?token=${encodeURIComponent(token)}`);
    activeEventSource = es;

    es.addEventListener('ready', (evt) => {
      if (runId !== activeRunId) return;
      sseConnected = true;
      try {
        const data = JSON.parse((evt as MessageEvent).data) as Partial<RealtimeStatusPayload>;
        if (data.revision) {
          void handleIncomingRevision(data.revision, 'sse');
        }
      } catch {
        // ignore malformed ready payload
      }
    });

    es.addEventListener('db:updated', (evt) => {
      if (runId !== activeRunId) return;
      sseConnected = true;
      try {
        const data = JSON.parse((evt as MessageEvent).data) as Partial<RealtimeStatusPayload>;
        if (data.revision) {
          void handleIncomingRevision(data.revision, 'sse');
        }
      } catch {
        // ignore malformed update payload
      }
    });

    es.onerror = () => {
      if (runId !== activeRunId) return;
      sseConnected = false;
      if (es.readyState === EventSource.CLOSED) {
        if (activeEventSource === es) {
          activeEventSource = null;
        }
        if (reconnectTimer === null) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connectSse();
          }, 5000);
        }
      }
    };
  };

  if (token) {
    connectSse();
  }

  // Backup polling (handles serverless hosts where SSE streams are short-lived or buffered)
  pollTimer = window.setInterval(() => {
    if (runId !== activeRunId) return;
    if (document.visibilityState !== 'visible') return;
    const minInterval = token ? (sseConnected ? 7500 : 3500) : 9000;
    void checkStatusNow(minInterval, false);
  }, 3500);

  // Instant sync when switching tabs between Google AI Studio and the deployed Web App
  const onFocusOrVisible = () => {
    if (runId !== activeRunId) return;
    if (document.visibilityState === 'visible') {
      void checkStatusNow(1000, true);
    }
  };
  window.addEventListener('focus', onFocusOrVisible);
  document.addEventListener('visibilitychange', onFocusOrVisible);
  cleanupWindowListeners = () => {
    window.removeEventListener('focus', onFocusOrVisible);
    document.removeEventListener('visibilitychange', onFocusOrVisible);
  };

  // Seed initial revision if not yet captured
  if (!lastKnownRevision) {
    void checkStatusNow(0);
  }
}
