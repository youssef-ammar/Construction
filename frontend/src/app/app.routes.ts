import { Routes } from '@angular/router';
import { permission, platformAdmin, signedIn } from './core/guards';

const auth = () => import('./features/auth').then((m) => m.AuthPage);
const admin = () => import('./features/admin');
const workforce = () => import('./features/workforce');

export const routes: Routes = [
  { path: 'login', loadComponent: auth, data: { mode: 'login' } },
  { path: 'forgot-password', loadComponent: auth, data: { mode: 'forgot' } },
  { path: 'reset-password', loadComponent: auth, data: { mode: 'reset' } },
  { path: 'print/:id/:reportId', canActivate: [signedIn], loadComponent: () => import('./features/reports').then((m) => m.ReportPrintPage) },
  {
    path: '',
    canActivate: [signedIn],
    loadComponent: () => import('./features/shell').then((m) => m.Shell),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      { path: 'dashboard', loadComponent: () => import('./features/dashboard').then((m) => m.DashboardPage) },
      { path: 'approvals', loadComponent: () => import('./features/dashboard').then((m) => m.ApprovalsPage) },
      { path: 'my-work', loadComponent: () => import('./features/time').then((m) => m.MyWorkPage) },
      { path: 'time', loadComponent: () => import('./features/time').then((m) => m.TimePage) },
      { path: 'quick', canActivate: [permission('expenses.create')], loadComponent: () => import('./features/quick').then((m) => m.QuickPage) },
      { path: 'statistics', canActivate: [permission('payments.view')], loadComponent: () => import('./features/statistics').then((m) => m.StatisticsPage) },
      { path: 'categories', canActivate: [permission('expenses.view')], loadComponent: () => import('./features/categories').then((m) => m.CategoriesPage) },
      { path: 'finance', canActivate: [permission('expenses.view')], loadComponent: () => import('./features/money').then((m) => m.FinancePage) },
      { path: 'treasury', canActivate: [permission('payments.view')], loadComponent: () => import('./features/treasury').then((m) => m.TreasuryPage) },
      { path: 'payroll', canActivate: [permission('employees.manage_salary')], loadComponent: () => import('./features/payroll').then((m) => m.PayrollPage) },
      { path: 'payroll/:employeeId', canActivate: [permission('employees.manage_salary')], loadComponent: () => import('./features/payroll').then((m) => m.PayrollWorkerPage) },
      { path: 'materials', canActivate: [permission('expenses.view')], loadComponent: () => import('./features/materials').then((m) => m.MaterialsPage) },
      { path: 'suppliers', pathMatch: 'full', redirectTo: 'categories' },
      { path: 'pointage', loadComponent: () => import('./features/pointage').then((m) => m.PointagePage) },
      { path: 'ouvriers', canActivate: [permission('employees.manage_salary')], loadComponent: () => import('./features/ouvriers').then((m) => m.OuvriersPage) },
      { path: 'ouvriers/:employeeId', canActivate: [permission('employees.manage_salary')], loadComponent: () => import('./features/ouvriers').then((m) => m.FichePage) },
      { path: 'suppliers/:supplierId', loadComponent: () => import('./features/suppliers').then((m) => m.SupplierPage) },
      { path: 'workforce', loadComponent: () => workforce().then((m) => m.WorkforcePage) },
      { path: 'workforce/:employeeId', loadComponent: () => workforce().then((m) => m.EmployeePage) },
      { path: 'clients', canActivate: [permission('projects.view')], loadComponent: () => workforce().then((m) => m.ClientsPage) },
      { path: 'projects', loadComponent: () => import('./features/projects').then((m) => m.ProjectsPage) },
      { path: 'projects/:id/reports/:reportId', loadComponent: () => import('./features/reports').then((m) => m.ReportPage) },
      { path: 'projects/:id', loadComponent: () => import('./features/projects').then((m) => m.ProjectPage) },
      { path: 'projects/:id/:tab', loadComponent: () => import('./features/projects').then((m) => m.ProjectPage) },
      { path: 'users', canActivate: [permission('users.view')], loadComponent: () => import('./features/users').then((m) => m.UsersPage) },
      { path: 'roles', canActivate: [permission('roles.view')], loadComponent: () => import('./features/roles').then((m) => m.RolesPage) },
      { path: 'company', canActivate: [permission('company.view')], loadComponent: () => admin().then((m) => m.CompanyPage) },
      { path: 'audit', canActivate: [permission('audit.view')], loadComponent: () => admin().then((m) => m.AuditPage) },
      { path: 'platform', canActivate: [platformAdmin], loadComponent: () => admin().then((m) => m.PlatformPage) },
      { path: 'profile', loadComponent: () => import('./features/profile').then((m) => m.ProfilePage) },
    ],
  },
  { path: '**', redirectTo: '' },
];
