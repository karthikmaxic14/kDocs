# Architecture

How Karthik Docs is put together, for developers joining the project. Start with the overview, then read the part you'll be working on.

- [1. Overview](#1-overview)
- [2. The editor](#2-the-editor)
- [3. The app around the editor](#3-the-app-around-the-editor)
- [4. The backend](#4-the-backend)
- [5. Generating documents from data](#5-generating-documents-from-data)
- [6. Data model](#6-data-model)
- [7. Security](#7-security)
- [8. Known limits](#8-known-limits)

## 1. Overview

```mermaid
flowchart TB
  subgraph Browser
    UI["App shell<br/>sign-in, documents, generated files"]
    ED["WordDocumentEditor<br/>layout, .docx import/export"]
    UI --> ED
  end
  subgraph Server
    API["Spring Boot app<br/>REST API + serves the built editor"]
    WK["GenerationWorker<br/>@Scheduled, every 3 s"]
    RD["Renderer (Node)<br/>headless Chromium"]
    PG[("PostgreSQL<br/>users, tenants, documents,<br/>versions, audit, jobs")]
    FS[("Files volume<br/>generated PDFs and .docx")]
  end
  ED -- "load / save draft JSON" --> API
  UI -- "REST /api/v1" --> API
  API --> PG
  WK --> PG
  WK -- "POST /pdf, POST /layout" --> RD
  RD -- "GET /layout.html" --> API
  WK --> FS
```

Three things to keep in mind:

1. **The browser owns layout.** Pagination, `.docx` import and `.docx` export all run in the editor. The server never parses a document: it stores the editor's JSON draft as-is (`documents.content`, JSONB).
2. **One deployable app.** The Spring Boot app serves both the API and the built editor from one origin, so there's no CORS in production.
3. **The renderer is internal.** It has no public port. Only the app's worker calls it.

## 2. The editor

`src/WordDocumentEditor.jsx` is one large file in four parts. Search for the banner comments:

| Banner | Contents |
|---|---|
| `PART 1 — DOCX WRITER` | `buildDocx` and helpers: ZIP writer, paragraphs, runs, tables, headers/footers, styles, numbering |
| `PART 1B — DOCX READER` | `readDocx`: styles and themes, lists, tables, pictures, fields, headers/footers, sections |
| `PART 2 — OTHER FORMATS` | HTML and Markdown conversion, downloads |
| `PART 3 — LOOK` | The editor's stylesheet (`CSS`) and small UI pieces (buttons, colour picker, menus) |
| `PART 4 — THE EDITOR` | The React component: state, layout, commands, toolbar, dialogs |

Equations live in `src/eqmath.js` (LaTeX subset to MathML on screen and OMML in Word).

### 2.1 Pagination: one editable layer over page sheets

```mermaid
flowchart TB
  subgraph pages[".kwx-pages"]
    P1[".kwx-page 1<br/>header, footer, border"]
    G1[".kwx-gap"]
    P2[".kwx-page 2"]
    G2[".kwx-gap"]
    P3[".kwx-page 3"]
  end
  DOC[".kwx-doc: ONE contentEditable<br/>floating over all the pages"]
  DOC -. "absolutely positioned on top" .-> pages
```

- **One `contentEditable` for the whole body.** Splitting the body per page would break the caret, the selection and undo, so a single `.kwx-doc` floats over N page sheets.
- **`layout()` creates the page breaks.** It walks the top-level blocks. When a block would cross a page bottom, it gets a `margin-top` that pushes it onto the next sheet.
- **Word's rules are reproduced:**
  - space before/after collapses to the larger of the two;
  - space before is dropped at the top of a page;
  - keep-with-next;
  - per-font line heights measured in Word (`LINE_METRIC`).
- **`measure()` is the per-edit pass.** It fixes tables and pictures, renumbers lists, recomputes table sums, lays out tabs, runs `layout()`, rebuilds the table of contents and updates the word and page counts.
- **Headers and footers sit outside the body.** They live in their own bands (`.kwx-hf-band`) on each sheet. Only the band being edited is a live `contentEditable` (`.kwx-hf-edit`); the others show a rendered preview.

### 2.2 Import and export

- **Export (`buildDocx(bodyElement, opts)`):** takes a DOM element and returns `.docx` bytes. It writes a STORE ZIP with CRC32 and the OOXML parts itself, with no dependencies.
  - **Never reorder XML children** in the run, paragraph and table property builders. Word enforces the schema's child order and rejects files that break it, so the current order was set by an XSD validator.
- **Import (`readDocx(arrayBuffer)`):** resolves style chains, theme fonts and colours, numbering, tables (grid widths, merges), pictures (inline and anchored), fields (PAGE, NUMPAGES, DATE, FILENAME, SUM), headers and footers, page setup and borders, and equations.
  - If the reader throws, the app falls back to `mammoth`, which keeps semantics only.
  - Bump `IMPORT_VERSION` when the reader's output changes meaningfully.

### 2.3 The storage seam

The editor doesn't know about the server. It takes a `storage` prop shaped like `window.storage`:

```js
<WordDocumentEditor
  key={docId}                        // remount to open another document
  docKey={docId}
  storage={{ get: async (key) => ({ value }), set: async (key, json) => {} }}
  onSaveState={({ status }) => {}}   // "saving" | "saved" | "failed"
  generator={{ submit, jobsHref }}   // optional: "Separate PDF files"
/>
```

- **What a save sends:** a JSON string with `html`, page setup, header and footer HTML, page border and the variable list. Pictures are embedded as base64.
- **When it saves:** `scheduleSave()` saves 1 s after the last edit, and a pending save runs immediately when the editor unmounts. The draft is always built from the latest state.
- **The adapters** are in `src/storage/`:
  - `ApiStorageAdapter` (server documents): one request in flight; revision-checked with `If-Match`; a conflict stops saving instead of overwriting; failed drafts are kept in localStorage for recovery.
  - `LocalStorageAdapter`: keeps the draft in the browser only.

### 2.4 Variables

`${Name}` anywhere in the text (body, headers, footers) is a field. The Variables panel lists them.

- **Filling them in:** `substituteVariables(root, values)` fills in a copy for the preview, for generation and for Word files. The document itself is never changed.
- **Built-in fields** fill themselves: `${Current date}`, `${Current time}`, `${Document name}`.

## 3. The app around the editor

| Path | Role |
|---|---|
| `src/App.jsx`, `src/router.js` | Hash routes (`#/`, `#/doc/<id>`, `#/generated`), so any static host works |
| `src/auth/AuthContext.jsx` | Session state: access token in memory only, refresh cookie handled by the browser |
| `src/api/apiClient.js` | Every API call; one refresh at a time (Web Locks), one retry on 401 |
| `src/workspace/ActiveWorkspace.jsx` | The workspace chosen in the top bar |
| `src/pages/DocumentsPage.jsx` | List, search, create, rename, duplicate, delete |
| `src/pages/DocumentEditorPage.jsx` | One server document in the editor, with save status, conflict and restore banners |
| `src/pages/GeneratedFilesPage.jsx` | Generation jobs by date, with progress and downloads |
| `src/generate/` | Pure functions: `xlsx.js` reads workbooks as Excel shows them; `records.js` parses CSV/JSON and matches columns to fields |
| `src/layout/main.jsx`, `layout.html` | The headless layout page used by the renderer for API jobs (§5) |

![The documents list](images/documents.png)

## 4. The backend

Java 21 and Spring Boot 4.2, with PostgreSQL and Flyway, organised as a modular monolith under `backend/src/main/java/com/karthikdocs/`:

| Package | Responsibility |
|---|---|
| `auth` | Register, login, refresh, logout, me; JWT access tokens; rotating refresh tokens |
| `organization`, `workspace` | The tenant model: organizations, workspaces, memberships, roles |
| `permission` | `PermissionService`: the one place that decides access |
| `document` | Documents, revision-checked saves, versions |
| `generation` | Jobs: submit, the scheduled worker, the renderer client, files and ZIPs |
| `audit` | The audit log |
| `security`, `config`, `common` | Security config, CSP, static files, errors (RFC 9457), rate limits, request ids |

**Request flow and conventions:**

- **Layers:** controller → service → `JdbcTemplate` or Spring Data → PostgreSQL. Services throw `ApiException(status, code, message)`, and `ApiExceptionHandler` turns it into a problem-details body with a stable `code`.
- **Access checks:** services start with a `PermissionService` check (or `DocumentService.requireAccess`). A non-member gets **404** (the thing "doesn't exist" for them); a member with too low a role gets **403**.
- **Schema changes:** only through a new Flyway migration in `src/main/resources/db/migration/`. Never edit an applied one.

### 4.1 Authentication

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  B->>A: POST /auth/login {email, password}
  A-->>B: {accessToken (15 min)} + Set-Cookie kd_refresh (HttpOnly, SameSite=Strict)
  B->>A: GET /api/v1/... Authorization: Bearer accessToken
  Note over B,A: 15 minutes later
  B->>A: POST /auth/refresh (cookie + X-Requested-With)
  A-->>B: new accessToken + rotated refresh cookie
  Note over A: a reused refresh token revokes the whole session
```

### 4.2 Tenants and roles

- **Organization roles:** `OWNER`, `ORG_ADMIN`, `ORG_MEMBER`.
- **Workspace roles:** `WORKSPACE_ADMIN`, `EDITOR`, `VIEWER`.
- **Registration** creates the user, their organization and a "General" workspace in one transaction.
- **Isolation in the database:** composite foreign keys (`id, organization_id`) mean a row can't point at another tenant's data, even through a bug.

### 4.3 Documents

- **Saves:** `PUT /documents/{id}/content` with `If-Match: "<revision>"`. A stale revision gets **409** with the current revision; it's never overwritten.
- **Versions:** a snapshot is kept automatically at most every 10 minutes, plus named versions on request.
- **Deletes** are soft deletes.

## 5. Generating documents from data

One template plus N rows gives N PDFs, and optionally N Word files. Jobs are queued, worked on in the background, and stored by date.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (editor)
  participant X as API client (no browser)
  participant A as API
  participant W as GenerationWorker
  participant R as Renderer
  participant F as Files

  alt From the editor
    B->>B: fill each row, lay out pages, build .docx (optional)
    B->>A: POST /documents/{id}/generations (gzip: pages + fonts once)
    A->>F: input.json.gz
  else From the API
    X->>A: POST /generations {templateId, records | Excel/CSV file}
    A->>F: data.json.gz (template draft + data)
  end
  A-->>B: 202 QUEUED
  loop every 3 s
    W->>A: claim oldest QUEUED job (FOR UPDATE SKIP LOCKED)
  end
  opt API job
    W->>R: POST /layout {template, data}
    R->>R: open layout.html (the editor), fill and lay out every row
    R-->>W: the same pages the editor would send
  end
  loop each row
    W->>R: POST /pdf {html, width, height}
    R-->>W: PDF
    W->>F: yyyy/mm/dd/job/Name.pdf (+ Name.docx)
  end
  W->>A: DONE, files listed, expires in 30 days
```

**Design decisions:**

- **Same layout everywhere.** API jobs are laid out by the real editor running in headless Chromium (`layout.html`), not a second implementation. A test confirmed that the page HTML for 30 Excel rows was identical to what the browser sends.
- **Small uploads.** Each page carries only its own content, and fonts and pictures are sent once per job. A 43-page template × 30 rows uploads as about 0.35 MB.
- **Safe rendering.**
  - **PDF renders:** JavaScript off, every network request refused, a fresh browser context each time.
  - **Layout page:** it runs JavaScript, so only GET requests for the app's own files are allowed (never `/api/`), and the CSP allows only the app's scripts.
- **Restart-safe.** A job interrupted by a restart is queued again, up to 3 times.
- **Retention.** An hourly task deletes files older than 30 days, and the job stays listed as expired.

![Matching the spreadsheet's columns to the template's fields](images/generate-match.png)

The API reference, with curl examples, is in [GENERATION-API.md](GENERATION-API.md).

## 6. Data model

```mermaid
erDiagram
  users ||--o{ refresh_tokens : has
  users ||--o{ organization_members : "belongs via"
  organizations ||--o{ organization_members : has
  organizations ||--o{ workspaces : has
  workspaces ||--o{ workspace_members : has
  users ||--o{ workspace_members : "belongs via"
  workspaces ||--o{ documents : contains
  documents ||--o{ document_versions : "snapshots"
  documents ||--o{ generation_jobs : "template of"
  organizations ||--o{ audit_logs : records

  documents {
    uuid id
    uuid organization_id
    uuid workspace_id
    text name
    jsonb content "the editor's draft, unchanged"
    bigint revision "If-Match"
  }
  generation_jobs {
    uuid id
    text status "QUEUED RUNNING DONE FAILED EXPIRED"
    int total
    int done
    jsonb files "name, size"
    text storage_dir "yyyy/mm/dd/job"
    timestamptz expires_at
  }
```

The migrations in `backend/src/main/resources/db/migration/` (`V1`–`V6`) are the full schema.

## 7. Security

| Concern | How it's handled |
|---|---|
| Tokens | Access token only in memory; refresh token in an HttpOnly, SameSite=Strict cookie, rotated, with reuse detection |
| CSRF | Cookie endpoints require `X-Requested-With` |
| Cross-tenant access | `PermissionService` on every request, plus composite foreign keys in the database |
| Browser hardening | CSP (scripts and connections same-origin), `nosniff`, `X-Frame-Options: DENY`, Referrer and Permissions policies |
| Uploads | Size caps before and after decompression; fonts and pictures only as `data:` URLs |
| Abuse | Rate limits on sign-in and registration; at most 5 waiting generation jobs per person |
| Production config | The `prod` profile refuses to start without its required secrets; Swagger is off unless `API_DOCS_ENABLED=true` |

The full checklist is in [DEPLOYMENT.md](DEPLOYMENT.md#7-security-checklist).

## 8. Known limits

- **Blocks taller than a page.** One block taller than a page (a very long table or picture) is pushed whole, not split across pages.
- **Undo.** It uses the browser's built-in undo, so table-layout changes (column widths, distribute, fit) can't be undone with Ctrl+Z.
- **The editing engine.** It is `contentEditable` plus `document.execCommand`. A move to ProseMirror or Lexical would keep `buildDocx` and `readDocx` (DOM in, DOM out) and replace `layout()` and the commands.
- **Word files from generation.** They are built by the export code, and Word lays them out again when it opens them, so page breaks can land slightly differently from the PDF.
