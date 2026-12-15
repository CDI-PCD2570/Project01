import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import JSZip from 'jszip';
import type { UserRecord } from '../src/types.ts';
import { TEMP_BACKUP_DIR, ensureDirectories } from './config.ts';
import { loadDb } from './db.ts';
import { addAuditLog, sanitizeUser, toPublicSettings } from './domain.ts';
import { resolveFileBuffer, saveDb } from './googleSync.ts';
import { nowIso, sanitizeSegment, toCsv } from './utils.ts';

export interface BackupJobState {
  jobId: string;
  status: 'building' | 'ready' | 'error';
  totalFiles: number;
  resolvedFiles: number;
  missingFiles: string[];
  filePath: string;
  filename: string;
  zipSize: number;
  createdAt: number;
  error?: string;
}

export const backupJobs = new Map<string, BackupJobState>();
const BACKUP_JOB_TTL_MS = 15 * 60 * 1000;
const ALREADY_COMPRESSED_EXTS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.zip',
  '.rar',
  '.7z',
  '.gz',
  '.docx',
  '.xlsx',
  '.pptx',
  '.mp4',
  '.mp3',
  '.avi',
  '.mov',
]);

export function cleanupExpiredBackupJobs(): void {
  const cutoff = Date.now() - BACKUP_JOB_TTL_MS;
  for (const [id, job] of backupJobs.entries()) {
    if (job.createdAt < cutoff) {
      backupJobs.delete(id);
      if (job.filePath && fs.existsSync(job.filePath)) {
        fs.promises.unlink(job.filePath).catch(() => {});
      }
    }
  }
  try {
    ensureDirectories();
    for (const entry of fs.readdirSync(TEMP_BACKUP_DIR)) {
      const fullPath = path.join(TEMP_BACKUP_DIR, entry);
      try {
        const st = fs.statSync(fullPath);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function sanitizeZipEntryPath(folderPath: string, fileName: string): string {
  const folderParts = String(folderPath || 'ทั่วไป')
    .split(/[/\\]+/)
    .map((p) => sanitizeSegment(p, 'folder'))
    .filter(Boolean);
  const cleanFile = sanitizeSegment(fileName, 'file');
  return ['drive_files', ...folderParts, cleanFile].join('/');
}

export async function buildBackupZipToFile(
  user: UserRecord,
  onProgress?: (update: { totalFiles: number; resolvedFiles: number; missingFiles: string[] }) => void
): Promise<{ filePath: string; filename: string; zipSize: number; missingFiles: string[] }> {
  ensureDirectories();
  cleanupExpiredBackupJobs();

  const db = loadDb();
  const zip = new JSZip();

  const safeUsers = db.users.map((u) => sanitizeUser(u, db.departments));
  const safeSettings = toPublicSettings(db);

  const jsonZipOpts = { compression: 'DEFLATE' as const, compressionOptions: { level: 6 } };
  zip.file('sheets/Settings.json', JSON.stringify(safeSettings, null, 2), jsonZipOpts);
  zip.file('sheets/Users.json', JSON.stringify(safeUsers, null, 2), jsonZipOpts);
  zip.file('sheets/Departments.json', JSON.stringify(db.departments, null, 2), jsonZipOpts);
  zip.file('sheets/Projects.json', JSON.stringify(db.projects, null, 2), jsonZipOpts);
  zip.file('sheets/Activities.json', JSON.stringify(db.activities, null, 2), jsonZipOpts);
  zip.file('sheets/Expenses.json', JSON.stringify(db.expenses, null, 2), jsonZipOpts);
  zip.file('sheets/Progress.json', JSON.stringify(db.progress, null, 2), jsonZipOpts);
  zip.file('sheets/Reports.json', JSON.stringify(db.reports, null, 2), jsonZipOpts);
  zip.file('sheets/Files.json', JSON.stringify(db.files, null, 2), jsonZipOpts);
  zip.file('sheets/Logs.json', JSON.stringify(db.logs, null, 2), jsonZipOpts);
  zip.file('sheets/ProjectStatuses.json', JSON.stringify(db.projectStatuses || [], null, 2), jsonZipOpts);

  zip.file(
    'sheets_csv/Projects.csv',
    toCsv(db.projects as unknown as Record<string, unknown>[], [
      { key: 'projectId', label: 'projectId' },
      { key: 'projectCode', label: 'รหัสโครงการ' },
      { key: 'name', label: 'ชื่อโครงการ' },
      { key: 'fiscalYear', label: 'ปีงบประมาณ' },
      { key: 'departmentId', label: 'departmentId' },
      { key: 'responsibleName', label: 'ผู้รับผิดชอบ' },
      { key: 'budget', label: 'งบประมาณที่ได้รับ' },
      { key: 'status', label: 'สถานะ' },
      { key: 'progressPercent', label: 'ความก้าวหน้า' },
    ]),
    jsonZipOpts
  );
  zip.file(
    'sheets_csv/Expenses.csv',
    toCsv(db.expenses as unknown as Record<string, unknown>[], [
      { key: 'expenseId', label: 'expenseId' },
      { key: 'projectId', label: 'projectId' },
      { key: 'date', label: 'วันที่' },
      { key: 'description', label: 'รายละเอียด' },
      { key: 'category', label: 'ประเภทค่าใช้จ่าย' },
      { key: 'amount', label: 'จำนวนเงิน' },
      { key: 'status', label: 'สถานะ' },
    ]),
    jsonZipOpts
  );
  zip.file(
    'sheets_csv/ProjectStatuses.csv',
    toCsv((db.projectStatuses || []) as unknown as Record<string, unknown>[], [
      { key: 'statusId', label: 'statusId' },
      { key: 'itemOrder', label: 'ลำดับ' },
      { key: 'fiscalYear', label: 'ปีงบประมาณ' },
      { key: 'planProjectActivity', label: 'แผนงานงบประมาณ/ผลผลิต/โครงการ/กิจกรรม' },
      { key: 'unit', label: 'หน่วยนับ' },
      { key: 'target', label: 'เป้าหมาย' },
      { key: 'budget', label: 'งบประมาณ' },
      { key: 'implementingUnit', label: 'หน่วยดำเนินการ' },
      { key: 'q1', label: 'ไตรมาสที่ 1' },
      { key: 'q2', label: 'ไตรมาสที่ 2' },
      { key: 'q3', label: 'ไตรมาสที่ 3' },
      { key: 'q4', label: 'ไตรมาสที่ 4' },
      { key: 'approvalDate', label: 'วัน เดือน ปี' },
      { key: 'approvalStatus', label: 'อนุมัติ/ยังไม่อนุมัติ' },
      { key: 'isLoan', label: 'ยืมเงิน' },
      { key: 'isProcurement', label: 'จัดซื้อ/จัดจ้าง' },
      { key: 'isHiredOperation', label: 'จ้างดำเนินงาน' },
      { key: 'isActivityCompleted', label: 'ดำเนินกิจกรรมแล้ว' },
      { key: 'refundRemaining', label: 'คืนเงินเหลือจ่าย' },
      { key: 'refundBudget', label: 'คืนเงินงบประมาณ' },
      { key: 'recordedInBpm', label: 'บันทึกผลการดำเนินงานในระบบ BPM' },
      { key: 'notes', label: 'หมายเหตุ' },
    ]),
    jsonZipOpts
  );

  const filesSnapshot = [...db.files];
  const totalFiles = filesSnapshot.length;
  let resolvedFiles = 0;
  const missingFiles: string[] = [];
  const includedFiles: Array<{ fileId: string; originalName: string; size: number }> = [];

  onProgress?.({ totalFiles, resolvedFiles: 0, missingFiles: [] });

  const queue = [...filesSnapshot];
  const concurrency = Math.min(5, Math.max(1, queue.length));
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const f = queue.shift();
        if (!f) break;
        const buf = await resolveFileBuffer(f);
        resolvedFiles += 1;
        if (buf && buf.length > 0) {
          const ext = path.extname(f.originalName || '').toLowerCase();
          const useStore = ALREADY_COMPRESSED_EXTS.has(ext);
          const entryPath = sanitizeZipEntryPath(f.folderPath, `${f.fileId}_${f.originalName}`);
          zip.file(entryPath, buf, {
            compression: useStore ? 'STORE' : 'DEFLATE',
            ...(useStore ? {} : { compressionOptions: { level: 1 } }),
          });
          includedFiles.push({ fileId: f.fileId, originalName: f.originalName, size: buf.length });
        } else {
          missingFiles.push(`${f.fileId}: ${f.originalName}`);
        }
        onProgress?.({ totalFiles, resolvedFiles, missingFiles: [...missingFiles] });
      }
    })
  );

  zip.file(
    'sheets/Backup_Manifest.json',
    JSON.stringify(
      {
        createdAt: nowIso(),
        totalFiles,
        includedCount: includedFiles.length,
        missingFiles,
        includedFiles,
      },
      null,
      2
    ),
    jsonZipOpts
  );

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T-]/g, '');
  const filename = `project_backup_${stamp}.zip`;
  const filePath = path.join(TEMP_BACKUP_DIR, `backup_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.zip`);

  await new Promise<void>((resolve, reject) => {
    const outStream = fs.createWriteStream(filePath);
    outStream.on('finish', () => resolve());
    outStream.on('error', reject);
    zip
      .generateNodeStream({ type: 'nodebuffer', streamFiles: true })
      .on('error', reject)
      .pipe(outStream);
  });

  const stat = fs.statSync(filePath);

  try {
    const latestDb = loadDb();
    addAuditLog(latestDb, user, 'สำรองข้อมูล', 'ดาวน์โหลดไฟล์สำรองข้อมูลทั้งระบบ (.zip)', 'BACKUP');
    await saveDb(latestDb);
  } catch {
    // Non-fatal
  }

  return { filePath, filename, zipSize: stat.size, missingFiles };
}

export function streamZipFileResponse(
  res: Response,
  filePath: string,
  filename: string,
  zipSize: number,
  unlinkAfter = false
): void {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', String(zipSize));
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  const readStream = fs.createReadStream(filePath);
  if (unlinkAfter) {
    res.on('close', () => {
      fs.promises.unlink(filePath).catch(() => {});
    });
  }
  readStream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'ไม่สามารถอ่านไฟล์สำรองข้อมูลได้' });
    } else {
      res.end();
    }
  });
  readStream.pipe(res);
}
