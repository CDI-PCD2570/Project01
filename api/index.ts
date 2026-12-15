import type { IncomingMessage, ServerResponse } from 'node:http';
import app, { initStorage } from '../server/app.ts';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    await initStorage();
  } catch (error) {
    console.error('[api] Storage initialization failed:', error);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      success: false,
      message: 'ไม่สามารถเริ่มต้นระบบจัดเก็บข้อมูลได้',
    }));
    return;
  }

  const rawUrl = req.url || '/api';
  const parsed = new URL(rawUrl, 'http://localhost');
  const vercelPath = parsed.searchParams.get('__vercel_path');
  if (vercelPath !== null) {
    parsed.searchParams.delete('__vercel_path');
    const qs = parsed.searchParams.toString();
    const cleanSubpath = vercelPath.replace(/^\/+/, '');
    req.url = `/api/${cleanSubpath}${qs ? `?${qs}` : ''}`;
  }

  return new Promise<void>((resolve, reject) => {
    res.once('finish', () => resolve());
    res.once('close', () => resolve());
    app(req as unknown as Parameters<typeof app>[0], res as unknown as Parameters<typeof app>[1], (err?: unknown) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
