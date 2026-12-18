import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createState} from '../src/state.js';
import {handle} from '../src/menu.js';
import {poll} from '../src/poll.js';
import {store} from '../src/store.js';
import {options,candidates,documentCaption} from '../src/retest.js';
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
    await handle(update,(method,body)=>{
      calls.push({method,body});
      if(method==='sendDocument') {
        const chat={type:'private',id:Number(body.get('chat_id'))};
        return {chat,message_id:17,document:{file_id:'stored-'+body.get('document').name}};
      }
    },app);
    return calls;
  };
  const query=async (query,uid=user,chat_type='group')=>{
    const calls=await send({inline_query:{id:'42',from:{id:uid},chat_type,query,offset:''}});
    if(calls.length>1) {
      assert.deepEqual(calls.map(c=>c.method),['sendDocument','deleteMessage','answerInlineQuery']);
      assert.equal(calls[0].body.get('disable_notification'),'true');
      assert.equal(calls[0].body.get('chat_id'),String(uid));
      assert.deepEqual(calls[1].body,{chat_id:uid,message_id:17});
    }
    const answer=calls.at(-1).body;
    assert.equal(answer.is_personal,true);
    assert.equal(answer.cache_time,0);
    assert.equal(answer.button,undefined);
    return answer;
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
  assert.equal(message.method,'sendDocument');
  assert.equal(message.body.get('disable_notification'),null);
  const [link]=JSON.parse(message.body.get('reply_markup')).inline_keyboard[0];
  const opened=app.state.enter(new URL(link.url).hash.slice(1));
  assert.equal(opened.report,id);
  assert.equal(app.state.session(opened.session),user);
  const file=message.body.get('document');
  assert.equal(file.name,'retest-901.md');
  assert.match(await file.text(),/\.png/);
  assert.match(await file.text(),/\.webm/);
});

test('Только номер не дополняется целью, выбранные платформы и окружения работают независимо',async t=>{
  const {say}=await setup(t);
  const md=async arg=>{
    const calls=await say('/retest 901 '+arg);
    assert.deepEqual(calls.map(c=>c.method),['sendDocument']);
    return calls[0].body.get('document').text();
  };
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
  assert.equal(await (await say('/start demo'))[0].body.get('document').text(),await (await say('/retest 901'))[0].body.get('document').text());
  app.state.exchange(app.state.pair(owner,owner));
  let calls=0;
  app.sync=scheduler(app.state,()=>{ calls++; });
  for(const cmd of ['/sync 901','/sync_task 901']) {
    assert.match((await say(cmd,owner))[0].body.text,/учебная задача/);
  }
  assert.equal(calls,0);
});

test('Никаких подсказок или перенаправления в личку по мере ввода',async t=>{
  const {query,app,user}=await setup(t);
  for(const q of ['', '9','90','901 ','901 i','901 ios de','901 ios custom','/retest','901 bad','999']) {
    const answer=await query(q);
    assert.deepEqual(answer.results,[]);
  }
  assert.equal((await query('901',owner)).results.length,0);
  app.state.revoke(user);
  assert.equal((await query('901')).results.length,0);
});

test('901 ios develop выдаёт один .md без замены на текст, с параметрами и повторным использованием файла',async t=>{
  const {query,say,user,app}=await setup(t);
  app.planfixOrigin='https://example.planfix.ru';
  const input='901 ios develop';
  const first=await query(input);
  assert.equal(first.results.length,1);
  const result=first.results[0];
  assert.equal(result.title,'Учебная задача · Уведомления о встречах');
  assert.equal(result.description,'retest-901-ios-develop.md');
  assert.equal(result.document_file_id,'stored-'+result.description);
  assert.equal(result.type,'document');
  assert.equal(result.caption,'Задача разработки №901 · Учебный пример\n'+result.title+'\n\nНа ретест — 2 бага\n\niOS · Фронтенд — develop');
  assert.deepEqual(result.caption_entities,[
    {type:'bold',offset:0,length:'Задача разработки №901'.length},
    {type:'code',offset:result.caption.lastIndexOf('develop'),length:7}
  ]);
  assert(!('input_message_content' in result));
  assert(result.id.length<=64);
  for(const kind of ['sender','private','group','supergroup','channel']) {
    const actions=[];
    await handle({inline_query:{id:'test',from:{id:user},query:'/retest '+input,offset:'',chat_type:kind}},
      (method,body)=>actions.push({method,body}),app);
    assert.deepEqual(actions.map(c=>c.method),['answerInlineQuery']);
    assert.deepEqual(actions[0].body.results,[result]);
  }
  const [doc]=await say('/retest '+input);
  const file=doc.body.get('document');
  assert.equal(file.name,result.description);
  const text=await file.text();
  assert.match(text,/iPhone/);
  assert.match(text,/Фронтенд — develop/);
  assert.doesNotMatch(text,/Бэкенд —|375 px|D-01|Q-01/);
  const second=(await query('retest 901 ios canary custom api/QA-44')).results[0];
  assert.notEqual(second.id,result.id);
  assert.equal(second.title,result.title);
  assert.equal(second.description,'retest-901-ios-canary-back-custom-api-QA-44.md');
  assert.equal(second.document_file_id,'stored-'+second.description);
  assert.deepEqual(second.caption_entities.filter(e=>e.type==='code')
    .map(e=>second.caption.slice(e.offset,e.offset+e.length)),['canary','ветка api/QA-44']);
  app.state.revoke(user);
  assert.match((await say('/retest 901'))[0].body.text,/подключи QA Kit/);
});

test('Номер бага в inline и /retest выбирает один пункт. Основная задача сохраняет полный набор',async t=>{
  const {app,query,say,user}=await setup(t);
  app.planfixOrigin='https://example.planfix.ru';
  const request=(id,offset)=>id==='901' ? [
    ...fixture(id,offset),
    {id:905,parent:903,name:'Баг: Второй',status:{name:'На ревью'}},
  ] : fixture(id,offset);
  const sync=scheduler(app.state,request,Date.now,app.store.index.rebuild);
  await sync.add(owner,800);
  const {items}=app.store.index.page(new URLSearchParams());
  for(const {bug,revision} of items) await app.store.backfill({bug,revision,summary:'Пример '+bug});
  const [result]=(await query('904 ios develop')).results;
  assert.equal(result.type,'document');
  assert.equal(result.title,'Баг №904 · дата на второй строке');
  assert.equal(result.description,'retest-904-ios-develop.md');
  const {caption,caption_entities:entities}=result;
  const links=entities.filter(e=>e.type==='text_link');
  assert.equal(caption,'Баг №904\nдата на второй строке\n\nЗадача разработки №901 · v0.9.0\nУведомления о переносе встреч в Инбоксе\n\niOS · Фронтенд — develop');
  assert.deepEqual(entities.find(e=>e.type==='bold'),{type:'bold',offset:0,length:'Баг №904'.length});
  assert.deepEqual(links.map(v=>caption.slice(v.offset,v.offset+v.length)),['дата на второй строке','Уведомления о переносе встреч в Инбоксе']);
  assert.deepEqual(links.map(v=>v.url),['https://example.planfix.ru/task/904','https://example.planfix.ru/task/901']);
  assert.equal((await query('904 ios develop')).results[0].caption,caption);
  const [response]=await say('/retest 904 ios develop');
  assert.equal(response.body.get('caption'),caption);
  assert.deepEqual(JSON.parse(response.body.get('caption_entities')),entities);
  const md=await response.body.get('document').text();
  assert.match(md,/^# Ретест · Баг №904 · v0\.9\.0\n\n> №901 · Уведомления/);
  assert.match(md,/PF-904/);
  assert.match(md,/Фронтенд — develop/);
  assert.match(md,/iOS/);
  assert.doesNotMatch(md,/PF-905|Пример 905/);
  const [link]=JSON.parse(response.body.get('reply_markup')).inline_keyboard.flat();
  assert.equal(app.state.enter(new URL(link.url).hash.slice(1)).report,items[0].revision);
  const [all]=await say('/retest 901 ios develop');
  const taskLinks=JSON.parse(all.body.get('caption_entities')).filter(e=>e.type==='text_link');
  assert.deepEqual(taskLinks.map(l=>l.url),[links[1].url]);
  const taskCaption=all.body.get('caption');
  assert.match(taskCaption,/^Задача разработки №901 · v0\.9\.0\n.*\n\nНа ретест — 2 бага/);
  assert.equal(taskCaption.slice(taskLinks[0].offset,taskLinks[0].offset+taskLinks[0].length),'Уведомления о переносе встреч в Инбоксе');
  assert.match(await all.body.get('document').text(),/PF-904[\s\S]*PF-905/);
  const id=await app.store.save(user,null,{task:'901',checks:[{name:'Тест',cells:{ios:'fail'}}],
    issues:[{title:'Обновили название',planfixId:904,actual:'Наблюдение из QA'},
      {title:'Второй',actual:'Другой факт'}]});
  const [real]=await say('/retest 904 ios develop');
  const one=await real.body.get('document').text();
  assert(one.includes(id));
  assert.match(one,/Наблюдение из QA/);
  assert.doesNotMatch(one,/Другой факт|Пример 904|PF-905/);
  const fromKit=(await query('904 ios develop')).results[0];
  assert.notEqual(fromKit.id,result.id);
  assert.equal(fromKit.title,'Баг №904 · Обновили название');
  const [byTitle]=await say('/retest 905');
  assert.doesNotMatch(await byTitle.body.get('document').text(),/Наблюдение из QA/);
});

test('Один баг в основной задаче не меняет тип результата при запросе по номеру задачи',async t=>{
  const {app,query}=await setup(t);
  const sync=scheduler(app.state,fixture,Date.now,app.store.index.rebuild);
  await sync.add(owner,800);
  const [{bug,revision}]=app.store.index.page(new URLSearchParams()).items;
  await app.store.backfill({bug,revision,summary:'Пример'});
  const [task]=(await query('901')).results;
  assert.equal(task.title,'Уведомления о переносе встреч в Инбоксе');
  assert.equal(task.caption,'Задача разработки №901 · v0.9.0\n'+task.title+'\n\nНа ретест — 1 баг');
  const [single]=(await query('904')).results;
  assert.equal(single.title,'Баг №904 · дата на второй строке');
  assert.equal(single.caption,'Баг №904\nдата на второй строке\n\nЗадача разработки №901 · v0.9.0\n'+task.title);
});

test('Блок задачи разработки совпадает по тексту, разметке и ссылке в обоих ретестах',()=>{
  const app={planfixOrigin:'https://example.planfix.ru'};
  const meta={task:'901',tag:'v0.9.0',title:'📅 Календарь',bugs:2};
  const task=documentCaption(app,meta);
  const bug=documentCaption(app,{...meta,bugId:'904'},{},'Bug: 🗓 Перенос даты');
  const block=task.caption.split('\n\n')[0];
  const offset=bug.caption.indexOf(block);
  assert.equal(bug.caption.split('\n\n')[1],block);
  assert.equal(bug.caption.split(meta.tag).length,2);
  assert.deepEqual(bug.caption_entities.filter(e=>e.offset>=offset)
    .map(e=>({...e,offset:e.offset-offset})),task.caption_entities);
  assert.deepEqual(task.caption_entities.map(e=>[e.type,task.caption.slice(e.offset,e.offset+e.length)]),
    [['bold','Задача разработки №901'],['text_link',meta.title]]);
});

test('Длинные заголовки с эмодзи не сдвигают ссылки и не превращают текст в разметку',()=>{
  const app={planfixOrigin:'https://example.planfix.ru'};
  const meta={task:'111',tag:'v1.0.0',title:'✨ [A] <B> & '+ '🦊'.repeat(400),bugId:'222'};
  const params={device:'pc',frontend:'🦊'.repeat(120),backend:'🦊'.repeat(120)};
  const result=documentCaption(app,meta,params,'Баг: '+'🦊'.repeat(400));
  assert(result.caption.length<=1024);
  assert(result.caption.isWellFormed());
  assert.equal(result.parse_mode,undefined);
  const [bug,task]=result.caption_entities.filter(e=>e.type==='text_link');
  assert.equal(result.caption.slice(bug.offset,bug.offset+bug.length),result.caption.split('\n')[1]);
  assert(result.caption.startsWith('Баг №222\n🦊'));
  assert.equal(result.caption.slice(task.offset,task.offset+task.length),result.caption.split('\n')[4]);
  assert(result.caption.slice(task.offset).startsWith('✨ [A] <B> & 🦊'));
});

test('Подпись ретеста сохраняет только переданные параметры и согласует число багов',()=>{
  const meta={task:'111',tag:'v1.0.0',title:'🗂 Списки'};
  for(const [bugs,form] of [[1,'баг'],[2,'бага'],[5,'багов'],[11,'багов'],[21,'баг'],[114,'багов']]){
    const result=documentCaption({},{...meta,bugs});
    assert.equal(result.caption,'Задача разработки №111 · v1.0.0\n🗂 Списки\n\nНа ретест — '+bugs+' '+form);
  }
  const {caption,caption_entities:entities}=documentCaption({},{...meta,bugs:2},options(['-','stage']));
  assert(caption.endsWith('\n\nБэкенд — stage'));
  assert.deepEqual(entities.map(e=>caption.slice(e.offset,e.offset+e.length)),['Задача разработки №111','stage']);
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
  assert.equal(inline.results[0].type,'document');
  assert.equal(inline.results[0].document_file_id,'stored-retest-902.md');
  assert.equal(inline.results[0].input_message_content,undefined);
  await app.store.save(user,'retest-test-002',{...facts,issues:[],questions:['Почему?']});
  assert.equal((await query('902')).results.length,0);
  assert.match((await say('/retest 902'))[0].body.text,/нет актуального отчёта/);
});

test('Ошибки Telegram не раскрывают текст ретеста и не затрагивают посторонние сообщения',async t=>{
  const {app,user}=await setup(t);
  const update={inline_query:{id:'x',from:{id:user},query:'901 pc',offset:''}};
  const calls=[];
  const mock=async(method,payload)=>{
    calls.push(method);
    if(method==='sendDocument' && calls.length===1) throw Object.assign(Error(),{code:403});
    if(method==='sendDocument') return {chat:{type:'private',id:user+1},message_id:2,document:{file_id:'doc'}};
    return payload;
  };
  const first=await handle(update,mock,app);
  assert.deepEqual(first.results,[]);
  assert.equal(first.button,undefined);
  const second=await handle(update,mock,app);
  assert.equal(second.results[0].document_file_id,'doc');
  assert.deepEqual(calls,['sendDocument','answerInlineQuery','sendDocument','answerInlineQuery']);
});

test('При быстром вводе получаем единственный файл с последними параметрами',async t=>{
  const {app,user}=await setup(t);
  const controller=new AbortController();
  const methods=[];
  const done=Promise.withResolvers();
  const ops=['901','901 ios','901 ios de','901 ios develop'];
  await poll(async(method,params)=>{
    if(method==='sendDocument'){
      methods.push(method);
      assert.equal(params.get('document').name,'retest-901-ios-develop.md');
      return {message_id:5,chat:{id:user,type:'private'},document:{file_id:'doc'}};
    }
    if(method==='deleteMessage'){
      methods.push(method);
      assert.deepEqual(params,{chat_id:user,message_id:5});
      return true;
    }
    if(method==='answerInlineQuery'){
      methods.push(method);
      done.resolve(params);
      return;
    }
    assert.deepEqual(params.allowed_updates,['message','callback_query','inline_query']);
    if(params.offset===0) return ops.map((query,i)=>({
      update_id:i+8,inline_query:{id:String(i),from:{id:user},query,offset:''}
    }));
    assert.equal(params.offset,12);
    await done.promise;
    controller.abort();
    return [];
  },controller.signal,app);
  assert.deepEqual(methods,['sendDocument','deleteMessage','answerInlineQuery']);
  const answer=await done.promise;
  assert.equal(answer.inline_query_id,'3');
  assert.equal(answer.results[0].document_file_id,'doc');
});
