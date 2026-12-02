# Karthik Docs API

The backend for Karthik Docs: Java 21, Spring Boot 4.2, PostgreSQL 18, Flyway, built with Maven. It's a modular monolith: each feature area gets its own package under `com.karthikdocs`.

**Status:** Milestones 1–4 done (foundation, authentication, organizations and workspaces, documents); the app (Milestone 5) loads and saves documents through it; production setup (Milestone 6) is described in `../docs/DEPLOYMENT.md`.

## Run it

**Without Docker** (embedded PostgreSQL from bundled binaries):

```bash
mvn spring-boot:test-run
```

- The API runs at http://localhost:8090 and PostgreSQL on port 5433.
- Data is kept in `backend/.local/postgres` between runs.
- The launcher lives in the test sources, so it never ships in the jar.
- Stop it with Ctrl+C in the same terminal. Killing only the Maven process leaves the app and PostgreSQL running.

**With Docker:**

```bash
docker compose up -d
mvn spring-boot:run
```

The API then runs at http://localhost:8080. It reads `DB_URL`, `DB_USERNAME` and `DB_PASSWORD`, falling back to the local defaults in `application.yml`, which match `docker-compose.yml`. Set `SERVER_PORT` to use another port.

## Test it

```bash
mvn test
```

The integration tests boot the whole app against a real embedded PostgreSQL (no Docker needed), with 18 tests in all.

`ApplicationIntegrationTests` checks that:
- Flyway applies the migrations;
- `/actuator/health` (and `/readiness`) report UP;
- `/api/v1/info` answers;
- errors use the API's problem-details format;
- the OpenAPI document is served.

`AuthIntegrationTests` covers registration, login, every bad-token case, refresh rotation, reuse detection, logout, rate limiting and CORS.

`TenantIntegrationTests` covers:
- registration building a whole tenant in one transaction, with nothing left behind on failure;
- other tenants' data answering 404;
- role checks;
- the database refusing cross-tenant memberships;
- unique slugs.

`DocumentIntegrationTests` covers:
- the draft stored and returned unchanged;
- revision-checked saves, including six simultaneous saves where exactly one wins;
- size limits;
- other tenants getting 404 on every document route;
- viewers being read-only;
- rename, duplicate, soft delete, versions and audit.

There are 42 tests in all.

## Endpoints so far

| Path | What |
|---|---|
| `GET /actuator/health` | Health; `/liveness` and `/readiness` probes too |
| `GET /api/v1/info` | `{ name, apiVersion, version }`: lets the editor detect a server |
| `GET /v3/api-docs`, `/swagger-ui.html` | OpenAPI description and browser UI |
| `POST /api/v1/auth/register` | `{ firstName, lastName, email, password, organizationName? }` → 201 `{ user, organization, workspace }`. Email is case-insensitive and unique; password 10–64 characters. One transaction creates the user, an organization they own (default name "<first name>'s organization") and a "General" workspace they administer. |
| `POST /api/v1/auth/login` | `{ email, password }` → `{ accessToken, tokenType, expiresIn, expiresAt, user }`, plus the refresh cookie |
| `POST /api/v1/auth/refresh` | Cookie + `X-Requested-With` header → a new access token and a new refresh cookie |
| `POST /api/v1/auth/logout` | Cookie + `X-Requested-With` header → 204; ends the session and clears the cookie |
| `GET /api/v1/auth/me` | `Authorization: Bearer …` → `{ user, organizations: [{ id, name, slug, role, workspaces: [{ id, name, role, … }] }] }` |
| `GET /api/v1/organizations` | Your organizations, with your role in each |
| `POST /api/v1/organizations` | `{ name }` → 201. You become its OWNER, and a "General" workspace is created. |
| `GET /api/v1/organizations/{id}` | One organization (members only) |
| `PATCH /api/v1/organizations/{id}` | `{ name }`: OWNER / ORG_ADMIN. The slug doesn't change. |
| `GET /api/v1/organizations/{id}/members` | Members and their roles (members only) |
| `GET /api/v1/organizations/{id}/workspaces` | Workspaces you can see: all of them for OWNER / ORG_ADMIN, your memberships otherwise |
| `POST /api/v1/organizations/{id}/workspaces` | `{ name }` → 201: OWNER / ORG_ADMIN. The creator becomes WORKSPACE_ADMIN. |
| `GET /api/v1/workspaces/{id}` | One workspace, with your effective role |
| `PATCH /api/v1/workspaces/{id}` | `{ name }`: WORKSPACE_ADMIN |
| `GET /api/v1/workspaces/{id}/members` | Workspace members (anyone with access) |

| `POST /api/v1/workspaces/{id}/documents` | `{ name, content? }` → 201: EDITOR. Without content, the document starts as an empty draft. |
| `GET /api/v1/workspaces/{id}/documents` | `?q=&page=&size=` → `{ items, page, size, total }`, newest first, without content: VIEWER |
| `GET /api/v1/documents/{id}` | `{ …, revision, role, content }` plus `ETag: "<revision>"`: VIEWER |
| `PUT /api/v1/documents/{id}/content` | `If-Match: "<revision>"`, `{ content }` → `{ documentId, revision, savedAt }`: EDITOR. 409 `revision_conflict` (with `currentRevision`) if stale; 428 without If-Match; 413 if too large. |
| `PATCH /api/v1/documents/{id}` | `{ name }`: EDITOR. Also renames the draft and is a new revision. |
| `POST /api/v1/documents/{id}/duplicate` | → 201 "Copy of …", revision 1: EDITOR |
| `DELETE /api/v1/documents/{id}` | → 204, soft delete: EDITOR |
| `GET /api/v1/documents/{id}/versions` | Snapshots, newest first: VIEWER |
| `GET /api/v1/documents/{id}/versions/{versionId}` | One snapshot with its content: VIEWER |
| `POST /api/v1/documents/{id}/versions` | `{ summary? }` → 201, a named snapshot of the current content: EDITOR |
| `GET /api/v1/organizations/{id}/audit-log` | `?limit=` → newest audit entries: OWNER / ORG_ADMIN |

Every other route needs a valid access token. Without one you get 401, even for routes that don't exist.

## Documents

- **Content:** the editor's whole draft object, stored in a JSONB column as given (values preserved; key order and whitespace aren't).
  - It's limited to `app.documents.max-content-bytes` (20 MB): pictures are embedded in drafts for now. Moving them to object storage is a later step.
  - The document's `name` follows the draft's `name` on every save, so the editor's title is the document name.
- **Revisions:** they start at 1 and go up by 1 on every content save and every rename.
  - A save must send the revision it loaded in `If-Match`. One `UPDATE … WHERE revision = ?` either applies it or changes nothing, so a stale or simultaneous save gets **409** and never overwrites newer content. The response carries `currentRevision`.
  - This is exactly what the editor's `ApiStorageAdapter` expects; it was checked against the running API.
- **Versions:**
  - a save takes an automatic snapshot (`AUTO`) when the newest snapshot is older than `app.documents.checkpoint-interval` (10 minutes), so not on every keystroke;
  - `POST …/versions` takes a named one (`NAMED`).
  - Restoring a version isn't built yet. Its content can be read and saved back.
- **Soft delete:** `deleted_at` is set. The document vanishes from lists and reads, but the row and its versions stay.
- **Tenant safety:** every call checks the caller's role in the document's workspace first. No access → 404 `document_not_found`. Composite foreign keys tie each document (and each version) to its workspace's organization.
- **Audit log:** `organization.created/renamed`, `workspace.created/renamed`, `document.created/renamed/duplicated/deleted/version_created`. Ordinary saves are deliberately left out of the log.

## Tenants and permissions

- **Structure:** an organization owns workspaces. Users join both through memberships.
- **Roles:**
  - organization: `OWNER` ⊇ `ORG_ADMIN` ⊇ `ORG_MEMBER`;
  - workspace: `WORKSPACE_ADMIN` ⊇ `EDITOR` ⊇ `VIEWER`.
  - OWNER and ORG_ADMIN act as WORKSPACE_ADMIN in every workspace of their organization.
- **One place decides access:** `PermissionService`, always using the user id from the verified token, never ids the browser sends about itself.
  - No access → **404** (`organization_not_found` / `workspace_not_found`), so existence isn't revealed.
  - Access but too low a role → **403** (`forbidden`).
- **Database guarantees:** composite foreign keys keep a workspace membership inside one organization. The workspace must belong to it, and the user must be a member of it. Even a bug can't create a cross-tenant membership.
- **Disabled accounts:** they lose access immediately (`CurrentUser` checks the account on every call), not only when their token expires.
- **Not yet:** inviting people, changing roles, removing members. For now, tests add members directly in the database.

## Authentication

- **Access token:**
  - an HS256 JWT valid for 15 minutes, signed with `APP_JWT_SECRET` (32+ bytes);
  - claims are `sub` (user id), `email`, `iss` = `karthik-docs`, `iat`, `exp` and `jti`;
  - roles are deliberately left out: they're looked up per request.
  - The app keeps it in memory and sends it as `Authorization: Bearer …`.
  - If `APP_JWT_SECRET` isn't set, a random key is used for that run (with a warning), so sign-ins end on restart. Always set it outside local development.
- **Refresh token:**
  - 256 random bits, stored only as a SHA-256 hash;
  - it lives in the `kd_refresh` cookie: `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`, 14 days.
  - **Every refresh rotates it.** Presenting an already-used token means it was copied, so the whole sign-in session (token family) is revoked and the user must sign in again.
  - Logout revokes the session.
  - The app must send one refresh at a time (for example, one tab refreshes and the others wait). Two simultaneous refreshes with the same token count as reuse.
- **CSRF:** access tokens are never sent automatically, so they're not exposed. The cookie endpoints are protected by `SameSite=Strict` plus a required `X-Requested-With` header: a cross-site page can't send that header, and a cross-origin script would need to pass CORS first.
- **CORS:** only the origins in `APP_CORS_ORIGINS` are allowed (default `http://localhost:5173`), with credentials. Never `*`.
- **Passwords:** BCrypt, stored as `{bcrypt}…` so the algorithm can change later. Unknown emails take as long as wrong passwords and get the same answer.
- **Rate limits** (in memory, per API instance; `app.auth.rate-limit.*`):

  | What | Limit | Window |
  |---|---|---|
  | Login, per IP | 20 | 5 minutes |
  | Login, per email | 5 | 5 minutes |
  | Register, per IP | 10 | 1 hour |
  | Refresh, per IP | 60 | 5 minutes |

  Over the limit you get 429 with `code: rate_limited` and a `Retry-After` header. With several API instances, move this to a shared store.

### Not yet: needed before public sign-up

- Email verification, and abuse protection on registration.
- An absolute cap on session length. Today each refresh extends the session by another 14 days.
- Cleanup of expired refresh-token rows.
- Forwarded-header support, so rate limits see the real client IP behind a proxy.

## Error format

Every error is RFC 9457 problem details (`application/problem+json`): `type`, `title`, `status`, `detail` and `instance`, plus:
- `code`: stable and machine-readable, e.g. `not_found`, `validation_failed`, `internal_error`;
- `timestamp`;
- `errors`: field → message, for validation failures only.

Throw `ApiException(status, code, message)` for deliberate errors. Unexpected exceptions are logged and answered without internal details.

## Database

- **Schema:** Flyway owns it (`src/main/resources/db/migration`). Hibernate only validates against it (`ddl-auto: validate`).
- **Migrations so far:**
  - `V1__baseline.sql`;
  - `V2__users_and_refresh_tokens.sql`;
  - `V3__organizations_and_workspaces.sql`;
  - `V4__documents_versions_audit.sql`.
