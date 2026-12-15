import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { FileRecord, ProjectRecord } from '../../src/types.ts';
import { buildBackupZipToFile, backupJobs, cleanupExpiredBackupJobs, streamZipFileResponse } from '../backup.ts';
import { HAS_KV, KV_FILE_PREFIX, KV_MAX_FILE_BYTES, PUBLIC_GUEST_ACTOR } from '../config.ts';
import { deleteStoredFileArtifacts, kvSetString, loadDb, saveFileBlob } from '../db.ts';
import { addAuditLog } from '../domain.ts';
import {
  resolveDriveViewAsset,
  resolveFileBuffer,
  saveDb,
  uploadBufferToGoogleServer,
} from '../googleSync.ts';
import {
  gasTrashFile,
  getServerGoogleSyncMode,
  getServiceAccountAccessToken,
  trashDriveFile,
} from '../googleWorkspace.ts';
import { optionalAuth, requireAdmin, requireAuth, upload } from '../middleware.ts';
import { sendCachedJson } from '../realtime.ts';
import type { AuthenticatedRequest } from '../types.ts';
import { generateId, nowIso, safeResolveDrivePath, sanitizeSegment } from '../utils.ts';

export const filesRouter = Router();

// ============================================================================
// FILE MANAGEMENT
// ============================================================================
filesRouter.get('/files', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const projectId = String(req.query.projectId || '').trim();
  sendCachedJson(req, res, `files:${projectId}`, () => {
    const db = loadDb();
    const visibleProjects = new Map<string, ProjectRecord>();
    const allProjectsMap = new Map<string, ProjectRecord>();
    for (const p of db.projects) {
      allProjectsMap.set(p.projectId, p);
      visibleProjects.set(p.projectId, p);
    }
    const deptMap = new Map(db.departments.map((d) => [d.departmentId, d.name]));
    const files = db.files
      .filter((f) => {
        if (f.category === 'branding') return false;
        if (projectId && f.projectId !== projectId) return false;
        return !f.projectId || visibleProjects.has(f.projectId);
      })
      .map((f) => ({
        ...f,
        projectName: allProjectsMap.get(f.projectId)?.name || '-',
        departmentName: deptMap.get(f.departmentId) || '-',
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return { success: true, message: 'สำเร็จ', data: files };
  });
});

filesRouter.post('/files/upload', requireAuth, upload.single('file'), async (req: AuthenticatedRequest, res: Response) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ success: false, message: 'กรุณาเลือกไฟล์ที่ต้องการอัปโหลด' });
    return;
  }

  const cleanupTemp = () => {
    if (fs.existsSync(uploaded.path)) {
      fs.unlinkSync(uploaded.path);
    }
  };

  try {
    const db = loadDb();
    const user = req.authUser!;
    const projectId = String(req.body?.projectId || '').trim();
    const category = String(req.body?.category || 'document') as FileRecord['category'];

    if (category === 'branding' && !req.isAdmin) {
      cleanupTemp();
      res.status(403).json({ success: false, message: 'เฉพาะ Admin เท่านั้นที่อัปโหลด Logo/Banner ได้' });
      return;
    }

    const originalName = Buffer.from(uploaded.originalname, 'latin1').toString('utf8');
    const fileId = String(req.body?.fileId || generateId('FILE')).trim();
    const requestedFolderPath = String(req.body?.folderPath || '').trim();
    const folderPath =
      category === 'branding'
        ? 'System_Branding'
        : requestedFolderPath || `Projects/${sanitizeSegment(projectId || 'general', 'general')}`;

    const destPath = safeResolveDrivePath(folderPath, `${fileId}_${originalName}`);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.renameSync(uploaded.path, destPath);

    const fileBuffer = fs.readFileSync(destPath);
    saveFileBlob(fileId, fileBuffer);
    if (HAS_KV && uploaded.size <= KV_MAX_FILE_BYTES) {
      await kvSetString(`${KV_FILE_PREFIX}${fileId}`, fileBuffer.toString('base64'));
    }

    const uploadedDrive = await uploadBufferToGoogleServer(db, folderPath, originalName, uploaded.mimetype, fileBuffer);
    const driveFileId = uploadedDrive.driveFileId;
    const driveWebViewLink = uploadedDrive.driveWebViewLink;
    const driveFolderId = uploadedDrive.driveFolderId;

    const record: FileRecord = {
      fileId,
      projectId: category === 'branding' ? '' : projectId,
      departmentId: '',
      fiscalYear: '',
      folderPath,
      originalName,
      mimeType: uploaded.mimetype,
      size: uploaded.size,
      category: ['document', 'image', 'expense', 'progress', 'report', 'branding'].includes(category)
        ? category
        : 'document',
      uploadedBy: user.userId,
      uploadedByName: user.fullName,
      driveFileId,
      driveWebViewLink,
      driveFolderId,
      createdAt: nowIso(),
    };
    db.files.unshift(record);
    await saveDb(db);

    const publicUrl =
      category === 'branding'
        ? driveFileId
          ? `/api/files/drive/${encodeURIComponent(driveFileId)}/view`
          : `/api/public/branding/${encodeURIComponent(fileId)}`
        : undefined;

    res.json({
      success: true,
      message: driveFileId ? 'อัปโหลดไฟล์ไปยัง Google Drive และระบบสำเร็จ' : 'อัปโหลดไฟล์สำเร็จ',
      data: {
        ...record,
        ...(publicUrl ? { publicUrl } : {}),
      },
    });
  } catch {
    cleanupTemp();
    res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดในการจัดเก็บไฟล์' });
  }
});

filesRouter.get('/files/drive/:driveFileId/view', async (req: Request, res: Response) => {
  const driveFileId = String(req.params.driveFileId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(driveFileId)) {
    res.status(400).json({ success: false, message: 'รหัสไฟล์ไม่ถูกต้อง' });
    return;
  }
  const asset = await resolveDriveViewAsset(driveFileId);
  if (!asset) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์บน Google Drive' });
    return;
  }
  if (req.headers['if-none-match'] === asset.etag) {
    res.status(304).end();
    return;
  }
  res.setHeader('ETag', asset.etag);
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  res.send(asset.buf);
});

filesRouter.delete('/files/drive/:driveFileId', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const driveFileId = String(req.params.driveFileId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(driveFileId)) {
    res.status(400).json({ success: false, message: 'รหัสไฟล์ไม่ถูกต้อง' });
    return;
  }
  try {
    const mode = getServerGoogleSyncMode();
    if (mode === 'apps-script') {
      await gasTrashFile(driveFileId);
    } else if (mode === 'service-account') {
      const saToken = await getServiceAccountAccessToken();
      await trashDriveFile(saToken, driveFileId);
    }
  } catch {
    // ignore drive trash errors
  }
  res.json({ success: true, message: 'ลบไฟล์บน Drive เรียบร้อย' });
});

filesRouter.get('/files/:id/view', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const existingFile = db.files.find((f) => f.fileId === req.params.id);
  const file: FileRecord | null =
    existingFile ||
    (req.query.driveFileId || req.query.name
      ? {
          fileId: String(req.params.id),
          projectId: '',
          departmentId: '',
          fiscalYear: '',
          folderPath: String(req.query.folderPath || ''),
          originalName: String(req.query.name || 'file'),
          mimeType: String(req.query.mime || 'application/octet-stream'),
          size: 0,
          category: 'document',
          uploadedBy: '',
          uploadedByName: '',
          driveFileId: String(req.query.driveFileId || ''),
          createdAt: nowIso(),
        }
      : null);

  if (!file) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์ที่ต้องการ' });
    return;
  }
  const buf = await resolveFileBuffer(file);
  if (!buf) {
    res.status(404).json({ success: false, message: 'ไม่พบตัวไฟล์ในระบบจัดเก็บ' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(buf);
});

filesRouter.get('/files/:id/download', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const existingFile = db.files.find((f) => f.fileId === req.params.id);
  const file: FileRecord | null =
    existingFile ||
    (req.query.driveFileId || req.query.name
      ? {
          fileId: String(req.params.id),
          projectId: '',
          departmentId: '',
          fiscalYear: '',
          folderPath: String(req.query.folderPath || ''),
          originalName: String(req.query.name || 'file'),
          mimeType: String(req.query.mime || 'application/octet-stream'),
          size: 0,
          category: 'document',
          uploadedBy: '',
          uploadedByName: '',
          driveFileId: String(req.query.driveFileId || ''),
          createdAt: nowIso(),
        }
      : null);

  if (!file) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์ที่ต้องการ' });
    return;
  }
  const buf = await resolveFileBuffer(file);
  if (!buf) {
    res.status(404).json({ success: false, message: 'ไม่พบตัวไฟล์ในระบบจัดเก็บ' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.send(buf);
});

filesRouter.delete('/files/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const db = loadDb();
  const user = req.authUser || PUBLIC_GUEST_ACTOR;
  const idx = db.files.findIndex((f) => f.fileId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ success: false, message: 'ไม่พบข้อมูลไฟล์' });
    return;
  }
  const file = db.files[idx];
  try {
    await deleteStoredFileArtifacts(file);
    if (file.driveFileId && !db.settings.googleDisconnected) {
      const mode = getServerGoogleSyncMode();
      if (mode === 'apps-script') {
        await gasTrashFile(file.driveFileId);
      } else if (mode === 'service-account') {
        const saToken = await getServiceAccountAccessToken();
        await trashDriveFile(saToken, file.driveFileId);
      }
    }
  } catch {
    // ignore missing
  }
  db.files.splice(idx, 1);
  addAuditLog(db, user, 'ลบไฟล์', `ลบไฟล์ "${file.originalName}"`, file.fileId);
  await saveDb(db);
  res.json({ success: true, message: 'ลบไฟล์สำเร็จ' });
});

// ============================================================================
// BACKUP ZIP JOBS
// ============================================================================
filesRouter.post('/backup/jobs', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  cleanupExpiredBackupJobs();
  const db = loadDb();
  const user = req.authUser!;
  const jobId = generateId('BKP');
  const job = {
    jobId,
    status: 'building' as const,
    totalFiles: db.files.length,
    resolvedFiles: 0,
    missingFiles: [] as string[],
    filePath: '',
    filename: '',
    zipSize: 0,
    createdAt: Date.now(),
  };
  backupJobs.set(jobId, job);

  void buildBackupZipToFile(user, ({ totalFiles, resolvedFiles, missingFiles }) => {
    job.totalFiles = totalFiles;
    job.resolvedFiles = resolvedFiles;
    job.missingFiles = missingFiles;
  })
    .then((result) => {
      job.filePath = result.filePath;
      job.filename = result.filename;
      job.zipSize = result.zipSize;
      job.missingFiles = result.missingFiles;
      (job as { status: string }).status = 'ready';
    })
    .catch((err) => {
      (job as { status: string }).status = 'error';
      (job as { error?: string }).error = err instanceof Error ? err.message : 'สร้างไฟล์สำรองข้อมูลไม่สำเร็จ';
    });

  res.json({
    success: true,
    message: 'เริ่มสร้างไฟล์สำรองข้อมูลแล้ว',
    data: {
      jobId: job.jobId,
      status: job.status,
      totalFiles: job.totalFiles,
      resolvedFiles: job.resolvedFiles,
      missingFiles: job.missingFiles,
    },
  });
});

filesRouter.get('/backup/jobs/:jobId', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const job = backupJobs.get(String(req.params.jobId || ''));
  if (!job) {
    res.status(404).json({ success: false, message: 'ไม่พบงานสำรองข้อมูลหรือไฟล์หมดอายุแล้ว' });
    return;
  }
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      jobId: job.jobId,
      status: job.status,
      totalFiles: job.totalFiles,
      resolvedFiles: job.resolvedFiles,
      missingFiles: job.missingFiles,
      filename: job.filename,
      zipSize: job.zipSize,
      error: job.error,
    },
  });
});

filesRouter.get('/backup/jobs/:jobId/download', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const job = backupJobs.get(String(req.params.jobId || ''));
  if (!job || job.status !== 'ready' || !job.filePath || !fs.existsSync(job.filePath)) {
    res.status(404).json({ success: false, message: 'ไม่พบไฟล์สำรองข้อมูล กรุณากดสำรองข้อมูลใหม่อีกครั้ง' });
    return;
  }
  streamZipFileResponse(res, job.filePath, job.filename, job.zipSize, false);
});

filesRouter.get('/backup/download', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.authUser!;
    const result = await buildBackupZipToFile(user);
    streamZipFileResponse(res, result.filePath, result.filename, result.zipSize, true);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'ไม่สามารถสร้างไฟล์สำรองข้อมูลได้',
      });
    }
  }
});
