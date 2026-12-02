/* Pulls the OOXML writer out of the shipped component so it can be tested
   under Node with jsdom. The writer is the durable asset here: it takes a
   DOM element in and returns .docx bytes out, so it survives any change of
   editor substrate (contentEditable -> Tiptap/ProseMirror/Lexical). */
const fs = require('fs');
const src = fs.readFileSync(__dirname + '/../src/WordDocumentEditor.jsx', 'utf8');
const start = src.indexOf('const CRC_TABLE');
const end   = src.indexOf('/* ══════════════════════════════════════════════════════════════════════\n   PART 3');
let core = src.slice(start, end);
core = core.replace('const bin = atob(s);', 'const bin = Buffer.from(s, "base64").toString("binary");');
/* The equation engine lives in its own module; inline it (minus `export`). */
const eq = fs.readFileSync(__dirname + '/../src/eqmath.js', 'utf8').replace(/^export /gm, '');
core = 'const { unzipSync } = require("fflate");\n' + eq + '\n' + core;
fs.writeFileSync(
  __dirname + '/_writer.gen.js',
  core + '\nmodule.exports = { buildDocx, domToMarkdown, markdownToHtml, parseDocxToHtml, readDocx };\n'
);
console.log('extracted writer ->', 'verify/_writer.gen.js');
