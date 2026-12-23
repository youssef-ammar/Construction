import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIONS, MODULES, Permission } from '../src/access/catalog';
import { ROLE_TEMPLATES } from '../src/access/role-templates';

const short: Record<string, string> = { view: 'V', create: 'C', update: 'U', delete: 'D', approve: 'Ap', reject: 'Rj', export: 'Ex', assign: 'As', manage: 'M' };

const rows = MODULES.map((module) => {
  const cells = ROLE_TEMPLATES.map((role) => {
    const held = ACTIONS.filter((a) => role.permissions.includes(`${module}.${a}` as Permission));
    return held.length === ACTIONS.length ? 'all' : held.map((a) => short[a]).join(' ') || '·';
  });
  return `| ${module} | ${cells.join(' | ')} |`;
});
const extras = ['projects.view_financials', 'employees.manage_salary', 'materials.consume', 'materials.transfer', 'materials.adjust_stock'] as const;
rows.push(...extras.map((p) => `| ${p} | ${ROLE_TEMPLATES.map((r) => (r.permissions.includes(p) ? 'yes' : '·')).join(' | ')} |`));

writeFileSync(
  join(__dirname, '../../docs/PERMISSION_MATRIX.md'),
  `# Permission matrix

Generated from \`backend/src/access\` by \`npm run docs:permissions\`; do not edit by hand.

V view, C create, U update, D delete, Ap approve, Rj reject, Ex export, As assign, M manage.
Roles marked (project) are assigned per project and apply only there.

| Module | ${ROLE_TEMPLATES.map((r) => r.name + (r.scope === 'PROJECT' ? ' (project)' : '')).join(' | ')} |
|${'---|'.repeat(ROLE_TEMPLATES.length + 1)}
${rows.join('\n')}
`,
);
