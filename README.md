# Karthik Docs — Handoff

**Version 0.3.0 · Built and verified 11 July 2026**
Successor to the brainstorm in `docs/00-original-brainstorm.docx`.

---

## 1. What this is

A React Word-document editor. Opens `.docx`, edits on real pages, exports a real
`.docx` — with no server round-trip and no document-conversion service.

It is **not** a Syncfusion equivalent and does not move toward one. It is the
contentEditable tier. Read §5 before planning anything on top of it.

---

## 2. Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run verify     # regenerates test .docx files and validates them
```

Node 18+. No build step needed to inspect the component — `src/WordDocumentEditor.jsx`
is a single self-contained file with no local imports.

---

## 3. What is built and verified

| Capability | State | Verified how |
|---|---|---|
| `.docx` import | Working | mammoth; semantic mapping only — see §5 |
| `.html` / `.md` / `.txt` import | Working | manual |
| **`.docx` export** | **Working** | XSD-validated + rendered through LibreOffice |
| Real page frames (discrete sheets, gaps, shadows) | Working | visual |
| Ruler — 1/8″ ticks, draggable margin handles | Working | visual |
| **Hard page breaks** | **Working** | 2 breaks in → 3 pages out of the exported file |
| Tables (insert, add/remove row + column) | Working | export render |
| Images (upload, paste, drag) | Working | export render |
| Find & replace | Working | manual |
| Outline nav, word count, page count | Working | manual |
| Draft autosave / restore | Working | `window.storage`, shimmed to localStorage when the host has none |
| **Headers & footers** | **NOT BUILT** | spec only — see §6 |

### The export is the durable asset

`buildDocx()` is a hand-rolled OOXML writer: a ZIP encoder (STORE method + CRC32)
and an OOXML emitter, ~300 lines, **zero dependencies** — no JSZip, no docx-js.

It takes a **DOM element in** and returns **`.docx` bytes out**. That signature is
why it survives a change of editor substrate. When contentEditable is eventually
replaced by ProseMirror/Tiptap or Lexical, this file keeps working unchanged.

It emits: styles, headings, nested lists, tables with cell shading, embedded images
(base64 → real ZIP entries), hyperlinks, alignment, indentation, and hard page breaks.

**Do not "clean up" the element ordering inside `runProps()`, `paraProps()` or the
`tblPr` builder.** OOXML enforces child ORDER, not just presence. Out-of-order children
produce a file that Word rejects as corrupt. The current order is correct and was
arrived at by running the XSD validator, which caught four violations plus a missing
`word/_rels/document.xml.rels` part on the first pass.

---

## 4. How the pagination actually works

One `contentEditable` node floats **over** N absolutely-positioned page frames.
It is not split across them — splitting it would destroy the caret, the selection,
and the undo stack.

The layout pass (`layout()`) walks the top-level children and, for any block that
would straddle a page boundary, adds a `margin-top` equal to the dead space at that
boundary:

```
dead = bottom_margin + desk_gap + top_margin
```

The block is pushed onto the next sheet. Hard breaks (`.kwx-pb` elements) force a
boundary wherever the author put one.

This is the **page-frame illusion**. Google Docs used it until 2021; most Tiptap
pagination plugins still do.

**Its one failure mode, stated plainly:** a single block *taller than one page* —
a long table, a full-page image — is cut at the boundary, not reflowed across it.
Every other case lands true.

Fixing that means slicing content into per-page containers and synthesising a caret
across them. That is Phase 1 of the original brief. It is not a day's work.

---

## 5. The import ceiling — read this before promising fidelity

mammoth is **semantic-only by design**. It maps Word *named styles* to HTML elements
and deliberately discards direct formatting — arbitrary font sizes, colours, alignment —
that is not bound to a named style.

Open a heavily hand-formatted client document and **it comes in stripped.**

This is the single most important finding from building the thing:

> **Writing DOCX is the easy half. Reading it is the hard half.**

The complete writer is ~300 lines and needs no server. Faithful *parsing* needs
style-inheritance chains, theme fonts, numbering definitions and section properties —
which is precisely why Syncfusion runs a .NET sidecar, and precisely what **docx4j**
is for on a Java backend.

**Budget the conversion service around import, not export.** Export can stay in the browser.

---

## 6. Headers & footers — NOT BUILT (spec)

This was specified but never implemented, because a design decision was never made.
Do not start coding until that decision is made (§7).

Why it is a different class of problem from page breaks:

1. **They cannot live inside the `contentEditable`.** They are chrome that repeats
   on every sheet, outside the flow. They must be separate editable regions —
   one authored instance, rendered onto every page frame.
2. **They consume the content box.** A header means `contentH` becomes
   `page_height − (header_height + header_distance) − ...`. **Every page-break
   calculation in `layout()` has to be re-derived against the new `contentH`.**
   Get this wrong and on-screen pagination silently diverges from Word's.
3. **Page numbers are fields, not text.** `Page 3 of 12` in Word is `PAGE` and
   `NUMPAGES` field codes — `<w:fldSimple w:instr="PAGE"/>` — which Word recomputes
   on open. Exported as literal text, **every page will read "1"**.

### OOXML parts required

| Part | Purpose |
|---|---|
| `word/header1.xml`, `word/footer1.xml` | the content |
| `[Content_Types].xml` | two new `<Override>` entries |
| `word/_rels/document.xml.rels` | two new relationships |
| `<w:sectPr>` | `<w:headerReference r:id="…"/>`, `<w:footerReference r:id="…"/>` |
| `<w:sectPr>` | `<w:titlePg/>` — only if different-first-page is chosen |

### UI to build

- Header/footer bands on each sheet: dashed outline, greyed until clicked (Word convention)
- Left / centre / right zones, tab-separated
- Field chips: page number, total pages, date, filename — live on screen, real fields on export
- Header/footer distance-from-edge markers on the vertical ruler

---

## 7. THE OPEN DECISION — blocking

Headers/footers cannot be built until this is answered:

**(a) Different-first-page only.** Cheap. Covers title pages. Ships as one
`<w:titlePg/>` flag plus a second header part.

**(b) A real section model.** Expensive. Covers per-chapter headers. Needs multiple
`<w:sectPr>` blocks and a section abstraction in the document model.

These are **the same work**. Do not pay for both. Pick one.

---

## 8. Substrate ceiling

The editing engine is `document.execCommand` — deprecated, and the ceiling of this
approach. Kept deliberately, because it is the only zero-dependency option and this
had to run as a single file.

Past prototype, the substrate is **ProseMirror/Tiptap** or **Lexical**, exactly as the
original brainstorm concluded. When that swap happens:

- `buildDocx()` survives unchanged (DOM in, bytes out)
- `layout()` is replaced by the framework's pagination plugin
- the toolbar rewires to the framework's command API

---

## 9. The strategic question the brainstorm never answered

From `docs/00-original-brainstorm.docx`: a credible Syncfusion-parity build is
**12–24 months for a 3–5 person team**. Weigh that against Karthik's capital-
independence principle before committing engineering.

The decision that actually governs everything downstream:

- **Client deliverable, users round-trip files with desktop Word** → the brainstorm's
  own answer stands: **embed ONLYOFFICE or Collabora**. Nothing in this repo changes that.
- **Karthik-owned product, documents live in-app, DOCX is just an export format** →
  this is most of what you need. Keep the writer. Replace the substrate. Move on.

---

## 10. File map

```
Karthik-docs/
├── src/
│   ├── WordDocumentEditor.jsx   ← everything. Writer + layout + UI, one file.
│   └── main.jsx                 ← Vite entry + window.storage shim
├── verify/
│   ├── extract-writer.cjs       ← pulls buildDocx() out of the component
│   ├── verify-export.cjs        ← stress-test doc → validate → render
│   └── verify-pagebreaks.cjs    ← 2 breaks in → asserts 3 pages out
├── docs/
│   └── 00-original-brainstorm.docx
├── README.md                    ← this file
├── index.html · vite.config.js · package.json
```

Inside `WordDocumentEditor.jsx`:

- **Part 1** — DOCX writer (ZIP + OOXML). Do not reorder XML children.
- **Part 2** — HTML / Markdown / text converters
- **Part 3** — CSS (real stylesheet; contentEditable content is raw HTML and must be
  reachable by selector, so Tailwind cannot do this job)
- **Part 4** — the editor component
