import type { Request } from 'express';
import type {
  ActivityRecord,
  DepartmentRecord,
  ExpenseRecord,
  FileRecord,
  LogRecord,
  ProgressRecord,
  ProjectRecord,
  ProjectStatusRecord,
  ReportRecord,
  UserRecord,
} from '../src/types.ts';

export interface InternalUser extends UserRecord {
  passwordHash: string;
}

export interface InternalSettings {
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
  adminPasswordHash: string;
  googleSheetId?: string;
  googleSheetUrl?: string;
  googleDriveFolderId?: string;
  googleDriveFolderUrl?: string;
  googleLastSyncedAt?: string;
  googleDisconnected?: boolean;
  projectStatusSheetUrl?: string;
  projectStatusSheetSyncedAt?: string;
  externalUpdateWebAppUrl?: string;
  updatedAt: string;
}

export interface DatabaseSchema {
  settings: InternalSettings;
  users: InternalUser[];
  departments: DepartmentRecord[];
  projects: ProjectRecord[];
  activities: ActivityRecord[];
  expenses: ExpenseRecord[];
  progress: ProgressRecord[];
  reports: ReportRecord[];
  files: FileRecord[];
  logs: LogRecord[];
  projectStatuses: ProjectStatusRecord[];
}

export interface SessionEntry {
  token: string;
  userId: string;
  expiresAt: number;
}

export interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
  authToken?: string;
  isAdmin?: boolean;
}
