import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState} from '../src/state.js';
import {store} from '../src/store.js';
import {scheduler,snapshot,isClosed} from '../src/planfix.js';
import {commandsFor,helpFor,syncMenu} from '../src/catalog.js';
import {handle} from '../src/menu.js';
import {fixture,owner} from '../demo/fixture.js';

function bot(t,request=fixture) {
  const root = mkdtempSync(join(tmpdir(),'qa-menu-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  const app={state,sync:scheduler(state,request),store:store(state),origin:'https://qa.example.org',planfixOrigin:'https://example.planfix.ru'};
  const calls=[];
  const send = async (method,params)=>{
    calls.push({method,...params});
    assert((params.text?.length||0)<=4096);
    for(const b of params.reply_markup?.inline_keyboard.flat()||[]) {
      if(b.callback_data) assert(Buffer.byteLength(b.callback_data)<=64);
    }
    return {message_id:1};
  };
  const operate = async (data,uid=owner,callback=false)=>{
    const message={chat:{id:uid,type:'private'},from:{id:uid},text:data,message_id:1};
    const start=calls.length;
    await handle(callback?{callback_query:{data,from:message.from,id:'event',message}}:{message},send,app);
    if(callback) assert.equal(calls[start].method,'answerCallbackQuery');
    return calls.at(-1);
  };
  return {app,calls,state,say:operate,click:(data,user)=>operate(data,user,true)};
}

test('QA Kit видит адрес сервиса отдельно от одноразового кода',async t=>{
  const {app,say,state}=bot(t);
  const pair=await say('/pair',202);
  const [code,address]=pair.reply_markup.inline_keyboard;
  assert.equal(address[0].copy_text.text,app.origin);
  assert(pair.text.includes('QA_KIT_ORIGIN='+app.origin));
  const token=state.exchange(code[0].copy_text.text);
  const device=await say('/device',202);
  assert.equal(device.reply_markup.inline_keyboard[0][0].copy_text.text,app.origin);
  assert(!device.text.includes(token) && !device.text.includes(code[0].copy_text.text));
  assert.equal(state.authenticate(token),202);
});

test('Владелец добавляет релиз по ссылке. Переходы меняют меню, снятие требует подтверждения',async t=>{
  const {app,say,click,calls,state}=bot(t);
  assert.match((await say('/start')).text,/управляешь/);
  assert.match((await click('add')).text,/номер задачи/);
  await say('https://example.planfix.ru/task/800?x=test');
  await app.manual;
  assert.deepEqual(state.releases(),['800']);
  assert.match(calls.at(-1).text,/Релиз добавлен/);
  const page=await click('r:800');
  assert.equal(page.method,'editMessageText');
  assert.match(page.text,/Багов Planfix — 1/);
  assert.match((await click('t:800:901')).text,/Проверка уведомлений/);
  assert.match((await click('b:800:901:904')).text,/В ретест/);
  assert.match((await click('b:800:902:904')).text,/Бага больше нет/);
  await click('sync:800');
  await app.manual;
  assert.match(calls.at(-1).text,/Данные обновлены/);
  await say('/remove 800');
  assert.deepEqual(state.releases(),['800']);
  await click('confirm-remove:800');
  assert.deepEqual(state.releases(),[]);
  assert(snapshot(state,800));
  assert.match((await click('t:800:901')).text,/снят с обновления/);
});

test('Права проверяются при каждом переходе, включая старые и подставленные кнопки',async t=>{
  const {app,say,click,state}=bot(t);
  await app.sync.add(owner,'800');
  const user = 202;
  for(const action of ['r:800','t:800:901','b:800:901:904','history:800:901','reports']) {
    assert.match((await click(action,user)).text,/одноразовый код/);
  }
  const code=(await say('/pair',user)).reply_markup.inline_keyboard[0][0].copy_text.text;
  state.exchange(code);
  assert.match((await click('t:800:901',user)).text,/Проверка уведомлений/);
  for(const cmd of ['add','sync','sync:800','confirm-remove:800','remove:800']) {
    assert.match((await click(cmd,user)).text,/владелец/);
  }
  assert.deepEqual(state.releases(),['800']);
  await click('confirm-revoke',user);
  assert.match((await click('t:800:901',user)).text,/одноразовый код/);
});

test('Ссылки на другие домены не запрашиваются. Обычная задача и сбой не добавляют релиз',async t=>{
  const requested=[];
  const {app,say,state}=bot(t,(id,offset)=>{
    requested.push(id);
    if(id==='802') return {...fixture('800'),id:802,name:'3.34.0 тестовая задача'};
    return fixture(id,offset);
  });
  for (const value of ['https://external.example/task/800','https://example.planfix.ru@fake.ru/task/800','0','-42']) {
    await say('/add '+value);
  }
  assert.deepEqual(requested,[]);
  for (const id of ['802','999']) {await say('/add '+id);await app.manual;}
  assert.deepEqual(requested,['802','999']);
  assert.deepEqual(state.releases(),[]);
});

test('Можно добраться до старых отчётов и открыть одноразовую ссылку по конкретной задаче',async t=>{
  const {app,click,state}=bot(t);
  await app.sync.add(owner,'800');
  state.exchange(state.pair(owner,owner));
  for(let i=0;i<8;i++) await app.store.save(owner,'report-test-'+i,{task:'901',checks:[{name:'Тест',cells:{android:'pass'}}]});
  const first=await click('history:800:901');
  const buttons=first.reply_markup.inline_keyboard.flat();
  assert.equal(buttons.filter(b=>b.url).length,6);
  const next=buttons.find(b=>b.text.includes('Дальше'));
  const rest=(await click(next.callback_data)).reply_markup.inline_keyboard.flat().filter(b=>b.url);
  assert.equal(rest.length,2);
  const ticket=new URL(rest[0].url).hash.slice(1);
  assert.equal(app.store.get(state.enter(ticket).report).meta.task,'901');
  assert.throws(()=>state.enter(ticket),{status:401});
});

test('Список команд Telegram совпадает со справкой и повторно не записывается без изменений',async()=>{
  const menus=new Map([['chat:ru',[{command:'old',description:'Устарело'}]]]);
  let writes=0;
  const api=async(method,params)=>{
    if(method==='getChatMenuButton') return {type:'commands'};
    const key=params.scope.type+':'+params.language_code;
    if(params.scope.type==='chat') assert.equal(params.scope.chat_id,owner);
    if(method==='getMyCommands') return menus.get(key)||[];
    assert.equal(method,'setMyCommands');
    menus.set(key,params.commands);
    writes++;
  };
  await syncMenu(api,owner);
  await syncMenu(api,owner);
  assert.equal(writes,3);
  assert.deepEqual(menus.get('chat:ru'),commandsFor(true));
  for (const [scope,admin] of [['chat:',true],['all_private_chats:',false]]) {
    const list=menus.get(scope);
    assert.deepEqual(list,commandsFor(admin));
    for(const {command,description} of list) assert(helpFor(admin).includes('/'+command+' — '+description));
    for(const name of ['sync','add','remove']) assert.equal(list.some(c=>c.command===name),admin);
  }
});

function multiRelease() {
  const requests=[];
  const statuses={'800':'Завершённая','801':'Выполненная','802':'Архив','803':'В работе','804':'На паузе'};
  const request=(id,offset)=>{
    requests.push(id);
    if (offset!==undefined) return [];
    const base=Number(id)*10;
    const release=fixture('800');
    release.id=Number(id);
    release.status.name=statuses[id];
    release.customFieldData[0].value[0].id=base+1;
    release.customFieldData[0].value[1].id=base+2;
    return release;
  };
  return {request,requests,statuses};
}

test('По истечении 15 минут читаются только активные релизы. При закрытии опрос прекращается',async t=>{
  const {request,requests,statuses}=multiRelease();
  const {app,state}=bot(t,request);
  for (const id of Object.keys(statuses)) await app.sync.add(owner,id);
  let now=Date.parse(snapshot(state,800).updated)+899999;
  const timer=scheduler(state,request,()=>now);
  requests.length=0;
  await timer.runScheduled();
  assert.deepEqual(requests,[]);
  now=Date.parse(snapshot(state,804).updated)+900000;
  statuses['803']='Выполненная';
  await timer.runScheduled();
  assert.deepEqual(requests,['803','8031','8032','804','8041','8042']);
  requests.length=0;
  now+=900001;
  await timer.runScheduled();
  assert.deepEqual(requests,['804','8041','8042']);
  for(const label of [' Завершенная ','выполненная','ВЫПОЛНЕНА','Архив','в   архиве']) assert(isClosed(label));
  for(const label of ['Не выполнена','Тестирование','В работе','На паузе']) assert(!isClosed(label));
});

test('Команда без номера и старая кнопка дают выбор. Ручная сверка обновляет ровно один релиз',async t=>{
  const {request,requests,statuses}=multiRelease();
  const {app,say,click,state}=bot(t,request);
  for (const id of Object.keys(statuses)) await app.sync.add(owner,id);
  requests.length=0;
  const list=await say('/releases');
  assert(!JSON.stringify(list).includes('Обновить все'));
  for(const selection of [await say('/sync'),await click('sync')]) {
    const buttons=selection.reply_markup.inline_keyboard.flat();
    assert.equal(buttons.filter(b=>b.callback_data.startsWith('sync:')).length,5);
    assert.match(selection.text,/Какой релиз/);
  }
  assert.match((await click('pick-sync:1',202)).text,/владелец/);
  await say('/sync 800 801');
  await say('/sync 999');
  assert.throws(()=>app.sync.refreshOne(owner),{status:422});
  assert.throws(()=>app.sync.refreshOne(202,800),{status:403});
  assert.deepEqual(requests,[]);
  const before=snapshot(state,804);
  await click('sync:801');
  await app.manual;
  assert.deepEqual(requests,['801','8011','8012']);
  requests.length=0;
  await say('/sync 803');
  await app.manual;
  assert.deepEqual(requests,['803','8031','8032']);
  assert.deepEqual(snapshot(state,804),before);
});
