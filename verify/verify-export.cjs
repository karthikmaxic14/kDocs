const fs = require('fs');
const { JSDOM } = require('jsdom');
const { buildDocx, domToMarkdown } = require('./_writer.gen.js');
const PNG = fs.readFileSync('sample.b64','utf8').trim();

// Exactly the seed document the editor opens with, plus the harder cases.
const html = `
<h1>Word Document Editor — Architecture Brief</h1>
<p><em>Working note.</em> Mixed <strong>bold</strong>, <u>underline</u>, <s>strike</s>,
<span style="color:#c0392b">colour</span>, <mark>highlight</mark>,
<span style="font-size:20pt;font-family:Georgia">Georgia 20pt</span>,
<a href="https://karthikm.me">a link</a>.</p>
<h2>Build sequence</h2>
<table><thead><tr><th>Phase</th><th>Scope</th><th>Where</th></tr></thead>
<tbody><tr><td>1</td><td>Model + layout</td><td>Browser</td></tr>
<tr><td>3</td><td>DOCX ⇄ model</td><td style="background-color:#dff5e1">Java</td></tr></tbody></table>
<ol><li>DOCX in<ul><li>nested</li><li>nested two</li></ul></li><li>DOCX out</li></ol>
<blockquote>Three or four hard problems stacked together.</blockquote>
<pre>const bytes = buildDocx(body, { page: 'A4' });</pre>
<hr>
<p style="text-align:center"><img src="data:image/png;base64,${PNG}" width="140" height="140"></p>
<p style="text-align:justify">Justified. Justified. Justified. Justified. Justified. Justified. Justified. Justified.</p>
`;
const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
global.Buffer = Buffer;
const bytes = buildDocx(dom.window.document.body, { title:'Architecture Brief', page:'A4', margin:1 });
fs.writeFileSync('shipped.docx', Buffer.from(bytes));
console.log('shipped.docx', bytes.length, 'bytes');
console.log('--- markdown export sample ---');
console.log(domToMarkdown(dom.window.document.body).split('\n').slice(0,10).join('\n'));
