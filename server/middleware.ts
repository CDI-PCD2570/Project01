import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import type { UserRecord } from '../src/types.ts';
import {
  HAS_KV,
  KV_SESSIONS_KEY,
  PROTECTED_ACCESS_ACTOR,
  PUBLIC_GUEST_ACTOR,
  TEMP_UPLOAD_DIR,
  ensureDirectories,
} from './config.ts';
import {
  kvGetString,
  loadDb,
  loadSessionsFromSqlite,
  revokedTokens,
  sessionStore,
} from './db.ts';
import { HAS_SUPABASE } from './supabase.ts';
import { sanitizeUser } from './domain.ts';
import type { AuthenticatedRequest, SessionEntry } from './types.ts';
import { verifySignedToken } from './utils.ts';

export const unlockAttemptTracker = new Map<string, { fails: number; blockedUntil: number }>();

export async function resolveRequestTokenSession(req: Request): Promise<
  | { status: 'missing' }
  | { status: 'invalid'; token: string }
  | { status: 'valid'; token: string; user: UserRecord; isAdmin: boolean }
> {
  const header = req.headers.authorization || '';
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : queryToken;
  if (!token) {
    return { status: 'missing' };
  }

  const revokedUntil = revokedTokens.get(token);
  if (revokedUntil) {
    if (revokedUntil > Date.now()) {
      return { status: 'invalid', token };
    }
    revokedTokens.delete(token);
  }

  let session = sessionStore.get(token);

  if (!session) {
    loadSessionsFromSqlite();
    session = sessionStore.get(token);
  }

  if (!session && HAS_KV && !HAS_SUPABASE) {
    const remoteSessionsRaw = await kvGetString(KV_SESSIONS_KEY);
    if (remoteSessionsRaw) {
      try {
        const arr = JSON.parse(remoteSessionsRaw) as SessionEntry[];
        const now = Date.now();
        for (const s of arr) {
          if (s && s.token && s.expiresAt > now) {
            sessionStore.set(s.token, s);
          }
        }
        session = sessionStore.get(token);
      } catch {
        // ignore
      }
    }
  }

  let userId = session && session.expiresAt > Date.now() ? session.userId : '';

  if (!userId) {
    const signed = verifySignedToken(token);
    if (signed) {
      userId = signed.uid;
    }
  }

  if (!userId) {
    sessionStore.delete(token);
    return { status: 'invalid', token };
  }

  if (userId === PROTECTED_ACCESS_ACTOR.userId) {
    return {
      status: 'valid',
      token,
      user: PROTECTED_ACCESS_ACTOR,
      isAdmin: true,
    };
  }

  const db = loadDb();
  const user = db.users.find((u) => u.userId === userId);
  if (!user || user.status !== 'active') {
    sessionStore.delete(token);
    return { status: 'invalid', token };
  }

  const safeUser = sanitizeUser(user, db.departments);
  return {
    status: 'valid',
    token,
    user: safeUser,
    isAdmin: safeUser.role === 'admin',
  };
}

export async function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  const resolved = await resolveRequestTokenSession(req);
  if (resolved.status === 'valid') {
    req.authUser = resolved.user;
    req.authToken = resolved.token;
    req.isAdmin = resolved.isAdmin;
  } else {
    req.authUser = PUBLIC_GUEST_ACTOR;
    req.isAdmin = false;
  }
  next();
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const resolved = await resolveRequestTokenSession(req);
  if (resolved.status === 'missing') {
    res.status(401).json({ success: false, message: 'กรุณายืนยันรหัสผ่านก่อนแก้ไข เปลี่ยนแปลง หรือลบข้อมูล' });
    return;
  }
  if (resolved.status === 'invalid') {
    res.status(401).json({ success: false, message: 'เซสชันหมดอายุ กรุณากรอกรหัสผ่านใหม่อีกครั้ง' });
    return;
  }
  req.authUser = resolved.user;
  req.authToken = resolved.token;
  req.isAdmin = resolved.isAdmin;
  next();
}

export async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const resolved = await resolveRequestTokenSession(req);
  if (resolved.status === 'missing') {
    res.status(401).json({
      success: false,
      message: 'กรุณากรอกรหัสผ่านก่อนแก้ไข เปลี่ยนแปลง ลบข้อมูล หรือเข้าใช้งานส่วนนี้',
    });
    return;
  }
  if (resolved.status === 'invalid') {
    res.status(401).json({ success: false, message: 'เซสชันหมดอายุ กรุณากรอกรหัสผ่านใหม่อีกครั้ง' });
    return;
  }
  if (!resolved.isAdmin) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์เข้าถึงส่วนนี้' });
    return;
  }
  req.authUser = resolved.user;
  req.authToken = resolved.token;
  req.isAdmin = true;
  next();
}

export const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureDirectories();
      cb(null, TEMP_UPLOAD_DIR);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});
