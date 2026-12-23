import { AccessContext, Grants } from './access-context';
import { PERMISSIONS, Permission, isCompanyOnly } from './catalog';
import { ROLE_TEMPLATES } from './role-templates';

const template = (key: string) => ROLE_TEMPLATES.find((r) => r.key === key)!;
const context = (grants: Partial<Grants>) => new AccessContext({ company: [], projects: new Map(), overrides: [], ...grants });
const member = (projectId: string, key: string) => new Map([[projectId, new Set<Permission>(template(key).permissions)]]);

describe('AccessContext', () => {
  it('denies by default', () => {
    expect(PERMISSIONS.some((p) => context({}).can(p))).toBe(false);
  });

  it('keeps project roles inside their project', () => {
    const access = context({ projects: member('A', 'project_manager') });
    expect(access.can('projects.update', 'A')).toBe(true);
    expect(access.can('projects.update', 'B')).toBe(false);
    expect(access.can('projects.update')).toBe(false);
  });

  it('never grants company administration through a project', () => {
    const access = context({ projects: new Map([['A', new Set<Permission>(['users.manage'])]]) });
    expect(access.can('users.manage', 'A')).toBe(false);
  });

  it('lets DENY beat both ALLOW and roles', () => {
    const access = context({
      company: ['expenses.view'],
      overrides: [
        { permission: 'expenses.view', projectId: null, effect: 'ALLOW' },
        { permission: 'expenses.view', projectId: 'B', effect: 'DENY' },
      ],
    });
    expect(access.can('expenses.view', 'A')).toBe(true);
    expect(access.can('expenses.view', 'B')).toBe(false);
    expect(access.holdsEverywhere('expenses.view')).toBe(false);
    expect(access.projectScope('expenses.view')).toEqual({ all: true, except: ['B'] });
  });

  it('limits list scope to assigned projects', () => {
    expect(context({ projects: member('A', 'worker') }).projectScope('projects.view')).toEqual({ all: false, ids: ['A'] });
  });

  it('knows who may administer whom', () => {
    const owner = context({ company: template('company_owner').permissions });
    const manager = context({ company: template('general_manager').permissions });
    const pm = context({ projects: member('A', 'project_manager') });
    expect(owner.covers(manager)).toBe(true);
    expect(manager.covers(owner)).toBe(false);
    expect(pm.covers(context({ projects: member('A', 'worker') }))).toBe(true);
    expect(pm.covers(context({ projects: member('B', 'worker') }))).toBe(false);
  });
});

describe('role templates', () => {
  it('keeps salary access away from site roles', () => {
    for (const key of ['project_manager', 'site_supervisor', 'site_engineer', 'worker', 'client', 'subcontractor']) {
      expect(template(key).permissions).not.toContain('employees.manage_salary');
    }
  });

  it('does not let an accountant approve payments', () => {
    expect(template('accountant').permissions).not.toContain('payments.approve');
  });

  it('lets a project manager hand out every other project role', () => {
    const held = new Set(template('project_manager').permissions);
    for (const role of ROLE_TEMPLATES.filter((r) => r.scope === 'PROJECT')) {
      expect(role.permissions.filter((p) => !held.has(p))).toEqual([]);
    }
  });

  it('keeps company administration out of project roles', () => {
    for (const role of ROLE_TEMPLATES.filter((r) => r.scope === 'PROJECT')) {
      expect(role.permissions.filter(isCompanyOnly)).toEqual([]);
    }
  });
});
