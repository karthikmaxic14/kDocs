# Karthik Docs

A Word-compatible document editor for the browser, with a multi-tenant backend that turns one template and a spreadsheet of rows into hundreds of finished PDF and Word files.

[![CI](https://github.com/karthikmaxic14/kDocs/actions/workflows/ci.yml/badge.svg)](https://github.com/karthikmaxic14/kDocs/actions/workflows/ci.yml)

![The editor: an invoice template with ${…} fields, the Variables panel and the table bar](docs/images/editor.png)

## What it does

- **Edits documents on real pages.** Page sizes, margins, headers and footers, tables, pictures, lists, equations, page borders and a table of contents, laid out the way Word lays them out.
- **Opens and saves `.docx`.** A hand-written OOXML reader and writer run in the browser, with no conversion service. Files round-trip with Microsoft Word.
- **Stores documents for teams.** Organizations, workspaces and roles; revision-checked saves (never a silent overwrite); version history and an audit log.
- **Generates documents from data.** Put fields such as `${Client}` in a template, then upload an Excel or CSV file (or call the API with JSON). Each row becomes its own PDF, and optionally a Word file, made in the background and listed by date.

| Generate from data | Generated files |
|---|---|
| ![Review step: 30 rows from an Excel file, file names from fields, PDF and Word output](docs/images/generate-review.png) | ![The Generated files page: a finished job with 30 PDF and 30 Word files](docs/images/generated-files.png) |

## How it fits together

```mermaid
flowchart LR
  subgraph Browser
    E["Editor<br/>React, contentEditable<br/>.docx reader and writer"]
  end
  subgraph Server["Server (Docker Compose)"]
    C["Caddy<br/>HTTPS proxy"]
    A["App<br/>Spring Boot API<br/>+ the built editor"]
    W["Generation worker<br/>scheduled, in the app"]
    R["Renderer<br/>Node + headless Chromium"]
    D[("PostgreSQL")]
    F[("Generated files<br/>yyyy/mm/dd/job")]
  end
  E -- "HTTPS /api/v1" --> C --> A
  A --> D
  W --> D
  W -- "HTML to PDF,<br/>data to laid-out pages" --> R
  W --> F
```

- **The editor does the layout.** Pagination, import and export all happen in the browser. The server stores the editor's own JSON draft unchanged.
- **Generation reuses the editor.** For a job sent from the editor, the browser lays out every row and uploads the pages. For a job sent through the API, the renderer opens the same editor in headless Chromium to do it. Either way, Chromium prints each document to PDF, so the PDFs match what the editor shows.

More in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Quick start

You need **Node 20+**, **Java 21** and **Maven 3.9**. Docker is optional: the backend can run its own embedded PostgreSQL.

```bash
git clone https://github.com/karthikmaxic14/kDocs.git
cd kDocs
npm install

# 1. The API on http://localhost:8090, with an embedded PostgreSQL (data in backend/.local)
cd backend && mvn spring-boot:test-run

# 2. In a second terminal: the editor on http://localhost:5173 (proxies /api to 8090)
npm run dev
```

Open http://localhost:5173 and create an account. To generate PDFs locally, also start the renderer: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#3-the-pdf-renderer-optional).

## Repository layout

| Path | What's there |
|---|---|
| [`src/WordDocumentEditor.jsx`](src/WordDocumentEditor.jsx) | The editor: `.docx` writer and reader, styles, layout and the component itself |
| [`src/`](src/) | The app around it: sign-in, documents, workspaces, generated files, API client, storage adapters |
| [`src/generate/`](src/generate/) | Reading Excel/CSV/JSON and matching columns to fields (pure functions) |
| [`backend/`](backend/) | Spring Boot API: auth, tenants, documents, generation jobs. See [backend/README.md](backend/README.md) |
| [`renderer/`](renderer/) | Internal service: HTML to PDF, and laying out API jobs, with headless Chromium |
| [`verify/`](verify/) | Node checks for the editor's import, export, records and Excel reader |
| [`deploy/`](deploy/), [`Dockerfile`](Dockerfile) | Production images and the Docker Compose stack |
| [`docs/`](docs/) | The guides below |

## Documentation

| Guide | For |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the editor, API, worker and renderer work, with diagrams |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md) | Running everything locally, tests, conventions, troubleshooting |
| [GENERATION-API.md](docs/GENERATION-API.md) | Generating PDFs and Word files through the API |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deploying, configuring, upgrading, backups and security |
| [backend/README.md](backend/README.md) | The API in detail: endpoints, auth, tenant rules |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to propose a change |

The API is also described live by Swagger at http://localhost:8090/swagger-ui.html when the backend runs locally.

## Tests

```bash
npm run verify               # editor: import/export fidelity, records, Excel reader
npm run build                # the editor and the layout page build cleanly
cd backend && mvn test       # API: integration tests against a real embedded PostgreSQL
```

CI runs all three on every push and pull request, then builds the production images.
