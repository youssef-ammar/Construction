export interface Summary {
  projects: { total: number; active: number; completed: number; delayed: number; byStatus: { status: string; count: number }[]; progress: { id: string; name: string; progress: number }[] };
  approvedBudgets?: { currency: string; total: string }[];
  activeEmployees?: number;
  money?: { id: string; name: string; currency: string; budget: string; spent: string; received: string; overBudget: boolean }[];
  overdueTasks: number;
  deadlines: { kind: string; title: string; date: string; projectId: string; project: string }[];
  pending: number;
  recent?: { id: string; action: string; by: string | null; at: string }[];
}
export interface PendingItem { type: 'daily_report' | 'phase_progress' | 'task' | 'leave' | 'timesheet'; id: string; projectId: string | null; title: string; by: string | null }
export interface Phase {
  id: string; name: string; weight: number; sortOrder: number; startDate: string | null; endDate: string | null; progress: number; budget?: string;
  pending: { id: string; progress: number; note: string | null; by: string; mine: boolean }[];
}
export interface Milestone { id: string; name: string; phaseId: string | null; dueDate: string; completed: boolean }
export interface Site { id: string; name: string; address: string | null; latitude: number | null; longitude: number | null }
export interface Plan { progress: number | null; phases: Phase[]; milestones: Milestone[]; sites: Site[] }

export const TASK_NEXT = {
  TODO: ['IN_PROGRESS', 'BLOCKED', 'CANCELLED'],
  IN_PROGRESS: ['TODO', 'BLOCKED', 'PENDING_REVIEW', 'CANCELLED'],
  BLOCKED: ['TODO', 'IN_PROGRESS', 'CANCELLED'],
  PENDING_REVIEW: ['IN_PROGRESS', 'APPROVED'],
  APPROVED: ['COMPLETED', 'IN_PROGRESS'],
  COMPLETED: ['IN_PROGRESS'],
  CANCELLED: ['TODO'],
} as const;
export type TaskStatus = keyof typeof TASK_NEXT;
export const TASK_STATUSES = Object.keys(TASK_NEXT) as TaskStatus[];
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;

export interface Task {
  id: string; projectId: string; phaseId: string | null; title: string; description: string | null; status: TaskStatus;
  priority: (typeof PRIORITIES)[number]; startDate: string | null; dueDate: string | null; estimatedHours: number; progress: number;
  version: number; assignees: { id: string; name: string }[]; dependencyIds: string[];
}
export interface FileRef { id: string; name: string; mime: string; size: number; createdAt: string }
export interface HistoryEntry { id: string; action: string; by: string | null; after: unknown; at: string }
export interface TaskDetail extends Task {
  actualHours: number; comments: { id: string; body: string; author: string; createdAt: string }[]; attachments: FileRef[]; history: HistoryEntry[];
}
export interface TaskOptions { users: { id: string; name: string }[]; phases: { id: string; name: string }[] }

export const LINE_KINDS = ['LABOUR', 'WORK', 'MATERIAL', 'EQUIPMENT', 'DELIVERY'] as const;
export interface ReportSummary { id: string; reportDate: string; status: string; site: string | null; author: string; workersPresent: number }
export interface Report {
  id: string; reportDate: string; status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED'; siteId: string | null; site: string | null;
  author: string; mine: boolean; weather: string | null; workersPresent: number; workingHours: number; workPerformed: string | null;
  delays: string | null; problems: string | null; safetyIncidents: string | null; comments: string | null;
  latitude: number | null; longitude: number | null; version: number; decidedBy: string | null; rejectionReason: string | null;
  lines: { kind: (typeof LINE_KINDS)[number]; description: string; quantity: number | null; unit: string | null }[];
  attachments: FileRef[]; history?: HistoryEntry[]; project?: string; company?: string;
}

export interface Employee {
  id: string; reference: string; firstName: string; lastName: string; name: string; position: string | null; phone: string | null;
  status: 'ACTIVE' | 'ON_LEAVE' | 'TERMINATED';
}
export interface EmployeeDetail extends Employee {
  email: string | null; department: string | null; departmentId: string | null; employmentDate: string | null;
  emergencyName: string | null; emergencyPhone: string | null; address?: string | null; userId?: string | null; attachments?: FileRef[];
  projects: { id: string; name: string }[]; certifications: { id: string; name: string; issuer: string | null; expiresOn: string | null }[];
}
export interface Compensation { monthlySalary: string; hourlyRate: string; dailyRate: string; overtimeMultiplier: number; currency: string }
export interface Team { id: string; name: string; supervisorId: string | null; supervisor: string | null; projectId: string | null; project: string | null; memberIds: string[]; members: string[] }

export const ATTENDANCE = ['PRESENT', 'ABSENT', 'SICK', 'LEAVE'] as const;
export interface AttendanceSheet {
  date: string;
  phases: { id: string; name: string }[];
  rows: { employeeId: string; name: string; position: string | null; self: boolean; record: { status: string; hours: number; overtimeHours: number; note: string | null } | null }[];
}
export interface MyWork {
  employee: { id: string; name: string } | null;
  today: string;
  projects: { id: string; name: string }[];
  openCheckIn: { projectId: string; project: string; since: string } | null;
  tasks: { id: string; projectId: string; title: string }[];
  phases: { id: string; projectId: string; name: string }[];
  attendance: { date: string; project: string; status: string; hours: number; overtimeHours: number }[];
}
export interface Leave { id: string; employee: string; type: string; startDate: string; endDate: string; reason: string | null; status: string; decisionNote: string | null; mine: boolean; canDecide: boolean }
export interface Timesheet {
  id: string; employee: string; weekStart: string; status: string; rejectionReason: string | null; mine: boolean; canDecide: boolean; hours: number;
  entries: { projectId: string; project: string; taskId: string | null; phaseId: string | null; task: string | null; date: string; hours: number; overtimeHours: number }[];
}
export interface ClientRecord { id: string; name: string; contactName: string | null; email: string | null; phone: string | null; address: string | null; taxId: string | null }

export const EXPENSE_CATEGORIES = ['MATERIALS', 'LABOUR', 'EQUIPMENT', 'SUBCONTRACTOR', 'TRANSPORT', 'OTHER'] as const;
export interface MoneySummary {
  currency: string; budget: string; spent: string; remaining: string; contractValue: string; received: string; paidOut: string; cashBalance: string;
  toPay: string; toReceive: string; notInvoiced: string;
  byCategory: { category: string; total: string }[];
  byPhase: { phase: string | null; total: string }[];
  byMonth: { month: string; total: string }[];
  phases: { id: string; name: string }[];
  unpriced: { days: number; employees: string[] };
}
export const INCOME_CATEGORIES = ['CLIENT', 'ADVANCE', 'EXTRA', 'OTHER_REVENUE', 'FINANCING'] as const;
export const PAYMENT_METHODS = ['CASH', 'TRANSFER', 'CHEQUE', 'TRAITE', 'CARD', 'OTHER'] as const;
export interface CompanyMoney { currency: string; received: string; paidOut: string; balance: string; toPay: string; toReceive: string; general: string; wageAdvances: string;
  other: { received: string; toReceive: string; paidOut: string; toPay: string };
  projects: { id: string; name: string; archived: boolean; received: string; toReceive: string; notExecuted: string; paidOut: string; toPay: string; balance: string }[];
}
export interface WorkCases { total: string; executedPaid: string; executedUnpaid: string; notExecuted: string; advance: string }
export interface Work extends WorkCases {
  status: 'executedPaid' | 'executedUnpaid' | 'notExecuted' | 'advance';
  id: string; supplement: boolean; name: string; date: string; quantity: string | null; unit: string | null; price: string; executed: string; percent: number;
  note: string | null; by: string; voided: boolean; voidReason: string | null; outstanding: string;
}
export interface Works { currency: string; contractValue: string; contract: WorkCases; supplements: WorkCases; all: WorkCases; unassigned: string; items: Work[] }
interface Settled { paid: string; outstanding: string; status: 'UNPAID' | 'PARTIAL' | 'PAID' }
interface Entry { id: string; date: string; amount: string; note: string | null; by: string; voided: boolean; voidReason: string | null; attachments: FileRef[] }
export interface Expense extends Entry, Settled {
  customCategoryId: string | null;
  categoryName: string | null;
  category: string; phaseId: string | null; phase: string | null; payee: string | null; supplierId: string | null; service: string | null; number: string | null; dueDate: string | null;
}
export interface Invoice extends Entry, Settled { party: string; number: string | null; dueDate: string | null }
export interface Payment extends Entry {
  categoryName: string | null;
  direction: 'IN' | 'OUT'; category: string | null; method: string | null; party: string | null; work: string | null; reference: string | null; fromDue: boolean;
}

export interface PayAccount {
  id: string; reference: string; name: string; position: string | null; active: boolean; frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; payDay: number; dailyRate: string; hourlyRate: string; hoursThisMonth: number; hoursTotal: number;
  projectRates: number; daysThisWeek: number; daysThisMonth: number; daysTotal: number; earned: string; paid: string; owed: string; dueNow: string; nextPayday: string;
  state: 'DUE' | 'UPCOMING' | 'ADVANCE' | 'SETTLED'; unpricedDays: number; lastPaid: { date: string; amount: string } | null;
}
export interface PayOverview {
  currency: string; today: string; totals: { dueNow: string; owed: string; paidThisMonth: string; earnedThisMonth: string }; workers: PayAccount[];
}
interface WorkedGroup { days: number; hours: number; from: string; to: string; overtime: number; earned: string }
export interface PayDetail extends PayAccount {
  currency: string; today: string;
  byRate: (WorkedGroup & { project: string; dailyRate: string | null; hourlyRate: string | null })[];
  projects: { id: string; name: string; ownRate: boolean; dailyRate: string; hourlyRate: string; days: number; hours: number; earned: string }[];
  byMonth: (WorkedGroup & { month: string })[];
  days: { date: string; project: string; hours: number; overtime: number; amount: string | null }[];
  payments: { id: string; date: string; amount: string; note: string | null; by: string; voided: boolean; voidReason: string | null }[];
}
export interface MaterialCosts {
  currency: string; total: string; thisMonth: string;
  byProject: { id: string; name: string; total: string }[];
  bySupplier: { supplier: string | null; total: string }[];
  items: { id: string; date: string; project: string; projectId: string; supplier: string | null; note: string | null; amount: string }[];
  projects: { id: string; name: string }[];
}

export interface Due {
  id: string; direction: 'PAY' | 'RECEIVE'; kind: 'TRAITE' | 'CHEQUE' | 'OTHER'; party: string; number: string | null; note: string | null;
  amount: string; dueDate: string | null; bank: string | null; linked: boolean; settledOn: string | null;
}
export interface Treasury {
  currency: string; today: string; until: string; balance: { entered: string; date: string } | null;
  available: string; toPay: string; wages: string; toReceive: string; after: string; shortfall: { date: string; amount: string } | null;
  events: { date: string; type: 'WAGES' | 'DUE'; direction: 'PAY' | 'RECEIVE'; amount: string; balanceAfter: string; workers: number; estimated: boolean; overdue: boolean; due: Due | null }[];
  later: Due[]; done: Due[]; register: Due[];
}

export interface Urgent { kind: 'SHORTFALL' | 'WAGES' | 'PAY' | 'RECEIVE' | 'COLLECT'; label: string | null; amount: string; date: string | null; late: boolean; projectId: string | null }
export interface Overview {
  currency: string; from: string; to: string; balance: string;
  in: { total: string; projects: { id: string; name: string; total: string }[]; other: string };
  out: { total: string; kinds: { kind: 'SUPPLIERS' | 'SUBCONTRACTORS' | 'EMPLOYEES' | 'OTHER'; total: string }[] };
  urgent: Urgent[]; more: number;
}

export type SupplierKind = 'MATERIALS' | 'SUBCONTRACTOR' | 'OTHER';
export interface Supplier { id: string; kind: SupplierKind; name: string; service: string | null; phone: string | null; note: string | null; archived: boolean }
interface Worked { count: number; total: string; paid: string; outstanding: string }
export interface Suppliers { currency: string; items: (Supplier & Worked)[] }
export interface SupplierDetail extends Supplier, Worked {
  currency: string;
  projects: { id: string | null; name: string | null; total: string }[];
  expenses: {
    id: string; date: string; projectId: string | null; project: string | null; service: string | null; number: string | null; note: string | null;
    amount: string; outstanding: string; status: 'UNPAID' | 'PARTIAL' | 'PAID';
  }[];
}

export interface RecurringCharge { id: string; name: string; amount: string; category: string; firstDate: string; note: string | null }
export interface RecurringCharges { currency: string; total: string; items: RecurringCharge[] }

export type CategoryFlow = 'EXPENSE' | 'REVENUE';
export interface Provider { id: string; name: string; phone: string | null; total: string; outstanding: string }
export interface Ouvriers { currency: string; items: { id: string; name: string; position: string | null; phone: string | null; dailyRate: string; owed: string }[] }
export interface Fiche {
  currency: string; today: string; month: string; id: string; name: string; position: string | null; phone: string | null; dailyRate: string;
  days: { day: number; worked: number; acompte: string }[];
  totals: { worked: number; wages: string; overtime: string; bonus: string; acompte: string; rest: string };
  balance: string; unpricedDays: number;
  bonuses: { id: string; date: string; amount: string; note: string | null }[];
}
export interface PointageRow { employeeId: string; name: string; position: string | null; days: number; overtimeAmount: string; elsewhere: number; elsewhereProjects: string }
export interface Pointage { date: string; projectId: string; projects: { id: string; name: string }[]; rows: PointageRow[] }
export interface ExpenseCategoryTotal { id: string; name: string; flow: CategoryFlow; base: string; archived: boolean; month: string; total: string; suppliers: Provider[] }
export interface RecentEntry { id: string; flow: CategoryFlow; who: string | null; date: string; amount: string; currency: string; category: string | null; project: string | null; work: string | null }
interface Spent { alert: string; waiting: string; paid: string }
interface Income { paid: string; waiting: string }
export interface Statistics {
  currency: string;
  traites: { id: string; party: string; amount: string; dueDate: string; late: boolean; project: string | null }[];
  projects: { id: string; name: string; expenses: Spent; revenues: Income; works: { id: string; name: string; spent: string; received: string }[] }[];
  company: { expenses: Spent; revenues: Income };
}
export interface ExpenseCategories { currency: string; items: ExpenseCategoryTotal[] }
