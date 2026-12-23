# Phase 2 report: core operations (2026-12-23)

## 1. Features implemented
- **Projects:** clients, supervisor, type, sites; weighted phases with budgets; progress claims that
  someone else approves; milestones; labour cost by phase and task.
- **Tasks:** assignees, priority, dates, dependencies, comments, files, history; list, drag-and-drop
  board, calendar and Gantt views with search and filters.
- **Daily reports:** site, weather, workforce, work, quantities and materials, delays, problems, safety,
  files, optional GPS; draft, submit, approve or reject with a reason; print view for PDF.
- **Workforce:** employee records, certifications, documents, restricted pay, teams, project assignment,
  attendance, check-in and check-out, leave, weekly timesheets with approval.
- **Dashboard and approvals:** figures computed from records the user may see, two charts, one queue of
  items waiting for a decision.
- All new screens in English, French and Arabic (RTL), light and dark.

## 2. Files
- Backend: `src/modules/{planning,tasks,daily-reports,hr,dashboard}`, `src/common/{dates,lookups,attachments}.ts`,
  changes to the access guard, storage and projects module, two test files.
- Frontend: `features/{dashboard,plan,tasks,reports,site-team,workforce,time}.ts`, `core/operations.ts`,
  `shared/{data,bar-chart}.ts`, changes to projects, routes, navigation, styles and translations,
  `e2e/operations.spec.ts`.
- Deployment: nginx upload limit raised to 26 MB.

## 3. Database changes
`0003_operations` adds 22 tables and new project columns (client, type, supervisor, actual end date).
`0004_operations_security` adds row-level security, check constraints and one report per project, date
and site. Neither drops anything.

## 4. API endpoints (`/api/v1`)
| Area | Endpoints |
|---|---|
| clients | GET, POST clients; PATCH clients/:id |
| plan | GET projects/:id/plan; POST, PATCH sites; POST, PATCH, DELETE phases; POST phases/:id/measurements; POST measurements/:id/decision; POST, PATCH milestones; POST milestones/:id/state |
| tasks | GET me/tasks; GET task-options; GET, POST projects/:id/tasks; GET, PATCH :taskId; POST :taskId/state, /comments, /attachments; GET attachments |
| reports | GET, POST projects/:id/reports; GET, PATCH :id; GET :id/export; POST :id/submit, /decision, /attachments; GET attachments |
| employees | GET, POST employees; GET, PATCH :id; GET employee-user-options; GET, PUT compensation; POST, DELETE certifications; POST, GET attachments |
| teams and staffing | GET, POST teams; PATCH, DELETE teams/:id; GET, POST, DELETE projects/:id/employees; GET employee-options |
| time | GET, PUT projects/:id/attendance; GET labour-costs; GET me/work; POST me/check-in, me/check-out; PUT me/timesheet; GET timesheets; POST timesheets/:id/submit, /decision; GET, POST leave-requests; POST :id/decision, /cancel |
| overview | GET dashboard, approvals |

## 5. Tests run and results
| Suite | Result |
|---|---|
| Backend type check | clean |
| Backend unit and API tests on PostgreSQL 17 | 67 passed (41 from Phase 1) |
| Frontend component and unit tests | 8 passed (5 from Phase 1) |
| Browser flows in Chrome against the real API | 6 passed (3 from Phase 1) |
| Production builds, backend and frontend | succeed |
| `docker compose config` with placeholder values | valid |

Screenshots from the browser run were reviewed by eye (desktop, phone, Arabic dark).

## 6. Known limitations
**Missing from the brief's project and HR scope**
- A project has no activity history view of its own; the company audit log and each task's and report's
  history exist.
- Teams attach to a project, not to a phase.
- Leave for another employee can be entered through the API only.
- Comments and attachments cannot be deleted.
- No offline capture or notifications (Phase 5). No financial figures beyond budgets and labour cost
  (Phase 3). Materials in reports are free text until inventory exists (Phase 4).

**Behaviour to know**
- Pickers offer at most 100 people or projects.
- Clients, teams and a project's tasks load in full, without paging.
- A timesheet approved for someone with no pay set records hours with no cost, and it is not recalculated.
- Audit actions show as codes (for example `daily_reports.approve`).
- A save on the timesheet screen replaces the whole week.

**Not verified**
- Docker images and the compose stack have never been built or run, so the upload limit, backup and
  restore are untested there.
- SMTP delivery is untested.
- GPS capture and the browser's print-to-PDF dialog were not exercised.
- Not covered by browser tests: client and team screens, employee certifications and documents,
  rejection dialogs, task files.
- Arabic and French wording has not been reviewed by a native speaker.
- Uploaded files are checked by type, not scanned for malware.
- `npm audit`: still 3 high findings in `deepmerge-ts` inside the Prisma CLI (needs Prisma 8); frontend 0.

## 7. Remaining
Phases 3 to 6 of the roadmap, and the items under "Missing" above.

## 8. Recommended next phase
Phase 3, finance and approvals, in this order: the configurable approval engine (moving Phase 2's
approvals onto it), budgets and revisions, expenses, customer invoices and payments, accounts.

Decisions needed first: approval steps and amount limits per document type; currencies and where exchange
rates come from; tax or VAT rules and invoice numbering; whether approved labour cost counts as project
expense.
