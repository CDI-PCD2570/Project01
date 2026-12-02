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
  parentId?: string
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
      }),
    }
  );
  return {
    id: created.id,
    name: created.name,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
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

  if (rootFolderId) {
    try {
      const fileMeta = await googleFetchJson<{ parents?: string[] }>(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(created.spreadsheetId)}?fields=parents&supportsAllDrives=true`,
        accessToken
      );
      const removeParents = (fileMeta.parents || []).join(',');
      const moveQuery = new URLSearchParams({
        addParents: rootFolderId,
        supportsAllDrives: 'true',
        fields: 'id',
      });
      if (removeParents) moveQuery.set('removeParents', removeParents);
      await googleFetchJson(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(created.spreadsheetId)}?${moveQuery.toString()}`,
        accessToken,
        { method: 'PATCH', body: JSON.stringify({}) }
      );
    } catch {
      // keep spreadsheet even if moving parent fails
    }
  }

  return {
    spreadsheetId: created.spreadsheetId,
    spreadsheetUrl: created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`,
  };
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
