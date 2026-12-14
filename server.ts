import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import app, { initStorage, warmStartupCache } from './server/app.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);

const staticCache = new Map<
  string,
  { raw: Buffer; gz?: Buffer; br?: Buffer; contentType: string; etag: string }
>();

function mountOptimizedDistStatic(distDir: string): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (req.path.startsWith('/api')) {
      next();
      return;
    }
    const reqPath = req.path === '/' ? '/index.html' : req.path;
    const ext = path.extname(reqPath).toLowerCase();
    const contentType = MIME_TYPES[ext];
    if (!contentType) {
      next();
      return;
    }

    const safeRel = path.normalize(reqPath).replace(/^([/\\])+/, '');
    const filePath = path.resolve(distDir, safeRel);
    if (!filePath.startsWith(distDir + path.sep) && filePath !== path.join(distDir, 'index.html')) {
      next();
      return;
    }

    let entry = staticCache.get(filePath);
    if (!entry) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
          next();
          return;
        }
        const raw = fs.readFileSync(filePath);
        const compressible = COMPRESSIBLE_EXTS.has(ext) && raw.length >= 512;
        const gz = compressible ? zlib.gzipSync(raw, { level: 6 }) : undefined;
        const br = compressible
          ? zlib.brotliCompressSync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
            })
          : undefined;
        const etag = `W/"${raw.length}-${stat.mtimeMs.toString(36)}"`;
        entry = { raw, gz, br, contentType, etag };
        if (staticCache.size < 250 && raw.length <= 2 * 1024 * 1024) {
          staticCache.set(filePath, entry);
        }
      } catch {
        next();
        return;
      }
    }

    if (req.headers['if-none-match'] === entry.etag) {
      res.status(304).end();
      return;
    }

    res.setHeader('ETag', entry.etag);
    res.setHeader('Content-Type', entry.contentType);
    if (reqPath.startsWith('/assets/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (reqPath === '/index.html') {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (entry.br && acceptEncoding.includes('br')) {
      res.setHeader('Content-Encoding', 'br');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(entry.br);
      return;
    }
    if (entry.gz && acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(entry.gz);
      return;
    }
    res.send(entry.raw);
  });

  app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '1y', immutable: true }));
  app.use(express.static(distDir, { maxAge: '1h' }));
  app.get('*', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

async function startServer() {
  // Warm storage and pre-serialized startup cache in the background so port 3000 binds immediately;
  // /api middleware awaits initStorage() on the first API request if still warming.
  initStorage()
    .then(() => {
      warmStartupCache();
    })
    .catch(() => {
      // non-fatal background warm-up
    });

  const isStartScript = process.env.npm_lifecycle_event === 'start';
  const useVite = process.env.NODE_ENV !== 'production' && !isStartScript;

  if (useVite) {
    try {
      const { createServer } = await import('vite');
      const vite = await createServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch {
      mountOptimizedDistStatic(path.resolve(__dirname, 'dist'));
    }
  } else {
    mountOptimizedDistStatic(path.resolve(__dirname, 'dist'));
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Project Management Server running on http://localhost:${PORT}`);
  });
}

startServer();
