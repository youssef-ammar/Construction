-- Categories for money in as well as out, each with its own providers.
CREATE TYPE "CategoryFlow" AS ENUM ('EXPENSE', 'REVENUE');
ALTER TABLE "expense_categories" ADD COLUMN "flow" "CategoryFlow" NOT NULL DEFAULT 'EXPENSE';
ALTER TABLE "expense_categories" ADD COLUMN "base" "ExpenseCategory" NOT NULL DEFAULT 'OTHER';
DROP INDEX "expense_categories_name_key";
CREATE UNIQUE INDEX "expense_categories_name_key" ON "expense_categories"("company_id", "flow", lower("name"));

CREATE TABLE "category_suppliers" (
    "company_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    CONSTRAINT "category_suppliers_pkey" PRIMARY KEY ("category_id", "supplier_id")
);
ALTER TABLE "category_suppliers" ADD CONSTRAINT "category_suppliers_company_id_category_id_fkey" FOREIGN KEY ("company_id", "category_id") REFERENCES "expense_categories"("company_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "category_suppliers" ADD CONSTRAINT "category_suppliers_company_id_supplier_id_fkey" FOREIGN KEY ("company_id", "supplier_id") REFERENCES "suppliers"("company_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "payments" ADD COLUMN "custom_category_id" UUID;
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_custom_category_id_fkey" FOREIGN KEY ("company_id", "custom_category_id") REFERENCES "expense_categories"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "category_suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "category_suppliers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "category_suppliers" USING (app_bypass() OR company_id = app_company_id())
  WITH CHECK (app_bypass() OR company_id = app_company_id());

-- The two kinds of provider become ordinary categories, with their providers in them.
-- A provider may belong to a category of its own, so it is no longer only materials or subcontracting.
ALTER TABLE "suppliers" DROP CONSTRAINT "supplier_kind";

SELECT set_config('app.bypass', 'on', true);
INSERT INTO "expense_categories" ("company_id", "name", "base")
SELECT DISTINCT s.company_id, CASE s.kind::text WHEN 'MATERIALS' THEN 'Matériaux' ELSE 'Sous-traitance' END, s.kind
FROM "suppliers" s WHERE s.kind::text IN ('MATERIALS', 'SUBCONTRACTOR')
ON CONFLICT ("company_id", "flow", lower("name")) DO UPDATE SET "base" = EXCLUDED."base", "archived_at" = NULL;
INSERT INTO "category_suppliers" ("company_id", "category_id", "supplier_id")
SELECT s.company_id, c.id, s.id FROM "suppliers" s JOIN "expense_categories" c ON c.company_id = s.company_id AND c.base = s.kind AND c.flow = 'EXPENSE'
WHERE s.kind::text IN ('MATERIALS', 'SUBCONTRACTOR') AND s.archived_at IS NULL;
SELECT set_config('app.bypass', '', true);
