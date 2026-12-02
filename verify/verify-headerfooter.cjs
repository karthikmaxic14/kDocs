const fs = require('fs'), { JSDOM } = require('jsdom'), { buildDocx } = require('./_writer.gen.js');

const dom = new JSDOM(`<!doctype html><body></body></html>`);
const doc = dom.window.document;
const hf = (html) => { const d = doc.createElement('div'); d.innerHTML = html; return d; };

const body = doc.createElement('div');
body.innerHTML = `<h1>Page One</h1><p>Body text.</p>
<div class="kwx-pb" contenteditable="false" data-pb="1"></div>
<h1>Page Two</h1><p>More body text.</p>`;

const header = hf(
  '<div class="kwx-hf"><span class="z l"></span><span class="z c">Confidential</span>' +
  '<span class="z r"><span class="kwx-fld" data-fld="PAGE">1</span> of ' +
  '<span class="kwx-fld" data-fld="NUMPAGES">2</span></span></div>'
);
const footer = hf(
  '<div class="kwx-hf"><span class="z l"></span><span class="z c"></span>' +
  '<span class="z r"><span class="kwx-fld" data-fld="DATE">July 13, 2026</span></span></div>'
);
const headerFirst = hf(
  '<div class="kwx-hf"><span class="z l"></span><span class="z c">Title Page</span><span class="z r"></span></div>'
);

const bytes = buildDocx(body, {
  title: 'HF Test', page: 'A4', margin: 1, ml: 1, mr: 1,
  header, footer, headerFirst, headerDist: 0.5, footerDist: 0.5,
});
fs.writeFileSync('hf.docx', Buffer.from(bytes));

const buf = Buffer.from(bytes);
const has = (s) => buf.includes(Buffer.from(s));
const checks = {
  'header1.xml present': has('word/header1.xml'),
  'footer1.xml present': has('word/footer1.xml'),
  'header2.xml present (first-page variant)': has('word/header2.xml'),
  'headerReference default emitted': has('<w:headerReference w:type="default"'),
  'headerReference first emitted': has('<w:headerReference w:type="first"'),
  'footerReference default emitted': has('<w:footerReference w:type="default"'),
  'titlePg emitted (first-page variant present)': has('<w:titlePg/>'),
  'PAGE field emitted as fldSimple': has('w:instr=" PAGE "'),
  'NUMPAGES field emitted as fldSimple': has('w:instr=" NUMPAGES "'),
  'DATE field emitted as fldSimple': has('w:instr=" DATE'),
  'content-types override for header part': has('ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"'),
  'content-types override for footer part': has('ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"'),
  'tab-separated zones (center/right tab stops)': has('<w:tab w:val="center"') && has('<w:tab w:val="right"'),
  'body page break still present': has('w:type="page"'),
};

let ok = true;
for (const [k, v] of Object.entries(checks)) {
  console.log((v ? 'PASS' : 'FAIL'), k);
  if (!v) ok = false;
}

// No firstDiff footer variant in this fixture — footer2.xml must NOT appear.
const noFooterFirst = !has('word/footer2.xml');
console.log((noFooterFirst ? 'PASS' : 'FAIL'), 'footer2.xml absent when footerFirst not supplied');
if (!noFooterFirst) ok = false;

console.log('hf.docx', bytes.length, 'bytes');
if (!ok) process.exit(1);
