const fs = require('fs');
const { JSDOM } = require('jsdom');
const { zipSync, strToU8 } = require('fflate');

/* parseDocxToHtml() uses the ambient document/DOMParser/btoa, same as a
   browser — wire jsdom's up as globals before requiring the generated module. */
const shimDom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
global.document = shimDom.window.document;
global.DOMParser = shimDom.window.DOMParser;
/* not shimDom.window.btoa: jsdom's btoa calls the global btoa internally, so aliasing it recurses forever */
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
global.Buffer = Buffer;

const { buildDocx, parseDocxToHtml, readDocx } = require('./_writer.gen.js');

const checks = {};
const has = (html, s) => new RegExp(s, 'i').test(html);

/* ── round-trip: our own writer's output fed back into the new reader ──
   Exercises direct font/size/color/alignment/bold/italic/underline/strike/
   highlight, headings, nested lists, a shaded/colspan-free table, an image,
   a hyperlink, and a page break — everything the writer already emits. */
const PNG = fs.readFileSync('sample.b64', 'utf8').trim();
const sourceHtml = `
<h1>Report Title</h1>
<p style="text-align:center"><span style="font-family:Georgia;font-size:16pt;color:#c0392b">Centered colored text</span></p>
<p><strong>Bold</strong> <em>italic</em> <u>underline</u> <s>strike</s> <mark>highlighted</mark>.</p>
<p style="text-align:right">Right aligned paragraph.</p>
<ol><li>First<ul><li>Nested bullet</li></ul></li><li>Second</li></ol>
<table><thead><tr><th>Phase</th><th>Scope</th></tr></thead>
<tbody><tr><td>1</td><td style="background-color:#dff5e1">Shaded</td></tr></tbody></table>
<p><a href="https://example.com">a link</a></p>
<p><img src="data:image/png;base64,${PNG}" width="140" height="140"></p>
<div class="kwx-pb" contenteditable="false" data-pb="1"></div>
<h2>Page Two</h2>
<p>After the break.</p>
`;
const srcDom = new JSDOM(`<!doctype html><body>${sourceHtml}</body>`);
const bytes = buildDocx(srcDom.window.document.body, { title: 'Import Test', page: 'A4', margin: 1 });
fs.writeFileSync('import-roundtrip.docx', Buffer.from(bytes));

const rt = parseDocxToHtml(bytes);
fs.writeFileSync('import-roundtrip.html', rt);

checks['heading 1 survives'] = has(rt, '<h1[^>]*>(<[^>]+>)*Report Title(</[^>]+>)*</h1>');
checks['heading 2 (after break) survives'] = has(rt, '<h2[^>]*>(<[^>]+>)*Page Two(</[^>]+>)*</h2>');
checks['direct font-family survives'] = has(rt, 'font-family:Georgia');
checks['direct font-size survives'] = has(rt, 'font-size:16pt');
checks['direct color survives'] = has(rt, 'color:#c0392b');
checks['center alignment survives'] = has(rt, 'text-align:\\s*center');
checks['right alignment survives'] = has(rt, 'text-align:\\s*right');
checks['bold survives'] = has(rt, '<strong>Bold</strong>');
checks['italic survives'] = has(rt, '<em>italic</em>');
checks['underline survives'] = has(rt, '<u>underline</u>');
checks['strike survives'] = has(rt, '<s>strike</s>');
checks['highlight survives as background-color'] = has(rt, 'background-color:#fff176');
checks['nested list reconstructed (ol > li > ul > li)'] = has(rt, '<ol[^>]*>.*<ul[^>]*><li[^>]*>(<[^>]+>)*Nested bullet(</[^>]+>)*</li></ul>.*</ol>');
checks['table header cell survives'] = has(rt, 'Phase');
checks['shaded table cell survives'] = has(rt, 'background-color:#dff5e1');
checks['hyperlink target survives'] = has(rt, 'href="https://example.com"');
checks['image re-embedded as data URI'] = has(rt, 'data:image/png;base64,');
checks['image dimensions survive'] = has(rt, 'width="140"') && has(rt, 'height="140"');
checks['hard page break reconstructed'] = has(rt, 'class="kwx-pb"');

/* ── theme resolution + real DEFLATE ── the one path the writer round-trip
   can't exercise, since buildDocx() never emits theme refs or compresses. */
const themeDocXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body><w:p><w:r><w:rPr><w:color w:themeColor="accent1"/></w:rPr><w:t>Themed text</w:t></w:r></w:p></w:body>
</w:document>`;
const theme1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
<a:themeElements>
<a:clrScheme name="Office">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="44546A"/></a:dk2>
<a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
<a:accent1><a:srgbClr val="4472C4"/></a:accent1>
<a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
<a:accent4><a:srgbClr val="FFC000"/></a:accent4>
<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
<a:accent6><a:srgbClr val="70AD47"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink>
<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="Office">
<a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont>
<a:minorFont><a:latin typeface="Calibri"/></a:minorFont>
</a:fontScheme>
</a:themeElements>
</a:theme>`;

const themeZip = zipSync(
  { 'word/document.xml': strToU8(themeDocXml), 'word/theme/theme1.xml': strToU8(theme1Xml) },
  { level: 6 } // real DEFLATE, not STORE — exercises fflate's inflate path
);
fs.writeFileSync('import-theme.docx', Buffer.from(themeZip));
const themeHtml = parseDocxToHtml(themeZip);
checks['theme-resolved color (accent1) applied'] = has(themeHtml, 'color:#4472c4');

/* ── Word-authored geometry ── what a file saved by Word itself carries and
   our own writer never emits: Letter paper + custom margins, docDefaults
   spacing, a style that turns bold OFF per run, tabs inside a run. */
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const wordDoc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Strong"/><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:firstLine="720"/></w:pPr>
<w:r><w:t>Strong</w:t></w:r><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Plain</w:t><w:tab/><w:t>After tab</w:t></w:r></w:p>
<w:p/>
<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1800" w:bottom="1080" w:left="1800" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>
</w:body></w:document>`;
const wordStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Strong"><w:name w:val="Strong Para"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
</w:styles>`;
const wordZip = zipSync({ 'word/document.xml': strToU8(wordDoc), 'word/styles.xml': strToU8(wordStyles) }, { level: 6 });
const wd = readDocx(wordZip);
fs.writeFileSync('import-word.html', wd.html);
checks['page size read from sectPr (Letter)'] = wd.section && wd.section.page === 'Letter';
checks['margins read from sectPr'] = wd.section && wd.section.top === 0.75 && wd.section.left === 1.25;
checks['paragraph spacing before/after applied'] = has(wd.html, 'margin-top: 12pt') && has(wd.html, 'data-mt="12pt"') && has(wd.html, 'margin-bottom: 6pt');
checks['line spacing (1.5 lines) applied'] = has(wd.html, 'line-height: 1\\.83');
checks['first-line indent applied'] = has(wd.html, 'text-indent: 48px');
checks['docDefaults spacing on plain paragraph'] = has(wd.html, 'data-sp="0,160,259,auto"');
checks['original spacing kept for export'] = has(wd.html, 'data-sp="240,120,360,auto"');
checks['style bold cancelled by run b=0'] = has(wd.html, '<strong>Strong</strong>') && !has(wd.html, '<strong>Plain');
checks['tab inside run kept, text after it kept'] = has(wd.html, 'kwx-tab') && has(wd.html, 'After tab');
checks['paragraph base size from style (14pt)'] = has(wd.html, 'font-size: 14pt');
/* …and back out: the original twips must reach the exported XML. */
const wdDom = new JSDOM(`<!doctype html><body>${wd.html}</body>`);
const reBytes = buildDocx(wdDom.window.document.body, { page: 'Letter', margin: 0.75 });
const { unzipSync } = require('fflate');
const reXml = Buffer.from(unzipSync(reBytes)['word/document.xml']).toString('utf8');
checks['spacing round-trips to export'] = reXml.includes('<w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/>');
checks['first-line indent round-trips to export'] = reXml.includes('w:firstLine="720"');

/* ── Word 365 file shape: Aptos theme fonts, tab stops, real numbering, centred table ── */
const doc365 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9026"/></w:tabs></w:pPr>
<w:r><w:t>Introduction</w:t></w:r><w:r><w:tab/></w:r><w:r><w:rPr><w:spacing w:val="20"/></w:rPr><w:t>3</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>Alpha</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>Sub</w:t></w:r></w:p>
<w:p><w:r><w:t>Interruption</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>Beta</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:jc w:val="center"/><w:tblW w:w="4500" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2250"/><w:gridCol w:w="2250"/></w:tblGrid>
<w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
const styles365 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:kern w:val="2"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="278" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`;
const theme365 = theme1Xml.replace('typeface="Calibri Light"', 'typeface="Aptos Display"').replace('typeface="Calibri"', 'typeface="Aptos"');
const numbering365 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}><w:abstractNum w:abstractNumId="9">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>
</w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="9"/></w:num></w:numbering>`;
const settings365 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}><w:defaultTabStop w:val="709"/></w:settings>`;
const zip365 = zipSync({
  'word/document.xml': strToU8(doc365), 'word/styles.xml': strToU8(styles365), 'word/theme/theme1.xml': strToU8(theme365),
  'word/numbering.xml': strToU8(numbering365), 'word/settings.xml': strToU8(settings365),
}, { level: 6 });
const h365 = readDocx(zip365).html;
fs.writeFileSync('import-365.html', h365);
checks['Aptos theme font resolved, with width-matched fallback'] = has(h365, 'font-family:\\s*Aptos, (&quot;|")Aptos Fallback');
checks['Aptos line height (1.158 lines × 1.221 measured in Word = 1.414)'] = has(h365, 'line-height: 1\\.414');
checks['tab stop carried (right, dot leader)'] = has(h365, 'data-tabs="right:9026:dot"');
checks['document default tab stop carried'] = has(h365, 'data-dts="709"');
checks['kerning on where the file asks for it'] = has(h365, 'font-kerning: normal');
checks['character spacing → letter-spacing'] = has(h365, 'letter-spacing:1pt');
checks['numbering format → list-style (upper-roman)'] = has(h365, 'list-style-type: upper-roman');
checks['bullet glyph "o" → circle'] = has(h365, 'list-style-type: circle');
checks['level indent from numbering (0.5″ = 48px)'] = has(h365, 'padding-left: 48px');
checks['numbering continues after interruption (start=2)'] = has(h365, 'start="2"');
checks['centred table'] = has(h365, 'margin-left: auto; margin-right: auto');
checks['table width from tblW'] = has(h365, 'width: 300px');
checks['cell alignment from its paragraph'] = has(h365, 'text-align: right');
const d365 = new JSDOM(`<!doctype html><body>${h365}</body>`);
const x365 = Buffer.from(unzipSync(buildDocx(d365.window.document.body, {}))['word/document.xml']).toString('utf8');
checks['tab exported as <w:tab/>'] = x365.includes('<w:tab/>');
checks['tab stops exported'] = x365.includes('<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9026"/></w:tabs>');
checks['list marker drawn where Word puts it (I. at −24px)'] = has(h365, 'data-mk="I\\."') && has(h365, '--kwx-mko: -24px');
checks['continued numbering marker (II.) + live template'] = has(h365, 'data-mk="II\\."') && has(h365, 'data-mkf="#\\."');
checks['bullet marker glyph'] = has(h365, 'data-mk="o"');

/* ── Layout fidelity: borders, keep-with-next, trailing break, floating pictures ── */
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const pic = (wrap, pos) => `<w:r><w:drawing><wp:anchor distT="72000" distB="72000" distL="114300" distR="0" behindDoc="${wrap === 'behind' ? 1 : 0}">${pos}<wp:extent cx="952500" cy="952500"/>${wrap === 'square' ? '<wp:wrapSquare wrapText="bothSides"/>' : wrap === 'tb' ? '<wp:wrapTopAndBottom/>' : '<wp:wrapNone/>'}<a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
const right = '<wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>';
const off = '<wp:positionH relativeFrom="margin"><wp:posOffset>-127000</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>914400</wp:posOffset></wp:positionV>';
const docLay = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W} ${WP}><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Form</w:t></w:r></w:p>
<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:t>Heading-ish</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:sz w:val="8"/></w:rPr><w:br/></w:r></w:p>
<w:p>${pic('square', right)}<w:r><w:t>Text beside a floating picture.</w:t></w:r></w:p>
<w:p>${pic('tb', off)}<w:r><w:t>Text above a top-and-bottom picture.</w:t></w:r></w:p>
<w:p>${pic('behind', right)}</w:p>
<w:p><w:pPr><w:ind w:left="5040"/></w:pPr>${pic('none', '<wp:positionH relativeFrom="column"><wp:posOffset>1337945</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>')}<w:r><w:t>Indented text beside a margin-anchored chart.</w:t></w:r></w:p>
<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" behindDoc="0"><wp:positionH relativeFrom="column"><wp:posOffset>180975</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="120650" cy="1635125"/><wp:wrapNone/><a:graphic><a:graphicData><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="BF9000"/></a:solidFill><a:ln><a:noFill/></a:ln></wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback/></mc:AlternateContent></w:r><w:r><w:t>Bar heading</w:t></w:r></w:p>
<w:p><w:r><w:t>Before the break.</w:t></w:r><w:r><w:br w:type="page"/><w:t>After the break.</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblBorders><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>
<w:tr><w:trPr><w:trHeight w:val="1717"/></w:trPr><w:tc><w:p><w:pPr><w:spacing w:after="240"/></w:pPr><w:r><w:t>Cell para one</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Cell para two</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
const stylesLay = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="4F81BD"/></w:pBdr></w:pPr><w:rPr><w:sz w:val="52"/></w:rPr></w:style></w:styles>`;
const relsLay = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/p.png"/></Relationships>`;
const hLay = readDocx(zipSync({
  'word/document.xml': strToU8(docLay), 'word/styles.xml': strToU8(stylesLay),
  'word/_rels/document.xml.rels': strToU8(relsLay), 'word/media/p.png': new Uint8Array(PNG1),
}, { level: 6 })).html;
fs.writeFileSync('import-layout.html', hLay);
checks['paragraph border from style (pBdr → border + padding)'] = has(hLay, 'border-bottom: 1pt solid (rgb\\(79, 129, 189\\)|#4F81BD)') && has(hLay, 'padding-bottom: 4pt');
checks['default paragraph style (Normal) applied without pStyle'] = has(hLay, 'data-sp="0,120,');
checks['keep-with-next carried'] = has(hLay, 'data-kn="1"');
checks['trailing line break keeps its empty line (paragraph-mark strut)'] = has(hLay, 'class="kwx-mk"');
checks['square-wrapped picture floats right'] = has(hLay, 'float: right');
checks['top-and-bottom picture: block, offset carried'] = has(hLay, 'data-anchor="tb"') && has(hLay, 'data-y="96"');
checks['behind-text picture: absolute, behind'] = has(hLay, 'position: absolute') && has(hLay, 'z-index: -1');
checks['pictures keep their size (no max-width clamp)'] = has(hLay, 'max-width: none');
checks['margin-anchored picture in an indented paragraph: indent taken back off (140 − 336 = −196px)'] = has(hLay, 'left: -196px');
checks['drawn shape (mc:AlternateContent → wps rect) imported with its fill'] = has(hLay, 'class="kwx-shape"') && has(hLay, 'background: (rgb\\(191, 144, 0\\)|#BF9000)');
const dLay = new JSDOM(`<!doctype html><body>${hLay}</body>`);
const xLay = Buffer.from(unzipSync(buildDocx(dLay.window.document.body, {}))['word/document.xml']).toString('utf8');
checks['paragraph border exported'] = xLay.includes('<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="4F81BD"/></w:pBdr>');
checks['keep-with-next exported'] = /<w:keepNext\/>[\s\S]*Heading-ish/.test(xLay);
checks['paragraph-mark strut not exported as content'] = !xLay.includes('kwx-mk');
checks['paragraph split at its page break (text, break, text)'] = /Before the break\.<\/p><div class="kwx-pb"[^>]*><\/div><p[^>]*>After the break\./.test(hLay.replace(/<span[^>]*>|<\/span>/g, ''));
checks['row height (trHeight 1717tw → min 114.5px)'] = has(hLay, 'height: 114\\.5px');
checks['table grid colour/weight from tblBorders'] = has(hLay, '--kwx-bc: #BFBFBF') && has(hLay, '--kwx-bw: 0\\.5pt');
checks['each cell paragraph is its own block (spacing + alignment kept)'] = /<td[^>]*><p class="kwx-w"[^>]*margin-bottom: 12pt[^>]*>.*?Cell para one.*?<\/p><p class="kwx-w"[^>]*text-align: center[^>]*>.*?Cell para two/.test(hLay);
checks['cell paragraphs exported separately, row height kept'] = /<w:tc>.*?Cell para one.*?<\/w:p><w:p>.*?Cell para two/.test(xLay) && xLay.includes('<w:trHeight w:val="1717" w:hRule="atLeast"/>');

/* ── Headers & footers from the file ── */
const R_ = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const docHF = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W} ${R_}><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p>
<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:headerReference w:type="first" r:id="rIdH2"/><w:footerReference w:type="default" r:id="rIdF1"/>
<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:titlePg/></w:sectPr></w:body></w:document>`;
const hdr1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${W} ${WP}><w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs></w:pPr>
<w:r><w:t>Acme Corp</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>Quarterly report</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">Page </w:t></w:r>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p>${pic('none', '<wp:positionH relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>571500</wp:posOffset></wp:positionV>').replace('rIdImg', 'rIdLogo')}</w:p></w:hdr>`;
const hdr1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/></Relationships>`;
const hdr2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p><w:r><w:t>Cover header</w:t></w:r></w:p></w:hdr>`;
const ftr1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">of </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p></w:ftr>`;
const relsHF = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
<Relationship Id="rIdH2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
<Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`;
const rHF = readDocx(zipSync({
  'word/document.xml': strToU8(docHF), 'word/_rels/document.xml.rels': strToU8(relsHF),
  'word/header1.xml': strToU8(hdr1), 'word/_rels/header1.xml.rels': strToU8(hdr1Rels), 'word/media/logo.png': new Uint8Array(PNG1),
  'word/header2.xml': strToU8(hdr2), 'word/footer1.xml': strToU8(ftr1),
}, { level: 6 }));
const hf = rHF.hf || {};
checks['header imported (text + tab stops)'] = has(hf.header || '', 'Acme Corp') && has(hf.header || '', 'data-tabs="center:4680:none;right:9360:none"') && has(hf.header || '', 'class="kwx-tab"');
checks['complex PAGE field → live field chip'] = has(hf.header || '', 'data-fld="PAGE"') && !has(hf.header || '', 'Page 3');
checks['header picture via the header part\'s own rels'] = has(hf.header || '', 'src="data:image/png;base64');
checks['page-relative header picture offset from the header band (60 − 48 = 12px)'] = has(hf.header || '', 'top: 12px');
checks['footer imported with fldSimple NUMPAGES'] = has(hf.footer || '', 'data-fld="NUMPAGES"') && has(hf.footer || '', 'text-align: center');
checks['different first page: titlePg + first header'] = hf.titlePg === true && has(hf.headerFirst || '', 'Cover header');
checks['first-page footer absent → blank (as in Word)'] = hf.footerFirst === '<p><br></p>';
const dHF = new JSDOM(`<!doctype html><body><div id="b"><p>x</p></div><div id="h">${hf.header}</div></body>`);
const xHF = unzipSync(buildDocx(dHF.window.document.getElementById('b'), { header: dHF.window.document.getElementById('h') }));
const hx = Buffer.from(xHF['word/header1.xml']).toString('utf8');
const hRels = Buffer.from(xHF['word/_rels/header1.xml.rels'] || []).toString('utf8');
const relId = (/Id="(rIdImg\d+)"[^>]*Target="media\/(image\d+\.png)"/.exec(hRels) || []);
checks['header picture exported: own rels part + media file'] = !!relId[1] && !!xHF[`word/media/${relId[2]}`];
checks['header picture referenced from the header part (r:embed matches)'] = hx.includes(`r:embed="${relId[1]}"`) && hx.includes('xmlns:r=');
checks['header picture stays floating at its offset (wp:anchor, wrapNone, 12px down)'] = hx.includes('<wp:anchor') && hx.includes('<wp:wrapNone/>') && hx.includes(`<wp:posOffset>${12 * 9525}</wp:posOffset>`);
/* Body picture + header picture in one file: media names and drawing ids must not collide. */
const dHF2 = new JSDOM(`<!doctype html><body><div id="b"><p><img src="data:image/png;base64,${PNG1.toString('base64')}" width="10" height="10"></p></div><div id="h">${hf.header}</div></body>`);
const xHF2 = unzipSync(buildDocx(dHF2.window.document.getElementById('b'), { header: dHF2.window.document.getElementById('h') }));
const media2 = Object.keys(xHF2).filter((k) => k.startsWith('word/media/'));
checks['body + header pictures: distinct media files'] = media2.length === 2 && new Set(media2).size === 2;
const xL = Buffer.from(xHF2['word/document.xml']).toString('utf8');
checks['floating body picture exported as wp:anchor (square wrap)'] = /<wp:anchor[\s\S]*?<wp:wrapSquare/.test(xLay) && /<wp:align>right<\/wp:align>/.test(xLay);
checks['inline body picture stays inline'] = xL.includes('<wp:inline');
checks['imported header exports back: text, tab stops, PAGE field'] = hx.includes('Acme Corp') && hx.includes('<w:tab w:val="right" w:pos="9360"/>') && /(instrText[^>]*> PAGE <|w:fldSimple w:instr=" PAGE ")/.test(hx);

/* ── Odd & even page headers ── */
const docEO = docHF.replace('<w:footerReference w:type="default" r:id="rIdF1"/>',
  '<w:footerReference w:type="default" r:id="rIdF1"/><w:headerReference w:type="even" r:id="rIdH3"/>');
const relsEO = relsHF.replace('</Relationships>', '<Relationship Id="rIdH3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header3.xml"/></Relationships>');
const evenHdr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Even page header</w:t></w:r></w:p></w:hdr>`;
const filesEO = {
  'word/document.xml': strToU8(docEO), 'word/_rels/document.xml.rels': strToU8(relsEO),
  'word/header1.xml': strToU8(hdr1), 'word/_rels/header1.xml.rels': strToU8(hdr1Rels), 'word/media/logo.png': new Uint8Array(PNG1),
  'word/header2.xml': strToU8(hdr2), 'word/header3.xml': strToU8(evenHdr), 'word/footer1.xml': strToU8(ftr1),
};
const hfOff = readDocx(zipSync(filesEO, { level: 6 })).hf;
checks['even header ignored unless settings turn evenAndOddHeaders on'] = hfOff.evenOdd === false && hfOff.headerEven === null;
const hfEO = readDocx(zipSync({ ...filesEO, 'word/settings.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}><w:evenAndOddHeaders/></w:settings>`) }, { level: 6 })).hf;
checks['even-page header imported (evenAndOddHeaders)'] = hfEO.evenOdd === true && has(hfEO.headerEven || '', 'Even page header') && has(hfEO.headerEven || '', 'text-align: right');
checks['missing even footer → blank (as in Word)'] = hfEO.footerEven === '<p><br></p>';
const dEO = new JSDOM(`<!doctype html><body><div id="b"><p>x</p></div><div id="h">${hfEO.header}</div><div id="he">${hfEO.headerEven}</div></body>`);
const gEO = (id) => dEO.window.document.getElementById(id);
const xEO = unzipSync(buildDocx(gEO('b'), { header: gEO('h'), headerEven: gEO('he'), evenOdd: true }));
const dxEO = Buffer.from(xEO['word/document.xml']).toString('utf8');
checks['even header exported: part + reference + settings flag'] = !!xEO['word/header3.xml'] && dxEO.includes('<w:headerReference w:type="even" r:id="rIdHeaderEven"/>')
  && Buffer.from(xEO['word/settings.xml'] || []).toString('utf8').includes('<w:evenAndOddHeaders/>')
  && Buffer.from(xEO['[Content_Types].xml']).toString('utf8').includes('/word/settings.xml')
  && Buffer.from(xEO['word/_rels/document.xml.rels']).toString('utf8').includes('Target="settings.xml"');
checks['no settings part when odd/even is off'] = !unzipSync(buildDocx(gEO('b'), { header: gEO('h') }))['word/settings.xml'];

/* ── Picture placeholder export ── */
const dPH = new JSDOM(`<!doctype html><body><div id="b"><p><span class="kwx-ph" contenteditable="false" data-ph="1" style="width:300px;height:180px"><span class="kwx-ph-in">Click to add a picture</span></span></p></div></body>`);
const xPH = unzipSync(buildDocx(dPH.window.document.getElementById('b'), {}));
const dxPH = Buffer.from(xPH['word/document.xml']).toString('utf8');
checks['placeholder exported as a picture of its size (300×180px)'] = dxPH.includes(`<wp:extent cx="${300 * 9525}" cy="${180 * 9525}"/>`) && Object.keys(xPH).some((k) => k.startsWith('word/media/'));
checks['placeholder label not exported as text'] = !dxPH.includes('Click to add a picture');

/* Resized picture keeps its set size on export (not the file's natural size). */
const dRS = new JSDOM(`<!doctype html><body><div id="b"><p><img src="data:image/png;base64,${PNG1.toString('base64')}" width="400" height="200"></p></div></body>`);
const xRS = Buffer.from(unzipSync(buildDocx(dRS.window.document.getElementById('b'), {}))['word/document.xml']).toString('utf8');
checks['resized picture exports at its set size (400×200px)'] = xRS.includes(`<wp:extent cx="${400 * 9525}" cy="${200 * 9525}"/>`);

/* ── Equations: editor source → OMML → back to the same source ── */
const EQ_INLINE = String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`;
const EQ_BLOCK = String.raw`\sum_{i=1}^n{i^2}=\frac{n(n+1)(2n+1)}{6}`;
const escA = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const dEQ = new JSDOM(`<!doctype html><body><div id="b"><p>Roots: <span class="kwx-eq" contenteditable="false" data-tex="${escA(EQ_INLINE)}" data-display="0"></span> done.</p><p><span class="kwx-eq" contenteditable="false" data-tex="${escA(EQ_BLOCK)}" data-display="1"></span></p></div></body>`);
const zEQ = buildDocx(dEQ.window.document.getElementById('b'), {});
const dxEQ = Buffer.from(unzipSync(zEQ)['word/document.xml']).toString('utf8');
checks['equations export as Word OMML (inline oMath, display oMathPara)'] = dxEQ.includes('xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"')
  && /<m:oMath><m:r>.*<m:f><m:num>/.test(dxEQ) && dxEQ.includes('<m:oMathPara><m:oMath><m:nary>') && dxEQ.includes('<m:rad>');
const rEQ = readDocx(zEQ).html;
const eqDiv = new JSDOM(`<div>${rEQ}</div>`).window.document;
const eqs = Array.from(eqDiv.querySelectorAll('.kwx-eq'));
checks['equations import back as editable equations with the same source'] = eqs.length === 2
  && eqs[0].getAttribute('data-tex') === EQ_INLINE && eqs[0].getAttribute('data-display') === '0'
  && eqs[1].getAttribute('data-tex') === EQ_BLOCK && eqs[1].getAttribute('data-display') === '1'
  && !!eqs[0].querySelector('math mfrac msqrt');

/* ── Table formula: =SUM(ABOVE) round trip ── */
const dSUM = new JSDOM(`<!doctype html><body><div id="b"><table><tbody><tr><td>Amount</td></tr><tr><td>1,200.50</td></tr><tr><td>300</td></tr><tr><td><span class="kwx-fld" data-fld="SUM" data-dir="ABOVE" contenteditable="false">1,500.50</span></td></tr></tbody></table></div></body>`);
const zSUM = buildDocx(dSUM.window.document.getElementById('b'), {});
const dxSUM = Buffer.from(unzipSync(zSUM)['word/document.xml']).toString('utf8');
checks['table sum exports as a Word =SUM(ABOVE) field with its result'] = dxSUM.includes('w:instr=" =SUM(ABOVE) "') && dxSUM.includes('<w:t>1,500.50</w:t>');
const sumBack = new JSDOM(`<div>${readDocx(zSUM).html}</div>`).window.document.querySelector('.kwx-fld[data-fld="SUM"]');
checks['=SUM(ABOVE) imports back as a live sum'] = !!sumBack && sumBack.getAttribute('data-dir') === 'ABOVE' && sumBack.textContent === '1,500.50';

let ok = true;
for (const [k, v] of Object.entries(checks)) {
  console.log((v ? 'PASS' : 'FAIL'), k);
  if (!v) ok = false;
}
console.log('import-roundtrip.docx', bytes.length, 'bytes');
if (!ok) process.exit(1);
