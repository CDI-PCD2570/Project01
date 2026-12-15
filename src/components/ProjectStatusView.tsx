import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ClipboardCheck,
  Download,
  Edit3,
  FolderSync,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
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
  DepartmentRecord,
  ProjectStatusApproval,
  ProjectStatusRecord,
  PublicSettings,
} from '../types';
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

interface StatusFormState {
  itemOrder: string;
  fiscalYear: string;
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
  });

  const [form, setForm] = useState<StatusFormState>(buildInitialForm);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRealtimeRefresh(() => {
    void loadStatuses(true);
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
        const hay = `${item.planProjectActivity} ${item.unit} ${item.target} ${item.implementingUnit} ${item.notes}`.toLowerCase();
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
      });
      setFormOpen(true);
    });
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

    setSaving(true);
    try {
      const payload = {
        ...form,
        linkedProjectId: editingItem?.linkedProjectId || '',
        createdAt: editingItem?.createdAt || undefined,
        itemOrder: Math.floor(orderNum),
        budget: budgetNum,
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
      notify('success', editingItem ? 'อัปเดตสถานะโครงการสำเร็จ' : 'เพิ่มรายการสถานะโครงการสำเร็จ');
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

  const handleImportFromProjects = () => {
    runProtected(() => {
      setImporting(true);
      void apiFetch<{ addedCount: number; items: ProjectStatusRecord[]; googleSynced?: boolean }>(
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
          if (res.data.addedCount > 0) {
            if (res.data.googleSynced === false) {
              notify(
                'warning',
                'ดึงข้อมูลสำเร็จ (รอซิงก์ Google Sheet)',
                `เพิ่ม ${res.data.addedCount} รายการในระบบแล้ว แต่การซิงก์ Google Sheet ล้มเหลวชั่วคราว`
              );
            } else {
              notify(
                'success',
                'ดึงข้อมูลและบันทึกลง Google Sheet สำเร็จ',
                `เพิ่ม ${res.data.addedCount} รายการเรียบร้อยแล้ว`
              );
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
    const rows = filteredItems.map((r, idx) => [
      r.itemOrder || idx + 1,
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
                      className="border border-[#B8B09C] px-2 py-2 text-center w-[86px] align-middle no-print"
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
                    return (
                      <tr
                        key={row.statusId}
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
                            title="คลิกเพื่อแก้ไขรายละเอียด"
                          >
                            {row.itemOrder || idx + 1}. {row.planProjectActivity}
                          </button>
                          {row.fiscalYear && (
                            <span className="block text-[11px] text-[#515D7D] mt-0.5">
                              ปีงบประมาณ {row.fiscalYear}
                            </span>
                          )}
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

      {/* Official Government A4 Summary Print Sheet */}
      <div className="hidden print:block">
        <div className="print-only-sheet font-sarabun text-[11.5px] leading-[1.45] text-[#111]">
          {/* Letterhead */}
          <div className="print-keep-together flex items-start gap-3 border-b-2 border-[#1C2B4F] pb-3 mb-4">
            {settings.logoUrl && (
              <TransparentLogo
                src={settings.logoUrl}
                alt={settings.schoolName}
                className="w-14 h-14 object-contain shrink-0"
              />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-[11px] text-[#444]">{settings.affiliation}</p>
              <h2 className="font-mitr font-semibold text-[16px] text-[#111] leading-snug">
                {settings.schoolName}
              </h2>
              <p className="text-[11px] text-[#444]">{settings.address}</p>
            </div>
            <div className="text-right text-[11px] tabular-nums shrink-0">
              <p className="font-semibold text-[#111]">รายงานสรุปสถานะโครงการ</p>
              <p>ปีงบประมาณ: {filterFiscalYear || 'ทุกปีงบประมาณ'}</p>
              <p>พิมพ์เมื่อ: {formatThaiDateTime(new Date().toISOString())}</p>
            </div>
          </div>

          <div className="print-keep-together text-center mb-4">
            <h3 className="font-mitr font-semibold text-[15px] text-[#111]">
              รายงานสรุปสถานะการดำเนินงานโครงการ แผนงานงบประมาณ และระบบ BPM
            </h3>
            <p className="text-[11px] text-[#333] mt-0.5">
              ไตรมาส: {filterQuarter ? `ไตรมาสที่ ${filterQuarter.slice(1)}` : 'ทั้งหมด (Q1–Q4)'} ·
              หน่วยดำเนินการ: {filterUnit || 'ทุกหน่วยดำเนินการ'} ·
              สถานะอนุมัติ: {filterApproval || 'ทั้งหมด'}
            </p>
          </div>

          {/* Section 1: Summary Metrics */}
          <div className="mb-4 print-keep-together">
            <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
              1. สรุปภาพรวมสถานะโครงการและงบประมาณ
            </h4>
            <table className="w-full print-table-fixed border-collapse border border-[#777] text-[11px] tabular-nums">
              <colgroup>
                <col style={{ width: '24%' }} />
                <col style={{ width: '26%' }} />
                <col style={{ width: '24%' }} />
                <col style={{ width: '26%' }} />
              </colgroup>
              <tbody>
                <tr>
                  <td className="border border-[#777] bg-[#F6F6F4] font-semibold">จำนวนโครงการ / กิจกรรม</td>
                  <td className="border border-[#777] print-nowrap">{formatNumber(metrics.totalItems)} รายการ</td>
                  <td className="border border-[#777] bg-[#F6F6F4] font-semibold">งบประมาณรวมทั้งหมด</td>
                  <td className="border border-[#777] text-right font-semibold print-nowrap">
                    {formatCurrency(metrics.totalBudget)} บาท
                  </td>
                </tr>
                <tr>
                  <td className="border border-[#777] bg-[#F6F6F4] font-semibold">สถานะอนุมัติดำเนินงาน</td>
                  <td className="border border-[#777]">
                    อนุมัติแล้ว {metrics.approvedCount} · รออนุมัติ {metrics.pendingApprovalCount} · ยังไม่ขอ{' '}
                    {metrics.notRequestedCount}
                  </td>
                  <td className="border border-[#777] bg-[#F6F6F4] font-semibold">ขั้นตอนการดำเนินงาน</td>
                  <td className="border border-[#777]">
                    ยืมเงิน {metrics.loanCount} · จัดซื้อ/จ้าง {metrics.procurementCount} · จ้างฯ {metrics.hiredCount} ·
                    ทำแล้ว {metrics.completedCount}
                  </td>
                </tr>
                <tr>
                  <td className="border border-[#777] bg-[#F6F6F4] font-semibold">การคืนเงิน</td>
                  <td className="border border-[#777] print-nowrap">
                    เหลือจ่าย {metrics.refundRemainingCount} · งบประมาณ {metrics.refundBudgetCount} รายการ
                  </td>
                  <td className="border border-[#777] bg-[#F6F6F4] font-semibold">บันทึกผลในระบบ BPM</td>
                  <td className="border border-[#777] print-nowrap">
                    บันทึกแล้ว {metrics.bpmCount} / {metrics.totalItems} รายการ
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Section 2: Breakdown by Quarter & Implementing Unit */}
          <div className="mb-4 print-keep-together">
            <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
              2. สรุปจำนวนรายการตามไตรมาสและหน่วยดำเนินการ
            </h4>
            <table className="w-full print-table-compact border-collapse border border-[#777] tabular-nums mb-2">
              <thead>
                <tr className="bg-[#EFEFEA]">
                  <th className="border border-[#777] text-center">ไตรมาสที่ 1</th>
                  <th className="border border-[#777] text-center">ไตรมาสที่ 2</th>
                  <th className="border border-[#777] text-center">ไตรมาสที่ 3</th>
                  <th className="border border-[#777] text-center">ไตรมาสที่ 4</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q1Count} รายการ</td>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q2Count} รายการ</td>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q3Count} รายการ</td>
                  <td className="border border-[#777] text-center print-nowrap">{metrics.q4Count} รายการ</td>
                </tr>
              </tbody>
            </table>

            {unitSummaryRows.length > 0 && (
              <table className="w-full print-table-compact border-collapse border border-[#777] tabular-nums">
                <thead>
                  <tr className="bg-[#EFEFEA]">
                    <th className="border border-[#777] text-left">หน่วยดำเนินการ</th>
                    <th className="border border-[#777] text-center print-nowrap">จำนวนรายการ</th>
                    <th className="border border-[#777] text-right print-nowrap">งบประมาณ (บาท)</th>
                    <th className="border border-[#777] text-center print-nowrap">อนุมัติแล้ว</th>
                    <th className="border border-[#777] text-center print-nowrap">ดำเนินกิจกรรมแล้ว</th>
                    <th className="border border-[#777] text-center print-nowrap">บันทึกผล BPM</th>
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

          {/* Section 3: Complete Project Status Table formatted cleanly for A4 */}
          <div className="mb-5">
            <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
              3. ตารางรายละเอียดสถานะโครงการ ({formatNumber(filteredItems.length)} รายการ)
            </h4>
            {filteredItems.length === 0 ? (
              <p className="text-[11px] text-[#444]">- ไม่มีรายการตามเงื่อนไขที่เลือก -</p>
            ) : (
              <table className="w-full print-table-compact border-collapse border border-[#777] tabular-nums">
                <thead>
                  <tr className="bg-[#EFEFEA]">
                    <th className="border border-[#777] text-left">
                      แผนงานงบประมาณ / ผลผลิต / โครงการ / กิจกรรม
                      <span className="block text-[7.5pt] font-normal">(หน่วยดำเนินการ)</span>
                    </th>
                    <th className="border border-[#777] text-center print-nowrap">
                      หน่วยนับ
                      <span className="block text-[7.5pt] font-normal">/ เป้าหมาย</span>
                    </th>
                    <th className="border border-[#777] text-right print-nowrap">งบประมาณ</th>
                    <th className="border border-[#777] text-center print-nowrap">ไตรมาส 1–4</th>
                    <th className="border border-[#777] text-center print-nowrap">อนุมัติดำเนินงาน</th>
                    <th className="border border-[#777] text-left print-nowrap">สถานะดำเนินงาน</th>
                    <th className="border border-[#777] text-left print-nowrap">คืนเงิน / BPM</th>
                    <th className="border border-[#777] text-left">หมายเหตุ</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((row, idx) => (
                    <tr key={row.statusId}>
                      <td className="border border-[#777]">
                        <span className="block font-semibold">
                          {row.itemOrder || idx + 1}. {row.planProjectActivity}
                        </span>
                        <span className="block text-[7.5pt] text-[#444]">
                          หน่วยดำเนินการ: {row.implementingUnit || '-'}
                        </span>
                      </td>
                      <td className="border border-[#777] text-center">
                        <span className="block print-nowrap">{row.unit || '-'}</span>
                        <span className="block text-[7.5pt] text-[#333] print-nowrap">{row.target || '-'}</span>
                      </td>
                      <td className="border border-[#777] text-right font-semibold print-nowrap">
                        {formatBudgetDisplay(row.budget)}
                      </td>
                      <td className="border border-[#777] text-center text-[7.5pt] leading-[1.35]">
                        <span className="block print-nowrap">
                          {row.q1 ? '☑' : '☐'} Q1 &nbsp;{row.q2 ? '☑' : '☐'} Q2
                        </span>
                        <span className="block print-nowrap">
                          {row.q3 ? '☑' : '☐'} Q3 &nbsp;{row.q4 ? '☑' : '☐'} Q4
                        </span>
                      </td>
                      <td className="border border-[#777] text-center">
                        <span className="block font-semibold print-nowrap">{row.approvalStatus}</span>
                        <span className="block text-[7.5pt] text-[#444] print-nowrap">
                          {row.approvalDate ? formatThaiDate(row.approvalDate) : 'ยังไม่ระบุวันที่'}
                        </span>
                      </td>
                      <td className="border border-[#777] text-[7.5pt] leading-[1.35]">
                        <span className="block print-nowrap">{row.isLoan ? '☑' : '☐'} ยืมเงิน</span>
                        <span className="block print-nowrap">{row.isProcurement ? '☑' : '☐'} จัดซื้อ/จัดจ้าง</span>
                        <span className="block print-nowrap">{row.isHiredOperation ? '☑' : '☐'} จ้างดำเนินงาน</span>
                        <span className="block print-nowrap">{row.isActivityCompleted ? '☑' : '☐'} ดำเนินกิจกรรมแล้ว</span>
                      </td>
                      <td className="border border-[#777] text-[7.5pt] leading-[1.35]">
                        <span className="block print-nowrap">{row.refundRemaining ? '☑' : '☐'} คืน: เหลือจ่าย</span>
                        <span className="block print-nowrap">{row.refundBudget ? '☑' : '☐'} คืน: งบประมาณ</span>
                        <span className="block print-nowrap font-semibold">
                          {row.recordedInBpm ? '☑' : '☐'} บันทึก BPM
                        </span>
                      </td>
                      <td className="border border-[#777] text-[7.5pt] text-[#333]">{row.notes || '-'}</td>
                    </tr>
                  ))}
                  <tr className="bg-[#F6F6F4] font-semibold">
                    <td colSpan={2} className="border border-[#777] text-right">
                      รวมทั้งหมด ({formatNumber(metrics.totalItems)} รายการ)
                    </td>
                    <td className="border border-[#777] text-right print-nowrap">
                      {formatBudgetDisplay(metrics.totalBudget)}
                    </td>
                    <td className="border border-[#777] text-center text-[7.5pt] print-nowrap">
                      Q1:{metrics.q1Count} Q2:{metrics.q2Count} Q3:{metrics.q3Count} Q4:{metrics.q4Count}
                    </td>
                    <td className="border border-[#777] text-center text-[7.5pt] print-nowrap">
                      อนุมัติ {metrics.approvedCount}/{metrics.totalItems}
                    </td>
                    <td className="border border-[#777] text-[7.5pt] print-nowrap">
                      ดำเนินแล้ว {metrics.completedCount}/{metrics.totalItems}
                    </td>
                    <td className="border border-[#777] text-[7.5pt] print-nowrap">
                      BPM {metrics.bpmCount}/{metrics.totalItems}
                    </td>
                    <td className="border border-[#777]" />
                  </tr>
                </tbody>
              </table>
            )}
          </div>

          {/* Signature Block */}
          <div className="print-keep-together grid grid-cols-2 gap-8 pt-4 text-center text-[11.5px]">
            <div className="space-y-6">
              <p>ลงชื่อ ............................................... ผู้รายงาน</p>
              <div>
                <p className="whitespace-pre">(                                        )</p>
                <p className="text-[10.5px] text-[#444]">เจ้าหน้าที่ผู้รับผิดชอบโครงการ</p>
              </div>
            </div>
            <div className="space-y-6">
              <p>ลงชื่อ ............................................... ผู้รับรอง</p>
              <div>
                <p className="whitespace-pre">
                  ({settings.executiveName || '                                        '})
                </p>
                <p className="text-[10.5px] text-[#444]">{settings.schoolName}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
