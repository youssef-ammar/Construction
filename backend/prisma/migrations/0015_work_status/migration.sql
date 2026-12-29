-- One status for the whole of a work, chosen by hand.
CREATE TYPE "WorkStatus" AS ENUM ('executedPaid', 'executedUnpaid', 'notExecuted', 'advance');
ALTER TABLE "work_items" ADD COLUMN "status" "WorkStatus" NOT NULL DEFAULT 'notExecuted';

-- Existing works keep a status where their figures already say it for the whole work; the others stay at the default.
SELECT set_config('app.bypass', 'on', true);
UPDATE "work_items" AS w SET "status" = (CASE
    WHEN w.executed >= COALESCE(w.quantity, 100) AND p.total >= w.amount THEN 'executedPaid'
    WHEN w.executed >= COALESCE(w.quantity, 100) AND p.total = 0 THEN 'executedUnpaid'
    WHEN w.executed = 0 AND p.total >= w.amount THEN 'advance'
    ELSE 'notExecuted'
  END)::"WorkStatus"
FROM (
  SELECT i.id, COALESCE(SUM(y.amount), 0) AS total
  FROM "work_items" i LEFT JOIN "payments" y ON y.work_item_id = i.id AND y.voided_at IS NULL
  GROUP BY i.id
) AS p
WHERE p.id = w.id;
SELECT set_config('app.bypass', '', true);
