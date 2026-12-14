import { useEffect, useRef } from 'react';
import { apiFetch, invalidateApiCache, registerMutationRevisionHandler } from './api';

type RevisionChangeHandler = (revision: string, source: 'sse' | 'poll') => void | Promise<void>;

const refreshSubscribers = new Set<() => void>();

let lastKnownRevision = '';
let activeEventSource: EventSource | null = null;
let pollTimer: number | null = null;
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
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (activeEventSource) {
    try {
      activeEventSource.close();
    } catch {
      // ignore close errors
    }
    activeEventSource = null;
  }
}

export function startRealtimeSync(
  token: string | null,
  onRevisionChange: RevisionChangeHandler
): void {
  stopRealtimeSync();
  const runId = activeRunId;

  const handleRevision = (revision: string, source: 'sse' | 'poll') => {
    if (runId !== activeRunId || !revision) return;
    if (!lastKnownRevision) {
      lastKnownRevision = revision;
      return;
    }
    if (revision !== lastKnownRevision) {
      lastKnownRevision = revision;
      invalidateApiCache();
      void onRevisionChange(revision, source);
    }
  };

  if (typeof window !== 'undefined' && typeof EventSource !== 'undefined') {
    const streamUrl = token
      ? `/api/realtime/stream?token=${encodeURIComponent(token)}`
      : '/api/realtime/stream';
    try {
      const es = new EventSource(streamUrl);
      activeEventSource = es;

      es.addEventListener('ready', (evt) => {
        try {
          const data = JSON.parse((evt as MessageEvent).data) as { revision?: string };
          if (data.revision && !lastKnownRevision) {
            lastKnownRevision = data.revision;
          } else if (data.revision) {
            handleRevision(data.revision, 'sse');
          }
        } catch {
          // ignore malformed payload
        }
      });

      es.addEventListener('db:updated', (evt) => {
        try {
          const data = JSON.parse((evt as MessageEvent).data) as { revision?: string };
          if (data.revision) {
            handleRevision(data.revision, 'sse');
          }
        } catch {
          // ignore malformed payload
        }
      });
    } catch {
      // fall back to polling
    }
  }

  registerMutationRevisionHandler(setLastKnownRevision);

  let lastPollAt = Date.now();
  pollTimer = window.setInterval(async () => {
    if (runId !== activeRunId) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const sseOpen = typeof EventSource !== 'undefined' && activeEventSource?.readyState === EventSource.OPEN;
    const now = Date.now();
    if (sseOpen && now - lastPollAt < 60000) return;
    lastPollAt = now;
    const res = await apiFetch<{ revision?: string }>('/api/realtime/status');
    if (res.success && res.data?.revision) {
      handleRevision(res.data.revision, 'poll');
    }
  }, 15000);
}
