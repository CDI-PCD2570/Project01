import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FolderOpen,
  ListChecks,
  MessageSquare,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  Trash2,
  TrendingUp,
  Upload,
  Wallet,
} from 'lucide-react';
import {
  apiFetch,
  apiUpload,
  fetchProtectedBlob,
  formatBytes,
  formatCurrency,
  formatThaiDate,
  formatThaiDateTime,
  getCachedApiData,
  isApiCacheFresh,
  triggerBlobDownload,
} from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import { RESPONSIBLE_GROUPS } from '../types';
import type {
  ActivityRecord,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  ProgressRecord,
  ProjectRecord,
  PublicSettings,
  UserRecord,
} from '../types';
import { ConfirmationModal, Modal, PaginationBar, SkeletonTable, StatusIndicator } from './UiKit';

function canEditProject(user: UserRecord | undefined, p: ProjectRecord | undefined): boolean {
  if (!user || !p) return false;
  if (user.role === 'admin' || user.userId === 'PUBLIC-USER') return true;
  if (user.role === 'head' && p.departmentId === user.departmentId) return true;
  return (
    p.responsibleUserId === user.userId ||
    p.createdBy === user.userId ||
    (p.coResponsible || '').includes(user.fullName)
  );
}

// ============================================================================
// 1. ACTIVITIES VIEW (Orange Accent)
// ============================================================================
export function ActivitiesView({
  user,
  settings,
  isUnlocked = false,
  onRequireUnlock,
  onOpenProject,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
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
  const [activities, setActivities] = useState<ActivityRecord[]>(
    () => getCachedApiData<ActivityRecord[]>('/api/activities') ?? []
  );
  const [projects, setProjects] = useState<ProjectRecord[]>(
    () => getCachedApiData<ProjectRecord[]>('/api/projects') ?? []
  );
  const [loading, setLoading] = useState(
    () => !(getCachedApiData('/api/activities') && getCachedApiData('/api/projects'))
  );
  const [search, setSearch] = useState('');
  const [filterProject, setFilterProject] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ActivityRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    projectId: '',
    activityCode: '',
    name: '',
    description: '',
    responsibleName: RESPONSIBLE_GROUPS[0] as string,
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date().toISOString().slice(0, 10),
    budget: '0',
    result: '',
    progressPercent: '0',
    status: 'กำลังดำเนินงาน',
    notes: '',
  });
  const [deleteTarget, setDeleteTarget] = useState<ActivityRecord | null>(null);

  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [aRes, pRes] = await Promise.all([
        apiFetch<ActivityRecord[]>('/api/activities'),
        apiFetch<ProjectRecord[]>('/api/projects'),
      ]);
      if (aRes.success && aRes.data) setActivities(aRes.data);
      if (pRes.success && pRes.data) setProjects(pRes.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const hasCached = Boolean(getCachedApiData('/api/activities') && getCachedApiData('/api/projects'));
    if (hasCached && isApiCacheFresh('/api/activities', 3500) && isApiCacheFresh('/api/projects', 3500)) {
      return;
    }
    void loadData(hasCached);
  }, []);

  useRealtimeRefresh(() => {
    void loadData(true);
  });

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.projectId, p])), [projects]);
  const editableProjects = useMemo(() => projects.filter((p) => canEditProject(user, p)), [projects, user]);

  const deferredSearch = useDeferredValue(search);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return activities.filter((a) => {
      if (q && !a.name.toLowerCase().includes(q) && !a.activityCode.toLowerCase().includes(q) && !(a.projectName || '').toLowerCase().includes(q)) {
        return false;
      }
      if (filterProject && a.projectId !== filterProject) return false;
      if (filterStatus && a.status !== filterStatus) return false;
      return true;
    });
  }, [activities, deferredSearch, filterProject, filterStatus]);

  const pageSize = 8;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paged = filtered.slice((Math.min(page, totalPages) - 1) * pageSize, Math.min(page, totalPages) * pageSize);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = { ...form, budget: Number(form.budget), progressPercent: Number(form.progressPercent) };
      const res = editing
        ? await apiFetch<ActivityRecord>(`/api/activities/${editing.activityId}`, { method: 'PUT', body: JSON.stringify(payload) })
        : await apiFetch<ActivityRecord>('/api/activities', { method: 'POST', body: JSON.stringify(payload) });
      if (!res.success) {
        notify('error', 'บันทึกกิจกรรมไม่สำเร็จ', res.message);
        return;
      }
      const saved = res.data;
      if (saved) {
        setActivities((prev) =>
          editing ? prev.map((a) => (a.activityId === saved.activityId ? saved : a)) : [saved, ...prev]
        );
      }
      setModalOpen(false);
      notify('success', editing ? 'แก้ไขกิจกรรมสำเร็จ' : 'เพิ่มกิจกรรมสำเร็จ');
      void loadData(true);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.activityId;
    const res = await apiFetch(`/api/activities/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบกิจกรรมไม่สำเร็จ', res.message);
      return;
    }
    setActivities((prev) => prev.filter((a) => a.activityId !== targetId));
    setDeleteTarget(null);
    notify('success', 'ลบกิจกรรมสำเร็จ');
    void loadData(true);
  };

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-orange flex items-center justify-center text-white">
            <ListChecks className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">กิจกรรมย่อยของโครงการ</h2>
            <p className="text-xs text-[#515D7D]">วางแผนและติดตามกิจกรรมย่อยพร้อมงบประมาณรายกิจกรรม</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (editableProjects.length === 0) {
              notify('warning', 'ไม่มีโครงการที่แก้ไขได้', 'กรุณาสร้างโครงการที่คุณรับผิดชอบก่อนเพิ่มกิจกรรมย่อย');
              return;
            }
            setEditing(null);
            setForm({
              projectId: editableProjects[0]?.projectId || '',
              activityCode: '',
              name: '',
              description: '',
              responsibleName: RESPONSIBLE_GROUPS[0],
              startDate: new Date().toISOString().slice(0, 10),
              endDate: new Date().toISOString().slice(0, 10),
              budget: '0',
              result: '',
              progressPercent: '0',
              status: 'กำลังดำเนินงาน',
              notes: '',
            });
            setModalOpen(true);
          }}
          className="btn-pastel btn-warning px-5 py-2.5 text-sm"
        >
          <Plus className="w-4 h-4" />
          เพิ่มกิจกรรมย่อย
        </button>
      </div>

      <div className="pastel-card p-4 flex flex-wrap gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-[#515D7D] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="ค้นหาชื่อกิจกรรม รหัส หรือโครงการ..."
            className="w-full pl-10 pr-4 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
          />
        </div>
        <select
          value={filterProject}
          onChange={(e) => {
            setFilterProject(e.target.value);
            setPage(1);
          }}
          className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
        >
          <option value="">ทุกโครงการ</option>
          {projects.map((p) => (
            <option key={p.projectId} value={p.projectId}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          value={filterStatus}
          onChange={(e) => {
            setFilterStatus(e.target.value);
            setPage(1);
          }}
          className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
        >
          <option value="">ทุกสถานะ</option>
          {settings.projectStatuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            setSearch('');
            setFilterProject('');
            setFilterStatus('');
            setPage(1);
          }}
          className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
        >
          <RotateCcw className="w-4 h-4" />
          ล้างตัวกรอง
        </button>
      </div>

      {loading ? (
        <SkeletonTable rows={5} />
      ) : (
        <div className="pastel-card p-5 sm:p-6">
          {paged.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีกิจกรรมย่อย</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[820px]">
                <thead>
                  <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                    <th className="py-3 px-2 font-medium">กิจกรรม / โครงการ</th>
                    <th className="py-3 px-2 font-medium">ผู้รับผิดชอบ</th>
                    <th className="py-3 px-2 font-medium">ระยะเวลา</th>
                    <th className="py-3 px-2 font-medium text-right">งบกิจกรรม</th>
                    <th className="py-3 px-2 font-medium">ความสำเร็จ</th>
                    <th className="py-3 px-2 font-medium">สถานะ</th>
                    <th className="py-3 px-2 font-medium text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DFD9C8] text-sm">
                  {paged.map((act) => {
                    const editable = canEditProject(user, projectMap.get(act.projectId));
                    return (
                      <tr key={act.activityId} className="hover:bg-[#FAF8F2]/70">
                        <td className="py-3 px-2">
                          <p className="font-medium text-[#1C2B4F]">{act.name}</p>
                          <button
                            type="button"
                            onClick={() => onOpenProject(act.projectId)}
                            className="text-xs text-[#F26B1D] hover:underline cursor-pointer"
                          >
                            {act.activityCode} · {act.projectName}
                          </button>
                        </td>
                        <td className="py-3 px-2 text-xs">{act.responsibleName}</td>
                        <td className="py-3 px-2 text-xs text-[#515D7D] tabular-nums">
                          {formatThaiDate(act.startDate)} – {formatThaiDate(act.endDate)}
                        </td>
                        <td className="py-3 px-2 text-right tabular-nums font-medium">{formatCurrency(act.budget)}</td>
                        <td className="py-3 px-2 text-xs font-mitr text-[#F26B1D] tabular-nums">{act.progressPercent}%</td>
                        <td className="py-3 px-2">
                          <StatusIndicator status={act.status} />
                        </td>
                        <td className="py-3 px-2">
                          {editable ? (
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  runProtected(() => {
                                    setEditing(act);
                                    setForm({
                                      projectId: act.projectId,
                                      activityCode: act.activityCode,
                                      name: act.name,
                                      description: act.description,
                                      responsibleName: act.responsibleName,
                                      startDate: act.startDate,
                                      endDate: act.endDate,
                                      budget: String(act.budget),
                                      result: act.result || '',
                                      progressPercent: String(act.progressPercent),
                                      status: act.status,
                                      notes: act.notes || '',
                                    });
                                    setModalOpen(true);
                                  })
                                }
                                className="btn-pastel btn-warning p-1.5"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => runProtected(() => setDeleteTarget(act))}
                                className="btn-pastel btn-danger p-1.5"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="block text-right text-[11px] text-[#515D7D]">ดูอย่างเดียว</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={Math.min(page, totalPages)} totalPages={totalPages} totalItems={filtered.length} onPageChange={setPage} />
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'แก้ไขกิจกรรม' : 'เพิ่มกิจกรรมย่อย'}>
        <form onSubmit={handleSave} className="space-y-4 w-full min-w-0">
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">โครงการ *</label>
            <select
              value={form.projectId}
              disabled={Boolean(editing)}
              onChange={(e) => setForm({ ...form, projectId: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              required
            >
              <option value="">เลือกโครงการ</option>
              {(editing ? projects : editableProjects).map((p) => (
                <option key={p.projectId} value={p.projectId}>
                  {p.projectCode} · {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รหัสกิจกรรม</label>
              <input
                type="text"
                value={form.activityCode}
                onChange={(e) => setForm({ ...form, activityCode: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ชื่อกิจกรรม *</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้รับผิดชอบ</label>
              <select
                value={form.responsibleName}
                onChange={(e) => setForm({ ...form, responsibleName: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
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
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันเริ่มต้น *</label>
              <input
                type="date"
                value={form.startDate}
                onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันสิ้นสุด *</label>
              <input
                type="date"
                value={form.endDate}
                onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">งบประมาณ (บาท)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.budget}
                onChange={(e) => setForm({ ...form, budget: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ความสำเร็จ (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                value={form.progressPercent}
                onChange={(e) => setForm({ ...form, progressPercent: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะ</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                {settings.projectStatuses.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รายละเอียดกิจกรรม</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลที่ได้รับ</label>
              <input
                type="text"
                value={form.result}
                onChange={(e) => setForm({ ...form, result: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">หมายเหตุ</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button type="button" onClick={() => setModalOpen(false)} className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto">
              ยกเลิก
            </button>
            <button type="submit" disabled={saving} className="btn-pastel btn-success min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              {saving ? 'กำลังบันทึก...' : 'บันทึกกิจกรรม'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="ยืนยันการลบกิจกรรม"
        message={`ต้องการลบกิจกรรม "${deleteTarget?.name || ''}" ใช่หรือไม่?`}
        confirmLabel="ลบกิจกรรม"
      />
    </div>
  );
}

// ============================================================================
// 2. BUDGETS VIEW (Green Accent)
// ============================================================================
export function BudgetsView({
  settings,
  departments,
  user,
  onOpenProject,
}: {
  settings: PublicSettings;
  departments: DepartmentRecord[];
  user: UserRecord;
  onOpenProject: (projectId: string) => void;
}) {
  const [projects, setProjects] = useState<ProjectRecord[]>(
    () => getCachedApiData<ProjectRecord[]>('/api/projects') ?? []
  );
  const [loading, setLoading] = useState(() => !getCachedApiData('/api/projects'));
  const [fiscalYear, setFiscalYear] = useState('');
  const [deptId, setDeptId] = useState(user.role === 'head' ? user.departmentId : '');

  const loadProjects = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<ProjectRecord[]>('/api/projects');
      if (res.success && res.data) setProjects(res.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const hasCached = Boolean(getCachedApiData('/api/projects'));
    if (hasCached && isApiCacheFresh('/api/projects', 3500)) return;
    void loadProjects(hasCached);
  }, []);

  useRealtimeRefresh(() => {
    void loadProjects(true);
  });

  const filtered = useMemo(
    () =>
      projects.filter((p) => {
        if (fiscalYear && p.fiscalYear !== fiscalYear) return false;
        if (deptId && p.departmentId !== deptId) return false;
        return true;
      }),
    [projects, fiscalYear, deptId]
  );

  const totals = useMemo(
    () =>
      filtered.reduce(
        (acc, p) => {
          acc.budget += Number(p.budget || 0);
          acc.activity += Number(p.activityBudgetTotal || 0);
          acc.spent += Number(p.spentAmount || 0);
          acc.remaining += Number(p.remainingBudget || 0);
          return acc;
        },
        { budget: 0, activity: 0, spent: 0, remaining: 0 }
      ),
    [filtered]
  );
  const totalPct = totals.budget > 0 ? ((totals.spent / totals.budget) * 100).toFixed(1) : '0.0';

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-green flex items-center justify-center text-white">
            <Wallet className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">บริหารงบประมาณโครงการ</h2>
            <p className="text-xs text-[#515D7D]">ตรวจสอบงบประมาณที่ได้รับ งบตามกิจกรรม ยอดเบิกจ่าย และคงเหลือ</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            value={fiscalYear}
            onChange={(e) => setFiscalYear(e.target.value)}
            className="px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-white text-sm"
          >
            <option value="">ทุกปีงบประมาณ</option>
            {settings.fiscalYears.map((fy) => (
              <option key={fy} value={fy}>
                ปี {fy}
              </option>
            ))}
          </select>
          <select
            value={deptId}
            disabled={user.role === 'head'}
            onChange={(e) => setDeptId(e.target.value)}
            className="px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-white text-sm disabled:opacity-65"
          >
            <option value="">ทุกกลุ่มงาน</option>
            {departments.map((d) => (
              <option key={d.departmentId} value={d.departmentId}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-[22px] p-5 text-white grad-blue">
          <p className="text-xs text-white/85">งบประมาณได้รับรวม</p>
          <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">{formatCurrency(totals.budget)} บ.</p>
        </div>
        <div className="rounded-[22px] p-5 text-white grad-orange">
          <p className="text-xs text-white/85">จัดสรรตามกิจกรรมรวม</p>
          <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">{formatCurrency(totals.activity)} บ.</p>
        </div>
        <div className="rounded-[22px] p-5 text-white grad-teal">
          <p className="text-xs text-white/85">เบิกจ่ายแล้วรวม ({totalPct}%)</p>
          <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">{formatCurrency(totals.spent)} บ.</p>
        </div>
        <div className="rounded-[22px] p-5 text-white grad-green">
          <p className="text-xs text-white/85">งบประมาณคงเหลือรวม</p>
          <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">{formatCurrency(totals.remaining)} บ.</p>
        </div>
      </div>

      {loading ? (
        <SkeletonTable rows={5} />
      ) : (
        <div className="pastel-card p-6 space-y-4">
          {filtered.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีข้อมูลโครงการ</p>
          ) : (
            <div className="space-y-4">
              {filtered.map((p) => (
                <div key={p.projectId} className="p-4 rounded-[18px] bg-[#FAF8F2] border border-[#DFD9C8] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenProject(p.projectId)}
                      className="font-mitr font-medium text-sm text-[#1C2B4F] hover:text-[#1E7E62] text-left cursor-pointer"
                    >
                      {p.projectCode} · {p.name}
                    </button>
                    <span className="text-xs font-medium text-[#1E7E62] tabular-nums">
                      ใช้จ่ายแล้ว {p.spentPercent}% ({formatCurrency(p.spentAmount)} / {formatCurrency(p.budget)} บ.)
                    </span>
                  </div>
                  <div className="h-3 rounded-full bg-white overflow-hidden border border-[#DFD9C8]">
                    <div
                      className="h-full rounded-full grad-green transition-all duration-500"
                      style={{ width: `${p.spentPercent || 0}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap justify-between text-xs text-[#515D7D] tabular-nums">
                    <span>ฝ่าย: {p.departmentName} · แหล่งงบ: {p.budgetSource}</span>
                    <span>
                      งบกิจกรรม {formatCurrency(p.activityBudgetTotal)} บ. · คงเหลือ {formatCurrency(p.remainingBudget)} บ.
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 3. EXPENSES VIEW (Blue Accent)
// ============================================================================
export function ExpensesView({
  user,
  settings,
  departments,
  isUnlocked = false,
  onRequireUnlock,
  onOpenProject,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  departments: DepartmentRecord[];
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
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(
    () => getCachedApiData<ExpenseRecord[]>('/api/expenses') ?? []
  );
  const [projects, setProjects] = useState<ProjectRecord[]>(
    () => getCachedApiData<ProjectRecord[]>('/api/projects') ?? []
  );
  const [activities, setActivities] = useState<ActivityRecord[]>(
    () => getCachedApiData<ActivityRecord[]>('/api/activities') ?? []
  );
  const [loading, setLoading] = useState(
    () => !(getCachedApiData('/api/expenses') && getCachedApiData('/api/projects') && getCachedApiData('/api/activities'))
  );

  const [search, setSearch] = useState('');
  const [filterFY, setFilterFY] = useState('');
  const [filterDept, setFilterDept] = useState(user.role === 'head' ? user.departmentId : '');
  const [filterCat, setFilterCat] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    projectId: '',
    activityId: '',
    itemNo: '',
    date: new Date().toISOString().slice(0, 10),
    description: '',
    category: settings.expenseCategories[0] || 'ค่าวัสดุ',
    amount: '',
    docNo: '',
    requester: user.fullName,
    status: 'เบิกจ่ายแล้ว' as ExpenseRecord['status'],
    notes: '',
  });
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExpenseRecord | null>(null);

  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [eRes, pRes, aRes] = await Promise.all([
        apiFetch<ExpenseRecord[]>('/api/expenses'),
        apiFetch<ProjectRecord[]>('/api/projects'),
        apiFetch<ActivityRecord[]>('/api/activities'),
      ]);
      if (eRes.success && eRes.data) setExpenses(eRes.data);
      if (pRes.success && pRes.data) setProjects(pRes.data);
      if (aRes.success && aRes.data) setActivities(aRes.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const hasCached = Boolean(
      getCachedApiData('/api/expenses') && getCachedApiData('/api/projects') && getCachedApiData('/api/activities')
    );
    if (
      hasCached &&
      isApiCacheFresh('/api/expenses', 3500) &&
      isApiCacheFresh('/api/projects', 3500) &&
      isApiCacheFresh('/api/activities', 3500)
    ) {
      return;
    }
    void loadData(hasCached);
  }, []);

  useRealtimeRefresh(() => {
    void loadData(true);
  });

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.projectId, p])), [projects]);
  const editableProjects = useMemo(() => projects.filter((p) => canEditProject(user, p)), [projects, user]);

  const deferredSearch = useDeferredValue(search);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return expenses.filter((e) => {
      if (q && !e.description.toLowerCase().includes(q) && !(e.projectName || '').toLowerCase().includes(q) && !e.itemNo.toLowerCase().includes(q)) {
        return false;
      }
      if (filterFY && e.fiscalYear !== filterFY) return false;
      if (filterDept && e.departmentId !== filterDept) return false;
      if (filterCat && e.category !== filterCat) return false;
      if (dateFrom && e.date < dateFrom) return false;
      if (dateTo && e.date > dateTo) return false;
      return true;
    });
  }, [expenses, deferredSearch, filterFY, filterDept, filterCat, dateFrom, dateTo]);

  const pageSize = 8;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paged = filtered.slice((Math.min(page, totalPages) - 1) * pageSize, Math.min(page, totalPages) * pageSize);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      let attachmentFileId = editing?.attachmentFileId ?? '';
      if (uploadFile && form.projectId) {
        const fd = new FormData();
        fd.append('file', uploadFile);
        fd.append('projectId', form.projectId);
        fd.append('category', 'expense');
        const up = await apiUpload<FileRecord>('/api/files/upload', fd);
        if (!up.success || !up.data) {
          notify('error', 'อัปโหลดเอกสารแนบไม่สำเร็จ', up.message);
          return;
        }
        attachmentFileId = up.data.fileId;
      }
      const payload = { ...form, amount: Number(form.amount), attachmentFileId };
      const res = editing
        ? await apiFetch<{ expense?: ExpenseRecord; project?: ProjectRecord } | ExpenseRecord>(
            `/api/expenses/${editing.expenseId}`,
            { method: 'PUT', body: JSON.stringify(payload) }
          )
        : await apiFetch<{ expense?: ExpenseRecord; project?: ProjectRecord } | ExpenseRecord>(
            '/api/expenses',
            { method: 'POST', body: JSON.stringify(payload) }
          );
      if (!res.success) {
        notify('error', 'บันทึกรายการเบิกจ่ายไม่สำเร็จ', res.message);
        return;
      }
      const raw = res.data;
      const saved = raw && 'expense' in raw ? raw.expense : (raw as ExpenseRecord | undefined);
      const updatedProj = raw && 'project' in raw ? raw.project : undefined;
      if (saved) {
        setExpenses((prev) =>
          editing ? prev.map((x) => (x.expenseId === saved.expenseId ? saved : x)) : [saved, ...prev]
        );
      }
      if (updatedProj) {
        setProjects((prev) =>
          prev.map((p) => (p.projectId === updatedProj.projectId ? updatedProj : p))
        );
      }
      setModalOpen(false);
      setUploadFile(null);
      notify('success', editing ? 'แก้ไขการเบิกจ่ายสำเร็จ' : 'บันทึกรายการเบิกจ่ายสำเร็จ');
      void loadData(true);
    } catch {
      notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถบันทึกข้อมูลได้');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.expenseId;
    const res = await apiFetch(`/api/expenses/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบไม่สำเร็จ', res.message);
      return;
    }
    setExpenses((prev) => prev.filter((x) => x.expenseId !== targetId));
    setDeleteTarget(null);
    notify('success', 'ลบรายการเบิกจ่ายและปรับปรุงยอดคงเหลือแล้ว');
    void loadData(true);
  };

  const selectedProj = projects.find((p) => p.projectId === form.projectId);
  const projectActivities = activities.filter((a) => a.projectId === form.projectId);

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-blue flex items-center justify-center text-white">
            <Receipt className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">ทะเบียนเบิกจ่ายงบประมาณ</h2>
            <p className="text-xs text-[#515D7D]">บันทึก ตรวจสอบ และคำนวณงบประมาณคงเหลืออัตโนมัติทุกครั้งที่ทำรายการ</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (editableProjects.length === 0) {
              notify('warning', 'ไม่มีโครงการที่แก้ไขได้', 'กรุณาสร้างโครงการที่คุณรับผิดชอบก่อนบันทึกรายการเบิกจ่าย');
              return;
            }
            setEditing(null);
            setUploadFile(null);
            setForm({
              projectId: editableProjects[0]?.projectId || '',
              activityId: '',
              itemNo: `EXP-${String(expenses.length + 1).padStart(3, '0')}`,
              date: new Date().toISOString().slice(0, 10),
              description: '',
              category: settings.expenseCategories[0] || 'ค่าวัสดุ',
              amount: '',
              docNo: '',
              requester: user.fullName,
              status: 'เบิกจ่ายแล้ว',
              notes: '',
            });
            setModalOpen(true);
          }}
          className="btn-pastel btn-primary px-5 py-2.5 text-sm"
        >
          <Plus className="w-4 h-4" />
          บันทึกรายการเบิกจ่าย
        </button>
      </div>

      <div className="pastel-card p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 text-[#515D7D] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="ค้นหารายละเอียด เลขที่ โครงการ..."
            className="w-full pl-10 pr-4 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
          />
        </div>
        <select
          value={filterFY}
          onChange={(e) => setFilterFY(e.target.value)}
          className="px-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
        >
          <option value="">ทุกปีงบประมาณ</option>
          {settings.fiscalYears.map((fy) => (
            <option key={fy} value={fy}>
              ปี {fy}
            </option>
          ))}
        </select>
        <select
          value={filterDept}
          disabled={user.role === 'head'}
          onChange={(e) => setFilterDept(e.target.value)}
          className="px-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm disabled:opacity-65"
        >
          <option value="">ทุกกลุ่มงาน</option>
          {departments.map((d) => (
            <option key={d.departmentId} value={d.departmentId}>
              {d.name}
            </option>
          ))}
        </select>
        <select
          value={filterCat}
          onChange={(e) => setFilterCat(e.target.value)}
          className="px-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
        >
          <option value="">ทุกประเภทค่าใช้จ่าย</option>
          {settings.expenseCategories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            setSearch('');
            setFilterFY('');
            setFilterDept(user.role === 'head' ? user.departmentId : '');
            setFilterCat('');
            setDateFrom('');
            setDateTo('');
            setPage(1);
          }}
          className="btn-pastel btn-secondary px-3 py-2.5 text-sm"
        >
          <RotateCcw className="w-4 h-4" />
          ล้างตัวกรอง
        </button>
      </div>

      {loading ? (
        <SkeletonTable rows={5} />
      ) : (
        <div className="pastel-card p-5 sm:p-6">
          {paged.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีรายการเบิกจ่าย</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[840px]">
                <thead>
                  <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                    <th className="py-3 px-2 font-medium">เลขที่ / วันที่</th>
                    <th className="py-3 px-2 font-medium">รายละเอียด / โครงการ</th>
                    <th className="py-3 px-2 font-medium">ประเภท</th>
                    <th className="py-3 px-2 font-medium text-right">จำนวนเงิน (บาท)</th>
                    <th className="py-3 px-2 font-medium">ผู้เบิก</th>
                    <th className="py-3 px-2 font-medium">สถานะ</th>
                    <th className="py-3 px-2 font-medium text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DFD9C8] text-sm">
                  {paged.map((exp) => {
                    const editable = canEditProject(user, projectMap.get(exp.projectId));
                    return (
                      <tr key={exp.expenseId} className="hover:bg-[#FAF8F2]/70">
                        <td className="py-3 px-2 text-xs tabular-nums">
                          <p className="font-medium text-[#1C2B4F]">{exp.itemNo}</p>
                          <p className="text-[#515D7D]">{formatThaiDate(exp.date)}</p>
                        </td>
                        <td className="py-3 px-2">
                          <p className="font-medium text-[#1C2B4F]">{exp.description}</p>
                          <button
                            type="button"
                            onClick={() => onOpenProject(exp.projectId)}
                            className="text-xs text-[#1C2B4F] hover:underline cursor-pointer"
                          >
                            {exp.projectName}
                          </button>
                        </td>
                        <td className="py-3 px-2 text-xs text-[#1C2B4F]">{exp.category}</td>
                        <td className="py-3 px-2 text-right tabular-nums font-semibold">{formatCurrency(exp.amount)}</td>
                        <td className="py-3 px-2 text-xs">{exp.requester}</td>
                        <td className="py-3 px-2">
                          <StatusIndicator status={exp.status} />
                        </td>
                        <td className="py-3 px-2">
                          {editable ? (
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  runProtected(() => {
                                    setEditing(exp);
                                    setUploadFile(null);
                                    setForm({
                                      projectId: exp.projectId,
                                      activityId: exp.activityId,
                                      itemNo: exp.itemNo,
                                      date: exp.date,
                                      description: exp.description,
                                      category: exp.category,
                                      amount: String(exp.amount),
                                      docNo: exp.docNo,
                                      requester: exp.requester,
                                      status: exp.status,
                                      notes: exp.notes || '',
                                    });
                                    setModalOpen(true);
                                  })
                                }
                                className="btn-pastel btn-warning p-1.5"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => runProtected(() => setDeleteTarget(exp))}
                                className="btn-pastel btn-danger p-1.5"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="block text-right text-[11px] text-[#515D7D]">ดูอย่างเดียว</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={Math.min(page, totalPages)} totalPages={totalPages} totalItems={filtered.length} onPageChange={setPage} />
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setUploadFile(null);
        }}
        title={editing ? 'แก้ไขรายการเบิกจ่าย' : 'บันทึกรายการเบิกจ่าย'}
        subtitle={selectedProj ? `งบคงเหลือของโครงการ: ${formatCurrency(selectedProj.remainingBudget)} บาท` : undefined}
      >
        <form onSubmit={handleSave} className="space-y-4 w-full min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">โครงการ *</label>
              <select
                value={form.projectId}
                disabled={Boolean(editing)}
                onChange={(e) => setForm({ ...form, projectId: e.target.value, activityId: '' })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              >
                <option value="">เลือกโครงการ</option>
                {(editing ? projects : editableProjects).map((p) => (
                  <option key={p.projectId} value={p.projectId}>
                    {p.name} (คงเหลือ {formatCurrency(p.remainingBudget)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กิจกรรมย่อย (ถ้ามี)</label>
              <select
                value={form.activityId}
                onChange={(e) => setForm({ ...form, activityId: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                <option value="">หักจากงบโครงการโดยตรง</option>
                {projectActivities.map((a) => (
                  <option key={a.activityId} value={a.activityId}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เลขที่รายการ</label>
              <input
                type="text"
                value={form.itemNo}
                onChange={(e) => setForm({ ...form, itemNo: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันที่เบิกจ่าย *</label>
              <input
                type="date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">จำนวนเงิน (บาท) *</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รายละเอียด *</label>
            <input
              type="text"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              required
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ประเภทค่าใช้จ่าย</label>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                {settings.expenseCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เลขที่เอกสาร</label>
              <input
                type="text"
                value={form.docNo}
                onChange={(e) => setForm({ ...form, docNo: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะ</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as ExpenseRecord['status'] })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                <option value="รออนุมัติ">รออนุมัติ</option>
                <option value="อนุมัติแล้ว">อนุมัติแล้ว</option>
                <option value="เบิกจ่ายแล้ว">เบิกจ่ายแล้ว</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้ขอเบิก</label>
              <input
                type="text"
                value={form.requester}
                onChange={(e) => setForm({ ...form, requester: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">หมายเหตุ</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แนบหลักฐานการเบิกจ่าย</label>
            <input type="file" onChange={(e) => setUploadFile(e.target.files?.[0] || null)} className="w-full text-xs sm:text-sm text-[#515D7D]" />
          </div>
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button type="button" onClick={() => setModalOpen(false)} className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto">
              ยกเลิก
            </button>
            <button type="submit" disabled={saving} className="btn-pastel btn-success min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              {saving ? 'กำลังบันทึก...' : 'บันทึกรายการ'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="ยืนยันการลบรายการเบิกจ่าย"
        message={`ต้องการลบ "${deleteTarget?.description || ''}" จำนวน ${formatCurrency(deleteTarget?.amount)} บาท ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
      />
    </div>
  );
}

// ============================================================================
// 4. PROGRESS VIEW (Teal Accent)
// ============================================================================
export function ProgressView({
  user,
  isUnlocked = false,
  onRequireUnlock,
  onOpenProject,
  notify,
}: {
  user: UserRecord;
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
  const [items, setItems] = useState<ProgressRecord[]>(
    () => getCachedApiData<ProgressRecord[]>('/api/progress') ?? []
  );
  const [projects, setProjects] = useState<ProjectRecord[]>(
    () => getCachedApiData<ProjectRecord[]>('/api/projects') ?? []
  );
  const [activities, setActivities] = useState<ActivityRecord[]>(
    () => getCachedApiData<ActivityRecord[]>('/api/activities') ?? []
  );
  const [loading, setLoading] = useState(
    () => !(getCachedApiData('/api/progress') && getCachedApiData('/api/projects'))
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProgress, setEditingProgress] = useState<ProgressRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    projectId: '',
    activityId: '',
    reportDate: new Date().toISOString().slice(0, 10),
    detail: '',
    achievement: '',
    problem: '',
    solution: '',
    progressPercent: '0',
  });
  const [deleteTarget, setDeleteTarget] = useState<ProgressRecord | null>(null);
  const [commentTarget, setCommentTarget] = useState<ProgressRecord | null>(null);
  const [commentText, setCommentText] = useState('');

  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [prRes, pRes, aRes] = await Promise.all([
        apiFetch<ProgressRecord[]>('/api/progress'),
        apiFetch<ProjectRecord[]>('/api/projects'),
        apiFetch<ActivityRecord[]>('/api/activities'),
      ]);
      if (prRes.success && prRes.data) setItems(prRes.data);
      if (pRes.success && pRes.data) setProjects(pRes.data);
      if (aRes.success && aRes.data) setActivities(aRes.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const hasCached = Boolean(
      getCachedApiData('/api/progress') && getCachedApiData('/api/projects') && getCachedApiData('/api/activities')
    );
    if (
      hasCached &&
      isApiCacheFresh('/api/progress', 3500) &&
      isApiCacheFresh('/api/projects', 3500) &&
      isApiCacheFresh('/api/activities', 3500)
    ) {
      return;
    }
    void loadData(hasCached);
  }, []);

  useRealtimeRefresh(() => {
    void loadData(true);
  });

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.projectId, p])), [projects]);
  const activityMap = useMemo(() => new Map(activities.map((a) => [a.activityId, a])), [activities]);
  const editableProjects = useMemo(() => projects.filter((p) => canEditProject(user, p)), [projects, user]);
  const projectActivities = useMemo(
    () => activities.filter((a) => a.projectId === form.projectId),
    [activities, form.projectId]
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = { ...form, progressPercent: Number(form.progressPercent) };
      const res = editingProgress
        ? await apiFetch<ProgressRecord>(`/api/progress/${editingProgress.progressId}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await apiFetch<ProgressRecord>('/api/progress', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
      if (!res.success) {
        notify('error', 'บันทึกความก้าวหน้าไม่สำเร็จ', res.message);
        return;
      }
      const saved = res.data;
      if (saved) {
        setItems((prev) =>
          editingProgress ? prev.map((it) => (it.progressId === saved.progressId ? saved : it)) : [saved, ...prev]
        );
      }
      setModalOpen(false);
      setEditingProgress(null);
      notify('success', editingProgress ? 'แก้ไขความก้าวหน้าสำเร็จ' : 'บันทึกความก้าวหน้าสำเร็จ');
      void loadData(true);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.progressId;
    const res = await apiFetch(`/api/progress/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบรายการความก้าวหน้าไม่สำเร็จ', res.message);
      return;
    }
    setItems((prev) => prev.filter((it) => it.progressId !== targetId));
    setDeleteTarget(null);
    notify('success', 'ลบรายการความก้าวหน้าสำเร็จ');
    void loadData(true);
  };

  const handleSaveComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentTarget) return;
    const targetId = commentTarget.progressId;
    const res = await apiFetch(`/api/progress/${targetId}/comment`, {
      method: 'POST',
      body: JSON.stringify({ reviewComment: commentText }),
    });
    if (!res.success) {
      notify('error', 'บันทึกความเห็นไม่สำเร็จ', res.message);
      return;
    }
    setItems((prev) =>
      prev.map((it) => (it.progressId === targetId ? { ...it, reviewComment: commentText } : it))
    );
    setCommentTarget(null);
    notify('success', 'บันทึกความคิดเห็นเรียบร้อยแล้ว');
    void loadData(true);
  };

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-teal flex items-center justify-center text-white">
            <TrendingUp className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">ติดตามความก้าวหน้าโครงการ</h2>
            <p className="text-xs text-[#515D7D]">รายงานผลการดำเนินงาน ปัญหา อุปสรรค และความเห็นหัวหน้าฝ่าย</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (editableProjects.length === 0) {
              notify('warning', 'ไม่มีโครงการที่แก้ไขได้', 'กรุณาสร้างโครงการที่คุณรับผิดชอบก่อนบันทึกความก้าวหน้า');
              return;
            }
            setEditingProgress(null);
            setForm({
              projectId: editableProjects[0]?.projectId || '',
              activityId: '',
              reportDate: new Date().toISOString().slice(0, 10),
              detail: '',
              achievement: '',
              problem: '',
              solution: '',
              progressPercent: String(editableProjects[0]?.progressPercent ?? 0),
            });
            setModalOpen(true);
          }}
          className="btn-pastel btn-teal px-5 py-2.5 text-sm"
        >
          <Plus className="w-4 h-4" />
          บันทึกความก้าวหน้า
        </button>
      </div>

      {loading ? (
        <SkeletonTable rows={5} />
      ) : (
        <div className="pastel-card p-6 space-y-4">
          {items.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีรายการบันทึกความก้าวหน้า</p>
          ) : (
            items.map((pr) => {
              const editable = canEditProject(user, projectMap.get(pr.projectId));
              const linkedActivityName =
                pr.activityName || (pr.activityId ? activityMap.get(pr.activityId)?.name : '');
              return (
                <div key={pr.progressId} className="p-5 rounded-[20px] bg-[#FAF8F2] border border-[#DFD9C8] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <button
                        type="button"
                        onClick={() => onOpenProject(pr.projectId)}
                        className="font-mitr font-medium text-sm text-[#1C2B4F] hover:text-[#F26B1D] cursor-pointer text-left"
                      >
                        {pr.projectName}
                      </button>
                      {linkedActivityName && (
                        <p className="text-xs text-[#1C2B4F] mt-0.5">
                          กิจกรรมย่อย: <span className="font-medium">{linkedActivityName}</span>
                        </p>
                      )}
                      <p className="text-xs text-[#515D7D] tabular-nums">
                        รายงานเมื่อ {formatThaiDate(pr.reportDate)} · โดย {pr.recordedByName}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mitr font-semibold text-sm text-[#F26B1D] tabular-nums">
                        {pr.progressPercent}%
                      </span>
                      {editable && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              runProtected(() => {
                                setEditingProgress(pr);
                                setForm({
                                  projectId: pr.projectId,
                                  activityId: pr.activityId || '',
                                  reportDate: pr.reportDate,
                                  detail: pr.detail,
                                  achievement: pr.achievement || '',
                                  problem: pr.problem || '',
                                  solution: pr.solution || '',
                                  progressPercent: String(pr.progressPercent),
                                });
                                setModalOpen(true);
                              })
                            }
                            className="btn-pastel btn-warning p-1.5"
                            title="แก้ไขความก้าวหน้า"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => runProtected(() => setDeleteTarget(pr))}
                            className="btn-pastel btn-danger p-1.5"
                            title="ลบรายการความก้าวหน้า"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      {(user.userId === 'PUBLIC-USER' || user.role === 'head' || user.role === 'admin') && (
                        <button
                          type="button"
                          onClick={() => {
                            setCommentTarget(pr);
                            setCommentText(pr.reviewComment || '');
                          }}
                          className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          ให้ความเห็น
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-sm text-[#1C2B4F]">{pr.detail}</p>
                  {pr.achievement && <p className="text-xs text-[#1C2B4F]">ผลงาน: {pr.achievement}</p>}
                  {pr.problem && <p className="text-xs text-[#C83E2B]">ปัญหา/อุปสรรค: {pr.problem}</p>}
                  {pr.solution && <p className="text-xs text-[#1E7E62]">แนวทางแก้ไข: {pr.solution}</p>}
                  {pr.reviewComment && (
                    <p className="text-xs text-[#1C2B4F] pt-2 border-t border-[#DFD9C8]">
                      ความเห็นหัวหน้าฝ่าย/ผู้ตรวจ: {pr.reviewComment}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setEditingProgress(null);
        }}
        title={editingProgress ? 'แก้ไขความก้าวหน้าโครงการ' : 'บันทึกความก้าวหน้าโครงการ'}
      >
        <form onSubmit={handleSave} className="space-y-4 w-full min-w-0">
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">โครงการ *</label>
            <select
              value={form.projectId}
              disabled={Boolean(editingProgress)}
              onChange={(e) => {
                const nextProjId = e.target.value;
                const nextProj = projectMap.get(nextProjId);
                setForm({
                  ...form,
                  projectId: nextProjId,
                  activityId: '',
                  progressPercent: editingProgress
                    ? form.progressPercent
                    : String(nextProj?.progressPercent ?? 0),
                });
              }}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              required
            >
              <option value="">เลือกโครงการ</option>
              {(editingProgress ? projects : editableProjects).map((p) => (
                <option key={p.projectId} value={p.projectId}>
                  {p.projectCode} · {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กิจกรรมย่อย</label>
            <select
              value={form.activityId}
              onChange={(e) => {
                const nextActId = e.target.value;
                const nextAct = nextActId ? activityMap.get(nextActId) : undefined;
                const curProj = projectMap.get(form.projectId);
                setForm({
                  ...form,
                  activityId: nextActId,
                  progressPercent: editingProgress
                    ? form.progressPercent
                    : String(nextAct ? nextAct.progressPercent : curProj?.progressPercent ?? 0),
                });
              }}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
            >
              <option value="">
                {projectActivities.length > 0
                  ? 'ภาพรวมทั้งโครงการ (ไม่ระบุกิจกรรมย่อย)'
                  : 'โครงการนี้ยังไม่มีกิจกรรมย่อย'}
              </option>
              {projectActivities.map((a) => (
                <option key={a.activityId} value={a.activityId}>
                  {a.activityCode ? `${a.activityCode} · ` : ''}{a.name} ({a.progressPercent}%)
                </option>
              ))}
            </select>
            {form.activityId && projectActivities.length > 0 && (
              <p className="text-[11px] text-[#515D7D] mt-1">
                ระบบจะบันทึก % นี้ให้กิจกรรมย่อยที่เลือก และคำนวณ % เฉลี่ยจากกิจกรรมย่อยทั้งหมด ({projectActivities.length} กิจกรรม) เป็นความก้าวหน้าภาพรวมโครงการ
              </p>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันที่รายงาน *</label>
              <input
                type="date"
                value={form.reportDate}
                onChange={(e) => setForm({ ...form, reportDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ความก้าวหน้า (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                value={form.progressPercent}
                onChange={(e) => setForm({ ...form, progressPercent: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รายละเอียดการดำเนินงาน *</label>
            <textarea
              rows={3}
              value={form.detail}
              onChange={(e) => setForm({ ...form, detail: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลงานที่เกิดขึ้น</label>
            <textarea
              rows={2}
              value={form.achievement}
              onChange={(e) => setForm({ ...form, achievement: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ปัญหา / อุปสรรค</label>
              <textarea
                rows={2}
                value={form.problem}
                onChange={(e) => setForm({ ...form, problem: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แนวทางแก้ไข</label>
              <textarea
                rows={2}
                value={form.solution}
                onChange={(e) => setForm({ ...form, solution: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
          </div>
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                setModalOpen(false);
                setEditingProgress(null);
              }}
              className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button type="submit" disabled={saving} className="btn-pastel btn-teal min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              {saving ? 'กำลังบันทึก...' : editingProgress ? 'บันทึกการแก้ไข' : 'บันทึกความก้าวหน้า'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(commentTarget)} onClose={() => setCommentTarget(null)} title="ให้ความเห็นตรวจความก้าวหน้า">
        <form onSubmit={handleSaveComment} className="space-y-4 w-full min-w-0">
          <textarea
            rows={5}
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            placeholder="ระบุความคิดเห็นหรือข้อเสนอแนะจากหัวหน้าฝ่าย..."
            className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
          />
          <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button type="button" onClick={() => setCommentTarget(null)} className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto">
              ยกเลิก
            </button>
            <button type="submit" className="btn-pastel btn-teal min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              บันทึกความคิดเห็น
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="ยืนยันการลบรายการความก้าวหน้า"
        message={`ต้องการลบรายงานความก้าวหน้าวันที่ ${formatThaiDate(deleteTarget?.reportDate)} ของโครงการ "${deleteTarget?.projectName || ''}" ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
      />
    </div>
  );
}

// ============================================================================
// 5. FILES VIEW (Cyan / Teal Accent)
// ============================================================================
export function FilesView({
  user,
  settings,
  isUnlocked = false,
  onRequireUnlock,
  notify,
}: {
  user?: UserRecord;
  settings?: PublicSettings;
  isUnlocked?: boolean;
  onRequireUnlock?: (onUnlocked?: () => void) => boolean;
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
  const [files, setFiles] = useState<FileRecord[]>(
    () => getCachedApiData<FileRecord[]>('/api/files') ?? []
  );
  const [projects, setProjects] = useState<ProjectRecord[]>(
    () => getCachedApiData<ProjectRecord[]>('/api/projects') ?? []
  );
  const [loading, setLoading] = useState(
    () => !(getCachedApiData('/api/files') && getCachedApiData('/api/projects'))
  );
  const [selectedProjectId, setSelectedProjectId] = useState(() => {
    const cachedProjs = getCachedApiData<ProjectRecord[]>('/api/projects');
    if (!cachedProjs) return '';
    const editable = user ? cachedProjs.filter((p) => canEditProject(user, p)) : cachedProjs;
    return editable[0]?.projectId || '';
  });
  const [uploading, setUploading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<FileRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileRecord | null>(null);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.projectId, p])), [projects]);
  const editableProjects = useMemo(
    () => (user ? projects.filter((p) => canEditProject(user, p)) : projects),
    [projects, user]
  );

  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [fRes, pRes] = await Promise.all([
        apiFetch<FileRecord[]>('/api/files'),
        apiFetch<ProjectRecord[]>('/api/projects'),
      ]);
      if (fRes.success && fRes.data) setFiles(fRes.data);
      if (pRes.success && pRes.data) {
        setProjects(pRes.data);
        const editable = user ? pRes.data.filter((p) => canEditProject(user, p)) : pRes.data;
        if (!selectedProjectId && editable[0]) setSelectedProjectId(editable[0].projectId);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const hasCached = Boolean(getCachedApiData('/api/files') && getCachedApiData('/api/projects'));
    if (hasCached && isApiCacheFresh('/api/files', 3500) && isApiCacheFresh('/api/projects', 3500)) {
      return;
    }
    void loadData(hasCached);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRealtimeRefresh(() => {
    void loadData(true);
  });

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!selectedProjectId) {
      notify('warning', 'กรุณาเลือกโครงการ', 'ต้องเลือกโครงการก่อนอัปโหลดเอกสาร');
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('projectId', selectedProjectId);
      fd.append('category', file.type.startsWith('image/') ? 'image' : 'document');
      const res = await apiUpload<FileRecord>('/api/files/upload', fd);
      if (!res.success) {
        notify('error', 'อัปโหลดไม่สำเร็จ', res.message);
        return;
      }
      if (res.data) {
        setFiles((prev) => [res.data!, ...prev]);
      }
      notify('success', 'อัปโหลดไฟล์สำเร็จ');
      void loadData(true);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleView = async (f: FileRecord) => {
    try {
      const { blob } = await fetchProtectedBlob(`/api/files/${f.fileId}/view`);
      setPreviewFile(f);
      setPreviewUrl(URL.createObjectURL(blob));
    } catch (err) {
      notify('error', 'เปิดไฟล์ไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  const handleDownload = async (f: FileRecord) => {
    try {
      const { blob, filename } = await fetchProtectedBlob(`/api/files/${f.fileId}/download`);
      triggerBlobDownload(blob, filename || f.originalName);
    } catch (err) {
      notify('error', 'ดาวน์โหลดไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.fileId;
    const res = await apiFetch(`/api/files/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบไฟล์ไม่สำเร็จ', res.message);
      return;
    }
    setFiles((prev) => prev.filter((f) => f.fileId !== targetId));
    setDeleteTarget(null);
    notify('success', 'ลบไฟล์สำเร็จ');
    void loadData(true);
  };

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-teal flex items-center justify-center text-white">
            <FolderOpen className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">คลังเอกสารและไฟล์โครงการ</h2>
            <p className="text-xs text-[#515D7D]">จัดเก็บอัตโนมัติตามโครงสร้าง: ฝ่ายงาน &gt; ปีงบประมาณ &gt; ชื่อโครงการ</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {settings?.googleDriveFolderUrl && (
            <a
              href={settings.googleDriveFolderUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-pastel btn-secondary px-3.5 py-2.5 text-xs"
            >
              เปิดคลัง Google Drive
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          <select
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-white text-sm max-w-[280px]"
          >
            <option value="">เลือกโครงการเพื่ออัปโหลด</option>
            {editableProjects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.projectCode} · {p.name}
              </option>
            ))}
          </select>
          <label className="btn-pastel btn-teal px-5 py-2.5 text-sm cursor-pointer">
            <Upload className="w-4 h-4" />
            {uploading ? 'กำลังอัปโหลด...' : 'อัปโหลดเอกสาร'}
            <input type="file" className="hidden" disabled={uploading} onChange={handleUpload} />
          </label>
        </div>
      </div>

      {loading ? (
        <SkeletonTable rows={5} />
      ) : (
        <div className="pastel-card p-6">
          {files.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีเอกสารในคลังไฟล์</p>
          ) : (
            <div className="divide-y divide-[#DFD9C8]">
              {files.map((f) => {
                const canDelete = !user || (f.projectId ? canEditProject(user, projectMap.get(f.projectId)) : user.role === 'admin');
                return (
                  <div key={f.fileId} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-sm text-[#1C2B4F] truncate">{f.originalName}</p>
                      <p className="text-xs text-[#515D7D] mt-0.5 truncate">
                        โฟลเดอร์: {f.folderPath} · {formatBytes(f.size)} · โดย {f.uploadedByName} · {formatThaiDateTime(f.createdAt)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {f.driveWebViewLink && (
                        <a
                          href={f.driveWebViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                        >
                          เปิดใน Drive
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button type="button" onClick={() => handleView(f)} className="btn-pastel btn-secondary px-3 py-1.5 text-xs">
                        <Eye className="w-3.5 h-3.5" />
                        เปิดไฟล์
                      </button>
                      <button type="button" onClick={() => handleDownload(f)} className="btn-pastel btn-primary px-3 py-1.5 text-xs">
                        <Download className="w-3.5 h-3.5" />
                        ดาวน์โหลด
                      </button>
                      {canDelete && (
                        <button type="button" onClick={() => runProtected(() => setDeleteTarget(f))} className="btn-pastel btn-danger p-1.5">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <Modal
        open={Boolean(previewUrl && previewFile)}
        onClose={() => {
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          setPreviewUrl(null);
          setPreviewFile(null);
        }}
        title={previewFile?.originalName || 'ตัวอย่างเอกสาร'}
        maxWidth="max-w-4xl"
      >
        {previewUrl && previewFile && (
          previewFile.mimeType.startsWith('image/') ? (
            <img src={previewUrl} alt={previewFile.originalName} className="w-auto h-auto mx-auto rounded-2xl" />
          ) : previewFile.mimeType === 'application/pdf' ? (
            <iframe src={previewUrl} title={previewFile.originalName} className="w-full min-h-[78dvh] h-[82dvh] rounded-xl border border-[#DFD9C8]" />
          ) : (
            <div className="text-center py-10 space-y-3">
              <p className="text-sm text-[#515D7D]">กรุณาดาวน์โหลดเพื่อเปิดไฟล์เอกสารชนิดนี้</p>
              <button type="button" onClick={() => handleDownload(previewFile)} className="btn-pastel btn-primary px-5 py-2.5 text-sm">
                <Download className="w-4 h-4" />
                ดาวน์โหลดไฟล์
              </button>
            </div>
          )
        )}
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="ยืนยันการลบไฟล์"
        message={
          deleteTarget?.driveFileId
            ? `ต้องการลบไฟล์ "${deleteTarget.originalName}" ออกจากระบบและย้ายไฟล์ใน Google Drive ลงถังขยะใช่หรือไม่?`
            : `ต้องการลบไฟล์ "${deleteTarget?.originalName || ''}" ใช่หรือไม่?`
        }
        confirmLabel="ลบไฟล์"
      />
    </div>
  );
}
