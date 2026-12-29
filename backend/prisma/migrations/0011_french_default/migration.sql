-- New companies and users start in French. Existing ones keep the language they have.
ALTER TABLE "companies" ALTER COLUMN "language" SET DEFAULT 'fr';
ALTER TABLE "users" ALTER COLUMN "language" SET DEFAULT 'fr';
