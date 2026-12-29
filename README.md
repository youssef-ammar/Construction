# Construction Management ERP

A multi-tenant construction ERP. Phases 1 and 2 are in place: accounts, roles and project-level access,
audit trail, projects with phases and milestones, tasks, daily site reports, employees, attendance,
leave, timesheets, a dashboard, and money tracking per project in TND: budget, expenses with receipts,
workers' cost from attendance, and money received from the client. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the
design and roadmap, [docs/PERMISSION_MATRIX.md](docs/PERMISSION_MATRIX.md) for roles.

## Following your money

1. Create a project with its budget and contract value.
2. Add workers under **Workforce**, set each one's daily rate, and assign them to the project (Team tab).
3. Each day, open the project's **Attendance** tab, press **All present**, adjust, and save.
4. In the **Money** tab, add expenses (with a photo of the receipt) and the money the client paid.

Money owed and money moved are separate records. An expense or a client invoice says what is owed;
only payments (including wages and settled cheques or traites) change a balance, so a bill can be paid
in parts. Costs that belong to no project are entered under **Company money**. Wage payments are shared
between projects by settling each worker's oldest days first.

## Development

Needs Node 24 (`nvm use`). PostgreSQL 17 comes from npm; no Docker or root needed.

```bash
cd backend
npm install
cp .env.example .env      # set JWT_SECRET, SEED_EMAIL and the erp_app password in DATABASE_URL
npm run db:dev            # terminal 1: database on :5433, data in backend/.pgdata
npm run db:setup          # terminal 2: migrations and the restricted database role
npm run seed              # first company and owner; prints a generated password once
npm run start:dev         # API on :3000, API docs at /api/docs

cd ../frontend
npm install
npm start                 # http://localhost:4300
```

Without SMTP, invitation and reset links are written to `backend/storage/outbox.log`.

## Tests

```bash
cd backend  && npm run typecheck && npm test   # unit + API tests on a throwaway PostgreSQL
cd frontend && npm test -- --watch=false       # component and unit tests
cd frontend && npm run e2e                     # browser flows; needs Google Chrome, ports 3000 and 4300
```

## Deployment (Debian, Docker)

```bash
cd deploy
cp .env.example .env      # fill every value
docker compose --env-file .env up -d --build
```

- The web container listens on `127.0.0.1:8088`. Put a TLS reverse proxy in front of it: the session
  cookie is `Secure`, so sign-in does not persist over plain HTTP. That proxy must pass the client
  address in `X-Forwarded-For`, and `frontend/nginx.conf` should then take it with `real_ip`.
- Uploads are limited to 25 MB per file; let the TLS proxy accept at least 26 MB.
- `SEED_*` is used only while the database has no company. Clear `SEED_PASSWORD` afterwards.
- Run `docker compose up -d --build` again to upgrade: migrations and system roles are applied first.

### Backups

The `backup` service writes a database dump and a file archive to `deploy/backups/` daily and keeps 14
days. Copy them off the server. To restore into an empty stack:

```bash
docker compose --env-file .env up -d db
docker compose --env-file .env run --rm migrate      # creates the erp_app role
docker compose --env-file .env exec -T db pg_restore -U postgres -d erp --clean --if-exists < backups/db-STAMP.dump
docker compose --env-file .env run --rm -v "$PWD/backups:/backups:ro" --user root --entrypoint sh api \
  -c "tar -xzf /backups/files-STAMP.tar.gz -C /data/storage && chown -R node:node /data/storage"
docker compose --env-file .env up -d
```
