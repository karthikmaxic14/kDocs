/* Excel workbooks (.xlsx) → rows of text, as Excel shows them.

   An .xlsx is a zip of XML parts: the workbook (sheet names), shared strings,
   styles (number formats) and one XML part per sheet. Each cell comes out as the
   text Excel displays: 1200 with format "₹#,##0.00" → "₹1,200.00", a date serial
   → "29-Nov-2026", 0.125 with "0.0%" → "12.5%". That is what people expect to
   see in their documents.

   Pure (no DOM): XML is read with regular expressions, which is enough for the
   flat, machine-written parts of a workbook. Runs in the browser and in Node. */
import { unzipSync, strFromU8 } from "fflate";

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s) => String(s ?? "")
  .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))   // Excel's own escapes (_x000D_)
  .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()]);
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unxml(m[1]) : null;
};
/* All <t> text of a string item, skipping phonetic hints (<rPh>). */
const textOf = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)]
  .map((m) => unxml(m[1] || "")).join("");

/* ── number formats ── */

const BUILTIN_FMT = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00",
  12: "# ?/?", 13: "# ??/??", 14: "dd-mm-yyyy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy",
  18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "dd-mm-yyyy h:mm",
  37: "#,##0 ;(#,##0)", 38: "#,##0 ;(#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;(#,##0.00)",
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/* The format without colours, conditions, quoted text and escapes: what's left decides date or number. */
const bare = (f) => f.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "").replace(/[_*]./g, "");
export const isDateFormat = (f) => {
  if (!f || /^general$/i.test(f)) return false;
  const b = bare(f.split(";")[0]);
  return /[dmyhs]/i.test(b) && !/[0#?]/.test(b.replace(/s+\.0+/gi, ""));
};

/** Excel serial day → Date (UTC fields hold the wall-clock value). */
export function serialToDate(serial, date1904 = false) {
  let days = serial + (date1904 ? 1462 : 0);
  if (!date1904 && days < 61) days += 1;                  // Excel's fictional 29 Feb 1900
  const ms = Math.round((days - 25569) * 86400000);
  return new Date(ms);
}

function formatDate(d, fmt) {
  const f = fmt.split(";")[0].replace(/\[(?!h\]|m\]|s\])[^\]]*\]/gi, "");
  const tokens = [];
  const re = /"([^"]*)"|\\(.)|(yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|\[h\]|hh|h|ss|s|AM\/PM|am\/pm|A\/P|a\/p|\.0+)|([_*].)|([\s\S])/gi;
  for (let m; (m = re.exec(f));) {
    if (m[1] !== undefined) tokens.push({ lit: m[1] });
    else if (m[2] !== undefined) tokens.push({ lit: m[2] });
    else if (m[3] !== undefined) tokens.push({ t: m[3] });
    else if (m[4] !== undefined) tokens.push({ lit: m[4][0] === "_" ? " " : "" });
    else tokens.push({ lit: m[5] });
  }
  const ampm = tokens.some((x) => x.t && /^(am\/pm|a\/p)$/i.test(x.t));
  /* "m" next to hours or seconds means minutes. */
  tokens.forEach((x, i) => {
    if (!x.t || !/^mm?$/i.test(x.t)) return;
    const prev = tokens.slice(0, i).reverse().find((y) => y.t);
    const next = tokens.slice(i + 1).find((y) => y.t);
    if ((prev && /^(\[h\]|hh?)$/i.test(prev.t)) || (next && /^ss?$/i.test(next.t))) x.min = true;
  });
  const Y = d.getUTCFullYear(), Mo = d.getUTCMonth(), D = d.getUTCDate(), wd = d.getUTCDay();
  const H = d.getUTCHours(), Mi = d.getUTCMinutes(), S = d.getUTCSeconds();
  const p2 = (n) => String(n).padStart(2, "0");
  const h12 = H % 12 || 12;
  return tokens.map((x) => {
    if (x.lit !== undefined) return x.lit;
    const t = x.t;
    const lo = t.toLowerCase();
    if (x.min) return lo === "mm" ? p2(Mi) : String(Mi);
    switch (lo) {
      case "yyyy": return String(Y);
      case "yy": return p2(Y % 100);
      case "mmmmm": return MONTHS[Mo][0];
      case "mmmm": return MONTHS[Mo];
      case "mmm": return MONTHS[Mo].slice(0, 3);
      case "mm": return p2(Mo + 1);
      case "m": return String(Mo + 1);
      case "dddd": return DAYS[wd];
      case "ddd": return DAYS[wd].slice(0, 3);
      case "dd": return p2(D);
      case "d": return String(D);
      case "[h]": return String(Math.floor((d.getTime() + 2209161600000) / 3600000));
      case "hh": return p2(ampm ? h12 : H);
      case "h": return String(ampm ? h12 : H);
      case "ss": return p2(S);
      case "s": return String(S);
      case "am/pm": return H < 12 ? "AM" : "PM";
      case "a/p": return H < 12 ? "A" : "P";
      default: return t[0] === "." ? "" : t;
    }
  }).join("");
}

/* "General": integers as they are, other numbers to 10 significant digits (no 0.30000000000000004). */
const general = (n) => (Number.isInteger(n) ? String(n) : String(parseFloat(n.toPrecision(10))));

function formatNumber(n, fmt) {
  const sections = fmt.split(";");
  let f = sections[0], v = n, negSection = false;
  if (n < 0 && sections[1] !== undefined && sections[1] !== "") { f = sections[1]; v = -n; negSection = true; }
  else if (n === 0 && sections[2] !== undefined && sections[2] !== "") { f = sections[2]; v = 0; }
  /* Literal parts: "text", \x, [$₹-4009] currency, _x spacing, *x fill. Colours and conditions dropped. */
  let out = "", core = "", coreAt = -1;
  const re = /"([^"]*)"|\\(.)|\[\$([^\]-]*)(?:-[^\]]*)?\]|\[[^\]]*\]|_.|\*.|([0#?,.]+(?:[eE][+-][0#]+)?)|(%)|([\s\S])/g;
  for (let m; (m = re.exec(f));) {
    if (m[1] !== undefined) out += m[1];
    else if (m[2] !== undefined) out += m[2];
    else if (m[3] !== undefined) out += m[3];
    else if (m[4] !== undefined) { if (coreAt < 0) { coreAt = out.length; core = m[4]; out += "\u0000"; } else if (/[0#?]/.test(m[4])) core += m[4]; }
    else if (m[5] !== undefined) { out += "%"; v *= 100; }
    else if (m[6] !== undefined) out += m[6];
  }
  if (coreAt < 0) return out || general(n);                // text only, e.g. "Paid"
  const sci = /[eE][+-]/.exec(core);
  let num;
  if (sci) {
    const mant = core.slice(0, sci.index);
    const dec = (mant.split(".")[1] || "").replace(/[^0#?]/g, "").length;
    num = v.toExponential(dec).replace(/e([+-])(\d)$/, "E$10$2").replace("e", "E");
  } else {
    /* Trailing commas scale by 1000 each; a comma inside the digits means thousands separators. */
    const trail = /,+$/.exec(core);
    if (trail) { v /= 1000 ** trail[0].length; core = core.slice(0, trail.index); }
    const [ip, dp = ""] = core.split(".");
    const minDec = (dp.match(/0/g) || []).length, maxDec = (dp.match(/[0#?]/g) || []).length;
    let s = Math.abs(v).toFixed(maxDec);
    if (maxDec > minDec) s = s.replace(new RegExp(`0{1,${maxDec - minDec}}$`), "").replace(/\.$/, "");
    let [i, d] = s.split(".");
    const minInt = (ip.match(/0/g) || []).length;
    i = i.replace(/^0+(?=\d)/, "");
    if (i === "0" && minInt === 0) i = "";
    i = i.padStart(minInt, "0");
    if (ip.includes(",")) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    num = i + (d !== undefined ? "." + d : "");
  }
  const neg = n < 0 && !negSection && Number(num.replace(/[^0-9.]/g, "")) !== 0 ? "-" : "";   // the format has no negative section
  return (neg + out.replace("\u0000", num)).trim() || general(n);
}

/** One cell's display text from its raw value and Excel number format. */
export function formatCell(value, formatCode, { date1904 = false } = {}) {
  if (typeof value !== "number" || !isFinite(value)) return String(value ?? "");
  const f = formatCode || "General";
  if (/^general$/i.test(f) || f === "@") return general(value);
  if (isDateFormat(f)) return formatDate(serialToDate(value, date1904), f);
  return formatNumber(value, f);
}

/* ── workbook ── */

const colIndex = (ref) => {
  const letters = /^[A-Z]+/i.exec(ref || "")?.[0].toUpperCase() || "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/**
 * An .xlsx file's bytes → { sheets: [{ name, rows: string[][] }] } or { error }.
 * Hidden sheets are left out. Formulas give their last calculated value.
 */
export function readXlsx(bytes) {
  let files;
  try {
    files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  } catch {
    return { error: "This file isn't a readable Excel workbook (.xlsx). Older .xls files: save them as .xlsx or CSV first." };
  }
  const part = (p) => (files[p] ? strFromU8(files[p]) : null);
  const wb = part("xl/workbook.xml");
  if (!wb) return { error: "This file isn't an Excel workbook (.xlsx)." };
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(wb);

  const rels = {};
  for (const m of (part("xl/_rels/workbook.xml.rels") || "").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id"), target = attr(m[0], "Target");
    if (id && target) rels[id] = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  }
  const shared = [...(part("xl/sharedStrings.xml") || "").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textOf(m[1] || ""));

  const styles = part("xl/styles.xml") || "";
  const custom = {};
  for (const m of styles.matchAll(/<numFmt\b[^>]*\/?>/g)) custom[attr(m[0], "numFmtId")] = attr(m[0], "formatCode");
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || "";
  const xfFormats = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = attr(m[0], "numFmtId") || "0";
    return custom[id] ?? BUILTIN_FMT[id] ?? "General";
  });

  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const tag = m[0];
    if (/\sstate="(hidden|veryHidden)"/.test(tag)) continue;
    const rid = attr(tag, "r:id") ?? /\s[\w]+:id="([^"]*)"/.exec(tag)?.[1];
    const xml = part(rels[rid]);
    if (!xml) continue;
    const rows = [];
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
      const rowNum = +(attr(`<row ${r[1] || ""}>`, "r") || rows.length + 1) - 1;
      const row = [];
      for (const c of (r[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const head = `<c ${c[1]}>`;
        const t = attr(head, "t"), s = attr(head, "s"), body = c[2] || "";
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let text = "";
        if (t === "s") text = shared[+v] ?? "";
        else if (t === "inlineStr") text = textOf(body);
        else if (t === "str" || t === "e") text = unxml(v ?? "");
        else if (t === "b") text = v === "1" ? "TRUE" : "FALSE";
        else if (t === "d") text = unxml(v ?? "");
        else if (v !== undefined && v !== "") text = formatCell(Number(v), xfFormats[+(s || 0)], { date1904 });
        const at = attr(head, "r") ? colIndex(attr(head, "r")) : row.length;
        row[at] = text;
      }
      rows[rowNum] = Array.from(row, (x) => x ?? "");
    }
    sheets.push({ name: attr(tag, "name") || `Sheet${sheets.length + 1}`, rows: Array.from(rows, (x) => x ?? []) });
  }
  if (!sheets.length) return { error: "This workbook has no visible sheets." };
  return { sheets };
}
