import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { OWNER_ROLE } from '../access/role-templates';
import { hashPassword } from '../modules/auth/passwords';
import { syncSystemRoles } from '../modules/platform/provisioning';

/**
 * Creates the first company and its owner (also platform administrator), then refreshes system
 * roles for every company. There is no default password: set SEED_PASSWORD or one is generated.
 */
async function main(): Promise<void> {
  const db = new PrismaClient({ datasourceUrl: process.env.MIGRATION_DATABASE_URL });
  const email = process.env.SEED_EMAIL?.toLowerCase();
  const generated = !process.env.SEED_PASSWORD;
  const password = process.env.SEED_PASSWORD || `${randomBytes(12).toString('base64url')}a1`;
  if (password.length < 10) throw new Error('SEED_PASSWORD must be at least 10 characters');
  try {
    const passwordHash = await hashPassword(password);
    const created = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass', 'on', true)`;
      let isNew = false;
      if ((await tx.company.count()) === 0) {
        if (!email) throw new Error('SEED_EMAIL is required for the first installation');
        const company = await tx.company.create({
          data: { name: process.env.SEED_COMPANY || 'My Construction Company', currency: process.env.SEED_CURRENCY || 'TND' },
        });
        const user = await tx.user.create({
          data: { companyId: company.id, email, firstName: 'System', lastName: 'Owner', passwordHash, isPlatformAdmin: true },
        });
        const roles = await syncSystemRoles(tx, company.id);
        await tx.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: roles.get(OWNER_ROLE) as string } });
        isNew = true;
      }
      for (const { id } of await tx.company.findMany({ select: { id: true } })) await syncSystemRoles(tx, id);
      return isNew;
    }, { timeout: 60_000 });
    if (!created) console.log('Companies already exist: system roles refreshed, no user created.');
    else console.log(`Created owner ${email}${generated ? `\nGenerated password (shown once): ${password}` : ''}`);
  } finally {
    await db.$disconnect();
  }
}
void main();
