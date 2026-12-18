import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState,read,write} from '../src/state.js';
import {systemRetest} from '../src/systems.js';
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
  await report([
    {title:'Перенос даты',actual:'Точный факт',systems:[{platform:'ios',deviceType:'phone',environment:'develop'}],
      variants:{ios:{steps:['На iPhone']},pc:{steps:['Нажать мышкой']}}},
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
  assert.equal(first.name,'retest-901.md');
  assert.match(first.text,/Фронтенд — develop/);
  assert.match(first.text,/Точный факт/);
  assert.match(first.text,/На iPhone/);
  assert.match(first.text,/Проверить высоту/);
  assert.doesNotMatch(first.text,/Скрытый факт|Не отправлять|Чужой баг|Нажать мышкой/);
  assert.doesNotMatch(first.text.split('Planfix №905')[1],/develop|iPhone|iOS/);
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

test('Каждый баг получает свои systems, отложенная отправка после обновления игнорирует старые настройки',async t=>{
  const {app,report,rows,sync,flush,init,sent}=await setup(t);
  app.dispatch.configure(owner,'user:1');
  const pixel={platform:'android',deviceType:'phone',model:'Pixel 7',os:'Android',osVersion:'14',
    environment:'develop',backendEnvironment:'stage',appVersion:'5.0',build:'119',locale:'ru-RU'};
  await report([
    {title:'Перенос даты',actual:'Перенос',systems:[pixel,{...pixel,model:'Pixel 9',osVersion:'16'},pixel,
      {platform:'ios',deviceType:'tablet',model:'iPad',environment:'custom',branch:'feature/date'}],
      variants:{pc:{steps:['Клик мышью']},android:{steps:['Задать ширину окна 375 px.','Коснуться даты.']},
        ios:{steps:['Свайп на iPad']}}},
    {title:'Высота',actual:'Переполнение',systems:[{platform:'pc',deviceType:'desktop',os:'Windows',osVersion:'11',
      browser:'Chrome',browserVersion:'150',environment:'stage',backendEnvironment:'canary',viewport:{width:1280,height:720}}],
      variants:{web:{steps:['Войти в браузере']},app:{steps:['Войти в приложении']}}},
  ]);
  rows[0].status.name='На тест'; rows[1].status.name='В ретест';
  await sync();
  const path=join(app.state.root,'dispatch.json');
  const legacy=read(path);
  legacy.users[0].params={device:'pc',frontend:'old-front',backend:'old-back'};
  write(path,legacy);
  init();
  app.dispatch.scan();
  assert.equal(read(path).users[0].params,undefined);
  await flush();
  assert.equal(sent.length,1);
  const [head,first,second]=sent[0].text.split(/\*\*Planfix №\d+/);
  assert.doesNotMatch(head,/Фронтенд|Бэкенд|Android|iOS/);
  assert.doesNotMatch(sent[0].text,/old-front|old-back|375 px|Клик мышью|Войти в приложении/);
  assert.equal(first.match(/Pixel 7/g).length,1);
  assert.equal(first.match(/Коснуться даты/g).length,1);
  assert.match(first,/Android 14.*5\.0.*119.*ru-RU.*Фронтенд — develop.*Бэкенд — stage/);
  assert.match(first,/Pixel 9.*Android 16/);
  assert.match(first,/iPad.*ветка feature\/date/);
  assert.match(first,/Свайп на iPad/);
  assert.doesNotMatch(first,/Chrome|canary|1280/);
  assert.match(second,/Windows 11.*Chrome 150.*1280×720.*Фронтенд — stage.*Бэкенд — canary/);
  assert.match(second,/Войти в браузере/);
  assert.doesNotMatch(second,/Pixel|iPad|develop|feature\/date/);
});

test('Мобильный веб, приложения и API получают только подходящие шаги и материалы',()=>{
  const bug={id:'B-1',title:'Ошибка',actual:'Сбой',steps:'Общий шаг',
    variants:{app:{steps:'Шаг приложения'},web:{steps:'Шаг браузера'},pc:{steps:'Шаг ПК'},ios:{steps:'Шаг iOS'}},
    attachments:['android','ios','web','app','all','pc'].map(device=>({device,name:device+'.png',label:device}))};
  const generate=platform=>systemRetest({...bug,systems:[{platform,deviceType:'unknown'}]});
  const mobile=generate('mobile');
  assert.match(mobile,/Мобильный веб/);
  assert.match(mobile,/Шаг браузера/);
  assert.match(mobile,/web\.png/);
  assert.doesNotMatch(mobile,/Шаг ПК|Шаг iOS|Шаг приложения|(?:android|ios|pc|app)\.png/);
  const ios=generate('ios');
  assert.match(ios,/Шаг iOS/);
  assert.match(ios,/ios\.png/);
  assert.match(ios,/app\.png/);
  assert.doesNotMatch(ios,/Шаг браузера|(?:android|pc|web)\.png/);
  for(const text of [generate('backend'),generate('unknown'),systemRetest(bug)]) {
    assert.match(text,/Общий шаг/);
    assert.match(text,/all\.png/);
    assert.doesNotMatch(text,/Шаг браузера|Шаг приложения|Шаг iOS|Шаг ПК|(?:android|ios|web|pc|app)\.png|Фронтенд|Бэкенд/);
  }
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
  for(const action of ['enable:1','field:device','set:device:android','field:frontend','set:backend:stage']) {
    const menu=await click(action);
    assert.deepEqual(buttons(menu),['v2:dispatch:choose','v2:dispatch:off']);
    assert.doesNotMatch(menu.text,/Устройство|Фронтенд|Бэкенд/);
  }
  assert.equal(app.dispatch.profile(202).params,undefined);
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
