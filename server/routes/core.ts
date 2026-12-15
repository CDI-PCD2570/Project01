import { Router } from 'express';
import type { Response } from 'express';
import type { DepartmentRecord, UserRole } from '../../src/types.ts';
import { PUBLIC_GUEST_ACTOR } from '../config.ts';
import { loadDb, resetDatabaseToCleanState } from '../db.ts';
import {
  addAuditLog,
  buildDashboardPayload,
  buildNotificationsForProjects,
  buildStartupPayload,
  computeAllProjectMetrics,
  getDbRevision,
  getMemoizedEnrichedProjects,
  sanitizeUser,
  toPublicSettings,
} from '../domain.ts';
import { saveDb } from '../googleSync.ts';
import { optionalAuth, requireAdmin } from '../middleware.ts';
import { broadcastRealtimeUpdate, sendCachedJson, warmStartupCache } from '../realtime.ts';
import type { AuthenticatedRequest, InternalUser } from '../types.ts';
import { generateId, hashPasswordAsync, nowIso, toCsv } from '../utils.ts';

export const coreRouter = Router();

// ============================================================================
// STARTUP, APP-CONTEXT & DASHBOARD
// ============================================================================
coreRouter.get('/startup', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const fy = String(req.query.fiscalYear || '').trim();
  const dept = String(req.query.departmentId || '').trim();
  const st = String(req.query.status || '').trim();
  const isAdmin = Boolean(req.isAdmin);
  const cacheKey = `startup:${isAdmin ? '1' : '0'}:${fy}:${dept}:${st}`;
  sendCachedJson(
    req,
    res,
    cacheKey,
    () => {
      const db = loadDb();
      return buildStartupPayload(db, isAdmin, req.authUser || PUBLIC_GUEST_ACTOR, fy, dept, st);
    },
    { timeSensitive: true }
  );
});

coreRouter.get('/app-context', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const isAdmin = Boolean(req.isAdmin);
  const cacheKey = `app-context:${isAdmin ? '1' : '0'}`;
  sendCachedJson(
    req,
    res,
    cacheKey,
    () => {
      const db = loadDb();
      const user = req.authUser || PUBLIC_GUEST_ACTOR;
      const usersList = db.users.map((u) => sanitizeUser(u, db.departments));
      const visibleUsers = isAdmin ? usersList : usersList.filter((u) => u.status === 'active');

      const enrichedProjects = getMemoizedEnrichedProjects(db).list;
      const notifications = buildNotificationsForProjects(enrichedProjects, db.activities, user.role);

      return {
        success: true,
        message: 'สำเร็จ',
        data: {
          settings: toPublicSettings(db),
          departments: db.departments,
          users: visibleUsers,
          notifications,
          isAdmin,
          revision: getDbRevision(db),
        },
      };
    },
    { timeSensitive: true }
  );
});

coreRouter.get('/dashboard', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const fy = String(req.query.fiscalYear || '').trim();
  const dept = String(req.query.departmentId || '').trim();
  const st = String(req.query.status || '').trim();
  const cacheKey = `dashboard:${fy}:${dept}:${st}`;
  sendCachedJson(
    req,
    res,
    cacheKey,
    () => {
      const db = loadDb();
      const payload = buildDashboardPayload(db, {
        fiscalYear: fy,
        departmentId: dept,
        status: st,
        user: req.authUser || PUBLIC_GUEST_ACTOR,
      });
      return { success: true, message: 'สำเร็จ', data: payload };
    },
    { timeSensitive: true }
  );
});

// ============================================================================
// DEPARTMENTS CRUD
// ============================================================================
coreRouter.get('/departments', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'departments', () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: db.departments };
  });
});

coreRouter.post('/departments', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim();
  const status = req.body?.status === 'inactive' ? 'inactive' : 'active';
  if (!name) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อฝ่ายงาน' });
    return;
  }
  const db = loadDb();
  if (db.departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    res.status(400).json({ success: false, message: 'มีชื่อฝ่ายงานนี้อยู่แล้วในระบบ' });
    return;
  }
  const now = nowIso();
  const dept: DepartmentRecord = {
    departmentId: generateId('DEPT'),
    name,
    description,
    status,
    createdAt: now,
    updatedAt: now,
  };
  db.departments.push(dept);
  addAuditLog(db, req.authUser!, 'เพิ่มฝ่ายงาน', `เพิ่มฝ่ายงาน "${name}"`, dept.departmentId);
  await saveDb(db);
  res.json({ success: true, message: 'เพิ่มฝ่ายงานสำเร็จ', data: dept });
});

coreRouter.put('/departments/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const dept = db.departments.find((d) => d.departmentId === req.params.id);
  if (!dept) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลฝ่ายงาน' });
    return;
  }
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อฝ่ายงาน' });
    return;
  }
  if (db.departments.some((d) => d.departmentId !== dept.departmentId && d.name.toLowerCase() === name.toLowerCase())) {
    res.status(400).json({ success: false, message: 'มีชื่อฝ่ายงานนี้ซ้ำในระบบ' });
    return;
  }
  dept.name = name;
  dept.description = String(req.body?.description || '').trim();
  dept.status = req.body?.status === 'inactive' ? 'inactive' : 'active';
  dept.updatedAt = nowIso();
  addAuditLog(db, req.authUser!, 'แก้ไขฝ่ายงาน', `แก้ไขฝ่ายงาน "${name}"`, dept.departmentId);
  await saveDb(db);
  res.json({ success: true, message: 'แก้ไขฝ่ายงานสำเร็จ', data: dept });
});

coreRouter.delete('/departments/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const idx = db.departments.findIndex((d) => d.departmentId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลฝ่ายงาน' });
    return;
  }
  const dept = db.departments[idx];
  const inUse =
    db.projects.some((p) => p.departmentId === dept.departmentId) ||
    db.users.some((u) => u.departmentId === dept.departmentId);
  if (inUse) {
    res.status(400).json({
      success: false,
      message: 'ไม่สามารถลบฝ่ายงานที่มีผู้ใช้งานหรือโครงการผูกอยู่ได้ (สามารถเปลี่ยนสถานะเป็นปิดใช้งานแทนได้)',
    });
    return;
  }
  db.departments.splice(idx, 1);
  addAuditLog(db, req.authUser!, 'ลบฝ่ายงาน', `ลบฝ่ายงาน "${dept.name}"`, dept.departmentId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบฝ่ายงานสำเร็จ' });
});

coreRouter.get('/departments/:id/export', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const targetDeptId = String(req.params.id);
  const dept = db.departments.find((d) => d.departmentId === targetDeptId);
  if (!dept) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลฝ่ายงาน' });
    return;
  }
  const deptProjects = computeAllProjectMetrics(
    db.projects.filter((p) => p.departmentId === targetDeptId),
    db
  );
  const csv = toCsv(deptProjects as unknown as Record<string, unknown>[], [
    { key: 'projectCode', label: 'รหัสโครงการ' },
    { key: 'name', label: 'ชื่อโครงการ' },
    { key: 'fiscalYear', label: 'ปีงบประมาณ' },
    { key: 'responsibleName', label: 'ผู้รับผิดชอบ' },
    { key: 'startDate', label: 'วันเริ่มต้น' },
    { key: 'endDate', label: 'วันสิ้นสุด' },
    { key: 'budget', label: 'งบประมาณที่ได้รับ' },
    { key: 'spentAmount', label: 'ยอดเบิกจ่ายรวม' },
    { key: 'remainingBudget', label: 'งบประมาณคงเหลือ' },
    { key: 'progressPercent', label: 'ความก้าวหน้า (%)' },
    { key: 'status', label: 'สถานะ' },
    { key: 'approvalStatus', label: 'สถานะตรวจสอบ' },
  ]);
  addAuditLog(db, user, 'ดาวน์โหลดข้อมูลฝ่าย', `ส่งออกข้อมูลฝ่าย "${dept.name}"`, dept.departmentId);
  await saveDb(db);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`department_${dept.name}.csv`)}`);
  res.send(csv);
});

// ============================================================================
// USERS CRUD
// ============================================================================
coreRouter.get('/users', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const isAdmin = Boolean(req.isAdmin);
  sendCachedJson(req, res, `users:${isAdmin ? '1' : '0'}`, () => {
    const db = loadDb();
    const list = db.users.map((u) => sanitizeUser(u, db.departments));
    return {
      success: true,
      message: 'สำเร็จ',
      data: isAdmin ? list : list.filter((u) => u.status === 'active'),
    };
  });
});

coreRouter.post('/users', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const fullName = String(req.body?.fullName || '').trim();
  const position = String(req.body?.position || '').trim();
  const departmentId = String(req.body?.departmentId || '').trim();
  const role = String(req.body?.role || 'user') as UserRole;
  const status = req.body?.status === 'inactive' ? 'inactive' : 'active';

  if (!username || !password || !fullName || !departmentId) {
    res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลผู้ใช้ให้ครบถ้วน' });
    return;
  }
  if (password.length < 4) {
    res.status(400).json({ success: false, message: 'รหัสผ่านต้องมีความยาวอย่างน้อย 4 ตัวอักษร' });
    return;
  }
  if (!['user', 'head', 'admin'].includes(role)) {
    res.status(400).json({ success: false, message: 'สิทธิ์การใช้งานไม่ถูกต้อง' });
    return;
  }

  const db = loadDb();
  if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    res.status(400).json({ success: false, message: 'Username นี้มีผู้ใช้งานแล้ว กรุณาใช้ชื่ออื่น' });
    return;
  }

  const now = nowIso();
  const newUser: InternalUser = {
    userId: generateId('USR'),
    username,
    passwordHash: await hashPasswordAsync(password),
    fullName,
    position,
    departmentId,
    role,
    status,
    createdAt: now,
    updatedAt: now,
  };
  db.users.push(newUser);
  addAuditLog(db, req.authUser!, 'เพิ่มผู้ใช้งาน', `สร้างบัญชี "${username}" (${role})`, newUser.userId);
  await saveDb(db);
  res.json({ success: true, message: 'เพิ่มผู้ใช้งานสำเร็จ', data: sanitizeUser(newUser, db.departments) });
});

coreRouter.put('/users/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const target = db.users.find((u) => u.userId === req.params.id);
  if (!target) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลผู้ใช้งาน' });
    return;
  }
  const fullName = String(req.body?.fullName || '').trim();
  const position = String(req.body?.position || '').trim();
  const departmentId = String(req.body?.departmentId || '').trim();
  const role = String(req.body?.role || target.role) as UserRole;
  const status = req.body?.status === 'inactive' ? 'inactive' : 'active';

  if (!fullName || !departmentId) {
    res.status(400).json({ success: false, message: 'กรุณากรอกชื่อ-นามสกุล และฝ่ายงานให้ครบถ้วน' });
    return;
  }
  if (!['user', 'head', 'admin'].includes(role)) {
    res.status(400).json({ success: false, message: 'สิทธิ์การใช้งานไม่ถูกต้อง' });
    return;
  }
  if (target.userId === req.authUser!.userId && status === 'inactive') {
    res.status(400).json({ success: false, message: 'ไม่สามารถปิดการใช้งานบัญชีที่กำลังล็อกอินอยู่ได้' });
    return;
  }
  if (target.userId === req.authUser!.userId && role !== 'admin') {
    res.status(400).json({ success: false, message: 'ไม่สามารถลดระดับสิทธิ์บัญชีผู้ดูแลระบบที่กำลังล็อกอินอยู่ได้' });
    return;
  }

  target.fullName = fullName;
  target.position = position;
  target.departmentId = departmentId;
  target.role = role;
  target.status = status;
  target.updatedAt = nowIso();

  addAuditLog(
    db,
    req.authUser!,
    'แก้ไขผู้ใช้งาน',
    `อัปเดตข้อมูล "${target.username}" (${role}, ${status})`,
    target.userId
  );
  await saveDb(db);
  res.json({ success: true, message: 'แก้ไขข้อมูลผู้ใช้งานสำเร็จ', data: sanitizeUser(target, db.departments) });
});

coreRouter.post('/users/:id/reset-password', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const target = db.users.find((u) => u.userId === req.params.id);
  if (!target) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลผู้ใช้งาน' });
    return;
  }
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 4) {
    res.status(400).json({ success: false, message: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร' });
    return;
  }
  const hashed = await hashPasswordAsync(newPassword);
  target.passwordHash = hashed;
  target.updatedAt = nowIso();
  if (target.username === 'admin' && target.role === 'admin') {
    db.settings.adminPasswordHash = hashed;
    db.settings.updatedAt = nowIso();
  }
  addAuditLog(db, req.authUser!, 'Reset Password', `รีเซ็ตรหัสผ่านให้ "${target.username}"`, target.userId);
  await saveDb(db);
  res.json({ success: true, message: 'รีเซ็ตรหัสผ่านสำเร็จ' });
});

// ============================================================================
// SETTINGS, AUDIT LOGS & SYSTEM RESET
// ============================================================================
coreRouter.get('/settings', requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  res.json({ success: true, message: 'สำเร็จ', data: toPublicSettings(db) });
});

coreRouter.put('/settings', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser!;
  const b = req.body || {};

  const systemName = String(b.systemName || '').trim();
  const schoolName = String(b.schoolName || '').trim();
  if (!systemName || !schoolName) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อระบบและชื่อสถานศึกษา/หน่วยงาน' });
    return;
  }

  db.settings.systemName = systemName;
  db.settings.schoolName = schoolName;
  db.settings.address = String(b.address || '').trim();
  db.settings.affiliation = String(b.affiliation || '').trim();
  if (b.logoUrl !== undefined) db.settings.logoUrl = String(b.logoUrl || '').trim();
  if (b.bannerUrl !== undefined) db.settings.bannerUrl = String(b.bannerUrl || '').trim();
  db.settings.executiveName = String(b.executiveName || '').trim();
  db.settings.defaultFiscalYear = String(b.defaultFiscalYear || db.settings.defaultFiscalYear).trim();
  db.settings.footerText = String(b.footerText || '').trim();
  if (b.externalUpdateWebAppUrl !== undefined) {
    const rawWebAppUrl = String(b.externalUpdateWebAppUrl || '').trim();
    if (!rawWebAppUrl) {
      db.settings.externalUpdateWebAppUrl = '';
    } else {
      try {
        const parsedUrl = new URL(rawWebAppUrl);
        if (
          parsedUrl.protocol === 'https:' &&
          (parsedUrl.hostname === 'script.google.com' || parsedUrl.hostname === 'script.googleusercontent.com')
        ) {
          db.settings.externalUpdateWebAppUrl = rawWebAppUrl;
        }
      } catch {
        // ignore invalid external web app url
      }
    }
  }

  if (Array.isArray(b.fiscalYears)) {
    db.settings.fiscalYears = b.fiscalYears.map((v: unknown) => String(v).trim()).filter(Boolean);
  }
  if (Array.isArray(b.budgetTypes)) {
    db.settings.budgetTypes = b.budgetTypes.map((v: unknown) => String(v).trim()).filter(Boolean);
  }
  if (Array.isArray(b.expenseCategories)) {
    db.settings.expenseCategories = b.expenseCategories.map((v: unknown) => String(v).trim()).filter(Boolean);
  }
  if (Array.isArray(b.projectStatuses)) {
    db.settings.projectStatuses = b.projectStatuses.map((v: unknown) => String(v).trim()).filter(Boolean);
  }

  const newAdminPassword = String(b.newAdminPassword || '').trim();
  if (newAdminPassword) {
    if (newAdminPassword.length < 6) {
      res.status(400).json({ success: false, message: 'รหัสผ่าน Admin ใหม่ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
      return;
    }
    const hashed = await hashPasswordAsync(newAdminPassword);
    db.settings.adminPasswordHash = hashed;
    const adminUser = db.users.find((u) => u.username === 'admin' && u.role === 'admin');
    if (adminUser) {
      adminUser.passwordHash = hashed;
      adminUser.updatedAt = nowIso();
    }
  }

  db.settings.updatedAt = nowIso();
  addAuditLog(
    db,
    user,
    'เปลี่ยน Settings',
    newAdminPassword ? 'อัปเดตการตั้งค่าระบบและเปลี่ยนรหัสผ่าน Admin' : 'อัปเดตการตั้งค่าระบบ',
    'SETTINGS'
  );
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกการตั้งค่าระบบสำเร็จ', data: toPublicSettings(db) });
});

coreRouter.patch('/settings/branding', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser!;
  const b = req.body || {};
  if (b.logoUrl !== undefined) {
    db.settings.logoUrl = String(b.logoUrl || '').trim();
  }
  if (b.bannerUrl !== undefined) {
    db.settings.bannerUrl = String(b.bannerUrl || '').trim();
  }
  db.settings.updatedAt = nowIso();
  addAuditLog(db, user, 'เปลี่ยน Settings', 'อัปเดตภาพ Logo/Banner ของระบบ', 'SETTINGS');
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกภาพระบบเรียบร้อยแล้ว', data: toPublicSettings(db) });
});

coreRouter.get('/logs', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const limit = Math.min(500, Number(req.query.limit || 250));
  sendCachedJson(req, res, `logs:${limit}`, () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: db.logs.slice(0, limit) };
  });
});

coreRouter.post('/system/reset-database', requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  const freshDb = await resetDatabaseToCleanState();
  warmStartupCache();
  broadcastRealtimeUpdate(freshDb, 'local');
  res.json({
    success: true,
    message: 'รีเซ็ตฐานข้อมูลทั้งหมดเรียบร้อยแล้ว',
    data: {
      settings: toPublicSettings(freshDb),
      revision: getDbRevision(freshDb),
    },
  });
});
