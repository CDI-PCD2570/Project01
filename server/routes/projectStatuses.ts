import express, { Router } from 'express';
import type { Response } from 'express';
import type { ProjectStatusApproval, ProjectStatusRecord } from '../../src/types.ts';
import { PUBLIC_GUEST_ACTOR } from '../config.ts';
import { loadDb } from '../db.ts';
import {
  addAuditLog,
  buildSubActivitiesFromProject,
  getMemoizedEnrichedProjects,
  getQuarterCoverageFromDates,
  parseExternalApprovalStatus,
  sanitizeProjectStatusFields,
  verifyExternalUpdatePin,
} from '../domain.ts';
import { pullLatestFromGoogleIfStale, saveDb, syncLatestDbToGoogleImmediate } from '../googleSync.ts';
import { getServerGoogleSyncMode, getServiceAccountAccessToken } from '../googleWorkspace.ts';
import { optionalAuth, requireAdmin, unlockAttemptTracker } from '../middleware.ts';
import { fetchCsvFromGoogleSheetUrl, parseGoogleSheetLocation, parseProjectStatusCsv } from '../projectStatusSheet.ts';
import { sendCachedJson } from '../realtime.ts';
import type { AuthenticatedRequest } from '../types.ts';
import { generateId, nowIso, parseThaiShortOrIsoDate } from '../utils.ts';

export const projectStatusesRouter = Router();

const sortStatuses = (items: ProjectStatusRecord[]) =>
  [...items].sort(
    (a, b) => Number(a.itemOrder || 0) - Number(b.itemOrder || 0) || a.createdAt.localeCompare(b.createdAt)
  );

projectStatusesRouter.get('/project-statuses', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'project-statuses', () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: sortStatuses(db.projectStatuses || []) };
  });
});

projectStatusesRouter.post('/project-statuses', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const body = (req.body || {}) as Record<string, unknown>;
  const { error, values } = sanitizeProjectStatusFields(body);
  if (error || !values) {
    res.status(400).json({ success: false, message: error || 'ข้อมูลไม่ถูกต้อง' });
    return;
  }

  const maxOrder = db.projectStatuses.reduce((max, item) => Math.max(max, Number(item.itemOrder || 0)), 0);
  const now = nowIso();
  const record: ProjectStatusRecord = {
    statusId: generateId('PST'),
    itemOrder: body.itemOrder !== undefined ? Number(values.itemOrder) : maxOrder + 1,
    fiscalYear: values.fiscalYear || db.settings.defaultFiscalYear || '2569',
    linkedProjectId: values.linkedProjectId || '',
    linkedActivityId: values.linkedActivityId || '',
    subActivityName: values.subActivityName || '',
    subActivities: values.subActivities || [],
    planProjectActivity: values.planProjectActivity || '',
    unit: values.unit || '',
    target: values.target || '',
    budget: Number(values.budget || 0),
    implementingUnit: values.implementingUnit || '',
    q1: Boolean(values.q1),
    q2: Boolean(values.q2),
    q3: Boolean(values.q3),
    q4: Boolean(values.q4),
    approvalDate: values.approvalDate || '',
    approvalStatus: values.approvalStatus || 'ยังไม่ขออนุมัติ',
    isLoan: Boolean(values.isLoan),
    isProcurement: Boolean(values.isProcurement),
    isHiredOperation: Boolean(values.isHiredOperation),
    isActivityCompleted: Boolean(values.isActivityCompleted),
    refundRemaining: Boolean(values.refundRemaining),
    refundBudget: Boolean(values.refundBudget),
    recordedInBpm: Boolean(values.recordedInBpm),
    notes: values.notes || '',
    createdAt: now,
    updatedAt: now,
    createdBy: user.userId,
    updatedBy: user.userId,
  };

  db.projectStatuses.push(record);
  addAuditLog(
    db,
    user,
    'เพิ่มสถานะโครงการ',
    `เพิ่มรายการสถานะโครงการ "${record.planProjectActivity.slice(0, 80)}"`,
    record.statusId
  );
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกรายการสถานะโครงการสำเร็จ', data: record });
});

projectStatusesRouter.post(
  '/project-statuses/import-projects',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    let db = loadDb();
    if (db.projects.length === 0) {
      await pullLatestFromGoogleIfStale({ force: true }).catch(() => false);
      db = loadDb();
    }
    if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
    const user = req.authUser || PUBLIC_GUEST_ACTOR;
    const normalizeFy = (v: string) => v.replace(/^พ\.ศ\.\s*/i, '').trim();
    const fiscalYearFilter = normalizeFy(String(req.body?.fiscalYear || ''));

    const existingLinked = new Set(
      db.projectStatuses.map((s) => s.linkedProjectId).filter((id): id is string => Boolean(id))
    );

    let updatedSubCount = 0;
    for (const row of db.projectStatuses) {
      if (row.linkedProjectId && (!Array.isArray(row.subActivities) || row.subActivities.length === 0)) {
        const subs = buildSubActivitiesFromProject(db, row.linkedProjectId);
        if (subs.length > 0) {
          row.subActivities = subs;
          row.updatedAt = nowIso();
          row.updatedBy = user.userId;
          updatedSubCount += 1;
        }
      }
    }

    const enrichedProjects = getMemoizedEnrichedProjects(db).list;
    const candidates = enrichedProjects.filter((p) => {
      if (existingLinked.has(p.projectId)) return false;
      if (fiscalYearFilter && normalizeFy(String(p.fiscalYear || '')) !== fiscalYearFilter) return false;
      return true;
    });

    if (candidates.length === 0) {
      let googleSynced = true;
      if (updatedSubCount > 0) {
        addAuditLog(
          db,
          user,
          'อัปเดตกิจกรรมย่อยสถานะโครงการ',
          `ดึงรายกิจกรรมย่อยจากทะเบียนโครงการเพิ่มเติมให้สถานะโครงการจำนวน ${updatedSubCount} โครงการ`,
          'PROJECT_STATUS_IMPORT_SUB'
        );
        googleSynced = await saveDb(db);
      } else if (
        db.projectStatuses.length > 0 &&
        !db.settings.googleDisconnected &&
        getServerGoogleSyncMode() !== 'unconfigured'
      ) {
        googleSynced = await syncLatestDbToGoogleImmediate();
      }
      res.json({
        success: true,
        message:
          updatedSubCount > 0
            ? googleSynced
              ? `อัปเดตรายกิจกรรมย่อยเพิ่ม ${updatedSubCount} โครงการ และบันทึกลง Google Sheet สำเร็จ`
              : `อัปเดตรายกิจกรรมย่อยเพิ่ม ${updatedSubCount} โครงการ (ซิงก์ Google Sheet ล้มเหลวชั่วคราว)`
            : db.projectStatuses.length > 0
              ? googleSynced
                ? 'ข้อมูลเป็นปัจจุบันแล้ว และบันทึกลง Google Sheet เรียบร้อย'
                : 'ข้อมูลเป็นปัจจุบันแล้ว (ไม่สามารถซิงก์ Google Sheet ชั่วคราว)'
              : 'ไม่พบโครงการในทะเบียนโครงการสำหรับนำเข้า',
        data: { addedCount: 0, updatedSubCount, items: sortStatuses(db.projectStatuses), googleSynced },
      });
      return;
    }

    let nextOrder = db.projectStatuses.reduce((max, item) => Math.max(max, Number(item.itemOrder || 0)), 0);
    const now = nowIso();
    const added: ProjectStatusRecord[] = [];

    for (const p of candidates) {
      nextOrder += 1;
      const quarters = getQuarterCoverageFromDates(p.startDate, p.endDate);
      const mappedApproval: ProjectStatusApproval =
        p.approvalStatus === 'ผ่านการตรวจสอบ'
          ? 'อนุมัติแล้ว'
          : p.approvalStatus === 'ขอให้แก้ไข'
            ? 'ไม่อนุมัติ'
            : p.approvalStatus === 'รอตรวจสอบ'
              ? 'รออนุมัติ'
              : 'ยังไม่ขออนุมัติ';
      const approvalDate = p.reviewedAt ? p.reviewedAt.slice(0, 10) : '';
      const record: ProjectStatusRecord = {
        statusId: generateId('PST'),
        itemOrder: nextOrder,
        fiscalYear: p.fiscalYear || db.settings.defaultFiscalYear || '2569',
        linkedProjectId: p.projectId,
        linkedActivityId: '',
        subActivityName: '',
        subActivities: buildSubActivitiesFromProject(db, p.projectId),
        planProjectActivity: p.planName ? `${p.planName} / ${p.name}` : p.name,
        unit: p.targetGroup ? 'คน/โครงการ' : 'โครงการ',
        target: p.quantitativeTarget || '1',
        budget: Number(p.budget || 0),
        implementingUnit: p.responsibleName || p.departmentName || '',
        q1: quarters.q1,
        q2: quarters.q2,
        q3: quarters.q3,
        q4: quarters.q4,
        approvalDate,
        approvalStatus: mappedApproval,
        isLoan: false,
        isProcurement: false,
        isHiredOperation: false,
        isActivityCompleted: p.status === 'เสร็จสิ้น' || Number(p.progressPercent || 0) >= 100,
        refundRemaining: false,
        refundBudget: false,
        recordedInBpm: false,
        notes: p.notes || '',
        createdAt: now,
        updatedAt: now,
        createdBy: user.userId,
        updatedBy: user.userId,
      };
      db.projectStatuses.push(record);
      added.push(record);
    }

    addAuditLog(
      db,
      user,
      'นำเข้าสถานะโครงการ',
      `นำเข้าสถานะโครงการจากทะเบียนโครงการจำนวน ${added.length} รายการ`,
      'PROJECT_STATUS_IMPORT'
    );
    const googleSynced = await saveDb(db);
    res.json({
      success: true,
      message: googleSynced
        ? `ดึงข้อมูลจากทะเบียนโครงการและบันทึกลง Google Sheet สำเร็จ (${added.length} รายการ)`
        : `ดึงข้อมูลจากทะเบียนโครงการสำเร็จ (${added.length} รายการ) แต่การซิงก์ Google Sheet ล้มเหลวชั่วคราว`,
      data: {
        addedCount: added.length,
        updatedSubCount,
        items: sortStatuses(db.projectStatuses),
        googleSynced,
      },
    });
  }
);

projectStatusesRouter.post(
  '/project-statuses/connect-sheet',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const db = loadDb();
    if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
    const user = req.authUser || PUBLIC_GUEST_ACTOR;
    const body = (req.body || {}) as Record<string, unknown>;
    const rawSheetUrl = String(body.sheetUrl ?? '').trim();
    const rawCsvText = typeof body.csvText === 'string' ? body.csvText : '';
    const saveOnly = Boolean(body.saveOnly);
    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    const fiscalYear =
      String(body.fiscalYear || db.settings.defaultFiscalYear || '2570')
        .replace(/^พ\.ศ\.\s*/i, '')
        .trim() || '2570';

    if (saveOnly) {
      try {
        if (!rawSheetUrl) {
          db.settings.projectStatusSheetUrl = '';
        } else {
          const loc = parseGoogleSheetLocation(rawSheetUrl);
          db.settings.projectStatusSheetUrl = loc.canonicalUrl;
        }
        addAuditLog(
          db,
          user,
          'บันทึกลิงก์ Google Sheet สถานะโครงการ',
          db.settings.projectStatusSheetUrl
            ? `บันทึกลิงก์ Google Sheet: ${db.settings.projectStatusSheetUrl}`
            : 'ล้างลิงก์ Google Sheet สถานะโครงการ',
          'PROJECT_STATUS_SHEET_LINK'
        );
        const googleSynced = await saveDb(db);
        res.json({
          success: true,
          message: db.settings.projectStatusSheetUrl
            ? 'บันทึกลิงก์ Google Sheet เรียบร้อยแล้ว'
            : 'ล้างลิงก์ Google Sheet เรียบร้อยแล้ว',
          data: {
            sheetUrl: db.settings.projectStatusSheetUrl || '',
            syncedAt: db.settings.projectStatusSheetSyncedAt || '',
            items: sortStatuses(db.projectStatuses),
            googleSynced,
          },
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          message: err instanceof Error ? err.message : 'รูปแบบลิงก์ Google Sheet ไม่ถูกต้อง',
        });
      }
      return;
    }

    try {
      let csvText = rawCsvText;
      let canonicalUrl = db.settings.projectStatusSheetUrl || '';

      if (!csvText.trim()) {
        const targetUrl = rawSheetUrl || canonicalUrl;
        if (!targetUrl) {
          res.status(400).json({ success: false, message: 'กรุณาวางลิงก์ Google Sheet ก่อนเชื่อมต่อข้อมูล' });
          return;
        }
        let saToken: string | undefined;
        if (getServerGoogleSyncMode() === 'service-account') {
          saToken = await getServiceAccountAccessToken().catch(() => undefined);
        }
        const fetched = await fetchCsvFromGoogleSheetUrl(targetUrl, saToken);
        csvText = fetched.csvText;
        canonicalUrl = fetched.location.canonicalUrl;
      } else if (rawSheetUrl) {
        canonicalUrl = parseGoogleSheetLocation(rawSheetUrl).canonicalUrl;
      }

      const parsed = parseProjectStatusCsv(csvText, {
        fiscalYear,
        actorUserId: user.userId,
      });

      const normalizeTitleKey = (t: string) =>
        t
          .replace(/^\[[^\]]+\]\s*/, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();

      const now = nowIso();
      let addedCount = 0;
      let updatedCount = 0;

      if (mode === 'replace') {
        const existingByTitle = new Map<string, ProjectStatusRecord>();
        for (const ex of db.projectStatuses) {
          existingByTitle.set(normalizeTitleKey(ex.planProjectActivity), ex);
        }
        db.projectStatuses = parsed.records.map((rec) => {
          const matched = existingByTitle.get(normalizeTitleKey(rec.planProjectActivity));
          return {
            ...rec,
            statusId: matched?.statusId || rec.statusId,
            linkedProjectId: matched?.linkedProjectId || rec.linkedProjectId || '',
            createdAt: matched?.createdAt || now,
            createdBy: matched?.createdBy || user.userId,
          };
        });
        addedCount = db.projectStatuses.length;
      } else {
        const existingByTitle = new Map<string, ProjectStatusRecord>();
        for (const ex of db.projectStatuses) {
          existingByTitle.set(normalizeTitleKey(ex.planProjectActivity), ex);
        }
        let maxOrder = db.projectStatuses.reduce((m, r) => Math.max(m, Number(r.itemOrder || 0)), 0);

        for (const rec of parsed.records) {
          const key = normalizeTitleKey(rec.planProjectActivity);
          const existing = existingByTitle.get(key);
          if (existing) {
            Object.assign(existing, {
              fiscalYear: rec.fiscalYear || existing.fiscalYear,
              unit: rec.unit || existing.unit,
              target: rec.target || existing.target,
              budget: rec.budget > 0 ? rec.budget : existing.budget,
              implementingUnit: rec.implementingUnit || existing.implementingUnit,
              q1: rec.q1,
              q2: rec.q2,
              q3: rec.q3,
              q4: rec.q4,
              approvalDate: rec.approvalDate || existing.approvalDate,
              approvalStatus: rec.approvalStatus,
              isLoan: rec.isLoan,
              isProcurement: rec.isProcurement,
              isHiredOperation: rec.isHiredOperation,
              isActivityCompleted: rec.isActivityCompleted,
              refundRemaining: rec.refundRemaining,
              refundBudget: rec.refundBudget,
              recordedInBpm: rec.recordedInBpm,
              notes: rec.notes || existing.notes,
              subActivities:
                rec.subActivities && rec.subActivities.length > 0
                  ? rec.subActivities
                  : existing.subActivities || [],
              updatedAt: now,
              updatedBy: user.userId,
            });
            updatedCount += 1;
          } else {
            maxOrder += 1;
            const nextRec: ProjectStatusRecord = {
              ...rec,
              itemOrder: maxOrder,
              createdAt: now,
              updatedAt: now,
              createdBy: user.userId,
              updatedBy: user.userId,
            };
            db.projectStatuses.push(nextRec);
            existingByTitle.set(key, nextRec);
            addedCount += 1;
          }
        }
      }

      if (canonicalUrl) {
        db.settings.projectStatusSheetUrl = canonicalUrl;
      }
      db.settings.projectStatusSheetSyncedAt = now;

      addAuditLog(
        db,
        user,
        'เชื่อมต่อข้อมูล Google Sheet สถานะโครงการ',
        `นำเข้า/อัปเดตสถานะโครงการจากลิงก์ Google Sheet (เพิ่ม ${addedCount}, อัปเดต ${updatedCount}, กิจกรรมย่อย ${parsed.subActivityCount} รายการ)`,
        'PROJECT_STATUS_SHEET_SYNC'
      );
      const googleSynced = await saveDb(db);

      res.json({
        success: true,
        message: googleSynced
          ? `เชื่อมต่อและนำเข้าข้อมูลสำเร็จ (${parsed.records.length} โครงการ / ${parsed.subActivityCount} กิจกรรมย่อย) และบันทึกลงระบบแล้ว`
          : `นำเข้าข้อมูลสำเร็จ (${parsed.records.length} โครงการ / ${parsed.subActivityCount} กิจกรรมย่อย) แต่ซิงก์ฐานข้อมูล Google Sheet ชั่วคราวไม่สำเร็จ`,
        data: {
          addedCount,
          updatedCount,
          subActivityCount: parsed.subActivityCount,
          totalImported: parsed.records.length,
          sheetUrl: db.settings.projectStatusSheetUrl || '',
          syncedAt: db.settings.projectStatusSheetSyncedAt || now,
          items: sortStatuses(db.projectStatuses),
          googleSynced,
        },
      });
    } catch (err) {
      res.status(400).json({
        success: false,
        message: err instanceof Error ? err.message : 'ไม่สามารถดึงข้อมูลจาก Google Sheet ได้',
      });
    }
  }
);

projectStatusesRouter.put(
  '/project-statuses/:id',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const db = loadDb();
    if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
    const user = req.authUser || PUBLIC_GUEST_ACTOR;
    const body = (req.body || {}) as Record<string, unknown>;
    const reqId = String(req.params.id || '').trim();
    const linkedProjectId = String(body.linkedProjectId || '').trim();

    let item = db.projectStatuses.find((s) => s.statusId === reqId);
    if (!item && linkedProjectId) {
      item = db.projectStatuses.find((s) => s.linkedProjectId === linkedProjectId);
    }

    if (!item) {
      const { error, values } = sanitizeProjectStatusFields(body);
      if (error || !values) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการสถานะโครงการ' });
        return;
      }
      const now = nowIso();
      const maxOrder = db.projectStatuses.reduce((max, row) => Math.max(max, Number(row.itemOrder || 0)), 0);
      const validStatusId = reqId && reqId !== 'undefined' && reqId !== 'null' ? reqId : generateId('PST');
      const createdAtRaw = String(body.createdAt || '').trim();
      const record: ProjectStatusRecord = {
        statusId: validStatusId,
        itemOrder: body.itemOrder !== undefined ? Number(values.itemOrder) : maxOrder + 1,
        fiscalYear: values.fiscalYear || db.settings.defaultFiscalYear || '2569',
        linkedProjectId: values.linkedProjectId || '',
        linkedActivityId: values.linkedActivityId || '',
        subActivityName: values.subActivityName || '',
        subActivities: values.subActivities || [],
        planProjectActivity: values.planProjectActivity || '',
        unit: values.unit || '',
        target: values.target || '',
        budget: Number(values.budget || 0),
        implementingUnit: values.implementingUnit || '',
        q1: Boolean(values.q1),
        q2: Boolean(values.q2),
        q3: Boolean(values.q3),
        q4: Boolean(values.q4),
        approvalDate: values.approvalDate || '',
        approvalStatus: values.approvalStatus || 'ยังไม่ขออนุมัติ',
        isLoan: Boolean(values.isLoan),
        isProcurement: Boolean(values.isProcurement),
        isHiredOperation: Boolean(values.isHiredOperation),
        isActivityCompleted: Boolean(values.isActivityCompleted),
        refundRemaining: Boolean(values.refundRemaining),
        refundBudget: Boolean(values.refundBudget),
        recordedInBpm: Boolean(values.recordedInBpm),
        notes: values.notes || '',
        createdAt: createdAtRaw || now,
        updatedAt: now,
        createdBy: user.userId,
        updatedBy: user.userId,
      };
      db.projectStatuses.push(record);
      addAuditLog(
        db,
        user,
        'แก้ไขสถานะโครงการ',
        `บันทึกสถานะโครงการ "${record.planProjectActivity.slice(0, 80)}"`,
        record.statusId
      );
      await saveDb(db);
      res.json({ success: true, message: 'อัปเดตสถานะโครงการสำเร็จ', data: record });
      return;
    }

    const { error, values } = sanitizeProjectStatusFields(body, item);
    if (error || !values) {
      res.status(400).json({ success: false, message: error || 'ข้อมูลไม่ถูกต้อง' });
      return;
    }

    Object.assign(item, values, {
      updatedAt: nowIso(),
      updatedBy: user.userId,
    });

    addAuditLog(
      db,
      user,
      'แก้ไขสถานะโครงการ',
      `ปรับปรุงสถานะโครงการ "${item.planProjectActivity.slice(0, 80)}"`,
      item.statusId
    );
    await saveDb(db);
    res.json({ success: true, message: 'อัปเดตสถานะโครงการสำเร็จ', data: item });
  }
);

projectStatusesRouter.post(
  '/project-statuses/external-update',
  express.text({ type: 'text/plain', limit: '2mb' }),
  async (req: AuthenticatedRequest, res: Response) => {
    let body: Record<string, unknown> = {};
    if (typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body || '{}');
        if (parsed && typeof parsed === 'object') {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        res.status(400).json({ success: false, message: 'รูปแบบข้อมูล JSON ไม่ถูกต้อง' });
        return;
      }
    } else if (req.body && typeof req.body === 'object') {
      body = req.body as Record<string, unknown>;
    }

    const passcode = String(body.passcode || '').trim();
    if (!passcode) {
      res.status(400).json({ success: false, message: 'กรุณากรอกรหัสยืนยันการแก้ไข (Passcode / PIN)' });
      return;
    }

    const clientKey = `ext:${req.ip || 'default'}`;
    const tracker = unlockAttemptTracker.get(clientKey);
    if (tracker && tracker.blockedUntil > Date.now()) {
      const waitSec = Math.ceil((tracker.blockedUntil - Date.now()) / 1000);
      res.status(429).json({
        success: false,
        message: `กรอกรหัสยืนยันผิดหลายครั้ง กรุณารอ ${waitSec} วินาทีแล้วลองใหม่อีกครั้ง`,
      });
      return;
    }

    const db = loadDb();
    const isPinValid = await verifyExternalUpdatePin(passcode, db);
    if (!isPinValid) {
      const nextFails = (tracker?.fails || 0) + 1;
      unlockAttemptTracker.set(clientKey, {
        fails: nextFails,
        blockedUntil: nextFails >= 5 ? Date.now() + 15000 : 0,
      });
      res.status(401).json({
        success: false,
        message: 'รหัสยืนยันการแก้ไข (Passcode / PIN) ไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง',
      });
      return;
    }
    unlockAttemptTracker.delete(clientKey);

    if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
    const statusId = String(body.statusId || '').trim();
    const subActivityId = String(body.subActivityId || '').trim();
    const linkedProjectId = String(body.linkedProjectId || '').trim();

    let item = db.projectStatuses.find((s) => s.statusId === statusId);
    if (!item && linkedProjectId) {
      item = db.projectStatuses.find((s) => s.linkedProjectId === linkedProjectId);
    }
    if (!item) {
      res.status(404).json({ success: false, message: 'ไม่พบรายการโครงการที่ต้องการอัปเดต' });
      return;
    }

    const parsedDate = parseThaiShortOrIsoDate(body.approvalDate);
    if (parsedDate.error) {
      res.status(400).json({ success: false, message: parsedDate.error });
      return;
    }
    const parsedApproval = parseExternalApprovalStatus(body.approvalStatus);
    if (parsedApproval.error || !parsedApproval.status) {
      res.status(400).json({ success: false, message: parsedApproval.error || 'สถานะการอนุมัติไม่ถูกต้อง' });
      return;
    }

    const isLoan = Boolean(body.isLoan);
    const isProcurement = Boolean(body.isProcurement);
    const isHiredOperation = Boolean(body.isHiredOperation);
    const isActivityCompleted = Boolean(body.isActivityCompleted);
    const refundRemaining = Boolean(body.refundRemaining);
    const refundBudget = Boolean(body.refundBudget);
    const recordedInBpm = Boolean(body.recordedInBpm);
    const notes = String(body.notes ?? '').trim().slice(0, 2000);

    const externalActor = {
      userId: 'EXTERNAL-RESPONSIBLE',
      username: 'responsible',
      fullName: 'ผู้รับผิดชอบโครงการ (อัปเดตสถานะ)',
    };

    let targetLabel = item.planProjectActivity;
    if (subActivityId) {
      const subs = Array.isArray(item.subActivities) ? item.subActivities : [];
      const subIdx = subs.findIndex((s) => s.subActivityId === subActivityId);
      if (subIdx === -1) {
        res.status(404).json({ success: false, message: 'ไม่พบรายการกิจกรรมย่อยที่ต้องการอัปเดต' });
        return;
      }
      const existingSub = subs[subIdx];
      subs[subIdx] = {
        ...existingSub,
        approvalDate: parsedDate.iso,
        approvalStatus: parsedApproval.status,
        isLoan,
        isProcurement,
        isHiredOperation,
        isCompleted: isActivityCompleted,
        refundRemaining,
        refundBudget,
        recordedInBpm,
        notes: notes.slice(0, 1000),
      };
      item.subActivities = subs;
      targetLabel = `${item.planProjectActivity} > ${existingSub.name}`;
    } else {
      item.approvalDate = parsedDate.iso;
      item.approvalStatus = parsedApproval.status;
      item.isLoan = isLoan;
      item.isProcurement = isProcurement;
      item.isHiredOperation = isHiredOperation;
      item.isActivityCompleted = isActivityCompleted;
      item.refundRemaining = refundRemaining;
      item.refundBudget = refundBudget;
      item.recordedInBpm = recordedInBpm;
      item.notes = notes;
    }

    item.updatedAt = nowIso();
    item.updatedBy = externalActor.userId;

    addAuditLog(
      db,
      externalActor,
      'อัปเดตสถานะโครงการ (ผู้รับผิดชอบ)',
      `อัปเดตคอลัมน์ X-AG ของ "${targetLabel.slice(0, 90)}" (${parsedApproval.status})`,
      item.statusId
    );

    const googleSynced = await saveDb(db);
    res.json({
      success: true,
      message: googleSynced
        ? 'อัปเดตสถานะโครงการและซิงก์ข้อมูลลง Google Sheet สำเร็จ'
        : 'อัปเดตสถานะโครงการลงระบบเรียบร้อยแล้ว',
      data: {
        item,
        googleSynced,
      },
    });
  }
);

projectStatusesRouter.delete(
  '/project-statuses/:id',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const db = loadDb();
    if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];
    const user = req.authUser || PUBLIC_GUEST_ACTOR;
    const reqId = String(req.params.id || '').trim();
    const linkedProjectId = String(req.query.linkedProjectId || '').trim();
    let idx = db.projectStatuses.findIndex((s) => s.statusId === reqId);
    if (idx === -1 && linkedProjectId) {
      idx = db.projectStatuses.findIndex((s) => s.linkedProjectId === linkedProjectId);
    }
    if (idx === -1) {
      res.status(404).json({ success: false, message: 'ไม่พบรายการสถานะโครงการ' });
      return;
    }
    const [removed] = db.projectStatuses.splice(idx, 1);
    addAuditLog(
      db,
      user,
      'ลบสถานะโครงการ',
      `ลบรายการสถานะโครงการ "${removed.planProjectActivity.slice(0, 80)}"`,
      removed.statusId
    );
    await saveDb(db);
    res.json({ success: true, message: 'ลบรายการสถานะโครงการสำเร็จ' });
  }
);
