# Deployment (free tier)

Status: **prepared, not yet deployed.** Nothing below is verified in production until it is ticked in the checklist.

## Architecture

```
Browser
  | https://erp.youssef-ammar.com        (CNAME at OVH)
  v
Cloudflare Pages -- static Angular app
  | /api/*  Pages Function (frontend/functions/api/[[path]].js)
  v
Render free web service -- NestJS API
  |-- Neon PostgreSQL 17 (Frankfurt)
  `-- Backblaze B2 bucket (uploaded files)

GitHub Actions: tests on every push, daily database backup
```

The Docker setup in `deploy/` still works and is not used by this deployment.

## Environment variables (names only)

| Where | Names |
|---|---|
| Render | `NODE_VERSION`, `NODE_ENV`, `TRUST_PROXY`, `APP_URL`, `SMTP_URL`, `MAIL_FROM`, `JWT_SECRET`, `PROXY_SECRET`, `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_KEY_ID`, `S3_SECRET`, `SEED_EMAIL`, `SEED_PASSWORD`, `SEED_COMPANY`, `SEED_CURRENCY` |
| Cloudflare Pages | `API_ORIGIN`, `PROXY_SECRET`, `NODE_VERSION` |
| GitHub secrets | `BACKUP_DATABASE_URL`, `BACKUP_PASSPHRASE` |

## Setup

1. **Neon:** create a PostgreSQL 17 project in Frankfurt. Use the *direct* connection string, not the pooled one.
   - `MIGRATION_DATABASE_URL`: the owner string, with `?sslmode=require&connect_timeout=15`.
   - `DATABASE_URL`: the same host and database, with user `erp_app` and a new password from
     `openssl rand -hex 32`. The release step creates this role. Never use the owner here.
2. **Backblaze B2:** create a private bucket in the EU region. Set its lifecycle to "keep only the last
   version". Create an application key limited to that bucket. `S3_ENDPOINT` is `https://s3.<region>.backblazeb2.com`.
3. **Render:** New > Blueprint, pick this repository and the `master` branch (`render.yaml`). Enter the
   values it asks for. `SEED_PASSWORD` needs at least 10 characters. After the first successful deploy,
   delete `SEED_PASSWORD`.
4. **Cloudflare Pages:** connect the repository.

   | Setting | Value |
   |---|---|
   | Production branch | `master` |
   | Root directory | `frontend` |
   | Build command | `npm run build` |
   | Output directory | `dist/frontend/browser` |
   | `NODE_VERSION` | `24` |
   | `API_ORIGIN` | the Render service URL |
   | `PROXY_SECRET` | copied from Render |

5. **Domain:** in Pages > Custom domains add `erp.youssef-ammar.com` first, then in the OVH DNS zone add:

   | Type | Name | Target |
   |---|---|---|
   | CNAME | `erp` | `<pages-project>.pages.dev.` |

   Change nothing else: the website, mail (MX) and nameservers stay as they are. HTTPS is issued automatically.

## Redeploy, migrations, logs

- Push to `master`. Pages builds it; Render deploys once the GitHub checks pass.
- Migrations run in the Render build (`npm run release`). A failed migration fails the build and the
  previous version keeps running. A migration that succeeds before a later failure stays applied.
- Logs: Render > service > Logs (API); Cloudflare > Pages project > Functions logs (forwarder).

## Example data (deletes a company's data)

Set `EXAMPLE_COMPANY` on Render to the exact name of one company and deploy with a rebuild. The release step then
deletes that company's projects, money, suppliers, clients and workers, and creates one invented project. Accounts,
roles, departments, company settings and the audit log stay; other companies are not touched. It runs once per company: later deploys do
nothing. Remove the variable afterwards. There is no undo inside the app: take a Neon backup first.

## Notifications

Users switch them on in their profile. There is nothing to configure: the server makes its signing keys
itself and keeps them in the database. The site must be served over HTTPS.

Traite reminders go out once a day, from 08:00 on the company's time zone (set it in Company settings).
A free Render server sleeps, so `.github/workflows/morning.yml` wakes it each morning. If the API has
another address, set the repository variable `API_HEALTH_URL`. A server that never sleeps, such as your
own VPS with `deploy/`, needs no workflow.

## Backups and restore

Until both secrets are set, the run is skipped. The schedule runs only from the default branch (`master`).
`BACKUP_DATABASE_URL` is the Neon owner string. Keep the passphrase somewhere safe.
Neon itself keeps only a few hours of restore history. Uploaded files in B2 are not part of the dump.

To restore, download the artifact, then into an **empty** database:

```bash
gpg --decrypt db.dump.gpg > db.dump
pg_restore --no-owner --no-acl -d "$MIGRATION_DATABASE_URL" db.dump
npm run build && npm run release   # in backend/, with the same variables as Render; re-creates erp_app and its grants
```

## Free-tier limits

- Render sleeps after 15 idle minutes; the next request takes about a minute. 750 hours a month.
- Neon: 1 GB storage and a monthly compute allowance. Do not add an uptime pinger: it keeps the database awake.
- B2: 10 GB. Cloudflare Functions: 100,000 requests a day.
- Email is off, so only the first owner can sign in. To enable it, set `SMTP_URL` and `MAIL_FROM` to a provider
  that accepts port 2525 (Render's free plan blocks 25, 465 and 587) and add its DNS records.

For real company use, upgrade the API first (no sleep), then the database (longer restore history).

## Checklist

- [x] Storage, visitor address, database role and release script prepared
- [ ] CI green on GitHub
- [ ] Neon project created
- [ ] B2 bucket and key created
- [ ] API deployed, `/api/v1/health` answers
- [ ] Frontend deployed
- [ ] `erp` CNAME added, HTTPS active
- [ ] Sign-in, session refresh, create and edit records, upload and download a file
- [ ] Backup secrets set, one backup restored as a test
