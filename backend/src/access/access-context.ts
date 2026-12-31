import type { Pages } from './pages';
import { PERMISSIONS, Permission, isCompanyOnly } from './catalog';

export interface Override {
  permission: Permission;
  projectId: string | null;
  effect: 'ALLOW' | 'DENY';
}

export interface Grants {
  company: Iterable<Permission>;
  projects: ReadonlyMap<string, ReadonlySet<Permission>>;
  overrides: readonly Override[];
  /** Set when the user was given pages instead of roles. */
  pages?: Pages | null;
}

export type ProjectScope = { all: true; except: string[] } | { all: false; ids: string[] };

/** Effective permissions of one user. Pure, so every rule is unit-testable. */
export class AccessContext {
  private readonly company: ReadonlySet<Permission>;

  readonly pages: Pages | null;

  constructor(private readonly grants: Grants) {
    this.pages = grants.pages ?? null;
    this.company = new Set(grants.company);
  }

  /**
   * Order: DENY, ALLOW, company role, project role, deny.
   * Without a projectId only company-wide grants count.
   */
  can(permission: Permission, projectId?: string): boolean {
    const scoped = projectId && !isCompanyOnly(permission) ? projectId : null;
    const matching = this.grants.overrides.filter(
      (o) => o.permission === permission && (o.projectId === null || o.projectId === scoped),
    );
    if (matching.some((o) => o.effect === 'DENY')) return false;
    if (matching.some((o) => o.effect === 'ALLOW')) return true;
    if (this.company.has(permission)) return true;
    return scoped !== null && (this.grants.projects.get(scoped)?.has(permission) ?? false);
  }

  /** Projects where the permission applies, for filtering lists. */
  projectScope(permission: Permission): ProjectScope {
    if (this.can(permission)) {
      const except = this.grants.overrides
        .filter((o) => o.permission === permission && o.effect === 'DENY' && o.projectId !== null)
        .map((o) => o.projectId as string);
      return { all: true, except };
    }
    return { all: false, ids: [...this.knownProjects()].filter((id) => this.can(permission, id)) };
  }

  /** Company-wide with no project carved out: the bar for handing a permission to someone company-wide. */
  holdsEverywhere(permission: Permission): boolean {
    return this.can(permission) && !this.grants.overrides.some((o) => o.permission === permission && o.effect === 'DENY');
  }

  /** True when this user holds everything `other` holds, so may administer them. */
  covers(other: AccessContext): boolean {
    for (const permission of PERMISSIONS) {
      if (other.can(permission) && !this.can(permission)) return false;
      for (const id of other.knownProjects()) {
        if (other.can(permission, id) && !this.can(permission, id)) return false;
      }
    }
    return true;
  }

  summary(): { company: Permission[]; projects: Record<string, Permission[]>; any: Permission[] } {
    const company = PERMISSIONS.filter((p) => this.can(p));
    const projects: Record<string, Permission[]> = {};
    for (const id of this.knownProjects()) projects[id] = PERMISSIONS.filter((p) => this.can(p, id));
    return { company, projects, any: [...new Set([...company, ...Object.values(projects).flat()])] };
  }

  private knownProjects(): Set<string> {
    const ids = new Set(this.grants.projects.keys());
    for (const o of this.grants.overrides) if (o.projectId) ids.add(o.projectId);
    return ids;
  }
}
