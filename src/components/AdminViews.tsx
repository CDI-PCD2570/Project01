import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  History,
  KeyRound,
  Loader2,
  Plus,
  Search,
  Settings as SettingsIcon,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import {
  apiFetch,
  apiUpload,
  fetchProtectedBlob,
  formatThaiDateTime,
  getCachedApiData,
  triggerBlobDownload,
} from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import type {
  DepartmentRecord,
  LogRecord,
  PublicSettings,
  UserRecord,
  UserRole,
} from '../types';
import { GoogleWorkspacePanel } from './GoogleWorkspacePanel';
import { ConfirmationModal, Modal, PaginationBar, SkeletonTable, StatusIndicator } from './UiKit';

// ============================================================================
// 1. USERS MANAGEMENT VIEW (Admin only — Blue Accent)
// ============================================================================
export function UsersView({
  departments,
  onUsersChanged,
  notify,
}: {
  departments: DepartmentRecord[];
  onUsersChanged: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [users, setUsers] = useState<UserRecord[]>(
    () => getCachedApiData<UserRecord[]>('/api/users') ?? []
  );
  const [loading, setLoading] = useState(() => !getCachedApiData('/api/users'));
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [form, setForm] = useState({
    username: '',
    password: '',
    fullName: '',
    position: '',
    departmentId: departments[0]?.departmentId || '',
    role: 'user' as UserRole,
    status: 'active' as 'active' | 'inactive',
  });

  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const loadUsers = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<UserRecord[]>('/api/users');
      if (res.success && res.data) setUsers(res.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadUsers(Boolean(getCachedApiData('/api/users')));
  }, []);

  useRealtimeRefresh(() => {
    void loadUsers(true);
  });

  const deferredSearch = useDeferredValue(search);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return users.filter(
      (u) =>
        !q ||
        u.username.toLowerCase().includes(q) ||
        u.fullName.toLowerCase().includes(q) ||
        (u.departmentName || '').toLowerCase().includes(q)
    );
  }, [users, deferredSearch]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = editing
      ? await apiFetch<UserRecord>(`/api/users/${editing.userId}`, {
          method: 'PUT',
          body: JSON.stringify({
            fullName: form.fullName,
            position: form.position,
            departmentId: form.departmentId,
            role: form.role,
            status: form.status,
          }),
        })
      : await apiFetch<UserRecord>('/api/users', {
          method: 'POST',
          body: JSON.stringify(form),
        });
    if (!res.success) {
      notify('error', 'บันทึกผู้ใช้งานไม่สำเร็จ', res.message);
      return;
    }
    const saved = res.data;
    if (saved) {
      setUsers((prev) =>
        editing ? prev.map((u) => (u.userId === saved.userId ? saved : u)) : [saved, ...prev]
      );
    }
    setModalOpen(false);
    notify('success', editing ? 'อัปเดตผู้ใช้งานสำเร็จ' : 'เพิ่มผู้ใช้งานสำเร็จ');
    void loadUsers(true);
    void onUsersChanged();
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    const res = await apiFetch(`/api/users/${resetTarget.userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    });
    if (!res.success) {
      notify('error', 'รีเซ็ตรหัสผ่านไม่สำเร็จ', res.message);
      return;
    }
    notify('success', 'รีเซ็ตรหัสผ่านสำเร็จ', `ตั้งรหัสผ่านใหม่ให้ ${resetTarget.username} แล้ว`);
    setResetTarget(null);
    setNewPassword('');
  };

  const roleLabel = (r: UserRole) =>
    r === 'admin' ? 'ผู้ดูแลระบบ (Admin)' : r === 'head' ? 'หัวหน้าฝ่าย / ผอ.กลุ่ม' : 'ผู้ใช้งานทั่วไป';

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-blue flex items-center justify-center text-white">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#262626]">จัดการผู้ใช้งานและสิทธิ์</h2>
            <p className="text-xs text-[#777777]">เพิ่ม แก้ไข ปิดใช้งาน และรีเซ็ตรหัสผ่านผู้ใช้งานในระบบ</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setForm({
              username: '',
              password: '',
              fullName: '',
              position: '',
              departmentId: departments[0]?.departmentId || '',
              role: 'user',
              status: 'active',
            });
            setModalOpen(true);
          }}
          className="btn-pastel btn-primary px-5 py-2.5 text-sm"
        >
          <Plus className="w-4 h-4" />
          เพิ่มผู้ใช้งาน
        </button>
      </div>

      <div className="pastel-card p-4">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-[#777777] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหา Username ชื่อ-นามสกุล หรือฝ่ายงาน..."
            className="w-full pl-10 pr-4 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {loading ? (
        <SkeletonTable rows={5} />
      ) : (
        <div className="pastel-card p-5 sm:p-6 overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[780px]">
            <thead>
              <tr className="border-b border-[#ECECEC] text-xs text-[#777777]">
                <th className="py-3 px-2 font-medium">Username</th>
                <th className="py-3 px-2 font-medium">ชื่อ-นามสกุล / ตำแหน่ง</th>
                <th className="py-3 px-2 font-medium">ฝ่ายงาน</th>
                <th className="py-3 px-2 font-medium">สิทธิ์การใช้งาน</th>
                <th className="py-3 px-2 font-medium">สถานะ</th>
                <th className="py-3 px-2 font-medium text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECECEC] text-sm">
              {filtered.map((u) => (
                <tr key={u.userId} className="hover:bg-[#F8F8F6]/70">
                  <td className="py-3 px-2 font-medium text-[#377BEA]">{u.username}</td>
                  <td className="py-3 px-2">
                    <p className="font-medium text-[#262626]">{u.fullName}</p>
                    <p className="text-xs text-[#777777]">{u.position || '-'}</p>
                  </td>
                  <td className="py-3 px-2 text-xs text-[#262626]">{u.departmentName}</td>
                  <td className="py-3 px-2 text-xs font-medium text-[#745CE9]">{roleLabel(u.role)}</td>
                  <td className="py-3 px-2">
                    <StatusIndicator status={u.status} />
                  </td>
                  <td className="py-3 px-2">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(u);
                          setForm({
                            username: u.username,
                            password: '',
                            fullName: u.fullName,
                            position: u.position,
                            departmentId: u.departmentId || departments[0]?.departmentId || '',
                            role: u.role,
                            status: u.status,
                          });
                          setModalOpen(true);
                        }}
                        className="btn-pastel btn-warning px-3 py-1.5 text-xs"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        แก้ไข
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResetTarget(u);
                          setNewPassword('');
                        }}
                        className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        Reset Password
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'แก้ไขข้อมูลผู้ใช้งาน' : 'เพิ่มผู้ใช้งานใหม่'}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">Username *</label>
              <input
                type="text"
                disabled={Boolean(editing)}
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm disabled:opacity-65"
                required
              />
            </div>
            {!editing && (
              <div>
                <label className="block text-xs font-medium text-[#262626] mb-1">รหัสผ่าน *</label>
                <input
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
                  required
                />
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">ชื่อ-นามสกุล *</label>
              <input
                type="text"
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">ตำแหน่ง</label>
              <input
                type="text"
                value={form.position}
                onChange={(e) => setForm({ ...form, position: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">ฝ่ายงาน *</label>
              <select
                value={form.departmentId}
                onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              >
                {!departments.some((d) => d.departmentId === form.departmentId) && form.departmentId && (
                  <option value={form.departmentId}>{editing?.departmentName || form.departmentId}</option>
                )}
                {departments.map((d) => (
                  <option key={d.departmentId} value={d.departmentId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">ระดับสิทธิ์ (Role)</label>
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              >
                <option value="user">ผู้ใช้งานทั่วไป</option>
                <option value="head">หัวหน้าฝ่าย / ผอ.กลุ่ม</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#262626] mb-1">สถานะบัญชี</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as 'active' | 'inactive' })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              >
                <option value="active">ใช้งานปกติ</option>
                <option value="inactive">ปิดใช้งาน</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className="btn-pastel btn-secondary px-4 py-2 text-sm">
              ยกเลิก
            </button>
            <button type="submit" className="btn-pastel btn-success px-5 py-2 text-sm">
              บันทึกข้อมูล
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title={`รีเซ็ตรหัสผ่าน: ${resetTarget?.username || ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleResetPassword} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">กำหนดรหัสผ่านใหม่ *</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="อย่างน้อย 4 ตัวอักษร"
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setResetTarget(null)} className="btn-pastel btn-secondary px-4 py-2 text-sm">
              ยกเลิก
            </button>
            <button type="submit" className="btn-pastel btn-primary px-5 py-2 text-sm">
              บันทึกรหัสผ่านใหม่
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ============================================================================
// 2. DEPARTMENTS CRUD VIEW (Purple Accent)
// ============================================================================
export function DepartmentsView({
  isAdmin = true,
  onRequireAdmin,
  onDepartmentsChanged,
  notify,
}: {
  isAdmin?: boolean;
  onRequireAdmin?: () => void;
  onDepartmentsChanged: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const [list, setList] = useState<DepartmentRecord[]>(
    () => getCachedApiData<DepartmentRecord[]>('/api/departments') ?? []
  );
  const [loading, setLoading] = useState(() => !getCachedApiData('/api/departments'));
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DepartmentRecord | null>(null);
  const [form, setForm] = useState({ name: '', description: '', status: 'active' as 'active' | 'inactive' });
  const [deleteTarget, setDeleteTarget] = useState<DepartmentRecord | null>(null);

  const loadList = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<DepartmentRecord[]>('/api/departments');
      if (res.success && res.data) setList(res.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadList(Boolean(getCachedApiData('/api/departments')));
  }, []);

  useRealtimeRefresh(() => {
    void loadList(true);
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = editing
      ? await apiFetch<DepartmentRecord>(`/api/departments/${editing.departmentId}`, { method: 'PUT', body: JSON.stringify(form) })
      : await apiFetch<DepartmentRecord>('/api/departments', { method: 'POST', body: JSON.stringify(form) });
    if (!res.success) {
      notify('error', 'บันทึกฝ่ายงานไม่สำเร็จ', res.message);
      return;
    }
    const saved = res.data;
    if (saved) {
      setList((prev) =>
        editing ? prev.map((d) => (d.departmentId === saved.departmentId ? saved : d)) : [...prev, saved]
      );
    }
    setModalOpen(false);
    notify('success', editing ? 'แก้ไขฝ่ายงานสำเร็จ' : 'เพิ่มฝ่ายงานสำเร็จ');
    void loadList(true);
    void onDepartmentsChanged();
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.departmentId;
    const res = await apiFetch(`/api/departments/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบฝ่ายงานไม่สำเร็จ', res.message);
      return;
    }
    setList((prev) => prev.filter((d) => d.departmentId !== targetId));
    setDeleteTarget(null);
    notify('success', 'ลบฝ่ายงานเรียบร้อยแล้ว');
    void loadList(true);
    void onDepartmentsChanged();
  };

  const handleExport = async (d: DepartmentRecord) => {
    try {
      const { blob, filename } = await fetchProtectedBlob(`/api/departments/${d.departmentId}/export`);
      triggerBlobDownload(blob, filename || `department_${d.name}.csv`);
    } catch (err) {
      notify('error', 'ดาวน์โหลดไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-purple flex items-center justify-center text-white">
            <Building2 className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#262626]">จัดการฝ่ายงาน / กลุ่มงาน</h2>
            <p className="text-xs text-[#777777]">จัดการโครงสร้างฝ่ายงานแบบไดนามิกจากฐานข้อมูล</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!isAdmin) {
              onRequireAdmin?.();
              return;
            }
            setEditing(null);
            setForm({ name: '', description: '', status: 'active' });
            setModalOpen(true);
          }}
          className="btn-pastel btn-purple px-5 py-2.5 text-sm"
        >
          <Plus className="w-4 h-4" />
          เพิ่มฝ่ายงาน
        </button>
      </div>

      {!isAdmin && (
        <div className="pastel-card p-4 bg-[#745CE9]/5 border-[#745CE9]/20 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-[#262626]">
            <ShieldCheck className="w-4 h-4 text-[#745CE9] shrink-0" />
            <span>
              เข้าดูโครงสร้างฝ่ายงานและส่งออกข้อมูล CSV ได้ทันที · การเพิ่ม แก้ไข หรือลบฝ่ายงานสงวนสิทธิ์เฉพาะผู้ดูแลระบบ (Admin)
            </span>
          </div>
          <button
            type="button"
            onClick={() => onRequireAdmin?.()}
            className="btn-pastel btn-purple px-3.5 py-1.5 text-xs"
          >
            ปลดล็อกสิทธิ์ Admin
          </button>
        </div>
      )}

      {loading ? (
        <SkeletonTable rows={4} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {list.map((d) => (
            <div key={d.departmentId} className="pastel-card p-5 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs text-[#745CE9] font-medium tabular-nums">{d.departmentId}</p>
                    <h3 className="font-mitr font-medium text-base text-[#262626]">{d.name}</h3>
                  </div>
                  <StatusIndicator status={d.status} />
                </div>
                <p className="text-sm text-[#777777]">{d.description || '-'}</p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[#ECECEC]">
                <button
                  type="button"
                  onClick={() => handleExport(d)}
                  className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  ส่งออก CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isAdmin) {
                      onRequireAdmin?.();
                      return;
                    }
                    setEditing(d);
                    setForm({ name: d.name, description: d.description, status: d.status });
                    setModalOpen(true);
                  }}
                  className="btn-pastel btn-warning px-3 py-1.5 text-xs"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  แก้ไข
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isAdmin) {
                      onRequireAdmin?.();
                      return;
                    }
                    setDeleteTarget(d);
                  }}
                  className="btn-pastel btn-danger px-3 py-1.5 text-xs"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  ลบ
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'แก้ไขฝ่ายงาน' : 'เพิ่มฝ่ายงานใหม่'}>
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ชื่อฝ่ายงาน *</label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">คำอธิบาย</label>
            <textarea
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">สถานะ</label>
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as 'active' | 'inactive' })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            >
              <option value="active">ใช้งานปกติ</option>
              <option value="inactive">ปิดใช้งาน</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className="btn-pastel btn-secondary px-4 py-2 text-sm">
              ยกเลิก
            </button>
            <button type="submit" className="btn-pastel btn-success px-5 py-2 text-sm">
              บันทึกฝ่ายงาน
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="ยืนยันการลบฝ่ายงาน"
        message={`ต้องการลบฝ่ายงาน "${deleteTarget?.name || ''}" ใช่หรือไม่?`}
        confirmLabel="ลบฝ่ายงาน"
      />
    </div>
  );
}

// ============================================================================
// 3. SETTINGS & BACKUP VIEW (Admin only — Purple / Gray Accent)
// ============================================================================
export function SettingsView({
  user,
  settings,
  onSettingsSaved,
  onDataRestored,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  onSettingsSaved: (updated: PublicSettings) => void;
  onDataRestored?: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const buildFormFromSettings = (s: PublicSettings) => ({
    systemName: s.systemName,
    schoolName: s.schoolName,
    address: s.address,
    affiliation: s.affiliation,
    logoUrl: s.logoUrl,
    bannerUrl: s.bannerUrl,
    executiveName: s.executiveName,
    defaultFiscalYear: s.defaultFiscalYear,
    footerText: s.footerText,
    fiscalYearsText: s.fiscalYears.join(', '),
    budgetTypesText: s.budgetTypes.join(', '),
    expenseCategoriesText: s.expenseCategories.join(', '),
    projectStatusesText: s.projectStatuses.join(', '),
    newAdminPassword: '',
  });

  const [form, setForm] = useState(() => buildFormFromSettings(settings));
  const isDirtyRef = React.useRef(false);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);

  const updateFormField = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    isDirtyRef.current = true;
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  useEffect(() => {
    if (isDirtyRef.current) {
      // Only sync branding URLs if updated externally while preserving unsaved text edits
      return;
    }
    setForm((prev) => ({
      ...buildFormFromSettings(settings),
      newAdminPassword: prev.newAdminPassword,
    }));
  }, [settings]);

  const handleUploadBranding = async (field: 'logoUrl' | 'bannerUrl', file: File | undefined) => {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('category', 'branding');
    const res = await apiUpload<{ publicUrl?: string }>('/api/files/upload', fd);
    if (!res.success || !res.data?.publicUrl) {
      notify('error', 'อัปโหลดรูปไม่สำเร็จ', res.message);
      return;
    }
    const newUrl = res.data.publicUrl;
    setForm((prev) => ({ ...prev, [field]: newUrl }));
    const patchRes = await apiFetch<PublicSettings>('/api/settings/branding', {
      method: 'PATCH',
      body: JSON.stringify({ [field]: newUrl }),
    });
    if (patchRes.success && patchRes.data) {
      onSettingsSaved(patchRes.data);
      notify('success', 'อัปโหลดและบันทึกภาพเรียบร้อยแล้ว');
    } else {
      isDirtyRef.current = true;
      notify('success', 'อัปโหลดภาพเรียบร้อย', 'กด “บันทึกการตั้งค่า” เพื่อนำภาพไปใช้งาน');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const splitList = (t: string) =>
        t
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);

      const res = await apiFetch<PublicSettings>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          systemName: form.systemName,
          schoolName: form.schoolName,
          address: form.address,
          affiliation: form.affiliation,
          logoUrl: form.logoUrl,
          bannerUrl: form.bannerUrl,
          executiveName: form.executiveName,
          defaultFiscalYear: form.defaultFiscalYear,
          footerText: form.footerText,
          fiscalYears: splitList(form.fiscalYearsText),
          budgetTypes: splitList(form.budgetTypesText),
          expenseCategories: splitList(form.expenseCategoriesText),
          projectStatuses: splitList(form.projectStatusesText),
          newAdminPassword: form.newAdminPassword.trim() || undefined,
        }),
      });
      if (!res.success || !res.data) {
        notify('error', 'บันทึกการตั้งค่าไม่สำเร็จ', res.message);
        return;
      }
      isDirtyRef.current = false;
      setForm(buildFormFromSettings(res.data));
      onSettingsSaved(res.data);
      notify('success', 'บันทึกการตั้งค่าระบบเรียบร้อยแล้ว');
    } finally {
      setSaving(false);
    }
  };

  const handleBackupDownload = async () => {
    setBackingUp(true);
    try {
      const { blob, filename } = await fetchProtectedBlob('/api/backup/download');
      triggerBlobDownload(blob, filename || 'project_system_backup.zip');
      notify('success', 'สำรองข้อมูลสำเร็จ', 'ดาวน์โหลดไฟล์ ZIP ฐานข้อมูลและเอกสารทั้งหมดเรียบร้อย');
    } catch (err) {
      notify('error', 'สำรองข้อมูลไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    } finally {
      setBackingUp(false);
    }
  };

  return (
    <div className="space-y-6 animate-content-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-purple flex items-center justify-center text-white">
            <SettingsIcon className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#262626]">ตั้งค่าระบบและสำรองข้อมูล</h2>
            <p className="text-xs text-[#777777]">ปรับแต่งข้อมูลหน่วยงาน โลโก้ แบนเนอร์ ตัวเลือกหลัก รหัส Admin และสำรองข้อมูล</p>
          </div>
        </div>

        <button
          type="button"
          disabled={backingUp}
          onClick={handleBackupDownload}
          className="btn-pastel btn-primary px-5 py-2.5 text-sm"
        >
          {backingUp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          {backingUp ? 'กำลังสร้างไฟล์ ZIP สำรองข้อมูล...' : 'สำรองข้อมูลทั้งระบบ (.ZIP)'}
        </button>
      </div>

      <GoogleWorkspacePanel
        user={user}
        settings={settings}
        onSettingsSaved={(updated) => {
          onSettingsSaved(updated);
        }}
        onDataRestored={async () => {
          isDirtyRef.current = false;
          if (onDataRestored) await onDataRestored();
        }}
        notify={notify}
      />

      <form onSubmit={handleSave} className="pastel-card p-6 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ชื่อระบบ *</label>
            <input
              type="text"
              value={form.systemName}
              onChange={(e) => updateFormField('systemName', e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ชื่อสถานศึกษา / หน่วยงาน *</label>
            <input
              type="text"
              value={form.schoolName}
              onChange={(e) => updateFormField('schoolName', e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">สังกัด</label>
            <input
              type="text"
              value={form.affiliation}
              onChange={(e) => updateFormField('affiliation', e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ชื่อผู้บริหาร / ผู้อำนวยการ</label>
            <input
              type="text"
              value={form.executiveName}
              onChange={(e) => updateFormField('executiveName', e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[#262626] mb-1">ที่อยู่หน่วยงาน</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => updateFormField('address', e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
        </div>

        {/* Logo & Banner */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-[#ECECEC]">
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#262626]">Logo หน่วยงาน (URL หรืออัปโหลดไฟล์)</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={form.logoUrl}
                onChange={(e) => updateFormField('logoUrl', e.target.value)}
                className="flex-1 px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              />
              <label className="btn-pastel btn-secondary px-3 py-2 text-xs cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                อัปโหลด
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleUploadBranding('logoUrl', e.target.files?.[0])}
                />
              </label>
            </div>
            {form.logoUrl && (
              <img
                src={form.logoUrl}
                alt="Logo Preview"
                referrerPolicy="no-referrer"
                className="w-16 h-16 rounded-2xl border border-[#ECECEC] object-cover"
              />
            )}
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#262626]">Banner (URL หรืออัปโหลดไฟล์)</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={form.bannerUrl}
                onChange={(e) => updateFormField('bannerUrl', e.target.value)}
                className="flex-1 px-3 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
              />
              <label className="btn-pastel btn-secondary px-3 py-2 text-xs cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                อัปโหลด
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleUploadBranding('bannerUrl', e.target.files?.[0])}
                />
              </label>
            </div>
            {form.bannerUrl && (
              <img
                src={form.bannerUrl}
                alt="Banner Preview"
                referrerPolicy="no-referrer"
                className="w-full h-24 rounded-2xl border border-[#ECECEC] object-cover"
              />
            )}
          </div>
        </div>

        {/* Master Data Lists */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#ECECEC]">
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ปีงบประมาณเริ่มต้น</label>
            <input
              type="text"
              value={form.defaultFiscalYear}
              onChange={(e) => updateFormField('defaultFiscalYear', e.target.value)}
              className="w-full px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">รายการปีงบประมาณ (คั่นด้วย ,)</label>
            <input
              type="text"
              value={form.fiscalYearsText}
              onChange={(e) => updateFormField('fiscalYearsText', e.target.value)}
              className="w-full px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ประเภท / แหล่งงบประมาณ (คั่นด้วย ,)</label>
            <input
              type="text"
              value={form.budgetTypesText}
              onChange={(e) => updateFormField('budgetTypesText', e.target.value)}
              className="w-full px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">หมวดค่าใช้จ่าย (คั่นด้วย ,)</label>
            <input
              type="text"
              value={form.expenseCategoriesText}
              onChange={(e) => updateFormField('expenseCategoriesText', e.target.value)}
              className="w-full px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">สถานะโครงการ (คั่นด้วย ,)</label>
            <input
              type="text"
              value={form.projectStatusesText}
              onChange={(e) => updateFormField('projectStatusesText', e.target.value)}
              className="w-full px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#262626] mb-1">ข้อความ Footer</label>
            <input
              type="text"
              value={form.footerText}
              onChange={(e) => updateFormField('footerText', e.target.value)}
              className="w-full px-3.5 py-2 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
        </div>

        {/* Admin Password Update */}
        <div className="pt-4 border-t border-[#ECECEC]">
          <div className="max-w-md space-y-1.5">
            <label className="flex items-center gap-2 text-xs font-medium text-[#262626]">
              <ShieldAlert className="w-4 h-4 text-[#745CE9]" />
              เปลี่ยนรหัสผ่าน Admin ใหม่ (เว้นว่างหากไม่ต้องการเปลี่ยน)
            </label>
            <input
              type="password"
              autoComplete="new-password"
              value={form.newAdminPassword}
              onChange={(e) => updateFormField('newAdminPassword', e.target.value)}
              placeholder="รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร)"
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button type="submit" disabled={saving} className="btn-pastel btn-success px-6 py-2.5 text-sm">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            บันทึกการตั้งค่า
          </button>
        </div>
      </form>
    </div>
  );
}

// ============================================================================
// 4. AUDIT LOGS VIEW (Admin only)
// ============================================================================
export function LogsView() {
  const [logs, setLogs] = useState<LogRecord[]>(
    () => getCachedApiData<LogRecord[]>('/api/logs') ?? []
  );
  const [loading, setLoading] = useState(() => !getCachedApiData('/api/logs'));
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const loadLogs = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<LogRecord[]>('/api/logs');
      if (res.success && res.data) setLogs(res.data);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadLogs(Boolean(getCachedApiData('/api/logs')));
  }, []);

  useRealtimeRefresh(() => {
    void loadLogs(true);
  });

  const deferredSearch = useDeferredValue(search);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return logs.filter(
      (l) =>
        !q ||
        l.action.toLowerCase().includes(q) ||
        l.detail.toLowerCase().includes(q) ||
        l.userFullName.toLowerCase().includes(q) ||
        l.username.toLowerCase().includes(q)
    );
  }, [logs, deferredSearch]);

  const pageSize = 12;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paged = filtered.slice((Math.min(page, totalPages) - 1) * pageSize, Math.min(page, totalPages) * pageSize);

  return (
    <div className="space-y-5 animate-content-in">
      <div className="flex items-center gap-3.5">
        <div className="w-12 h-12 rounded-2xl grad-purple flex items-center justify-center text-white">
          <History className="w-6 h-6" />
        </div>
        <div>
          <h2 className="font-mitr font-semibold text-xl text-[#262626]">บันทึกประวัติการใช้งานระบบ (Audit Log)</h2>
          <p className="text-xs text-[#777777]">ตรวจสอบกิจกรรมสำคัญและการเปลี่ยนแปลงข้อมูลทั้งหมดในระบบ</p>
        </div>
      </div>

      <div className="pastel-card p-4">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-[#777777] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="ค้นหา Action ผู้ใช้งาน หรือรายละเอียด..."
            className="w-full pl-10 pr-4 py-2.5 rounded-[12px] border border-[#ECECEC] bg-[#F8F8F6] text-sm focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {loading ? (
        <SkeletonTable rows={6} />
      ) : (
        <div className="pastel-card p-5 sm:p-6">
          {paged.length === 0 ? (
            <p className="text-sm text-[#777777] py-10 text-center">ยังไม่มีประวัติการใช้งาน</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[760px]">
                <thead>
                  <tr className="border-b border-[#ECECEC] text-xs text-[#777777]">
                    <th className="py-3 px-2 font-medium">วัน-เวลา</th>
                    <th className="py-3 px-2 font-medium">ผู้ใช้งาน</th>
                    <th className="py-3 px-2 font-medium">กิจกรรม (Action)</th>
                    <th className="py-3 px-2 font-medium">รายละเอียด</th>
                    <th className="py-3 px-2 font-medium">Record ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECECEC] text-sm">
                  {paged.map((l) => (
                    <tr key={l.logId} className="hover:bg-[#F8F8F6]/70">
                      <td className="py-3 px-2 text-xs text-[#777777] tabular-nums whitespace-nowrap">
                        {formatThaiDateTime(l.timestamp)}
                      </td>
                      <td className="py-3 px-2 text-xs">
                        <p className="font-medium text-[#262626]">{l.userFullName}</p>
                        <p className="text-[#777777]">@{l.username}</p>
                      </td>
                      <td className="py-3 px-2 text-xs font-medium text-[#745CE9]">{l.action}</td>
                      <td className="py-3 px-2 text-xs text-[#262626]">{l.detail}</td>
                      <td className="py-3 px-2 text-xs text-[#777777] tabular-nums">{l.recordId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={Math.min(page, totalPages)} totalPages={totalPages} totalItems={filtered.length} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
