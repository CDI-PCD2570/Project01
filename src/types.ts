export type UserRole = 'user' | 'head' | 'admin';

export type ApprovalStatus = 'ร่าง' | 'รอตรวจสอบ' | 'ผ่านการตรวจสอบ' | 'ขอให้แก้ไข';

export const RESPONSIBLE_GROUPS = [
  'กง.ประสานแผนและยุทธศาสตร์',
  'กง. มาตรฐานฯ',
  'กง. วิจัยฯ',
  'กง. KM',
  'ศวบ.',
  'วพช.',
  'ฝ่ายอำนวยการ',
] as const;

export interface PublicSettings {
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
  hasAdminPassword: boolean;
  needsAdminSetup: boolean;
  isEphemeralServerless?: boolean;
  googleSheetId?: string;
  googleSheetUrl?: string;
  googleDriveFolderId?: string;
  googleDriveFolderUrl?: string;
  googleLastSyncedAt?: string;
  googleSyncMode?: 'apps-script' | 'service-account' | 'unconfigured';
  googleConfigured?: boolean;
  googleDisconnected?: boolean;
  projectStatusSheetUrl?: string;
  projectStatusSheetSyncedAt?: string;
  externalUpdateWebAppUrl?: string;
  updatedAt: string;
}

export interface UserRecord {
  userId: string;
  username: string;
  fullName: string;
  position: string;
  departmentId: string;
  departmentName?: string;
  role: UserRole;
  status: 'active' | 'inactive';
  createdAt: string;
  updatedAt: string;
}

export interface DepartmentRecord {
  departmentId: string;
  name: string;
  description: string;
  status: 'active' | 'inactive';
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRecord {
  projectId: string;
  projectCode: string;
  name: string;
  fiscalYear: string;
  planName: string;
  departmentId: string;
  departmentName?: string;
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
  budget: number;
  budgetSource: string;
  kpi: string;
  expectedOutcome: string;
  status: string;
  progressPercent: number;
  notes: string;
  approvalStatus: ApprovalStatus;
  reviewComment: string;
  reviewedBy: string;
  reviewedAt: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  // Computed server metrics
  activityBudgetTotal?: number;
  spentAmount?: number;
  remainingBudget?: number;
  spentPercent?: number;
  activityCount?: number;
  expenseCount?: number;
  fileCount?: number;
  isDelayed?: boolean;
  isDueSoon?: boolean;
  activities?: ActivityRecord[];
}

export interface ActivityRecord {
  activityId: string;
  projectId: string;
  projectName?: string;
  activityCode: string;
  name: string;
  description: string;
  responsibleName: string;
  startDate: string;
  endDate: string;
  budget: number;
  spentAmount?: number;
  result: string;
  progressPercent: number;
  status: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseRecord {
  expenseId: string;
  projectId: string;
  projectName?: string;
  departmentId?: string;
  fiscalYear?: string;
  activityId: string;
  activityName?: string;
  itemNo: string;
  date: string;
  description: string;
  category: string;
  amount: number;
  docNo: string;
  requester: string;
  status: 'รออนุมัติ' | 'อนุมัติแล้ว' | 'เบิกจ่ายแล้ว';
  notes: string;
  attachmentFileId: string;
  attachmentFileName?: string;
  createdAt: string;
  createdBy: string;
}

export interface ProgressRecord {
  progressId: string;
  projectId: string;
  projectName?: string;
  activityId?: string;
  activityName?: string;
  reportDate: string;
  detail: string;
  achievement: string;
  problem: string;
  solution: string;
  progressPercent: number;
  recordedBy: string;
  recordedByName: string;
  imageFileIds: string[];
  attachmentFileIds: string[];
  reviewComment: string;
  createdAt: string;
}

export interface ReportRecord {
  reportId: string;
  projectId: string;
  title: string;
  docNumber: string;
  summary: string;
  kpiResult: string;
  problems: string;
  recommendations: string;
  activityImageIds: string[];
  attachmentFileIds: string[];
  preparedBy: string;
  approvedBy: string;
  status: 'ฉบับร่าง' | 'เสนอรายงาน' | 'อนุมัติแล้ว';
  createdAt: string;
  updatedAt: string;
}

export interface FileRecord {
  fileId: string;
  projectId: string;
  projectName?: string;
  departmentId: string;
  departmentName?: string;
  fiscalYear: string;
  folderPath: string;
  originalName: string;
  mimeType: string;
  size: number;
  category: 'document' | 'image' | 'expense' | 'progress' | 'report' | 'branding';
  uploadedBy: string;
  uploadedByName: string;
  driveFileId?: string;
  driveWebViewLink?: string;
  driveFolderId?: string;
  createdAt: string;
}

export interface LogRecord {
  logId: string;
  timestamp: string;
  userId: string;
  username: string;
  userFullName: string;
  action: string;
  detail: string;
  recordId: string;
}

export interface DashboardData {
  summary: {
    totalProjects: number;
    inProgressProjects: number;
    completedProjects: number;
    delayedProjects: number;
    totalBudget: number;
    totalSpent: number;
    remainingBudget: number;
    spentPercent: number;
  };
  charts: {
    byDepartment: { departmentId: string; name: string; count: number; budget: number; spent: number }[];
    byStatus: { status: string; count: number }[];
    budgetVsActual: {
      projectId: string;
      projectCode?: string;
      name: string;
      departmentName?: string;
      status?: string;
      budget: number;
      spent: number;
      remainingBudget?: number;
      progressPercent: number;
      activityCount?: number;
    }[];
    monthlyExpenses: { month: string; amount: number }[];
  };
  lists: {
    recentProjects: ProjectRecord[];
    dueSoonProjects: ProjectRecord[];
    delayedProjects: ProjectRecord[];
    recentExpenses: ExpenseRecord[];
  };
  notifications: {
    id: string;
    kind?: 'project' | 'activity' | 'review';
    type: 'warning' | 'danger' | 'info';
    title: string;
    detail: string;
    daysLabel?: string;
    daysRemaining?: number;
    targetDate?: string;
    startDate?: string;
    endDate?: string;
    projectId?: string;
    projectName?: string;
    activityId?: string;
    activityName?: string;
    responsibleName?: string;
    departmentName?: string;
    progressPercent?: number;
  }[];
}

export type ProjectStatusApproval = 'ยังไม่ขออนุมัติ' | 'รออนุมัติ' | 'อนุมัติแล้ว' | 'ไม่อนุมัติ';

export interface ProjectStatusSubActivity {
  subActivityId: string;
  linkedActivityId?: string;
  name: string;
  unit?: string;
  target?: string;
  budget: number;
  implementingUnit?: string;
  q1: boolean;
  q2: boolean;
  q3: boolean;
  q4: boolean;
  approvalDate?: string;
  approvalStatus?: ProjectStatusApproval;
  isLoan?: boolean;
  isProcurement?: boolean;
  isHiredOperation?: boolean;
  isCompleted: boolean;
  refundRemaining?: boolean;
  refundBudget?: boolean;
  recordedInBpm?: boolean;
  notes?: string;
}

export interface ProjectStatusRecord {
  statusId: string;
  itemOrder: number;
  fiscalYear: string;
  linkedProjectId?: string;
  linkedActivityId?: string;
  subActivityName?: string;
  subActivities?: ProjectStatusSubActivity[];
  planProjectActivity: string;
  unit: string;
  target: string;
  budget: number;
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
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
}
