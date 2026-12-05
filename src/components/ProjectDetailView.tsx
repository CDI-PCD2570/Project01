import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  ListChecks,
  MessageSquare,
  Plus,
  Printer,
  Receipt,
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
  ApprovalStatus,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  ProgressRecord,
  ProjectRecord,
  PublicSettings,
  ReportRecord,
  UserRecord,
} from '../types';
import { ConfirmationModal, Modal, SkeletonTable, StatusIndicator } from './UiKit';

interface ProjectDetailBundle {
  project: ProjectRecord;
  activities: ActivityRecord[];
  expenses: ExpenseRecord[];
  progress: ProgressRecord[];
  files: FileRecord[];
  reports: ReportRecord[];
}

export function ProjectDetailView({
  projectId,
  initialTab = 'info',
  tabRequestKey = 0,
  user,
  settings,
  departments = [],
  users = [],
  isUnlocked = false,
  onRequireUnlock,
  onBack,
  onOpenReportPrint,
  notify,
}: {
  projectId: string;
  initialTab?: 'info' | 'activities' | 'budget' | 'expenses' | 'progress' | 'files' | 'report';
  tabRequestKey?: number;
  user: UserRecord;
  settings: PublicSettings;
  departments?: DepartmentRecord[];
  users?: UserRecord[];
  isUnlocked?: boolean;
  onRequireUnlock?: (onUnlocked?: () => void) => boolean;
  onBack: () => void;
  onOpenReportPrint: (projectId: string) => void;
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
  const [bundle, setBundle] = useState<ProjectDetailBundle | null>(
    () => getCachedApiData<ProjectDetailBundle>(`/api/projects/${projectId}`) ?? null
  );
  const [loading, setLoading] = useState(
    () => !getCachedApiData<ProjectDetailBundle>(`/api/projects/${projectId}`)
  );
  const [tab, setTab] = useState<'info' | 'activities' | 'budget' | 'expenses' | 'progress' | 'files' | 'report'>(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [projectId, initialTab, tabRequestKey]);

  // Edit Project Modal state
  const [editProjModalOpen, setEditProjModalOpen] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [projForm, setProjForm] = useState({
    projectCode: '',
    name: '',
    fiscalYear: '',
    planName: '',
    departmentId: '',
    responsibleUserId: '',
    responsibleName: '',
    coResponsible: '',
    rationale: '',
    objectives: '',
    quantitativeTarget: '',
    qualitativeTarget: '',
    targetGroup: '',
    location: '',
    startDate: '',
    endDate: '',
    budget: '0',
    budgetSource: '',
    kpi: '',
    expectedOutcome: '',
    status: '',
    progressPercent: '0',
    notes: '',
  });

  // Review state (Head / Admin)
  const reviewDirtyRef = React.useRef(false);
  const [approvalStatus, setApprovalStatusState] = useState<ApprovalStatus>('รอตรวจสอบ');
  const [reviewComment, setReviewCommentState] = useState('');
  const [savingReview, setSavingReview] = useState(false);

  const setApprovalStatus = (val: ApprovalStatus) => {
    reviewDirtyRef.current = true;
    setApprovalStatusState(val);
  };
  const setReviewComment = (val: string) => {
    reviewDirtyRef.current = true;
    setReviewCommentState(val);
  };

  // Activity Modal
  const [actModalOpen, setActModalOpen] = useState(false);
  const [editingAct, setEditingAct] = useState<ActivityRecord | null>(null);
  const [actForm, setActForm] = useState({
    activityCode: '',
    name: '',
    description: '',
    responsibleName: RESPONSIBLE_GROUPS[0] as string,
    startDate: '',
    endDate: '',
    budget: '0',
    result: '',
    progressPercent: '0',
    status: 'กำลังดำเนินงาน',
    notes: '',
  });
  const [deleteActTarget, setDeleteActTarget] = useState<ActivityRecord | null>(null);

  // Expense Modal
  const [expModalOpen, setExpModalOpen] = useState(false);
  const [editingExp, setEditingExp] = useState<ExpenseRecord | null>(null);
  const [expForm, setExpForm] = useState({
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
    attachmentFileId: '',
  });
  const [expUploadFile, setExpUploadFile] = useState<File | null>(null);
  const [deleteExpTarget, setDeleteExpTarget] = useState<ExpenseRecord | null>(null);

  // Progress Modal
  const [progModalOpen, setProgModalOpen] = useState(false);
  const [editingProg, setEditingProg] = useState<ProgressRecord | null>(null);
  const [savingProg, setSavingProg] = useState(false);
  const [deleteProgTarget, setDeleteProgTarget] = useState<ProgressRecord | null>(null);
  const [progForm, setProgForm] = useState({
    activityId: '',
    reportDate: new Date().toISOString().slice(0, 10),
    detail: '',
    achievement: '',
    problem: '',
    solution: '',
    progressPercent: '0',
  });
  const [progImageFile, setProgImageFile] = useState<File | null>(null);
  const [progDocFile, setProgDocFile] = useState<File | null>(null);
  const [commentProgTarget, setCommentProgTarget] = useState<ProgressRecord | null>(null);
  const [commentProgText, setCommentProgText] = useState('');
  const [savingProgComment, setSavingProgComment] = useState(false);

  // File Upload & Preview
  const [uploadingFile, setUploadingFile] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<FileRecord | null>(null);
  const [deleteFileTarget, setDeleteFileTarget] = useState<FileRecord | null>(null);

  // Report Form
  const reportDirtyRef = React.useRef(false);
  const [savingReport, setSavingReport] = useState(false);
  const [reportForm, setReportFormState] = useState({
    reportId: '',
    title: '',
    docNumber: '',
    summary: '',
    kpiResult: '',
    problems: '',
    recommendations: '',
    preparedBy: user.fullName,
    approvedBy: settings.executiveName,
    status: 'ฉบับร่าง' as ReportRecord['status'],
  });

  const setReportForm: typeof setReportFormState = (updater) => {
    reportDirtyRef.current = true;
    setReportFormState(updater);
  };

  const loadDetail = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<ProjectDetailBundle>(`/api/projects/${projectId}`);
      if (!res.success || !res.data) {
        if (!silent) notify('error', 'โหลดรายละเอียดโครงการไม่สำเร็จ', res.message);
        return;
      }
      setBundle(res.data);
      if (!silent || !reviewDirtyRef.current) {
        setApprovalStatusState(res.data.project.approvalStatus);
        setReviewCommentState(res.data.project.reviewComment || '');
      }

      if (!silent || !reportDirtyRef.current) {
        const latestReport = res.data.reports[0];
        if (latestReport) {
          setReportFormState({
            reportId: latestReport.reportId,
            title: latestReport.title,
            docNumber: latestReport.docNumber,
            summary: latestReport.summary,
            kpiResult: latestReport.kpiResult,
            problems: latestReport.problems,
            recommendations: latestReport.recommendations,
            preparedBy: latestReport.preparedBy,
            approvedBy: latestReport.approvedBy,
            status: latestReport.status,
          });
        } else {
          setReportFormState((prev) => ({
            ...prev,
            title: `รายงานผลการดำเนินงาน ${res.data!.project.name}`,
            preparedBy: res.data!.project.responsibleName || user.fullName,
            approvedBy: settings.executiveName,
          }));
        }
      }
    } catch {
      if (!silent) notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถโหลดข้อมูลโครงการได้');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    reviewDirtyRef.current = false;
    reportDirtyRef.current = false;
    const cached = getCachedApiData<ProjectDetailBundle>(`/api/projects/${projectId}`);
    if (cached) {
      setBundle(cached);
      setLoading(false);
      setApprovalStatusState(cached.project.approvalStatus);
      setReviewCommentState(cached.project.reviewComment || '');
      const latestReport = cached.reports[0];
      if (latestReport) {
        setReportFormState({
          reportId: latestReport.reportId,
          title: latestReport.title,
          docNumber: latestReport.docNumber,
          summary: latestReport.summary,
          kpiResult: latestReport.kpiResult,
          problems: latestReport.problems,
          recommendations: latestReport.recommendations,
          preparedBy: latestReport.preparedBy,
          approvedBy: latestReport.approvedBy,
          status: latestReport.status,
        });
      }
      if (!isApiCacheFresh(`/api/projects/${projectId}`, 3000)) {
        void loadDetail(true);
      }
    } else {
      void loadDetail(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useRealtimeRefresh(() => {
    void loadDetail(true);
  });

  if (loading || !bundle) {
    return (
      <div className="space-y-4">
        <button type="button" onClick={onBack} className="btn-pastel btn-secondary px-4 py-2 text-sm">
          <ArrowLeft className="w-4 h-4" />
          กลับหน้ารายการโครงการ
        </button>
        <SkeletonTable rows={6} />
      </div>
    );
  }

  const { project, activities, expenses, progress, files } = bundle;
  const isOpenMode = user.userId === 'PUBLIC-USER' || user.role === 'admin';
  const canMutate =
    isOpenMode ||
    (user.role === 'head' && project.departmentId === user.departmentId) ||
    project.responsibleUserId === user.userId ||
    project.createdBy === user.userId ||
    (project.coResponsible || '').includes(user.fullName);

  const canReview =
    isOpenMode || (user.role === 'head' && project.departmentId === user.departmentId);

  const openEditProjectModal = () => {
    runProtected(() => {
      setProjForm({
        projectCode: project.projectCode,
        name: project.name,
        fiscalYear: project.fiscalYear,
        planName: project.planName,
        departmentId: project.departmentId,
        responsibleUserId: project.responsibleUserId,
        responsibleName: project.responsibleName,
        coResponsible: project.coResponsible,
        rationale: project.rationale,
        objectives: project.objectives,
        quantitativeTarget: project.quantitativeTarget,
        qualitativeTarget: project.qualitativeTarget,
        targetGroup: project.targetGroup,
        location: project.location,
        startDate: project.startDate,
        endDate: project.endDate,
        budget: String(project.budget),
        budgetSource: project.budgetSource,
        kpi: project.kpi,
        expectedOutcome: project.expectedOutcome,
        status: project.status,
        progressPercent: String(project.progressPercent),
        notes: project.notes,
      });
      setEditProjModalOpen(true);
    });
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const budgetNum = Number(projForm.budget);
    const progNum = Number(projForm.progressPercent);
    if (!projForm.projectCode.trim() || !projForm.name.trim() || !projForm.departmentId || !projForm.startDate || !projForm.endDate) {
      notify('warning', 'ข้อมูลไม่ครบถ้วน', 'กรุณากรอกรหัส ชื่อโครงการ ฝ่ายงาน และระยะเวลาดำเนินการ');
      return;
    }
    if (Number.isNaN(budgetNum) || budgetNum < 0) {
      notify('warning', 'งบประมาณไม่ถูกต้อง', 'งบประมาณต้องเป็นตัวเลขและไม่ติดลบ');
      return;
    }
    if (projForm.endDate < projForm.startDate) {
      notify('warning', 'วันที่ไม่ถูกต้อง', 'วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น');
      return;
    }
    if (Number.isNaN(progNum) || progNum < 0 || progNum > 100) {
      notify('warning', 'ความก้าวหน้าไม่ถูกต้อง', 'ร้อยละความก้าวหน้าต้องอยู่ระหว่าง 0-100');
      return;
    }

    setSavingProject(true);
    try {
      const res = await apiFetch<ProjectRecord>(`/api/projects/${project.projectId}`, {
        method: 'PUT',
        body: JSON.stringify({ ...projForm, budget: budgetNum, progressPercent: progNum }),
      });
      if (!res.success) {
        notify('error', 'แก้ไขโครงการไม่สำเร็จ', res.message);
        return;
      }
      if (res.data) {
        setBundle((prev) => (prev ? { ...prev, project: res.data! } : prev));
      }
      setEditProjModalOpen(false);
      notify('success', 'แก้ไขข้อมูลโครงการเรียบร้อยแล้ว');
      void loadDetail(true);
    } finally {
      setSavingProject(false);
    }
  };

  const executeSaveReview = async () => {
    setSavingReview(true);
    try {
      const res = await apiFetch(`/api/projects/${project.projectId}/review`, {
        method: 'POST',
        body: JSON.stringify({ approvalStatus, reviewComment }),
      });
      if (!res.success) {
        notify('error', 'บันทึกผลตรวจสอบไม่สำเร็จ', res.message);
        return;
      }
      reviewDirtyRef.current = false;
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              project: { ...prev.project, approvalStatus, reviewComment },
            }
          : prev
      );
      notify('success', 'บันทึกผลการตรวจสอบเรียบร้อย');
      void loadDetail(true);
    } finally {
      setSavingReview(false);
    }
  };

  const handleSaveReview = (e: React.FormEvent) => {
    e.preventDefault();
    runProtected(() => {
      void executeSaveReview();
    });
  };

  // Activity handlers
  const openAddActivity = () => {
    setEditingAct(null);
    setActForm({
      activityCode: `${project.projectCode}-A${activities.length + 1}`,
      name: '',
      description: '',
      responsibleName: project.responsibleName || RESPONSIBLE_GROUPS[0],
      startDate: project.startDate,
      endDate: project.endDate,
      budget: '0',
      result: '',
      progressPercent: '0',
      status: 'กำลังดำเนินงาน',
      notes: '',
    });
    setActModalOpen(true);
  };

  const openEditActivity = (act: ActivityRecord) => {
    runProtected(() => {
      setEditingAct(act);
      setActForm({
        activityCode: act.activityCode,
        name: act.name,
        description: act.description,
        responsibleName: act.responsibleName,
        startDate: act.startDate,
        endDate: act.endDate,
        budget: String(act.budget),
        result: act.result,
        progressPercent: String(act.progressPercent),
        status: act.status,
        notes: act.notes,
      });
      setActModalOpen(true);
    });
  };

  const handleSaveActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = editingAct
      ? await apiFetch<ActivityRecord>(`/api/activities/${editingAct.activityId}`, {
          method: 'PUT',
          body: JSON.stringify({ ...actForm, budget: Number(actForm.budget), progressPercent: Number(actForm.progressPercent) }),
        })
      : await apiFetch<ActivityRecord>('/api/activities', {
          method: 'POST',
          body: JSON.stringify({ ...actForm, projectId: project.projectId, budget: Number(actForm.budget), progressPercent: Number(actForm.progressPercent) }),
        });
    if (!res.success) {
      notify('error', 'บันทึกกิจกรรมไม่สำเร็จ', res.message);
      return;
    }
    const savedAct = res.data;
    if (savedAct) {
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              activities: editingAct
                ? prev.activities.map((a) => (a.activityId === savedAct.activityId ? savedAct : a))
                : [savedAct, ...prev.activities],
            }
          : prev
      );
    }
    setActModalOpen(false);
    notify('success', editingAct ? 'แก้ไขกิจกรรมสำเร็จ' : 'เพิ่มกิจกรรมย่อยสำเร็จ');
    void loadDetail(true);
  };

  const handleDeleteActivity = async () => {
    if (!deleteActTarget) return;
    const targetId = deleteActTarget.activityId;
    const res = await apiFetch(`/api/activities/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบกิจกรรมไม่สำเร็จ', res.message);
      return;
    }
    setBundle((prev) =>
      prev ? { ...prev, activities: prev.activities.filter((a) => a.activityId !== targetId) } : prev
    );
    setDeleteActTarget(null);
    notify('success', 'ลบกิจกรรมสำเร็จ');
    void loadDetail(true);
  };

  // Expense handlers
  const uploadSingleFile = async (file: File, category: FileRecord['category']): Promise<string> => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('projectId', project.projectId);
    fd.append('category', category);
    const up = await apiUpload<FileRecord>('/api/files/upload', fd);
    if (!up.success || !up.data) {
      throw new Error(up.message || 'อัปโหลดไฟล์ไม่สำเร็จ');
    }
    return up.data.fileId;
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let attachmentFileId = expForm.attachmentFileId;
      if (expUploadFile) {
        attachmentFileId = await uploadSingleFile(expUploadFile, 'expense');
      }
      const payload = {
        ...expForm,
        projectId: project.projectId,
        amount: Number(expForm.amount),
        attachmentFileId,
      };
      const res = editingExp
        ? await apiFetch<{ expense?: ExpenseRecord; project?: ProjectRecord } | ExpenseRecord>(
            `/api/expenses/${editingExp.expenseId}`,
            {
              method: 'PUT',
              body: JSON.stringify(payload),
            }
          )
        : await apiFetch<{ expense?: ExpenseRecord; project?: ProjectRecord } | ExpenseRecord>(
            '/api/expenses',
            {
              method: 'POST',
              body: JSON.stringify(payload),
            }
          );
      if (!res.success) {
        notify('error', 'บันทึกการเบิกจ่ายไม่สำเร็จ', res.message);
        return;
      }
      const raw = res.data;
      const savedExp = raw && 'expense' in raw ? raw.expense : (raw as ExpenseRecord | undefined);
      const updatedProj = raw && 'project' in raw ? raw.project : undefined;
      if (savedExp) {
        setBundle((prev) =>
          prev
            ? {
                ...prev,
                project: updatedProj ?? prev.project,
                expenses: editingExp
                  ? prev.expenses.map((x) => (x.expenseId === savedExp.expenseId ? savedExp : x))
                  : [savedExp, ...prev.expenses],
              }
            : prev
        );
      }
      setExpModalOpen(false);
      setExpUploadFile(null);
      notify('success', editingExp ? 'แก้ไขรายการเบิกจ่ายสำเร็จ' : 'บันทึกรายการเบิกจ่ายสำเร็จ');
      void loadDetail(true);
    } catch (err) {
      notify('error', 'เกิดข้อผิดพลาด', err instanceof Error ? err.message : 'ไม่สามารถบันทึกข้อมูลได้');
    }
  };

  const handleDeleteExpense = async () => {
    if (!deleteExpTarget) return;
    const targetId = deleteExpTarget.expenseId;
    const res = await apiFetch(`/api/expenses/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบรายการไม่สำเร็จ', res.message);
      return;
    }
    setBundle((prev) =>
      prev ? { ...prev, expenses: prev.expenses.filter((x) => x.expenseId !== targetId) } : prev
    );
    setDeleteExpTarget(null);
    notify('success', 'ลบรายการเบิกจ่ายและคำนวณงบใหม่แล้ว');
    void loadDetail(true);
  };

  // Progress handler
  const handleSaveProgress = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProg(true);
    try {
      const [uploadedImageId, uploadedDocId] = await Promise.all([
        progImageFile ? uploadSingleFile(progImageFile, 'image') : Promise.resolve(''),
        progDocFile ? uploadSingleFile(progDocFile, 'progress') : Promise.resolve(''),
      ]);
      const imageFileIds: string[] = uploadedImageId ? [uploadedImageId] : [];
      const attachmentFileIds: string[] = uploadedDocId ? [uploadedDocId] : [];

      const payload = {
        projectId: project.projectId,
        ...progForm,
        progressPercent: Number(progForm.progressPercent),
        imageFileIds,
        attachmentFileIds,
      };
      const res = editingProg
        ? await apiFetch<ProgressRecord>(`/api/progress/${editingProg.progressId}`, {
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
      const savedProg = res.data;
      if (savedProg) {
        setBundle((prev) =>
          prev
            ? {
                ...prev,
                progress: editingProg
                  ? prev.progress.map((pr) => (pr.progressId === savedProg.progressId ? savedProg : pr))
                  : [savedProg, ...prev.progress],
              }
            : prev
        );
      }
      setProgModalOpen(false);
      setEditingProg(null);
      setProgImageFile(null);
      setProgDocFile(null);
      notify('success', editingProg ? 'แก้ไขความก้าวหน้าสำเร็จ' : 'บันทึกความก้าวหน้าสำเร็จ');
      void loadDetail(true);
    } catch (err) {
      notify('error', 'เกิดข้อผิดพลาด', err instanceof Error ? err.message : 'อัปโหลดไฟล์ไม่สำเร็จ');
    } finally {
      setSavingProg(false);
    }
  };

  const handleDeleteProgress = async () => {
    if (!deleteProgTarget) return;
    const targetId = deleteProgTarget.progressId;
    const res = await apiFetch(`/api/progress/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบรายการความก้าวหน้าไม่สำเร็จ', res.message);
      return;
    }
    setBundle((prev) =>
      prev ? { ...prev, progress: prev.progress.filter((pr) => pr.progressId !== targetId) } : prev
    );
    setDeleteProgTarget(null);
    notify('success', 'ลบรายการความก้าวหน้าสำเร็จ');
    void loadDetail(true);
  };

  const handleSaveProgComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentProgTarget) return;
    setSavingProgComment(true);
    try {
      const targetId = commentProgTarget.progressId;
      const res = await apiFetch(`/api/progress/${targetId}/comment`, {
        method: 'POST',
        body: JSON.stringify({ reviewComment: commentProgText }),
      });
      if (!res.success) {
        notify('error', 'บันทึกความเห็นไม่สำเร็จ', res.message);
        return;
      }
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              progress: prev.progress.map((pr) =>
                pr.progressId === targetId ? { ...pr, reviewComment: commentProgText } : pr
              ),
            }
          : prev
      );
      setCommentProgTarget(null);
      notify('success', 'บันทึกความคิดเห็นเรียบร้อยแล้ว');
      void loadDetail(true);
    } finally {
      setSavingProgComment(false);
    }
  };

  // File handlers
  const handleDirectFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    setUploadingFile(true);
    try {
      await uploadSingleFile(picked, picked.type.startsWith('image/') ? 'image' : 'document');
      notify('success', 'อัปโหลดไฟล์สำเร็จ', `จัดเก็บ "${picked.name}" ในโฟลเดอร์โครงการแล้ว`);
      void loadDetail(true);
    } catch (err) {
      notify('error', 'อัปโหลดไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    } finally {
      setUploadingFile(false);
      e.target.value = '';
    }
  };

  const handleViewFile = async (f: FileRecord) => {
    try {
      const { blob } = await fetchProtectedBlob(`/api/files/${f.fileId}/view`);
      const url = URL.createObjectURL(blob);
      setPreviewFile(f);
      setPreviewUrl(url);
    } catch (err) {
      notify('error', 'เปิดไฟล์ไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  const handleDownloadFile = async (f: FileRecord) => {
    try {
      const { blob, filename } = await fetchProtectedBlob(`/api/files/${f.fileId}/download`);
      triggerBlobDownload(blob, filename || f.originalName);
    } catch (err) {
      notify('error', 'ดาวน์โหลดไม่สำเร็จ', err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  const handleDeleteFile = async () => {
    if (!deleteFileTarget) return;
    const targetId = deleteFileTarget.fileId;
    const res = await apiFetch(`/api/files/${targetId}`, { method: 'DELETE' });
    if (!res.success) {
      notify('error', 'ลบไฟล์ไม่สำเร็จ', res.message);
      return;
    }
    setBundle((prev) =>
      prev ? { ...prev, files: prev.files.filter((f) => f.fileId !== targetId) } : prev
    );
    setDeleteFileTarget(null);
    notify('success', 'ลบไฟล์สำเร็จ');
    void loadDetail(true);
  };

  // Report handler
  const executeSaveReport = async () => {
    setSavingReport(true);
    try {
      const res = await apiFetch<ReportRecord>('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          ...reportForm,
          projectId: project.projectId,
          activityImageIds: files.filter((f) => f.mimeType.startsWith('image/')).map((f) => f.fileId),
          attachmentFileIds: files.filter((f) => !f.mimeType.startsWith('image/')).map((f) => f.fileId),
        }),
      });
      if (!res.success) {
        notify('error', 'บันทึกรายงานผลไม่สำเร็จ', res.message);
        return;
      }
      reportDirtyRef.current = false;
      if (res.data?.reportId) {
        setReportFormState((prev) => ({ ...prev, reportId: res.data!.reportId }));
      }
      notify('success', 'บันทึกรายงานผลโครงการเรียบร้อยแล้ว');
      void loadDetail(true);
    } finally {
      setSavingReport(false);
    }
  };

  const handleSaveReport = (e: React.FormEvent) => {
    e.preventDefault();
    if (reportForm.reportId) {
      runProtected(() => {
        void executeSaveReport();
      });
      return;
    }
    void executeSaveReport();
  };

  const tabItems: { id: typeof tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'info', label: 'ข้อมูลพื้นฐาน', icon: FileText },
    { id: 'activities', label: `กิจกรรมย่อย (${activities.length})`, icon: ListChecks },
    { id: 'budget', label: 'งบประมาณ', icon: Wallet },
    { id: 'expenses', label: `การเบิกจ่าย (${expenses.length})`, icon: Receipt },
    { id: 'progress', label: `ความก้าวหน้า (${progress.length})`, icon: TrendingUp },
    { id: 'files', label: `เอกสาร (${files.length})`, icon: FolderOpen },
    { id: 'report', label: 'รายงานผล', icon: Printer },
  ];

  const activityDiff = Number(project.budget || 0) - Number(project.activityBudgetTotal || 0);

  return (
    <div className="space-y-5 animate-content-in">
      {/* Top Breadcrumb & Summary Header */}
      <div className="pastel-card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <button type="button" onClick={onBack} className="btn-pastel btn-secondary px-4 py-2 text-xs">
            <ArrowLeft className="w-3.5 h-3.5" />
            กลับรายการโครงการ
          </button>
          <div className="flex flex-wrap items-center gap-3">
            <StatusIndicator status={project.status} />
            <span className="text-[#DFD9C8]">|</span>
            <StatusIndicator status={project.approvalStatus} />
            <button
              type="button"
              onClick={() => onOpenReportPrint(project.projectId)}
              className="btn-pastel btn-danger px-4 py-2 text-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              พิมพ์รายงาน A4
            </button>
          </div>
        </div>

        <p className="text-xs font-medium text-[#1C2B4F] tabular-nums">
          {project.projectCode} · ปีงบประมาณ {project.fiscalYear} · {project.departmentName}
        </p>
        <h2 className="font-mitr font-semibold text-xl sm:text-2xl text-[#1C2B4F] mt-1">
          {project.name}
        </h2>
        <p className="text-xs text-[#515D7D] mt-1.5">
          ผู้รับผิดชอบ: {project.responsibleName} · ระยะเวลา: {formatThaiDate(project.startDate)} – {formatThaiDate(project.endDate)}
        </p>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap gap-1.5 mt-5 pt-4 border-t border-[#DFD9C8]">
          {tabItems.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-[12px] text-xs font-mitr font-medium transition-all cursor-pointer ${
                  active
                    ? 'grad-purple text-white shadow-sm'
                    : 'bg-[#FAF8F2] text-[#515D7D] hover:text-[#1C2B4F] hover:bg-[#DFD9C8]/70'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: BASIC INFO + HEAD/ADMIN REVIEW */}
      {tab === 'info' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 pastel-card p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">รายละเอียดโครงการ</h3>
              {canMutate && (
                <button
                  type="button"
                  onClick={openEditProjectModal}
                  className="btn-pastel btn-warning px-3.5 py-2 text-xs"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  แก้ไขข้อมูลโครงการ
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-xs text-[#515D7D]">แผนงาน</p>
                <p className="text-[#1C2B4F] font-medium mt-0.5">{project.planName || '-'}</p>
              </div>
              <div>
                <p className="text-xs text-[#515D7D]">แหล่งงบประมาณ</p>
                <p className="text-[#1C2B4F] font-medium mt-0.5">{project.budgetSource || '-'}</p>
              </div>
              <div>
                <p className="text-xs text-[#515D7D]">ผู้ร่วมรับผิดชอบ</p>
                <p className="text-[#1C2B4F] mt-0.5">{project.coResponsible || '-'}</p>
              </div>
              <div>
                <p className="text-xs text-[#515D7D]">สถานที่ดำเนินการ</p>
                <p className="text-[#1C2B4F] mt-0.5">{project.location || '-'}</p>
              </div>
            </div>
            <div className="space-y-3 pt-3 border-t border-[#DFD9C8] text-sm">
              <div>
                <p className="text-xs text-[#515D7D] mb-1">หลักการและเหตุผล</p>
                <p className="text-[#1C2B4F] whitespace-pre-line leading-relaxed">{project.rationale || '-'}</p>
              </div>
              <div>
                <p className="text-xs text-[#515D7D] mb-1">วัตถุประสงค์</p>
                <p className="text-[#1C2B4F] whitespace-pre-line leading-relaxed">{project.objectives || '-'}</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-[#515D7D] mb-1">เป้าหมายเชิงปริมาณ</p>
                  <p className="text-[#1C2B4F]">{project.quantitativeTarget || '-'}</p>
                </div>
                <div>
                  <p className="text-xs text-[#515D7D] mb-1">เป้าหมายเชิงคุณภาพ</p>
                  <p className="text-[#1C2B4F]">{project.qualitativeTarget || '-'}</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-[#515D7D] mb-1">ตัวชี้วัดความสำเร็จ (KPI)</p>
                  <p className="text-[#1C2B4F] whitespace-pre-line">{project.kpi || '-'}</p>
                </div>
                <div>
                  <p className="text-xs text-[#515D7D] mb-1">ผลที่คาดว่าจะได้รับ</p>
                  <p className="text-[#1C2B4F] whitespace-pre-line">{project.expectedOutcome || '-'}</p>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 space-y-5">
            <div className="pastel-card p-6 space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl grad-teal flex items-center justify-center text-white">
                  <ClipboardCheck className="w-4 h-4" />
                </div>
                <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">การตรวจสอบโครงการ</h3>
              </div>

              <div className="p-3.5 rounded-2xl bg-[#FAF8F2] text-xs space-y-1.5">
                <p className="text-[#515D7D]">สถานะตรวจสอบปัจจุบัน</p>
                <StatusIndicator status={project.approvalStatus} />
                {project.reviewedBy && (
                  <p className="text-[#515D7D] pt-1">
                    ผู้ตรวจ: {project.reviewedBy} ({formatThaiDateTime(project.reviewedAt)})
                  </p>
                )}
                {project.reviewComment && (
                  <p className="text-[#1C2B4F] pt-1 border-t border-[#DFD9C8]">
                    ความเห็น: {project.reviewComment}
                  </p>
                )}
              </div>

              {canReview && (
                <form onSubmit={handleSaveReview} className="space-y-3 pt-2">
                  <div>
                    <label className="block text-xs font-medium text-[#1C2B4F] mb-1">
                      เปลี่ยนสถานะตรวจสอบ
                    </label>
                    <select
                      value={approvalStatus}
                      onChange={(e) => setApprovalStatus(e.target.value as ApprovalStatus)}
                      className="w-full px-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                    >
                      <option value="รอตรวจสอบ">รอตรวจสอบ</option>
                      <option value="ผ่านการตรวจสอบ">ผ่านการตรวจสอบ</option>
                      <option value="ขอให้แก้ไข">ขอให้แก้ไข</option>
                      <option value="ร่าง">ร่าง</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ความคิดเห็นหัวหน้าฝ่าย / ผู้ตรวจสอบ</label>
                    <textarea
                      rows={3}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="ระบุข้อเสนอแนะหรือผลการพิจารณา..."
                      className="w-full px-3 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingReview}
                    className="btn-pastel btn-teal w-full py-2.5 text-sm"
                  >
                    {savingReview ? 'กำลังบันทึก...' : 'บันทึกผลการตรวจสอบ'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ACTIVITIES */}
      {tab === 'activities' && (
        <div className="pastel-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">กิจกรรมย่อยของโครงการ</h3>
              <p className="text-xs text-[#515D7D] tabular-nums mt-0.5">
                งบกิจกรรมรวม {formatCurrency(project.activityBudgetTotal)} บ. จากงบโครงการ {formatCurrency(project.budget)} บ. (คงเหลือจัดสรรได้อีก {formatCurrency(activityDiff)} บ.)
              </p>
            </div>
            {canMutate && (
              <button type="button" onClick={openAddActivity} className="btn-pastel btn-warning px-4 py-2 text-xs">
                <Plus className="w-4 h-4" />
                เพิ่มกิจกรรมย่อย
              </button>
            )}
          </div>

          {activities.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีกิจกรรมย่อยในโครงการนี้</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[760px]">
                <thead>
                  <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                    <th className="py-3 px-2 font-medium">รหัส / ชื่อกิจกรรม</th>
                    <th className="py-3 px-2 font-medium">ผู้รับผิดชอบ</th>
                    <th className="py-3 px-2 font-medium">ระยะเวลา</th>
                    <th className="py-3 px-2 font-medium text-right">งบกิจกรรม</th>
                    <th className="py-3 px-2 font-medium text-right">ใช้จ่ายแล้ว</th>
                    <th className="py-3 px-2 font-medium">ความสำเร็จ</th>
                    <th className="py-3 px-2 font-medium">สถานะ</th>
                    {canMutate && <th className="py-3 px-2 font-medium text-right">จัดการ</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DFD9C8] text-sm">
                  {activities.map((act) => (
                    <tr key={act.activityId} className="hover:bg-[#FAF8F2]/70">
                      <td className="py-3 px-2">
                        <p className="text-xs text-[#F26B1D] font-medium tabular-nums">{act.activityCode}</p>
                        <p className="font-medium text-[#1C2B4F]">{act.name}</p>
                      </td>
                      <td className="py-3 px-2 text-xs text-[#1C2B4F]">{act.responsibleName}</td>
                      <td className="py-3 px-2 text-xs text-[#515D7D] tabular-nums">
                        {formatThaiDate(act.startDate)} – {formatThaiDate(act.endDate)}
                      </td>
                      <td className="py-3 px-2 text-right tabular-nums font-medium">{formatCurrency(act.budget)}</td>
                      <td className="py-3 px-2 text-right tabular-nums text-[#1C2B4F]">{formatCurrency(act.spentAmount)}</td>
                      <td className="py-3 px-2 tabular-nums text-xs font-medium text-[#F26B1D]">{act.progressPercent}%</td>
                      <td className="py-3 px-2">
                        <StatusIndicator status={act.status} />
                      </td>
                      {canMutate && (
                        <td className="py-3 px-2">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditActivity(act)}
                              className="btn-pastel btn-warning p-1.5"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => runProtected(() => setDeleteActTarget(act))}
                              className="btn-pastel btn-danger p-1.5"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: BUDGET SUMMARY */}
      {tab === 'budget' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-[22px] p-5 text-white grad-blue">
              <p className="text-xs text-white/85">งบประมาณที่ได้รับ</p>
              <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">{formatCurrency(project.budget)} บ.</p>
            </div>
            <div className="rounded-[22px] p-5 text-white grad-orange">
              <p className="text-xs text-white/85">จัดสรรตามกิจกรรมย่อย</p>
              <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">
                {formatCurrency(project.activityBudgetTotal)} บ.
              </p>
            </div>
            <div className="rounded-[22px] p-5 text-white grad-teal">
              <p className="text-xs text-white/85">ยอดเบิกจ่ายรวม</p>
              <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">{formatCurrency(project.spentAmount)} บ.</p>
            </div>
            <div className="rounded-[22px] p-5 text-white grad-green">
              <p className="text-xs text-white/85">งบประมาณคงเหลือ</p>
              <p className="font-mitr font-semibold text-2xl mt-2 tabular-nums">
                {formatCurrency(project.remainingBudget)} บ.
              </p>
            </div>
          </div>

          <div className="pastel-card p-6 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">อัตราการใช้จ่ายงบประมาณโครงการ</h3>
              <span className="font-mitr font-semibold text-lg text-[#1E7E62] tabular-nums">
                {project.spentPercent}%
              </span>
            </div>
            <div className="h-4 rounded-full bg-[#FAF8F2] overflow-hidden">
              <div
                className="h-full rounded-full grad-green transition-all duration-500"
                style={{ width: `${project.spentPercent || 0}%` }}
              />
            </div>
            <p className="text-xs text-[#515D7D]">
              ระบบป้องกันการบันทึกยอดเบิกจ่ายเกินงบประมาณคงเหลือโดยอัตโนมัติทั้งระดับโครงการและระดับกิจกรรมย่อย
            </p>
          </div>
        </div>
      )}

      {/* TAB 4: EXPENSES */}
      {tab === 'expenses' && (
        <div className="pastel-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">รายการเบิกจ่ายงบประมาณ</h3>
              <p className="text-xs text-[#515D7D] tabular-nums mt-0.5">
                เบิกจ่ายสะสม {formatCurrency(project.spentAmount)} บ. · คงเหลือ {formatCurrency(project.remainingBudget)} บ. ({project.spentPercent}%)
              </p>
            </div>
            {canMutate && (
              <button
                type="button"
                onClick={() => {
                  setEditingExp(null);
                  setExpUploadFile(null);
                  setExpForm({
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
                    attachmentFileId: '',
                  });
                  setExpModalOpen(true);
                }}
                className="btn-pastel btn-primary px-4 py-2 text-xs"
              >
                <Plus className="w-4 h-4" />
                บันทึกรายการเบิกจ่าย
              </button>
            )}
          </div>

          {expenses.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีรายการเบิกจ่ายในโครงการนี้</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[780px]">
                <thead>
                  <tr className="border-b border-[#DFD9C8] text-xs text-[#515D7D]">
                    <th className="py-3 px-2 font-medium">เลขที่ / วันที่</th>
                    <th className="py-3 px-2 font-medium">รายละเอียด</th>
                    <th className="py-3 px-2 font-medium">กิจกรรม / หมวด</th>
                    <th className="py-3 px-2 font-medium text-right">จำนวนเงิน</th>
                    <th className="py-3 px-2 font-medium">ผู้เบิก</th>
                    <th className="py-3 px-2 font-medium">สถานะ</th>
                    {canMutate && <th className="py-3 px-2 font-medium text-right">จัดการ</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DFD9C8] text-sm">
                  {expenses.map((exp) => (
                    <tr key={exp.expenseId} className="hover:bg-[#FAF8F2]/70">
                      <td className="py-3 px-2 text-xs tabular-nums">
                        <p className="font-medium text-[#1C2B4F]">{exp.itemNo}</p>
                        <p className="text-[#515D7D]">{formatThaiDate(exp.date)}</p>
                      </td>
                      <td className="py-3 px-2">
                        <p className="font-medium text-[#1C2B4F]">{exp.description}</p>
                        {exp.docNo && <p className="text-xs text-[#515D7D]">อ้างอิงเอกสาร: {exp.docNo}</p>}
                      </td>
                      <td className="py-3 px-2 text-xs text-[#515D7D]">
                        <p className="text-[#1C2B4F]">{exp.category}</p>
                        <p>{exp.activityName}</p>
                      </td>
                      <td className="py-3 px-2 text-right tabular-nums font-semibold text-[#1C2B4F]">
                        {formatCurrency(exp.amount)}
                      </td>
                      <td className="py-3 px-2 text-xs text-[#1C2B4F]">{exp.requester}</td>
                      <td className="py-3 px-2">
                        <StatusIndicator status={exp.status} />
                      </td>
                      {canMutate && (
                        <td className="py-3 px-2">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                runProtected(() => {
                                  setEditingExp(exp);
                                  setExpUploadFile(null);
                                  setExpForm({
                                    activityId: exp.activityId,
                                    itemNo: exp.itemNo,
                                    date: exp.date,
                                    description: exp.description,
                                    category: exp.category,
                                    amount: String(exp.amount),
                                    docNo: exp.docNo,
                                    requester: exp.requester,
                                    status: exp.status,
                                    notes: exp.notes,
                                    attachmentFileId: exp.attachmentFileId,
                                  });
                                  setExpModalOpen(true);
                                })
                              }
                              className="btn-pastel btn-warning p-1.5"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => runProtected(() => setDeleteExpTarget(exp))}
                              className="btn-pastel btn-danger p-1.5"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: PROGRESS TIMELINE */}
      {tab === 'progress' && (
        <div className="pastel-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">Timeline ติดตามความก้าวหน้า</h3>
              <p className="text-xs text-[#515D7D]">ความก้าวหน้าล่าสุด: {project.progressPercent}%</p>
            </div>
            {canMutate && (
              <button
                type="button"
                onClick={() => {
                  setEditingProg(null);
                  setProgForm({
                    activityId: '',
                    reportDate: new Date().toISOString().slice(0, 10),
                    detail: '',
                    achievement: '',
                    problem: '',
                    solution: '',
                    progressPercent: String(project.progressPercent),
                  });
                  setProgImageFile(null);
                  setProgDocFile(null);
                  setProgModalOpen(true);
                }}
                className="btn-pastel btn-teal px-4 py-2 text-xs"
              >
                <Plus className="w-4 h-4" />
                บันทึกความก้าวหน้า
              </button>
            )}
          </div>

          {progress.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีบันทึกความก้าวหน้า</p>
          ) : (
            <div className="space-y-4">
              {progress.map((pr) => (
                <div key={pr.progressId} className="p-4 sm:p-5 rounded-[18px] bg-[#FAF8F2] border border-[#DFD9C8] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-[#515D7D]">
                      <Calendar className="w-3.5 h-3.5 text-[#F26B1D]" />
                      <span className="font-medium text-[#1C2B4F] tabular-nums">{formatThaiDate(pr.reportDate)}</span>
                      <span>· โดย {pr.recordedByName}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mitr font-semibold text-sm text-[#F26B1D] tabular-nums">
                        ความก้าวหน้า {pr.progressPercent}%
                      </span>
                      {canMutate && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              runProtected(() => {
                                setEditingProg(pr);
                                setProgForm({
                                  activityId: pr.activityId || '',
                                  reportDate: pr.reportDate,
                                  detail: pr.detail,
                                  achievement: pr.achievement || '',
                                  problem: pr.problem || '',
                                  solution: pr.solution || '',
                                  progressPercent: String(pr.progressPercent),
                                });
                                setProgImageFile(null);
                                setProgDocFile(null);
                                setProgModalOpen(true);
                              })
                            }
                            className="btn-pastel btn-warning p-1.5"
                            title="แก้ไขความก้าวหน้า"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => runProtected(() => setDeleteProgTarget(pr))}
                            className="btn-pastel btn-danger p-1.5"
                            title="ลบความก้าวหน้า"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setCommentProgTarget(pr);
                          setCommentProgText(pr.reviewComment || '');
                        }}
                        className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        ให้ความเห็น
                      </button>
                    </div>
                  </div>
                  {(pr.activityName || (pr.activityId && activities.find((a) => a.activityId === pr.activityId)?.name)) && (
                    <p className="text-xs text-[#515D7D]">
                      กิจกรรมย่อย:{' '}
                      <span className="font-medium text-[#1C2B4F]">
                        {pr.activityName || activities.find((a) => a.activityId === pr.activityId)?.name}
                      </span>
                    </p>
                  )}
                  <p className="text-sm text-[#1C2B4F] font-medium">{pr.detail}</p>
                  {pr.achievement && <p className="text-xs text-[#1C2B4F]">ผลงานที่เกิดขึ้น: {pr.achievement}</p>}
                  {pr.problem && <p className="text-xs text-[#C83E2B]">ปัญหา/อุปสรรค: {pr.problem}</p>}
                  {pr.solution && <p className="text-xs text-[#1E7E62]">แนวทางแก้ไข: {pr.solution}</p>}
                  {pr.reviewComment && (
                    <p className="text-xs text-[#1C2B4F] pt-1.5 border-t border-[#DFD9C8]">
                      ความเห็นผู้ตรวจ: {pr.reviewComment}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: FILES (Google Drive Hierarchy) */}
      {tab === 'files' && (
        <div className="pastel-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">เอกสารและไฟล์โครงการ</h3>
              <p className="text-xs text-[#515D7D] mt-0.5">
                โครงสร้างโฟลเดอร์: {project.departmentName} &gt; {project.fiscalYear} &gt; {project.projectCode}_{project.name}
              </p>
            </div>
            {canMutate && (
              <label className="btn-pastel btn-teal px-4 py-2 text-xs cursor-pointer">
                <Upload className="w-4 h-4" />
                {uploadingFile ? 'กำลังอัปโหลด...' : 'อัปโหลดไฟล์'}
                <input type="file" className="hidden" disabled={uploadingFile} onChange={handleDirectFileUpload} />
              </label>
            )}
          </div>

          {files.length === 0 ? (
            <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีเอกสารในโครงการนี้</p>
          ) : (
            <div className="divide-y divide-[#DFD9C8]">
              {files.map((f) => (
                <div key={f.fileId} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-sm text-[#1C2B4F] truncate">{f.originalName}</p>
                    <p className="text-xs text-[#515D7D] mt-0.5 tabular-nums">
                      {formatBytes(f.size)} · อัปโหลดโดย {f.uploadedByName} · {formatThaiDateTime(f.createdAt)}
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
                    <button
                      type="button"
                      onClick={() => handleViewFile(f)}
                      className="btn-pastel btn-secondary px-3 py-1.5 text-xs"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      เปิดดู
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadFile(f)}
                      className="btn-pastel btn-primary px-3 py-1.5 text-xs"
                    >
                      <Download className="w-3.5 h-3.5" />
                      ดาวน์โหลด
                    </button>
                    {canMutate && (
                      <button
                        type="button"
                        onClick={() => runProtected(() => setDeleteFileTarget(f))}
                        className="btn-pastel btn-danger p-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 7: PROJECT REPORT FORM */}
      {tab === 'report' && (
        <div className="pastel-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">จัดทำรายงานผลการดำเนินงานโครงการ</h3>
              <p className="text-xs text-[#515D7D]">
                บันทึกสรุปผลอย่างเป็นทางการเพื่อสั่งพิมพ์หรือบันทึกเป็น PDF ขนาด A4
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenReportPrint(project.projectId)}
              className="btn-pastel btn-danger px-4 py-2 text-xs"
            >
              <Printer className="w-4 h-4" />
              เปิดตัวอย่างเอกสารราชการ A4 / พิมพ์
            </button>
          </div>

          <form onSubmit={handleSaveReport} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ชื่อเรื่องรายงาน</label>
                <input
                  type="text"
                  value={reportForm.title}
                  onChange={(e) => setReportForm({ ...reportForm, title: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เลขที่หนังสือ</label>
                <input
                  type="text"
                  value={reportForm.docNumber}
                  onChange={(e) => setReportForm({ ...reportForm, docNumber: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สรุปผลการดำเนินงาน</label>
              <textarea
                rows={3}
                value={reportForm.summary}
                onChange={(e) => setReportForm({ ...reportForm, summary: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลสัมฤทธิ์ตามตัวชี้วัด (KPI)</label>
              <textarea
                rows={2}
                value={reportForm.kpiResult}
                onChange={(e) => setReportForm({ ...reportForm, kpiResult: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ปัญหาและอุปสรรค</label>
                <textarea
                  rows={2}
                  value={reportForm.problems}
                  onChange={(e) => setReportForm({ ...reportForm, problems: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ข้อเสนอแนะเพื่อพัฒนาต่อ</label>
                <textarea
                  rows={2}
                  value={reportForm.recommendations}
                  onChange={(e) => setReportForm({ ...reportForm, recommendations: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้จัดทำรายงาน</label>
                <input
                  type="text"
                  value={reportForm.preparedBy}
                  onChange={(e) => setReportForm({ ...reportForm, preparedBy: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้บังคับบัญชา / ผู้อนุมัติ</label>
                <input
                  type="text"
                  value={reportForm.approvedBy}
                  onChange={(e) => setReportForm({ ...reportForm, approvedBy: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะรายงาน</label>
                <select
                  value={reportForm.status}
                  onChange={(e) => setReportForm({ ...reportForm, status: e.target.value as ReportRecord['status'] })}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm focus:bg-white focus:outline-none"
                >
                  <option value="ฉบับร่าง">ฉบับร่าง</option>
                  <option value="เสนอรายงาน">เสนอรายงาน</option>
                  <option value="อนุมัติแล้ว">อนุมัติแล้ว</option>
                </select>
              </div>
            </div>

            {canMutate && (
              <div className="flex justify-end pt-2">
                <button type="submit" disabled={savingReport} className="btn-pastel btn-success px-6 py-2.5 text-sm">
                  <CheckCircle2 className="w-4 h-4" />
                  {savingReport ? 'กำลังบันทึก...' : 'บันทึกรายงานผลโครงการ'}
                </button>
              </div>
            )}
          </form>
        </div>
      )}

      {/* Modals for Activity, Expense, Progress, File Preview, Delete Confirmations */}
      <Modal
        open={actModalOpen}
        onClose={() => setActModalOpen(false)}
        title={editingAct ? 'แก้ไขกิจกรรมย่อย' : 'เพิ่มกิจกรรมย่อย'}
      >
        <form onSubmit={handleSaveActivity} className="space-y-4 w-full min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รหัสกิจกรรม</label>
              <input
                type="text"
                value={actForm.activityCode}
                onChange={(e) => setActForm({ ...actForm, activityCode: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ชื่อกิจกรรม *</label>
              <input
                type="text"
                value={actForm.name}
                onChange={(e) => setActForm({ ...actForm, name: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รายละเอียดกิจกรรม</label>
            <textarea
              rows={3}
              value={actForm.description}
              onChange={(e) => setActForm({ ...actForm, description: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้รับผิดชอบ</label>
              <select
                value={actForm.responsibleName}
                onChange={(e) => setActForm({ ...actForm, responsibleName: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                {actForm.responsibleName &&
                  !(RESPONSIBLE_GROUPS as readonly string[]).includes(actForm.responsibleName) && (
                    <option value={actForm.responsibleName}>{actForm.responsibleName}</option>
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
                value={actForm.startDate}
                onChange={(e) => setActForm({ ...actForm, startDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันสิ้นสุด *</label>
              <input
                type="date"
                value={actForm.endDate}
                onChange={(e) => setActForm({ ...actForm, endDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">งบประมาณกิจกรรม (บาท)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={actForm.budget}
                onChange={(e) => setActForm({ ...actForm, budget: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ความสำเร็จ (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                value={actForm.progressPercent}
                onChange={(e) => setActForm({ ...actForm, progressPercent: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะ</label>
              <select
                value={actForm.status}
                onChange={(e) => setActForm({ ...actForm, status: e.target.value })}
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
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button type="button" onClick={() => setActModalOpen(false)} className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto">
              ยกเลิก
            </button>
            <button type="submit" className="btn-pastel btn-success min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              บันทึกกิจกรรม
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={expModalOpen}
        onClose={() => {
          setExpModalOpen(false);
          setExpUploadFile(null);
        }}
        title={editingExp ? 'แก้ไขรายการเบิกจ่าย' : 'บันทึกรายการเบิกจ่าย'}
        subtitle={`งบประมาณคงเหลือโครงการ: ${formatCurrency(project.remainingBudget)} บาท`}
      >
        <form onSubmit={handleSaveExpense} className="space-y-4 w-full min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เลขที่รายการ</label>
              <input
                type="text"
                value={expForm.itemNo}
                onChange={(e) => setExpForm({ ...expForm, itemNo: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันที่เบิกจ่าย *</label>
              <input
                type="date"
                value={expForm.date}
                onChange={(e) => setExpForm({ ...expForm, date: e.target.value })}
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
                value={expForm.amount}
                onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รายละเอียดค่าใช้จ่าย *</label>
            <input
              type="text"
              value={expForm.description}
              onChange={(e) => setExpForm({ ...expForm, description: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              required
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กิจกรรมย่อย (ถ้ามี)</label>
              <select
                value={expForm.activityId}
                onChange={(e) => setExpForm({ ...expForm, activityId: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                <option value="">ไม่ระบุ (หักจากงบโครงการโดยตรง)</option>
                {activities.map((a) => (
                  <option key={a.activityId} value={a.activityId}>
                    {a.name} (งบ {formatCurrency(a.budget)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ประเภทค่าใช้จ่าย *</label>
              <select
                value={expForm.category}
                onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                {settings.expenseCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เลขที่เอกสาร</label>
              <input
                type="text"
                value={expForm.docNo}
                onChange={(e) => setExpForm({ ...expForm, docNo: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้เบิก</label>
              <input
                type="text"
                value={expForm.requester}
                onChange={(e) => setExpForm({ ...expForm, requester: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะ</label>
              <select
                value={expForm.status}
                onChange={(e) => setExpForm({ ...expForm, status: e.target.value as ExpenseRecord['status'] })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              >
                <option value="รออนุมัติ">รออนุมัติ</option>
                <option value="อนุมัติแล้ว">อนุมัติแล้ว</option>
                <option value="เบิกจ่ายแล้ว">เบิกจ่ายแล้ว</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แนบเอกสารประกอบ (ถ้ามี)</label>
            <input
              type="file"
              onChange={(e) => setExpUploadFile(e.target.files?.[0] || null)}
              className="w-full text-xs sm:text-sm text-[#515D7D]"
            />
          </div>
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button type="button" onClick={() => setExpModalOpen(false)} className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto">
              ยกเลิก
            </button>
            <button type="submit" className="btn-pastel btn-success min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              บันทึกรายการเบิกจ่าย
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={progModalOpen}
        onClose={() => {
          setProgModalOpen(false);
          setEditingProg(null);
        }}
        title={editingProg ? 'แก้ไขความก้าวหน้าโครงการ' : 'บันทึกความก้าวหน้าโครงการ'}
      >
        <form onSubmit={handleSaveProgress} className="space-y-4 w-full min-w-0">
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">โครงการ *</label>
            <div className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#F3F0E6]/60 text-sm text-[#1C2B4F] font-medium">
              {project.projectCode} · {project.name}
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กิจกรรมย่อย</label>
            <select
              value={progForm.activityId}
              onChange={(e) => {
                const nextActId = e.target.value;
                const nextAct = nextActId ? activities.find((a) => a.activityId === nextActId) : undefined;
                setProgForm({
                  ...progForm,
                  activityId: nextActId,
                  progressPercent: editingProg
                    ? progForm.progressPercent
                    : String(nextAct ? nextAct.progressPercent : project.progressPercent ?? 0),
                });
              }}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
            >
              <option value="">
                {activities.length > 0
                  ? 'ภาพรวมทั้งโครงการ (ไม่ระบุกิจกรรมย่อย)'
                  : 'โครงการนี้ยังไม่มีกิจกรรมย่อย'}
              </option>
              {activities.map((a) => (
                <option key={a.activityId} value={a.activityId}>
                  {a.activityCode ? `${a.activityCode} · ` : ''}{a.name} ({a.progressPercent}%)
                </option>
              ))}
            </select>
            {progForm.activityId && activities.length > 0 && (
              <p className="text-[11px] text-[#515D7D] mt-1">
                ระบบจะบันทึก % นี้ให้กิจกรรมย่อยที่เลือก และคำนวณ % เฉลี่ยจากกิจกรรมย่อยทั้งหมด ({activities.length} กิจกรรม) เป็นความก้าวหน้าภาพรวมโครงการ
              </p>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันที่รายงาน *</label>
              <input
                type="date"
                value={progForm.reportDate}
                onChange={(e) => setProgForm({ ...progForm, reportDate: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ความก้าวหน้าสะสม (%) *</label>
              <input
                type="number"
                min="0"
                max="100"
                value={progForm.progressPercent}
                onChange={(e) => setProgForm({ ...progForm, progressPercent: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm tabular-nums"
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รายละเอียดการดำเนินงาน *</label>
            <textarea
              rows={3}
              value={progForm.detail}
              onChange={(e) => setProgForm({ ...progForm, detail: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลงานที่เกิดขึ้น</label>
            <textarea
              rows={2}
              value={progForm.achievement}
              onChange={(e) => setProgForm({ ...progForm, achievement: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ปัญหา / อุปสรรค</label>
              <textarea
                rows={2}
                value={progForm.problem}
                onChange={(e) => setProgForm({ ...progForm, problem: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แนวทางแก้ไข</label>
              <textarea
                rows={2}
                value={progForm.solution}
                onChange={(e) => setProgForm({ ...progForm, solution: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แนบรูปภาพกิจกรรม</label>
              <input type="file" accept="image/*" onChange={(e) => setProgImageFile(e.target.files?.[0] || null)} className="w-full text-xs sm:text-sm text-[#515D7D]" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แนบเอกสารประกอบ</label>
              <input type="file" onChange={(e) => setProgDocFile(e.target.files?.[0] || null)} className="w-full text-xs sm:text-sm text-[#515D7D]" />
            </div>
          </div>
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                setProgModalOpen(false);
                setEditingProg(null);
              }}
              className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button type="submit" disabled={savingProg} className="btn-pastel btn-teal min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              {savingProg ? 'กำลังบันทึก...' : editingProg ? 'บันทึกการแก้ไข' : 'บันทึกความก้าวหน้า'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(commentProgTarget)}
        onClose={() => setCommentProgTarget(null)}
        title="ให้ความเห็นหัวหน้าฝ่าย / ผู้ตรวจ"
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveProgComment} className="space-y-4 w-full min-w-0">
          <textarea
            rows={4}
            value={commentProgText}
            onChange={(e) => setCommentProgText(e.target.value)}
            placeholder="ระบุข้อเสนอแนะหรือความคิดเห็นต่อการดำเนินงาน..."
            className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-base sm:text-sm"
            required
          />
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setCommentProgTarget(null)}
              className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={savingProgComment}
              className="btn-pastel btn-primary min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto"
            >
              {savingProgComment ? 'กำลังบันทึก...' : 'บันทึกความเห็น'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={editProjModalOpen}
        onClose={() => setEditProjModalOpen(false)}
        title="แก้ไขข้อมูลโครงการ"
        subtitle="ปรับปรุงรายละเอียด งบประมาณ ระยะเวลา และสถานะโครงการ"
        maxWidth="max-w-4xl"
      >
        <form onSubmit={handleSaveProject} className="space-y-4 w-full min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">รหัสโครงการ *</label>
              <input
                type="text"
                value={projForm.projectCode}
                onChange={(e) => setProjForm({ ...projForm, projectCode: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                required
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ชื่อโครงการ *</label>
              <input
                type="text"
                value={projForm.name}
                onChange={(e) => setProjForm({ ...projForm, name: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ปีงบประมาณ *</label>
              <select
                value={projForm.fiscalYear}
                onChange={(e) => setProjForm({ ...projForm, fiscalYear: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              >
                {!settings.fiscalYears.includes(projForm.fiscalYear) && projForm.fiscalYear && (
                  <option value={projForm.fiscalYear}>{projForm.fiscalYear}</option>
                )}
                {settings.fiscalYears.map((fy) => (
                  <option key={fy} value={fy}>
                    {fy}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ฝ่ายงาน *</label>
              <select
                value={projForm.departmentId}
                disabled={!isOpenMode}
                onChange={(e) => setProjForm({ ...projForm, departmentId: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm disabled:opacity-65"
              >
                {!departments.some((d) => d.departmentId === projForm.departmentId) && projForm.departmentId && (
                  <option value={projForm.departmentId}>{project.departmentName || projForm.departmentId}</option>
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
                value={projForm.planName}
                onChange={(e) => setProjForm({ ...projForm, planName: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผู้รับผิดชอบโครงการ *</label>
              <select
                value={projForm.responsibleName}
                onChange={(e) => {
                  const val = e.target.value;
                  const matched = users.find((u) => u.fullName === val.trim());
                  setProjForm({
                    ...projForm,
                    responsibleName: val,
                    responsibleUserId: matched?.userId || projForm.responsibleUserId || 'PUBLIC-USER',
                  });
                }}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                required
              >
                {projForm.responsibleName &&
                  !(RESPONSIBLE_GROUPS as readonly string[]).includes(projForm.responsibleName) && (
                    <option value={projForm.responsibleName}>{projForm.responsibleName}</option>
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
                value={projForm.coResponsible}
                onChange={(e) => setProjForm({ ...projForm, coResponsible: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">หลักการและเหตุผล</label>
              <textarea
                rows={2}
                value={projForm.rationale}
                onChange={(e) => setProjForm({ ...projForm, rationale: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วัตถุประสงค์</label>
              <textarea
                rows={2}
                value={projForm.objectives}
                onChange={(e) => setProjForm({ ...projForm, objectives: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เป้าหมายเชิงปริมาณ</label>
              <input
                type="text"
                value={projForm.quantitativeTarget}
                onChange={(e) => setProjForm({ ...projForm, quantitativeTarget: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">เป้าหมายเชิงคุณภาพ</label>
              <input
                type="text"
                value={projForm.qualitativeTarget}
                onChange={(e) => setProjForm({ ...projForm, qualitativeTarget: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">กลุ่มเป้าหมาย</label>
              <input
                type="text"
                value={projForm.targetGroup}
                onChange={(e) => setProjForm({ ...projForm, targetGroup: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานที่ดำเนินการ</label>
              <input
                type="text"
                value={projForm.location}
                onChange={(e) => setProjForm({ ...projForm, location: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันเริ่มต้น *</label>
              <input
                type="date"
                value={projForm.startDate}
                onChange={(e) => setProjForm({ ...projForm, startDate: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">วันสิ้นสุด *</label>
              <input
                type="date"
                value={projForm.endDate}
                onChange={(e) => setProjForm({ ...projForm, endDate: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">งบประมาณ (บาท) *</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={projForm.budget}
                onChange={(e) => setProjForm({ ...projForm, budget: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm tabular-nums"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">แหล่งงบประมาณ</label>
              <select
                value={projForm.budgetSource}
                onChange={(e) => setProjForm({ ...projForm, budgetSource: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              >
                {!settings.budgetTypes.includes(projForm.budgetSource) && projForm.budgetSource && (
                  <option value={projForm.budgetSource}>{projForm.budgetSource}</option>
                )}
                {settings.budgetTypes.map((bt) => (
                  <option key={bt} value={bt}>
                    {bt}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ตัวชี้วัดความสำเร็จ (KPI)</label>
              <textarea
                rows={2}
                value={projForm.kpi}
                onChange={(e) => setProjForm({ ...projForm, kpi: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">ผลที่คาดว่าจะได้รับ</label>
              <textarea
                rows={2}
                value={projForm.expectedOutcome}
                onChange={(e) => setProjForm({ ...projForm, expectedOutcome: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">สถานะโครงการ</label>
              <select
                value={projForm.status}
                onChange={(e) => setProjForm({ ...projForm, status: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              >
                {!settings.projectStatuses.includes(projForm.status) && projForm.status && (
                  <option value={projForm.status}>{projForm.status}</option>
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
                value={projForm.progressPercent}
                onChange={(e) => setProjForm({ ...projForm, progressPercent: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#1C2B4F] mb-1">หมายเหตุ</label>
              <input
                type="text"
                value={projForm.notes}
                onChange={(e) => setProjForm({ ...projForm, notes: e.target.value })}
                className="w-full px-3 py-2 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-sm"
              />
            </div>
          </div>
          <div className="pt-4 border-t border-[#DFD9C8] flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2.5 sm:gap-3">
            <button type="button" onClick={() => setEditProjModalOpen(false)} className="btn-pastel btn-secondary min-h-[44px] px-5 py-2.5 text-sm w-full sm:w-auto">
              ยกเลิก
            </button>
            <button type="submit" disabled={savingProject} className="btn-pastel btn-success min-h-[44px] px-6 py-2.5 text-sm w-full sm:w-auto">
              {savingProject ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
            </button>
          </div>
        </form>
      </Modal>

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
          <div className="space-y-4">
            {previewFile.mimeType.startsWith('image/') ? (
              <img src={previewUrl} alt={previewFile.originalName} className="w-auto h-auto mx-auto rounded-2xl" />
            ) : previewFile.mimeType === 'application/pdf' ? (
              <iframe src={previewUrl} title={previewFile.originalName} className="w-full min-h-[78dvh] h-[82dvh] rounded-xl border border-[#DFD9C8]" />
            ) : (
              <div className="text-center py-10 space-y-3">
                <p className="text-sm text-[#515D7D]">ไม่สามารถแสดงตัวอย่างไฟล์ประเภทนี้ในเบราว์เซอร์ได้โดยตรง</p>
                <button
                  type="button"
                  onClick={() => handleDownloadFile(previewFile)}
                  className="btn-pastel btn-primary px-5 py-2.5 text-sm"
                >
                  <Download className="w-4 h-4" />
                  ดาวน์โหลดไฟล์
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <ConfirmationModal
        open={Boolean(deleteActTarget)}
        onClose={() => setDeleteActTarget(null)}
        onConfirm={handleDeleteActivity}
        title="ยืนยันการลบกิจกรรม"
        message={`ต้องการลบกิจกรรม "${deleteActTarget?.name || ''}" ใช่หรือไม่?`}
        confirmLabel="ลบกิจกรรม"
      />

      <ConfirmationModal
        open={Boolean(deleteExpTarget)}
        onClose={() => setDeleteExpTarget(null)}
        onConfirm={handleDeleteExpense}
        title="ยืนยันการลบรายการเบิกจ่าย"
        message={`ต้องการลบรายการ "${deleteExpTarget?.description || ''}" จำนวน ${formatCurrency(deleteExpTarget?.amount)} บาท ใช่หรือไม่? ระบบจะคำนวณยอดคงเหลือใหม่อัตโนมัติ`}
        confirmLabel="ลบรายการเบิกจ่าย"
      />

      <ConfirmationModal
        open={Boolean(deleteProgTarget)}
        onClose={() => setDeleteProgTarget(null)}
        onConfirm={handleDeleteProgress}
        title="ยืนยันการลบรายการความก้าวหน้า"
        message={`ต้องการลบรายงานความก้าวหน้าวันที่ ${formatThaiDate(deleteProgTarget?.reportDate)} ใช่หรือไม่?`}
        confirmLabel="ลบรายการ"
      />

      <ConfirmationModal
        open={Boolean(deleteFileTarget)}
        onClose={() => setDeleteFileTarget(null)}
        onConfirm={handleDeleteFile}
        title="ยืนยันการลบไฟล์"
        message={
          deleteFileTarget?.driveFileId
            ? `ต้องการลบไฟล์ "${deleteFileTarget.originalName}" ออกจากระบบจัดเก็บและย้ายไฟล์ใน Google Drive ลงถังขยะใช่หรือไม่?`
            : `ต้องการลบไฟล์ "${deleteFileTarget?.originalName || ''}" ออกจากระบบจัดเก็บใช่หรือไม่?`
        }
        confirmLabel="ลบไฟล์"
      />
    </div>
  );
}
