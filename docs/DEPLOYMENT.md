# Deploying Karthik Docs

Karthik Docs runs as **one application** that serves both the editor (the built React app) and the API, from the same address. Behind it sits **PostgreSQL**; in front of it, an **HTTPS proxy**. Everything here was exercised on a development machine except the Docker parts themselves (Docker wasn't installed there). CI builds the Docker image on every push.

```
browser ──HTTPS──▶ Caddy (proxy) ──▶ app :8080 (editor + /api) ──▶ PostgreSQL
                                                         nightly ──▶ backups/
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
| `DB_POOL_SIZE` | no | Database connections (default 10) |
| `APP_STATIC_DIR` | set by the image | Where the built editor is (`file:/app/public/`) |
| `SERVER_PORT` | no | Default 8080 |

Keep `.env` out of Git (it's ignored) and readable only by the deploy user: `chmod 600 deploy/.env`.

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
- **Production profile:** no API browser (Swagger off), no health details, no defaults for secrets.
- **The image:** runs as a non-root user.

Before opening sign-up to the public (not built yet):
- [ ] Email verification, and abuse protection on sign-up (e.g. CAPTCHA).
- [ ] A maximum session length (each refresh currently extends the session by 14 days), and a job that deletes expired refresh-token rows.
- [ ] Rate limits shared across instances (they're per process today; fine for one app container).
- [ ] Off-server backup copies (§5) and an alert when one is missing.
- [ ] Rotate `APP_JWT_SECRET` and the database password if they were ever shared.
- [ ] Pictures are stored inside documents (20 MB per document). Watch database size; moving pictures to object storage is planned.

## 8. Without Docker

The jar runs anywhere with Java 21:
```bash
npm ci && npm run build                                  # the editor → dist/
cd backend && mvn -B -DskipTests package                 # the API → target/karthik-docs-api-*.jar
SPRING_PROFILES_ACTIVE=prod DB_URL=jdbc:postgresql://host:5432/karthik_docs DB_USERNAME=… DB_PASSWORD=… \
APP_JWT_SECRET=… APP_STATIC_DIR=file:/path/to/dist/ java -jar target/karthik-docs-api-*.jar
```
Put an HTTPS proxy (Caddy, nginx) in front of it, exactly as above.

## 9. Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request:
- **editor:** build plus `npm run verify`;
- **API:** `mvn verify`, all integration tests against an embedded PostgreSQL;
- **image:** builds the production image once both pass.
