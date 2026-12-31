import type { Pages } from './pages';
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
export interface PermissionSummary { company: string[]; projects: Record<string, string[]>; any: string[] }
export interface Me {
  id: string; email: string; firstName: string; lastName: string; phone: string | null; language: string;
  hasAvatar: boolean; isPlatformAdmin: boolean;
  company: { id: string; name: string; currency: string; hasLogo: boolean };
  roles: string[]; permissions: PermissionSummary; isOwner?: boolean;
  /** Set when the owner gave the user pages. */
  pages?: Pages | null;
}
export interface OwnCompany { id: string; name: string; currency: string; current: boolean }
export interface Session { id: string; ip: string | null; userAgent: string | null; createdAt: string; lastUsedAt: string; current: boolean }
export interface SecurityEvent { id: string; type: string; email?: string | null; userName?: string | null; ip: string | null; userAgent: string | null; createdAt: string }
export interface AuditEntry { id: string; action: string; entityType: string; entityId: string | null; actorName: string | null; before: unknown; after: unknown; ip: string | null; createdAt: string }
export interface Ref { id: string; name: string }
export interface User {
  restricted?: boolean;
  id: string; email: string; firstName: string; lastName: string; phone: string | null; language: string;
  status: 'ACTIVE' | 'DISABLED'; department: Ref | null; roles: (Ref & { key: string })[]; lastLoginAt: string | null;
}
export interface Role {
  id: string; key: string; name: string; description: string | null; scope: 'COMPANY' | 'PROJECT';
  isSystem: boolean; permissions: string[]; assignments: number;
}
export interface Catalog { modules: string[]; actions: string[]; permissions: string[] }
export interface Override { permission: string; effect: 'ALLOW' | 'DENY'; projectId: string | null }
export interface Company {
  id: string; name: string; address: string | null; phone: string | null; email: string | null; taxId: string | null;
  currency: string; timezone: string; language: string; fiscalYearStartMonth: number; defaultTaxRate: number; hasLogo: boolean;
}
export interface Department { id: string; name: string; users: number }
export const PROJECT_STATUSES = ['PLANNING', 'PENDING_APPROVAL', 'ACTIVE', 'ON_HOLD', 'DELAYED', 'COMPLETED', 'CANCELLED'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export interface Project {
  id: string; reference: string; name: string; description: string | null; location: string | null; status: ProjectStatus;
  manager: Ref | null; startDate: string | null; expectedEndDate: string | null; currency: string; archived: boolean;
  supervisor: Ref | null; client: Ref | null; projectType: string | null;
  contractValue?: string; initialBudget?: string;
}
export interface Member { id: string; userId: string; name: string; email: string; roleId: string; roleName: string }
export interface MemberOptions { users: (Ref & { email: string })[]; roles: Ref[] }
export interface PlatformCompany { id: string; name: string; currency: string; status: 'ACTIVE' | 'SUSPENDED'; users: number; createdAt: string }
