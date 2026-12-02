/* Excel workbooks for generating from data: a real file saved by Excel, a
   hand-built workbook with the awkward parts, and the number/date formats. */
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { readXlsx, formatCell, isDateFormat, serialToDate } from "../src/generate/xlsx.js";
import { recordsFromTable, autoMatch, recordValues, fileNameFor } from "../src/generate/records.js";

const checks = {};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ── formats ── */
checks["General: integers and floats"] = formatCell(1001, "General") === "1001" && formatCell(0.1 + 0.2, "General") === "0.3";
checks["thousands + 2 decimals"] = formatCell(1234567.891, "#,##0.00") === "1,234,567.89";
checks["currency literal (₹, quoted)"] = formatCell(1250.5, '"₹"#,##0.00') === "₹1,250.50" && formatCell(9, "₹#,##0") === "₹9";
checks["locale currency block [$€-407]"] = formatCell(12, "[$€-407] #,##0.00") === "€ 12.00";
checks["percent"] = formatCell(0.125, "0.0%") === "12.5%" && formatCell(0.5, "0%") === "50%";
checks["negative: section, parentheses"] = formatCell(-1200, "#,##0;(#,##0)") === "(1,200)" && formatCell(-5, "0.00") === "-5.00";
checks["optional decimals #.##"] = formatCell(2.5, "#,##0.##") === "2.5" && formatCell(3, "0.##") === "3";
checks["leading zeros 00000"] = formatCell(42, "00000") === "00042";
checks["scientific"] = formatCell(12345, "0.00E+00") === "1.23E+04";
checks["colour code ignored"] = formatCell(-3, "[Red]0.0") === "-3.0";
checks["date format detection"] = isDateFormat("dd-mmm-yyyy") && isDateFormat("h:mm AM/PM") && !isDateFormat("#,##0.00") && !isDateFormat('0.0 "days"');
checks["serial → date (1900 system)"] = serialToDate(46357).toISOString().startsWith("2026-12-01");
checks["date formats"] = formatCell(46357, "dd-mmm-yyyy") === "01-Dec-2026" && formatCell(46357, "d mmmm yyyy") === "1 December 2026"
  && formatCell(46357, "dddd, mmm d") === "Tuesday, Dec 1" && formatCell(46357, "mm/dd/yy") === "12/01/26";
checks["time: m means minutes next to h"] = formatCell(46357.75, "h:mm AM/PM") === "6:00 PM" && formatCell(0.5104166667, "hh:mm") === "12:15";
checks["date + time"] = formatCell(46357.5, "yyyy-mm-dd hh:mm") === "2026-12-01 12:00";
checks["1904 date system"] = formatCell(44895, "yyyy-mm-dd", { date1904: true }) === "2026-12-01";

/* ── a real workbook saved by Excel (30 invoices, formulas, a hidden sheet) ── */
{
  const r = readXlsx(readFileSync(new URL("./fixtures/invoices-excel.xlsx", import.meta.url)));
  checks["excel file: visible sheets only"] = !r.error && eq(r.sheets.map((s) => s.name), ["Invoices", "Notes"]);
  const t = recordsFromTable(r.sheets[0].rows);
  checks["excel file: 30 records, 7 columns"] = t.rows.length === 30 && eq(t.columns, ["Client", "Invoice number", "Amount", "Due date", "Discount", "Total", "Email"]);
  const a = t.rows[0];
  checks["excel file: values as Excel shows them"] = a.Client === "Acme Traders" && a["Invoice number"] === "1001" && a.Amount === "₹1,250.50"
    && a["Due date"] === "01/Dec/2026" && a.Discount === "12.5%" && a.Total === "1,094.19";
  checks["excel file: &, < > in text"] = t.rows[1].Client === "Globex & Sons" && t.rows[2].Client === "Initech <India>";
  checks["excel file: last row"] = t.rows[29].Client === "Cyberdyne 30" && t.rows[29].Amount === "₹37,515.00" && t.rows[29]["Due date"] === "30/Dec/2026";
  const m = autoMatch(["Client", "Invoice number", "Amount"], t.columns);
  checks["excel file: columns match variables"] = recordValues(t.rows[3], m).Client === "Umbrella Pvt Ltd";
}

/* ── a hand-built workbook: inline strings, rich text, sparse cells, booleans, errors, gaps, 1904 dates ── */
{
  const files = {
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8('<workbook xmlns:r="r"><workbookPr date1904="1"/><sheets><sheet name="Data &amp; more" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/sharedStrings.xml": strToU8('<sst><si><t>Name</t></si><si><r><t>Ri</t></r><r><rPr><b/></rPr><t xml:space="preserve">ch </t></r><rPh><t>x</t></rPh></si><si><t>Line_x000D_\nTwo</t></si><si><t>When</t></si></sst>'),
    "xl/styles.xml": strToU8('<styleSheet><numFmts><numFmt numFmtId="170" formatCode="yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="4"/></cellXfs></styleSheet>'),
    "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="inlineStr"><is><t>Ok?</t></is></c></row>'
      + '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="C3" s="1"><v>44895</v></c><c r="D3" t="b"><v>1</v></c></row>'
      + '<row r="4"><c r="A4" t="s"><v>2</v></c><c r="B4" s="2"><v>1234.5</v></c><c r="D4" t="e"><v>#N/A</v></c></row>'
      + '</sheetData></worksheet>'),
  };
  const r = readXlsx(zipSync(files));
  checks["built: sheet name entity"] = r.sheets?.[0].name === "Data & more";
  const rows = r.sheets[0].rows;
  checks["built: rich text joined, phonetic skipped"] = rows[2][0] === "Rich ";
  checks["built: Excel escape _x000D_ dropped to CR"] = rows[3][0] === "Line\r\nTwo";
  checks["built: 1904 date with custom format"] = rows[2][2] === "2026-12-01";
  checks["built: boolean, error, builtin #,##0.00"] = rows[2][3] === "TRUE" && rows[3][3] === "#N/A" && rows[3][1] === "1,234.50";
  const t = recordsFromTable(rows);
  checks["built: empty row skipped, unnamed empty column dropped, gap column kept"] = t.rows.length === 2
    && eq(t.columns, ["Name", "Column 2", "When", "Ok?"]) && t.rows[1]["Column 2"] === "1,234.50";
}
checks["not a workbook → error"] = !!readXlsx(new Uint8Array([1, 2, 3])).error;
checks["zip without workbook → error"] = !!readXlsx(zipSync({ "a.txt": strToU8("x") })).error;

/* ── file names ── */
{
  const taken = new Set();
  const a = fileNameFor("Invoice ${Invoice number} - ${Client}", { "Invoice number": "1001", Client: "Acme/Co: \"Ltd\"" }, taken, "Document 1");
  const b = fileNameFor("Invoice ${Invoice number}", { "Invoice number": "1001" }, taken, "Document 2");
  const c = fileNameFor("Invoice ${Invoice number}", { "Invoice number": "1001" }, taken, "Document 3");
  const d = fileNameFor("${Missing}", {}, taken, "Document 4");
  checks["file names: filled, unsafe characters dropped"] = a === "Invoice 1001 - Acme Co Ltd.pdf";
  checks["file names: duplicates numbered (case-insensitive)"] = b === "Invoice 1001.pdf" && c === "Invoice 1001 (2).pdf";
  checks["file names: empty → fallback"] = d === "Document 4.pdf";
}

const failed = Object.entries(checks).filter(([, ok]) => !ok);
for (const [k, ok] of Object.entries(checks)) console.log(`${ok ? "PASS" : "FAIL"}  ${k}`);
console.log(`\n${Object.keys(checks).length - failed.length}/${Object.keys(checks).length} workbook checks passed`);
if (failed.length) process.exit(1);
