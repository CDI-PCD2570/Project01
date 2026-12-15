import { Router } from 'express';
import type { Response } from 'express';
import type {
  ActivityRecord,
  ApprovalStatus,
  ExpenseRecord,
  ProgressRecord,
  ProjectRecord,
  ReportRecord,
} from '../../src/types.ts';
import { PUBLIC_GUEST_ACTOR } from '../config.ts';
import { deleteStoredFileArtifacts, loadDb } from '../db.ts';
import {
  addAuditLog,
  buildEnrichedActivitiesList,
  canMutateProject,
  canViewProject,
  computeProjectMetrics,
  getMemoizedEnrichedProjects,
  syncProjectProgressFromHistory,
  validateProjectPayload,
} from '../domain.ts';
import { saveDb } from '../persistence.ts';
import { optionalAuth, requireAdmin } from '../middleware.ts';
import { sendCachedJson } from '../realtime.ts';
import type { AuthenticatedRequest } from '../types.ts';
import { generateId, nowIso } from '../utils.ts';

export const projectsRouter = Router();

// ============================================================================
// PROJECTS CRUD + COPY + REVIEW + DETAIL
// ============================================================================
projectsRouter.get('/projects', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'projects', () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: getMemoizedEnrichedProjects(db).list };
  });
});

projectsRouter.get('/projects/:id', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const enriched = getMemoizedEnrichedProjects(db).byId.get(String(req.params.id));
  if (!enriched) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  if (!canViewProject(req.authUser || PUBLIC_GUEST_ACTOR, enriched)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ดูโครงการนี้' });
    return;
  }

  sendCachedJson(req, res, `project-detail:${enriched.projectId}`, () => {
    const liveDb = loadDb();
    const proj = getMemoizedEnrichedProjects(liveDb).byId.get(enriched.projectId) || enriched;
    const actSpentMap = new Map<string, number>();
    const projectExpensesRaw: ExpenseRecord[] = [];
    for (const e of liveDb.expenses) {
      if (e.projectId === proj.projectId) {
        projectExpensesRaw.push(e);
        if (e.activityId) {
          actSpentMap.set(e.activityId, (actSpentMap.get(e.activityId) || 0) + Number(e.amount || 0));
        }
      }
    }

    const activities = liveDb.activities
      .filter((a) => a.projectId === proj.projectId)
      .map((a) => ({ ...a, spentAmount: actSpentMap.get(a.activityId) || 0 }));

    const actMap = new Map(activities.map((a) => [a.activityId, a.name]));
    const fileMap = new Map(liveDb.files.map((f) => [f.fileId, f.originalName]));
    const expenses = projectExpensesRaw.map((e) => ({
      ...e,
      activityName: actMap.get(e.activityId) || '-',
      attachmentFileName: fileMap.get(e.attachmentFileId) || '',
    }));

    const progress = liveDb.progress
      .filter((pr) => pr.projectId === proj.projectId)
      .map((pr) => ({
        ...pr,
        activityId: pr.activityId || '',
        activityName: pr.activityId ? actMap.get(pr.activityId) || pr.activityName || '' : '',
      }))
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate));

    const files = liveDb.files
      .filter((f) => f.projectId === proj.projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const reports = liveDb.reports
      .filter((r) => r.projectId === proj.projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      success: true,
      message: 'สำเร็จ',
      data: {
        project: proj,
        activities,
        expenses,
        progress,
        files,
        reports,
      },
    };
  });
});

projectsRouter.post('/projects', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const err = validateProjectPayload(req.body || {});
  if (err) {
    res.status(400).json({ success: false, message: err });
    return;
  }

  const db = loadDb();
  const b = req.body;
  const deptId = String(b.departmentId || user.departmentId || db.departments[0]?.departmentId || '').trim();
  const responsibleUserId = String(b.responsibleUserId || user.userId).trim();
  const respUser = db.users.find((u) => u.userId === responsibleUserId);
  const now = nowIso();

  const newProject: ProjectRecord = {
    projectId: generateId('PRJ'),
    projectCode: String(b.projectCode).trim(),
    name: String(b.name).trim(),
    fiscalYear: String(b.fiscalYear).trim(),
    planName: String(b.planName || '').trim(),
    departmentId: deptId,
    responsibleUserId,
    responsibleName: String(b.responsibleName || respUser?.fullName || user.fullName).trim(),
    coResponsible: String(b.coResponsible || '').trim(),
    rationale: String(b.rationale || '').trim(),
    objectives: String(b.objectives || '').trim(),
    quantitativeTarget: String(b.quantitativeTarget || '').trim(),
    qualitativeTarget: String(b.qualitativeTarget || '').trim(),
    targetGroup: String(b.targetGroup || '').trim(),
    location: String(b.location || '').trim(),
    startDate: String(b.startDate).trim(),
    endDate: String(b.endDate).trim(),
    budget: Number(b.budget),
    budgetSource: String(b.budgetSource || db.settings.budgetTypes[0] || '').trim(),
    kpi: String(b.kpi || '').trim(),
    expectedOutcome: String(b.expectedOutcome || '').trim(),
    status: String(b.status || 'กำลังดำเนินงาน').trim(),
    progressPercent: Number(b.progressPercent ?? 0),
    notes: String(b.notes || '').trim(),
    approvalStatus: 'รอตรวจสอบ',
    reviewComment: '',
    reviewedBy: '',
    reviewedAt: '',
    createdAt: now,
    updatedAt: now,
    createdBy: user.userId,
    updatedBy: user.userId,
  };

  db.projects.unshift(newProject);
  addAuditLog(
    db,
    user,
    'เพิ่มโครงการ',
    `สร้างโครงการ "${newProject.name}" (${newProject.projectCode})`,
    newProject.projectId
  );
  await saveDb(db);
  res.json({ success: true, message: 'สร้างโครงการสำเร็จ', data: computeProjectMetrics(newProject, db) });
});

projectsRouter.put('/projects/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const project = db.projects.find((p) => p.projectId === req.params.id);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  if (!canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขโครงการนี้' });
    return;
  }

  const err = validateProjectPayload(req.body || {});
  if (err) {
    res.status(400).json({ success: false, message: err });
    return;
  }

  const b = req.body;
  const newBudget = Number(b.budget);
  const currentActsTotal = db.activities
    .filter((a) => a.projectId === project.projectId)
    .reduce((sum, a) => sum + Number(a.budget || 0), 0);
  const currentSpent = db.expenses
    .filter((e) => e.projectId === project.projectId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (newBudget < currentActsTotal) {
    res.status(400).json({
      success: false,
      message: `งบประมาณโครงการต้องไม่น้อยกว่างบกิจกรรมย่อยรวม (${currentActsTotal.toLocaleString()} บาท)`,
    });
    return;
  }
  if (newBudget < currentSpent) {
    res.status(400).json({
      success: false,
      message: `งบประมาณโครงการต้องไม่น้อยกว่ายอดเบิกจ่ายสะสม (${currentSpent.toLocaleString()} บาท)`,
    });
    return;
  }

  project.projectCode = String(b.projectCode).trim();
  project.name = String(b.name).trim();
  project.fiscalYear = String(b.fiscalYear).trim();
  project.planName = String(b.planName || '').trim();
  if (b.departmentId) {
    project.departmentId = String(b.departmentId).trim();
  }
  if (b.responsibleUserId !== undefined) {
    project.responsibleUserId = String(b.responsibleUserId).trim() || project.responsibleUserId;
  }
  project.responsibleName = String(b.responsibleName || project.responsibleName).trim();
  project.coResponsible = String(b.coResponsible || '').trim();
  project.rationale = String(b.rationale || '').trim();
  project.objectives = String(b.objectives || '').trim();
  project.quantitativeTarget = String(b.quantitativeTarget || '').trim();
  project.qualitativeTarget = String(b.qualitativeTarget || '').trim();
  project.targetGroup = String(b.targetGroup || '').trim();
  project.location = String(b.location || '').trim();
  project.startDate = String(b.startDate).trim();
  project.endDate = String(b.endDate).trim();
  project.budget = newBudget;
  project.budgetSource = String(b.budgetSource || '').trim();
  project.kpi = String(b.kpi || '').trim();
  project.expectedOutcome = String(b.expectedOutcome || '').trim();
  project.status = String(b.status || project.status).trim();
  project.progressPercent = Number(b.progressPercent ?? project.progressPercent);
  project.notes = String(b.notes || '').trim();
  project.updatedAt = nowIso();
  project.updatedBy = user.userId;

  addAuditLog(db, user, 'แก้ไขโครงการ', `แก้ไขโครงการ "${project.name}"`, project.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'อัปเดตโครงการสำเร็จ', data: computeProjectMetrics(project, db) });
});

projectsRouter.post('/projects/:id/copy', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const source = db.projects.find((p) => p.projectId === req.params.id);
  if (!source) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการต้นฉบับ' });
    return;
  }
  const now = nowIso();
  const newProjId = generateId('PRJ');
  const copied: ProjectRecord = {
    ...source,
    projectId: newProjId,
    projectCode: `${source.projectCode}-COPY`,
    name: `${source.name} (สำเนา)`,
    departmentId: source.departmentId,
    responsibleUserId: source.responsibleUserId || user.userId,
    responsibleName: source.responsibleName || user.fullName,
    status: 'ยังไม่เริ่ม',
    progressPercent: 0,
    approvalStatus: 'รอตรวจสอบ',
    reviewComment: '',
    reviewedBy: '',
    reviewedAt: '',
    createdAt: now,
    updatedAt: now,
    createdBy: user.userId,
    updatedBy: user.userId,
  };
  db.projects.unshift(copied);

  const sourceActs = db.activities.filter((a) => a.projectId === source.projectId);
  for (const act of sourceActs) {
    db.activities.push({
      ...act,
      activityId: generateId('ACT'),
      projectId: newProjId,
      result: '',
      progressPercent: 0,
      status: 'ยังไม่เริ่ม',
      createdAt: now,
      updatedAt: now,
    });
  }

  addAuditLog(db, user, 'คัดลอกโครงการ', `คัดลอกจาก "${source.name}" เป็น "${copied.name}"`, newProjId);
  await saveDb(db);
  res.json({ success: true, message: 'คัดลอกโครงการสำเร็จ', data: computeProjectMetrics(copied, db) });
});

projectsRouter.post('/projects/:id/review', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const project = db.projects.find((p) => p.projectId === req.params.id);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  const approvalStatus = String(req.body?.approvalStatus || '') as ApprovalStatus;
  const reviewComment = String(req.body?.reviewComment || '').trim();
  if (!['ร่าง', 'รอตรวจสอบ', 'ผ่านการตรวจสอบ', 'ขอให้แก้ไข'].includes(approvalStatus)) {
    res.status(400).json({ success: false, message: 'สถานะการตรวจสอบไม่ถูกต้อง' });
    return;
  }
  project.approvalStatus = approvalStatus;
  project.reviewComment = reviewComment;
  project.reviewedBy = user.fullName;
  project.reviewedAt = nowIso();
  project.updatedAt = nowIso();
  project.updatedBy = user.userId;

  addAuditLog(db, user, 'เปลี่ยนสถานะ', `ตรวจสอบโครงการ "${project.name}" เป็น "${approvalStatus}"`, project.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกผลการตรวจสอบโครงการสำเร็จ', data: computeProjectMetrics(project, db) });
});

projectsRouter.delete('/projects/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.projects.findIndex((p) => p.projectId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  const project = db.projects[idx];
  if (!canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบโครงการนี้' });
    return;
  }

  db.projects.splice(idx, 1);
  db.activities = db.activities.filter((a) => a.projectId !== project.projectId);
  db.expenses = db.expenses.filter((e) => e.projectId !== project.projectId);
  db.progress = db.progress.filter((pr) => pr.projectId !== project.projectId);
  db.reports = db.reports.filter((r) => r.projectId !== project.projectId);

  const projectFiles = db.files.filter((f) => f.projectId === project.projectId);
  for (const f of projectFiles) {
    await deleteStoredFileArtifacts(f);
  }
  db.files = db.files.filter((f) => f.projectId !== project.projectId);

  addAuditLog(db, user, 'ลบโครงการ', `ลบโครงการ "${project.name}" (${project.projectCode})`, project.projectId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบโครงการและข้อมูลที่เกี่ยวข้องสำเร็จ' });
});

// ============================================================================
// ACTIVITIES CRUD
// ============================================================================
projectsRouter.get('/activities', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const projectId = String(req.query.projectId || '').trim();
  sendCachedJson(req, res, `activities:${projectId}`, () => {
    const db = loadDb();
    return { success: true, message: 'สำเร็จ', data: buildEnrichedActivitiesList(db, projectId) };
  });
});

projectsRouter.post('/activities', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }

  const name = String(b.name || '').trim();
  const startDate = String(b.startDate || '').trim();
  const endDate = String(b.endDate || '').trim();
  const budget = Number(b.budget ?? 0);
  const progressPercent = Number(b.progressPercent ?? 0);

  if (!name || !startDate || !endDate) {
    res.status(400).json({ success: false, message: 'กรุณาระบุชื่อกิจกรรมและวันที่เริ่มต้น-สิ้นสุด' });
    return;
  }
  if (Number.isNaN(budget) || budget < 0) {
    res.status(400).json({ success: false, message: 'งบประมาณกิจกรรมต้องเป็นตัวเลขและไม่ติดลบ' });
    return;
  }
  if (endDate < startDate) {
    res.status(400).json({ success: false, message: 'วันที่สิ้นสุดกิจกรรมต้องไม่น้อยกว่าวันที่เริ่มต้น' });
    return;
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    res.status(400).json({ success: false, message: 'ร้อยละความสำเร็จต้องอยู่ระหว่าง 0 ถึง 100' });
    return;
  }

  const existingActsBudget = db.activities
    .filter((a) => a.projectId === projectId)
    .reduce((sum, a) => sum + Number(a.budget || 0), 0);

  if (existingActsBudget + budget > Number(project.budget || 0)) {
    const avail = Math.max(0, Number(project.budget || 0) - existingActsBudget);
    res.status(400).json({
      success: false,
      message: `งบประมาณกิจกรรมรวมเกินงบโครงการ (คงเหลือจัดสรรได้อีก ${avail.toLocaleString()} บาท)`,
    });
    return;
  }

  const now = nowIso();
  const activity: ActivityRecord = {
    activityId: generateId('ACT'),
    projectId,
    activityCode: String(
      b.activityCode || `${project.projectCode}-A${db.activities.filter((a) => a.projectId === projectId).length + 1}`
    ).trim(),
    name,
    description: String(b.description || '').trim(),
    responsibleName: String(b.responsibleName || user.fullName).trim(),
    startDate,
    endDate,
    budget,
    result: String(b.result || '').trim(),
    progressPercent,
    status: String(b.status || 'กำลังดำเนินงาน').trim(),
    notes: String(b.notes || '').trim(),
    createdAt: now,
    updatedAt: now,
  };
  db.activities.push(activity);
  syncProjectProgressFromHistory(db, project, user.userId);
  addAuditLog(db, user, 'เพิ่มกิจกรรม', `เพิ่มกิจกรรม "${name}" ในโครงการ ${project.name}`, activity.activityId);
  await saveDb(db);
  res.json({ success: true, message: 'เพิ่มกิจกรรมย่อยสำเร็จ', data: activity });
});

projectsRouter.put('/activities/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const act = db.activities.find((a) => a.activityId === req.params.id);
  if (!act) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลกิจกรรม' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === act.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขกิจกรรมนี้' });
    return;
  }

  const b = req.body || {};
  const name = String(b.name || '').trim();
  const startDate = String(b.startDate || '').trim();
  const endDate = String(b.endDate || '').trim();
  const budget = Number(b.budget ?? 0);
  const progressPercent = Number(b.progressPercent ?? 0);

  if (!name || !startDate || !endDate) {
    res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลกิจกรรมให้ครบถ้วน' });
    return;
  }
  if (Number.isNaN(budget) || budget < 0) {
    res.status(400).json({ success: false, message: 'งบประมาณกิจกรรมต้องเป็นตัวเลขและไม่ติดลบ' });
    return;
  }
  if (endDate < startDate) {
    res.status(400).json({ success: false, message: 'วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น' });
    return;
  }

  const otherActsBudget = db.activities
    .filter((a) => a.projectId === project.projectId && a.activityId !== act.activityId)
    .reduce((sum, a) => sum + Number(a.budget || 0), 0);

  if (otherActsBudget + budget > Number(project.budget || 0)) {
    const avail = Math.max(0, Number(project.budget || 0) - otherActsBudget);
    res.status(400).json({
      success: false,
      message: `งบกิจกรรมรวมเกินงบโครงการ (จัดสรรได้สูงสุด ${avail.toLocaleString()} บาท)`,
    });
    return;
  }

  const actSpent = db.expenses
    .filter((e) => e.activityId === act.activityId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  if (budget < actSpent) {
    res.status(400).json({
      success: false,
      message: `งบกิจกรรมต้องไม่น้อยกว่ายอดเบิกจ่ายแล้วในกิจกรรมนี้ (${actSpent.toLocaleString()} บาท)`,
    });
    return;
  }

  if (b.activityCode !== undefined) {
    act.activityCode = String(b.activityCode || '').trim() || act.activityCode;
  }
  act.name = name;
  if (b.description !== undefined) act.description = String(b.description || '').trim();
  if (b.responsibleName !== undefined) act.responsibleName = String(b.responsibleName || '').trim();
  act.startDate = startDate;
  act.endDate = endDate;
  act.budget = budget;
  if (b.result !== undefined) act.result = String(b.result || '').trim();
  act.progressPercent = Math.min(100, Math.max(0, progressPercent));
  if (b.status !== undefined) act.status = String(b.status || '').trim() || act.status;
  if (b.notes !== undefined) act.notes = String(b.notes || '').trim();
  act.updatedAt = nowIso();

  syncProjectProgressFromHistory(db, project, user.userId);
  addAuditLog(db, user, 'แก้ไขกิจกรรม', `แก้ไขกิจกรรม "${act.name}"`, act.activityId);
  await saveDb(db);
  res.json({ success: true, message: 'แก้ไขกิจกรรมสำเร็จ', data: act });
});

projectsRouter.delete('/activities/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.activities.findIndex((a) => a.activityId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลกิจกรรม' });
    return;
  }
  const act = db.activities[idx];
  const project = db.projects.find((p) => p.projectId === act.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบกิจกรรมนี้' });
    return;
  }
  if (db.expenses.some((e) => e.activityId === act.activityId)) {
    res.status(400).json({ success: false, message: 'ไม่สามารถลบกิจกรรมที่มีรายการเบิกจ่ายผูกอยู่ได้' });
    return;
  }
  db.activities.splice(idx, 1);
  syncProjectProgressFromHistory(db, project, user.userId);
  addAuditLog(db, user, 'ลบกิจกรรม', `ลบกิจกรรม "${act.name}"`, act.activityId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบกิจกรรมสำเร็จ' });
});

// ============================================================================
// EXPENSES CRUD
// ============================================================================
projectsRouter.get('/expenses', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'expenses', () => {
    const db = loadDb();
    const visibleProjects = new Map<string, ProjectRecord>();
    for (const p of db.projects) {
      visibleProjects.set(p.projectId, p);
    }
    const actMap = new Map(db.activities.map((a) => [a.activityId, a.name]));
    const fileMap = new Map(db.files.map((f) => [f.fileId, f.originalName]));
    const list = db.expenses
      .filter((e) => visibleProjects.has(e.projectId))
      .map((e) => {
        const proj = visibleProjects.get(e.projectId)!;
        return {
          ...e,
          projectName: proj.name,
          departmentId: proj.departmentId,
          fiscalYear: proj.fiscalYear,
          activityName: actMap.get(e.activityId) || '-',
          attachmentFileName: fileMap.get(e.attachmentFileId) || '',
        };
      })
      .sort((a, b) => (b.date || b.createdAt).localeCompare(a.date || a.createdAt));

    return { success: true, message: 'สำเร็จ', data: list };
  });
});

projectsRouter.post('/expenses', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const activityId = String(b.activityId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }

  const description = String(b.description || '').trim();
  const date = String(b.date || '').trim();
  const category = String(b.category || '').trim();
  const amount = Number(b.amount);

  if (!description || !date || !category) {
    res.status(400).json({ success: false, message: 'กรุณากรอกวันที่ รายละเอียด และประเภทค่าใช้จ่ายให้ครบถ้วน' });
    return;
  }
  if (Number.isNaN(amount) || amount <= 0) {
    res.status(400).json({ success: false, message: 'จำนวนเงินเบิกจ่ายต้องเป็นตัวเลขและมากกว่า 0' });
    return;
  }

  const currentProjectSpent = db.expenses
    .filter((e) => e.projectId === projectId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (currentProjectSpent + amount > Number(project.budget || 0)) {
    const remaining = Math.max(0, Number(project.budget || 0) - currentProjectSpent);
    res.status(400).json({
      success: false,
      message: `ยอดเบิกจ่ายเกินงบประมาณคงเหลือของโครงการ (คงเหลือ ${remaining.toLocaleString()} บาท)`,
    });
    return;
  }

  if (activityId) {
    const act = db.activities.find((a) => a.activityId === activityId && a.projectId === projectId);
    if (!act) {
      res.status(400).json({ success: false, message: 'กิจกรรมที่เลือกไม่ถูกต้อง' });
      return;
    }
    const actSpent = db.expenses
      .filter((e) => e.activityId === activityId)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    if (actSpent + amount > Number(act.budget || 0)) {
      const actRem = Math.max(0, Number(act.budget || 0) - actSpent);
      res.status(400).json({
        success: false,
        message: `ยอดเบิกจ่ายเกินงบประมาณคงเหลือของกิจกรรม "${act.name}" (คงเหลือ ${actRem.toLocaleString()} บาท)`,
      });
      return;
    }
  }

  const expenseCount = db.expenses.filter((e) => e.projectId === projectId).length + 1;
  const expense: ExpenseRecord = {
    expenseId: generateId('EXP'),
    projectId,
    activityId,
    itemNo: String(b.itemNo || `EXP-${String(expenseCount).padStart(3, '0')}`).trim(),
    date,
    description,
    category,
    amount,
    docNo: String(b.docNo || '').trim(),
    requester: String(b.requester || user.fullName).trim(),
    status: (['รออนุมัติ', 'อนุมัติแล้ว', 'เบิกจ่ายแล้ว'].includes(b.status)
      ? b.status
      : 'เบิกจ่ายแล้ว') as ExpenseRecord['status'],
    notes: String(b.notes || '').trim(),
    attachmentFileId: String(b.attachmentFileId || '').trim(),
    createdAt: nowIso(),
    createdBy: user.fullName,
  };

  db.expenses.unshift(expense);
  addAuditLog(
    db,
    user,
    'เพิ่มรายการเบิกจ่าย',
    `เบิกจ่าย "${description}" จำนวน ${amount.toLocaleString()} บาท`,
    expense.expenseId
  );
  await saveDb(db);
  res.json({
    success: true,
    message: 'บันทึกรายการเบิกจ่ายสำเร็จ',
    data: { expense, project: computeProjectMetrics(project, db) },
  });
});

projectsRouter.put('/expenses/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const exp = db.expenses.find((e) => e.expenseId === req.params.id);
  if (!exp) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการเบิกจ่าย' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === exp.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขรายการเบิกจ่ายนี้' });
    return;
  }

  const b = req.body || {};
  const activityId = String(b.activityId ?? exp.activityId).trim();
  const description = String(b.description || '').trim();
  const date = String(b.date || '').trim();
  const category = String(b.category || '').trim();
  const amount = Number(b.amount);

  if (!description || !date || !category) {
    res.status(400).json({ success: false, message: 'กรุณากรอกข้อมูลการเบิกจ่ายให้ครบถ้วน' });
    return;
  }
  if (Number.isNaN(amount) || amount <= 0) {
    res.status(400).json({ success: false, message: 'จำนวนเงินต้องเป็นตัวเลขและมากกว่า 0' });
    return;
  }

  const otherSpent = db.expenses
    .filter((e) => e.projectId === project.projectId && e.expenseId !== exp.expenseId)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (otherSpent + amount > Number(project.budget || 0)) {
    const rem = Math.max(0, Number(project.budget || 0) - otherSpent);
    res.status(400).json({
      success: false,
      message: `ยอดเบิกจ่ายเกินงบประมาณคงเหลือของโครงการ (บันทึกได้สูงสุด ${rem.toLocaleString()} บาท)`,
    });
    return;
  }

  if (activityId) {
    const act = db.activities.find((a) => a.activityId === activityId && a.projectId === project.projectId);
    if (!act) {
      res.status(400).json({ success: false, message: 'กิจกรรมที่เลือกไม่ถูกต้อง' });
      return;
    }
    const otherActSpent = db.expenses
      .filter((e) => e.activityId === activityId && e.expenseId !== exp.expenseId)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    if (otherActSpent + amount > Number(act.budget || 0)) {
      const rem = Math.max(0, Number(act.budget || 0) - otherActSpent);
      res.status(400).json({
        success: false,
        message: `ยอดเบิกจ่ายเกินงบคงเหลือของกิจกรรม "${act.name}" (สูงสุด ${rem.toLocaleString()} บาท)`,
      });
      return;
    }
  }

  exp.activityId = activityId;
  if (b.itemNo !== undefined) exp.itemNo = String(b.itemNo || '').trim() || exp.itemNo;
  exp.date = date;
  exp.description = description;
  exp.category = category;
  exp.amount = amount;
  if (b.docNo !== undefined) exp.docNo = String(b.docNo || '').trim();
  if (b.requester !== undefined) exp.requester = String(b.requester || '').trim() || exp.requester;
  if (b.status !== undefined && ['รออนุมัติ', 'อนุมัติแล้ว', 'เบิกจ่ายแล้ว'].includes(b.status)) {
    exp.status = b.status as ExpenseRecord['status'];
  }
  if (b.notes !== undefined) exp.notes = String(b.notes || '').trim();
  if (b.attachmentFileId !== undefined) {
    exp.attachmentFileId = String(b.attachmentFileId || '').trim();
  }

  addAuditLog(db, user, 'แก้ไขรายการเบิกจ่าย', `แก้ไข "${description}" จำนวน ${amount.toLocaleString()} บาท`, exp.expenseId);
  await saveDb(db);
  res.json({
    success: true,
    message: 'แก้ไขรายการเบิกจ่ายสำเร็จ',
    data: { expense: exp, project: computeProjectMetrics(project, db) },
  });
});

projectsRouter.delete('/expenses/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.expenses.findIndex((e) => e.expenseId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการเบิกจ่าย' });
    return;
  }
  const exp = db.expenses[idx];
  const project = db.projects.find((p) => p.projectId === exp.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบรายการเบิกจ่ายนี้' });
    return;
  }
  db.expenses.splice(idx, 1);
  addAuditLog(db, user, 'ลบรายการเบิกจ่าย', `ลบ "${exp.description}" จำนวน ${exp.amount.toLocaleString()} บาท`, exp.expenseId);
  await saveDb(db);
  res.json({
    success: true,
    message: 'ลบรายการเบิกจ่ายสำเร็จ',
    data: { project: computeProjectMetrics(project, db) },
  });
});

// ============================================================================
// PROGRESS CRUD & TIMELINE
// ============================================================================
projectsRouter.get('/progress', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'progress', () => {
    const db = loadDb();
    const visibleProjects = new Map<string, ProjectRecord>();
    for (const p of db.projects) {
      visibleProjects.set(p.projectId, p);
    }
    const actMap = new Map<string, string>();
    for (const a of db.activities) {
      actMap.set(a.activityId, a.name);
    }
    const list = db.progress
      .filter((pr) => visibleProjects.has(pr.projectId))
      .map((pr) => ({
        ...pr,
        projectName: visibleProjects.get(pr.projectId)?.name || '-',
        activityId: pr.activityId || '',
        activityName: pr.activityId ? actMap.get(pr.activityId) || pr.activityName || '' : '',
      }))
      .sort((a, b) => b.reportDate.localeCompare(a.reportDate));
    return { success: true, message: 'สำเร็จ', data: list };
  });
});

projectsRouter.post('/progress', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }
  const activityId = String(b.activityId || '').trim();
  let linkedAct: ActivityRecord | undefined;
  if (activityId) {
    linkedAct = db.activities.find((a) => a.activityId === activityId && a.projectId === projectId);
    if (!linkedAct) {
      res.status(400).json({ success: false, message: 'ไม่พบกิจกรรมย่อยที่เลือกในโครงการนี้' });
      return;
    }
  }

  const reportDate = String(b.reportDate || '').trim();
  const detail = String(b.detail || '').trim();
  const progressPercent = Number(b.progressPercent);
  if (!reportDate || !detail) {
    res.status(400).json({ success: false, message: 'กรุณากรอกวันที่รายงานและรายละเอียดการดำเนินงาน' });
    return;
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    res.status(400).json({ success: false, message: 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0 ถึง 100' });
    return;
  }

  const item: ProgressRecord = {
    progressId: generateId('PRG'),
    projectId,
    activityId: linkedAct ? linkedAct.activityId : '',
    activityName: linkedAct ? linkedAct.name : '',
    reportDate,
    detail,
    achievement: String(b.achievement || '').trim(),
    problem: String(b.problem || '').trim(),
    solution: String(b.solution || '').trim(),
    progressPercent,
    recordedBy: user.userId,
    recordedByName: user.fullName,
    imageFileIds: Array.isArray(b.imageFileIds) ? b.imageFileIds.map(String) : [],
    attachmentFileIds: Array.isArray(b.attachmentFileIds) ? b.attachmentFileIds.map(String) : [],
    reviewComment: '',
    createdAt: nowIso(),
  };

  db.progress.unshift(item);
  syncProjectProgressFromHistory(db, project, user.userId, linkedAct ? [linkedAct.activityId] : []);

  addAuditLog(
    db,
    user,
    'บันทึกความก้าวหน้า',
    `รายงานความก้าวหน้า "${project.name}"${linkedAct ? ` (${linkedAct.name})` : ''} (${progressPercent}%)`,
    item.progressId
  );
  await saveDb(db);
  res.json({
    success: true,
    message: 'บันทึกความก้าวหน้าสำเร็จ',
    data: { ...item, projectName: project.name, activityName: linkedAct?.name || '' },
  });
});

projectsRouter.put('/progress/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const item = db.progress.find((pr) => pr.progressId === req.params.id);
  if (!item) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการความก้าวหน้า' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === item.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์แก้ไขความก้าวหน้านี้' });
    return;
  }

  const b = req.body || {};
  const reportDate = String(b.reportDate || '').trim();
  const detail = String(b.detail || '').trim();
  const progressPercent = Number(b.progressPercent);
  if (!reportDate || !detail) {
    res.status(400).json({ success: false, message: 'กรุณากรอกวันที่รายงานและรายละเอียดการดำเนินงาน' });
    return;
  }
  if (Number.isNaN(progressPercent) || progressPercent < 0 || progressPercent > 100) {
    res.status(400).json({ success: false, message: 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0 ถึง 100' });
    return;
  }

  const prevActivityId = item.activityId || '';
  if (b.activityId !== undefined) {
    const nextActId = String(b.activityId || '').trim();
    if (!nextActId) {
      item.activityId = '';
      item.activityName = '';
    } else {
      const linkedAct = db.activities.find((a) => a.activityId === nextActId && a.projectId === item.projectId);
      if (!linkedAct) {
        res.status(400).json({ success: false, message: 'ไม่พบกิจกรรมย่อยที่เลือกในโครงการนี้' });
        return;
      }
      item.activityId = linkedAct.activityId;
      item.activityName = linkedAct.name;
    }
  }

  item.reportDate = reportDate;
  item.detail = detail;
  if (b.achievement !== undefined) item.achievement = String(b.achievement || '').trim();
  if (b.problem !== undefined) item.problem = String(b.problem || '').trim();
  if (b.solution !== undefined) item.solution = String(b.solution || '').trim();
  item.progressPercent = progressPercent;
  if (Array.isArray(b.imageFileIds) && b.imageFileIds.length > 0) {
    item.imageFileIds = [...item.imageFileIds, ...b.imageFileIds.map(String)];
  }
  if (Array.isArray(b.attachmentFileIds) && b.attachmentFileIds.length > 0) {
    item.attachmentFileIds = [...item.attachmentFileIds, ...b.attachmentFileIds.map(String)];
  }

  syncProjectProgressFromHistory(db, project, user.userId, [prevActivityId, item.activityId || ''].filter(Boolean));
  addAuditLog(db, user, 'แก้ไขความก้าวหน้า', `แก้ไขรายงานความก้าวหน้า "${project.name}" (${progressPercent}%)`, item.progressId);
  await saveDb(db);
  const actName = item.activityId
    ? db.activities.find((a) => a.activityId === item.activityId)?.name || item.activityName || ''
    : '';
  res.json({
    success: true,
    message: 'แก้ไขความก้าวหน้าสำเร็จ',
    data: { ...item, projectName: project.name, activityName: actName },
  });
});

projectsRouter.delete('/progress/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.progress.findIndex((pr) => pr.progressId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการความก้าวหน้า' });
    return;
  }
  const item = db.progress[idx];
  const project = db.projects.find((p) => p.projectId === item.projectId);
  if (!project || !canMutateProject(user, project)) {
    res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ลบรายการความก้าวหน้านี้' });
    return;
  }

  db.progress.splice(idx, 1);
  syncProjectProgressFromHistory(db, project, user.userId, item.activityId ? [item.activityId] : []);
  addAuditLog(db, user, 'ลบความก้าวหน้า', `ลบรายงานความก้าวหน้า "${project.name}"`, item.progressId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบรายการความก้าวหน้าสำเร็จ' });
});

projectsRouter.post('/progress/:id/comment', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const item = db.progress.find((pr) => pr.progressId === req.params.id);
  if (!item) {
    res.status(404).json({ success: false, message: 'ไม่พบรายการความก้าวหน้า' });
    return;
  }
  const project = db.projects.find((p) => p.projectId === item.projectId);
  item.reviewComment = String(req.body?.reviewComment ?? '').trim().slice(0, 2000);
  addAuditLog(
    db,
    user,
    'ตรวจความก้าวหน้า',
    `ให้ความเห็นความก้าวหน้าโครงการ "${project?.name || item.projectId}"`,
    item.progressId
  );
  await saveDb(db);
  res.json({ success: true, message: 'บันทึกความคิดเห็นสำเร็จ', data: item });
});

// ============================================================================
// REPORTS CRUD
// ============================================================================
projectsRouter.get('/reports', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  sendCachedJson(req, res, 'reports', () => {
    const db = loadDb();
    const visibleProjectIds = new Set(db.projects.map((p) => p.projectId));
    const reports = db.reports.filter((r) => visibleProjectIds.has(r.projectId));
    return { success: true, message: 'สำเร็จ', data: reports };
  });
});

projectsRouter.post('/reports', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const b = req.body || {};
  const projectId = String(b.projectId || '').trim();
  const project = db.projects.find((p) => p.projectId === projectId);
  if (!project) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลโครงการ' });
    return;
  }

  const now = nowIso();
  const existing = b.reportId ? db.reports.find((r) => r.reportId === b.reportId && r.projectId === projectId) : null;
  if (existing) {
    if (!req.isAdmin) {
      res.status(401).json({ success: false, message: 'กรุณากรอกรหัสผ่านก่อนแก้ไขหรือเปลี่ยนแปลงรายงานผลโครงการ' });
      return;
    }
    existing.title = String(b.title || existing.title).trim();
    existing.docNumber = String(b.docNumber || '').trim();
    existing.summary = String(b.summary || '').trim();
    existing.kpiResult = String(b.kpiResult || '').trim();
    existing.problems = String(b.problems || '').trim();
    existing.recommendations = String(b.recommendations || '').trim();
    existing.activityImageIds = Array.isArray(b.activityImageIds) ? b.activityImageIds.map(String) : [];
    existing.attachmentFileIds = Array.isArray(b.attachmentFileIds) ? b.attachmentFileIds.map(String) : [];
    existing.preparedBy = String(b.preparedBy || user.fullName).trim();
    existing.approvedBy = String(b.approvedBy || db.settings.executiveName).trim();
    existing.status = (['ฉบับร่าง', 'เสนอรายงาน', 'อนุมัติแล้ว'].includes(b.status)
      ? b.status
      : existing.status) as ReportRecord['status'];
    existing.updatedAt = now;
    addAuditLog(db, user, 'แก้ไขรายงานผล', `ปรับปรุงรายงานผลโครงการ "${project.name}"`, existing.reportId);
    await saveDb(db);
    res.json({ success: true, message: 'บันทึกรายงานผลโครงการสำเร็จ', data: existing });
    return;
  }

  const report: ReportRecord = {
    reportId: generateId('RPT'),
    projectId,
    title: String(b.title || `รายงานผลการดำเนินงาน${project.name}`).trim(),
    docNumber: String(b.docNumber || '').trim(),
    summary: String(b.summary || '').trim(),
    kpiResult: String(b.kpiResult || '').trim(),
    problems: String(b.problems || '').trim(),
    recommendations: String(b.recommendations || '').trim(),
    activityImageIds: Array.isArray(b.activityImageIds) ? b.activityImageIds.map(String) : [],
    attachmentFileIds: Array.isArray(b.attachmentFileIds) ? b.attachmentFileIds.map(String) : [],
    preparedBy: String(b.preparedBy || user.fullName).trim(),
    approvedBy: String(b.approvedBy || db.settings.executiveName).trim(),
    status: (['ฉบับร่าง', 'เสนอรายงาน', 'อนุมัติแล้ว'].includes(b.status)
      ? b.status
      : 'ฉบับร่าง') as ReportRecord['status'],
    createdAt: now,
    updatedAt: now,
  };
  db.reports.unshift(report);
  addAuditLog(db, user, 'จัดทำรายงานผล', `จัดทำรายงานผลโครงการ "${project.name}"`, report.reportId);
  await saveDb(db);
  res.json({ success: true, message: 'สร้างรายงานผลโครงการสำเร็จ', data: report });
});
