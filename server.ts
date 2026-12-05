import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import app, { initStorage, warmStartupCache } from './server/app.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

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
      const distDir = path.resolve(__dirname, 'dist');
      app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '1y', immutable: true }));
      app.use(express.static(distDir, { maxAge: '1h' }));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '1y', immutable: true }));
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Project Management Server running on http://localhost:${PORT}`);
  });
}

startServer();
