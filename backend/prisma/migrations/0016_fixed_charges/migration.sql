-- Fixed charges of the company: entered once, turned into an expense every month.
CREATE TABLE "recurring_expenses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "first_date" DATE NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "stopped_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recurring_expenses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recurring_expense_amount" CHECK (amount > 0)
);
CREATE UNIQUE INDEX "recurring_expenses_company_id_id_key" ON "recurring_expenses"("company_id", "id");
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "expenses" ADD COLUMN "recurring_id" UUID;
ALTER TABLE "expenses" ADD COLUMN "recurring_month" DATE;
-- One expense per charge and month, even when two screens ask at once; a cancelled one is not created again.
CREATE UNIQUE INDEX "expenses_recurring_id_recurring_month_key" ON "expenses"("recurring_id", "recurring_month");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_recurring_id_fkey" FOREIGN KEY ("company_id", "recurring_id") REFERENCES "recurring_expenses"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "recurring_expenses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_expenses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "recurring_expenses" USING (app_bypass() OR company_id = app_company_id())
  WITH CHECK (app_bypass() OR company_id = app_company_id());
