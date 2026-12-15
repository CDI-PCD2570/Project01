import fs from 'node:fs';
import path from 'node:path';
import type { FileRecord } from '../src/types.ts';
import {
  DRIVE_VIEW_CACHE_DIR,
  HAS_KV,
  KV_FILE_PREFIX,
  getGoogleShareEmail,
} from './config.ts';
import { kvGetString, loadDb, loadFileBlob, persistDb, saveFileBlob } from './db.ts';
import {
  getEffectiveGoogleFolderId,
  getEffectiveGoogleSheetId,
  getMemoizedEnrichedProjects,
  sanitizeAssetUrl,
  sanitizeUser,
} from './domain.ts';
import {
  createDatabaseSpreadsheet,
  downloadFileFromDrive,
  ensureDriveFolder,
  ensureProjectDriveHierarchy,
  findExistingAppRootFolder,
  findExistingAppSpreadsheet,
  gasDownloadFile,
  gasImport,
  gasInspect,
  gasSync,
  gasUploadFile,
  getServerGoogleSyncMode,
  getServiceAccountAccessToken,
  inspectSpreadsheetHasData,
  readDatabaseFromSheets,
  shareDriveFileWithEmail,
  syncDatabaseToSheets,
  uploadFileToDrive,
  verifyDriveFolder,
  verifySpreadsheet,
} from './googleWorkspace.ts';
import type { SyncableDbView } from './googleWorkspace.ts';
import { broadcastRealtimeUpdate, registerRemotePullHook, warmStartupCache } from './realtime.ts';
import type { DatabaseSchema, InternalUser } from './types.ts';
import { detectImageMimeType, nowIso, safeResolveDrivePath, sanitizeSegment } from './utils.ts';

// ============================================================================
// GOOGLE SHEETS & DRIVE SYNC LAYER
// ============================================================================
let lastRemoteCheckAt = 0;
let activeRemotePullPromise: Promise<boolean> | null = null;
let activeGoogleSyncCount = 0;
let googleSyncPending = false;
let googleSyncWorker: Promise<void> | null = null;
let googleSyncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let immediateGoogleSyncQueue: Promise<void> = Promise.resolve();

export function buildSyncableDbView(db: DatabaseSchema): SyncableDbView {
  return {
    settings: {
      systemName: db.settings.systemName,
      schoolName: db.settings.schoolName,
      address: db.settings.address,
      affiliation: db.settings.affiliation,
      logoUrl: sanitizeAssetUrl(db.settings.logoUrl),
      bannerUrl: sanitizeAssetUrl(db.settings.bannerUrl),
      executiveName: db.settings.executiveName,
      defaultFiscalYear: db.settings.defaultFiscalYear,
      footerText: db.settings.footerText,
      fiscalYears: db.settings.fiscalYears,
      budgetTypes: db.settings.budgetTypes,
      expenseCategories: db.settings.expenseCategories,
      projectStatuses: db.settings.projectStatuses,
      googleSheetId: getEffectiveGoogleSheetId(db.settings),
      googleDriveFolderId: getEffectiveGoogleFolderId(db.settings),
      projectStatusSheetUrl: db.settings.projectStatusSheetUrl || '',
      projectStatusSheetSyncedAt: db.settings.projectStatusSheetSyncedAt || '',
      updatedAt: db.settings.updatedAt,
    },
    users: db.users.map((u) => sanitizeUser(u, db.departments)),
    departments: db.departments,
    projects: getMemoizedEnrichedProjects(db).list,
    activities: db.activities,
    expenses: db.expenses,
    progress: db.progress,
    reports: db.reports,
    files: db.files,
    logs: db.logs,
    projectStatuses: db.projectStatuses || [],
  };
}

export async function ensureServiceAccountTargets(
  saToken: string,
  db: DatabaseSchema,
  options?: { forceCreate?: boolean; manualFolderId?: string; manualSheetId?: string }
): Promise<{
  folderId: string;
  folderUrl: string;
  sheetId: string;
  sheetUrl: string;
  createdFolder: boolean;
  createdSheet: boolean;
}> {
  let createdFolder = false;
  let createdSheet = false;
  const shareEmail = getGoogleShareEmail();

  const manualFolderId = String(options?.manualFolderId || '').trim();
  const existingFolderId = !options?.forceCreate ? getEffectiveGoogleFolderId(db.settings) : '';
  let folderId = '';
  let folderUrl = db.settings.googleDriveFolderUrl || '';

  if (manualFolderId) {
    const verified = await verifyDriveFolder(saToken, manualFolderId);
    folderId = verified.id;
    folderUrl = verified.webViewLink;
  } else if (existingFolderId) {
    try {
      const verified = await verifyDriveFolder(saToken, existingFolderId);
      folderId = verified.id;
      folderUrl = verified.webViewLink;
    } catch {
      // Stale folder ID: rediscover or recreate
    }
  }

  if (!folderId) {
    const rootName = `ระบบบริหารจัดการโครงการ - ${db.settings.schoolName || 'หน่วยงาน'}`;
    const discoveredFolder = !options?.forceCreate ? await findExistingAppRootFolder(saToken, rootName) : null;
    if (discoveredFolder) {
      folderId = discoveredFolder.id;
      folderUrl = discoveredFolder.webViewLink;
    } else {
      const folder = await ensureDriveFolder(saToken, rootName, undefined, { pmsAppRoot: 'true' });
      folderId = folder.id;
      folderUrl = folder.webViewLink;
      createdFolder = true;
      if (shareEmail) {
        await shareDriveFileWithEmail(saToken, folderId, shareEmail);
      }
    }
  }

  const manualSheetId = String(options?.manualSheetId || '').trim();
  const existingSheetId = !options?.forceCreate ? getEffectiveGoogleSheetId(db.settings) : '';
  let sheetId = '';
  let sheetUrl = db.settings.googleSheetUrl || '';

  if (manualSheetId) {
    const verified = await verifySpreadsheet(saToken, manualSheetId);
    sheetId = verified.spreadsheetId;
    sheetUrl = verified.spreadsheetUrl;
  } else if (existingSheetId) {
    try {
      const verified = await verifySpreadsheet(saToken, existingSheetId);
      sheetId = verified.spreadsheetId;
      sheetUrl = verified.spreadsheetUrl;
    } catch {
      // Stale sheet ID: rediscover or recreate
    }
  }

  if (!sheetId && !options?.forceCreate) {
    const discoveredSheet = await findExistingAppSpreadsheet(saToken, folderId);
    if (discoveredSheet) {
      sheetId = discoveredSheet.spreadsheetId;
      sheetUrl = discoveredSheet.spreadsheetUrl;
    }
  }

  if (!sheetId) {
    const sheetTitle = `ฐานข้อมูล_${db.settings.systemName || 'ระบบบริหารจัดการโครงการ'}_${db.settings.schoolName || ''}`;
    const created = await createDatabaseSpreadsheet(saToken, sheetTitle, folderId);
    sheetId = created.spreadsheetId;
    sheetUrl = created.spreadsheetUrl;
    createdSheet = true;
    if (shareEmail) {
      await shareDriveFileWithEmail(saToken, sheetId, shareEmail);
    }
  }

  return { folderId, folderUrl, sheetId, sheetUrl, createdFolder, createdSheet };
}

export async function syncDbSnapshotToGoogleServer(
  snapshotView: SyncableDbView,
  targetDb?: DatabaseSchema
): Promise<boolean> {
  const checkDb = targetDb || loadDb();
  if (checkDb.settings.googleDisconnected) return true;
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') return true;

  const isUnseededDefault =
    snapshotView.projects.length === 0 &&
    snapshotView.activities.length === 0 &&
    snapshotView.expenses.length === 0 &&
    (snapshotView.projectStatuses || []).length === 0 &&
    snapshotView.settings.schoolName === 'โรงเรียนตัวอย่างราชการไทย' &&
    !snapshotView.settings.googleSheetId;
  if (isUnseededDefault) return true;

  try {
    let sheetId = '';
    let sheetUrl = '';
    let folderId = '';
    let folderUrl = '';
    let syncedAt = '';

    if (mode === 'apps-script') {
      const synced = await gasSync(snapshotView);
      sheetId = synced.sheetId || '';
      sheetUrl = synced.sheetUrl || '';
      folderId = synced.folderId || '';
      folderUrl = synced.folderUrl || '';
      syncedAt = nowIso();
    } else if (mode === 'service-account') {
      const saToken = await getServiceAccountAccessToken();
      let targetSheetId = getEffectiveGoogleSheetId(checkDb.settings);
      if (!targetSheetId) {
        const targets = await ensureServiceAccountTargets(saToken, checkDb);
        targetSheetId = targets.sheetId;
        sheetId = targets.sheetId;
        sheetUrl = targets.sheetUrl;
        folderId = targets.folderId;
        folderUrl = targets.folderUrl;
      }
      if (targetSheetId) {
        await syncDatabaseToSheets(saToken, targetSheetId, snapshotView);
        syncedAt = nowIso();
      }
    }

    if (syncedAt) {
      const liveDb = targetDb || loadDb();
      if (sheetId) liveDb.settings.googleSheetId = sheetId;
      if (sheetUrl) liveDb.settings.googleSheetUrl = sheetUrl;
      if (folderId) liveDb.settings.googleDriveFolderId = folderId;
      if (folderUrl) liveDb.settings.googleDriveFolderUrl = folderUrl;
      liveDb.settings.googleLastSyncedAt = syncedAt;
      await persistDb(liveDb, { skipTimestampUpdate: true });
    }
    return true;
  } catch (err) {
    console.error('[GoogleSync] Sync failed:', err);
    return false;
  }
}

export async function syncDbToGoogleServer(db: DatabaseSchema): Promise<boolean> {
  return syncDbSnapshotToGoogleServer(buildSyncableDbView(db), db);
}

export async function drainPendingBackgroundGoogleSync(): Promise<void> {
  googleSyncPending = false;
  if (googleSyncDebounceTimer) {
    clearTimeout(googleSyncDebounceTimer);
    googleSyncDebounceTimer = null;
  }
  if (googleSyncWorker) {
    await googleSyncWorker;
  }
}

function flushBackgroundGoogleSync(): Promise<void> {
  if (googleSyncDebounceTimer) {
    clearTimeout(googleSyncDebounceTimer);
    googleSyncDebounceTimer = null;
  }
  if (googleSyncWorker) return googleSyncWorker;
  if (!googleSyncPending) return Promise.resolve();

  googleSyncWorker = (async () => {
    while (googleSyncPending) {
      googleSyncPending = false;
      const currentDb = loadDb();
      if (currentDb.settings.googleDisconnected || getServerGoogleSyncMode() === 'unconfigured') {
        break;
      }
      activeGoogleSyncCount += 1;
      try {
        await syncDbSnapshotToGoogleServer(buildSyncableDbView(currentDb));
        lastRemoteCheckAt = Date.now();
      } finally {
        activeGoogleSyncCount = Math.max(0, activeGoogleSyncCount - 1);
      }
    }
  })().finally(() => {
    googleSyncWorker = null;
  });

  return googleSyncWorker;
}

export function scheduleBackgroundGoogleSync(delayMs = 40): void {
  googleSyncPending = true;
  if (googleSyncWorker) return;
  if (googleSyncDebounceTimer) clearTimeout(googleSyncDebounceTimer);
  googleSyncDebounceTimer = setTimeout(() => {
    googleSyncDebounceTimer = null;
    void flushBackgroundGoogleSync();
  }, delayMs);
}

export function syncLatestDbToGoogleImmediate(): Promise<boolean> {
  const run = immediateGoogleSyncQueue.then(async () => {
    await drainPendingBackgroundGoogleSync();
    const latestDb = loadDb();
    if (latestDb.settings.googleDisconnected || getServerGoogleSyncMode() === 'unconfigured') {
      return true;
    }
    activeGoogleSyncCount += 1;
    try {
      const ok = await syncDbToGoogleServer(latestDb);
      lastRemoteCheckAt = Date.now();
      if (!ok) {
        scheduleBackgroundGoogleSync(2000);
      }
      return ok;
    } finally {
      activeGoogleSyncCount = Math.max(0, activeGoogleSyncCount - 1);
    }
  });
  immediateGoogleSyncQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function applyImportedSheetToDb(
  db: DatabaseSchema,
  imported: Partial<SyncableDbView>,
  sheetId: string,
  sheetUrl: string,
  folderId: string,
  folderUrl: string,
  options?: { preserveNonEmptyProjectStatuses?: boolean }
): void {
  const now = nowIso();
  if (imported.settings) {
    const s = imported.settings;
    if (s.systemName) db.settings.systemName = s.systemName;
    if (s.schoolName) db.settings.schoolName = s.schoolName;
    db.settings.address = s.address;
    db.settings.affiliation = s.affiliation;
    db.settings.logoUrl = s.logoUrl;
    db.settings.bannerUrl = s.bannerUrl;
    db.settings.executiveName = s.executiveName;
    if (s.defaultFiscalYear) db.settings.defaultFiscalYear = s.defaultFiscalYear;
    db.settings.footerText = s.footerText;
    if (s.fiscalYears.length > 0) db.settings.fiscalYears = s.fiscalYears;
    if (s.budgetTypes.length > 0) db.settings.budgetTypes = s.budgetTypes;
    if (s.expenseCategories.length > 0) db.settings.expenseCategories = s.expenseCategories;
    if (s.projectStatuses.length > 0) db.settings.projectStatuses = s.projectStatuses;
    if (s.projectStatusSheetUrl !== undefined) db.settings.projectStatusSheetUrl = s.projectStatusSheetUrl;
    if (s.projectStatusSheetSyncedAt !== undefined) db.settings.projectStatusSheetSyncedAt = s.projectStatusSheetSyncedAt;
  }

  if (imported.departments && imported.departments.length > 0) {
    db.departments = imported.departments;
  }

  if (imported.users && imported.users.length > 0) {
    const localById = new Map(db.users.map((u) => [u.userId, u]));
    const localByUsername = new Map(db.users.map((u) => [u.username.toLowerCase(), u]));
    const mergedUsers: InternalUser[] = imported.users.map((u) => {
      const existing = localById.get(u.userId) || localByUsername.get(u.username.toLowerCase());
      const fallbackAdminHash =
        u.username.toLowerCase() === 'admin' && u.role === 'admin' ? db.settings.adminPasswordHash : '';
      return {
        ...u,
        passwordHash: existing?.passwordHash || fallbackAdminHash || '',
      };
    });
    for (const localAdmin of db.users) {
      if (
        localAdmin.role === 'admin' &&
        !mergedUsers.some(
          (u) => u.userId === localAdmin.userId || u.username.toLowerCase() === localAdmin.username.toLowerCase()
        )
      ) {
        mergedUsers.unshift(localAdmin);
      }
    }
    db.users = mergedUsers;
  }

  if (imported.projects) db.projects = imported.projects;
  if (imported.activities) db.activities = imported.activities;
  if (imported.expenses) db.expenses = imported.expenses;
  if (imported.progress) db.progress = imported.progress;
  if (imported.reports) db.reports = imported.reports;
  if (imported.files) db.files = imported.files;
  if (imported.logs && imported.logs.length > 0) db.logs = imported.logs;
  if (imported.projectStatuses) {
    if (
      options?.preserveNonEmptyProjectStatuses &&
      imported.projectStatuses.length === 0 &&
      Array.isArray(db.projectStatuses) &&
      db.projectStatuses.length > 0
    ) {
      // Keep local projectStatuses if remote ProjectStatuses sheet is still empty
    } else {
      db.projectStatuses = imported.projectStatuses;
    }
  }
  if (!Array.isArray(db.projectStatuses)) db.projectStatuses = [];

  db.settings.googleDisconnected = false;
  db.settings.googleSheetId = sheetId;
  db.settings.googleSheetUrl = sheetUrl;
  if (folderId) {
    db.settings.googleDriveFolderId = folderId;
    db.settings.googleDriveFolderUrl = folderUrl || `https://drive.google.com/drive/folders/${folderId}`;
  }
  db.settings.googleLastSyncedAt = now;
  db.settings.updatedAt = now;
}

export async function pullLatestFromGoogleIfStale(options?: { maxAgeMs?: number; force?: boolean }): Promise<boolean> {
  const mode = getServerGoogleSyncMode();
  const currentDb = loadDb();
  if (mode === 'unconfigured' || currentDb.settings.googleDisconnected) return false;
  if (!getEffectiveGoogleSheetId(currentDb.settings) && mode === 'apps-script' && !process.env.GOOGLE_APPS_SCRIPT_URL) {
    return false;
  }
  if (activeGoogleSyncCount > 0 || googleSyncPending) return false;

  const maxAgeMs = options?.maxAgeMs ?? 3500;
  if (!options?.force && Date.now() - lastRemoteCheckAt < maxAgeMs) {
    return false;
  }
  if (activeRemotePullPromise) {
    return activeRemotePullPromise;
  }

  activeRemotePullPromise = (async () => {
    try {
      lastRemoteCheckAt = Date.now();
      const db = loadDb();
      if (db.settings.googleDisconnected || activeGoogleSyncCount > 0 || googleSyncPending) return false;

      const localLooksFresh =
        db.projects.length === 0 &&
        db.activities.length === 0 &&
        db.expenses.length === 0 &&
        (db.projectStatuses || []).length === 0 &&
        db.settings.schoolName === 'โรงเรียนตัวอย่างราชการไทย';
      const localUpdatedMs = Date.parse(db.settings.updatedAt || '');

      if (mode === 'apps-script') {
        const targetSheetId = getEffectiveGoogleSheetId(db.settings);
        const targetFolderId = getEffectiveGoogleFolderId(db.settings);
        const info = await gasInspect(targetSheetId, targetFolderId);
        const remoteMs = Date.parse(info.remoteUpdatedAt || '');
        const remoteIsNewer =
          Boolean(info.remoteUpdatedAt) &&
          !Number.isNaN(remoteMs) &&
          (Number.isNaN(localUpdatedMs) || remoteMs > localUpdatedMs + 50);

        if (
          remoteIsNewer ||
          (localLooksFresh && (info.hasProjects || info.hasProjectStatuses || info.hasCustomSettings))
        ) {
          const imported = await gasImport(targetSheetId, targetFolderId);
          applyImportedSheetToDb(
            db,
            imported.data,
            imported.sheetId,
            imported.sheetUrl,
            imported.folderId,
            imported.folderUrl,
            { preserveNonEmptyProjectStatuses: true }
          );
          if (info.remoteUpdatedAt) {
            db.settings.updatedAt = info.remoteUpdatedAt;
          }
          await saveDb(db, { skipAutoGoogleSync: true, skipTimestampUpdate: true, broadcast: false });
          warmStartupCache();
          broadcastRealtimeUpdate(db, 'remote');
          return true;
        }
        return false;
      }

      if (mode === 'service-account') {
        const saToken = await getServiceAccountAccessToken();
        let sheetId = getEffectiveGoogleSheetId(db.settings);
        let sheetUrl = db.settings.googleSheetUrl || '';
        let folderId = getEffectiveGoogleFolderId(db.settings);
        let folderUrl = db.settings.googleDriveFolderUrl || '';

        if (!folderId) {
          const rootName = `ระบบบริหารจัดการโครงการ - ${db.settings.schoolName || 'หน่วยงาน'}`;
          const discoveredFolder = await findExistingAppRootFolder(saToken, rootName);
          if (discoveredFolder) {
            folderId = discoveredFolder.id;
            folderUrl = discoveredFolder.webViewLink;
          }
        }
        if (!sheetId) {
          const discoveredSheet = await findExistingAppSpreadsheet(saToken, folderId || undefined);
          if (discoveredSheet) {
            sheetId = discoveredSheet.spreadsheetId;
            sheetUrl = discoveredSheet.spreadsheetUrl;
          }
        }
        if (!sheetId) return false;

        const info = await inspectSpreadsheetHasData(saToken, sheetId);
        const remoteMs = Date.parse(info.remoteUpdatedAt || '');
        const remoteIsNewer =
          Boolean(info.remoteUpdatedAt) &&
          !Number.isNaN(remoteMs) &&
          (Number.isNaN(localUpdatedMs) || remoteMs > localUpdatedMs + 50);

        if (
          remoteIsNewer ||
          (localLooksFresh && (info.hasProjects || info.hasProjectStatuses || info.hasCustomSettings))
        ) {
          const imported = await readDatabaseFromSheets(saToken, sheetId);
          applyImportedSheetToDb(db, imported, sheetId, sheetUrl, folderId, folderUrl);
          if (info.remoteUpdatedAt) {
            db.settings.updatedAt = info.remoteUpdatedAt;
          }
          await saveDb(db, { skipAutoGoogleSync: true, skipTimestampUpdate: true, broadcast: false });
          warmStartupCache();
          broadcastRealtimeUpdate(db, 'remote');
          return true;
        }
      }
      return false;
    } catch {
      return false;
    } finally {
      activeRemotePullPromise = null;
    }
  })();

  return activeRemotePullPromise;
}

registerRemotePullHook(() => pullLatestFromGoogleIfStale({ maxAgeMs: 3500 }));

export async function saveDb(
  db: DatabaseSchema,
  options?: { skipAutoGoogleSync?: boolean; skipTimestampUpdate?: boolean; broadcast?: boolean }
): Promise<boolean> {
  await persistDb(db, { skipTimestampUpdate: options?.skipTimestampUpdate });

  let googleSynced = true;
  if (!options?.skipAutoGoogleSync && !db.settings.googleDisconnected && getServerGoogleSyncMode() !== 'unconfigured') {
    googleSynced = await syncLatestDbToGoogleImmediate();
  }

  if (options?.broadcast !== false) {
    broadcastRealtimeUpdate(loadDb(), 'local');
  }
  setImmediate(() => {
    warmStartupCache();
  });
  return googleSynced;
}

// ============================================================================
// FILE RESOLUTION & GOOGLE DRIVE UPLOAD HELPERS
// ============================================================================
export async function resolveFileBuffer(file: FileRecord): Promise<Buffer | null> {
  try {
    const absPath = safeResolveDrivePath(file.folderPath, `${file.fileId}_${file.originalName}`);
    if (fs.existsSync(absPath)) {
      const localBuf = fs.readFileSync(absPath);
      if (localBuf.length > 0) {
        return localBuf;
      }
    }

    const sqliteBlob = loadFileBlob(file.fileId);
    if (sqliteBlob && sqliteBlob.length > 0) {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, sqliteBlob);
      return sqliteBlob;
    }

    if (HAS_KV) {
      const b64 = await kvGetString(`${KV_FILE_PREFIX}${file.fileId}`);
      if (b64) {
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 0) {
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, buf);
          saveFileBlob(file.fileId, buf);
          return buf;
        }
      }
    }

    if (file.driveFileId) {
      const mode = getServerGoogleSyncMode();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          let buf: Buffer | null = null;
          if (mode === 'apps-script') {
            buf = await gasDownloadFile(file.driveFileId);
          } else if (mode === 'service-account') {
            const saToken = await getServiceAccountAccessToken();
            buf = await downloadFileFromDrive(saToken, file.driveFileId);
          }
          if (buf && buf.length > 0) {
            fs.mkdirSync(path.dirname(absPath), { recursive: true });
            fs.writeFileSync(absPath, buf);
            saveFileBlob(file.fileId, buf);
            return buf;
          }
        } catch {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function uploadBufferToGoogleServer(
  db: DatabaseSchema,
  folderPath: string,
  fileName: string,
  mimeType: string,
  fileBuffer: Buffer
): Promise<{ driveFileId: string; driveWebViewLink: string; driveFolderId: string }> {
  if (db.settings.googleDisconnected) {
    return { driveFileId: '', driveWebViewLink: '', driveFolderId: '' };
  }
  const mode = getServerGoogleSyncMode();
  if (mode === 'unconfigured') {
    return { driveFileId: '', driveWebViewLink: '', driveFolderId: '' };
  }
  try {
    if (mode === 'apps-script') {
      const uploaded = await gasUploadFile(folderPath, fileName, mimeType, fileBuffer);
      return {
        driveFileId: uploaded.id,
        driveWebViewLink: uploaded.webViewLink,
        driveFolderId: uploaded.folderId,
      };
    }
    const saToken = await getServiceAccountAccessToken();
    let rootFolderId = getEffectiveGoogleFolderId(db.settings);
    if (!rootFolderId) {
      const targets = await ensureServiceAccountTargets(saToken, db);
      rootFolderId = targets.folderId;
      db.settings.googleDriveFolderId = targets.folderId;
      db.settings.googleDriveFolderUrl = targets.folderUrl;
      db.settings.googleSheetId = targets.sheetId;
      db.settings.googleSheetUrl = targets.sheetUrl;
    }
    const driveFolderId = await ensureProjectDriveHierarchy(saToken, rootFolderId, folderPath);
    const uploaded = await uploadFileToDrive(saToken, driveFolderId, fileName, mimeType, fileBuffer);
    return {
      driveFileId: uploaded.id,
      driveWebViewLink: uploaded.webViewLink,
      driveFolderId,
    };
  } catch {
    return { driveFileId: '', driveWebViewLink: '', driveFolderId: '' };
  }
}

export async function syncPendingFilesViaServiceAccount(
  db: DatabaseSchema,
  saToken: string,
  rootFolderId: string
): Promise<number> {
  let uploadedCount = 0;
  for (const file of db.files) {
    if (file.driveFileId) continue;
    const buf = await resolveFileBuffer(file);
    if (!buf) continue;
    const targetFolderId = await ensureProjectDriveHierarchy(saToken, rootFolderId, file.folderPath || 'ทั่วไป');
    const uploaded = await uploadFileToDrive(saToken, targetFolderId, file.originalName, file.mimeType, buf);
    file.driveFolderId = targetFolderId;
    file.driveFileId = uploaded.id;
    file.driveWebViewLink = uploaded.webViewLink;
    uploadedCount += 1;
  }
  return uploadedCount;
}

export async function syncPendingFilesViaAppsScript(db: DatabaseSchema): Promise<number> {
  let uploadedCount = 0;
  for (const file of db.files) {
    if (file.driveFileId) continue;
    const buf = await resolveFileBuffer(file);
    if (!buf) continue;
    const uploaded = await gasUploadFile(file.folderPath || 'ทั่วไป', file.originalName, file.mimeType, buf);
    file.driveFolderId = uploaded.folderId;
    file.driveFileId = uploaded.id;
    file.driveWebViewLink = uploaded.webViewLink;
    uploadedCount += 1;
  }
  return uploadedCount;
}

const driveViewCache = new Map<string, { buf: Buffer; mimeType: string; etag: string }>();
const driveViewInflight = new Map<string, Promise<{ buf: Buffer; mimeType: string; etag: string } | null>>();

export async function resolveDriveViewAsset(
  driveFileId: string
): Promise<{ buf: Buffer; mimeType: string; etag: string } | null> {
  const mem = driveViewCache.get(driveFileId);
  if (mem) return mem;

  const existingPromise = driveViewInflight.get(driveFileId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const db = loadDb();
    const matchedRecord = db.files.find((f) => f.driveFileId === driveFileId);
    let buf: Buffer | null = null;

    if (matchedRecord) {
      buf = await resolveFileBuffer(matchedRecord);
    }

    const diskCachePath = path.join(DRIVE_VIEW_CACHE_DIR, sanitizeSegment(driveFileId, 'drive_asset'));
    if (!buf && fs.existsSync(diskCachePath)) {
      try {
        const diskBuf = fs.readFileSync(diskCachePath);
        if (diskBuf.length > 0) buf = diskBuf;
      } catch {
        // ignore cache read error
      }
    }

    if (!buf) {
      const mode = getServerGoogleSyncMode();
      try {
        if (mode === 'apps-script') {
          buf = await gasDownloadFile(driveFileId);
        } else if (mode === 'service-account') {
          const saToken = await getServiceAccountAccessToken();
          buf = await downloadFileFromDrive(saToken, driveFileId);
        }
      } catch {
        buf = null;
      }
      if (buf && buf.length > 0) {
        fs.promises
          .mkdir(DRIVE_VIEW_CACHE_DIR, { recursive: true })
          .then(() => fs.promises.writeFile(diskCachePath, buf!))
          .catch(() => {});
      }
    }

    if (!buf || buf.length === 0) return null;
    const mimeType = detectImageMimeType(buf, matchedRecord?.mimeType || 'image/png');
    const etag = `W/"drv-${driveFileId}-${buf.length}"`;
    const entry = { buf, mimeType, etag };
    if (driveViewCache.size >= 40) {
      const oldest = driveViewCache.keys().next().value;
      if (oldest) driveViewCache.delete(oldest);
    }
    driveViewCache.set(driveFileId, entry);
    return entry;
  })().finally(() => {
    if (driveViewInflight.get(driveFileId) === promise) {
      driveViewInflight.delete(driveFileId);
    }
  });

  driveViewInflight.set(driveFileId, promise);
  return promise;
}
