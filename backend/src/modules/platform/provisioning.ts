import { ROLE_TEMPLATES } from '../../access/role-templates';
import type { Tx } from '../../common/database/database';

/** Creates or refreshes a company's system roles from the templates. Safe to run repeatedly. */
export async function syncSystemRoles(tx: Tx, companyId: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const template of ROLE_TEMPLATES) {
    const data = { name: template.name, scope: template.scope, isSystem: true };
    const role = await tx.role.upsert({
      where: { companyId_key: { companyId, key: template.key } },
      create: { ...data, companyId, key: template.key },
      update: data,
    });
    await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
    await tx.rolePermission.createMany({ data: template.permissions.map((permission) => ({ companyId, roleId: role.id, permission })) });
    ids.set(template.key, role.id);
  }
  return ids;
}
