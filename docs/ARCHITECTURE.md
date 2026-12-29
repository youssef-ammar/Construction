# Construction ERP: Architecture

## 1. Repository audit (2026-12-23)
The project directory was empty: no frontend, backend, database, deployment configuration or reusable
components. This is a greenfield build. The `CLAUDE.md` in the parent directory describes an unrelated
travel back-office and is not applied here.

Host: Debian, Docker installed but the daemon is not accessible to the current user, no system
PostgreSQL. Development and tests therefore use the `embedded-postgres` package (a real PostgreSQL 17).

## 2. Stack
| Layer | Choice | Reason |
|---|---|---|
| Frontend | Angular 21 (LTS), Material, Tailwind 4, ngx-translate | Supported release line |
| Backend | NestJS 11, TypeScript strict | Modules, guards and DI map onto the domain |
| ORM | Prisma 6 | Typed queries, SQL migrations that can be hand-extended |
| Database | PostgreSQL 17 | Row-level security, numeric types, constraints |
| Runtime | Node 24 LTS | |

A **modular monolith**: one API, one database. Redis and a job queue arrive with Phase 7
(notifications, scheduled reminders); nothing earlier needs them.

## 3. Layout
```
backend/src/
  common/      config, database (tenant context), errors, pagination, audit, storage, mail
  access/      permission catalog, role templates, resolution engine, guard
  modules/     auth, company, users, roles, projects, audit, platform
  (later)      tasks, daily-reports, hr, finance, procurement, inventory, subcontractors,
               equipment, documents, approvals, reports, notifications
frontend/src/app/
  core/        auth, API client, interceptors, guards, i18n, theme
  shared/      reusable UI pieces
  features/    one lazy-loaded folder per module
```

## 4. Multi-tenancy
Every business table carries `company_id`. Isolation is enforced three times:
1. **Row-level security** (`FORCE ROW LEVEL SECURITY`). The API connects as `erp_app`, which is neither
   superuser nor table owner. Each unit of work is a transaction that sets `app.company_id`.
   With no setting, queries return nothing.
2. **Composite foreign keys** `(company_id, x_id)`, so a row cannot reference another tenant's row.
3. **Application checks** (permission engine).

A bypass context (`app.bypass`) is used only by code that must look across tenants: login, token
refresh, password reset, platform administration and seeding. Every use goes through `Database.system()`,
so it can be found with one search.

## 5. Authentication
- Passwords: argon2id. Lockout for 15 minutes after 5 failures, plus per-IP rate limits.
- Access token: JWT, 15 minutes, held in browser memory only.
- Refresh token: random 256 bits, stored hashed, `HttpOnly; SameSite=Strict` cookie, rotated on every use.
  Reusing a spent token revokes the whole session.
- Every request re-checks session, user and company status, so deactivation is immediate.
- Password reset: single-use hashed token, 30 minutes, same response whether or not the email exists.

## 6. Authorization
Permissions are `module.action` codes (see `PERMISSION_MATRIX.md`). Deny by default: a route with no
access declaration is rejected.

Grants come from:
- **Company roles** (apply to every project).
- **Project roles** via project membership (apply only inside that project; company-level permissions
  such as `users.*` are ignored even if the role contains them).
- **User overrides**, `ALLOW` or `DENY`, company-wide or for one project.

Resolution order: matching DENY, then matching ALLOW, then company role, then project role, else deny.

Anti-escalation: nobody can grant a permission they do not hold, manage a user who holds more than they
do, or change their own roles and overrides. The last active Company Owner cannot be removed.

Field-level access: project money fields are omitted from responses without `projects.view_financials`.
Salary figures follow the same rule with `employees.manage_salary` and live in their own table.

Record-level rules added in Phase 2:
- **Tasks:** `tasks.assign` or `tasks.manage` sees every task of the project; otherwise only assigned ones.
- **Attendance, leave, timesheets:** own records, plus people assigned to projects where the caller holds
  `attendance.view`. Lists apply this in the database, so totals and pages do not leak.
- **Separation of duties:** nobody approves their own progress measurement, task, daily report, leave or
  timesheet, and nobody can change their own user-to-employee link. A timesheet needs an approver with
  `attendance.approve` on every project in it.
- **Concurrency:** tasks and daily reports carry a `version`; a stale write gets `VERSION_CONFLICT`.
  Decisions update only rows still pending, so a request cannot be decided twice.

## 7. Database
### 7.1 Implemented (Phase 1)
```mermaid
erDiagram
  companies ||--o{ departments : has
  companies ||--o{ users : has
  companies ||--o{ roles : has
  companies ||--o{ projects : has
  departments |o--o{ users : groups
  users ||--o{ sessions : opens
  sessions ||--o{ refresh_tokens : rotates
  users ||--o{ password_reset_tokens : requests
  users ||--o{ user_roles : holds
  roles ||--o{ user_roles : ""
  roles ||--o{ role_permissions : contains
  projects ||--o{ project_members : has
  users ||--o{ project_members : ""
  roles ||--o{ project_members : ""
  users ||--o{ permission_overrides : has
  projects |o--o{ permission_overrides : scopes
  companies ||--o{ audit_logs : records
  companies |o--o{ security_events : records
```
`audit_logs` is append-only (trigger plus revoked privileges).

### 7.2 Implemented (Phase 2)
Migrations `0003_operations` (22 tables) and `0004_operations_security` (row-level security, constraints).
```mermaid
erDiagram
  clients |o--o{ projects : commissions
  projects ||--o{ sites : has
  projects ||--o{ project_phases : has
  project_phases ||--o{ phase_measurements : "progress claims"
  projects ||--o{ milestones : has
  projects ||--o{ tasks : has
  project_phases |o--o{ tasks : groups
  tasks ||--o{ task_assignees : ""
  tasks ||--o{ task_dependencies : waits_for
  tasks ||--o{ task_comments : ""
  projects ||--o{ daily_reports : has
  sites |o--o{ daily_reports : ""
  daily_reports ||--o{ report_lines : ""
  users |o--o| employees : "may be"
  employees ||--o| employee_compensation : ""
  employees ||--o{ certifications : ""
  employees ||--o{ team_members : ""
  teams ||--o{ team_members : ""
  projects ||--o{ project_assignments : ""
  employees ||--o{ project_assignments : ""
  employees ||--o{ attendance : ""
  employees ||--o{ leave_requests : ""
  employees ||--o{ timesheets : ""
  timesheets ||--o{ timesheet_entries : ""
```
`attachments` holds files of tasks, daily reports and employees.

### 7.3 Planned
| Phase | Tables |
|---|---|
| 3 | approval_workflows, approval_steps, approval_requests, approval_actions, budgets, budget_revisions, budget_lines, cost_categories, expenses, customer_contracts, customer_invoices, payments, payment_allocations, cash_accounts, account_transactions, exchange_rates |
| 4 | suppliers, materials, units, warehouses, stock_balances, stock_movements, reservations, purchase_requests, purchase_orders, goods_receipts, supplier_invoices, commitments, subcontracts, subcontract_progress, equipment, maintenance_records |

Money rules for Phase 3: `numeric(18,2)` amounts, `numeric(18,8)` rates, currency plus rate stored on
each transaction and never recalculated; corrections are reversing entries, not edits or deletes.

## 8. API
Base `/api/v1`, OpenAPI at `/api/docs` (outside production). Lists take `page`, `pageSize` (max 100),
`search`, `sort`, `order` and return `{ items, total, page, pageSize }`. Errors:
`{ statusCode, code, message, details?, requestId }`. Exceptions, returned whole because a screen needs
all of them or they stay small: tasks of a project, clients, teams, project employees and pickers.

| Phase | Resources |
|---|---|
| 1 | `/auth`, `/users`, `/roles`, `/permissions`, `/company`, `/departments`, `/projects` (register and members), `/audit-logs`, `/security-events`, `/platform/companies`, `/health` |
| 2 | `/clients`, `/projects/:id/{plan,sites,phases,measurements,milestones,tasks,reports,employees,attendance,labour-costs}`, `/employees`, `/teams`, `/me/{tasks,work,check-in,check-out,timesheet}`, `/timesheets`, `/leave-requests`, `/dashboard`, `/approvals` |
| 3 | `/approvals`, `/approval-workflows`, `/budgets`, `/expenses`, `/invoices`, `/payments`, `/accounts`, `/exchange-rates` |
| 4 | `/suppliers`, `/purchase-requests`, `/purchase-orders`, `/receipts`, `/supplier-invoices`, `/materials`, `/warehouses`, `/stock-movements`, `/subcontracts`, `/equipment` |
| 5 | `/documents`, `/reports`, `/notifications`, `/sync` |

## 9. Money (Phase 3)
The owner's goal (2026-12-23): follow each project and see where the money goes. No tax, invoices or
approval engine. One currency, TND, stored as `numeric(18,3)`.

- `expenses` (type, amount, who was paid, phase, receipt files) and `client_payments`. The application
  role cannot delete them; a mistake is cancelled with a reason and stays visible. Edits are audited.
- **Workers' cost comes from attendance only.** Each row keeps the hourly rate it was first priced at
  (daily rate / 8, or the hourly rate). Days recorded before a rate is known are priced when pay is set,
  and reported as uncounted until then. Timesheets record hours and carry no money.
- Spent = expenses not cancelled + priced attendance. Remaining = initial budget - spent.

### 9.1 Contract work
`work_items` lists what is sold on a project: contract lines, or supplements agreed at any time. A price is fixed or
quantity x unit price; `executed` is a percentage or a quantity. Payments may name a work (`payments.work_item_id`).
Done and paid, done and unpaid, and not done are always computed (`works/cases.ts`), never stored; money paid ahead of
the work is shown apart so the parts add up to the total. A project with contract work takes "still to receive" from
it instead of from client invoices. Company money shows money in and out for each project.

### 9.2 Several companies, one person
Each company holds its own account for the person, linked by `users.primary_user_id` to the one they sign in with.
Switching ends the session and opens one for the linked account, so row-level security, roles and audit are unchanged.
Emails are unique among sign-in accounts only. The password belongs to the sign-in account; name, phone and language
follow the person. Only platform administrators can add a company to themselves.

### 9.3 Dashboard
`/dashboard/overview` (needs `payments.view`) gives money in and out between two dates, by project and by kind: suppliers
(`MATERIALS`), subcontractors (with the `service` they were hired for), employees (wages) and the rest. Its urgent list
is always as of today: a coming shortfall, wages due, late bills, work done but unpaid, then what is due within a week.
Pay is entered and shown by the hour; it is stored as a rate for a day of eight hours.

### 9.4 Suppliers
`suppliers` lists material suppliers and subcontractors. An expense of those kinds names one (`expenses.supplier_id`);
`payee` keeps a copy of the name and follows a rename. Totals per supplier are computed from live expenses on the
projects the caller may see. Removing someone with expenses only hides them from the choices.

## 10. Roadmap
1. Foundation (done). 2. Core operations (done). 3. Money tracking (done).
4. To decide with the owner: notifications, offline daily reports, exports, documents.
5. Hardening: security review, restore drill, deployment verification.

The brief's procurement, inventory, invoicing, tax, approval engine and subcontract modules are dropped or
deferred unless the owner asks for them.

## 11. Assumptions
1. One account per email address across the platform.
2. "Super Admin" is a platform operator flag: it manages tenants and gets no access to other tenants' data.
3. No public sign-up. Administrators create users, who set their own password from a one-time link.
4. System roles are read-only; administrators create custom roles.
5. Phase 1 includes a minimal project register because project-level authorization cannot exist or be
   tested without projects. Phases, milestones and documents are not in it.
6. Files are stored on local disk behind a `StorageService`; an S3 driver comes with document management.
7. Overall progress is the average of approved phase progress weighted by phase weight. Task progress
   does not feed it.
8. A project is "delayed" when marked so, or unfinished past its expected end date.
9. "Approved budgets" on the dashboard sums initial budgets of projects past approval. There are no
   separate budget revisions: editing the project budget changes it, with an audit entry.
10. A standard day is 8 hours; time beyond it at check-out counts as overtime.
11. Workers' cost is frozen at the rate first applied to the day (section 9).
12. Money totals need `projects.view_financials`. Where only one person worked, a total reveals their rate.
13. One daily report per project, date and site. A date one day ahead of the company timezone is accepted.
14. PDF export is the browser's "Save as PDF" on a print view, which shapes Arabic correctly.
15. Offline capture is Phase 5; the server already accepts a client key that prevents duplicate reports.
