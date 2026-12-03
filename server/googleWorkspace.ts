import crypto from 'node:crypto';
import type {
  ActivityRecord,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  LogRecord,
  ProgressRecord,
  ProjectRecord,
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
] as const;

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
      if (info.hasProjects || info.hasCustomSettings) {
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

export async function syncDatabaseToSheets(
  accessToken: string,
  spreadsheetId: string,
  db: SyncableDbView
): Promise<void> {
  await ensureMissingTabs(accessToken, spreadsheetId);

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
  ];

  const usersRows = [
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

  const departmentsRows = [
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

  const projectsRows = [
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

  const activitiesRows = [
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

  const expensesRows = [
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

  const progressRows = [
    [
      'progressId',
      'projectId',
      'reportDate',
      'detail',
      'achievement',
      'problem',
      'solution',
      'progressPercent',
      'recordedBy',
      'recordedByName',
      'reviewComment',
      'createdAt',
    ],
    ...db.progress.map((pr) => [
      cell(pr.progressId),
      cell(pr.projectId),
      cell(pr.reportDate),
      cell(pr.detail),
      cell(pr.achievement),
      cell(pr.problem),
      cell(pr.solution),
      Number(pr.progressPercent || 0),
      cell(pr.recordedBy),
      cell(pr.recordedByName),
      cell(pr.reviewComment),
      cell(pr.createdAt),
    ]),
  ];

  const reportsRows = [
    [
      'reportId',
      'projectId',
      'title',
      'docNumber',
      'summary',
      'kpiResult',
      'problems',
      'recommendations',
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
      cell(r.preparedBy),
      cell(r.approvedBy),
      cell(r.status),
      cell(r.createdAt),
      cell(r.updatedAt),
    ]),
  ];

  const filesRows = [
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

  const logsRows = [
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

  const dataRanges: { range: string; values: (string | number | boolean)[][] }[] = [
    { range: 'Settings!A1', values: settingsRows },
    { range: 'Users!A1', values: usersRows },
    { range: 'Departments!A1', values: departmentsRows },
    { range: 'Projects!A1', values: projectsRows },
    { range: 'Activities!A1', values: activitiesRows },
    { range: 'Expenses!A1', values: expensesRows },
    { range: 'Progress!A1', values: progressRows },
    { range: 'Reports!A1', values: reportsRows },
    { range: 'Files!A1', values: filesRows },
    { range: 'Logs!A1', values: logsRows },
  ];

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

function rowsToObjects(rows: string[][] | undefined): Record<string, string>[] {
  if (!rows || rows.length < 2) return [];
  const headers = rows[0].map((h) => String(h || '').trim());
  const out: Record<string, string>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every((c) => String(c || '').trim() === '')) continue;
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

export async function inspectSpreadsheetHasData(
  accessToken: string,
  spreadsheetId: string
): Promise<{
  hasProjects: boolean;
  projectCount: number;
  hasCustomSettings: boolean;
  sheetSchoolName: string;
}> {
  const meta = await verifySpreadsheet(accessToken, spreadsheetId);
  const tabSet = new Set(meta.sheetTitles);
  const ranges: string[] = [];
  if (tabSet.has('Settings')) ranges.push('Settings!A1:C25');
  if (tabSet.has('Projects')) ranges.push('Projects!A1:C200');
  if (ranges.length === 0) {
    return { hasProjects: false, projectCount: 0, hasCustomSettings: false, sheetSchoolName: '' };
  }

  const query = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
  const res = await googleFetchJson<BatchGetResponse>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`,
    accessToken
  );

  let sheetSchoolName = '';
  let hasCustomSettings = false;
  let projectCount = 0;

  for (const vr of res.valueRanges || []) {
    const rangeName = vr.range || '';
    if (rangeName.startsWith('Settings')) {
      const objs = rowsToObjects(vr.values);
      const map = new Map(objs.map((o) => [o.key, o.value]));
      sheetSchoolName = (map.get('schoolName') || '').trim();
      if (sheetSchoolName && sheetSchoolName !== 'โรงเรียนตัวอย่างราชการไทย') {
        hasCustomSettings = true;
      }
      if ((map.get('systemName') || '').trim() && map.get('systemName')!.trim() !== 'ระบบบริหารจัดการโครงการ') {
        hasCustomSettings = true;
      }
    } else if (rangeName.startsWith('Projects')) {
      const objs = rowsToObjects(vr.values);
      projectCount = objs.filter((o) => (o.projectId || '').trim() || (o.name || '').trim()).length;
    }
  }

  return {
    hasProjects: projectCount > 0,
    projectCount,
    hasCustomSettings,
    sheetSchoolName,
  };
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

  const byTab = new Map<string, string[][]>();
  existingTabs.forEach((tab, idx) => {
    byTab.set(tab, res.valueRanges?.[idx]?.values || []);
  });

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
        googleSheetId: getVal('googleSheetId', spreadsheetId) || spreadsheetId,
        googleDriveFolderId: getVal('googleDriveFolderId', ''),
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
      reportDate: r.reportDate || '',
      detail: r.detail || '',
      achievement: r.achievement || '',
      problem: r.problem || '',
      solution: r.solution || '',
      progressPercent: Number(r.progressPercent || 0) || 0,
      recordedBy: r.recordedBy || '',
      recordedByName: r.recordedByName || '',
      imageFileIds: [],
      attachmentFileIds: [],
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
      activityImageIds: [],
      attachmentFileIds: [],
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

  return out;
}

