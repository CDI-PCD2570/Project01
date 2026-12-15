import { Router } from 'express';
import type { Request, Response } from 'express';
import { IS_VERCEL } from '../config.ts';
import { loadDb } from '../db.ts';
import {
  addAuditLog,
  getDbRevision,
  getEffectiveGoogleFolderId,
  getEffectiveGoogleSheetId,
  toPublicSettings,
} from '../domain.ts';
import { APPS_SCRIPT_TEMPLATE } from '../googleAppsScriptTemplate.ts';
import {
  applyImportedSheetToDb,
  buildSyncableDbView,
  drainPendingBackgroundGoogleSync,
  ensureServiceAccountTargets,
  pullLatestFromGoogleIfStale,
  saveDb,
  syncPendingFilesViaAppsScript,
  syncPendingFilesViaServiceAccount,
} from '../googleSync.ts';
import {
  DEFAULT_GOOGLE_SHEET_ID,
  gasImport,
  gasInspect,
  gasProvision,
  gasSync,
  getServerGoogleSyncMode,
  getServiceAccountAccessToken,
  inspectSpreadsheetHasData,
  readDatabaseFromSheets,
  syncDatabaseToSheets,
  verifyDriveFolder,
  verifySpreadsheet,
} from '../googleWorkspace.ts';
import { optionalAuth, requireAdmin, requireAuth } from '../middleware.ts';
import { ensureRealtimeWatcher, realtimeSubscribers, stopRealtimeWatcher } from '../realtime.ts';
import type { AuthenticatedRequest } from '../types.ts';
import { nowIso } from '../utils.ts';

export const googleAndRealtimeRouter = Router();

const UNCONFIGURED_GOOGLE_MESSAGE =
  'เซิร์ฟเวอร์ยังไม่ได้ตั้งค่าการเชื่อม Google Sheets อัตโนมัติ (กรุณาตั้งค่า GOOGLE_APPS_SCRIPT_URL หรือ Google Service Account ในตัวแปรสภาพแวดล้อมของเซิร์ฟเวอร์)';

// ============================================================================
// GOOGLE SHEETS & DRIVE INTEGRATION ROUTES
// ============================================================================
googleAndRealtimeRouter.get('/google/status', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  let appsScriptSupportsProjectStatuses: boolean | undefined;
  let sheetId = '';
  if (req.query.check === '1' && mode === 'apps-script') {
    try {
      const db = loadDb();
      const targetSheetId = getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = getEffectiveGoogleFolderId(db.settings);
      const info = await gasInspect(targetSheetId, targetFolderId);
      appsScriptSupportsProjectStatuses = info.appsScriptSupportsProjectStatuses;
      sheetId = info.sheetId || targetSheetId;
    } catch {
      appsScriptSupportsProjectStatuses = undefined;
    }
  }
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      googleSyncMode: mode,
      googleConfigured: mode !== 'unconfigured',
      defaultSheetId: DEFAULT_GOOGLE_SHEET_ID,
      ...(sheetId ? { sheetId } : {}),
      ...(appsScriptSupportsProjectStatuses !== undefined ? { appsScriptSupportsProjectStatuses } : {}),
    },
  });
});

googleAndRealtimeRouter.get('/google/apps-script', requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: { script: APPS_SCRIPT_TEMPLATE },
  });
});

googleAndRealtimeRouter.post('/google/import', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    res.status(400).json({ success: false, message: UNCONFIGURED_GOOGLE_MESSAGE });
    return;
  }

  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  const b = (req.body || {}) as { sheetId?: string; folderId?: string };

  try {
    if (mode === 'apps-script') {
      const targetSheetId = String(b.sheetId || '').trim() || getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = String(b.folderId || '').trim() || getEffectiveGoogleFolderId(db.settings);
      const imported = await gasImport(targetSheetId, targetFolderId);
      applyImportedSheetToDb(
        db,
        imported.data,
        imported.sheetId,
        imported.sheetUrl,
        imported.folderId,
        imported.folderUrl
      );
      addAuditLog(
        db,
        user,
        'นำเข้าข้อมูลจาก Google Sheet',
        `ดึงข้อมูลจาก Google Sheet (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`,
        'GOOGLE_IMPORT'
      );
      await saveDb(db, { skipAutoGoogleSync: true });
      res.json({
        success: true,
        message: `ดึงข้อมูลจาก Google Sheet สำเร็จ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`,
        data: {
          settings: toPublicSettings(db),
          counts: {
            projects: db.projects.length,
            activities: db.activities.length,
            expenses: db.expenses.length,
            files: db.files.length,
            projectStatuses: (db.projectStatuses || []).length,
          },
        },
      });
      return;
    }

    const targetSheetId = String(b.sheetId || '').trim() || getEffectiveGoogleSheetId(db.settings);
    if (!targetSheetId) {
      res.status(400).json({ success: false, message: 'กรุณาระบุ Google Sheet ID ก่อนดึงข้อมูล' });
      return;
    }

    const saToken = await getServiceAccountAccessToken();
    const verifiedSheet = await verifySpreadsheet(saToken, targetSheetId);
    const imported = await readDatabaseFromSheets(saToken, verifiedSheet.spreadsheetId);

    const candidateFolderId =
      String(b.folderId || '').trim() ||
      imported.settings?.googleDriveFolderId ||
      getEffectiveGoogleFolderId(db.settings);

    let folderId = '';
    let folderUrl = '';
    if (candidateFolderId) {
      try {
        const verifiedFolder = await verifyDriveFolder(saToken, candidateFolderId);
        folderId = verifiedFolder.id;
        folderUrl = verifiedFolder.webViewLink;
      } catch {
        // optional folder
      }
    }

    applyImportedSheetToDb(db, imported, verifiedSheet.spreadsheetId, verifiedSheet.spreadsheetUrl, folderId, folderUrl);
    addAuditLog(
      db,
      user,
      'นำเข้าข้อมูลจาก Google Sheet',
      `ดึงข้อมูลจาก Google Sheet "${verifiedSheet.title}"`,
      'GOOGLE_IMPORT'
    );
    await saveDb(db, { skipAutoGoogleSync: true });

    res.json({
      success: true,
      message: `ดึงข้อมูลจาก Google Sheet "${verifiedSheet.title}" สำเร็จ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`,
      data: {
        settings: toPublicSettings(db),
        counts: {
          projects: db.projects.length,
          activities: db.activities.length,
          expenses: db.expenses.length,
          files: db.files.length,
          projectStatuses: (db.projectStatuses || []).length,
        },
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถดึงข้อมูลจาก Google Sheets ได้',
    });
  }
});

googleAndRealtimeRouter.post('/google/provision', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    res.status(400).json({ success: false, message: UNCONFIGURED_GOOGLE_MESSAGE });
    return;
  }

  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  const b = (req.body || {}) as {
    forceCreate?: boolean;
    sheetId?: string;
    folderId?: string;
    mode?: 'auto' | 'import' | 'overwrite';
  };

  const localLooksFresh =
    db.projects.length === 0 &&
    db.activities.length === 0 &&
    db.expenses.length === 0 &&
    (db.projectStatuses || []).length === 0;

  try {
    if (mode === 'apps-script') {
      const targetSheetId = String(b.sheetId || '').trim() || getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = String(b.folderId || '').trim() || getEffectiveGoogleFolderId(db.settings);
      const provisioned = await gasProvision(targetSheetId, targetFolderId);
      const { sheetId, sheetUrl, folderId, folderUrl } = provisioned;
      let importedFromSheet = false;
      let syncedFilesCount = 0;

      if (b.mode !== 'overwrite') {
        const sheetInfo = await gasInspect(sheetId, folderId);
        if (
          b.mode === 'import' ||
          (localLooksFresh && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings))
        ) {
          const imported = await gasImport(sheetId, folderId);
          applyImportedSheetToDb(db, imported.data, sheetId, sheetUrl, folderId, folderUrl);
          importedFromSheet = true;
        }
      }

      if (!importedFromSheet) {
        db.settings.googleDisconnected = false;
        db.settings.googleSheetId = sheetId;
        db.settings.googleSheetUrl = sheetUrl;
        db.settings.googleDriveFolderId = folderId;
        db.settings.googleDriveFolderUrl = folderUrl;
        syncedFilesCount = await syncPendingFilesViaAppsScript(db);
        await gasSync(buildSyncableDbView(db));
        db.settings.googleLastSyncedAt = nowIso();
      }

      addAuditLog(
        db,
        user,
        importedFromSheet ? 'เชื่อมและนำเข้า Google Sheet' : 'สร้างและซิงค์ Google Sheet & Drive',
        importedFromSheet
          ? `นำเข้าข้อมูลจาก Google Sheet (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : `เชื่อมต่อ Sheet ${sheetId} และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
        'GOOGLE_PROVISION'
      );
      await saveDb(db, { skipAutoGoogleSync: true });

      res.json({
        success: true,
        message: importedFromSheet
          ? `ดึงข้อมูลเดิมจาก Google Sheet สำเร็จ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : 'สร้าง/เชื่อมต่อ Google Sheet (11 แท็บ รวมสถานะโครงการ) และซิงค์ข้อมูลเรียบร้อยแล้ว',
        data: {
          settings: toPublicSettings(db),
          createdSheet: true,
          createdFolder: true,
          importedFromSheet,
          syncedFilesCount,
        },
      });
      return;
    }

    const saToken = await getServiceAccountAccessToken();
    const targets = await ensureServiceAccountTargets(saToken, db, {
      forceCreate: b.forceCreate,
      manualFolderId: b.folderId,
      manualSheetId: b.sheetId,
    });
    const { folderId, folderUrl, sheetId, sheetUrl, createdFolder, createdSheet } = targets;
    let importedFromSheet = false;
    let syncedFilesCount = 0;

    if (!createdSheet && b.mode !== 'overwrite') {
      const sheetInfo = await inspectSpreadsheetHasData(saToken, sheetId);
      if (
        b.mode === 'import' ||
        (localLooksFresh && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings))
      ) {
        const importedData = await readDatabaseFromSheets(saToken, sheetId);
        applyImportedSheetToDb(db, importedData, sheetId, sheetUrl, folderId, folderUrl);
        importedFromSheet = true;
      }
    }

    if (!importedFromSheet) {
      db.settings.googleDisconnected = false;
      db.settings.googleSheetId = sheetId;
      db.settings.googleSheetUrl = sheetUrl;
      db.settings.googleDriveFolderId = folderId;
      db.settings.googleDriveFolderUrl = folderUrl;
      syncedFilesCount = await syncPendingFilesViaServiceAccount(db, saToken, folderId);
      await syncDatabaseToSheets(saToken, sheetId, buildSyncableDbView(db));
      db.settings.googleLastSyncedAt = nowIso();
    }

    addAuditLog(
      db,
      user,
      importedFromSheet ? 'เชื่อมและนำเข้า Google Sheet' : 'สร้างและซิงค์ Google Sheet & Drive',
      importedFromSheet
        ? `นำเข้าข้อมูลจาก Google Sheet (${db.projects.length} โครงการ)`
        : `เชื่อมต่อ Sheet ${sheetId} และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
      'GOOGLE_PROVISION'
    );
    await saveDb(db, { skipAutoGoogleSync: true });

    res.json({
      success: true,
      message: importedFromSheet
        ? `ดึงข้อมูลเดิมจาก Google Sheet สำเร็จ (${db.projects.length} โครงการ)`
        : 'เชื่อมต่อและซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive เรียบร้อยแล้ว',
      data: {
        settings: toPublicSettings(db),
        createdSheet,
        createdFolder,
        importedFromSheet,
        syncedFilesCount,
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถสร้างหรือซิงค์ Google Sheets และ Google Drive ได้',
    });
  }
});

googleAndRealtimeRouter.post('/google/sync', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    res.status(400).json({ success: false, message: UNCONFIGURED_GOOGLE_MESSAGE });
    return;
  }

  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  const localLooksFresh =
    db.projects.length === 0 &&
    db.activities.length === 0 &&
    db.expenses.length === 0 &&
    (db.projectStatuses || []).length === 0;

  try {
    if (mode === 'apps-script') {
      const targetSheetId = getEffectiveGoogleSheetId(db.settings);
      const targetFolderId = getEffectiveGoogleFolderId(db.settings);
      const sheetInfo = await gasInspect(targetSheetId, targetFolderId);
      const { sheetId, sheetUrl, folderId, folderUrl } = sheetInfo;
      let importedFromSheet = false;
      let syncedFilesCount = 0;

      if (localLooksFresh && (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings)) {
        const imported = await gasImport(sheetId || targetSheetId, folderId || targetFolderId);
        applyImportedSheetToDb(db, imported.data, sheetId, sheetUrl, folderId, folderUrl);
        importedFromSheet = true;
      } else {
        db.settings.googleDisconnected = false;
        if (sheetId) db.settings.googleSheetId = sheetId;
        if (sheetUrl) db.settings.googleSheetUrl = sheetUrl;
        if (folderId) db.settings.googleDriveFolderId = folderId;
        if (folderUrl) db.settings.googleDriveFolderUrl = folderUrl;
        syncedFilesCount = await syncPendingFilesViaAppsScript(db);
        await gasSync(buildSyncableDbView(db));
        db.settings.googleLastSyncedAt = nowIso();
      }

      addAuditLog(
        db,
        user,
        importedFromSheet ? 'ดึงข้อมูลจาก Google Sheet' : 'ซิงค์ Google Sheet & Drive',
        importedFromSheet
          ? `พบข้อมูลเดิมใน Google Sheet จึงดึงเข้าสู่ระบบ (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : `ซิงค์ข้อมูลทั้งหมดขึ้น Google Sheets และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
        'GOOGLE_SYNC'
      );
      await saveDb(db, { skipAutoGoogleSync: true });

      res.json({
        success: true,
        message: importedFromSheet
          ? `พบข้อมูลเดิมใน Google Sheet จึงดึงข้อมูลเข้าระบบเรียบร้อยแล้ว (${db.projects.length} โครงการ, ${(db.projectStatuses || []).length} สถานะโครงการ)`
          : 'ซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive สำเร็จ',
        data: {
          settings: toPublicSettings(db),
          importedFromSheet,
          syncedFilesCount,
        },
      });
      return;
    }

    const saToken = await getServiceAccountAccessToken();
    const targets = await ensureServiceAccountTargets(saToken, db);
    const { folderId, folderUrl, sheetId, sheetUrl } = targets;
    let importedFromSheet = false;
    let syncedFilesCount = 0;

    const sheetInfo = localLooksFresh ? await inspectSpreadsheetHasData(saToken, sheetId) : null;
    if (
      localLooksFresh &&
      sheetInfo &&
      (sheetInfo.hasProjects || sheetInfo.hasProjectStatuses || sheetInfo.hasCustomSettings)
    ) {
      const importedData = await readDatabaseFromSheets(saToken, sheetId);
      applyImportedSheetToDb(db, importedData, sheetId, sheetUrl, folderId, folderUrl);
      importedFromSheet = true;
    } else {
      db.settings.googleDisconnected = false;
      db.settings.googleSheetId = sheetId;
      db.settings.googleSheetUrl = sheetUrl;
      db.settings.googleDriveFolderId = folderId;
      db.settings.googleDriveFolderUrl = folderUrl;
      syncedFilesCount = await syncPendingFilesViaServiceAccount(db, saToken, folderId);
      await syncDatabaseToSheets(saToken, sheetId, buildSyncableDbView(db));
      db.settings.googleLastSyncedAt = nowIso();
    }

    addAuditLog(
      db,
      user,
      importedFromSheet ? 'ดึงข้อมูลจาก Google Sheet' : 'ซิงค์ Google Sheet & Drive',
      importedFromSheet
        ? `พบข้อมูลเดิมใน Google Sheet จึงดึงเข้าสู่ระบบ (${db.projects.length} โครงการ)`
        : `ซิงค์ข้อมูลทั้งหมดขึ้น Google Sheets และอัปโหลดไฟล์ ${syncedFilesCount} รายการ`,
      'GOOGLE_SYNC'
    );
    await saveDb(db, { skipAutoGoogleSync: true });

    res.json({
      success: true,
      message: importedFromSheet
        ? `พบข้อมูลเดิมใน Google Sheet จึงดึงข้อมูลเข้าระบบเรียบร้อยแล้ว (${db.projects.length} โครงการ)`
        : 'ซิงค์ข้อมูลไปยัง Google Sheets และ Google Drive สำเร็จ',
      data: {
        settings: toPublicSettings(db),
        importedFromSheet,
        syncedFilesCount,
      },
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'ไม่สามารถซิงค์ข้อมูลไปยัง Google Sheets / Drive ได้',
    });
  }
});

googleAndRealtimeRouter.post('/google/disconnect', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  await drainPendingBackgroundGoogleSync();
  const db = loadDb();
  const user = req.authUser!;
  db.settings.googleDisconnected = true;
  db.settings.googleSheetId = '';
  db.settings.googleSheetUrl = '';
  db.settings.googleDriveFolderId = '';
  db.settings.googleDriveFolderUrl = '';
  db.settings.googleLastSyncedAt = '';
  db.settings.updatedAt = nowIso();
  addAuditLog(db, user, 'ยกเลิกการเชื่อม Google Sheet/Drive', 'ยกเลิกการผูก Google Sheet และ Google Drive ออกจากระบบ', 'SETTINGS');
  await saveDb(db, { skipAutoGoogleSync: true });
  res.json({
    success: true,
    message: 'ยกเลิกการเชื่อมต่อฐานข้อมูล Google Sheet และ Drive เรียบร้อยแล้ว',
    data: toPublicSettings(db),
  });
});

// ============================================================================
// REALTIME POLLING & SSE STREAM
// ============================================================================
googleAndRealtimeRouter.get('/realtime/status', async (req: Request, res: Response) => {
  const isForce = req.query.force === '1';
  if (IS_VERCEL) {
    await pullLatestFromGoogleIfStale({ maxAgeMs: isForce ? 2000 : 5000 });
  } else {
    pullLatestFromGoogleIfStale({ maxAgeMs: isForce ? 1500 : 4000 }).catch(() => {
      // non-blocking background refresh
    });
  }
  const db = loadDb();
  const mode = getServerGoogleSyncMode();
  res.json({
    success: true,
    message: 'สำเร็จ',
    data: {
      revision: getDbRevision(db),
      updatedAt: db.settings.updatedAt,
      googleLastSyncedAt: db.settings.googleLastSyncedAt || '',
      googleSyncMode: mode,
      googleConfigured: mode !== 'unconfigured',
    },
  });
});

googleAndRealtimeRouter.get('/realtime/stream', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  realtimeSubscribers.add(res);
  ensureRealtimeWatcher();

  const db = loadDb();
  res.write(
    `event: ready\ndata: ${JSON.stringify({
      revision: getDbRevision(db),
      updatedAt: db.settings.updatedAt,
      googleLastSyncedAt: db.settings.googleLastSyncedAt || '',
    })}\n\n`
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      realtimeSubscribers.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    realtimeSubscribers.delete(res);
    if (realtimeSubscribers.size === 0) {
      stopRealtimeWatcher();
    }
  });
});
