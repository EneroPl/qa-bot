import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fixture } from '../demo/fixture.js';
import { pull } from '../src/planfix.js';
import { mediaFile } from '../src/store.js';
import { normalize, prepare } from '../src/report.js';
import { render } from '../src/render.js';

// Only the bundled fictional example can be exported without authentication.
const release = await pull('800',fixture);
const facts = JSON.parse(readFileSync('src/demo/report.json','utf8'));
const files = new Map(['inbox.png','invite.webm'].map(name => [name,mediaFile(readFileSync('src/demo/'+name))]));
const report = normalize(facts,release.tasks.find(t=>t.id===facts.task),release,'demo',files);
const {sections,templates,markdown} = prepare(report);
const inline = data => JSON.stringify(data).replaceAll('<','\\u003c');
const assets = Object.fromEntries([...files.values()].map(file=>[
  'media/'+file.name,[file.mime,file.bytes.toString('base64')],
]));
assets['report.md'] = ['text/markdown;charset=utf-8',Buffer.from(markdown).toString('base64')];

const setup = `
const assets = ${inline(assets)};
const urls = new Map();
for (const el of document.querySelectorAll('[data-local]')) {
  const path = el.dataset.local;
  if (!urls.has(path)) {
    const [mime,source] = assets[path];
    const bytes = Uint8Array.from(atob(source),c=>c.charCodeAt(0));
    urls.set(path,URL.createObjectURL(new Blob([bytes],{type:mime})));
  }
  el[el.tagName === 'A' ? 'href' : 'src'] = urls.get(path);
}
`;
const html = render(report,sections)
  .replace(/(?:src|href)="(media\/[\w.]+|report\.md)"/g,'data-local="$1"')
  .replace('<link rel="stylesheet" href="/report.css">',()=>'<style>'+readFileSync('web/report.css','utf8')+'</style>')
  .replace('<script type="module" src="/report.js"></script>',()=>
    '<script type="application/json" id="embedded-templates">'+inline(templates)+'</script>\n'+
    '<script type="module">'+setup+readFileSync('web/report.js','utf8')+'</script>');
if (/\b(?:src|href)="(?:\/|https?:|media\/|report\.md)/.test(html)) throw Error('External reference in demo');
mkdirSync('.run',{recursive:true});
writeFileSync('.run/qa-bot-report.html',html);
console.log('.run/qa-bot-report.html');
