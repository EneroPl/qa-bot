import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState,write} from '../src/state.js';
import {setTimeout as wait} from 'node:timers/promises';
import {store} from '../src/store.js';
import {scheduler,snapshot,pull} from '../src/planfix.js';
import {dispatcher} from '../src/dispatch.js';
import {handle} from '../src/menu.js';
import {fixture,owner} from '../demo/fixture.js';

async function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'qa-delivery-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  const app={state,store:store(state),origin:'https://example.org',planfixOrigin:'https://qa.planfix.ru'};
  const connect=u=>state.exchange(state.pair(u,u));
  connect(owner); connect(202);
  const person=(id,name)=>({users:[{id:'user:'+id,name}],groups:[]});
  const rows=[
    {id:904,parent:903,name:'Bug: Перенос даты',status:{name:'В работе'},description:'Описание из Planfix'},
    {id:905,parent:903,name:'BUG: Высота',status:{name:'На ревью'},description:'<p>Проверить высоту</p>'},
    {id:906,parent:903,name:'Bug: Календарь',status:{name:'Выполненная'},description:'Не отправлять'},
    {id:903,parent:901,name:'Тест: уведомления',status:{name:'В работе'},assignees:person(1,'Первый')},
    {id:907,parent:901,name:'QA Android',status:{name:'В работе'},assignees:person(2,'Второй')},
    {id:908,parent:907,name:'Bug: Другой тестировщик',status:{name:'Очередь'},description:'Чужой баг'},
  ];
  const config={closed:false,broken:false,now:Date.now()};
  const request=(id,offset,only)=>{
    if(config.broken)throw Error('Planfix unavailable');
    if(only)return {id:901,name:'Задача',status:{name:'На тест'}};
    if(id==='901')return rows;
    const res=fixture(id,offset);
    if(config.closed && id==='800')res.status.name='Архив';
    return res;
  };
  const init=()=>{
    app.dispatch=dispatcher(app,()=>config.now);
    app.sync=scheduler(state,request,()=>config.now,app.dispatch.scan);
  };
  init();
  await app.sync.add(owner,'800');
  const sync=()=>app.sync.refreshOne(owner,'800');
  const sent=[];
  const deliver=async(method,body)=>{
    assert.equal(method,'sendDocument');
    sent.push({user:Number(body.get('chat_id')),caption:body.get('caption'),name:body.get('document').name,
      text:await body.get('document').text(),markup:JSON.parse(body.get('reply_markup'))});
    return {document:{file_id:'demo'}};
  };
  const flush=()=>app.dispatch.flush(deliver);
  const report=issues=>app.store.save(owner,'test-key-000123',{task:'901',release:'800',
    checks:[{name:'Проверка',cells:{pc:'fail'}}],issues});
  return {app,rows,config,sync,sent,flush,init,report};
}

test('Только новый статус самого бага. Один файл на задачу и получателя, включая источник Planfix',async t=>{
  const {app,rows,config,sync,sent,flush,report}=await setup(t);
  const snap=snapshot(app.state,800);
  assert.equal(snap.requests,3);
  assert(snap.durationMs>=0);
  assert.equal(snap.tasks[0].tests[0].tester.id,'user:1');
  app.dispatch.configure(owner,'user:1');
  app.dispatch.configure(202,'user:2');
  app.dispatch.setting(owner,'device','ios');
  app.dispatch.setting(owner,'frontend','develop');
  await report([
    {title:'Перенос даты',actual:'Точный факт',variants:{ios:{steps:['На iPhone']}}},
    {title:'Календарь',actual:'Скрытый факт'},
  ]);
  rows[3].status.name='В ретест';
  rows[0].status.name='На ревью';
  await sync(); await flush();
  assert.equal(sent.length,0);
  rows[0].status.name='На тест';
  rows[1].status.name=' В  ретест ';
  rows[5].status.name='В ретест';
  rows[0].assignees=rows[4].assignees;
  config.now+=901000;
  await app.sync.runScheduled();
  await sync();
  await flush(); await flush(); await flush();
  assert.equal(sent.length,2);
  const first=sent.find(s=>s.user===owner);
  assert.equal(first.name,'retest-901-ios-develop.md');
  assert.match(first.text,/Точный факт/);
  assert.match(first.text,/На iPhone/);
  assert.match(first.text,/Проверить высоту/);
  assert.doesNotMatch(first.text,/Скрытый факт|Не отправлять|Чужой баг/);
  assert.equal(first.markup.inline_keyboard[0].length,2);
  const second=sent.find(s=>s.user===202);
  assert.match(second.text,/Чужой баг/);
  assert.doesNotMatch(second.text,/Точный факт|QA Kit · ID/);
  assert.equal(second.markup.inline_keyboard[0].length,1);
  await sync(); await flush();
  assert.equal(sent.length,2);
  rows[0].status.name='В работе'; await sync();
  rows[0].status.name='В ретест'; await sync(); await flush();
  assert.equal(sent.length,3);
  assert.doesNotMatch(sent[2].text,/Проверить высоту/);
});

test('Уже готовые баги, переназначение, несколько исполнителей и выключение не рассылают отчёты',async t=>{
  const {app,rows,sync,sent,flush}=await setup(t);
  rows[0].status.name='В ретест';
  await sync();
  app.dispatch.configure(owner,'user:1');
  await sync(); await flush();
  rows[0].status.name='В работе';
  rows[3].assignees.users.push({id:'user:3'});
  await sync();
  rows[0].status.name='В ретест';
  await sync(); await flush();
  rows[3].assignees.users.pop();
  await sync(); await flush();
  rows[1].status.name='На тест';
  await sync();
  app.dispatch.configure(owner,null);
  await flush();
  assert.equal(sent.length,0);
});

test('Повтор отправки переживает перезапуск. Отмена статуса, архив, отзыв доступа очищают очередь',async t=>{
  const {app,rows,config,sync,sent,flush,init}=await setup(t);
  app.dispatch.configure(owner,'user:1');
  rows[0].status.name='На тест';
  await sync();
  await app.dispatch.flush(async()=>{throw Object.assign(Error(),{code:429,retryAfter:60});});
  init();
  await flush(); assert.equal(sent.length,0);
  config.now+=61000;
  await flush(); await sync(); await flush();
  assert.equal(sent.length,1);
  rows[1].status.name='На тест'; await sync();
  rows[1].status.name='На паузе'; await sync(); await flush();
  rows[1].status.name='На тест'; await sync();
  config.closed=true; await sync(); await flush();
  config.closed=false;
  rows[1].status.name='В работе'; rows[0].status.name='В работе'; await sync();
  rows[1].status.name='В ретест'; await sync();
  app.state.revoke(owner);
  await flush();
  assert.equal(sent.length,1);
});

test('Точечная синхронизация, сбой чтения, неоднозначные совпадения, точный Planfix ID',async t=>{
  const {app,rows,config,sync,sent,flush,report}=await setup(t);
  app.dispatch.configure(owner,'user:1');
  await report([
    {title:'Перенос даты',actual:'Не тот факт 1'},
    {title:'Перенос даты',actual:'Не тот факт 2'},
    {title:'Устаревшая формулировка',actual:'Проверить новый факт',planfixId:905}
  ]);
  rows[0].status.name='На тест'; rows[1].status.name='В ретест';
  await app.sync.refreshTask(owner,'901',false); await flush();
  config.broken=true;
  await assert.rejects(sync());
  assert.equal(app.sync.failure('800').reason,'response');
  await flush(); assert.equal(sent.length,0);
  config.broken=false;
  await app.sync.refreshTask(owner,'901',true); await flush();
  assert.match(sent[0].text,/Описание из Planfix/);
  assert.match(sent[0].text,/Проверить новый факт/);
  assert.doesNotMatch(sent[0].text,/Не тот факт/);
  await sync();
  assert.equal(app.sync.failure('800'),undefined);
});

test('Сбой сети повторяет только одну страницу. Квота Planfix повторов не вызывает',async()=>{
  const calls=[];
  const result=await pull('800',(id,offset)=>{
    calls.push([id,offset]);
    if(calls.length===3) throw Object.assign(Error(),{code:'ABORT_ERR'});
    return fixture(id,offset);
  });
  assert.equal(result.requests,4);
  assert.deepEqual(calls,[['800',undefined],['901',0],['902',0],['902',0]]);
  let n=0;
  await assert.rejects(pull('800',()=>{ n++; throw Object.assign(Error(),{status:429}); }));
  assert.equal(n,1);
});

test('Личные настройки для обычного привязанного тестировщика доступны из /start, без новых команд',async t=>{
  const {app}=await setup(t);
  const buttons=body=>body.reply_markup.inline_keyboard.flat().map(b=>b.callback_data);
  const click=async(data,user=202,type='private')=>{
    const message={message_id:17,from:{id:user},chat:{id:user,type},text:'/start'};
    let body;
    const update=data?{callback_query:{message,from:message.from,id:'a',data:'v2:dispatch:'+data}}:{message};
    await handle(update,async(_,p)=>{body=p;},app);
    return body;
  };
  assert(buttons(await click()).includes('v2:dispatch:open'));
  assert(buttons(await click('home')).includes('v2:dispatch:choose'));
  assert(buttons(await click('choose')).includes('v2:dispatch:confirm:1'));
  await click('enable:1',303); await click('enable:1',202,'group');
  assert.equal(app.dispatch.profile(303),undefined);assert.equal(app.dispatch.profile(202),undefined);
  await click('confirm:1'); assert.equal(app.dispatch.profile(202),undefined);
  await click('enable:1'); await click('set:device:android');
  assert.equal(app.dispatch.profile(202).params.device,'android');
  await click('off');
  assert.equal(app.dispatch.profile(202),undefined);
});

test('Старая версия снимка обновляется один раз. Никакой рассылки накопленных багов при запуске',async t=>{
  const {app,rows,sync,sent,flush}=await setup(t);
  app.dispatch.configure(owner,'user:1');
  const legacy=snapshot(app.state,800);
  delete legacy.schema;
  for(const task of legacy.tasks) for(const test of task.tests) delete test.tester;
  write(join(app.state.root,'800','release.json'),legacy);
  rows.push({id:999,parent:903,name:'Bug: старый',status:{name:'В ретест'}});
  assert.equal((await app.sync.runScheduled()).length,1);
  assert.equal(snapshot(app.state,800).schema,2);
  assert.deepEqual(await app.sync.runScheduled(),[]);
  await flush();
  assert.equal(sent.length,0);
  const stop=app.dispatch.start(async(method,form)=>{
    sent.push({method,text:await form.get('document').text()});
    return {document:{file_id:'mock'}};
  });
  t.after(stop);
  rows[0].status.name='На тест';
  await sync();
  for(let n=0;n<40 && !sent.length;n++) await wait(50);
  assert.equal(sent.length,1);
  assert.equal(sent[0].method,'sendDocument');
  assert.match(sent[0].text,/№904/);
  assert.doesNotMatch(sent[0].text,/№999/);
});
