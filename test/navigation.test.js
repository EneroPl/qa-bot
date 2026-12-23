import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState} from '../src/state.js';
import {store} from '../src/store.js';
import {scheduler,snapshot,isClosed} from '../src/planfix.js';
import {commandsFor,syncMenu,startMenuSync} from '../src/catalog.js';
import {handle} from '../src/menu.js';
import {fixture,owner} from '../demo/fixture.js';

function bot(t,request=fixture) {
  const root = mkdtempSync(join(tmpdir(),'qa-menu-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  const app={username:"qa_yg_hub_bot",state,sync:scheduler(state,request),store:store(state),origin:'https://qa.example.org',planfixOrigin:'https://example.planfix.ru'};
  const calls=[];
  const send = async (method,params)=>{
    calls.push({method,...params,form:params instanceof FormData?params:undefined});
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
    return calls.slice(start).at(-1);
  };
  return {app,calls,state,say:operate,click:(data,user)=>operate(data,user,true)};
}


function connect(state,user=owner) {
  return state.exchange(state.pair(user,user));
}

test('Только /start до обмена. Устаревшие команды и кнопки не меняют данные',async t=>{
  const {app,state,say,click}=bot(t);
  for(const cmd of ['/menu','/help','/revoke','/device','/id','/reports','/releases','/pair','/add 800','/remove 800']){
    assert.equal(await say(cmd),undefined);
  }
  for(const cmd of ['/sync 800','/sync_task','/retest','/test_cases 901','/stats','/chat_id','/user_id']){
    assert.match((await say(cmd)).text,/подключи QA Kit/);
  }
  const first=await say('/start');
  const code=first.reply_markup.inline_keyboard[0][0].copy_text.text;
  assert.equal(first.parse_mode,'HTML');
  assert(first.text.includes('<code>'+code+'</code>'));
  assert((await say('/start')).text.includes(code));
  state.exchange(code);
  const home=await say('/start');
  assert.match(home.text,/<b>QA Kit подключён<\/b>/);
  assert(!home.text.includes(code));
  assert.match(home.text,/<code>@qa_yg_hub_bot 901<\/code>/);
  for(const {command} of commandsFor(true).slice(1)){
    assert(home.text.includes('/'+command));
    assert(!first.text.includes('/'+command));
  }
  const device=home.reply_markup.inline_keyboard.flat().find(b=>b.text==='Подключить другое устройство');
  const replacement=await click(device.callback_data);
  assert.equal(replacement.method,'sendMessage');
  for(const reply of [first,home,replacement]){
    assert.equal(reply.parse_mode,'HTML');
    assert(!reply.text.includes(app.origin));
    assert.doesNotMatch(reply.text,/Сервер|https?:\/\//);
  }
  const rotated=replacement.reply_markup.inline_keyboard[0][0].copy_text.text;
  assert.notEqual(rotated,code);
  assert(state.registered(owner));
  assert.equal((await click('confirm-revoke')).method,'answerCallbackQuery');
  assert(state.registered(owner));
  assert.equal(await say('/start@other_bot'),undefined);
  assert.deepEqual(state.releases(),[]);
});

test('Замена кода меняет сообщение и кнопку копирования, затем подтверждается одним уведомлением',async t=>{
  const {app,state,say}=bot(t);
  const first=await say('/start');
  const original=first.reply_markup.inline_keyboard[0][0].copy_text.text;
  const data=first.reply_markup.inline_keyboard[1][0].callback_data;
  const message={chat:{id:owner,type:'private'},message_id:828,from:{is_bot:true}};
  const update={callback_query:{data,from:{id:owner},id:'replace',message}};
  const calls=[];
  const send=async(method,params)=>calls.push({method,...params});
  await handle(update,send,app);
  assert.deepEqual(calls.map(c=>c.method),['editMessageText','answerCallbackQuery']);
  const [edited,ping]=calls;
  assert.equal(edited.chat_id,owner);
  assert.equal(edited.message_id,828);
  assert.equal(edited.parse_mode,'HTML');
  const current=edited.reply_markup.inline_keyboard[0][0].copy_text.text;
  assert.notEqual(original,current);
  assert(edited.text.includes('<code>'+current+'</code>'));
  assert(!JSON.stringify(edited).includes(original));
  assert.equal(edited.reply_markup.inline_keyboard[1][0].callback_data,data);
  assert.deepEqual(ping,{method:'answerCallbackQuery',callback_query_id:'replace',text:'Код обновлён'});
  assert.throws(()=>state.exchange(original),{status:401});
  const token=state.exchange(current);
  assert.equal(state.authenticate(token),owner);
  calls.length=0;
  await handle(update,send,app);
  assert.deepEqual(calls.map(c=>c.method),['editMessageText','answerCallbackQuery']);
  assert.equal(state.authenticate(token),owner);
});

test('Недоступное сообщение и отказ Telegram при замене кода не дают ложного подтверждения',async t=>{
  const {app,state,say}=bot(t);
  const first=await say('/start');
  const previous=first.reply_markup.inline_keyboard[0][0].copy_text.text;
  const message={chat:{id:owner,type:'private'},message_id:47,date:0};
  const update={callback_query:{data:'v2:rotate',from:{id:owner},id:'replace',message}};
  const calls=[];
  const send=async(method,p)=>{
    calls.push(method);
    if(method==='editMessageText') throw new Error('edit failed');
    assert.equal(p.callback_query_id,'replace');
    assert.match(p.text,/\/start/);
  };
  await handle(update,send,app);
  assert.deepEqual(calls,['answerCallbackQuery']);
  assert.equal(state.pair(owner,owner),previous);
  message.date=123;
  calls.length=0;
  await handle(update,send,app);
  assert.deepEqual(calls,['editMessageText','answerCallbackQuery']);
  const next=(await say('/start')).reply_markup.inline_keyboard[0][0].copy_text.text;
  assert.equal(state.authenticate(state.exchange(next)),owner);
});

test('В группе ID пользователя и чата различаются. Код в групповой чат не уходит',async t=>{
  const {app,state}=bot(t);
  const group=async text=>{
    let result;
    await handle({message:{from:{id:202},text,chat:{type:'supergroup',id:-1002345}}},async(m,p)=>{result=p},app);
    return result;
  };
  assert(!JSON.stringify(await group('/start')).includes('copy_text'));
  assert.match((await group('/user_id')).text,/подключи/);
  connect(state,202);
  assert.match((await group('/user_id@qa_yg_hub_bot')).text,/<code>202<\/code>/);
  assert.match((await group('/chat_id')).text,/<code>-1002345<\/code>/);
  assert(!JSON.stringify(await group('/start')).includes('copy_text'));
  assert(!JSON.stringify(await group('/retest 901')).includes('B-01'));
});

test('Персональное меню Telegram доступно после привязки и отзывается',async t=>{
  const {state}=bot(t);
  const menus=new Map([['chat:101:ru',[{command:'old'}]]]);
  const calls=[];
  const api=async(method,p)=>{
    if(method==='getChatMenuButton') return {type:'commands'};
    if(method==='sendMessage'){calls.push(p);return;}
    const k=[p.scope.type,p.scope.chat_id,p.language_code].join(':');
    if(method==='getMyCommands')return menus.get(k)??[];
    assert.equal(method,'setMyCommands');
    menus.set(k,p.commands);
  };
  await syncMenu(api,state);
  assert.deepEqual(menus.get('all_private_chats::'),commandsFor(false));
  assert.deepEqual(menus.get('chat:101:ru').map(c=>c.command),['start']);
  const controller=new AbortController();
  const app={state};
  await startMenuSync(api,app,controller.signal);
  connect(state,202);
  await app.onPaired(202);
  await app.refreshMenu(202);
  assert.deepEqual(menus.get('chat:202:').map(c=>c.command),['start','user_id','chat_id','sync','sync_task','retest','test_cases','stats']);
  assert.equal(calls[0].chat_id,202);
  assert.equal(calls[0].parse_mode,'HTML');
  assert.match(calls[0].text,/<b>QA Kit подключён<\/b>/);
  state.revoke(202);
  await app.refreshMenu(202);
  assert.deepEqual(menus.get('chat:202:'),commandsFor(false));
  controller.abort();
});

test('В ответах синхронизации названия и статусы Planfix остаются обычным текстом',async t=>{
  const {app,state,say,calls}=bot(t,(id,offset,taskOnly)=>taskOnly
    ? {id:901,name:'Список <b> & заметки',status:{name:'<В работе>'}} : fixture(id,offset));
  connect(state);
  await app.sync.add(owner,800);
  for(const cmd of ['/sync','/sync_task']){
    const picker=await say(cmd);
    assert.equal(picker.parse_mode,'HTML');
    assert.match(picker.text,/^<b>Выбери/);
  }
  await say('/sync_task 901');
  await app.manual;
  assert.equal(calls.at(-1).parse_mode,'HTML');
  assert.equal(calls.at(-1).text,'<b>Список &lt;b&gt; &amp; заметки</b>\nЗадача №901 · &lt;В работе&gt;\n\nЗадача обновлена без подзадач.');
});

test('Разные права на новые и существующие релизы. Задача запрашивается без обхода подзадач',async t=>{
  const calls=[];
  const {app,state,say,click}=bot(t,(id,offset,taskOnly)=>{
    calls.push([id,offset,taskOnly]);
    if(taskOnly)return {id:901,name:'Обновлённое название',status:{name:'На проверке'}};
    return fixture(id,offset);
  });
  connect(state); connect(state,202);
  await say('/sync 800',202);
  assert.deepEqual(calls,[]);
  await say('/sync 800');
  await app.manual;
  assert.deepEqual(state.releases(),['800']);
  const before=snapshot(state,800);
  assert.match((await say('/sync_task',202)).reply_markup.inline_keyboard[0][0].text,/901/);
  calls.length=0;
  await click('v2:sync_task:901',202);
  await app.manual;
  assert.deepEqual(calls,[['901',undefined,true]]);
  const after=snapshot(state,800);
  assert.equal(after.updated,before.updated);
  assert.equal(after.tasks[0].name,'Обновлённое название');
  assert.equal(after.tasks[0].status,'На проверке');
  assert.deepEqual(after.tasks[0].bugs,before.tasks[0].bugs);
  assert.deepEqual(after.tasks[1],before.tasks[1]);
  calls.length=0;
  await say('/sync 901',202);
  await app.manual;
  assert.deepEqual(calls,[['901',undefined,true],['901',0,undefined]]);
  calls.length=0;
  await say('/sync_task 999');
  await say('/sync https://example.invalid/task/800');
  assert.deepEqual(calls,[]);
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


test('Выбор релиза обновляет только его. Старые кнопки не обходят авторизацию',async t=>{
  const {request,requests,statuses}=multiRelease();
  const {app,say,click,state}=bot(t,request);
  for(const id of Object.keys(statuses)) await app.sync.add(owner,id);
  requests.length=0;
  connect(state);
  const list=await say('/sync');
  const rows=list.reply_markup.inline_keyboard.flat();
  assert.equal(rows.length,5);
  assert(rows.every(b=>/^v2:sync:80\d$/.test(b.callback_data)));
  assert.throws(()=>app.sync.refreshOne(202,800),{status:403});
  await click('v2:sync:801',202);
  await say('/sync 800 801');
  assert.deepEqual(requests,[]);
  const before=snapshot(state,804);
  await click('v2:sync:801');
  await app.manual;
  assert.deepEqual(requests,['801','8011','8012']);
  requests.length=0;
  await say('/sync 803');
  await app.manual;
  assert.deepEqual(requests,['803','8031','8032']);
  assert.deepEqual(snapshot(state,804),before);
});
