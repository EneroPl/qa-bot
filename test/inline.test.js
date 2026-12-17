import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState} from '../src/state.js';
import {handle} from '../src/menu.js';
import {poll} from '../src/poll.js';
import {store} from '../src/store.js';
import {options,candidates} from '../src/retest.js';
import {scheduler} from '../src/planfix.js';
import {fixture,owner} from '../demo/fixture.js';

async function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'qa-inline-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const state=createState(dir,String(owner));
  const app={state,store:store(state),origin:'https://qa.example.org',username:'qa_yg_hub_bot'};
  const id=await app.store.ensureSample();
  const user=202;
  state.exchange(state.pair(user,user));
  const send=async update=>{
    const calls=[];
    await handle(update,(method,body)=>calls.push({method,body}),app);
    return calls;
  };
  const query=async (query,uid=user,chat_type='group')=>{
    const calls=await send({inline_query:{id:'42',from:{id:uid},chat_type,query,offset:''}});
    assert.deepEqual(calls.map(c=>c.method),['answerInlineQuery']);
    assert.equal(calls[0].body.is_personal,true);
    assert.equal(calls[0].body.cache_time,0);
    return calls[0].body;
  };
  const say=async(text,uid=user)=>{
    const message={chat:{id:uid,type:'private'},from:{id:uid},text,message_id:1};
    const update=text.startsWith('v2:')?{callback_query:{id:'evt',data:text,message,from:{id:uid}}}:{message};
    return send(update);
  };
  return {id,user,app,query,say};
}

test('Учебный отчёт изолирован от рабочей базы, с двумя багами, PNG и WebM',async t=>{
  const {app,id,user,say}=await setup(t);
  assert.deepEqual(app.state.releases(),[]);
  assert.deepEqual(app.store.list(),[]);
  const db=store(app.state);
  assert.equal(await db.ensureSample(),id);
  assert.equal(candidates(db)[0].bugs,2);
  const {dir}=db.get(id);
  for(const name of ['report.json','templates.json','index.html','report.md'])assert(readFileSync(join(dir,name)).length);
  const [{body:list}]=await say('/retest');
  assert.match(list.reply_markup.inline_keyboard[0][0].text,/Учебная/);
  const [,message]=await say(list.reply_markup.inline_keyboard[0][0].callback_data);
  const [doc,link]=message.body.reply_markup.inline_keyboard[0];
  const opened=app.state.enter(new URL(link.url).hash.slice(1));
  assert.equal(opened.report,id);
  assert.equal(app.state.session(opened.session),user);
  const [,file]=await say(doc.callback_data);
  assert.equal(file.method,'sendDocument');
  assert.equal(await file.body.get('document').text(),message.body.text+'\n');
  assert.match(message.body.text,/\.png/);
  assert.match(message.body.text,/\.webm/);
});

test('Только номер не дополняется целью, выбранные платформы и окружения работают независимо',async t=>{
  const {say}=await setup(t);
  const md=async arg=>(await say('/retest 901 '+arg))[0].body.text;
  const base=await md('');
  assert.match(base,/Баг B-01/);
  assert.match(base,/Баг B-02/);
  assert.doesNotMatch(base,/D-01|Q-01|Фронтенд —|Бэкенд —|Все устройства|Проверяй только/);
  const pc=await md('pc stage');
  assert.match(pc,/Фронтенд — stage/);
  assert.match(pc,/375 px/);
  assert.doesNotMatch(pc,/Бэкенд —|\.png/);
  const android=await md('android custom feature/qa-18 custom fix/backend');
  assert.match(android,/Фронтенд — ветка feature\/qa-18/);
  assert.match(android,/Бэкенд — ветка fix\/backend/);
  assert.match(android,/\.png/);
  assert.doesNotMatch(android,/375 px|\.webm|iPhone/);
  assert.match(await md('ios - canary'),/Бэкенд — canary/);
  assert.match(await md('all'),/Все устройства/);
  assert.deepEqual(options(['develop','stage']),{device:undefined,frontend:'develop',backend:'stage'});
  for (const value of ['pc custom','ios stage custom','chrome','all stage stage extra','custom ../x']){
    assert.throws(()=>options(value.split(' ')),{status:422});
  }
});

test('Ссылка на пример требует привязки. Синхронизация примера не затрагивает Planfix', async t=>{
  const {app,say}=await setup(t);
  assert.match((await say('/start demo',owner))[0].body.text,/подключишь QA Kit/);
  assert.equal((await say('/start demo'))[0].body.text,(await say('/retest 901'))[0].body.text);
  app.state.exchange(app.state.pair(owner,owner));
  let calls=0;
  app.sync=scheduler(app.state,()=>{ calls++; });
  for(const cmd of ['/sync 901','/sync_task 901']) {
    assert.match((await say(cmd,owner))[0].body.text,/учебная задача/);
  }
  assert.equal(calls,0);
});

test('В любой чат отправляется тот же Markdown. До привязки нет исключения для владельца',async t=>{
  const {query,say,user,app}=await setup(t);
  assert.equal((await query('901',owner)).results.length,0);
  const input='/retest 901 ios canary custom bug/QA-44';
  const regular=(await say(input))[0].body;
  assert.match(regular.text,/iPhone/);
  for(const kind of ['sender','private','group','supergroup','channel']) {
    const result=await query(input,user,kind);
    assert.equal(result.results.length,1);
    assert.equal(result.results[0].input_message_content.message_text,regular.text);
  }
  assert.equal((await query('retest 90')).results.length,1);
  assert.equal((await query('901')).results.length,1);
  assert.equal((await query('/retest 901 ios custom')).results.length,0);
  app.state.revoke(user);
  assert.equal((await query('901')).results.length,0);
  assert.match((await say('/retest 901'))[0].body.text,/подключи QA Kit/);
});

test('Большой ретест выдаётся файлом без потери текста. Новая чистая проверка снимает задачу с выбора',async t=>{
  const {app,user,say,query}=await setup(t);
  await scheduler(app.state,fixture).add(owner,800);
  const facts={task:'902',checks:[{name:'Шаг',cells:{pc:'fail'}}]};
  const actual='Символ '.repeat(780)+'КОНЕЦ';
  await app.store.save(user,'retest-test-001',{...facts,issues:[{title:'Ошибка',actual}]});
  const [doc]=await say('/retest 902');
  assert.equal(doc.method,'sendDocument');
  assert.match(await doc.body.get('document').text(),/КОНЕЦ/);
  const inline=await query('retest 902');
  assert(inline.results[0].input_message_content.message_text.length<=4096);
  const start='/start '+inline.button.start_parameter;
  app.state.exchange(app.state.pair(owner,owner));
  assert.equal((await say(start,owner))[0].method,'sendMessage');
  assert.equal((await say(start))[0].method,'sendDocument');
  await app.store.save(user,'retest-test-002',{...facts,issues:[],questions:['Почему?']});
  assert.equal((await query('902')).results.length,0);
  assert.match((await say('/retest 902'))[0].body.text,/нет актуального отчёта/);
});

test('Опрос слушает inline_query и подтверждает обработку запроса',async t=>{
  const {app,user}=await setup(t);
  const controller=new AbortController();
  const answers=[];
  await poll(async(method,params)=>{
    if(method!=='getUpdates') return answers.push([method,params]);
    assert.deepEqual(params.allowed_updates,['message','callback_query','inline_query']);
    if(params.offset===0) return [{update_id:8,inline_query:{id:'123',from:{id:user},query:'901',offset:''}}];
    assert.equal(params.offset,9);
    controller.abort();
    return [];
  },controller.signal,app);
  assert.equal(answers.length,1);
  assert.equal(answers[0][0],'answerInlineQuery');
  assert.match(answers[0][1].results[0].input_message_content.message_text,/Баг B-01/);
});
