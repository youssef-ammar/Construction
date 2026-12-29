-- The data steps below must see every company.
SELECT set_config('app.bypass', 'on', true);

-- CreateEnum
CREATE TYPE "PaymentDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "IncomeCategory" AS ENUM ('CLIENT', 'ADVANCE', 'EXTRA', 'OTHER_REVENUE', 'FINANCING');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'TRANSFER', 'CHEQUE', 'TRAITE', 'CARD', 'OTHER');

-- AlterTable
ALTER TABLE "attachments" ADD COLUMN     "invoice_id" UUID,
ADD COLUMN     "payment_id" UUID;

-- AlterTable
ALTER TABLE "expenses" ADD COLUMN     "due_date" DATE,
ADD COLUMN     "number" TEXT,
ALTER COLUMN "project_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "money_dues" ADD COLUMN     "expense_id" UUID,
ADD COLUMN     "invoice_id" UUID;

-- CreateTable
CREATE TABLE "client_invoices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "project_id" UUID,
    "party" TEXT NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "due_date" DATE,
    "amount" DECIMAL(18,3) NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "direction" "PaymentDirection" NOT NULL,
    "category" "IncomeCategory",
    "method" "PaymentMethod",
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "party" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "project_id" UUID,
    "expense_id" UUID,
    "invoice_id" UUID,
    "employee_id" UUID,
    "due_id" UUID,
    "initial" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "client_invoices_project_id_date_idx" ON "client_invoices"("project_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "client_invoices_company_id_id_key" ON "client_invoices"("company_id", "id");

-- CreateIndex
CREATE INDEX "payments_project_id_date_idx" ON "payments"("project_id", "date");

-- CreateIndex
CREATE INDEX "payments_expense_id_idx" ON "payments"("expense_id");

-- CreateIndex
CREATE INDEX "payments_invoice_id_idx" ON "payments"("invoice_id");

-- CreateIndex
CREATE INDEX "payments_employee_id_idx" ON "payments"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_company_id_id_key" ON "payments"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "money_dues_company_id_id_key" ON "money_dues"("company_id", "id");

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_company_id_payment_id_fkey" FOREIGN KEY ("company_id", "payment_id") REFERENCES "payments"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_company_id_invoice_id_fkey" FOREIGN KEY ("company_id", "invoice_id") REFERENCES "client_invoices"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "money_dues" ADD CONSTRAINT "money_dues_company_id_expense_id_fkey" FOREIGN KEY ("company_id", "expense_id") REFERENCES "expenses"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "money_dues" ADD CONSTRAINT "money_dues_company_id_invoice_id_fkey" FOREIGN KEY ("company_id", "invoice_id") REFERENCES "client_invoices"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "client_invoices" ADD CONSTRAINT "client_invoices_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "client_invoices" ADD CONSTRAINT "client_invoices_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_expense_id_fkey" FOREIGN KEY ("company_id", "expense_id") REFERENCES "expenses"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_invoice_id_fkey" FOREIGN KEY ("company_id", "invoice_id") REFERENCES "client_invoices"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_due_id_fkey" FOREIGN KEY ("company_id", "due_id") REFERENCES "money_dues"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


ALTER TABLE payments ADD CONSTRAINT payment_positive CHECK (amount > 0);
ALTER TABLE payments ADD CONSTRAINT payment_one_target CHECK (num_nonnulls(expense_id, invoice_id, employee_id) <= 1);
ALTER TABLE payments ADD CONSTRAINT payment_direction CHECK (
  (expense_id IS NULL OR direction = 'OUT') AND (employee_id IS NULL OR direction = 'OUT') AND (invoice_id IS NULL OR direction = 'IN'));
ALTER TABLE client_invoices ADD CONSTRAINT invoice_positive CHECK (amount > 0);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payments','client_invoices']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_bypass() OR company_id = app_company_id())
      WITH CHECK (app_bypass() OR company_id = app_company_id())', t);
  END LOOP;
END $$;

-- Existing money moves into the single record. client_payments and wage_payments are kept, unused.
INSERT INTO payments (id, company_id, direction, category, date, amount, note, project_id, created_by_id, voided_at, void_reason, created_at)
  SELECT id, company_id, 'IN', 'CLIENT', date, amount, note, project_id, created_by_id, voided_at, void_reason, created_at FROM client_payments;
INSERT INTO payments (id, company_id, direction, date, amount, note, employee_id, created_by_id, voided_at, void_reason, created_at)
  SELECT id, company_id, 'OUT', date, amount, note, employee_id, created_by_id, voided_at, void_reason, created_at FROM wage_payments;
-- Until now an expense meant money already spent, so each one counts as paid in full on its date.
INSERT INTO payments (company_id, direction, date, amount, party, project_id, expense_id, initial, created_by_id, created_at)
  SELECT company_id, 'OUT', date, amount, payee, project_id, id, true, created_by_id, created_at FROM expenses WHERE voided_at IS NULL;
INSERT INTO payments (company_id, direction, method, date, amount, party, reference, note, due_id, created_by_id, created_at)
  SELECT company_id, CASE direction WHEN 'PAY' THEN 'OUT' ELSE 'IN' END::"PaymentDirection",
    CASE kind WHEN 'CHEQUE' THEN 'CHEQUE' WHEN 'TRAITE' THEN 'TRAITE' ELSE 'OTHER' END::"PaymentMethod",
    settled_on, amount, party, number, note, id, created_by_id, settled_at
  FROM money_dues WHERE settled_on IS NOT NULL AND voided_at IS NULL;

SELECT set_config('app.bypass', '', true);
