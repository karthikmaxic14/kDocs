/* Generating from data: parsing pasted / uploaded records, matching columns to
   variables, and the per-document values. Pure functions, no browser needed. */
import { parseRecords, autoMatch, recordValues, checkRecords, recordLabel, csvTemplate, normKey } from "../src/generate/records.js";

const checks = {};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* Pasted from Excel: tab-separated, CRLF, a trailing empty line. */
{
  const r = parseRecords("Client\tInvoice number\tAmount\r\nAcme\t1001\t$1,200.00\r\nGlobex\t1002\t$80\r\n\r\n");
  checks["tsv (Excel paste): columns"] = eq(r.columns, ["Client", "Invoice number", "Amount"]);
  checks["tsv: rows, comma inside a value kept"] = r.rows.length === 2 && r.rows[0].Amount === "$1,200.00" && r.format === "tsv";
}
/* CSV with quotes: delimiter, quote and line break inside a quoted field. */
{
  const r = parseRecords('﻿Name,Address,Note\n"Rao, Asha","12 Main St\nFlat 4","She said ""hi"""\nBob,,x\n');
  checks["csv: BOM dropped, quoted comma"] = r.columns[0] === "Name" && r.rows[0].Name === "Rao, Asha";
  checks["csv: line break inside quotes"] = r.rows[0].Address === "12 Main St\nFlat 4";
  checks["csv: doubled quotes"] = r.rows[0].Note === 'She said "hi"';
  checks["csv: empty cell"] = r.rows[1].Address === "" && r.rows.length === 2;
}
{
  const r = parseRecords("Name;Total\nAsha;10,5\n");
  checks["semicolon CSV (European Excel)"] = r.format === "semicolon" && r.rows[0].Total === "10,5";
}
{
  const r = parseRecords("Name,Name,,City\na,b,c,d\n");
  checks["duplicate and blank headers made unique"] = eq(r.columns, ["Name", "Name (2)", "Column 3", "City"]) && r.rows[0]["Name (2)"] === "b";
  checks["short row: missing cells empty"] = parseRecords("A,B,C\n1\n").rows[0].C === "";
}
/* JSON: a list, a wrapper object, nested objects. */
{
  const r = parseRecords('[{"Client":"Acme","total":12.5,"paid":true,"contact":{"name":"Asha","email":null}},{"Client":"Globex","extra":"x"}]');
  checks["json: columns from all records, nested flattened"] = eq(r.columns, ["Client", "total", "paid", "contact.name", "contact.email", "extra"]);
  checks["json: numbers / booleans / null as text"] = r.rows[0].total === "12.5" && r.rows[0].paid === "true" && r.rows[0]["contact.email"] === "";
  checks["json: wrapper {records:[…]}"] = parseRecords('{"records":[{"A":1},{"A":2}]}').rows.length === 2;
  checks["json: one object is one record"] = parseRecords('{"A":1,"B":"x"}').rows.length === 1;
  checks["json: invalid → error"] = !!parseRecords("[{bad json").error;
}
checks["one line only → error (no data rows)"] = !!parseRecords("Client,Amount").error;
checks["empty input → empty, no error"] = parseRecords("  ").empty === true && parseRecords("").error === null;
{
  const many = "N\n" + Array.from({ length: 12 }, (_, i) => i).join("\n");
  const r = parseRecords(many, { maxRecords: 10 });
  checks["over the limit: truncated, count reported"] = r.rows.length === 10 && r.truncated === 12;
}

/* Matching */
checks["normKey ignores case, spaces, punctuation"] = normKey("Invoice_Number") === normKey("invoice number") && normKey("Café-Name") === "caféname";
{
  const cols = ["client", "INVOICE_NUMBER", "Amount", "Date"];
  const m = autoMatch(["Client", "Invoice number", "Due", "Current date", "Document name"], cols, ["Current date", "Document name"]);
  checks["auto-match by normalised name"] = eq(m.Client, { kind: "column", column: "client" }) && m["Invoice number"].column === "INVOICE_NUMBER";
  checks["unmatched variable → none"] = m.Due.kind === "none";
  checks["built-in without a column → builtin"] = m["Current date"].kind === "builtin";
  const m2 = autoMatch(["Client", "Due"], ["Client", "Amount"], [], { Client: { kind: "column", column: "Amount" }, Due: { kind: "fixed", value: "30 days" } });
  checks["earlier choices kept"] = m2.Client.column === "Amount" && m2.Due.value === "30 days";
  const m3 = autoMatch(["Client"], ["Name"], [], { Client: { kind: "column", column: "Gone" } });
  checks["choice of a removed column re-matched"] = m3.Client.kind === "none";
}

/* Values and checks */
{
  const mapping = { Client: { kind: "column", column: "client" }, Terms: { kind: "fixed", value: "Net 30" },
    "Current date": { kind: "builtin" }, Note: { kind: "none" } };
  const rows = [{ client: "Acme" }, { client: "  " }];
  const v = recordValues(rows[0], mapping, { "Current date": "November 29, 2026" });
  checks["values: column, fixed, builtin, none"] = eq(v, { Client: "Acme", Terms: "Net 30", "Current date": "November 29, 2026", Note: "" });
  const missing = checkRecords(rows, mapping, { "Current date": "x" });
  checks["missing values per record"] = eq(missing, [["Note"], ["Client", "Note"]]);
  checks["label: first mapped column value"] = recordLabel(rows[0], mapping, 0) === "Acme" && recordLabel(rows[1], mapping, 1) === "Record 2";
  const m2 = { Amount: { kind: "column", column: "amount" }, Client: { kind: "column", column: "name" } };
  checks["label: leftmost used column in data order"] = recordLabel({ name: "Asha", amount: "$5", id: "7" }, m2, 0, ["id", "name", "amount"]) === "Asha";
}
checks["csv template: header, quoting"] = csvTemplate(["Client", 'Say "hi"', "A,B"]) === 'Client,"Say ""hi""","A,B"\r\n';
checks["csv template round-trips through the parser"] = (() => {
  const r = parseRecords(csvTemplate(["Client", "Amount"], [{ Client: "Rao, Asha", Amount: "10" }]));
  return eq(r.columns, ["Client", "Amount"]) && r.rows[0].Client === "Rao, Asha";
})();

const failed = Object.entries(checks).filter(([, ok]) => !ok);
for (const [k, ok] of Object.entries(checks)) console.log(`${ok ? "PASS" : "FAIL"}  ${k}`);
console.log(`\n${Object.keys(checks).length - failed.length}/${Object.keys(checks).length} record checks passed`);
if (failed.length) process.exit(1);
