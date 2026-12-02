# Karthik Docs — Handover for an AI assistant

**State as of 28 November 2026.** This replaces the older handoff in `README.md` (July 2026, v0.3.0). Several of the README's statements are now out of date; where the two disagree, trust this file. In particular:

- Headers and footers are built.
- Import uses a custom reader, not mammoth.
- The component now imports one local module.

---

## 0. How to work on this project (read first)

You are continuing development of a browser-based Word-style editor. The person you're helping will paste code or files to you on request.

- **Ask for the exact section you need.** The main file is ~6,300 lines. Name the function you need (see §4) and ask for it. Don't ask for the whole file.
- **Reply with targeted patches, not rewrites.** For each change, give "find this exact block → replace with this", with enough context lines to be unique. Never re-emit the whole file.
- **Keep LF line endings.** A past rewrite introduced CRLF and had to be reverted. Keep 2-space indentation and the existing comment style: a short "why" comment above non-obvious code.
- **Verify every change against Word.** The goal of the project is fidelity with Microsoft Word. For layout, import or export changes, ask the user to:
  - run `npm run verify` (expected: all PASS);
  - open the exported `.docx` in Word and compare.
- **Don't "tidy" OOXML element order.** Word rejects files whose XML children are out of schema order (§6).

---

## 1. What it is

A React editor that opens `.docx`, edits on real paginated pages, and exports a real `.docx` that Word opens cleanly. It runs entirely in the browser: no server and no conversion service.

- **Stack:** React 18 and Vite 5.
- **Libraries:**
  - `fflate` (unzip on import);
  - `lucide-react` (icons);
  - `mammoth` (fallback only, when the custom reader throws);
  - `@fontsource/carlito` and `@fontsource/caladea`: open metric clones of Calibri and Cambria.
- **Editing engine:** one `contentEditable` element plus `document.execCommand`. This is deliberately zero-dependency; see the README §8 for the substrate trade-off.
- **Product name in the UI:** "Karthik Docs".

### Run

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # must succeed with no errors
npm run verify     # regenerates the writer extract + runs all Node checks (jsdom)
```

Development has been done on Windows 11 with Node 21 and Microsoft Word installed. Word is used to check fidelity.

---

## 2. File map

| Path | What |
|---|---|
| `src/WordDocumentEditor.jsx` | **Everything** except equations: writer, reader, CSS, editor component (~6,300 lines) |
| `src/eqmath.js` | Equation engine: LaTeX subset → MathML (screen) / OMML (Word), and OMML → LaTeX (import). Pure functions. |
| `src/main.jsx` | Mounts the component. Defines "Aptos Fallback" font faces (Calibri/Carlito scaled to Aptos widths). Shims `window.storage` → localStorage. |
| `verify/extract-writer.cjs` | Slices PART 1–2 out of the JSX (and inlines `eqmath.js`) into `verify/_writer.gen.js` so Node can test it |
| `verify/verify-import.cjs` | Main test suite: **94 checks**, all passing. Covers the import fidelity, round-trip, header/footer, table, TOC-adjacent, picture, equation and SUM cases listed in §5. |
| `verify/verify-headerfooter.cjs` | 15 header/footer export checks, all passing |
| `verify/verify-export.cjs`, `verify-pagebreaks.cjs` | Produce sample `.docx` files (no PASS/FAIL output) |
| `README.md` | Older handoff: background, pagination rationale, strategic notes |
| `docs/00-original-brainstorm.docx` | Original product brainstorm |
| `docs/DEPLOYMENT.md` | How to deploy, configure, upgrade, roll back, back up, restore and monitor; plus the security checklist |
| `Dockerfile`, `deploy/` | Production image; Compose stack (Caddy, app, PostgreSQL, backups); backup and restore scripts |
| `.github/workflows/ci.yml` | CI: editor checks, API tests, image build |
| `backend/` | The Spring Boot API: see `backend/README.md` and §3.7 |

### Sections inside `WordDocumentEditor.jsx`

Search for the banner comments:

| Banner | Contents |
|---|---|
| `PART 1 — DOCX WRITER` | ZIP writer, `buildDocx`, `blockXml`, `inlineXml`, `tableXml`, `tocXml`, `headerFooterXml`, `stylesXml`, numbering, table grid and SUM helpers |
| `PART 1B — DOCX READER` | `readDocx`, `bodyToHtml`, `readPPr`/`readRPr`, styles and theme resolution, `tableToNode`, drawings and shapes, fields, headers/footers, sections, page borders |
| `PART 2 — OTHER FORMATS` | Markdown and HTML conversion, `download` |
| `PART 3 — LOOK` | The whole `CSS` template string, plus module-scope UI pieces: `T` button, `Swatches` colour picker, `SymbolPicker`, `Drop` menu, palettes |
| `PART 4 — THE EDITOR` | `export default function WordDocumentEditor()`: state, layout, commands, toolbar JSX |

---

## 3. Architecture

### 3.1 Pagination: one editable layer over page sheets

- A single `.kwx-doc` `contentEditable` floats over N absolutely positioned `.kwx-page` sheets inside `.kwx-pages`. Splitting it per page would break the caret, the selection and undo.
- `layout()` walks the top-level blocks; list items count as individual units. When a block would cross a page bottom, it gets a `margin-top` that pushes it to the next sheet.
- Word rules that are reproduced:
  - **Space before/after collapse to the larger of the two.** This is exactly CSS margin collapsing, so `place()` sets a margin, measures, then corrects once.
  - **Space-before is dropped at the top of a page,** including after a hard break.
  - **Keep-with-next** (`data-kn`) moves a heading together with the first lines of the next paragraph.
  - **2 px of slack** at the page bottom, because Word rounds line heights.
- The original margins live in `data-mt`, and `layout()` resets to them before each pass.
- **Line height:** CSS `line-height` is a multiple of font size, but Word's "single" spacing depends on the font. `LINE_METRIC` holds factors measured in Word: Calibri/Aptos 1.221, Cambria 1.173, Arial/Times 1.149, and others. A paragraph's line height comes from its dominant run's font (`dominantRun`).
- **Known limit:** one block taller than a page (a huge table or picture) is pushed whole, not split across pages.
- `measure()` is the per-edit pass. In order, it:
  1. ensures there is a paragraph after each table and wraps loose pictures;
  2. renumbers list markers;
  3. positions top-and-bottom pictures;
  4. **recomputes table SUM fields** (`computeTableSums`);
  5. lays out tab stops (`layoutTabs`);
  6. runs `layout()`;
  7. rebuilds any **table of contents**;
  8. updates word and page stats.

### 3.2 Import: custom OOXML reader (`readDocx`)

`readDocx(arrayBuffer)` returns `{ html, section, hf, ... }`. It resolves:

- **Styles:** style chains, doc defaults, theme fonts and colours, and table-style paragraph properties. The default paragraph style applies when a paragraph names none.
- **Lists:** numbering becomes real `ul`/`ol` elements, with Word's marker text drawn by `li[data-mk]::before`.
- **Paragraph formatting:** tabs, borders and spacing.
- **Fields:** PAGE, NUMPAGES, DATE and FILENAME become live chips; `=SUM(...)` becomes a live sum. Other fields keep Word's cached text.
- **Pictures and shapes:** inline pictures; anchored and floating pictures (`placeAnchored`); `wps` shapes from `mc:AlternateContent`.
- **Tables:** grid widths into a `colgroup`, `gridSpan` as colspan, `vMerge` as rowspan, row heights, cell shading and vertical alignment, nested tables.
- **Headers and footers:** default, first-page and even-page parts, with their own relationships and pictures.
- **Section:** page size, margins, and the page border.
- **Equations:** `oMath` and `oMathPara` become editable `.kwx-eq` elements via `ommlToTex`.

If the reader throws, the app falls back to mammoth, which keeps semantics only. Bump `IMPORT_VERSION` when the reader's output changes meaningfully: drafts saved under an older version then show a "reopen the .docx" hint.

### 3.3 Export: hand-written OOXML writer (`buildDocx`)

`buildDocx(bodyElement, opts)` takes a DOM element and returns the `.docx` bytes (an uncompressed STORE zip with CRC32). It takes the cleaned editor DOM.

- **`opts`:**
  - page size, margins (`ml`, `mr`, `margin`);
  - headers and footers: `header`, `footer`, `headerFirst`, `footerFirst`, `headerEven`, `footerEven`, `evenOdd`;
  - `headerDist`, `footerDist`;
  - `pageBorder`.
- **Writes:**
  - styles, numbering and section properties;
  - header and footer parts, each with its own `_rels`, sharing `word/media`;
  - `settings.xml` when odd/even headers are on;
  - anchored pictures as `wp:anchor`;
  - TOC as a real `TOC` field with cached entries;
  - equations as OMML (namespace `m:`);
  - SUM as a `=SUM(ABOVE)` field with a number format.

### 3.4 Editor state worth knowing (inside the component)

- **Toolbar routing:**
  - `activeEd()` returns the open header/footer band if one is active, else the page.
  - `afterEdit()` dispatches to `hfInput()` or `touched()`.
  - `cmd(command, value, css)` is the general `execCommand` wrapper.
  - `withSel(fn)` restores the saved selection first.
- **Selection:**
  - `savedRange` is refreshed by `refresh()` on `selectionchange`, only while the caret is inside a document.
  - `refresh()` returns early while focus is inside `.kwx-picker` or `.kwx-dlg`. Without that, typing in a colour picker's hex box would unmount the Table bar.
- **Draft autosave:**
  - `scheduleSave()` waits 1 s after an edit, then writes the draft JSON string through the storage seam (below).
  - The draft holds `name`, `pageSize`, `margin`, `ml`, `mr`, `iv` (import version), `html`, `hfOn`, `firstDiff`, `headerHtml`, `footerHtml`, `headerFirstHtml`, `footerFirstHtml`, `headerDist`, `footerDist`, `evenOdd`, `headerEvenHtml`, `footerEvenHtml`, `pageBorder`, `variables` and `at`.
  - `variables` (the user's own variable names, an array of strings) was added later and is optional: older drafts without it load fine. Pictures are embedded as base64 inside `html`, so drafts can be several MB.

### 3.5 Storage seam (how a host page plugs in storage)

The editor takes three optional props. With none, it behaves exactly as before: `window.storage`, key `kwx-doc-v1`.

| Prop | Meaning |
|---|---|
| `storage` | An object shaped like `window.storage`: `get(key)` returns `{ value }` or throws; `set(key, string)` saves. |
| `docKey` | The key this document's draft is stored under. |
| `onSaveState` | Called with `{ status: "saving" \| "saved" \| "failed", at, result, error }`. |
| `onNewDocument` | If given, the editor's **New** button calls it instead of clearing the current document. The app uses it to create a new server document. |

- **Leaving never drops a save.** A save still waiting on its 1-second timer runs immediately when the editor unmounts. The draft is built synchronously in a layout-effect cleanup, while the page is still in the DOM.
- **Opening never saves.** Values set while loading a draft (page border, variable list, name) don't count as edits.
  - The change effects compare with the previous value rather than using a "first run" flag, because React runs effects twice on mount in development and a flag would then save on every open.
  - The title box saves only when the user types in it.
- **Loading happens once, when the editor mounts.** To open another document, remount it: `<WordDocumentEditor key={docId} docKey={docId} storage={adapter} />`.
- **Load errors:** if `get` throws an error with `notFound: true`, the editor starts fresh. Any other load error from a host storage stops autosaving, so the sample text can never be saved over a real document.
- **Save errors** carrying a `userMessage` show it in the editor's status note.
- **Adapters** live in `src/storage/`:
  - `LocalStorageAdapter`: today's behaviour. A full browser store gives a "quota" error with a message for the user.
  - `ApiStorageAdapter`: for `GET /api/v1/documents/{id}` (`{ revision, content }`) and `PUT /api/v1/documents/{id}/content` with `If-Match`.
    - **Saving:** one save in flight; queued edits collapse to the newest draft; the revision moves on only after the server confirms. A 409/412 stops all further saves.
    - **Tokens:** on a 401 it refreshes the access token and retries once.
    - **The device copy (`kwx-recovery-{id}` in localStorage):** failed drafts are kept there. A session clears only a copy it wrote or restored itself, never one left by an earlier session.
    - **Offline:** saves retry with backoff.
    - **Status reports (`onStatus`):** saving, saved, offline, conflict, failed.
    - **`keepMine()`:** after a conflict, saves the kept copy on top of the latest revision.
    - **`restoreLocalCopy: true`:** loads the device copy at the revision it was based on, so it conflicts rather than overwrites if the server moved on.
    - **`busy`:** true while a save is pending.
  - `createDocumentStorage({ mode })` chooses between the two.
- **Backend:** see §3.7. The app's document pages use it (§3.6).

### 3.6 App shell: sign-in, documents and the editor

`src/main.jsx` renders `src/App.jsx`, not the editor directly. The editor file is unchanged.

- **`src/api/apiClient.js`:** all API calls.
  - The access token is kept **in memory only**.
  - A 401 triggers one automatic refresh and retry.
  - Refreshes are serialised across tabs with Web Locks (`navigator.locks`), because concurrent refreshes would trip the server's reuse detection.
  - Errors come back as `ApiError` with `status`, `code`, `fieldErrors` and `retryAfter`.
- **`src/auth/AuthContext.jsx`:** the state is `loading` → `signedOut` | `signedIn` | `local`.
  - On start, a silent refresh from the cookie signs the user back in.
  - "Continue without an account" gives today's local-only editor.
- **`src/pages/AuthPage.jsx`:** sign in and create account. Server field errors show under their fields.
- **`src/components/AccountBar.jsx`:**
  - shows the organization/workspace picker (the choice is remembered per user), your role, your name and sign out;
  - in local mode, a note that documents stay in this browser.
- **Product name:** set in `src/appInfo.js`.
- **Dev proxy:** `vite.config.js` proxies `/api` to the backend (default `http://localhost:8090`; override with `VITE_API_PROXY`), so the browser sees one origin.
- **Routes:** in `src/router.js`, as hash URLs, so any static host works without rewrites: `#/` is the documents list and `#/doc/<id>` is the editor.
- **`src/workspace/ActiveWorkspace.jsx`:** the workspace picked in the account bar, shared by the bar and the pages. Changing it goes to that workspace's documents.
- **`src/pages/DocumentsPage.jsx` (Milestone 5):** the workspace's documents.
  - Newest first, with search as you type and "show more".
  - New, open, rename in place, duplicate, and delete with confirmation.
  - Viewers can't create, rename or delete.
  - It refreshes when the `kd:document-saved` window event fires, because a document's last save can finish just after you've left it.
- **`src/pages/DocumentEditorPage.jsx` (Milestone 5):** one server document. The unchanged editor runs with an `ApiStorageAdapter` (`key={id:mount}` remounts it).
  - **Document bar:** back to Documents, plus a save pill: Saved, Saving…, "Offline: will save when back online", "Not saved: changed elsewhere", Not saved, View only.
  - **Conflict banner:** **Reload latest** remounts on the server copy; your copy stays on the device and is offered again. **Keep my version** calls `adapter.keepMine()`.
  - **Restore banner:** offered when an earlier session left unsaved changes on this device. **Restore** remounts with `restoreLocalCopy`; **Discard** deletes the copy.
  - **Viewers:** a storage that refuses saves, plus a notice.
  - **Leaving:** a `beforeunload` warning while a save is pending.
  - **New:** the editor's New button creates a server document.
- **Tested end to end in a browser:**
  - sign up; create, type, and save;
  - Back less than 1 second after typing still saves;
  - rename (title box and list), duplicate, delete;
  - conflict resolved both ways;
  - offline, then saving by itself;
  - restore after a reload;
  - New making a new document.

  Viewer read-only mode isn't covered by the browser test yet: there's no invite UI to make a viewer.

### 3.7 Backend (`backend/`)

- **Status:** Milestones 1–6 are done: foundation, authentication, organizations and workspaces, documents, the app connected to them, and deployment readiness. **How to deploy, back up, upgrade and roll back is in `docs/DEPLOYMENT.md`.**
- **Production (Milestone 6):**
  - **One deployable:** the API also serves the built editor (`StaticWebConfig`; `/assets` cached for a year, `index.html` revalidated), so it's same-origin with no CORS.
  - **`prod` profile (`application-prod.yml`):**
    - required settings are checked before anything starts (`ProductionSettingsCheck`), and there's no throwaway signing key (`require-jwt-secret`);
    - Flyway is strict about newer schemas (`ignore-migration-patterns: ""`), so an older release refuses a database a newer one migrated;
    - forwarded headers are trusted (it runs behind the proxy only), Swagger is off, health details are hidden, logs are JSON (ECS), and shutdown is graceful.
  - **Every response:** a Content Security Policy (scripts and connections same-origin; inline styles and `data:`/`blob:` pictures allowed because the editor needs them; no framing), plus `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy` and `Permissions-Policy`.
  - **Request ids:** `RequestIdFilter` adds `X-Request-Id` to every response; the id is also in every log line and every error body.
  - **Containers:**
    - `Dockerfile` (Node build, then Maven build, then a non-root JRE 21 image with a health check);
    - `deploy/docker-compose.prod.yml` (Caddy HTTPS proxy, app, PostgreSQL 18, nightly backup);
    - `deploy/backup/backup.sh` and `restore.sh`.
  - **CI:** `.github/workflows/ci.yml` runs the editor checks, `mvn verify`, and the image build.
  - **Verified on the dev machine (no Docker there):**
    - the real jar in the prod profile refuses to start without required settings, and names them;
    - it serves the editor, and a full browser flow ran under the CSP with zero violations;
    - backup → restore into a scratch database matched row for row;
    - an older release refused a newer schema.

  The Docker image itself is built by CI, not locally.
- **Documents:**
  - create, list (search and paging), get, save content, rename, duplicate, soft delete, versions, audit log;
  - drafts are stored unchanged in JSONB, up to 20 MB, with pictures embedded for now;
  - saves are revision-checked (`If-Match`): a stale save gets 409 `revision_conflict` with `currentRevision`, never an overwrite;
  - an automatic version snapshot at most every 10 minutes, plus named ones on request.

  The app's document pages (Milestone 5, §3.6) load and save through it.
- **Tenant model:**
  - organizations → workspaces, with memberships and roles;
  - `PermissionService` decides all access: non-members get 404, too low a role gets 403;
  - composite foreign keys stop cross-tenant memberships in the database itself;
  - registration creates the user, an owned organization and a "General" workspace in one transaction;
  - `/auth/me` returns the organizations and their visible workspaces.
- **Authentication:**
  - register, login, refresh, logout and me under `/api/v1/auth`;
  - 15-minute HS256 access tokens (`APP_JWT_SECRET`);
  - rotating refresh tokens kept as hashes in a `kd_refresh` HttpOnly, SameSite=Strict cookie, with reuse detection that revokes the whole session;
  - CSRF protection on the cookie endpoints via a required `X-Requested-With` header;
  - CORS limited to `APP_CORS_ORIGINS`;
  - in-memory rate limits.

  Details and remaining gaps are in `backend/README.md`. The editor must send one refresh at a time: concurrent refreshes count as reuse.
- **Stack:** Java 21, Spring Boot 4.2.0, Maven, PostgreSQL 18, Flyway 12, springdoc 3.2.1.
- **What it has:**
  - `/actuator/health`;
  - `/api/v1/info`;
  - one RFC 9457 problem-details error format (`ApiExceptionHandler`, `ApiException`);
  - OpenAPI;
  - a baseline migration only.
- **Tests:** `mvn test` boots the app against a real **embedded PostgreSQL** (zonky). This machine has no Docker, so Testcontainers isn't used.
- **Running it:**
  - `mvn spring-boot:test-run` runs it locally without Docker, on port **8090**, because Apache owns 8080 on the dev machine.
  - `docker-compose.yml` + `mvn spring-boot:run` is the Docker path, on 8080.
- **Next milestones:** authentication, then the tenant model, then document persistence. See `backend/README.md`.

---

## 4. DOM contract: classes and data attributes

Most features are encoded as markup in the editable DOM. The reader produces it, the editor edits it, and the writer consumes it. **Change all three together.**

| Markup | Meaning |
|---|---|
| `p.kwx-w` | Paragraph imported from Word (exact geometry) |
| `data-sp="before,after,line,rule"` | Paragraph spacing in twips, written back verbatim. `rule` is `auto`, `exact` or `atLeast`; `line` 240 = single. |
| `data-mt` | Base `margin-top`, restored by `layout()` |
| `data-kn` | Keep with next |
| `data-tabs` / `data-dts` | Tab stops (`val:pos:leader;…`) / default tab width |
| `data-bdr` | Paragraph border spec |
| `li[data-mk]` | List marker text; `data-mkf` / `data-mkt` hold the template and format used to renumber |
| `div.kwx-pb[data-pb]` | Hard page break (`contenteditable=false`, selectable) |
| `.kwx-mk` | Paragraph-mark strut after a trailing `<br>` |
| `img[data-anchor]` | Picture placement. `abs` = absolute; `1` = floating with text wrap; `tb` = top-and-bottom. Positioned with `data-ax`, `data-ar`, `data-y`, `data-dist`, `data-halign`, `data-dt`, `data-db`. |
| `span.kwx-shape` | Word drawing shape |
| `span.kwx-ph` | Picture placeholder (exported as a grey picture of the same size) |
| `table.kwx-w`, `colgroup > col[style=width]` | Imported table and its column widths, in px. Export uses the colgroup when its column count matches the grid. |
| `td[colspan]`, `td[rowspan]` | Merges; the writer emits `gridSpan` and `vMerge` |
| `tr[data-trh]`, `tr[data-exact]` | Row height in twips / exact rule |
| `table.kwx-no-border` | Borders hidden |
| `tr[data-total]` | Total row created by the Σ menu |
| `span.kwx-fld[data-fld]` | Live field: `PAGE`, `NUMPAGES`, `DATE`, `FILENAME` or `SUM`. For `SUM`, `data-dir` is ABOVE, LEFT, BELOW or RIGHT, and `data-fmt` is `prefix\|decimals\|comma\|pct`. |
| `div.kwx-toc[data-levels]` | Table of contents. `data-key` caches the last build; entries are `p.kwx-toc-e.lN[data-i]`. |
| `span.kwx-eq[data-tex][data-display]` | Equation: LaTeX source, inline (0) or display (1); contains rendered `<math>` |
| `.kwx-hf` with `.z.l` / `.z.c` / `.z.r` | Header/footer tabbed line with left/centre/right zones |
| `mark.kwx-hit` | Find highlights; stripped before save and export |
| `${Name}` (plain text) | A template variable. There is deliberately **no markup**: the token is ordinary text in whatever run it sits in, so it keeps that formatting and exports to Word as text. The editor tints it on screen with the CSS Custom Highlight API (`paintVariableHighlights`, highlight name `kwx-var`). `VAR_RE` finds tokens, including ones split across runs within one paragraph. |

---

## 5. Feature inventory

Every item below was verified in the running app (headless Edge driven by playwright-core) and, for export, by opening the result in Word.

**Text and paragraphs**
- **Text formatting:** font and size (any value), bold, italic, underline, strike, subscript and superscript.
- **Colour:** Word-style colour picker for font colour, highlight, cell shading and page-border colour. It has theme colours with tints and shades, standard colours, recent colours, and More Colors (picker plus hex).
- **Clearing and case:** clear formatting; change case (sentence, lower, UPPER, Title, tOGGLE; Shift+F3 cycles; undoable).
- **Format Painter:** copies character and paragraph formatting. Double-click keeps it active; Esc stops.
- **Paragraph:** alignment and indent. A spacing menu offers 1.0–3.0 and add/remove space before or after. The Paragraph dialog sets indents (left, right, first line, hanging) and spacing (before, after, single, 1.5, double, at least, exactly, multiple).
- **Lists:** bulleted and numbered; quote; code block; horizontal rule; links; find and replace.
- **Paragraph styles:** applying one resets the imported direct formatting, as Word does.

**Pages**
- **Page setup:** size and margins; the ruler drags the margins; zoom.
- **Breaks:** Ctrl+Enter inserts a page break.
- **Page border:** None, Box or Shadow; single, double, dotted, dashed or thick line; width; colour; apply to all pages, first only, or all but first; measure from the page edge or the text; distance. Round-trips with Word's `pgBorders`.
- **Bleed:** content past the paper's left or right edge is clipped, as Word does (clip-path on `.kwx-doc`).
- **Headers and footers:** left/centre/right line, tables, pictures, fields (page, total pages, date, filename), different first page, different odd and even, header and footer distance. Imported from and exported to Word.
- **Table of contents:** live and clickable. Exported as a real Word TOC field; Word's own field update gives the same page numbers.

**Pictures**
- Insert, paste or drop; select with a frame; corner resize that keeps the aspect ratio.
- Inline, left, centre, right, or wrap left/right; fit width; original size; replace; delete.
- Placeholders. Works in headers and footers too.

**Tables**
- **Rows and columns:** insert above, below, left or right; delete rows, columns or the table.
- **Merging:** merge a selected rectangle (the drag's start and end cells are its corners); split merged cells.
- **Look:** cell shading; vertical alignment; header row (repeats); borders on or off.
- **Columns:** distribute evenly; fit to page; drag a border to resize. The widths export exactly.
- **Navigation:** Tab and Shift+Tab move between cells in grid order and select the cell's contents. Tab in the last cell adds a row.
- **Σ Sum:** sum this column into a Total row; sum all number columns; or put `=SUM(ABOVE)` / `=SUM(LEFT)` in the current cell.
  - Understands currency, thousands separators, decimals, `%` and `(negatives)`.
  - Skips empty cells; a text cell ends the range.
  - Live while editing.
  - Exported with a number format (for example `=SUM(ABOVE) \# "$#,##0.00"`, or `=SUM(ABOVE)*100 \# "0.0%"`), so Word's own recalculation shows the same text.

**Output**
- **PDF preview** (Preview button, Ctrl+P, or Export → PDF): page-by-page read-only copies of the layout, including headers, footers and borders, with zoom. "Save as PDF" prints through a hidden iframe, giving vector, selectable text.
- **Export formats:** `.docx`, HTML, Markdown, plain text.

**Template variables (side panel → Variables tab)**
- The panel lists:
  - your variables, saved in the draft;
  - variables found in the document, including headers and footers, with use counts;
  - built-ins: Current date, Current time, Document name.
- It also has search, add (validated: no `$ { }`, at most 60 characters, no duplicates) and remove. Removing a variable from the list leaves its uses in the document alone.
- Clicking a variable types `${Name}` at the cursor with `insertText`. It takes the surrounding run's formatting exactly, and one Ctrl+Z undoes it.
- **Verified:** inserted into red, bold, 16pt Georgia text, it exports to Word inside that same run (`<w:color C00000/>`, `<w:sz 32/>`, Georgia, bold).
- **Filled preview:** Preview (and Ctrl+P, and Export → PDF) first checks for variables.
  - **No variables:** the preview opens straight away.
  - **Variables found:** a "Fill in the variables" form opens. Built-ins are pre-filled (today's date, the time, the document name), and values are remembered while the editor is open.
  - **How it's built:** `snapshotPages(values)` fills the values into the live page's text nodes (`substituteVariables`, which keeps every run's formatting and handles tokens split across runs). It re-runs layout, so longer values re-paginate, snapshots the pages, then puts every text node back exactly. `openPdfPreview(values)` shows one snapshot.
  - **The document never changes.** The viewer shows a "Filled with your values" badge and an **Edit values** button.
  - **Saves during a fill read the original.** While values are in the live page, `fillRef` holds the original text of every changed node and `cleanHtml()` swaps it back for the read, so an autosave (or a flush on close) never stores a filled-in copy.
- **Generate from data:** Variables panel → **Generate from data…**, Export → **Many, from data…**, or the link in the fill-in dialog.
  - **1 Data:** upload an Excel workbook (`.xlsx` / `.xlsm`, with a sheet picker; read in the browser by `src/generate/xlsx.js`, which shows each cell as Excel formats it: currency, dates, percent, formula results), `.csv` or `.json`; or paste cells from Excel / Sheets (tab-separated), CSV (comma or semicolon, RFC 4180 quotes) or JSON (a list, `{"records": [...]}`, nested objects become `a.b` columns). **CSV template** downloads a header row of the document's variables. Up to 500 records (`MAX_RECORDS`).
  - **2 Match:** each variable → a column (auto-matched ignoring case, spaces and punctuation: `INVOICE_NUMBER` fills `${Invoice number}`), a built-in, the same text for every document, or left as `${…}`. Unused columns are listed.
  - **3 Review:** a table of every record's values; empty ones are flagged, and each row has its own preview.
  - **Output, separate PDF files (signed in, the default): a background job.**
    - `generateFiles` lays every row out (`layoutRecords`) and packs the pages: `printHead` inlines the app's fonts, and `shareDataUrls` sends each picture once as `kd-asset:N`.
    - It uploads them gzip-compressed (`submitGeneration`, which builds the JSON as a Blob of per-record pieces) and shows "Sent to the server". Nothing is downloaded there.
    - File names come from a pattern such as `Invoice ${Invoice number} - ${Client}` (`fileNameFor`). Unsafe characters are dropped and duplicates numbered.
    - The editor gets this through the `generator` prop (`{ submit, jobsHref }`), which `DocumentEditorPage` provides.
  - **Generated files page (`#/generated`, top bar):** `GeneratedFilesPage` lists the person's jobs in the workspace, grouped by day. It shows progress while running (refreshing every 2.5 s), then Download all (ZIP), the file list with single downloads, and Delete.
  - **Page copies carry only their own page:** `snapshotPages` used to give every page copy the whole stack, so size grew with pages² (a 45-page template × 30 rows came to about 1 GB, which the browser couldn't send, shown as "Can't reach the server").
    - Each copy now holds its own sheet, plus the body blocks it shows, with a spacer for the blocks above. `measureBlocks` measures the blocks, including pictures that hang out of them.
    - Checked pixel against the old copies: 7 of 9 pages identical, and on 2 pages one line sits under a pixel differently.
    - Loose top-level text falls back to whole copies.
  - **Output, one combined PDF:** `generateRecords` opens all of them in the preview, each document starting on a new page, with page labels "3. Initech · 1 / 2", a **Go to document** list and **Back to data**. Local mode has only this output.
  - **Speed (this PC):** 30 rows × a 43-page template are laid out and sent in about 8 s (0.35 MB compressed); the server made the 1,290 pages about 25 s after Generate.
  - **Where the data goes:** the uploaded file is read in the browser and is never saved with the document; it's remembered while the editor is open. With **Separate PDF files**, the filled-in pages are sent to the server to be printed, and are dropped when the run ends. The result file is deleted after download, or after 30 minutes. The combined-PDF output stays entirely in the browser.
  - **Logic:** `src/generate/records.js` (parse, match, values, file names) and `src/generate/xlsx.js` (workbooks, number and date formats), both pure; checked by `verify/verify-records.mjs` and `verify/verify-xlsx.mjs` (with a real Excel-saved fixture, `verify/fixtures/invoices-excel.xlsx`).
  - **Server:** `backend/.../generation/`:
    - `GenerationService` handles submit, list, download (one PDF or a streamed ZIP) and delete, and checks access.
    - `GenerationWorker` is the scheduled worker: it claims a job with `FOR UPDATE SKIP LOCKED`, re-queues jobs after a restart, and runs an hourly expiry.
    - `GzipRequestFilter` handles compressed uploads, capped once unpacked.
    - `PdfRenderer` is the client for `renderer/server.mjs`.
    - Table `generation_jobs` (V5; V6 lets `total` be 0 until an API job is laid out). Files go in `<storage-dir>/yyyy/mm/dd/<job id>/`.
    - Tests: `GenerationIntegrationTests` (13), against a fake renderer.
  - **From the API** (`POST /api/v1/generations`: template id + JSON records or an Excel/CSV/JSON file; reference in `docs/GENERATION-API.md`):
    - The service stores the template's draft and the data as `data.json.gz`. The worker sends them to the renderer's `POST /layout`, which opens `layout.html` (served by the app; `src/layout/main.jsx` mounts the editor with an in-memory storage) and calls `window.kdLayout(job)`.
    - The editor's `onAutomationReady({ generate })` prop exposes `automate()`: read the data (same `readXlsx` / `parseRecords`), match with `autoMatch` (+ `fields`), refuse unmatched fields, lay out each record with `snapshotPages`, and pack with `packJob` — the same functions the Generate button uses.
    - The result is written as `input.json.gz` and the job continues like a browser one. Checked: the page HTML of 30 Excel rows was identical to what the browser sent.
    - The layout page runs JavaScript: the renderer lets through only GET requests to the app's origin (not `/api/`), and the app's CSP allows only its own scripts.
    - Auth is the normal sign-in token for now; API keys for other systems are not built yet.
  - **Word files:** `formats: ["pdf", "docx"]` (or `["docx"]`), from the API or the "Also make Word files" box. The editor builds each record's .docx with the Export → Word code (`docxBytes(body, values)`: values filled into the body, headers and footers) and sends it base64 in `records[].docx`; the worker saves it beside the PDF with the same name.
- **Not built yet:** saved generation "flows" (template + mapping, rerun later), API keys (machine sign-in, per workspace), a completion webhook, scheduled runs at a set time, email delivery.
- **Layout:** Page setup shows only under the Outline tab, so the Variables list gets the full height.
- **Gotcha:** this module defines its own `CSS` constant (the stylesheet string), which hides the browser's global `CSS`. Use `window.CSS` for browser CSS APIs.

**Hidden for now, at the user's request: Symbol and Equation buttons**
- The code is complete. Re-enable each with one line in the toolbar JSX:
  - `<SymbolPicker open={pop} setOpen={setPop} onPick={(ch) => cmd("insertText", ch)} />`
  - `<T title="Equation" onClick={() => openEquation()}><Radical size={15} /></T>`
- **Symbol picker:** 8 categories plus recently used symbols.
- **Equation dialog:** LaTeX source, live preview, built-in gallery, palette, inline or display; click an equation to edit it.
- **Round trip:** 13 sample formulas convert LaTeX → OMML → LaTeX and back unchanged, and imports of Word-made equations work.
- **Not finished:** the full end-to-end UI run (edit by click, export, reopen) was interrupted when the feature was paused.

---

## 6. Rules and pitfalls learned the hard way

1. **OOXML child order is enforced.** `runProps()`, `paraProps()`, the `sectPr` builder (`pgSz`, `pgMar`, `pgBorders`, `cols`, `titlePg`, `docGrid`) and the `tblPr` / `tcPr` builders follow the schema order. Inserting an element in the wrong place produces a file Word calls corrupt.
2. **Declare namespaces on every part.** The document and header/footer roots declare `w`, `r`, `wp`, `a`, `pic` and `m`. A new element prefix needs its namespace on each root.
3. **Header and footer pictures need the part's own `_rels`.** Media must go in the shared `word/media` folder, and picture IDs must keep counting from the body.
4. **Toolbar components must live at module scope** (`T`, `Swatches`, `Drop`, `SymbolPicker`). Defined inside the component, they remount on every keystroke and steal the caret.
5. **Toolbar buttons use `onMouseDown={e => e.preventDefault()}`** so the document keeps its selection. Popovers that contain text inputs must restore the selection with `withSel` before acting.
6. **Popovers are `position: fixed`,** placed from the button's rect, so panels and toolbars can't clip them.
7. **Don't solve layout in a loop driven by a ResizeObserver.** Anything that changes height during `measure()` must be keyed or cached so it runs once. A past freeze came from re-solving anchored pictures every pass (now cached in `data-tbk`); the TOC uses `data-key`.
8. **Picture sizes:**
   - Exported sizes come from `picSize()`: attributes, then inline px, then the element. Off-screen clones report natural sizes otherwise.
   - `cleanBody()` uses `offsetWidth`, not `naturalWidth`.
9. **Word COM testing etiquette.** The user often has Word open. Test on copies of files only, and quit only a Word instance that your own script started.
10. **Fonts:**
    - Aptos isn't visible to browsers, so `main.jsx` scales Calibri/Carlito to Aptos widths.
    - Line metrics come from `LINE_METRIC`, not from the font files: the files' ascent/descent figures disagree with Word for some faces, Aptos among them.

---

## 7. Testing

- **Node (CI-able):** `npm run verify`.
  - `verify-import.cjs`: 94 PASS.
  - `verify-headerfooter.cjs`: 15 PASS.
  - `verify-storage.mjs`: 16 PASS. Covers the storage adapters against an in-memory fake of the API: queueing, revisions, conflicts, offline retry and recovery.
  - It builds documents through the extracted writer in jsdom and asserts on the XML and on re-import.
- **Browser UI tests** used during development are **not in the repo.** They were throwaway playwright-core scripts driving installed Edge (`msedge.exe`) against `npm run dev`: they clicked toolbar buttons, read the DOM and took screenshots. Worth recreating under `verify/ui/` if UI regressions matter.
- **Word fidelity checks:** PowerShell COM scripts opened exported files in Word and compared measured paragraph positions per page with the editor. Results:
  - resume: worst error 1pt;
  - case-study templates: 0 page mismatches, worst 2.5pt;
  - an image document: one known 15pt text-wrap edge case.

  They also read table, field, page-border and equation properties back from Word, and ran Word's own field update (F9) to confirm SUM and TOC results.

---

## 8. Known limits and good next steps

**Limits**
- A block taller than one page isn't split across pages.
- Text-wrap layout around pictures has one known 15pt edge case.
- Split only undoes merges; it can't split a plain cell into N cells.
- Change case and Format Painter are only partly undoable. Change case is undoable when it works through `insertText`.
- The TOC lists top-level headings only, not headings inside tables.
- Art page borders (apples, stars and so on) import as a plain line.
- Only one page border style applies to all sides.
- A single section is modelled: per-section headers and orientation aren't.
- `execCommand` is deprecated; see the README for the substrate plan.

**Next steps the user has mentioned or that fit naturally**
- Re-enable Symbol and Equation and finish their end-to-end check.
- More table formulas: AVERAGE, COUNT, MIN, MAX, and cell references like `=B2*C2`.
- Footnotes and comments.
- Landscape and section breaks.
- A committed UI test suite.
