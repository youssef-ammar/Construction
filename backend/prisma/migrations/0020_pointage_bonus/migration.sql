-- One total for the extra hours of a day, typed by whoever points the worker.
ALTER TABLE "attendances" ADD COLUMN "overtime_amount" DECIMAL(18,3) NOT NULL DEFAULT 0;

CREATE TABLE "employee_bonuses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_bonuses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bonus_amount" CHECK (amount > 0)
);
CREATE INDEX "employee_bonuses_employee_id_idx" ON "employee_bonuses"("employee_id");
ALTER TABLE "employee_bonuses" ADD CONSTRAINT "employee_bonuses_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "employee_bonuses" ADD CONSTRAINT "employee_bonuses_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "employee_bonuses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "employee_bonuses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "employee_bonuses" USING (app_bypass() OR company_id = app_company_id())
  WITH CHECK (app_bypass() OR company_id = app_company_id());
