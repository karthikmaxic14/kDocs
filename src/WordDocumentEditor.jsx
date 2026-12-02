import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from "react";
import mammoth from "mammoth";
import { unzipSync } from "fflate";
import { eqHtml, texToMathML, texToOmml, ommlToTex, EQ_GREEK, EQ_OPS, EQ_SYMS } from "./eqmath.js";
import {
  Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight,
  AlignJustify, List, ListOrdered, Indent, Outdent, Link2, Image as ImageIcon,
  Table as TableIcon, Quote, Code2, Minus, Undo2, Redo2, Search, Upload,
  Download, FileText, Palette, Highlighter, Eraser, ChevronDown, X,
  Rows3, Columns3, Trash2, PanelLeftClose, PanelLeft, Check, SeparatorHorizontal,
  Hash, FileDigit, Calendar, AArrowUp, AArrowDown,
  ImagePlus, WrapText, Maximize2, RefreshCw,
  Superscript, Subscript, Paintbrush, CaseSensitive, ListTree, UnfoldVertical,
  BetweenHorizontalStart, BetweenHorizontalEnd, BetweenVerticalStart, BetweenVerticalEnd,
  TableCellsMerge, TableCellsSplit, PaintBucket, AlignVerticalJustifyStart, AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd, Grid3x3, FileDown, Printer, Eye, Radical, Sigma, Sheet, Files, FileSpreadsheet, FolderArchive,
} from "lucide-react";
import { parseRecords, recordsFromTable, autoMatch, recordValues, checkRecords, recordLabel, csvTemplate, fileNameFor, MAX_RECORDS } from "./generate/records.js";
import { readXlsx } from "./generate/xlsx.js";

/* ══════════════════════════════════════════════════════════════════════
   PART 1 — DOCX WRITER
   Zero-dependency HTML → OOXML. Hand-rolled ZIP (STORE method) + CRC32.
   No JSZip, no docx-js. Validated against the OOXML XSD and rendered
   through LibreOffice before shipping.
   ══════════════════════════════════════════════════════════════════════ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const utf8 = (str) => new TextEncoder().encode(str);

function b64ToBytes(b64) {
  try {
    let s = String(b64).replace(/\s+/g, "");
    const pad = s.length % 4;
    if (pad === 1) return null;
    if (pad) s += "=".repeat(4 - pad);
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null; // a malformed image must never kill the whole export
  }
}

function zipStore(entries) {
  const enc = entries.map((e) => {
    const nameBytes = utf8(e.name);
    const data = e.data instanceof Uint8Array ? e.data : utf8(e.data);
    return { nameBytes, data, crc: crc32(data) };
  });
  const LFH = 30, CDH = 46, EOCD = 22;
  let localSize = 0, centralSize = 0;
  for (const e of enc) {
    localSize += LFH + e.nameBytes.length + e.data.length;
    centralSize += CDH + e.nameBytes.length;
  }
  const buf = new Uint8Array(localSize + centralSize + EOCD);
  const dv = new DataView(buf.buffer);
  let off = 0;
  const offsets = [];
  const u16 = (v) => { dv.setUint16(off, v, true); off += 2; };
  const u32 = (v) => { dv.setUint32(off, v >>> 0, true); off += 4; };
  const raw = (b) => { buf.set(b, off); off += b.length; };

  for (const e of enc) {
    offsets.push(off);
    u32(0x04034b50); u16(20); u16(0x0800); u16(0); u16(0); u16(0x21);
    u32(e.crc); u32(e.data.length); u32(e.data.length);
    u16(e.nameBytes.length); u16(0);
    raw(e.nameBytes); raw(e.data);
  }
  const cdStart = off;
  enc.forEach((e, i) => {
    u32(0x02014b50); u16(20); u16(20); u16(0x0800); u16(0); u16(0); u16(0x21);
    u32(e.crc); u32(e.data.length); u32(e.data.length);
    u16(e.nameBytes.length); u16(0); u16(0); u16(0); u16(0); u32(0);
    u32(offsets[i]); raw(e.nameBytes);
  });
  const cdSize = off - cdStart;
  u32(0x06054b50); u16(0); u16(0); u16(enc.length); u16(enc.length);
  u32(cdSize); u32(cdStart); u16(0);
  return buf;
}

const TWIP_PER_IN = 1440;
const EMU_PER_PX = 9525;
const pxToHalfPt = (px) => Math.max(2, Math.round(px * 1.5));
const pxToTwip = (px) => Math.round(px * 15);
const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PAGES = {
  A4: { w: 11906, h: 16838, px: [794, 1123] },
  Letter: { w: 12240, h: 15840, px: [816, 1056] },
  Legal: { w: 12240, h: 20160, px: [816, 1344] },
};

function cssColorToHex(c) {
  if (!c) return null;
  c = String(c).trim();
  if (c.startsWith("#")) {
    if (c.length === 4) return (c[1] + c[1] + c[2] + c[2] + c[3] + c[3]).toUpperCase();
    return c.slice(1, 7).toUpperCase();
  }
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(c);
  if (m) return [1, 2, 3].map((i) => (+m[i]).toString(16).padStart(2, "0")).join("").toUpperCase();
  const named = {
    black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF",
    yellow: "FFFF00", gray: "808080", grey: "808080", orange: "FFA500", purple: "800080",
    transparent: null,
  };
  return named[c.toLowerCase()] !== undefined ? named[c.toLowerCase()] : null;
}

function readInline(el, inherited) {
  const s = { ...inherited };
  const tag = el.tagName ? el.tagName.toLowerCase() : "";
  if (tag === "b" || tag === "strong") s.b = true;
  if (tag === "i" || tag === "em") s.i = true;
  if (tag === "u" || tag === "ins") s.u = true;
  if (tag === "s" || tag === "strike" || tag === "del") s.strike = true;
  if (tag === "sub") s.vert = "subscript";
  if (tag === "sup") s.vert = "superscript";
  if (tag === "mark") s.shd = s.shd || "FFF176";
  if (tag === "code" || tag === "kbd" || tag === "samp") s.mono = true;

  const st = el.style;
  if (st) {
    const fw = st.fontWeight;
    if (fw && (fw === "bold" || fw === "bolder" || parseInt(fw, 10) >= 600)) s.b = true;
    if (st.fontStyle === "italic") s.i = true;
    if (st.textDecoration && st.textDecoration.includes("underline")) s.u = true;
    if (st.textDecoration && st.textDecoration.includes("line-through")) s.strike = true;
    if (st.textTransform === "uppercase") s.caps = true;
    if (st.fontVariant && st.fontVariant.includes("small-caps")) s.smallCaps = true;
    if (st.color) s.color = cssColorToHex(st.color) || s.color;
    if (st.backgroundColor) s.shd = cssColorToHex(st.backgroundColor) || s.shd;
    if (st.fontFamily) s.font = st.fontFamily.split(",")[0].replace(/["']/g, "").trim();
    if (st.fontSize) {
      const m = /^([\d.]+)(px|pt)$/.exec(st.fontSize.trim());
      if (m) s.sz = m[2] === "pt" ? Math.round(parseFloat(m[1]) * 2) : pxToHalfPt(parseFloat(m[1]));
    }
  }
  if (tag === "font") {
    const c = el.getAttribute("color"); if (c) s.color = cssColorToHex(c);
    const f = el.getAttribute("face"); if (f) s.font = f.split(",")[0].replace(/["']/g, "").trim();
  }
  return s;
}

/* CT_RPr enforces child ORDER. Out of order = "Word found unreadable content." */
function runProps(s) {
  const p = [];
  if (s.link) p.push('<w:rStyle w:val="Hyperlink"/>');
  if (s.font || s.mono) {
    const f = esc(s.mono ? s.font || "Consolas" : s.font);
    p.push(`<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}"/>`);
  }
  if (s.b) p.push("<w:b/><w:bCs/>");
  if (s.i) p.push("<w:i/><w:iCs/>");
  if (s.caps) p.push("<w:caps/>");
  else if (s.smallCaps) p.push("<w:smallCaps/>");
  if (s.strike) p.push("<w:strike/>");
  if (s.color) p.push(`<w:color w:val="${s.color}"/>`);
  if (s.sz) p.push(`<w:sz w:val="${s.sz}"/><w:szCs w:val="${s.sz}"/>`);
  if (s.u) p.push('<w:u w:val="single"/>');
  if (s.shd) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${s.shd}"/>`);
  if (s.vert) p.push(`<w:vertAlign w:val="${s.vert}"/>`);
  return p.length ? `<w:rPr>${p.join("")}</w:rPr>` : "";
}

const textRun = (text, s) =>
  text ? `<w:r>${runProps(s)}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>` : "";

/* A picture's display size: its width/height attributes (what resize and
   import set), then inline CSS px, then the element's own report. Export
   works on an off-screen copy, where img.width is the file's natural size —
   so the attributes must come first. */
function picSize(img) {
  const num = (v) => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : 0; };
  let w = num(img.getAttribute("width")) || num(img.style?.width) || img.width || 0;
  let h = num(img.getAttribute("height")) || num(img.style?.height) || img.height || 0;
  if (w && !h && img.naturalWidth) h = Math.round((w * img.naturalHeight) / img.naturalWidth);
  return [w, h];
}

/* Light-grey fill used to write an empty picture placeholder to Word. */
const PLACEHOLDER_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAARSURBVBhXY3j+6t1/EGaAMQCGMg759jgVUwAAAABJRU5ErkJggg==";

function imageRun(ctx, src, wPx, hPx, el = null) {
  const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/i.exec(src || "");
  if (!m) return "";
  let ext = m[1].toLowerCase();
  if (ext === "jpg") ext = "jpeg";
  if (ext === "webp") return "";
  const bytes = b64ToBytes(m[2]);
  if (!bytes || !bytes.length) return "";
  const id = ++ctx.imgSeq;
  const name = `image${id}.${ext}`;
  ctx.media.push({ name: `word/media/${name}`, data: bytes });
  const rid = `rIdImg${id}`;
  ctx.rels.push(
    `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`
  );
  const mode = el?.getAttribute?.("data-anchor") || null; // abs | tb | 1 (float) — imported floating picture
  const maxPx = 624;
  let w = wPx || 480, h = hPx || 320;
  if (w > maxPx && !mode) { h = Math.round((h * maxPx) / w); w = maxPx; }
  const cx = Math.round(w * EMU_PER_PX), cy = Math.round(h * EMU_PER_PX);
  const graphic =
    `<wp:docPr id="${id}" name="Picture ${id}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic>`;
  if (mode) {
    /* Floating picture: position from the text column / paragraph, wrapping
       and behind/in-front exactly as imported (see placeAnchored). */
    const E = (px) => Math.round((parseFloat(px) || 0) * EMU_PER_PX);
    const [dT, dB, dL, dR] = (el.getAttribute("data-dist") || "0,0,0,0").split(",").map(E);
    const hAlign = el.getAttribute("data-halign");
    const posH = hAlign && ["left", "right", "center", "inside", "outside"].includes(hAlign)
      ? `<wp:positionH relativeFrom="margin"><wp:align>${hAlign}</wp:align></wp:positionH>`
      : `<wp:positionH relativeFrom="column"><wp:posOffset>${E(el.getAttribute("data-ax"))}</wp:posOffset></wp:positionH>`;
    const posV = `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${E(el.getAttribute("data-y"))}</wp:posOffset></wp:positionV>`;
    const behind = mode === "abs" && el.style?.zIndex === "-1" ? 1 : 0;
    const wrap = mode === "abs" ? "<wp:wrapNone/>" : mode === "tb" ? "<wp:wrapTopAndBottom/>" : '<wp:wrapSquare wrapText="bothSides"/>';
    return (
      `<w:r><w:drawing><wp:anchor distT="${dT}" distB="${dB}" distL="${dL}" distR="${dR}" simplePos="0" relativeHeight="${251658240 + id}" ` +
      `behindDoc="${behind}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>${posH}${posV}` +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${wrap}${graphic}</wp:anchor></w:drawing></w:r>`
    );
  }
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${graphic}</wp:inline></w:drawing></w:r>`
  );
}

function inlineXml(ctx, node, style) {
  let out = "";
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      out += textRun(child.nodeValue.replace(/\s+/g, " "), style);
      continue;
    }
    if (child.nodeType !== 1) continue;
    const tag = child.tagName.toLowerCase();
    if (tag === "br") { out += `<w:r>${runProps(style)}<w:br/></w:r>`; continue; }
    if (child.classList?.contains("kwx-tab")) { out += `<w:r>${runProps(style)}<w:tab/></w:r>`; continue; }
    if (child.classList?.contains("kwx-mk")) continue; // display-only paragraph-mark strut
    if (child.classList?.contains("kwx-shape")) continue; // imported drawing shape — not written back
    if (child.classList?.contains("kwx-ph")) { // picture placeholder → a grey picture of the same size
      out += imageRun(ctx, PLACEHOLDER_PNG, parseFloat(child.style.width) || 320, parseFloat(child.style.height) || 200, child);
      continue;
    }
    if (child.classList?.contains("kwx-eq")) { // equation → Word equation (OMML)
      out += texToOmml(child.getAttribute("data-tex") || "", child.getAttribute("data-display") === "1");
      continue;
    }
    if (child.classList?.contains("kwx-fld")) { // page / total / date / filename field (header tables)
      const f = child.getAttribute("data-fld");
      const instr = f === "SUM" ? sumInstr(child)
        : f === "PAGE" ? " PAGE " : f === "NUMPAGES" ? " NUMPAGES " : f === "DATE" ? ' DATE \\@ "MMMM d, yyyy" ' : " FILENAME ";
      out += fieldRun(instr, child.textContent || (f === "SUM" ? "0" : "1"), style);
      continue;
    }
    if (tag === "img") {
      out += imageRun(ctx, child.getAttribute("src"), ...picSize(child), child);
      continue;
    }
    if (tag === "a" && child.getAttribute("href")) {
      const rid = `rIdLnk${++ctx.linkSeq}`;
      ctx.rels.push(
        `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(child.getAttribute("href"))}" TargetMode="External"/>`
      );
      out += `<w:hyperlink r:id="${rid}">${inlineXml(ctx, child, { ...style, link: true })}</w:hyperlink>`;
      continue;
    }
    out += inlineXml(ctx, child, readInline(child, style));
  }
  return out;
}

/* CT_PPrBase enforces child ORDER too. */
function paraProps({ style, align, indent, numId, ilvl, spacing, border, shd, keepNext, tabs }) {
  const p = [];
  if (style) p.push(`<w:pStyle w:val="${style}"/>`);
  if (keepNext) p.push("<w:keepNext/>");
  if (numId) p.push(`<w:numPr><w:ilvl w:val="${ilvl || 0}"/><w:numId w:val="${numId}"/></w:numPr>`);
  if (border) p.push(border);
  if (shd) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${shd}"/>`);
  if (tabs) p.push(tabs);
  if (spacing) p.push(spacing);
  if (typeof indent === "string") p.push(indent);
  else if (indent) p.push(`<w:ind w:left="${indent}"/>`);
  if (align) p.push(`<w:jc w:val="${align}"/>`);
  return p.length ? `<w:pPr>${p.join("")}</w:pPr>` : "";
}

const ALIGN = { left: "left", center: "center", right: "right", justify: "both", start: "left", end: "right" };
const alignOf = (el) => {
  const a = (el.style && el.style.textAlign) || el.getAttribute?.("align") || "";
  return ALIGN[String(a).toLowerCase()] || null;
};
const indentOf = (el) => {
  const ml = el.style?.marginLeft || el.style?.paddingLeft;
  const m = ml && /^([\d.]+)px$/.exec(String(ml).trim());
  return m ? pxToTwip(parseFloat(m[1])) : null;
};

/* Paragraphs that came from a Word file carry their original spacing in
   data-sp ("before,after,line,rule" in twips) — write it back verbatim. */
const spacingOf = (el) => {
  const raw = el.getAttribute?.("data-sp");
  if (!raw) return null;
  const [sb, sa, line, rule] = raw.split(",");
  if ([sb, sa, line].some((v) => !/^\d+$/.test(v))) return null;
  const lr = ["auto", "exact", "atLeast"].includes(rule) ? rule : "auto";
  return `<w:spacing w:before="${sb}" w:after="${sa}" w:line="${line}" w:lineRule="${lr}"/>`;
};
const TAB_VALS = new Set(["left", "right", "center", "decimal", "bar", "num", "start", "end"]);
const TAB_LEADERS = new Set(["none", "dot", "hyphen", "underscore", "heavy", "middleDot"]);
const tabsXmlOf = (el) => {
  const raw = el.getAttribute?.("data-tabs");
  if (!raw) return null;
  const tabs = raw.split(";").map((s) => s.split(":"))
    .filter(([v, pos, l]) => TAB_VALS.has(v) && /^-?\d+$/.test(pos) && TAB_LEADERS.has(l))
    .map(([v, pos, l]) => `<w:tab w:val="${v}"${l !== "none" ? ` w:leader="${l}"` : ""} w:pos="${pos}"/>`);
  return tabs.length ? `<w:tabs>${tabs.join("")}</w:tabs>` : null;
};
const pxOf = (v) => { const m = /^(-?[\d.]+)px$/.exec(String(v || "").trim()); return m ? parseFloat(m[1]) : 0; };
const indXmlOf = (el, withLeft = true) => {
  const left = withLeft ? pxOf(el.style?.marginLeft || el.style?.paddingLeft) : 0;
  const right = pxOf(el.style?.marginRight);
  const first = pxOf(el.style?.textIndent);
  if (!left && !right && !first) return null;
  const a = [];
  if (left) a.push(`w:left="${pxToTwip(left)}"`);
  if (right) a.push(`w:right="${pxToTwip(right)}"`);
  if (first > 0) a.push(`w:firstLine="${pxToTwip(first)}"`);
  if (first < 0) a.push(`w:hanging="${pxToTwip(-first)}"`);
  return `<w:ind ${a.join(" ")}/>`;
};

const BLOCK_CONTAINERS = new Set(["section", "article", "main", "header", "footer", "aside", "figure", "tbody", "thead"]);

/* A table as Word sees it: a grid of columns, each cell covering cs columns
   and rs rows (colspan / rowspan). m[r][c] is the cell over that grid slot. */
function tableGrid(table) {
  const rows = Array.from(table.rows || []);
  const m = rows.map(() => []);
  const pos = new Map();
  rows.forEach((tr, r) => {
    let c = 0;
    for (const cell of Array.from(tr.cells)) {
      while (m[r][c]) c++;
      const cs = Math.max(1, cell.colSpan || 1);
      const rs = Math.max(1, Math.min(cell.rowSpan || rows.length - r, rows.length - r));
      pos.set(cell, { r, c, rs, cs });
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) m[r + i][c + j] = cell;
      c += cs;
    }
  });
  const cols = Math.max(0, ...m.map((row) => row.length));
  return { rows, m, pos, cols };
}

/* Column widths in px: the table's <colgroup> (imported, or set by dragging a
   border), else null. */
function colWidthsPx(table, cols) {
  const cg = Array.from(table.querySelectorAll(":scope > colgroup > col"));
  const ws = cg.map((c) => parseFloat(c.style.width));
  return ws.length === cols && ws.every((w) => w > 0) ? ws : null;
}

/* ── Table formulas: =SUM(ABOVE) / =SUM(LEFT), as Word does them ──
   A cell's value is the number in it; currency symbols, thousands
   separators, % and (negatives) are understood. Walking up (or left) from
   the formula, empty cells are skipped and the first text cell (a header)
   ends the range. Kept live: recomputed on every edit. */
const CURRENCY_RE = /^(?:[$€£¥₹₩₽₺₦₱]|rs\.?|inr|usd|eur|gbp)/i;
function cellNumber(cell) {
  const raw = (cell.textContent || "").replace(/[\s ​]/g, "");
  if (!raw) return { kind: "empty" };
  let t = raw, neg = false, prefix = "", pct = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (t.startsWith("-") || t.startsWith("−")) { neg = !neg; t = t.slice(1); }
  const cur = CURRENCY_RE.exec(t);
  if (cur) { prefix = cur[0]; t = t.slice(prefix.length); }
  if (t.startsWith("-") || t.startsWith("−")) { neg = !neg; t = t.slice(1); }
  if (t.endsWith("%")) { pct = true; t = t.slice(0, -1); }
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(t) || !/\d/.test(t)) return { kind: "text" };
  const dec = (t.split(".")[1] || "").length;
  return { kind: "num", v: (neg ? -1 : 1) * parseFloat(t.replace(/,/g, "")), dec, comma: t.includes(","), prefix, pct };
}
function sumCells(cells) {
  let total = 0, dec = 0, comma = false, n = 0;
  const prefixes = new Set(), pcts = new Set();
  for (const c of cells) {
    const x = cellNumber(c);
    if (x.kind === "empty") continue;
    if (x.kind === "text") break;          // a header ends the range
    total += x.v; n++;
    dec = Math.max(dec, x.dec); comma = comma || x.comma;
    prefixes.add(x.prefix); pcts.add(x.pct);
  }
  const prefix = prefixes.size === 1 ? [...prefixes][0] : "";
  const pct = pcts.size === 1 && pcts.has(true);
  const body = Math.abs(total).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: comma || Math.abs(total) >= 10000 });
  return { n, text: `${total < 0 ? "-" : ""}${prefix}${body}${pct ? "%" : ""}`, fmt: `${prefix}|${dec}|${comma ? 1 : 0}|${pct ? 1 : 0}` };
}
function computeTableSums(root) {
  if (!root) return;
  root.querySelectorAll('.kwx-fld[data-fld="SUM"]').forEach((f) => {
    const td = f.closest("td,th");
    if (!td) return;
    const g = tableGrid(td.closest("table"));
    const p = g.pos.get(td);
    if (!p) return;
    const dir = (f.getAttribute("data-dir") || "ABOVE").toUpperCase();
    const seq = [];
    const push = (c) => { if (c && c !== td && !seq.includes(c)) seq.push(c); };
    if (dir === "LEFT") for (let c = p.c - 1; c >= 0; c--) push(g.m[p.r][c]);
    else if (dir === "RIGHT") for (let c = p.c + p.cs; c < g.cols; c++) push(g.m[p.r][c]);
    else if (dir === "BELOW") for (let r = p.r + p.rs; r < g.rows.length; r++) push(g.m[r][p.c]);
    else for (let r = p.r - 1; r >= 0; r--) push(g.m[r][p.c]);
    const { text, fmt } = sumCells(seq);
    if (f.textContent !== text) f.textContent = text;
    if (f.getAttribute("data-fmt") !== fmt) f.setAttribute("data-fmt", fmt);   // Word number format for export
  });
}

function tableXml(ctx, table) {
  const { rows, m, pos, cols: colCount } = tableGrid(table);
  if (!rows.length || !colCount) return "";
  const px = colWidthsPx(table, colCount);
  const tw = px
    ? px.map((w) => Math.max(1, Math.round(w * 15)))
    : Array(colCount).fill(Math.floor((/^([\d.]+)px$/.test(table.style?.width || "") ? parseFloat(table.style.width) * 15 : (ctx.textW || 9360)) / colCount));
  const totalW = tw.reduce((a, b) => a + b, 0);
  const grid = `<w:tblGrid>${tw.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
  const noBorder = table.classList.contains("kwx-no-border");
  const border = (side) => noBorder
    ? `<w:${side} w:val="nil"/>`
    : `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/>`;
  const tblPr =
    `<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${totalW}" w:type="dxa"/>` +
    `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr>`;
  const spanW = (c, cs) => tw.slice(c, c + cs).reduce((a, b) => a + b, 0);
  const VALIGN = { top: "top", middle: "center", bottom: "bottom" };
  const body = rows.map((tr, r) => {
    const isHead =
      !!tr.closest("thead") || (tr.children.length > 0 && Array.from(tr.children).every((c) => c.tagName.toLowerCase() === "th"));
    /* Walk the grid: a slot covered by a cell from a row above is Word's
       vMerge "continue" cell; a slot with no cell at all (ragged row) gets an empty one. */
    const slots = [];
    for (let c = 0; c < colCount;) {
      const td = m[r][c];
      if (!td) { slots.push({ empty: true, c }); c++; continue; }
      const p = pos.get(td);
      slots.push({ td, p, cont: p.r < r });
      c += p.cs;
    }
    const cells = slots.map(({ td, p, cont, empty, c }) => {
      if (empty) return `<w:tc><w:tcPr><w:tcW w:w="${tw[c]}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`;
      const span = p.cs;
      const bg = cssColorToHex(td.style?.backgroundColor) || (isHead && td.tagName === "TH" && !table.classList.contains("kwx-w") ? "EEF1F4" : null);
      const va = VALIGN[td.style?.verticalAlign] || (table.classList.contains("kwx-w") ? "top" : "center");
      const tcPr =
        `<w:tcPr><w:tcW w:w="${spanW(p.c, span)}" w:type="dxa"/>` +
        (span > 1 ? `<w:gridSpan w:val="${span}"/>` : "") +
        (p.rs > 1 ? (cont ? "<w:vMerge/>" : '<w:vMerge w:val="restart"/>') : "") +
        (bg ? `<w:shd w:val="clear" w:color="auto" w:fill="${bg}"/>` : "") +
        `<w:vAlign w:val="${va}"/></w:tcPr>`;
      if (cont) return `<w:tc>${tcPr}<w:p/></w:tc>`;
      /* Cells imported from Word hold real paragraphs — write each one back
         (with its spacing/alignment); a plain editor cell is one paragraph. */
      const blocks = Array.from(td.children).filter((c) => /^(P|H[1-6]|UL|OL|TABLE|BLOCKQUOTE)$/.test(c.tagName));
      if (blocks.length && blocks.length === td.children.length) {
        // tableXml ends with <w:p/> — which a cell needs after a nested table anyway
        const body = blocks.map((b) => (b.tagName === "TABLE" ? tableXml(ctx, b) : blockXml(ctx, b))).join("");
        return `<w:tc>${tcPr}${body || "<w:p/>"}</w:tc>`;
      }
      const inner = inlineXml(ctx, td, readInline(td, isHead ? { b: true } : {}));
      return `<w:tc>${tcPr}<w:p>${paraProps({ align: alignOf(td) })}${inner}</w:p></w:tc>`;
    }).join("");
    const hPx = /^([\d.]+)px$/.exec(tr.style?.height || "");
    const exactTw = /^\d+$/.test(tr.getAttribute("data-trh") || "") ? tr.getAttribute("data-trh") : null;
    const trH = hPx ? `<w:trHeight w:val="${exactTw || pxToTwip(parseFloat(hPx[1]))}" w:hRule="${tr.hasAttribute("data-exact") ? "exact" : "atLeast"}"/>` : "";
    const trPr = isHead || trH ? `<w:trPr>${trH}${isHead ? "<w:tblHeader/>" : ""}</w:trPr>` : "";
    return `<w:tr>${trPr}${cells}</w:tr>`;
  }).join("");
  return `<w:tbl>${tblPr}${grid}${body}</w:tbl><w:p/>`;
}

/* Table of contents → a real Word TOC field. The entries are its cached
   result (what Word shows until the field is updated), each with a dotted
   right tab to the page number. */
function tocXml(ctx, el) {
  const tabs = `<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${ctx.textW || 9026}"/></w:tabs>`;
  const lv = Math.min(9, Math.max(1, +el.getAttribute("data-levels") || 3));
  const title = el.querySelector(".kwx-toc-h")?.textContent || "Contents";
  const rows = Array.from(el.querySelectorAll(".kwx-toc-e"));
  const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    `<w:r><w:instrText xml:space="preserve"> TOC \\o "1-${lv}" \\h \\z \\u </w:instrText></w:r>` +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  let out = `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr>${textRun(title, {})}</w:p>`;
  if (!rows.length) return out + `<w:p>${begin}${textRun("No table of contents entries found.", {})}${end}</w:p>`;
  rows.forEach((r, i) => {
    const n = Math.min(9, +(/\bl(\d)\b/.exec(r.className)?.[1] || 1));
    out += `<w:p><w:pPr><w:pStyle w:val="TOC${n}"/>${tabs}</w:pPr>${i === 0 ? begin : ""}` +
      textRun(r.querySelector(".t")?.textContent || "", {}) + "<w:r><w:tab/></w:r>" +
      textRun(r.querySelector(".pg")?.textContent || "", {}) + `${i === rows.length - 1 ? end : ""}</w:p>`;
  });
  return out;
}

function blockXml(ctx, el, depth = 0, inList = false) {
  const tag = el.tagName.toLowerCase();
  const base = readInline(el, {});
  const align = alignOf(el);

  /* Hard page break — the one thing soft pagination cannot fake. */
  if (el.classList && el.classList.contains("kwx-pb"))
    return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

  if (el.classList && el.classList.contains("kwx-toc")) return tocXml(ctx, el);

  if (/^h[1-6]$/.test(tag))
    return `<w:p>${paraProps({ style: `Heading${tag[1]}`, align, keepNext: true, border: bdrXmlOf(el), tabs: tabsXmlOf(el), spacing: spacingOf(el), indent: indXmlOf(el) })}${inlineXml(ctx, el, base)}</w:p>`;

  if (tag === "p" || tag === "div")
    return `<w:p>${paraProps({ align, keepNext: el.hasAttribute?.("data-kn"), border: bdrXmlOf(el), tabs: tabsXmlOf(el), spacing: spacingOf(el), indent: inList ? null : (indXmlOf(el) || indentOf(el)) })}${inlineXml(ctx, el, base)}</w:p>`;

  if (tag === "blockquote")
    return `<w:p>${paraProps({ style: "Quote", align })}${inlineXml(ctx, el, base)}</w:p>`;

  if (tag === "pre")
    return el.textContent.replace(/\r/g, "").split("\n")
      .map((line) => `<w:p>${paraProps({ style: "CodeBlock" })}${textRun(line || " ", { mono: true, sz: 18 })}</w:p>`)
      .join("");

  if (tag === "hr")
    return `<w:p>${paraProps({
      border: '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>',
      spacing: '<w:spacing w:before="120" w:after="120"/>',
    })}</w:p>`;

  if (tag === "ul" || tag === "ol") {
    const numId = tag === "ul" ? 1 : 2;
    let out = "";
    for (const li of Array.from(el.children)) {
      if (li.tagName.toLowerCase() !== "li") continue;
      const nested = Array.from(li.children).filter((c) => ["ul", "ol"].includes(c.tagName.toLowerCase()));
      const clone = li.cloneNode(true);
      Array.from(clone.children).forEach((c) => {
        if (["ul", "ol"].includes(c.tagName.toLowerCase())) clone.removeChild(c);
      });
      out += `<w:p>${paraProps({
        style: "ListParagraph", numId, ilvl: Math.min(depth, 8), align: alignOf(li), border: bdrXmlOf(li), tabs: tabsXmlOf(li), spacing: spacingOf(li),
      })}${inlineXml(ctx, clone, readInline(li, {}))}</w:p>`;
      for (const n of nested) out += blockXml(ctx, n, depth + 1, true);
    }
    return out;
  }

  if (tag === "table") return tableXml(ctx, el);

  if (tag === "img")
    return `<w:p>${paraProps({ align: align || "center" })}${imageRun(ctx, el.getAttribute("src"), el.width, el.height)}</w:p>`;

  if (BLOCK_CONTAINERS.has(tag))
    return Array.from(el.children).map((c) => blockXml(ctx, c, depth)).join("");

  const inner = inlineXml(ctx, el, base);
  return inner ? `<w:p>${paraProps({ align })}${inner}</w:p>` : "";
}

/* ── headers & footers ──────────────────────────────────────────────────
   Different-first-page only: one shared header/footer for the whole doc,
   plus an optional distinct pair for page 1 (<w:titlePg/>). No per-section
   model. Each part is a single paragraph — three tab-separated zones,
   exactly how Word's own default header/footer works — not three separate
   editable regions. Images/hyperlinks are flattened to text: headers and
   footers get their own OOXML parts and would need their own .rels file to
   carry media, which this build does not wire up. */
/* =SUM(ABOVE) with a number picture, so Word's own recalculation (F9) shows
   the column's format: currency sign, decimals, thousands separators.
   Word reads 12.5% as 0.125, hence ×100 for a percentage column. */
function sumInstr(el) {
  const dir = (el.getAttribute("data-dir") || "ABOVE").toUpperCase();
  const [prefix = "", dec = "0", comma = "0", pct = "0"] = (el.getAttribute("data-fmt") || "").split("|");
  const d = Math.min(10, parseInt(dec, 10) || 0);
  const plain = !prefix && d === 0 && comma !== "1" && pct !== "1";
  if (plain) return ` =SUM(${dir}) `;
  const pic = `${prefix.replace(/"/g, "")}${comma === "1" ? "#,##0" : "0"}${d ? "." + "0".repeat(d) : ""}${pct === "1" ? "%" : ""}`;
  return ` =SUM(${dir})${pct === "1" ? "*100" : ""} \\# "${pic}" `;
}

function fieldRun(instr, cachedText, style) {
  return `<w:fldSimple w:instr="${esc(instr)}"><w:r>${runProps(style)}<w:t>${esc(cachedText)}</w:t></w:r></w:fldSimple>`;
}

function hfZoneRuns(node, style, ctx = null) {
  let out = "";
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) { out += textRun(child.nodeValue.replace(/\s+/g, " "), style); continue; }
    if (child.nodeType !== 1) continue;
    const tag = child.tagName.toLowerCase();
    if (tag === "br") continue; // caret placeholder only, not content
    if (tag === "img") { // picture in the left/centre/right line — the part's own rels carry it
      if (ctx) out += imageRun(ctx, child.getAttribute("src"), ...picSize(child), child);
      continue;
    }
    if (child.classList && child.classList.contains("kwx-fld")) {
      const f = child.getAttribute("data-fld");
      const cached = child.textContent || "1";
      const instr =
        f === "PAGE" ? " PAGE " :
        f === "NUMPAGES" ? " NUMPAGES " :
        f === "DATE" ? ' DATE \\@ "MMMM d, yyyy" ' : " FILENAME ";
      out += fieldRun(instr, cached, style);
      continue;
    }
    out += hfZoneRuns(child, readInline(child, style), ctx); // <a> flattens to styled text, no rel needed
  }
  return out;
}

/* A header/footer part. Returns { xml, rels }: the part has its own
   relationships file for its pictures and links. `doc` is the document's
   export context — media files go into the one word/media folder and picture
   numbers keep counting from the body, so file names and drawing ids stay unique. */
function headerFooterXml(rootEl, widthTwip, rootTag, doc = null) {
  const half = Math.round(widthTwip / 2);
  const pPr = `<w:pPr><w:tabs><w:tab w:val="center" w:pos="${half}"/><w:tab w:val="right" w:pos="${widthTwip}"/></w:tabs></w:pPr>`;
  const ctx = { rels: [], media: doc ? doc.media : [], imgSeq: doc ? doc.imgSeq : 0, linkSeq: 0 };
  const zoneLine = (zones) => {
    const zone = (cls) => zones?.querySelector(`.z.${cls}`);
    const l = zone("l"), c = zone("c"), r = zone("r");
    const runs =
      (l ? hfZoneRuns(l, {}, ctx) : "") + "<w:r><w:tab/></w:r>" +
      (c ? hfZoneRuns(c, {}, ctx) : "") + "<w:r><w:tab/></w:r>" +
      (r ? hfZoneRuns(r, {}, ctx) : "");
    return `<w:p>${pPr}${runs}</w:p>`;
  };
  /* Body: the tabbed left/centre/right line plus tables and paragraphs, in band order. */
  let body = "";
  for (const el of Array.from(rootEl.children)) {
    if (el.classList?.contains("kwx-hf")) body += zoneLine(el);
    else if (el.tagName === "TABLE") body += tableXml(ctx, el);
    else if (/^(P|H[1-6]|DIV|BLOCKQUOTE)$/.test(el.tagName)) {
      /* Paragraphs with text, fields or pictures; an empty one right after a
         table is the table's own trailing paragraph, which tableXml writes. */
      if (el.textContent.replace(/ /g, " ").trim() || el.querySelector(".kwx-fld, img, .kwx-eq")) body += blockXml(ctx, el);
    }
  }
  if (doc) doc.imgSeq = ctx.imgSeq;
  if (!rootEl.querySelector(":scope > .kwx-hf") && !body) body = zoneLine(rootEl.querySelector(".kwx-hf"));
  if (!/<w:p[ >\/]/.test(body.slice(-400))) body += "<w:p/>"; // a header part must end with a paragraph
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:${rootTag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
 xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
${body}</w:${rootTag}>`;
  const rels = ctx.rels.length
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${ctx.rels.join("\n")}
</Relationships>`
    : null;
  return { xml, rels };
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Default Extension="gif" ContentType="image/gif"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

function stylesXml(o) {
  const body = o.bodyFont, head = o.headFont;
  const H = (n, sz, color, before, after) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}"/><w:outlineLvl w:val="${n - 1}"/></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="${head}" w:hAnsi="${head}"/><w:b/><w:color w:val="${color}"/><w:sz w:val="${sz}"/></w:rPr></w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="${body}" w:hAnsi="${body}" w:eastAsia="${body}" w:cs="${body}"/>
<w:sz w:val="${o.bodySize}"/><w:szCs w:val="${o.bodySize}"/><w:lang w:val="en-IN"/>
</w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${H(1, 56, "1A1D21", 320, 160)}${H(2, 40, "1A1D21", 280, 140)}${H(3, 32, "2A2F36", 240, 120)}
${H(4, 28, "2A2F36", 200, 100)}${H(5, 24, "3A4149", 180, 90)}${H(6, 22, "3A4149", 160, 80)}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="12" w:color="C8CED4"/></w:pBdr><w:spacing w:before="120" w:after="120"/><w:ind w:left="720" w:right="360"/></w:pPr>
<w:rPr><w:i/><w:color w:val="44505C"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/>
<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="180" w:right="180"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Heading1"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:qFormat/>
<w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<w:style w:type="paragraph" w:styleId="TOC${n}"><w:name w:val="toc ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="100"/>${n > 1 ? `<w:ind w:left="${(n - 1) * 220}"/>` : ""}</w:pPr></w:style>`).join("\n")}
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>
<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/>
<w:tblPr><w:tblBorders>
<w:top w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/><w:left w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/>
<w:bottom w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/><w:right w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/>
<w:insideH w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="9AA3AD"/>
</w:tblBorders></w:tblPr></w:style>
</w:styles>`;
}

const NUMBERING = (() => {
  const bullet = (i) => {
    const g = ["•", "o", "▪"][i % 3];
    return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${g}"/><w:lvlJc w:val="left"/>` +
      `<w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr>` +
      `<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>`;
  };
  const dec = (i) => {
    const f = ["decimal", "lowerLetter", "lowerRoman"][i % 3];
    return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${f}"/><w:lvlText w:val="%${i + 1}."/><w:lvlJc w:val="left"/>` +
      `<w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  };
  const lv = (f) => Array.from({ length: 9 }, (_, i) => f(i)).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lv(bullet)}</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lv(dec)}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
})();

function buildDocx(bodyEl, opts = {}) {
  const o = {
    title: "Document", author: "Karthik Document Editor",
    page: "A4", margin: 1, bodyFont: "Calibri", headFont: "Calibri Light", bodySize: 22,
    ...opts,
  };
  const pg = PAGES[o.page] || PAGES.A4;
  const mg = Math.round(o.margin * TWIP_PER_IN);
  const mlTwip = Math.round((o.ml ?? o.margin) * TWIP_PER_IN);
  const mrTwip = Math.round((o.mr ?? o.margin) * TWIP_PER_IN);
  const widthTwip = pg.w - mlTwip - mrTwip;
  const ctx = { rels: [], media: [], imgSeq: 0, linkSeq: 0, textW: widthTwip };
  const blocks = Array.from(bodyEl.children).map((el) => blockXml(ctx, el)).join("") || "<w:p/>";
  const headerDistTwip = Math.round((o.headerDist ?? 0.5) * TWIP_PER_IN);
  const footerDistTwip = Math.round((o.footerDist ?? 0.5) * TWIP_PER_IN);

  /* Headers & footers: different-first-page only. A shared pair for every
     page, plus an optional distinct pair for page 1 (<w:titlePg/>). */
  const hfParts = [];
  const hfRelParts = [];
  let hfRefs = "";
  /* Each part gets its own _rels file when it holds pictures/links; media
     share the document's word/media folder. */
  const addPart = (el, file, tag, rid, refTag, type) => {
    if (!el) return;
    const part = headerFooterXml(el, widthTwip, tag, ctx);
    hfParts.push({ name: `word/${file}`, data: part.xml });
    if (part.rels) hfRelParts.push({ name: `word/_rels/${file}.rels`, data: part.rels });
    const kind = tag === "hdr" ? "header" : "footer";
    ctx.rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${file}"/>`);
    hfRefs += `<w:${refTag} w:type="${type}" r:id="${rid}"/>`;
  };
  addPart(o.header, "header1.xml", "hdr", "rIdHeader", "headerReference", "default");
  addPart(o.footer, "footer1.xml", "ftr", "rIdFooter", "footerReference", "default");
  addPart(o.headerFirst, "header2.xml", "hdr", "rIdHeaderFirst", "headerReference", "first");
  addPart(o.footerFirst, "footer2.xml", "ftr", "rIdFooterFirst", "footerReference", "first");
  addPart(o.headerEven, "header3.xml", "hdr", "rIdHeaderEven", "headerReference", "even");
  addPart(o.footerEven, "footer3.xml", "ftr", "rIdFooterEven", "footerReference", "even");
  /* Even-page parts only show in Word when settings.xml turns on evenAndOddHeaders. */
  const evenOdd = !!(o.evenOdd && (o.headerEven || o.footerEven));
  if (evenOdd) ctx.rels.push('<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>');
  const titlePg = (o.headerFirst || o.footerFirst) ? "<w:titlePg/>" : "";

  /* CT_SectPr enforces child order too: reference(s), pgSz, pgMar, cols, titlePg, docGrid. */
  const sectPr =
    `<w:sectPr>${hfRefs}<w:pgSz w:w="${pg.w}" w:h="${pg.h}"/>` +
    `<w:pgMar w:top="${mg}" w:right="${mrTwip}" w:bottom="${mg}" w:left="${mlTwip}" w:header="${headerDistTwip}" w:footer="${footerDistTwip}" w:gutter="0"/>` +
    pageBorderXml(o.pageBorder) +
    `<w:cols w:space="708"/>${titlePg}<w:docGrid w:linePitch="360"/></w:sectPr>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
 xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
 xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
<w:body>${blocks}${sectPr}</w:body></w:document>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
${ctx.rels.join("\n")}
</Relationships>`;

  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
 xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${esc(o.title)}</dc:title><dc:creator>${esc(o.author)}</dc:creator>
<cp:lastModifiedBy>${esc(o.author)}</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;

  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
<Application>Karthik Document Editor</Application></Properties>`;

  const hfOverrides = hfParts.map((p) => {
    const kind = p.name.includes("header") ? "header" : "footer";
    return `<Override PartName="/${p.name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/>`;
  }).join("");
  const settingsOverride = evenOdd
    ? '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' : "";
  const extraTypes = hfOverrides + settingsOverride;
  const contentTypesXml = extraTypes ? CONTENT_TYPES.replace("</Types>", extraTypes + "</Types>") : CONTENT_TYPES;
  const settingsPart = evenOdd ? [{ name: "word/settings.xml", data:
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:evenAndOddHeaders/><w:defaultTabStop w:val="720"/></w:settings>` }] : [];

  return zipStore([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: ROOT_RELS },
    { name: "docProps/core.xml", data: core },
    { name: "docProps/app.xml", data: app },
    { name: "word/document.xml", data: documentXml },
    { name: "word/_rels/document.xml.rels", data: docRels },
    { name: "word/styles.xml", data: stylesXml(o) },
    { name: "word/numbering.xml", data: NUMBERING },
    ...hfParts,
    ...hfRelParts,
    ...settingsPart,
    ...ctx.media,
  ]);
}

/* ══════════════════════════════════════════════════════════════════════
   PART 1B — DOCX READER
   Custom OOXML → HTML, direct-formatting fidelity. mammoth (below) maps
   named Word styles to tags and drops manual font/size/color/alignment
   overrides; this reads word/document.xml itself and preserves them.
   Emits the exact vocabulary blockXml()/readInline() already read back out
   above, so direct formatting survives import → on-screen render (plain
   HTML+CSS, nothing new to render) → re-export, for free.
   Real .docx parts are DEFLATE-compressed — fflate.unzipSync() handles
   that (and plain STORE) without a hand-rolled inflate.
   ══════════════════════════════════════════════════════════════════════ */

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";

const kids = (el, name) => (el ? Array.from(el.children).filter((c) => c.localName === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;
const wVal = (el) => el?.getAttributeNS(W_NS, "val");
const wBool = (el) => (!el ? null : wVal(el) === null ? true : !["0", "false"].includes(wVal(el)));

const JC_MAP = { left: "left", center: "center", right: "right", both: "justify", start: "left", end: "right", distribute: "justify" };
const THEME_ALIAS = {
  dark1: "dk1", light1: "lt1", dark2: "dk2", light2: "lt2",
  background1: "lt1", text1: "dk1", background2: "lt2", text2: "dk2",
  hyperlink: "hlink", followedHyperlink: "folHlink",
};
const HIGHLIGHT_HEX = {
  yellow: "FFFF00", green: "00FF00", cyan: "00FFFF", magenta: "FF00FF", blue: "0000FF", red: "FF0000",
  darkBlue: "00008B", darkCyan: "008B8B", darkGreen: "006400", darkMagenta: "8B008B", darkRed: "8B0000",
  darkYellow: "808000", darkGray: "A9A9A9", lightGray: "D3D3D3", black: "000000", white: "FFFFFF",
};
const IMG_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp" };

function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("malformed XML part");
  return doc;
}

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function themeColorHex(theme, name) {
  const key = THEME_ALIAS[name] || name;
  return theme.colors[key] || null;
}

function parseTheme(doc) {
  const theme = { colors: {}, fonts: { major: "Calibri Light", minor: "Calibri" } };
  if (!doc) return theme;
  const clrScheme = doc.getElementsByTagNameNS(A_NS, "clrScheme")[0];
  if (clrScheme) {
    Array.from(clrScheme.children).forEach((el) => {
      const srgb = el.getElementsByTagNameNS(A_NS, "srgbClr")[0];
      const sys = el.getElementsByTagNameNS(A_NS, "sysClr")[0];
      if (srgb) theme.colors[el.localName] = srgb.getAttribute("val").toUpperCase();
      else if (sys) theme.colors[el.localName] = (sys.getAttribute("lastClr") || "000000").toUpperCase();
    });
  }
  const fontScheme = doc.getElementsByTagNameNS(A_NS, "fontScheme")[0];
  if (fontScheme) {
    const latinOf = (tag) => fontScheme.getElementsByTagNameNS(A_NS, tag)[0]?.getElementsByTagNameNS(A_NS, "latin")[0]?.getAttribute("typeface");
    theme.fonts.major = latinOf("majorFont") || theme.fonts.major;
    theme.fonts.minor = latinOf("minorFont") || theme.fonts.minor;
  }
  return theme;
}

/* Direct run/paragraph formatting reader — same properties runProps()/paraProps() emit, in reverse. */
function readRPr(rPrEl, theme) {
  const s = {};
  if (!rPrEl) return s;
  const rFonts = kid(rPrEl, "rFonts");
  if (rFonts) {
    /* Latin text uses ascii (then hAnsi); a *Theme attribute outranks the plain name, as in Word. */
    const at = (n) => rFonts.getAttributeNS(W_NS, n);
    const th = at("asciiTheme") || at("hAnsiTheme");
    const named = at("ascii") || at("hAnsi");
    if (th) s.font = th.startsWith("major") ? theme.fonts.major : theme.fonts.minor;
    else if (named) s.font = named;
  }
  /* Kerning applies only at or above the threshold size (half-points). */
  const kern = kid(rPrEl, "kern");
  if (kern) s.kern = parseInt(wVal(kern) || "0", 10);
  const lig = Array.from(rPrEl.children).find((c) => c.localName === "ligatures");
  if (lig) s.lig = (lig.getAttributeNS(W14_NS, "val") || lig.getAttribute("w14:val") || "none") !== "none";
  const csp = kid(rPrEl, "spacing");
  if (csp) { const v = parseInt(wVal(csp), 10); if (!isNaN(v)) s.ls = v / 20; }
  /* Toggles are tri-state: absent (inherit), on, or explicitly off — a run
     saying <w:b w:val="0"/> must be able to cancel a bold style. */
  const flag = (name, key) => { const v = wBool(kid(rPrEl, name)); if (v !== null) s[key] = v; };
  flag("b", "b");
  flag("i", "i");
  flag("caps", "caps");
  flag("smallCaps", "smallCaps");
  const u = kid(rPrEl, "u");
  if (u) s.u = wVal(u) !== "none";
  const st = wBool(kid(rPrEl, "strike")), dst = wBool(kid(rPrEl, "dstrike"));
  if (st !== null || dst !== null) s.strike = !!(st || dst);
  const sz = kid(rPrEl, "sz");
  if (sz) { const half = parseInt(wVal(sz), 10); if (!isNaN(half)) s.sz = half / 2; }
  const color = kid(rPrEl, "color");
  if (color) {
    const val = color.getAttributeNS(W_NS, "val");
    const themeClr = color.getAttributeNS(W_NS, "themeColor");
    if (val && val !== "auto") s.color = "#" + val.toUpperCase();
    else if (themeClr) { const hex = themeColorHex(theme, themeClr); if (hex) s.color = "#" + hex; }
  }
  const highlight = kid(rPrEl, "highlight");
  if (highlight) { const hex = HIGHLIGHT_HEX[wVal(highlight)]; if (hex) s.bg = "#" + hex; }
  const shd = kid(rPrEl, "shd");
  if (shd) { const fill = shd.getAttributeNS(W_NS, "fill"); if (fill && fill !== "auto") s.bg = "#" + fill.toUpperCase(); }
  const vert = kid(rPrEl, "vertAlign");
  if (vert) { const v = wVal(vert); if (v === "superscript") s.sup = true; if (v === "subscript") s.sub = true; }
  const rStyle = kid(rPrEl, "rStyle");
  if (rStyle) s.rStyleId = wVal(rStyle);
  return s;
}

function readPPr(pPrEl) {
  const p = {};
  if (!pPrEl) return p;
  const pStyle = kid(pPrEl, "pStyle");
  if (pStyle) p.styleId = wVal(pStyle);
  const jc = kid(pPrEl, "jc");
  if (jc) p.align = JC_MAP[wVal(jc)] || null;
  const ind = kid(pPrEl, "ind");
  if (ind) {
    const at = (n) => ind.getAttributeNS(W_NS, n);
    const left = at("left") || at("start");
    if (left) p.indentPx = Math.round(parseInt(left, 10) / 15);
    const right = at("right") || at("end");
    if (right) p.rightPx = Math.round(parseInt(right, 10) / 15);
    if (at("hanging")) p.firstPx = -Math.round(parseInt(at("hanging"), 10) / 15);
    else if (at("firstLine")) p.firstPx = Math.round(parseInt(at("firstLine"), 10) / 15);
  }
  /* Spacing keys are kept separate so a style can override "after" while
     inheriting "line" from docDefaults — exactly how Word cascades them. */
  const sp = kid(pPrEl, "spacing");
  if (sp) {
    const at = (n) => sp.getAttributeNS(W_NS, n);
    const num = (n) => { const v = parseInt(at(n), 10); return isNaN(v) ? null : v; };
    const on = (n) => !!at(n) && !["0", "false"].includes(at(n));
    if (on("beforeAutospacing")) p.sb = 280;
    else if (num("before") !== null) p.sb = num("before");
    if (on("afterAutospacing")) p.sa = 280;
    else if (num("after") !== null) p.sa = num("after");
    if (num("line") !== null) { p.line = num("line"); p.lineRule = at("lineRule") || "auto"; }
  }
  const cs = wBool(kid(pPrEl, "contextualSpacing"));
  if (cs !== null) p.ctxSp = cs;
  const markRPr = kid(pPrEl, "rPr");
  if (markRPr) p.markRPr = markRPr;
  const numPr = kid(pPrEl, "numPr");
  if (numPr) {
    const numId = kid(numPr, "numId") && wVal(kid(numPr, "numId"));
    const ilvl = kid(numPr, "ilvl") && wVal(kid(numPr, "ilvl"));
    if (numId) { p.numId = numId; p.ilvl = ilvl ? parseInt(ilvl, 10) : 0; }
  }
  if (kid(pPrEl, "pageBreakBefore")) p.pageBreakBefore = true;
  const kn = wBool(kid(pPrEl, "keepNext"));
  if (kn !== null) p.keepNext = kn;
  const pBdr = kid(pPrEl, "pBdr");
  if (pBdr) {
    p.bdr = {};
    ["top", "bottom", "left", "right"].forEach((side) => {
      const b = kid(pBdr, side) || (side === "left" ? kid(pBdr, "start") : side === "right" ? kid(pBdr, "end") : null);
      if (!b) return;
      const val = b.getAttributeNS(W_NS, "val") || "single";
      if (val === "nil" || val === "none") return;
      const color = b.getAttributeNS(W_NS, "color");
      p.bdr[side] = {
        val, sz: parseInt(b.getAttributeNS(W_NS, "sz") || "4", 10) || 4,
        space: parseInt(b.getAttributeNS(W_NS, "space") || "0", 10) || 0,
        color: color && /^[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : "000000",
      };
    });
  }
  const tabs = kid(pPrEl, "tabs");
  if (tabs) {
    p.tabs = kids(tabs, "tab").map((t) => ({
      val: t.getAttributeNS(W_NS, "val") || "left",
      pos: parseInt(t.getAttributeNS(W_NS, "pos") || "0", 10),
      leader: t.getAttributeNS(W_NS, "leader") || "none",
    })).filter((t) => !isNaN(t.pos));
  }
  return p;
}

function parseStyles(doc, theme) {
  const map = {};
  let defaultPara = null;
  if (doc) {
    Array.from(doc.getElementsByTagNameNS(W_NS, "style")).forEach((el) => {
      const id = el.getAttributeNS(W_NS, "styleId");
      const isDefault = ["1", "true", "on"].includes(el.getAttributeNS(W_NS, "default"));
      if (isDefault && el.getAttributeNS(W_NS, "type") === "paragraph") defaultPara = id;
      const basedOn = kid(el, "basedOn") && wVal(kid(el, "basedOn"));
      const name = (kid(el, "name") && wVal(kid(el, "name"))) || id;
      map[id] = { id, name, basedOn: basedOn || null, rPr: readRPr(kid(el, "rPr"), theme), pPr: readPPr(kid(el, "pPr")) };
    });
  }
  const docDefaults = doc?.getElementsByTagNameNS(W_NS, "docDefaults")[0];
  const rPrDefault = docDefaults && kid(kid(docDefaults, "rPrDefault"), "rPr");
  const pPrDefault = docDefaults && kid(kid(docDefaults, "pPrDefault"), "pPr");
  return { map, defaultPara, docDefaultsRPr: readRPr(rPrDefault, theme), docDefaultsPPr: readPPr(pPrDefault) };
}

function resolveStyle(styles, styleId, prop, seen = new Set()) {
  if (!styleId || seen.has(styleId)) return {};
  seen.add(styleId);
  const s = styles.map[styleId];
  if (!s) return {};
  const parent = s.basedOn ? resolveStyle(styles, s.basedOn, prop, seen) : {};
  return { ...parent, ...s[prop] };
}

/* Heading/Quote/Title map to real tags via the style NAME chain — the styleId itself
   (e.g. "Heading1") isn't reliable since Word localizes/renames ids in some templates. */
function resolveBlockTag(styles, styleId, seen = new Set()) {
  if (!styleId || seen.has(styleId)) return null;
  seen.add(styleId);
  const s = styles.map[styleId];
  if (!s) return null;
  const m = /^heading\s*(\d)/i.exec(s.name);
  if (m) return "h" + Math.min(6, +m[1]);
  if (/^(intense )?quote$/i.test(s.name)) return "blockquote";
  if (/^title$/i.test(s.name)) return "h1";
  if (/^subtitle$/i.test(s.name)) return "h3";
  return s.basedOn ? resolveBlockTag(styles, s.basedOn, seen) : null;
}

function parseNumbering(doc) {
  const numIdToAbstract = {};
  const abstractFmt = {};
  const abstractInfo = {};
  if (doc) {
    Array.from(doc.getElementsByTagNameNS(W_NS, "num")).forEach((el) => {
      const numId = el.getAttributeNS(W_NS, "numId");
      const abs = kid(el, "abstractNumId") && wVal(kid(el, "abstractNumId"));
      if (numId && abs) numIdToAbstract[numId] = abs;
    });
    Array.from(doc.getElementsByTagNameNS(W_NS, "abstractNum")).forEach((absEl) => {
      const id = absEl.getAttributeNS(W_NS, "abstractNumId");
      const lvls = {}, info = {};
      kids(absEl, "lvl").forEach((lvlEl) => {
        const il = lvlEl.getAttributeNS(W_NS, "ilvl");
        const fmt = (kid(lvlEl, "numFmt") && wVal(kid(lvlEl, "numFmt"))) || "decimal";
        lvls[il] = fmt;
        const ind = kid(kid(lvlEl, "pPr"), "ind");
        const tw = (n) => { const v = parseInt(ind?.getAttributeNS(W_NS, n) || "", 10); return isNaN(v) ? null : v; };
        info[il] = {
          fmt,
          text: (kid(lvlEl, "lvlText") && wVal(kid(lvlEl, "lvlText"))) || "",
          start: parseInt((kid(lvlEl, "start") && wVal(kid(lvlEl, "start"))) || "1", 10),
          left: tw("left") ?? tw("start"),
          hanging: tw("hanging"),
          font: kid(kid(lvlEl, "rPr"), "rFonts")?.getAttributeNS(W_NS, "ascii") || null,
        };
      });
      abstractFmt[id] = lvls;
      abstractInfo[id] = info;
    });
  }
  return { numIdToAbstract, abstractFmt, abstractInfo };
}
const listTagOf = (numbering, numId, ilvl) => {
  const abs = numbering.numIdToAbstract[numId];
  const fmt = abs && numbering.abstractFmt[abs]?.[String(ilvl)];
  return fmt === "bullet" ? "ul" : "ol";
};
const lvlInfoOf = (numbering, numId, ilvl) => {
  const abs = numbering.numIdToAbstract[numId];
  return (abs && numbering.abstractInfo?.[abs]?.[String(ilvl)]) || null;
};
/* Word numFmt / bullet glyph → CSS list-style-type. Symbol/Wingdings bullets
   use private-use code points: map the common ones to their shapes. */
const NUMFMT_CSS = {
  decimal: "decimal", decimalZero: "decimal-leading-zero", lowerLetter: "lower-alpha", upperLetter: "upper-alpha",
  lowerRoman: "lower-roman", upperRoman: "upper-roman",
};
/* The glyph Word actually shows for a bullet level (Symbol/Wingdings code points → Unicode). */
function bulletGlyph(text) {
  const c = text.charCodeAt(0);
  if (!text || c === 0xf0b7 || c === 0x2022 || c === 0xb7) return "•";
  if (c === 0xf0a7 || c === 0x25aa || c === 0xa7) return "▪";
  if (c === 0xf0d8) return "➢";
  if (c === 0xf0fc) return "✓";
  if (c === 0xf076) return "❖";
  if (c === 0xf06e) return "■";
  if (c === 0xf0a8) return "◆";
  if (c >= 0xf000) return "•";
  return text;
}
const toRoman = (n) => {
  let s = "";
  [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]
    .forEach(([v, r]) => { while (n >= v) { s += r; n -= v; } });
  return s;
};
const toLetters = (n) => { // Word repeats the letter: a…z, aa…zz
  const ch = String.fromCharCode(97 + ((n - 1) % 26));
  return ch.repeat(Math.floor((n - 1) / 26) + 1);
};
function formatNum(n, fmt) {
  n = Math.max(0, n | 0);
  switch (fmt) {
    case "lowerRoman": return toRoman(n);
    case "upperRoman": return toRoman(n).toUpperCase();
    case "lowerLetter": return n ? toLetters(n) : "";
    case "upperLetter": return n ? toLetters(n).toUpperCase() : "";
    case "decimalZero": return n < 10 ? `0${n}` : String(n);
    case "none": return "";
    default: return String(n);
  }
}

function bulletCss(text) {
  const c = text.charCodeAt(0);
  if (text === "o" || c === 0x25cb || c === 0x25e6) return "circle";
  if (c === 0xf0a7 || c === 0x25aa || c === 0x25a0 || c === 0xa7) return "square";
  if (c === 0xf0b7 || c === 0x2022 || c === 0xb7 || !text) return "disc";
  if (c === 0xf0d8 || c === 0x27a2) return '"➢  "';
  if (c === 0xf0fc || c === 0x2713) return '"✓  "';
  if (c === 0x2d || c === 0x2013) return '"–  "';
  if (c >= 0xf000) return "disc";
  return `"${text.replace(/"/g, "")}  "`;
}

function parseRels(doc) {
  const map = {};
  if (doc) {
    Array.from(doc.getElementsByTagNameNS(PKG_REL_NS, "Relationship")).forEach((el) => {
      map[el.getAttribute("Id")] = { type: el.getAttribute("Type"), target: el.getAttribute("Target") };
    });
  }
  return map;
}

/* A bare `font-family:Calibri` falls straight to the browser default (Times)
   on any machine without Office. Give every Word font a metric-compatible
   fallback so line breaks — and therefore pagination — still match Word. */
const FONT_FALLBACK = {
  calibri: 'Carlito, "Segoe UI", sans-serif',
  "calibri light": 'Carlito, "Segoe UI", sans-serif',
  cambria: "Caladea, Georgia, serif",
  arial: '"Liberation Sans", Helvetica, sans-serif',
  "times new roman": '"Liberation Serif", Times, serif',
  "courier new": '"Liberation Mono", monospace',
  /* Aptos (Word 365's default since 2023) ships to Office as a private cloud
     font browsers can't see. "Aptos Fallback" is Calibri/Carlito widened to
     Aptos's average advance (see main.jsx), so lines still wrap like Word. */
  aptos: '"Aptos Fallback", Carlito, "Segoe UI", sans-serif',
  "aptos display": '"Aptos Display Fallback", Carlito, "Segoe UI", sans-serif',
  "aptos narrow": 'Carlito, "Segoe UI", sans-serif',
};
function fontStack(name) {
  const key = name.toLowerCase();
  const fb = FONT_FALLBACK[key] || (/mono|courier|consolas/i.test(name) ? "monospace"
    : /times|georgia|garamond|serif|cambria|book|roman/i.test(name) ? "serif" : "sans-serif");
  return `${/[\s\d]/.test(name) ? `"${name}"` : name}, ${fb}`;
}

/* Word's "single" line height is the font's own ascent+descent+gap, which
   differs per face. CSS line-height is a multiple of font-size, so convert. */
/* Measured in Word itself (line pitch of single-spaced 100pt text ÷ 100) —
   the font files' own ascent/descent fields disagree for some faces (Aptos). */
const LINE_METRIC = { calibri: 1.221, "calibri light": 1.221, carlito: 1.221, aptos: 1.221, "aptos display": 1.221,
  "aptos narrow": 1.221, cambria: 1.173, caladea: 1.173, arial: 1.149, "times new roman": 1.149, georgia: 1.137,
  verdana: 1.215, tahoma: 1.206, "segoe ui": 1.329, consolas: 1.17, "courier new": 1.134, "baskerville old face": 1.14,
  "open sans": 1.362, garamond: 1.125, "century gothic": 1.227, "trebuchet ms": 1.161, "book antiqua": 1.242,
  symbol: 1.281 };
const lineMetric = (font) => LINE_METRIC[(font || "calibri").toLowerCase()] || 1.17;

function applyRunStyle(el, s) {
  const style = [];
  if (s.font) style.push(`font-family:${fontStack(s.font)}`);
  if (s.sz) style.push(`font-size:${s.sz}pt`);
  if (s.color) style.push(`color:${s.color}`);
  if (s.bg) style.push(`background-color:${s.bg}`);
  if (s.caps) style.push("text-transform:uppercase");
  else if (s.smallCaps) style.push("font-variant:small-caps");
  if (s.ls) style.push(`letter-spacing:${s.ls}pt`);
  if (style.length) el.setAttribute("style", style.join(";"));
}

/* One text run -> a (possibly wrapped) inline node, using the exact tags readInline() detects. */
function tabNode() {
  const t = document.createElement("span");
  t.className = "kwx-tab";
  t.setAttribute("contenteditable", "false");
  t.textContent = " ";
  return t;
}

function runToNode(runEl, effective) {
  /* A run's children are an ordered stream — text, tabs and line breaks
     interleave (<w:t>a</w:t><w:tab/><w:t>b</w:t>), so walk all of them. */
  const parts = [];
  for (const c of Array.from(runEl.children)) {
    const n = c.localName;
    if (n === "t" && c.textContent) parts.push(document.createTextNode(c.textContent));
    else if (n === "tab" || n === "ptab") parts.push(tabNode());
    else if (n === "br" && c.getAttributeNS(W_NS, "type") !== "page") parts.push(document.createElement("br"));
    else if (n === "cr") parts.push(document.createElement("br"));
    else if (n === "noBreakHyphen") parts.push(document.createTextNode("‑"));
    else if (n === "sym") {
      const code = parseInt(c.getAttributeNS(W_NS, "char") || "", 16);
      if (!isNaN(code)) parts.push(document.createTextNode(String.fromCharCode(code >= 0xf000 ? code - 0xf000 : code)));
    }
  }
  if (!parts.length) return null;
  if (parts.length === 1 && parts[0].nodeName === "BR") return parts[0];
  let node;
  if (parts.length === 1) node = parts[0];
  else { node = document.createDocumentFragment(); parts.forEach((p) => node.appendChild(p)); }
  const wrap = (tag) => { const e = document.createElement(tag); e.appendChild(node); node = e; };
  if (effective.sup) wrap("sup");
  if (effective.sub) wrap("sub");
  if (effective.strike) wrap("s");
  if (effective.u) wrap("u");
  if (effective.i) wrap("em");
  if (effective.b) wrap("strong");
  if (effective.font || effective.sz || effective.color || effective.bg || effective.caps || effective.smallCaps || effective.ls) {
    const span = document.createElement("span");
    span.appendChild(node);
    applyRunStyle(span, effective);
    node = span;
  }
  return node;
}

function effectiveRunStyle(ctx, paragraphStyleId, runEl) {
  const direct = readRPr(kid(runEl, "rPr"), ctx.theme);
  return {
    ...ctx.styles.docDefaultsRPr,
    ...resolveStyle(ctx.styles, paragraphStyleId, "rPr"),
    ...(direct.rStyleId ? resolveStyle(ctx.styles, direct.rStyleId, "rPr") : {}),
    ...direct,
  };
}

function imageFromDrawing(drawingEl, ctx) {
  const blip = drawingEl.getElementsByTagNameNS(A_NS, "blip")[0];
  const rId = blip?.getAttributeNS(R_NS, "embed");
  const rel = rId && ctx.rels[rId];
  if (!rel) return null;
  const target = "word/" + rel.target.replace(/^\.?\//, "");
  const bytes = ctx.files[target];
  if (!bytes) return null;
  const ext = target.split(".").pop().toLowerCase();
  const mime = IMG_MIME[ext];
  if (!mime) return null; // vector formats (emf/wmf) aren't browser-renderable
  const extent = drawingEl.getElementsByTagNameNS(WP_NS, "extent")[0];
  const cx = extent && parseInt(extent.getAttribute("cx"), 10);
  const cy = extent && parseInt(extent.getAttribute("cy"), 10);
  const img = document.createElement("img");
  img.setAttribute("src", `data:${mime};base64,${bytesToBase64(bytes)}`);
  if (cx) img.setAttribute("width", String(Math.round(cx / EMU_PER_PX)));
  if (cy) img.setAttribute("height", String(Math.round(cy / EMU_PER_PX)));
  /* Word keeps a picture's real size even when it overhangs the margin. */
  img.style.maxWidth = "none";
  const anchor = drawingEl.getElementsByTagNameNS(WP_NS, "anchor")[0];
  if (anchor) placeAnchored(img, anchor, ctx, cx ? cx / EMU_PER_PX : 0);
  return img;
}

/* Word shapes (wps:wsp — rectangles, rounded rects, ellipses, lines used as
   decorative bars/rules). Drawn as an empty non-editable box with the
   shape's fill and outline; text boxes keep their text. Export skips them
   (.kwx-shape), as it does other drawing objects it can't write back. */
const WPS_NS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
function drawingColor(el, theme) {
  if (!el) return null;
  const srgb = el.getElementsByTagNameNS(A_NS, "srgbClr")[0];
  if (srgb) return `#${srgb.getAttribute("val")}`;
  const sch = el.getElementsByTagNameNS(A_NS, "schemeClr")[0];
  if (sch) {
    const v = sch.getAttribute("val");
    const key = { tx1: "dk1", bg1: "lt1", tx2: "dk2", bg2: "lt2" }[v] || v;
    const hex = theme?.colors?.[key];
    return hex ? `#${hex}` : null;
  }
  const sys = el.getElementsByTagNameNS(A_NS, "sysClr")[0];
  return sys ? `#${sys.getAttribute("lastClr") || "000000"}` : null;
}
function shapeFromDrawing(drawingEl, ctx) {
  const wsp = drawingEl.getElementsByTagNameNS(WPS_NS, "wsp")[0];
  if (!wsp) return null;
  const extent = drawingEl.getElementsByTagNameNS(WP_NS, "extent")[0];
  const w = extent ? parseInt(extent.getAttribute("cx"), 10) / EMU_PER_PX : 0;
  const h = extent ? parseInt(extent.getAttribute("cy"), 10) / EMU_PER_PX : 0;
  const spPr = wsp.getElementsByTagNameNS(WPS_NS, "spPr")[0];
  const el = document.createElement("span");
  el.className = "kwx-shape";
  el.setAttribute("contenteditable", "false");
  const st = el.style;
  st.display = "inline-block";
  st.width = `${Math.round(w)}px`;
  st.height = `${Math.round(h)}px`;
  st.verticalAlign = "baseline";
  st.boxSizing = "border-box";
  const kidA = (p, n) => (p ? Array.from(p.children).find((c) => c.localName === n) : null);
  const fill = kidA(spPr, "solidFill");
  const style = wsp.getElementsByTagNameNS(WPS_NS, "style")[0];
  if (fill) st.background = drawingColor(fill, ctx.theme) || "transparent";
  else if (!kidA(spPr, "noFill") && style) {
    const ref = style.getElementsByTagNameNS(A_NS, "fillRef")[0];
    if (ref && ref.getAttribute("idx") !== "0") st.background = drawingColor(ref, ctx.theme) || "transparent";
  }
  const ln = kidA(spPr, "ln");
  if (ln && !kidA(ln, "noFill")) {
    const lw = Math.max(0.75, (parseInt(ln.getAttribute("w") || "9525", 10) || 9525) / 12700);
    const lc = drawingColor(kidA(ln, "solidFill"), ctx.theme) || "#000";
    st.border = `${lw}pt solid ${lc}`;
  }
  const geom = spPr?.getElementsByTagNameNS(A_NS, "prstGeom")[0]?.getAttribute("prst") || "rect";
  if (geom === "ellipse") st.borderRadius = "50%";
  else if (geom === "roundRect") st.borderRadius = `${Math.round(Math.min(w, h) * 0.1667)}px`;
  /* Text box content, if any (plain text — its own paragraphs become lines). */
  const txbx = wsp.getElementsByTagNameNS(WPS_NS, "txbx")[0];
  if (txbx) {
    st.padding = "4px 8px";
    st.overflow = "hidden";
    st.whiteSpace = "pre-wrap";
    const ps = Array.from(txbx.getElementsByTagNameNS(W_NS, "p"));
    ps.forEach((p, i) => {
      inlineRunsToNodes(p, null, ctx).forEach((n) => el.appendChild(n));
      if (i < ps.length - 1) el.appendChild(document.createElement("br"));
    });
  }
  const anchor = drawingEl.getElementsByTagNameNS(WP_NS, "anchor")[0];
  if (anchor) placeAnchored(el, anchor, ctx, w);
  return el;
}
/* A run's drawing may be wrapped in mc:AlternateContent (Word 2010+ shapes):
   take the modern <mc:Choice> branch. */
function drawingOf(runEl) {
  const d = kid(runEl, "drawing");
  if (d) return d;
  for (const ac of kids(runEl, "AlternateContent")) {
    const choice = kid(ac, "Choice");
    const cd = choice && kid(choice, "drawing");
    if (cd) return cd;
  }
  return null;
}

/* Floating pictures (wp:anchor). Word positions them from the margin /
   column / page horizontally and from the paragraph vertically, then wraps
   text by mode — mapped to the nearest CSS:
     square / tight / through → float (text flows beside, into later paragraphs too)
     topAndBottom             → block on its own line(s), offset from the margin
     none (behind / in front) → absolutely positioned, no effect on text
   Offsets are px from the text column's left edge and the paragraph's top. */
function placeAnchored(img, anchor, ctx, wPx) {
  const wp = (n) => anchor.getElementsByTagNameNS(WP_NS, n)[0];
  const emu = (v) => (parseInt(v || "0", 10) || 0) / EMU_PER_PX;
  const dist = { t: emu(anchor.getAttribute("distT")), b: emu(anchor.getAttribute("distB")),
    l: emu(anchor.getAttribute("distL")), r: emu(anchor.getAttribute("distR")) };
  const geo = ctx.geo || { left: 96, right: 96, colW: 624 };
  const posH = wp("positionH"), posV = wp("positionV");
  const hAlign = posH && posH.getElementsByTagNameNS(WP_NS, "align")[0]?.textContent;
  const hFrom = posH?.getAttribute("relativeFrom") || "column";
  let x = posH ? emu(posH.getElementsByTagNameNS(WP_NS, "posOffset")[0]?.textContent) : 0;
  if (hFrom === "page") x -= geo.left;
  else if (hFrom === "rightMargin") x += geo.colW;
  if (hAlign) {
    const span = hFrom === "page" ? geo.colW + geo.left + geo.right : geo.colW;
    const base = hFrom === "page" ? -geo.left : 0;
    x = hAlign === "right" || hAlign === "outside" ? base + span - wPx
      : hAlign === "center" ? base + (span - wPx) / 2 : base;
  }
  let y = posV ? emu(posV.getElementsByTagNameNS(WP_NS, "posOffset")[0]?.textContent) : 0;
  /* In a header, a picture placed from the page/margin top (letterhead logos)
     is positioned within the header band, which starts at the header distance. */
  const vFrom = posV?.getAttribute("relativeFrom");
  if (ctx.vOrigin != null && (vFrom === "page" || vFrom === "topMargin")) y -= ctx.vOrigin;
  const st = img.style;
  img.setAttribute("data-anchor", "1");
  /* x is from the text column (margin); the host paragraph may be indented —
     anchorHost() shifts by its indent once the paragraph's geometry is known. */
  img.setAttribute("data-ax", String(Math.round(x)));
  img.setAttribute("data-ar", String(Math.round(Math.max(0, geo.colW - x - wPx))));
  /* For export: vertical offset from the paragraph and the wrap distances
     (px) — enough to write the picture back as a floating wp:anchor. */
  img.setAttribute("data-y", String(Math.round(y)));
  img.setAttribute("data-dist", [dist.t, dist.b, dist.l, dist.r].map((v) => Math.round(v)).join(","));
  if (hAlign) img.setAttribute("data-halign", hAlign);
  const wrapNone = wp("wrapNone"), wrapTB = wp("wrapTopAndBottom");
  if (wrapNone || (!wp("wrapSquare") && !wp("wrapTight") && !wp("wrapThrough") && !wrapTB)) {
    st.position = "absolute";
    st.left = `${Math.round(x)}px`;
    st.top = `${Math.round(y)}px`;
    st.zIndex = anchor.getAttribute("behindDoc") === "1" ? "-1" : "1";
    img.setAttribute("data-anchor", "abs");
  } else if (wrapTB) {
    st.display = "block";
    st.marginLeft = `${Math.round(x)}px`;
    st.marginTop = `${Math.round(dist.t)}px`;
    st.marginBottom = `${Math.round(dist.b)}px`;
    img.setAttribute("data-anchor", "tb");
    img.setAttribute("data-y", String(Math.round(y)));        // offset from the paragraph's top
    img.setAttribute("data-dt", String(Math.round(dist.t)));
    img.setAttribute("data-db", String(Math.round(dist.b)));
  } else if (hAlign === "center") {
    st.display = "block";
    st.margin = `${Math.round(y + dist.t)}px auto ${Math.round(dist.b)}px`;
  } else {
    const right = hAlign === "right" || hAlign === "outside" || (!hAlign && x + wPx / 2 > geo.colW / 2 && x + wPx >= geo.colW - 2);
    st.cssFloat = right ? "right" : "left";
    st.marginTop = `${Math.round(y + dist.t)}px`;
    st.marginBottom = `${Math.round(dist.b)}px`;
    if (right) { st.marginLeft = `${Math.round(dist.l)}px`; st.marginRight = `${Math.round(Math.max(0, geo.colW - x - wPx))}px`; }
    else { st.marginLeft = `${Math.round(x)}px`; st.marginRight = `${Math.round(dist.r)}px`; }
  }
}

/* Word sizes each line by the runs actually on it, not by the paragraph
   style — a Heading 1 (28pt) holding 13pt text is a 13pt line. Returns the
   largest run (text, tab or break) so the block's strut and line metric match. */
function dominantRun(parentEl, paragraphStyleId, ctx) {
  let best = null;
  const visit = (el) => {
    for (const c of Array.from(el.children)) {
      if (c.localName === "hyperlink" || c.localName === "smartTag" || c.localName === "ins") { visit(c); continue; }
      if (c.localName !== "r" || kid(c, "drawing")) continue;
      if (!Array.from(c.children).some((k) => ["t", "tab", "ptab", "br", "cr", "sym"].includes(k.localName))) continue;
      const s = effectiveRunStyle(ctx, paragraphStyleId, c);
      if (s.sz && (!best || s.sz > best.sz)) best = { sz: s.sz, font: s.font };
    }
  };
  visit(parentEl);
  return best;
}

/* Runs -> inline DOM nodes, resolving hyperlinks and images along the way. */
/* Word fields the editor keeps live (resolved per page in headers/footers);
   anything else shows the result Word cached in the file. */
const FIELD_KIND = { PAGE: "PAGE", NUMPAGES: "NUMPAGES", SECTIONPAGES: "NUMPAGES", DATE: "DATE", TIME: "DATE",
  CREATEDATE: "DATE", SAVEDATE: "DATE", PRINTDATE: "DATE", FILENAME: "FILENAME" };
const fieldKindOf = (instr) => {
  /* Table formula: =SUM(ABOVE) / =SUM(LEFT) … stays a live sum. */
  const sum = /^\s*=\s*SUM\s*\(\s*(ABOVE|LEFT|BELOW|RIGHT)\s*\)/i.exec(String(instr));
  if (sum) return `SUM:${sum[1].toUpperCase()}`;
  return FIELD_KIND[(String(instr).trim().split(/\s+/)[0] || "").toUpperCase()] || null;
};
function fieldChip(kind, cached) {
  const s = document.createElement("span");
  s.className = "kwx-fld";
  if (kind.startsWith("SUM:")) { s.setAttribute("data-dir", kind.slice(4)); kind = "SUM"; }
  s.setAttribute("data-fld", kind);
  s.setAttribute("contenteditable", "false");
  s.textContent = cached || (kind === "PAGE" || kind === "NUMPAGES" ? "1" : "");
  return s;
}

function inlineRunsToNodes(parentEl, paragraphStyleId, ctx) {
  const out = [];
  /* Complex fields run across sibling runs: begin → instrText → separate →
     result runs → end. Buffer the result; at "end", a known field becomes a
     live chip, any other field just keeps its cached result. Nested fields
     ride inside the outer one; a field still open at paragraph end (TOC
     spans paragraphs) flushes its result as ordinary content. */
  let fld = null; // { depth, instr, phase, buf: [] }
  const sink = () => (fld ? fld.buf : out);
  const fldChar = (r) => kid(r, "fldChar")?.getAttributeNS(W_NS, "fldCharType");
  for (const child of Array.from(parentEl.children)) {
    if (child.localName === "r") {
      const fc = fldChar(child);
      if (fc === "begin") {
        if (fld) fld.depth++;
        else fld = { depth: 1, instr: "", phase: "instr", buf: [] };
        continue;
      }
      if (fld && fc === "separate") { if (fld.depth === 1) fld.phase = "result"; continue; }
      if (fld && fc === "end") {
        if (--fld.depth > 0) continue;
        const kind = fieldKindOf(fld.instr);
        if (kind) out.push(fieldChip(kind, fld.buf.map((n) => n.textContent).join("").trim()));
        else out.push(...fld.buf);
        fld = null;
        continue;
      }
      if (fld && fld.depth === 1 && fld.phase === "instr") {
        const it = kid(child, "instrText");
        if (it) fld.instr += it.textContent;
        continue;
      }
      if (fld && fld.phase === "instr") continue; // nested field's instruction text
    }
    /* Word equations (OMML): an editable equation, its source converted back. */
    if (child.localName === "oMath" || child.localName === "oMathPara") {
      const maths = child.localName === "oMath" ? [child] : Array.from(child.children).filter((c) => c.localName === "oMath");
      for (const m of maths) {
        const t = document.createElement("template");
        let tex = "";
        try { tex = ommlToTex(m); } catch { tex = m.textContent; }
        t.innerHTML = eqHtml(tex, child.localName === "oMathPara");
        if (t.content.firstChild) sink().push(t.content.firstChild);
      }
      continue;
    }
    if (child.localName === "fldSimple") {
      const kind = fieldKindOf(child.getAttributeNS(W_NS, "instr"));
      const inner = inlineRunsToNodes(child, paragraphStyleId, ctx);
      if (kind) sink().push(fieldChip(kind, inner.map((n) => n.textContent).join("").trim()));
      else sink().push(...inner);
      continue;
    }
    /* Tracked insertions and smart tags wrap ordinary runs — show their text
       (deletions stay out, as in Word's "final" view). */
    if (["ins", "smartTag", "customXml", "sdtContent"].includes(child.localName)) { sink().push(...inlineRunsToNodes(child, paragraphStyleId, ctx)); continue; }
    if (child.localName === "sdt") { sink().push(...inlineRunsToNodes(kid(child, "sdtContent") || child, paragraphStyleId, ctx)); continue; }
    if (child.localName === "r") {
      const drawing = drawingOf(child);
      if (drawing) {
        const img = imageFromDrawing(drawing, ctx) || shapeFromDrawing(drawing, ctx);
        if (img) sink().push(img);
        if (!kid(child, "t") && !kid(child, "tab") && !kid(child, "br")) continue;
        const rest = runToNode(child, effectiveRunStyle(ctx, paragraphStyleId, child));
        if (rest) sink().push(rest);
        continue;
      }
      const node = runToNode(child, effectiveRunStyle(ctx, paragraphStyleId, child));
      if (node) sink().push(node);
    } else if (child.localName === "hyperlink") {
      const rId = child.getAttributeNS(R_NS, "id");
      const rel = rId && ctx.rels[rId];
      const inner = inlineRunsToNodes(child, paragraphStyleId, ctx);
      if (rel && rel.target) {
        const a = document.createElement("a");
        a.setAttribute("href", rel.target);
        inner.forEach((n) => a.appendChild(n));
        sink().push(a);
      } else sink().push(...inner);
    }
  }
  if (fld) out.push(...fld.buf); // field left open (spans paragraphs) — keep its shown text
  return out;
}

/* Paragraph-level geometry: spacing before/after, line height, indents and
   the paragraph's base font. Word keeps the larger of one paragraph's "after"
   and the next one's "before" — CSS margin collapsing — so both are margins;
   the layout pass restores margin-top from data-mt. The raw twip values
   ride along in data-sp so export writes back exactly what Word gave us. */
/* Word unions tab stops down the style chain; a direct "clear" removes one. */
function tabsOf(effP, styleTabs = null, directTabs = null) {
  if (!styleTabs && !directTabs) return (effP.tabs || []).filter((t) => t.val !== "clear");
  const m = new Map();
  (styleTabs || []).forEach((t) => m.set(t.pos, t));
  (directTabs || []).forEach((t) => (t.val === "clear" ? m.delete(t.pos) : m.set(t.pos, t)));
  return [...m.values()].filter((t) => t.val !== "clear").sort((a, b) => a.pos - b.pos);
}

function applyParaStyle(el, effP, effR, { list = false, tabs = [], dts = 720 } = {}) {
  el.classList.add("kwx-w");
  /* Tab stops (twips from the margin) — laid out live by layoutTabs() in the editor. */
  if (tabs.length) el.setAttribute("data-tabs", tabs.map((t) => `${t.val}:${t.pos}:${t.leader}`).join(";"));
  if (dts && dts !== 720) el.setAttribute("data-dts", String(dts));
  if (effR.kern && effR.sz && effR.sz * 2 >= effR.kern) el.style.fontKerning = "normal";
  if (effR.lig) el.style.fontVariantLigatures = "common-ligatures";
  const sb = effP.sb || 0, sa = effP.sa || 0;
  const line = effP.line || 240, rule = effP.lineRule || "auto";
  const st = el.style;
  /* Word keeps the larger of one paragraph's "after" and the next one's
     "before" (verified in Word 2007–365 modes) — exactly CSS margin collapsing.
     layout() restores margin-top from data-mt after its page-break pushes. */
  st.marginTop = `${sb / 20}pt`;
  el.setAttribute("data-mt", st.marginTop);
  st.marginBottom = `${sa / 20}pt`;
  st.lineHeight = rule === "auto"
    ? String(+((line / 240) * lineMetric(effR.metricFont || effR.font)).toFixed(3))
    : `${line / 20}pt`;
  if (effR.sz) st.fontSize = `${effR.sz}pt`;
  if (effR.font) st.fontFamily = fontStack(effR.font);
  if (effR.color) st.color = effR.color;
  if (!list) {
    if (effP.indentPx) st.marginLeft = `${effP.indentPx}px`;
    if (effP.firstPx) st.textIndent = `${effP.firstPx}px`;
  }
  if (effP.rightPx) st.marginRight = `${effP.rightPx}px`;
  el.setAttribute("data-sp", `${sb},${sa},${line},${rule}`);
  if (effP.keepNext) el.setAttribute("data-kn", "1");   // "keep with next" — honoured by layout()
  applyParaBorder(el, effP.bdr);
}

/* Paragraph borders (w:pBdr). Width is in eighths of a point, space in points.
   Top/bottom add height like Word (space + rule). Word draws left/right rules
   OUTSIDE the text column (the text doesn't move), so those are two stacked
   box-shadows — a page-coloured gap, then the rule — leaving indents alone.
   data-bdr carries the raw values so export writes the same pBdr back. */
const BDR_CSS = { single: "solid", thick: "solid", double: "double", dotted: "dotted", dashed: "dashed",
  dashSmallGap: "dashed", dotDash: "dashed", dotDotDash: "dotted", triple: "double" };
function applyParaBorder(el, bdr) {
  if (!bdr || !Object.keys(bdr).length) return;
  const st = el.style, shadows = [];
  const raw = [];
  for (const [side, b] of Object.entries(bdr)) {
    raw.push(`${side}:${b.val}:${b.sz}:${b.space}:${b.color}`);
    const w = Math.max(b.val === "double" ? 2.25 : 0.5, b.sz / 8);
    const color = `#${b.color}`;
    if (side === "top" || side === "bottom") {
      st[`border${side === "top" ? "Top" : "Bottom"}`] = `${w}pt ${BDR_CSS[b.val] || "solid"} ${color}`;
      st[`padding${side === "top" ? "Top" : "Bottom"}`] = `${b.space}pt`;
    } else {
      const dir = side === "left" ? -1 : 1;
      shadows.push(`${dir * b.space}pt 0 0 0 #fff`, `${dir * (b.space + w)}pt 0 0 0 ${color}`);
    }
  }
  if (shadows.length) st.boxShadow = shadows.join(",");
  el.setAttribute("data-bdr", raw.join(";"));
}
const BDR_VALS = new Set(Object.keys(BDR_CSS));
const bdrXmlOf = (el) => {
  const raw = el.getAttribute?.("data-bdr");
  if (!raw) return null;
  const sides = raw.split(";").map((s) => s.split(":"))
    .filter(([side, val, sz, sp, color]) => ["top", "bottom", "left", "right"].includes(side) && BDR_VALS.has(val)
      && /^\d+$/.test(sz) && /^\d+$/.test(sp) && /^[0-9A-F]{6}$/.test(color))
    .map(([side, val, sz, sp, color]) => `<w:${side} w:val="${val}" w:sz="${sz}" w:space="${sp}" w:color="${color}"/>`);
  return sides.length ? `<w:pBdr>${sides.join("")}</w:pBdr>` : null;
};

const paraRunBase = (ctx, styleId) => ({
  ...ctx.styles.docDefaultsRPr,
  ...resolveStyle(ctx.styles, styleId, "rPr"),
});

/* A paragraph ending in a line break has one more, empty line in Word,
   sized by the paragraph mark. HTML drops a trailing <br>'s line, so add an
   empty, non-editable inline (it counts for line height thanks to its hairline
   padding) in the mark's font. Export skips .kwx-mk. */
function markStrut(ctx, pPr, effP) {
  const base = paraRunBase(ctx, pPr.styleId);
  const mark = pPr.markRPr ? readRPr(pPr.markRPr, ctx.theme) : {};
  const sz = mark.sz || base.sz || 11, font = mark.font || base.font || "Calibri";
  const s = document.createElement("span");
  s.className = "kwx-mk";
  s.setAttribute("contenteditable", "false");
  const line = effP.line || 240;
  s.style.fontSize = `${sz}pt`;
  s.style.fontFamily = fontStack(font);
  s.style.lineHeight = (effP.lineRule || "auto") === "auto" ? String(+((line / 240) * lineMetric(font)).toFixed(3)) : `${line / 20}pt`;
  return s;
}
const endsWithBreak = (el) => el.lastChild && el.lastChild.nodeName === "BR";
/* A paragraph holding floating pictures is their positioning origin, and —
   like Word — still has its own (empty) text line if it holds nothing else. */
function anchorHost(el) {
  /* A line holding only an inline picture is picture + font descent in Word —
     line spacing multiples don't stretch it. */
  if (!el.textContent.trim() && el.querySelector("img:not([data-anchor])")) el.style.lineHeight = "1";
  const imgs = el.querySelectorAll("[data-anchor]");
  if (!imgs.length) return;
  el.style.position = "relative";
  /* Offsets were taken from the margin; this box starts at the paragraph's
     indent, so take the indent back off (a 3.5″-indented paragraph must not
     push its margin-anchored chart 3.5″ further right). */
  const indL = parseFloat(el.style.marginLeft) || 0, indR = parseFloat(el.style.marginRight) || 0;
  if (indL || indR) imgs.forEach((a) => {
    const ax = parseFloat(a.getAttribute("data-ax") || "0") || 0;
    const mode = a.getAttribute("data-anchor");
    if (mode === "abs") a.style.left = `${Math.round(ax - indL)}px`;
    else if (mode === "tb" || a.style.cssFloat === "left") a.style.marginLeft = `${Math.round(ax - indL)}px`;
    else if (a.style.cssFloat === "right") a.style.marginRight = `${Math.round((parseFloat(a.getAttribute("data-ar") || "0") || 0) - indR)}px`;
  });
  /* Top-and-bottom pictures sit an offset below the paragraph's top, after
     the text lines that fit above them — keep them after the text; the
     editor's layout pass then sets the gap (see layoutAnchors). */
  imgs.forEach((img) => {
    if (img.getAttribute("data-anchor") !== "tb") return;
    const host = img.parentNode === el ? img : img.closest(`${el.tagName} > *`);
    if (host && host !== el.lastChild) el.appendChild(host);
  });
  const onlyAnchors = !el.textContent.trim() && !el.querySelector("img:not([data-anchor])");
  if (onlyAnchors && !el.querySelector("br")) el.appendChild(document.createElement("br"));
}

/* A page break inside a paragraph splits it in Word: text before stays on
   this page, text after starts the next one (same paragraph properties).
   Split the XML paragraph into [before, <p>break</p>, after] so each part
   lays out on its own page. Empty parts are dropped. */
function splitAtPageBreaks(pEl) {
  const isPB = (n) => n.localName === "br" && n.getAttributeNS(W_NS, "type") === "page";
  if (!Array.from(pEl.getElementsByTagNameNS(W_NS, "br")).some(isPB)) return [pEl];
  const pPr = kid(pEl, "pPr");
  const fresh = () => { const p = pEl.cloneNode(false); if (pPr) p.appendChild(pPr.cloneNode(true)); return p; };
  const parts = [];
  let cur = fresh();
  const flush = () => {
    const hasContent = Array.from(cur.children).some((c) => c.localName !== "pPr" && (c.textContent.trim() || c.getElementsByTagNameNS(WP_NS, "extent").length));
    if (hasContent) parts.push(cur);
    cur = fresh();
  };
  const brk = () => { const p = fresh(); const r = pEl.ownerDocument.createElementNS(W_NS, "w:r"); const b = pEl.ownerDocument.createElementNS(W_NS, "w:br"); b.setAttributeNS(W_NS, "w:type", "page"); r.appendChild(b); p.appendChild(r); parts.push(p); };
  for (const c of Array.from(pEl.children)) {
    if (c.localName === "pPr") continue;
    if (c.localName !== "r" || !Array.from(c.children).some(isPB)) { cur.appendChild(c.cloneNode(true)); continue; }
    const rPr = kid(c, "rPr");
    let run = c.cloneNode(false); if (rPr) run.appendChild(rPr.cloneNode(true));
    for (const rc of Array.from(c.children)) {
      if (rc.localName === "rPr") continue;
      if (isPB(rc)) {
        if (run.children.length > (rPr ? 1 : 0)) cur.appendChild(run);
        flush(); brk();
        run = c.cloneNode(false); if (rPr) run.appendChild(rPr.cloneNode(true));
      } else run.appendChild(rc.cloneNode(true));
    }
    if (run.children.length > (rPr ? 1 : 0)) cur.appendChild(run);
  }
  flush();
  return parts;
}

const hasPageBreakRun = (pEl) => kids(pEl, "r").some((r) => kid(r, "br")?.getAttributeNS(W_NS, "type") === "page");

function pageBreakDiv() {
  const div = document.createElement("div");
  div.className = "kwx-pb";
  div.setAttribute("contenteditable", "false");
  div.setAttribute("data-pb", "1");
  return div;
}

/* A side counts as "off" if the table explicitly says so (nil/none) or gives it zero width. */
const BORDER_SIDES = ["top", "left", "bottom", "right", "insideH", "insideV"];
function tableIsBorderless(tblEl) {
  const tblBorders = kid(kid(tblEl, "tblPr"), "tblBorders");
  if (!tblBorders) return false; // no explicit spec — keep the current default grid
  return BORDER_SIDES.every((side) => {
    const el = kid(tblBorders, side);
    if (!el) return true;
    const val = wVal(el);
    if (val === "nil" || val === "none") return true;
    const sz = el.getAttributeNS(W_NS, "sz");
    return sz != null && parseInt(sz, 10) === 0;
  });
}

function tableToNode(tblEl, ctx) {
  const table = document.createElement("table");
  table.classList.add("kwx-w");
  if (tableIsBorderless(tblEl)) table.classList.add("kwx-no-border");
  const tblPr = kid(tblEl, "tblPr");
  /* Grid line colour/weight from the table's own borders (insideH, else top). */
  const tb = kid(tblPr, "tblBorders");
  const bEl = kid(tb, "insideH") || kid(tb, "top");
  if (bEl) {
    const c = bEl.getAttributeNS(W_NS, "color");
    if (c && /^[0-9a-f]{6}$/i.test(c)) table.style.setProperty("--kwx-bc", `#${c.toUpperCase()}`);
    const sz = parseInt(bEl.getAttributeNS(W_NS, "sz") || "", 10);
    if (sz > 0) table.style.setProperty("--kwx-bw", `${Math.max(0.5, sz / 8)}pt`);
  }
  const tblStyleId = wVal(kid(tblPr, "tblStyle"));
  const tblStylePPr = tblStyleId ? resolveStyle(ctx.styles, tblStyleId, "pPr") : {};
  const tjc = wVal(kid(tblPr, "jc"));
  if (tjc === "center") { table.style.marginLeft = "auto"; table.style.marginRight = "auto"; }
  else if (tjc === "right" || tjc === "end") table.style.marginLeft = "auto";
  else {
    const ind = parseInt(kid(tblPr, "tblInd")?.getAttributeNS(W_NS, "w") || "", 10);
    if (!isNaN(ind) && ind) table.style.marginLeft = `${Math.round(ind / 15)}px`;
  }
  const cellMar = kid(tblPr, "tblCellMar");
  const marOf = (side) => { const v = parseInt(kid(cellMar, side)?.getAttributeNS(W_NS, "w") || "", 10); return isNaN(v) ? null : Math.round(v / 15); };
  const pad = {
    t: marOf("top") ?? 0, b: marOf("bottom") ?? 0,
    l: marOf("left") ?? marOf("start") ?? 7, r: marOf("right") ?? marOf("end") ?? 7,
  };
  const tblW = kid(tblPr, "tblW");
  const twType = tblW?.getAttributeNS(W_NS, "type"), twVal = parseInt(tblW?.getAttributeNS(W_NS, "w") || "", 10);
  if (twType === "dxa" && twVal > 0) table.style.width = `${Math.round(twVal / 15)}px`;
  else if (twType === "pct" && twVal > 0) table.style.width = `${Math.min(100, twVal / 50)}%`;
  else if (twType === "auto" || !tblW) table.style.width = "auto";
  /* Column widths come from tblGrid — what Word itself lays out against. */
  const grid = kids(kid(tblEl, "tblGrid"), "gridCol").map((g) => Math.round(parseInt(g.getAttributeNS(W_NS, "w") || "0", 10) / 15));
  if (grid.length && grid.every((w) => w > 0)) {
    const cg = document.createElement("colgroup");
    grid.forEach((w) => { const c = document.createElement("col"); c.style.width = `${w}px`; cg.appendChild(c); });
    table.appendChild(cg);
    if (!table.style.width || table.style.width === "auto") table.style.width = `${grid.reduce((a, b) => a + b, 0)}px`;
  }
  const rows = kids(tblEl, "tr");
  const vmOwner = [];   // grid column → cell a vertical merge started in
  rows.forEach((tr, ri) => {
    const trEl = document.createElement("tr");
    const trPr = kid(tr, "trPr");
    /* Row height: "atLeast" (Word's default) is a minimum — exactly what CSS
       gives a table row's height; "exact" also clips the cells. */
    const trH = kid(trPr, "trHeight");
    const trHv = parseInt(trH?.getAttributeNS(W_NS, "val") || "", 10);
    const trRule = trH?.getAttributeNS(W_NS, "hRule") || "atLeast";
    if (trHv > 0 && trRule !== "auto") {
      trEl.style.height = `${+(trHv / 15).toFixed(1)}px`;
      trEl.setAttribute("data-trh", String(trHv));   // exact twips for export
      if (trRule === "exact") trEl.setAttribute("data-exact", "1");
    }
    const isHead = ri === 0 && !!kid(trPr, "tblHeader");
    let col = parseInt(wVal(kid(trPr, "gridBefore")) || "0", 10) || 0;
    kids(tr, "tc").forEach((tc) => {
      const tcPr = kid(tc, "tcPr");
      const span = kid(tcPr, "gridSpan") && parseInt(wVal(kid(tcPr, "gridSpan")), 10);
      /* Vertical merge: a "continue" cell extends the cell above it (rowspan). */
      const vm = kid(tcPr, "vMerge");
      const vmVal = vm ? wVal(vm) || "continue" : null;
      const here = col;
      col += span > 1 ? span : 1;
      if (vmVal === "continue" && vmOwner[here]) { vmOwner[here].rowSpan += 1; return; }
      const shd = kid(tcPr, "shd");
      const fill = shd?.getAttributeNS(W_NS, "fill");
      const cell = document.createElement(isHead ? "th" : "td");
      if (span > 1) cell.setAttribute("colspan", String(span));
      if (fill && fill !== "auto") cell.setAttribute("style", `background-color:#${fill.toUpperCase()}`);
      cell.style.padding = `${pad.t}px ${pad.r}px ${pad.b}px ${pad.l}px`;
      const va = wVal(kid(tcPr, "vAlign"));
      cell.style.verticalAlign = va === "center" ? "middle" : va === "bottom" ? "bottom" : "top";
      /* Each cell paragraph is its own block with its own spacing, line height,
         alignment and indents — as in Word (row heights depend on it).
         Word's order: doc defaults < table style (e.g. Table Grid: single, 0 after) <
         paragraph style < direct — except the default (Normal) style, which the table style overrides. */
      for (const c of Array.from(tc.children)) {
        if (c.localName === "tbl") { cell.appendChild(tableToNode(c, ctx)); continue; }
        if (c.localName !== "p") continue;
        const pPr = readPPr(kid(c, "pPr"));
        if (!pPr.styleId && ctx.styles.defaultPara) pPr.styleId = ctx.styles.defaultPara;
        const pStyleP = resolveStyle(ctx.styles, pPr.styleId, "pPr");
        const effP = pPr.styleId === ctx.styles.defaultPara
          ? { ...ctx.styles.docDefaultsPPr, ...pStyleP, ...tblStylePPr, ...pPr }
          : { ...ctx.styles.docDefaultsPPr, ...tblStylePPr, ...pStyleP, ...pPr };
        const effR = paraRunBase(ctx, pPr.styleId);
        const dom = dominantRun(c, pPr.styleId, ctx);
        if (dom) { effR.sz = dom.sz; if (dom.font) effR.font = dom.font; }
        else if (pPr.markRPr) {
          const mark = readRPr(pPr.markRPr, ctx.theme);
          if (mark.sz) effR.sz = mark.sz;
          if (mark.font) effR.font = mark.font;
        }
        const pEl = document.createElement("p");
        applyParaStyle(pEl, effP, effR, { tabs: tabsOf(effP, resolveStyle(ctx.styles, pPr.styleId, "pPr").tabs, pPr.tabs), dts: ctx.defaultTab });
        if (effP.align) pEl.style.textAlign = effP.align;
        inlineRunsToNodes(c, pPr.styleId, ctx).forEach((n) => pEl.appendChild(n));
        if (endsWithBreak(pEl)) pEl.appendChild(markStrut(ctx, pPr, effP));
        anchorHost(pEl);
        if (!pEl.childNodes.length) pEl.appendChild(document.createElement("br"));
        cell.appendChild(pEl);
      }
      if (!cell.childNodes.length) cell.appendChild(document.createElement("br"));
      vmOwner[here] = vmVal === "restart" ? cell : null;
      trEl.appendChild(cell);
    });
    table.appendChild(trEl);
  });
  return table;
}

/* Reconstructs nested <ul>/<ol> from Word's flat numId/ilvl-tagged paragraphs. */
function makeListAppender(container) {
  let stack = []; // [{ ilvl, tag, el, left, key }]
  return (tag, ilvl, liEl, lvl = null, key = "") => {
    while (stack.length && stack[stack.length - 1].ilvl > ilvl) stack.pop();
    let top = stack[stack.length - 1];
    if (!top || top.ilvl < ilvl || (top.ilvl === ilvl && (top.tag !== tag || top.key !== key))) {
      const list = document.createElement(tag);
      list.className = "kwx-w";
      if (top && top.ilvl === ilvl) { // same level, type changed — replace in place
        stack.pop();
        top = stack[stack.length - 1];
      }
      /* Word positions each level's text at an absolute indent from the
         margin; nested HTML lists are relative, so pad by the difference. */
      const leftPx = lvl && lvl.left !== null ? lvl.left / 15 : 48 * (ilvl + 1);
      const pad = Math.max(0, leftPx - (top ? top.left : 0));
      list.style.paddingLeft = `${Math.round(pad)}px`;
      if (lvl) {
        list.style.listStyleType = lvl.fmt === "bullet" ? bulletCss(lvl.text) : (NUMFMT_CSS[lvl.fmt] || "decimal");
        if (lvl.fmt !== "bullet" && lvl.start > 1) list.setAttribute("start", String(lvl.start));
        if (lvl.fmt === "none") list.style.listStyleType = "none";
      }
      const parent = top ? top.el.lastElementChild || top.el : container;
      parent.appendChild(list);
      stack.push({ ilvl, tag, el: list, left: leftPx, key });
      top = stack[stack.length - 1];
    }
    top.el.appendChild(liEl);
  };
}

function bodyToHtml(bodyEl, ctx) {
  const container = document.createElement("div");
  let appendItem = makeListAppender(container);
  let inList = false;
  const closeList = () => { inList = false; appendItem = makeListAppender(container); };
  let prev = null; // { el, styleId, ctxSp } — for contextual spacing between like paragraphs
  const counters = {}; // numId → { ilvl → running number }

  /* Content controls and smart tags wrap ordinary paragraphs/tables — unwrap them. */
  const flatten = (el) => Array.from(el.children).flatMap((c) =>
    c.localName === "sdt" ? flatten(kid(c, "sdtContent") || c)
      : c.localName === "customXml" || c.localName === "smartTag" ? flatten(c)
        : c.localName === "p" ? splitAtPageBreaks(c) : [c]);

  for (const node of flatten(bodyEl)) {
    if (node.localName === "sectPr") continue;

    if (node.localName === "tbl") {
      closeList();
      container.appendChild(tableToNode(node, ctx));
      prev = null;
      continue;
    }
    if (node.localName !== "p") continue;

    const pPr = readPPr(kid(node, "pPr"));
    /* No pStyle means the default paragraph style (Normal), not "no style". */
    if (!pPr.styleId && ctx.styles.defaultPara) pPr.styleId = ctx.styles.defaultPara;
    const effP = { ...ctx.styles.docDefaultsPPr, ...resolveStyle(ctx.styles, pPr.styleId, "pPr"), ...pPr };
    const blockTag = resolveBlockTag(ctx.styles, pPr.styleId);

    if (effP.pageBreakBefore) container.appendChild(pageBreakDiv());

    /* A paragraph that is only a page-break run becomes the marker itself —
       matches how insertBreak()/blockXml() already represent hard breaks. */
    if (hasPageBreakRun(node) && !node.textContent.trim()) {
      closeList();
      container.appendChild(pageBreakDiv());
      continue;
    }

    const nodes = inlineRunsToNodes(node, pPr.styleId, ctx);
    /* Paragraph base font: what an empty paragraph (and its height) is sized by. */
    const effR = paraRunBase(ctx, pPr.styleId);
    const dom = dominantRun(node, pPr.styleId, ctx);
    /* No text runs (empty, or only floating pictures/shapes): the one line is
       the paragraph mark's — sized by its own run properties. */
    if (!dom && pPr.markRPr) {
      const mark = readRPr(pPr.markRPr, ctx.theme);
      if (mark.sz) effR.sz = mark.sz;
      if (mark.font) effR.font = mark.font;
    }
    /* The block's own font is the line's "strut": if it differs from the text's
       font, baseline alignment of two faces with different ascent/descent
       ratios makes every line taller than line-height. Match the dominant run. */
    if (dom) { effR.sz = dom.sz; if (dom.font) effR.font = dom.font; }
    /* Word ignores spacing between adjacent paragraphs of the same style
       when "Don't add space between paragraphs of the same style" is on. */
    const contextual = (cur) => {
      if (prev && prev.styleId === (pPr.styleId || null)) {
        if (prev.ctxSp) prev.el.style.marginBottom = "0";
        if (effP.ctxSp) { cur.style.marginTop = "0pt"; cur.setAttribute("data-mt", "0pt"); }
      }
      prev = { el: cur, styleId: pPr.styleId || null, ctxSp: !!effP.ctxSp };
    };

    const numId = effP.numId && effP.numId !== "0" ? effP.numId : null;
    if (numId) {
      const ilvl = pPr.ilvl ?? effP.ilvl ?? 0;
      const li = document.createElement("li");
      /* The bullet/number glyph sits on the first line in its own font —
         a Symbol bullet is taller than Aptos/Calibri text and Word sizes the line by it. */
      const lvl0 = lvlInfoOf(ctx.numbering, numId, pPr.ilvl ?? effP.ilvl ?? 0);
      applyParaStyle(li, effP, effR, { list: true, tabs: tabsOf(effP), dts: ctx.defaultTab });
      /* Only the first line holds the glyph, so add the difference once, on top. */
      const lm = lineMetric(effR.font);
      if (lvl0?.font && (effP.lineRule || "auto") === "auto" && lineMetric(lvl0.font) > lm && effR.sz) {
        const extra = effR.sz * ((effP.line || 240) / 240) * (lineMetric(lvl0.font) - lm);
        li.style.paddingTop = `${+extra.toFixed(2)}pt`;
      }
      if (effP.align) li.style.textAlign = effP.align;
      nodes.forEach((n) => li.appendChild(n));
      if (endsWithBreak(li)) li.appendChild(markStrut(ctx, pPr, effP));
      anchorHost(li);
      if (!li.childNodes.length) li.appendChild(document.createElement("br"));
      /* Numbering continues across interruptions in Word (same numId), but a
         fresh HTML <ol> restarts at 1 — carry the running count as start=. */
      const lvl = lvlInfoOf(ctx.numbering, numId, ilvl);
      const cnt = (counters[numId] = counters[numId] || {});
      cnt[ilvl] = (cnt[ilvl] ?? ((lvl?.start ?? 1) - 1)) + 1;
      Object.keys(cnt).forEach((k) => { if (+k > ilvl) delete cnt[k]; });
      /* A direct paragraph indent outranks the numbering level's own. */
      if (lvl && pPr.indentPx && lvl.left !== null) li.style.marginLeft = `${Math.round(pPr.indentPx - lvl.left / 15)}px`;
      /* Draw the marker where Word does: at the text indent minus the hanging
         indent, showing Word's own glyph / formatted number (e.g. "iv)", "2.1."). */
      if (lvl) {
        const off = pPr.firstPx !== undefined ? pPr.firstPx : (lvl.hanging !== null ? -lvl.hanging / 15 : null);
        if (off !== null && off < 0 && lvl.fmt !== "none") {
          let mk, tpl = null;
          if (lvl.fmt === "bullet") mk = bulletGlyph(lvl.text);
          else {
            tpl = lvl.text.replace(/%(\d)/g, (m, k) => {
              const lv = +k - 1;
              if (lv === ilvl) return "#";
              return formatNum(cnt[lv] ?? lvlInfoOf(ctx.numbering, numId, lv)?.start ?? 1, lvlInfoOf(ctx.numbering, numId, lv)?.fmt);
            });
            mk = tpl.replace("#", formatNum(cnt[ilvl], lvl.fmt));
          }
          li.setAttribute("data-mk", mk);
          if (tpl !== null) { li.setAttribute("data-mkf", tpl); li.setAttribute("data-mkt", lvl.fmt); }
          li.style.setProperty("--kwx-mko", `${+off.toFixed(2)}px`);
        }
      }
      appendItem(listTagOf(ctx.numbering, numId, ilvl), ilvl, li, lvl ? { ...lvl, start: cnt[ilvl] } : null, numId);
      contextual(li);
      inList = true;
      continue;
    }
    if (inList) closeList();

    const tag = blockTag || "p";
    const el = document.createElement(tag);
    applyParaStyle(el, effP, effR, { tabs: tabsOf(effP, resolveStyle(ctx.styles, pPr.styleId, "pPr").tabs, pPr.tabs), dts: ctx.defaultTab });
    if (effP.align) el.style.textAlign = effP.align;
    nodes.forEach((n) => el.appendChild(n));
    if (endsWithBreak(el)) el.appendChild(markStrut(ctx, pPr, effP));
    anchorHost(el);
    if (!el.childNodes.length) el.appendChild(document.createElement("br"));
    container.appendChild(el);
    contextual(el);

    if (hasPageBreakRun(node)) container.appendChild(pageBreakDiv());
  }
  return container.innerHTML;
}

/* Page border (Word: Design → Page Borders). One look for every side that has
   a line; art borders (apples, stars…) come in as a plain single line. */
const PB_STYLES = ["single", "double", "dotted", "dashed", "thick"];
function readPageBorder(pb) {
  if (!pb) return null;
  const sides = {};
  let first = null;
  for (const s of ["top", "left", "bottom", "right"]) {
    const e = kid(pb, s);
    const v = e?.getAttributeNS(W_NS, "val");
    sides[s] = !!(e && v && v !== "nil" && v !== "none");
    if (sides[s] && !first) first = e;
  }
  if (!first) return null;
  const a = (n) => first.getAttributeNS(W_NS, n);
  const val = a("val");
  const sz = parseInt(a("sz") || "4", 10) || 4;
  const color = /^[0-9a-f]{6}$/i.test(a("color") || "") ? `#${a("color").toLowerCase()}` : "#000000";
  const display = pb.getAttributeNS(W_NS, "display");
  return {
    style: PB_STYLES.includes(val) ? val : /double|triple|thinThick|thickThin/i.test(val) ? "double" : /dash/i.test(val) ? "dashed" : /dot/i.test(val) ? "dotted" : "single",
    width: Math.max(0.25, Math.min(6, sz / 8)), color,
    space: Math.max(0, Math.min(31, parseInt(a("space") || "0", 10) || 0)),
    from: pb.getAttributeNS(W_NS, "offsetFrom") === "page" ? "page" : "text",
    apply: display === "firstPage" ? "first" : display === "notFirstPage" ? "notFirst" : "all",
    shadow: ["top", "left", "bottom", "right"].some((s) => ["1", "true", "on"].includes(kid(pb, s)?.getAttributeNS(W_NS, "shadow") || "")),
    sides,
  };
}
function pageBorderXml(b) {
  if (!b) return "";
  const sz = Math.max(2, Math.min(96, Math.round(b.width * 8)));
  const val = PB_STYLES.includes(b.style) ? b.style : "single";
  const color = /^#[0-9a-f]{6}$/i.test(b.color || "") ? b.color.slice(1).toUpperCase() : "auto";
  const side = (s) => (b.sides && b.sides[s] === false ? "" :
    `<w:${s} w:val="${val}" w:sz="${sz}" w:space="${Math.round(Math.max(0, Math.min(31, b.space)))}" w:color="${color}"${b.shadow ? ' w:shadow="1"' : ""}/>`);
  const display = b.apply === "first" ? ' w:display="firstPage"' : b.apply === "notFirst" ? ' w:display="notFirstPage"' : "";
  return `<w:pgBorders w:offsetFrom="${b.from === "page" ? "page" : "text"}"${display}>${["top", "left", "bottom", "right"].map(side).join("")}</w:pgBorders>`;
}

/* Page geometry from the body's final sectPr, in inches — so an opened file
   lands on the same paper and margins it was written on in Word. */
function readSection(body) {
  const sect = kids(body, "sectPr").pop();
  if (!sect) return null;
  const pgSz = kid(sect, "pgSz"), pgMar = kid(sect, "pgMar");
  const num = (el, n) => { const v = parseInt(el?.getAttributeNS(W_NS, n) || "", 10); return isNaN(v) ? null : v; };
  const inch = (tw) => (tw === null ? null : Math.round((tw / TWIP_PER_IN) * 100) / 100);
  let w = num(pgSz, "w"), h = num(pgSz, "h");
  if (w && h && w > h) [w, h] = [h, w]; // landscape isn't modelled — match the paper, not the orientation
  let page = null;
  if (w && h) {
    let best = Infinity;
    for (const [k, p] of Object.entries(PAGES)) {
      const d = Math.abs(p.w - w) + Math.abs(p.h - h);
      if (d < best) { best = d; page = k; }
    }
  }
  return {
    page,
    border: readPageBorder(kid(sect, "pgBorders")),
    top: inch(num(pgMar, "top")), bottom: inch(num(pgMar, "bottom")),
    left: inch(num(pgMar, "left")), right: inch(num(pgMar, "right")),
    header: inch(num(pgMar, "header")), footer: inch(num(pgMar, "footer")),
  };
}

/* Bump when the importer's output changes meaningfully — drafts saved from
   an older import get a "reopen the .docx" hint on restore. */
const IMPORT_VERSION = 11;

function parseDocxToHtml(arrayBuffer) {
  return readDocx(arrayBuffer).html;
}

function readDocx(arrayBuffer) {
  const files = unzipSync(new Uint8Array(arrayBuffer));
  const readPart = (path) => {
    const bytes = files[path];
    return bytes ? parseXml(new TextDecoder("utf-8").decode(bytes)) : null;
  };
  const docXml = readPart("word/document.xml");
  if (!docXml) throw new Error("not a valid .docx package");
  const theme = parseTheme(readPart("word/theme/theme1.xml"));
  const styles = parseStyles(readPart("word/styles.xml"), theme);
  const numbering = parseNumbering(readPart("word/numbering.xml"));
  const rels = parseRels(readPart("word/_rels/document.xml.rels"));
  const body = docXml.getElementsByTagNameNS(W_NS, "body")[0];
  if (!body) throw new Error("no document body");
  const settings = readPart("word/settings.xml");
  const dtsEl = settings?.getElementsByTagNameNS(W_NS, "defaultTabStop")[0];
  const defaultTab = parseInt(wVal(dtsEl) || "720", 10) || 720;
  const section = readSection(body);
  /* Page geometry in px, for images anchored to the page rather than the margin. */
  const sect = kids(body, "sectPr").pop();
  const tw = (el, n, d) => { const v = parseInt(el?.getAttributeNS(W_NS, n) || "", 10); return isNaN(v) ? d : v; };
  const pgW = tw(kid(sect, "pgSz"), "w", 12240), pgMar = kid(sect, "pgMar");
  const geo = { left: tw(pgMar, "left", 1440) / 15, right: tw(pgMar, "right", 1440) / 15, top: tw(pgMar, "top", 1440) / 15 };
  geo.colW = pgW / 15 - geo.left - geo.right;
  const base = { styles, numbering, rels, files, theme, defaultTab, geo };
  const html = bodyToHtml(body, base);
  if (!html.trim()) throw new Error("no readable content");
  const evenOdd = wBool(settings?.getElementsByTagNameNS(W_NS, "evenAndOddHeaders")[0] || null) === true;
  return { html, section, hf: readHeadersFooters(body, base, readPart, section, evenOdd) };
}

/* Headers & footers of the document's (last) section. A section without its
   own reference inherits the previous section's, so walk back through the
   section breaks (sectPr inside paragraph properties) for each kind. Each
   part has its own relationships (logos), and pictures placed from the page
   top sit relative to the header band, which starts at the header distance. */
function readHeadersFooters(body, base, readPart, section, evenOdd = false) {
  const sects = [
    ...Array.from(body.getElementsByTagNameNS(W_NS, "pPr")).map((p) => kid(p, "sectPr")).filter(Boolean),
    ...kids(body, "sectPr"),
  ];
  if (!sects.length) return null;
  const last = sects[sects.length - 1];
  const refOf = (tag, type) => {
    for (let i = sects.length - 1; i >= 0; i--) {
      const r = kids(sects[i], tag).find((e) => (e.getAttributeNS(W_NS, "type") || "default") === type);
      if (r) return r.getAttributeNS(R_NS, "id");
    }
    return null;
  };
  const partHtml = (rId, isHeader) => {
    const rel = rId && base.rels[rId];
    if (!rel) return null;
    /* A damaged header/footer part must not cost the whole document. */
    try {
      const path = "word/" + rel.target.replace(/^\.?\//, "").replace(/^word\//, "");
      const xml = readPart(path);
      const root = xml && xml.documentElement;
      if (!root) return null;
      const file = path.split("/").pop();
      const rels = parseRels(readPart(`word/_rels/${file}.rels`));
      const ctx = { ...base, rels, vOrigin: isHeader && section?.header != null ? section.header * 96 : null };
      const html = bodyToHtml(root, ctx).trim();
      return html || "<p><br></p>";
    } catch {
      return null;
    }
  };
  const titlePg = wBool(kid(last, "titlePg")) === true;
  return {
    titlePg,
    header: partHtml(refOf("headerReference", "default"), true),
    footer: partHtml(refOf("footerReference", "default"), false),
    headerFirst: titlePg ? (partHtml(refOf("headerReference", "first"), true) || "<p><br></p>") : null,
    footerFirst: titlePg ? (partHtml(refOf("footerReference", "first"), false) || "<p><br></p>") : null,
    /* Even pages: only when settings.xml turns on evenAndOddHeaders; a missing
       even part is blank in Word (not the default one). */
    evenOdd,
    headerEven: evenOdd ? (partHtml(refOf("headerReference", "even"), true) || "<p><br></p>") : null,
    footerEven: evenOdd ? (partHtml(refOf("footerReference", "even"), false) || "<p><br></p>") : null,
  };
}

/* ══════════════════════════════════════════════════════════════════════
   PART 2 — OTHER FORMATS
   ══════════════════════════════════════════════════════════════════════ */

function domToMarkdown(root) {
  const inline = (n) => {
    let s = "";
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) { s += c.nodeValue.replace(/\s+/g, " "); continue; }
      if (c.nodeType !== 1) continue;
      const t = c.tagName.toLowerCase();
      const inner = inline(c);
      if (t === "b" || t === "strong") s += `**${inner}**`;
      else if (t === "i" || t === "em") s += `*${inner}*`;
      else if (t === "s" || t === "del") s += `~~${inner}~~`;
      else if (t === "code") s += `\`${inner}\``;
      else if (t === "br") s += "  \n";
      else if (t === "a") s += `[${inner}](${c.getAttribute("href") || ""})`;
      else if (t === "img") s += `![image](${(c.getAttribute("src") || "").slice(0, 48)}…)`;
      else s += inner;
    }
    return s;
  };
  const list = (el, depth, ordered) => {
    let out = "";
    let i = 1;
    for (const li of Array.from(el.children)) {
      if (li.tagName.toLowerCase() !== "li") continue;
      const nested = Array.from(li.children).filter((c) => ["ul", "ol"].includes(c.tagName.toLowerCase()));
      const clone = li.cloneNode(true);
      Array.from(clone.children).forEach((c) => {
        if (["ul", "ol"].includes(c.tagName.toLowerCase())) clone.removeChild(c);
      });
      out += `${"  ".repeat(depth)}${ordered ? `${i++}.` : "-"} ${inline(clone)}\n`;
      for (const n of nested) out += list(n, depth + 1, n.tagName.toLowerCase() === "ol");
    }
    return out;
  };
  let md = "";
  for (const el of Array.from(root.children)) {
    const t = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(t)) md += `${"#".repeat(+t[1])} ${inline(el)}\n\n`;
    else if (t === "ul" || t === "ol") md += list(el, 0, t === "ol") + "\n";
    else if (t === "blockquote") md += `> ${inline(el)}\n\n`;
    else if (t === "pre") md += "```\n" + el.textContent + "\n```\n\n";
    else if (el.classList?.contains("kwx-pb")) md += "\n<!-- page break -->\n\n";
    else if (t === "hr") md += "---\n\n";
    else if (t === "table") {
      const rows = Array.from(el.querySelectorAll("tr"));
      rows.forEach((tr, ri) => {
        const cells = Array.from(tr.children).map((c) => inline(c).trim() || " ");
        md += `| ${cells.join(" | ")} |\n`;
        if (ri === 0) md += `| ${cells.map(() => "---").join(" | ")} |\n`;
      });
      md += "\n";
    } else {
      const s = inline(el).trim();
      if (s) md += `${s}\n\n`;
    }
  }
  return md.trim() + "\n";
}

function markdownToHtml(md) {
  const esc2 = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const span = (s) =>
    esc2(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|\W)\*([^*]+)\*/g, "$1<em>$2</em>")
      .replace(/~~([^~]+)~~/g, "<s>$1</s>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  const lines = md.replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(esc2(lines[i++]));
      i++;
      out.push(`<pre>${buf.join("\n")}</pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) { out.push(`<h${h[1].length}>${span(h[2])}</h${h[1].length}>`); i++; continue; }
    if (/^(---|\*\*\*|___)\s*$/.test(l)) { out.push("<hr>"); i++; continue; }
    if (/^>\s?/.test(l)) { out.push(`<blockquote>${span(l.replace(/^>\s?/, ""))}</blockquote>`); i++; continue; }
    if (/^\s*[-*+]\s+/.test(l) || /^\s*\d+\.\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items = [];
      while (i < lines.length && (/^\s*[-*+]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
        items.push(`<li>${span(lines[i].replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|```|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])) buf.push(lines[i++]);
    out.push(`<p>${span(buf.join(" "))}</p>`);
  }
  return out.join("\n");
}

const HTML_SHELL = (title, body) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>
 body{max-width:816px;margin:48px auto;padding:0 48px;font:11pt/1.15 Calibri,Carlito,"Segoe UI",sans-serif;color:#1a1d21}
 h1{font-size:28pt;margin:16pt 0 8pt}h2{font-size:20pt;margin:14pt 0 7pt}h3{font-size:16pt;margin:12pt 0 6pt}
 h4{font-size:14pt}h5{font-size:12pt}h6{font-size:11pt}
 p{margin:0 0 8pt}ul,ol{margin:0 0 8pt;padding-left:36pt}
 blockquote{margin:6pt 0 6pt 36pt;padding-left:12pt;border-left:3px solid #c8ced4;color:#44505c;font-style:italic}
 pre{background:#f3f4f6;padding:8pt 10pt;font:9pt/1.4 Consolas,monospace;overflow:auto}
 table{border-collapse:collapse;width:100%;margin:0 0 8pt}
 td,th{border:1px solid #9aa3ad;padding:4px 7px;text-align:left;vertical-align:middle}
 th{background:#eef1f4}
 img{max-width:100%}
 hr{border:0;border-top:1px solid #bfbfbf;margin:6pt 0}
 a{color:#0563c1}
</style></head><body>
${body}
</body></html>`;

const download = (data, filename, mime) => {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

/* ══════════════════════════════════════════════════════════════════════
   PART 3 — LOOK
   Real CSS, not utility classes: contentEditable content is raw HTML and
   has to be reachable by selector.
   ══════════════════════════════════════════════════════════════════════ */

const CSS = `
.kwx{--chrome:#f4f5f8;--panel:#ffffff;--line:#e4e6ec;--line-2:#d3d7df;
 --ink:#1b1e24;--ink-2:#545b67;--ink-3:#8a909c;--hover:#eceef3;
 --desk:#e3e6ec;--desk-2:#eceef2;--paper:#fff;--guide:#d3dbe6;
 --accent:#2f5fd0;--accent-2:#244db0;--accent-soft:#eaf0fc;--warn:#c27013;--ok:#2e9e5b;
 --ring:0 0 0 3px rgba(47,95,208,.18);
 --shadow-sm:0 1px 2px rgba(16,24,40,.06),0 1px 3px rgba(16,24,40,.08);
 --shadow-lg:0 12px 32px -6px rgba(16,24,40,.18),0 4px 10px -4px rgba(16,24,40,.08);
 display:flex;flex-direction:column;height:100%;min-height:640px;background:var(--chrome);
 color:var(--ink);font:13px/1.45 "Inter","Segoe UI Variable Text","Segoe UI",ui-sans-serif,system-ui,-apple-system,sans-serif;
 overflow:hidden;-webkit-font-smoothing:antialiased}
.kwx *{box-sizing:border-box}
.kwx button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
.kwx button:focus-visible,.kwx select:focus-visible,.kwx input:focus-visible{outline:none;box-shadow:var(--ring)}
.kwx ::-webkit-scrollbar{width:11px;height:11px}
.kwx ::-webkit-scrollbar-thumb{background:rgba(84,91,103,.28);border-radius:8px;border:3px solid transparent;background-clip:content-box}
.kwx ::-webkit-scrollbar-thumb:hover{background-color:rgba(84,91,103,.45)}
.kwx ::-webkit-scrollbar-track{background:transparent}

.kwx-micro{font-size:10px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3)}

/* title bar */
.kwx-title{display:flex;align-items:center;gap:10px;padding:0 14px;height:52px;
 background:var(--panel);border-bottom:1px solid var(--line);flex:none}
.kwx-mark{display:flex;align-items:center;gap:9px;padding-right:14px;margin-right:2px;border-right:1px solid var(--line)}
.kwx-mark svg{box-sizing:content-box;padding:6px;border-radius:8px;color:#fff!important;stroke:#fff;
 background:linear-gradient(135deg,#4a7bea,#2f5fd0);box-shadow:0 2px 6px rgba(47,95,208,.35)}
.kwx-mark b{font-size:13.5px;font-weight:700;letter-spacing:-.015em}
.kwx-name{font-size:14px;font-weight:600;border:1px solid transparent;border-radius:6px;
 padding:5px 8px;min-width:120px;max-width:320px;background:transparent;outline:none;color:var(--ink);transition:.12s}
.kwx-name:hover{background:var(--hover)}
.kwx-name:focus{border-color:var(--accent);background:#fff;box-shadow:var(--ring)}
.kwx-state{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ink-3);
 padding:3px 9px;border-radius:999px;background:var(--chrome)}
.kwx-dot{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px rgba(46,158,91,.15)}
.kwx-dot.dirty{background:var(--warn);box-shadow:0 0 0 3px rgba(194,112,19,.15)}
.kwx-spring{flex:1}
.kwx-btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:7px;
 font-size:12.5px;font-weight:550;border:1px solid var(--line-2);background:#fff;transition:.12s;box-shadow:var(--shadow-sm)}
.kwx-btn:hover{background:var(--chrome);border-color:#c2c7d1}
.kwx-btn:active{transform:translateY(1px)}
.kwx-btn:disabled{opacity:.5;cursor:default}
.kwx-btn.solid{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 1px 2px rgba(47,95,208,.4)}
.kwx-btn.solid:hover{background:var(--accent-2);border-color:var(--accent-2)}

/* toolbar — a floating, rounded strip */
.kwx-tools{display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:5px 8px;margin:8px 12px;
 background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-sm);flex:none}
.kwx-t{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;
 border-radius:7px;color:var(--ink-2);transition:background .1s,color .1s}
.kwx-t:hover{background:var(--hover);color:var(--ink)}
.kwx-t.on{background:var(--accent-soft);color:var(--accent)}
.kwx-t:disabled{opacity:.35;cursor:default}
.kwx-t:disabled:hover{background:none}
.kwx-sep{width:1px;height:20px;background:var(--line);margin:0 6px}
.kwx-sel{height:30px;border:1px solid transparent;border-radius:7px;background:transparent;
 font-size:12.5px;padding:0 6px;color:var(--ink);outline:none;cursor:pointer;transition:.1s}
.kwx-sel:hover{background:var(--hover)}
.kwx-sel:focus{border-color:var(--accent);background:#fff}
.kwx-size{display:inline-flex;align-items:center;margin:0 2px}
.kwx-size-in{width:58px;height:30px;border:1px solid var(--line-2);border-radius:7px;background:#fff;
 font-family:inherit;font-size:12.5px;font-weight:500;font-variant-numeric:tabular-nums;padding:0 6px;color:var(--ink);outline:none;transition:.1s}
.kwx-size-in:hover{border-color:#c2c7d1}
.kwx-size-in:focus{border-color:var(--accent);box-shadow:var(--ring)}

/* popovers */
.kwx-pop{position:relative}
.kwx-grid{position:absolute;top:36px;left:0;z-index:40;display:grid;grid-template-columns:repeat(8,1fr);
 gap:5px;padding:10px;background:#fff;border:1px solid var(--line);border-radius:10px;
 box-shadow:var(--shadow-lg);width:212px;animation:kwx-in .12s ease-out}
@keyframes kwx-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.kwx-sw{width:20px;height:20px;border-radius:5px;border:1px solid rgba(0,0,0,.12);transition:transform .1s}
.kwx-sw:hover{transform:scale(1.15);box-shadow:0 2px 6px rgba(0,0,0,.18)}
/* Word-style colour picker */
.kwx-sw-ico{position:relative;display:inline-flex;flex-direction:column;align-items:center;gap:1px;line-height:0}
.kwx-sw-bar{display:block;width:16px;height:3px;border-radius:1px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)}
.kwx-picker{position:fixed;z-index:120;width:248px;padding:8px 10px 10px;background:#fff;border:1px solid var(--line);
 border-radius:10px;box-shadow:var(--shadow-lg);animation:kwx-in .12s ease-out;max-height:calc(100vh - 16px);overflow:auto}
.kwx-pk-h{margin:8px 0 5px;font-size:11px;font-weight:600;color:var(--ink-2)}
.kwx-pk-row,.kwx-pk-theme{display:grid;grid-template-columns:repeat(10,18px);justify-content:space-between;row-gap:2px}
.kwx-pk-row{row-gap:5px}
.kwx-pk-theme{margin-top:5px;row-gap:0}
.kwx-picker .kwx-sw{width:18px;height:18px;border-radius:2px;padding:0;border:1px solid rgba(0,0,0,.14)}
.kwx-pk-theme .kwx-sw{border-radius:0;border-top-width:0;border-bottom-width:0}
.kwx-pk-theme .kwx-sw:nth-child(-n+10){border-top-width:1px}
.kwx-pk-theme .kwx-sw:nth-last-child(-n+10){border-bottom-width:1px}
.kwx-picker .kwx-sw:hover{transform:none;box-shadow:0 0 0 1px #fff,0 0 0 3px var(--accent);position:relative;z-index:1}
.kwx-picker .kwx-sw.on{box-shadow:0 0 0 1px #fff,0 0 0 3px #1b1e24;position:relative;z-index:1}
.kwx .kwx-pk-auto,.kwx .kwx-pk-more{display:flex;align-items:center;gap:8px;width:100%;padding:6px 6px;border-radius:6px;font-size:12.5px;color:var(--ink);text-align:left}
.kwx .kwx-pk-auto:hover,.kwx .kwx-pk-more:hover{background:var(--hover)}
.kwx .kwx-pk-more{margin-top:8px;border-top:1px solid var(--line);border-radius:0 0 6px 6px;padding-top:8px}
.kwx-pk-none{width:18px;height:18px;border:1px solid rgba(0,0,0,.25);border-radius:2px;
 background:linear-gradient(to top right,#fff calc(50% - 1px),#d23 calc(50% - 1px),#d23 calc(50% + 1px),#fff calc(50% + 1px))}
.kwx-pk-custom{display:flex;align-items:center;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid var(--line)}
.kwx-pk-custom input[type=color]{width:34px;height:28px;padding:0 2px;border:1px solid var(--line-2);border-radius:6px;background:#fff;cursor:pointer}
.kwx-pk-hex{flex:1;min-width:0;height:28px;border:1px solid var(--line-2);border-radius:6px;padding:0 8px;font:12.5px ui-monospace,"Cascadia Mono",monospace;text-transform:uppercase}
.kwx-pk-hex:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx .kwx-pk-ok{height:28px;padding:0 10px;border-radius:6px;background:var(--accent);color:#fff;font-size:12px;font-weight:600}
.kwx .kwx-pk-ok:disabled{opacity:.45;cursor:default}
.kwx .kwx-t.kwx-pk-field{width:auto;height:24px;padding:0 6px;border:1px solid var(--line-2);border-radius:6px;background:#fff}
.kwx-pk-chip{display:block;width:30px;height:12px;border-radius:2px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.15)}
/* Equations: an object in the text, its source in data-tex */
.kwx-eq{display:inline-block;padding:0 2px;border-radius:3px;cursor:pointer;vertical-align:baseline;line-height:normal;user-select:none}
.kwx-eq[data-display="1"]{display:block;text-align:center;margin:4pt 0}
.kwx-doc .kwx-eq:hover,.kwx-hf-edit .kwx-eq:hover{background:rgba(47,95,208,.08);box-shadow:0 0 0 1px rgba(47,95,208,.25)}
.kwx-eq math,.kwx-eq-preview math{font-family:"Cambria Math","STIX Two Math","Latin Modern Math","Times New Roman",serif;font-size:1.08em}
.kwx-sheet .kwx-eq:hover{background:none;box-shadow:none}
/* Equation dialog */
.kwx-dlg.kwx-eqdlg{width:min(600px,100%)}
.kwx-eq-preview{min-height:64px;display:flex;align-items:center;justify-content:center;padding:10px 12px;margin-bottom:10px;
 border:1px solid var(--line);border-radius:8px;background:#fbfcfe;font-size:18px;overflow-x:auto;color:#1a1d21}
.kwx-eq-ph{font-size:12.5px;color:var(--ink-3)}
.kwx-dlg .kwx-eq-src{gap:5px}
.kwx-eq-src textarea{width:100%;resize:vertical;min-height:58px;border:1px solid var(--line-2);border-radius:7px;padding:7px 9px;
 font:13px/1.45 ui-monospace,"Cascadia Mono",Consolas,monospace;color:var(--ink)}
.kwx-eq-src textarea:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-eq-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:10px 0 6px}
.kwx-dlg .kwx-eq-gal{flex:1;min-width:180px}
.kwx-dlg .kwx-eq-disp{flex-direction:row;align-items:center;gap:6px;white-space:nowrap}
.kwx-eq-pal{margin:8px 0 0!important}
.kwx-eq-pal > div{display:flex;flex-wrap:wrap;gap:4px}
.kwx .kwx-eq-pal button{min-width:34px;height:30px;padding:0 7px;border:1px solid var(--line);border-radius:6px;background:#fff;
 font:15px "Cambria Math","Segoe UI Symbol",serif;color:var(--ink)}
.kwx .kwx-eq-pal button:hover{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
/* Symbol picker */
.kwx-sym-ico{font:600 15px/1 "Cambria Math","Segoe UI Symbol",serif}
.kwx-sym{position:fixed;z-index:120;width:340px;padding:8px 10px 6px;background:#fff;border:1px solid var(--line);border-radius:10px;
 box-shadow:var(--shadow-lg);animation:kwx-in .12s ease-out}
.kwx-sym-tabs{display:flex;flex-wrap:wrap;gap:2px;margin:8px 0 6px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.kwx .kwx-sym-tabs button{padding:3px 7px;border-radius:5px;font-size:11.5px;color:var(--ink-2)}
.kwx .kwx-sym-tabs button:hover{background:var(--hover)}
.kwx .kwx-sym-tabs button.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.kwx-sym-grid{display:grid;grid-template-columns:repeat(10,1fr);gap:2px}
.kwx-sym-main{max-height:216px;overflow:auto}
.kwx .kwx-sym-c{height:30px;border-radius:5px;font:17px/1 "Segoe UI Symbol","Cambria Math","Segoe UI",serif;color:var(--ink)}
.kwx .kwx-sym-c:hover{background:var(--accent-soft);color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.kwx-sym-foot{display:flex;align-items:center;gap:10px;min-height:34px;margin-top:6px;padding-top:6px;border-top:1px solid var(--line);font-size:11.5px;color:var(--ink-3)}
.kwx-sym-big{font:22px/1 "Segoe UI Symbol","Cambria Math",serif;color:var(--ink);min-width:24px;text-align:center}
.kwx-none{grid-column:1/-1;font-size:11.5px;color:var(--ink-2);padding:6px 4px 2px;border-top:1px solid var(--line);margin-top:4px}
.kwx-none:hover{color:var(--accent)}
.kwx-t.kwx-dd{width:auto;padding:0 4px 0 6px;gap:1px}
.kwx-menu{position:absolute;top:36px;left:0;z-index:40;min-width:200px;padding:5px;background:#fff;
 border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow-lg);animation:kwx-in .12s ease-out}
.kwx-mi{display:flex;align-items:center;gap:6px;width:100%;padding:6px 10px 6px 6px;border-radius:6px;
 font-size:12.5px;color:var(--ink);text-align:left;white-space:nowrap}
.kwx-mi:hover{background:var(--accent-soft, #eef2ff);color:var(--accent)}
.kwx-mi-ck{width:14px;display:inline-flex;justify-content:center;color:var(--accent)}
.kwx-mi-k{margin-left:auto;padding-left:16px;font-size:11px;color:var(--ink-3)}
.kwx-menu-sep{height:1px;background:var(--line);margin:4px 2px}
/* PDF preview: a viewer over the editor, pages as the PDF will have them */
.kwx-pv{position:fixed;inset:0;z-index:200;display:flex;flex-direction:column;background:#525659;outline:none;animation:kwx-in .12s ease-out}
.kwx-pv-bar{display:flex;align-items:center;gap:10px;height:50px;padding:0 14px 0 18px;background:#2f3337;color:#eef0f3;flex:none;
 box-shadow:0 1px 4px rgba(0,0,0,.35)}
.kwx-pv-name{font-weight:600;font-size:13.5px;max-width:40vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kwx-pv-meta{font-size:12px;color:#aeb4bd}
.kwx-pv-zoom{height:30px;border-radius:7px;border:1px solid #555b62;background:#3b4045;color:#eef0f3;padding:0 8px;font:inherit;font-size:12.5px}
.kwx .kwx-pv-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:7px;
 border:1px solid #555b62;color:#eef0f3;font-size:12.5px;font-weight:500}
.kwx .kwx-pv-btn:hover{background:#41464c}
.kwx .kwx-pv-btn.solid{background:var(--accent);border-color:var(--accent);color:#fff}
.kwx .kwx-pv-btn.solid:hover{background:var(--accent-2)}
.kwx .kwx-pv-btn.icon{padding:0;width:30px;justify-content:center;border-color:transparent}
.kwx-pv-body{flex:1;overflow:auto;padding:28px 16px 56px}
.kwx-pv-page{position:relative;margin:0 auto 22px;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.45);content-visibility:auto}
.kwx-pv-num{position:absolute;left:100%;bottom:0;margin-left:10px;font:11px/1 ui-monospace,"Cascadia Mono",monospace;color:#c9cdd3;white-space:nowrap}
.kwx-pv-hint{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);padding:7px 14px;border-radius:999px;
 background:rgba(30,33,36,.88);color:#dfe3e8;font-size:12px;pointer-events:none;white-space:nowrap;max-width:calc(100vw - 32px);overflow:hidden;text-overflow:ellipsis}
/* a sheet: one page of the stack seen through a page-sized window */
.kwx-sheet{position:relative;overflow:hidden;background:#fff;transform-origin:0 0}
.kwx-sheet .kwx-pages{position:absolute;left:0}
.kwx-sheet .kwx-page{box-shadow:none;border-radius:0}
.kwx-sheet .kwx-doc .kwx-pb::before,.kwx-sheet .kwx-doc .kwx-pb::after{display:none}
.kwx-sheet .kwx-fld{background:none;color:inherit;padding:0;border-radius:0;font-size:inherit}
.kwx-sheet .kwx-hf-band{border-color:transparent;background:none}
.kwx-sheet .kwx-doc:empty::before{content:none}
.kwx-sheet .kwx-ph{border-style:solid}
@media (max-width:640px){.kwx-pv-meta,.kwx-pv-hint{display:none}.kwx .kwx-pv-btn{padding:0 9px}}

/* Fill in variables before previewing */
.kwx-dlg.kwx-filldlg{width:min(520px,100%)}
.kwx-fill-sub{margin:0 0 12px;font-size:12.5px;line-height:1.5;color:var(--ink-2)}
.kwx-fill-list{display:flex;flex-direction:column;gap:10px;max-height:min(52vh,460px);overflow:auto;padding:2px}
.kwx-dlg .kwx-fill-row{display:flex;flex-direction:column;gap:4px}
.kwx-fill-name{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;font-size:12.5px;font-weight:600;color:var(--ink)}
.kwx-fill-name code{font:11px ui-monospace,"Cascadia Mono",Consolas,monospace;font-weight:400;color:var(--ink-3)}
.kwx-fill-name em{font-style:normal;font-weight:400;font-size:11px;color:var(--ink-3)}
.kwx-fill-row input{height:32px;border:1px solid var(--line-2);border-radius:7px;padding:0 9px;font:inherit;font-size:13px;color:var(--ink);background:#fff}
.kwx-fill-row input:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-pv-filled{padding:2px 8px;border-radius:999px;background:rgba(46,158,91,.18);color:#bfe9cf;font-size:11.5px;font-weight:600;white-space:nowrap}
@media (max-width:640px){.kwx-pv-filled{display:none}}
.kwx-linkbtn{border:0;background:none;padding:0;font:inherit;color:var(--accent);font-weight:600;cursor:pointer}
.kwx-linkbtn:hover{text-decoration:underline}
.kwx-menu-sep{height:1px;margin:4px 2px;background:var(--line)}
/* Generate from data */
.kwx-dlg.kwx-gen{width:min(820px,100%);display:flex;flex-direction:column}
.kwx-gen h3{display:flex;align-items:center;gap:8px}
.kwx-gen .kwx-dlg-body{flex:1;min-height:0;overflow:auto;padding-bottom:10px}
.kwx-gen code{font:11px ui-monospace,"Cascadia Mono",Consolas,monospace}
.kwx-gen-steps{display:flex;gap:4px;margin:0;padding:10px 18px 0;list-style:none}
.kwx-gen-steps button{display:inline-flex;align-items:center;gap:7px;height:30px;padding:0 12px 0 6px;border:0;border-radius:999px;background:none;
 font:inherit;font-size:12.5px;font-weight:600;color:var(--ink-2);cursor:pointer}
.kwx-gen-steps button:hover:not(:disabled){background:var(--chrome)}
.kwx-gen-steps button:disabled{color:var(--ink-3);cursor:default}
.kwx-gen-steps button.on{background:#eaf0fc;color:var(--accent)}
.kwx-gen-n{width:20px;height:20px;border-radius:50%;display:inline-grid;place-items:center;font-size:11px;background:var(--chrome);color:var(--ink-2)}
.kwx-gen-steps button.on .kwx-gen-n{background:var(--accent);color:#fff}
.kwx-gen-tools{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
.kwx-gen-text{display:block;width:100%;box-sizing:border-box;height:min(38vh,300px);resize:vertical;border:1px solid var(--line-2);border-radius:8px;padding:9px 10px;
 font:12px/1.5 ui-monospace,"Cascadia Mono",Consolas,monospace;color:var(--ink);background:#fff;tab-size:16;white-space:pre;overflow:auto}
.kwx-gen-text:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-gen-status{display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin:8px 0 0;font-size:12.5px;color:var(--ink-2)}
.kwx-gen-status svg{color:#2e9e5b}
.kwx-gen-status.bad{color:#a6461c}
.kwx-gen-warn{color:#a6461c}
.kwx-gen-map{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.kwx-gen-mh,.kwx-gen-mr{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr) minmax(0,1fr);gap:12px;align-items:center;padding:8px 12px}
.kwx-gen-mh{background:var(--chrome);font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-3)}
.kwx-gen-mr+.kwx-gen-mr{border-top:1px solid var(--line)}
.kwx-gen-src{display:flex;flex-direction:column;gap:6px;min-width:0}
.kwx-gen-src select,.kwx-gen-src input{width:100%;height:30px;box-sizing:border-box;border:1px solid var(--line-2);border-radius:7px;padding:0 8px;font:inherit;font-size:12.5px;color:var(--ink);background:#fff}
.kwx-gen-src select.warn{border-color:#e0b27a;background:#fffaf2}
.kwx-gen-src input:focus,.kwx-gen-src select:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-gen-sample{font-size:12.5px;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kwx-gen-sample.empty{color:var(--ink-3);font-style:italic}
.kwx-gen-table{max-height:min(46vh,380px);overflow:auto;border:1px solid var(--line);border-radius:8px}
.kwx-gen-table table{border-collapse:collapse;width:100%;font-size:12.5px}
.kwx-gen-table th{position:sticky;top:0;z-index:1;background:var(--chrome);text-align:left;font-weight:600;font-size:11.5px;color:var(--ink-2);
 padding:7px 10px;white-space:nowrap;border-bottom:1px solid var(--line)}
.kwx-gen-table td{padding:5px 10px;border-top:1px solid var(--line);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
.kwx-gen-table tbody tr:first-child td{border-top:0}
.kwx-gen-table td.n{color:var(--ink-3);width:1%}
.kwx-gen-table td.miss{color:#a6461c;font:11px ui-monospace,"Cascadia Mono",Consolas,monospace;background:#fff7ed}
.kwx-gen-table td.act{width:1%;padding:2px 6px}
.kwx-gen-table tr.incomplete td.n{color:#a6461c;font-weight:600}
.kwx-gen-file{display:flex;align-items:center;gap:10px;padding:14px;border:1px solid var(--line-2);border-radius:8px;background:var(--chrome)}
.kwx-gen-file svg{color:#1d7044;flex:none}
.kwx-gen-fname{font-weight:600;font-size:13px;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.kwx-gen-sheetname{margin-left:auto;font-size:12.5px;color:var(--ink-2)}
.kwx-dlg label.kwx-gen-sheet{margin-left:auto;flex-direction:row;align-items:center;gap:8px;font-size:12.5px;color:var(--ink-2)}
.kwx-gen-sheet select{min-width:140px}
.kwx-gen-error{margin:0 0 10px;padding:9px 12px;border-radius:8px;background:#fdf0ef;border:1px solid #f6d3cf;color:#8f2a22;font-size:12.5px}
.kwx-gen-out{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px}
.kwx-dlg .kwx-gen-out label{flex-direction:row;align-items:flex-start;gap:10px;padding:11px 12px;border:1px solid var(--line-2);border-radius:9px;cursor:pointer;background:#fff}
.kwx-dlg .kwx-gen-out label.on{border-color:var(--accent);background:var(--accent-soft);box-shadow:0 0 0 1px var(--accent) inset}
.kwx-dlg .kwx-gen-out label[aria-disabled="true"]{opacity:.6;cursor:default}
.kwx-gen-out input{margin:2px 0 0;accent-color:var(--accent)}
.kwx-gen-out svg{flex:none;color:var(--ink-2);margin-top:1px}
.kwx-gen-out span{display:flex;flex-direction:column;gap:2px;min-width:0}
.kwx-gen-out b{font-size:13px;color:var(--ink)}
.kwx-gen-out em{font-style:normal;font-size:12px;color:var(--ink-2)}
.kwx-gen-names{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:6px 10px;margin-bottom:12px}
.kwx-gen-names label{font-size:12.5px;font-weight:600;color:var(--ink-2)}
.kwx-gen-names input{height:30px;border:1px solid var(--line-2);border-radius:7px;padding:0 9px;font:12.5px ui-monospace,"Cascadia Mono",Consolas,monospace;color:var(--ink)}
.kwx-gen-names input:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-gen-hint{grid-column:2;font-size:12px;color:var(--ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kwx-dlg label.kwx-gen-docx{grid-column:2;display:flex;flex-direction:row;justify-content:flex-start;align-items:center;gap:7px;font-size:12.5px;font-weight:400;color:var(--ink-2);cursor:pointer;margin-top:4px}.kwx-dlg label.kwx-gen-docx input{margin:0;width:auto;height:auto}
.kwx-gen-hint b{color:var(--ink-2);font-weight:600}
p.kwx-gen-hint{margin:0 0 6px}
@media (max-width:640px){.kwx-gen-out{grid-template-columns:1fr}.kwx-gen-names{grid-template-columns:1fr}.kwx-gen-hint{grid-column:1}}
.kwx-gen-run{z-index:160}
.kwx-dlg.kwx-gen-sent{width:min(440px,100%);text-align:center}
.kwx-gen-sent .kwx-dlg-body{padding:22px 24px 12px}
.kwx-gen-sent-ico{width:40px;height:40px;margin:0 auto 10px;border-radius:50%;display:grid;place-items:center;background:#e7f6ee;color:#1d7044}
.kwx-gen-sent h4{margin:0 0 6px;font-size:15px;font-weight:650;color:var(--ink)}
.kwx-gen-sent p{margin:0;font-size:13px;line-height:1.55;color:var(--ink-2)}
.kwx-gen-sent .kwx-dlg-foot{justify-content:center}
a.kwx-btn{text-decoration:none}
.kwx-gen-runt{margin:2px 0 10px;font-size:13px;color:var(--ink)}
.kwx-gen-bar{height:6px;border-radius:999px;background:var(--chrome);overflow:hidden;margin-bottom:8px}
.kwx-gen-bar span{display:block;height:100%;background:var(--accent);transition:width .15s}
.kwx .kwx-btn.kwx-var-gen{width:100%;justify-content:center;margin:2px 0 8px}
.kwx-pv-jump{max-width:220px}
@media (max-width:640px){.kwx-gen-mh{display:none}.kwx-gen-mr{grid-template-columns:1fr;gap:6px}.kwx-pv-jump{display:none}}
/* Paragraph dialog */
.kwx-scrim{position:fixed;inset:0;z-index:150;display:grid;place-items:center;background:rgba(16,24,40,.32);padding:16px;animation:kwx-in .12s ease-out}
.kwx-dlg{width:min(460px,100%);max-height:calc(100vh - 32px);overflow:auto;background:#fff;border-radius:12px;box-shadow:var(--shadow-lg);border:1px solid var(--line)}
.kwx-dlg h3{margin:0;padding:14px 18px 10px;font-size:14px;font-weight:600;border-bottom:1px solid var(--line)}
.kwx-dlg-body{padding:12px 18px 4px}
.kwx-dlg fieldset{border:0;margin:0 0 12px;padding:0}
.kwx-dlg legend{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3);margin-bottom:6px}
.kwx-dlg-row{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px}
.kwx-dlg label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink-2)}
.kwx-dlg input[type=number],.kwx-dlg select{height:30px;border:1px solid var(--line-2);border-radius:7px;padding:0 8px;font:inherit;font-size:12.5px;color:var(--ink);background:#fff}
.kwx-dlg input:disabled{background:var(--chrome);color:var(--ink-3)}
.kwx-dlg-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 18px 14px;border-top:1px solid var(--line)}
/* Format Painter: a brush cursor while it is loaded */
.kwx-doc.kwx-painting{cursor:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 24 24' fill='none' stroke='%231a1d21' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z'/%3E%3Cpath d='M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7'/%3E%3C/svg%3E") 3 20, copy}
/* Table of contents: a live block, rebuilt from the headings */
.kwx-doc .kwx-toc{margin:0 0 12pt;padding:6px 0;border-top:1px solid #e3e6ea;border-bottom:1px solid #e3e6ea;cursor:default;user-select:none}
.kwx-doc .kwx-toc p{margin:0 0 5pt;line-height:1.25}
.kwx-doc .kwx-toc .kwx-toc-h{font-size:16pt;color:#1f4e79;margin:2pt 0 8pt}
.kwx-doc .kwx-toc-e{display:flex;align-items:baseline;gap:4px;cursor:pointer;border-radius:3px}
.kwx-doc .kwx-toc-e:hover .t{color:var(--accent, #2563eb);text-decoration:underline}
.kwx-doc .kwx-toc-e .t{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kwx-doc .kwx-toc-e::after{content:"";order:1;flex:1;border-bottom:1.5px dotted #9aa3ad;transform:translateY(-3px);min-width:12px}
.kwx-doc .kwx-toc-e .pg{order:2;flex:none}
.kwx-doc .kwx-toc-e.l2{padding-left:11pt}
.kwx-doc .kwx-toc-e.l3{padding-left:22pt}
.kwx-doc .kwx-toc-e.l4{padding-left:33pt}
.kwx-doc .kwx-toc-e.l5{padding-left:44pt}
.kwx-doc .kwx-toc-e.l6{padding-left:55pt}
.kwx-doc .kwx-toc-none{color:#8a929b;font-style:italic}

/* body */
.kwx-body{display:flex;flex:1;min-height:0;border-top:1px solid var(--line)}

/* rail */
.kwx-rail{width:236px;flex:none;background:var(--panel);border-right:1px solid var(--line);
 display:flex;flex-direction:column;overflow:hidden}
.kwx-rail-h{display:flex;align-items:center;justify-content:space-between;padding:14px 14px 8px}
.kwx-outline{flex:1;overflow:auto;padding:0 8px 12px}
.kwx-o{display:block;width:100%;text-align:left;padding:6px 8px;border-radius:6px;font-size:12.5px;
 color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.35;transition:.1s}
.kwx-o:hover{background:var(--accent-soft);color:var(--accent)}
.kwx-o.h1{font-weight:650;color:var(--ink);font-size:13px}
.kwx-o.h2{padding-left:18px}
.kwx-o.h3{padding-left:30px}
.kwx-o.h4,.kwx-o.h5,.kwx-o.h6{padding-left:40px;font-size:12px}
.kwx-empty{margin:4px 6px;padding:14px 12px;font-size:12px;color:var(--ink-3);line-height:1.5;
 border:1px dashed var(--line-2);border-radius:8px;text-align:center}
/* side panel: Outline | Variables */
.kwx-rail-tabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--hover)}
.kwx .kwx-rail-tabs button{height:24px;padding:0 10px;border-radius:6px;font-size:11.5px;font-weight:600;color:var(--ink-2)}
.kwx .kwx-rail-tabs button.on{background:#fff;color:var(--ink);box-shadow:0 1px 2px rgba(16,24,40,.12)}
.kwx-vars{flex:1;min-height:0;display:flex;flex-direction:column;gap:8px;padding:2px 10px 12px}
.kwx-var-in{width:100%;height:30px;padding:0 9px;border:1px solid var(--line-2);border-radius:7px;background:#fff;
 font:inherit;font-size:12.5px;color:var(--ink)}
.kwx-var-in:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-var-in[aria-invalid="true"]{border-color:#d0463b}
.kwx-var-hint{margin:0;font-size:11.5px;line-height:1.4;color:var(--ink-3)}
.kwx-var-list{flex:1;min-height:0;overflow:auto;margin:0 -4px;padding:0 4px}
.kwx-var-group{margin-bottom:8px}
.kwx-var-gh{display:block;margin:6px 2px 4px;font-size:10px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3)}
.kwx-var-row{display:flex;align-items:center;gap:2px;border-radius:7px}
.kwx-var-row:hover{background:var(--hover)}
.kwx .kwx-var-item{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:6px;row-gap:1px;
 align-items:center;padding:5px 8px;border-radius:7px;text-align:left}
.kwx .kwx-var-item:hover .kwx-var-tok{color:var(--accent)}
.kwx-var-name{grid-column:1;min-width:0;font-size:12.5px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kwx-var-tok{grid-column:1;grid-row:2;min-width:0;font:10.5px ui-monospace,"Cascadia Mono",Consolas,monospace;color:var(--ink-3);
 white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kwx-var-n{grid-column:2;grid-row:1 / span 2;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--accent-soft);color:var(--accent);
 font-size:10.5px;font-weight:700;display:inline-flex;align-items:center;justify-content:center}
.kwx .kwx-var-x{flex:none;width:24px;height:24px;border-radius:6px;color:var(--ink-3);display:inline-flex;align-items:center;justify-content:center;opacity:0}
.kwx-var-row:hover .kwx-var-x,.kwx .kwx-var-x:focus-visible{opacity:1}
.kwx .kwx-var-x:hover{color:#c0392b;background:#fdecea}
.kwx-var-add{border-top:1px solid var(--line);padding-top:6px}
.kwx-var-addrow{display:flex;gap:6px}
.kwx-var-addrow .kwx-var-in{flex:1;min-width:0}
.kwx .kwx-btn.kwx-var-addbtn{height:30px;padding:0 12px}
.kwx-var-err{margin:5px 2px 0;font-size:11.5px;color:#b3362c}
/* template variables tinted on screen by the CSS Custom Highlight API; nothing is added to the document */
::highlight(kwx-var){background-color:rgba(47,95,208,.16)}
.kwx-setup{border-top:1px solid var(--line);padding:14px;display:flex;flex-direction:column;gap:9px;
 background:linear-gradient(180deg,#fafbfc,#fff);overflow:auto;max-height:60%}
.kwx-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.kwx-row span{font-size:12px;color:var(--ink-2)}
.kwx-mini{height:28px;font-size:12px;border:1px solid var(--line-2);border-radius:6px;
 background:#fff;padding:0 6px;outline:none;color:var(--ink);cursor:pointer;transition:.1s}
.kwx-mini:hover{border-color:#c2c7d1}
.kwx-mini:focus{border-color:var(--accent);box-shadow:var(--ring)}
.kwx input[type=checkbox]{accent-color:var(--accent);width:15px;height:15px;cursor:pointer}

/* desk */
.kwx-desk{flex:1;min-width:0;overflow:auto;background:var(--desk);position:relative}
.kwx-desk.drop::after{content:"Drop to open";position:absolute;inset:12px;z-index:60;
 display:flex;align-items:center;justify-content:center;border:2px dashed var(--accent);
 border-radius:14px;color:var(--accent);font-size:15px;font-weight:650;letter-spacing:.02em;
 background:rgba(234,240,252,.85);backdrop-filter:blur(2px)}

/* ── ruler: the instrument. Ticks are real inches; the handles really move the column. */
.kwx-hr{position:sticky;top:0;z-index:30;background:rgba(236,238,242,.92);backdrop-filter:blur(6px);
 border-bottom:1px solid var(--line-2);padding:7px 0 0;display:flex;justify-content:center}
.kwx-hr-in{position:relative;height:22px;border-radius:3px 3px 0 0;
 background:#dfe2e8;cursor:default;user-select:none}
.kwx-hr-col{position:absolute;top:0;bottom:0;background:#fff;
 border-left:1px solid #b8bfcb;border-right:1px solid #b8bfcb}
.kwx-tick{position:absolute;bottom:0;width:1px;background:#a2a9b5}
.kwx-tick.maj{height:9px;background:#6f7684}
.kwx-tick.mid{height:6px}
.kwx-tick.min{height:3px}
.kwx-num{position:absolute;top:2px;transform:translateX(-50%);font:9px/1 ui-monospace,"Cascadia Mono",monospace;
 color:#6f7684;letter-spacing:.04em}
.kwx-h{position:absolute;top:-5px;width:12px;height:10px;cursor:ew-resize;z-index:4;
 background:var(--accent);border:1px solid var(--accent-2);border-radius:3px 3px 1px 1px;
 box-shadow:0 1px 3px rgba(47,95,208,.4);transition:transform .1s}
.kwx-h:hover,.kwx-h.grab{background:#4a7bea}
.kwx-h.l{transform:translateX(-100%)}
.kwx-hv{position:sticky;left:0;z-index:25;width:20px;flex:none;background:#dfe2e8;border-radius:3px 0 0 3px;
 border-right:1px solid var(--line-2)}
.kwx-vtick{position:absolute;right:0;height:1px;background:#a2a9b5}
.kwx-vtick.maj{width:9px;background:#6f7684}
.kwx-vtick.min{width:4px}
.kwx-vnum{position:absolute;right:11px;transform:translateY(-50%);font:8.5px/1 ui-monospace,"Cascadia Mono",monospace;
 color:#6f7684}

/* ── the page stack ── */
.kwx-stack{display:flex;justify-content:center;padding:26px 24px 72px;min-width:min-content}
.kwx-zoom{transform-origin:top center}
.kwx-pages{position:relative}

/* real, separate sheets — drawn behind the text layer */
.kwx-page{position:absolute;left:0;background:var(--paper);border-radius:2px;
 box-shadow:0 0 0 1px rgba(16,24,40,.05),0 1px 3px rgba(16,24,40,.10),0 10px 30px -8px rgba(16,24,40,.18)}
.kwx-guide{position:absolute;border:1px dashed var(--guide);opacity:.6;pointer-events:none}
/* page border: drawn on the sheet, under the text layer */
.kwx-pgb{position:absolute;pointer-events:none;z-index:1;box-sizing:border-box}
.kwx-color{width:34px;height:22px;padding:0 2px;border:1px solid var(--line-2);border-radius:5px;background:#fff;cursor:pointer}
.kwx-pn{position:absolute;right:0;bottom:-19px;font:9.5px/1 ui-monospace,"Cascadia Mono",monospace;
 letter-spacing:.1em;color:#8a909c}
.kwx-gap{position:absolute;left:-26px;right:-26px;pointer-events:none}
.kwx-gap::before{content:none}

/* the single editable layer, floating over the sheets */
.kwx-doc{position:relative;z-index:2;outline:none;
 font-family:Calibri,Carlito,"Segoe UI",sans-serif;font-size:11pt;line-height:1.15;
 color:#1a1d21;word-wrap:break-word}
.kwx-doc:empty::before{content:"Start typing, or drop a .docx onto the page";color:#a8adb5}
.kwx-doc h1{font-size:28pt;font-weight:700;margin:16pt 0 8pt;line-height:1.15;color:#1a1d21}
.kwx-doc h2{font-size:20pt;font-weight:700;margin:14pt 0 7pt;line-height:1.15;color:#1a1d21}
.kwx-doc h3{font-size:16pt;font-weight:700;margin:12pt 0 6pt;color:#2a2f36}
.kwx-doc h4{font-size:14pt;font-weight:700;margin:10pt 0 5pt;color:#2a2f36}
.kwx-doc h5{font-size:12pt;font-weight:700;margin:9pt 0 4pt;color:#3a4149}
.kwx-doc h6{font-size:11pt;font-weight:700;margin:8pt 0 4pt;color:#3a4149}
.kwx-doc p{margin:0 0 8pt}
.kwx-doc ul,.kwx-doc ol{margin:0 0 8pt;padding-left:36pt}
.kwx-doc li{margin:0 0 3pt}
.kwx-doc blockquote{margin:6pt 0 6pt 36pt;padding-left:12pt;border-left:3px solid #c8ced4;
 color:#44505c;font-style:italic}
.kwx-doc pre{background:#f3f4f6;padding:8pt 10pt;margin:0 0 8pt;
 font:9pt/1.4 Consolas,"Courier New",monospace;white-space:pre-wrap}
.kwx-doc code{font-family:Consolas,"Courier New",monospace;font-size:.92em}
:is(.kwx-doc,.kwx-hfw) table{border-collapse:collapse;width:100%;margin:0 0 8pt}
:is(.kwx-doc,.kwx-hfw) td,:is(.kwx-doc,.kwx-hfw) th{border:1px solid #9aa3ad;padding:4px 7px;vertical-align:middle;min-width:24px}
:is(.kwx-doc,.kwx-hfw) th{background:#eef1f4;font-weight:700;text-align:left}
:is(.kwx-doc,.kwx-hfw) table.kwx-no-border,:is(.kwx-doc,.kwx-hfw) table.kwx-no-border td,:is(.kwx-doc,.kwx-hfw) table.kwx-no-border th{border:none}
.kwx-doc hr{border:0;border-top:1px solid #bfbfbf;margin:6pt 0}
.kwx-doc a{color:#0563c1;text-decoration:underline}
.kwx-doc img{max-width:100%;height:auto}
.kwx-doc{isolation:isolate} /* behind-text pictures (z-index:-1) stay above the page sheet */
/* Blocks imported from Word carry their own spacing/size inline (see
   applyParaStyle) — neutralise the editor's defaults so Word's numbers win. */
:is(.kwx-doc,.kwx-hfw) .kwx-w{margin-top:0}
.kwx-doc h1.kwx-w,.kwx-doc h2.kwx-w,.kwx-doc h3.kwx-w,.kwx-doc h4.kwx-w,.kwx-doc h5.kwx-w,.kwx-doc h6.kwx-w{font-weight:400}
.kwx-doc ul.kwx-w,.kwx-doc ol.kwx-w{margin:0}
:is(.kwx-doc,.kwx-hfw) table.kwx-w{margin:0}
:is(.kwx-doc,.kwx-hfw) table.kwx-w td,:is(.kwx-doc,.kwx-hfw) table.kwx-w th{padding:0 7px;font-weight:inherit;background-clip:padding-box}
:is(.kwx-doc,.kwx-hfw) table.kwx-w th{background:transparent}
:is(.kwx-doc,.kwx-hfw) table.kwx-w:not(.kwx-no-border) td,:is(.kwx-doc,.kwx-hfw) table.kwx-w:not(.kwx-no-border) th{border-color:var(--kwx-bc,#9aa3ad);border-width:var(--kwx-bw,1px)}/* Word doesn't kern or ligate unless the file says so; browsers do by default,
   which makes text narrower and moves line breaks. Repeated spaces are
   significant in Word (people align with them), so keep them. */
:is(.kwx-doc,.kwx-hfw) .kwx-w{font-kerning:none;font-variant-ligatures:none;white-space:pre-wrap}
:is(.kwx-doc,.kwx-hfw) .kwx-tab{display:inline-block;width:48px;white-space:pre;text-indent:0;vertical-align:baseline}
:is(.kwx-doc,.kwx-hfw) .kwx-tabext{margin-right:var(--kwx-ext)!important}
:is(.kwx-doc,.kwx-hfw) .kwx-mk{padding-left:.1px}
:is(.kwx-doc,.kwx-hfw) li[data-mk]{list-style:none;position:relative}
:is(.kwx-doc,.kwx-hfw) li[data-mk]::before{content:attr(data-mk);position:absolute;left:var(--kwx-mko,-24px);white-space:pre;text-indent:0;text-align:left}
:is(.kwx-doc,.kwx-hfw) .kwx-tab.dot{background:radial-gradient(circle,currentColor .7px,transparent 1px) 0 calc(100% - .28em)/4px 4px repeat-x}
:is(.kwx-doc,.kwx-hfw) .kwx-tab.middleDot{background:radial-gradient(circle,currentColor .7px,transparent 1px) 0 55%/4px 4px repeat-x}
:is(.kwx-doc,.kwx-hfw) .kwx-tab.hyphen{background:linear-gradient(90deg,currentColor 50%,transparent 0) 0 55%/6px 1px repeat-x}
:is(.kwx-doc,.kwx-hfw) .kwx-tab.underscore,:is(.kwx-doc,.kwx-hfw) .kwx-tab.heavy{box-shadow:inset 0 -1px currentColor}
.kwx-doc mark{background:#fff176}
.kwx-doc mark.kwx-hit{background:#ffe08a;box-shadow:0 0 0 1px #d99a1e}
.kwx-doc mark.kwx-hit.cur{background:#2f5fd0;color:#fff;box-shadow:0 0 0 2px #2f5fd0}

/* ── the page break: a real object in the flow ── */
.kwx-doc .kwx-pb{position:relative;height:0;margin:0;padding:0;border:0;
 display:flex;align-items:center;justify-content:center;user-select:none;cursor:pointer}
.kwx-doc .kwx-pb::before{content:"";position:absolute;left:0;right:0;top:50%;
 border-top:1px dashed #9fb0c0}
.kwx-doc .kwx-pb::after{content:"PAGE BREAK";position:relative;z-index:1;
 background:var(--paper);padding:0 8px;font:8.5px/1 ui-monospace,monospace;
 letter-spacing:.14em;color:#8fa0b0}
.kwx-doc .kwx-pb:hover::after{color:var(--accent)}
.kwx-doc .kwx-pb.sel::before{border-top-color:var(--accent)}
.kwx-doc .kwx-pb.sel::after{color:#fff;background:var(--accent);border-radius:2px}

/* ── headers & footers ── */
.kwx-hf-measure{position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none}
.kwx-hf-band{position:absolute;z-index:3;min-height:1.4em;border:1px dashed transparent;
 border-radius:2px;cursor:text;padding:1px 2px}
.kwx-hf-band:hover{border-color:var(--guide)}
.kwx-hf-band.active{border-color:var(--accent);background:rgba(47,95,208,.04)}
.kwx-hf-label{position:absolute;top:-14px;left:2px;font:8.5px/1 ui-monospace,monospace;
 letter-spacing:.1em;text-transform:uppercase;color:var(--guide);opacity:0;pointer-events:none}
.kwx-hf-band:hover .kwx-hf-label{opacity:.8}
.kwx-hf{display:flex;align-items:center;gap:8px;
 font-family:Calibri,Carlito,"Segoe UI",sans-serif;font-size:11pt;line-height:1.15;
 color:#1a1d21;min-height:1.3em}
.kwx-hf .z{flex:1;outline:none;min-width:0}
.kwx-hf .z.l{text-align:left}
.kwx-hf .z.c{text-align:center}
.kwx-hf .z.r{text-align:right}
.kwx-hf-edit,.kwx-hf-prev{outline:none}

/* ── pictures: selection frame, handles, toolbar; placeholders ── */
.kwx-doc img,.kwx-hf-edit img{cursor:pointer}
.kwx-pic{position:absolute;z-index:30;border:1.5px solid var(--accent);pointer-events:none;box-sizing:border-box}
.kwx-pic-h{position:absolute;width:10px;height:10px;background:#fff;border:1.5px solid var(--accent);border-radius:2px;pointer-events:auto;touch-action:none}
.kwx-pic-h.nw{left:-6px;top:-6px;cursor:nwse-resize}.kwx-pic-h.se{right:-6px;bottom:-6px;cursor:nwse-resize}
.kwx-pic-h.ne{right:-6px;top:-6px;cursor:nesw-resize}.kwx-pic-h.sw{left:-6px;bottom:-6px;cursor:nesw-resize}
.kwx-pic-size{position:absolute;right:4px;bottom:4px;font:600 10px/1 ui-monospace,monospace;color:#fff;
 background:rgba(20,22,26,.66);padding:2px 4px;border-radius:3px}
.kwx-pic-bar{position:absolute;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:1px;pointer-events:auto;
 background:#fff;border:1px solid var(--line-2);border-radius:7px;box-shadow:var(--shadow-lg,0 6px 18px rgba(20,22,26,.18));
 padding:3px;white-space:nowrap}
.kwx-pic-bar button{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:26px;height:26px;padding:0 5px;
 border-radius:5px;color:var(--ink-2);font:600 11px/1 inherit}
.kwx-pic-bar button:hover{background:var(--hover,#eef2fb);color:var(--accent)}
.kwx-pic-bar button.on{background:var(--accent-soft);color:var(--accent)}
.kwx-pic-bar .kwx-pic-add{background:var(--accent);color:#fff;padding:0 9px}
.kwx-pic-bar .kwx-pic-add:hover{background:var(--accent);color:#fff;filter:brightness(1.08)}
.kwx-ph{display:inline-flex;align-items:center;justify-content:center;vertical-align:bottom;box-sizing:border-box;
 max-width:100%;border:1.5px dashed #9aa3ad;border-radius:4px;background:#f3f5f8;color:#6b7480;cursor:pointer;
 font:500 12px/1.3 "Segoe UI",system-ui,sans-serif;text-align:center;overflow:hidden;user-select:none}
.kwx-ph:hover{border-color:var(--accent);color:var(--accent)}
.kwx-ph-in{padding:8px;pointer-events:none}
.kwx-ph-in::before{content:"";display:block;width:28px;height:22px;margin:0 auto 6px;border:2px solid currentColor;border-radius:3px;
 background:radial-gradient(circle at 70% 32%,currentColor 2.5px,transparent 3px),linear-gradient(135deg,transparent 55%,currentColor 56%,currentColor 62%,transparent 63%)}
.kwx-hft{border-collapse:collapse;width:100%;margin:2px 0;table-layout:fixed;
 font-family:Calibri,Carlito,"Segoe UI",sans-serif;font-size:11pt;line-height:1.15;color:#1a1d21}
.kwx-hft td,.kwx-hft th{border:1px solid #9aa3ad;padding:2px 6px;vertical-align:middle;min-width:20px}
.kwx-hft.kwx-no-border td,.kwx-hft.kwx-no-border th{border:none}
.kwx-hft p,.kwx-hft h1,.kwx-hft h2,.kwx-hft h3,.kwx-hft h4{margin:0}
/* Field results imported from Word read as plain text in the page view — the chip look is for editing. */
.kwx-hf-prev .kwx-fld,.kwx-hf-measure .kwx-fld{background:none;color:inherit;padding:0;font-size:inherit;border-radius:0}
.kwx-hf-edit .kwx-w,.kwx-hf-prev .kwx-w,.kwx-hf-measure .kwx-w{white-space:pre-wrap}
.kwx-hf-edit>p,.kwx-hf-prev>p,.kwx-hf-measure>p{margin:0;min-height:1.15em;
 font-family:Calibri,Carlito,"Segoe UI",sans-serif;font-size:11pt;line-height:1.15;color:#1a1d21}
.kwx-hf-prev{pointer-events:none}
.kwx-fld{background:var(--accent-soft);color:var(--accent);border-radius:2px;
 padding:0 3px;font-size:.92em;white-space:nowrap}
.kwx-hf-tools{position:absolute;left:0;display:flex;align-items:center;gap:2px;z-index:20;
 background:#fff;border:1px solid var(--line-2);border-radius:5px;
 box-shadow:0 4px 14px rgba(20,22,26,.18);padding:2px;margin:4px 0;white-space:nowrap}
.kwx-hf-tools button{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;
 border-radius:3px;color:var(--ink-2)}
.kwx-hf-tools button:hover{background:var(--accent-soft);color:var(--accent)}

/* find */
.kwx-find{width:280px;flex:none;background:var(--panel);border-left:1px solid var(--line);
 display:flex;flex-direction:column;gap:10px;padding:14px;animation:kwx-in .14s ease-out}
.kwx-in{width:100%;height:34px;border:1px solid var(--line-2);border-radius:8px;padding:0 10px;
 font-size:13px;outline:none;background:#fff;color:var(--ink);transition:.1s}
.kwx-in:focus{border-color:var(--accent);box-shadow:var(--ring)}
.kwx-hint{font-size:11.5px;color:var(--ink-3);line-height:1.5}

/* table tools */
.kwx-tt{display:flex;align-items:center;gap:4px;padding:5px 8px;margin:0 12px 8px;background:var(--accent-soft);
 border:1px solid #d3dff8;border-radius:10px;flex:none;animation:kwx-in .12s ease-out}
.kwx-tt .kwx-micro{margin:0 8px 0 4px;color:var(--accent)}
.kwx-tb{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:7px;
 font-size:12px;font-weight:500;color:var(--accent);border:1px solid transparent;transition:.1s}
.kwx-tb:hover{background:#fff;border-color:#c3d3f5}
.kwx-tb.warn{color:#c0392b;margin-left:auto}
.kwx-tt{flex-wrap:wrap}
.kwx-tt-sep{width:1px;height:18px;background:#c3d3f5;margin:0 4px}
.kwx-tt-hint{margin-left:auto;font-size:11px;color:var(--ink-3);padding-right:4px}
.kwx-tt-w{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--ink-2)}
.kwx-tt-w input{width:58px;height:24px;border:1px solid #c3d3f5;border-radius:6px;padding:0 6px;font:12px ui-sans-serif,system-ui,sans-serif;color:var(--ink);background:#fff}
.kwx-tt-w input:focus{outline:none;border-color:var(--accent);box-shadow:var(--ring)}
.kwx-tb.warn:hover{background:#fdecea;border-color:#f3c2bc}

/* status */
.kwx-status{display:flex;align-items:center;gap:16px;height:30px;padding:0 14px;flex:none;
 background:var(--panel);border-top:1px solid var(--line);font-size:11.5px;color:var(--ink-3)}
.kwx-status b{font-weight:650;color:var(--ink-2);font-variant-numeric:tabular-nums}
.kwx-err{color:#c0392b}

@media (prefers-reduced-motion:reduce){.kwx *{transition:none!important}}
`;

/* ══════════════════════════════════════════════════════════════════════
   PART 4 — THE EDITOR
   ══════════════════════════════════════════════════════════════════════ */

const FONTS = [
  ["Calibri", 'Calibri, Carlito, "Segoe UI", sans-serif'],
  ["Cambria", "Cambria, Caladea, Georgia, serif"],
  ["Arial", 'Arial, "Liberation Sans", Helvetica, sans-serif'],
  ["Times New Roman", '"Times New Roman", "Liberation Serif", Times, serif'],
  ["Georgia", "Georgia, serif"],
  ["Garamond", 'Garamond, "EB Garamond", serif'],
  ["Verdana", "Verdana, Geneva, sans-serif"],
  ["Courier New", '"Courier New", monospace'],
  ["Consolas", 'Consolas, "Courier New", monospace'],
];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const BLOCKS = [
  ["p", "Normal text"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"],
  ["h4", "Heading 4"], ["blockquote", "Quote"], ["pre", "Code block"],
];
const INK = ["#1a1d21", "#44505c", "#8b9099", "#c0392b", "#a3322a", "#b45309", "#1e7d5a", "#17547f",
             "#0563c1", "#6b3fa0", "#b03060", "#2a7f62", "#7d5a1e", "#3a4149", "#0f766e", "#000000"];
const HILITE = ["#fff176", "#ffe08a", "#c8f0d0", "#c6e6f5", "#f5c6d8", "#e0d4f5", "#ffd9b3", "#e6e6e6"];
/* Cell shading: Word-like light tints, then stronger fills. */
const SHADES = ["#f2f2f2", "#d9d9d9", "#deeaf6", "#e2efd9", "#fff2cc", "#fbe4d5", "#ededed", "#dbe5f1",
                "#bfbfbf", "#9cc2e5", "#a8d08d", "#ffd966", "#f4b083", "#1f4e79", "#385623", "#262626"];

/* Header/footer content model: a fixed 3-zone flex row (left/centre/right),
   matching Word's own tab-stop convention. <br> seeds each empty zone so the
   caret has somewhere to land — same trick as the empty-paragraph seed below. */
const HF_SEED = () =>
  `<div class="kwx-hf"><span class="z l"><br></span><span class="z c"><br></span><span class="z r"><br></span></div>`;

const fmtDate = (d) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

/* Field chips store a marker only; the visible text is resolved fresh on
   every render/measure pass so PAGE/NUMPAGES stay live as pages change. */
function resolveFields(root, ctx) {
  root.querySelectorAll("[data-fld]").forEach((el) => {
    const f = el.getAttribute("data-fld");
    el.textContent =
      f === "PAGE" ? String(ctx.page) :
      f === "NUMPAGES" ? String(ctx.total) :
      f === "DATE" ? ctx.date :
      f === "FILENAME" ? ctx.filename : el.textContent;
  });
}

/* Is a font really installed? Render a probe string in "<font>, monospace"
   and "<font>, serif": if both still differ from the bare generics, the
   named font won. (document.fonts.check() reports true for unknown fonts.) */
const BUNDLED = new Set(["carlito", "caladea", "aptos fallback", "aptos display fallback"]);
function fontInstalled(name) {
  try {
    const c = (fontInstalled.c ||= document.createElement("canvas").getContext("2d"));
    const probe = "mmmmmmmmmlliWWQ@#0123456789";
    const w = (f) => { c.font = `72px ${f}`; return c.measureText(probe).width; };
    return ["monospace", "serif"].some((g) => w(`"${name}", ${g}`) !== w(g));
  } catch { return true; }
}
function missingFonts(root) {
  const names = new Set();
  root.querySelectorAll("[style*='font-family']").forEach((el) => {
    const first = (el.style.fontFamily.split(",")[0] || "").replace(/["']/g, "").trim();
    if (first) names.add(first);
  });
  return [...names].filter((n) => !BUNDLED.has(n.toLowerCase()) && !fontInstalled(n));
}

function renderHfPreview(html, ctx) {
  const d = document.createElement("div");
  d.innerHTML = html;
  resolveFields(d, ctx);
  return d.innerHTML;
}

/* Word always has a paragraph after a table — without one the caret can't
   get below a table that ends the document/header/cell, or sits right before
   another table or a page break. Add an empty one wherever it's missing
   (idempotent: a table followed by a paragraph is left alone). */
function ensureParaAfterTables(root) {
  if (!root) return;
  root.querySelectorAll("table").forEach((t) => {
    if (!t.parentElement || t.closest("[contenteditable='false']")) return;
    const nx = t.nextElementSibling;
    if (nx && !(nx.tagName === "TABLE" || nx.classList.contains("kwx-pb") || nx.getAttribute("contenteditable") === "false")) return;
    const p = document.createElement("p");
    p.appendChild(document.createElement("br"));
    t.after(p);
  });
}

/* A picture/placeholder must sit inside a paragraph (alignment is the
   paragraph's, and export writes paragraphs). The browser sometimes drops an
   inserted non-editable box straight into the page root — give it one. */
function wrapLoosePictures(root) {
  if (!root) return;
  Array.from(root.children).forEach((c) => {
    if (c.tagName !== "IMG" && !c.classList.contains("kwx-ph")) return;
    const p = document.createElement("p");
    c.before(p);
    p.appendChild(c);
  });
}

/* Applying a paragraph style replaces the paragraph's formatting (Word does
   the same): drop Word-import geometry and the per-run size/font/colour that
   the importer writes on every span, so the style's CSS shows. */
const PARA_PROPS = ["font-size", "font-family", "line-height", "color", "margin-top", "margin-bottom",
  "padding-top", "padding-bottom", "text-indent", "font-kerning", "font-variant-ligatures", "letter-spacing"];
const RUN_PROPS = ["font-size", "font-family", "color", "letter-spacing", "text-transform", "font-variant"];
function resetImportedFormatting(block) {
  PARA_PROPS.forEach((p) => block.style.removeProperty(p));
  ["data-sp", "data-mt", "data-kn"].forEach((a) => block.removeAttribute(a));
  block.classList.remove("kwx-w");
  if (!block.className) block.removeAttribute("class");
  block.querySelectorAll("span[style], font").forEach((s) => {
    if (s.classList.contains("kwx-tab") || s.classList.contains("kwx-mk") || s.classList.contains("kwx-fld") || s.classList.contains("kwx-shape")) return;
    if (s.tagName === "FONT") { s.replaceWith(...s.childNodes); return; }
    RUN_PROPS.forEach((p) => s.style.removeProperty(p));
    if (!s.getAttribute("style")) s.removeAttribute("style");
    if (!s.attributes.length) s.replaceWith(...s.childNodes);
  });
  if (!block.getAttribute("style")) block.removeAttribute("style");
}

const SEED = `
<h1>Word Document Editor — Architecture Brief</h1>
<p><em>Working note. The question is not whether a Word-class editor can be built, but which layer you choose to own.</em></p>
<h2>The decision</h2>
<p>Two paths, and they are not variations of each other. <strong>Embed a document engine</strong> (ONLYOFFICE, Collabora) and you inherit fidelity, pagination and track changes on day one, at the cost of running someone else's server. <strong>Build the engine</strong> and you own an internal document model, a layout pipeline and a canvas renderer — which is where roughly sixty percent of the cost lives.</p>
<blockquote>Building a full Word-like editor looks like "just a rich text editor" but is three or four hard problems stacked together.</blockquote>
<h2>Build sequence</h2>
<table>
  <thead><tr><th>Phase</th><th>Scope</th><th>Where it runs</th></tr></thead>
  <tbody>
    <tr><td>1</td><td>Document model + layout + hit testing</td><td>Browser</td></tr>
    <tr><td>2</td><td>Lists, styles, clipboard, find/replace</td><td>Browser</td></tr>
    <tr><td>3</td><td>DOCX ⇄ model conversion</td><td>Java / docx4j</td></tr>
    <tr><td>4</td><td>Tables — autofit, merges, row splitting</td><td>Browser</td></tr>
    <tr><td>5</td><td>Track changes and comments</td><td>Both</td></tr>
    <tr><td>6</td><td>Collaboration (OT or CRDT)</td><td>Server</td></tr>
  </tbody>
</table>
<h2>What this component settles</h2>
<ol>
  <li>DOCX <strong>in</strong> — real files parse and render.</li>
  <li>DOCX <strong>out</strong> — a real OOXML package, written in the browser, no server round-trip.
    <ul>
      <li>Styles, lists, tables, images, links survive.</li>
      <li>Schema-valid; opens clean in Word.</li>
    </ul>
  </li>
  <li>Print boundaries are <strong>shown</strong>, not guessed at.</li>
</ol>
<p>What it does not settle: reflow across pages, track changes. Those are Phase 4 and 5 — and they are the reason the canvas question has to be answered before, not after.</p>
<hr>
<p>Type over this. Then use <strong>Export → Word</strong> and open the result in Word.</p>
<div class="kwx-pb" contenteditable="false" data-pb="1"></div>
<h2>Page two</h2>
<p>The break above is a real object. Click it to select, press Delete to remove it, or put a new one anywhere with <strong>Ctrl+Enter</strong>. It survives export as a true Word page break — not a pile of empty paragraphs.</p>
<p>Drag the margin handles on the ruler. The column reflows, the sheets reflow with it, and the exported <code>.docx</code> carries the same margins.</p>
`;

/* Toolbar primitives live at module scope: defined inside render, they would
   remount on every keystroke and steal focus from the caret. */
const T = ({ on, title, onClick, onDoubleClick, disabled, children }) => (
  <button className={`kwx-t${on ? " on" : ""}`} title={title} onMouseDown={(e) => e.preventDefault()}
    onClick={onClick} onDoubleClick={onDoubleClick} disabled={disabled} aria-pressed={!!on} aria-label={title}>
    {children}
  </button>
);

/* ── Colour picker (Word-style) ──
   Theme colours with their lighter/darker variants, the standard row,
   recently used colours, and "More colours…" for any colour at all. */
const THEME_COLORS = [
  ["#FFFFFF", "White, Background 1"], ["#000000", "Black, Text 1"], ["#E7E6E6", "Light Gray, Background 2"],
  ["#44546A", "Blue-Gray, Text 2"], ["#4472C4", "Blue, Accent 1"], ["#ED7D31", "Orange, Accent 2"],
  ["#A5A5A5", "Gray, Accent 3"], ["#FFC000", "Gold, Accent 4"], ["#5B9BD5", "Blue, Accent 5"], ["#70AD47", "Green, Accent 6"],
];
const STANDARD_COLORS = [
  ["#C00000", "Dark Red"], ["#FF0000", "Red"], ["#FFC000", "Orange"], ["#FFFF00", "Yellow"], ["#92D050", "Light Green"],
  ["#00B050", "Green"], ["#00B0F0", "Light Blue"], ["#0070C0", "Blue"], ["#002060", "Dark Blue"], ["#7030A0", "Purple"],
];
/* Word's own highlighter pens. */
const WORD_HILITE = [
  ["#FFFF00", "Yellow"], ["#00FF00", "Bright Green"], ["#00FFFF", "Turquoise"], ["#FF00FF", "Pink"], ["#0000FF", "Blue"],
  ["#FF0000", "Red"], ["#000080", "Dark Blue"], ["#008080", "Teal"], ["#008000", "Green"], ["#800080", "Violet"],
  ["#800000", "Dark Red"], ["#808000", "Dark Yellow"], ["#808080", "Gray 50%"], ["#C0C0C0", "Gray 25%"], ["#000000", "Black"],
];
/* Toward white (t > 0) or black (t < 0) by |t|. */
const tintHex = (hex, t) => {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.round(t > 0 ? c + (255 - c) * t : c * (1 + t));
  return "#" + [n >> 16, (n >> 8) & 255, n & 255].map((c) => f(c).toString(16).padStart(2, "0")).join("").toUpperCase();
};
/* Five variants per theme colour, as Word lays them out under each column. */
const THEME_GRID = THEME_COLORS.map(([hex, name]) => {
  const steps = hex === "#FFFFFF" ? [-0.05, -0.15, -0.25, -0.35, -0.5]
    : hex === "#000000" ? [0.5, 0.35, 0.25, 0.15, 0.05]
    : hex === "#E7E6E6" ? [-0.1, -0.25, -0.5, -0.75, -0.9]
    : [0.8, 0.6, 0.4, -0.25, -0.5];
  return steps.map((t) => [tintHex(hex, t), `${name}, ${t > 0 ? "Lighter" : "Darker"} ${Math.round(Math.abs(t) * 100)}%`]);
});
const normHex = (v) => {
  let s = String(v || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split("").map((c) => c + c).join("");
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toUpperCase()}`;
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(String(v || ""));
  return m ? "#" + m.slice(1, 4).map((c) => (+c).toString(16).padStart(2, "0")).join("").toUpperCase() : null;
};
/* Recently used colours: shared by every picker, kept in this browser only. */
const RECENT_KEY = "kwx-recent-colors";
const readRecent = () => {
  try { const a = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(a) ? a.map(normHex).filter(Boolean).slice(0, 10) : []; }
  catch { return []; }
};
const pushRecent = (hex) => {
  const h = normHex(hex);
  if (!h) return;
  const next = [h, ...readRecent().filter((x) => x !== h)].slice(0, 10);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
};

const PICK_W = 248;
const Swatches = ({ id, open, setOpen, extra, onPick, onClear, clearLabel = "No colour", children, title, current, bar = true, className = "kwx-t" }) => {
  const btn = useRef(null);
  const [pos, setPos] = useState(null);
  const [more, setMore] = useState(null);   // custom colour being chosen, or null
  const isOpen = open === id;
  useLayoutEffect(() => {
    if (!isOpen || !btn.current) return;
    /* Fixed to the viewport so no panel or toolbar clips it; flips up / in when near an edge. */
    const r = btn.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - PICK_W - 8));
    const below = window.innerHeight - r.bottom;
    setPos(below < 420 && r.top > below ? { left, bottom: window.innerHeight - r.top + 6 } : { left, top: r.bottom + 6 });
  }, [isOpen]);
  useEffect(() => { if (!isOpen) setMore(null); }, [isOpen]);
  const pick = (hex) => { pushRecent(hex); onPick(hex); setOpen(null); };
  const cur = normHex(current);
  const sw = (hex, name, key) => (
    <button key={key ?? hex} type="button" className={`kwx-sw${cur && normHex(hex) === cur ? " on" : ""}`}
      style={{ background: hex }} title={name ? `${name} (${hex})` : hex} aria-label={name || hex} onClick={() => pick(hex)} />
  );
  const recent = isOpen ? readRecent() : [];
  return (
    <div className="kwx-pop">
      <button ref={btn} type="button" className={`${className}${isOpen ? " on" : ""}`} title={title} aria-label={title} aria-expanded={isOpen}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => { e.stopPropagation(); setOpen(isOpen ? null : id); }}>
        <span className="kwx-sw-ico">
          {children}
          {bar && current !== undefined && <i className="kwx-sw-bar" style={{ background: current || "transparent" }} />}
        </span>
      </button>
      {isOpen && pos && (
        <div className="kwx-picker" style={pos} role="dialog" aria-label={title}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(null); } }}
          onMouseDown={(e) => { if (!e.target.closest("input")) e.preventDefault(); }} onClick={(e) => e.stopPropagation()}>
          {onClear && (
            <button type="button" className="kwx-pk-auto" onClick={() => { onClear(); setOpen(null); }}>
              <span className="kwx-pk-none" /> {clearLabel}
            </button>
          )}
          {(extra || []).map((sec) => (
            <div key={sec.label}>
              <div className="kwx-pk-h">{sec.label}</div>
              <div className="kwx-pk-row">{sec.colors.map((c) => (Array.isArray(c) ? sw(c[0], c[1]) : sw(c)))}</div>
            </div>
          ))}
          <div className="kwx-pk-h">Theme Colors</div>
          <div className="kwx-pk-row">{THEME_COLORS.map(([h, n]) => sw(h, n))}</div>
          <div className="kwx-pk-theme">
            {[0, 1, 2, 3, 4].map((row) => THEME_GRID.map((col, ci) => sw(col[row][0], col[row][1], `${ci}-${row}`)))}
          </div>
          <div className="kwx-pk-h">Standard Colors</div>
          <div className="kwx-pk-row">{STANDARD_COLORS.map(([h, n]) => sw(h, n))}</div>
          {recent.length > 0 && (<>
            <div className="kwx-pk-h">Recent Colors</div>
            <div className="kwx-pk-row">{recent.map((h) => sw(h, null, `r${h}`))}</div>
          </>)}
          {more === null ? (
            <button type="button" className="kwx-pk-more" onClick={() => setMore(cur || "#4472C4")}>
              <Palette size={13} /> More Colors…
            </button>
          ) : (
            <form className="kwx-pk-custom" onSubmit={(e) => { e.preventDefault(); const h = normHex(more); if (h) pick(h); }}>
              <input type="color" aria-label="Choose any colour" value={normHex(more) || "#000000"} onChange={(e) => setMore(e.target.value.toUpperCase())} />
              <input type="text" aria-label="Hex colour" className="kwx-pk-hex" value={more} spellCheck={false} maxLength={7}
                onChange={(e) => setMore(e.target.value)} autoFocus />
              <button type="submit" className="kwx-pk-ok" disabled={!normHex(more)}>Apply</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

/* ── Insert Symbol ── characters by category; recently used ones first. */
const SYMBOL_SETS = [
  ["Common", "©®™§¶†‡•…–—‘’“”«»°±×÷≠≤≥≈∞€£¥¢µ½¼¾¹²³√∑∏∫∂∆∇πΩ✓✗★☆♥→←↑↓⇒⇔"],
  ["Math", "±∓×÷⋅∗∘√∛∜∞∝∂∆∇∑∏∐∫∬∭∮∴∵∼≈≃≅≡≠≤≥≪≫⊂⊃⊆⊇∈∉∋∩∪∧∨¬∀∃∄∅ℕℤℚℝℂ⊥∥∠°′″‰⊕⊗⌊⌋⌈⌉⟨⟩"],
  ["Greek", "αβγδεζηθικλμνξοπρσςτυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩϑϕϵϖ"],
  ["Arrows", "←↑→↓↔↕↖↗↘↙⇐⇑⇒⇓⇔⇕↩↪↺↻⟵⟶⟷⟸⟹⟺↦⇄⇆➔➜➝➞➟➠"],
  ["Currency", "$¢£¤¥₠₡₢₣₤₥₦₧₨₩₪₫€₭₮₯₰₱₲₳₴₵₸₹₺₼₽₿"],
  ["Latin", "ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿĀāĂăĄąĆćČčĎďĒēĘęĚěĞğĪīİıŁłŃńŇňŌōŐőŒœŘřŚśŠšŞşŤťŪūŮůŰűŸŹźŻżŽž"],
  ["Punctuation", "¡¿‽«»‹›„‚“”‘’–—―…·•‣′″‴§¶†‡※⁂⁄‰¦¨¯´¸ˆ˜"],
  ["Shapes", "■□▪▫▲△▶▷▼▽◀◁◆◇○●◎◉◐◑★☆✦✧✓✔✗✘☐☑☒♠♣♥♦♪♫☀☁☂☃☎✉✂✎✏⌘⌚⌛☺☹☯☮"],
];
const SYM_RECENT_KEY = "kwx-recent-symbols";
const readRecentSyms = () => {
  try { const a = JSON.parse(localStorage.getItem(SYM_RECENT_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => typeof x === "string").slice(0, 20) : []; }
  catch { return []; }
};
const pushRecentSym = (ch) => {
  const next = [ch, ...readRecentSyms().filter((x) => x !== ch)].slice(0, 20);
  try { localStorage.setItem(SYM_RECENT_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
};
const codeOf = (ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
const SymbolPicker = ({ open, setOpen, onPick }) => {
  const btn = useRef(null);
  const [pos, setPos] = useState(null);
  const [tab, setTab] = useState(0);
  const [hover, setHover] = useState(null);
  const [, bump] = useState(0);
  const isOpen = open === "sym";
  useLayoutEffect(() => {
    if (!isOpen || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 348)), top: r.bottom + 6 });
  }, [isOpen]);
  const recent = isOpen ? readRecentSyms() : [];
  const pick = (ch) => { pushRecentSym(ch); onPick(ch); bump((n) => n + 1); };
  const cell = (ch, k) => (
    <button key={k} type="button" className="kwx-sym-c" onClick={() => pick(ch)} title={`${ch}  ${codeOf(ch)}`}
      onMouseEnter={() => setHover(ch)} onMouseLeave={() => setHover(null)}>{ch}</button>
  );
  return (
    <div className="kwx-pop">
      <button ref={btn} type="button" className={`kwx-t${isOpen ? " on" : ""}`} title="Symbol" aria-label="Symbol" aria-expanded={isOpen}
        onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); setOpen(isOpen ? null : "sym"); }}>
        <span className="kwx-sym-ico">Ω</span>
      </button>
      {isOpen && pos && (
        <div className="kwx-sym" style={pos} role="dialog" aria-label="Symbols"
          onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => { if (e.key === "Escape") setOpen(null); }}>
          {recent.length > 0 && (<>
            <div className="kwx-pk-h">Recently used</div>
            <div className="kwx-sym-grid">{recent.map((c, i) => cell(c, `r${i}`))}</div>
          </>)}
          <div className="kwx-sym-tabs" role="tablist">
            {SYMBOL_SETS.map(([n], i) => (
              <button key={n} type="button" role="tab" aria-selected={tab === i} className={tab === i ? "on" : ""} onClick={() => setTab(i)}>{n}</button>
            ))}
          </div>
          <div className="kwx-sym-grid kwx-sym-main">{Array.from(SYMBOL_SETS[tab][1]).map((c, i) => cell(c, i))}</div>
          <div className="kwx-sym-foot">
            {hover ? <><b className="kwx-sym-big">{hover}</b><span>{codeOf(hover)}</span></> : <span>Click a symbol to insert it at the cursor.</span>}
          </div>
        </div>
      )}
    </div>
  );
};

/* Equation palette: [label, snippet] — "|" is where the caret lands. */
const EQ_GALLERY = [
  ["Quadratic formula", String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`],
  ["Pythagorean theorem", String.raw`a^2+b^2=c^2`],
  ["Area of a circle", String.raw`A=\pi r^2`],
  ["Binomial theorem", String.raw`(x+a)^n=\sum_{k=0}^{n}\binom{n}{k}x^k a^{n-k}`],
  ["Sum of squares", String.raw`\sum_{i=1}^{n}i^2=\frac{n(n+1)(2n+1)}{6}`],
  ["Euler's identity", String.raw`e^{i\pi}+1=0`],
  ["Definite integral", String.raw`\int_a^b f(x)dx=F(b)-F(a)`],
  ["Limit", String.raw`\lim_{n\to\infty}\left(1+\frac{1}{n}\right)^n=e`],
  ["Taylor series", String.raw`e^x=1+\frac{x}{1!}+\frac{x^2}{2!}+\frac{x^3}{3!}+\cdots`],
  ["2×2 matrix", String.raw`A=\begin{pmatrix}a&b\\c&d\end{pmatrix}`],
  ["Piecewise function", String.raw`f(x)=\begin{cases}x&x\ge 0\\-x&x<0\end{cases}`],
];
const EQ_PALETTE = [
  ["Structures", [
    ["a⁄b", String.raw`\frac{‸}{}`, "Fraction"], ["xⁿ", "^{‸}", "Superscript"], ["xₙ", "_{‸}", "Subscript"],
    ["√x", String.raw`\sqrt{‸}`, "Square root"], ["ⁿ√x", String.raw`\sqrt[‸]{}`, "Nth root"],
    ["∑", String.raw`\sum_{‸}^{}`, "Sum"], ["∏", String.raw`\prod_{‸}^{}`, "Product"], ["∫", String.raw`\int_{‸}^{}`, "Integral"],
    ["∮", String.raw`\oint_{‸}`, "Contour integral"], ["lim", String.raw`\lim_{‸}`, "Limit"],
    ["( )", String.raw`\left(‸\right)`, "Parentheses"], ["[ ]", String.raw`\left[‸\right]`, "Brackets"], ["{ }", String.raw`\left\{‸\right\}`, "Braces"],
    ["|x|", String.raw`\left|‸\right|`, "Absolute value"], ["(ⁿₖ)", String.raw`\binom{‸}{}`, "Binomial"],
    ["x̂", String.raw`\hat{‸}`, "Hat"], ["x⃗", String.raw`\vec{‸}`, "Vector"], ["x̄", String.raw`\overline{‸}`, "Bar"], ["ẋ", String.raw`\dot{‸}`, "Dot"],
    ["⎛⎞", String.raw`\begin{pmatrix}‸&\\&\end{pmatrix}`, "2×2 matrix"], ["{⋮", String.raw`\begin{cases}‸&\\&\end{cases}`, "Cases"],
    ["sin", String.raw`\sin ‸`, "Function"], ["abc", String.raw`\text{‸}`, "Normal text"],
  ]],
  ["Greek", ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi", "rho", "sigma", "tau", "phi", "omega", "Gamma", "Delta", "Theta", "Lambda", "Pi", "Sigma", "Phi", "Omega"]
    .map((n) => [EQ_GREEK[n], `\\${n} `, n])],
  ["Operators", ["pm", "mp", "times", "div", "cdot", "le", "ge", "ne", "approx", "equiv", "propto", "infty", "partial", "nabla", "to", "Rightarrow", "Leftrightarrow", "in", "notin", "subset", "subseteq", "cup", "cap", "forall", "exists", "therefore", "degree", "cdots"]
    .map((n) => [EQ_OPS[n] || EQ_SYMS[n], `\\${n} `, n])],
];

/* ── Template variables ──
   A variable is just the text ${Name} in the document. The Variables panel
   types it at the caret (insertText), so it takes the formatting there exactly
   as typing would, and Ctrl+Z undoes it. On screen every ${…} is tinted with
   the CSS Custom Highlight API: no wrapper elements, so the document and the
   .docx stay plain text, ready for a generator to fill in. Typed or imported
   ${…} text is a variable too (found by VAR_RE). */
const BUILTIN_VARS = [
  { name: "Current date", hint: "Today's date, filled in when the document is generated" },
  { name: "Current time", hint: "The time, filled in when the document is generated" },
  { name: "Document name", hint: "This document's name" },
];
const VAR_RE = /\$\{([^{}\n\r$]{1,60})\}/g;
const MAX_VAR_LEN = 60;
/** name → number of uses in the text */
const countVars = (text) => {
  const m = new Map();
  for (const x of String(text || "").matchAll(VAR_RE)) {
    const n = x[1].trim();
    if (n) m.set(n, (m.get(n) || 0) + 1);
  }
  return m;
};
const varKey = (m) => [...m.entries()].map(([k, v]) => `${k}\u0001${v}`).sort().join("\u0002");
const varToken = (name) => "${" + name + "}";

/* Replace ${Name} tokens under root with values[Name] (blank or missing: left as is),
   in place in the text nodes, so every run keeps its formatting. A token split
   across runs gets its value in the first run. Returns the [node, original text]
   pairs, so a temporary fill can be put back exactly. */
function substituteVariables(root, values) {
  const changed = new Map();
  if (!root || !values) return changed;
  const BLOCK = "p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,pre,div";
  let text = "";
  const map = [];
  let lastBlock;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const blk = n.parentElement?.closest(BLOCK);
    if (blk !== lastBlock) { text += "\n"; lastBlock = blk; }
    map.push([text.length, n]);
    text += n.data;
  }
  const at = (pos, isEnd) => {
    for (let i = map.length - 1; i >= 0; i--) {
      const [s, n] = map[i];
      if (isEnd ? s < pos : s <= pos) return [n, Math.min(pos - s, n.data.length)];
    }
    return null;
  };
  const edit = (node, data) => {
    if (!changed.has(node)) changed.set(node, node.data);
    node.data = data;
  };
  /* Last first: earlier matches keep their offsets. */
  for (const m of [...text.matchAll(VAR_RE)].reverse()) {
    const value = values[m[1].trim()];
    if (value === undefined || value === null || String(value) === "") continue;
    const a = at(m.index, false), z = at(m.index + m[0].length, true);
    if (!a || !z) continue;
    const [sn, so] = a, [en, eo] = z;
    if (sn === en) {
      edit(sn, sn.data.slice(0, so) + value + sn.data.slice(eo));
      continue;
    }
    edit(en, en.data.slice(eo));
    for (let i = map.findIndex((x) => x[1] === en) - 1; i >= 0 && map[i][1] !== sn; i--) edit(map[i][1], "");
    edit(sn, sn.data.slice(0, so) + value);
  }
  return changed;
}

/* Where each top-level block of the page body sits, in the body's own px (zoom undone):
   its box widened by pictures and positioned things inside it that hang out of it, and
   `lead`, the spacer height that puts it at the same place when the blocks above are left
   out. null when the body has loose text at the top level (then nothing is left out). */
function measureBlocks(pagesEl, body) {
  if (!pagesEl || !body) return null;
  if ([...body.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) return null;
  const br = body.getBoundingClientRect();
  const z = body.offsetWidth ? br.width / body.offsetWidth : 1;
  if (!z) return null;
  const cs = getComputedStyle(body);
  const inset = parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop) || 0;
  const docTop = (br.top - pagesEl.getBoundingClientRect().top) / z;
  const items = [...body.children].map((el) => {
    const r = el.getBoundingClientRect();
    let top = (r.top - br.top) / z, bottom = (r.bottom - br.top) / z;
    el.querySelectorAll('img,svg,table,[style*="float"],[style*="position"]').forEach((d) => {
      const q = d.getBoundingClientRect();
      if (!q.height) return;
      top = Math.min(top, (q.top - br.top) / z);
      bottom = Math.max(bottom, (q.bottom - br.top) / z);
    });
    const boxTop = (r.top - br.top) / z;
    /* Layout positions are multiples of 1/64 px; snap to them so the spacer lands exactly. */
    const lead = Math.round(Math.max(0, boxTop - inset - (parseFloat(getComputedStyle(el).marginTop) || 0)) * 64) / 64;
    return { top, bottom, lead };
  });
  return { docTop, items };
}

/* ── Print documents ──
   A PDF is the preview's page copies on pages of exactly the document's size.
   The browser's print path (Save as PDF) and the server's renderer use the same parts. */
const printCss = (w, h) => `@page{size:${(w / 96).toFixed(3)}in ${(h / 96).toFixed(3)}in;margin:0}
html,body{margin:0;padding:0;background:#fff}
.kwx{display:block;height:auto;min-height:0;overflow:visible;background:#fff}
.kwx-sheet{break-after:page}.kwx-sheet:last-child{break-after:auto}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}`;
const sheetsHtml = (pages, w, h) => pages.map((p) => `<div class="kwx-sheet" style="width:${w}px;height:${h}px">${p}</div>`).join("");

/* A data: URL the server accepts: type/subtype, optional params, base64, URL-safe payload. */
const DATA_URL_RE = /data:[\w.+-]+\/[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*(?:;base64)?,[A-Za-z0-9+/=%._~!$&*,;:@-]+/g;
/** Large data: URLs (pictures) → kd-asset:N, so a picture used in every document is sent once. */
const shareDataUrls = (html, addAsset) => html.replace(DATA_URL_RE, (m) => (m.length >= 256 ? addAsset(m) : m));

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => {
    const type = (blob.type || "").split(";")[0].trim() || "application/octet-stream";
    resolve(`data:${/^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream"};base64,${String(r.result).split(",")[1] || ""}`);
  };
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
const inlinedFiles = new Map();      // same-origin URL → data: URL (fonts don't change while the page is open)

/**
 * The <head> of a print document for the server's renderer: the app's styles with
 * every font they load inlined (the renderer has no network), the editor's styles
 * and the page setup. Fonts become kd-asset:N through addAsset.
 */
async function printHead(w, h, addAsset) {
  const parts = [];
  for (const n of document.querySelectorAll('head style, head link[rel="stylesheet"]')) {
    if (n.tagName === "STYLE") parts.push({ css: n.textContent || "", base: document.baseURI });
    else {
      try { parts.push({ css: await (await fetch(n.href)).text(), base: n.href }); } catch { /* skip an unreachable sheet */ }
    }
  }
  const URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
  const out = [];
  for (const { css, base } of parts) {
    const urls = new Map();
    for (const m of css.matchAll(URL_RE)) {
      const u = m[2].trim();
      if (/^(data:|#)/i.test(u) || urls.has(u)) continue;
      let abs;
      try { abs = new URL(u, base); } catch { continue; }
      if (abs.origin !== location.origin) continue;          // only our own files; the renderer blocks the rest
      if (!inlinedFiles.has(abs.href)) {
        try {
          const res = await fetch(abs.href);
          if (res.ok) inlinedFiles.set(abs.href, await blobToDataUrl(await res.blob()));
        } catch { /* leave it: the renderer falls back to its own fonts */ }
      }
      if (inlinedFiles.has(abs.href)) urls.set(u, addAsset(inlinedFiles.get(abs.href)));
    }
    out.push(`<style>${css.replace(URL_RE, (all, q, u) => (urls.has(u.trim()) ? `url(${urls.get(u.trim())})` : all))}</style>`);
  }
  return `${out.join("")}<style>${CSS}</style><style>${printCss(w, h)}</style>`;
}

/* Tint every ${…} in the page and in headers/footers. Text runs are joined per
   paragraph, so a variable split across differently formatted runs (as Word
   often saves them) is still found; a token never spans two paragraphs.
   Browsers without the Highlight API simply show no tint. */
function paintVariableHighlights() {
  /* window.CSS: this module's own `CSS` constant (the stylesheet) hides the global. */
  const css = typeof window !== "undefined" ? window.CSS : undefined;
  if (!css || !css.highlights || typeof Highlight === "undefined") return;
  const ranges = [];
  const BLOCK = "p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,pre,div";
  /* The live page and bands only: the PDF preview's page copies show values or plain tokens, never the tint. */
  [...document.querySelectorAll(".kwx-doc, .kwx-hfw")].filter((el) => !el.closest(".kwx-sheet")).forEach((root) => {
    let text = "";
    const map = [];               // [start offset in text, text node]
    let lastBlock;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const blk = n.parentElement?.closest(BLOCK);
      if (blk !== lastBlock) { text += "\n"; lastBlock = blk; }
      map.push([text.length, n]);
      text += n.data;
    }
    const at = (pos, isEnd) => {
      for (let i = map.length - 1; i >= 0; i--) {
        const [s, n] = map[i];
        if (isEnd ? s < pos : s <= pos) return [n, Math.min(pos - s, n.data.length)];
      }
      return null;
    };
    for (const m of text.matchAll(VAR_RE)) {
      const a = at(m.index, false), z = at(m.index + m[0].length, true);
      if (!a || !z) continue;
      const r = new Range();
      try { r.setStart(a[0], a[1]); r.setEnd(z[0], z[1]); ranges.push(r); } catch { /* node changed meanwhile */ }
    }
  });
  css.highlights.set("kwx-var", new Highlight(...ranges));
}

/* A toolbar button that opens a short menu of commands. */
const Drop =({ id, open, setOpen, title, children, items, onOpen }) => (
  <div className="kwx-pop">
    <button className={`kwx-t kwx-dd${open === id ? " on" : ""}`} title={title} aria-label={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); if (open !== id) onOpen?.(); setOpen(open === id ? null : id); }}>
      {children}<ChevronDown size={11} />
    </button>
    {open === id && (
      <div className="kwx-menu" role="menu" onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}>
        {items.map((it, i) => it === "-" ? <div key={i} className="kwx-menu-sep" /> : (
          <button key={i} role="menuitem" className={`kwx-mi${it.on ? " on" : ""}`}
            onClick={() => { it.run(); setOpen(null); }}>
            <span className="kwx-mi-ck">{it.on ? <Check size={12} /> : null}</span>
            <span style={it.style}>{it.label}</span>
            {it.hint && <span className="kwx-mi-k">{it.hint}</span>}
          </button>
        ))}
      </div>
    )}
  </div>
);

/* Storage seam. With no props the editor behaves as it always has: one draft
   in window.storage under "kwx-doc-v1". A host page can instead pass
   - storage:     an object with window.storage's shape — get(key) → { value }
                  (throws when there is none), set(key, string) — e.g. an API adapter;
   - docKey:      the key this document's draft lives under;
   - onSaveState: called with { status: "saving" | "saved" | "failed", at, result, error }.
   - onNewDocument: if given, the New button calls it instead of clearing this document.
   The draft itself (the JSON string) is passed through untouched. Load happens
   once, when the editor mounts: to open another document, remount it (key={docId}). */
export default function WordDocumentEditor({ storage = null, docKey = "kwx-doc-v1", onSaveState = null, onNewDocument = null, generator = null, onAutomationReady = null } = {}) {
  const deskRef = useRef(null);
  const editRef = useRef(null);
  const fileRef = useRef(null);
  const imgRef = useRef(null);
  const rulerRef = useRef(null);
  const saveTimer = useRef(null);
  /* Latest props in refs: the save/load callbacks keep stable identities. */
  const storeRef = useRef(null);
  storeRef.current = { storage, docKey, onSaveState, onNewDocument };
  const store = () => storeRef.current.storage || window.storage || null;
  const loadFailed = useRef(false);   // the host storage couldn't load this document: never autosave over it
  const pendingSave = useRef(null);    // the save waiting on its 1 s timer, if any
  /* Closing the editor (leaving the page, opening another document) must not
     drop a save still waiting on its timer: run it now. A layout-effect cleanup
     runs while the page is still in the DOM, so the draft can still be read. */
  useLayoutEffect(() => () => {
    if (saveTimer.current && pendingSave.current) {
      clearTimeout(saveTimer.current);
      pendingSave.current();
    }
  }, []);
  const bootstrapped = useRef(false);
  const hfActiveRef = useRef(null);
  const headPage = useRef(new Map());   // heading element → 0-based page, from the last layout pass
  const headerMeasureRef = useRef(null);
  const footerMeasureRef = useRef(null);
  const headerFirstMeasureRef = useRef(null);
  const footerFirstMeasureRef = useRef(null);
  const headerEvenMeasureRef = useRef(null);
  const footerEvenMeasureRef = useRef(null);

  const [name, setName] = useState("Architecture Brief");
  const [pageSize, setPageSize] = useState("A4");
  const [margin, setMargin] = useState(1);          // top / bottom
  const [ml, setML] = useState(1);                  // left  (ruler-draggable)
  const [mr, setMR] = useState(1);                  // right (ruler-draggable)
  const [grab, setGrab] = useState(null);
  const [breaks, setBreaks] = useState([]);         // y offsets of every page boundary
  const [zoom, setZoom] = useState(1);
  const [pages, setPages] = useState(1);
  const [stats, setStats] = useState({ words: 0, chars: 0, paras: 0 });
  const [outline, setOutline] = useState([]);
  const [active, setActive] = useState({});
  const [fontInfo, setFontInfo] = useState({ pt: null, name: null });
  const [sizeDraft, setSizeDraft] = useState(null);  // text in the size box while typing
  const savedRange = useRef(null);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [rail, setRail] = useState(true);
  const [railTab, setRailTab] = useState("outline");        // "outline" | "variables"
  const [customVars, setCustomVars] = useState([]);           // the user's own variable names (saved in the draft)
  const [bodyVars, setBodyVars] = useState(() => new Map());  // ${…} found in the page text → count
  const [varQuery, setVarQuery] = useState("");
  const [newVar, setNewVar] = useState("");
  const [varErr, setVarErr] = useState(null);
  const [drop, setDrop] = useState(false);
  const [pop, setPop] = useState(null);
  /* Last colours used — shown under the picker icons, as in Word. */
  const [lastInk, setLastInk] = useState("#C00000");
  const [lastHl, setLastHl] = useState("#FFFF00");
  const [lastShade, setLastShade] = useState("#DEEAF6");
  const [menu, setMenu] = useState(false);
  const [inTable, setInTable] = useState(false);
  const [colW, setColW] = useState("");
  const colWShown = useRef("");                 // what the box showed before typing          // the caret column's width, inches, as typed in the table bar
  const [find, setFind] = useState(null);
  const [hits, setHits] = useState({ n: 0, i: 0 });

  /* headers & footers — different-first-page only (see docs/README §6-7) */
  const [hfOn, setHfOn] = useState({ header: false, footer: false });
  const [firstDiff, setFirstDiff] = useState(false);
  const [headerHtml, setHeaderHtml] = useState(HF_SEED);
  const [footerHtml, setFooterHtml] = useState(HF_SEED);
  const [headerFirstHtml, setHeaderFirstHtml] = useState(HF_SEED);
  const [footerFirstHtml, setFooterFirstHtml] = useState(HF_SEED);
  /* Different odd & even pages (Word's evenAndOddHeaders): even-numbered pages
     use their own header/footer; odd pages use the default one. */
  const [evenOdd, setEvenOdd] = useState(false);
  const [pageBorder, setPageBorder] = useState(null);   // { style, width, color, space, from, apply, shadow, sides } or none
  const [headerEvenHtml, setHeaderEvenHtml] = useState(HF_SEED);
  const [footerEvenHtml, setFooterEvenHtml] = useState(HF_SEED);
  const [headerDist, setHeaderDist] = useState(0.5);
  const [footerDist, setFooterDist] = useState(0.5);
  const [hfActive, setHfActive] = useState(null);   // { zone, slot: "default"|"first"|"even", pageIdx } | null
  const [hfH, setHfH] = useState({ header: 0, footer: 0, headerFirst: 0, footerFirst: 0, headerEven: 0, footerEven: 0 });

  const [pw, ph] = PAGES[pageSize].px;
  const mpx = Math.round(margin * 96);              // vertical margin, px
  const mlpx = Math.round(ml * 96);
  const mrpx = Math.round(mr * 96);
  /* Page border on page i: measured from the page edge, or from the text
     (the margins) as Word does — its inner edge `space` pt clear of the text. */
  const pageBorderEl = (i) => {
    const b = pageBorder;
    if (!b || (b.apply === "first" && i !== 0) || (b.apply === "notFirst" && i === 0)) return null;
    const bw = Math.max(1, b.width * (96 / 72));
    const d = b.space * (96 / 72);
    const at = b.from === "page"
      ? { top: d, left: d, right: d, bottom: d }
      : { top: mpx - d - bw, left: mlpx - d - bw, right: mrpx - d - bw, bottom: mpx - d - bw };
    const css = b.style === "double" ? "double" : b.style === "dotted" ? "dotted" : b.style === "dashed" ? "dashed" : "solid";
    const w = b.style === "double" ? Math.max(3, bw) : bw;
    const side = (s) => (b.sides && b.sides[s] === false ? "none" : css);
    const sh = Math.max(2, bw * 1.5);
    return (
      <div className="kwx-pgb" aria-hidden="true" style={{
        top: Math.max(0, at.top), left: Math.max(0, at.left), right: Math.max(0, at.right), bottom: Math.max(0, at.bottom),
        borderWidth: w, borderColor: b.color || "#000",
        borderTopStyle: side("top"), borderLeftStyle: side("left"), borderBottomStyle: side("bottom"), borderRightStyle: side("right"),
        boxShadow: b.shadow ? `${sh}px ${sh}px 0 0 ${b.color || "#000"}` : "none",
      }} />
    );
  };
  const GAP = 26;                                   // desk gap between sheets

  const headerDistPx = Math.round(headerDist * 96);
  const footerDistPx = Math.round(footerDist * 96);
  /* Header/footer consume the content box: the printable area starts past
     whichever is taller, the margin or the header's own reach. */
  const topInsetShared = hfOn.header ? Math.max(mpx, headerDistPx + hfH.header) : mpx;
  const topInsetFirst = hfOn.header ? Math.max(mpx, headerDistPx + (firstDiff ? hfH.headerFirst : hfH.header)) : mpx;
  const bottomInsetShared = hfOn.footer ? Math.max(mpx, footerDistPx + hfH.footer) : mpx;
  const bottomInsetFirst = hfOn.footer ? Math.max(mpx, footerDistPx + (firstDiff ? hfH.footerFirst : hfH.footer)) : mpx;
  const topInsetEven = hfOn.header && evenOdd ? Math.max(mpx, headerDistPx + hfH.headerEven) : topInsetShared;
  const bottomInsetEven = hfOn.footer && evenOdd ? Math.max(mpx, footerDistPx + hfH.footerEven) : bottomInsetShared;
  /* Which header/footer a page shows: page 1 → first (if set), even pages → even (if set), else default. */
  const slotOf = (pageIdx) => (pageIdx === 0 && firstDiff ? "first" : evenOdd && pageIdx % 2 === 1 ? "even" : "default");

  const contentH = ph - topInsetFirst - bottomInsetFirst;   // page 0's printable height
  const contentW = pw - mlpx - mrpx;                // printable width
  const stride = ph + GAP;                          // sheet pitch
  const stackH = pages * ph + (pages - 1) * GAP;

  /* ── LAYOUT PASS ──────────────────────────────────────────────────
     One contentEditable floats over N sheet frames. To make text land on
     the right sheet, every block that would straddle a boundary is pushed
     down by exactly the amount of dead space at that boundary:
        bottom inset + desk gap + top inset.
     Hard breaks (.kwx-pb) force a boundary wherever the author put one.
     Insets differ for page 0 when a distinct first-page header/footer is
     on — everywhere else top/bottom inset is uniform.
     This is the page-frame illusion, not a layout engine: a block taller
     than one page is cut, not reflowed. Everything else lands true.       */
  const layout = useCallback(() => {
    const ed = editRef.current;
    if (!ed) return;
    /* Units of pagination: top-level blocks, except lists, whose items
       break across pages individually (as in Word). */
    const kids = Array.from(ed.children).flatMap((k) =>
      (k.tagName === "UL" || k.tagName === "OL") && k.children.length
        ? Array.from(k.children).filter((c) => c.tagName === "LI")
        : [k]);
    kids.forEach((k) => { k.style.marginTop = k.getAttribute("data-mt") || ""; });   // reset before measuring

    /* Page 1 uses the first-page insets; with odd/even headers, even pages (index 1, 3…) use theirs. */
    const topInsetOf = (p) => (p === 0 ? topInsetFirst : p % 2 === 1 ? topInsetEven : topInsetShared);
    const bottomInsetOf = (p) => (p === 0 ? bottomInsetFirst : p % 2 === 1 ? bottomInsetEven : bottomInsetShared);
    const contentHOf = (p) => ph - topInsetOf(p) - bottomInsetOf(p);
    const deadAt = (p) => bottomInsetOf(p) + GAP + topInsetOf(p + 1);

    const edRect = () => ed.getBoundingClientRect();
    const scale = (ed.offsetHeight && edRect().height / ed.offsetHeight) || 1;
    const relTop = (el) => (el.getBoundingClientRect().top - edRect().top) / scale - ed.clientTop;
    /* Put el's border-box top at y. Adjacent margins collapse, so set, then
       measure and correct once instead of predicting the collapse. */
    const place = (el, y) => {
      const mt = parseFloat(getComputedStyle(el).marginTop) || 0;
      el.style.marginTop = `${mt + y - relTop(el)}px`;
      const off = y - relTop(el);
      if (Math.abs(off) > 0.5) el.style.marginTop = `${parseFloat(el.style.marginTop) + off}px`;
    };
    /* Word drops a paragraph's space-before when it starts a page after a
       natural break — tuck the padding into the dead zone so text sits at the top. */
    const padTop = (el) => parseFloat(getComputedStyle(el).paddingTop) || 0;

    headPage.current = new Map();
    let page = 0;                                   // 0-based page the caret is on
    let limit = contentHOf(0);
    let afterPB = null;                             // y of the page top just opened by a hard break
    const bounds = [];
    /* Word lets a line end a hair below the bottom margin (its line heights
       are rounded); without slack, a last line Word keeps gets bumped. */
    const SLACK = 2;
    for (let ki = 0; ki < kids.length; ki++) {
      const k = kids[ki];
      const isPB = k.classList.contains("kwx-pb");
      const top = relTop(k);

      if (isPB) {
        const dead = deadAt(page);
        place(k, Math.max(limit, top) + dead);      // fill the rest of this page
        bounds.push(page);
        afterPB = limit + dead;
        page++;
        limit = limit + dead + contentHOf(page);
        continue;
      }
      /* After a hard break Word starts the next paragraph flush at the top —
         its space-before is dropped, as at any page top. */
      if (afterPB !== null) {
        if (top > afterPB + 0.5) place(k, afterPB - padTop(k));
        afterPB = null;
        if (/^H[1-6]$/.test(k.tagName)) headPage.current.set(k, page);
        continue;
      }
      const h = k.offsetHeight;
      /* "Keep with next" (headings): if the next paragraph's first two lines
         (Word's widow control) can't follow on this page, move this one too. */
      let keepPush = false;
      const nx = kids[ki + 1];
      if (k.hasAttribute("data-kn") && nx && !nx.classList.contains("kwx-pb") && top + h <= limit + SLACK) {
        const nTop = relTop(nx);
        const lh = parseFloat(getComputedStyle(nx).lineHeight) || 20;
        const need = Math.min(nx.offsetHeight, padTop(nx) + 2 * lh);
        keepPush = nTop + need > limit + SLACK && h + need <= contentHOf(page);
      }
      if (top >= limit || keepPush || (top + h > limit + SLACK && h - padTop(k) <= contentHOf(page))) {
        const dead = deadAt(page);
        place(k, limit + dead - padTop(k));         // start the block on the next page
        if (top < limit) bounds.push(page);
        page++;
        limit = limit + dead + contentHOf(page);
      }
      if (/^H[1-6]$/.test(k.tagName)) headPage.current.set(k, page);   // for the table of contents
    }

    const n = Math.max(1, page + 1);
    setPages(n);
    setBreaks(bounds);
  }, [ph, GAP, topInsetShared, topInsetFirst, bottomInsetShared, bottomInsetFirst, topInsetEven, bottomInsetEven]);

  /* ── TAB STOPS ───────────────────────────────────────────────────────
     HTML has no tab stops, so each tab is an inline-block whose width is
     solved here, in order, the way Word does it: find the first stop right
     of the tab's position, then size the gap so the following text lands
     left / right / centred on that stop. Positions are measured from the
     margin (the text column's left edge), or from the cell for tables.
     Past the last custom stop, Word's default stops (every 0.5″) apply.   */
  const layoutTabs = useCallback((root) => {
    /* The page body by default; header/footer bands pass their own box (tab
       positions are measured from its left edge — the same margin line). */
    const ed = (root && root.nodeType === 1 ? root : null) || editRef.current;
    if (!ed) return;
    const all = Array.from(ed.querySelectorAll(".kwx-tab"));
    if (!all.length) return;
    const z = zoom || 1;
    const groups = new Map();
    for (const t of all) {
      const p = t.closest("p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,div:not(.kwx-doc)") || ed;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(t);
    }
    const edLeft = ed.getBoundingClientRect().left;
    for (const [p, tabs] of groups) {
      const stops = (p.getAttribute("data-tabs") || "").split(";").filter(Boolean).map((s) => {
        const [val, pos, leader] = s.split(":");
        return { val, x: parseInt(pos, 10) / 15, leader };
      }).filter((s) => !isNaN(s.x) && s.val !== "bar").sort((a, b) => a.x - b.x);
      const dts = (parseInt(p.getAttribute("data-dts") || "720", 10) || 720) / 15;
      const cell = p.closest("td,th");
      const originX = cell
        ? cell.getBoundingClientRect().left + parseFloat(getComputedStyle(cell).paddingLeft || "0") * z
        : edLeft;
      tabs.forEach((t) => { t.style.width = "0px"; t.className = "kwx-tab"; });
      /* Word honours a stop set past the right margin (common in résumés:
         a right tab at 7.5″ on a 7.27″ column) — the line runs into the
         margin instead of wrapping. Widen the paragraph by the overshoot via
         a class + variable so the saved right indent (style.marginRight) stays untouched. */
      if (p.classList.contains("kwx-tabext")) { p.classList.remove("kwx-tabext"); p.style.removeProperty("--kwx-ext"); }
      if (!cell && stops.length) {
        const cs = getComputedStyle(p);
        const avail = (p.getBoundingClientRect().right - parseFloat(cs.paddingRight || "0") * z - originX) / z;
        const far = stops[stops.length - 1].x;
        if (far > avail + 0.5) {
          p.style.setProperty("--kwx-ext", `${(parseFloat(cs.marginRight) || 0) - (far - avail)}px`);
          p.classList.add("kwx-tabext");
        }
      }
      tabs.forEach((t, i) => {
        const x = (t.getBoundingClientRect().left - originX) / z;
        const stop = stops.find((s) => s.x > x + 0.5);
        let w;
        if (!stop) {
          w = (Math.floor(x / dts) + 1) * dts - x;
        } else if (stop.val === "right" || stop.val === "end" || stop.val === "center" || stop.val === "decimal") {
          /* Width of the text that follows, up to the next tab or the end of the paragraph. */
          const r = document.createRange();
          r.setStartAfter(t);
          const next = tabs[i + 1];
          if (next) r.setEndBefore(next); else r.setEnd(p, p.childNodes.length);
          let seg = r.getBoundingClientRect().width / z;
          if (stop.val === "decimal") {
            const txt = r.toString(), dot = txt.indexOf(".");
            if (dot >= 0 && txt.length) seg = (seg * dot) / txt.length;
          }
          w = stop.x - x - (stop.val === "center" ? seg / 2 : seg);
        } else {
          w = stop.x - x;
        }
        t.style.width = `${Math.max(0, w)}px`;
        if (stop && stop.leader && stop.leader !== "none") t.classList.add(stop.leader);
      });
    }
  }, [zoom]);

  /* ── header/footer height measurement ────────────────────────────────
     Two hidden off-screen mirrors (shared + first-page) per band, so page
     count reacts to header/footer height regardless of which page is
     currently being edited or how many pages exist. */
  const measureHf = useCallback(() => {
    setHfH({
      header: headerMeasureRef.current?.offsetHeight || 0,
      footer: footerMeasureRef.current?.offsetHeight || 0,
      headerFirst: (firstDiff ? headerFirstMeasureRef.current?.offsetHeight : headerMeasureRef.current?.offsetHeight) || 0,
      footerFirst: (firstDiff ? footerFirstMeasureRef.current?.offsetHeight : footerMeasureRef.current?.offsetHeight) || 0,
      headerEven: (evenOdd ? headerEvenMeasureRef.current?.offsetHeight : headerMeasureRef.current?.offsetHeight) || 0,
      footerEven: (evenOdd ? footerEvenMeasureRef.current?.offsetHeight : footerMeasureRef.current?.offsetHeight) || 0,
    });
  }, [firstDiff, evenOdd]);

  useEffect(() => {
    measureHf();
    if (typeof ResizeObserver === "undefined") return;
    const els = [headerMeasureRef.current, footerMeasureRef.current, headerFirstMeasureRef.current, footerFirstMeasureRef.current,
      headerEvenMeasureRef.current, footerEvenMeasureRef.current].filter(Boolean);
    const ro = new ResizeObserver(measureHf);
    els.forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [measureHf, hfOn.header, hfOn.footer, firstDiff, evenOdd]);

  useEffect(() => { layout(); }, [layout]);

  useEffect(() => {
    if (hfActive && !hfOn[hfActive.zone]) setHfActive(null);
  }, [hfOn, hfActive]);
  /* Toggling "different first page" changes which slot page 0 maps to —
     close any open band rather than let it keep editing under a stale
     identity (first vs. shared) that no longer matches its position. */
  useEffect(() => {
    setHfActive(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstDiff]);

  /* ── measure: stats + outline ─────────────────────────────────────── */
  const measure = useCallback(() => {
    const ed = editRef.current;
    if (!ed) return;
    ensureParaAfterTables(ed);
    wrapLoosePictures(ed);
    /* Word-style numbered markers are drawn from data-mk — renumber them as
       items are added/removed (Enter clones the previous item's number). */
    ed.querySelectorAll("ol").forEach((ol) => {
      let n = (parseInt(ol.getAttribute("start") || "1", 10) || 1) - 1;
      for (const li of ol.children) {
        if (li.tagName !== "LI") continue;
        n++;
        const tpl = li.getAttribute("data-mkf");
        if (tpl === null) continue;
        const mk = tpl.replace("#", formatNum(n, li.getAttribute("data-mkt")));
        if (li.getAttribute("data-mk") !== mk) li.setAttribute("data-mk", mk);
      }
    });
    /* layoutAnchors: a top-and-bottom picture sits data-y px below its
       paragraph's top (Word's posOffset), or right after the text if that runs
       longer. Solved once per paragraph width + text: re-solving on every
       measure() feeds back through the ResizeObserver and never settles. */
    const tbs = ed.querySelectorAll('img[data-anchor="tb"]');
    if (tbs.length) {
      const sc = (ed.offsetWidth && ed.getBoundingClientRect().width / ed.offsetWidth) || 1;
      tbs.forEach((img) => {
        const p = img.parentElement;
        const key = `${p.clientWidth}|${p.textContent.length}`;
        if (img.getAttribute("data-tbk") === key) return;
        img.setAttribute("data-tbk", key);
        /* Word puts the picture's top exactly at the offset (distT only keeps
           text above it clear), and below it only distB applies — the
           paragraph's own space-after belongs to its last text line, which is
           above the picture. A negative bottom margin cancels that space-after
           in the collapse: max(after, …) + (distB − after) = distB. */
        const dt = parseFloat(img.getAttribute("data-dt") || "0") || 0;
        const db = parseFloat(img.getAttribute("data-db") || "0") || 0;
        const y = parseFloat(img.getAttribute("data-y") || "0") || 0;
        img.style.marginTop = "0px";
        const cs = getComputedStyle(p);
        const pTop = p.getBoundingClientRect().top / sc + (parseFloat(cs.paddingTop) || 0);
        const natural = img.getBoundingClientRect().top / sc;
        img.style.marginTop = `${Math.max(dt, pTop + y - natural).toFixed(1)}px`;
        const sa = parseFloat(cs.marginBottom) || 0;
        img.style.marginBottom = `${(sa > db && img === p.lastElementChild ? db - sa : db).toFixed(1)}px`;
      });
    }
    computeTableSums(ed);   // =SUM(ABOVE) / (LEFT) formulas follow the numbers
    layoutTabs();
    layout();
    /* Tables of contents follow the headings and the pages they landed on;
       a rebuilt table can shift pages, so lay out once more when one changed. */
    let tocChanged = false;
    ed.querySelectorAll(".kwx-toc").forEach((toc) => {
      const max = Math.min(6, Math.max(1, +toc.getAttribute("data-levels") || 3));
      const hs = Array.from(ed.children).filter((h) => /^H[1-6]$/.test(h.tagName) && +h.tagName[1] <= max && h.textContent.trim());
      const rows = hs.map((h) => [+h.tagName[1], h.textContent.replace(/\s+/g, " ").trim(), (headPage.current.get(h) ?? 0) + 1]);
      const key = JSON.stringify(rows);
      if (toc.getAttribute("data-key") === key) return;
      toc.setAttribute("data-key", key);
      const he = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      toc.innerHTML = '<p class="kwx-toc-h">Contents</p>' + (rows.length
        ? rows.map(([l, t, pg], i) => `<p class="kwx-toc-e l${l}" data-i="${i}"><span class="t">${he(t)}</span><span class="pg">${pg}</span></p>`).join("")
        : `<p class="kwx-toc-none">No headings yet. Text styled Heading 1–${max} will be listed here.</p>`);
      tocChanged = true;
    });
    if (tocChanged) layout();
    if (hfActive && hfActiveRef.current) {
      resolveFields(hfActiveRef.current, {
        page: hfActive.pageIdx + 1, total: pages, date: fmtDate(new Date()), filename: name || "document",
      });
    }

    const text = ed.innerText || "";
    setStats({
      words: (text.match(/[^\s]+/g) || []).length,
      chars: text.replace(/\n/g, "").length,
      paras: ed.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,blockquote,pre").length,
    });
    /* ${…} variables used in the page text, for the Variables panel. */
    const used = countVars(ed.textContent);
    setBodyVars((prev) => (varKey(prev) === varKey(used) ? prev : used));
    requestAnimationFrame(paintVariableHighlights);
    setOutline(
      Array.from(ed.querySelectorAll("h1,h2,h3,h4,h5,h6")).map((h, i) => {
        if (!h.id) h.id = `kwx-h-${i}`;
        return { id: h.id, level: h.tagName.toLowerCase(), text: h.innerText.trim().slice(0, 64) };
      })
    );
  }, [layout, layoutTabs, hfActive, pages, name]);

  /* ── toolbar active state ────────────────────────────────────────── */
  const refresh = useCallback(() => {
    /* Typing in a colour picker or dialog moves focus out of the page — keep the toolbar state (and the table bar) as it was. */
    if (document.activeElement?.closest?.(".kwx-picker, .kwx-dlg, .kwx-vars, .kwx-tt-w")) return;
    const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
    const sel = window.getSelection();
    let node = sel && sel.anchorNode;
    if (node && node.nodeType === 3) node = node.parentElement;
    /* The page body, or an open header/footer band — the toolbar follows either. */
    const inside = node && (editRef.current?.contains(node) || hfActiveRef.current?.contains(node));
    let block = "p";
    if (inside) {
      const b = node.closest("h1,h2,h3,h4,h5,h6,blockquote,pre,p,li");
      if (b) block = b.tagName.toLowerCase();
    }
    setInTable(!!(inside && node.closest("table")));
    /* The width of the caret's column, in inches, for the table bar's width box. */
    const tcell = inside ? node.closest("td,th") : null;
    if (tcell) {
      const table = tcell.closest("table");
      const g = tableGrid(table);
      const p = g.pos.get(tcell);
      const ws = colWidthsPx(table, g.cols);
      const ed = editRef.current;
      const zoomNow = (ed && ed.offsetWidth && ed.getBoundingClientRect().width / ed.offsetWidth) || 1;
      const px = p && ws ? ws[p.c] : tcell.getBoundingClientRect().width / zoomNow / (p?.cs || 1);
      colWShown.current = (px / 96).toFixed(2);
      setColW(colWShown.current);
    }
    /* Font and size of the text under the caret, Word-style. Only while the
       selection is in the page — typing into the size box must not reset it. */
    let fontPt = null, fontName = null;
    if (inside) {
      if (sel.rangeCount) savedRange.current = sel.getRangeAt(0).cloneRange();
      const cs = getComputedStyle(node);
      fontPt = Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2;
      fontName = (cs.fontFamily.split(",")[0] || "").replace(/["']/g, "").trim();
      if (fontName === "Carlito") fontName = "Calibri";
      if (fontName === "Caladea") fontName = "Cambria";
    }
    if (!inside) return;
    setFontInfo({ pt: fontPt, name: fontName });
    setActive({
      bold: q("bold"), italic: q("italic"), underline: q("underline"), strike: q("strikeThrough"),
      sup: q("superscript"), sub: q("subscript"),
      ul: q("insertUnorderedList"), ol: q("insertOrderedList"),
      left: q("justifyLeft"), center: q("justifyCenter"), right: q("justifyRight"), just: q("justifyFull"),
      block: ["h1", "h2", "h3", "h4", "blockquote", "pre"].includes(block) ? block : "p",
    });
  }, []);

  /* While the preview or a generation run has values filled into the live page
     (text node → its original text), anything that leaves the editor must read
     the original: a save that fires mid-run must never store a filled-in copy. */
  const fillRef = useRef(null);
  /* innerHTML with search highlights stripped — the only form that leaves the editor. */
  const cleanHtml = useCallback(() => {
    const src = editRef.current;
    if (!src) return "";
    const d = document.createElement("div");
    const filled = fillRef.current;
    const now = filled ? new Map() : null;
    filled?.forEach((orig, node) => { now.set(node, node.data); node.data = orig; });
    d.innerHTML = src.innerHTML;
    now?.forEach((data, node) => { node.data = data; });
    d.querySelectorAll("mark.kwx-hit").forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
    d.querySelectorAll("[id^='kwx-h-']").forEach((h) => h.removeAttribute("id"));
    return d.innerHTML;
  }, []);

  /* What a save writes, as of the latest render: a save runs a moment after the edit that
     asked for it, by when a header/footer change (state set in that same edit) has rendered.
     Reading the values the callback was created with would save the band as it was before. */
  const draftState = useRef(null);
  draftState.current = { name, pageSize, margin, ml, mr, hfOn, firstDiff, headerHtml, footerHtml, headerFirstHtml, footerFirstHtml,
    headerDist, footerDist, evenOdd, headerEvenHtml, footerEvenHtml, pageBorder, customVars };
  const scheduleSave = useCallback(() => {
    clearTimeout(saveTimer.current);
    const save = async () => {
      saveTimer.current = null;
      pendingSave.current = null;
      const st = store();
      if (!st || !editRef.current || loadFailed.current) return;
      const { docKey: key, onSaveState: report } = storeRef.current;
      /* The draft is built now (synchronously), so a save flushed while the
         editor is closing still reads the page before it goes away. */
      const d = draftState.current;
      const draft = JSON.stringify({
        name: d.name, pageSize: d.pageSize, margin: d.margin, ml: d.ml, mr: d.mr, iv: IMPORT_VERSION, html: cleanHtml(),
        hfOn: d.hfOn, firstDiff: d.firstDiff, headerHtml: d.headerHtml, footerHtml: d.footerHtml,
        headerFirstHtml: d.headerFirstHtml, footerFirstHtml: d.footerFirstHtml, headerDist: d.headerDist, footerDist: d.footerDist,
        evenOdd: d.evenOdd, headerEvenHtml: d.headerEvenHtml, footerEvenHtml: d.footerEvenHtml, pageBorder: d.pageBorder,
        variables: d.customVars, at: Date.now(),
      });
      report?.({ status: "saving", at: Date.now() });
      try {
        const result = await st.set(key, draft);
        setDirty(false);
        setSaved(new Date());
        report?.({ status: "saved", at: Date.now(), result });
      } catch (error) {
        /* Not saved (storage full, offline, edited elsewhere…). The document
           still lives in the editor and stays marked unsaved; say why once. */
        report?.({ status: "failed", at: Date.now(), error });
        if (error?.userMessage) setNote(error.userMessage);
      }
    };
    pendingSave.current = save;
    saveTimer.current = setTimeout(save, 1000);
  }, [name, pageSize, margin, ml, mr, cleanHtml, hfOn, firstDiff, headerHtml, footerHtml, headerFirstHtml, footerFirstHtml, headerDist, footerDist, evenOdd, headerEvenHtml, footerEvenHtml, pageBorder, customVars]);

  const touched = useCallback(() => {
    setDirty(true);
    measure();
    refresh();
    scheduleSave();
  }, [measure, refresh, scheduleSave]);

  /* ── boot: restore draft, else seed ──────────────────────────────── */
  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    (async () => {
      let html = SEED;
      try {
        const st = store();
        const r = st && (await st.get(storeRef.current.docKey));
        if (r?.value) {
          const d = JSON.parse(r.value);
          if (d.html && d.html.trim()) {
            html = d.html;
            if (d.name) setName(d.name);
            if (d.pageSize) setPageSize(d.pageSize);
            if (typeof d.margin === "number") setMargin(d.margin);
            if (typeof d.ml === "number") setML(d.ml);
            if (typeof d.mr === "number") setMR(d.mr);
            if (d.hfOn) setHfOn(d.hfOn);
            if (typeof d.firstDiff === "boolean") setFirstDiff(d.firstDiff);
            if (d.headerHtml) setHeaderHtml(d.headerHtml);
            if (d.footerHtml) setFooterHtml(d.footerHtml);
            if (d.headerFirstHtml) setHeaderFirstHtml(d.headerFirstHtml);
            if (d.footerFirstHtml) setFooterFirstHtml(d.footerFirstHtml);
            if (typeof d.evenOdd === "boolean") setEvenOdd(d.evenOdd);
            /* Values loaded from the draft aren't edits: don't let them trigger a save
               (that would write a new revision on every open). Only real changes from
               the starting state reach the effects, so the skip flags are always consumed. */
            if (d.pageBorder && typeof d.pageBorder === "object") { skipPbSave.current = true; setPageBorder(d.pageBorder); }
            const loadedVars = Array.isArray(d.variables) ? d.variables.filter((v) => typeof v === "string" && v.trim()).slice(0, 200) : [];
            if (loadedVars.length) { skipVarsSave.current = true; setCustomVars(loadedVars); }
            if (d.headerEvenHtml) setHeaderEvenHtml(d.headerEvenHtml);
            if (d.footerEvenHtml) setFooterEvenHtml(d.footerEvenHtml);
            if (typeof d.headerDist === "number") setHeaderDist(d.headerDist);
            if (typeof d.footerDist === "number") setFooterDist(d.footerDist);
            setSaved(new Date(d.at || Date.now()));
            /* A draft holds the HTML the importer produced at the time — layout
               fixes made since only reach a document when its .docx is opened again. */
            const imported = /class="[^"]*kwx-w/.test(d.html);
            setNote(imported && d.iv !== IMPORT_VERSION
              ? `Restored your last draft — it was converted from Word by an older version of the importer. Open ${d.name ? `“${d.name}.docx”` : "the .docx"} again to get the latest layout fixes.`
              : "Restored your last draft.");
          }
        }
      } catch (error) {
        /* Nothing stored yet. But a host-supplied storage that failed for any
           other reason (offline, no access…) must not have its document
           replaced by the sample on the next autosave: stop saving instead. */
        if (storeRef.current.storage && !error?.notFound) {
          loadFailed.current = true;
          setNote(error?.userMessage || "Couldn't open this document, so changes here won't be saved. Reload to try again.");
          storeRef.current.onSaveState?.({ status: "failed", at: Date.now(), error });
        }
      }
      if (editRef.current) editRef.current.innerHTML = html;
      try {
        document.execCommand("defaultParagraphSeparator", false, "p");
      } catch { /* older engines */ }
      measure();
      setBooted(true);
    })();
  }, [measure]);
  /* onAutomationReady({ generate }): once the document is loaded and laid out (fonts in, layout
     settled), a host with no one at the screen can drive generation — see automate(). */
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    if (!booted || !onAutomationReady) return;
    let off = false;
    (async () => {
      try { await document.fonts?.ready; } catch { /* fonts API unavailable */ }
      measure();
      for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!off) onAutomationReady({ generate: (job) => automateRef.current(job) });
    })();
    return () => { off = true; };
  }, [booted]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { measure(); }, [pageSize, margin, measure]);
  /* A page-border change is an edit: keep it in the draft. Compared with the
     previous value (not a "first run" flag): React runs effects twice on mount in
     development, and a flag would then save on every open. */
  const prevPb = useRef(pageBorder);
  const skipPbSave = useRef(false);     // set when the value comes from a loaded draft
  useEffect(() => {
    if (prevPb.current === pageBorder) return;
    prevPb.current = pageBorder;
    if (skipPbSave.current) { skipPbSave.current = false; return; }
    setDirty(true);
    scheduleSave();
  }, [pageBorder]); // eslint-disable-line react-hooks/exhaustive-deps
  /* Renaming the document in the title box is an edit too: save it. Only typed
     changes count, not the name a loaded draft sets, so opening a document
     doesn't write a new revision. */
  const nameEdited = useRef(false);
  useEffect(() => {
    if (!nameEdited.current) return;
    nameEdited.current = false;
    scheduleSave();
  }, [name]); // eslint-disable-line react-hooks/exhaustive-deps
  /* So is adding or removing a variable in the Variables panel. */
  const prevVars = useRef(customVars);
  const skipVarsSave = useRef(false);   // set when the list comes from a loaded draft
  useEffect(() => {
    if (prevVars.current === customVars) return;
    prevVars.current = customVars;
    if (skipVarsSave.current) { skipVarsSave.current = false; return; }
    setDirty(true);
    scheduleSave();
  }, [customVars]); // eslint-disable-line react-hooks/exhaustive-deps
  /* Header/footer previews are re-rendered from state: re-tint their variables afterwards. */
  useEffect(() => {
    const id = requestAnimationFrame(paintVariableHighlights);
    return () => cancelAnimationFrame(id);
  }, [headerHtml, footerHtml, headerFirstHtml, footerFirstHtml, headerEvenHtml, footerEvenHtml, hfOn, hfActive, pages, firstDiff, evenOdd]);

  useEffect(() => {
    const ed = editRef.current;
    if (!ed || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(ed);
    return () => ro.disconnect();
  }, [measure]);

  /* Text measured before a web font arrives is measured in the wrong font —
     redo pagination and tab stops once fonts finish loading. */
  useEffect(() => {
    const fs = document.fonts;
    if (!fs) return;
    const h = () => measure();
    fs.ready.then(h);
    fs.addEventListener?.("loadingdone", h);
    return () => fs.removeEventListener?.("loadingdone", h);
  }, [measure]);

  /* Header/footer bands are rendered from HTML strings — lay out their tab
     stops (Word headers lean on centre/right tabs) after each render. */
  useEffect(() => {
    const raf = requestAnimationFrame(() =>
      document.querySelectorAll(".kwx-hf-prev, .kwx-hf-edit").forEach((r) => layoutTabs(r)));
    return () => cancelAnimationFrame(raf);
  }, [headerHtml, footerHtml, headerFirstHtml, footerFirstHtml, headerEvenHtml, footerEvenHtml, hfOn, firstDiff, evenOdd, pages, hfActive, ml, mr, pageSize, zoom, layoutTabs]);

  /* Large pictures decode after the first pass; floats and wraps around them
     move text, so paginate again when each one lands (load doesn't bubble —
     capture it). Coalesced to one pass per frame. */
  useEffect(() => {
    const ed = editRef.current;
    if (!ed) return;
    let raf = 0;
    const h = (e) => {
      if (e.target?.tagName !== "IMG") return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => measure());
    };
    ed.addEventListener("load", h, true);
    return () => { ed.removeEventListener("load", h, true); cancelAnimationFrame(raf); };
  }, [measure]);

  useEffect(() => {
    const h = () => refresh();
    document.addEventListener("selectionchange", h);
    return () => document.removeEventListener("selectionchange", h);
  }, [refresh]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(""), note.length > 80 ? 14000 : 4200);
    return () => clearTimeout(t);
  }, [note]);

  /* ── commands ────────────────────────────────────────────────────── */
  /* Toolbar commands act on whatever is being edited: the open header/footer
     band when one is active, otherwise the page body. */
  const hfLive = () => (hfActive && hfActiveRef.current) || null;
  const activeEd = () => hfLive() || editRef.current;
  const focus = () => activeEd()?.focus();
  const afterEdit = () => (hfLive() ? hfInput() : touched());

  /* Run fn with the document's selection back in place (a picker's text box may have taken focus). */
  const withSel = (fn) => { if (document.activeElement !== activeEd()) { focus(); restoreSelection(); } fn(); };
  const cmd = (c, v = null, css = false) => {
    if (document.activeElement !== activeEd()) { focus(); restoreSelection(); }
    try {
      document.execCommand("styleWithCSS", false, css);
      document.execCommand(c, false, v);
    } catch { /* command unsupported */ }
    afterEdit();
  };

  /* execCommand has no font-size-in-points. Tag with the legacy <font size=7>
     marker, then rewrite those nodes to spans carrying the real style. */
  const restoreSelection = () => {
    const ed = activeEd(), r = savedRange.current;
    if (!ed || !r || !ed.contains(r.commonAncestorContainer)) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  };

  /* prop may be one CSS property, or an object of several (Format Painter). */
  const styleRun = (prop, value) => {
    const props = typeof prop === "object" ? prop : { [prop]: value };
    const ed = activeEd();
    if (!ed) return;
    if (document.activeElement !== ed) { focus(); restoreSelection(); }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    /* Caret with nothing selected: Word applies the size to the word under
       the caret. Do the same, so the size box never silently does nothing. */
    if (sel.isCollapsed && sel.modify) {
      const n = sel.anchorNode;
      const t = n && n.nodeType === 3 ? n.textContent : "";
      const o = sel.anchorOffset;
      if (t && /\w/.test(t[o - 1] || "") && /\w/.test(t[o] || "")) {
        sel.modify("move", "backward", "word");
        sel.modify("extend", "forward", "word");
      }
    }
    if (sel.isCollapsed) {
      /* Truly empty spot: drop in a styled, zero-width anchor and type into it. */
      const s = document.createElement("span");
      Object.assign(s.style, props);
      s.textContent = "​";
      const r = sel.getRangeAt(0);
      r.insertNode(s);
      r.setStart(s.firstChild, 1);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      afterEdit();
      return;
    }
    try {
      document.execCommand("styleWithCSS", false, false);
      document.execCommand("fontSize", false, "7");
    } catch { return; }
    ed.querySelectorAll('font[size="7"]').forEach((f) => {
      const s = document.createElement("span");
      Object.assign(s.style, props);
      while (f.firstChild) s.appendChild(f.firstChild);
      f.replaceWith(s);
      /* Inner runs (every run of an imported Word file has its own size and
         font) would override the new outer span — strip that property there. */
      s.querySelectorAll("[style]").forEach((el) => {
        Object.keys(props).forEach((k) => { el.style[k] = ""; });
        if (!el.getAttribute("style")) el.removeAttribute("style");
        if (el.tagName === "SPAN" && !el.attributes.length) el.replaceWith(...el.childNodes);
      });
    });
    afterEdit();
  };

  /* Word's grow/shrink steps (Ctrl+Shift+> / <) walk the standard size list. */
  const stepSize = (dir) => {
    const cur = fontInfo.pt || 11;
    const next = dir > 0 ? SIZES.find((s) => s > cur) ?? cur + 10 : [...SIZES].reverse().find((s) => s < cur) ?? Math.max(1, cur - 1);
    applySize(next);
  };
  const applySize = (v) => {
    const n = Math.round(parseFloat(v) * 2) / 2;
    setSizeDraft(null);
    if (!(n >= 1 && n <= 1638)) return;
    styleRun("fontSize", `${n}pt`);
    setFontInfo((f) => ({ ...f, pt: n }));
  };

  /* Paragraph styles. Text imported from Word carries its resolved look inline
     (size/font/colour on every run, spacing on the paragraph), which would
     override the new style — so, as Word does when a style is applied, drop
     that imported formatting; bold/italic/underline (real tags) stay.
     In a header/footer only table cells hold paragraphs; the zone line is a
     single tabbed line, so styles there apply to cells only. */
  const BLOCK_SEL = "p,h1,h2,h3,h4,h5,h6,blockquote,pre,li,div";
  const setBlock = (tag) => {
    const root = activeEd();
    if (!root) return;
    if (document.activeElement !== root) { focus(); restoreSelection(); }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    let anchor = sel.anchorNode;
    if (anchor && anchor.nodeType === 3) anchor = anchor.parentElement;
    if (hfLive() && !anchor?.closest("td,th")) return;
    try {
      document.execCommand("formatBlock", false, `<${tag}>`);
    } catch { return; }
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const blocks = new Set();
    let a = sel.anchorNode; if (a && a.nodeType === 3) a = a.parentElement;
    const own = a?.closest(BLOCK_SEL);
    if (own && root.contains(own) && own !== root) blocks.add(own);
    if (range) root.querySelectorAll(BLOCK_SEL).forEach((b) => { if (range.intersectsNode(b) && !b.querySelector(BLOCK_SEL)) blocks.add(b); });
    blocks.forEach((b) => {
      if (b.classList.contains("kwx-pb") || b.classList.contains("kwx-hf") || b.getAttribute("contenteditable") === "false") return;
      resetImportedFormatting(b);
    });
    afterEdit();
  };

  const addLink = () => {
    const sel = window.getSelection();
    const had = sel && String(sel).length > 0;
    const url = window.prompt("Link address", "https://");
    if (!url) return;
    if (had) cmd("createLink", url);
    else cmd("insertHTML", `<a href="${url}">${url}</a>`);
  };

  /* Paragraphs touched by the selection (or holding the caret). */
  const selectedBlocks = () => {
    const root = activeEd();
    const sel = window.getSelection();
    if (!root || !sel || !sel.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const out = new Set();
    let a = sel.anchorNode; if (a && a.nodeType === 3) a = a.parentElement;
    const own = a?.closest?.(BLOCK_SEL);
    if (own && root.contains(own) && own !== root) out.add(own);
    root.querySelectorAll(BLOCK_SEL).forEach((b) => { if (range.intersectsNode(b) && !b.querySelector(BLOCK_SEL)) out.add(b); });
    return [...out].filter((b) => !b.classList.contains("kwx-pb") && !b.classList.contains("kwx-hf") && !b.closest(".kwx-toc, [contenteditable='false']"));
  };

  /* ── line & paragraph spacing ──
     Kept as Word keeps it: twips in data-sp ("before,after,line,rule"), which
     export writes back; margins and line-height are its on-screen form. */
  const blockFont = (b) => (getComputedStyle(b).fontFamily.split(",")[0] || "").replace(/["']/g, "").trim();
  const spacingNow = (b) => {
    const raw = b.getAttribute("data-sp");
    if (raw && /^\d+,\d+,\d+,\w+$/.test(raw)) {
      const [sb, sa, line, rule] = raw.split(",");
      return { sb: +sb, sa: +sa, line: +line, rule };
    }
    /* Not from Word: read the stylesheet's spacing (layout may have pushed margin-top, so reset it to read). */
    const pushed = b.style.marginTop;
    b.style.marginTop = b.getAttribute("data-mt") || "";
    const cs = getComputedStyle(b);
    const tw = (px) => Math.round((parseFloat(px) || 0) * 15);
    const fs = parseFloat(cs.fontSize) || 14.67, lh = parseFloat(cs.lineHeight);
    /* No line height of its own: export leaves it to Normal, which is Word's 1.15 (276). */
    const line = b.style.lineHeight && Number.isFinite(lh) ? Math.round((lh / fs / lineMetric(blockFont(b))) * 240) : 276;
    const sp = { sb: tw(cs.marginTop), sa: tw(cs.marginBottom), line, rule: "auto" };
    b.style.marginTop = pushed;
    return sp;
  };
  const writeSpacing = (b, n) => {
    b.setAttribute("data-sp", `${n.sb},${n.sa},${n.line},${n.rule}`);
    b.style.marginTop = `${n.sb / 20}pt`;
    b.setAttribute("data-mt", b.style.marginTop);
    b.style.marginBottom = `${n.sa / 20}pt`;
    const single = (parseFloat(getComputedStyle(b).fontSize) || 14.67) * lineMetric(blockFont(b));   // px
    b.style.lineHeight = n.rule === "auto" ? String(+((n.line / 240) * lineMetric(blockFont(b))).toFixed(3))
      : n.rule === "atLeast" ? `${Math.max(n.line / 20, single * 0.75).toFixed(2)}pt`   // "at least": never below single
      : `${n.line / 20}pt`;
  };
  const setSpacing = (patch, blocksIn = null) => {
    if (!blocksIn && document.activeElement !== activeEd()) { focus(); restoreSelection(); }
    const blocks = blocksIn || selectedBlocks();
    if (!blocks.length) return;
    blocks.forEach((b) => {
      const cur = spacingNow(b);
      writeSpacing(b, { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) });
    });
    afterEdit();
  };
  const spacingInfo = () => {
    const b = selectedBlocks()[0];
    return b ? spacingNow(b) : null;
  };

  /* ── Paragraph dialog (Word's Indents and Spacing tab) ──
     Indents in inches, spacing in points, as Word shows them. */
  const [paraDlg, setParaDlg] = useState(null);
  const paraBlocks = useRef([]);
  const openParagraph = () => {
    if (document.activeElement !== activeEd()) { focus(); restoreSelection(); }
    const blocks = selectedBlocks();
    if (!blocks.length) return;
    paraBlocks.current = blocks;
    const b = blocks[0];
    const sp = spacingNow(b);
    const cs = getComputedStyle(b);
    const inch = (px) => +((parseFloat(px) || 0) / 96).toFixed(2);
    const first = parseFloat(b.style.textIndent) || 0;
    const ta = cs.textAlign;
    const ruleKey = sp.rule === "exact" ? "exact" : sp.rule === "atLeast" ? "atLeast"
      : Math.abs(sp.line - 240) <= 3 ? "single" : Math.abs(sp.line - 360) <= 3 ? "1.5" : Math.abs(sp.line - 480) <= 3 ? "double" : "multiple";
    setParaDlg({
      align: ta === "center" ? "center" : ta === "right" || ta === "end" ? "right" : ta === "justify" ? "justify" : "left",
      left: inch(b.style.marginLeft), right: inch(b.style.marginRight),
      special: first > 0 ? "first" : first < 0 ? "hanging" : "none", by: Math.abs(+(first / 96).toFixed(2)) || 0.5,
      before: sp.sb / 20, after: sp.sa / 20,
      rule: ruleKey, at: sp.rule === "auto" ? +(sp.line / 240).toFixed(2) : sp.line / 20,
    });
  };
  const applyParagraph = () => {
    const d = paraDlg;
    const blocks = paraBlocks.current.filter((b) => b.isConnected);
    setParaDlg(null);
    if (!d || !blocks.length) return;
    const num = (v, lo, hi) => Math.min(hi, Math.max(lo, parseFloat(v) || 0));
    const line = d.rule === "single" ? 240 : d.rule === "1.5" ? 360 : d.rule === "double" ? 480
      : d.rule === "multiple" ? Math.round(num(d.at, 0.06, 132) * 240) : Math.round(num(d.at, 0.7, 1584) * 20);
    const rule = d.rule === "exact" ? "exact" : d.rule === "atLeast" ? "atLeast" : "auto";
    blocks.forEach((b) => {
      b.style.textAlign = d.align === "left" ? "" : d.align;
      const isLi = b.tagName === "LI";
      if (!isLi) {
        const L = num(d.left, -5, 20) * 96, R = num(d.right, -5, 20) * 96, by = num(d.by, 0, 20) * 96;
        b.style.marginLeft = L ? `${L.toFixed(1)}px` : "";
        b.style.marginRight = R ? `${R.toFixed(1)}px` : "";
        b.style.textIndent = d.special === "first" ? `${by.toFixed(1)}px` : d.special === "hanging" ? `${(-by).toFixed(1)}px` : "";
        /* A hanging indent hangs the first line out to the left of the text. */
        if (d.special === "hanging" && L < by) b.style.marginLeft = `${by.toFixed(1)}px`;
      }
      writeSpacing(b, { sb: Math.round(num(d.before, 0, 1584) * 20), sa: Math.round(num(d.after, 0, 1584) * 20), line, rule });
      if (!b.getAttribute("style")) b.removeAttribute("style");
    });
    focus();
    afterEdit();
  };

  /* ── change case ── works across runs, so formatting stays put. */
  const changeCase = (mode) => {
    const root = activeEd();
    if (!root) return;
    if (document.activeElement !== root) { focus(); restoreSelection(); }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    if (sel.isCollapsed && sel.modify) { sel.modify("move", "backward", "word"); sel.modify("extend", "forward", "word"); }
    const r = sel.getRangeAt(0);
    if (r.collapsed) return;
    const { startContainer: sc, startOffset: so, endContainer: ec, endOffset: eo } = r;
    let top = r.commonAncestorContainer;
    if (top.nodeType === 3) top = top.parentNode;
    const parts = [];
    const w = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!r.intersectsNode(n) || n.parentElement.closest(".kwx-fld, .kwx-tab, [contenteditable='false']")) continue;
      parts.push([n, n === sc ? so : 0, n === ec ? eo : n.data.length]);
    }
    const all = parts.map(([n, a, b]) => n.data.slice(a, b)).join("");
    /* Per character, so every run keeps its length (ß → SS would shift the runs). */
    const up = (c) => { const u = c.toUpperCase(); return u.length === 1 ? u : c; };
    const lo = (c) => { const l = c.toLowerCase(); return l.length === 1 ? l : c; };
    const isL = (c) => /\p{L}/u.test(c), isW = (c) => /[\p{L}\p{N}'’]/u.test(c);
    let out = "";
    let sentenceStart = true;
    for (let i = 0; i < all.length; i++) {
      const c = all[i], prev = all[i - 1] || "";
      if (mode === "upper") out += up(c);
      else if (mode === "lower") out += lo(c);
      else if (mode === "toggle") out += c === up(c) ? lo(c) : up(c);
      else if (mode === "title") out += isL(c) && !isW(prev) ? up(c) : lo(c);
      else { // sentence
        if (isL(c)) { out += sentenceStart ? up(c) : lo(c); sentenceStart = false; }
        else { out += c; if (/[.!?\n]/.test(c)) sentenceStart = true; }
      }
    }
    /* Replace run by run through the editing commands — last run first, so
       earlier offsets hold — which keeps each run's formatting and lets Ctrl+Z undo it. */
    let pos = 0;
    const jobs = parts.map(([n, a, b]) => { const j = [n, a, b, out.slice(pos, pos + b - a)]; pos += b - a; return j; });
    let undoable = true;
    for (const [n, a, b, txt] of jobs.reverse()) {
      if (n.data.slice(a, b) === txt) continue;
      const rr = document.createRange();
      rr.setStart(n, a); rr.setEnd(n, b);
      sel.removeAllRanges(); sel.addRange(rr);
      let ok = false;
      try { ok = undoable && document.execCommand("insertText", false, txt); } catch { ok = false; }
      if (!ok) { undoable = false; n.data = n.data.slice(0, a) + txt + n.data.slice(b); }
    }
    try {
      const nr = document.createRange();
      nr.setStart(sc, so); nr.setEnd(ec, eo);
      sel.removeAllRanges(); sel.addRange(nr);
    } catch { /* selection could not be restored */ }
    afterEdit();
  };

  /* Shift+F3, as in Word: lower → UPPER → Capitalize Each Word → lower… */
  const cycleCase = () => {
    const t = String(window.getSelection() || "");
    const letters = t.replace(/[^\p{L}]/gu, "");
    if (!letters) return changeCase("upper");
    if (letters === letters.toUpperCase()) return changeCase("title");
    if (letters === letters.toLowerCase()) return changeCase("upper");
    return changeCase("lower");
  };

  /* ── Format Painter ── click: copy the look at the caret and paint it on the
     next selection; double-click: keep painting until Esc or a second click. */
  const [painter, setPainter] = useState(null);
  const [spInfo, setSpInfo] = useState(null);   // spacing of the paragraph at the caret, read when the menu opens
  const grabFormat = () => {
    const sel = window.getSelection();
    let n = sel?.anchorNode;
    if (!n || !activeEd()?.contains(n)) return null;
    if (n.nodeType === 3) n = n.parentElement;
    const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
    const cs = getComputedStyle(n);
    let bg = null;
    for (let e = n; e && !e.matches(BLOCK_SEL) && e !== activeEd(); e = e.parentElement) {
      const b = getComputedStyle(e).backgroundColor;
      if (b && b !== "transparent" && !/rgba\(.*,\s*0\)$/.test(b)) { bg = b; break; }
    }
    const blk = n.closest(BLOCK_SEL);
    return {
      bold: q("bold"), italic: q("italic"), underline: q("underline"), strikeThrough: q("strikeThrough"),
      superscript: q("superscript"), subscript: q("subscript"),
      color: cs.color, bg, fontSize: `${Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2}pt`, fontFamily: cs.fontFamily,
      align: blk ? getComputedStyle(blk).textAlign : null,
      /* Paragraph formatting rides along, as in Word: spacing, line height, indents. */
      para: blk && !blk.closest(".kwx-toc") ? {
        sp: spacingNow(blk), tag: blk.tagName,
        ml: blk.tagName === "LI" ? null : blk.style.marginLeft, mr: blk.style.marginRight, ti: blk.style.textIndent,
      } : null,
    };
  };
  const startPainter = (sticky) => {
    if (painter && !sticky) { setPainter(null); return; }
    if (document.activeElement !== activeEd()) restoreSelection();
    const fmt = grabFormat();
    if (fmt) setPainter({ fmt, sticky });
  };
  const paint = () => {
    if (!painter) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !activeEd()?.contains(sel.anchorNode)) return;
    if (sel.isCollapsed && sel.modify) { sel.modify("move", "backward", "word"); sel.modify("extend", "forward", "word"); }
    if (sel.isCollapsed) return;
    const f = painter.fmt;
    const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
    try {
      document.execCommand("styleWithCSS", false, false);
      ["bold", "italic", "underline", "strikeThrough", "superscript", "subscript"].forEach((c) => {
        if (q(c) !== f[c]) document.execCommand(c, false, null);
      });
      document.execCommand("styleWithCSS", false, true);
      document.execCommand("foreColor", false, f.color);
      document.execCommand("hiliteColor", false, f.bg || "transparent");
    } catch { /* command unsupported */ }
    const targets = selectedBlocks();
    if (f.align && /^(left|center|right|justify|start|end)$/.test(f.align)) {
      targets.forEach((b) => { b.style.textAlign = f.align === "start" ? "left" : f.align === "end" ? "right" : f.align; });
    }
    if (f.para) {
      targets.forEach((b) => {
        writeSpacing(b, f.para.sp);
        if (b.tagName !== "LI" && f.para.ml !== null) {
          b.style.marginLeft = f.para.ml || "";
          b.style.marginRight = f.para.mr || "";
          b.style.textIndent = f.para.ti || "";
        }
      });
    }
    styleRun({ fontSize: f.fontSize, fontFamily: f.fontFamily });
    if (!painter.sticky) setPainter(null);
  };

  /* ── equations ── a non-editable object carrying its source (data-tex);
     click one to edit it, export writes Word's own equation format. */
  const [eqDlg, setEqDlg] = useState(null);     // { tex, display, target }
  const eqInput = useRef(null);
  const openEquation = (target = null) => {
    setPop(null);
    if (target) setEqDlg({ tex: target.getAttribute("data-tex") || "", display: target.getAttribute("data-display") === "1", target });
    else {
      if (document.activeElement !== activeEd()) restoreSelection();
      const s = window.getSelection();
      if (s && s.rangeCount && activeEd()?.contains(s.anchorNode)) savedRange.current = s.getRangeAt(0).cloneRange();
      setEqDlg({ tex: "", display: false, target: null });
    }
  };
  const applyEquation = () => {
    const d = eqDlg;
    setEqDlg(null);
    if (!d) return;
    const tex = d.tex.trim();
    if (d.target) {
      if (!d.target.isConnected) return;
      if (!tex) { d.target.remove(); afterEdit(); return; }
      const t = document.createElement("template");
      t.innerHTML = eqHtml(tex, d.display);
      d.target.replaceWith(t.content.firstChild);
      afterEdit();
      return;
    }
    if (!tex) return;
    withSel(() => {
      try { document.execCommand("insertHTML", false, eqHtml(tex, d.display)); } catch { /* unsupported */ }
      afterEdit();
    });
  };
  const deleteEquation = () => {
    const d = eqDlg;
    setEqDlg(null);
    if (d?.target?.isConnected) { d.target.remove(); afterEdit(); }
  };
  /* Put a snippet into the source at the caret; "‸" marks where the caret goes
     (any selected source text lands there, e.g. select "a+b", click √ → \sqrt{a+b}). */
  const eqSnippet = (snip) => {
    const ta = eqInput.current;
    const tex = eqDlg?.tex || "";
    const a = ta ? ta.selectionStart : tex.length, z = ta ? ta.selectionEnd : tex.length;
    const picked = tex.slice(a, z);
    const bar = snip.indexOf("‸");
    const ins = bar >= 0 ? snip.slice(0, bar) + picked + snip.slice(bar + 1) : snip;
    const caret = a + (bar >= 0 ? bar + picked.length : ins.length);
    setEqDlg((d) => ({ ...d, tex: tex.slice(0, a) + ins + tex.slice(z) }));
    requestAnimationFrame(() => { if (eqInput.current) { eqInput.current.focus(); eqInput.current.setSelectionRange(caret, caret); } });
  };

  /* ── template variables ── */
  /* Type ${name} at the caret: exactly like typing, so it takes the formatting of
     the text there (font, size, colour, bold…) and Ctrl+Z removes it. */
  const insertVariable = (name) => {
    const clean = String(name || "").trim();
    if (!clean) return;
    withSel(() => {
      try { document.execCommand("insertText", false, varToken(clean)); } catch { /* unsupported */ }
      afterEdit();
    });
  };
  /* Variables used in headers and footers count too (their HTML lives in state). */
  const hfVars = useMemo(() => countVars(
    [headerHtml, footerHtml, headerFirstHtml, footerFirstHtml, headerEvenHtml, footerEvenHtml]
      .join("\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ")),
  [headerHtml, footerHtml, headerFirstHtml, footerFirstHtml, headerEvenHtml, footerEvenHtml]);
  /* The panel's rows: your variables, then ones found in the document, then built-ins. */
  const varRows = useMemo(() => {
    const uses = (n) => (bodyVars.get(n) || 0) + (hfVars.get(n) || 0);
    const seen = new Set();
    const rows = [];
    const add = (name, group, hint = "") => {
      const k = name.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      rows.push({ name, group, hint, count: uses(name) });
    };
    customVars.forEach((n) => add(n, "custom"));
    [...new Set([...bodyVars.keys(), ...hfVars.keys()])].sort((a, b) => a.localeCompare(b))
      .forEach((n) => add(n, "document"));
    BUILTIN_VARS.forEach((b) => add(b.name, "builtin", b.hint));
    const q = varQuery.trim().toLowerCase();
    return q ? rows.filter((r) => r.name.toLowerCase().includes(q)) : rows;
  }, [customVars, bodyVars, hfVars, varQuery]);
  const addVariable = (e) => {
    e?.preventDefault();
    const n = newVar.trim().replace(/\s+/g, " ");
    if (!n) { setVarErr("Enter a name."); return; }
    if (/[${}]/.test(n)) { setVarErr("Leave out $, { and }: they're added for you."); return; }
    if (n.length > MAX_VAR_LEN) { setVarErr(`Use at most ${MAX_VAR_LEN} characters.`); return; }
    const all = [...customVars, ...BUILTIN_VARS.map((b) => b.name)];
    if (all.some((v) => v.toLowerCase() === n.toLowerCase())) { setVarErr("That variable is already in the list."); return; }
    setCustomVars((v) => [...v, n]);
    setNewVar("");
    setVarErr(null);
  };
  /* Removing a variable from the list leaves its uses in the document alone. */
  const removeVariable = (n) => setCustomVars((v) => v.filter((x) => x !== n));

  /* ── table of contents ── a live block, rebuilt from the headings by measure(). */
  const insertToc = () => {
    if (hfLive()) return;
    if (document.activeElement !== editRef.current) { editRef.current?.focus(); restoreSelection(); }
    try {
      document.execCommand("insertHTML", false,
        '<div class="kwx-toc" contenteditable="false" data-levels="3"><p class="kwx-toc-h">Contents</p></div><p><br></p>');
    } catch { return; }
    touched();
  };

  /* Page break — inserted as a real element, selectable and deletable. */
  const insertBreak = () => {
    focus();
    try {
      document.execCommand("insertHTML", false,
        '<div class="kwx-pb" contenteditable="false" data-pb="1"></div><p><br></p>');
    } catch { return; }
    touched();
  };

  const onDocClick = (e) => {
    if (hfActive) setHfActive(null);
    /* An equation: open it for editing. */
    const eqEl = e.target.closest?.(".kwx-eq");
    if (eqEl && editRef.current?.contains(eqEl)) { openEquation(eqEl); return; }
    /* Table of contents entry: jump to its heading. */
    const te = e.target.closest?.(".kwx-toc-e");
    if (te) {
      const toc = te.closest(".kwx-toc");
      const max = +toc.getAttribute("data-levels") || 3;
      const hs = Array.from(editRef.current.children).filter((h) => /^H[1-6]$/.test(h.tagName) && +h.tagName[1] <= max && h.textContent.trim());
      const h = hs[+te.getAttribute("data-i")];
      if (h) {
        h.scrollIntoView({ behavior: "smooth", block: "center" });
        const r = document.createRange(); r.selectNodeContents(h); r.collapse(true);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      }
      return;
    }
    /* Pictures & placeholders: click selects (frame + handles); clicking a
       selected placeholder again opens the picture chooser. */
    const pic = e.target.closest?.("img, .kwx-ph");
    if (pic && editRef.current?.contains(pic)) {
      if (pic.classList.contains("kwx-ph") && selPic.current === pic) { fillTarget.current = pic; imgRef.current?.click(); return; }
      selectPicture(pic);
      return;
    }
    clearPicture();
    const pb = e.target.closest?.(".kwx-pb");
    editRef.current?.querySelectorAll(".kwx-pb.sel").forEach((n) => n.classList.remove("sel"));
    if (pb) pb.classList.add("sel");
  };

  /* Backspace/Delete on a selected break removes it. */
  const breakKeys = (e) => {
    if (e.key !== "Backspace" && e.key !== "Delete") return false;
    const sel = editRef.current?.querySelector(".kwx-pb.sel");
    if (!sel) return false;
    e.preventDefault();
    sel.remove();
    touched();
    return true;
  };

  const insertTable = () => {
    const cells = (n, tag) =>
      Array.from({ length: n }, () => `<${tag}>&nbsp;</${tag}>`).join("");
    /* Header/footer: the band's first line is a left/centre/right tabbed line
       (inline zones — a table can't live inside it), so the table goes in as
       its own block right after that line — or after the table the caret is in. */
    const hf = hfLive();
    if (hf) {
      const sel = window.getSelection();
      let n = sel && sel.anchorNode;
      if (n && n.nodeType === 3) n = n.parentElement;
      const after = (n && hf.contains(n) && n.closest(".kwx-hf, table")) || hf.querySelector(".kwx-hf") || hf.lastChild;
      const t = document.createElement("table");
      t.className = "kwx-hft";
      t.innerHTML = `<tbody><tr>${cells(3, "td")}</tr><tr>${cells(3, "td")}</tr></tbody>`;
      if (after && after.parentNode === hf) hf.insertBefore(t, after.nextSibling); else hf.appendChild(t);
      const first = t.querySelector("td");
      const r = document.createRange(); r.selectNodeContents(first); r.collapse(true);
      sel.removeAllRanges(); sel.addRange(r);
      hf.focus();
      hfInput();
      return;
    }
    const html =
      `<table><thead><tr>${cells(3, "th")}</tr></thead><tbody>` +
      `<tr>${cells(3, "td")}</tr><tr>${cells(3, "td")}</tr>` +
      `</tbody></table><p>&nbsp;</p>`;
    cmd("insertHTML", html);
  };

  /* Read a picture file → { src, w, h } with its natural size fitted to the text column. */
  const loadPicture = (file, maxW = contentW) => new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => {
      const im = new Image();
      im.onload = () => {
        let w = im.naturalWidth || 320, h = im.naturalHeight || 200;
        if (w > maxW) { h = Math.round((h * maxW) / w); w = Math.round(maxW); }
        resolve({ src: r.result, w, h });
      };
      im.onerror = () => resolve({ src: r.result, w: 0, h: 0 });
      im.src = r.result;
    };
    r.readAsDataURL(file);
  });

  const pickImage = async (file) => {
    /* A placeholder (or picture) waiting to be filled takes the new picture at its own width. */
    const target = fillTarget.current;
    fillTarget.current = null;
    const pic = await loadPicture(file);
    if (target && target.isConnected) {
      const w = Math.round(parseFloat(target.style.width) || target.width || pic.w);
      const h = pic.w ? Math.round((pic.h * w) / pic.w) : Math.round(parseFloat(target.style.height) || target.height || pic.h);
      const img = document.createElement("img");
      img.src = pic.src; img.alt = "";
      img.setAttribute("width", String(w)); img.setAttribute("height", String(h));
      img.style.maxWidth = "none";
      copyPlacement(target, img);
      target.replaceWith(img);
      selectPicture(img);
      afterEdit();
      return;
    }
    const size = pic.w ? ` width="${pic.w}" height="${pic.h}"` : "";
    cmd("insertHTML", `<img src="${pic.src}" alt=""${size}>`);
  };

  /* ── pictures: select, resize, place; placeholders ───────────────────
     Clicking a picture (or placeholder) in the page selects it: a frame with
     corner handles (drag = resize, aspect kept) and a small toolbar for
     in-line / left / centre / right / wrap-left / wrap-right placement. */
  const fillTarget = useRef(null);
  const selPic = useRef(null);
  const [picBox, setPicBox] = useState(null);   // { x, y, w, h, ph, mode } in page-stack px
  const pagesRef = useRef(null);

  const placePicBox = useCallback(() => {
    const el = selPic.current, host = pagesRef.current;
    if (!el || !el.isConnected || !host) { selPic.current = null; setPicBox(null); return; }
    const hr = host.getBoundingClientRect(), r = el.getBoundingClientRect();
    const z = (host.offsetWidth && hr.width / host.offsetWidth) || 1;
    const mode = el.getAttribute("data-anchor") === "1" ? `wrap-${el.style.cssFloat}` : el.getAttribute("data-anchor") === "abs" ? "free" : "inline";
    /* In a header/footer's left·centre·right line, alignment = slot; no text wrapping there. */
    const zone = el.closest(".kwx-hf .z");
    const slot = zone ? (zone.classList.contains("c") ? "center" : zone.classList.contains("r") ? "right" : "left") : null;
    setPicBox({ x: (r.left - hr.left) / z, y: (r.top - hr.top) / z, w: r.width / z, h: r.height / z, ph: el.classList.contains("kwx-ph"), mode, slot });
  }, []);

  const selectPicture = (el) => {
    selPic.current = el;
    const sel = window.getSelection();
    try { const r = document.createRange(); r.selectNode(el); sel.removeAllRanges(); sel.addRange(r); } catch { /* detached */ }
    placePicBox();
  };
  const clearPicture = () => { if (selPic.current || picBox) { selPic.current = null; setPicBox(null); } };

  /* Drop any imported/previous placement so a new one starts clean. */
  const ANCHOR_ATTRS = ["data-anchor", "data-ax", "data-ar", "data-y", "data-dist", "data-halign", "data-dt", "data-db", "data-tbk"];
  const resetPlacement = (el) => {
    ["position", "left", "top", "z-index", "float", "margin", "margin-top", "margin-bottom", "margin-left", "margin-right", "display"]
      .forEach((p) => el.style.removeProperty(p));
    ANCHOR_ATTRS.forEach((a) => el.removeAttribute(a));
  };
  function copyPlacement(from, to) {
    ANCHOR_ATTRS.forEach((a) => { const v = from.getAttribute(a); if (v !== null) to.setAttribute(a, v); });
    ["position", "left", "top", "z-index", "float", "margin-top", "margin-bottom", "margin-left", "margin-right", "display"]
      .forEach((p) => { const v = from.style.getPropertyValue(p); if (v) to.style.setProperty(p, v); });
  }

  const placePicture = (how) => {
    const el = selPic.current;
    if (!el) return;
    /* The page body or an open header/footer band. */
    const root = el.closest(".kwx-doc, .kwx-hf-edit") || editRef.current;
    if (el.parentElement === root) wrapLoosePictures(root);
    /* Header/footer left·centre·right line: alignment = which slot it sits in. */
    const zoneLine = el.closest(".kwx-hf");
    if (zoneLine && root.contains(zoneLine)) {
      resetPlacement(el);
      const slot = how === "center" ? "c" : how === "right" ? "r" : how === "left" ? "l" : null;
      const target = slot && zoneLine.querySelector(`.z.${slot}`);
      if (target && !target.contains(el)) {
        target.querySelectorAll(":scope > br").forEach((b) => b.remove()); // empty-slot caret placeholder
        target.appendChild(el);
      }
      afterEdit();
      requestAnimationFrame(placePicBox);
      return;
    }
    const block = el.closest("p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,div:not(.kwx-doc):not(.kwx-hf-edit)");
    resetPlacement(el);
    if (how === "wrap-left" || how === "wrap-right") {
      /* Text flows around it — exported to Word as square wrapping aligned to that margin. */
      const side = how === "wrap-left" ? "left" : "right";
      el.style.cssFloat = side;
      el.style.margin = side === "left" ? "0 12px 6px 0" : "0 0 6px 12px";
      el.setAttribute("data-anchor", "1");
      el.setAttribute("data-halign", side);
      el.setAttribute("data-y", "0");
      el.setAttribute("data-ax", "0");
      el.setAttribute("data-dist", side === "left" ? "0,6,0,12" : "0,6,12,0");
      if (block && block !== root) block.style.position = "relative";
    } else if (block && block !== root && how !== "inline") {
      block.style.textAlign = how; // left / center / right — in line with text, like Word's paragraph alignment
    }
    afterEdit();
    requestAnimationFrame(placePicBox);
  };

  const pictureSize = (mode) => {
    const el = selPic.current;
    if (!el) return;
    if (mode === "original" && el.tagName === "IMG" && el.naturalWidth) {
      let w = el.naturalWidth, h = el.naturalHeight;
      if (w > contentW) { h = Math.round((h * contentW) / w); w = contentW; }
      el.setAttribute("width", String(w)); el.setAttribute("height", String(h));
    } else if (mode === "full") {
      const r = (el.getBoundingClientRect().height / el.getBoundingClientRect().width) || 0.625;
      setPicSize(el, contentW, Math.round(contentW * r));
    }
    afterEdit();
    requestAnimationFrame(placePicBox);
  };
  const setPicSize = (el, w, h) => {
    if (el.tagName === "IMG") {
      el.setAttribute("width", String(Math.round(w)));
      el.setAttribute("height", String(Math.round(h)));
      el.style.maxWidth = "none";
    } else {
      el.style.width = `${Math.round(w)}px`;
      el.style.height = `${Math.round(h)}px`;
    }
  };
  const deletePicture = () => {
    const el = selPic.current;
    if (!el) return;
    el.remove();
    clearPicture();
    afterEdit();
  };
  const replacePicture = () => {
    if (!selPic.current) return;
    fillTarget.current = selPic.current;
    imgRef.current?.click();
  };

  /* Corner-handle resize: aspect ratio kept; width clamped to the column. */
  const startResize = (e, corner) => {
    const el = selPic.current;
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    const r0 = el.getBoundingClientRect();
    const host = pagesRef.current;
    const z = (host && host.offsetWidth && host.getBoundingClientRect().width / host.offsetWidth) || 1;
    const w0 = r0.width / z, h0 = r0.height / z, ratio = h0 / (w0 || 1), x0 = e.clientX;
    const dir = corner.includes("w") ? -1 : 1;
    const move = (ev) => {
      const w = Math.max(16, Math.min(contentW, w0 + ((ev.clientX - x0) / z) * dir));
      setPicSize(el, w, w * ratio);
      placePicBox();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      afterEdit();
      placePicBox();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  /* Picture placeholder: an empty frame that becomes a picture when filled. */
  const insertPlaceholder = () => {
    const w = Math.min(320, contentW), h = Math.round(w * 0.625);
    cmd("insertHTML",
      `<span class="kwx-ph" contenteditable="false" data-ph="1" style="width:${w}px;height:${h}px">` +
      `<span class="kwx-ph-in">Click to add a picture</span></span>&nbsp;`);
  };

  /* Keep the frame on the picture as the document reflows; a header/footer
     band closing unmounts its picture, which drops the frame. */
  useEffect(() => {
    if (!selPic.current) return;
    const raf = requestAnimationFrame(placePicBox);
    return () => cancelAnimationFrame(raf);
  }, [pages, zoom, ml, mr, pageSize, hfActive, hfH, placePicBox]);

  /* Clicks inside an open header/footer band: same picture handling as the page. */
  const onHfClick = (e) => {
    const hf = hfActiveRef.current;
    const eqEl = e.target.closest?.(".kwx-eq");
    if (eqEl && hf?.contains(eqEl)) { openEquation(eqEl); return; }
    const pic = e.target.closest?.("img, .kwx-ph");
    if (pic && hf?.contains(pic)) {
      if (pic.classList.contains("kwx-ph") && selPic.current === pic) { fillTarget.current = pic; imgRef.current?.click(); return; }
      selectPicture(pic);
      return;
    }
    clearPicture();
  };

  /* table tools */
  const cell = () => {
    const s = window.getSelection();
    let n = s && s.anchorNode;
    if (n && n.nodeType === 3) n = n.parentElement;
    return n && activeEd()?.contains(n) ? n.closest("td,th") : null;
  };
  /* The table at the caret, its grid, and the cells the selection covers
     (drag across cells to select several). */
  const tableSel = () => {
    const c = cell();
    if (!c) return null;
    const table = c.closest("table");
    const g = tableGrid(table);
    const s = window.getSelection();
    const r = s && s.rangeCount ? s.getRangeAt(0) : null;
    /* As in Word, the cell where the selection starts and the one where it
       ends are opposite corners of a rectangle of cells. */
    const own = (n) => {
      let e = n && (n.nodeType === 3 ? n.parentElement : n);
      while (e && !(g.pos.has(e))) e = e.parentElement?.closest("td,th") || null;
      return e;
    };
    let cells = [c];
    if (r && !r.collapsed) {
      const a = own(r.startContainer.nodeType === 1 ? r.startContainer.childNodes[r.startOffset] || r.startContainer : r.startContainer) || c;
      let z = own(r.endContainer);
      /* A drag that ends at the very start of a cell doesn't take that cell. */
      if (z && z !== a) {
        const pre = document.createRange();
        pre.setStart(z, 0); pre.setEnd(r.endContainer, r.endOffset);
        if (!pre.toString()) { const order = [...g.pos.keys()]; z = order[order.indexOf(z) - 1] || z; }
      }
      cells = [a, z || a];
    }
    /* The rectangle those cells span, grown until no merged cell sticks out. */
    let r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
    const grow = (x) => { const p = g.pos.get(x); if (!p) return; r0 = Math.min(r0, p.r); c0 = Math.min(c0, p.c); r1 = Math.max(r1, p.r + p.rs - 1); c1 = Math.max(c1, p.c + p.cs - 1); };
    cells.forEach(grow);
    for (let changed = true; changed;) {
      changed = false;
      const b = [r0, c0, r1, c1];
      for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) if (g.m[rr]?.[cc]) grow(g.m[rr][cc]);
      if (b.join() !== [r0, c0, r1, c1].join()) changed = true;
    }
    const inRect = [...new Set(g.m.slice(r0, r1 + 1).flatMap((row) => row.slice(c0, c1 + 1)).filter(Boolean))];
    return { c, table, g, cells, rect: { r0, c0, r1, c1 }, inRect };
  };

  /* An empty cell shaped like tpl: same cell look and paragraph formatting, no text. */
  const blankLike = (tpl, tag) => {
    const td = document.createElement(tag || tpl?.tagName || "td");
    if (tpl) {
      const st = tpl.getAttribute("style");
      if (st) td.setAttribute("style", st);
    }
    const para = tpl?.querySelector(":scope > p");
    if (para) {
      const p = para.cloneNode(false);
      p.removeAttribute("id");
      p.appendChild(document.createElement("br"));
      td.appendChild(p);
    } else td.appendChild(document.createElement("br"));
    return td;
  };
  /* The cell in row r that a new cell for grid column k goes in front of. */
  const cellAtOrAfter = (g, r, k) => Array.from(g.rows[r].cells).find((x) => g.pos.get(x).c >= k) || null;

  /* Column widths in px (from <colgroup>, else measured), made explicit so
     they can be edited — and exported as they look. */
  const ensureCols = (table, g) => {
    let ws = colWidthsPx(table, g.cols);
    if (!ws) {
      const sc = (editRef.current && editRef.current.offsetWidth && editRef.current.getBoundingClientRect().width / editRef.current.offsetWidth) || 1;
      ws = Array.from({ length: g.cols }, (_, c) => {
        const one = g.m.map((row) => row[c]).find((x) => x && g.pos.get(x).cs === 1);
        return one ? one.getBoundingClientRect().width / sc : 0;
      });
      const known = ws.filter((w) => w > 0);
      const rest = (table.getBoundingClientRect().width / sc) - known.reduce((a, b) => a + b, 0);
      const miss = ws.length - known.length;
      ws = ws.map((w) => (w > 0 ? w : Math.max(24, miss ? rest / miss : 60)));
      table.querySelectorAll(":scope > colgroup").forEach((x) => x.remove());
      const cg = document.createElement("colgroup");
      ws.forEach((w) => { const col = document.createElement("col"); col.style.width = `${w.toFixed(1)}px`; cg.appendChild(col); });
      table.insertBefore(cg, table.firstChild);
    }
    table.style.tableLayout = "fixed";
    table.style.width = `${ws.reduce((a, b) => a + b, 0).toFixed(1)}px`;
    return Array.from(table.querySelectorAll(":scope > colgroup > col"));
  };

  const insertRowAt = (g, k, tplRow) => {
    const host = g.rows[k] || g.rows[k - 1];
    const tag = host.parentElement.tagName === "THEAD" && g.rows[k] ? "th" : "td";
    const tr = document.createElement("tr");
    const bumped = new Set();
    for (let c = 0; c < g.cols;) {
      const tpl = g.m[tplRow][c];
      if (!tpl) { tr.appendChild(blankLike(null, "td")); c++; continue; }
      const p = g.pos.get(tpl);
      if (p.r < k && p.r + p.rs > k) {           // a merged cell spanning the new row's line: it grows
        if (!bumped.has(tpl)) { tpl.rowSpan = p.rs + 1; bumped.add(tpl); }
      } else {
        const td = blankLike(tpl, tag === "th" ? "th" : "td");
        if (p.cs > 1) td.colSpan = p.cs;
        tr.appendChild(td);
      }
      c += p.cs;
    }
    if (g.rows[k] && g.rows[k].parentElement === host.parentElement) host.parentElement.insertBefore(tr, g.rows[k]);
    else if (g.rows[k]) g.rows[k].parentElement.insertBefore(tr, g.rows[k]);
    else g.rows[k - 1].parentElement.appendChild(tr);
    return tr;
  };

  const insertColAt = (table, g, k, tplCol) => {
    const cols = colWidthsPx(table, g.cols) ? ensureCols(table, g) : null;
    const bumped = new Set();
    g.rows.forEach((tr, r) => {
      const tpl = g.m[r][tplCol];
      if (!tpl) { tr.appendChild(blankLike(null)); return; }
      const p = g.pos.get(tpl);
      if (p.c < k && p.c + p.cs > k) {           // a merged cell spanning the new column's line: it widens
        if (!bumped.has(tpl)) { tpl.colSpan = p.cs + 1; bumped.add(tpl); }
        return;
      }
      if (p.r !== r) return;                      // covered by a row-merged cell — added at its first row
      const td = blankLike(tpl);
      if (p.rs > 1) td.rowSpan = p.rs;
      tr.insertBefore(td, cellAtOrAfter(g, r, k));
    });
    /* Word keeps the table's width: the new column takes half of the one it was copied from. */
    if (cols && cols[tplCol]) {
      const half = parseFloat(cols[tplCol].style.width) / 2;
      cols[tplCol].style.width = `${half.toFixed(1)}px`;
      const col = document.createElement("col"); col.style.width = `${half.toFixed(1)}px`;
      cols[0].parentElement.insertBefore(col, cols[k] || null);
    }
  };

  const deleteRowAt = (table, r) => {
    const g = tableGrid(table);
    const tr = g.rows[r];
    const seen = new Set();
    for (let c = 0; c < g.cols; c++) {
      const x = g.m[r][c];
      if (!x || seen.has(x)) continue;
      seen.add(x);
      const p = g.pos.get(x);
      if (p.rs > 1) {
        if (p.r === r) {                         // a merged cell starting here moves down a row
          x.rowSpan = p.rs - 1;
          g.rows[r + 1].insertBefore(x, cellAtOrAfter(g, r + 1, p.c));
        } else x.rowSpan = p.rs - 1;
      }
    }
    tr.remove();
  };

  const deleteColAt = (table, c) => {
    const g = tableGrid(table);
    const cols = colWidthsPx(table, g.cols) ? ensureCols(table, g) : null;
    new Set(g.m.map((row) => row[c]).filter(Boolean)).forEach((x) => {
      const p = g.pos.get(x);
      if (p.cs > 1) x.colSpan = p.cs - 1; else x.remove();
    });
    if (cols && cols[c]) {
      cols[c].remove();
      table.style.width = `${Array.from(table.querySelectorAll(":scope > colgroup > col")).reduce((a, x) => a + parseFloat(x.style.width), 0).toFixed(1)}px`;
    }
  };

  /* Word's "Preferred width" for columns: the selected columns (or the caret's) get exactly
     this many inches; the table grows or shrinks by the difference, as in Word. */
  const setColumnWidth = (inches) => {
    const w = parseFloat(inches);
    if (!(w > 0)) return;
    withSel(() => {
      const t = tableSel();
      if (!t) return;
      const px = Math.min(22, Math.max(0.2, w)) * 96;
      const cols = ensureCols(t.table, t.g);
      for (let k = t.rect.c0; k <= t.rect.c1; k++) if (cols[k]) cols[k].style.width = `${px.toFixed(1)}px`;
      t.table.style.width = `${cols.reduce((a, x) => a + parseFloat(x.style.width), 0).toFixed(1)}px`;
      colWShown.current = (px / 96).toFixed(2);
      setColW(colWShown.current);
      afterEdit();
    });
  };

  const tableOp = (op, arg) => {
    const t = tableSel();
    if (!t) return;
    const { table, g, rect, inRect, c } = t;
    const { r0, c0, r1, c1 } = rect;
    const caretTo = (el) => {
      if (!el) return;
      const r = document.createRange(); r.selectNodeContents(el.querySelector(":scope > p") || el); r.collapse(true);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    };
    if (op === "row-above") caretTo(insertRowAt(g, r0, r0).cells[0]);
    if (op === "row-below" || op === "row+") caretTo(insertRowAt(g, r1 + 1, r1).cells[0]);
    if (op === "col-left") insertColAt(table, g, c0, c0);
    if (op === "col-right" || op === "col+") insertColAt(table, g, c1 + 1, c1);
    if (op === "row-" || op === "rows-") {
      if (r1 - r0 + 1 >= g.rows.length) table.remove();
      else {
        for (let r = r1; r >= r0; r--) deleteRowAt(table, r);
        const ng = tableGrid(table);
        caretTo(ng.m[Math.min(r0, ng.rows.length - 1)]?.[c0]);
      }
    }
    if (op === "col-" || op === "cols-") {
      if (c1 - c0 + 1 >= g.cols) table.remove();
      else {
        for (let k = c1; k >= c0; k--) deleteColAt(table, k);
        const ng = tableGrid(table);
        caretTo(ng.m[r0]?.[Math.min(c0, ng.cols - 1)]);
      }
    }
    if (op === "kill") table.remove();
    if (op === "merge") {
      const target = g.m[r0][c0];
      if (!target || inRect.length < 2) return;
      const hasContent = (x) => x.textContent.replace(/[ ​\s]/g, "") || x.querySelector("img, table, .kwx-fld");
      if (!hasContent(target)) target.replaceChildren();
      inRect.forEach((x) => {
        if (x === target) return;
        if (hasContent(x)) {
          const blocks = x.querySelector(":scope > p, :scope > table");
          if (!blocks && target.childNodes.length) target.appendChild(document.createElement("br"));
          while (x.firstChild) target.appendChild(x.firstChild);
        }
        x.remove();
      });
      if (!target.childNodes.length) target.appendChild(document.createElement("br"));
      target.colSpan = c1 - c0 + 1;
      target.rowSpan = r1 - r0 + 1;
      if (target.colSpan === 1) target.removeAttribute("colspan");
      if (target.rowSpan === 1) target.removeAttribute("rowspan");
      caretTo(target);
    }
    if (op === "split") {
      /* Undo merges: every merged cell in the selection goes back to single cells. */
      const merged = inRect.filter((x) => { const p = g.pos.get(x); return p.cs > 1 || p.rs > 1; });
      if (!merged.length) return;
      merged.forEach((x) => {
        const p = g.pos.get(x);
        for (let rr = p.r; rr < p.r + p.rs; rr++) {
          const before = Array.from(g.rows[rr].cells).find((y) => y !== x && g.pos.get(y).c >= p.c + p.cs) || null;
          for (let cc = p.c; cc < p.c + p.cs; cc++) {
            if (rr === p.r && cc === p.c) continue;
            g.rows[rr].insertBefore(blankLike(x), rr === p.r && !before ? null : before);
          }
        }
        x.removeAttribute("colspan");
        x.removeAttribute("rowspan");
      });
    }
    if (op === "shade") inRect.forEach((x) => { x.style.backgroundColor = arg || ""; if (!x.getAttribute("style")) x.removeAttribute("style"); });
    if (op === "valign") inRect.forEach((x) => { x.style.verticalAlign = arg; });
    if (op === "borders") table.classList.toggle("kwx-no-border");
    if (op === "header") {
      const first = g.rows[0];
      const thead = table.querySelector(":scope > thead");
      const swap = (tr, tag) => Array.from(tr.cells).forEach((x) => {
        const n = document.createElement(tag);
        Array.from(x.attributes).forEach((a) => n.setAttribute(a.name, a.value));
        while (x.firstChild) n.appendChild(x.firstChild);
        x.replaceWith(n);
      });
      if (thead && thead.contains(first)) {
        let tb = table.querySelector(":scope > tbody");
        if (!tb) { tb = document.createElement("tbody"); table.appendChild(tb); }
        Array.from(thead.rows).reverse().forEach((tr) => { swap(tr, "td"); tb.insertBefore(tr, tb.firstChild); });
        thead.remove();
      } else {
        const th = document.createElement("thead");
        swap(first, "th");
        th.appendChild(first);
        const cg = table.querySelector(":scope > colgroup");
        table.insertBefore(th, cg ? cg.nextSibling : table.firstChild);
      }
    }
    if (op === "distribute") {
      const cols = ensureCols(table, g);
      const total = cols.reduce((a, x) => a + parseFloat(x.style.width), 0);
      cols.forEach((x) => { x.style.width = `${(total / cols.length).toFixed(1)}px`; });
    }
    if (op === "fit") {
      /* Fit to the page: drop fixed widths so the table fills the column. */
      table.querySelectorAll(":scope > colgroup").forEach((x) => x.remove());
      table.style.width = "100%";
      table.style.tableLayout = "";
    }
    afterEdit();
  };

  /* ── table sums ──
     "Sum this column" puts =SUM(ABOVE) for the caret's column in a total row
     at the bottom (made once, reused); "all number columns" fills that row;
     the "here" forms drop the formula into the current cell, as Word's Formula does. */
  const sumChip = (dir) => {
    const s = document.createElement("span");
    s.className = "kwx-fld";
    s.setAttribute("data-fld", "SUM");
    s.setAttribute("data-dir", dir);
    s.setAttribute("contenteditable", "false");
    s.textContent = "0";
    return s;
  };
  const putInCell = (cell, node) => {
    const para = cell.querySelector(":scope > p");
    const host = para || cell;
    host.replaceChildren(node);
    (para || cell).style.textAlign = "right";
  };
  const isTotalRow = (tr) => !!tr && (tr.hasAttribute("data-total") || !!tr.querySelector('.kwx-fld[data-fld="SUM"][data-dir="ABOVE"]'));
  const columnHasNumbers = (g, c, lastRow) => {
    for (let r = 0; r < lastRow; r++) { const x = g.m[r][c]; if (x && cellNumber(x).kind === "num") return true; }
    return false;
  };
  const sumOp = (kind) => {
    const t = tableSel();
    if (!t) return;
    const { table, c } = t;
    let g = t.g;
    const p = g.pos.get(c);
    if (kind === "above" || kind === "left") {
      putInCell(c, sumChip(kind === "above" ? "ABOVE" : "LEFT"));
      afterEdit();
      return;
    }
    /* Total row: reuse the last row if it already is one, else add it. */
    let last = g.rows[g.rows.length - 1];
    if (!isTotalRow(last)) {
      last = insertRowAt(g, g.rows.length, g.rows.length - 1);
      last.setAttribute("data-total", "1");
      g = tableGrid(table);
    }
    const lr = g.rows.indexOf(last);
    const cols = kind === "column" ? [p.c] : Array.from({ length: g.cols }, (_, k) => k).filter((k) => columnHasNumbers(g, k, lr));
    if (!cols.length) { setNote("No numbers above to add up in this table."); return; }
    cols.forEach((k) => {
      const cell = g.m[lr][k];
      if (cell && g.pos.get(cell).r === lr) putInCell(cell, sumChip("ABOVE"));
    });
    /* Label the row, Word-style, when its first cell is free and not summed. */
    const first = g.m[lr][0];
    if (first && !cols.includes(0) && !first.textContent.replace(/[\s ​]/g, "")) {
      const para = first.querySelector(":scope > p");
      const b = document.createElement("b");
      b.textContent = "Total";
      (para || first).replaceChildren(b);
    }
    afterEdit();
  };

  /* ── column borders: drag to resize, as in Word ── */
  const colDrag = useRef(null);
  const colEdge = (e) => {
    const td = e.target.closest?.("td,th");
    if (!td || !activeEd()?.contains(td)) return null;
    const table = td.closest("table");
    const rc = td.getBoundingClientRect();
    const near = (x) => Math.abs(e.clientX - x) <= 4;
    const g = tableGrid(table);
    const p = g.pos.get(td);
    if (!p) return null;
    if (near(rc.right)) return { table, g, edge: p.c + p.cs - 1 };
    if (near(rc.left) && p.c > 0) return { table, g, edge: p.c - 1 };
    return null;
  };
  const onTableMouseMove = (e) => {
    if (colDrag.current || e.buttons) return;
    const ed = e.currentTarget;
    const hit = colEdge(e);
    ed.style.cursor = hit ? "col-resize" : "";
  };
  const onTableMouseDown = (e) => {
    const hit = colEdge(e);
    if (!hit || e.button !== 0) return false;
    e.preventDefault();
    const { table, g, edge } = hit;
    const cols = ensureCols(table, g);
    const sc = (editRef.current && editRef.current.offsetWidth && editRef.current.getBoundingClientRect().width / editRef.current.offsetWidth) || 1;
    const w0 = parseFloat(cols[edge].style.width), w1 = cols[edge + 1] ? parseFloat(cols[edge + 1].style.width) : null;
    const x0 = e.clientX;
    colDrag.current = true;
    const move = (ev) => {
      let dx = (ev.clientX - x0) / sc;
      dx = Math.max(dx, 16 - w0);
      if (w1 !== null) dx = Math.min(dx, w1 - 16);
      cols[edge].style.width = `${(w0 + dx).toFixed(1)}px`;
      if (w1 !== null) cols[edge + 1].style.width = `${(w1 - dx).toFixed(1)}px`;
      else table.style.width = `${cols.reduce((a, x) => a + parseFloat(x.style.width), 0).toFixed(1)}px`;
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      colDrag.current = null;
      afterEdit();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return true;
  };

  /* ── find & replace ──────────────────────────────────────────────── */
  const clearHits = useCallback(() => {
    const ed = editRef.current;
    if (!ed) return;
    ed.querySelectorAll("mark.kwx-hit").forEach((m) => {
      const t = document.createTextNode(m.textContent);
      m.replaceWith(t);
    });
    ed.normalize();
  }, []);

  const runFind = useCallback((needle, cur = 0) => {
    clearHits();
    const ed = editRef.current;
    if (!ed || !needle) { setHits({ n: 0, i: 0 }); return; }
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT, {
      acceptNode: (t) =>
        t.parentElement?.closest("mark.kwx-hit") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const targets = [];
    let t;
    while ((t = walker.nextNode())) if (t.nodeValue.toLowerCase().includes(needle.toLowerCase())) targets.push(t);

    let n = 0;
    for (const node of targets) {
      const parts = node.nodeValue.split(new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"));
      if (parts.length < 2) continue;
      const frag = document.createDocumentFragment();
      parts.forEach((p) => {
        if (p.toLowerCase() === needle.toLowerCase() && p.length) {
          const m = document.createElement("mark");
          m.className = "kwx-hit";
          m.dataset.k = String(n++);
          m.textContent = p;
          frag.appendChild(m);
        } else if (p) frag.appendChild(document.createTextNode(p));
      });
      node.replaceWith(frag);
    }
    const marks = ed.querySelectorAll("mark.kwx-hit");
    const i = n ? ((cur % n) + n) % n : 0;
    marks.forEach((m, k) => m.classList.toggle("cur", k === i));
    marks[i]?.scrollIntoView({ block: "center", behavior: "smooth" });
    setHits({ n, i });
  }, [clearHits]);

  const replaceAll = () => {
    const ed = editRef.current;
    if (!ed || !find?.q) return;
    const marks = ed.querySelectorAll("mark.kwx-hit");
    const count = marks.length;
    marks.forEach((m) => m.replaceWith(document.createTextNode(find.r || "")));
    ed.normalize();
    setHits({ n: 0, i: 0 });
    setNote(count ? `Replaced ${count} ${count === 1 ? "match" : "matches"}.` : "Nothing to replace.");
    touched();
  };

  const closeFind = () => { clearHits(); setFind(null); setHits({ n: 0, i: 0 }); focus(); };

  useEffect(() => {
    if (find?.q !== undefined) runFind(find.q, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find?.q]);

  /* ── headers & footers ──────────────────────────────────────────────
     Only one physical contentEditable exists at a time (hfActive); every
     other page shows a non-editable preview clone of the same state, with
     field chips resolved to that page's own live values. */
  /* The HTML (and its setter) behind each header/footer slot. */
  const hfSlot = (zone, slot) => {
    const H = zone === "header";
    if (slot === "first") return H ? [headerFirstHtml, setHeaderFirstHtml] : [footerFirstHtml, setFooterFirstHtml];
    if (slot === "even") return H ? [headerEvenHtml, setHeaderEvenHtml] : [footerEvenHtml, setFooterEvenHtml];
    return H ? [headerHtml, setHeaderHtml] : [footerHtml, setFooterHtml];
  };
  const activateHf = (zone, pageIdx) => {
    setHfActive({ zone, slot: slotOf(pageIdx), pageIdx });
  };
  const closeHf = () => { clearPicture(); setHfActive(null); editRef.current?.focus(); };

  /* Activating a band mounts a fresh, empty contentEditable (the old preview
     div is unmounted) — seed its content and focus it imperatively, exactly
     once per activation. This must NOT re-run on every keystroke: driving
     the live node from React state on each input (dangerouslySetInnerHTML)
     forces a real DOM write every time, which collapses the caret to the
     start and reverses whatever gets typed. */
  useLayoutEffect(() => {
    const el = hfActiveRef.current;
    if (!hfActive || !el) return;
    el.innerHTML = hfSlot(hfActive.zone, hfActive.slot)[0];
    ensureParaAfterTables(el);
    el.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hfActive]);

  const hfInput = () => {
    const el = hfActiveRef.current;
    if (!el || !hfActive) return;
    ensureParaAfterTables(el);
    wrapLoosePictures(el); // a picture straight in the band root needs a paragraph to be exported
    computeTableSums(el);
    requestAnimationFrame(paintVariableHighlights);
    layoutTabs(el);
    hfSlot(hfActive.zone, hfActive.slot)[1](el.innerHTML);
    setDirty(true);
    scheduleSave();
  };

  /* Header/footer tables: the browser's own up/down caret movement inside this
     small positioned band walks cell to cell and never leaves the table, so
     steer it the way Word does. */
  /* Tab / Shift+Tab in a table, as in Word: next / previous cell in reading
     order (a merged cell counts once), its contents selected so typing
     replaces them; Tab in the last cell adds a row. Returns true if handled. */
  const cellTab = (e, root) => {
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return false;
    const sel = window.getSelection();
    let n = sel && sel.anchorNode;
    if (n && n.nodeType === 3) n = n.parentElement;
    const td = n && root?.contains(n) ? n.closest("td,th") : null;
    if (!td || !root.contains(td)) return false;
    e.preventDefault();
    const table = td.closest("table");
    let g = tableGrid(table);
    const cells = [...g.pos.keys()];           // row by row, left to right
    let next = cells[cells.indexOf(td) + (e.shiftKey ? -1 : 1)];
    if (!next) {
      if (e.shiftKey) return true;               // first cell: Word stays put
      const tr = insertRowAt(g, g.rows.length, g.rows.length - 1);
      g = tableGrid(table);
      next = tr.cells[0];
      if (!next) return true;
    }
    /* Select what's in the cell; an empty cell just gets the caret. */
    const r = document.createRange();
    const blocks = Array.from(next.children).filter((c) => /^(P|H[1-6]|UL|OL|BLOCKQUOTE|PRE)$/.test(c.tagName));
    const empty = !next.textContent.replace(/[ ​\s]/g, "") && !next.querySelector("img, table, .kwx-fld");
    if (empty) {
      const first = blocks[0] || next;
      r.setStart(first, 0); r.collapse(true);
    } else if (blocks.length) {
      r.setStart(blocks[0], 0);
      const last = blocks[blocks.length - 1];
      r.setEnd(last, last.childNodes.length);
    } else r.selectNodeContents(next);
    sel.removeAllRanges(); sel.addRange(r);
    next.scrollIntoView?.({ block: "nearest" });
    afterEdit();
    return true;
  };

  const hfKeys = (e) => {
    const hf = hfActiveRef.current;
    if (selPic.current && hf?.contains(selPic.current)) {
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deletePicture(); return; }
      if (e.key === "Escape") { clearPicture(); return; }
      if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) clearPicture();
    }
    if (!hf || !["ArrowDown", "ArrowUp", "Tab"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const sel = window.getSelection();
    let n = sel && sel.anchorNode;
    if (n && n.nodeType === 3) n = n.parentElement;
    const td = n && hf.contains(n) ? n.closest("td,th") : null;
    if (!td) return;
    const tr = td.parentElement, table = td.closest("table");
    const rows = Array.from(table.rows);
    const ri = rows.indexOf(tr), ci = Array.from(tr.cells).indexOf(td);
    const place = (node, atEnd = false) => {
      const r = document.createRange();
      r.selectNodeContents(node);
      r.collapse(!atEnd);
      sel.removeAllRanges(); sel.addRange(r);
    };
    if (e.key === "Tab") { cellTab(e, hf); return; }
    const target = e.key === "ArrowDown" ? rows[ri + 1] : rows[ri - 1];
    e.preventDefault();
    if (target) { place(target.cells[Math.min(ci, target.cells.length - 1)]); return; }
    ensureParaAfterTables(hf);
    const out = e.key === "ArrowDown" ? table.nextElementSibling : table.previousElementSibling;
    if (!out) return;
    const zone = out.classList.contains("kwx-hf") ? out.querySelector(".z.l") || out : out;
    place(zone, e.key === "ArrowUp");
  };

  const insertField = (fld) => {
    const el = hfActiveRef.current;
    if (!el || !hfActive) return;
    el.focus();
    const label =
      fld === "PAGE" ? String(hfActive.pageIdx + 1) :
      fld === "NUMPAGES" ? String(pages) :
      fld === "DATE" ? fmtDate(new Date()) : (name || "document");
    try {
      document.execCommand("insertHTML", false,
        `<span class="kwx-fld" data-fld="${fld}" contenteditable="false">${esc(label)}</span>`);
    } catch { return; }
    hfInput();
  };

  const renderBand = (zone, i) => {
    if (!hfOn[zone]) return null;
    const slot = slotOf(i);
    const htmlState = hfSlot(zone, slot)[0];
    const isActive = hfActive?.zone === zone && hfActive.pageIdx === i;
    const slotLabel = slot === "first" ? "First page " : slot === "even" ? "Even page " : evenOdd ? "Odd page " : "";
    const dist = zone === "header" ? headerDistPx : footerDistPx;
    const posStyle =
      zone === "header"
        ? { top: dist, left: mlpx, width: contentW }
        : { bottom: dist, left: mlpx, width: contentW };
    const ctx = { page: i + 1, total: pages, date: fmtDate(new Date()), filename: name || "document" };
    return (
      <div className={`kwx-hf-band${isActive ? " active" : ""}`} style={posStyle}
        onClick={() => !isActive && activateHf(zone, i)}>
        {!isActive && <span className="kwx-hf-label">{slotLabel}{zone === "header" ? "Header" : "Footer"}</span>}
        {isActive ? (
          <>
            <div ref={hfActiveRef} className="kwx-hf-edit kwx-hfw" contentEditable suppressContentEditableWarning
              onInput={hfInput} onKeyDown={hfKeys} onClick={onHfClick}
              onMouseMove={onTableMouseMove} onMouseDown={onTableMouseDown} />
            <div className="kwx-hf-tools" style={zone === "header" ? { top: "100%" } : { bottom: "100%" }}
              onMouseDown={(e) => e.preventDefault()}>
              <button title="Page number" onClick={() => insertField("PAGE")}><Hash size={12} /></button>
              <button title="Total pages" onClick={() => insertField("NUMPAGES")}><FileDigit size={12} /></button>
              <button title="Date" onClick={() => insertField("DATE")}><Calendar size={12} /></button>
              <button title="Filename" onClick={() => insertField("FILENAME")}><FileText size={12} /></button>
              <span className="kwx-sep" />
              <button title="Done" onClick={closeHf}><Check size={12} /></button>
            </div>
          </>
        ) : (
          <div className="kwx-hf-prev kwx-hfw" dangerouslySetInnerHTML={{ __html: renderHfPreview(htmlState, ctx) }} />
        )}
      </div>
    );
  };

  /* ── import ──────────────────────────────────────────────────────── */
  const openFile = async (file) => {
    if (!file) return;
    setBusy(true);
    setNote("");
    const stem = file.name.replace(/\.[^.]+$/, "");
    try {
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      let html = "";
      if (ext === "docx") {
        const buf = await file.arrayBuffer();
        try {
          const doc = readDocx(buf);
          html = doc.html;
          const s = doc.section;
          setPageBorder(s?.border || null);   // the file's page border, or none
          if (s) {
            if (s.page) setPageSize(s.page);
            setPageBorder(s.border || null);
            if (s.top !== null) setMargin(s.top);
            if (s.left !== null) setML(s.left);
            if (s.right !== null) setMR(s.right);
            if (s.header !== null) setHeaderDist(s.header);
            if (s.footer !== null) setFooterDist(s.footer);
          }
          /* Headers & footers from the file (or none — don't carry the last document's over). */
          const hf = doc.hf;
          setHfActive(null);
          const hasH = !!(hf && (hf.header || hf.headerFirst || hf.headerEven)), hasF = !!(hf && (hf.footer || hf.footerFirst || hf.footerEven));
          setHfOn({ header: hasH, footer: hasF });
          setFirstDiff(!!hf?.titlePg && (hasH || hasF));
          setHeaderHtml(hf?.header || HF_SEED());
          setFooterHtml(hf?.footer || HF_SEED());
          setHeaderFirstHtml(hf?.headerFirst || HF_SEED());
          setFooterFirstHtml(hf?.footerFirst || HF_SEED());
          setEvenOdd(!!hf?.evenOdd && (hasH || hasF));
          setHeaderEvenHtml(hf?.headerEven || HF_SEED());
          setFooterEvenHtml(hf?.footerEven || HF_SEED());
        } catch {
          /* custom reader failed (unusual document structure) — fall back
             to mammoth's semantic-only conversion rather than refuse the file */
          const res = await mammoth.convertToHtml(
            { arrayBuffer: buf },
            {
              styleMap: [
                "p[style-name='Title'] => h1:fresh",
                "p[style-name='Subtitle'] => h3:fresh",
                "p[style-name='Quote'] => blockquote:fresh",
                "p[style-name='Intense Quote'] => blockquote:fresh",
                "highlight => mark",
                "u => u",
                "strike => s",
              ],
            }
          );
          html = res.value;
        }
        if (!html.trim()) throw new Error("no readable content");
      } else if (ext === "doc") {
        throw new Error("legacy .doc — save it as .docx in Word first");
      } else if (ext === "md" || ext === "markdown") {
        html = markdownToHtml(await file.text());
      } else if (ext === "html" || ext === "htm") {
        const raw = await file.text();
        const d = new DOMParser().parseFromString(raw, "text/html");
        d.querySelectorAll("script,style,link,meta").forEach((n) => n.remove());
        html = d.body.innerHTML;
      } else {
        html = (await file.text())
          .split(/\n{2,}/)
          .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`)
          .join("");
      }
      clearHits();
      if (editRef.current) editRef.current.innerHTML = html;
      setName(stem);
      const missing = editRef.current ? missingFonts(editRef.current) : [];
      setNote(missing.length
        ? `Opened ${file.name} — ${missing.join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} installed on this computer, so a width-matched substitute is shown. Install ${missing.length === 1 ? "it" : "them"} for an exact match with Word.`
        : `Opened ${file.name}`);
      touched();
      deskRef.current?.scrollTo({ top: 0 });
    } catch (e) {
      setNote(`Could not open ${file.name} — ${e.message || "unsupported format"}`);
    } finally {
      setBusy(false);
    }
  };

  /* ── export ──────────────────────────────────────────────────────── */
  const cleanBody = () => {
    const src = editRef.current;
    const d = document.createElement("div");
    d.innerHTML = src ? src.innerHTML : "";
    d.querySelectorAll("mark.kwx-hit").forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
    d.querySelectorAll("[id^='kwx-h-']").forEach((h) => h.removeAttribute("id"));
    /* Give the writer each picture's size as shown on the page (CSS px,
       unaffected by zoom) — not the file's natural size, which would undo
       every resize and every size set by an imported document. */
    const live = src ? Array.from(src.querySelectorAll("img")) : [];
    Array.from(d.querySelectorAll("img")).forEach((img, i) => {
      const l = live[i];
      if (!l) return;
      const w = l.offsetWidth || parseFloat(l.getAttribute("width")) || l.naturalWidth || 480;
      const h = l.offsetHeight || parseFloat(l.getAttribute("height")) || l.naturalHeight || 320;
      img.setAttribute("width", String(Math.round(w)));
      img.setAttribute("height", String(Math.round(h)));
    });
    return d;
  };

  /* Detached element carrying resolved (not raw) header/footer HTML, so the
     exported field's cached text shows something sane before Word recomputes it. */
  const buildHfEl = (html, ctx) => {
    const d = document.createElement("div");
    d.innerHTML = renderHfPreview(html, ctx);
    return d;
  };

  /* The document as a Word file (bytes). With values, every ${…} in the body, headers and
     footers is filled in first: one Word file per record when generating from data. */
  const docxBytes = (body = cleanBody(), values = null) => {
    const safe = (name || "document").replace(/[^\w\-. ]+/g, "").trim() || "document";
    Array.from(body.querySelectorAll("img")).forEach((img) => {
      const w = parseInt(img.getAttribute("width") || "0", 10);
      const h = parseInt(img.getAttribute("height") || "0", 10);
      img.width = w; img.height = h;
    });
    if (values) substituteVariables(body, values);
    const hfCtx = { page: 1, total: pages, date: fmtDate(new Date()), filename: safe };
    const hf = (html) => { const el = buildHfEl(html, hfCtx); if (values) substituteVariables(el, values); return el; };
    return buildDocx(body, {
      title: safe, page: pageSize, margin, ml, mr,
      header: hfOn.header ? hf(headerHtml) : null,
      footer: hfOn.footer ? hf(footerHtml) : null,
      headerFirst: hfOn.header && firstDiff ? hf(headerFirstHtml) : null,
      footerFirst: hfOn.footer && firstDiff ? hf(footerFirstHtml) : null,
      headerEven: hfOn.header && evenOdd ? hf(headerEvenHtml) : null,
      footerEven: hfOn.footer && evenOdd ? hf(footerEvenHtml) : null,
      evenOdd: evenOdd && (hfOn.header || hfOn.footer),
      headerDist, footerDist, pageBorder,
    });
  };

  const exportAs = (kind) => {
    setMenu(false);
    const body = cleanBody();
    const safe = (name || "document").replace(/[^\w\-. ]+/g, "").trim() || "document";
    try {
      if (kind === "docx") {
        download(docxBytes(body), `${safe}.docx`, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      } else if (kind === "html") {
        download(HTML_SHELL(safe, body.innerHTML), `${safe}.html`, "text/html;charset=utf-8");
      } else if (kind === "md") {
        download(domToMarkdown(body), `${safe}.md`, "text/markdown;charset=utf-8");
      } else {
        download((editRef.current?.innerText || "").trim() + "\n", `${safe}.txt`, "text/plain;charset=utf-8");
      }
      setNote(`Exported ${safe}.${kind}`);
    } catch (e) {
      setNote(`Export failed — ${e.message}`);
    }
  };

  /* ── PDF preview ──
     Each sheet is a read-only copy of the page stack, shifted so one page
     shows through a page-sized window — exactly what the editor lays out,
     headers, footers and page numbers included. Saving goes through the
     browser's print engine, so the PDF keeps real, selectable text. */
  const [pdfView, setPdfView] = useState(null);   // { html: string[], w, h, name }
  const [pvZoom, setPvZoom] = useState("fit");
  /* Preview, Ctrl+P, Export → PDF: if the document uses variables, ask for their
     values first (built-ins pre-filled); the preview then shows them filled in. */
  const [fillDlg, setFillDlg] = useState(null);           // { names: [...], values: { name: value } }
  const [fillValues, setFillValues] = useState({});       // remembered while the editor is open
  const requestPreview = () => {
    setMenu(false);
    setPop(null);
    const names = templateVarNames();
    if (!names.length) { openPdfPreview(null); return; }
    const builtin = builtinValues();
    const values = {};
    names.forEach((n) => { values[n] = fillValues[n] ?? builtin[n] ?? ""; });
    setFillDlg({ names, values });
  };
  /* The built-ins' values right now (the same for every document of a run). */
  const builtinValues = () => ({
    "Current date": fmtDate(new Date()),
    "Current time": new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    "Document name": name || "",
  });
  /* Every variable the document uses (body, headers, footers): its own first, then built-ins. */
  const templateVarNames = () => {
    const names = [...new Set([...bodyVars.keys(), ...hfVars.keys()])];
    const isBuiltin = (n) => (BUILTIN_VARS.some((b) => b.name === n) ? 1 : 0);
    return names.sort((a, b) => isBuiltin(a) - isBuiltin(b) || a.localeCompare(b));
  };
  const previewWithValues = (values) => {
    setFillDlg(null);
    if (values) setFillValues((v) => ({ ...v, ...values }));
    openPdfPreview(values);
  };

  /* Wait until React has re-rendered the page sheets after a layout change. */
  const nextFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  const safeName = () => (name || "document").replace(/[^\w\-. ]+/g, "").trim() || "document";
  /* One read-only copy of the laid-out pages, filled with values: an HTML string per page. */
  const snapshotPages = async (values) => {
    const src = pagesRef.current;
    if (!src) return null;
    /* Fill the variables in the live page for a moment, so the layout (line and
       page breaks) is computed with the real values; snapshot; then put every
       text node back exactly as it was. The document itself never changes. */
    const filled = values && Object.values(values).some((v) => String(v ?? "").trim() !== "");
    let originals = null;
    let pageCount, c, blocks = null;
    try {
      if (filled) {
        originals = substituteVariables(editRef.current, values);
        fillRef.current = originals;       // saves meanwhile read the original text
        measure();
        await nextFrames();
      }
      pageCount = src.querySelectorAll(":scope > .kwx-page").length || pages;
      c = src.cloneNode(true);
      blocks = measureBlocks(src, editRef.current);
    } finally {
      if (originals) {
        originals.forEach((data, node) => { node.data = data; });
        fillRef.current = null;
        measure();
      }
    }
    if (originals) substituteVariables(c, values);      // headers and footers in the snapshot
    c.querySelectorAll(".kwx-guide, .kwx-pn, .kwx-gap, .kwx-pic, .kwx-hf-label, .kwx-hf-tools").forEach((e) => e.remove());
    c.querySelectorAll("mark.kwx-hit").forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
    c.querySelectorAll("[contenteditable]").forEach((e) => e.removeAttribute("contenteditable"));
    c.querySelectorAll(".active, .sel, .kwx-painting").forEach((e) => e.classList.remove("active", "sel", "kwx-painting"));
    c.querySelectorAll("[id]").forEach((e) => e.removeAttribute("id"));
    const fullH = pageCount * ph + (pageCount - 1) * GAP;
    const wrap = (i, inner) => `<div class="kwx-pages" style="top:${-i * stride}px;width:${pw}px;height:${fullH}px">${inner}</div>`;
    /* Each page's copy holds only that page's sheet (its header, footer, border) and the body
       blocks it shows, with a spacer standing in for the blocks above: the size grows with
       the page count, not with its square (a 45-page document is 45 small copies, not 45
       copies of 45 pages). Anything unusual falls back to the whole stack on every page. */
    const sheets = [...c.children].filter((e) => e.classList.contains("kwx-page"));
    const docEl = c.querySelector(":scope > .kwx-doc");
    if (blocks && docEl && sheets.length === pageCount && docEl.children.length === blocks.items.length) {
      const kids = [...docEl.children].map((k) => k.outerHTML);
      const rest = [...c.children].filter((e) => e !== docEl && !sheets.includes(e)).map((e) => e.outerHTML).join("");
      const sheetHtml = sheets.map((s) => s.outerHTML);
      docEl.replaceChildren();
      const docOpen = docEl.outerHTML.replace(/<\/div>$/, "");
      const html = sheetHtml.map((sheet, i) => {
        const top = i * stride - blocks.docTop, bottom = top + ph;
        let a = -1, z = -1;
        blocks.items.forEach((b, k) => { if (b.bottom > top - 1 && b.top < bottom + 1) { if (a < 0) a = k; z = k; } });
        const body = a < 0 ? "" : (blocks.items[a].lead > 0.5 ? `<div style="height:${blocks.items[a].lead}px;margin:0;padding:0"></div>` : "")
          + kids.slice(a, z + 1).join("");
        return wrap(i, `${sheet}${rest}${docOpen}${body}</div>`);
      });
      return { html, filled: !!filled };
    }
    const inner = c.innerHTML;
    return { html: Array.from({ length: pageCount }, (_, i) => wrap(i, inner)), filled: !!filled };
  };
  const openPdfPreview = async (values = null) => {
    setMenu(false);
    setPop(null);
    clearPicture();
    const snap = await snapshotPages(values);
    if (!snap) return;
    setPdfView({ html: snap.html, w: pw, h: ph, name: safeName(), filled: snap.filled });
  };

  /* ── Generate from data ──
     One document per row of data: an Excel workbook, pasted cells, CSV or JSON.
     Each row is filled in and laid out exactly as the filled preview does it. Then either
     - separate PDF files (signed in): the laid-out pages go to the server, which prints
       each one to its own PDF and sends them back as a ZIP; or
     - one combined PDF: all of them open together in the preview, each on a new page.
     The data itself is never saved with the document. */
  const [gen, setGen] = useState({
    open: false, step: "data", text: "", fileName: "", sheets: null, sheet: 0, fileError: null, mapping: {},
    output: generator ? "files" : "combined", pattern: null, error: null, docx: false,
  });
  const [genRun, setGenRun] = useState(null);                 // { phase, done, total } while generating
  const [genQueued, setGenQueued] = useState(null);           // { id, total, name } once a job is sent
  const genCancel = useRef(false);
  const genFileRef = useRef(null);
  const genVars = useMemo(() => (gen.open ? templateVarNames() : []), [gen.open, bodyVars, hfVars]); // eslint-disable-line react-hooks/exhaustive-deps
  const genData = useMemo(
    () => (gen.sheets ? recordsFromTable(gen.sheets[gen.sheet]?.rows || []) : parseRecords(gen.text)),
    [gen.text, gen.sheets, gen.sheet]);
  const genMapping = useMemo(
    () => autoMatch(genVars, genData.columns || [], BUILTIN_VARS.map((b) => b.name), gen.mapping),
    [genVars, genData, gen.mapping]);
  /* File names: the document's name and the variable filled from the leftmost used column, e.g. "Invoice - ${Client}". */
  const defaultPatternFor = (cols, mapping) => {
    let best = null, at = Infinity;
    Object.entries(mapping).forEach(([v, m]) => {
      const i = m.kind === "column" ? cols.indexOf(m.column) : -1;
      if (i >= 0 && i < at) { at = i; best = v; }
    });
    return best ? `${safeName()} - ${varToken(best)}` : safeName();
  };
  const genDefaultPattern = useMemo(() => defaultPatternFor(genData.columns || [], genMapping),
    [genData, genMapping, name]); // eslint-disable-line react-hooks/exhaustive-deps
  const genPattern = gen.pattern ?? genDefaultPattern;
  const openGenerate = () => {
    setMenu(false);
    setPop(null);
    setFillDlg(null);
    setPdfView(null);
    setGen((g) => ({ ...g, open: true, error: null, step: g.text.trim() || g.sheets ? g.step : "data" }));
  };
  const setGenMap = (v, m) => setGen((g) => ({ ...g, mapping: { ...g.mapping, [v]: m } }));
  const loadGenFile = async (file) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setGen((g) => ({ ...g, fileError: "That file is over 10 MB." })); return; }
    if (/\.xls$/i.test(file.name)) {
      setGen((g) => ({ ...g, fileError: "Older Excel files (.xls) can't be read. Save the sheet as .xlsx or CSV, or paste the cells." }));
      return;
    }
    if (/\.xls[xm]$/i.test(file.name)) {
      const r = readXlsx(new Uint8Array(await file.arrayBuffer()));
      if (r.error) { setGen((g) => ({ ...g, fileError: r.error })); return; }
      /* The first sheet with a header row and at least one record. */
      const first = Math.max(0, r.sheets.findIndex((s) => s.rows.filter((row) => row.some((c) => String(c).trim())).length >= 2));
      setGen((g) => ({ ...g, sheets: r.sheets, sheet: first, fileName: file.name, text: "", fileError: null }));
      return;
    }
    const text = await file.text();
    setGen((g) => ({ ...g, text, sheets: null, fileName: file.name, fileError: null }));
  };
  const downloadGenTemplate = () => {
    const vars = genVars.filter((v) => !BUILTIN_VARS.some((b) => b.name === v));
    const blob = new Blob(["﻿" + csvTemplate(vars.length ? vars : genVars)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${safeName()} - data.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  /* Fill, lay out and snapshot each chosen row in turn → [{ label, index, values, html: page HTML[] }], or null if cancelled. */
  const layoutRecords = async (indices) => {
    const rows = genData.rows || [];
    const mapping = genMapping;
    const builtins = builtinValues();
    setGen((g) => ({ ...g, open: false, error: null }));
    clearPicture();
    genCancel.current = false;
    const out = [];
    for (let k = 0; k < indices.length; k++) {
      if (genCancel.current) break;
      setGenRun({ phase: "layout", done: k, total: indices.length });
      const i = indices[k];
      const values = recordValues(rows[i], mapping, builtins);
      const snap = await snapshotPages(values);
      if (!snap) break;
      out.push({ label: recordLabel(rows[i], mapping, i, genData.columns), index: i, values, html: snap.html });
    }
    if (genCancel.current || out.length < indices.length) {
      setGenRun(null);
      setNote("Generation cancelled.");
      setGen((g) => ({ ...g, open: true }));
      return null;
    }
    return out;
  };
  /* One combined PDF: every record in the preview, one after another. */
  const generateRecords = async (indices) => {
    const laid = await layoutRecords(indices);
    if (!laid) return;
    setGenRun(null);
    const html = [], records = [];
    laid.forEach((r) => { records.push({ label: r.label, index: r.index, start: html.length, count: r.html.length }); html.push(...r.html); });
    const n = records.length;
    setPdfView({
      html, w: pw, h: ph, filled: true, records,
      name: n === 1 ? `${safeName()} - ${records[0].label}`.replace(/[^\w\-. ]+/g, "").trim() : `${safeName()} (${n} documents)`,
    });
  };
  /* Laid-out records → the job the server prints: fonts and pictures sent once (kd-asset:N),
     one file name per record from the pattern. */
  const packJob = async (laid, pattern, jobName = null, formats = ["pdf"]) => {
    const job = await packPages(laid, pattern, jobName);
    const wantDocx = formats.includes("docx");
    job.formats = wantDocx ? (formats.includes("pdf") ? ["pdf", "docx"] : ["docx"]) : ["pdf"];
    if (wantDocx) {
      job.records.forEach((rec, i) => {
        const bytes = docxBytes(cleanBody(), laid[i].values);
        let bin = "";
        for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
        rec.docx = btoa(bin);
      });
    }
    return job;
  };
  const packPages = async (laid, pattern, jobName = null) => {
    const assets = [], seen = new Map();
    const addAsset = (url) => {
      if (!seen.has(url)) { seen.set(url, assets.length); assets.push(url); }
      return `kd-asset:${seen.get(url)}`;
    };
    const head = await printHead(pw, ph, addAsset);
    const taken = new Set();
    const records = laid.map((r) => ({
      fileName: fileNameFor(pattern, r.values, taken, `${safeName()} ${r.index + 1}`),
      body: shareDataUrls(`<div class="kwx">${sheetsHtml(r.html, pw, ph)}</div>`, addAsset),
    }));
    const n = records.length;
    return { name: jobName || `${safeName()} (${n} ${n === 1 ? "document" : "documents"})`, width: pw, height: ph, head, assets, records };
  };
  /* Generation driven from outside, with no one at the screen (the server's layout page,
     for the API): data → rows → matched to the variables → laid out → the same job the
     Generate button sends. Problems with the data are thrown as { userError }. */
  const automate = async ({ data, fileName = null, fields = null, name: jobName = null, maxRecords = 500, formats = ["pdf"] } = {}) => {
    const fail = (userError) => { throw { userError }; };
    let parsed;
    if (data?.kind === "xlsx") {
      const bin = atob(String(data.base64 || ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const wb = readXlsx(bytes);
      if (wb.error) fail(wb.error);
      const hasData = (s) => s.rows.filter((row) => row.some((c) => String(c).trim())).length >= 2;
      let sheet;
      if (data.sheet !== undefined && data.sheet !== null && data.sheet !== "") {
        sheet = wb.sheets.find((s) => s.name.toLowerCase() === String(data.sheet).toLowerCase())
          || (/^\d+$/.test(String(data.sheet)) ? wb.sheets[+data.sheet - 1] : null);
        if (!sheet) fail(`The workbook has no sheet "${data.sheet}". Its sheets: ${wb.sheets.map((s) => s.name).join(", ")}.`);
      } else sheet = wb.sheets.find(hasData) || wb.sheets[0];
      parsed = recordsFromTable(sheet?.rows || [], { maxRecords });
    } else {
      parsed = parseRecords(data?.text ?? "", { maxRecords });
    }
    if (parsed.error) fail(parsed.error);
    if (!parsed.rows?.length) fail("The data has no records.");
    if (parsed.truncated) fail(`The data has ${parsed.truncated} records; at most ${maxRecords} can be generated in one job.`);
    const columns = parsed.columns;
    const builtinNames = BUILTIN_VARS.map((b) => b.name);
    const chosen = {};
    for (const [v, col] of Object.entries(fields || {})) {
      if (!columns.includes(col)) fail(`The data has no column "${col}" (given for \${${v}}). Its columns: ${columns.join(", ")}.`);
      chosen[v] = { kind: "column", column: col };
    }
    const mapping = autoMatch(templateVarNames(), columns, builtinNames, chosen);
    const missing = Object.entries(mapping).filter(([, m]) => m.kind === "none").map(([v]) => v);
    if (missing.length) {
      fail(`No column in the data for ${missing.map((v) => `\${${v}}`).join(", ")}. Add ${missing.length === 1 ? "that column" : "those columns"} (named like the field), or say which column to use in "fields".`);
    }
    const builtins = builtinValues();
    clearPicture();
    const laid = [];
    for (let i = 0; i < parsed.rows.length; i++) {
      const values = recordValues(parsed.rows[i], mapping, builtins);
      const snap = await snapshotPages(values);
      if (!snap) fail("The document couldn't be laid out.");
      laid.push({ index: i, values, html: snap.html });
    }
    return packJob(laid, fileName || defaultPatternFor(columns, mapping), jobName, Array.isArray(formats) ? formats : ["pdf"]);
  };
  const automateRef = useRef(automate);
  automateRef.current = automate;
  /* Separate PDF files, made on the server as a background job: lay every record out here,
     send the pages (fonts and pictures once, shared, compressed), and that's it. The job
     shows up under Generated files, with its PDFs when it's done; this tab can be closed. */
  const generateFiles = async (indices) => {
    const laid = await layoutRecords(indices);
    if (!laid) return;
    const fail = (message) => {
      setGenRun(null);
      setGen((g) => ({ ...g, open: true, step: "review", error: message }));
    };
    try {
      setGenRun({ phase: "pack", done: 0, total: laid.length });
      const payload = await packJob(laid, genPattern, null, gen.docx ? ["pdf", "docx"] : ["pdf"]);
      const n = payload.records.length;
      if (genCancel.current) throw Object.assign(new Error("cancelled"), { cancelled: true });
      setGenRun({ phase: "upload", done: n, total: n });
      const job = await generator.submit(payload);
      setGenRun(null);
      setGenQueued({ id: job.id, total: n, name: job.name });
      setNote(`Sent: ${n} PDF ${n === 1 ? "file is" : "files are"} being made on the server.`);
    } catch (e) {
      if (e?.cancelled) { setGenRun(null); setNote("Generation cancelled."); setGen((g) => ({ ...g, open: true })); return; }
      fail(e?.message || "The job couldn't be sent.");
    }
  };
  const savePdf = async () => {
    if (!pdfView) return;
    const f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(f);
    const d = f.contentDocument;
    /* The app's own styles (fonts included) plus the editor's, then print-only page setup. */
    const heads = Array.from(document.querySelectorAll('head style, head link[rel="stylesheet"]')).map((n) => n.outerHTML).join("");
    d.open();
    d.write(`<!doctype html><html><head><meta charset="utf-8"><title>${pdfView.name}</title>${heads}<style>${CSS}</style>
<style>${printCss(pdfView.w, pdfView.h)}</style></head>
<body><div class="kwx">${sheetsHtml(pdfView.html, pdfView.w, pdfView.h)}</div></body></html>`);
    d.close();
    try { await d.fonts?.ready; } catch { /* fonts API unavailable */ }
    await Promise.all(Array.from(d.images).map((img) => (img.complete ? 0 : new Promise((r) => { img.onload = img.onerror = r; }))));
    const done = () => setTimeout(() => f.remove(), 500);
    f.contentWindow.addEventListener("afterprint", done);
    f.contentWindow.focus();
    f.contentWindow.print();             // blocks until the print dialog closes
    /* Hand focus back to the viewer (Esc closes it); drop the frame soon after. */
    window.focus();
    document.querySelector(".kwx-pv")?.focus();
    setTimeout(() => { if (f.isConnected) f.remove(); }, 60000);
  };
  useEffect(() => {
    if (!pdfView) return undefined;
    const k = (e) => { if (e.key === "Escape") setPdfView(null); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [pdfView]);

  const newDoc = async () => {
    /* A host with its own documents (the server) makes a new one there; this one is left alone. */
    if (storeRef.current.onNewDocument) { storeRef.current.onNewDocument(); return; }
    if (dirty && !window.confirm("Start a new document? Unsaved changes will be lost.")) return;
    clearHits();
    if (editRef.current) editRef.current.innerHTML = "<p><br></p>";
    setName("Untitled");
    setNote("New document.");
    touched();
    focus();
  };

  /* ── ruler: drag a margin handle, the column reflows live ─────────── */
  useEffect(() => {
    if (!grab) return;
    const move = (e) => {
      const rect = grab.el.getBoundingClientRect();
      const x = (e.clientX - rect.left) / zoom;         // px into the page
      const inches = Math.round((grab.side === "l" ? x : pw - x) / 96 * 8) / 8;  // 1/8" snap
      const clamped = Math.min(3, Math.max(0.25, inches));
      if (grab.side === "l") { if (pw - clamped * 96 - mrpx > 144) setML(clamped); }
      else { if (pw - mlpx - clamped * 96 > 144) setMR(clamped); }
    };
    const up = () => setGrab(null);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
  }, [grab, zoom, pw, mlpx, mrpx]);

  useEffect(() => { layout(); }, [ml, mr, layout]);

  /* ── shortcuts ───────────────────────────────────────────────────── */
  const keys = (e) => {
    const meta = e.ctrlKey || e.metaKey;
    /* A selected picture: Delete/Backspace removes it, Esc lets go; typing replaces the selection as usual. */
    if (selPic.current) {
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deletePicture(); return; }
      if (e.key === "Escape") { clearPicture(); return; }
      if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) clearPicture();
    }
    if (e.key === "Escape" && painter) { setPainter(null); return; }
    if (e.key === "Tab" && cellTab(e, editRef.current)) return;
    if (meta && e.key === "Enter") { e.preventDefault(); insertBreak(); return; }
    /* Word: Ctrl+= subscript, Ctrl+Shift+= superscript; Shift+F3 cycles case. */
    if (meta && (e.key === "=" || e.key === "+")) { e.preventDefault(); cmd(e.shiftKey || e.key === "+" ? "superscript" : "subscript"); return; }
    if (e.shiftKey && e.key === "F3") { e.preventDefault(); cycleCase(); return; }
    if (breakKeys(e)) return;
    if (!meta) return;
    const k = e.key.toLowerCase();
    if (k === "s") { e.preventDefault(); exportAs("docx"); }
    if (k === "p") { e.preventDefault(); requestPreview(); }
    if (k === "f") { e.preventDefault(); setFind({ q: "", r: "" }); }
    if (k === "k") { e.preventDefault(); addLink(); }
    if (k === "\\") { e.preventDefault(); cmd("removeFormat"); }
    if (k === ">" || (e.shiftKey && k === ".")) { e.preventDefault(); stepSize(1); }
    if (k === "<" || (e.shiftKey && k === ",")) { e.preventDefault(); stepSize(-1); }
    if (k === "]") { e.preventDefault(); applySize((fontInfo.pt || 11) + 1); }
    if (k === "[") { e.preventDefault(); applySize(Math.max(1, (fontInfo.pt || 11) - 1)); }
  };

  return (
    <div className="kwx" onClick={() => { if (pop) setPop(null); if (menu) setMenu(false); }}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* ── Equation dialog ── */}
      {eqDlg && (
        <div className="kwx-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setEqDlg(null); }} onClick={(e) => e.stopPropagation()}>
          <form className="kwx-dlg kwx-eqdlg" role="dialog" aria-modal="true" aria-label="Equation" noValidate
            onSubmit={(e) => { e.preventDefault(); applyEquation(); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEqDlg(null);
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); applyEquation(); }
            }}>
            <h3>{eqDlg.target ? "Edit equation" : "Insert equation"}</h3>
            <div className="kwx-dlg-body">
              <div className="kwx-eq-preview" aria-live="polite">
                {eqDlg.tex.trim()
                  ? <span dangerouslySetInnerHTML={{ __html: texToMathML(eqDlg.tex, true) }} />
                  : <span className="kwx-eq-ph">Your equation appears here</span>}
              </div>
              <label className="kwx-eq-src">Equation (LaTeX)
                <textarea ref={eqInput} rows={3} spellCheck={false} autoFocus value={eqDlg.tex}
                  placeholder={String.raw`e.g.  x^2 + y^2 = r^2    \frac{a}{b}    \sqrt{x}    \sum_{i=1}^{n} i`}
                  onChange={(e) => setEqDlg({ ...eqDlg, tex: e.target.value })} />
              </label>
              <div className="kwx-eq-row">
                <select className="kwx-eq-gal" value="" aria-label="Built-in equations"
                  onChange={(e) => { const g = EQ_GALLERY.find(([n]) => n === e.target.value); if (g) setEqDlg({ ...eqDlg, tex: g[1] }); }}>
                  <option value="">Built-in equations…</option>
                  {EQ_GALLERY.map(([n]) => <option key={n} value={n}>{n}</option>)}
                </select>
                <label className="kwx-eq-disp">
                  <input type="checkbox" checked={eqDlg.display} onChange={(e) => setEqDlg({ ...eqDlg, display: e.target.checked })} />
                  On its own line (centred)
                </label>
              </div>
              {EQ_PALETTE.map(([group, items]) => (
                <fieldset key={group} className="kwx-eq-pal">
                  <legend>{group}</legend>
                  <div>
                    {items.map(([label, snip, name]) => (
                      <button key={name} type="button" title={`${name}  ${snip.replace("‸", "")}`} onMouseDown={(e) => e.preventDefault()} onClick={() => eqSnippet(snip)}>{label}</button>
                    ))}
                  </div>
                </fieldset>
              ))}
            </div>
            <div className="kwx-dlg-foot">
              {eqDlg.target && <button type="button" className="kwx-btn" style={{ marginRight: "auto", color: "#c0392b" }} onClick={deleteEquation}>Delete</button>}
              <button type="button" className="kwx-btn" onClick={() => setEqDlg(null)}>Cancel</button>
              <button type="submit" className="kwx-btn solid" disabled={!eqDlg.tex.trim() && !eqDlg.target}>{eqDlg.target ? "Update" : "Insert"}</button>
            </div>
          </form>
        </div>
      )}

      {/* ── Paragraph dialog ── */}
      {paraDlg && (() => {
        const d = paraDlg;
        const upd = (k) => (e) => setParaDlg({ ...d, [k]: e.target.value });
        const fixed = ["single", "1.5", "double"].includes(d.rule);
        return (
          <div className="kwx-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setParaDlg(null); }}
            onClick={(e) => e.stopPropagation()}>
            <form className="kwx-dlg" role="dialog" aria-modal="true" aria-label="Paragraph" noValidate
              onSubmit={(e) => { e.preventDefault(); applyParagraph(); }}
              onKeyDown={(e) => { if (e.key === "Escape") setParaDlg(null); }}>
              <h3>Paragraph</h3>
              <div className="kwx-dlg-body">
                <fieldset>
                  <legend>General</legend>
                  <div className="kwx-dlg-row">
                    <label>Alignment
                      <select value={d.align} onChange={upd("align")} autoFocus>
                        <option value="left">Left</option><option value="center">Centered</option>
                        <option value="right">Right</option><option value="justify">Justified</option>
                      </select>
                    </label>
                  </div>
                </fieldset>
                <fieldset>
                  <legend>Indentation (inches)</legend>
                  <div className="kwx-dlg-row">
                    <label>Left<input type="number" step="0.1" value={d.left} onChange={upd("left")} /></label>
                    <label>Right<input type="number" step="0.1" value={d.right} onChange={upd("right")} /></label>
                    <label>Special
                      <select value={d.special} onChange={upd("special")}>
                        <option value="none">(none)</option><option value="first">First line</option><option value="hanging">Hanging</option>
                      </select>
                    </label>
                    <label>By<input type="number" step="0.1" min="0" value={d.by} onChange={upd("by")} disabled={d.special === "none"} /></label>
                  </div>
                </fieldset>
                <fieldset>
                  <legend>Spacing (points)</legend>
                  <div className="kwx-dlg-row">
                    <label>Before<input type="number" step="6" min="0" value={d.before} onChange={upd("before")} /></label>
                    <label>After<input type="number" step="6" min="0" value={d.after} onChange={upd("after")} /></label>
                    <label>Line spacing
                      <select value={d.rule} onChange={(e) => {
                        const rule = e.target.value;
                        const at = rule === "multiple" ? (d.rule === "multiple" ? d.at : 1.15) : rule === "atLeast" || rule === "exact" ? (["atLeast", "exact"].includes(d.rule) ? d.at : 12) : d.at;
                        setParaDlg({ ...d, rule, at });
                      }}>
                        <option value="single">Single</option><option value="1.5">1.5 lines</option><option value="double">Double</option>
                        <option value="atLeast">At least</option><option value="exact">Exactly</option><option value="multiple">Multiple</option>
                      </select>
                    </label>
                    <label>{d.rule === "multiple" ? "At (lines)" : "At (pt)"}
                      <input type="number" step={d.rule === "multiple" ? 0.05 : 1} min="0" value={fixed ? "" : d.at} onChange={upd("at")} disabled={fixed} />
                    </label>
                  </div>
                </fieldset>
              </div>
              <div className="kwx-dlg-foot">
                <button type="button" className="kwx-btn" onClick={() => setParaDlg(null)}>Cancel</button>
                <button type="submit" className="kwx-btn solid">OK</button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* ── Fill in variables before previewing ── */}
      {fillDlg && (
        <div className="kwx-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setFillDlg(null); }} onClick={(e) => e.stopPropagation()}>
          <form className="kwx-dlg kwx-filldlg" role="dialog" aria-modal="true" aria-labelledby="kwx-fill-title" noValidate
            onSubmit={(e) => { e.preventDefault(); previewWithValues(fillDlg.values); }}
            onKeyDown={(e) => { if (e.key === "Escape") setFillDlg(null); }}>
            <h3 id="kwx-fill-title">Fill in the variables</h3>
            <div className="kwx-dlg-body">
              <p className="kwx-fill-sub">
                This document uses {fillDlg.names.length} variable{fillDlg.names.length === 1 ? "" : "s"}. The preview shows it
                with these values; the document itself isn't changed. Leave a field empty to show the variable as it is.
                {" "}Making many? <button type="button" className="kwx-linkbtn" onClick={openGenerate}>Generate them from a spreadsheet</button>.
              </p>
              <div className="kwx-fill-list">
                {fillDlg.names.map((n, i) => {
                  const uses = (bodyVars.get(n) || 0) + (hfVars.get(n) || 0);
                  return (
                    <label key={n} className="kwx-fill-row">
                      <span className="kwx-fill-name">{n}<code>{varToken(n)}</code>{uses > 1 && <em>used {uses}×</em>}</span>
                      <input type="text" autoFocus={i === 0} value={fillDlg.values[n] ?? ""} placeholder={`Value for ${n}`}
                        onChange={(e) => setFillDlg((d) => ({ ...d, values: { ...d.values, [n]: e.target.value } }))} />
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="kwx-dlg-foot">
              <button type="button" className="kwx-btn" style={{ marginRight: "auto" }} onClick={() => previewWithValues(null)}>
                Preview without values
              </button>
              <button type="button" className="kwx-btn" onClick={() => setFillDlg(null)}>Cancel</button>
              <button type="submit" className="kwx-btn solid">Preview</button>
            </div>
          </form>
        </div>
      )}

      {/* ── Generate from data: 1 Data · 2 Match · 3 Review ── */}
      {gen.open && (() => {
        const rows = genData.rows || [];
        const cols = genData.columns || [];
        const ready = !genData.error && rows.length > 0;
        const builtins = builtinValues();
        const missing = ready ? checkRecords(rows, genMapping, builtins) : [];
        const incomplete = missing.filter((m) => m.length).length;
        const usedCols = new Set(Object.values(genMapping).filter((m) => m.kind === "column").map((m) => m.column));
        const unused = cols.filter((c) => !usedCols.has(c));
        const unmatched = genVars.filter((v) => genMapping[v]?.kind === "none");
        const close = () => setGen((g) => ({ ...g, open: false }));
        const go = (step) => setGen((g) => ({ ...g, step }));
        const step = genVars.length === 0 ? "none" : gen.step;
        const steps = [["data", "Data"], ["match", "Match"], ["review", "Review"]];
        const sample = (v) => {
          const m = genMapping[v];
          if (!rows.length || !m) return "";
          return recordValues(rows[0], { [v]: m }, builtins)[v];
        };
        const SHOW = 100;
        return (
          <div className="kwx-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }} onClick={(e) => e.stopPropagation()}>
            <div className="kwx-dlg kwx-gen" role="dialog" aria-modal="true" aria-labelledby="kwx-gen-title" tabIndex={-1}
              ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}
              onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
              <h3 id="kwx-gen-title"><Files size={15} /> Generate documents from data</h3>
              {step !== "none" && (
                <ol className="kwx-gen-steps">
                  {steps.map(([k, label], i) => (
                    <li key={k}>
                      <button type="button" className={step === k ? "on" : ""} aria-current={step === k ? "step" : undefined}
                        disabled={k !== "data" && !ready} onClick={() => go(k)}>
                        <span className="kwx-gen-n">{i + 1}</span>{label}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              <div className="kwx-dlg-body">
                {step === "none" && (
                  <p className="kwx-fill-sub">
                    This document has no variables yet. Add some from the <b>Variables</b> panel (for example <code>{"${Client}"}</code>),
                    then each row of your data fills them in to make one document.
                  </p>
                )}

                {step === "data" && (<>
                  <p className="kwx-fill-sub">
                    One document per row. The first row names the columns; a column with a variable's name fills that variable.
                    Upload an Excel workbook, CSV or JSON, or paste cells from Excel or Google Sheets.
                  </p>
                  <div className="kwx-gen-tools">
                    <button type="button" className="kwx-btn" onClick={() => genFileRef.current?.click()}><Upload size={14} /> Upload Excel, CSV or JSON</button>
                    <button type="button" className="kwx-btn" onClick={downloadGenTemplate} title="A CSV with one column per variable, to fill in a spreadsheet">
                      <Download size={14} /> CSV template
                    </button>
                    {(gen.text || gen.sheets) && <button type="button" className="kwx-btn" style={{ marginLeft: "auto" }}
                      onClick={() => setGen((g) => ({ ...g, text: "", sheets: null, fileName: "", fileError: null }))}>Clear</button>}
                    <input ref={genFileRef} type="file" hidden aria-label="Data file"
                      accept=".xlsx,.xlsm,.xls,.csv,.tsv,.txt,.json,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      onChange={(e) => { loadGenFile(e.target.files?.[0]); e.target.value = ""; }} />
                  </div>
                  {gen.sheets ? (
                    <div className="kwx-gen-file">
                      <FileSpreadsheet size={22} />
                      <span className="kwx-gen-fname">{gen.fileName}</span>
                      {gen.sheets.length > 1 ? (
                        <label className="kwx-gen-sheet">Sheet
                          <select value={gen.sheet} onChange={(e) => setGen((g) => ({ ...g, sheet: +e.target.value }))}>
                            {gen.sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
                          </select>
                        </label>
                      ) : <span className="kwx-gen-sheetname">{gen.sheets[0].name}</span>}
                    </div>
                  ) : (
                    <textarea className="kwx-gen-text" spellCheck={false} aria-label="Data" autoFocus
                      placeholder={`${genVars.filter((v) => !BUILTIN_VARS.some((b) => b.name === v)).slice(0, 3).join("\t") || "Name"}\n…one row per document…`}
                      value={gen.text} onChange={(e) => setGen((g) => ({ ...g, text: e.target.value, fileName: "", fileError: null }))} />
                  )}
                  <p className={`kwx-gen-status${genData.error || gen.fileError ? " bad" : ""}`} role="status">
                    {gen.fileError ? gen.fileError : genData.error ? genData.error : ready ? (<>
                      <Check size={13} /> {rows.length} {rows.length === 1 ? "record" : "records"} · {cols.length} {cols.length === 1 ? "column" : "columns"}
                      {" "}({genData.format === "xlsx" ? "Excel" : genData.format === "tsv" ? "pasted cells" : genData.format === "json" ? "JSON" : "CSV"}{gen.fileName ? `, ${gen.fileName}` : ""})
                      {genData.truncated > 0 && <> · only the first {MAX_RECORDS} of {genData.truncated} are used</>}
                    </>) : "Waiting for data."}
                  </p>
                </>)}

                {step === "match" && (<>
                  <p className="kwx-fill-sub">Where each variable's value comes from. Columns with the same name are matched for you.</p>
                  <div className="kwx-gen-map">
                    <div className="kwx-gen-mh"><span>Variable</span><span>Value from</span><span>First record</span></div>
                    {genVars.map((v) => {
                      const m = genMapping[v] || { kind: "none" };
                      const isB = BUILTIN_VARS.some((b) => b.name === v);
                      const sel = m.kind === "column" ? `c:${m.column}` : m.kind;
                      const sv = sample(v);
                      return (
                        <div key={v} className="kwx-gen-mr">
                          <span className="kwx-fill-name">{v}<code>{varToken(v)}</code></span>
                          <span className="kwx-gen-src">
                            <select aria-label={`Value for ${v}`} value={sel} className={m.kind === "none" ? "warn" : ""}
                              onChange={(e) => {
                                const x = e.target.value;
                                setGenMap(v, x.startsWith("c:") ? { kind: "column", column: x.slice(2) }
                                  : x === "fixed" ? { kind: "fixed", value: m.value || "" } : { kind: x });
                              }}>
                              <optgroup label="Columns">{cols.map((c) => <option key={c} value={`c:${c}`}>{c}</option>)}</optgroup>
                              <optgroup label="Other">
                                {isB && <option value="builtin">Built-in ({BUILTIN_VARS.find((b) => b.name === v).hint.split(",")[0].toLowerCase()})</option>}
                                <option value="fixed">The same text for every document…</option>
                                <option value="none">Leave as {varToken(v)}</option>
                              </optgroup>
                            </select>
                            {m.kind === "fixed" && (
                              <input type="text" aria-label={`Text for ${v}`} placeholder="Text for every document" value={m.value || ""}
                                onChange={(e) => setGenMap(v, { kind: "fixed", value: e.target.value })} />
                            )}
                          </span>
                          <span className={`kwx-gen-sample${String(sv).trim() ? "" : " empty"}`} title={sv}>{String(sv).trim() ? sv : "empty"}</span>
                        </div>
                      );
                    })}
                  </div>
                  {unmatched.length > 0 && <p className="kwx-gen-status bad">Not filled: {unmatched.join(", ")}. They will show as {"${…}"} in every document.</p>}
                  {unused.length > 0 && <p className="kwx-gen-status">Columns not used: {unused.join(", ")}</p>}
                </>)}

                {step === "review" && (<>
                  {gen.error && <p className="kwx-gen-error" role="alert">{gen.error}</p>}
                  <div className="kwx-gen-out" role="radiogroup" aria-label="Output">
                    <label className={gen.output === "files" ? "on" : ""} aria-disabled={!generator}>
                      <input type="radio" name="kwx-gen-out" checked={gen.output === "files"} disabled={!generator}
                        onChange={() => setGen((g) => ({ ...g, output: "files" }))} />
                      <FolderArchive size={18} />
                      <span><b>Separate PDF files</b>
                        <em>{generator ? `${rows.length} PDF${rows.length === 1 ? "" : "s"}${gen.docx ? " and Word files" : ""}, one per row, made in the background; find them under Generated files` : "Sign in to make separate files"}</em></span>
                    </label>
                    <label className={gen.output === "combined" ? "on" : ""}>
                      <input type="radio" name="kwx-gen-out" checked={gen.output === "combined"}
                        onChange={() => setGen((g) => ({ ...g, output: "combined" }))} />
                      <FileText size={18} />
                      <span><b>One combined PDF</b><em>All of them in the preview, each on a new page</em></span>
                    </label>
                  </div>
                  {gen.output === "files" && generator && (
                    <div className="kwx-gen-names">
                      <label htmlFor="kwx-gen-pattern">File names</label>
                      <input id="kwx-gen-pattern" type="text" value={genPattern} spellCheck={false} maxLength={200}
                        onChange={(e) => setGen((g) => ({ ...g, pattern: e.target.value }))} />
                      <span className="kwx-gen-hint">
                        Use {"${Variable}"} for a value. First file: <b>{rows.length ? fileNameFor(genPattern, recordValues(rows[0], genMapping, builtins), new Set(), `${safeName()} 1`) : ""}</b>
                      </span>
                      <label className="kwx-gen-docx">
                        <input type="checkbox" checked={!!gen.docx} onChange={(e) => setGen((g) => ({ ...g, docx: e.target.checked }))} />
                        Also make Word files (.docx), one beside each PDF
                      </label>
                    </div>
                  )}
                  <p className="kwx-fill-sub">
                    {incomplete > 0
                      ? <><b className="kwx-gen-warn">{incomplete} of {rows.length} leave a variable empty</b>; it shows as {"${…}"}.</>
                      : <>All {rows.length} have every variable filled in.</>}
                  </p>
                  <div className="kwx-gen-table">
                    <table>
                      <thead><tr><th>#</th>{genVars.map((v) => <th key={v}>{v}</th>)}<th aria-label="Preview" /></tr></thead>
                      <tbody>
                        {rows.slice(0, SHOW).map((r, i) => {
                          const vals = recordValues(r, genMapping, builtins);
                          return (
                            <tr key={i} className={missing[i].length ? "incomplete" : ""}>
                              <td className="n">{i + 1}</td>
                              {genVars.map((v) => {
                                const val = String(vals[v] ?? "");
                                return <td key={v} className={val.trim() ? "" : "miss"} title={val}>{val.trim() ? val : varToken(v)}</td>;
                              })}
                              <td className="act">
                                <button type="button" className="kwx-t" title={`Preview document ${i + 1}`} aria-label={`Preview document ${i + 1}`}
                                  onClick={() => generateRecords([i])}><Eye size={14} /></button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {rows.length > SHOW && <p className="kwx-gen-status">Showing the first {SHOW}; all {rows.length} are generated.</p>}
                </>)}
              </div>
              <div className="kwx-dlg-foot">
                {step === "match" && <button type="button" className="kwx-btn" style={{ marginRight: "auto" }} onClick={() => go("data")}>Back</button>}
                {step === "review" && <button type="button" className="kwx-btn" style={{ marginRight: "auto" }} onClick={() => go("match")}>Back</button>}
                <button type="button" className="kwx-btn" onClick={close}>{step === "none" ? "Close" : "Cancel"}</button>
                {step === "data" && <button type="button" className="kwx-btn solid" disabled={!ready} onClick={() => go("match")}>Next: match</button>}
                {step === "match" && <button type="button" className="kwx-btn solid" onClick={() => go("review")}>Next: review</button>}
                {step === "review" && (
                  gen.output === "files" && generator ? (
                    <button type="button" className="kwx-btn solid" onClick={() => generateFiles(rows.map((_, i) => i))}>
                      <FolderArchive size={14} /> Generate {rows.length} PDF {rows.length === 1 ? "file" : "files"}
                    </button>
                  ) : (
                    <button type="button" className="kwx-btn solid" onClick={() => generateRecords(rows.map((_, i) => i))}>
                      <Files size={14} /> Generate {rows.length} {rows.length === 1 ? "document" : "documents"}
                    </button>
                  )
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Generating: the page behind is being filled and laid out, row by row ── */}
      {genRun && (
        <div className="kwx-scrim kwx-gen-run" onClick={(e) => e.stopPropagation()}>
          <div className="kwx-dlg" role="alertdialog" aria-modal="true" aria-labelledby="kwx-genrun-t">
            <div className="kwx-dlg-body">
              <p id="kwx-genrun-t" className="kwx-gen-runt">
                {genRun.phase === "pack" ? "Preparing fonts and pictures…"
                  : genRun.phase === "upload" ? `Sending ${genRun.total} ${genRun.total === 1 ? "document" : "documents"} to the server…`
                  : `Laying out document ${genRun.done + 1} of ${genRun.total}…`}
              </p>
              {genRun.phase === "layout" && <p className="kwx-gen-hint">Keep this tab open until they're sent; the server does the rest.</p>}
              <div className="kwx-gen-bar" role="progressbar" aria-valuemin={0} aria-valuemax={genRun.total} aria-valuenow={genRun.done}>
                <span style={{ width: `${Math.round((genRun.done / genRun.total) * 100)}%` }} />
              </div>
            </div>
            <div className="kwx-dlg-foot">
              <button type="button" className="kwx-btn" autoFocus disabled={genRun.phase === "upload"}
                onClick={() => { genCancel.current = true; }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ── A job was sent: it runs on the server; its files appear under Generated files ── */}
      {genQueued && (
        <div className="kwx-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setGenQueued(null); }} onClick={(e) => e.stopPropagation()}>
          <div className="kwx-dlg kwx-gen-sent" role="dialog" aria-modal="true" aria-labelledby="kwx-gensent-t"
            onKeyDown={(e) => { if (e.key === "Escape") setGenQueued(null); }}>
            <div className="kwx-dlg-body">
              <div className="kwx-gen-sent-ico"><Check size={20} /></div>
              <h4 id="kwx-gensent-t">Sent to the server</h4>
              <p>
                <b>{genQueued.total} PDF {genQueued.total === 1 ? "file is" : "files are"}</b> being made in the background as
                “{genQueued.name}”. You can keep working or close this tab. They’ll be under <b>Generated files</b>, listed by date.
              </p>
            </div>
            <div className="kwx-dlg-foot">
              <button type="button" className="kwx-btn" onClick={() => setGenQueued(null)}>Keep editing</button>
              {generator?.jobsHref && (
                <a className="kwx-btn solid" href={generator.jobsHref} autoFocus onClick={() => setGenQueued(null)}>
                  <FolderArchive size={14} /> Open Generated files
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── PDF preview ── */}
      {pdfView && (() => {
        const avail = Math.max(320, window.innerWidth - 96);
        const s = pvZoom === "fit" ? Math.min(1.25, avail / pdfView.w) : pvZoom;
        return (
          <div className="kwx-pv" role="dialog" aria-modal="true" aria-label="PDF preview" tabIndex={-1}
            ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === "Escape") setPdfView(null); }}>
            <div className="kwx-pv-bar">
              <FileText size={15} />
              <b className="kwx-pv-name">{pdfView.name}.pdf</b>
              <span className="kwx-pv-meta">
                {pdfView.records?.length > 1 && <>{pdfView.records.length} documents · </>}
                {pdfView.html.length} {pdfView.html.length === 1 ? "page" : "pages"} · {pageSize}
              </span>
              {pdfView.filled && <span className="kwx-pv-filled">{pdfView.records ? "Filled from your data" : "Filled with your values"}</span>}
              <div className="kwx-spring" />
              {pdfView.records?.length > 1 && (
                <select className="kwx-pv-zoom kwx-pv-jump" aria-label="Go to document" value=""
                  onChange={(e) => {
                    const r = pdfView.records[+e.target.value];
                    document.querySelectorAll(".kwx-pv-page")[r.start]?.scrollIntoView({ block: "start" });
                  }}>
                  <option value="" disabled>Go to document…</option>
                  {pdfView.records.map((r, k) => <option key={k} value={k}>{k + 1}. {r.label}</option>)}
                </select>
              )}
              {pdfView.records ? (
                <button className="kwx-pv-btn" onClick={openGenerate} title="Change the data or how it fills the variables">
                  <Sheet size={14} /> Back to data
                </button>
              ) : (bodyVars.size > 0 || hfVars.size > 0) && (
                <button className="kwx-pv-btn" onClick={() => { setPdfView(null); requestPreview(); }} title="Change the variable values">
                  Edit values
                </button>
              )}
              <select className="kwx-pv-zoom" aria-label="Zoom" value={String(pvZoom)}
                onChange={(e) => setPvZoom(e.target.value === "fit" ? "fit" : +e.target.value)}>
                <option value="fit">Fit width</option>
                {[0.5, 0.75, 1, 1.25, 1.5].map((z) => <option key={z} value={String(z)}>{Math.round(z * 100)}%</option>)}
              </select>
              <button className="kwx-pv-btn" onClick={savePdf} title="Print"><Printer size={14} /> Print</button>
              <button className="kwx-pv-btn solid" onClick={savePdf} title="Save as PDF"><FileDown size={14} /> Save as PDF</button>
              <button className="kwx-pv-btn icon" onClick={() => setPdfView(null)} title="Close  (Esc)" aria-label="Close"><X size={16} /></button>
            </div>
            <div className="kwx-pv-body">
              {pdfView.html.map((h, i) => {
                const rec = pdfView.records?.length > 1 ? pdfView.records.find((r) => i >= r.start && i < r.start + r.count) : null;
                return (
                  <div key={i} className="kwx-pv-page" style={{ width: pdfView.w * s, height: pdfView.h * s }}>
                    <div className="kwx-sheet" style={{ width: pdfView.w, height: pdfView.h, transform: `scale(${s})` }}
                      dangerouslySetInnerHTML={{ __html: h }} />
                    <span className="kwx-pv-num">
                      {rec ? <>{pdfView.records.indexOf(rec) + 1}. {rec.label} · {i - rec.start + 1} / {rec.count}</> : <>{i + 1} / {pdfView.html.length}</>}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="kwx-pv-hint">Save as PDF opens the print dialog. Choose <b>Save as PDF</b> as the destination there; text stays selectable.</div>
          </div>
        );
      })()}

      {/* ── title bar ── */}
      <div className="kwx-title">
        <div className="kwx-mark">
          <FileText size={15} strokeWidth={2.2} color="#fff" />
          <b>Karthik&nbsp;Docs</b>
        </div>
        <input className="kwx-name" value={name} aria-label="Document name"
          onChange={(e) => { nameEdited.current = true; setName(e.target.value); setDirty(true); }} />
        <span className="kwx-state">
          <i className={`kwx-dot${dirty ? " dirty" : ""}`} />
          {dirty ? "Unsaved" : saved ? `Saved ${saved.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Ready"}
        </span>

        <div className="kwx-spring" />

        <button className="kwx-btn" onClick={newDoc}>New</button>
        <button className="kwx-btn" onClick={() => fileRef.current?.click()} disabled={busy}>
          <Upload size={14} /> {busy ? "Opening…" : "Open"}
        </button>
        <button className="kwx-btn" onClick={requestPreview} title="PDF preview  (Ctrl+P)">
          <Eye size={14} /> Preview
        </button>
        <div className="kwx-pop">
          <button className="kwx-btn solid" onClick={(e) => { e.stopPropagation(); setMenu(!menu); }}>
            <Download size={14} /> Export <ChevronDown size={13} />
          </button>
          {menu && (
            <div className="kwx-grid" style={{ left: "auto", right: 0, width: 208, gridTemplateColumns: "1fr", gap: 2 }}
              onClick={(e) => e.stopPropagation()}>
              {[["docx", "Word document", ".docx"], ["pdf", "PDF", ".pdf"], ["html", "Web page", ".html"],
                ["md", "Markdown", ".md"], ["txt", "Plain text", ".txt"]].map(([k, label, ext]) => (
                <button key={k} className="kwx-o" style={{ display: "flex", justifyContent: "space-between", padding: "7px 8px" }}
                  onClick={() => (k === "pdf" ? requestPreview() : exportAs(k))}>
                  <span>{label}</span>
                  <span className="kwx-micro">{ext}</span>
                </button>
              ))}
              <div className="kwx-menu-sep" role="separator" />
              <button className="kwx-o" style={{ display: "flex", alignItems: "center", gap: 7, padding: "7px 8px" }} onClick={openGenerate}
                title="One document per row of a spreadsheet, CSV or JSON">
                <Files size={14} /><span>Many, from data…</span>
              </button>
            </div>
          )}
        </div>
        <input ref={fileRef} type="file" hidden accept=".docx,.html,.htm,.md,.markdown,.txt"
          onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = ""; }} />
        <input ref={imgRef} type="file" hidden accept="image/*"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) pickImage(f); else fillTarget.current = null; e.target.value = ""; }} />
      </div>

      {/* ── toolbar ── */}
      <div className="kwx-tools">
        <select className="kwx-sel" value={active.block || "p"} style={{ width: 108 }}
          onChange={(e) => setBlock(e.target.value)} aria-label="Paragraph style">
          {BLOCKS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select className="kwx-sel" style={{ width: 132 }}
          value={fontInfo.name ? (FONTS.find(([l]) => l === fontInfo.name)?.[1] ?? `custom:${fontInfo.name}`) : ""}
          onChange={(e) => {
            const v = e.target.value;
            if (!v || v.startsWith("custom:")) return;
            styleRun("fontFamily", v);
            setFontInfo((f) => ({ ...f, name: FONTS.find(([, s]) => s === v)?.[0] || f.name }));
          }}
          aria-label="Font">
          <option value="">Font</option>
          {fontInfo.name && !FONTS.some(([l]) => l === fontInfo.name) && (
            <option value={`custom:${fontInfo.name}`}>{fontInfo.name}</option>
          )}
          {FONTS.map(([l, v]) => <option key={l} value={v} style={{ fontFamily: v }}>{l}</option>)}
        </select>
        {/* Size: a Word-style combo — shows the size at the caret, accepts any
            typed value (10.5, 13, 100…) and offers the standard list. */}
        <div className="kwx-size">
          <input className="kwx-size-in" aria-label="Font size" list="kwx-sizes" inputMode="decimal"
            value={sizeDraft ?? (fontInfo.pt ?? "")} placeholder="11"
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              const v = e.target.value;
              setSizeDraft(v);
              /* Picking from the dropdown list fires a change with an exact list value — apply at once. */
              if (e.nativeEvent?.inputType === "insertReplacementText" || (!e.nativeEvent?.inputType && SIZES.includes(+v))) applySize(v);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); applySize(e.currentTarget.value); }
              if (e.key === "Escape") { setSizeDraft(null); focus(); restoreSelection(); }
              if (e.key === "ArrowUp") { e.preventDefault(); stepSize(1); }
              if (e.key === "ArrowDown") { e.preventDefault(); stepSize(-1); }
            }}
            onBlur={() => setSizeDraft(null)} />
          <datalist id="kwx-sizes">{SIZES.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
        <T title="Increase font size  (Ctrl+Shift+>)" onClick={() => stepSize(1)}><AArrowUp size={16} /></T>
        <T title="Decrease font size  (Ctrl+Shift+<)" onClick={() => stepSize(-1)}><AArrowDown size={16} /></T>

        <span className="kwx-sep" />
        <T on={active.bold} title="Bold  (Ctrl+B)" onClick={() => cmd("bold")}><Bold size={15} /></T>
        <T on={active.italic} title="Italic  (Ctrl+I)" onClick={() => cmd("italic")}><Italic size={15} /></T>
        <T on={active.underline} title="Underline  (Ctrl+U)" onClick={() => cmd("underline")}><Underline size={15} /></T>
        <T on={active.strike} title="Strikethrough" onClick={() => cmd("strikeThrough")}><Strikethrough size={15} /></T>
        <T on={active.sub} title="Subscript  (Ctrl+=)" onClick={() => cmd("subscript")}><Subscript size={15} /></T>
        <T on={active.sup} title="Superscript  (Ctrl+Shift+=)" onClick={() => cmd("superscript")}><Superscript size={15} /></T>
        <Drop id="case" open={pop} setOpen={setPop} title="Change case  (Shift+F3)" items={[
          { label: "Sentence case.", run: () => changeCase("sentence") },
          { label: "lowercase", run: () => changeCase("lower") },
          { label: "UPPERCASE", run: () => changeCase("upper") },
          { label: "Capitalize Each Word", run: () => changeCase("title") },
          { label: "tOGGLE cASE", run: () => changeCase("toggle") },
        ]}><CaseSensitive size={16} /></Drop>
        <Swatches id="ink" open={pop} setOpen={setPop} title="Font colour" current={lastInk} clearLabel="Automatic"
          onPick={(c) => { setLastInk(c); cmd("foreColor", c, true); }} onClear={() => cmd("foreColor", "#1a1d21", true)}>
          <Palette size={15} />
        </Swatches>
        <Swatches id="hl" open={pop} setOpen={setPop} title="Text highlight colour" current={lastHl}
          extra={[{ label: "Highlighter", colors: WORD_HILITE }, { label: "Soft", colors: HILITE }]}
          onPick={(c) => { setLastHl(c); cmd("hiliteColor", c, true); }} onClear={() => cmd("hiliteColor", "transparent", true)}>
          <Highlighter size={15} />
        </Swatches>
        <T title="Clear formatting  (Ctrl+\)" onClick={() => cmd("removeFormat")}><Eraser size={15} /></T>
        <T on={!!painter} title={painter?.sticky ? "Format Painter: on (Esc to stop)" : "Format Painter (double-click to keep it on)"}
          onClick={() => startPainter(false)} onDoubleClick={() => startPainter(true)}><Paintbrush size={15} /></T>

        <span className="kwx-sep" />
        <T on={active.left} title="Align left" onClick={() => cmd("justifyLeft")}><AlignLeft size={15} /></T>
        <T on={active.center} title="Centre" onClick={() => cmd("justifyCenter")}><AlignCenter size={15} /></T>
        <T on={active.right} title="Align right" onClick={() => cmd("justifyRight")}><AlignRight size={15} /></T>
        <T on={active.just} title="Justify" onClick={() => cmd("justifyFull")}><AlignJustify size={15} /></T>
        <Drop id="spacing" open={pop} setOpen={setPop} title="Line and paragraph spacing" onOpen={() => setSpInfo(spacingInfo())} items={[
          ...[[240, "1.0"], [276, "1.15"], [360, "1.5"], [480, "2.0"], [600, "2.5"], [720, "3.0"]].map(([line, label]) => ({
            label, on: !!spInfo && spInfo.rule === "auto" && Math.abs(spInfo.line - line) <= 6,
            run: () => setSpacing({ line, rule: "auto" }),
          })),
          "-",
          spInfo && spInfo.sb > 0
            ? { label: "Remove space before paragraph", run: () => setSpacing({ sb: 0 }) }
            : { label: "Add space before paragraph", run: () => setSpacing({ sb: 240 }) },
          spInfo && spInfo.sa > 0
            ? { label: "Remove space after paragraph", run: () => setSpacing({ sa: 0 }) }
            : { label: "Add space after paragraph", run: () => setSpacing({ sa: 240 }) },
          "-",
          { label: "Line spacing options…", run: openParagraph },
        ]}><UnfoldVertical size={15} /></Drop>

        <span className="kwx-sep" />
        <T on={active.ul} title="Bulleted list" onClick={() => cmd("insertUnorderedList")}><List size={15} /></T>
        <T on={active.ol} title="Numbered list" onClick={() => cmd("insertOrderedList")}><ListOrdered size={15} /></T>
        <T title="Decrease indent" onClick={() => cmd("outdent")}><Outdent size={15} /></T>
        <T title="Increase indent" onClick={() => cmd("indent")}><Indent size={15} /></T>

        <span className="kwx-sep" />
        <T title="Link  (Ctrl+K)" onClick={addLink}><Link2 size={15} /></T>
        <T title="Picture" onClick={() => { fillTarget.current = null; imgRef.current?.click(); }}><ImageIcon size={15} /></T>
        <T title="Picture placeholder" onClick={insertPlaceholder}><ImagePlus size={15} /></T>
        <T title="Table" onClick={insertTable}><TableIcon size={15} /></T>
        <T on={active.block === "blockquote"} title="Quote" onClick={() => setBlock("blockquote")}><Quote size={15} /></T>
        <T on={active.block === "pre"} title="Code block" onClick={() => setBlock("pre")}><Code2 size={15} /></T>
        <T title="Horizontal rule" onClick={() => cmd("insertHorizontalRule")}><Minus size={15} /></T>
        <T title="Page break  (Ctrl+Enter)" onClick={insertBreak}><SeparatorHorizontal size={15} /></T>
        <T title="Table of contents" onClick={insertToc} disabled={!!hfActive}><ListTree size={15} /></T>

        <span className="kwx-sep" />
        <T title="Undo  (Ctrl+Z)" onClick={() => cmd("undo")}><Undo2 size={15} /></T>
        <T title="Redo  (Ctrl+Y)" onClick={() => cmd("redo")}><Redo2 size={15} /></T>
        <T on={!!find} title="Find and replace  (Ctrl+F)"
          onClick={() => (find ? closeFind() : setFind({ q: "", r: "" }))}><Search size={15} /></T>
      </div>

      {/* ── table tools ── */}
      {inTable && (
        <div className="kwx-tt" onMouseDown={(e) => { if (e.target.closest("button")) e.preventDefault(); }}>
          <span className="kwx-micro">Table</span>
          <button className="kwx-tb" title="Insert row above" onClick={() => tableOp("row-above")}><BetweenHorizontalStart size={14} /> Above</button>
          <button className="kwx-tb" title="Insert row below" onClick={() => tableOp("row-below")}><BetweenHorizontalEnd size={14} /> Below</button>
          <button className="kwx-tb" title="Insert column to the left" onClick={() => tableOp("col-left")}><BetweenVerticalStart size={14} /> Left</button>
          <button className="kwx-tb" title="Insert column to the right" onClick={() => tableOp("col-right")}><BetweenVerticalEnd size={14} /> Right</button>
          <span className="kwx-tt-sep" />
          <button className="kwx-tb" title="Merge the selected cells (drag across cells to select them)" onClick={() => tableOp("merge")}><TableCellsMerge size={14} /> Merge</button>
          <button className="kwx-tb" title="Split merged cells back into single cells" onClick={() => tableOp("split")}><TableCellsSplit size={14} /> Split</button>
          <span className="kwx-tt-sep" />
          <Swatches id="shade" open={pop} setOpen={setPop} title="Cell shading" current={lastShade}
            extra={[{ label: "Light fills", colors: SHADES.slice(0, 8) }]}
            onPick={(c) => { setLastShade(c); withSel(() => tableOp("shade", c)); }} onClear={() => withSel(() => tableOp("shade", ""))}>
            <PaintBucket size={15} />
          </Swatches>
          <T title="Align cell text: top" onClick={() => tableOp("valign", "top")}><AlignVerticalJustifyStart size={15} /></T>
          <T title="Align cell text: middle" onClick={() => tableOp("valign", "middle")}><AlignVerticalJustifyCenter size={15} /></T>
          <T title="Align cell text: bottom" onClick={() => tableOp("valign", "bottom")}><AlignVerticalJustifyEnd size={15} /></T>
          <span className="kwx-tt-sep" />
          <Drop id="tsum" open={pop} setOpen={setPop} title="Sum (table formula)" items={[
            { label: "Sum this column", hint: "total row", run: () => sumOp("column") },
            { label: "Sum all number columns", hint: "total row", run: () => sumOp("all") },
            "-",
            { label: "Sum of cells above, here", hint: "=SUM(ABOVE)", run: () => sumOp("above") },
            { label: "Sum of cells to the left, here", hint: "=SUM(LEFT)", run: () => sumOp("left") },
          ]}><Sigma size={15} /></Drop>
          <Drop id="tlayout" open={pop} setOpen={setPop} title="Table layout" items={[
            { label: "Header row (repeats on each page)", run: () => tableOp("header") },
            { label: "Show / hide borders", run: () => tableOp("borders") },
            "-",
            { label: "Distribute columns evenly", run: () => tableOp("distribute") },
            { label: "Fit table to page width", run: () => tableOp("fit") },
          ]}><Grid3x3 size={15} /></Drop>
          <Drop id="tdel" open={pop} setOpen={setPop} title="Delete" items={[
            { label: "Delete rows", run: () => tableOp("rows-") },
            { label: "Delete columns", run: () => tableOp("cols-") },
            { label: "Delete table", run: () => tableOp("kill") },
          ]}><Trash2 size={15} /></Drop>
          <span className="kwx-tt-sep" />
          <label className="kwx-tt-w" title="Column width, in inches: the selected columns, or the one with the caret">
            Width
            <input type="number" inputMode="decimal" min="0.2" max="22" step="0.05" value={colW} aria-label="Column width (inches)"
              onChange={(e) => setColW(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); setColumnWidth(colW); }
                if (e.key === "Escape") { e.preventDefault(); withSel(() => refresh()); }
              }}
              onBlur={() => { if (colW !== colWShown.current) setColumnWidth(colW); }} />
            <span aria-hidden="true">″</span>
          </label>
          <span className="kwx-tt-hint">Or drag a column border</span>
        </div>
      )}

      {/* ── body ── */}
      <div className="kwx-body">
        {rail && (
          <aside className="kwx-rail">
            <div className="kwx-rail-h">
              <div className="kwx-rail-tabs" role="tablist" aria-label="Side panel">
                {[["outline", "Outline"], ["variables", "Variables"]].map(([k, label]) => (
                  <button key={k} type="button" role="tab" aria-selected={railTab === k} className={railTab === k ? "on" : ""}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => setRailTab(k)}>{label}</button>
                ))}
              </div>
              <button className="kwx-t" title="Hide panel" onClick={() => setRail(false)} style={{ width: 22, height: 22 }}>
                <PanelLeftClose size={13} />
              </button>
            </div>
            {railTab === "outline" ? (
              <div className="kwx-outline">
                {outline.length === 0 ? (
                  <p className="kwx-empty">Headings you add will appear here, and jump you to them.</p>
                ) : (
                  outline.map((h) => (
                    <button key={h.id} className={`kwx-o ${h.level}`}
                      onClick={() => document.getElementById(h.id)?.scrollIntoView({ block: "center", behavior: "smooth" })}>
                      {h.text || "Untitled heading"}
                    </button>
                  ))
                )}
              </div>
            ) : (
              <div className="kwx-vars" role="tabpanel" aria-label="Variables">
                <input className="kwx-var-in" type="search" placeholder="Search variables" aria-label="Search variables"
                  value={varQuery} onChange={(e) => setVarQuery(e.target.value)} />
                <p className="kwx-var-hint">Click a variable to insert it at the cursor. It takes the formatting of the text around it.</p>
                <div className="kwx-var-list">
                  {[["custom", "Your variables"], ["document", "In this document"], ["builtin", "Built-in"]].map(([g, title]) => {
                    const rows = varRows.filter((r) => r.group === g);
                    if (!rows.length) return null;
                    return (
                      <div key={g} className="kwx-var-group">
                        <div className="kwx-var-gh">{title}</div>
                        {rows.map((r) => (
                          <div key={r.name} className="kwx-var-row">
                            <button type="button" className="kwx-var-item" onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertVariable(r.name)} title={r.hint ? `${r.hint}. Click to insert ${varToken(r.name)}` : `Insert ${varToken(r.name)}`}>
                              <span className="kwx-var-name">{r.name}</span>
                              <code className="kwx-var-tok">{varToken(r.name)}</code>
                              {r.count > 0 && <span className="kwx-var-n" title={`Used ${r.count} time${r.count === 1 ? "" : "s"}`}>{r.count}</span>}
                            </button>
                            {g === "custom" && (
                              <button type="button" className="kwx-var-x" title={`Remove "${r.name}" from the list`} aria-label={`Remove ${r.name}`}
                                onMouseDown={(e) => e.preventDefault()} onClick={() => removeVariable(r.name)}><X size={12} /></button>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                  {varRows.length === 0 && <p className="kwx-empty">No variables match “{varQuery}”.</p>}
                </div>
                <button type="button" className="kwx-btn kwx-var-gen" onClick={openGenerate}
                  disabled={bodyVars.size === 0 && hfVars.size === 0}
                  title={bodyVars.size || hfVars.size ? "One document per row of a spreadsheet, CSV or JSON" : "Use a variable in the document first"}>
                  <Files size={14} /> Generate from data…
                </button>
                <form className="kwx-var-add" onSubmit={addVariable} noValidate>
                  <label className="kwx-var-gh" htmlFor="kwx-newvar">Add a variable</label>
                  <div className="kwx-var-addrow">
                    <input id="kwx-newvar" className="kwx-var-in" placeholder="e.g. Invoice number" maxLength={MAX_VAR_LEN}
                      value={newVar} aria-invalid={!!varErr} aria-describedby={varErr ? "kwx-newvar-err" : undefined}
                      onChange={(e) => { setNewVar(e.target.value); if (varErr) setVarErr(null); }} />
                    <button type="submit" className="kwx-btn solid kwx-var-addbtn">Add</button>
                  </div>
                  {varErr && <p className="kwx-var-err" id="kwx-newvar-err">{varErr}</p>}
                </form>
              </div>
            )}
            {/* Page setup sits under the Outline tab; the Variables tab gets the full height. */}
            {railTab === "outline" && (<div className="kwx-setup">
              <span className="kwx-micro">Page setup</span>
              <label className="kwx-row">
                <span>Size</span>
                <select className="kwx-mini" value={pageSize} onChange={(e) => setPageSize(e.target.value)}>
                  {Object.keys(PAGES).map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </label>
              <label className="kwx-row">
                <span>Margin</span>
                <select className="kwx-mini" value={margin}
                  onChange={(e) => { const v = +e.target.value; setMargin(v); setML(v); setMR(v); }}>
                  {[...new Set([0.5, 0.75, 1, 1.25, margin])].sort((a, b) => a - b)
                    .map((m) => <option key={m} value={m}>{m}″</option>)}
                </select>
              </label>
              <div className="kwx-row">
                <span>Column</span>
                <span style={{ fontSize: 11, color: "var(--ink-3)", fontVariantNumeric: "tabular-nums" }}>
                  {ml}″ · {mr}″
                </span>
              </div>
              <label className="kwx-row">
                <span>Zoom</span>
                <select className="kwx-mini" value={zoom} onChange={(e) => setZoom(+e.target.value)}>
                  {[0.6, 0.75, 0.9, 1, 1.15, 1.35].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
                </select>
              </label>
              <span className="kwx-micro" style={{ marginTop: 4 }}>Page border</span>
              <label className="kwx-row">
                <span>Setting</span>
                <select className="kwx-mini" aria-label="Page border" value={!pageBorder ? "none" : pageBorder.shadow ? "shadow" : "box"}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "none") { setPageBorder(null); return; }
                    setPageBorder((b) => ({
                      style: "single", width: 0.75, color: "#000000", space: 24, from: "page", apply: "all",
                      ...(b || {}), shadow: v === "shadow", sides: { top: true, left: true, bottom: true, right: true },
                    }));
                  }}>
                  <option value="none">None</option>
                  <option value="box">Box</option>
                  <option value="shadow">Shadow</option>
                </select>
              </label>
              {pageBorder && (<>
                <label className="kwx-row">
                  <span>Line</span>
                  <select className="kwx-mini" value={pageBorder.style} onChange={(e) => setPageBorder((b) => ({ ...b, style: e.target.value }))}>
                    <option value="single">Single</option><option value="double">Double</option>
                    <option value="dotted">Dotted</option><option value="dashed">Dashed</option><option value="thick">Thick</option>
                  </select>
                </label>
                <label className="kwx-row">
                  <span>Width</span>
                  <select className="kwx-mini" value={pageBorder.width} onChange={(e) => setPageBorder((b) => ({ ...b, width: +e.target.value }))}>
                    {[...new Set([0.25, 0.5, 0.75, 1, 1.5, 2.25, 3, 4.5, 6, pageBorder.width])].sort((a, b) => a - b)
                      .map((v) => <option key={v} value={v}>{v} pt</option>)}
                  </select>
                </label>
                <div className="kwx-row">
                  <span>Colour</span>
                  <Swatches id="pbcolor" open={pop} setOpen={setPop} title="Page border colour" className="kwx-t kwx-pk-field" bar={false}
                    current={pageBorder.color || "#000000"} clearLabel="Automatic (black)"
                    onPick={(c) => setPageBorder((b) => ({ ...b, color: c.toLowerCase() }))} onClear={() => setPageBorder((b) => ({ ...b, color: "#000000" }))}>
                    <span className="kwx-pk-chip" style={{ background: pageBorder.color || "#000000" }} />
                  </Swatches>
                </div>
                <label className="kwx-row">
                  <span>Apply to</span>
                  <select className="kwx-mini" value={pageBorder.apply} onChange={(e) => setPageBorder((b) => ({ ...b, apply: e.target.value }))}>
                    <option value="all">All pages</option><option value="first">First page only</option><option value="notFirst">All but first</option>
                  </select>
                </label>
                <label className="kwx-row">
                  <span>Measure from</span>
                  <select className="kwx-mini" value={pageBorder.from}
                    onChange={(e) => { const from = e.target.value; setPageBorder((b) => ({ ...b, from, space: from === "page" ? 24 : 4 })); }}>
                    <option value="page">Page edge</option><option value="text">Text</option>
                  </select>
                </label>
                <label className="kwx-row">
                  <span>Distance</span>
                  <select className="kwx-mini" value={pageBorder.space} onChange={(e) => setPageBorder((b) => ({ ...b, space: +e.target.value }))}>
                    {[...new Set([0, 4, 8, 12, 18, 24, 31, pageBorder.space])].sort((a, b) => a - b)
                      .map((v) => <option key={v} value={v}>{v} pt</option>)}
                  </select>
                </label>
              </>)}
              <span className="kwx-micro" style={{ marginTop: 4 }}>Header &amp; footer</span>
              <label className="kwx-row">
                <span>Header</span>
                <input type="checkbox" checked={hfOn.header}
                  onChange={(e) => setHfOn((h) => ({ ...h, header: e.target.checked }))} />
              </label>
              {hfOn.header && (
                <label className="kwx-row">
                  <span>Header dist.</span>
                  <select className="kwx-mini" value={headerDist} onChange={(e) => setHeaderDist(+e.target.value)}>
                    {[...new Set([0.3, 0.5, 0.75, 1, headerDist])].sort((a, b) => a - b)
                      .map((v) => <option key={v} value={v}>{v}″</option>)}
                  </select>
                </label>
              )}
              <label className="kwx-row">
                <span>Footer</span>
                <input type="checkbox" checked={hfOn.footer}
                  onChange={(e) => setHfOn((h) => ({ ...h, footer: e.target.checked }))} />
              </label>
              {hfOn.footer && (
                <label className="kwx-row">
                  <span>Footer dist.</span>
                  <select className="kwx-mini" value={footerDist} onChange={(e) => setFooterDist(+e.target.value)}>
                    {[...new Set([0.3, 0.5, 0.75, 1, footerDist])].sort((a, b) => a - b)
                      .map((v) => <option key={v} value={v}>{v}″</option>)}
                  </select>
                </label>
              )}
              {(hfOn.header || hfOn.footer) && (
                <label className="kwx-row">
                  <span>Different first page</span>
                  <input type="checkbox" checked={firstDiff} onChange={(e) => setFirstDiff(e.target.checked)} />
                </label>
              )}
              {(hfOn.header || hfOn.footer) && (
                <label className="kwx-row" title="Even-numbered pages get their own header and footer">
                  <span>Different odd &amp; even</span>
                  <input type="checkbox" checked={evenOdd} onChange={(e) => { setHfActive(null); setEvenOdd(e.target.checked); }} />
                </label>
              )}
            </div>)}
          </aside>
        )}

        {/* desk */}
        <main ref={deskRef} className={`kwx-desk${drop ? " drop" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setDrop(true); }}
          onDragLeave={() => setDrop(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrop(false);
            const f = e.dataTransfer.files?.[0];
            if (!f) return;
            if (f.type.startsWith("image/")) pickImage(f); else openFile(f);
          }}>
          {!rail && (
            <button className="kwx-btn" style={{ position: "sticky", top: 8, marginTop: 8, zIndex: 25 }}
              onClick={() => setRail(true)}><PanelLeft size={14} /> Panel</button>
          )}

          {/* header/footer height measurers — off-screen, mirror the live content */}
          {hfOn.header && (
            <div ref={headerMeasureRef} className="kwx-hf-measure kwx-hfw" style={{ width: contentW }}
              dangerouslySetInnerHTML={{ __html: headerHtml }} />
          )}
          {hfOn.header && firstDiff && (
            <div ref={headerFirstMeasureRef} className="kwx-hf-measure kwx-hfw" style={{ width: contentW }}
              dangerouslySetInnerHTML={{ __html: headerFirstHtml }} />
          )}
          {hfOn.footer && (
            <div ref={footerMeasureRef} className="kwx-hf-measure kwx-hfw" style={{ width: contentW }}
              dangerouslySetInnerHTML={{ __html: footerHtml }} />
          )}
          {hfOn.footer && firstDiff && (
            <div ref={footerFirstMeasureRef} className="kwx-hf-measure kwx-hfw" style={{ width: contentW }}
              dangerouslySetInnerHTML={{ __html: footerFirstHtml }} />
          )}
          {hfOn.header && evenOdd && (
            <div ref={headerEvenMeasureRef} className="kwx-hf-measure kwx-hfw" style={{ width: contentW }}
              dangerouslySetInnerHTML={{ __html: headerEvenHtml }} />
          )}
          {hfOn.footer && evenOdd && (
            <div ref={footerEvenMeasureRef} className="kwx-hf-measure kwx-hfw" style={{ width: contentW }}
              dangerouslySetInnerHTML={{ __html: footerEvenHtml }} />
          )}

          {/* ── horizontal ruler ── */}
          <div className="kwx-hr">
            <div className="kwx-hr-in" ref={rulerRef} style={{ width: pw * zoom }}>
              <div className="kwx-hr-col"
                style={{ left: mlpx * zoom, width: contentW * zoom }} />
              {Array.from({ length: Math.floor(pw / 12) + 1 }, (_, i) => {
                const x = i * 12 * zoom;
                const eighth = i % 8;
                const cls = eighth === 0 ? "maj" : eighth === 4 ? "mid" : "min";
                return <i key={i} className={`kwx-tick ${cls}`} style={{ left: x }} />;
              })}
              {Array.from({ length: Math.floor(pw / 96) + 1 }, (_, i) => (
                i > 0 && <span key={i} className="kwx-num" style={{ left: i * 96 * zoom }}>{i}</span>
              ))}
              <button className={`kwx-h l${grab?.side === "l" ? " grab" : ""}`}
                title={`Left margin — ${ml}″`} aria-label="Left margin"
                style={{ left: mlpx * zoom }}
                onMouseDown={() => setGrab({ side: "l", el: rulerRef.current })} />
              <button className={`kwx-h r${grab?.side === "r" ? " grab" : ""}`}
                title={`Right margin — ${mr}″`} aria-label="Right margin"
                style={{ left: (pw - mrpx) * zoom }}
                onMouseDown={() => setGrab({ side: "r", el: rulerRef.current })} />
            </div>
          </div>

          {/* ── page stack ── */}
          <div className="kwx-stack">
            {/* vertical ruler */}
            <div className="kwx-hv" style={{ height: stackH * zoom, position: "relative" }}>
              {Array.from({ length: Math.floor(stackH / 24) + 1 }, (_, i) => {
                const y = i * 24 * zoom;
                const maj = i % 4 === 0;
                return <i key={i} className={`kwx-vtick ${maj ? "maj" : "min"}`} style={{ top: y }} />;
              })}
              {Array.from({ length: Math.floor(stackH / 96) + 1 }, (_, i) => (
                i > 0 && <span key={i} className="kwx-vnum" style={{ top: i * 96 * zoom }}>{i}</span>
              ))}
            </div>

            <div className="kwx-zoom" style={{ transform: `scale(${zoom})`, width: pw, height: stackH }}>
              <div ref={pagesRef} className="kwx-pages" style={{ width: pw, height: stackH }}>
                {/* the sheets themselves — real, separate, gapped */}
                {Array.from({ length: pages }, (_, i) => (
                  <div key={i} className="kwx-page"
                    style={{ top: i * stride, width: pw, height: ph }}>
                    <div className="kwx-guide"
                      style={{ top: mpx, bottom: mpx, left: mlpx, right: mrpx }} />
                    <span className="kwx-pn">{i + 1} / {pages}</span>
                    {pageBorderEl(i)}
                    {renderBand("header", i)}
                    {renderBand("footer", i)}
                  </div>
                ))}
                {Array.from({ length: Math.max(0, pages - 1) }, (_, i) => (
                  <div key={i} className="kwx-gap"
                    style={{ top: (i + 1) * ph + i * GAP, height: GAP }} />
                ))}

                {/* the single editable layer, floating over the sheets */}
                <div
                  ref={editRef}
                  className={`kwx-doc${painter ? " kwx-painting" : ""}`}
                  onMouseUp={() => { if (painter) setTimeout(paint, 0); }}
                  onMouseMove={onTableMouseMove}
                  onMouseDown={onTableMouseDown}
                  contentEditable
                  suppressContentEditableWarning
                  spellCheck
                  role="textbox"
                  aria-multiline="true"
                  aria-label="Document"
                  style={{
                    position: "absolute",
                    top: topInsetFirst, left: mlpx,
                    width: contentW,
                    minHeight: contentH,
                    /* Word cuts off whatever reaches past the paper's edge (bleed
                       shapes, wide pictures): clip at the page's left and right edges. */
                    clipPath: `inset(-100000px ${-mrpx}px -100000px ${-mlpx}px)`,
                  }}
                  onInput={touched}
                  onKeyDown={keys}
                  onClick={onDocClick}
                  onPaste={(e) => {
                    const img = Array.from(e.clipboardData.items || []).find((i) => i.type.startsWith("image/"));
                    if (img) { e.preventDefault(); fillTarget.current = null; pickImage(img.getAsFile()); }
                  }}
                />

                {/* selected picture: frame, resize handles, placement toolbar */}
                {picBox && (
                  <div className="kwx-pic" style={{ left: picBox.x, top: picBox.y, width: picBox.w, height: picBox.h }}
                    onMouseDown={(e) => e.preventDefault()}>
                    {["nw", "ne", "sw", "se"].map((c) => (
                      <span key={c} className={`kwx-pic-h ${c}`} onPointerDown={(e) => startResize(e, c)} />
                    ))}
                    <span className="kwx-pic-size">{Math.round(picBox.w)} × {Math.round(picBox.h)}</span>
                    {/* above the picture, unless that would leave the page (header logos sit near the top) */}
                    <div className="kwx-pic-bar" style={picBox.y < 64 ? { top: "100%", marginTop: 10 } : { bottom: "100%", marginBottom: 8 }}>
                      {picBox.ph && (
                        <button className="kwx-pic-add" title="Choose a picture" onClick={replacePicture}><ImagePlus size={13} /> Add picture</button>
                      )}
                      {!picBox.slot && (
                        <button title="In line with text" className={picBox.mode === "inline" ? "on" : ""} onClick={() => placePicture("inline")}><Minus size={13} /></button>
                      )}
                      <button title="Align left" className={picBox.slot === "left" ? "on" : ""} onClick={() => placePicture("left")}><AlignLeft size={13} /></button>
                      <button title="Centre" className={picBox.slot === "center" ? "on" : ""} onClick={() => placePicture("center")}><AlignCenter size={13} /></button>
                      <button title="Align right" className={picBox.slot === "right" ? "on" : ""} onClick={() => placePicture("right")}><AlignRight size={13} /></button>
                      <span className="kwx-sep" />
                      {!picBox.slot && (<>
                        <button title="Wrap text — picture on the left" className={picBox.mode === "wrap-left" ? "on" : ""} onClick={() => placePicture("wrap-left")}>
                          <WrapText size={13} style={{ transform: "scaleX(-1)" }} /></button>
                        <button title="Wrap text — picture on the right" className={picBox.mode === "wrap-right" ? "on" : ""} onClick={() => placePicture("wrap-right")}>
                          <WrapText size={13} /></button>
                        <span className="kwx-sep" />
                      </>)}
                      {!picBox.ph && <button title="Original size" onClick={() => pictureSize("original")}>1:1</button>}
                      <button title="Fit to page width" onClick={() => pictureSize("full")}><Maximize2 size={13} /></button>
                      {!picBox.ph && <button title="Replace picture" onClick={replacePicture}><RefreshCw size={13} /></button>}
                      <button title="Delete" onClick={deletePicture}><Trash2 size={13} /></button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </main>

        {/* find */}
        {find && (
          <aside className="kwx-find">
            <div className="kwx-row">
              <span className="kwx-micro">Find &amp; replace</span>
              <button className="kwx-t" style={{ width: 22, height: 22 }} onClick={closeFind} title="Close"><X size={13} /></button>
            </div>
            <input className="kwx-in" autoFocus placeholder="Find" value={find.q}
              onChange={(e) => setFind({ ...find, q: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter") runFind(find.q, hits.i + (e.shiftKey ? -1 : 1)); }} />
            <input className="kwx-in" placeholder="Replace with" value={find.r}
              onChange={(e) => setFind({ ...find, r: e.target.value })} />
            <div className="kwx-row">
              <span className="kwx-hint">
                {find.q ? (hits.n ? `${hits.i + 1} of ${hits.n}` : "No matches") : "Type to search"}
              </span>
              <span style={{ display: "flex", gap: 2 }}>
                <button className="kwx-t" title="Previous" disabled={!hits.n}
                  onClick={() => runFind(find.q, hits.i - 1)}>↑</button>
                <button className="kwx-t" title="Next" disabled={!hits.n}
                  onClick={() => runFind(find.q, hits.i + 1)}>↓</button>
              </span>
            </div>
            <button className="kwx-btn" style={{ justifyContent: "center" }} disabled={!hits.n} onClick={replaceAll}>
              <Check size={14} /> Replace all
            </button>
            <p className="kwx-hint">Matches are highlighted in the page. They are stripped before any export.</p>
          </aside>
        )}
      </div>

      {/* ── status ── */}
      <div className="kwx-status">
        <span><b>{stats.words.toLocaleString()}</b> words</span>
        <span><b>{stats.chars.toLocaleString()}</b> characters</span>
        <span><b>{stats.paras}</b> paragraphs</span>
        <span><b>{pages}</b> {pages === 1 ? "page" : "pages"} · {pageSize}</span>
        <span><b>{breaks.length}</b> {breaks.length === 1 ? "break" : "breaks"}</span>
        <span><b>{Math.max(1, Math.ceil(stats.words / 220))}</b> min read</span>
        <div className="kwx-spring" />
        {note && <span className={/could not|failed/i.test(note) ? "kwx-err" : ""}>{note}</span>}
      </div>
    </div>
  );
}
