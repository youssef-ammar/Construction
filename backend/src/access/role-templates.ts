import { ACTIONS, Action, MODULES, Module, PERMISSIONS, PROJECT_MODULES, Permission } from './catalog';

export type Scope = 'COMPANY' | 'PROJECT';

export interface RoleTemplate {
  key: string;
  name: string;
  scope: Scope;
  permissions: Permission[];
}

const all = (...modules: Module[]): Permission[] => modules.flatMap((m) => ACTIONS.map((a): Permission => `${m}.${a}`));
const only = (module: Module, ...actions: Action[]): Permission[] => actions.map((a): Permission => `${module}.${a}`);
const views = (...modules: Module[]): Permission[] => modules.map((m): Permission => `${m}.view`);
const unique = (list: Permission[]): Permission[] => [...new Set(list)];

const worker: Permission[] = [...views('dashboard', 'projects', 'tasks', 'documents'), 'tasks.update'];

const supervisor: Permission[] = unique([
  ...worker,
  ...views('employees', 'materials', 'equipment'),
  ...only('tasks', 'create', 'assign'),
  ...only('daily_reports', 'view', 'create', 'update', 'export'),
  ...only('attendance', 'view', 'create', 'update'),
  ...only('documents', 'create'),
  'materials.consume',
]);

const engineer: Permission[] = unique([...supervisor, ...only('documents', 'update'), ...views('reports', 'procurement'), 'procurement.create']);

const client: Permission[] = views('projects', 'documents', 'reports');
const subcontractor: Permission[] = [...worker, 'subcontractors.view'];

// A project manager must hold every permission of the project roles they hand out.
const projectManager: Permission[] = unique([
  ...all(...PROJECT_MODULES.filter((m) => !['accounts', 'payments', 'employees'].includes(m))).filter(
    (p) => p !== 'projects.delete' && p !== 'projects.manage',
  ),
  ...views('employees', 'payments'),
  'projects.view_financials',
  'materials.consume',
  'materials.transfer',
]);

export const OWNER_ROLE = 'company_owner';

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { key: 'super_admin', name: 'Super Admin', scope: 'COMPANY', permissions: [...PERMISSIONS] },
  { key: OWNER_ROLE, name: 'Company Owner', scope: 'COMPANY', permissions: [...PERMISSIONS] },
  {
    key: 'general_manager', name: 'General Manager', scope: 'COMPANY',
    permissions: PERMISSIONS.filter((p) => !['roles.', 'permissions.'].some((m) => p.startsWith(m)) && p !== 'company.manage')
      .concat('roles.view'),
  },
  { key: 'project_manager', name: 'Project Manager', scope: 'PROJECT', permissions: projectManager },
  { key: 'site_supervisor', name: 'Site Supervisor', scope: 'PROJECT', permissions: supervisor },
  { key: 'site_engineer', name: 'Site Engineer', scope: 'PROJECT', permissions: engineer },
  {
    key: 'accountant', name: 'Accountant', scope: 'COMPANY',
    permissions: unique([
      ...views('dashboard', 'projects', 'suppliers', 'procurement', 'subcontractors', 'documents'),
      'projects.view_financials',
      ...only('budgets', 'view', 'create', 'update', 'export'),
      ...only('expenses', 'view', 'create', 'update', 'export'),
      ...only('invoices', 'view', 'create', 'update', 'export'),
      ...only('payments', 'view', 'create', 'export'),
      ...only('accounts', 'view', 'create', 'update', 'export'),
      ...only('reports', 'view', 'export'),
    ]),
  },
  {
    key: 'procurement_manager', name: 'Procurement Manager', scope: 'COMPANY',
    permissions: [...views('dashboard', 'projects', 'materials', 'budgets', 'documents', 'reports'), ...all('suppliers', 'procurement')],
  },
  {
    key: 'warehouse_manager', name: 'Warehouse Manager', scope: 'COMPANY',
    permissions: [...views('dashboard', 'projects', 'procurement', 'reports'), ...all('materials'), 'materials.consume', 'materials.transfer', 'materials.adjust_stock'],
  },
  {
    key: 'hr_manager', name: 'HR Manager', scope: 'COMPANY',
    permissions: [...views('dashboard', 'projects', 'users', 'departments', 'reports'), ...all('employees', 'attendance'), 'employees.manage_salary'],
  },
  { key: 'worker', name: 'Employee / Worker', scope: 'PROJECT', permissions: worker },
  { key: 'subcontractor', name: 'Subcontractor', scope: 'PROJECT', permissions: subcontractor },
  { key: 'client', name: 'Client', scope: 'PROJECT', permissions: client },
];

export const ALL_MODULES = MODULES;
