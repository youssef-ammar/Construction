CREATE TYPE "DueDirection" AS ENUM ('PAY', 'RECEIVE');
CREATE TYPE "DueKind" AS ENUM ('TRAITE', 'CHEQUE', 'OTHER');

-- Money that must go out, or should come in, on a known date.
CREATE TABLE "money_dues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "direction" "DueDirection" NOT NULL,
    "kind" "DueKind" NOT NULL,
    "party" TEXT NOT NULL,
    "number" TEXT,
    "amount" DECIMAL(18,3) NOT NULL,
    "due_date" DATE NOT NULL,
    "note" TEXT,
    "settled_on" DATE,
    "settled_at" TIMESTAMPTZ(3),
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "money_dues_pkey" PRIMARY KEY ("id")
);

-- What the company says it has, each time it says so. The latest one counts.
CREATE TABLE "cash_balances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cash_balances_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "money_dues_company_id_due_date_idx" ON "money_dues"("company_id", "due_date");
CREATE INDEX "cash_balances_company_id_created_at_idx" ON "cash_balances"("company_id", "created_at");

ALTER TABLE "money_dues" ADD CONSTRAINT "money_dues_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "money_dues" ADD CONSTRAINT "money_dues_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_balances" ADD CONSTRAINT "cash_balances_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cash_balances" ADD CONSTRAINT "cash_balances_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['money_dues','cash_balances']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_bypass() OR company_id = app_company_id())
      WITH CHECK (app_bypass() OR company_id = app_company_id())', t);
  END LOOP;
END $$;

ALTER TABLE money_dues ADD CONSTRAINT due_amount CHECK (amount > 0);
