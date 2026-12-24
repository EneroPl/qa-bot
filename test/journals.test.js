import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { fixture, owner } from '../demo/fixture.js';
import { startService } from '../src/service.js';
import { createJournals } from '../src/journals.js';
import { read } from '../src/state.js';
import { testCasesFile } from '../src/test-cases.js';
import { handle } from '../src/menu.js';

const author=202;
const template=parseEnv(readFileSync(new URL('../deploy/qa-journal.env.example',import.meta.url),'utf8'));
const enabled={...template,QA_JOURNAL_ENABLED:'1'};
const run='a123456789abcdef';
const report={task:'901',release:'800',checks:Array.from({length:5},(_,i)=>({
  id:'C'+(i+1),name:'Перенос '+i,actions:['Выбери событие '+i],expected:'Дата видна.',cells:{pc:'pass'},
})),issues:[{id:'B1',title:'Дата на второй строке',planfixId:'904',steps:['Перенести встречу.'],
  expected:'Дата в строке.',actual:'Дата ниже.'}]};
const review={id:'b123456789abcdef',case:'C1',platform:'pc',finding:'Форма открылась.',
  evidence:'E1',cause:'Проверено только время.',prevention:'Добавить проверку перехода.',
  verification:'Проверить отсутствие формы.'};
const event={case:'C1',platform:'pc',effect:'main',origin:'driver',source:'S1'};
const started=1761234567000;
function journal(id){
  return {schema:1,report:id,run,task:'901',skill:'3.0.0',mode:'full',started,ended:started+100,complete:false,
    sources:[{id:'S1',label:'Условия переноса',revision:'r1'},{id:'S2',label:'История изменений'}],
    events:[
      {kind:'scope',origin:'user',text:'Только календарь.'},
      {...event,kind:'plan',origin:'manual',at:started,text:'Сохранить время без формы.'},
      {...event,kind:'action',attempt:1,at:started+10,text:'Сдвиг встречи.'},
      {...event,kind:'observe',attempt:1,at:started+11,text:'Открылась лишняя форма.',status:'fail',
        phase:'transition',bug:'B1',systemIndex:0,evidence:'E1',
        system:{platform:'pc',deviceType:'desktop',browser:'Firefox',viewport:{width:1440,height:900}}},
      {...event,kind:'change',text:'Изменена сборка.'},
      {...event,kind:'action',attempt:2,text:'Повтор переноса.'},
      {...event,kind:'observe',attempt:2,text:'Форма закрыта.',phase:'final',status:'pass'},
      {kind:'setup',platform:'pc',origin:'test',text:'Подготовка рабочего места.'},
      {kind:'gap',case:'C1',origin:'summary',text:'Нет данных о сообщении.'},
      {...event,kind:'decision',case:'C2',source:'S2',origin:'kit',text:'Недостаточно фактов.'},
      {...event,kind:'observe',platform:'ios',source:'S2',status:'partial',text:'Время изменено.'},
      {kind:'cleanup',origin:'test',text:'Убраны тестовые записи.'},
      {kind:'delivery',origin:'kit',text:'Отчёт сохранён.'},
    ]};
}

async function local(t,policy=enabled,planfix=fixture){
  const root=mkdtempSync(join(tmpdir(),'qa-journal-'));
  const env={QA_DATA:root,QA_OWNER_ID:String(owner),QA_PLANFIX_ORIGIN:'https://example.planfix.ru'};
  let app;
  async function restart(config=policy){
    app?.close();
    const probe=createServer();
    probe.listen(0,'127.0.0.1');
    await once(probe,'listening');
    const origin='http://127.0.0.1:'+probe.address().port;
    await new Promise(resolve=>probe.close(resolve));
    app=await startService({...env,QA_ORIGIN:origin,...config},planfix);
    return app;
  }
  await restart();
  t.after(()=>{app.close();rmSync(root,{force:true,recursive:true,maxRetries:3});});
  app.state.track(owner,800,true);
  await app.sync.runScheduled();
  const token=app.state.exchange(app.state.pair(author,author));
  const other=app.state.exchange(app.state.pair(owner,owner));
  const request=(path,{bearer=token,body,key,headers={},raw}={})=>{
    const post=body!==undefined || raw!==undefined;
    return fetch(app.origin+path,{method:post?'POST':'GET',headers:{
      ...(bearer && {authorization:'Bearer '+bearer}),
      ...(post && {'content-type':'application/json; charset=utf-8'}),
      ...(key && {'idempotency-key':key}),...headers},body:raw??JSON.stringify(body)});
  };
  const receipt='journal-report-0001';
  const response=await request('/api/reports',{key:receipt,body:report});
  assert.equal(response.status,201);
  const {id}=await response.json();
  const path='/api/reports/'+id,base=path+'/journals',one=base+'/'+run,reviews=one+'/reviews';
  const doc=journal(id);
  const upload=(body=doc,opts={})=>request(base,{key:body.run,body,...opts});
  const add=(body=review,opts={})=>request(reviews,{key:body.id,body,...opts});
  const get=(url,opts)=>request(url,opts).then(async r=>{assert.equal(r.status,200);return r.json();});
  const dir=app.store.get(id).dir;
  return {app,restart,token,other,request,receipt,get,upload,add,id,path,base,one,reviews,doc,dir,privateDir:join(dir,'.journals')};
}

const taskUrl='/api/tasks/901/journals';
const emptyTask={task:'901',runs:[],next:null};
test('Поиск по задаче возвращает только свои прогоны и только фактические пары кейс-платформа',async t=>{
  const {app,upload,add,get,request,other,doc,id}=await local(t);
  assert.deepEqual(await get(taskUrl),emptyTask);
  assert.equal((await upload()).status,201);
  assert.equal((await add()).status,201);
  const own={report:id,run,mode:'full',started,ended:started+100,complete:false,rid:'800',tag:'v0.9.0',
    cases:[{id:'C1',platforms:['pc','ios']},{id:'C2',platforms:['pc']}]};
  assert.deepEqual(await get(taskUrl),{task:'901',runs:[own],next:null});
  assert.deepEqual(await get(taskUrl,{bearer:other}),emptyTask);
  assert.deepEqual(await get('/api/tasks/9999999999/journals',{bearer:other}),{...emptyTask,task:'9999999999'});
  const foreign=await app.store.save(owner,'different-author',report);
  const privateRun={...doc,report:foreign,events:[{kind:'plan',origin:'kit',case:'Private',text:'Скрытая проверка.'}]};
  assert.equal((await request('/api/reports/'+foreign+'/journals',{key:run,body:privateRun,bearer:other})).status,201);
  assert.deepEqual(await get(taskUrl),{task:'901',runs:[own],next:null});
  assert.deepEqual(await get(taskUrl,{bearer:other}),{task:'901',next:null,
    runs:[{...own,report:foreign,cases:[{id:'Private',platforms:[]}]}]});
  const noCases={...doc,run:'1122334455667788',events:[],ended:started+101};
  assert.equal((await upload(noCases)).status,201);
  assert.deepEqual((await get(taskUrl)).runs,[{...own,run:noCases.run,ended:noCases.ended,cases:[]},own]);
  for(const task of ['0','01','12345678901','-2','bad'])
    assert.equal((await request('/api/tasks/'+task+'/journals')).status,422);
  assert.equal((await request(taskUrl,{body:{}})).status,405);
  assert.equal((await request(taskUrl,{bearer:'qa_invalid'})).status,401);
});

test('Поиск видит архивные релизы, допроверки и отчёты за пределами 50 новейших',async t=>{
  const planfix=(id,offset)=>id==='801'?{...fixture('800'),id:801,name:'Релиз v 1.0.1',status:{name:'Архив'}}:
    fixture(id,offset);
  const {app,restart,id,upload,get,request}=await local(t,enabled,planfix);
  assert.equal((await upload()).status,201);
  await app.sync.add(owner,'801');
  const second=await app.store.save(author,'supplement-00001',{...report,release:'801'});
  const extra={...journal(second),base:id,mode:'supplement',complete:true,started:started+100,ended:started+200,
    events:[{kind:'plan',origin:'kit',case:'C9',text:'Проверить форму.'},
      {kind:'observe',origin:'test',case:'C9',platform:'a14',text:'Форма открыта.'},
      {kind:'observe',origin:'test',platform:'backend',text:'Общий факт.'}]};
  delete extra.task;
  assert.equal((await request('/api/reports/'+second+'/journals',{key:run,body:extra})).status,201);
  for(let n=0;n<52;n++){
    const unrelated=await app.store.save(author,'other-task-report-'+n,{...report,task:'902',issues:[]});
    if(!n)app.journals.open(app.store,author,unrelated).save({...journal(unrelated),task:'902'},run);
  }
  app.state.track(owner,'800',false);
  await restart();
  const latest=await get('/api/reports');
  assert.equal(latest.length,50);
  assert(latest.every(r=>r.task==='902'));
  const result=await get(taskUrl);
  assert.equal(result.next,null);
  assert.equal(result.runs.length,2);
  assert.deepEqual(result.runs[0],{report:second,run,base:id,mode:'supplement',complete:true,
    started:extra.started,ended:extra.ended,rid:'801',tag:'v1.0.1',cases:[{id:'C9',platforms:['a14']}]});
  assert.equal(result.runs[1].report,id);
  assert.equal(result.runs[1].rid,'800');
  assert.equal((await get('/api/tasks/902/journals')).runs.length,1);
});

test('Курсор учитывает одинаковые времена и ID прогонов, привязан к задаче и автору',async t=>{
  const {app,id,request,get,restart,other}=await local(t);
  const second=await app.store.save(author,'pagination-00002',report);
  const expected=[];
  for(const reportId of [id,second]){
    const access=app.journals.open(app.store,author,reportId);
    for(let n=0;n<22;n++){
      const key=n.toString(16).padStart(16,'0');
      access.save({...journal(reportId),run:key,events:[]},key);
      expected.push(key+reportId);
    }
  }
  const first=await get(taskUrl);
  assert.equal(first.runs.length,20);
  assert.match(first.next,/^[A-Za-z0-9_-]{1,256}$/);
  const cursor='?cursor='+first.next;
  const tampered=cursor.slice(0,-1)+(cursor.endsWith('A')?'B':'A');
  for(const suffix of [tampered,'?cursor=','?cursor=abc','?cursor=***','?cursor='+'A'.repeat(257),
    cursor+'&cursor='+first.next,cursor+'&other=1','?offset=5']){
    const response=await request(taskUrl+suffix);
    assert.equal(response.status,422);
    assert.deepEqual(Object.keys(await response.json()),['error']);
  }
  assert.equal((await request(taskUrl+cursor,{bearer:other})).status,422);
  assert.equal((await request('/api/tasks/902/journals'+cursor)).status,422);
  const restarted=await restart();
  assert.deepEqual(await get(taskUrl),first);
  const access=restarted.journals.open(restarted.store,author,id);
  access.save({...journal(id),started:started+1,events:[]},run);
  const next=await get(taskUrl+cursor);
  assert.equal(next.runs.length,20);
  assert.notEqual(next.next,first.next);
  const last=await get(taskUrl+'?cursor='+next.next);
  assert.equal(last.next,null);
  assert.equal(last.runs.length,4);
  assert.deepEqual([...first.runs,...next.runs,...last.runs].map(r=>r.run+r.report),expected.sort().reverse());
  assert.equal((await get(taskUrl)).runs[0].run,run);
});

test('Истечение граничной записи не сдвигает страницы и не раскрывает старые прогоны',async t=>{
  const {app,id,get,doc}=await local(t);
  let now=Date.now();
  app.journals=createJournals(app.state,enabled,()=>now);
  const access=app.journals.open(app.store,author,id);
  for(let n=0;n<20;n++){
    const key=n.toString(16).padStart(16,'0');
    access.save({...doc,run:key,events:[]},key);
  }
  now+=1000;
  access.save({...doc,started:started-1},run);
  const first=await get(taskUrl);
  assert(first.next);
  now+=30*86400000-1000;
  const second=await get(taskUrl+'?cursor='+first.next);
  assert.deepEqual(second,await get(taskUrl));
  assert.deepEqual(second.runs.map(r=>r.run),[run]);
  assert.equal(second.next,null);
  now+=1000;
  assert.deepEqual(await get(taskUrl),emptyTask);
});

test('Большие наборы кейсов делятся на страницы целыми прогонами',async t=>{
  const {get,upload,doc}=await local(t);
  const events=Array.from({length:3000},(_,n)=>({case:'C'+n+'.abc'.repeat(17),kind:'plan',origin:'kit',text:'Шаг.'}));
  const keys=['aaaaaaaaaaaaaaaa','bbbbbbbbbbbbbbbb'];
  for(const key of keys)assert.equal((await upload({...doc,events,run:key})).status,201);
  const page=await get(taskUrl);
  assert(Buffer.byteLength(JSON.stringify(page))<=512*1024);
  assert.equal(page.runs.length,1);
  assert.equal(page.runs[0].cases.length,3000);
  assert(page.next);
  const second=await get(taskUrl+'?cursor='+page.next);
  assert.deepEqual([page.runs[0].run,second.runs[0].run],keys.reverse());
  assert.equal(second.runs[0].cases.length,3000);
  assert.equal(second.next,null);
});

test('Хранение выключено по умолчанию. Привязку старого отчёта нельзя присвоить задним числом',async t=>{
  const {app,restart,upload,request,get,receipt,id,base,privateDir}=await local(t,{});
  assert.equal((await request(taskUrl)).status,403);
  assert.equal((await request(taskUrl,{bearer:null})).status,401);
  assert.equal((await request(base)).status,403);
  assert.equal((await upload()).status,403);
  assert.equal((await request(base,{bearer:null})).status,401);
  assert(!existsSync(privateDir));
  assert.throws(()=>createJournals(app.state,{QA_JOURNAL_ENABLED:'1'}));
  assert.throws(()=>createJournals(app.state,{...enabled,QA_JOURNAL_CLEANUP_MINUTES:'0'}));
  await restart(enabled);
  assert.deepEqual(await get(taskUrl),emptyTask);
  assert.equal((await upload()).status,404);
  assert.deepEqual(await get('/api/requests/'+receipt),{id});
  assert.equal((await request('/api/reports',{key:receipt,body:report})).status,201);
  assert.equal((await request(base)).status,404);
  assert(!existsSync(privateDir));
});

test('Прогоны неизменяемы, квитанция идемпотентна, полный журнал переживает перезапуск и смену устройства',async t=>{
  const {app,restart,request,upload,get,doc,base,one,id}=await local(t);
  assert.deepEqual(await get(base),{runs:[]});
  assert.equal((await request(one)).status,404);
  const pair=await Promise.all([upload(),upload()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,201]);
  for(const row of pair)assert.deepEqual(await row.json(),{report:id,run});
  const reordered=Object.fromEntries(Object.entries(doc).reverse());
  assert.equal((await upload(reordered)).status,200);
  assert.equal((await upload({...doc,events:doc.events.filter(e=>e.status!=='fail')})).status,409);
  assert.equal((await request(one,{body:doc,key:run})).status,405);
  const next={...doc,run:'c123456789abcdef',started:started+200,ended:started+300,mode:'quick',
    events:[{kind:'decision',text:'Проверка завершена.',origin:'kit',at:started+250}],complete:true};
  assert.equal((await upload(next)).status,201);
  assert.deepEqual(await get(base),{runs:[next,doc].map(({run,mode,started,ended,complete})=>({run,mode,started,ended,complete}))});
  const renewed=app.state.exchange(app.state.pair(author,author));
  assert.equal((await request(one)).status,401);
  await restart();
  assert.deepEqual(await get(one,{bearer:renewed}),doc);
  assert.equal((await request(base,{bearer:renewed,key:run,body:doc})).status,200);
  await restart({});
  assert.equal((await request(one,{bearer:renewed})).status,403);
});

test('Разборы добавляются отдельно. Фильтры сохраняют общие события, ссылки на источники и обе попытки',async t=>{
  const {upload,add,request,get,doc,one,reviews}=await local(t);
  assert.equal((await add()).status,404);
  assert.equal((await upload()).status,201);
  assert.deepEqual(await get(reviews),{reviews:[]});
  const first=await add();
  assert.equal(first.status,201);
  assert.deepEqual(await first.json(),{id:review.id});
  assert.equal((await add()).status,200);
  assert.equal((await add({...review,cause:'Другая версия.'})).status,409);
  assert.equal((await add({...review,id:'d123456789abcdef',case:'C2',platform:'ios'})).status,201);
  assert.deepEqual(await get(reviews+'?platform=pc&case=C1'),{reviews:[review]});
  assert.deepEqual(await get(reviews+'?case=C1&platform=ios'),{reviews:[]});
  assert.equal((await get(reviews)).reviews.length,2);
  const selected=await get(one+'?case=C1&platform=pc');
  assert.deepEqual(selected,{...doc,events:doc.events.filter(e=>e.platform!=='ios' && e.case!=='C2'),sources:doc.sources.slice(0,1)});
  assert.deepEqual(selected.events.filter(e=>e.status).map(e=>e.status),['fail','pass']);
  assert.equal((await get(one+'?case=C1')).events.length,12);
  assert.equal((await get(one+'?platform=pc')).events.length,12);
  assert.deepEqual(await get(one),doc);
  for(const url of [one+'?case=C1&case=C2',one+'?case=',reviews+'?platform=pc&x=1'])
    assert.equal((await request(url)).status,422);
});

test('Чужой отчёт и отсутствующий неразличимы. Ссылка, cookie, отозванный токен и роль владельца не дают прав',async t=>{
  const {app,request,other,upload,add,path,base,one,reviews,id}=await local(t);
  await upload();await add();
  for(const url of [base,one,reviews,base+'/invalid']){
    for(const args of [{},{body:{},key:run}]){
      const actual=await request(url,{...args,bearer:other});
      const absent=await request(url.replace(id,'0'.repeat(32)),{...args,bearer:other});
      assert.equal(actual.status,404);
      assert.equal(absent.status,404);
      assert.deepEqual(await actual.json(),await absent.json());
    }
  }
  const ticket=(await request(path+'/open',{body:{}}).then(r=>r.json())).url.split('#')[1];
  const session=await request('/api/session',{body:{ticket},bearer:null});
  const cookie=session.headers.get('set-cookie').split(';')[0];
  const browser={headers:{cookie},bearer:null};
  assert.equal((await request('/r/'+id+'/',browser)).status,200);
  assert.equal((await request(one,browser)).status,401);
  assert.equal((await request(taskUrl,browser)).status,401);
  assert.equal((await request(taskUrl,{bearer:ticket})).status,401);
  for(const part of ['journals','journals/'+run,'.journals/'+run+'/data.json','.journals/owner.json']){
    assert.equal((await request('/r/'+id+'/'+part,browser)).status,404);
  }
  assert.equal((await request(base,{bearer:ticket})).status,401);
  assert.equal((await request(base,{headers:{origin:'https://other.example'},body:{}})).status,403);
  app.state.revoke(author);
  assert.equal((await request(taskUrl)).status,401);
  assert.equal((await request(base)).status,401);
  assert.equal((await add()).status,401);
});

test('Документы, веб-страницы, выдача Telegram и квитанции остаются без журнала',async t=>{
  const {app,upload,add,get,request,id,path,receipt,dir,privateDir,token}=await local(t);
  const ticket=(await request(path+'/open',{body:{}}).then(r=>r.json())).url.split('#')[1];
  const cookie=(await request('/api/session',{body:{ticket}})).headers.get('set-cookie').split(';')[0];
  async function contents(){
    const result=[];
    for(const url of ['/api/reports',path,path+'/report.json',path+'/items/B1',path+'/templates.json',path+'/report.md',
      '/r/'+id+'/', '/api/releases?view=stats','/api/requests/'+receipt]){
      const res=await request(url,{headers:{cookie}});
      assert.equal(res.status,200);
      result.push(await res.text());
    }
    result.push(testCasesFile(app,'901').text);
    for(const text of ['/retest 901','/test_cases 901']){
      await handle({message:{chat:{id:author,type:'private'},from:{id:author},text}},async(method,form)=>{
        assert.equal(method,'sendDocument');
        result.push(await form.get('document').text());
        return {document:{file_id:'mock'}};
      },app);
    }
    return result;
  }
  const before=await contents();
  await upload();await add();
  assert.deepEqual(await contents(),before);
  assert.deepEqual(await get('/api/requests/'+receipt),{id});
  assert.equal((await request('/api/reports',{body:report,key:receipt})).status,201);
  assert.doesNotMatch(JSON.stringify(before),/Открылась лишняя форма|Проверено только время|journal/i);
  for(const name of ['report.json','meta.json','source.json','report.md','templates.json','index.html']){
    assert.doesNotMatch(readFileSync(join(dir,name),'utf8'),/Открылась лишняя форма|Проверено только время|journal/i);
  }
  assert(!readFileSync(join(privateDir,'owner.json'),'utf8').includes(token));
  assert.equal((await request(path+'/.journals/'+run+'/data.json')).status,404);
});

test('Задача и исходный отчёт проверяются. Привязка к чужому документу через подмену ID исключена',async t=>{
  const {app,request,upload,doc,get,one,other}=await local(t);
  const wrong=await app.store.save(author,null,{...report,task:'902'});
  const base=await app.store.save(author,null,{...report,context:'Начальный отчёт'});
  assert.equal((await upload({...doc,base:wrong})).status,422);
  assert.equal((await upload({...doc,base:'0'.repeat(32)})).status,404);
  assert.equal((await upload({...doc,base:doc.report})).status,422);
  assert.equal((await upload({...doc,task:'902'})).status,422);
  assert.equal((await upload({...doc,report:base})).status,422);
  const next={...doc,mode:'supplement',base};
  delete next.task;
  assert.equal((await upload(next)).status,201);
  assert.deepEqual(await get(one),next);
  assert.equal((await request(one,{bearer:other})).status,404);
  const demo=await app.store.ensureSample();
  assert.equal((await request('/api/reports/'+demo+'/journals')).status,404);
});

test('Лимит UTF-8, тип, обязательный ключ, 3000 событий и 1000 символов проверяются до записи',async t=>{
  const {upload,request,doc,base,one,add}=await local(t);
  for(const type of ['text/plain','application/json; charset=windows-1251','application/jsonp','multipart/form-data'])
    assert.equal((await upload(doc,{headers:{'content-type':type}})).status,415);
  assert.equal((await upload(doc,{raw:Buffer.from([0x22,0xff,0x22])})).status,422);
  assert.equal((await upload(doc,{raw:'{"bad":'})).status,422);
  assert.equal((await upload(doc,{key:'0000000000000000'})).status,422);
  assert.equal((await request(base,{body:doc})).status,422);
  const small={kind:'gap',origin:'summary',text:'Нет данных.'};
  assert.equal((await upload({...doc,events:Array(3001).fill(small)})).status,422);
  assert.equal((await upload({...doc,events:[{...small,text:'я'.repeat(1001)}]})).status,422);
  const long=JSON.stringify({...doc,events:[{...small,text:'я'.repeat(1000)}]});
  const exact=long+' '.repeat(512*1024-Buffer.byteLength(long));
  assert.equal((await upload(doc,{raw:exact+' '})).status,413);
  assert.equal((await request(one)).status,404);
  assert.equal((await upload(doc,{raw:exact})).status,201);
  assert.equal((await upload({...doc,run:'b000000000000001',events:Array(3000).fill(small)})).status,201);
  assert.equal((await add(review,{key:doc.run})).status,422);
  assert.equal((await add({...review,finding:'я'.repeat(1001)})).status,422);
  assert.equal((await add({...review,verification:null})).status,422);
});

test('Схема закрыта на всех уровнях, причины отказов не цитируют входные данные',async t=>{
  const {upload,add,doc,privateDir}=await local(t);
  const mutations=[
    d=>d.html='<div>',d=>d.schema=2,d=>d.complete=1,d=>d.mode='wrong',d=>d.task=901,d=>d.started=d.ended+1,
    d=>d.sources[0].revision='cookie: abc',d=>d.sources.push(d.sources[0]),d=>d.sources[0].url='private',
    d=>d.events[0].source='S3',d=>d.events[0].origin='guess',d=>d.events[0].kind='chat',
    d=>d.events[0].media=[],d=>d.events[0].phase='later',d=>d.events[0].text='',d=>d.events[0].platform='chat',
    d=>d.events[0].attempt=0,d=>d.events[0].systemIndex=-1,d=>d.events[0].systemIndex=0.5,
    d=>d.events[0].at=d.ended+1,d=>d.events[2].at=d.ended,d=>d.events[3].system.serial='private',
    d=>d.events[3].system.browser='Токен: abc',d=>d.events[3].system.viewport.token='x',
    d=>d.events[3].system.viewport.height=0,d=>d.events[3].platform='a14',
    d=>d.events[0].evidence='base64,AAA',d=>d.events[0].reasoning='private',
  ];
  for(const change of mutations){
    const bad=structuredClone(doc);
    change(bad);
    assert.equal((await upload(bad)).status,422,String(change));
  }
  const secrets=['test@example.org','@username','+7 (900) 555-77-99','C:\\Users\\Example','/home/example',
    'Authorization: Bearer private','Cookie: session=x','Пароль = private','data:image/png;base64,AAA',
    'GET /test HTTP/1.1','<html>private</html>','рассуждения: private','assistant: private','user_id=42',
    'https://example.org','qa_'+'a'.repeat(32),'API_KEY: private','Ｆｏｏ＠ｅｘａｍｐｌｅ．ｃｏｍ','abcdefff'.repeat(4)];
  for(const text of secrets){
    const res=await upload({...doc,events:[{kind:'gap',origin:'user',text}]});
    assert.equal(res.status,422,text);
    assert(!(await res.text()).includes(text));
  }
  assert.deepEqual(readdirSync(privateDir),['owner.json']);
  await upload();
  assert.equal((await add({...review,evidence:'user@example.org'})).status,422);
  assert.equal((await add({...review,chat:'private'})).status,422);
});

test('Шаблон на 30 суток оставляет журнал выключенным',async t=>{
  assert.equal(template.QA_JOURNAL_ENABLED,'0');
  assert.equal(template.QA_JOURNAL_RETENTION_DAYS,'30');
  const {upload,privateDir}=await local(t,template);
  assert.equal((await upload()).status,403);
  assert(!existsSync(privateDir));
});

test('На границе 30 суток прогон истекает вместе с поздним разбором. Очистка сохраняет отчёт',async t=>{
  const {app,id,doc,privateDir,dir}=await local(t);
  const day=86400000;
  let now=Date.now();
  const repo=createJournals(app.state,enabled,()=>now);
  const entry=repo.open(app.store,author,id);
  entry.save(doc,run);
  now+=30*day-1;
  assert.equal(entry.save(doc,run).status,200);
  entry.review(run,review,review.id);
  assert.deepEqual(entry.reviews(run,new URLSearchParams()),{reviews:[review]});
  const later={...doc,run:'d123456789abcdef'};
  entry.save(later,later.run);
  now+=1;
  assert.throws(()=>entry.reviews(run,new URLSearchParams()),{status:404});
  assert.throws(()=>entry.get(run,new URLSearchParams()),{status:404});
  assert.throws(()=>entry.review(run,review,review.id),{status:404});
  assert(!existsSync(join(privateDir,run)));
  assert.deepEqual(entry.list().runs.map(r=>r.run),[later.run]);
  now+=30*day;
  const disabled=createJournals(app.state,{},()=>now);
  const stop=disabled.startCleanup(app.store);
  stop();
  assert.deepEqual(readdirSync(privateDir),['owner.json']);
  assert.equal(read(join(dir,'report.json')).id,id);
});

test('Удаление каталога отчёта удаляет прогоны и разборы. Запись не воссоздаёт отчёт',async t=>{
  const {request,upload,add,dir,privateDir,one}=await local(t);
  await upload();await add();
  assert(existsSync(join(privateDir,run,review.id,'data.json')));
  rmSync(dir,{recursive:true});
  assert.equal((await request(one)).status,404);
  assert.equal((await upload()).status,404);
  assert(!existsSync(dir));
});
