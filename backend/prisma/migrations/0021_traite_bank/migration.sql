ALTER TABLE "money_dues" ADD COLUMN "bank" TEXT;
-- An amount can be owed before anyone has agreed on a date.
ALTER TABLE "money_dues" ALTER COLUMN "due_date" DROP NOT NULL;
