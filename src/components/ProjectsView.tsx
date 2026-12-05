import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Copy,
  Download,
  Edit3,
  Eye,
  FolderKanban,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  apiFetch,
  fetchProtectedBlob,
  formatCurrency,
  formatThaiDate,
  getCachedApiData,
  isApiCacheFresh,
  preloadApiGet,
  triggerBlobDownload,
} from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import { RESPONSIBLE_GROUPS } from '../types';
import type { DepartmentRecord, ProjectRecord, PublicSettings, UserRecord } from '../types';
import {
  ConfirmationModal,
  Modal,
  PaginationBar,
  SkeletonTable,
  StatusIndicator,
} from './UiKit';

interface ProjectFormState {
  projectCode: string;
  name: string;
  fiscalYear: string;
  planName: string;
  departmentId: string;
  responsibleUserId: string;
  responsibleName: string;
  coResponsible: string;
  rationale: string;
  objectives: string;
  quantitativeTarget: string;
  qualitativeTarget: string;
  targetGroup: string;
  location: string;
  startDate: string;
  endDate: string;
  budget: string;
  budgetSource: string;
  kpi: string;
  expectedOutcome: string;
  status: string;
  progressPercent: string;
  notes: string;
}

export function ProjectsView({
  user,
  settings,
  departments,
  users,
  isUnlocked = false,
  onRequireUnlock,
  onOpenProject,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  departments: DepartmentRecord[];
  users: UserRecord[];
  isUnlocked?: boolean;
  onRequireUnlock?: (onUnlocked?: () => void) => boolean;
  onOpenProject: (projectId: string) => void;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const runProtected = (fn: () => void) => {
    if (onRequireUnlock) {
      onRequireUnlock(fn);
    } else {
      fn();
    }
  };
  void isUnlocked;
  const [projects, setProjects] = useState<ProjectRecord[]>(
    () => getCachedApiData<ProjectRecord[]>('/api/projects') ?? []
  );
  const [loading, setLoading] = useState(() => !getCachedApiData<ProjectRecord[]>('/api/projects'));

  // Filters & Sort
  const [search, setSearch] = useState('');
  const [filterFiscalYear, setFilterFiscalYear] = useState('');
  const [filterDept, setFilterDept] = useState(user.role === 'head' ? user.departmentId : '');
  const [filterResponsible, setFilterResponsible] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterStartFrom, setFilterStartFrom] = useState('');
  const [filterEndTo, setFilterEndTo] = useState('');
  const [sortBy, setSortBy] = useState<'createdAt' | 'name' | 'budget' | 'progressPercent'>('createdAt');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [page, setPage] = useState(1);
  const pageSize = 8;

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const isOpenMode = user.userId === 'PUBLIC-USER' || user.role === 'admin';

  const buildInitialForm = (): ProjectFormState => ({
    projectCode: `PRJ-${settings.defaultFiscalYear}-${String(projects.length + 1).padStart(3, '0')}`,
    name: '',
    fiscalYear: '',
    planName: '',
    departmentId: user.departmentId || departments[0]?.departmentId || '',
    responsibleUserId: user.userId === 'PUBLIC-USER' ? users[0]?.userId || 'PUBLIC-USER' : user.userId,
    responsibleName: RESPONSIBLE_GROUPS[0],
    coResponsible: '',
    rationale: '',
    objectives: '',
    quantitativeTarget: '',
    qualitativeTarget: '',
    targetGroup: '',
    location: settings.schoolName,
    startDate: `${new Date().getFullYear()}-01-01`,
    endDate: `${new Date().getFullYear()}-09-30`,
    budget: '0',
    budgetSource: settings.budgetTypes[0] || '',
    kpi: '',
    expectedOutcome: '',
    status: settings.projectStatuses[0] || 'กำลังดำเนินงาน',
    progressPercent: '0',
    notes: '',
  });

  const [form, setForm] = useState<ProjectFormState>(buildInitialForm);

  const loadProjects = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<ProjectRecord[]>('/api/projects');
      if (res.success && res.data) {
        setProjects(res.data);
      } else if (!silent) {
        notify('error', 'โหลดโครงการไม่สำเร็จ', res.message);
      }
    } catch {
      if (!silent) notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถโหลดรายการโครงการได้');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const cached = getCachedApiData<ProjectRecord[]>('/api/projects');
    if (cached && isApiCacheFresh('/api/projects', 3500)) {
      return;
    }
    void loadProjects(Boolean(cached));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRealtimeRefresh(() => {
    void loadProjects(true);
  });

  const canEditProject = (p: ProjectRecord) => {
    if (isOpenMode) return true;
    if (user.role === 'head' && p.departmentId === user.departmentId) return true;
    return (
      p.responsibleUserId === user.userId ||
      p.createdBy === user.userId ||
      (p.coResponsible || '').includes(user.fullName)
    );
  };

  const openCreateModal = () => {
    setEditingProject(null);
    setForm(buildInitialForm());
    setFormOpen(true);
  };

  const openEditModal = (p: ProjectRecord) => {
    runProtected(() => {
      setEditingProject(p);
      setForm({
        projectCode: p.projectCode,
        name: p.name,
        fiscalYear: p.fiscalYear,
        planName: p.planName,
        departmentId: p.departmentId,
        responsibleUserId: p.responsibleUserId,
        responsibleName: p.responsibleName,
        coResponsible: p.coResponsible,
        rationale: p.rationale,
        objectives: p.objectives,
        quantitativeTarget: p.quantitativeTarget,
        qualitativeTarget: p.qualitativeTarget,
        targetGroup: p.targetGroup,
        location: p.location,
        startDate: p.startDate,
        endDate: p.endDate,
        budget: String(p.budget),
        budgetSource: p.budgetSource,
        kpi: p.kpi,
        expectedOutcome: p.expectedOutcome,
        status: p.status,
        progressPercent: String(p.progressPercent),
        notes: p.notes,
      });
      setFormOpen(true);
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const budgetNum = Number(form.budget);
    const progNum = Number(form.progressPercent);
    if (!form.projectCode.trim() || !form.name.trim() || !form.fiscalYear.trim() || !form.departmentId || !form.startDate || !form.endDate) {
      notify('warning', 'ข้อมูลไม่ครบถ้วน', 'กรุณากรอกรหัส ชื่อโครงการ ปีงบประมาณ กลุ่มงาน และระยะเวลาดำเนินการ');
      return;
    }
    if (Number.isNaN(budgetNum) || budgetNum < 0) {
      notify('warning', 'งบประมาณไม่ถูกต้อง', 'งบประมาณต้องเป็นตัวเลขและไม่ติดลบ');
      return;
    }
    if (form.endDate < form.startDate) {
      notify('warning', 'วันที่ไม่ถูกต้อง', 'วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น');
      return;
    }
    if (Number.isNaN(progNum) || progNum < 0 || progNum > 100) {
      notify('warning', 'ความก้าวหน้าไม่ถูกต้อง', 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0-100');
      return;
    }

    setSaving(true);
    try {
      const payload = { ...form, budget: budgetNum, progressPercent: progNum };
      const res = editingProject
        ? await apiFetch<ProjectRecord>(`/api/projects/${editingProject.projectId}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await apiFetch<ProjectRecord>('/api/projects', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
      if (!res.success) {
        notify('error', 'บันทึกโครงการไม่สำเร็จ', res.message);
        return;
      }
      const saved = res.data;
      if (saved) {
        setProjects((prev) =>
          editingProject ? prev.map((p) => (p.projectId === saved.projectId ? saved : p)) : [saved, ...prev]
        );
      }
      setFormOpen(false);
      notify('success', editingProject ? 'แก้ไขโครงการสำเร็จ' : 'สร้างโครงการสำเร็จ');
      void loadProjects(true);
    } catch {
      notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถบันทึกข้อมูลได้');
    } finally {
      setSaving(false);
    }
  };

  const executeCopy = async (p: ProjectRecord) => {
    try {
      const res = await apiFetch<ProjectRecord>(`/api/projects/${p.projectId}/copy`, { method: 'POST' });
      if (!res.success) {
        notify('error', 'คัดลอกโครงการไม่สำเร็จ', res.message);
        return;
      }
      if (res.data) {
        setProjects((prev) => [res.data!, ...prev]);
      }
      notify('success', 'คัดลอกโครงการสำเร็จ', `สร้างสำเนาของ "${p.name}" แล้ว`);
      void loadProjects(true);
    } catch {
      notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถคัดลอกโครงการได้');
    }
  };

  const handleCopy = (p: ProjectRecord) => {
    void executeCopy(p);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.projectId;
    setDeleting(true);
    try {
      const res = await apiFetch(`/api/projects/${targetId}`, { method: 'DELETE' });
      if (!res.success) {
        notify('error', 'ลบโครงการไม่สำเร็จ', res.message);
        return;
      }
      setProjects((prev) => prev.filter((p) => p.projectId !== targetId));
      setDeleteTarget(null);
      notify('success', 'ลบโครงการเรียบร้อยแล้ว');
      void loadProjects(true);
    } catch {
      notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถลบโครงการได้');
    } finally {
      setDeleting(false);
    }
  };

  const handleExportDepartment = async () => {
    const deptId = filterDept || user.departmentId;
    if (!deptId) return;
    try {
      const { blob, filename } = await fetchProtectedBlob(`/api/departments/${deptId}/export`);
      triggerBlobDownload(blob, filename || `department_${deptId}.csv`);
      notify('success', 'ดาวน์โหลดข้อมูลฝ่ายสำเร็จ');
    } catch (err) {
      notify('error', 'ดาวน์โหลดไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  const deferredSearch = useDeferredValue(search);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return projects
      .filter((p) => {
        if (q) {
          const hit =
            p.name.toLowerCase().includes(q) ||
            p.projectCode.toLowerCase().includes(q) ||
            p.responsibleName.toLowerCase().includes(q) ||
            (p.planName || '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (filterFiscalYear && p.fiscalYear !== filterFiscalYear) return false;
        if (filterDept && p.departmentId !== filterDept) return false;
        if (filterResponsible && p.responsibleName !== filterResponsible) return false;
        if (filterStatus && p.status !== filterStatus) return false;
        if (filterStartFrom && p.startDate < filterStartFrom) return false;
        if (filterEndTo && p.endDate > filterEndTo) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortBy === 'budget') cmp = Number(a.budget) - Number(b.budget);
        else if (sortBy === 'progressPercent') cmp = Number(a.progressPercent) - Number(b.progressPercent);
        else if (sortBy === 'name') cmp = a.name.localeCompare(b.name, 'th');
        else cmp = a.createdAt.localeCompare(b.createdAt);
        return sortDir === 'asc' ? cmp : -cmp;
      });
  }, [projects, deferredSearch, filterFiscalYear, filterDept, filterResponsible, filterStatus, filterStartFrom, filterEndTo, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const fiscalYearOptions = useMemo(
    () => settings.fiscalYears.filter((fy) => fy.trim() !== 'พ.ศ. 2570'),
    [settings.fiscalYears]
  );

  const responsibleOptions = useMemo(() => {
    const set = new Set<string>(RESPONSIBLE_GROUPS);
    projects.forEach((p) => {
      if (p.responsibleName) set.add(p.responsibleName);
    });
    return Array.from(set);
  }, [projects]);

  const clearFilters = () => {
    setSearch('');
    setFilterFiscalYear('');
    setFilterDept(user.role === 'head' ? user.departmentId : '');
    setFilterResponsible('');
    setFilterStatus('');
    setFilterStartFrom('');
    setFilterEndTo('');
    setPage(1);
  };

  return (
    <div className="space-y-5 animate-content-in">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-purple flex items-center justify-center text-white shrink-0">
            <FolderKanban className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">จัดการโครงการ</h2>
            <p className="text-xs text-[#515D7D]">
              เพิ่ม แก้ไข คัดลอก ตรวจสอบ และติดตามการดำเนินงานโครงการทั้งหมด
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {(isOpenMode || user.role === 'head') && (
            <button
              type="button"
              onClick={handleExportDepartment}
              className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
            >
              <Download className="w-4 h-4 btn-icon" />
              ดาวน์โหลดข้อมูลฝ่าย (CSV)
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="btn-pastel btn-purple px-5 py-2.5 text-sm"
          >
            <Plus className="w-4 h-4 btn-icon" />
            เพิ่มโครงการใหม่
          </button>
        </div>
      </div>

      {/* Search & Multi-Filter Panel */}
      <div className="pastel-card p-5 space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-[#515D7D] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="ค้นหารหัส ชื่อโครงการ แผนงาน..."
              className="w-full pl-10 pr-4 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
            />
          </div>

          <select
            value={filterFiscalYear}
            onChange={(e) => {
              setFilterFiscalYear(e.target.value);
              setPage(1);
            }}
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
          >
            <option value="">ทุกปีงบประมาณ</option>
            {fiscalYearOptions.map((fy) => (
              <option key={fy} value={fy}>
                ปีงบประมาณ {fy}
              </option>
            ))}
          </select>

          <select
            value={filterDept}
            disabled={user.role === 'head'}
            onChange={(e) => {
              setFilterDept(e.target.value);
              setPage(1);
            }}
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none disabled:opacity-65"
          >
            <option value="">ทุกกลุ่มงาน</option>
            {departments.map((d) => (
              <option key={d.departmentId} value={d.departmentId}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            value={filterStatus}
            onChange={(e) => {
              setFilterStatus(e.target.value);
              setPage(1);
            }}
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
          >
            <option value="">ทุกสถานะ</option>
            {settings.projectStatuses.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
          <select
            value={filterResponsible}
            onChange={(e) => {
              setFilterResponsible(e.target.value);
              setPage(1);
            }}
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
          >
            <option value="">ผู้รับผิดชอบทั้งหมด</option>
            {responsibleOptions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <input
            type="date"
            value={filterStartFrom}
            onChange={(e) => {
              setFilterStartFrom(e.target.value);
              setPage(1);
            }}
            aria-label="ตั้งแต่วันที่"
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
          />

          <input
            type="date"
            value={filterEndTo}
            onChange={(e) => {
              setFilterEndTo(e.target.value);
              setPage(1);
            }}
            aria-label="ถึงวันที่"
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
          />

          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="flex-1 px-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
            >
              <option value="createdAt">เรียงตามวันที่สร้าง</option>
              <option value="name">เรียงตามชื่อโครงการ</option>
              <option value="budget">เรียงตามงบประมาณ</option>
              <option value="progressPercent">เรียงตามความก้าวหน้า</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              className="btn-pastel btn-secondary p-2.5"
              title="สลับลำดับ"
            >
              <ArrowUpDown className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={clearFilters}
            className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
          >
            <RotateCcw className="w-4 h-4 btn-icon" />
            ล้างตัวกรอง
          </button>
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <SkeletonTable rows={6} />
      ) : (
        <div className="pastel-card p-5 sm:p-6">
          {paged.length === 0 ? (
            <div className="text-center py-14 space-y-3">
              <p className="font-mitr text-base text-[#1C2B4F]">ยังไม่มีรายการโครงการที่ตรงกับเงื่อนไข</p>
              <p className="text-sm text-[#515D7D]">
                คลิกปุ่ม “เพิ่มโครงการใหม่” เพื่อเริ่มต้นบันทึกโครงการแรกในระบบ
              </p>
              <button
                type="button"
                onClick={openCreateModal}
                className="btn-pastel btn-purple px-5 py-2.5 text-sm mt-2"
              >
                <Plus className="w-4 h-4" />
                เพิ่มโครงการใหม่
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[920px]">
                <thead>
                  <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                    <th className="py-3 px-3 font-medium">รหัส / ชื่อโครงการ</th>
                    <th className="py-3 px-3 font-medium">กลุ่มงาน · ปี</th>
                    <th className="py-3 px-3 font-medium">ผู้รับผิดชอบ</th>
                    <th className="py-3 px-3 font-medium text-right">งบประมาณ</th>
                    <th className="py-3 px-3 font-medium text-right">เบิกจ่ายแล้ว</th>
                    <th className="py-3 px-3 font-medium">ความก้าวหน้า</th>
                    <th className="py-3 px-3 font-medium">สถานะ / ตรวจสอบ</th>
                    <th className="py-3 px-3 font-medium text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DFD9C8] text-sm">
                  {paged.map((p) => {
                    const editable = canEditProject(p);
                    return (
                      <tr key={p.projectId} className="hover:bg-[#FAF8F2]/80 transition-colors">
                        <td className="py-3.5 px-3 max-w-[260px]">
                          <button
                            type="button"
                            onClick={() => onOpenProject(p.projectId)}
                            onMouseEnter={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                            onFocus={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                            className="text-left group cursor-pointer"
                          >
                            <p className="text-xs text-[#1C2B4F] font-medium tabular-nums">
                              {p.projectCode}
                            </p>
                            <p className="font-medium text-[#1C2B4F] group-hover:text-[#1C2B4F] transition-colors line-clamp-2">
                              {p.name}
                            </p>
                          </button>
                        </td>
                        <td className="py-3.5 px-3 text-xs text-[#515D7D]">
                          <p className="text-[#1C2B4F] font-medium">{p.departmentName}</p>
                          <p className="tabular-nums mt-0.5">
                            ปี {p.fiscalYear} · {formatThaiDate(p.endDate)}
                          </p>
                        </td>
                        <td className="py-3.5 px-3 text-xs text-[#1C2B4F]">{p.responsibleName}</td>
                        <td className="py-3.5 px-3 text-right tabular-nums font-medium text-[#1C2B4F]">
                          {formatCurrency(p.budget)}
                        </td>
                        <td className="py-3.5 px-3 text-right tabular-nums text-[#1C2B4F] font-medium">
                          {formatCurrency(p.spentAmount)}
                        </td>
                        <td className="py-3.5 px-3 w-36">
                          <div className="flex items-center justify-between text-xs mb-1 tabular-nums">
                            <span className="text-[#515D7D]">สำเร็จ</span>
                            <span className="font-mitr font-medium text-[#F26B1D]">{p.progressPercent}%</span>
                          </div>
                          <div className="h-2 rounded-full bg-[#DFD9C8] overflow-hidden">
                            <div
                              className="h-full rounded-full grad-teal"
                              style={{ width: `${p.progressPercent}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-3.5 px-3">
                          <div className="space-y-1">
                            <StatusIndicator status={p.isDelayed ? 'ล่าช้า' : p.status} />
                            <div>
                              <StatusIndicator status={p.approvalStatus} />
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-3">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenProject(p.projectId)}
                              onMouseEnter={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                              onFocus={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                              className="btn-pastel btn-primary px-2.5 py-1.5 text-xs"
                              title="ดูรายละเอียด"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              รายละเอียด
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopy(p)}
                              className="btn-pastel btn-secondary p-1.5"
                              title="คัดลอกโครงการ"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            {editable && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(p)}
                                  className="btn-pastel btn-warning p-1.5"
                                  title="แก้ไขโครงการ"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => runProtected(() => setDeleteTarget(p))}
                                  className="btn-pastel btn-danger p-1.5"
                                  title="ลบโครงการ"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <PaginationBar
            page={safePage}
            totalPages={totalPages}
            totalItems={filtered.length}
            onPageChange={setPage}
          />
        </div>
      )}

      {/* Create / Edit Project Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingProject ? 'แก้ไขข้อมูลโครงการ' : 'เพิ่มโครงการใหม่'}
        subtitle="กรอกรายละเอียดโครงการให้ครบถ้วนเพื่อใช้ติดตามงบประมาณและออกรายงานราชการ"
        maxWidth="max-w-4xl"
      >
        <form onSubmit={handleSave} className="space-y-5 w-full min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="min-w-0">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1.5">รหัสโครงการ *</label>
              <input
                type="text"
                value={form.projectCode}
                onChange={(e) => setForm({ ...form, projectCode: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
                required
              />
            </div>
            <div className="md:col-span-2 min-w-0">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1.5">ชื่อโครงการ *</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm focus:bg-white focus:border-[#1C2B4F] focus:outline-none"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ปีงบประมาณ *</label>
              <select
                value={form.fiscalYear}
                onChange={(e) => setForm({ ...form, fiscalYear: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                required
              >
                <option value="" />
                {!fiscalYearOptions.includes(form.fiscalYear) && form.fiscalYear && (
                  <option value={form.fiscalYear}>{form.fiscalYear}</option>
                )}
                {fiscalYearOptions.map((fy) => (
                  <option key={fy} value={fy}>
                    {fy}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กลุ่มงาน *</label>
              <select
                value={form.departmentId}
                disabled={!isOpenMode}
                onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none disabled:opacity-65"
              >
                {!departments.some((d) => d.departmentId === form.departmentId) && form.departmentId && (
                  <option value={form.departmentId}>{editingProject?.departmentName || form.departmentId}</option>
                )}
                {departments.map((d) => (
                  <option key={d.departmentId} value={d.departmentId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แผนงาน / ยุทธศาสตร์</label>
              <input
                type="text"
                value={form.planName}
                onChange={(e) => setForm({ ...form, planName: e.target.value })}
                placeholder="เช่น แผนพัฒนาคุณภาพผู้เรียน"
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้รับผิดชอบโครงการ *</label>
              <select
                value={form.responsibleName}
                onChange={(e) => {
                  const val = e.target.value;
                  const matched = users.find((u) => u.fullName === val.trim());
                  setForm({
                    ...form,
                    responsibleName: val,
                    responsibleUserId: matched?.userId || form.responsibleUserId || 'PUBLIC-USER',
                  });
                }}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                required
              >
                {form.responsibleName &&
                  !(RESPONSIBLE_GROUPS as readonly string[]).includes(form.responsibleName) && (
                    <option value={form.responsibleName}>{form.responsibleName}</option>
                  )}
                {RESPONSIBLE_GROUPS.map((grp) => (
                  <option key={grp} value={grp}>
                    {grp}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้ร่วมรับผิดชอบ</label>
              <input
                type="text"
                value={form.coResponsible}
                onChange={(e) => setForm({ ...form, coResponsible: e.target.value })}
                placeholder="ระบุรายชื่อผู้ร่วมรับผิดชอบ (คั่นด้วยจุลภาค)"
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">หลักการและเหตุผล</label>
              <textarea
                rows={3}
                value={form.rationale}
                onChange={(e) => setForm({ ...form, rationale: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วัตถุประสงค์</label>
              <textarea
                rows={3}
                value={form.objectives}
                onChange={(e) => setForm({ ...form, objectives: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เป้าหมายเชิงปริมาณ</label>
              <input
                type="text"
                value={form.quantitativeTarget}
                onChange={(e) => setForm({ ...form, quantitativeTarget: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เป้าหมายเชิงคุณภาพ</label>
              <input
                type="text"
                value={form.qualitativeTarget}
                onChange={(e) => setForm({ ...form, qualitativeTarget: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กลุ่มเป้าหมาย</label>
              <input
                type="text"
                value={form.targetGroup}
                onChange={(e) => setForm({ ...form, targetGroup: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานที่ดำเนินการ</label>
              <input
                type="text"
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันเริ่มต้น *</label>
              <input
                type="date"
                value={form.startDate}
                onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันสิ้นสุด *</label>
              <input
                type="date"
                value={form.endDate}
                onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">งบประมาณที่ได้รับ (บาท) *</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.budget}
                onChange={(e) => setForm({ ...form, budget: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none tabular-nums"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แหล่งงบประมาณ</label>
              <select
                value={form.budgetSource}
                onChange={(e) => setForm({ ...form, budgetSource: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              >
                {!settings.budgetTypes.includes(form.budgetSource) && form.budgetSource && (
                  <option value={form.budgetSource}>{form.budgetSource}</option>
                )}
                {settings.budgetTypes.map((bt) => (
                  <option key={bt} value={bt}>
                    {bt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ตัวชี้วัดความสำเร็จ (KPI)</label>
              <textarea
                rows={2}
                value={form.kpi}
                onChange={(e) => setForm({ ...form, kpi: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลที่คาดว่าจะได้รับ</label>
              <textarea
                rows={2}
                value={form.expectedOutcome}
                onChange={(e) => setForm({ ...form, expectedOutcome: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะโครงการ</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm focus:bg-white focus:outline-none"
              >
                {!settings.projectStatuses.includes(form.status) && form.status && (
                  <option value={form.status}>{form.status}</option>
                )}
                {settings.projectStatuses.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ร้อยละความก้าวหน้า (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                value={form.progressPercent}
                onChange={(e) => setForm({ ...form, progressPercent: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm focus:bg-white focus:outline-none tabular-nums"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">หมายเหตุ</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-pastel btn-success min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto"
            >
              {saving ? 'กำลังบันทึก...' : editingProject ? 'บันทึกการแก้ไข' : 'บันทึกโครงการ'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        loading={deleting}
        title="ยืนยันการลบโครงการ"
        message={`คุณต้องการลบโครงการ "${deleteTarget?.name || ''}" ใช่หรือไม่? กิจกรรมย่อย รายการเบิกจ่าย ความก้าวหน้า เอกสาร และรายงานที่เกี่ยวข้องทั้งหมดจะถูกลบถาวร`}
        confirmLabel="ลบโครงการ"
      />
    </div>
  );
}
