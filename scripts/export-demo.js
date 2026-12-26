import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fixture } from '../demo/fixture.js';
import { pull } from '../src/planfix.js';
import { mediaFile } from '../src/store.js';
import { normalize, prepare } from '../src/report.js';
import { render } from '../src/render.js';

// Only the bundled fictional example can be exported without authentication.
const release = await pull('800',fixture);
const facts = JSON.parse(readFileSync('src/demo/report.json','utf8'));
const questions = process.argv.includes('--questions');
if(questions)facts.questions=JSON.parse(readFileSync('demo/questions.json','utf8'));
const evidence = process.argv.includes('--evidence');
const fixed = evidence || process.argv.includes('--fixed');
if (fixed) {
  const bug=facts.issues[0];
  const fix='Убрали отступ пустого блока индикаторов. Дата помещается рядом с названием.';
  facts.recap.decision='Один баг исправили и перепроверили. Осталось проверить исправление высоты приглашения.';
  facts.checks[0].cells.android={status:'pass',detail:'После правки дата осталась на первой строке.'};
  Object.assign(bug,{foundDuringDevelopment:true,fixedDuringDevelopment:true,developmentFix:fix,
    summary:'Найден и исправлен при разработке фичи.\n'+fix,
    systems:[{platform:'android',deviceType:'phone',model:'Pixel 7',os:'Android',osVersion:'14',environment:'develop',build:'41'}],
    attachments:[{file:'inbox.png',label:'До исправления · Android 14 · 41',device:'android'},
      {file:'invite.webm',label:'После исправления · учебная запись · 42',device:'android'}]});
  delete bug.variants;
  facts.retests=[{bug:bug.id,platform:'android',status:'Исправлен',build:'42',note:'Дата и название на одной строке.'}];
}
if(evidence) {
  facts.frontend='web-42';
  facts.backend='api-17';
  facts.recap.decision='Высота приглашения исправлена в Chrome. Проверка в Firefox заблокирована.';
  const bug=facts.issues[1];
  bug.environment='Веб · develop';
  bug.systems=['Chrome','Firefox'].map(browser=>({...bug.systems[0],browser}));
  bug.retestEvidence=[{index:0,attempts:3,occurrences:0}];
  facts.retests[0].systemIndex=0;
  facts.retests.push(
    {bug:bug.id,platform:'pc',systemIndex:0,build:'web-42',status:'Исправлен',note:'Высота не меняется. Проявления — 0 из 3.'},
    {bug:bug.id,platform:'pc',systemIndex:1,build:'web-42',status:'Заблокирован',note:'Нет доступа к стенду.'});
  facts.checks[1].cells.pc={status:'partial',method:'e2e',detail:'Проверено в Chrome. Firefox недоступен.'};
  facts.checks.push({name:'Время в ответе сервера',cells:{backend:{status:'pass',method:'api',detail:'Возвращено новое время.'}}});
}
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
const example=questions?'questions':evidence?'evidence':fixed?'fixed':'report';
const output='.run/qa-bot-'+example+'.html';
writeFileSync(output,html);
console.log(output);
