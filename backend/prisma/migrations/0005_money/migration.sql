-- CreateEnum
CREATE TYPE "ExpenseCategory" AS ENUM ('MATERIALS', 'LABOUR', 'EQUIPMENT', 'SUBCONTRACTOR', 'TRANSPORT', 'OTHER');

-- AlterTable
ALTER TABLE "companies" ALTER COLUMN "currency" SET DEFAULT 'TND';

-- AlterTable
ALTER TABLE "projects" ALTER COLUMN "contract_value" SET DATA TYPE DECIMAL(18,3),
ALTER COLUMN "initial_budget" SET DATA TYPE DECIMAL(18,3);

-- AlterTable
ALTER TABLE "project_phases" ALTER COLUMN "budget" SET DATA TYPE DECIMAL(18,3);

-- AlterTable
ALTER TABLE "attachments" ADD COLUMN     "expense_id" UUID;

-- AlterTable
ALTER TABLE "employee_compensations" ADD COLUMN     "daily_rate" DECIMAL(18,3) NOT NULL DEFAULT 0,
ALTER COLUMN "monthly_salary" SET DATA TYPE DECIMAL(18,3),
ALTER COLUMN "hourly_rate" SET DATA TYPE DECIMAL(18,3);

-- AlterTable
ALTER TABLE "attendances" ADD COLUMN     "cost" DECIMAL(18,3),
ADD COLUMN     "cost_rate" DECIMAL(18,6),
ADD COLUMN     "overtime_multiplier" DECIMAL(6,2),
ADD COLUMN     "phase_id" UUID;

-- AlterTable
ALTER TABLE "timesheet_entries" ALTER COLUMN "cost" SET DATA TYPE DECIMAL(18,3);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "phase_id" UUID,
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "payee" TEXT,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expenses_project_id_date_idx" ON "expenses"("project_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_company_id_id_key" ON "expenses"("company_id", "id");

-- CreateIndex
CREATE INDEX "client_payments_project_id_date_idx" ON "client_payments"("project_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "client_payments_company_id_id_key" ON "client_payments"("company_id", "id");

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_company_id_expense_id_fkey" FOREIGN KEY ("company_id", "expense_id") REFERENCES "expenses"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "attendances" ADD CONSTRAINT "attendances_company_id_phase_id_fkey" FOREIGN KEY ("company_id", "phase_id") REFERENCES "project_phases"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_phase_id_fkey" FOREIGN KEY ("company_id", "phase_id") REFERENCES "project_phases"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "client_payments" ADD CONSTRAINT "client_payments_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "client_payments" ADD CONSTRAINT "client_payments_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

