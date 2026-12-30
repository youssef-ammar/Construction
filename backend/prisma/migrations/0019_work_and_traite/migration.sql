ALTER TABLE "expenses" ADD COLUMN "work_item_id" UUID;
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_company_id_work_item_id_fkey" FOREIGN KEY ("company_id", "work_item_id") REFERENCES "work_items"("company_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
CREATE INDEX "expenses_work_item_id_idx" ON "expenses"("work_item_id");

ALTER TABLE "payments" ADD COLUMN "due_date" DATE;
