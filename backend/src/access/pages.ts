import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { map, Observable } from 'rxjs';
import type { AppRequest } from '../common/request';
import type { Permission } from './catalog';

/**
 * Simple access: the owner switches menu pages on for a user, and says whether
 * amounts show there. Seeing, adding and editing come with a page; deleting and
 * cancelling stay with the owner.
 */
export const PAGES = [
  'projects', 'categories', 'quick', 'pointage', 'dashboard', 'finance',
  'statistics', 'payroll', 'treasury', 'materials', 'clients', 'workforce', 'spending',
] as const;
export type Page = (typeof PAGES)[number];
/** Page -> whether amounts are shown there. A page that is absent is closed. */
export type Pages = Partial<Record<Page, boolean>>;

const PERMISSIONS: Record<Page, string> = {
  projects: 'projects.create projects.update projects.view_financials invoices.view invoices.create invoices.update payments.create tasks.view tasks.create tasks.update tasks.assign daily_reports.view daily_reports.create daily_reports.update daily_reports.export attendance.view documents.view documents.create',
  categories: 'expenses.view expenses.create expenses.update suppliers.view suppliers.create suppliers.update',
  quick: 'expenses.view expenses.create payments.create suppliers.view suppliers.create',
  pointage: 'attendance.view attendance.create attendance.update employees.view',
  dashboard: 'dashboard.view payments.view projects.view_financials',
  finance: 'expenses.view expenses.create expenses.update invoices.view invoices.create invoices.update payments.view payments.create projects.view_financials suppliers.view',
  statistics: 'payments.view projects.view_financials',
  payroll: 'employees.view employees.create employees.update employees.manage_salary attendance.view',
  treasury: 'payments.view payments.create',
  materials: 'expenses.view materials.view materials.create materials.update materials.consume materials.transfer materials.adjust_stock',
  clients: 'projects.create projects.update',
  workforce: 'employees.view employees.create employees.update attendance.view',
  spending: 'expenses.view projects.view_financials',
};

export function pagePermissions(pages: Pages): Permission[] {
  const open = PAGES.filter((p) => pages[p] !== undefined);
  const list = open.flatMap((p) => PERMISSIONS[p].split(' '));
  // Every page works with projects in one way or another.
  return [...new Set(open.length ? ['projects.view', ...list] : [])] as Permission[];
}

/** Reads what was stored, ignoring anything that is not a page. */
export function readPages(stored: unknown): Pages | null {
  if (!stored || typeof stored !== 'object') return null;
  return Object.fromEntries(PAGES.flatMap((p) => {
    const amounts = (stored as Record<string, unknown>)[p];
    return typeof amounts === 'boolean' ? [[p, amounts]] : [];
  }));
}

/** Which page an address belongs to, to decide whether its amounts may be seen. */
const ROUTES: [RegExp, Page[]][] = [
  [/^\/finance\/recent/, ['quick']],
  [/^\/finance\/statistics/, ['statistics']],
  [/^\/finance\/spending/, ['spending']],
  [/^\/finance/, ['finance']],
  [/^\/treasury/, ['treasury']],
  [/^\/(overview|dashboard)/, ['dashboard']],
  [/^\/(payroll|ouvriers)/, ['payroll']],
  [/^\/employees/, ['payroll', 'workforce']],
  [/^\/pointage/, ['pointage']],
  [/^\/(categories|suppliers)/, ['categories']],
  [/^\/(materials|material-costs)/, ['materials']],
  [/^\/clients/, ['clients']],
  [/^\/projects/, ['projects']],
];

export function showsAmounts(pages: Pages, path: string): boolean {
  const owners = ROUTES.find(([pattern]) => pattern.test(path))?.[1];
  // An address belonging to no page is shown only to someone who sees amounts everywhere.
  return owners ? owners.some((p) => pages[p] === true) : Object.values(pages).every(Boolean);
}

export const HIDDEN = '•••';
/** The API writes money, and only money, with three decimals. */
const MONEY = /^-?\d+\.\d{3}$/;

export function hideAmounts(value: unknown): unknown {
  if (typeof value === 'string') return MONEY.test(value) ? HIDDEN : value;
  if (Array.isArray(value)) return value.map(hideAmounts);
  if (!value || typeof value !== 'object' || value instanceof Date || value instanceof StreamableFile || Buffer.isBuffer(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideAmounts(v)]));
}

/** Amounts never leave the server for a user who may not see them. */
@Injectable()
export class AmountsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AppRequest>();
    const pages = request.actor?.access.pages;
    const path = request.path.replace(/^\/api\/v1/, '');
    if (!pages || showsAmounts(pages, path)) return next.handle();
    return next.handle().pipe(map(hideAmounts));
  }
}
