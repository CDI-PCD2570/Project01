import type {
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
} from '../src/types.ts';

export interface ParsedGoogleSheetLocation {
  sheetId: string;
  gid: string;
  canonicalUrl: string;
  candidateCsvUrls: string[];
}

export function parseGoogleSheetLocation(rawInput: string): ParsedGoogleSheetLocation {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('กรุณาวางลิงก์ Google Sheet ก่อนเชื่อมต่อ');
  }

  // Allow bare Google Sheet ID
  if (/^[a-zA-Z0-9_-]{20,}$/.test(trimmed)) {
    return {
      sheetId: trimmed,
      gid: '',
      canonicalUrl: `https://docs.google.com/spreadsheets/d/${trimmed}/edit`,
      candidateCsvUrls: [
        `https://docs.google.com/spreadsheets/d/${trimmed}/export?format=csv`,
        `https://docs.google.com/spreadsheets/d/${trimmed}/gviz/tq?tqx=out:csv`,
      ],
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('รูปแบบลิงก์ Google Sheet ไม่ถูกต้อง กรุณาวางลิงก์เต็มจาก https://docs.google.com/spreadsheets/...');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('ลิงก์ Google Sheet ต้องขึ้นต้นด้วย https://');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'docs.google.com' && host !== 'spreadsheets.google.com') {
    throw new Error('กรุณาวางลิงก์จาก Google Sheets (docs.google.com/spreadsheets/...) เท่านั้น');
  }

  // Extract gid from ?gid=... or #gid=...
  let gid = parsed.searchParams.get('gid') || '';
  if (!gid && parsed.hash) {
    const hashMatch = parsed.hash.match(/gid=(\d+)/);
    if (hashMatch) gid = hashMatch[1];
  }

  // Published to web link: /spreadsheets/d/e/2PACX-.../pub...
  const pubMatch = parsed.pathname.match(/\/spreadsheets\/d\/(e\/[a-zA-Z0-9_-]+)/);
  if (pubMatch) {
    const pubPath = pubMatch[1];
    const gidQs = gid ? `&gid=${encodeURIComponent(gid)}&single=true` : '';
    const csvUrl = `https://docs.google.com/spreadsheets/d/${pubPath}/pub?output=csv${gidQs}`;
    return {
      sheetId: '',
      gid,
      canonicalUrl: trimmed,
      candidateCsvUrls: [csvUrl],
    };
  }

  const idMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (!idMatch) {
    throw new Error('ไม่พบรหัส Google Sheet (Spreadsheet ID) ในลิงก์ที่ระบุ');
  }

  const sheetId = idMatch[1];
  const gidParam = gid ? `&gid=${encodeURIComponent(gid)}` : '';
  const canonicalUrl = gid
    ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${gid}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/edit`;

  const candidates = [
    `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv${gidParam}`,
    `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv${gidParam}`,
  ];
  if (parsed.searchParams.get('output') === 'csv' || parsed.searchParams.get('format') === 'csv') {
    candidates.unshift(trimmed);
  }

  return {
    sheetId,
    gid,
    canonicalUrl,
    candidateCsvUrls: Array.from(new Set(candidates)),
  };
}

function isLikelyHtmlLoginOrError(text: string): boolean {
  const sample = text.trim().slice(0, 600).toLowerCase();
  return (
    sample.startsWith('<!doctype') ||
    sample.startsWith('<html') ||
    sample.includes('accounts.google.com') ||
    sample.includes('servicelogin')
  );
}

function csvCellEscape(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function fetchSheetCsvViaServiceAccount(
  sheetId: string,
  gid: string,
  accessToken: string
): Promise<string | null> {
  if (!sheetId || !accessToken) return null;
  try {
    const metaResp = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=sheets(properties(sheetId,title))`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!metaResp.ok) return null;
    const meta = (await metaResp.json()) as {
      sheets?: { properties?: { sheetId?: number; title?: string } }[];
    };
    const sheets = meta.sheets || [];
    if (sheets.length === 0) return null;
    const target =
      (gid ? sheets.find((s) => String(s.properties?.sheetId ?? '') === String(gid)) : undefined) ||
      sheets[0];
    const title = target?.properties?.title;
    if (!title) return null;

    const valResp = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`'${title}'!A1:AZ500`)}?valueRenderOption=FORMATTED_VALUE`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!valResp.ok) return null;
    const valJson = (await valResp.json()) as { values?: unknown[][] };
    const rows = valJson.values || [];
    if (rows.length === 0) return null;
    return rows.map((row) => row.map(csvCellEscape).join(',')).join('\n');
  } catch {
    return null;
  }
}

export async function fetchCsvFromGoogleSheetUrl(
  rawUrl: string,
  serviceAccountToken?: string
): Promise<{ csvText: string; location: ParsedGoogleSheetLocation }> {
  const location = parseGoogleSheetLocation(rawUrl);

  for (const candidateUrl of location.candidateCsvUrls) {
    try {
      const resp = await fetch(candidateUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ProjectStatusSync/1.0)',
          Accept: 'text/csv,text/plain,*/*',
        },
        signal: AbortSignal.timeout(20000),
      });
      if (!resp.ok) continue;
      const text = await resp.text();
      if (!text.trim() || isLikelyHtmlLoginOrError(text)) {
        continue;
      }
      return { csvText: text, location };
    } catch {
      // try next candidate
    }
  }

  if (serviceAccountToken && location.sheetId) {
    const saCsv = await fetchSheetCsvViaServiceAccount(
      location.sheetId,
      location.gid,
      serviceAccountToken
    );
    if (saCsv && saCsv.trim()) {
      return { csvText: saCsv, location };
    }
  }

  throw new Error(
    'ไม่สามารถดึงข้อมูลจากลิงก์ Google Sheet นี้ได้ กรุณาตรวจสอบว่าได้ตั้งค่าการแชร์เป็น "ทุกคนที่มีลิงก์สามารถดูได้" (Anyone with the link) หรือ "เผยแพร่ไปยังเว็บ (CSV)" แล้ว'
  );
}

export function parseCsvRows(input: string): string[][] {
  const cleanInput = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleanInput.length; i++) {
    const ch = cleanInput[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanInput[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (cleanInput[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function cleanSingleLine(val: string | undefined): string {
  return String(val || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function parseBudgetNumber(val: string | undefined): number {
  const cleaned = String(val || '')
    .replace(/[,฿\sบาท]/g, '')
    .trim();
  if (!cleaned || cleaned === '-') return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function parseBooleanCell(val: string | undefined): boolean {
  const norm = String(val || '').trim().toLowerCase();
  return ['true', '1', 'yes', 'ใช่', '✓', '✔', 'x'].includes(norm);
}

function hasQuarterActivity(slice: string[]): boolean {
  return slice.some((cell) => {
    const t = String(cell || '').trim();
    return Boolean(t && t !== '-' && t !== '0' && t !== '0.00');
  });
}

function parseApprovalStatusCell(
  val: string | undefined,
  fallback: ProjectStatusApproval = 'ยังไม่ขออนุมัติ'
): { status: ProjectStatusApproval; explicit: boolean } {
  const t = cleanSingleLine(val);
  if (!t) return { status: fallback, explicit: false };
  if (t.includes('ไม่อนุมัติ') || t.includes('ยังไม่อนุมัติ')) {
    if (t.includes('ยังไม่ขอ')) return { status: 'ยังไม่ขออนุมัติ', explicit: true };
    return { status: 'ไม่อนุมัติ', explicit: true };
  }
  if (t.includes('อนุมัติแล้ว') || t.includes('อนุมัติดำเนินงานแล้ว')) {
    return { status: 'อนุมัติแล้ว', explicit: true };
  }
  if (t.includes('รออนุมัติ') || t.includes('อยู่ระหว่างขอ')) {
    return { status: 'รออนุมัติ', explicit: true };
  }
  if (t.includes('ยังไม่ขอ')) {
    return { status: 'ยังไม่ขออนุมัติ', explicit: true };
  }
  return { status: fallback, explicit: false };
}

function parseDateCellToIso(val: string | undefined): string {
  const t = cleanSingleLine(val);
  if (!t || t === '-') return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) return '';
  const day = Number(m[1]);
  const month = Number(m[2]);
  let year = Number(m[3]);
  if (year < 100) year = 2500 + year - 543;
  else if (year >= 2400) year -= 543;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function makeStableSubId(parentIdx: number, subIdx: number, name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return `SUB-GS-${parentIdx}-${subIdx}-${hash.toString(36).slice(0, 6)}`;
}

function makeStableStatusId(order: number, title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  return `PST-GS-${order}-${hash.toString(36).slice(0, 8)}`;
}

export function parseProjectStatusCsv(
  csvText: string,
  options: { fiscalYear: string; actorUserId?: string }
): { records: ProjectStatusRecord[]; subActivityCount: number } {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    throw new Error('ไม่พบข้อมูลใน Google Sheet หรือไฟล์ CSV');
  }

  const now = new Date().toISOString();
  const actor = options.actorUserId || 'GOOGLE-SHEET-IMPORT';
  const defaultFy = (options.fiscalYear || '2570').replace(/^พ\.ศ\.\s*/i, '').trim() || '2570';

  const row0 = rows[0].map((c) => cleanSingleLine(c));
  const isAppCsv =
    row0.includes('แผนงานงบประมาณ/ผลผลิต/โครงการ/กิจกรรม') &&
    row0.includes('ปีงบประมาณ') &&
    row0.includes('ลำดับ');

  if (isAppCsv) {
    return parseAppExportCsv(rows, defaultFy, actor, now);
  }

  // Locate header row containing "แผนงานงบประมาณ"
  let headerIdx = rows.findIndex((r) => cleanSingleLine(r[0]).includes('แผนงานงบประมาณ'));
  if (headerIdx === -1) headerIdx = 0;
  const h0 = (rows[headerIdx] || []).map((c) => cleanSingleLine(c));

  const findCol = (needle: string, fallback: number) => {
    const exact = h0.findIndex((c, idx) => idx > 0 && c === needle);
    if (exact >= 0) return exact;
    const partial = h0.findIndex((c, idx) => idx > 0 && c.includes(needle));
    return partial >= 0 ? partial : fallback;
  };

  const colTitle = 0;
  const colUnit = findCol('หน่วยนับ', 3);
  const colTarget = findCol('เป้าหมาย', 4);
  const colBudget = findCol('งบประมาณ', 5);
  const colQ1 = findCol('ไตรมาสที่ 1', 6);
  const colQ2 = findCol('ไตรมาสที่ 2', 10);
  const colQ3 = findCol('ไตรมาสที่ 3', 14);
  const colQ4 = findCol('ไตรมาสที่ 4', 18);
  const colImpl = findCol('หน่วยดำเนินการ', 22);
  const colStatus = findCol('สถานะ', 23);
  const colLoan = findCol('ยืมเงิน', 25);
  const colProc = findCol('จัดซื้อ/จัดจ้าง', 26);
  const colHired = findCol('จ้างดำเนินงาน', 27);
  const colDone = findCol('ดำเนินกิจกรรมแล้ว', 28);
  const colRefund = findCol('คืนเงิน', 29);
  const colBpm = findCol('BPM', 31);
  const colNotes = findCol('หมายเหตุ', 32);

  // Skip sub-header rows ("เป้าหมาย/งบประมาณ/ต.ค./...")
  let dataStart = headerIdx + 1;
  while (
    dataStart < rows.length &&
    dataStart <= headerIdx + 4 &&
    !cleanSingleLine(rows[dataStart][colTitle])
  ) {
    dataStart += 1;
  }

  const records: ProjectStatusRecord[] = [];
  let currentParent: ProjectStatusRecord | null = null;
  let currentParentExplicitApproval = false;
  let currentSection = '';
  let subActivityCount = 0;

  const finalizeParent = (parent: ProjectStatusRecord | null, explicitApproval: boolean) => {
    if (!parent) return;
    const subs = parent.subActivities || [];
    if (subs.length > 0) {
      if (parent.budget === 0) {
        parent.budget = subs.reduce((sum, s) => sum + Number(s.budget || 0), 0);
      }
      if (!parent.q1 && !parent.q2 && !parent.q3 && !parent.q4) {
        parent.q1 = subs.some((s) => s.q1);
        parent.q2 = subs.some((s) => s.q2);
        parent.q3 = subs.some((s) => s.q3);
        parent.q4 = subs.some((s) => s.q4);
      }
      if (!parent.implementingUnit) {
        const units = Array.from(new Set(subs.map((s) => s.implementingUnit).filter(Boolean)));
        parent.implementingUnit = units.join(', ');
      }
      if (!explicitApproval) {
        if (subs.every((s) => s.approvalStatus === 'อนุมัติแล้ว')) {
          parent.approvalStatus = 'อนุมัติแล้ว';
        } else if (subs.some((s) => s.approvalStatus === 'อนุมัติแล้ว' || s.approvalStatus === 'รออนุมัติ')) {
          parent.approvalStatus = 'รออนุมัติ';
        }
      }
      if (!parent.isActivityCompleted && subs.every((s) => s.isCompleted)) {
        parent.isActivityCompleted = true;
      }
    }
  };

  for (let i = dataStart; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.every((c) => !cleanSingleLine(c))) continue;

    const rawTitle = cleanSingleLine(r[colTitle]);
    if (!rawTitle) continue;

    const subMatch = rawTitle.match(/^(\d+)\.(\d+)\.?\s*(.+)$/);
    const mainMatch = !subMatch ? rawTitle.match(/^(\d+)\.?\s+(.+)$/) : null;

    // Detect section divider row (e.g. "งบฝึกอบรม" with no other data columns)
    const hasDataCols = r.slice(1).some((c) => cleanSingleLine(c) !== '');
    if (!subMatch && !mainMatch && !hasDataCols) {
      currentSection = rawTitle;
      continue;
    }

    const unit = cleanSingleLine(r[colUnit]);
    const target = cleanSingleLine(r[colTarget]);
    const budget = parseBudgetNumber(r[colBudget]);
    const q1 = hasQuarterActivity(r.slice(colQ1, colQ2));
    const q2 = hasQuarterActivity(r.slice(colQ2, colQ3));
    const q3 = hasQuarterActivity(r.slice(colQ3, colQ4));
    const q4 = hasQuarterActivity(r.slice(colQ4, colImpl));
    const implementingUnit = cleanSingleLine(r[colImpl]);
    const approvalDate = parseDateCellToIso(r[colStatus]);
    const { status: approvalStatus, explicit: explicitApproval } = parseApprovalStatusCell(
      r[colStatus + 1]
    );
    const isLoan = parseBooleanCell(r[colLoan]);
    const isProcurement = parseBooleanCell(r[colProc]);
    const isHiredOperation = parseBooleanCell(r[colHired]);
    const isActivityCompleted = parseBooleanCell(r[colDone]);
    const refundRemaining = parseBooleanCell(r[colRefund]);
    const refundBudget = parseBooleanCell(r[colRefund + 1]);
    const recordedInBpm = parseBooleanCell(r[colBpm]);
    const notes = cleanSingleLine(r[colNotes]);

    if (subMatch && currentParent) {
      const subName = cleanSingleLine(subMatch[3]);
      const subIdx = (currentParent.subActivities || []).length + 1;
      const sub: ProjectStatusSubActivity = {
        subActivityId: makeStableSubId(currentParent.itemOrder, subIdx, subName),
        linkedActivityId: '',
        name: subName,
        unit: unit || 'กิจกรรม',
        target: target || '1',
        budget,
        implementingUnit: implementingUnit || currentParent.implementingUnit || '',
        q1,
        q2,
        q3,
        q4,
        approvalStatus: explicitApproval ? approvalStatus : currentParent.approvalStatus,
        isCompleted: isActivityCompleted,
        recordedInBpm,
        notes,
      };
      if (!currentParent.subActivities) currentParent.subActivities = [];
      currentParent.subActivities.push(sub);
      subActivityCount += 1;
      continue;
    }

    finalizeParent(currentParent, currentParentExplicitApproval);

    const nextOrder = records.length + 1;
    const strippedTitle = mainMatch ? cleanSingleLine(mainMatch[2]) : rawTitle;
    const finalTitle =
      currentSection && !strippedTitle.startsWith(`[${currentSection}]`)
        ? `[${currentSection}] ${strippedTitle}`
        : strippedTitle;

    const parentRecord: ProjectStatusRecord = {
      statusId: makeStableStatusId(nextOrder, finalTitle),
      itemOrder: nextOrder,
      fiscalYear: defaultFy,
      linkedProjectId: '',
      linkedActivityId: '',
      subActivityName: '',
      subActivities: [],
      planProjectActivity: finalTitle,
      unit,
      target,
      budget,
      implementingUnit,
      q1,
      q2,
      q3,
      q4,
      approvalDate,
      approvalStatus,
      isLoan,
      isProcurement,
      isHiredOperation,
      isActivityCompleted,
      refundRemaining,
      refundBudget,
      recordedInBpm,
      notes,
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      updatedBy: actor,
    };
    records.push(parentRecord);
    currentParent = parentRecord;
    currentParentExplicitApproval = explicitApproval;
  }

  finalizeParent(currentParent, currentParentExplicitApproval);

  if (records.length === 0) {
    throw new Error('ไม่พบรายการโครงการในชีตที่เลือก');
  }

  return { records, subActivityCount };
}

function parseAppExportCsv(
  rows: string[][],
  defaultFy: string,
  actor: string,
  now: string
): { records: ProjectStatusRecord[]; subActivityCount: number } {
  const headers = rows[0].map((c) => cleanSingleLine(c));
  const idxOf = (name: string, fallback: number) => {
    const i = headers.findIndex((h) => h.includes(name));
    return i >= 0 ? i : fallback;
  };
  const cOrder = idxOf('ลำดับ', 0);
  const cFy = idxOf('ปีงบประมาณ', 1);
  const cTitle = idxOf('แผนงานงบประมาณ', 2);
  const cUnit = idxOf('หน่วยนับ', 3);
  const cTarget = idxOf('เป้าหมาย', 4);
  const cBudget = idxOf('งบประมาณ', 5);
  const cQ1 = idxOf('ไตรมาสที่ 1', 6);
  const cQ2 = idxOf('ไตรมาสที่ 2', 7);
  const cQ3 = idxOf('ไตรมาสที่ 3', 8);
  const cQ4 = idxOf('ไตรมาสที่ 4', 9);
  const cImpl = idxOf('หน่วยดำเนินการ', 10);
  const cDate = idxOf('วัน เดือน ปี', 11);
  const cAppr = idxOf('อนุมัติ/ยังไม่อนุมัติ', 12);
  const cLoan = idxOf('ยืมเงิน', 13);
  const cProc = idxOf('จัดซื้อ', 14);
  const cHired = idxOf('จ้างดำเนินงาน', 15);
  const cDone = idxOf('ดำเนินกิจกรรมแล้ว', 16);
  const cRem = idxOf('เหลือจ่าย', 17);
  const cRefBud = idxOf('คืนเงิน-งบประมาณ', 18);
  const cBpm = idxOf('BPM', 19);
  const cNotes = idxOf('หมายเหตุ', 20);

  const records: ProjectStatusRecord[] = [];
  let currentParent: ProjectStatusRecord | null = null;
  let subActivityCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.every((c) => !cleanSingleLine(c))) continue;
    const rawOrder = cleanSingleLine(r[cOrder]);
    const rawTitle = cleanSingleLine(r[cTitle]);
    if (!rawTitle) continue;

    const isSub = rawOrder.includes('.') || rawTitle.startsWith('↳') || rawTitle.includes('[กิจกรรมย่อย]');
    if (isSub && currentParent) {
      const subName = rawTitle.replace(/^↳\s*/, '').replace(/^\[กิจกรรมย่อย\]\s*/, '').trim();
      const subIdx = (currentParent.subActivities || []).length + 1;
      const sub: ProjectStatusSubActivity = {
        subActivityId: makeStableSubId(currentParent.itemOrder, subIdx, subName),
        linkedActivityId: '',
        name: subName,
        unit: cleanSingleLine(r[cUnit]) || 'กิจกรรม',
        target: cleanSingleLine(r[cTarget]) || '1',
        budget: parseBudgetNumber(r[cBudget]),
        implementingUnit: cleanSingleLine(r[cImpl]),
        q1: parseBooleanCell(r[cQ1]),
        q2: parseBooleanCell(r[cQ2]),
        q3: parseBooleanCell(r[cQ3]),
        q4: parseBooleanCell(r[cQ4]),
        approvalStatus: parseApprovalStatusCell(r[cAppr]).status,
        isCompleted: parseBooleanCell(r[cDone]),
        recordedInBpm: parseBooleanCell(r[cBpm]),
        notes: cleanSingleLine(r[cNotes]),
      };
      if (!currentParent.subActivities) currentParent.subActivities = [];
      currentParent.subActivities.push(sub);
      subActivityCount += 1;
      continue;
    }

    const orderNum = Number(rawOrder) || records.length + 1;
    const rec: ProjectStatusRecord = {
      statusId: makeStableStatusId(orderNum, rawTitle),
      itemOrder: orderNum,
      fiscalYear: cleanSingleLine(r[cFy]) || defaultFy,
      linkedProjectId: '',
      linkedActivityId: '',
      subActivityName: '',
      subActivities: [],
      planProjectActivity: rawTitle,
      unit: cleanSingleLine(r[cUnit]),
      target: cleanSingleLine(r[cTarget]),
      budget: parseBudgetNumber(r[cBudget]),
      implementingUnit: cleanSingleLine(r[cImpl]),
      q1: parseBooleanCell(r[cQ1]),
      q2: parseBooleanCell(r[cQ2]),
      q3: parseBooleanCell(r[cQ3]),
      q4: parseBooleanCell(r[cQ4]),
      approvalDate: parseDateCellToIso(r[cDate]),
      approvalStatus: parseApprovalStatusCell(r[cAppr]).status,
      isLoan: parseBooleanCell(r[cLoan]),
      isProcurement: parseBooleanCell(r[cProc]),
      isHiredOperation: parseBooleanCell(r[cHired]),
      isActivityCompleted: parseBooleanCell(r[cDone]),
      refundRemaining: parseBooleanCell(r[cRem]),
      refundBudget: parseBooleanCell(r[cRefBud]),
      recordedInBpm: parseBooleanCell(r[cBpm]),
      notes: cleanSingleLine(r[cNotes]),
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      updatedBy: actor,
    };
    records.push(rec);
    currentParent = rec;
  }

  return { records, subActivityCount };
}
