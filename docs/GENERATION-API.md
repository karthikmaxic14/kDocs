# Generating PDFs through the API

Send a **template** (a document that uses fields such as `${Client}`) and **data** (one record per document). The server fills in each record, lays it out exactly as the editor does, and makes one PDF per record in the background, and a Word file (.docx) as well if you ask. You then download the files, one by one or as a ZIP. Jobs also appear on the **Generated files** page, under their date.

## Signing in

Every call needs an access token from signing in:

```bash
curl -s -X POST https://docs.example.com/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email": "you@example.com", "password": "…"}'
# → {"accessToken": "eyJ…", "expiresAt": "…", …}
```

Send it as `Authorization: Bearer <accessToken>`. Tokens last about 15 minutes; sign in again when one is refused with 401. The template id is the id in the document's address: `…/#/doc/<template id>`. You need at least viewer access to the template.

## 1. Send the data

`POST /api/v1/generations` takes either JSON records or a data file. Both answer **202 Accepted** with the job (status `QUEUED`) and a `Location` header pointing to it.

### As JSON

```bash
curl -s -X POST https://docs.example.com/api/v1/generations \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "templateId": "ab1f0960-3973-421d-8998-49e25bd91616",
    "records": [
      {"Invoice number": "INV-2001", "Client": "Asha Rao & Sons", "Due date": "15 Dec 2026", "Total": "₹10,800.00"},
      {"Invoice number": "INV-2002", "Client": "Bharat Traders",  "Due date": "20 Dec 2026", "Total": "₹8,075.00"}
    ],
    "fileName": "Invoice ${Invoice number} - ${Client}",
    "formats": ["pdf", "docx"]
  }'
```

### As a file (Excel, CSV or JSON)

```bash
curl -s -X POST https://docs.example.com/api/v1/generations \
  -H "Authorization: Bearer $TOKEN" \
  -F templateId=ab1f0960-3973-421d-8998-49e25bd91616 \
  -F file=@invoices.xlsx \
  -F 'fileName=Invoice ${Invoice number} - ${Client}' \
  -F formats=pdf,docx        # optional: a Word file beside each PDF
```

- **Excel (.xlsx, .xlsm):** the first row names the columns; each row after it is one PDF. Cells come out as Excel shows them (`₹1,200.00`, `29-Nov-2026`, `12.5%`). The first sheet with data is used, unless you name one with `sheet` (its name, or its number from 1).
- **CSV / TSV:** the same, with the first line naming the columns. Use UTF-8.
- **JSON:** a list of objects, like the `records` above.
- **Not accepted:** older `.xls` files (save them as .xlsx or CSV). The file can be at most 10 MB.

### Options

| Field | What it does |
|---|---|
| `templateId` | **Required.** The document to fill in. |
| `records` | **Required for JSON.** One object per PDF. Values can be text or numbers. Nested objects become dotted names: `{"client": {"city": "Pune"}}` fills `${client.city}`. |
| `file` | **Required for a file upload.** The data file. |
| `sheet` | Excel only: which sheet to read. |
| `fileName` | The PDFs' names, with fields: `Invoice ${Invoice number} - ${Client}`. The default is the document's name and its first field. Unsafe characters are removed, and repeats get `(2)`, `(3)`. |
| `formats` | What to make of each record: `["pdf"]` (the default), `["pdf", "docx"]` for a PDF and a Word file, or `["docx"]` for Word files only. In a file upload, send it as `pdf,docx`. The Word file has the same name as the PDF, ending in `.docx`. |
| `name` | The job's name, as listed. The default is `<document> (N documents)`. |
| `fields` | Which column fills a field when the names differ: `{"Client": "Customer name"}`. In a file upload, send it as a JSON string. |

**Matching columns to fields:** a column fills the field with the same name, ignoring case, spaces and punctuation, so `invoice_number`, `InvoiceNumber` and `Invoice number` all fill `${Invoice number}`. Built-in fields (`${Current date}`, `${Current time}`, `${Document name}`) fill themselves unless the data has a column for them. **Every other field in the template must have a column**; otherwise the job fails and its error names the missing ones.

## 2. Wait for it

```bash
curl -s https://docs.example.com/api/v1/generations/$JOB -H "Authorization: Bearer $TOKEN"
```

```json
{
  "id": "3ce97186-…", "status": "DONE", "total": 2, "done": 2,
  "name": "Invoice (2 documents)", "documentName": "Invoice",
  "files": [
    {"index": 0, "name": "Invoice INV-2001 - Asha Rao & Sons.pdf", "size": 40788},
    {"index": 1, "name": "Invoice INV-2001 - Asha Rao & Sons.docx", "size": 29696},
    {"index": 2, "name": "Invoice INV-2002 - Bharat Traders.pdf", "size": 38912},
    {"index": 3, "name": "Invoice INV-2002 - Bharat Traders.docx", "size": 29701}
  ],
  "createdAt": "…", "finishedAt": "…", "expiresAt": "…"
}
```

| `status` | Meaning |
|---|---|
| `QUEUED` | Waiting for the worker. |
| `RUNNING` | Being made: `done` of `total`. A job sent with a file has `total` 0 while the server reads the data and lays the documents out. |
| `DONE` | The files are ready until `expiresAt` (30 days). |
| `FAILED` | `error` says why, for example a column that's missing. Fix the data and send it again. |
| `EXPIRED` | The files were deleted after 30 days. |

Check every few seconds. Two rows of a one-page template take a few seconds; 30 rows of a 3-page template about 20 seconds.

## 3. Download the files

```bash
curl -s -o invoices.zip https://docs.example.com/api/v1/generations/$JOB/file     -H "Authorization: Bearer $TOKEN"   # all, as a ZIP
curl -s -o first.pdf    https://docs.example.com/api/v1/generations/$JOB/files/0  -H "Authorization: Bearer $TOKEN"   # one, by index (see files[])
```

`DELETE /api/v1/generations/$JOB` deletes the job and its files. `GET /api/v1/generations?workspaceId=…` lists your jobs, newest first.

## Errors

Problems with the request itself are refused straight away, with a `code` and a readable `detail`:

| Status | `code` | When |
|---|---|---|
| 400 | `records_invalid` | `records` isn't a non-empty list of objects. |
| 400 | `too_many_records` | More than 500 records. |
| 400 | `data_unsupported` | The file isn't .xlsx, CSV/TSV or JSON (or it's an .xls). |
| 400 | `data_missing` | A file upload without the `file` part. |
| 400 | `formats_invalid` | `formats` holds something other than `pdf` and `docx`. |
| 400 | `fields_invalid` | `fields` isn't a JSON object of field → column. |
| 404 | `document_not_found` | The template doesn't exist, or you can't see it. |
| 413 | `data_too_large` | The data is over 10 MB. |
| 429 | `generation_busy` | You already have 5 jobs waiting or running. Try again after `Retry-After` seconds. |

Problems found while reading the data (an empty sheet, a missing column, a sheet that doesn't exist) fail the job instead: `status` is `FAILED` and `error` says what to fix.
