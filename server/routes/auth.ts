import { Router } from 'express';
import type { Request, Response } from 'express';
import type { UserRole } from '../../src/types.ts';
import {
  DEFAULT_SECTION_PASSCODE_HASH,
  PROTECTED_ACCESS_ACTOR,
  getEnvAdminPassword,
} from '../config.ts';
import { loadDb, persistSessions, revokedTokens, sessionStore } from '../db.ts';
import { addAuditLog, getDbRevision, sanitizeUser, toPublicSettings, verifyAdminPasswordAsync } from '../domain.ts';
import { resolveFileBuffer, saveDb } from '../persistence.ts';
import { optionalAuth, requireAuth, unlockAttemptTracker } from '../middleware.ts';
import { sendCachedJson } from '../realtime.ts';
import type { AuthenticatedRequest } from '../types.ts';
import { createSignedToken, hashPasswordAsync, nowIso, verifyPasswordHashAsync } from '../utils.ts';

export const authRouter = Router();

authRouter.get('/bootstrap', (req: Request, res: Response) => {
  sendCachedJson(req, res, 'bootstrap', () => {
    const db = loadDb();
    return {
      success: true,
      message: 'สำเร็จ',
      data: {
        settings: toPublicSettings(db),
        departments: db.departments.filter((d) => d.status === 'active'),
        revision: getDbRevision(db),
      },
    };
  });
});

authRouter.get('/public/branding/:fileId', async (req: Request, res: Response) => {
  const db = loadDb();
  const file = db.files.find((f) => f.fileId === req.params.fileId && f.category === 'branding');
  if (!file) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์' });
    return;
  }
  const buf = await resolveFileBuffer(file);
  if (!buf) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์ในพื้นที่จัดเก็บ' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  res.send(buf);
});

authRouter.post('/access/unlock', async (req: Request, res: Response) => {
  const passcode = String(req.body?.passcode || '').trim();
  if (!passcode) {
    res.status(400).json({ success: false, message: 'กรุณากรอกรหัสผ่านเข้าใช้งาน' });
    return;
  }

  const clientKey = req.ip || 'default';
  const tracker = unlockAttemptTracker.get(clientKey);
  if (tracker && tracker.blockedUntil > Date.now()) {
    const waitSec = Math.ceil((tracker.blockedUntil - Date.now()) / 1000);
    res.status(429).json({
      success: false,
      message: `กรอกรหัสผ่านผิดหลายครั้ง กรุณารอ ${waitSec} วินาทีแล้วลองใหม่อีกครั้ง`,
    });
    return;
  }

  const valid = await verifyPasswordHashAsync(passcode, DEFAULT_SECTION_PASSCODE_HASH);

  if (!valid) {
    const nextFails = (tracker?.fails || 0) + 1;
    unlockAttemptTracker.set(clientKey, {
      fails: nextFails,
      blockedUntil: nextFails >= 5 ? Date.now() + 15000 : 0,
    });
    res.status(401).json({ success: false, message: 'รหัสผ่านไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง' });
    return;
  }

  unlockAttemptTracker.delete(clientKey);

  const ttlMs = 12 * 60 * 60 * 1000;
  const token = createSignedToken(PROTECTED_ACCESS_ACTOR.userId, ttlMs);
  sessionStore.set(token, {
    token,
    userId: PROTECTED_ACCESS_ACTOR.userId,
    expiresAt: Date.now() + ttlMs,
  });
  await persistSessions();

  const db = loadDb();
  addAuditLog(
    db,
    PROTECTED_ACCESS_ACTOR,
    'ปลดล็อกสิทธิ์แก้ไขและจัดการระบบ',
    'ยืนยันรหัสผ่านเข้าใช้งานสิทธิ์แก้ไข เปลี่ยนแปลง ลบข้อมูล และส่วนจัดการระบบ',
    PROTECTED_ACCESS_ACTOR.userId
  );
  await saveDb(db);

  res.json({
    success: true,
    message: 'ยืนยันรหัสผ่านถูกต้อง',
    data: {
      token,
      user: PROTECTED_ACCESS_ACTOR,
      settings: toPublicSettings(db),
    },
  });
});

authRouter.post('/auth/setup-admin', async (req: Request, res: Response) => {
  const db = loadDb();
  if (db.settings.adminPasswordHash || getEnvAdminPassword()) {
    res.status(403).json({ success: false, message: 'ระบบตั้งค่ารหัสผ่าน Admin ไว้เรียบร้อยแล้ว' });
    return;
  }
  const password = String(req.body?.password || '').trim();
  const fullName = String(req.body?.fullName || '').trim() || 'ผู้ดูแลระบบกลาง';
  if (password.length < 6) {
    res.status(400).json({ success: false, message: 'รหัสผ่าน Admin ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    return;
  }
  const hash = await hashPasswordAsync(password);
  db.settings.adminPasswordHash = hash;
  db.settings.updatedAt = nowIso();
  let adminUser = db.users.find((u) => u.role === 'admin' && u.username === 'admin');
  if (adminUser) {
    adminUser.passwordHash = hash;
    adminUser.fullName = fullName;
    adminUser.updatedAt = nowIso();
  } else {
    const now = nowIso();
    adminUser = {
      userId: 'USR-ADMIN',
      username: 'admin',
      passwordHash: hash,
      fullName,
      position: 'ผู้ดูแลระบบ',
      departmentId: db.departments[0]?.departmentId || 'DEPT-04',
      role: 'admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    db.users.unshift(adminUser);
  }

  const ttlMs = 12 * 60 * 60 * 1000;
  const token = createSignedToken(adminUser.userId, ttlMs);
  sessionStore.set(token, {
    token,
    userId: adminUser.userId,
    expiresAt: Date.now() + ttlMs,
  });
  await persistSessions();

  const safeUser = sanitizeUser(adminUser, db.departments);
  addAuditLog(
    db,
    { userId: adminUser.userId, username: adminUser.username, fullName },
    'Setup Admin',
    'ตั้งค่ารหัสผ่านผู้ดูแลระบบครั้งแรก',
    adminUser.userId
  );
  await saveDb(db);
  res.json({
    success: true,
    message: 'ตั้งค่ารหัสผ่านผู้ดูแลระบบสำเร็จ',
    data: {
      token,
      user: safeUser,
      settings: toPublicSettings(db),
    },
  });
});

authRouter.post('/auth/login', async (req: Request, res: Response) => {
  const username = String(req.body?.username || '').trim();
  const rawPassword = String(req.body?.password || '');
  const trimmedPassword = rawPassword.trim();
  const role = String(req.body?.role || '').trim() as UserRole;

  if (!username || !rawPassword || !role) {
    res.status(400).json({ success: false, message: 'กรุณากรอกชื่อผู้ใช้ รหัสผ่าน และเลือกสิทธิ์การใช้งาน' });
    return;
  }

  const db = loadDb();
  const user = db.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!user) {
    res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    return;
  }
  if (user.status !== 'active') {
    res.status(403).json({ success: false, message: 'บัญชีผู้ใช้งานนี้ถูกปิดการใช้งาน' });
    return;
  }
  if (user.role !== role) {
    res.status(403).json({
      success: false,
      message: 'สิทธิ์การใช้งาน (Role) ไม่ตรงกับข้อมูลในระบบ กรุณาเลือกบทบาทให้ตรงกับบัญชีผู้ใช้',
    });
    return;
  }

  if (
    user.role === 'admin' &&
    user.username.toLowerCase() === 'admin' &&
    !db.settings.adminPasswordHash &&
    !getEnvAdminPassword()
  ) {
    res.status(409).json({
      success: false,
      message:
        'ระบบยังไม่ได้ตั้งค่ารหัสผ่านผู้ดูแลระบบ (หรือข้อมูลชั่วคราวบน Serverless ถูกรีเซ็ต) กรุณาตั้งค่ารหัสผ่าน Admin ใหม่',
      data: { needsAdminSetup: true },
    });
    return;
  }

  let valid = false;
  if (user.role === 'admin' && user.username.toLowerCase() === 'admin') {
    valid =
      (await verifyAdminPasswordAsync(rawPassword, db)) ||
      (trimmedPassword !== rawPassword && (await verifyAdminPasswordAsync(trimmedPassword, db)));
  } else {
    valid =
      (await verifyPasswordHashAsync(rawPassword, user.passwordHash)) ||
      (trimmedPassword !== rawPassword && (await verifyPasswordHashAsync(trimmedPassword, user.passwordHash)));
  }

  if (!valid) {
    res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    return;
  }

  const ttlMs = 12 * 60 * 60 * 1000;
  const token = createSignedToken(user.userId, ttlMs);
  sessionStore.set(token, {
    token,
    userId: user.userId,
    expiresAt: Date.now() + ttlMs,
  });
  await persistSessions();

  const safeUser = sanitizeUser(user, db.departments);
  addAuditLog(db, safeUser, 'Login', `เข้าสู่ระบบด้วยสิทธิ์ ${role}`, safeUser.userId);
  await saveDb(db);

  res.json({
    success: true,
    message: 'เข้าสู่ระบบสำเร็จ',
    data: {
      token,
      user: safeUser,
      settings: toPublicSettings(db),
    },
  });
});

authRouter.post('/auth/logout', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (req.authToken) {
    revokedTokens.set(req.authToken, Date.now() + 12 * 60 * 60 * 1000);
    sessionStore.delete(req.authToken);
    await persistSessions(req.authToken);
  }
  if (req.isAdmin && req.authUser) {
    const db = loadDb();
    addAuditLog(db, req.authUser, 'Logout', 'ล็อกสิทธิ์ผู้ดูแลระบบ (ออกจากโหมด Admin)', req.authUser.userId);
    await saveDb(db);
  }
  res.json({ success: true, message: 'ล็อกสิทธิ์ผู้ดูแลระบบเรียบร้อยแล้ว' });
});

authRouter.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      user: req.authUser,
      isAdmin: Boolean(req.isAdmin),
      settings: toPublicSettings(db),
    },
  });
});
