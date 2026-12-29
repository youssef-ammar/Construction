-- Categories of expense the company adds itself.
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "expense_categories_company_id_id_key" ON "expense_categories"("company_id", "id");
CREATE UNIQUE INDEX "expense_categories_name_key" ON "expense_categories"("company_id", lower("name"));
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "expenses" ADD COLUMN "custom_category_id" UUID;
CREATE INDEX "expenses_custom_category_id_idx" ON "expenses"("custom_category_id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_custom_category_id_fkey" FOREIGN KEY ("company_id", "custom_category_id") REFERENCES "expense_categories"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "expense_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expense_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "expense_categories" USING (app_bypass() OR company_id = app_company_id())
  WITH CHECK (app_bypass() OR company_id = app_company_id());
