import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  Edit3,
  ExternalLink,
  FolderSync,
  Link2,
  ListTree,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  apiFetch,
  formatCurrency,
  formatNumber,
  formatThaiDate,
  formatThaiDateTime,
  getCachedApiData,
  patchStartupSnapshot,
  setCachedApiData,
  triggerBlobDownload,
} from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import { RESPONSIBLE_GROUPS } from '../types';
import type {
  ActivityRecord,
  DepartmentRecord,
  ProjectRecord,
  ProjectStatusApproval,
  ProjectStatusRecord,
  ProjectStatusSubActivity,
  PublicSettings,
} from '../types';
import {
  ExternalStatusUpdateModal,
  type ExternalUpdateTargetSelection,
} from './ExternalStatusUpdateModal';
import { ConfirmationModal, Modal, SkeletonCards, SkeletonTable, TransparentLogo } from './UiKit';

const APPROVAL_OPTIONS: ProjectStatusApproval[] = [
  'ยังไม่ขออนุมัติ',
  'รออนุมัติ',
  'อนุมัติแล้ว',
  'ไม่อนุมัติ',
];

function formatBudgetDisplay(amount: number | undefined | null): string {
  const n = Number(amount || 0);
  if (Math.abs(n - Math.round(n)) < 0.005) {
    return formatNumber(Math.round(n));
  }
  return formatCurrency(n);
}

function getApprovalStyle(status: ProjectStatusApproval): string {
  switch (status) {
    case 'อนุมัติแล้ว':
      return 'bg-[#1E7E62] text-white border-[#17644E]';
    case 'รออนุมัติ':
      return 'bg-[#D97706] text-white border-[#B45309]';
    case 'ไม่อนุมัติ':
      return 'bg-[#475569] text-white border-[#334155]';
    case 'ยังไม่ขออนุมัติ':
    default:
      return 'bg-[#B91C1C] text-white border-[#991B1B]';
  }
}

function sanitizeCsvCell(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

interface SubActivityFormRow {
  subActivityId: string;
  linkedActivityId: string;
  name: string;
  unit: string;
  target: string;
  budget: string;
  implementingUnit: string;
  q1: boolean;
  q2: boolean;
  q3: boolean;
  q4: boolean;
  approvalDate: string;
  approvalStatus: ProjectStatusApproval;
  isLoan: boolean;
  isProcurement: boolean;
  isHiredOperation: boolean;
  isCompleted: boolean;
  refundRemaining: boolean;
  refundBudget: boolean;
  recordedInBpm: boolean;
  notes: string;
}

function getQuarterCoverageFromDatesClient(startDate: string, endDate: string): {
  q1: boolean;
  q2: boolean;
  q3: boolean;
  q4: boolean;
} {
  if (!startDate && !endDate) return { q1: false, q2: false, q3: false, q4: false };
  const s = new Date(startDate || endDate);
  const e = new Date(endDate || startDate);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return { q1: false, q2: false, q3: false, q4: false };
  }
  const startMs = Math.min(s.getTime(), e.getTime()) + 7 * 3600 * 1000;
  const endMs = Math.max(s.getTime(), e.getTime()) + 7 * 3600 * 1000;
  const startBkk = new Date(startMs);
  const endBkk = new Date(endMs);
  const res = { q1: false, q2: false, q3: false, q4: false };
  const cursor = new Date(Date.UTC(startBkk.getUTCFullYear(), startBkk.getUTCMonth(), 1));
  const limit = new Date(Date.UTC(endBkk.getUTCFullYear(), endBkk.getUTCMonth(), 1));
  let guard = 0;
  while (cursor.getTime() <= limit.getTime() && guard < 48) {
    const m = cursor.getUTCMonth();
    if (m >= 9) res.q1 = true;
    else if (m <= 2) res.q2 = true;
    else if (m <= 5) res.q3 = true;
    else res.q4 = true;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    guard += 1;
  }
  return res;
}

function mapSubActivityToFormRow(sub: ProjectStatusSubActivity): SubActivityFormRow {
  return {
    subActivityId: sub.subActivityId || `SUB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    linkedActivityId: sub.linkedActivityId || '',
    name: sub.name || '',
    unit: sub.unit || 'กิจกรรม',
    target: sub.target || '1',
    budget: String(sub.budget ?? 0),
    implementingUnit: sub.implementingUnit || '',
    q1: Boolean(sub.q1),
    q2: Boolean(sub.q2),
    q3: Boolean(sub.q3),
    q4: Boolean(sub.q4),
    approvalDate: sub.approvalDate || '',
    approvalStatus: sub.approvalStatus || 'ยังไม่ขออนุมัติ',
    isLoan: Boolean(sub.isLoan),
    isProcurement: Boolean(sub.isProcurement),
    isHiredOperation: Boolean(sub.isHiredOperation),
    isCompleted: Boolean(sub.isCompleted),
    refundRemaining: Boolean(sub.refundRemaining),
    refundBudget: Boolean(sub.refundBudget),
    recordedInBpm: Boolean(sub.recordedInBpm),
    notes: sub.notes || '',
  };
}

function mapRegistryActivityToFormRow(act: ActivityRecord): SubActivityFormRow {
  const q = getQuarterCoverageFromDatesClient(act.startDate, act.endDate);
  return {
    subActivityId: `SUB-${act.activityId}`,
    linkedActivityId: act.activityId,
    name: act.name || '',
    unit: 'กิจกรรม',
    target: '1',
    budget: String(Number(act.budget || 0)),
    implementingUnit: act.responsibleName || '',
    q1: q.q1,
    q2: q.q2,
    q3: q.q3,
    q4: q.q4,
    approvalDate: '',
    approvalStatus: 'ยังไม่ขออนุมัติ',
    isLoan: false,
    isProcurement: false,
    isHiredOperation: false,
    isCompleted: act.status === 'เสร็จสิ้น' || Number(act.progressPercent || 0) >= 100,
    refundRemaining: false,
    refundBudget: false,
    recordedInBpm: false,
    notes: act.notes || act.description || '',
  };
}

interface StatusFormState {
  itemOrder: string;
  fiscalYear: string;
  linkedProjectId: string;
  planProjectActivity: string;
  unit: string;
  target: string;
  budget: string;
  implementingUnit: string;
  q1: boolean;
  q2: boolean;
  q3: boolean;
  q4: boolean;
  approvalDate: string;
  approvalStatus: ProjectStatusApproval;
  isLoan: boolean;
  isProcurement: boolean;
  isHiredOperation: boolean;
  isActivityCompleted: boolean;
  refundRemaining: boolean;
  refundBudget: boolean;
  recordedInBpm: boolean;
  notes: string;
  subActivities: SubActivityFormRow[];
}

export function ProjectStatusView({
  settings,
  departments,
  isUnlocked = false,
  onRequireUnlock,
  notify,
}: {
  settings: PublicSettings;
  departments: DepartmentRecord[];
  isUnlocked?: boolean;
  onRequireUnlock?: (onUnlocked?: () => void) => boolean;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  void isUnlocked;

  const runProtected = (fn: () => void) => {
    if (onRequireUnlock) {
      onRequireUnlock(fn);
    } else {
      fn();
    }
  };

  const cachedStatuses = getCachedApiData<ProjectStatusRecord[]>('/api/project-statuses');
  const [items, setItems] = useState<ProjectStatusRecord[]>(() => cachedStatuses ?? []);
  const [loading, setLoading] = useState(() => !cachedStatuses);

  // Filters
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filterFiscalYear, setFilterFiscalYear] = useState('');
  const [filterQuarter, setFilterQuarter] = useState<'' | 'Q1' | 'Q2' | 'Q3' | 'Q4'>('');
  const [filterUnit, setFilterUnit] = useState('');
  const [filterApproval, setFilterApproval] = useState<'' | ProjectStatusApproval>('');
  const [filterBpm, setFilterBpm] = useState<'' | 'recorded' | 'pending'>('');

  // Form / Modals / Busy states
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ProjectStatusRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectStatusRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [savingIds, setSavingIds] = useState<Record<string, boolean>>({});
  const [showSubActivities, setShowSubActivities] = useState(true);
  const [collapsedSubIds, setCollapsedSubIds] = useState<Record<string, boolean>>({});
  const [externalModalOpen, setExternalModalOpen] = useState(false);
  const [externalTarget, setExternalTarget] = useState<ExternalUpdateTargetSelection | null>(null);

  // Google Sheet Link Connection
  const [sheetLinkInput, setSheetLinkInput] = useState(() => settings.projectStatusSheetUrl || '');
  const [sheetSyncedAt, setSheetSyncedAt] = useState(() => settings.projectStatusSheetSyncedAt || '');
  const [sheetImportMode, setSheetImportMode] = useState<'merge' | 'replace'>('merge');
  const [sheetFiscalYear, setSheetFiscalYear] = useState(
    () => (settings.defaultFiscalYear || '2570').replace(/^พ\.ศ\.\s*/i, '').trim() || '2570'
  );
  const [connectingSheet, setConnectingSheet] = useState(false);

  useEffect(() => {
    if (settings.projectStatusSheetUrl !== undefined) {
      setSheetLinkInput((prev) => prev || settings.projectStatusSheetUrl || '');
    }
    if (settings.projectStatusSheetSyncedAt !== undefined) {
      setSheetSyncedAt(settings.projectStatusSheetSyncedAt || '');
    }
  }, [settings.projectStatusSheetUrl, settings.projectStatusSheetSyncedAt]);

  const cachedProjects = getCachedApiData<ProjectRecord[]>('/api/projects');
  const cachedActivities = getCachedApiData<ActivityRecord[]>('/api/activities');
  const [registryProjects, setRegistryProjects] = useState<ProjectRecord[]>(() => cachedProjects ?? []);
  const [registryActivities, setRegistryActivities] = useState<ActivityRecord[]>(() => cachedActivities ?? []);

  const unitSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const g of RESPONSIBLE_GROUPS) set.add(g);
    for (const d of departments) {
      if (d.name) set.add(d.name);
    }
    for (const item of items) {
      if (item.implementingUnit) set.add(item.implementingUnit);
    }
    return Array.from(set);
  }, [departments, items]);

  const fiscalYearOptions = useMemo(() => {
    const set = new Set<string>(settings.fiscalYears || []);
    if (settings.defaultFiscalYear) set.add(settings.defaultFiscalYear);
    for (const item of items) {
      if (item.fiscalYear) set.add(item.fiscalYear);
    }
    return Array.from(set).sort();
  }, [settings.fiscalYears, settings.defaultFiscalYear, items]);

  const buildInitialForm = (): StatusFormState => ({
    itemOrder: String(items.reduce((m, r) => Math.max(m, Number(r.itemOrder || 0)), 0) + 1),
    fiscalYear: filterFiscalYear || settings.defaultFiscalYear || '2569',
    linkedProjectId: '',
    planProjectActivity: '',
    unit: 'รุ่น/คน/วัน',
    target: '',
    budget: '0',
    implementingUnit: unitSuggestions[0] || '',
    q1: false,
    q2: false,
    q3: false,
    q4: false,
    approvalDate: '',
    approvalStatus: 'ยังไม่ขออนุมัติ',
    isLoan: false,
    isProcurement: false,
    isHiredOperation: false,
    isActivityCompleted: false,
    refundRemaining: false,
    refundBudget: false,
    recordedInBpm: false,
    notes: '',
    subActivities: [],
  });

  const [form, setForm] = useState<StatusFormState>(buildInitialForm);

  const loadRegistryData = async () => {
    try {
      const [pRes, aRes] = await Promise.all([
        apiFetch<ProjectRecord[]>('/api/projects'),
        apiFetch<ActivityRecord[]>('/api/activities'),
      ]);
      if (pRes.success && pRes.data) {
        setRegistryProjects(pRes.data);
        setCachedApiData('/api/projects', pRes.data);
      }
      if (aRes.success && aRes.data) {
        setRegistryActivities(aRes.data);
        setCachedApiData('/api/activities', aRes.data);
      }
    } catch {
      // non-fatal helper data
    }
  };

  const loadStatuses = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<ProjectStatusRecord[]>('/api/project-statuses');
      if (res.success && res.data) {
        setItems(res.data);
      } else if (!silent) {
        notify('error', 'โหลดข้อมูลไม่สำเร็จ', res.message);
      }
    } catch {
      if (!silent) notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถโหลดข้อมูลสถานะโครงการได้');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const cached = getCachedApiData<ProjectStatusRecord[]>('/api/project-statuses');
    void loadStatuses(Boolean(cached));
    void loadRegistryData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRealtimeRefresh(() => {
    void loadStatuses(true);
    void loadRegistryData();
  });

  const filteredItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (filterFiscalYear && item.fiscalYear !== filterFiscalYear) return false;
      if (filterQuarter === 'Q1' && !item.q1) return false;
      if (filterQuarter === 'Q2' && !item.q2) return false;
      if (filterQuarter === 'Q3' && !item.q3) return false;
      if (filterQuarter === 'Q4' && !item.q4) return false;
      if (filterUnit && item.implementingUnit !== filterUnit) return false;
      if (filterApproval && item.approvalStatus !== filterApproval) return false;
      if (filterBpm === 'recorded' && !item.recordedInBpm) return false;
      if (filterBpm === 'pending' && item.recordedInBpm) return false;
      if (q) {
        const subText = (item.subActivities || [])
          .map((s) => `${s.name} ${s.implementingUnit || ''} ${s.notes || ''}`)
          .join(' ');
        const hay = `${item.planProjectActivity} ${item.unit} ${item.target} ${item.implementingUnit} ${item.notes} ${subText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, deferredSearch, filterFiscalYear, filterQuarter, filterUnit, filterApproval, filterBpm]);

  const metrics = useMemo(() => {
    let totalBudget = 0;
    let approvedCount = 0;
    let pendingApprovalCount = 0;
    let notRequestedCount = 0;
    let rejectedCount = 0;
    let q1Count = 0;
    let q2Count = 0;
    let q3Count = 0;
    let q4Count = 0;
    let loanCount = 0;
    let procurementCount = 0;
    let hiredCount = 0;
    let completedCount = 0;
    let refundRemainingCount = 0;
    let refundBudgetCount = 0;
    let bpmCount = 0;
    let totalSubActivities = 0;
    let completedSubActivities = 0;

    for (const r of filteredItems) {
      totalBudget += Number(r.budget || 0);
      if (r.approvalStatus === 'อนุมัติแล้ว') approvedCount += 1;
      else if (r.approvalStatus === 'รออนุมัติ') pendingApprovalCount += 1;
      else if (r.approvalStatus === 'ไม่อนุมัติ') rejectedCount += 1;
      else notRequestedCount += 1;

      if (r.q1) q1Count += 1;
      if (r.q2) q2Count += 1;
      if (r.q3) q3Count += 1;
      if (r.q4) q4Count += 1;
      if (r.isLoan) loanCount += 1;
      if (r.isProcurement) procurementCount += 1;
      if (r.isHiredOperation) hiredCount += 1;
      if (r.isActivityCompleted) completedCount += 1;
      if (r.refundRemaining) refundRemainingCount += 1;
      if (r.refundBudget) refundBudgetCount += 1;
      if (r.recordedInBpm) bpmCount += 1;

      if (Array.isArray(r.subActivities)) {
        totalSubActivities += r.subActivities.length;
        for (const sub of r.subActivities) {
          if (sub.isCompleted) completedSubActivities += 1;
        }
      }
    }

    return {
      totalItems: filteredItems.length,
      totalBudget,
      approvedCount,
      pendingApprovalCount,
      notRequestedCount,
      rejectedCount,
      q1Count,
      q2Count,
      q3Count,
      q4Count,
      loanCount,
      procurementCount,
      hiredCount,
      completedCount,
      refundRemainingCount,
      refundBudgetCount,
      bpmCount,
      totalSubActivities,
      completedSubActivities,
    };
  }, [filteredItems]);

  const unitSummaryRows = useMemo(() => {
    const map = new Map<
      string,
      {
        unitName: string;
        count: number;
        budget: number;
        approved: number;
        completed: number;
        bpm: number;
      }
    >();
    for (const r of filteredItems) {
      const key = r.implementingUnit.trim() || 'ไม่ระบุหน่วยดำเนินการ';
      const cur = map.get(key) || {
        unitName: key,
        count: 0,
        budget: 0,
        approved: 0,
        completed: 0,
        bpm: 0,
      };
      cur.count += 1;
      cur.budget += Number(r.budget || 0);
      if (r.approvalStatus === 'อนุมัติแล้ว') cur.approved += 1;
      if (r.isActivityCompleted) cur.completed += 1;
      if (r.recordedInBpm) cur.bpm += 1;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.budget - a.budget);
  }, [filteredItems]);

  const hasActiveFilters = Boolean(
    search || filterFiscalYear || filterQuarter || filterUnit || filterApproval || filterBpm
  );

  const resetFilters = () => {
    setSearch('');
    setFilterFiscalYear('');
    setFilterQuarter('');
    setFilterUnit('');
    setFilterApproval('');
    setFilterBpm('');
  };

  const openCreateModal = () => {
    runProtected(() => {
      setEditingItem(null);
      setForm(buildInitialForm());
      setFormOpen(true);
    });
  };

  const openEditModal = (item: ProjectStatusRecord) => {
    runProtected(() => {
      setEditingItem(item);
      setForm({
        itemOrder: String(item.itemOrder ?? 1),
        fiscalYear: item.fiscalYear || settings.defaultFiscalYear || '2569',
        linkedProjectId: item.linkedProjectId || '',
        planProjectActivity: item.planProjectActivity,
        unit: item.unit,
        target: item.target,
        budget: String(item.budget ?? 0),
        implementingUnit: item.implementingUnit,
        q1: Boolean(item.q1),
        q2: Boolean(item.q2),
        q3: Boolean(item.q3),
        q4: Boolean(item.q4),
        approvalDate: item.approvalDate || '',
        approvalStatus: item.approvalStatus || 'ยังไม่ขออนุมัติ',
        isLoan: Boolean(item.isLoan),
        isProcurement: Boolean(item.isProcurement),
        isHiredOperation: Boolean(item.isHiredOperation),
        isActivityCompleted: Boolean(item.isActivityCompleted),
        refundRemaining: Boolean(item.refundRemaining),
        refundBudget: Boolean(item.refundBudget),
        recordedInBpm: Boolean(item.recordedInBpm),
        notes: item.notes || '',
        subActivities: Array.isArray(item.subActivities)
          ? item.subActivities.map(mapSubActivityToFormRow)
          : [],
      });
      setFormOpen(true);
    });
  };

  const handleSelectRegistryProject = (projectId: string) => {
    if (!projectId) {
      setForm((f) => ({ ...f, linkedProjectId: '' }));
      return;
    }
    const proj = registryProjects.find((p) => p.projectId === projectId);
    if (!proj) return;
    const quarters = getQuarterCoverageFromDatesClient(proj.startDate, proj.endDate);
    const mappedApproval: ProjectStatusApproval =
      proj.approvalStatus === 'ผ่านการตรวจสอบ'
        ? 'อนุมัติแล้ว'
        : proj.approvalStatus === 'ขอให้แก้ไข'
          ? 'ไม่อนุมัติ'
          : proj.approvalStatus === 'รอตรวจสอบ'
            ? 'รออนุมัติ'
            : 'ยังไม่ขออนุมัติ';
    const matchingActs = registryActivities
      .filter((a) => a.projectId === proj.projectId)
      .sort((a, b) => (a.startDate || a.createdAt || '').localeCompare(b.startDate || b.createdAt || ''));

    setForm((f) => ({
      ...f,
      linkedProjectId: proj.projectId,
      fiscalYear: proj.fiscalYear || f.fiscalYear,
      planProjectActivity: proj.planName ? `${proj.planName} / ${proj.name}` : proj.name,
      unit: proj.targetGroup ? 'คน/โครงการ' : 'โครงการ',
      target: proj.quantitativeTarget || f.target || '1',
      budget: String(Number(proj.budget || 0)),
      implementingUnit: proj.responsibleName || proj.departmentName || f.implementingUnit,
      q1: quarters.q1,
      q2: quarters.q2,
      q3: quarters.q3,
      q4: quarters.q4,
      approvalDate: proj.reviewedAt ? proj.reviewedAt.slice(0, 10) : f.approvalDate,
      approvalStatus: mappedApproval,
      isActivityCompleted: proj.status === 'เสร็จสิ้น' || Number(proj.progressPercent || 0) >= 100,
      notes: proj.notes || f.notes,
      subActivities: matchingActs.length > 0 ? matchingActs.map(mapRegistryActivityToFormRow) : f.subActivities,
    }));
  };

  const handlePullSubActivitiesFromRegistry = () => {
    if (!form.linkedProjectId) return;
    const matchingActs = registryActivities
      .filter((a) => a.projectId === form.linkedProjectId)
      .sort((a, b) => (a.startDate || a.createdAt || '').localeCompare(b.startDate || b.createdAt || ''));
    if (matchingActs.length === 0) {
      notify('info', 'ไม่พบกิจกรรมย่อย', 'โครงการนี้ยังไม่มีรายกิจกรรมย่อยในทะเบียนโครงการ');
      return;
    }
    setForm((f) => {
      const existingLinkedIds = new Set(
        f.subActivities.map((s) => s.linkedActivityId).filter(Boolean)
      );
      const existingNames = new Set(f.subActivities.map((s) => s.name.trim()));
      const additions = matchingActs
        .filter((a) => !existingLinkedIds.has(a.activityId) && !existingNames.has((a.name || '').trim()))
        .map(mapRegistryActivityToFormRow);
      if (additions.length === 0) {
        notify('info', 'กิจกรรมย่อยครบแล้ว', 'ดึงรายกิจกรรมย่อยทั้งหมดของโครงการนี้เข้ามาแล้ว');
        return f;
      }
      notify('success', 'ดึงรายกิจกรรมย่อยสำเร็จ', `เพิ่ม ${additions.length} กิจกรรมย่อยในแบบฟอร์มแล้ว`);
      return { ...f, subActivities: [...f.subActivities, ...additions] };
    });
  };

  const handleAddBlankSubActivity = () => {
    setForm((f) => ({
      ...f,
      subActivities: [
        ...f.subActivities,
        {
          subActivityId: `SUB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          linkedActivityId: '',
          name: '',
          unit: f.unit || 'กิจกรรม',
          target: '1',
          budget: '0',
          implementingUnit: f.implementingUnit || '',
          q1: f.q1,
          q2: f.q2,
          q3: f.q3,
          q4: f.q4,
          approvalDate: '',
          approvalStatus: f.approvalStatus,
          isLoan: false,
          isProcurement: false,
          isHiredOperation: false,
          isCompleted: false,
          refundRemaining: false,
          refundBudget: false,
          recordedInBpm: false,
          notes: '',
        },
      ],
    }));
  };

  const handleUpdateSubActivityForm = (
    subActivityId: string,
    patch: Partial<SubActivityFormRow>
  ) => {
    setForm((f) => ({
      ...f,
      subActivities: f.subActivities.map((s) =>
        s.subActivityId === subActivityId ? { ...s, ...patch } : s
      ),
    }));
  };

  const handleRemoveSubActivityForm = (subActivityId: string) => {
    setForm((f) => ({
      ...f,
      subActivities: f.subActivities.filter((s) => s.subActivityId !== subActivityId),
    }));
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const budgetNum = Number(form.budget);
    const orderNum = Number(form.itemOrder);
    if (!form.planProjectActivity.trim()) {
      notify('warning', 'กรุณากรอกชื่อรายการ', 'ระบุแผนงานงบประมาณ / ผลผลิต / โครงการ / กิจกรรม');
      return;
    }
    if (Number.isNaN(budgetNum) || budgetNum < 0) {
      notify('warning', 'งบประมาณไม่ถูกต้อง', 'งบประมาณต้องเป็นตัวเลขที่มากกว่าหรือเท่ากับ 0');
      return;
    }
    if (Number.isNaN(orderNum) || orderNum < 0) {
      notify('warning', 'ลำดับไม่ถูกต้อง', 'กรุณาระบุลำดับรายการเป็นตัวเลข');
      return;
    }

    const sanitizedSubActivities: ProjectStatusSubActivity[] = [];
    for (const sub of form.subActivities) {
      const subName = sub.name.trim();
      const subBudget = Number(sub.budget || 0);
      if (!subName) {
        if (subBudget > 0 || sub.notes.trim()) {
          notify('warning', 'กรุณากรอกชื่อกิจกรรมย่อย', 'มีรายการกิจกรรมย่อยที่ยังไม่ได้ระบุชื่อ');
          return;
        }
        continue;
      }
      if (Number.isNaN(subBudget) || subBudget < 0) {
        notify('warning', 'งบประมาณกิจกรรมย่อยไม่ถูกต้อง', `งบประมาณของ "${subName}" ต้องไม่ติดลบ`);
        return;
      }
      sanitizedSubActivities.push({
        subActivityId: sub.subActivityId,
        linkedActivityId: sub.linkedActivityId || '',
        name: subName,
        unit: sub.unit.trim(),
        target: sub.target.trim(),
        budget: subBudget,
        implementingUnit: sub.implementingUnit.trim(),
        q1: sub.q1,
        q2: sub.q2,
        q3: sub.q3,
        q4: sub.q4,
        approvalDate: sub.approvalDate || '',
        approvalStatus: sub.approvalStatus,
        isLoan: Boolean(sub.isLoan),
        isProcurement: Boolean(sub.isProcurement),
        isHiredOperation: Boolean(sub.isHiredOperation),
        isCompleted: sub.isCompleted,
        refundRemaining: Boolean(sub.refundRemaining),
        refundBudget: Boolean(sub.refundBudget),
        recordedInBpm: sub.recordedInBpm,
        notes: sub.notes.trim(),
      });
    }

    setSaving(true);
    try {
      const payload = {
        ...form,
        linkedProjectId: form.linkedProjectId || editingItem?.linkedProjectId || '',
        createdAt: editingItem?.createdAt || undefined,
        itemOrder: Math.floor(orderNum),
        budget: budgetNum,
        subActivities: sanitizedSubActivities,
      };
      const res = editingItem
        ? await apiFetch<ProjectStatusRecord>(`/api/project-statuses/${editingItem.statusId}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await apiFetch<ProjectStatusRecord>('/api/project-statuses', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
      if (!res.success || !res.data) {
        notify('error', 'บันทึกไม่สำเร็จ', res.message);
        return;
      }
      const savedRecord = res.data;
      setItems((prev) => {
        const exists = prev.some((r) => r.statusId === savedRecord.statusId);
        const next = exists
          ? prev.map((r) => (r.statusId === savedRecord.statusId ? savedRecord : r))
          : [...prev, savedRecord];
        setCachedApiData('/api/project-statuses', next);
        patchStartupSnapshot({ projectStatuses: next });
        return next;
      });
      notify(
        'success',
        editingItem ? 'อัปเดตสถานะโครงการสำเร็จ' : 'เพิ่มรายการสถานะโครงการสำเร็จ',
        sanitizedSubActivities.length > 0
          ? `บันทึกรวมรายกิจกรรมย่อย ${sanitizedSubActivities.length} รายการ และซิงก์ Google Sheet แล้ว`
          : undefined
      );
      setFormOpen(false);
      await loadStatuses(true);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickPatch = (item: ProjectStatusRecord, patch: Partial<ProjectStatusRecord>) => {
    runProtected(() => {
      const previous = item;
      const merged = { ...item, ...patch };
      setItems((prev) => prev.map((r) => (r.statusId === item.statusId ? merged : r)));
      setSavingIds((prev) => ({ ...prev, [item.statusId]: true }));

      void apiFetch<ProjectStatusRecord>(`/api/project-statuses/${item.statusId}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
        .then(async (res) => {
          if (!res.success && res.message?.includes('ไม่พบรายการสถานะโครงการ')) {
            return apiFetch<ProjectStatusRecord>(`/api/project-statuses/${item.statusId}`, {
              method: 'PUT',
              body: JSON.stringify({
                itemOrder: merged.itemOrder,
                fiscalYear: merged.fiscalYear,
                linkedProjectId: merged.linkedProjectId || '',
                linkedActivityId: merged.linkedActivityId || '',
                subActivityName: merged.subActivityName || '',
                subActivities: merged.subActivities || [],
                planProjectActivity: merged.planProjectActivity,
                unit: merged.unit,
                target: merged.target,
                budget: merged.budget,
                implementingUnit: merged.implementingUnit,
                q1: merged.q1,
                q2: merged.q2,
                q3: merged.q3,
                q4: merged.q4,
                approvalDate: merged.approvalDate || '',
                approvalStatus: merged.approvalStatus,
                isLoan: merged.isLoan,
                isProcurement: merged.isProcurement,
                isHiredOperation: merged.isHiredOperation,
                isActivityCompleted: merged.isActivityCompleted,
                refundRemaining: merged.refundRemaining,
                refundBudget: merged.refundBudget,
                recordedInBpm: merged.recordedInBpm,
                notes: merged.notes || '',
                createdAt: merged.createdAt,
              }),
            });
          }
          return res;
        })
        .then((res) => {
          if (!res.success || !res.data) {
            setItems((prev) => prev.map((r) => (r.statusId === item.statusId ? previous : r)));
            notify('error', 'อัปเดตสถานะไม่สำเร็จ', res.message);
          } else {
            const updated = res.data;
            setItems((prev) => {
              const next = prev.map((r) => (r.statusId === item.statusId ? updated : r));
              setCachedApiData('/api/project-statuses', next);
              patchStartupSnapshot({ projectStatuses: next });
              return next;
            });
          }
        })
        .catch(() => {
          setItems((prev) => prev.map((r) => (r.statusId === item.statusId ? previous : r)));
          notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถบันทึกการเปลี่ยนแปลงได้');
        })
        .finally(() => {
          setSavingIds((prev) => {
            const next = { ...prev };
            delete next[item.statusId];
            return next;
          });
        });
    });
  };

  const handleQuickPatchSubActivity = (
    item: ProjectStatusRecord,
    subActivityId: string,
    patch: Partial<ProjectStatusSubActivity>
  ) => {
    const nextSubs = (item.subActivities || []).map((s) =>
      s.subActivityId === subActivityId ? { ...s, ...patch } : s
    );
    handleQuickPatch(item, { subActivities: nextSubs });
  };

  const handleImportFromProjects = () => {
    runProtected(() => {
      setImporting(true);
      void apiFetch<{
        addedCount: number;
        updatedSubCount?: number;
        items: ProjectStatusRecord[];
        googleSynced?: boolean;
      }>(
        '/api/project-statuses/import-projects',
        {
          method: 'POST',
          body: JSON.stringify({ fiscalYear: filterFiscalYear || '' }),
        }
      )
        .then((res) => {
          if (!res.success || !res.data) {
            notify('error', 'นำเข้าโครงการไม่สำเร็จ', res.message);
            return;
          }
          setItems(res.data.items);
          setCachedApiData('/api/project-statuses', res.data.items);
          patchStartupSnapshot({ projectStatuses: res.data.items });
          if (res.data.addedCount > 0 || (res.data.updatedSubCount || 0) > 0) {
            if (res.data.googleSynced === false) {
              notify('warning', 'ดึงข้อมูลสำเร็จ (รอซิงก์ Google Sheet)', res.message);
            } else {
              notify('success', 'ดึงข้อมูลและบันทึกลง Google Sheet สำเร็จ', res.message);
            }
          } else if (res.data.googleSynced === false) {
            notify('warning', 'ซิงก์ Google Sheet ไม่สำเร็จ', res.message);
          } else {
            notify('info', 'ข้อมูลเป็นปัจจุบันแล้ว', res.message);
          }
        })
        .catch(() => {
          notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถดึงข้อมูลจากทะเบียนโครงการได้');
        })
        .finally(() => setImporting(false));
    });
  };

  const handleConnectSheet = (options?: { saveOnly?: boolean; csvText?: string }) => {
    const trimmedUrl = sheetLinkInput.trim();
    if (!options?.csvText && !trimmedUrl && !options?.saveOnly) {
      notify('warning', 'กรุณาวางลิงก์ Google Sheet', 'ระบุลิงก์ Google Sheet ที่ต้องการเชื่อมต่อข้อมูล');
      return;
    }
    runProtected(() => {
      setConnectingSheet(true);
      void apiFetch<{
        addedCount?: number;
        updatedCount?: number;
        subActivityCount?: number;
        totalImported?: number;
        sheetUrl?: string;
        syncedAt?: string;
        items: ProjectStatusRecord[];
        googleSynced?: boolean;
      }>('/api/project-statuses/connect-sheet', {
        method: 'POST',
        body: JSON.stringify({
          sheetUrl: trimmedUrl,
          fiscalYear: sheetFiscalYear,
          mode: sheetImportMode,
          saveOnly: Boolean(options?.saveOnly),
          csvText: options?.csvText,
        }),
      })
        .then((res) => {
          if (!res.success || !res.data) {
            notify('error', 'เชื่อมต่อ Google Sheet ไม่สำเร็จ', res.message);
            return;
          }
          if (res.data.sheetUrl !== undefined) {
            setSheetLinkInput(res.data.sheetUrl);
          }
          if (res.data.syncedAt !== undefined) {
            setSheetSyncedAt(res.data.syncedAt);
          }
          setItems(res.data.items);
          setCachedApiData('/api/project-statuses', res.data.items);
          patchStartupSnapshot({
            projectStatuses: res.data.items,
            settings: {
              ...settings,
              projectStatusSheetUrl: res.data.sheetUrl ?? trimmedUrl,
              projectStatusSheetSyncedAt: res.data.syncedAt ?? sheetSyncedAt,
            },
          });
          if (res.data.googleSynced === false) {
            notify('warning', 'นำเข้าข้อมูลแล้ว (รอซิงก์ฐานข้อมูล Google Sheet)', res.message);
          } else {
            notify(
              'success',
              options?.saveOnly ? 'บันทึกลิงก์ Google Sheet สำเร็จ' : 'เชื่อมต่อและดึงข้อมูลสำเร็จ',
              res.message
            );
          }
        })
        .catch(() => {
          notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถเชื่อมต่อกับลิงก์ Google Sheet ได้');
        })
        .finally(() => setConnectingSheet(false));
    });
  };

  const handleUploadCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      if (!text.trim()) {
        notify('warning', 'ไฟล์ว่างเปล่า', 'ไม่พบข้อมูลในไฟล์ CSV ที่เลือก');
        return;
      }
      handleConnectSheet({ csvText: text });
    };
    reader.onerror = () => {
      notify('error', 'อ่านไฟล์ไม่สำเร็จ', 'ไม่สามารถอ่านไฟล์ CSV ได้');
    };
    reader.readAsText(file, 'UTF-8');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const qs = deleteTarget.linkedProjectId
        ? `?linkedProjectId=${encodeURIComponent(deleteTarget.linkedProjectId)}`
        : '';
      const res = await apiFetch(`/api/project-statuses/${deleteTarget.statusId}${qs}`, {
        method: 'DELETE',
      });
      if (!res.success && !res.message?.includes('ไม่พบรายการสถานะโครงการ')) {
        notify('error', 'ลบรายการไม่สำเร็จ', res.message);
        return;
      }
      notify('success', 'ลบรายการสถานะโครงการสำเร็จ');
      setDeleteTarget(null);
      await loadStatuses(true);
    } finally {
      setDeleting(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'ลำดับ',
      'ปีงบประมาณ',
      'แผนงานงบประมาณ/ผลผลิต/โครงการ/กิจกรรม',
      'หน่วยนับ',
      'เป้าหมาย',
      'งบประมาณ',
      'ไตรมาสที่ 1',
      'ไตรมาสที่ 2',
      'ไตรมาสที่ 3',
      'ไตรมาสที่ 4',
      'หน่วยดำเนินการ',
      'วัน เดือน ปี (อนุมัติดำเนินงาน)',
      'อนุมัติ/ยังไม่อนุมัติ',
      'ยืมเงิน',
      'จัดซื้อ/จัดจ้าง',
      'จ้างดำเนินงาน',
      'ดำเนินกิจกรรมแล้ว',
      'คืนเงิน-เหลือจ่าย',
      'คืนเงิน-งบประมาณ',
      'บันทึกผลการดำเนินงานในระบบ BPM',
      'หมายเหตุ',
    ];
    const rows: unknown[][] = [];
    filteredItems.forEach((r, idx) => {
      const orderNum = r.itemOrder || idx + 1;
      rows.push([
        orderNum,
        r.fiscalYear,
        r.planProjectActivity,
        r.unit,
        r.target,
        r.budget,
        r.q1 ? 'ใช่' : 'ไม่',
        r.q2 ? 'ใช่' : 'ไม่',
        r.q3 ? 'ใช่' : 'ไม่',
        r.q4 ? 'ใช่' : 'ไม่',
        r.implementingUnit,
        r.approvalDate ? formatThaiDate(r.approvalDate) : '',
        r.approvalStatus,
        r.isLoan ? 'ใช่' : 'ไม่',
        r.isProcurement ? 'ใช่' : 'ไม่',
        r.isHiredOperation ? 'ใช่' : 'ไม่',
        r.isActivityCompleted ? 'ใช่' : 'ไม่',
        r.refundRemaining ? 'ใช่' : 'ไม่',
        r.refundBudget ? 'ใช่' : 'ไม่',
        r.recordedInBpm ? 'ใช่' : 'ไม่',
        r.notes,
      ]);
      (r.subActivities || []).forEach((sub, subIdx) => {
        rows.push([
          `${orderNum}.${subIdx + 1}`,
          r.fiscalYear,
          `↳ [กิจกรรมย่อย] ${sub.name}`,
          sub.unit || '',
          sub.target || '',
          sub.budget,
          sub.q1 ? 'ใช่' : 'ไม่',
          sub.q2 ? 'ใช่' : 'ไม่',
          sub.q3 ? 'ใช่' : 'ไม่',
          sub.q4 ? 'ใช่' : 'ไม่',
          sub.implementingUnit || '',
          '',
          sub.approvalStatus || r.approvalStatus,
          '-',
          '-',
          '-',
          sub.isCompleted ? 'ใช่' : 'ไม่',
          '-',
          '-',
          sub.recordedInBpm ? 'ใช่' : 'ไม่',
          sub.notes || '',
        ]);
      });
    });
    const csvContent =
      '\uFEFF' + [headers, ...rows].map((row) => row.map(sanitizeCsvCell).join(',')).join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(blob, `project_status_${new Date().toISOString().slice(0, 10)}.csv`);
    notify('success', 'ส่งออกไฟล์ CSV สำเร็จ');
  };

  const handlePrintA4 = () => {
    try {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
      } else {
        notify('warning', 'อุปกรณ์ไม่รองรับคำสั่งพิมพ์โดยตรง', 'กรุณาใช้เมนูพิมพ์ของเบราว์เซอร์');
      }
    } catch {
      notify('error', 'ไม่สามารถเปิดหน้าพิมพ์รายงานได้');
    }
  };

  return (
    <div className="space-y-5 animate-content-in print-wrapper-block">
      {/* Screen Workspace (hidden when printing) */}
      <div className="no-print space-y-5">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl grad-purple text-white flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">สถานะโครงการ</h2>
              <p className="text-xs text-[#515D7D]">
                ติดตามแผนงานงบประมาณ เป้าหมาย ไตรมาส หน่วยดำเนินการ สถานะอนุมัติ คืนเงิน และบันทึกผล BPM
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setExternalTarget(null);
                setExternalModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-gradient-to-r from-[#1E3A8A] to-[#2563EB] hover:from-[#172E6E] hover:to-[#1D4ED8] text-white text-xs sm:text-sm font-mitr font-medium shadow-[0_8px_20px_-6px_rgba(30,58,138,0.45)] transition-all cursor-pointer"
              title="เปิดหน้าต่างอัปเดตสถานะโครงการสำหรับผู้รับผิดชอบ/บุคคลภายนอก"
            >
              <RefreshCw className="w-4 h-4" />
              <span>อัปเดตสถานะโครงการ</span>
            </button>
            <button
              type="button"
              onClick={handleImportFromProjects}
              disabled={importing}
              className="btn-pastel btn-secondary px-3.5 py-2.5 text-xs sm:text-sm"
              title="ดึงโครงการจากเมนูจัดการโครงการที่ยังไม่อยู่ในตารางนี้เข้ามาติดตาม"
            >
              <FolderSync className={`w-4 h-4 btn-icon ${importing ? 'animate-spin' : ''}`} />
              <span>{importing ? 'กำลังดึงข้อมูล...' : 'ดึงจากทะเบียนโครงการ'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="btn-pastel btn-secondary px-3.5 py-2.5 text-xs sm:text-sm"
            >
              <Download className="w-4 h-4 btn-icon" />
              <span>ส่งออก CSV</span>
            </button>
            <button
              type="button"
              onClick={handlePrintA4}
              className="btn-pastel btn-purple px-4 py-2.5 text-xs sm:text-sm"
            >
              <Printer className="w-4 h-4 btn-icon" />
              <span>พิมพ์รายงานสรุป A4</span>
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="btn-pastel btn-primary px-4 py-2.5 text-xs sm:text-sm"
            >
              <Plus className="w-4 h-4 btn-icon" />
              <span>เพิ่มรายการ</span>
            </button>
          </div>
        </div>

        {/* Google Sheet URL Connector */}
        <div className="pastel-card p-4 space-y-3 border border-[#DFD9C8]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[#EAF4EE] text-[#1E7E62] flex items-center justify-center shrink-0">
                <Link2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-mitr font-medium text-sm text-[#1C2B4F]">
                  เชื่อมต่อลิงก์ Google Sheet สำหรับสถานะโครงการ
                </h3>
                <p className="text-[11px] text-[#515D7D]">
                  วางลิงก์ Google Sheet (แชร์แบบ &ldquo;ทุกคนที่มีลิงก์ดูได้&rdquo; หรือเผยแพร่เป็น CSV) เพื่อดึงข้อมูลโครงการและรายกิจกรรมย่อยเข้ามาบันทึกอัตโนมัติ
                </p>
              </div>
            </div>
            {sheetSyncedAt && (
              <span className="text-[11px] text-[#515D7D] tabular-nums">
                เชื่อมต่อล่าสุด: {formatThaiDateTime(sheetSyncedAt)}
              </span>
            )}
          </div>

          <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <Link2 className="w-4 h-4 text-[#515D7D] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="url"
                value={sheetLinkInput}
                onChange={(e) => setSheetLinkInput(e.target.value)}
                placeholder="วางลิงก์ Google Sheet เช่น https://docs.google.com/spreadsheets/d/.../edit#gid=..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1E7E62]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={sheetFiscalYear}
                onChange={(e) => setSheetFiscalYear(e.target.value)}
                aria-label="ปีงบประมาณสำหรับนำเข้าจาก Google Sheet"
                className="px-2.5 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] focus:outline-none"
              >
                {Array.from(new Set(['2568', '2569', '2570', sheetFiscalYear])).map((fy) => (
                  <option key={fy} value={fy}>
                    ปี {fy}
                  </option>
                ))}
              </select>

              <select
                value={sheetImportMode}
                onChange={(e) => setSheetImportMode(e.target.value as 'merge' | 'replace')}
                aria-label="รูปแบบการนำเข้าข้อมูล"
                className="px-2.5 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] focus:outline-none"
              >
                <option value="merge">เพิ่มใหม่ / อัปเดตที่ชื่อตรงกัน</option>
                <option value="replace">แทนที่รายการด้วยข้อมูลจากชีต</option>
              </select>

              <button
                type="button"
                onClick={() => handleConnectSheet()}
                disabled={connectingSheet}
                className="btn-pastel btn-primary px-3.5 py-2 text-xs sm:text-sm"
              >
                <FolderSync className={`w-4 h-4 btn-icon ${connectingSheet ? 'animate-spin' : ''}`} />
                <span>{connectingSheet ? 'กำลังดึงข้อมูล...' : 'เชื่อมต่อและดึงข้อมูล'}</span>
              </button>

              <button
                type="button"
                onClick={() => handleConnectSheet({ saveOnly: true })}
                disabled={connectingSheet}
                className="btn-pastel btn-secondary px-3 py-2 text-xs"
                title="บันทึกลิงก์ Google Sheet เก็บไว้โดยยังไม่นำเข้าข้อมูล"
              >
                บันทึกลิงก์
              </button>

              <label
                className={`btn-pastel btn-secondary px-3 py-2 text-xs cursor-pointer ${
                  connectingSheet ? 'opacity-60 pointer-events-none' : ''
                }`}
                title="อัปโหลดไฟล์ CSV ที่ส่งออกจาก Google Sheet โดยตรง"
              >
                <Upload className="w-3.5 h-3.5 btn-icon" />
                <span>นำเข้าไฟล์ CSV</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleUploadCsvFile}
                  className="hidden"
                />
              </label>

              {sheetLinkInput.trim().startsWith('https://') && (
                <a
                  href={sheetLinkInput.trim()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-pastel btn-secondary px-3 py-2 text-xs"
                  title="เปิดไฟล์ Google Sheet ในแท็บใหม่"
                >
                  <ExternalLink className="w-3.5 h-3.5 btn-icon" />
                  <span>เปิดชีต</span>
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Summary KPI Strip */}
        {loading ? (
          <SkeletonCards count={4} />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 tabular-nums">
            <div className="pastel-card p-4 sm:p-5">
              <p className="text-xs font-medium text-[#515D7D]">รายการโครงการ / กิจกรรม</p>
              <p className="font-mitr font-semibold text-2xl text-[#1C2B4F] mt-1">
                {formatNumber(metrics.totalItems)} <span className="text-sm font-normal text-[#515D7D]">รายการ</span>
              </p>
              <p className="text-xs text-[#515D7D] mt-1.5">
                อนุมัติแล้ว <span className="font-semibold text-[#1E7E62]">{metrics.approvedCount}</span> ·
                ยังไม่ขออนุมัติ <span className="font-semibold text-[#B91C1C]">{metrics.notRequestedCount}</span>
              </p>
            </div>

            <div className="pastel-card p-4 sm:p-5">
              <p className="text-xs font-medium text-[#515D7D]">งบประมาณรวมตามตัวกรอง</p>
              <p className="font-mitr font-semibold text-2xl text-[#F26B1D] mt-1">
                {formatCurrency(metrics.totalBudget)}
              </p>
              <p className="text-xs text-[#515D7D] mt-1.5">
                ไตรมาส 1: {metrics.q1Count} · ไตรมาส 2: {metrics.q2Count} · ไตรมาส 3: {metrics.q3Count} · ไตรมาส 4:{' '}
                {metrics.q4Count}
              </p>
            </div>

            <div className="pastel-card p-4 sm:p-5">
              <p className="text-xs font-medium text-[#515D7D]">ดำเนินกิจกรรมแล้ว</p>
              <p className="font-mitr font-semibold text-2xl text-[#1E7E62] mt-1">
                {formatNumber(metrics.completedCount)} / {formatNumber(metrics.totalItems)}{' '}
                <span className="text-sm font-normal text-[#515D7D]">รายการ</span>
              </p>
              <p className="text-xs text-[#515D7D] mt-1.5">
                ยืมเงิน {metrics.loanCount} · จัดซื้อ/จ้าง {metrics.procurementCount} · จ้างฯ {metrics.hiredCount}
              </p>
            </div>

            <div className="pastel-card p-4 sm:p-5">
              <p className="text-xs font-medium text-[#515D7D]">บันทึกผลในระบบ BPM</p>
              <p className="font-mitr font-semibold text-2xl text-[#243866] mt-1">
                {formatNumber(metrics.bpmCount)} / {formatNumber(metrics.totalItems)}{' '}
                <span className="text-sm font-normal text-[#515D7D]">รายการ</span>
              </p>
              <p className="text-xs text-[#515D7D] mt-1.5">
                คืนเงินเหลือจ่าย {metrics.refundRemainingCount} · คืนงบประมาณ {metrics.refundBudgetCount}
              </p>
            </div>
          </div>
        )}

        {/* Filter Bar */}
        <div className="pastel-card p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <div className="relative sm:col-span-2">
              <Search className="w-4 h-4 text-[#515D7D] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ค้นหาแผนงาน ผลผลิต โครงการ หน่วยดำเนินการ..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
              />
            </div>

            <select
              value={filterFiscalYear}
              onChange={(e) => setFilterFiscalYear(e.target.value)}
              className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none"
            >
              <option value="">ทุกปีงบประมาณ</option>
              {fiscalYearOptions.map((fy) => (
                <option key={fy} value={fy}>
                  ปีงบประมาณ {fy}
                </option>
              ))}
            </select>

            <select
              value={filterQuarter}
              onChange={(e) => setFilterQuarter(e.target.value as '' | 'Q1' | 'Q2' | 'Q3' | 'Q4')}
              className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none"
            >
              <option value="">ทุกไตรมาส (Q1–Q4)</option>
              <option value="Q1">ไตรมาสที่ 1</option>
              <option value="Q2">ไตรมาสที่ 2</option>
              <option value="Q3">ไตรมาสที่ 3</option>
              <option value="Q4">ไตรมาสที่ 4</option>
            </select>

            <select
              value={filterUnit}
              onChange={(e) => setFilterUnit(e.target.value)}
              className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none"
            >
              <option value="">ทุกหน่วยดำเนินการ</option>
              {unitSuggestions.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>

            <select
              value={filterApproval}
              onChange={(e) => setFilterApproval(e.target.value as '' | ProjectStatusApproval)}
              className="px-3 py-2 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none"
            >
              <option value="">ทุกสถานะอนุมัติ</option>
              {APPROVAL_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#515D7D]">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <span>สถานะ BPM:</span>
                <select
                  value={filterBpm}
                  onChange={(e) => setFilterBpm(e.target.value as '' | 'recorded' | 'pending')}
                  className="px-2.5 py-1 rounded-lg border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] focus:outline-none"
                >
                  <option value="">ทั้งหมด</option>
                  <option value="recorded">บันทึกใน BPM แล้ว</option>
                  <option value="pending">ยังไม่บันทึกใน BPM</option>
                </select>
              </label>
              <span className="tabular-nums">
                แสดง {formatNumber(filteredItems.length)} จาก {formatNumber(items.length)} รายการ
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowSubActivities((prev) => !prev);
                  setCollapsedSubIds({});
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#DFD9C8] bg-white text-xs text-[#1C2B4F] hover:bg-[#FAF8F2] cursor-pointer"
              >
                <ListTree className="w-3.5 h-3.5 text-[#F26B1D]" />
                <span>{showSubActivities ? 'ซ่อนรายกิจกรรมย่อย' : 'แสดงรายกิจกรรมย่อย'}</span>
              </button>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#F26B1D] hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                ล้างตัวกรอง
              </button>
            )}
          </div>
        </div>

        {/* Spreadsheet Matrix Table */}
        {loading ? (
          <SkeletonTable rows={6} />
        ) : filteredItems.length === 0 ? (
          <div className="pastel-card p-10 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] text-[#1C2B4F] flex items-center justify-center mx-auto">
              <CheckSquare className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h3 className="font-mitr font-semibold text-base text-[#1C2B4F]">
                {items.length === 0 ? 'ยังไม่มีรายการในตารางสถานะโครงการ' : 'ไม่พบรายการตามตัวกรองที่เลือก'}
              </h3>
              <p className="text-xs text-[#515D7D] max-w-md mx-auto">
                {items.length === 0
                  ? 'สามารถเพิ่มรายการใหม่ได้ทันที หรือกดดึงข้อมูลโครงการที่มีอยู่จากเมนูจัดการโครงการเข้ามาติดตามต่อ'
                  : 'ลองปรับคำค้นหาหรือล้างตัวกรองเพื่อแสดงรายการทั้งหมด'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {items.length === 0 ? (
                <>
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="btn-pastel btn-primary px-4 py-2.5 text-sm"
                  >
                    <Plus className="w-4 h-4 btn-icon" />
                    <span>เพิ่มรายการแรก</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleImportFromProjects}
                    disabled={importing}
                    className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
                  >
                    <FolderSync className="w-4 h-4 btn-icon" />
                    <span>ดึงจากทะเบียนโครงการ</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
                >
                  <RotateCcw className="w-4 h-4 btn-icon" />
                  <span>แสดงรายการทั้งหมด</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="pastel-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs sm:text-[13px] text-[#1C2B4F] tabular-nums min-w-[1440px]">
                <thead>
                  {/* Row 1 */}
                  <tr className="bg-[#FAF8F2] text-[#1C2B4F] font-mitr font-medium">
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-3 py-2 text-center min-w-[270px] align-middle"
                    >
                      แผนงานงบประมาณ/ผลผลิต/โครงการ/กิจกรรม
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2 py-2 text-center w-[88px] align-middle"
                    >
                      หน่วยนับ
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2 py-2 text-center w-[80px] align-middle"
                    >
                      เป้าหมาย
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2.5 py-2 text-center w-[104px] align-middle"
                    >
                      งบประมาณ
                    </th>
                    <th
                      colSpan={4}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center bg-[#F3F0E6]"
                    >
                      ไตรมาสที่ดำเนินการ
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2.5 py-2 text-center w-[124px] align-middle"
                    >
                      หน่วยดำเนินการ
                    </th>
                    <th
                      colSpan={6}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center bg-[#F3F0E6]"
                    >
                      สถานะ
                    </th>
                    <th
                      colSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center bg-[#F3F0E6]"
                    >
                      คืนเงิน
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2 py-2 text-center w-[112px] align-middle leading-snug"
                    >
                      บันทึกผลการดำเนินงานในระบบ BPM
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2.5 py-2 text-center min-w-[140px] align-middle"
                    >
                      หมายเหตุ
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-[#B8B09C] px-2 py-2 text-center w-[114px] align-middle no-print"
                    >
                      จัดการ
                    </th>
                  </tr>

                  {/* Row 2 */}
                  <tr className="bg-[#FAF8F2] text-[#1C2B4F] font-mitr font-medium">
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-1.5 py-1.5 text-center w-[54px] align-middle text-[11px]"
                    >
                      ไตรมาสที่ 1
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-1.5 py-1.5 text-center w-[54px] align-middle text-[11px]"
                    >
                      ไตรมาสที่ 2
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-1.5 py-1.5 text-center w-[54px] align-middle text-[11px]"
                    >
                      ไตรมาสที่ 3
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-1.5 py-1.5 text-center w-[54px] align-middle text-[11px]"
                    >
                      ไตรมาสที่ 4
                    </th>
                    <th
                      colSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center"
                    >
                      อนุมัติดำเนินงาน
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center w-[66px] align-middle"
                    >
                      ยืมเงิน
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center w-[84px] align-middle"
                    >
                      จัดซื้อ/จัดจ้าง
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center w-[84px] align-middle"
                    >
                      จ้างดำเนินงาน
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center w-[88px] align-middle leading-snug"
                    >
                      ดำเนินกิจกรรมแล้ว
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center w-[74px] align-middle"
                    >
                      เหลือจ่าย
                    </th>
                    <th
                      rowSpan={2}
                      className="border border-[#B8B09C] px-2 py-1.5 text-center w-[78px] align-middle"
                    >
                      งบประมาณ
                    </th>
                  </tr>

                  {/* Row 3 */}
                  <tr className="bg-[#FAF8F2] text-[#1C2B4F] font-mitr font-medium">
                    <th className="border border-[#B8B09C] px-2 py-1.5 text-center w-[124px] text-xs">
                      วัน เดือน ปี
                    </th>
                    <th className="border border-[#B8B09C] px-2 py-1.5 text-center w-[132px] text-xs leading-snug">
                      อนุมัติ/ยังไม่อนุมัติ
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {filteredItems.map((row, idx) => {
                    const isRowSaving = Boolean(savingIds[row.statusId]);
                    const approvalClass = getApprovalStyle(row.approvalStatus);
                    const subList = Array.isArray(row.subActivities) ? row.subActivities : [];
                    const isExpanded =
                      subList.length > 0 &&
                      (collapsedSubIds[row.statusId] !== undefined
                        ? !collapsedSubIds[row.statusId]
                        : showSubActivities);
                    const completedSubCount = subList.filter((s) => s.isCompleted).length;
                    const rowNumber = row.itemOrder || idx + 1;

                    return (
                      <React.Fragment key={row.statusId}>
                        <tr
                          className={`transition-colors hover:bg-[#FAF8F2] ${
                            isRowSaving ? 'opacity-70' : 'bg-white'
                          }`}
                        >
                          {/* Plan / Project / Activity */}
                          <td className="border border-[#C9C2B2] px-3 py-2.5 align-top">
                            <button
                              type="button"
                              onClick={() => openEditModal(row)}
                              className="text-left font-medium text-[#1C2B4F] hover:text-[#F26B1D] transition-colors cursor-pointer leading-snug break-words"
                              title="คลิกเพื่อแก้ไขรายละเอียดและรายกิจกรรมย่อย"
                            >
                              {rowNumber}. {row.planProjectActivity}
                            </button>
                            <div className="flex flex-wrap items-center gap-2 mt-1">
                              {row.fiscalYear && (
                                <span className="text-[11px] text-[#515D7D]">
                                  ปีงบประมาณ {row.fiscalYear}
                                </span>
                              )}
                              {subList.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCollapsedSubIds((prev) => ({
                                      ...prev,
                                      [row.statusId]: isExpanded,
                                    }))
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#FAF8F2] border border-[#DFD9C8] text-[11px] font-medium text-[#1C2B4F] hover:border-[#F26B1D] hover:text-[#F26B1D] transition-colors cursor-pointer"
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="w-3 h-3" />
                                  ) : (
                                    <ChevronRight className="w-3 h-3" />
                                  )}
                                  <span>
                                    กิจกรรมย่อย {subList.length} รายการ (เสร็จ {completedSubCount}/{subList.length})
                                  </span>
                                </button>
                              )}
                            </div>
                          </td>

                          {/* Unit */}
                          <td className="border border-[#C9C2B2] px-2 py-2.5 text-center align-middle">
                            {row.unit || '-'}
                          </td>

                          {/* Target */}
                          <td className="border border-[#C9C2B2] px-2 py-2.5 text-center align-middle">
                            {row.target || '-'}
                          </td>

                          {/* Budget */}
                          <td className="border border-[#C9C2B2] px-2.5 py-2.5 text-right align-middle font-medium">
                            {formatBudgetDisplay(row.budget)}
                          </td>

                          {/* Quarters Q1 - Q4 */}
                          {(['q1', 'q2', 'q3', 'q4'] as const).map((qKey) => (
                            <td
                              key={qKey}
                              className="border border-[#C9C2B2] px-1 py-2.5 text-center align-middle"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(row[qKey])}
                                onChange={(e) => handleQuickPatch(row, { [qKey]: e.target.checked })}
                                aria-label={`${row.planProjectActivity} ${qKey.toUpperCase()}`}
                                className="w-4 h-4 accent-[#1C2B4F] cursor-pointer rounded"
                              />
                            </td>
                          ))}

                          {/* Implementing Unit */}
                          <td className="border border-[#C9C2B2] px-2 py-2.5 text-center align-middle text-xs">
                            {row.implementingUnit || '-'}
                          </td>

                          {/* Approval Date */}
                          <td className="border border-[#C9C2B2] px-1.5 py-2 text-center align-middle">
                            <input
                              type="date"
                              value={row.approvalDate || ''}
                              onChange={(e) => handleQuickPatch(row, { approvalDate: e.target.value })}
                              aria-label="วัน เดือน ปี อนุมัติดำเนินงาน"
                              className="w-full max-w-[116px] px-1.5 py-1 rounded-lg border border-[#DFD9C8] bg-white text-[11px] text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
                            />
                          </td>

                          {/* Approval Status Dropdown */}
                          <td className="border border-[#C9C2B2] px-2 py-2 text-center align-middle">
                            <div className="relative inline-flex items-center w-full max-w-[122px]">
                              <select
                                value={row.approvalStatus}
                                onChange={(e) =>
                                  handleQuickPatch(row, {
                                    approvalStatus: e.target.value as ProjectStatusApproval,
                                  })
                                }
                                aria-label="สถานะอนุมัติ/ยังไม่อนุมัติ"
                                className={`w-full appearance-none rounded-full border pl-2.5 pr-6 py-1 text-[11px] font-mitr font-medium text-center cursor-pointer focus:outline-none ${approvalClass}`}
                              >
                                {APPROVAL_OPTIONS.map((opt) => (
                                  <option key={opt} value={opt} className="bg-white text-[#1C2B4F]">
                                    {opt}
                                  </option>
                                ))}
                              </select>
                              <ChevronDown className="w-3.5 h-3.5 text-white pointer-events-none absolute right-2 shrink-0" />
                            </div>
                          </td>

                          {/* Operational Checkboxes */}
                          {(
                            [
                              ['isLoan', 'ยืมเงิน'],
                              ['isProcurement', 'จัดซื้อ/จัดจ้าง'],
                              ['isHiredOperation', 'จ้างดำเนินงาน'],
                              ['isActivityCompleted', 'ดำเนินกิจกรรมแล้ว'],
                              ['refundRemaining', 'คืนเงิน เหลือจ่าย'],
                              ['refundBudget', 'คืนเงิน งบประมาณ'],
                              ['recordedInBpm', 'บันทึกผลในระบบ BPM'],
                            ] as const
                          ).map(([field, label]) => (
                            <td
                              key={field}
                              className="border border-[#C9C2B2] px-1.5 py-2.5 text-center align-middle"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(row[field])}
                                onChange={(e) => handleQuickPatch(row, { [field]: e.target.checked })}
                                aria-label={`${row.planProjectActivity} - ${label}`}
                                className="w-4 h-4 accent-[#1C2B4F] cursor-pointer rounded"
                              />
                            </td>
                          ))}

                          {/* Notes */}
                          <td className="border border-[#C9C2B2] px-2.5 py-2.5 align-top text-xs text-[#515D7D] break-words">
                            {row.notes || ''}
                          </td>

                          {/* Actions */}
                          <td className="border border-[#C9C2B2] px-2 py-2 text-center align-middle no-print">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditModal(row)}
                                className="p-1.5 rounded-lg text-[#1C2B4F] hover:bg-[#F3F0E6] transition-colors cursor-pointer"
                                title="แก้ไขรายการ"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => runProtected(() => setDeleteTarget(row))}
                                className="p-1.5 rounded-lg text-[#C83E2B] hover:bg-[#FDECE9] transition-colors cursor-pointer"
                                title="ลบรายการ"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>

                        {/* Nested Sub-Activity Rows */}
                        {isExpanded &&
                          subList.map((sub, subIdx) => (
                            <tr
                              key={`${row.statusId}-${sub.subActivityId}`}
                              className={`bg-[#FCFBF8] hover:bg-[#F7F4EA] text-xs ${
                                isRowSaving ? 'opacity-70' : ''
                              }`}
                            >
                              <td className="border border-[#C9C2B2] pl-7 pr-3 py-2 align-top">
                                <button
                                  type="button"
                                  onClick={() => openEditModal(row)}
                                  className="text-left text-[#243866] hover:text-[#F26B1D] transition-colors cursor-pointer leading-snug break-words"
                                  title="คลิกเพื่อแก้ไขกิจกรรมย่อย"
                                >
                                  <span className="text-[#F26B1D] font-semibold mr-1">↳</span>
                                  <span className="font-medium">
                                    {rowNumber}.{subIdx + 1}
                                  </span>{' '}
                                  {sub.name}
                                </button>
                              </td>
                              <td className="border border-[#C9C2B2] px-2 py-2 text-center align-middle text-[#515D7D]">
                                {sub.unit || '-'}
                              </td>
                              <td className="border border-[#C9C2B2] px-2 py-2 text-center align-middle text-[#515D7D]">
                                {sub.target || '-'}
                              </td>
                              <td className="border border-[#C9C2B2] px-2.5 py-2 text-right align-middle text-[#243866]">
                                {formatBudgetDisplay(sub.budget)}
                              </td>
                              {(['q1', 'q2', 'q3', 'q4'] as const).map((qKey) => (
                                <td
                                  key={qKey}
                                  className="border border-[#C9C2B2] px-1 py-2 text-center align-middle"
                                >
                                  <input
                                    type="checkbox"
                                    checked={Boolean(sub[qKey])}
                                    onChange={(e) =>
                                      handleQuickPatchSubActivity(row, sub.subActivityId, {
                                        [qKey]: e.target.checked,
                                      })
                                    }
                                    aria-label={`${sub.name} ${qKey.toUpperCase()}`}
                                    className="w-3.5 h-3.5 accent-[#1C2B4F] cursor-pointer rounded"
                                  />
                                </td>
                              ))}
                              <td className="border border-[#C9C2B2] px-2 py-2 text-center align-middle text-[11px] text-[#515D7D]">
                                {sub.implementingUnit || '-'}
                              </td>
                              <td className="border border-[#C9C2B2] px-1.5 py-2 text-center align-middle text-[11px] text-[#64748B] tabular-nums">
                                {sub.approvalDate ? formatThaiDate(sub.approvalDate) : 'กิจกรรมย่อย'}
                              </td>
                              <td className="border border-[#C9C2B2] px-2 py-1.5 text-center align-middle">
                                <select
                                  value={sub.approvalStatus || 'ยังไม่ขออนุมัติ'}
                                  onChange={(e) =>
                                    handleQuickPatchSubActivity(row, sub.subActivityId, {
                                      approvalStatus: e.target.value as ProjectStatusApproval,
                                    })
                                  }
                                  aria-label={`สถานะอนุมัติ ${sub.name}`}
                                  className="w-full max-w-[116px] px-2 py-1 rounded-lg border border-[#DFD9C8] bg-white text-[11px] text-[#1C2B4F] focus:outline-none"
                                >
                                  {APPROVAL_OPTIONS.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              {(
                                [
                                  ['isLoan', 'ยืมเงิน'],
                                  ['isProcurement', 'จัดซื้อ/จัดจ้าง'],
                                  ['isHiredOperation', 'จ้างดำเนินงาน'],
                                ] as const
                              ).map(([subField, subLabel]) => (
                                <td
                                  key={subField}
                                  className="border border-[#C9C2B2] px-1.5 py-2 text-center align-middle"
                                >
                                  <input
                                    type="checkbox"
                                    checked={Boolean(sub[subField])}
                                    onChange={(e) =>
                                      handleQuickPatchSubActivity(row, sub.subActivityId, {
                                        [subField]: e.target.checked,
                                      })
                                    }
                                    aria-label={`${sub.name} - ${subLabel}`}
                                    className="w-3.5 h-3.5 accent-[#1E3A8A] cursor-pointer rounded"
                                  />
                                </td>
                              ))}
                              <td className="border border-[#C9C2B2] px-1.5 py-2 text-center align-middle">
                                <input
                                  type="checkbox"
                                  checked={Boolean(sub.isCompleted)}
                                  onChange={(e) =>
                                    handleQuickPatchSubActivity(row, sub.subActivityId, {
                                      isCompleted: e.target.checked,
                                    })
                                  }
                                  aria-label={`${sub.name} ดำเนินกิจกรรมแล้ว`}
                                  className="w-3.5 h-3.5 accent-[#1E7E62] cursor-pointer rounded"
                                />
                              </td>
                              {(
                                [
                                  ['refundRemaining', 'คืนเงิน เหลือจ่าย'],
                                  ['refundBudget', 'คืนเงิน งบประมาณ'],
                                ] as const
                              ).map(([subField, subLabel]) => (
                                <td
                                  key={subField}
                                  className="border border-[#C9C2B2] px-1.5 py-2 text-center align-middle"
                                >
                                  <input
                                    type="checkbox"
                                    checked={Boolean(sub[subField])}
                                    onChange={(e) =>
                                      handleQuickPatchSubActivity(row, sub.subActivityId, {
                                        [subField]: e.target.checked,
                                      })
                                    }
                                    aria-label={`${sub.name} - ${subLabel}`}
                                    className="w-3.5 h-3.5 accent-[#1E3A8A] cursor-pointer rounded"
                                  />
                                </td>
                              ))}
                              <td className="border border-[#C9C2B2] px-1.5 py-2 text-center align-middle">
                                <input
                                  type="checkbox"
                                  checked={Boolean(sub.recordedInBpm)}
                                  onChange={(e) =>
                                    handleQuickPatchSubActivity(row, sub.subActivityId, {
                                      recordedInBpm: e.target.checked,
                                    })
                                  }
                                  aria-label={`${sub.name} บันทึกผลในระบบ BPM`}
                                  className="w-3.5 h-3.5 accent-[#243866] cursor-pointer rounded"
                                />
                              </td>
                              <td className="border border-[#C9C2B2] px-2.5 py-2 align-top text-[11px] text-[#515D7D] break-words">
                                {sub.notes || ''}
                              </td>
                              <td className="border border-[#C9C2B2] px-2 py-1.5 text-center align-middle no-print">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setExternalTarget({
                                        statusId: row.statusId,
                                        subActivityId: sub.subActivityId,
                                      });
                                      setExternalModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1E3A8A]/10 hover:bg-[#1E3A8A] text-[#1E3A8A] hover:text-white border border-[#2563EB]/25 text-[11px] font-mitr font-medium transition-colors cursor-pointer"
                                    title="อัปเดตสถานะกิจกรรมย่อยนี้ (ใช้ Passcode / PIN)"
                                  >
                                    <RefreshCw className="w-3 h-3" />
                                    <span>อัปเดต</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(row)}
                                    className="p-1 rounded-lg text-[#515D7D] hover:text-[#1C2B4F] hover:bg-[#EFECE2] transition-colors cursor-pointer"
                                    title="แก้ไขกิจกรรมย่อยในแบบฟอร์มผู้ดูแล"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                      </React.Fragment>
                    );
                  })}
                </tbody>

                <tfoot>
                  <tr className="bg-[#FAF8F2] font-mitr font-semibold text-[#1C2B4F]">
                    <td colSpan={3} className="border border-[#B8B09C] px-3 py-2.5 text-right">
                      รวมทั้งหมด ({formatNumber(metrics.totalItems)} รายการ)
                    </td>
                    <td className="border border-[#B8B09C] px-2.5 py-2.5 text-right text-[#F26B1D]">
                      {formatBudgetDisplay(metrics.totalBudget)}
                    </td>
                    <td className="border border-[#B8B09C] px-1 py-2.5 text-center">{metrics.q1Count}</td>
                    <td className="border border-[#B8B09C] px-1 py-2.5 text-center">{metrics.q2Count}</td>
                    <td className="border border-[#B8B09C] px-1 py-2.5 text-center">{metrics.q3Count}</td>
                    <td className="border border-[#B8B09C] px-1 py-2.5 text-center">{metrics.q4Count}</td>
                    <td colSpan={3} className="border border-[#B8B09C] px-2 py-2.5 text-center text-xs">
                      อนุมัติ {metrics.approvedCount} / รอ {metrics.pendingApprovalCount} / ยังไม่ขอ{' '}
                      {metrics.notRequestedCount}
                    </td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center">{metrics.loanCount}</td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center">{metrics.procurementCount}</td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center">{metrics.hiredCount}</td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center text-[#1E7E62]">
                      {metrics.completedCount}
                    </td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center">
                      {metrics.refundRemainingCount}
                    </td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center">
                      {metrics.refundBudgetCount}
                    </td>
                    <td className="border border-[#B8B09C] px-1.5 py-2.5 text-center text-[#243866]">
                      {metrics.bpmCount}
                    </td>
                    <td colSpan={2} className="border border-[#B8B09C] px-2 py-2.5" />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingItem ? 'แก้ไขข้อมูลสถานะโครงการ' : 'เพิ่มรายการสถานะโครงการ'}
        subtitle="บันทึกข้อมูลแผนงานงบประมาณ เป้าหมาย ไตรมาส อนุมัติดำเนินงาน คืนเงิน และระบบ BPM"
      >
        <form onSubmit={(e) => void handleSaveForm(e)} className="space-y-5">
          {registryProjects.length > 0 && (
            <div className="p-3.5 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-mitr font-medium text-[#1C2B4F]">
                  อ้างอิงโครงการจากทะเบียน (ไม่บังคับ — เลือกเพื่อเติมข้อมูลและรายกิจกรรมย่อยอัตโนมัติ)
                </label>
              </div>
              <select
                value={form.linkedProjectId}
                onChange={(e) => handleSelectRegistryProject(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#DFD9C8] bg-white text-xs sm:text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
              >
                <option value="">-- กำหนดรายการเอง / ไม่ผูกทะเบียนโครงการ --</option>
                {registryProjects.map((proj) => {
                  const actCount = registryActivities.filter((a) => a.projectId === proj.projectId).length;
                  return (
                    <option key={proj.projectId} value={proj.projectId}>
                      [{proj.fiscalYear}] {proj.name}
                      {actCount > 0 ? ` (${actCount} กิจกรรมย่อย)` : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
                ลำดับที่
              </label>
              <input
                type="number"
                min={1}
                value={form.itemOrder}
                onChange={(e) => setForm((f) => ({ ...f, itemOrder: e.target.value }))}
                className="w-full px-3 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] tabular-nums focus:outline-none focus:border-[#1C2B4F]"
              />
            </div>
            <div>
              <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
                ปีงบประมาณ
              </label>
              <select
                value={form.fiscalYear}
                onChange={(e) => setForm((f) => ({ ...f, fiscalYear: e.target.value }))}
                className="w-full px-3 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
              >
                {fiscalYearOptions.map((fy) => (
                  <option key={fy} value={fy}>
                    {fy}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
                หน่วยดำเนินการ
              </label>
              <input
                type="text"
                list="project-status-unit-list"
                value={form.implementingUnit}
                onChange={(e) => setForm((f) => ({ ...f, implementingUnit: e.target.value }))}
                placeholder="เช่น กง. มาตรฐานฯ หรือชื่อกลุ่มงาน/ผู้รับผิดชอบ"
                className="w-full px-3 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
              />
              <datalist id="project-status-unit-list">
                {unitSuggestions.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </div>
          </div>

          <div>
            <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
              แผนงานงบประมาณ / ผลผลิต / โครงการ / กิจกรรม <span className="text-[#C83E2B]">*</span>
            </label>
            <textarea
              rows={2}
              required
              value={form.planProjectActivity}
              onChange={(e) => setForm((f) => ({ ...f, planProjectActivity: e.target.value }))}
              placeholder="เช่น ฝึกอบรมบุคลากรกรมการพัฒนาชุมชน หลักสูตรเสริมสมรรถนะพัฒนาการอำเภอ"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
                หน่วยนับ
              </label>
              <input
                type="text"
                value={form.unit}
                onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
                placeholder="เช่น รุ่น/คน/วัน"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
              />
            </div>
            <div>
              <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
                เป้าหมาย
              </label>
              <input
                type="text"
                value={form.target}
                onChange={(e) => setForm((f) => ({ ...f, target: e.target.value }))}
                placeholder="เช่น 1/76/5"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] tabular-nums focus:outline-none focus:border-[#1C2B4F]"
              />
            </div>
            <div>
              <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">
                งบประมาณ (บาท)
              </label>
              <input
                type="number"
                min={0}
                step="any"
                value={form.budget}
                onChange={(e) => setForm((f) => ({ ...f, budget: e.target.value }))}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] tabular-nums focus:outline-none focus:border-[#1C2B4F]"
              />
            </div>
          </div>

          {/* Quarters */}
          <div className="p-4 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] space-y-2.5">
            <p className="text-xs font-mitr font-medium text-[#1C2B4F]">ไตรมาสที่ดำเนินการ</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  ['q1', 'ไตรมาสที่ 1'],
                  ['q2', 'ไตรมาสที่ 2'],
                  ['q3', 'ไตรมาสที่ 3'],
                  ['q4', 'ไตรมาสที่ 4'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="inline-flex items-center gap-2 text-sm text-[#1C2B4F] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form[key]}
                    onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.checked }))}
                    className="w-4 h-4 accent-[#1C2B4F] rounded cursor-pointer"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Approval */}
          <div className="p-4 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] space-y-3">
            <p className="text-xs font-mitr font-medium text-[#1C2B4F]">สถานะ — อนุมัติดำเนินงาน</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-[#515D7D] mb-1">วัน เดือน ปี</label>
                <input
                  type="date"
                  value={form.approvalDate}
                  onChange={(e) => setForm((f) => ({ ...f, approvalDate: e.target.value }))}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#DFD9C8] bg-white text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#515D7D] mb-1">อนุมัติ / ยังไม่อนุมัติ</label>
                <select
                  value={form.approvalStatus}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, approvalStatus: e.target.value as ProjectStatusApproval }))
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-[#DFD9C8] bg-white text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
                >
                  {APPROVAL_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Operational & Refund & BPM checkboxes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] space-y-2.5">
              <p className="text-xs font-mitr font-medium text-[#1C2B4F]">ขั้นตอนดำเนินงาน</p>
              <div className="grid grid-cols-1 gap-2">
                {(
                  [
                    ['isLoan', 'ยืมเงิน'],
                    ['isProcurement', 'จัดซื้อ/จัดจ้าง'],
                    ['isHiredOperation', 'จ้างดำเนินงาน'],
                    ['isActivityCompleted', 'ดำเนินกิจกรรมแล้ว'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="inline-flex items-center gap-2 text-sm text-[#1C2B4F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form[key]}
                      onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.checked }))}
                      className="w-4 h-4 accent-[#1C2B4F] rounded cursor-pointer"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] space-y-2.5">
              <p className="text-xs font-mitr font-medium text-[#1C2B4F]">คืนเงิน และระบบ BPM</p>
              <div className="grid grid-cols-1 gap-2">
                {(
                  [
                    ['refundRemaining', 'คืนเงิน — เหลือจ่าย'],
                    ['refundBudget', 'คืนเงิน — งบประมาณ'],
                    ['recordedInBpm', 'บันทึกผลการดำเนินงานในระบบ BPM'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="inline-flex items-center gap-2 text-sm text-[#1C2B4F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form[key]}
                      onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.checked }))}
                      className="w-4 h-4 accent-[#1C2B4F] rounded cursor-pointer"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          {/* Sub-activities Section */}
          <div className="p-4 rounded-2xl bg-[#FAF8F2] border border-[#DFD9C8] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-mitr font-medium text-[#1C2B4F] flex items-center gap-1.5">
                  <ListTree className="w-4 h-4 text-[#F26B1D]" />
                  <span>รายกิจกรรมย่อย ({form.subActivities.length} รายการ)</span>
                </p>
                <p className="text-[11px] text-[#515D7D]">
                  เพิ่มหรือปรับปรุงรายกิจกรรมย่อยภายใต้โครงการนี้เพื่อติดตามไตรมาส งบประมาณ และความก้าวหน้ารายกิจกรรม
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {form.linkedProjectId &&
                  registryActivities.some((a) => a.projectId === form.linkedProjectId) && (
                    <button
                      type="button"
                      onClick={handlePullSubActivitiesFromRegistry}
                      className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                    >
                      <FolderSync className="w-3.5 h-3.5 btn-icon" />
                      <span>
                        ดึงกิจกรรมย่อยจากทะเบียน (
                        {registryActivities.filter((a) => a.projectId === form.linkedProjectId).length})
                      </span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={handleAddBlankSubActivity}
                  className="btn-pastel btn-primary px-3 py-1.5 text-xs"
                >
                  <Plus className="w-3.5 h-3.5 btn-icon" />
                  <span>เพิ่มกิจกรรมย่อย</span>
                </button>
              </div>
            </div>

            {form.subActivities.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#DFD9C8] bg-white px-4 py-4 text-center text-xs text-[#515D7D]">
                ยังไม่มีรายกิจกรรมย่อย — กดปุ่ม &ldquo;เพิ่มกิจกรรมย่อย&rdquo; เพื่อบันทึกรายการย่อยในโครงการนี้
              </div>
            ) : (
              <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
                {form.subActivities.map((sub, sIdx) => (
                  <div
                    key={sub.subActivityId}
                    className="rounded-xl border border-[#DFD9C8] bg-white p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mitr font-semibold text-[#1C2B4F]">
                        กิจกรรมย่อยที่ {sIdx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveSubActivityForm(sub.subActivityId)}
                        className="inline-flex items-center gap-1 text-xs text-[#C83E2B] hover:underline cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>ลบ</span>
                      </button>
                    </div>

                    <div>
                      <input
                        type="text"
                        value={sub.name}
                        onChange={(e) =>
                          handleUpdateSubActivityForm(sub.subActivityId, { name: e.target.value })
                        }
                        placeholder="ชื่อกิจกรรมย่อย *"
                        className="w-full px-3 py-2 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs sm:text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-[#515D7D] mb-1">หน่วยนับ</label>
                        <input
                          type="text"
                          value={sub.unit}
                          onChange={(e) =>
                            handleUpdateSubActivityForm(sub.subActivityId, { unit: e.target.value })
                          }
                          placeholder="กิจกรรม"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#515D7D] mb-1">เป้าหมาย</label>
                        <input
                          type="text"
                          value={sub.target}
                          onChange={(e) =>
                            handleUpdateSubActivityForm(sub.subActivityId, { target: e.target.value })
                          }
                          placeholder="1"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] tabular-nums focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#515D7D] mb-1">งบประมาณ (บาท)</label>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={sub.budget}
                          onChange={(e) =>
                            handleUpdateSubActivityForm(sub.subActivityId, { budget: e.target.value })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] tabular-nums focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#515D7D] mb-1">หน่วยดำเนินการ</label>
                        <input
                          type="text"
                          list="project-status-unit-list"
                          value={sub.implementingUnit}
                          onChange={(e) =>
                            handleUpdateSubActivityForm(sub.subActivityId, {
                              implementingUnit: e.target.value,
                            })
                          }
                          placeholder="กลุ่มงาน"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[#1C2B4F]">
                        {(['q1', 'q2', 'q3', 'q4'] as const).map((qKey, qIndex) => (
                          <label key={qKey} className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={sub[qKey]}
                              onChange={(e) =>
                                handleUpdateSubActivityForm(sub.subActivityId, {
                                  [qKey]: e.target.checked,
                                })
                              }
                              className="w-3.5 h-3.5 accent-[#1C2B4F] rounded cursor-pointer"
                            />
                            <span>Q{qIndex + 1}</span>
                          </label>
                        ))}
                        <label className="inline-flex items-center gap-1 cursor-pointer text-[#1E7E62] font-medium">
                          <input
                            type="checkbox"
                            checked={sub.isCompleted}
                            onChange={(e) =>
                              handleUpdateSubActivityForm(sub.subActivityId, {
                                isCompleted: e.target.checked,
                              })
                            }
                            className="w-3.5 h-3.5 accent-[#1E7E62] rounded cursor-pointer"
                          />
                          <span>ดำเนินกิจกรรมแล้ว</span>
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer text-[#243866]">
                          <input
                            type="checkbox"
                            checked={sub.recordedInBpm}
                            onChange={(e) =>
                              handleUpdateSubActivityForm(sub.subActivityId, {
                                recordedInBpm: e.target.checked,
                              })
                            }
                            className="w-3.5 h-3.5 accent-[#243866] rounded cursor-pointer"
                          />
                          <span>บันทึก BPM</span>
                        </label>
                      </div>

                      <select
                        value={sub.approvalStatus}
                        onChange={(e) =>
                          handleUpdateSubActivityForm(sub.subActivityId, {
                            approvalStatus: e.target.value as ProjectStatusApproval,
                          })
                        }
                        className="px-2.5 py-1 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#1C2B4F] focus:outline-none"
                      >
                        {APPROVAL_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>

                    <input
                      type="text"
                      value={sub.notes}
                      onChange={(e) =>
                        handleUpdateSubActivityForm(sub.subActivityId, { notes: e.target.value })
                      }
                      placeholder="หมายเหตุกิจกรรมย่อย (ถ้ามี)"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[#DFD9C8] bg-[#FAF8F2] text-xs text-[#515D7D] focus:outline-none"
                    />
                  </div>
                ))}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#1C2B4F] pt-1 px-1">
                  <span>
                    รวมงบประมาณกิจกรรมย่อย:{' '}
                    <strong className="text-[#F26B1D] tabular-nums">
                      {formatCurrency(
                        form.subActivities.reduce((sum, s) => sum + (Number(s.budget) || 0), 0)
                      )}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const sumBudget = form.subActivities.reduce(
                        (sum, s) => sum + (Number(s.budget) || 0),
                        0
                      );
                      setForm((f) => ({ ...f, budget: String(sumBudget) }));
                    }}
                    className="text-xs font-medium text-[#243866] hover:text-[#F26B1D] hover:underline cursor-pointer"
                  >
                    ใช้ยอดรวมนี้เป็นงบประมาณโครงการ
                  </button>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-mitr font-medium text-[#1C2B4F] mb-1.5">หมายเหตุ</label>
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder="รายละเอียดเพิ่มเติมหรือหมายเหตุ..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFD9C8] bg-[#FAF8F2] text-sm text-[#1C2B4F] focus:outline-none focus:border-[#1C2B4F]"
            />
          </div>

          <div className="flex flex-wrap-reverse sm:flex-nowrap items-center justify-end gap-3 pt-2 border-t border-[#DFD9C8]">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="btn-pastel btn-secondary px-5 py-2.5 text-sm w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-pastel btn-primary px-6 py-2.5 text-sm w-full sm:w-auto"
            >
              {saving ? 'กำลังบันทึก...' : editingItem ? 'บันทึกการแก้ไข' : 'บันทึกรายการ'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        loading={deleting}
        title="ยืนยันการลบรายการสถานะโครงการ"
        message={`ต้องการลบรายการ "${deleteTarget?.planProjectActivity || ''}" ออกจากตารางสถานะโครงการหรือไม่?`}
      />

      <ExternalStatusUpdateModal
        open={externalModalOpen}
        onClose={() => setExternalModalOpen(false)}
        items={items}
        initialTarget={externalTarget}
        settings={settings}
        notify={notify}
        onUpdated={async (updatedItem) => {
          setItems((prev) => {
            const next = prev.map((r) => (r.statusId === updatedItem.statusId ? updatedItem : r));
            setCachedApiData('/api/project-statuses', next);
            patchStartupSnapshot({ projectStatuses: next });
            return next;
          });
          await loadStatuses(true);
        }}
      />

      {/* Official Government A4 Summary Print Sheet */}
      <div className="hidden print:block">
        <div className="print-only-sheet font-sarabun text-[11.5px] leading-[1.45] text-[#111]">
          {/* Letterhead */}
          <div className="print-keep-together flex items-start gap-3 border-b-2 border-[#1C2B4F] pb-2.5 mb-3">
            {settings.logoUrl && (
              <TransparentLogo
                src={settings.logoUrl}
                alt={settings.schoolName}
                className="w-12 h-12 object-contain shrink-0"
              />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-[10.5px] text-[#444]">{settings.affiliation}</p>
              <h2 className="font-mitr font-semibold text-[15px] text-[#111] leading-snug">
                {settings.schoolName}
              </h2>
              <p className="text-[10.5px] text-[#444]">{settings.address}</p>
            </div>
            <div className="text-right text-[10.5px] tabular-nums shrink-0 leading-[1.4]">
              <p className="font-semibold text-[#111]">รายงานสรุปสถานะโครงการ</p>
              <p>ปีงบประมาณ: {filterFiscalYear || 'ทุกปีงบประมาณ'}</p>
              <p>พิมพ์เมื่อ: {formatThaiDateTime(new Date().toISOString())}</p>
            </div>
          </div>

          <div className="print-keep-together text-center mb-3">
            <h3 className="font-mitr font-semibold text-[14.5px] text-[#111]">
              รายงานสรุปสถานะการดำเนินงานโครงการ กิจกรรมย่อย และระบบ BPM
            </h3>
            <p className="text-[10.5px] text-[#333] mt-0.5">
              ไตรมาส: {filterQuarter ? `ไตรมาสที่ ${filterQuarter.slice(1)}` : 'ทั้งหมด (Q1–Q4)'} ·
              หน่วยดำเนินการ: {filterUnit || 'ทุกหน่วยดำเนินการ'} ·
              สถานะอนุมัติ: {filterApproval || 'ทั้งหมด'}
            </p>
          </div>

          {/* Section 1: Summary Metrics */}
          <div className="mb-3 print-keep-together">
            <h4 className="print-section-title font-mitr font-semibold text-[12.5px] text-[#1C2B4F] mb-1">
              1. สรุปภาพรวมสถานะโครงการและงบประมาณ
            </h4>
            <table className="w-full print-table-comfortable border-collapse border border-[#777] tabular-nums">
              <colgroup>
                <col style={{ width: '22%' }} />
                <col style={{ width: '28%' }} />
                <col style={{ width: '22%' }} />
                <col style={{ width: '28%' }} />
              </colgroup>
              <tbody>
                <tr>
                  <td className="border border-[#777] bg-[#F4F5F8] font-semibold">จำนวนโครงการ / กิจกรรม</td>
                  <td className="border border-[#777]">
                    {formatNumber(metrics.totalItems)} โครงการ ({formatNumber(metrics.totalSubActivities)} กิจกรรมย่อย)
                  </td>
                  <td className="border border-[#777] bg-[#F4F5F8] font-semibold">งบประมาณรวมทั้งหมด</td>
                  <td className="border border-[#777] text-right font-semibold print-nowrap">
                    {formatCurrency(metrics.totalBudget)} บาท
                  </td>
                </tr>
                <tr>
                  <td className="border border-[#777] bg-[#F4F5F8] font-semibold">สถานะอนุมัติดำเนินงาน</td>
                  <td className="border border-[#777]">
                    อนุมัติ {metrics.approvedCount} · รออนุมัติ {metrics.pendingApprovalCount} · ยังไม่ขอ{' '}
                    {metrics.notRequestedCount}
                  </td>
                  <td className="border border-[#777] bg-[#F4F5F8] font-semibold">ผลดำเนินงาน / กิจกรรมย่อย</td>
                  <td className="border border-[#777]">
                    โครงการ {metrics.completedCount}/{metrics.totalItems} · กิจกรรมย่อย{' '}
                    {metrics.completedSubActivities}/{metrics.totalSubActivities}
                  </td>
                </tr>
                <tr>
                  <td className="border border-[#777] bg-[#F4F5F8] font-semibold">ขั้นตอนการเงิน / พัสดุ</td>
                  <td className="border border-[#777]">
                    ยืม {metrics.loanCount} · จัดซื้อ/จ้าง {metrics.procurementCount} · จ้างฯ {metrics.hiredCount} · คืนเงิน{' '}
                    {metrics.refundRemainingCount + metrics.refundBudgetCount}
                  </td>
                  <td className="border border-[#777] bg-[#F4F5F8] font-semibold">บันทึกผลในระบบ BPM</td>
                  <td className="border border-[#777] print-nowrap">
                    บันทึกแล้ว {metrics.bpmCount} / {metrics.totalItems} โครงการ
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Section 2: Breakdown by Quarter & Implementing Unit */}
          <div className="mb-3 print-keep-together">
            <h4 className="print-section-title font-mitr font-semibold text-[12.5px] text-[#1C2B4F] mb-1">
              2. สรุปจำนวนรายการตามไตรมาสและหน่วยดำเนินการ
            </h4>
            <table className="w-full print-table-comfortable border-collapse border border-[#777] tabular-nums mb-2">
              <colgroup>
                <col style={{ width: '25%' }} />
                <col style={{ width: '25%' }} />
                <col style={{ width: '25%' }} />
                <col style={{ width: '25%' }} />
              </colgroup>
              <thead>
                <tr className="bg-[#EFEFEA]">
                  <th className="border border-[#777] text-center">ไตรมาสที่ 1 (ต.ค.–ธ.ค.)</th>
                  <th className="border border-[#777] text-center">ไตรมาสที่ 2 (ม.ค.–มี.ค.)</th>
                  <th className="border border-[#777] text-center">ไตรมาสที่ 3 (เม.ย.–มิ.ย.)</th>
                  <th className="border border-[#777] text-center">ไตรมาสที่ 4 (ก.ค.–ก.ย.)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q1Count} โครงการ</td>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q2Count} โครงการ</td>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q3Count} โครงการ</td>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q4Count} โครงการ</td>
                </tr>
              </tbody>
            </table>

            {unitSummaryRows.length > 0 && (
              <table className="w-full print-table-comfortable border-collapse border border-[#777] tabular-nums">
                <colgroup>
                  <col style={{ width: '37%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '11%' }} />
                </colgroup>
                <thead>
                  <tr className="bg-[#EFEFEA]">
                    <th className="border border-[#777] text-left">หน่วยดำเนินการ</th>
                    <th className="border border-[#777] text-center print-nowrap">โครงการ</th>
                    <th className="border border-[#777] text-right print-nowrap">งบประมาณ (บาท)</th>
                    <th className="border border-[#777] text-center print-nowrap">อนุมัติแล้ว</th>
                    <th className="border border-[#777] text-center print-nowrap">ทำแล้ว</th>
                    <th className="border border-[#777] text-center print-nowrap">BPM</th>
                  </tr>
                </thead>
                <tbody>
                  {unitSummaryRows.map((u) => (
                    <tr key={u.unitName}>
                      <td className="border border-[#777] font-semibold">{u.unitName}</td>
                      <td className="border border-[#777] text-center print-nowrap">{formatNumber(u.count)}</td>
                      <td className="border border-[#777] text-right print-nowrap">{formatCurrency(u.budget)}</td>
                      <td className="border border-[#777] text-center print-nowrap">{formatNumber(u.approved)}</td>
                      <td className="border border-[#777] text-center print-nowrap">{formatNumber(u.completed)}</td>
                      <td className="border border-[#777] text-center print-nowrap">{formatNumber(u.bpm)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Section 3: Complete Project Status & Sub-Activity Notes Table formatted cleanly for A4 */}
          <div className="mb-4">
            <h4 className="print-section-title font-mitr font-semibold text-[12.5px] text-[#1C2B4F] mb-1">
              3. ตารางรายละเอียดสถานะโครงการและกิจกรรมย่อย ({formatNumber(filteredItems.length)} โครงการ
              {metrics.totalSubActivities > 0 ? ` · ${formatNumber(metrics.totalSubActivities)} กิจกรรมย่อย` : ''})
            </h4>
            {filteredItems.length === 0 ? (
              <p className="text-[11px] text-[#444]">- ไม่มีรายการตามเงื่อนไขที่เลือก -</p>
            ) : (
              <table className="w-full print-table-fixed print-table-comfortable border-collapse border border-[#64748B] tabular-nums">
                <colgroup>
                  <col style={{ width: '31%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '10.5%' }} />
                  <col style={{ width: '10.5%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '17%' }} />
                </colgroup>
                <thead>
                  <tr className="bg-[#E8EBF0] text-[#111]">
                    <th className="border border-[#64748B] text-left">
                      <span className="block">ลำดับ / โครงการ / กิจกรรมย่อย</span>
                      <span className="block text-[7.5pt] font-normal text-[#334155]">(หน่วยดำเนินการ)</span>
                    </th>
                    <th className="border border-[#64748B] text-center">
                      <span className="block">หน่วยนับ</span>
                      <span className="block text-[7.5pt] font-normal text-[#334155]">เป้าหมาย</span>
                    </th>
                    <th className="border border-[#64748B] text-right">
                      <span className="block">งบประมาณ</span>
                      <span className="block text-[7.5pt] font-normal text-[#334155]">(บาท)</span>
                    </th>
                    <th className="border border-[#64748B] text-center">
                      <span className="block">ไตรมาส</span>
                      <span className="block text-[7.5pt] font-normal text-[#334155]">(Q1–Q4)</span>
                    </th>
                    <th className="border border-[#64748B] text-left">
                      <span className="block">สถานะดำเนินงาน</span>
                      <span className="block text-[7.5pt] font-normal text-[#334155]">(อนุมัติ / ขั้นตอน / BPM)</span>
                    </th>
                    <th className="border border-[#64748B] text-left">
                      <span className="block">หมายเหตุ</span>
                      <span className="block text-[7.5pt] font-normal text-[#334155]">(โครงการ / กิจกรรมย่อย)</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((row, idx) => {
                    const orderNum = row.itemOrder || idx + 1;
                    const subs = Array.isArray(row.subActivities) ? row.subActivities : [];
                    const processTags = [
                      row.isLoan ? 'ยืมเงิน' : '',
                      row.isProcurement ? 'จัดซื้อฯ' : '',
                      row.isHiredOperation ? 'จ้างฯ' : '',
                    ].filter(Boolean);
                    const refundTags = [
                      row.refundRemaining ? 'คืนเหลือจ่าย' : '',
                      row.refundBudget ? 'คืนงบฯ' : '',
                    ].filter(Boolean);

                    return (
                      <React.Fragment key={row.statusId}>
                        <tr className={subs.length > 0 ? 'print-parent-row print-parent-has-subs' : 'print-parent-row'}>
                          <td className="border border-[#64748B]">
                            <span className="block font-semibold text-[#111]">
                              {orderNum}. {row.planProjectActivity}
                            </span>
                            <span className="block text-[7.8pt] text-[#334155] mt-0.5">
                              หน่วย: {row.implementingUnit || '-'}
                              {subs.length > 0 ? ` · ${subs.length} กิจกรรมย่อย` : ''}
                            </span>
                          </td>
                          <td className="border border-[#64748B] text-center">
                            <span className="block text-[8pt] leading-[1.35]">{row.unit || '-'}</span>
                            {row.target && (
                              <span className="block text-[7.8pt] text-[#334155] leading-[1.35] mt-0.5">
                                {row.target}
                              </span>
                            )}
                          </td>
                          <td className="border border-[#64748B] text-right font-semibold print-nowrap">
                            {formatBudgetDisplay(row.budget)}
                          </td>
                          <td className="border border-[#64748B] text-center">
                            <div className="inline-grid grid-cols-2 gap-x-1.5 gap-y-0.5 text-[7.8pt] leading-[1.35] text-left">
                              <span className="print-nowrap">{row.q1 ? '☑' : '☐'} Q1</span>
                              <span className="print-nowrap">{row.q2 ? '☑' : '☐'} Q2</span>
                              <span className="print-nowrap">{row.q3 ? '☑' : '☐'} Q3</span>
                              <span className="print-nowrap">{row.q4 ? '☑' : '☐'} Q4</span>
                            </div>
                          </td>
                          <td className="border border-[#64748B] text-[7.9pt] leading-[1.42]">
                            <span className="block">
                              อนุมัติ: <strong>{row.approvalStatus}</strong>
                            </span>
                            {row.approvalDate && (
                              <span className="block text-[#334155]">
                                วันที่: {formatThaiDate(row.approvalDate)}
                              </span>
                            )}
                            <span className="block">
                              {row.isActivityCompleted ? '☑ ดำเนินกิจกรรมแล้ว' : '☐ รอดำเนินการ'}
                            </span>
                            <span className="block font-semibold">
                              {row.recordedInBpm ? '☑ บันทึก BPM แล้ว' : '☐ ยังไม่บันทึก BPM'}
                            </span>
                            {processTags.length > 0 && (
                              <span className="block text-[#334155]">ขั้น: {processTags.join(', ')}</span>
                            )}
                            {refundTags.length > 0 && (
                              <span className="block text-[#334155]">คืน: {refundTags.join(', ')}</span>
                            )}
                          </td>
                          <td className="border border-[#64748B] text-[8pt] leading-[1.45] text-[#111]">
                            {row.notes?.trim() ? (
                              <span className="block whitespace-pre-line">{row.notes.trim()}</span>
                            ) : (
                              <span className="text-[#64748B]">-</span>
                            )}
                          </td>
                        </tr>

                        {subs.map((sub, subIdx) => (
                          <tr key={sub.subActivityId} className="print-sub-row">
                            <td className="border border-[#94A3B8]">
                              <div className="pl-2.5 border-l-2 border-[#64748B]">
                                <span className="block text-[#111]">
                                  <span className="font-semibold text-[#1C2B4F]">
                                    {orderNum}.{subIdx + 1}
                                  </span>{' '}
                                  {sub.name}
                                </span>
                                {sub.implementingUnit &&
                                  sub.implementingUnit.trim() !== (row.implementingUnit || '').trim() && (
                                    <span className="block text-[7.6pt] text-[#475569]">
                                      หน่วย: {sub.implementingUnit}
                                    </span>
                                  )}
                              </div>
                            </td>
                            <td className="border border-[#94A3B8] text-center">
                              <span className="block text-[7.8pt] leading-[1.35]">
                                {sub.unit || row.unit || '-'}
                              </span>
                              {(sub.target || '') && (
                                <span className="block text-[7.6pt] text-[#475569] leading-[1.35] mt-0.5">
                                  {sub.target}
                                </span>
                              )}
                            </td>
                            <td className="border border-[#94A3B8] text-right print-nowrap">
                              {formatBudgetDisplay(sub.budget)}
                            </td>
                            <td className="border border-[#94A3B8] text-center">
                              <div className="inline-grid grid-cols-2 gap-x-1.5 gap-y-0.5 text-[7.6pt] leading-[1.35] text-left">
                                <span className="print-nowrap">{sub.q1 ? '☑' : '☐'} Q1</span>
                                <span className="print-nowrap">{sub.q2 ? '☑' : '☐'} Q2</span>
                                <span className="print-nowrap">{sub.q3 ? '☑' : '☐'} Q3</span>
                                <span className="print-nowrap">{sub.q4 ? '☑' : '☐'} Q4</span>
                              </div>
                            </td>
                            <td className="border border-[#94A3B8] text-[7.8pt] leading-[1.42]">
                              <span className="block">
                                อนุมัติ: {sub.approvalStatus || row.approvalStatus}
                              </span>
                              <span className="block">
                                {sub.isCompleted ? '☑ ดำเนินกิจกรรมแล้ว' : '☐ รอดำเนินการ'}
                              </span>
                              <span className="block">
                                {sub.recordedInBpm ? '☑ บันทึก BPM แล้ว' : '☐ ยังไม่บันทึก BPM'}
                              </span>
                            </td>
                            <td className="border border-[#94A3B8] text-[7.9pt] leading-[1.45] text-[#111]">
                              {sub.notes?.trim() ? (
                                <span className="block whitespace-pre-line">{sub.notes.trim()}</span>
                              ) : (
                                <span className="text-[#64748B]">-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </React.Fragment>
                    );
                  })}
                  <tr className="bg-[#E8EBF0] font-semibold">
                    <td colSpan={2} className="border border-[#64748B] text-right">
                      รวมทั้งหมด ({formatNumber(metrics.totalItems)} โครงการ · {formatNumber(metrics.totalSubActivities)}{' '}
                      กิจกรรมย่อย)
                    </td>
                    <td className="border border-[#64748B] text-right print-nowrap">
                      {formatBudgetDisplay(metrics.totalBudget)}
                    </td>
                    <td className="border border-[#64748B] text-center">
                      <div className="inline-grid grid-cols-2 gap-x-1 gap-y-0.5 text-[7.4pt] leading-[1.35] text-left">
                        <span className="print-nowrap">Q1:{metrics.q1Count}</span>
                        <span className="print-nowrap">Q2:{metrics.q2Count}</span>
                        <span className="print-nowrap">Q3:{metrics.q3Count}</span>
                        <span className="print-nowrap">Q4:{metrics.q4Count}</span>
                      </div>
                    </td>
                    <td className="border border-[#64748B] text-[7.8pt] leading-[1.42]">
                      <span className="block">
                        อนุมัติแล้ว {metrics.approvedCount}/{metrics.totalItems}
                      </span>
                      <span className="block">
                        โครงการทำแล้ว {metrics.completedCount}/{metrics.totalItems}
                      </span>
                      <span className="block">
                        กิจกรรมย่อย {metrics.completedSubActivities}/{metrics.totalSubActivities}
                      </span>
                      <span className="block">
                        บันทึก BPM {metrics.bpmCount}/{metrics.totalItems}
                      </span>
                    </td>
                    <td className="border border-[#64748B] text-center text-[#475569]">-</td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>

          {/* Signature Block */}
          <div className="print-keep-together grid grid-cols-2 gap-8 pt-4 text-center text-[11px]">
            <div className="space-y-5">
              <p className="whitespace-nowrap">ลงชื่อ ...................................... ผู้รายงาน</p>
              <div>
                <p className="whitespace-pre">(                                        )</p>
                <p className="text-[10px] text-[#444]">เจ้าหน้าที่ผู้รับผิดชอบโครงการ</p>
              </div>
            </div>
            <div className="space-y-5">
              <p className="whitespace-nowrap">ลงชื่อ ...................................... ผู้รับรอง</p>
              <div>
                <p className="whitespace-pre">
                  ({settings.executiveName || '                                        '})
                </p>
                <p className="text-[10px] text-[#444]">{settings.schoolName}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
