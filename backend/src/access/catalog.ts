export const ACTIONS = ['view', 'create', 'update', 'delete', 'approve', 'reject', 'export', 'assign', 'manage'] as const;
export type Action = (typeof ACTIONS)[number];

/** Modules administered for the whole company. Project roles and project overrides cannot grant them. */
export const COMPANY_MODULES = ['company', 'departments', 'users', 'roles', 'permissions', 'audit'] as const;

export const PROJECT_MODULES = [
  'dashboard', 'projects', 'tasks', 'daily_reports', 'employees', 'attendance', 'materials', 'suppliers',
  'procurement', 'budgets', 'expenses', 'invoices', 'payments', 'accounts', 'subcontractors', 'equipment',
  'documents', 'reports',
] as const;

export const MODULES = [...COMPANY_MODULES, ...PROJECT_MODULES] as const;
export type Module = (typeof MODULES)[number];

const EXTRAS = ['projects.view_financials', 'employees.manage_salary', 'materials.consume', 'materials.transfer', 'materials.adjust_stock'] as const;

export type Permission = `${Module}.${Action}` | (typeof EXTRAS)[number];

export const PERMISSIONS: readonly Permission[] = [
  ...MODULES.flatMap((m) => ACTIONS.map((a): Permission => `${m}.${a}`)),
  ...EXTRAS,
];

const known = new Set<string>(PERMISSIONS);
export const isPermission = (value: string): value is Permission => known.has(value);
export const isCompanyOnly = (p: Permission): boolean =>
  (COMPANY_MODULES as readonly string[]).includes(p.split('.')[0] ?? '');
