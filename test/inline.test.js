import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState,write} from '../src/state.js';
import {handle} from '../src/menu.js';
import {poll} from '../src/poll.js';

const name='Зелёная <карточка> & [срок]';
const actor=102;
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'qa-bot-inline-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const state=createState(dir,'101');
  const add=(rid,tag,tasks)=>{
    mkdirSync(join(dir,rid));
    write(join(dir,rid,'release.json'),{id:rid,tag,tasks});
    state.track(101,rid,true);
  };
  add('800','v1.0',[{id:'901',name,bugs:[{name:'Не отправлять описание бага'}]},
    {id:'9010',name:'Другая карточка'}]);
  add('801','v1.1',[{id:'901',name}]);
  const query=async(query,from=101,chat_type='private',offset='')=>{
    const calls=[];
    const body=await handle({inline_query:{id:'42',from:{id:from},chat_type,query,offset}},(method,params)=>{
      calls.push(method);
      return params;
    },{state});
    assert.deepEqual(calls,['answerInlineQuery']);
    assert.equal(body.inline_query_id,'42');
    assert.equal(body.is_personal,true);
    assert.equal(body.cache_time,0);
    return body;
  };
  return {state,query,add};
}

test('В любом чате выбор отправляет только название. Метки задачи остаются в подсказке',async t=>{
  const {query}=setup(t);
  for (const chat of ['sender','private','group','supergroup','channel']) {
    const {results}=await query('№901',101,chat);
    assert.deepEqual(results,[{
      id:'task-901',type:'article',title:name,description:'№901 · v1.1 · v1.0',
      input_message_content:{message_text:name,link_preview_options:{is_disabled:true}},
    }]);
  }
});

test('Привязка и отзыв доступа учитываются сразу, включая пустой запрос',async t=>{
  const {state,query}=setup(t);
  for (const q of ['','901','карточка']){
    const answer=await query(q,actor);
    assert.deepEqual(answer.results,[]);
    assert.equal(answer.button.start_parameter,'connect');
    assert(!JSON.stringify(answer).includes('901'));
  }
  state.exchange(state.pair(actor,actor));
  assert.equal((await query('карто ЗЕЛЕНАЯ',actor)).results.length,1);
  state.revoke(actor);
  assert.deepEqual((await query('901',actor)).results,[]);
});

test('Номера, префикс, дубли релизов и актуализация без сети',async t=>{
  const {state,query}=setup(t);
  for(const q of ['901',' #901 ','№ 901']) assert.equal((await query(q)).results.length,1);
  assert.equal((await query('90')).results.length,2);
  assert.deepEqual((await query('Нет такой задачи')).results,[]);
  state.track(101,'801',false);
  assert.equal((await query('901')).results[0].description,'№901 · v1.0');
  state.track(101,'800',false);
  assert.deepEqual((await query('')).results,[]);
});

test('Страницы inline-результатов не повторяются',async t=>{
  const {query,add}=setup(t);
  add('802','v1.2',Array.from({length:20},(_,i)=>({id:String(2000+i),name:'Тест '+i})));
  const first=await query('');
  assert.equal(first.results.length,15);
  const next=await query('',101,'group',first.next_offset);
  assert.equal(next.next_offset,'');
  assert.equal(new Set([...first.results,...next.results].map(x=>x.id)).size,22);
  assert.deepEqual((await query('',101,'group','-1')).results,[]);
});

test('Опрос сервиса подписан на inline_query и подтверждает обработку запроса',async t=>{
  const {state}=setup(t);
  const controller=new AbortController();
  const answers=[];
  await poll(async(method,params)=>{
    if(method!=='getUpdates') return answers.push([method,params]);
    assert.deepEqual(params.allowed_updates,['message','callback_query','inline_query']);
    if(params.offset===0) return [{update_id:8,inline_query:{id:'123',from:{id:101},query:'901',offset:''}}];
    assert.equal(params.offset,9);
    controller.abort();
    return [];
  },controller.signal,{state});
  assert.equal(answers.length,1);
  assert.equal(answers[0][0],'answerInlineQuery');
  assert.equal(answers[0][1].results[0].input_message_content.message_text,name);
});
