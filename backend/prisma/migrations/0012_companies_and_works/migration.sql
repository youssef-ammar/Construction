-- One person, one login, an account in each of their companies.
ALTER TABLE "users" ADD COLUMN "primary_user_id" UUID;
ALTER TABLE "users" ADD CONSTRAINT "users_primary_user_id_fkey" FOREIGN KEY ("primary_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "users" ADD CONSTRAINT "user_not_own_primary" CHECK (primary_user_id <> id);
CREATE UNIQUE INDEX "users_company_id_primary_user_id_key" ON "users"("company_id", "primary_user_id");
-- Only login accounts need an email of their own.
DROP INDEX "users_email_key";
CREATE UNIQUE INDEX "users_email_key" ON "users"("email") WHERE primary_user_id IS NULL;

-- Work sold to the client, in the contract or as a supplement.
CREATE TABLE "work_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "supplement" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "quantity" DECIMAL(18,3),
    "unit" TEXT,
    "price" DECIMAL(18,3) NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "executed" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "work_items_company_id_id_key" ON "work_items"("company_id", "id");
CREATE INDEX "work_items_project_id_idx" ON "work_items"("project_id");
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_company_id_created_by_id_fkey" FOREIGN KEY ("company_id", "created_by_id") REFERENCES "users"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "work_items" ADD CONSTRAINT "work_item_amounts" CHECK (amount > 0 AND price > 0 AND (quantity IS NULL OR quantity > 0));
ALTER TABLE "work_items" ADD CONSTRAINT "work_item_executed" CHECK (executed >= 0 AND executed <= COALESCE(quantity, 100));

ALTER TABLE "payments" ADD COLUMN "work_item_id" UUID;
CREATE INDEX "payments_work_item_id_idx" ON "payments"("work_item_id");
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_work_item_id_fkey" FOREIGN KEY ("company_id", "work_item_id") REFERENCES "work_items"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "payments" DROP CONSTRAINT "payment_one_target";
ALTER TABLE "payments" ADD CONSTRAINT "payment_one_target" CHECK (num_nonnulls(expense_id, invoice_id, employee_id, work_item_id) <= 1);
ALTER TABLE "payments" ADD CONSTRAINT "payment_work_in" CHECK (work_item_id IS NULL OR (direction = 'IN' AND project_id IS NOT NULL));

ALTER TABLE "work_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "work_items" USING (app_bypass() OR company_id = app_company_id())
  WITH CHECK (app_bypass() OR company_id = app_company_id());
