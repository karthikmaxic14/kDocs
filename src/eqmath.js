/* Equations.
   The editable form of an equation is a LaTeX-style source (the subset
   people actually type: \frac, ^, _, \sqrt, \sum, \int, \lim, \left( \right),
   matrices, accents, Greek and operator names). It renders to MathML on
   screen and to OMML — Word's own equation format — on export; OMML read
   from a .docx converts back to the same source, so equations stay editable
   both ways. Pure functions, no DOM beyond walking a parsed XML element. */

export const EQ_GREEK = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε", zeta: "ζ", eta: "η",
  theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π",
  varpi: "ϖ", rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ", phi: "ϕ",
  varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Upsilon: "Υ",
  Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};
/* Operators and relations (spaced as operators). */
export const EQ_OPS = {
  pm: "±", mp: "∓", times: "×", div: "÷", cdot: "⋅", ast: "∗", star: "⋆", circ: "∘", bullet: "∙",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", sim: "∼",
  simeq: "≃", cong: "≅", propto: "∝", ll: "≪", gg: "≫", in: "∈", notin: "∉", ni: "∋",
  subset: "⊂", supset: "⊃", subseteq: "⊆", supseteq: "⊇", cup: "∪", cap: "∩", setminus: "∖",
  forall: "∀", exists: "∃", neg: "¬", lnot: "¬", land: "∧", wedge: "∧", lor: "∨", vee: "∨",
  to: "→", rightarrow: "→", leftarrow: "←", gets: "←", Rightarrow: "⇒", Leftarrow: "⇐",
  leftrightarrow: "↔", Leftrightarrow: "⇔", mapsto: "↦", implies: "⟹", iff: "⟺",
  uparrow: "↑", downarrow: "↓", perp: "⊥", parallel: "∥", mid: "∣", therefore: "∴", because: "∵",
  oplus: "⊕", otimes: "⊗", odot: "⊙", langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋",
  lceil: "⌈", rceil: "⌉", vert: "|", Vert: "‖", ldots: "…", cdots: "⋯", vdots: "⋮", ddots: "⋱", dots: "…",
};
/* Symbols that behave like letters (upright). */
export const EQ_SYMS = {
  infty: "∞", partial: "∂", nabla: "∇", hbar: "ℏ", ell: "ℓ", emptyset: "∅", varnothing: "∅",
  aleph: "ℵ", Re: "ℜ", Im: "ℑ", angle: "∠", degree: "°", prime: "′", wp: "℘",
};
export const EQ_NARY = { sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭", oint: "∮", bigcup: "⋃", bigcap: "⋂", bigoplus: "⨁", bigotimes: "⨂" };
const INTEGRALS = new Set(["∫", "∬", "∭", "∮"]);
export const EQ_FUNCS = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh",
  "tanh", "coth", "log", "ln", "lg", "exp", "lim", "max", "min", "sup", "inf", "det", "gcd", "deg", "arg", "dim", "ker", "mod", "Pr", "liminf", "limsup"]);
/* Accent → [OMML combining char, MathML visible char]. */
const ACCENTS = {
  hat: ["̂", "^"], widehat: ["̂", "^"], vec: ["⃗", "→"], dot: ["̇", "˙"], ddot: ["̈", "¨"],
  tilde: ["̃", "~"], widetilde: ["̃", "~"], check: ["̌", "ˇ"], breve: ["̆", "˘"], acute: ["́", "´"], grave: ["̀", "`"],
};
const SPACES = { ",": 0.17, ":": 0.22, ";": 0.28, " ": 0.25, quad: 1, qquad: 2, "!": 0 };
const MATRIX_ENV = { matrix: ["", ""], pmatrix: ["(", ")"], bmatrix: ["[", "]"], Bmatrix: ["{", "}"], vmatrix: ["|", "|"], Vmatrix: ["‖", "‖"], cases: ["{", ""], aligned: ["", ""], align: ["", ""], "align*": ["", ""], array: ["", ""], gathered: ["", ""] };
/* Operators that end the operand of ∑ / ∫ (Word does the same with its linear format). */
const NARY_STOP = new Set(["+", "-", "−", "=", "<", ">", "≤", "≥", "≠", "≈", "≡", ",", ";", "→", "⇒", "⇔", "±", "∓"]);

/* ── parse ─────────────────────────────────────────────────────────── */
export function parseTex(src) {
  const s = String(src || "");
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const peek = () => { ws(); return s[i]; };
  const readCmd = () => {          // at "\"
    i++;
    if (/[a-zA-Z]/.test(s[i] || "")) { const st = i; while (/[a-zA-Z*]/.test(s[i] || "")) i++; return s.slice(st, i); }
    return s[i++] || "";
  };
  const atCmd = (name) => { ws(); if (s[i] !== "\\") return false; const save = i; const c = readCmd(); if (c === name) return true; i = save; return false; };
  const readRaw = () => {          // {raw text} with nested braces
    ws();
    if (s[i] !== "{") { const c = s[i] || ""; i++; return c; }
    let depth = 0, out = "";
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "{") { if (depth++ === 0) continue; }
      else if (c === "}") { if (--depth === 0) { i++; break; } }
      else if (c === "\\" && (s[i + 1] === "{" || s[i + 1] === "}")) { out += s[++i]; continue; }
      out += c;
    }
    return out;
  };
  const readDelim = () => {
    ws();
    if (s[i] === "\\") {
      const c = readCmd();
      if (c === "{" || c === "lbrace") return "{";
      if (c === "}" || c === "rbrace") return "}";
      if (c === "|" || c === "Vert") return "‖";
      return EQ_OPS[c] || "";
    }
    const c = s[i++] || "";
    return c === "." ? "" : c;
  };

  function parseRow(stop) {
    const list = [];
    for (;;) {
      ws();
      if (i >= s.length) break;
      if (stop && stop()) break;
      const c = s[i];
      if (c === "}" ) { i++; continue; }     // stray close brace: ignore
      if (c === "^" || c === "_") {
        i++;
        const arg = parseArg();
        let base = list.pop() || { t: "row", c: [] };
        if (base.t === "nary" || base.t === "limfn") { base[c === "^" ? "sup" : "sub"] = arg; list.push(base); continue; }
        if (c === "_" && base.t === "sup") base = { t: "subsup", b: base.b, sub: arg, sup: base.sup };
        else if (c === "^" && base.t === "sub") base = { t: "subsup", b: base.b, sub: base.sub, sup: arg };
        else base = c === "^" ? { t: "sup", b: base, sup: arg } : { t: "sub", b: base, sub: arg };
        list.push(base);
        continue;
      }
      if (c === "'") { i++; const base = list.pop() || { t: "row", c: [] }; list.push({ t: "sup", b: base, sup: { t: "op", v: "′" } }); continue; }
      const a = parseAtom();
      if (a) list.push(a);
    }
    /* ∑ and ∫ take what follows as their operand, up to the next + − = … */
    const out = [];
    for (let k = 0; k < list.length; k++) {
      const n = list[k];
      out.push(n);
      if (n.t === "nary" && !n.e) {
        const e = [];
        while (k + 1 < list.length && !(list[k + 1].t === "op" && NARY_STOP.has(list[k + 1].v))) e.push(list[++k]);
        n.e = { t: "row", c: e };
      }
    }
    return { t: "row", c: out };
  }
  function parseGroup() {          // at "{"
    i++;
    const r = parseRow(() => s[i] === "}");
    if (s[i] === "}") i++;
    return r.c.length === 1 ? r.c[0] : r;
  }
  function parseArg() {
    ws();
    if (s[i] === "{") return parseGroup();
    if (/[0-9]/.test(s[i] || "")) return { t: "num", v: s[i++] };
    return parseAtom() || { t: "row", c: [] };
  }
  function parseAtom() {
    ws();
    const c = s[i];
    if (c === undefined) return null;
    if (c === "{") return parseGroup();
    if (/[0-9.]/.test(c)) {
      const st = i;
      while (/[0-9.]/.test(s[i] || "")) i++;
      return { t: "num", v: s.slice(st, i) };
    }
    if (/[a-zA-Z]/.test(c)) { i++; return { t: "id", v: c }; }
    if (c === "&") { i++; return null; }
    if (c !== "\\") { i++; return { t: "op", v: c === "-" ? "−" : c === "*" ? "∗" : c }; }
    const cmd = readCmd();
    if (cmd === "\\") return null;                         // row break outside a matrix
    if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac" || cmd === "cfrac") return { t: "frac", n: parseArg(), d: parseArg() };
    if (cmd === "binom") { const n = parseArg(), d = parseArg(); return { t: "delim", open: "(", close: ")", e: { t: "frac", n, d, bar: false } }; }
    if (cmd === "sqrt") {
      ws();
      let deg = null;
      if (s[i] === "[") { i++; deg = parseRow(() => s[i] === "]"); if (s[i] === "]") i++; }
      return { t: "sqrt", deg, e: parseArg() };
    }
    if (cmd === "left") {
      const open = readDelim();
      const e = parseRow(() => { ws(); return s.startsWith("\\right", i); });
      let close = "";
      if (atCmd("right")) close = readDelim();
      return { t: "delim", open, close, e };
    }
    if (cmd === "right") { readDelim(); return null; }
    if (cmd === "begin") {
      const env = readRaw();
      const [open, close] = MATRIX_ENV[env] || ["", ""];
      if (env === "array") readRaw();                    // column spec
      const rows = [];
      let row = [];
      for (;;) {
        const cell = parseRow(() => { ws(); return s[i] === "&" || s.startsWith("\\\\", i) || s.startsWith("\\end", i); });
        row.push(cell);
        ws();
        if (s[i] === "&") { i++; continue; }
        if (s.startsWith("\\\\", i)) { i += 2; rows.push(row); row = []; continue; }
        if (s.startsWith("\\end", i)) { i += 4; readRaw(); }
        rows.push(row);
        break;
      }
      const clean = rows.filter((r) => r.some((c) => c.c.length) || rows.length === 1);
      return { t: "matrix", env, open, close, rows: clean.length ? clean : [[{ t: "row", c: [] }]] };
    }
    if (EQ_NARY[cmd]) return { t: "nary", chr: EQ_NARY[cmd], sub: null, sup: null, e: null };
    if (cmd === "lim" || cmd === "limsup" || cmd === "liminf" || cmd === "max" || cmd === "min") return { t: "limfn", v: cmd === "limsup" ? "lim sup" : cmd === "liminf" ? "lim inf" : cmd, sub: null };
    if (EQ_FUNCS.has(cmd)) return { t: "fn", v: cmd };
    if (cmd === "operatorname" || cmd === "mathrm" || cmd === "rm") return { t: "fn", v: readRaw() };
    if (cmd === "text" || cmd === "textrm" || cmd === "mbox" || cmd === "textit" || cmd === "textbf") return { t: "text", v: readRaw() };
    if (cmd === "mathbf" || cmd === "boldsymbol" || cmd === "mathit" || cmd === "mathbb" || cmd === "mathcal") return parseArg();
    if (ACCENTS[cmd]) return { t: "acc", name: cmd, e: parseArg() };
    if (cmd === "bar" || cmd === "overline") return { t: "bar", pos: "top", e: parseArg() };
    if (cmd === "underline") return { t: "bar", pos: "bot", e: parseArg() };
    if (EQ_GREEK[cmd]) return { t: "id", v: EQ_GREEK[cmd], up: /^[A-Z]/.test(cmd) };
    if (EQ_SYMS[cmd]) return { t: "id", v: EQ_SYMS[cmd], up: true };
    if (EQ_OPS[cmd]) return { t: "op", v: EQ_OPS[cmd] };
    if (cmd in SPACES) return { t: "space", w: SPACES[cmd] };
    if (cmd === "{" || cmd === "}" || cmd === "|" || cmd === "%" || cmd === "$" || cmd === "#" || cmd === "&" || cmd === "_") return { t: "op", v: cmd === "|" ? "‖" : cmd };
    if (cmd === "left." || cmd === "displaystyle" || cmd === "textstyle" || cmd === "limits" || cmd === "nolimits") return null;
    return { t: "text", v: "\\" + cmd };                // unknown command: show it as typed
  }
  return parseRow(null);
}

/* ── MathML (screen) ───────────────────────────────────────────────── */
const xe = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FENCE = new Set(["(", ")", "[", "]", "{", "}", "|", "‖", "⟨", "⟩", "⌊", "⌋", "⌈", "⌉"]);
function mml(n, display) {
  const go = (x) => mml(x, display);
  const wrap = (x) => (x && x.t === "row" ? go(x) : `<mrow>${go(x)}</mrow>`);
  if (!n) return "<mrow></mrow>";
  switch (n.t) {
    case "row": return `<mrow>${n.c.map(go).join("")}</mrow>`;
    case "id": return `<mi${n.up ? ' mathvariant="normal"' : ""}>${xe(n.v)}</mi>`;
    case "num": return `<mn>${xe(n.v)}</mn>`;
    case "op": return `<mo${FENCE.has(n.v) ? ' stretchy="false"' : ""}>${xe(n.v)}</mo>`;
    case "text": return `<mtext>${xe(n.v)}</mtext>`;
    case "fn": return `<mi mathvariant="normal">${xe(n.v)}</mi><mo>&#x2061;</mo>`;
    case "space": return `<mspace width="${n.w}em"></mspace>`;
    case "frac": return `<mfrac${n.bar === false ? ' linethickness="0"' : ""}>${wrap(n.n)}${wrap(n.d)}</mfrac>`;
    case "sup": return `<msup>${wrap(n.b)}${wrap(n.sup)}</msup>`;
    case "sub": return `<msub>${wrap(n.b)}${wrap(n.sub)}</msub>`;
    case "subsup": return `<msubsup>${wrap(n.b)}${wrap(n.sub)}${wrap(n.sup)}</msubsup>`;
    case "sqrt": return n.deg && n.deg.c.length ? `<mroot>${wrap(n.e)}${wrap(n.deg)}</mroot>` : `<msqrt>${go(n.e)}</msqrt>`;
    case "nary": {
      const big = `<mo largeop="true" movablelimits="${display ? "false" : "true"}">${n.chr}</mo>`;
      const under = !INTEGRALS.has(n.chr);
      let op = big;
      if (n.sub && n.sup) op = under ? `<munderover>${big}${wrap(n.sub)}${wrap(n.sup)}</munderover>` : `<msubsup>${big}${wrap(n.sub)}${wrap(n.sup)}</msubsup>`;
      else if (n.sub) op = under ? `<munder>${big}${wrap(n.sub)}</munder>` : `<msub>${big}${wrap(n.sub)}</msub>`;
      else if (n.sup) op = under ? `<mover>${big}${wrap(n.sup)}</mover>` : `<msup>${big}${wrap(n.sup)}</msup>`;
      return `<mrow>${op}${n.e ? go(n.e) : ""}</mrow>`;
    }
    case "limfn": {
      const name = `<mi mathvariant="normal">${xe(n.v)}</mi>`;
      return n.sub ? `<munder>${name}${wrap(n.sub)}</munder>` : name;
    }
    case "delim": return `<mrow>${n.open ? `<mo fence="true">${xe(n.open)}</mo>` : ""}${go(n.e)}${n.close ? `<mo fence="true">${xe(n.close)}</mo>` : ""}</mrow>`;
    case "acc": return `<mover accent="true">${wrap(n.e)}<mo>${xe(ACCENTS[n.name][1])}</mo></mover>`;
    case "bar": return n.pos === "bot" ? `<munder accentunder="true">${wrap(n.e)}<mo>_</mo></munder>` : `<mover accent="true">${wrap(n.e)}<mo>¯</mo></mover>`;
    case "matrix": {
      const align = n.env === "cases" || /align/.test(n.env) ? ' columnalign="left"' : "";
      const t = `<mtable${align}>${n.rows.map((r) => `<mtr>${r.map((c) => `<mtd>${go(c)}</mtd>`).join("")}</mtr>`).join("")}</mtable>`;
      return `<mrow>${n.open ? `<mo fence="true">${xe(n.open)}</mo>` : ""}${t}${n.close ? `<mo fence="true">${xe(n.close)}</mo>` : ""}</mrow>`;
    }
    default: return "";
  }
}
export function texToMathML(tex, display = false) {
  return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${display ? "block" : "inline"}">${mml(parseTex(tex), display)}</math>`;
}

/* ── OMML (Word) ───────────────────────────────────────────────────── */
const MATH_FONT = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';
const mrun = (t, kind = "") => {
  const rpr = kind === "up" ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : kind === "text" ? "<m:rPr><m:nor/></m:rPr>" : "";
  return `<m:r>${rpr}${MATH_FONT}<m:t xml:space="preserve">${xe(t)}</m:t></m:r>`;
};
function omml(n) {
  if (!n) return "";
  switch (n.t) {
    case "row": return n.c.map(omml).join("");
    case "id": return mrun(n.v, n.up ? "up" : "");
    case "num": case "op": return mrun(n.v);
    case "text": return mrun(n.v, "text");
    case "fn": return mrun(n.v, "up");
    case "space": return n.w ? mrun(n.w >= 1 ? " ".repeat(Math.round(n.w)) : " ") : "";
    case "frac": return `<m:f>${n.bar === false ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ""}<m:num>${omml(n.n)}</m:num><m:den>${omml(n.d)}</m:den></m:f>`;
    case "sup": return `<m:sSup><m:e>${omml(n.b)}</m:e><m:sup>${omml(n.sup)}</m:sup></m:sSup>`;
    case "sub": return `<m:sSub><m:e>${omml(n.b)}</m:e><m:sub>${omml(n.sub)}</m:sub></m:sSub>`;
    case "subsup": return `<m:sSubSup><m:e>${omml(n.b)}</m:e><m:sub>${omml(n.sub)}</m:sub><m:sup>${omml(n.sup)}</m:sup></m:sSubSup>`;
    case "sqrt": return n.deg && n.deg.c.length
      ? `<m:rad><m:deg>${omml(n.deg)}</m:deg><m:e>${omml(n.e)}</m:e></m:rad>`
      : `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${omml(n.e)}</m:e></m:rad>`;
    case "nary": {
      const pr = `<m:naryPr><m:chr m:val="${n.chr}"/><m:limLoc m:val="${INTEGRALS.has(n.chr) ? "subSup" : "undOvr"}"/>` +
        `${n.sub ? "" : '<m:subHide m:val="1"/>'}${n.sup ? "" : '<m:supHide m:val="1"/>'}</m:naryPr>`;
      return `<m:nary>${pr}<m:sub>${omml(n.sub)}</m:sub><m:sup>${omml(n.sup)}</m:sup><m:e>${omml(n.e)}</m:e></m:nary>`;
    }
    case "limfn": return n.sub
      ? `<m:limLow><m:e>${mrun(n.v, "up")}</m:e><m:lim>${omml(n.sub)}</m:lim></m:limLow>`
      : mrun(n.v, "up");
    case "delim": return `<m:d><m:dPr><m:begChr m:val="${xe(n.open)}"/><m:endChr m:val="${xe(n.close)}"/></m:dPr><m:e>${omml(n.e)}</m:e></m:d>`;
    case "acc": return `<m:acc><m:accPr><m:chr m:val="${ACCENTS[n.name][0]}"/></m:accPr><m:e>${omml(n.e)}</m:e></m:acc>`;
    case "bar": return `<m:bar><m:barPr><m:pos m:val="${n.pos === "bot" ? "bot" : "top"}"/></m:barPr><m:e>${omml(n.e)}</m:e></m:bar>`;
    case "matrix": {
      let body;
      if (/align|gathered/.test(n.env)) {
        /* Rows of one equation each: Word's equation array. */
        body = `<m:eqArr>${n.rows.map((r) => `<m:e>${r.map(omml).join("")}</m:e>`).join("")}</m:eqArr>`;
      } else {
        const cols = Math.max(...n.rows.map((r) => r.length));
        body = `<m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${cols}"/><m:mcJc m:val="${n.env === "cases" ? "left" : "center"}"/></m:mcPr></m:mc></m:mcs></m:mPr>` +
          n.rows.map((r) => `<m:mr>${Array.from({ length: cols }, (_, k) => `<m:e>${omml(r[k])}</m:e>`).join("")}</m:mr>`).join("") + "</m:m>";
      }
      return n.open || n.close
        ? `<m:d><m:dPr><m:begChr m:val="${xe(n.open)}"/><m:endChr m:val="${xe(n.close)}"/></m:dPr><m:e>${body}</m:e></m:d>`
        : body;
    }
    default: return "";
  }
}
export function texToOmml(tex, display = false) {
  const inner = `<m:oMath>${omml(parseTex(tex))}</m:oMath>`;
  return display ? `<m:oMathPara>${inner}</m:oMathPara>` : inner;
}

/* ── OMML → source (import) ────────────────────────────────────────── */
const REV = (() => {
  const m = new Map();
  for (const tbl of [EQ_SYMS, EQ_OPS, EQ_GREEK, EQ_NARY]) for (const [k, v] of Object.entries(tbl)) if (!m.has(v)) m.set(v, k);
  m.delete("|");
  return m;
})();
const ACC_REV = Object.fromEntries(Object.entries(ACCENTS).filter(([k]) => !/^wide/.test(k)).map(([k, v]) => [v[0], k]));
const cat = (a, b) => (/\\[a-zA-Z]+$/.test(a) && /^[a-zA-Z0-9]/.test(b) ? `${a} ${b}` : a + b);
const grp = (t) => (t.length === 1 || /^\\[a-zA-Z]+$/.test(t) ? t : `{${t}}`);
const mkids = (el, name) => Array.from(el?.children || []).filter((c) => c.localName === name);
const mkid = (el, name) => mkids(el, name)[0] || null;
const mval = (el) => el?.getAttribute("m:val") ?? el?.getAttributeNS?.("http://schemas.openxmlformats.org/officeDocument/2006/math", "val") ?? null;
function texChars(t, upright) {
  let out = "";
  for (const ch of Array.from(t)) {
    if (ch === "−") out = cat(out, "-");
    else if (REV.has(ch) && !(upright === false && /[a-zA-Z]/.test(ch))) out = cat(out, "\\" + REV.get(ch));
    else if ("{}".includes(ch)) out += "\\" + ch;
    else if (ch === "∗") out += "*";
    else if (ch === "′") out += "'";
    else out = cat(out, ch);
  }
  return out;
}
export function ommlToTex(el) {
  const kidsTex = (e) => Array.from(e?.children || []).reduce((a, c) => cat(a, node(c)), "");
  function node(e) {
    switch (e.localName) {
      case "r": {
        const t = Array.from(e.children).filter((c) => c.localName === "t").map((c) => c.textContent).join("");
        const rpr = mkid(e, "rPr");
        if (mkid(rpr, "nor")) return `\\text{${t}}`;
        const up = mval(mkid(rpr, "sty")) === "p";
        if (up && EQ_FUNCS.has(t.trim())) return "\\" + t.trim();
        return texChars(t);
      }
      case "f": {
        return `\\frac{${kidsTex(mkid(e, "num"))}}{${kidsTex(mkid(e, "den"))}}`;
      }
      case "sSup": return `${grp(kidsTex(mkid(e, "e")))}^${grp(kidsTex(mkid(e, "sup")))}`;
      case "sSub": return `${grp(kidsTex(mkid(e, "e")))}_${grp(kidsTex(mkid(e, "sub")))}`;
      case "sSubSup": return `${grp(kidsTex(mkid(e, "e")))}_${grp(kidsTex(mkid(e, "sub")))}^${grp(kidsTex(mkid(e, "sup")))}`;
      case "sPre": return `{}_${grp(kidsTex(mkid(e, "sub")))}^${grp(kidsTex(mkid(e, "sup")))}${grp(kidsTex(mkid(e, "e")))}`;
      case "rad": {
        const hide = mval(mkid(mkid(e, "radPr"), "degHide"));
        const deg = kidsTex(mkid(e, "deg"));
        return hide === "1" || hide === "on" || hide === "true" || !deg ? `\\sqrt{${kidsTex(mkid(e, "e"))}}` : `\\sqrt[${deg}]{${kidsTex(mkid(e, "e"))}}`;
      }
      case "nary": {
        const pr = mkid(e, "naryPr");
        const chr = mval(mkid(pr, "chr")) || "∫";
        const hidden = (n) => ["1", "on", "true"].includes(mval(mkid(pr, n)) || "");
        let t = REV.has(chr) && EQ_NARY[REV.get(chr)] ? "\\" + REV.get(chr) : texChars(chr);
        const sub = hidden("subHide") ? "" : kidsTex(mkid(e, "sub"));
        const sup = hidden("supHide") ? "" : kidsTex(mkid(e, "sup"));
        if (sub) t += `_${grp(sub)}`;
        if (sup) t += `^${grp(sup)}`;
        return `${t}{${kidsTex(mkid(e, "e"))}}`;
      }
      case "d": {
        const pr = mkid(e, "dPr");
        const chr = (n, dflt) => { const c = mkid(pr, n); return c ? mval(c) ?? "" : dflt; };
        const open = chr("begChr", "("), close = chr("endChr", ")"), sep = chr("sepChr", "|");
        const es = mkids(e, "e");
        /* A bar-less fraction in parentheses is a binomial. */
        const only = es.length === 1 && es[0].children.length === 1 ? es[0].children[0] : null;
        if (only && only.localName === "f" && open === "(" && close === ")" && mval(mkid(mkid(only, "fPr"), "type")) === "noBar") {
          return `\\binom{${kidsTex(mkid(only, "num"))}}{${kidsTex(mkid(only, "den"))}}`;
        }
        /* A matrix in brackets is a pmatrix / bmatrix … */
        if (es.length === 1 && es[0].children.length === 1 && es[0].children[0].localName === "m") {
          const env = Object.entries(MATRIX_ENV).find(([k, v]) => v[0] === open && v[1] === close && !/align|array|gath/.test(k))?.[0];
          if (env) return matrixTex(es[0].children[0], env);
        }
        if (es.length === 1 && es[0].children.length === 1 && es[0].children[0].localName === "eqArr" && open === "{" && !close) {
          return `\\begin{cases}${mkids(es[0].children[0], "e").map((r) => kidsTex(r)).join("\\\\")}\\end{cases}`;
        }
        const d = (c) => (c === "" ? "." : c === "{" ? "\\{" : c === "}" ? "\\}" : REV.has(c) ? "\\" + REV.get(c) : c);
        return `\\left${d(open)}${es.map(kidsTex).join(texChars(sep))}\\right${d(close)}`;
      }
      case "acc": {
        const chr = mval(mkid(mkid(e, "accPr"), "chr")) || "̂";
        return `\\${ACC_REV[chr] || "hat"}{${kidsTex(mkid(e, "e"))}}`;
      }
      case "bar": return `\\${mval(mkid(mkid(e, "barPr"), "pos")) === "top" ? "overline" : "underline"}{${kidsTex(mkid(e, "e"))}}`;
      case "m": return matrixTex(e, "matrix");
      case "eqArr": return `\\begin{aligned}${mkids(e, "e").map((r) => kidsTex(r)).join("\\\\")}\\end{aligned}`;
      case "func": return cat(kidsTex(mkid(e, "fName")), " " + kidsTex(mkid(e, "e"))).replace(/^\s+/, "");
      case "limLow": {
        const base = kidsTex(mkid(e, "e"));
        const lim = kidsTex(mkid(e, "lim"));
        return `${/^(lim|max|min)$/.test(base) ? "\\" + base : grp(base)}_${grp(lim)}`;
      }
      case "limUpp": return `${grp(kidsTex(mkid(e, "e")))}^${grp(kidsTex(mkid(e, "lim")))}`;
      case "groupChr": case "box": case "borderBox": case "phant": return kidsTex(mkid(e, "e"));
      case "oMath": case "e": case "num": case "den": case "sub": case "sup": case "deg": case "lim": case "fName": return kidsTex(e);
      default: return "";
    }
  }
  function matrixTex(m, env) {
    return `\\begin{${env}}${mkids(m, "mr").map((r) => mkids(r, "e").map(kidsTex).join("&")).join("\\\\")}\\end{${env}}`;
  }
  return node(el).trim();
}

/* The editor's equation element: the source rides along in data-tex. */
export function eqHtml(tex, display = false) {
  return `<span class="kwx-eq" contenteditable="false" data-tex="${xe(tex)}" data-display="${display ? 1 : 0}">${texToMathML(tex, display)}</span>`;
}
