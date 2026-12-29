#!/usr/bin/env bash
# Throwaway API for browser tests. Run through: node scripts/postgres.mjs -- bash scripts/e2e-api.sh
set -euo pipefail
export MIGRATION_DATABASE_URL="$TEST_OWNER_URL"
export DATABASE_URL="${TEST_OWNER_URL/postgres:postgres@/erp_app:erp_app@}"
export JWT_SECRET="e2e-only-secret-e2e-only-secret-e2e" STORAGE_DIR="${E2E_STORAGE:?}" PORT=3000
export APP_URL="http://localhost:4300" AUTH_RATE_LIMIT=1000 LOG_LEVEL=warn
export SEED_EMAIL="owner@e2e.test" SEED_PASSWORD="Correct-horse-1" SEED_COMPANY="E2E Construction"
rm -rf "$STORAGE_DIR"
npm run -s db:setup
npm run -s seed
# The browser tests look for English labels; the app's default is French.
echo "UPDATE companies SET language = 'en'; UPDATE users SET language = 'en';" | npx prisma db execute --url "$MIGRATION_DATABASE_URL" --stdin
npx tsc -p tsconfig.build.json
exec node dist/main.js
