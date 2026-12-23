import type { Tx } from '../common/database/database';
import { AccessContext } from './access-context';
import { Permission, isCompanyOnly, isPermission } from './catalog';

export async function loadAccess(tx: Tx, userId: string): Promise<AccessContext> {
  const include = { role: { include: { permissions: true } } } as const;
  const [userRoles, memberships, overrides] = await Promise.all([
    tx.userRole.findMany({ where: { userId }, include }),
    tx.projectMember.findMany({ where: { userId }, include }),
    tx.permissionOverride.findMany({ where: { userId } }),
  ]);
  const codes = (list: { permission: string }[]): Permission[] => list.map((p) => p.permission).filter(isPermission);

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
