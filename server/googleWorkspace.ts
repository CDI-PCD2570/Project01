import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type {
  ActivityRecord,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  LogRecord,
  ProgressRecord,
  ProjectRecord,
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
  ReportRecord,
  UserRecord,
} from '../src/types.ts';

export interface SyncableDbView {
  settings: {
    systemName: string;
    schoolName: string;
    address: string;
    affiliation: string;
    logoUrl: string;
    bannerUrl: string;
    executiveName: string;
    defaultFiscalYear: string;
    footerText: string;
    fiscalYears: string[];
    budgetTypes: string[];
    expenseCategories: string[];
    projectStatuses: string[];
    googleSheetId: string;
    googleDriveFolderId: string;
    projectStatusSheetUrl?: string;
    projectStatusSheetSyncedAt?: string;
    updatedAt: string;
  };
  users: UserRecord[];
  departments: DepartmentRecord[];
  projects: ProjectRecord[];
  activities: ActivityRecord[];
  expenses: ExpenseRecord[];
  progress: ProgressRecord[];
  reports: ReportRecord[];
  files: FileRecord[];
  logs: LogRecord[];
  projectStatuses?: ProjectStatusRecord[];
}

export const SHEET_TABS = [
  'Settings',
  'Users',
  'Departments',
  'Projects',
  'Activities',
  'Expenses',
  'Progress',
  'Reports',
  'Files',
  'Logs',
  'ProjectStatuses',
] as const;

export type ServerGoogleSyncMode = 'apps-script' | 'service-account' | 'unconfigured';

export const DEFAULT_GOOGLE_SHEET_ID = '1nhWxd5HF1lJZQgKjkdWD3_vBCQoaJ3XEDzZossSK-N8';

const DEFAULT_APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbzQuM6U2fb3fwMoDt_FM56LLnBuMpX3ICJoVc2x7jGAOu0aLoWHwvWhpGGFA3opDznB/exec';

function getAppsScriptUrl(): string {
  return (process.env.GOOGLE_APPS_SCRIPT_URL || DEFAULT_APPS_SCRIPT_URL).trim();
}

function getAppsScriptSecret(): string {
  return (process.env.GOOGLE_APPS_SCRIPT_SECRET || '').trim();
}

function getServiceAccountCredentials(): { clientEmail: string; privateKey: string } | null {
  const rawJson = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as { client_email?: string; private_key?: string };
      if (parsed.client_email && parsed.private_key) {
        return {
          clientEmail: parsed.client_email.trim(),
          privateKey: parsed.private_key.replace(/\\n/g, '\n'),
        };
      }
    } catch {
      // ignore invalid json
    }
  }
  const email = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  if (email && key) {
    return {
      clientEmail: email,
      privateKey: key.replace(/\\n/g, '\n'),
    };
  }
  return null;
}

export function getServerGoogleSyncMode(): ServerGoogleSyncMode {
  if (getAppsScriptUrl()) return 'apps-script';
  if (getServiceAccountCredentials()) return 'service-account';
  return 'unconfigured';
}

let cachedSaToken: { token: string; expiresAt: number } | null = null;

export async function getServiceAccountAccessToken(): Promise<string> {
  if (cachedSaToken && cachedSaToken.expiresAt > Date.now() + 60_000) {
    return cachedSaToken.token;
  }
  const creds = getServiceAccountCredentials();
  if (!creds) {
    throw new Error('ยังไม่ได้ตั้งค่า Service Account สำหรับเชื่อมต่อ Google Sheets / Google Drive');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive',
      aud: 'https://oauth2.googleapis.com/token',
      exp: nowSec + 3600,
      iat: nowSec,
    })
  ).toString('base64url');

  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const signature = signer.sign(creds.privateKey).toString('base64url');
  const assertion = `${unsigned}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const json = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || 'ไม่สามารถรับสิทธิ์จาก Google Service Account ได้');
  }

  cachedSaToken = {
    token: json.access_token,
    expiresAt: Date.now() + Number(json.expires_in || 3600) * 1000,
  };
  return cachedSaToken.token;
}

export async function shareDriveFileWithEmail(accessToken: string, fileId: string, email: string): Promise<void> {
  const clean = email.trim();
  if (!clean || !clean.includes('@')) return;
  try {
    await googleFetchJson(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'user',
          role: 'writer',
          emailAddress: clean,
        }),
      }
    );
  } catch {
    // ignore if already shared or restricted
  }
}

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function googleFetchJson<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('สิทธิ์เข้าถึง Google หมดอายุ กรุณากดเชื่อมต่อบัญชี Google ใหม่อีกครั้ง');
    }
    const errObj = parsed as { error?: { message?: string } };
    const message = errObj?.error?.message || `Google API error (${res.status})`;
    throw new Error(message);
  }
  return parsed as T;
}

// ============================================================================
// GOOGLE DRIVE v3 HELPERS
// ============================================================================
export async function verifyDriveFolder(
  accessToken: string,
  folderId: string
): Promise<{ id: string; name: string; webViewLink: string }> {
  const data = await googleFetchJson<{
    id: string;
    name: string;
    mimeType: string;
    webViewLink?: string;
    trashed?: boolean;
  }>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,webViewLink,trashed&supportsAllDrives=true`,
    accessToken
  );
  if (data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('โฟลเดอร์ Google Drive ที่ระบุไม่ถูกต้องหรืออยู่ในถังขยะ');
  }
  return {
    id: data.id,
    name: data.name,
    webViewLink: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`,
  };
}

export async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  parentId?: string,
  appProperties?: Record<string, string>
): Promise<{ id: string; name: string; webViewLink: string }> {
  const safeName = folderName.trim() || 'ระบบบริหารจัดการโครงการ';
  const parentClause = parentId ? ` and '${escapeDriveQuery(parentId)}' in parents` : '';
  const q = `name = '${escapeDriveQuery(safeName)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parentClause}`;
  const search = await googleFetchJson<{
    files?: { id: string; name: string; webViewLink?: string }[];
  }>(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,webViewLink)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    accessToken
  );
  const existing = search.files?.[0];
  if (existing) {
    return {
      id: existing.id,
      name: existing.name,
      webViewLink: existing.webViewLink || `https://drive.google.com/drive/folders/${existing.id}`,
    };
  }

  const created = await googleFetchJson<{ id: string; name: string; webViewLink?: string }>(
    'https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink&supportsAllDrives=true',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        name: safeName,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
        ...(appProperties ? { appProperties } : {}),
      }),
    }
  );
  return {
    id: created.id,
    name: created.name,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

export async function findExistingAppRootFolder(
  accessToken: string,
  preferredName?: string
): Promise<{ id: string; name: string; webViewLink: string } | null> {
  const queries = [
    `mimeType = 'application/vnd.google-apps.folder' and trashed = false and appProperties has { key='pmsAppRoot' and value='true' }`,
    ...(preferredName
      ? [`name = '${escapeDriveQuery(preferredName.trim())}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`]
      : []),
    `name contains 'ระบบบริหารจัดการโครงการ' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  ];

  for (const q of queries) {
    try {
      const search = await googleFetchJson<{
        files?: { id: string; name: string; webViewLink?: string }[];
      }>(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&fields=files(id,name,webViewLink)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`,
        accessToken
      );
      const match = search.files?.[0];
      if (match) {
        return {
          id: match.id,
          name: match.name,
          webViewLink: match.webViewLink || `https://drive.google.com/drive/folders/${match.id}`,
        };
      }
    } catch {
      // try next fallback query
    }
  }
  return null;
}

export async function ensureProjectDriveHierarchy(
  accessToken: string,
  rootFolderId: string,
  folderPath: string
): Promise<string> {
  const segments = folderPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  let currentParent = rootFolderId;
  for (const segment of segments) {
    const folder = await ensureDriveFolder(accessToken, segment, currentParent);
    currentParent = folder.id;
  }
  return currentParent;
}

export async function uploadFileToDrive(
  accessToken: string,
  parentFolderId: string,
  fileName: string,
  mimeType: string,
  buffer: Buffer
): Promise<{ id: string; webViewLink: string }> {
  const boundary = `pms_${crypto.randomBytes(12).toString('hex')}`;
  const metadata = JSON.stringify({
    name: fileName,
    parents: [parentFolderId],
  });

  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType || 'application/octet-stream'}\r\n\r\n`,
    'utf-8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, 'utf-8');
  const multipartBody = Buffer.concat([head, buffer, tail]);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
      signal: AbortSignal.timeout(45000),
    }
  );
  const json = (await res.json()) as { id?: string; webViewLink?: string; error?: { message?: string } };
  if (!res.ok || !json.id) {
    if (res.status === 401) {
      throw new Error('สิทธิ์เข้าถึง Google หมดอายุ กรุณากดเชื่อมต่อบัญชี Google ใหม่อีกครั้ง');
    }
    throw new Error(json?.error?.message || 'อัปโหลดไฟล์ไปยัง Google Drive ไม่สำเร็จ');
  }
  return {
    id: json.id,
    webViewLink: json.webViewLink || `https://drive.google.com/file/d/${json.id}/view`,
  };
}

export async function downloadFileFromDrive(accessToken: string, driveFileId: string): Promise<Buffer> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(30000),
    }
  );
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('สิทธิ์เข้าถึง Google หมดอายุ กรุณากดเชื่อมต่อบัญชี Google ใหม่อีกครั้ง');
    }
    throw new Error(`ไม่สามารถดึงไฟล์จาก Google Drive (${res.status})`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

export async function trashDriveFile(accessToken: string, driveFileId: string): Promise<void> {
  await googleFetchJson(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?supportsAllDrives=true`,
    accessToken,
    {
      method: 'PATCH',
      body: JSON.stringify({ trashed: true }),
    }
  );
}

// ============================================================================
// GOOGLE SHEETS v4 HELPERS
// ============================================================================
export async function verifySpreadsheet(
  accessToken: string,
  spreadsheetId: string
): Promise<{ spreadsheetId: string; title: string; spreadsheetUrl: string; sheetTitles: string[] }> {
  const meta = await googleFetchJson<{
    spreadsheetId: string;
    spreadsheetUrl?: string;
    properties?: { title?: string };
    sheets?: { properties?: { title?: string } }[];
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties.title`,
    accessToken
  );
  return {
    spreadsheetId: meta.spreadsheetId,
    title: meta.properties?.title || 'Google Sheet',
    spreadsheetUrl: meta.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${meta.spreadsheetId}/edit`,
    sheetTitles: (meta.sheets || []).map((s) => s.properties?.title || '').filter(Boolean),
  };
}

export async function createDatabaseSpreadsheet(
  accessToken: string,
  title: string,
  rootFolderId?: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  const created = await googleFetchJson<{
    spreadsheetId: string;
    spreadsheetUrl: string;
  }>('https://sheets.googleapis.com/v4/spreadsheets', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        title: title.trim() || 'ฐานข้อมูล_ระบบบริหารจัดการโครงการ',
        locale: 'th_TH',
      },
      sheets: SHEET_TABS.map((tabName) => ({
        properties: {
          title: tabName,
          gridProperties: {
            frozenRowCount: 1,
          },
        },
      })),
    }),
  });

  try {
    const moveQuery = new URLSearchParams({
      supportsAllDrives: 'true',
      fields: 'id',
    });
    if (rootFolderId) {
      const fileMeta = await googleFetchJson<{ parents?: string[] }>(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(created.spreadsheetId)}?fields=parents&supportsAllDrives=true`,
        accessToken
      );
      const removeParents = (fileMeta.parents || []).join(',');
      moveQuery.set('addParents', rootFolderId);
      if (removeParents) moveQuery.set('removeParents', removeParents);
    }
    await googleFetchJson(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(created.spreadsheetId)}?${moveQuery.toString()}`,
      accessToken,
      {
        method: 'PATCH',
        body: JSON.stringify({ appProperties: { pmsAppDb: 'true' } }),
      }
    );
  } catch {
    // keep spreadsheet even if moving parent or tagging fails
  }

  return {
    spreadsheetId: created.spreadsheetId,
    spreadsheetUrl: created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`,
  };
}

export async function findExistingAppSpreadsheet(
  accessToken: string,
  rootFolderId?: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string } | null> {
  const queries = [
    `mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false and appProperties has { key='pmsAppDb' and value='true' }`,
    ...(rootFolderId
      ? [`'${escapeDriveQuery(rootFolderId)}' in parents and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`]
      : []),
    `name contains 'ฐานข้อมูล_' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
  ];

  const seenIds = new Set<string>();
  const candidates: { id: string; name: string }[] = [];

  for (const q of queries) {
    try {
      const search = await googleFetchJson<{
        files?: { id: string; name: string }[];
      }>(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&fields=files(id,name)&pageSize=8&supportsAllDrives=true&includeItemsFromAllDrives=true`,
        accessToken
      );
      for (const f of search.files || []) {
        if (f.id && !seenIds.has(f.id)) {
          seenIds.add(f.id);
          candidates.push(f);
        }
      }
    } catch {
      // try next query
    }
  }

  let firstValidFallback: { spreadsheetId: string; spreadsheetUrl: string } | null = null;
  for (const cand of candidates.slice(0, 6)) {
    try {
      const meta = await verifySpreadsheet(accessToken, cand.id);
      const tabSet = new Set(meta.sheetTitles);
      if (!tabSet.has('Settings') || !tabSet.has('Projects')) continue;
      if (!firstValidFallback) {
        firstValidFallback = { spreadsheetId: meta.spreadsheetId, spreadsheetUrl: meta.spreadsheetUrl };
      }
      const info = await inspectSpreadsheetHasData(accessToken, cand.id);
      if (info.hasProjects || info.hasProjectStatuses || info.hasCustomSettings) {
        return { spreadsheetId: meta.spreadsheetId, spreadsheetUrl: meta.spreadsheetUrl };
      }
    } catch {
      // skip inaccessible candidate
    }
  }

  return firstValidFallback;
}

async function ensureMissingTabs(accessToken: string, spreadsheetId: string): Promise<void> {
  const meta = await verifySpreadsheet(accessToken, spreadsheetId);
  const existing = new Set(meta.sheetTitles);
  const missing = SHEET_TABS.filter((t) => !existing.has(t));
  if (missing.length === 0) return;

  await googleFetchJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: missing.map((title) => ({
          addSheet: {
            properties: {
              title,
              gridProperties: { frozenRowCount: 1 },
            },
          },
        })),
      }),
    }
  );
}

function cell(v: unknown): string | number | boolean {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

function encodeProjectStatusesBackup(items: ProjectStatusRecord[]): { count: number; chunks: string[] } {
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(items || []), 'utf-8')).toString('base64');
  const chunkSize = 35000;
  const chunks: string[] = [];
  for (let i = 0; i < compressed.length; i += chunkSize) {
    chunks.push(compressed.slice(i, i + chunkSize));
  }
  return { count: items.length, chunks };
}

function decodeProjectStatusesBackup(map: Map<string, { value: string; updatedAt: string }>): ProjectStatusRecord[] | undefined {
  const countRaw = map.get('projectStatusesBackupCount')?.value;
  const chunkCountRaw = map.get('projectStatusesBackupChunks')?.value;
  if (countRaw === undefined && chunkCountRaw === undefined) return undefined;

  const chunkCount = Number(chunkCountRaw || 0);
  if (!Number.isFinite(chunkCount) || chunkCount <= 0) {
    return Number(countRaw || 0) === 0 ? [] : undefined;
  }

  let base64 = '';
  for (let i = 0; i < chunkCount; i++) {
    const part = map.get(`projectStatusesBackup_${i}`)?.value || '';
    if (!part) return undefined;
    base64 += part;
  }
  if (!base64) return [];

  try {
    const jsonText = zlib.gunzipSync(Buffer.from(base64, 'base64')).toString('utf-8');
    const parsed = JSON.parse(jsonText);
    return Array.isArray(parsed) ? (parsed as ProjectStatusRecord[]) : undefined;
  } catch {
    return undefined;
  }
}

export function buildSyncableTables(db: SyncableDbView): Record<(typeof SHEET_TABS)[number], (string | number | boolean)[][]> {
  const backup = encodeProjectStatusesBackup(db.projectStatuses || []);
  const settingsRows: (string | number | boolean)[][] = [
    ['key', 'value', 'updatedAt'],
    ['systemName', cell(db.settings.systemName), cell(db.settings.updatedAt)],
    ['schoolName', cell(db.settings.schoolName), cell(db.settings.updatedAt)],
    ['address', cell(db.settings.address), cell(db.settings.updatedAt)],
    ['affiliation', cell(db.settings.affiliation), cell(db.settings.updatedAt)],
    ['logoUrl', cell(db.settings.logoUrl), cell(db.settings.updatedAt)],
    ['bannerUrl', cell(db.settings.bannerUrl), cell(db.settings.updatedAt)],
    ['executiveName', cell(db.settings.executiveName), cell(db.settings.updatedAt)],
    ['defaultFiscalYear', cell(db.settings.defaultFiscalYear), cell(db.settings.updatedAt)],
    ['footerText', cell(db.settings.footerText), cell(db.settings.updatedAt)],
    ['fiscalYears', cell(db.settings.fiscalYears), cell(db.settings.updatedAt)],
    ['budgetTypes', cell(db.settings.budgetTypes), cell(db.settings.updatedAt)],
    ['expenseCategories', cell(db.settings.expenseCategories), cell(db.settings.updatedAt)],
    ['projectStatuses', cell(db.settings.projectStatuses), cell(db.settings.updatedAt)],
    ['googleSheetId', cell(db.settings.googleSheetId), cell(db.settings.updatedAt)],
    ['googleDriveFolderId', cell(db.settings.googleDriveFolderId), cell(db.settings.updatedAt)],
    ['projectStatusSheetUrl', cell(db.settings.projectStatusSheetUrl), cell(db.settings.updatedAt)],
    ['projectStatusSheetSyncedAt', cell(db.settings.projectStatusSheetSyncedAt), cell(db.settings.updatedAt)],
    ['projectStatusesBackupCount', backup.count, cell(db.settings.updatedAt)],
    ['projectStatusesBackupChunks', backup.chunks.length, cell(db.settings.updatedAt)],
    ...backup.chunks.map((chunk, idx) => [`projectStatusesBackup_${idx}`, chunk, cell(db.settings.updatedAt)]),
  ];

  const usersRows: (string | number | boolean)[][] = [
    ['userId', 'username', 'fullName', 'position', 'departmentId', 'departmentName', 'role', 'status', 'createdAt', 'updatedAt'],
    ...db.users.map((u) => [
      cell(u.userId),
      cell(u.username),
      cell(u.fullName),
      cell(u.position),
      cell(u.departmentId),
      cell(u.departmentName),
      cell(u.role),
      cell(u.status),
      cell(u.createdAt),
      cell(u.updatedAt),
    ]),
  ];

  const departmentsRows: (string | number | boolean)[][] = [
    ['departmentId', 'name', 'description', 'status', 'createdAt', 'updatedAt'],
    ...db.departments.map((d) => [
      cell(d.departmentId),
      cell(d.name),
      cell(d.description),
      cell(d.status),
      cell(d.createdAt),
      cell(d.updatedAt),
    ]),
  ];

  const projectsRows: (string | number | boolean)[][] = [
    [
      'projectId',
      'projectCode',
      'name',
      'fiscalYear',
      'planName',
      'departmentId',
      'departmentName',
      'responsibleUserId',
      'responsibleName',
      'coResponsible',
      'rationale',
      'objectives',
      'quantitativeTarget',
      'qualitativeTarget',
      'targetGroup',
      'location',
      'startDate',
      'endDate',
      'budget',
      'budgetSource',
      'spentAmount',
      'remainingBudget',
      'kpi',
      'expectedOutcome',
      'status',
      'progressPercent',
      'approvalStatus',
      'reviewComment',
      'reviewedBy',
      'reviewedAt',
      'notes',
      'createdAt',
      'updatedAt',
    ],
    ...db.projects.map((p) => [
      cell(p.projectId),
      cell(p.projectCode),
      cell(p.name),
      cell(p.fiscalYear),
      cell(p.planName),
      cell(p.departmentId),
      cell(p.departmentName),
      cell(p.responsibleUserId),
      cell(p.responsibleName),
      cell(p.coResponsible),
      cell(p.rationale),
      cell(p.objectives),
      cell(p.quantitativeTarget),
      cell(p.qualitativeTarget),
      cell(p.targetGroup),
      cell(p.location),
      cell(p.startDate),
      cell(p.endDate),
      Number(p.budget || 0),
      cell(p.budgetSource),
      Number(p.spentAmount || 0),
      Number(p.remainingBudget || 0),
      cell(p.kpi),
      cell(p.expectedOutcome),
      cell(p.status),
      Number(p.progressPercent || 0),
      cell(p.approvalStatus),
      cell(p.reviewComment),
      cell(p.reviewedBy),
      cell(p.reviewedAt),
      cell(p.notes),
      cell(p.createdAt),
      cell(p.updatedAt),
    ]),
  ];

  const activitiesRows: (string | number | boolean)[][] = [
    [
      'activityId',
      'projectId',
      'activityCode',
      'name',
      'description',
      'responsibleName',
      'startDate',
      'endDate',
      'budget',
      'result',
      'progressPercent',
      'status',
      'notes',
      'createdAt',
      'updatedAt',
    ],
    ...db.activities.map((a) => [
      cell(a.activityId),
      cell(a.projectId),
      cell(a.activityCode),
      cell(a.name),
      cell(a.description),
      cell(a.responsibleName),
      cell(a.startDate),
      cell(a.endDate),
      Number(a.budget || 0),
      cell(a.result),
      Number(a.progressPercent || 0),
      cell(a.status),
      cell(a.notes),
      cell(a.createdAt),
      cell(a.updatedAt),
    ]),
  ];

  const expensesRows: (string | number | boolean)[][] = [
    [
      'expenseId',
      'projectId',
      'activityId',
      'itemNo',
      'date',
      'description',
      'category',
      'amount',
      'docNo',
      'requester',
      'status',
      'notes',
      'attachmentFileId',
      'createdAt',
      'createdBy',
    ],
    ...db.expenses.map((e) => [
      cell(e.expenseId),
      cell(e.projectId),
      cell(e.activityId),
      cell(e.itemNo),
      cell(e.date),
      cell(e.description),
      cell(e.category),
      Number(e.amount || 0),
      cell(e.docNo),
      cell(e.requester),
      cell(e.status),
      cell(e.notes),
      cell(e.attachmentFileId),
      cell(e.createdAt),
      cell(e.createdBy),
    ]),
  ];

  const progressRows: (string | number | boolean)[][] = [
    [
      'progressId',
      'projectId',
      'activityId',
      'activityName',
      'reportDate',
      'detail',
      'achievement',
      'problem',
      'solution',
      'progressPercent',
      'recordedBy',
      'recordedByName',
      'imageFileIds',
      'attachmentFileIds',
      'reviewComment',
      'createdAt',
    ],
    ...db.progress.map((pr) => [
      cell(pr.progressId),
      cell(pr.projectId),
      cell(pr.activityId),
      cell(pr.activityName),
      cell(pr.reportDate),
      cell(pr.detail),
      cell(pr.achievement),
      cell(pr.problem),
      cell(pr.solution),
      Number(pr.progressPercent || 0),
      cell(pr.recordedBy),
      cell(pr.recordedByName),
      cell((pr.imageFileIds || []).join(',')),
      cell((pr.attachmentFileIds || []).join(',')),
      cell(pr.reviewComment),
      cell(pr.createdAt),
    ]),
  ];

  const reportsRows: (string | number | boolean)[][] = [
    [
      'reportId',
      'projectId',
      'title',
      'docNumber',
      'summary',
      'kpiResult',
      'problems',
      'recommendations',
      'activityImageIds',
      'attachmentFileIds',
      'preparedBy',
      'approvedBy',
      'status',
      'createdAt',
      'updatedAt',
    ],
    ...db.reports.map((r) => [
      cell(r.reportId),
      cell(r.projectId),
      cell(r.title),
      cell(r.docNumber),
      cell(r.summary),
      cell(r.kpiResult),
      cell(r.problems),
      cell(r.recommendations),
      cell((r.activityImageIds || []).join(',')),
      cell((r.attachmentFileIds || []).join(',')),
      cell(r.preparedBy),
      cell(r.approvedBy),
      cell(r.status),
      cell(r.createdAt),
      cell(r.updatedAt),
    ]),
  ];

  const filesRows: (string | number | boolean)[][] = [
    [
      'fileId',
      'projectId',
      'departmentId',
      'fiscalYear',
      'folderPath',
      'originalName',
      'mimeType',
      'size',
      'category',
      'driveFileId',
      'driveWebViewLink',
      'uploadedBy',
      'uploadedByName',
      'createdAt',
    ],
    ...db.files.map((f) => [
      cell(f.fileId),
      cell(f.projectId),
      cell(f.departmentId),
      cell(f.fiscalYear),
      cell(f.folderPath),
      cell(f.originalName),
      cell(f.mimeType),
      Number(f.size || 0),
      cell(f.category),
      cell(f.driveFileId),
      cell(f.driveWebViewLink),
      cell(f.uploadedBy),
      cell(f.uploadedByName),
      cell(f.createdAt),
    ]),
  ];

  const logsRows: (string | number | boolean)[][] = [
    ['logId', 'timestamp', 'userId', 'username', 'userFullName', 'action', 'detail', 'recordId'],
    ...db.logs.slice(0, 1000).map((l) => [
      cell(l.logId),
      cell(l.timestamp),
      cell(l.userId),
      cell(l.username),
      cell(l.userFullName),
      cell(l.action),
      cell(l.detail),
      cell(l.recordId),
    ]),
  ];

  const projectStatusesRows: (string | number | boolean)[][] = [
    [
      'statusId',
      'itemOrder',
      'fiscalYear',
      'linkedProjectId',
      'planProjectActivity',
      'unit',
      'target',
      'budget',
      'implementingUnit',
      'q1',
      'q2',
      'q3',
      'q4',
      'approvalDate',
      'approvalStatus',
      'isLoan',
      'isProcurement',
      'isHiredOperation',
      'isActivityCompleted',
      'refundRemaining',
      'refundBudget',
      'recordedInBpm',
      'notes',
      'createdAt',
      'updatedAt',
      'createdBy',
      'updatedBy',
      'linkedActivityId',
      'subActivityName',
      'subActivitiesJson',
    ],
    ...(db.projectStatuses || []).map((ps) => [
      cell(ps.statusId),
      Number(ps.itemOrder || 0),
      cell(ps.fiscalYear),
      cell(ps.linkedProjectId),
      cell(ps.planProjectActivity),
      cell(ps.unit),
      cell(ps.target),
      Number(ps.budget || 0),
      cell(ps.implementingUnit),
      Boolean(ps.q1),
      Boolean(ps.q2),
      Boolean(ps.q3),
      Boolean(ps.q4),
      cell(ps.approvalDate),
      cell(ps.approvalStatus),
      Boolean(ps.isLoan),
      Boolean(ps.isProcurement),
      Boolean(ps.isHiredOperation),
      Boolean(ps.isActivityCompleted),
      Boolean(ps.refundRemaining),
      Boolean(ps.refundBudget),
      Boolean(ps.recordedInBpm),
      cell(ps.notes),
      cell(ps.createdAt),
      cell(ps.updatedAt),
      cell(ps.createdBy),
      cell(ps.updatedBy),
      cell(ps.linkedActivityId),
      cell(ps.subActivityName),
      cell(
        Array.isArray(ps.subActivities) && ps.subActivities.length > 0
          ? JSON.stringify(ps.subActivities)
          : ''
      ),
    ]),
  ];

  return {
    Settings: settingsRows,
    Users: usersRows,
    Departments: departmentsRows,
    Projects: projectsRows,
    Activities: activitiesRows,
    Expenses: expensesRows,
    Progress: progressRows,
    Reports: reportsRows,
    Files: filesRows,
    Logs: logsRows,
    ProjectStatuses: projectStatusesRows,
  };
}

export async function syncDatabaseToSheets(
  accessToken: string,
  spreadsheetId: string,
  db: SyncableDbView
): Promise<void> {
  await ensureMissingTabs(accessToken, spreadsheetId);
  const tables = buildSyncableTables(db);
  const dataRanges = SHEET_TABS.map((tab) => ({
    range: `${tab}!A1`,
    values: tables[tab],
  }));

  await googleFetchJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        ranges: SHEET_TABS.map((t) => `${t}!A:AZ`),
      }),
    }
  );

  await googleFetchJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: dataRanges,
      }),
    }
  );
}

interface BatchGetResponse {
  valueRanges?: {
    range?: string;
    values?: string[][];
  }[];
}

function splitCsvList(val: string | undefined): string[] {
  return String(val || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function rowsToObjects(rows: (string | number | boolean)[][] | undefined): Record<string, string>[] {
  if (!rows || rows.length < 2) return [];
  const headers = rows[0].map((h) => String(h || '').trim());
  const out: Record<string, string>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every((c) => String(c ?? '').trim() === '')) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      obj[key] = row[c] !== undefined && row[c] !== null ? String(row[c]) : '';
    }
    out.push(obj);
  }
  return out;
}

function normalizeSheetDate(val: string | undefined): string {
  const raw = String(val || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const slashMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const day = slashMatch[1].padStart(2, '0');
    const month = slashMatch[2].padStart(2, '0');
    let year = Number(slashMatch[3]);
    if (year >= 2400) year -= 543;
    return `${year}-${month}-${day}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw) || /GMT|UTC/i.test(raw)) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Bangkok',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(parsed);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    }
  }
  return raw;
}

export function parseSheetInspectRows(
  settingsRows: (string | number | boolean)[][] | undefined,
  projectsRows: (string | number | boolean)[][] | undefined,
  projectStatusesRows?: (string | number | boolean)[][] | undefined
): {
  hasProjects: boolean;
  projectCount: number;
  hasProjectStatuses: boolean;
  projectStatusCount: number;
  hasCustomSettings: boolean;
  sheetSchoolName: string;
  remoteUpdatedAt: string;
} {
  let sheetSchoolName = '';
  let hasCustomSettings = false;
  let projectCount = 0;
  let projectStatusCount = 0;
  let remoteUpdatedAt = '';

  const settingsObjs = rowsToObjects(settingsRows);
  if (settingsObjs.length > 0) {
    const map = new Map(settingsObjs.map((o) => [o.key, o.value]));
    sheetSchoolName = (map.get('schoolName') || '').trim();
    if (sheetSchoolName && sheetSchoolName !== 'โรงเรียนตัวอย่างราชการไทย') {
      hasCustomSettings = true;
    }
    if ((map.get('systemName') || '').trim() && map.get('systemName')!.trim() !== 'ระบบบริหารจัดการโครงการ') {
      hasCustomSettings = true;
    }
    const sysRow = settingsObjs.find((o) => o.key === 'systemName') || settingsObjs[0];
    remoteUpdatedAt = (sysRow?.updatedAt || '').trim();
  }

  const projectObjs = rowsToObjects(projectsRows);
  projectCount = projectObjs.filter((o) => (o.projectId || '').trim() || (o.name || '').trim()).length;

  const statusObjs = rowsToObjects(projectStatusesRows);
  projectStatusCount = statusObjs.filter(
    (o) => (o.statusId || '').trim() || (o.planProjectActivity || '').trim()
  ).length;

  if (projectStatusCount === 0 && settingsObjs.length > 0) {
    const settingsMap = new Map(settingsObjs.map((o) => [o.key, o.value]));
    const backupCount = Number(settingsMap.get('projectStatusesBackupCount') || 0);
    if (Number.isFinite(backupCount) && backupCount > 0) {
      projectStatusCount = backupCount;
    }
  }

  return {
    hasProjects: projectCount > 0,
    projectCount,
    hasProjectStatuses: projectStatusCount > 0,
    projectStatusCount,
    hasCustomSettings,
    sheetSchoolName,
    remoteUpdatedAt,
  };
}

export async function inspectSpreadsheetHasData(
  accessToken: string,
  spreadsheetId: string
): Promise<{
  hasProjects: boolean;
  projectCount: number;
  hasProjectStatuses: boolean;
  projectStatusCount: number;
  hasCustomSettings: boolean;
  sheetSchoolName: string;
  remoteUpdatedAt: string;
}> {
  const meta = await verifySpreadsheet(accessToken, spreadsheetId);
  const tabSet = new Set(meta.sheetTitles);
  const ranges: string[] = [];
  if (tabSet.has('Settings')) ranges.push('Settings!A1:C60');
  if (tabSet.has('Projects')) ranges.push('Projects!A1:C200');
  if (tabSet.has('ProjectStatuses')) ranges.push('ProjectStatuses!A1:E200');
  if (ranges.length === 0) {
    return {
      hasProjects: false,
      projectCount: 0,
      hasProjectStatuses: false,
      projectStatusCount: 0,
      hasCustomSettings: false,
      sheetSchoolName: '',
      remoteUpdatedAt: '',
    };
  }

  const query = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
  const res = await googleFetchJson<BatchGetResponse>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`,
    accessToken
  );

  let settingsRows: string[][] | undefined;
  let projectsRows: string[][] | undefined;
  let projectStatusesRows: string[][] | undefined;

  for (const vr of res.valueRanges || []) {
    const rangeName = (vr.range || '').replace(/^'+/, '');
    if (rangeName.startsWith('Settings')) settingsRows = vr.values;
    else if (rangeName.startsWith('Projects')) projectsRows = vr.values;
    else if (rangeName.startsWith('ProjectStatuses')) projectStatusesRows = vr.values;
  }

  return parseSheetInspectRows(settingsRows, projectsRows, projectStatusesRows);
}

export function parseTablesToDatabase(
  byTab: Map<string, (string | number | boolean)[][]>,
  fallbackSheetId = ''
): Partial<SyncableDbView> {
  const out: Partial<SyncableDbView> = {};

  if (byTab.has('Settings')) {
    const settingsObjs = rowsToObjects(byTab.get('Settings'));
    if (settingsObjs.length > 0) {
      const map = new Map<string, { value: string; updatedAt: string }>();
      for (const row of settingsObjs) {
        if (row.key) {
          map.set(row.key.trim(), { value: row.value || '', updatedAt: row.updatedAt || '' });
        }
      }
      const getVal = (k: string, fallback = '') => map.get(k)?.value ?? fallback;
      const updatedAt = map.get('systemName')?.updatedAt || map.get('schoolName')?.updatedAt || new Date().toISOString();
      out.settings = {
        systemName: getVal('systemName', 'ระบบบริหารจัดการโครงการ'),
        schoolName: getVal('schoolName', 'โรงเรียนตัวอย่างราชการไทย'),
        address: getVal('address', ''),
        affiliation: getVal('affiliation', ''),
        logoUrl: getVal('logoUrl', ''),
        bannerUrl: getVal('bannerUrl', ''),
        executiveName: getVal('executiveName', ''),
        defaultFiscalYear: getVal('defaultFiscalYear', '2569'),
        footerText: getVal('footerText', ''),
        fiscalYears: splitCsvList(getVal('fiscalYears')),
        budgetTypes: splitCsvList(getVal('budgetTypes')),
        expenseCategories: splitCsvList(getVal('expenseCategories')),
        projectStatuses: splitCsvList(getVal('projectStatuses')),
        googleSheetId: getVal('googleSheetId', fallbackSheetId) || fallbackSheetId,
        googleDriveFolderId: getVal('googleDriveFolderId', ''),
        projectStatusSheetUrl: getVal('projectStatusSheetUrl', ''),
        projectStatusSheetSyncedAt: getVal('projectStatusSheetSyncedAt', ''),
        updatedAt,
      };
    }
  }

  if (byTab.has('Departments')) {
    const rows = rowsToObjects(byTab.get('Departments')).filter((r) => r.departmentId);
    if (rows.length > 0) {
      out.departments = rows.map((r) => ({
        departmentId: r.departmentId,
        name: r.name || '-',
        description: r.description || '',
        status: r.status === 'inactive' ? 'inactive' : 'active',
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: r.updatedAt || new Date().toISOString(),
      }));
    }
  }

  if (byTab.has('Users')) {
    const rows = rowsToObjects(byTab.get('Users')).filter((r) => r.userId && r.username);
    if (rows.length > 0) {
      out.users = rows.map((r) => ({
        userId: r.userId,
        username: r.username,
        fullName: r.fullName || r.username,
        position: r.position || '',
        departmentId: r.departmentId || 'DEPT-04',
        departmentName: r.departmentName || '',
        role: (['user', 'head', 'admin'].includes(r.role) ? r.role : 'user') as UserRecord['role'],
        status: r.status === 'inactive' ? 'inactive' : 'active',
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: r.updatedAt || new Date().toISOString(),
      }));
    }
  }

  if (byTab.has('Projects')) {
    const rows = rowsToObjects(byTab.get('Projects')).filter((r) => r.projectId);
    out.projects = rows.map((r) => ({
      projectId: r.projectId,
      projectCode: r.projectCode || r.projectId,
      name: r.name || '',
      fiscalYear: r.fiscalYear || '2569',
      planName: r.planName || '',
      departmentId: r.departmentId || '',
      departmentName: r.departmentName || '',
      responsibleUserId: r.responsibleUserId || 'USR-ADMIN',
      responsibleName: r.responsibleName || '',
      coResponsible: r.coResponsible || '',
      rationale: r.rationale || '',
      objectives: r.objectives || '',
      quantitativeTarget: r.quantitativeTarget || '',
      qualitativeTarget: r.qualitativeTarget || '',
      targetGroup: r.targetGroup || '',
      location: r.location || '',
      startDate: r.startDate || '',
      endDate: r.endDate || '',
      budget: Number(r.budget || 0) || 0,
      budgetSource: r.budgetSource || '',
      kpi: r.kpi || '',
      expectedOutcome: r.expectedOutcome || '',
      status: r.status || 'กำลังดำเนินงาน',
      progressPercent: Number(r.progressPercent || 0) || 0,
      notes: r.notes || '',
      approvalStatus: (['ร่าง', 'รอตรวจสอบ', 'ผ่านการตรวจสอบ', 'ขอให้แก้ไข'].includes(r.approvalStatus)
        ? r.approvalStatus
        : 'รอตรวจสอบ') as ProjectRecord['approvalStatus'],
      reviewComment: r.reviewComment || '',
      reviewedBy: r.reviewedBy || '',
      reviewedAt: r.reviewedAt || '',
      createdAt: r.createdAt || new Date().toISOString(),
      updatedAt: r.updatedAt || new Date().toISOString(),
      createdBy: r.responsibleUserId || 'USR-ADMIN',
      updatedBy: r.responsibleUserId || 'USR-ADMIN',
    }));
  }

  if (byTab.has('Activities')) {
    const rows = rowsToObjects(byTab.get('Activities')).filter((r) => r.activityId);
    out.activities = rows.map((r) => ({
      activityId: r.activityId,
      projectId: r.projectId || '',
      activityCode: r.activityCode || '',
      name: r.name || '',
      description: r.description || '',
      responsibleName: r.responsibleName || '',
      startDate: r.startDate || '',
      endDate: r.endDate || '',
      budget: Number(r.budget || 0) || 0,
      result: r.result || '',
      progressPercent: Number(r.progressPercent || 0) || 0,
      status: r.status || 'กำลังดำเนินงาน',
      notes: r.notes || '',
      createdAt: r.createdAt || new Date().toISOString(),
      updatedAt: r.updatedAt || new Date().toISOString(),
    }));
  }

  if (byTab.has('Expenses')) {
    const rows = rowsToObjects(byTab.get('Expenses')).filter((r) => r.expenseId);
    out.expenses = rows.map((r) => ({
      expenseId: r.expenseId,
      projectId: r.projectId || '',
      activityId: r.activityId || '',
      itemNo: r.itemNo || '',
      date: r.date || '',
      description: r.description || '',
      category: r.category || '',
      amount: Number(r.amount || 0) || 0,
      docNo: r.docNo || '',
      requester: r.requester || '',
      status: (['รออนุมัติ', 'อนุมัติแล้ว', 'เบิกจ่ายแล้ว'].includes(r.status)
        ? r.status
        : 'เบิกจ่ายแล้ว') as ExpenseRecord['status'],
      notes: r.notes || '',
      attachmentFileId: r.attachmentFileId || '',
      createdAt: r.createdAt || new Date().toISOString(),
      createdBy: r.createdBy || '',
    }));
  }

  if (byTab.has('Progress')) {
    const rows = rowsToObjects(byTab.get('Progress')).filter((r) => r.progressId);
    out.progress = rows.map((r) => ({
      progressId: r.progressId,
      projectId: r.projectId || '',
      activityId: r.activityId || '',
      activityName: r.activityName || '',
      reportDate: r.reportDate || '',
      detail: r.detail || '',
      achievement: r.achievement || '',
      problem: r.problem || '',
      solution: r.solution || '',
      progressPercent: Number(r.progressPercent || 0) || 0,
      recordedBy: r.recordedBy || '',
      recordedByName: r.recordedByName || '',
      imageFileIds: splitCsvList(r.imageFileIds),
      attachmentFileIds: splitCsvList(r.attachmentFileIds),
      reviewComment: r.reviewComment || '',
      createdAt: r.createdAt || new Date().toISOString(),
    }));
  }

  if (byTab.has('Reports')) {
    const rows = rowsToObjects(byTab.get('Reports')).filter((r) => r.reportId);
    out.reports = rows.map((r) => ({
      reportId: r.reportId,
      projectId: r.projectId || '',
      title: r.title || '',
      docNumber: r.docNumber || '',
      summary: r.summary || '',
      kpiResult: r.kpiResult || '',
      problems: r.problems || '',
      recommendations: r.recommendations || '',
      activityImageIds: splitCsvList(r.activityImageIds),
      attachmentFileIds: splitCsvList(r.attachmentFileIds),
      preparedBy: r.preparedBy || '',
      approvedBy: r.approvedBy || '',
      status: (['ฉบับร่าง', 'เสนอรายงาน', 'อนุมัติแล้ว'].includes(r.status)
        ? r.status
        : 'ฉบับร่าง') as ReportRecord['status'],
      createdAt: r.createdAt || new Date().toISOString(),
      updatedAt: r.updatedAt || new Date().toISOString(),
    }));
  }

  if (byTab.has('Files')) {
    const rows = rowsToObjects(byTab.get('Files')).filter((r) => r.fileId);
    out.files = rows.map((r) => ({
      fileId: r.fileId,
      projectId: r.projectId || '',
      departmentId: r.departmentId || '',
      fiscalYear: r.fiscalYear || '',
      folderPath: r.folderPath || '',
      originalName: r.originalName || '',
      mimeType: r.mimeType || 'application/octet-stream',
      size: Number(r.size || 0) || 0,
      category: (['document', 'image', 'expense', 'progress', 'report', 'branding'].includes(r.category)
        ? r.category
        : 'document') as FileRecord['category'],
      uploadedBy: r.uploadedBy || '',
      uploadedByName: r.uploadedByName || '',
      driveFileId: r.driveFileId || '',
      driveWebViewLink: r.driveWebViewLink || '',
      createdAt: r.createdAt || new Date().toISOString(),
    }));
  }

  if (byTab.has('Logs')) {
    const rows = rowsToObjects(byTab.get('Logs')).filter((r) => r.logId);
    out.logs = rows.map((r) => ({
      logId: r.logId,
      timestamp: r.timestamp || new Date().toISOString(),
      userId: r.userId || '',
      username: r.username || '',
      userFullName: r.userFullName || '',
      action: r.action || '',
      detail: r.detail || '',
      recordId: r.recordId || '',
    }));
  }

  if (byTab.has('ProjectStatuses')) {
    const toBool = (val: string | undefined) => {
      const normalized = String(val || '').trim().toLowerCase();
      return ['true', '1', 'yes', 'ใช่', '✓', '✔', 'x'].includes(normalized);
    };
    const rows = rowsToObjects(byTab.get('ProjectStatuses')).filter(
      (r) => (r.statusId || '').trim() || (r.planProjectActivity || '').trim()
    );
    out.projectStatuses = rows.map((r, idx) => {
      let parsedSubs: ProjectStatusSubActivity[] = [];
      if (r.subActivitiesJson) {
        try {
          const parsed = JSON.parse(r.subActivitiesJson);
          if (Array.isArray(parsed)) parsedSubs = parsed as ProjectStatusSubActivity[];
        } catch {
          parsedSubs = [];
        }
      }
      return {
        statusId: (r.statusId || '').trim() || `PST-SHEET-${idx + 1}`,
        itemOrder: Number(r.itemOrder || idx + 1) || idx + 1,
        fiscalYear: r.fiscalYear || '2569',
        linkedProjectId: r.linkedProjectId || '',
        linkedActivityId: r.linkedActivityId || '',
        subActivityName: r.subActivityName || '',
        subActivities: parsedSubs,
        planProjectActivity: r.planProjectActivity || '',
        unit: r.unit || '',
        target: r.target || '',
        budget: Number(r.budget || 0) || 0,
        implementingUnit: r.implementingUnit || '',
        q1: toBool(r.q1),
        q2: toBool(r.q2),
        q3: toBool(r.q3),
        q4: toBool(r.q4),
        approvalDate: normalizeSheetDate(r.approvalDate),
        approvalStatus: (
          ['ยังไม่ขออนุมัติ', 'รออนุมัติ', 'อนุมัติแล้ว', 'ไม่อนุมัติ'].includes(r.approvalStatus)
            ? r.approvalStatus
            : 'ยังไม่ขออนุมัติ'
        ) as ProjectStatusApproval,
        isLoan: toBool(r.isLoan),
        isProcurement: toBool(r.isProcurement),
        isHiredOperation: toBool(r.isHiredOperation),
        isActivityCompleted: toBool(r.isActivityCompleted),
        refundRemaining: toBool(r.refundRemaining),
        refundBudget: toBool(r.refundBudget),
        recordedInBpm: toBool(r.recordedInBpm),
        notes: r.notes || '',
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: r.updatedAt || new Date().toISOString(),
        createdBy: r.createdBy || '',
        updatedBy: r.updatedBy || '',
      };
    });
  }

  if (byTab.has('Settings')) {
    const settingsObjs = rowsToObjects(byTab.get('Settings'));
    if (settingsObjs.length > 0) {
      const map = new Map<string, { value: string; updatedAt: string }>();
      for (const row of settingsObjs) {
        if (row.key) {
          map.set(row.key.trim(), { value: row.value || '', updatedAt: row.updatedAt || '' });
        }
      }
      const backupStatuses = decodeProjectStatusesBackup(map);
      if (backupStatuses && (!out.projectStatuses || out.projectStatuses.length === 0)) {
        out.projectStatuses = backupStatuses;
      }
    }
  }

  return out;
}

export async function readDatabaseFromSheets(
  accessToken: string,
  spreadsheetId: string
): Promise<Partial<SyncableDbView>> {
  const meta = await verifySpreadsheet(accessToken, spreadsheetId);
  const tabSet = new Set(meta.sheetTitles);
  const existingTabs = SHEET_TABS.filter((t) => tabSet.has(t));
  if (existingTabs.length === 0) {
    throw new Error('ไม่พบแท็บข้อมูลของระบบ (Settings, Projects ฯลฯ) ใน Google Sheet ที่เลือก');
  }

  const query = existingTabs.map((t) => `ranges=${encodeURIComponent(`${t}!A1:AZ2000`)}`).join('&');
  const res = await googleFetchJson<BatchGetResponse>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`,
    accessToken
  );

  const byTab = new Map<string, (string | number | boolean)[][]>();
  existingTabs.forEach((tab, idx) => {
    byTab.set(tab, res.valueRanges?.[idx]?.values || []);
  });

  return parseTablesToDatabase(byTab, spreadsheetId);
}

// ============================================================================
// GOOGLE APPS SCRIPT BRIDGE (Zero-Login Automatic Sheets & Drive Sync)
// ============================================================================
async function callAppsScript<T extends Record<string, unknown>>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T & { success: boolean; message?: string }> {
  const gasUrl = getAppsScriptUrl();
  if (!gasUrl) {
    throw new Error('ยังไม่ได้ตั้งค่า GOOGLE_APPS_SCRIPT_URL ในระบบ');
  }
  const secret = getAppsScriptSecret();
  const timeoutMs =
    action === 'downloadFile' || action === 'uploadFile'
      ? 60000
      : action === 'sync' || action === 'import'
        ? 45000
        : 30000;
  const res = await fetch(gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...(secret ? { secret } : {}), ...payload }),
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json: (T & { success?: boolean; message?: string }) | null = null;
  try {
    json = JSON.parse(text) as T & { success?: boolean; message?: string };
  } catch {
    throw new Error(`Google Apps Script ตอบกลับผิดปกติ (${res.status})`);
  }
  if (!res.ok || !json?.success) {
    throw new Error(json?.message || `Google Apps Script Error (${res.status})`);
  }
  return json as T & { success: boolean; message?: string };
}

export async function gasProvision(targetSheetId?: string, targetFolderId?: string): Promise<{
  sheetId: string;
  sheetUrl: string;
  folderId: string;
  folderUrl: string;
}> {
  const sheetId = (targetSheetId || process.env.SHEET_ID || DEFAULT_GOOGLE_SHEET_ID).trim();
  const folderId = (targetFolderId || process.env.FOLDER_ID || '').trim();
  return callAppsScript('provision', {
    ...(sheetId ? { sheetId } : {}),
    ...(folderId ? { folderId } : {}),
  });
}

export async function gasInspect(targetSheetId?: string, targetFolderId?: string): Promise<{
  sheetId: string;
  sheetUrl: string;
  folderId: string;
  folderUrl: string;
  hasProjects: boolean;
  projectCount: number;
  hasProjectStatuses: boolean;
  projectStatusCount: number;
  hasCustomSettings: boolean;
  sheetSchoolName: string;
  remoteUpdatedAt: string;
  appsScriptSupportsProjectStatuses: boolean;
}> {
  const sheetId = (targetSheetId || process.env.SHEET_ID || DEFAULT_GOOGLE_SHEET_ID).trim();
  const folderId = (targetFolderId || process.env.FOLDER_ID || '').trim();
  const res = await callAppsScript<{
    sheetId: string;
    sheetUrl: string;
    folderId: string;
    folderUrl: string;
    settingsRows?: (string | number | boolean)[][];
    projectsRows?: (string | number | boolean)[][];
    projectStatusesRows?: (string | number | boolean)[][];
  }>('inspect', {
    ...(sheetId ? { sheetId } : {}),
    ...(folderId ? { folderId } : {}),
  });
  const parsed = parseSheetInspectRows(res.settingsRows, res.projectsRows, res.projectStatusesRows);
  return {
    sheetId: res.sheetId,
    sheetUrl: res.sheetUrl,
    folderId: res.folderId,
    folderUrl: res.folderUrl,
    appsScriptSupportsProjectStatuses: Array.isArray(res.projectStatusesRows),
    ...parsed,
  };
}

export async function gasSync(db: SyncableDbView): Promise<{
  sheetId: string;
  sheetUrl: string;
  folderId: string;
  folderUrl: string;
}> {
  const sheetId = (db.settings.googleSheetId || process.env.SHEET_ID || DEFAULT_GOOGLE_SHEET_ID).trim();
  const folderId = (db.settings.googleDriveFolderId || process.env.FOLDER_ID || '').trim();
  return callAppsScript('sync', {
    ...(sheetId ? { sheetId } : {}),
    ...(folderId ? { folderId } : {}),
    tables: buildSyncableTables(db),
  });
}

export async function gasImport(targetSheetId?: string, targetFolderId?: string): Promise<{
  sheetId: string;
  sheetUrl: string;
  folderId: string;
  folderUrl: string;
  data: Partial<SyncableDbView>;
}> {
  const sheetId = (targetSheetId || process.env.SHEET_ID || DEFAULT_GOOGLE_SHEET_ID).trim();
  const folderId = (targetFolderId || process.env.FOLDER_ID || '').trim();
  const res = await callAppsScript<{
    sheetId: string;
    sheetUrl: string;
    folderId: string;
    folderUrl: string;
    tables: Record<string, (string | number | boolean)[][]>;
  }>('import', {
    ...(sheetId ? { sheetId } : {}),
    ...(folderId ? { folderId } : {}),
  });
  const byTab = new Map<string, (string | number | boolean)[][]>(Object.entries(res.tables || {}));
  return {
    sheetId: res.sheetId,
    sheetUrl: res.sheetUrl,
    folderId: res.folderId,
    folderUrl: res.folderUrl,
    data: parseTablesToDatabase(byTab, res.sheetId),
  };
}

export async function gasUploadFile(
  folderPath: string,
  fileName: string,
  mimeType: string,
  buffer: Buffer
): Promise<{ id: string; webViewLink: string; folderId: string }> {
  const res = await callAppsScript<{
    driveFileId: string;
    driveWebViewLink: string;
    driveFolderId: string;
  }>('uploadFile', {
    folderPath,
    fileName,
    mimeType,
    base64: buffer.toString('base64'),
  });
  return {
    id: res.driveFileId,
    webViewLink: res.driveWebViewLink,
    folderId: res.driveFolderId,
  };
}

export async function gasDownloadFile(driveFileId: string): Promise<Buffer> {
  const res = await callAppsScript<{ base64: string }>('downloadFile', { driveFileId });
  return Buffer.from(res.base64 || '', 'base64');
}

export async function gasTrashFile(driveFileId: string): Promise<void> {
  await callAppsScript('trashFile', { driveFileId });
}


