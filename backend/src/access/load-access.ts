import type { Tx } from '../common/database/database';
import { AccessContext } from './access-context';
import { Permission, isCompanyOnly, isPermission } from './catalog';
import { pagePermissions, readPages } from './pages';
import { OWNER_ROLE } from './role-templates';

export async function loadAccess(tx: Tx, userId: string): Promise<AccessContext> {
  const include = { role: { include: { permissions: true } } } as const;
  const [user, userRoles, memberships, overrides] = await Promise.all([
    tx.user.findUnique({ where: { id: userId }, select: { pages: true } }),
    tx.userRole.findMany({ where: { userId }, include }),
    tx.projectMember.findMany({ where: { userId }, include }),
    tx.permissionOverride.findMany({ where: { userId } }),
  ]);
  const codes = (list: { permission: string }[]): Permission[] => list.map((p) => p.permission).filter(isPermission);

  // Pages replace every role. An owner is never restricted.
  const pages = userRoles.some((r) => r.role.key === OWNER_ROLE) ? null : readPages(user?.pages);
  if (pages) return new AccessContext({ company: pagePermissions(pages), projects: new Map(), overrides: [], pages });

  const projects = new Map<string, Set<Permission>>();
  for (const m of memberships) {
    const set = projects.get(m.projectId) ?? new Set<Permission>();
    codes(m.role.permissions).filter((p) => !isCompanyOnly(p)).forEach((p) => set.add(p));
    projects.set(m.projectId, set);
  }
  return new AccessContext({
    company: userRoles.flatMap((r) => codes(r.role.permissions)),
    projects,
    overrides: overrides.flatMap((o) =>
      isPermission(o.permission) ? [{ permission: o.permission, projectId: o.projectId, effect: o.effect }] : [],
    ),
  });
}
