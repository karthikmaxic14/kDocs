# Deploying Karthik Docs

Karthik Docs runs as **one application** that serves both the editor (the built React app) and the API, from the same address. Behind it sits **PostgreSQL**; in front of it, an **HTTPS proxy**. Everything here was exercised on a development machine except the Docker parts themselves (Docker wasn't installed there). CI builds the Docker image on every push.

```
browser ──HTTPS──▶ Caddy (proxy) ──▶ app :8080 (editor + /api) ──▶ PostgreSQL
                                              │          nightly ──▶ backups/
                                              └──▶ renderer :3100 (HTML → PDF, headless Chromium)
```

## 1. First deployment (one server, Docker Compose)

You need a Linux server with Docker and Docker Compose, and a DNS name pointing at it.

```bash
git clone <your repository> karthik-docs && cd karthik-docs/deploy
cp .env.example .env
# Fill in .env: APP_DOMAIN, POSTGRES_PASSWORD, APP_JWT_SECRET (see §2)
docker compose -p karthik-docs -f docker-compose.prod.yml --env-file .env up -d --build
```

**Always pass `-p karthik-docs`** (the project name), as every command here does. Without it, Compose names the project after the folder (`deploy`), can't see the running containers, and `up` would start a second, empty copy beside them.

What starts:

| Service | What it is | Reachable from outside? |
|---|---|---|
| `proxy` | Caddy. Gets and renews the HTTPS certificate for `APP_DOMAIN`, then forwards to the app. | Yes, ports 80 and 443 |
| `app` | The Karthik Docs image (`Dockerfile`), running the `prod` profile | No |
| `db` | PostgreSQL 18; data in the `db-data` volume | No |
| `backup` | A nightly `pg_dump` into `deploy/backups/` | No |
| `renderer` | Headless Chromium that turns laid-out pages into PDF files, for **Generate from data → Separate PDF files** (`renderer/`) | No |
| `renderer` | Headless Chromium that turns laid-out pages into PDF files (**Generate from data**); `renderer/` | No |

On first start the app creates the database schema itself (Flyway migrations). Open `https://APP_DOMAIN`, choose **Create an account**, and you're the owner of the first organization.

**Check it's healthy:**
```bash
docker compose -p karthik-docs -f docker-compose.prod.yml ps                  # app should be "healthy"
curl -s https://APP_DOMAIN/actuator/health/readiness           # {"status":"UP"}
```

### No domain yet: a test deployment on the server's IP

With only an IP address there's no certificate, so the site runs over plain HTTP. Set this in `.env`:

```
APP_DOMAIN=http://<server IP>
APP_AUTH_COOKIE_SECURE=false
```

Without the second line, browsers won't keep the sign-in cookie over HTTP, and everyone is signed out on each reload.

Over plain HTTP everything, passwords included, crosses the network unencrypted, so use this for testing only. When a domain points at the server:
1. set `APP_DOMAIN=docs.example.com`;
2. remove `APP_AUTH_COOKIE_SECURE`;
3. run `up -d` again. Caddy gets the certificate itself.

## 2. Settings

The `prod` profile takes everything from environment variables and **has no defaults for secrets**. If a required one is missing, the app refuses to start and names it ("Missing required production settings: …").

| Variable | Required | What it is |
|---|---|---|
| `DB_URL` | yes | e.g. `jdbc:postgresql://db:5432/karthik_docs` (Compose sets it for you) |
| `DB_USERNAME`, `DB_PASSWORD` | yes | Database login. Use a long random password: `openssl rand -base64 32`. |
| `APP_JWT_SECRET` | yes | Signs access tokens; at least 32 random bytes (`openssl rand -base64 48`). Changing it signs everyone out of their current access token; their refresh cookies get them a new one. |
| `APP_CORS_ORIGINS` | no | Only if the editor is also served from another origin. Same-origin needs nothing. Never `*`. |
| `APP_AUTH_COOKIE_SECURE` | no | Default `true`. Set `false` only for a plain-HTTP test deployment (see §1). |
| `API_DOCS_ENABLED` | no | Default `false`. `true` on a staging or test server turns on the API browser: `/swagger-ui.html` (and the OpenAPI JSON at `/v3/api-docs`). Calls made from it still need a sign-in token. |
| `DB_POOL_SIZE` | no | Database connections (default 10) |
| `APP_GENERATION_RENDERER_URL` | no | The PDF renderer. Compose sets `http://renderer:3100`. |
| `RENDERER_CONCURRENCY` | no | (Compose) PDFs rendered at once, default 2. Each needs about 150–250 MB in the renderer. |
| `RENDERER_MEMORY` | no | (Compose) the renderer's memory limit, default `1g` |
| `GENERATION_KEEP_FOR` | no | (Compose) how long generated PDFs are kept, default `30d` |
| `RENDERER_CONCURRENCY` | no | PDFs made at once (default 2). Each needs roughly 100–200 MB in the renderer. |
| `RENDERER_MEMORY` | no | The renderer container's memory limit (default `1g`) |
| `APP_STATIC_DIR` | set by the image | Where the built editor is (`file:/app/public/`) |
| `SERVER_PORT` | no | Default 8080 |

Keep `.env` out of Git (it's ignored) and readable only by the deploy user: `chmod 600 deploy/.env`.

### Generating PDF files from data

**Generate from data** (Variables panel) turns a template and an Excel / CSV / JSON file into one PDF per row, downloaded as a ZIP.
- **The editor** lays every row out in the browser (the same layout as its preview) and sends the finished pages, with fonts and pictures inline, to `POST /api/v1/documents/{id}/generations`.
- **The app** checks access (any role that can view the document), runs the job in the background, and keeps the ZIP for 30 minutes (or until downloaded). Each run is audited as `document.generated`.
- **The renderer** prints each document to PDF. JavaScript is off, every network request is refused, and each PDF gets a fresh browser context, so user-supplied HTML can't reach anything.
- **If the renderer is down,** the editor shows "The PDF service isn't running"; everything else keeps working.
- **Limits:** 500 documents per run, 100 MB of pages per run, 2 runs per person at once (`app.generation.*`).
- **Check it:** `docker compose -p karthik-docs -f docker-compose.prod.yml logs -f renderer`: one JSON line per PDF.

## 3. Upgrading

```bash
cd karthik-docs && git pull
cd deploy && APP_VERSION=$(git rev-parse --short HEAD) docker compose -p karthik-docs -f docker-compose.prod.yml --env-file .env up -d --build app
```

- **Database changes apply themselves.** On start the app runs any new Flyway migrations (`backend/src/main/resources/db/migration/V*.sql`) before serving. They are forward-only, and each one runs in a transaction.
- **Back up first** when a release contains a new migration: `docker compose -p karthik-docs -f docker-compose.prod.yml exec backup sh /scripts/backup.sh`.
- **Saves aren't cut off mid-way:** the app finishes in-flight requests before stopping (graceful shutdown, 20 s).
- **The editor refreshes itself:** browsers pick up the new editor on their next page load (`index.html` is never cached; the versioned files under `/assets` are cached for a year).

## 4. Rolling back

Tag every deployed image (`APP_VERSION`), so a rollback is just the previous tag:

```bash
APP_VERSION=<previous tag> docker compose -p karthik-docs -f docker-compose.prod.yml --env-file .env up -d app
```

- **If the release didn't change the database**, that's all.
- **If it ran a migration**, the old version may not match the new schema. The app checks the schema on start and refuses to run against one it doesn't know. Then:
  1. stop the app: `docker compose -p karthik-docs … stop app`;
  2. restore the backup taken before the upgrade (§5);
  3. start the previous tag.

  Anything saved between the upgrade and the restore is lost, so roll back quickly or prefer a fix-forward.

## 5. Backups and restore

- **Automatic:** the `backup` service writes `deploy/backups/<db>-<UTC time>.dump` once a day and deletes dumps older than `BACKUP_RETAIN_DAYS` (default 14). It verifies each dump is readable before keeping it.
- **Off the server:** copy `deploy/backups/` somewhere else every day (object storage, another machine). A backup on the same disk doesn't survive losing that disk.
- **What's in a dump:** everything (accounts, organizations, documents with their pictures, versions, audit log), in PostgreSQL's custom format.

**Restore** (replaces the database's contents):
```bash
cd deploy
docker compose -p karthik-docs -f docker-compose.prod.yml stop app
docker compose -p karthik-docs -f docker-compose.prod.yml run --rm --entrypoint sh backup \
  /scripts/restore.sh /backups/karthik_docs-20261129-020000.dump
docker compose -p karthik-docs -f docker-compose.prod.yml start app
```

**Try a restore regularly.** Restore into a scratch database and compare row counts:
```bash
docker compose -p karthik-docs -f docker-compose.prod.yml exec db createdb -U "$POSTGRES_USER" restore_check
docker compose -p karthik-docs -f docker-compose.prod.yml run --rm -e PGDATABASE=restore_check --entrypoint sh backup \
  /scripts/restore.sh /backups/<latest>.dump
```

The scripts (`deploy/backup/backup.sh`, `restore.sh`) only need the PostgreSQL client tools, so they also work outside Docker:
```bash
PGHOST=… PGUSER=… PGPASSWORD=… PGDATABASE=karthik_docs ./deploy/backup/backup.sh
```

## 6. Monitoring

- **Health:**
  - `GET /actuator/health/liveness`: the process is alive.
  - `GET /actuator/health/readiness`: ready, which means the database is reachable too. The Docker health check uses it.
  - Details are hidden in production.
- **Logs:** one JSON object per line (Elastic Common Schema) on stdout: `docker compose -p karthik-docs … logs -f app`. Each line of a request carries its `requestId`.
- **Request ids:**
  - every response has an `X-Request-Id` header;
  - every API error body has `requestId`;
  - when a user reports an error, ask for it (or the time) and search the logs for that id.
  - The proxy's own id is reused if it sends one.
- **Worth alerting on:**
  - readiness not UP;
  - `"log.level":"ERROR"` lines;
  - a missing or very small nightly backup;
  - the warning `Refresh token reuse detected` (possible stolen session; the user was signed out).

## 7. Security checklist

Already in place:
- **HTTPS:** Caddy with automatic certificates and HSTS. The app trusts `X-Forwarded-*` only because it is reachable through the proxy alone; never publish port 8080.
- **Response headers:**
  - a Content Security Policy: scripts and connections same-origin only, no plugins, no framing;
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`.
- **Sign-in:**
  - passwords stored as BCrypt hashes;
  - 15-minute access tokens kept in memory;
  - refresh tokens in an HttpOnly, Secure, SameSite=Strict cookie, rotated on every use and stored only as hashes; reuse signs the session out;
  - rate limits on sign-in, sign-up and refresh.
- **Tenants:** every query is scoped by the caller's membership, others' data answers "not found", and database constraints stop cross-tenant records.
- **Production profile:** no API browser (Swagger off unless `API_DOCS_ENABLED=true`, for staging only), no health details, no defaults for secrets.
- **The image:** runs as a non-root user.

Before opening sign-up to the public (not built yet):
- [ ] Email verification, and abuse protection on sign-up (e.g. CAPTCHA).
- [ ] A maximum session length (each refresh currently extends the session by 14 days), and a job that deletes expired refresh-token rows.
- [ ] Rate limits shared across instances (they're per process today; fine for one app container).
- [ ] Off-server backup copies (§5) and an alert when one is missing.
- [ ] Rotate `APP_JWT_SECRET` and the database password if they were ever shared.
- [ ] Pictures are stored inside documents (20 MB per document). Watch database size; moving pictures to object storage is planned.

## 8. Generation jobs and the PDF renderer

**What it does:** "Generate from data" with **Separate PDF files** is a background job:
1. The browser lays every row's document out (the same layout as the preview), then sends the pages to `POST /api/v1/documents/{id}/generations`, gzip-compressed, with fonts and pictures once. Each page carries only its own content, so a 45-page template × 30 rows is well under 1 MB compressed.
2. The app stores the job (table `generation_jobs`, upload in `input.json.gz`) and answers at once. The person can close the tab.
3. A scheduled worker in the app (every 3 s) takes the oldest queued job and sends each document to the `renderer`, which returns a PDF.
4. The PDFs are kept in date folders, `/data/generation/<yyyy>/<mm>/<dd>/<job id>/`, on the `generated-files` volume.
5. **Generated files** (top bar) lists the person's jobs by day, with progress. Each job offers its PDFs one by one or as a ZIP.

**From the API** (`POST /api/v1/generations` with a template id and JSON records or an Excel/CSV file; see [GENERATION-API.md](GENERATION-API.md)): no browser laid the pages out, so the worker first asks the renderer to. The renderer opens the app's own layout page (`LAYOUT_URL`, `http://app:8080/layout.html`), which is the editor itself, and so produces exactly the pages the Generate button would. That page runs JavaScript, but only GET requests for the app's own files get through (never `/api/`), and the app's Content-Security-Policy allows only its own scripts. Laying out takes about 1–4 s per job plus a fraction of a second per record.

**Jobs:**
- **Who sees them:** only the person who made a job can see it.
- **How many:** at most 5 waiting or running per person, and 500 rows per job.
- **Restarts:** a job interrupted by a restart is queued again (up to 3 times).
- **Retention:** files are deleted after `GENERATION_KEEP_FOR` (default `30d`), and the job stays listed as expired.
- **Backups:** the nightly backup covers the job list, not the PDFs. They can be made again from the document and the data.

**Security:** the HTML comes from users, so for each PDF the renderer:
- turns JavaScript off;
- refuses every network request;
- uses a fresh browser context.

Never publish its port. The app also accepts only inline (`data:`) fonts and pictures, and caps a compressed upload at 200 MB once unpacked.

**Sizing:**
- **Image:** about 1.6 GB (Chromium, its libraries and fonts).
- **Memory:** about 150–250 MB per PDF in flight (`RENDERER_CONCURRENCY`, default 2).
- **Disk:** roughly the PDFs' size for 30 days (a 1-page invoice is about 40 KB; a 43-page document about 125 KB).
- **Speed:** 30 one-page documents take about 15 s; 30 × 43 pages about 25 s.

**Fonts:**
- Calibri and Cambria are sent with the page, so they match exactly.
- Arial, Times New Roman and Courier New use Liberation fonts, which have the same widths.
- Other fonts the server doesn't have fall back to Noto or DejaVu, and lines may wrap differently from the editor.

**Check it:**
```bash
docker compose -p karthik-docs -f docker-compose.prod.yml logs --tail 20 renderer   # "PDF renderer listening on 3100"
docker compose -p karthik-docs -f docker-compose.prod.yml logs app | grep "Generation job"
```
If the renderer is down, the app still works: jobs fail with "The PDF service isn't running", and the person can start them again.

## 9. Without Docker

The jar runs anywhere with Java 21:
```bash
npm ci && npm run build                                  # the editor → dist/
cd backend && mvn -B -DskipTests package                 # the API → target/karthik-docs-api-*.jar
SPRING_PROFILES_ACTIVE=prod DB_URL=jdbc:postgresql://host:5432/karthik_docs DB_USERNAME=… DB_PASSWORD=… \
APP_JWT_SECRET=… APP_STATIC_DIR=file:/path/to/dist/ java -jar target/karthik-docs-api-*.jar
```
Put an HTTPS proxy (Caddy, nginx) in front of it, exactly as above.

## 10. Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request:
- **editor:** build plus `npm run verify`;
- **API:** `mvn verify`, all integration tests against an embedded PostgreSQL;
- **images:** builds the production image and the renderer image once both pass.
