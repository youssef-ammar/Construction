CREATE TYPE "PayFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

ALTER TABLE "employees" ADD COLUMN "pay_frequency" "PayFrequency" NOT NULL DEFAULT 'WEEKLY',
ADD COLUMN "pay_day" INTEGER NOT NULL DEFAULT 6;

CREATE TABLE "employee_rates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "daily_rate" DECIMAL(18,3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_rates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "wage_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wage_payments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "employee_rates_employee_id_effective_from_key" ON "employee_rates"("employee_id", "effective_from");
CREATE INDEX "wage_payments_employee_id_date_idx" ON "wage_payments"("employee_id", "date");

ALTER TABLE "employee_rates" ADD CONSTRAINT "employee_rates_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "wage_payments" ADD CONSTRAINT "wage_payments_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "wage_payments" ADD CONSTRAINT "wage_payments_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employee_rates','wage_payments']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_bypass() OR company_id = app_company_id())
      WITH CHECK (app_bypass() OR company_id = app_company_id())', t);
  END LOOP;
END $$;

ALTER TABLE wage_payments ADD CONSTRAINT wage_amount CHECK (amount > 0);
ALTER TABLE employee_rates ADD CONSTRAINT rate_positive CHECK (daily_rate > 0);
ALTER TABLE employees ADD CONSTRAINT pay_day_range CHECK (pay_day BETWEEN 1 AND 28);
