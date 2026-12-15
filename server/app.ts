import zlib from 'node:zlib';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ensureDirectories } from './config.ts';
import { getCachedDbRef, initStorage, isStorageReady } from './db.ts';
import { getDbRevision } from './domain.ts';
import { warmStartupCache } from './realtime.ts';
import { authRouter } from './routes/auth.ts';
import { coreRouter } from './routes/core.ts';
import { filesRouter } from './routes/files.ts';
import { googleAndRealtimeRouter } from './routes/googleAndRealtime.ts';
import { projectStatusesRouter } from './routes/projectStatuses.ts';
import { projectsRouter } from './routes/projects.ts';

export { ensureDirectories, initStorage, warmStartupCache };

const app = express();
app.set('etag', 'strong');
app.use(express.json({ limit: '5mb' }));

// Global /api middleware: storage initialization guard, revision header, and dynamic Brotli/Gzip compression
app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
  const pathUrl = req.path || '';
  const isRealtimeRoute = pathUrl.startsWith('/realtime/');
  const isBrandingAsset = pathUrl.startsWith('/public/branding/');

  if (
    !isRealtimeRoute &&
    !pathUrl.startsWith('/backup/') &&
    !pathUrl.includes('/download') &&
    !pathUrl.includes('/view') &&
    !isBrandingAsset
  ) {
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) return origJson(body);
      const currentDb = getCachedDbRef();
      if (req.method !== 'GET' && req.method !== 'HEAD' && currentDb) {
        res.setHeader('X-DB-Revision', getDbRevision(currentDb));
      }
      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      if (acceptEncoding.includes('br') || acceptEncoding.includes('gzip')) {
        const raw = JSON.stringify(body);
        if (raw.length >= 2048) {
          if (acceptEncoding.includes('br')) {
            const br = zlib.brotliCompressSync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 2 },
            });
            res.setHeader('Content-Encoding', 'br');
            res.setHeader('Vary', 'Accept-Encoding');
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            return res.send(br);
          }
          const gz = zlib.gzipSync(raw, { level: 1 });
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return res.send(gz);
        }
      }
      return origJson(body);
    }) as typeof res.json;
  }

  try {
    if (!isStorageReady()) {
      await initStorage();
    }
    next();
  } catch {
    res.status(500).json({ success: false, message: 'ไม่สามารถเริ่มต้นระบบจัดเก็บข้อมูลได้' });
  }
});

// Mount modular API routers
app.use('/api', authRouter);
app.use('/api', coreRouter);
app.use('/api', projectsRouter);
app.use('/api', filesRouter);
app.use('/api', googleAndRealtimeRouter);
app.use('/api', projectStatusesRouter);

// API 404 fallback
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ success: false, message: 'ไม่พบ API Endpoint ที่ร้องขอ' });
});

export default app;
