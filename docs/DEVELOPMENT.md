# Development guide

Everything you need to run Karthik Docs on your machine, change it and test it.

- [1. Prerequisites](#1-prerequisites)
- [2. Run the app](#2-run-the-app)
- [3. The PDF renderer (optional)](#3-the-pdf-renderer-optional)
- [4. Tests](#4-tests)
- [5. Conventions](#5-conventions)
- [6. Common tasks](#6-common-tasks)
- [7. Troubleshooting](#7-troubleshooting)

## 1. Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Node.js | 20 or newer (CI uses 22) | The editor, the checks, the renderer |
| Java (JDK) | 21 | The API |
| Maven | 3.9 | Building and testing the API |
| Chrome or Edge | any recent | The renderer, locally (optional) |
| Docker | optional | Only for the Docker Compose path and production images |

No database to install: the API's local launcher starts an embedded PostgreSQL.

## 2. Run the app

```bash
npm install                      # once

# Terminal 1: the API, http://localhost:8090
cd backend
mvn spring-boot:test-run

# Terminal 2: the editor, http://localhost:5173
npm run dev
```

```mermaid
flowchart LR
  B["Browser<br/>localhost:5173"] --> V["Vite dev server<br/>:5173"]
  V -- "proxies /api" --> S["Spring Boot<br/>:8090"]
  S --> P[("Embedded PostgreSQL<br/>:5433, data in backend/.local")]
  S -. "only for generation" .-> R["Renderer<br/>:3100"]
```

- **The launcher.** `mvn spring-boot:test-run` runs `LocalDevApplication` from the test sources, so it never ships. It starts PostgreSQL on port 5433 and keeps the data in `backend/.local/postgres` between runs.
- **Stopping it.** Use **Ctrl+C** in the same terminal; killing only the Maven process leaves the app and PostgreSQL running.
- **The proxy.** Vite sends `/api` to `http://localhost:8090`, so the browser sees one origin and the refresh cookie just works. Point it elsewhere with `VITE_API_PROXY`.
- **API documentation.** Swagger is at http://localhost:8090/swagger-ui.html. Sign in with `POST /api/v1/auth/login`, then click **Authorize** and paste the `accessToken`.
- **With Docker instead.** `cd backend && docker compose up -d && mvn spring-boot:run` uses a PostgreSQL container, and the API runs on port 8080.

The editor alone (no backend) also works. If the API can't be reached, the app offers a local mode where drafts are kept in the browser.

## 3. The PDF renderer (optional)

Only needed for **Generate from data → Separate PDF files** and the generation API.

```bash
cd renderer
npm install

# Windows (PowerShell): use the Edge or Chrome you already have
$env:CHROMIUM_PATH = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
$env:LAYOUT_URL = "http://localhost:5173/layout.html"
node server.mjs                                  # http://localhost:3100

# macOS / Linux: download Playwright's Chromium once, then run
npx playwright-core install chromium
LAYOUT_URL=http://localhost:5173/layout.html node server.mjs
```

| Setting | Default | Meaning |
|---|---|---|
| `PORT` | `3100` | The API expects it here (`APP_GENERATION_RENDERER_URL`) |
| `CHROMIUM_PATH` | Playwright's own | A Chrome or Edge executable |
| `LAYOUT_URL` | `http://app:8080/layout.html` | The editor's layout page, for API jobs. Locally, the Vite one |
| `CONCURRENCY` | `2` | PDFs made at the same time. Use `1` on a small machine |

## 4. Tests

| Command | What it checks | Time |
|---|---|---|
| `npm run verify` | The editor's `.docx` import/export (in jsdom), records parsing, the Excel reader | ~30 s |
| `npm run build` | The editor and `layout.html` build | ~15 s |
| `cd backend && mvn test` | All API integration tests, against a real embedded PostgreSQL and a fake renderer | 2–3 min |

- **Where the backend tests are:** `backend/src/test/java/…/*IntegrationTests.java`. Each starts the app on a random port and calls it over HTTP, the way a client would.
- **CI:** [.github/workflows/ci.yml](../.github/workflows/ci.yml) runs the three commands above on every push and pull request, then builds both production images.
- **Layout and Word-fidelity changes** can't be fully tested automatically. Open the result in Microsoft Word and compare it with the original.

## 5. Conventions

- **Small, focused changes.** The editor is a single large file; change the part you need and leave the rest.
- **LF line endings and 2-space indentation** (enforced by `.gitattributes`).
- **Comments say why.** Put a short comment above anything non-obvious, explaining the reason, not restating the code.
- **Don't reorder OOXML.** In `buildDocx`, the order of XML children follows Word's schema. Changing it produces files Word refuses to open.
- **Migrations are permanent.** Add a new `V<n>__description.sql`; never edit one that has been applied anywhere.
- **Access checks first.** Every service method that touches tenant data starts with a `PermissionService` (or `DocumentService.requireAccess`) check.
- **Errors have codes.** Throw `ApiException(status, "snake_case_code", "A sentence for people.")`. Clients rely on the code; people read the message.
- **Tests come with the change.** Add backend behaviour to an `*IntegrationTests` class; add editor import/export behaviour to `verify/`.
- **Docs come with the change too.** Update the guide in `docs/` that describes what you changed.

## 6. Common tasks

**Add an API endpoint**
1. **DTOs:** add request/response records to the feature's `*Dtos.java`.
2. **Logic:** add a service method: permission check first, then the logic, then `ApiException` for problems.
3. **Endpoint:** add a controller method; get the user with `currentUser.id(jwt)`.
4. **Tests:** add an integration test: the happy path, a bad request and another tenant's access (404).
5. **Docs:** it appears in Swagger automatically; update `backend/README.md` if it's a new area.

**Change the database**
1. **Migration:** add `backend/src/main/resources/db/migration/V<next>__what_it_does.sql`.
2. **Check:** run `mvn test`; Flyway applies it to the test database.

**Change the editor**
1. **Find the code:** search `src/WordDocumentEditor.jsx` for the banner of the part you need (see [ARCHITECTURE.md](ARCHITECTURE.md#2-the-editor)).
2. **Check:** run `npm run verify` and try it in the browser. For import/export changes, open the file in Word.

## 7. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `npm run build` fails on Windows with *No matching HTML proxy module* | A Vite issue with lowercase drive letters. Run the build from `C:\…` (capital C), e.g. in PowerShell after `Set-Location C:\path\to\kDocs` |
| Port 8080 is busy | Use `mvn spring-boot:test-run`, which runs on 8090, or set `SERVER_PORT` |
| "Too many attempts. Please wait a few minutes" while testing sign-ups | The in-memory rate limit. Restart the API, or sign in with an existing account |
| The API crashes with an out-of-memory log (`hs_err_pid*.log`) | Give it an explicit heap: `mvn spring-boot:test-run -Dspring-boot.run.jvmArguments=-Xmx512m`, and close other heavy apps |
| Generation jobs fail with "The PDF service isn't running" | Start the renderer (§3) |
| API jobs fail to lay out | The renderer's `LAYOUT_URL` must point at a running editor (`http://localhost:5173/layout.html` locally) |
| PostgreSQL still running after stopping the API | It was killed rather than stopped with Ctrl+C. Run `pg_ctl -D backend/.local/postgres stop`, using the `pg_ctl` from the embedded PostgreSQL folder in your temp directory |
