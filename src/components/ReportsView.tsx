import React, { useEffect, useState } from 'react';
import { CheckCircle2, Eye, FileText, Printer } from 'lucide-react';
import { apiFetch, fetchProtectedBlob, formatCurrency, formatThaiDate, getCachedApiData } from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import type {
  ActivityRecord,
  ExpenseRecord,
  FileRecord,
  ProjectRecord,
  PublicSettings,
  ReportRecord,
  UserRecord,
} from '../types';
import { A4PreviewModal, triggerA4Print } from './A4PrintPreview';
import { SkeletonTable, TransparentLogo } from './UiKit';

interface ReportProjectDetail {
  project: ProjectRecord;
  activities: ActivityRecord[];
  expenses: ExpenseRecord[];
  files: FileRecord[];
  reports: ReportRecord[];
}

export function ReportsView({
  initialProjectId,
  user,
  settings,
  isUnlocked = false,
  onRequireUnlock,
  notify,
}: {
  initialProjectId?: string | null;
  user: UserRecord;
  settings: PublicSettings;
  isUnlocked?: boolean;
  onRequireUnlock?: (onUnlocked?: () => void) => boolean;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  void isUnlocked;
  const cachedProjects = getCachedApiData<ProjectRecord[]>('/api/projects');
  const resolvedInitialId = initialProjectId || cachedProjects?.[0]?.projectId || '';
  const [projects, setProjects] = useState<ProjectRecord[]>(() => cachedProjects ?? []);
  const [selectedProjectId, setSelectedProjectId] = useState(resolvedInitialId);
  const [detail, setDetail] = useState<ReportProjectDetail | null>(
    () => (resolvedInitialId ? getCachedApiData<ReportProjectDetail>(`/api/projects/${resolvedInitialId}`) ?? null : null)
  );
  const [loading, setLoading] = useState(() => !cachedProjects);
  const [saving, setSaving] = useState(false);
  const [imageUrls, setImageUrls] = useState<{ fileId: string; name: string; url: string }[]>([]);
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);

  const handlePrintReport = () => {
    triggerA4Print(() => {
      setPrintPreviewOpen(true);
      notify('info', 'เปิดตัวอย่างเอกสาร A4 แล้ว', 'สามารถใช้เมนูแชร์ หรือจุดสามจุดของเบราว์เซอร์ > พิมพ์ เพื่อบันทึกเป็น PDF');
    });
  };

  const isDirtyRef = React.useRef(false);
  const [form, setFormState] = useState({
    reportId: '',
    title: '',
    docNumber: '',
    summary: '',
    kpiResult: '',
    problems: '',
    recommendations: '',
    preparedBy: user.fullName,
    status: 'ฉบับร่าง' as ReportRecord['status'],
  });

  const setForm: typeof setFormState = (updater) => {
    isDirtyRef.current = true;
    setFormState(updater);
  };

  const loadProjects = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<ProjectRecord[]>('/api/projects');
      if (res.success && res.data) {
        setProjects(res.data);
        if (initialProjectId) setSelectedProjectId(initialProjectId);
        else if (!selectedProjectId && res.data[0]) setSelectedProjectId(res.data[0].projectId);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const activeObjectUrlsRef = React.useRef<string[]>([]);

  const replaceImageUrls = (next: { fileId: string; name: string; url: string }[]) => {
    for (const prevUrl of activeObjectUrlsRef.current) {
      URL.revokeObjectURL(prevUrl);
    }
    activeObjectUrlsRef.current = next.map((x) => x.url);
    setImageUrls(next);
  };

  useEffect(() => {
    return () => {
      for (const prevUrl of activeObjectUrlsRef.current) {
        URL.revokeObjectURL(prevUrl);
      }
      activeObjectUrlsRef.current = [];
    };
  }, []);

  const loadProjectDetail = async (projectId: string, silent = false) => {
    if (!projectId) {
      setDetail(null);
      replaceImageUrls([]);
      return;
    }
    const res = await apiFetch<ReportProjectDetail>(`/api/projects/${projectId}`);
    if (!res.success || !res.data) return;
    setDetail(res.data);
    if (!silent || !isDirtyRef.current) {
      const existing = res.data.reports[0];
      if (existing) {
        setFormState({
          reportId: existing.reportId,
          title: existing.title,
          docNumber: existing.docNumber,
          summary: existing.summary,
          kpiResult: existing.kpiResult,
          problems: existing.problems,
          recommendations: existing.recommendations,
          preparedBy: existing.preparedBy,
          status: existing.status,
        });
      } else {
        setFormState({
          reportId: '',
          title: `รายงานผลการดำเนินงาน ${res.data.project.name}`,
          docNumber: '',
          summary: '',
          kpiResult: res.data.project.kpi || '',
          problems: '',
          recommendations: '',
          preparedBy: res.data.project.responsibleName || user.fullName,
          status: 'ฉบับร่าง',
        });
      }
    }

    const imgs = res.data.files.filter((f) => f.mimeType.startsWith('image/')).slice(0, 4);
    if (imgs.length === 0) {
      replaceImageUrls([]);
      return;
    }
    const loadedResults = await Promise.all(
      imgs.map(async (f) => {
        try {
          const { blob } = await fetchProtectedBlob(`/api/files/${f.fileId}/view`);
          return { fileId: f.fileId, name: f.originalName, url: URL.createObjectURL(blob) };
        } catch {
          return null;
        }
      })
    );
    replaceImageUrls(loadedResults.filter((x): x is { fileId: string; name: string; url: string } => x !== null));
  };

  useEffect(() => {
    void loadProjects(Boolean(getCachedApiData('/api/projects')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProjectId]);

  useEffect(() => {
    isDirtyRef.current = false;
    const cachedDetail = selectedProjectId
      ? getCachedApiData<ReportProjectDetail>(`/api/projects/${selectedProjectId}`)
      : undefined;
    if (cachedDetail) {
      setDetail(cachedDetail);
    }
    void loadProjectDetail(selectedProjectId, Boolean(cachedDetail));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProjectId, user.fullName]);

  useRealtimeRefresh(() => {
    void loadProjects(true);
    if (selectedProjectId) {
      void loadProjectDetail(selectedProjectId, true);
    }
  });

  const canMutate = Boolean(
    detail &&
      (user.role === 'admin' ||
        user.userId === 'PUBLIC-USER' ||
        (user.role === 'head' && detail.project.departmentId === user.departmentId) ||
        detail.project.responsibleUserId === user.userId ||
        detail.project.createdBy === user.userId ||
        (detail.project.coResponsible || '').includes(user.fullName))
  );

  const executeSave = async () => {
    if (!detail || !canMutate) return;
    setSaving(true);
    try {
      const res = await apiFetch<ReportRecord>('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          projectId: detail.project.projectId,
          activityImageIds: detail.files.filter((f) => f.mimeType.startsWith('image/')).map((f) => f.fileId),
          attachmentFileIds: detail.files.filter((f) => !f.mimeType.startsWith('image/')).map((f) => f.fileId),
        }),
      });
      if (!res.success) {
        notify('error', 'บันทึกรายงานไม่สำเร็จ', res.message);
        return;
      }
      isDirtyRef.current = false;
      if (res.data?.reportId) {
        const savedReport = res.data;
        setFormState((prev) => ({ ...prev, reportId: savedReport.reportId }));
        setDetail((prev) => (prev ? { ...prev, reports: [savedReport] } : prev));
      }
      notify('success', 'บันทึกรายงานผลโครงการสำเร็จ');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !canMutate) return;
    if (form.reportId && onRequireUnlock) {
      onRequireUnlock(() => {
        void executeSave();
      });
      return;
    }
    void executeSave();
  };

  return (
    <div className="space-y-6 animate-content-in">
      {/* Control Toolbar (hidden during print) */}
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl grad-pink flex items-center justify-center text-white">
            <FileText className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-mitr font-semibold text-xl text-[#1C2B4F]">รายงานผลการดำเนินงานโครงการ (A4)</h2>
            <p className="text-xs text-[#515D7D]">จัดทำรายงานราชการอย่างเป็นทางการ พร้อมสั่งพิมพ์หรือบันทึกเป็น PDF</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
          <select
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="w-full sm:w-auto sm:max-w-[320px] px-4 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-white text-sm"
          >
            <option value="">เลือกโครงการ</option>
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.projectCode} · {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!detail}
            onClick={() => setPrintPreviewOpen(true)}
            className="btn-pastel btn-secondary min-h-[44px] px-4 py-2.5 text-sm flex-1 sm:flex-none"
          >
            <Eye className="w-4 h-4" />
            ดูตัวอย่างเต็มหน้า A4
          </button>
          <button
            type="button"
            disabled={!detail}
            onClick={handlePrintReport}
            className="btn-pastel btn-danger min-h-[44px] px-5 py-2.5 text-sm flex-1 sm:flex-none"
          >
            <Printer className="w-4 h-4" />
            พิมพ์ / บันทึกเป็น PDF (A4)
          </button>
        </div>
      </div>

      {loading ? (
        <SkeletonTable rows={6} />
      ) : !detail ? (
        <div className="pastel-card p-10 text-center text-sm text-[#515D7D]">
          ยังไม่มีโครงการสำหรับออกรายงาน
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start print-wrapper-block">
          {/* Left Edit Panel (hidden during print) */}
          <form onSubmit={handleSave} className="no-print xl:col-span-5 pastel-card p-6 space-y-4">
            <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">ข้อมูลประกอบรายงานผล</h3>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ชื่อรายงาน *</label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เลขที่หนังสือ</label>
                <input
                  type="text"
                  value={form.docNumber}
                  onChange={(e) => setForm({ ...form, docNumber: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะรายงาน</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as ReportRecord['status'] })}
                  className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                >
                  <option value="ฉบับร่าง">ฉบับร่าง</option>
                  <option value="เสนอรายงาน">เสนอรายงาน</option>
                  <option value="อนุมัติแล้ว">อนุมัติแล้ว</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สรุปผลการดำเนินงาน</label>
              <textarea
                rows={3}
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
                className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลตามตัวชี้วัดความสำเร็จ</label>
              <textarea
                rows={2}
                value={form.kpiResult}
                onChange={(e) => setForm({ ...form, kpiResult: e.target.value })}
                className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ปัญหา / อุปสรรค</label>
              <textarea
                rows={2}
                value={form.problems}
                onChange={(e) => setForm({ ...form, problems: e.target.value })}
                className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ข้อเสนอแนะ</label>
              <textarea
                rows={2}
                value={form.recommendations}
                onChange={(e) => setForm({ ...form, recommendations: e.target.value })}
                className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้รายงาน</label>
              <input
                type="text"
                value={form.preparedBy}
                onChange={(e) => setForm({ ...form, preparedBy: e.target.value })}
                className="w-full px-3.5 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            {canMutate ? (
              <button type="submit" disabled={saving} className="btn-pastel btn-success w-full py-2.5 text-sm">
                <CheckCircle2 className="w-4 h-4" />
                {saving ? 'กำลังบันทึก...' : 'บันทึกรายงานผลโครงการ'}
              </button>
            ) : (
              <p className="text-xs text-[#515D7D] text-center py-2 bg-[#FAF8F2] rounded-xl">
                เฉพาะผู้รับผิดชอบโครงการ หัวหน้าฝ่าย หรือผู้ดูแลระบบเท่านั้นที่สามารถบันทึกรายงานได้
              </p>
            )}
          </form>

          {/* Right Official A4 Thai Government Document Preview */}
          {(() => {
            const renderDocumentBody = (forceDesktopCols: boolean) => (
              <>
                <div className="print-keep-together flex items-start gap-3 sm:gap-4 border-b-2 border-[#1C2B4F] pb-4 mb-5">
                  {settings.logoUrl && (
                    <TransparentLogo
                      src={settings.logoUrl}
                      alt={settings.schoolName}
                      className="w-14 h-14 sm:w-16 sm:h-16 object-contain shrink-0"
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-[#555]">{settings.affiliation}</p>
                    <h3 className="font-mitr font-semibold text-base sm:text-lg text-[#111] leading-snug">{settings.schoolName}</h3>
                    <p className="text-xs text-[#555]">{settings.address}</p>
                  </div>
                  <div className="text-right text-xs tabular-nums shrink-0">
                    <p className="font-semibold">ที่ {form.docNumber}</p>
                    <p>ปีงบประมาณ {detail.project.fiscalYear}</p>
                  </div>
                </div>

                <div className="print-keep-together text-center mb-5">
                  <h4 className="font-mitr font-semibold text-base">{form.title}</h4>
                  <p className="text-xs text-[#555]">
                    รหัสโครงการ: {detail.project.projectCode} · ฝ่ายงาน: {detail.project.departmentName}
                  </p>
                </div>

                <div className="space-y-4">
                  <div className="print-keep-together">
                    <p className="font-semibold">1. ข้อมูลทั่วไปของโครงการ</p>
                    <div className={`grid ${forceDesktopCols ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2'} print-grid-2 gap-x-4 gap-y-1 pl-3 sm:pl-4 mt-1 text-[13px]`}>
                      <p>แผนงาน: {detail.project.planName || '-'}</p>
                      <p>ผู้รับผิดชอบ: {detail.project.responsibleName}</p>
                      <p>ระยะเวลา: {formatThaiDate(detail.project.startDate)} – {formatThaiDate(detail.project.endDate)}</p>
                      <p>สถานที่: {detail.project.location || settings.schoolName}</p>
                      <p>กลุ่มเป้าหมาย: {detail.project.targetGroup || '-'}</p>
                      <p>แหล่งงบประมาณ: {detail.project.budgetSource || '-'}</p>
                    </div>
                  </div>

                  <div className="print-keep-together">
                    <p className="font-semibold">2. วัตถุประสงค์และเป้าหมาย</p>
                    <p className="pl-3 sm:pl-4 whitespace-pre-line">{detail.project.objectives || '-'}</p>
                    <p className="pl-3 sm:pl-4 mt-1 text-[13px]">
                      เป้าหมายเชิงปริมาณ: {detail.project.quantitativeTarget || '-'} | เชิงคุณภาพ: {detail.project.qualitativeTarget || '-'}
                    </p>
                  </div>

                  <div>
                    <p className="print-section-title font-semibold">3. กิจกรรมที่ดำเนินการ ({detail.activities.length} กิจกรรม)</p>
                    {detail.activities.length === 0 ? (
                      <p className="pl-3 sm:pl-4 text-[#555]">- ไม่มีกิจกรรมย่อย -</p>
                    ) : (
                      <table className="w-full print-table-fixed border-collapse border border-[#999] mt-1.5 text-[12px]">
                        <thead>
                          <tr className="bg-[#F4F4F2]">
                            <th className="border border-[#999] px-2 py-1 text-left w-[60%]">กิจกรรม</th>
                            <th className="border border-[#999] px-2 py-1 text-right w-[24%]">งบประมาณ</th>
                            <th className="border border-[#999] px-2 py-1 text-center w-[16%]">สำเร็จ</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.activities.map((a) => (
                            <tr key={a.activityId}>
                              <td className="border border-[#999] px-2 py-1">{a.name}</td>
                              <td className="border border-[#999] px-2 py-1 text-right tabular-nums">{formatCurrency(a.budget)}</td>
                              <td className="border border-[#999] px-2 py-1 text-center tabular-nums">{a.progressPercent}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <div className="print-keep-together">
                    <p className="font-semibold">4. สรุปงบประมาณและการเบิกจ่าย</p>
                    <div className={`grid ${forceDesktopCols ? 'grid-cols-3' : 'grid-cols-1 sm:grid-cols-3'} print-grid-3 gap-2 pl-3 sm:pl-4 mt-1 text-[13px] tabular-nums`}>
                      <p>งบได้รับ: <strong>{formatCurrency(detail.project.budget)}</strong> บ.</p>
                      <p>ใช้จริง: <strong>{formatCurrency(detail.project.spentAmount)}</strong> บ.</p>
                      <p>คงเหลือ: <strong>{formatCurrency(detail.project.remainingBudget)}</strong> บ. ({detail.project.spentPercent}%)</p>
                    </div>
                  </div>

                  <div className="print-keep-together">
                    <p className="font-semibold">5. ผลการดำเนินงานและผลตามตัวชี้วัด</p>
                    <p className="pl-3 sm:pl-4 whitespace-pre-line">{form.summary || '-'}</p>
                    <p className="pl-3 sm:pl-4 mt-1 text-[13px]">ผลตัวชี้วัด: {form.kpiResult || detail.project.kpi || '-'}</p>
                  </div>

                  <div className={`print-keep-together grid ${forceDesktopCols ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2'} print-grid-2 gap-4`}>
                    <div>
                      <p className="font-semibold">6. ปัญหาและอุปสรรค</p>
                      <p className="pl-3 sm:pl-4 whitespace-pre-line">{form.problems || 'ไม่มี'}</p>
                    </div>
                    <div>
                      <p className="font-semibold">7. ข้อเสนอแนะ</p>
                      <p className="pl-3 sm:pl-4 whitespace-pre-line">{form.recommendations || '-'}</p>
                    </div>
                  </div>

                  {imageUrls.length > 0 && (
                    <div>
                      <p className="print-section-title font-semibold mb-2">8. ภาพประกอบกิจกรรม</p>
                      <div className={`grid ${forceDesktopCols ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2'} print-grid-2 gap-3`}>
                        {imageUrls.map((img) => (
                          <div key={img.fileId} className="print-keep-together border border-[#DDD] rounded-lg overflow-hidden">
                            <img src={img.url} alt={img.name} className="w-full h-32 object-cover" />
                            <p className="text-[11px] text-center py-1 px-2 truncate">{img.name}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detail.files.filter((f) => !f.mimeType.startsWith('image/')).length > 0 && (
                    <div className="print-keep-together">
                      <p className="font-semibold">เอกสารประกอบรายงาน</p>
                      <ul className="list-disc pl-8 text-[12px]">
                        {detail.files
                          .filter((f) => !f.mimeType.startsWith('image/'))
                          .map((f) => (
                            <li key={f.fileId}>{f.originalName}</li>
                          ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="print-keep-together flex justify-end mt-10 pt-6 text-center text-[13px]">
                  <div className="w-64 max-w-full space-y-6">
                    <p>ลงชื่อ ............................................... ผู้รายงาน</p>
                    <div>
                      <p>({form.preparedBy})</p>
                      <p className="text-xs text-[#555]">ผู้รับผิดชอบโครงการ</p>
                    </div>
                  </div>
                </div>
              </>
            );

            return (
              <>
                <div
                  className={`xl:col-span-7 ${printPreviewOpen ? 'no-print' : 'print-only-sheet'} bg-white border border-[#DFD9C8] rounded-[22px] shadow-sm p-4 sm:p-8 lg:p-10 text-[#1a1a1a] font-sarabun text-[13px] sm:text-[14px] leading-relaxed`}
                >
                  {renderDocumentBody(false)}
                </div>

                <A4PreviewModal
                  open={printPreviewOpen}
                  onClose={() => setPrintPreviewOpen(false)}
                  title="ตัวอย่างรายงานผลการดำเนินงานโครงการ (A4)"
                  subtitle={`${detail.project.projectCode} · ${detail.project.name}`}
                  onPrint={handlePrintReport}
                >
                  <div className="print-only-sheet font-sarabun text-[13.5px] leading-relaxed text-[#111]">
                    {renderDocumentBody(true)}
                  </div>
                </A4PreviewModal>
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
