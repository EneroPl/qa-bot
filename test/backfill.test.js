import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createState, write } from '../src/state.js';
import { reportButtons } from '../src/dispatch.js';
import { scheduler, snapshot } from '../src/planfix.js';
import { store } from '../src/store.js';
import { assignedRetest, byTask, candidates, retest } from '../src/retest.js';
import { fixture, owner } from '../demo/fixture.js';

const row=(id,name,parent=903)=>({id,parent,name:'Баг: '+name,description:'<p>Пример</p>',status:{name:'Выполнена'}});
async function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'qa-bot-missing-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  state.exchange(state.pair(owner,owner));
  const db=store(state);
  const config={extra:[],closed:false,scans:0};
  const sync=scheduler(state,(id,offset)=>{
    const data=fixture(id,offset);
    if(id==='901') {
      Object.assign(data[0],config.edit);
      data.push(...config.extra);
    }
    if(id==='800' && config.closed) data.status.name='Архив';
    return data;
  },Date.now,()=>{config.scans++;db.index.rebuild();});
  await sync.add(owner,800);
  return {state,db,config,refresh:()=>sync.refreshOne(owner,'800')};
}
const queue=(db,query='')=>db.index.page(new URLSearchParams(query));
const payload=({bug,revision})=>({bug,revision,summary:'Описание из снимка',steps:['Открыть встречу'],actual:'Дата перенесена'});
const real=issues=>({task:'901',checks:[{name:'Отображение',cells:{pc:'fail'}}],issues});

test('Coverage is per bug. Explicit IDs and unambiguous titles only. Direct bugs have no tester.',async t=>{
  const {state,db,config,refresh}=await setup(t);
  config.extra=[row(905,'Любой'),row(906,'Повтор'),row(907,'Повтор'),row(908,'Прямой',901)];
  await refresh();
  assert.equal(snapshot(state,800).tasks[0].bugs.find(b=>b.id==='908').test,undefined);
  await db.ensureSample();
  assert.equal(queue(db).total,5);
  await db.save(owner,null,real([
    {title:'Дата на второй строке',actual:'Перенос'},
    {title:'Сменили название',planfixId:905,actual:'Ошибка'},
    {title:'Повтор',actual:'Ошибка'},
    {title:'Прямой',planfixId:999,actual:'Ошибка'},
  ]));
  const first=queue(db,'limit=2');
  assert.equal(first.total,3);
  assert.deepEqual(first.items.map(i=>i.bug),['906','907']);
  assert.equal(queue(db,'after='+first.next).items[0].bug,'908');
  assert.equal(queue(db,'after=908').next,null);
});

test('A derived report survives restart. Its manual and automatic retests never invent a run or environment.',async t=>{
  const {db,state}=await setup(t);
  const input=payload(queue(db).items[0]);
  const [id,again]=await Promise.all([db.backfill(input),db.backfill(input)]);
  assert.equal(id,again);
  const restored=store(state);
  assert.equal(queue(restored).total,0);
  assert.equal(await restored.backfill(input),id);
  assert.throws(()=>restored.backfill({...input,summary:'Другая версия'}),{status:409});
  assert.equal(restored.list().length,1);
  const file=name=>readFileSync(join(restored.get(id).dir,name),'utf8');
  assert.deepEqual(JSON.parse(file('report.json')).checks,[]);
  assert.match(file('index.html'),/Тестирование не проводилось/);
  const meta=byTask(restored,901);
  const release=snapshot(state,800), task=release.tasks[0];
  const auto=assignedRetest(restored,release,task,task.bugs);
  assert.deepEqual(auto.reports,[id]);
  assert.equal(auto.matched,0);
  for(const text of [auto.file.text,retest(restored,meta,{}).text,file('report.md')]) {
    assert.match(text,/PF-904/);
    assert.match(text,/Открыть встречу/);
    assert.doesNotMatch(text,/Матрица тестирования|окружение|stage|develop|canary|По отчёту QA/i);
  }
});

test('New real results take precedence without hiding supplemental bugs or overwriting history',async t=>{
  const {db,state,config,refresh}=await setup(t);
  config.extra=[row(905,'Дополнительный')];
  await refresh();
  const [a,b]=queue(db).items;
  await db.backfill(payload(a));
  await db.backfill(payload(b));
  assert.equal(byTask(db,901).bugs,2);
  const qa=await db.save(owner,null,real([{title:'Наблюдение',actual:'Реальный факт',planfixId:'904'}]));
  const meta=byTask(db,901);
  assert.equal(meta.id,qa);
  assert.equal(meta.bugs,2);
  const app={state,store:db,origin:'https://example.invalid'};
  const links=reportButtons(app,owner,meta.parts.map(p=>p.id)).flat();
  assert.deepEqual(links.map(i=>i.text),['Открыть отчёт','Баг №905']);
  const release=snapshot(state,800),task=release.tasks[0];
  for(const text of [retest(db,meta,{}).text,assignedRetest(db,release,task,task.bugs).file.text]){
    assert.match(text,/Реальный факт/);
    assert.match(text,/PF-905/);
    assert.doesNotMatch(text,/PF-904/);
  }
  assert.equal(db.list().length,3);
  assert.equal(queue(db).total,0);
});

test('Snapshot update during publication rejects the stale input before committing',async t=>{
  const {state,db}=await setup(t);
  const submission=db.backfill(payload(queue(db).items[0]));
  const release=snapshot(state,800);
  release.tasks[0].bugs[0].description='Изменение во время записи';
  write(join(state.root,'800','release.json'),release);
  await assert.rejects(submission,{status:409});
  assert.equal(db.list().length,0);
  assert.equal(queue(store(state)).items[0].description,'Изменение во время записи');
});

test('Scoped requests show existing reports and page through missing bugs of one task only',async t=>{
  const {db,config,refresh}=await setup(t);
  config.extra=[row(905,'Второй'),row(906,'Третий')];
  await refresh();
  const single=queue(db,'bug=904');
  assert.deepEqual(single.scope,{task:'901',release:'800',bug:'904'});
  assert.equal(single.total,1);
  assert.deepEqual(single.items.map(i=>i.bug),['904']);
  const input=payload(single.items[0]);
  for(const query of ['task=902','bug=905']) {
    assert.throws(()=>db.backfill(input,new URLSearchParams(query)),{status:409});
  }
  const id=await db.backfill(input,new URLSearchParams('bug=904'));
  const existing=[{bug:'904',id,item:'PF-904'}];
  assert.deepEqual(queue(db,'bug=904').existing,existing);
  const page=queue(db,'task=901&limit=1');
  assert.equal(page.total,2);
  assert.deepEqual(page.existing,existing);
  assert.deepEqual(page.items,[]);
  assert.equal(page.next,'904');
  const rest=queue(db,'task=901&after='+page.next);
  assert.deepEqual(rest.items.map(i=>i.bug),['905','906']);
  assert.equal(queue(db,'task=902').items.length,0);
  for(const bad of ['bug=903','task=904','task=999']) assert.throws(()=>queue(db,bad),{status:404});
  for(const bad of ['bug=904&task=901','bug=904&bug=905','bugId=904','task=']) {
    assert.throws(()=>queue(db,bad),{status:422});
  }
  await db.save(owner,null,real([{title:'По номеру',planfixId:904,actual:'Результат'}]));
  const updated=queue(db,'bug=904').existing[0];
  assert.notEqual(updated.id,id);
  assert.equal(updated.item,'B-1');
});

test('A real report arriving between queue read and upload prevents a second card',async t=>{
  const {db}=await setup(t);
  const input=payload(queue(db).items[0]);
  await db.save(owner,null,real([{title:'После переименования',actual:'Факт',planfixId:904}]));
  assert.throws(()=>db.backfill(input),{status:409});
  assert.equal(queue(db).total,0);
  assert.equal(byTask(db,901).bugs,1);
});

test('Only content changes invalidate a card. Late uploads and closed releases are excluded.',async t=>{
  const {db,config,refresh}=await setup(t);
  const input=payload(queue(db).items[0]);
  config.edit={status:{name:'На тест'}};
  await refresh();
  await db.backfill(input);
  config.edit.description='После изменения';
  await refresh();
  const current=payload(queue(db).items[0]);
  assert.notEqual(current.revision,input.revision);
  assert.equal(candidates(db).length,0);
  config.edit.description='Ещё одно изменение';
  await refresh();
  assert.throws(()=>db.backfill(current),{status:409});
  const late=payload(queue(db).items[0]);
  config.closed=true;
  await refresh();
  assert.throws(()=>db.backfill(late),{status:409});
  assert.equal(queue(db).total,0);
  assert.equal(candidates(db).length,0);
});

test('One rebuild after the scheduled batch, including when a different release failed',async t=>{
  const {state}=await setup(t);
  state.track(owner,801,true);
  const events=[];
  const sync=scheduler(state,(id,offset)=>{
    events.push(id);
    return fixture(id,offset);
  },()=>Date.now()+910000,()=>events.push('scan'));
  await sync.runScheduled();
  assert.deepEqual(events,['800','901','902','801','scan']);
});
