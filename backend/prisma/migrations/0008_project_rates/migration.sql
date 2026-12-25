-- A rate with no project is the worker's usual rate; with a project it applies on that project only.
ALTER TABLE "employee_rates" ADD COLUMN "project_id" UUID;
ALTER TABLE "employee_rates" ADD CONSTRAINT "employee_rates_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "employee_rates_employee_id_effective_from_key";
CREATE UNIQUE INDEX "employee_rates_employee_id_project_id_effective_from_key" ON "employee_rates"("employee_id", "project_id", "effective_from") NULLS NOT DISTINCT;
