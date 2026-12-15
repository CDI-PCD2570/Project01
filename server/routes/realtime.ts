import { Router } from 'express';
import type { Request, Response } from 'express';
import { loadDb } from '../db.ts';
import { getDbRevision } from '../domain.ts';
import { optionalAuth } from '../middleware.ts';
import { ensureRealtimeWatcher, realtimeSubscribers, stopRealtimeWatcher } from '../realtime.ts';
import type { AuthenticatedRequest } from '../types.ts';

export const realtimeRouter = Router();

// ============================================================================
// REALTIME POLLING & SSE STREAM
// ============================================================================
realtimeRouter.get('/realtime/status', (_req: Request, res: Response) => {
  const db = loadDb();
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      revision: getDbRevision(db),
      updatedAt: db.settings.updatedAt,
    },
  });
});

realtimeRouter.get('/realtime/stream', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  realtimeSubscribers.add(res);
  ensureRealtimeWatcher();

  const db = loadDb();
  res.write(
    `event: ready\ndata: ${JSON.stringify({
      revision: getDbRevision(db),
      updatedAt: db.settings.updatedAt,
    })}\n\n`
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      realtimeSubscribers.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    realtimeSubscribers.delete(res);
    if (realtimeSubscribers.size === 0) {
      stopRealtimeWatcher();
    }
  });
});
