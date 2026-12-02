/* Records for generating documents from a template: the rows of data whose
   values fill the template's ${Name} variables, one document per row.

   Pure functions (no DOM), so they run in the browser and in Node checks:
   - parseRecords:  pasted text or a file (CSV, TSV from Excel / Sheets, JSON) → columns + rows
   - autoMatch:     each variable → the column with the same name (case, spaces and punctuation ignored)
   - recordValues:  one row + the mapping → the values for that document
   - checkRecords:  which rows leave a variable empty
   - csvTemplate:   a CSV header row with the template's variables, to fill in a spreadsheet */

export const MAX_RECORDS = 500;

/** "Invoice number", "invoice_number", "InvoiceNumber" and "INVOICE-NUMBER" all → "invoicenumber". */
export const normKey = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const cell = (v) => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

/* Unique, non-blank column names: blanks become "Column 3", repeats "Name (2)". */
function uniqueColumns(names) {
  const seen = new Map();
  return names.map((raw, i) => {
    let n = String(raw ?? "").trim() || `Column ${i + 1}`;
    const k = n.toLowerCase();
    const c = (seen.get(k) || 0) + 1;
    seen.set(k, c);
    if (c > 1) n = `${n} (${c})`;
    return n;
  });
}

/* Objects inside a JSON record become dotted columns: {client: {name: "A"}} → "client.name". Arrays stay JSON text. */
function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = cell(v);
  }
  return out;
}

function parseJson(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { return { error: `This isn't valid JSON (${e.message}).` }; }
  if (data && !Array.isArray(data) && typeof data === "object") {
    /* {"records": [...]} or any single array property; otherwise one object is one record. */
    const arrays = Object.values(data).filter(Array.isArray);
    data = arrays.length === 1 ? arrays[0] : [data];
  }
  if (!Array.isArray(data)) return { error: "JSON data should be a list of records, like [{\"Name\": \"Asha\"}, …]." };
  const objs = data.filter((r) => r && typeof r === "object" && !Array.isArray(r));
  if (!objs.length) return { error: "The JSON list has no records (objects with names and values)." };
  const flat = objs.map((r) => flatten(r));
  const columns = [];
  const have = new Set();
  flat.forEach((r) => Object.keys(r).forEach((k) => { if (!have.has(k)) { have.add(k); columns.push(k); } }));
  return { columns, rows: flat.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), format: "json" };
}

/* The delimiter used most often in the header line, outside quotes. */
function detectDelimiter(text) {
  const counts = { "\t": 0, ",": 0, ";": 0 };
  let q = false;
  for (const ch of text) {
    if (ch === '"') q = !q;
    else if (!q && (ch === "\n" || ch === "\r")) break;
    else if (!q && ch in counts) counts[ch]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ",";
}

/* RFC 4180: quoted fields may hold the delimiter, line breaks and "" for a quote. */
function splitDelimited(text, d) {
  const rows = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { f += '"'; i++; } else q = false;
      } else f += ch;
    } else if (ch === '"' && f === "") q = true;
    else if (ch === d) { row.push(f); f = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(f); rows.push(row); row = []; f = "";
    } else f += ch;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows;
}

/**
 * Pasted text or a file's contents → { columns, rows, format, truncated } or { error }.
 * The first row of delimited text names the columns. Empty rows are skipped.
 */
export function parseRecords(input, { maxRecords = MAX_RECORDS } = {}) {
  const text = String(input ?? "").replace(/^﻿/, "");
  if (!text.trim()) return { error: null, columns: [], rows: [], format: null, empty: true };
  const t = text.trim();
  let res;
  if (t[0] === "[" || t[0] === "{") res = parseJson(t);
  else {
    const d = detectDelimiter(text);
    return recordsFromTable(splitDelimited(text, d), { maxRecords, format: d === "\t" ? "tsv" : d === ";" ? "semicolon" : "csv" });
  }
  return limit(res, maxRecords);
}

function limit(res, maxRecords) {
  if (res.error) return res;
  const truncated = res.rows.length > maxRecords ? res.rows.length : 0;
  if (truncated) res.rows = res.rows.slice(0, maxRecords);
  return { ...res, truncated, error: null };
}

/**
 * A grid of cells (a spreadsheet's rows, or split CSV) → { columns, rows, format, truncated } or { error }.
 * The first non-empty row names the columns; empty rows are skipped.
 */
export function recordsFromTable(table, { maxRecords = MAX_RECORDS, format = "xlsx" } = {}) {
  const all = (table || []).map((r) => (r || []).map((c) => String(c ?? ""))).filter((r) => r.some((c) => c.trim() !== ""));
  if (all.length < 2) {
    return { error: "Add at least two rows: the first names the columns, each row after it is one document." };
  }
  /* Spreadsheets often have empty columns at the right edge: drop columns with no name and no values. */
  const width = Math.max(...all.map((r) => r.length));
  const keep = Array.from({ length: width }, (_, i) => all.some((r) => (r[i] ?? "").trim() !== "")).map((k, i) => (k ? i : -1)).filter((i) => i >= 0);
  const columns = uniqueColumns(keep.map((i) => all[0][i]));
  const rows = all.slice(1).map((r) => Object.fromEntries(columns.map((c, k) => [c, (r[keep[k]] ?? "").trim()])));
  return limit({ columns, rows, format }, maxRecords);
}

/**
 * A file name for one record from a pattern with ${Variable} tokens, e.g.
 * "Invoice ${Invoice number} - ${Client}" → "Invoice 1001 - Acme.pdf".
 * Characters that can't be in file names are dropped; names are unique within a run.
 */
export function fileNameFor(pattern, values, taken, fallback) {
  let base = String(pattern || "").replace(/\$\{([^{}]{1,60})\}/g, (_, n) => String(values[n.trim()] ?? ""));
  base = base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 120).trim();
  if (!base) base = fallback;
  let name = base, n = 1;
  while (taken.has(name.toLowerCase())) name = `${base} (${++n})`;
  taken.add(name.toLowerCase());
  return `${name}.pdf`;
}

/**
 * Each variable → where its value comes from:
 *   { kind: "column", column }   a column of the data
 *   { kind: "builtin" }          a built-in's own value (today's date, …)
 *   { kind: "fixed", value }     the same text for every document
 *   { kind: "none" }             left as ${Name}
 * Keeps choices already made (prev) while their column still exists.
 */
export function autoMatch(varNames, columns, builtinNames = [], prev = {}) {
  const byKey = new Map();
  columns.forEach((c) => { const k = normKey(c); if (k && !byKey.has(k)) byKey.set(k, c); });
  const out = {};
  for (const v of varNames) {
    const p = prev[v];
    if (p && (p.kind === "fixed" || p.kind === "none" || (p.kind === "builtin" && builtinNames.includes(v)) ||
        (p.kind === "column" && columns.includes(p.column)))) { out[v] = p; continue; }
    const col = byKey.get(normKey(v));
    out[v] = col ? { kind: "column", column: col } : builtinNames.includes(v) ? { kind: "builtin" } : { kind: "none" };
  }
  return out;
}

/** One row → { variable: value } for the document made from it. */
export function recordValues(row, mapping, builtins = {}) {
  const values = {};
  for (const [v, m] of Object.entries(mapping)) {
    if (m.kind === "column") values[v] = row[m.column] ?? "";
    else if (m.kind === "fixed") values[v] = m.value ?? "";
    else if (m.kind === "builtin") values[v] = builtins[v] ?? "";
    else values[v] = "";
  }
  return values;
}

/** For each row, the variables it leaves empty (they'd show as ${Name}). */
export function checkRecords(rows, mapping, builtins = {}) {
  return rows.map((row) => {
    const vals = recordValues(row, mapping, builtins);
    return Object.keys(mapping).filter((v) => String(vals[v] ?? "").trim() === "");
  });
}

/** A short name for a record in lists: the value of the leftmost used column
    (in data order: usually the name or number a spreadsheet starts with). */
export function recordLabel(row, mapping, index, columns = Object.keys(row)) {
  const used = new Set(Object.values(mapping).filter((m) => m.kind === "column").map((m) => m.column));
  for (const c of columns) {
    if (!used.has(c)) continue;
    const s = String(row[c] ?? "").trim();
    if (s) return s.length > 40 ? s.slice(0, 39) + "…" : s;
  }
  return `Record ${index + 1}`;
}

const csvField = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** A CSV with one column per variable (and the given rows), ready to fill in a spreadsheet. */
export function csvTemplate(varNames, rows = []) {
  const lines = [varNames.map(csvField).join(",")];
  rows.forEach((r) => lines.push(varNames.map((v) => csvField(String(r[v] ?? ""))).join(",")));
  return lines.join("\r\n") + "\r\n";
}
