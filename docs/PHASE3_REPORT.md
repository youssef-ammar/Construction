# Phase 3 report: following your money (2026-12-23)

## 1. What you can do
- Each project has a **Money** tab: budget, spent, left, received from the client, what the client still
  owes, and spending by type, month and phase.
- Add expenses with a type, who you paid, a phase and a receipt photo or PDF. Add money received.
- Cancel a wrong entry with a reason; it stays visible and stops counting.
- Workers' cost is calculated from daily attendance and their daily (or hourly) rate. **All present**
  marks a whole crew at once.
- The dashboard starts with one table of budget, spent and received for every project.
- Amounts are in TND with three decimals. No TVA.

## 2. Files
New: `backend/src/modules/money/`, `backend/src/modules/hr/costing.ts`, `frontend/src/app/features/money.ts`,
`frontend/e2e/spending.spec.ts`. Changed: attendance, pay, dashboard, projects, translations, tests, docs.

## 3. Database
`0005_money`: new tables `expenses` and `client_payments`, cost columns on attendance, daily rate on pay,
money columns widened to three decimals, TND as default. `0006_money_security`: row-level security and
checks. Nothing is dropped.

## 4. API (`/api/v1/projects/:id`)
GET money; GET, POST expenses; PATCH expenses/:id; POST expenses/:id/cancel; POST, GET receipts;
GET, POST payments; POST payments/:id/cancel. Removed: `labour-costs`.

## 5. Tests and results
Backend 70 passed, frontend 8 passed, browser flows 7 passed; type check and builds clean.

## 6. Limits
- Projects created before this change keep their old currency.
- Days already recorded are priced when you save the worker's pay. Timesheet costs from Phase 2 are no
  longer counted.
- Cancelled money received and expenses cannot be restored; enter them again.
- No Excel or PDF export of expenses yet.
- A receipt is added after saving the expense, not in the same form.
- Docker images have still never been built or run, and backups never restored.
- Arabic and French wording is not reviewed by a native speaker.

## 7. Remaining
Excel/PDF export, notifications, offline use on site, and putting it on a server.

## 8. Recommended next
Put it on a server with backups tested, then use it on one real project and adjust.
