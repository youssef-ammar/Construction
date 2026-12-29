-- The step that carries names over must see every company.
SELECT set_config('app.bypass', 'on', true);

-- Material suppliers and subcontractors, chosen from a list when an expense is entered.
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "kind" "ExpenseCategory" NOT NULL,
    "name" TEXT NOT NULL,
    "service" TEXT,
    "phone" TEXT,
    "note" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplier_kind" CHECK (kind IN ('MATERIALS', 'SUBCONTRACTOR'))
);
CREATE UNIQUE INDEX "suppliers_company_id_id_key" ON "suppliers"("company_id", "id");
CREATE UNIQUE INDEX "suppliers_name_key" ON "suppliers"("company_id", "kind", lower("name"));
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "expenses" ADD COLUMN "supplier_id" UUID;
CREATE INDEX "expenses_supplier_id_idx" ON "expenses"("supplier_id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_supplier_id_fkey" FOREIGN KEY ("company_id", "supplier_id") REFERENCES "suppliers"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "suppliers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "suppliers" USING (app_bypass() OR company_id = app_company_id())
  WITH CHECK (app_bypass() OR company_id = app_company_id());

-- Names typed until now become the list. Spelling differences in capitals or spaces are one supplier.
INSERT INTO suppliers (company_id, kind, name, service)
  SELECT DISTINCT ON (company_id, category, lower(btrim(payee))) company_id, category, btrim(payee), NULLIF(btrim(service), '')
  FROM expenses WHERE category IN ('MATERIALS', 'SUBCONTRACTOR') AND btrim(COALESCE(payee, '')) <> ''
  ORDER BY company_id, category, lower(btrim(payee)), (service IS NULL), created_at DESC;
UPDATE expenses e SET supplier_id = s.id FROM suppliers s
  WHERE s.company_id = e.company_id AND s.kind = e.category AND lower(btrim(e.payee)) = lower(s.name);

SELECT set_config('app.bypass', '', true);
