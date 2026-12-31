-- The pages a user was given, each with whether amounts show there. Empty: the roles decide, as before.
ALTER TABLE "users" ADD COLUMN "pages" JSONB;
