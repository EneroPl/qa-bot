import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture,owner } from '../demo/fixture.js';
import { createState } from '../src/state.js';
import { scheduler } from '../src/planfix.js';
import { mediaFile,store } from '../src/store.js';
import { byTask,candidates,retest } from '../src/retest.js';
import { fixedHeading } from '../src/report.js';

const fix='Сохраняем выбранный цвет при переименовании.';
const fixed={
  id:'B1',title:'Цвет сброшен',criterion:'C1',actual:'Цвет серый.',expected:'Цвет синий.',
  foundDuringDevelopment:true,fixedDuringDevelopment:true,developmentFix:fix,
  summary:'Найден и исправлен при разработке фичи.\n'+fix,
  systems:[{platform:'pc',deviceType:'desktop',build:'41',environment:'develop'}],
};
const before={file:'inbox.png',label:'До исправления · ПК · 41'};
const after={file:'invite.webm',label:'После исправления · ПК · 42'};
const verified={bug:'B1',platform:'pc',build:'42',status:'Исправлен',note:'Цвет сохранён.'};
const header={task:'901',checks:[{id:'C1',name:'Цвет',cells:{pc:'pass'}}]};
const file=(dir,name)=>readFileSync(join(dir,name),'utf8');

async function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'qa-fixed-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  await scheduler(state,fixture).add(owner,800);
  const db=store(state);
  async function save(issues,extra={}) {
    const files=new Map(issues.flatMap(b=>b.attachments??[]).map(a=>
      [a.file,mediaFile(readFileSync(join('src/demo',a.file)))]));
    const id=await db.save(owner,null,{...header,issues,...extra},files);
    const {dir,meta}=db.get(id);
    return {dir,meta,html:file(dir,'index.html'),md:file(dir,'report.md'),
      report:JSON.parse(file(dir,'report.json'))};
  }
  return {db,state,save};
}

test('Mixed report preserves indices, history and media, and retests only open issues by default',async t=>{
  const {db,save}=await setup(t);
  const {html,md,meta,report,dir}=await save([
    {...fixed,attachments:[before,after]},{id:'B2',title:'Открытый',actual:'Ещё не исправлен'},
  ],{retests:[verified],questions:[{text:'Цвет?',to:'design',foundDuringDevelopment:true,fixedDuringDevelopment:true},
    {text:'Срок?',to:'developer'}]});
  assert.equal(meta.bugs,1);
  assert.equal(meta.fixedBugs,1);
  assert.match(html,/Баги<small>1<\/small>/);
  assert.equal(html.split(fixedHeading).length,2);
  const section=html.split('<section class="fixed">')[1].split('<section class="questions">')[0];
  assert.match(section,/data-item="0" data-kind="bug"/);
  assert.match(html,/class="bug"[\s\S]*?data-item="1" data-kind="bug"/);
  assert.equal(html.match(/data-copy/g).length,3);
  assert.equal(html.match(/data-retest/g).length,1);
  assert.doesNotMatch(section,/data-copy|Скопировать в Planfix|data-retest/);
  assert.match(section,/data-picture/);
  assert.match(section,/<video controls/);
  assert.match(section,/До исправления[\s\S]+После исправления/);
  for(const doc of [html,md]){
    assert.equal(doc.split(fix).length,2);
    for(const value of [fixedHeading,'Цвет серый.','Исходная сборка — 41','develop','Цвет сохранён.'])
      assert(doc.includes(value),value);
  }
  assert.match(md,/## Баг B2[\s\S]*## Баги, исправленные[\s\S]*### Баг B1/);
  const [item]=report.items;
  assert.equal(item.id,'B1');
  assert.equal(item.developmentFix,fix);
  assert.deepEqual(item.systems,fixed.systems);
  assert.deepEqual(item.attachments.map(a=>a.label),[before.label,after.label]);
  for(const [i,a] of item.attachments.entries()) {
    assert.deepEqual(readFileSync(join(dir,'media',a.name)),readFileSync(join('src/demo',[before,after][i].file)));
  }
  const request=retest(db,byTask(db,901),{}).text;
  assert.match(request,/Баг B2/);
  assert.doesNotMatch(request,/Баг B1|До исправления|Цвет серый/);
});

test('Only fixed, before image alone, no duplicate backfill or open task after restart',async t=>{
  const {state,save}=await setup(t);
  const {html,md,meta}=await save([{...fixed,summary:'Обнаружили при проверке.',planfixId:904,attachments:[before]}]);
  assert.equal(meta.bugs,0);
  assert.equal(meta.fixedBugs,1);
  assert.match(html,/До исправления/);
  assert.doesNotMatch(html,/class="bug"|data-copy|data-retest|После исправления/);
  assert(html.includes(fix) && md.includes(fix));
  const db=store(state);
  assert.deepEqual(candidates(db),[]);
  assert.equal(db.index.page(new URLSearchParams()).total,0);
  assert.equal(db.index.lookup('904').meta.id,meta.id);
});

test('Both flags must be boolean true. Text, one passed retest and later reopening never imply a fix',async t=>{
  const {save}=await setup(t);
  const flags=[{}, {foundDuringDevelopment:true}, {fixedDuringDevelopment:true},
    {foundDuringDevelopment:true,fixedDuringDevelopment:'true'},
    {foundDuringDevelopment:1,fixedDuringDevelopment:true},
    {foundDuringDevelopment:true,fixedDuringDevelopment:false}];
  const issues=flags.map((f,i)=>({id:'B'+(i+1),title:'Исправлен',actual:'Ошибка',...f}));
  const {html,md,meta}=await save(issues,{retests:[verified,{...verified,bug:'B6'},
    {...verified,bug:'B6',status:'Повторно открыт',build:'43'}]});
  assert.equal(meta.bugs,issues.length);
  assert.equal(meta.fixedBugs,0);
  assert.equal(html.match(/data-copy/g).length,issues.length);
  assert(html.includes('Повторно открыт'));
  assert(!html.includes(fixedHeading) && !md.includes(fixedHeading));
});

test('Existing flagged reports get a current view without rewriting the stored files',async t=>{
  const {state,save}=await setup(t);
  const {dir,meta}=await save([fixed]);
  delete meta.fixedBugs;
  meta.bugs=1;
  writeFileSync(join(dir,'meta.json'),JSON.stringify(meta));
  writeFileSync(join(dir,'index.html'),'original');
  const restored=store(state).get(meta.id);
  assert.equal(restored.meta.bugs,0);
  assert(restored.view('index.html').includes(fixedHeading));
  assert(restored.view('report.md').includes(fixedHeading));
  assert.equal(file(dir,'index.html'),'original');
});
