# Permission matrix

Generated from `backend/src/access` by `npm run docs:permissions`; do not edit by hand.

V view, C create, U update, D delete, Ap approve, Rj reject, Ex export, As assign, M manage.
Roles marked (project) are assigned per project and apply only there.

| Module | Super Admin | Company Owner | General Manager | Project Manager (project) | Site Supervisor (project) | Site Engineer (project) | Accountant | Procurement Manager | Warehouse Manager | HR Manager | Employee / Worker (project) | Subcontractor (project) | Client (project) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| company | all | all | V C U D Ap Rj Ex As | · | · | · | · | · | · | · | · | · | · |
| departments | all | all | all | · | · | · | · | · | · | V | · | · | · |
| users | all | all | all | · | · | · | · | · | · | V | · | · | · |
| roles | all | all | V | · | · | · | · | · | · | · | · | · | · |
| permissions | all | all | · | · | · | · | · | · | · | · | · | · | · |
| audit | all | all | all | · | · | · | · | · | · | · | · | · | · |
| dashboard | all | all | all | all | V | V | V | V | V | V | V | V | · |
| projects | all | all | all | V C U Ap Rj Ex As | V | V | V | V | V | V | V | V | V |
| tasks | all | all | all | all | V C U As | V C U As | · | · | · | · | V U | V U | · |
| daily_reports | all | all | all | all | V C U Ex | V C U Ex | · | · | · | · | · | · | · |
| employees | all | all | all | V | V | V | · | · | · | all | · | · | · |
| attendance | all | all | all | all | V C U | V C U | · | · | · | all | · | · | · |
| materials | all | all | all | all | V | V | · | V | all | · | · | · | · |
| suppliers | all | all | all | all | · | · | V | all | · | · | · | · | · |
| procurement | all | all | all | all | · | V C | V | all | V | · | · | · | · |
| budgets | all | all | all | all | · | · | V C U Ex | V | · | · | · | · | · |
| expenses | all | all | all | all | · | · | V C U Ex | · | · | · | · | · | · |
| invoices | all | all | all | all | · | · | V C U Ex | · | · | · | · | · | · |
| payments | all | all | all | V | · | · | V C Ex | · | · | · | · | · | · |
| accounts | all | all | all | · | · | · | V C U Ex | · | · | · | · | · | · |
| subcontractors | all | all | all | all | · | · | V | · | · | · | · | V | · |
| equipment | all | all | all | all | V | V | · | · | · | · | · | · | · |
| documents | all | all | all | all | V C | V C U | V | V | · | · | V | V | V |
| reports | all | all | all | all | · | V | V Ex | V | V | V | · | · | V |
| projects.view_financials | yes | yes | yes | yes | · | · | yes | · | · | · | · | · | · |
| employees.manage_salary | yes | yes | yes | · | · | · | · | · | · | yes | · | · | · |
| materials.consume | yes | yes | yes | yes | yes | yes | · | · | yes | · | · | · | · |
| materials.transfer | yes | yes | yes | yes | · | · | · | · | yes | · | · | · | · |
| materials.adjust_stock | yes | yes | yes | · | · | · | · | · | yes | · | · | · | · |
