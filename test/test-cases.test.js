import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createState, read, write } from '../src/state.js';
import { store } from '../src/store.js';
import { handle } from '../src/menu.js';
import { inlineRetest } from '../src/inline.js';
import { testCasesFile } from '../src/test-cases.js';

const origin='https://example.planfix.ru', owner=101, user=202;
const issue=(id,title,props={})=>({id,title,steps:['Открой карточку.','Перенеси встречу.'],
  expected:'Дата читается.',actual:'Дата обрезана.',...props});
const first=issue('B1','Нет даты',{planfixId:'128481'});
const second=issue('B2','Нет времени',{foundDuringDevelopment:true,fixedDuringDevelopment:true});
const tasks=[
  {id:'126539',name:'Приглашения',bugs:[]},
  {id:'126827',name:'Уведомления',bugs:[
    {id:'128481',name:'Bug: Нет даты',status:'На тест'},
    {id:'128542',name:'Баг: Нет времени',status:'Выполнена'},
  ]},
];
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'qa-cases-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  state.exchange(state.pair(user,user));
  function snapshot(rows,rid='127437'){
    state.track(owner,rid,true);
    mkdirSync(join(root,rid),{recursive:true});
    write(join(root,rid,'release.json'),{id:rid,tag:'v3.34.0',tasks:rows,status:'В работе'});
  }
  snapshot(tasks);
  const app={state,store:store(state),planfixOrigin:origin,username:'qa_yg_hub_bot'};
  const save=data=>app.store.save(user,null,data);
  const file=id=>testCasesFile(app,id);
  return {app,save,snapshot,file};
}
function report(task='126827',issues=[first,second],label='Сценарий'){
  const cases=Array.from({length:5},(_,i)=>({id:'C'+i,title:label+' '+i,
    steps:['Открой пункт '+i+'.','Выбери дату на экране 360 px.'],expected:'Видна дата.'}));
  return {task,release:'127437',branch:'feature/private',backend:'api-private',
    checks:cases.map(c=>({id:c.id,name:c.title,cells:{pc:'pass'}})),issues,
    questions:[{id:'Q',to:'design',text:'Заменить иконку?'}],
    testCases:{preparation:'Заведи двух участников.',cases,
      bugs:issues.map(({id,title,steps,expected,actual,planfixId})=>({issueId:id,title,steps,expected,actual,planfixId}))}};
}
const count=(s,pattern)=>s.match(pattern)?.length??0;

test('Три вида документов. Сводка использует состав снимка, объединяет повторы и учитывает исправленные баги',async t=>{
  const {save,file,snapshot}=setup(t);
  await save(report('126539',[]));
  await save(report('126827',[first,second,issue('B3','Без отдельной задачи')]));
  const clean=file('126539').text;
  assert.equal(count(clean,/^- \[ \]/gm),5);
  assert.doesNotMatch(clean,/Проверки по багам|Неполный/);
  const main=file('126827');
  assert.equal(main.filename,'126827.md');
  assert.equal(count(main.text,/^- \[ \]/gm),5);
  assert.equal(count(main.text,/^### \[№/gm),2);
  assert.match(main.text,/128542.*Нет времени/);
  assert.match(main.text,/360 px/);
  assert.doesNotMatch(main.text,/private|иконку|Без отдельной|Неполный/);
  const one=file('128481');
  assert.equal(one.filename,'128481.md');
  assert.match(one.text,/^# \[№128481\]\(https:\/\/example\.planfix\.ru\/task\/128481\) · Нет даты/);
  assert.match(one.text,/Задача разработки.*126827.*Уведомления/);
  assert.match(one.text,/1\. Открой карточку\.\n2\. Перенеси встречу\./);
  assert.doesNotMatch(one.text,/128542|Сценарий|126539/);
  const full=file('127437');
  assert.equal(full.filename,'v3.34.0.md');
  assert.equal(count(full.text,/^- \[ \]/gm),10);
  assert.equal(count(full.text,/^#### \[№/gm),2);
  snapshot([...tasks,...tasks]);
  assert.equal(file('127437').text,full.text);
  const extra={id:'135000',name:'Третья фича',bugs:[]};
  snapshot([...tasks,extra]);
  assert.match(file('127437').text,/Неполный чек-лист.*135000/);
  await save(report(extra.id,[]));
  assert.equal(count(file('127437').text,/^- \[ \]/gm),15);
  snapshot([extra]);
  assert.doesNotMatch(file('127437').text,/126827|128542/);
  assert.throws(()=>file('126827'),{status:404});
});

test('После рестарта и частичного ретеста остаются последние пять кейсов и исходный факт, новый баг привязывается позже',async t=>{
  const {app,save,file,snapshot}=setup(t);
  snapshot([{...tasks[1],bugs:[tasks[1].bugs[0]]}]);
  await save(report('126827',[first,second],'Прежний'));
  const initial=file('126827');
  assert.doesNotMatch(initial.text,/Нет времени/);
  assert.throws(()=>file('128542'),{status:404});
  snapshot(tasks);
  assert.match(file('128542').text,/Нет времени/);
  await save(report('126827',[first],'Актуальный'));
  const partial=report('126827',[{...first,actual:'Теперь исправлено.'}],'Короткий');
  partial.retests=[{bug:'B1',platform:'pc',status:'pass',note:'Служебное примечание'}];
  partial.testCases.cases=partial.testCases.cases.slice(0,1);
  await save(partial);
  app.store=store(app.state);
  const final=file('126827');
  assert.notEqual(final.id,initial.id);
  assert.equal(count(final.text,/Актуальный/g),5);
  assert.equal(count(final.text,/^### \[№/gm),2);
  assert.doesNotMatch(final.text,/Прежний|Короткий|Теперь исправлено|Служебное/);
  assert.match(file('128481').text,/Дата обрезана/);
});

test('Коллизии номеров, заголовков и родителей не создают чужую привязку',async t=>{
  const {save,snapshot,file}=setup(t);
  await save(report());
  const task=tasks[1],same={...task.bugs[1],id:'9001'};
  snapshot([{...task,bugs:[...task.bugs,same]}]);
  assert.throws(()=>file('128542'),{status:409});
  assert.match(file('126827').text,/Неоднозначная привязка.*128542.*9001/);
  await save(report('126827',[{...second,planfixId:'128542'}]));
  assert.match(file('128542').text,/Нет времени/);
  assert.throws(()=>file('9001'),{status:409});
  snapshot([{...task,bugs:[{...task.bugs[0],name:'Bug: Чужой заголовок'}]}]);
  assert.throws(()=>file('128481'),{status:404});
  assert.match(file('126827').text,/Нет подтверждённых материалов.*128481/);
  snapshot([task,{...tasks[0],bugs:[task.bugs[0]]}]);
  assert.throws(()=>file('128481'),{status:409});
  assert.throws(()=>file('127437'),{status:409});
  snapshot(tasks);
  snapshot(tasks,'99999');
  assert.throws(()=>file('126827'),{status:409});
  assert.throws(()=>file('128542'),{status:409});
  assert.doesNotMatch(file('127437').text,/Чужой/);
  assert.throws(()=>file('99999'),{status:404});
});

test('Хранение не принимает вопросы, конфликт ID, повторы и неполные описания за баги',async t=>{
  const {app,save}=setup(t);
  for(const change of [
    d=>d.bugs[0].issueId='Q',d=>d.bugs[0].planfixId='9876',d=>d.bugs[0].title='Чужой',
    d=>d.bugs[0].steps=[],d=>d.bugs[1]=d.bugs[0],d=>d.cases[2].id=d.cases[1].id,
    d=>d.cases[2].steps=d.cases[1].steps,d=>d.cases.push(d.cases[0]),d=>d.branch='stage',
  ]){
    const data=report();
    change(data.testCases);
    await assert.rejects(save(data),{status:422});
  }
  assert.equal(app.store.list().length,0);
  const data=report(),id=await save(data),dir=app.store.get(id).dir;
  assert.equal(await save(data),id);
  for(const part of ['report.json','source.json']){
    assert.deepEqual(read(join(dir,part)).testCases,JSON.parse(JSON.stringify(data.testCases)));
  }
});

test('Старый отчёт с полными фактами читается без переноса служебных данных и вложений',async t=>{
  const {save,file}=setup(t);
  const data=report('126827',[{...first,steps:['Ветка: feature/private','Открой на Android 14.',
    'Скриншот 1. Внутренний файл','Выбери 360 px.'],actual:'На stage дата обрезана.'}]);
  data.checks=data.checks.map((c,i)=>({...c,actions:data.testCases.cases[i].steps,expected:'Видна дата.'}));
  delete data.testCases;
  await save(data);
  assert.equal(count(file('126827').text,/^- \[ \]/gm),5);
  const {text}=file('128481');
  assert.match(text,/Android 14/);
  assert.match(text,/360 px/);
  assert.doesNotMatch(text,/private|stage|Скриншот|Ветка/);
  assert.throws(()=>file('128542'),{status:404});
});

test('Исходный факт в материалах отделён от состояния после ретеста. Пустой список не восстанавливает наблюдения',async t=>{
  const {save,file}=setup(t);
  const data=report('126827',[{...first,actual:'Исправлено.'},{...second,confirmed:false}]);
  data.testCases.bugs.pop();
  data.testCases.bugs[0].actual='- На ПК дата обрезана. - На телефоне отсутствует.';
  data.retests=[{bug:'B1',platform:'pc',status:'pass'}];
  await save(data);
  assert.match(file('128481').text,/\n- На ПК дата обрезана\.\n- На телефоне отсутствует\./);
  assert.doesNotMatch(file('128481').text,/Исправлено/);
  assert.throws(()=>file('128542'),{status:404});
  const excluded=report('126827',[second]);
  excluded.testCases={bugs:[]};
  await save(excluded);
  assert.throws(()=>file('128542'),{status:404});
});

test('По номеру бага работает и отдельное описание Planfix. Изменённый источник требует актуальных материалов',async t=>{
  const {app,file,snapshot}=setup(t);
  const [row]=app.store.index.page(new URLSearchParams('bug=128481')).items;
  await app.store.backfill({bug:row.bug,revision:row.revision,summary:'Пример',
    steps:['Выбери дату.'],expected:'Есть дата.',actual:'Нет даты.'});
  assert.match(file('128481').text,/1\. Выбери дату\./);
  assert.match(file('126827').caption,/Неполный/);
  const task=structuredClone(tasks[1]);
  task.bugs[0].status='Выполнена';
  snapshot([task]);
  assert.match(file('128481').text,/1\. Выбери дату\./);
  task.bugs[0].description='Изменено';
  snapshot([task]);
  assert.throws(()=>file('128481'),{status:404});
});

test('Личка и inline выдают файл по одному номеру только с привязкой. Устаревший ответ не показывается',async t=>{
  const {app,save,file}=setup(t);
  await save(report());
  const calls=[];
  const call=(name,data)=>{
    calls.push({name,data});
    if(name==='sendDocument')return {document:{file_id:'uploaded-'+calls.length},chat:{type:'private',id:user},message_id:11};
    return data;
  };
  const query=(query,uid=user)=>({id:'1',from:{id:uid},query,offset:''});
  const inline=async (...args)=>(await handle({inline_query:query(...args)},call,app)).results;
  const dm=(text,uid=user,group=false)=>handle({message:{from:{id:uid},chat:{type:group?'group':'private',id:group?-1:uid},text}},call,app);
  assert.match((await dm('/test_cases')).text,/один номер/);
  assert.match((await dm('/test_cases 126827',999)).text,/QA Kit/);
  assert.match((await dm('/test_cases 126827',user,true)).text,/@qa_yg_hub_bot/);
  assert.deepEqual(await inline('/test_cases 126827',999),[]);
  for(const text of ['/test_cases','/test_cases [126827]','/test_cases 126827 128481','/test_cases 99','test_cases 126539']){
    const [r]=await inline(text);
    assert.equal(r.type,'article');
    assert.match(r.description,/один номер|не найден|нет полного/);
  }
  assert(!calls.some(c=>c.name==='sendDocument'));
  calls.length=0;
  const [result]=await inline('/test_cases 126827');
  assert.deepEqual(calls.map(c=>c.name),['sendDocument','deleteMessage','answerInlineQuery']);
  assert.equal(result.type,'document');
  assert.equal(result.document_file_id,'uploaded-1');
  assert.equal(result.caption_entities[0].url,origin+'/task/126827');
  assert.equal(calls[2].data.is_personal,true);
  assert.equal(calls[2].data.cache_time,0);
  const document=calls[0].data.get('document');
  assert.equal(document.name,'126827.md');
  assert.match(document.type,/text\/markdown/);
  assert.equal(await document.text(),file('126827').text);
  await inline('test_cases 126827');
  assert.equal(calls.length,4);
  await save(report('126827',[first,second],'Новый'));
  assert.notEqual((await inline('/test_cases 126827'))[0].document_file_id,result.document_file_id);
  await dm('/test_cases 128481');
  assert.equal(calls.at(-1).data.get('document').name,'128481.md');
  assert.equal((await inline('/test_cases 128481'))[0].description,'128481.md');
  assert.equal((await inline('/test_cases 127437'))[0].description,'v3.34.0.md');
  assert.deepEqual((await inlineRetest(query('/test_cases 127437'),call,app,()=>false)).results,[]);
  app.state.revoke(user);
  assert.deepEqual(await inline('/test_cases 126827'),[]);
});
