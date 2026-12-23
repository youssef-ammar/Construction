# Phase 1 report: foundation (2026-12-23)

## 1. Features
- Sign in and out, invitation and password-reset links, password change, rotating refresh tokens, session
  list and revocation, lockout, login history and security events, profile and avatar.
- Company settings, logo, departments; platform administration of companies (multi-tenancy).
- Users: invite, edit, activate or deactivate, roles, per-user and per-project ALLOW/DENY overrides.
- 13 system roles plus custom roles; deny-by-default API; escalation and last-owner protection.
- Project register with status transitions, archiving, members and hidden money fields.
- Append-only audit log. Angular UI in English, French and Arabic (RTL), light and dark.

## 2. Files
All new (the directory was empty): `backend/`, `frontend/`, `deploy/`, `docs/`, `README.md`.

## 3. Database
Migrations `0001_init` (14 tables) and `0002_security` (row-level security, append-only triggers,
check constraints). See the diagram in `ARCHITECTURE.md`.

## 4. API (`/api/v1`)
| Area | Endpoints |
|---|---|
| auth | POST login, refresh, logout, forgot-password, reset-password, change-password; GET, PATCH me; GET, PUT me/avatar; GET sessions, login-history; DELETE sessions/:id |
| users | GET, POST users; GET, PATCH users/:id; POST :id/activate, :id/deactivate, :id/password-link; DELETE :id/sessions; PUT :id/roles; GET, PUT :id/overrides |
| roles | GET permissions; GET, POST roles; PATCH, DELETE roles/:id |
| company | GET, PATCH company; GET, PUT company/logo; GET, POST departments; PATCH, DELETE departments/:id |
| projects | GET, POST projects; GET, PATCH :id; POST :id/archive, :id/restore; GET, POST :id/members; GET :id/member-options; DELETE :id/members/:memberId |
| audit | GET audit-logs, security-events |
| platform | GET, POST platform/companies; POST :id/suspend, :id/activate |
| health | GET health |

## 5. Tests run and results
| Suite | Result |
|---|---|
| Backend type check | clean |
| Backend unit (10) and API (31) tests on PostgreSQL 17 | 41 passed |
| Frontend component and unit tests | 5 passed |
| Browser flows in Chrome against the real API | 3 passed |
| Production builds, backend and frontend | succeed |
| `docker compose config` | valid |

Of the brief's nine critical scenarios, 1 and 2 are tested end to end. 3 (salary) and 4 (payment
approval) are tested only at the role-definition level because that data does not exist yet. 5 to 9
belong to later phases.

## 6. Known limitations
- **Docker images and the compose stack have never been built or run**, and backup and restore have never
  been executed: the Docker daemon was not accessible on this machine.
- SMTP delivery is untested; only the development outbox was exercised.
- Not covered by browser tests (API covered): profile actions, overrides dialog, creating or editing
  roles, company and department editing, company creation, forgot-password screen.
- Arabic and French wording has not been reviewed by a native speaker. Server validation details and
  role names are shown in English.
- Pickers load at most 100 projects or all active users; searchable pickers are needed for large companies.
- Rate limits are held in memory, so they apply per API instance.
- Files are on local disk; no object storage yet. Replaced images are deleted.
- No TLS proxy is included.
- `npm audit`: 3 high findings in `deepmerge-ts`, inside the Prisma CLI's config loader (it merges only
  this repository's own configuration). The fix requires Prisma 8, a major upgrade.

## 7. Remaining
Everything in Phases 2 to 6 of the roadmap, including the dashboard, project phases and milestones,
tasks, daily reports, employees, finance, approvals, procurement, inventory, documents, reports,
notifications and offline support.

## 8. Recommended next phase
Phase 2, in this order: project phases and milestones; tasks (list and Kanban, then calendar and Gantt);
employees and attendance; daily reports with single-step approval; dashboard from real records.

Decisions worth confirming first: the assumptions in `ARCHITECTURE.md` section 11, the role definitions
in `PERMISSION_MATRIX.md`, the default currency and timezone, and whether progress is measured by phase
weights with approved quantities.
