const fs=require('fs'), {JSDOM}=require('jsdom'), {buildDocx}=require('./_writer.gen.js');
const html = `
<h1>Page One</h1>
<p>Content before the break. The next element is a hard page break.</p>
<div class="kwx-pb" contenteditable="false" data-pb="1"></div>
<h1>Page Two</h1>
<p>This must begin on a new sheet in Word — not be pushed there by filler paragraphs.</p>
<div class="kwx-pb" contenteditable="false" data-pb="1"></div>
<h1>Page Three</h1>
<p>And this on a third.</p>`;
const dom=new JSDOM(`<!doctype html><body>${html}</body>`);
const b=buildDocx(dom.window.document.body,{title:'Break Test',page:'A4',margin:1});
fs.writeFileSync('pb.docx',Buffer.from(b));
console.log('pb.docx',b.length,'bytes');
