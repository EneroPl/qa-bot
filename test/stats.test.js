import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {createState} from '../src/state.js';
import {scheduler} from '../src/planfix.js';
import {store} from '../src/store.js';
import {httpServer} from '../src/http.js';
import {handle} from '../src/menu.js';
import {qualityData} from '../src/stats.js';
import {measure} from '../web/stats-model.js';
import {fixture,owner} from '../demo/fixture.js';

function setup(t,request=fixture){
 const root=mkdtempSync(join(tmpdir(),'qa-stats-'));
 t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
 let now=Date.now();
 const state=createState(root,String(owner),()=>now);
 const app={origin:'https://example.org',state,store:store(state),username:'qa_bot'};
 app.sync=scheduler(state,request,Date.now,app.store.index.rebuild);
 const auth=state.exchange(state.pair(owner,owner));
 const say=async (text,user=owner,privateChat=true)=>{
   const msg={chat:{type:privateChat?'private':'group',id:privateChat?user:-5},from:{id:user},message_id:45,text};
   const update=text.startsWith('v2:')?{callback_query:{id:'evt',message:msg,from:msg.from,data:text}}:{message:msg};
   const calls=[];
   await handle(update,(method,body)=>calls.push({method,...body}),app);
   return calls.at(-1);
 };
 return {app,say,state,auth,advance:n=>now+=n};
}
const check={name:'Тест',cells:{a14:'fail',a16:'pass',pc:'pass',ios:'skip',mobile:'blocked'}};
const issue={id:'B-1',title:'Дата на второй строке',actual:'Перенос',priority:'P2',
 systems:[{platform:'android',deviceType:'phone'},{platform:'android',deviceType:'phone'},{platform:'pc',deviceType:'desktop'}]};
const linkFrom=m=>new URL(m.reply_markup.inline_keyboard[0][0].url).hash.slice(1);

test('В статистике учитывается членство в релизе, повторное описание не создаёт дубль или прогон',async t=>{
 const {app,say}=setup(t);
 await app.store.ensureSample();
 assert.deepEqual(qualityData(app).releases,[]);
 assert.match((await say('/stats')).text,/нет загруженных/);
 await app.sync.add(owner,800);
 const [{revision,bug}]=app.store.index.page(new URLSearchParams()).items;
 await app.store.backfill({revision,bug,summary:'Без прогона'});
 const rel=qualityData(app).releases[0];
 const m=measure(rel);
 assert.equal(m.tasks.length,1);
 assert.equal(m.n,1);
 assert.equal(m.density,1);
 assert.equal(m.rate,null);
 assert.equal(m.important,null);
 assert(!JSON.stringify(rel).includes('Без прогона'));
 assert.equal(measure(rel,'p',0).density,null);
 assert.match((await say('/stats')).text,/нет данных/);
 app.state.track(owner,800,false);
 assert.deepEqual(qualityData(app).releases,[]);
});

test('Матрица, платформы, исправления и первый ретест агрегируются без повторов по редакциям',async t=>{
 const {app,say}=setup(t);
 await app.sync.add(owner,800);
 const report={task:901,checks:[check],issues:[issue,
   {id:'B-2',title:'Второй баг',actual:'Факт',priority:'P3',foundDuringDevelopment:true,fixedDuringDevelopment:true,platforms:['pc']}],
   retests:[{bug:'B-1',platform:'android',status:'Заблокирован'},{bug:'B-1',platform:'android',status:'Повторяется'},
     {bug:'B-1',platform:'android',status:'Исправлен'}]};
 await app.store.save(owner,null,report);
 await app.store.save(owner,null,{...report,issues:[{...issue,planfixId:904,title:'Новое название'},report.issues[1]],
   retests:[{bug:'B-1',platform:'android',status:'Исправлен'}]});
 await app.store.save(owner,null,{task:902,checks:[{name:'Нет багов',cells:{pc:'pass'}}]});
 const [rel]=qualityData(app).releases;
 const m=measure(rel);
 assert.equal(m.n,2);
 assert.equal(m.tasks.length,2);
 assert.equal(m.density,1);
 assert.equal(m.important,1);
 assert.equal(m.checked.length,1);
 assert.equal(m.failed[0].id,'904');
 assert.equal(m.rate,100);
 assert.equal(m.bugs.filter(b=>b.fixed).length,1);
 assert.equal(measure(rel,'p',0).tasks.length,1);
 assert.equal(measure(rel,'p',0).n,1);
 assert.equal(measure(rel,'p',1).tasks.length,0);
 assert.equal(measure(rel,'p',2).n,2);
 assert.equal(measure(rel,'p',2).tasks.length,2);
 assert.equal(measure(rel,'p',3).n,0);
 assert.equal(measure(rel,'c',0).n,2);
 assert.match((await say('/stats')).text,/Возвраты — <b>100 %/);
});

test('Появившийся в следующей редакции номер Planfix объединяет баги без потери первого ретеста',async t=>{
 const {app}=setup(t);
 await app.sync.add(owner,800);
 const local={...issue,title:'Старый заголовок'};
 await app.store.save(owner,null,{task:901,checks:[check],issues:[local],
   retests:[{bug:local.id,platform:'pc',status:'Исправлен'}]});
 await app.store.save(owner,null,{task:901,checks:[check],issues:[{...local,planfixId:'904'}]});
 const [r]=qualityData(app).releases;
 assert.equal(r.bugs.length,1);
 assert.equal(r.bugs[0].id,'904');
 assert.equal(measure(r).rate,0);
 // Two Planfix numbers for the same title make the old local record ambiguous.
 await app.store.save(owner,null,{task:901,checks:[check],issues:[{...local,planfixId:905}]});
 const [other]=qualityData(app).releases;
 assert.equal(other.bugs.length,3);
 assert.equal(other.bugs.find(b=>b.retest).local,true);
});

test('Закрытая тестовая подзадача без багов входит в знаменатель, ожидание и прямой баг без теста не входят',async t=>{
 const {app}=setup(t,(id,offset)=>{
   if(id==='901')return [{id:903,parent:901,name:'QA',status:{name:'Выполненная'}}];
   if(id==='902')return [{id:905,parent:902,name:'Баг: [P1] Форма',status:{name:'Выполненная'}},
    {id:908,parent:902,name:'QA',status:{name:'Очередь'}}];
   return fixture(id,offset);
 });
 await app.sync.add(owner,800);
 const m=measure(qualityData(app).releases[0]);
 assert.equal(m.n,1);
 assert.equal(m.tasks.length,1);
 assert.equal(m.density,0);
 assert.equal(m.important,1);
 assert.equal(m.rate,null);
});

test('Команда и переход между релизами доступны только привязанному пользователю в личном чате',async t=>{
 const {app,say,state,advance}=setup(t,(id,offset)=>{
   if(id!=='801')return fixture(id,offset);
   return {...fixture('800'),id:801,name:'Релиз v 0.10.0',customFieldData:[{field:{id:153044,type:17},value:[]}]};
 });
 await app.sync.add(owner,801);
 await app.sync.add(owner,800);
 assert.match((await say('/stats',207)).text,/подключи/i);
 assert.match((await say('/stats',owner,false)).text,/личном чате/);
 const current=await say('/stats');
 assert.match(current.text,/v0\.10\.0/);
 assert.match(current.text,/Сравнение с v0\.9\.0/);
 assert.equal(current.reply_markup.inline_keyboard[1][0].callback_data,'v2:stats:800');
 const prev=await say('v2:stats:800');
 assert.equal(prev.method,'editMessageText');
 assert.equal(prev.message_id,45);
 assert.equal((await say('/stats 800')).text,prev.text);
 assert.equal((await say('/stats v0.9.0')).text,prev.text);
 assert.match((await say('/stats 888')).text,/не найден/);
 const ticket=linkFrom(current);
 advance(300001);
 assert.throws(()=>state.enter(ticket),{status:401});
 state.revoke(owner);
 assert.match((await say('v2:stats:800')).text,/подключи/i);
});

test('Одноразовая ссылка открывает только статистику, сессии отчётов и статистики разделены',async t=>{
 const {app,say,state,auth}=setup(t);
 await app.sync.add(owner,800);
 const probe=createServer().listen(0,'127.0.0.1');
 await once(probe,'listening');
 const {port}=probe.address();
 await new Promise(resolve=>probe.close(resolve));
 app.origin='http://127.0.0.1:'+port;
 const server=httpServer(app).listen(port,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.close();server.closeAllConnections()});
 const req=(path,cookie)=>fetch(app.origin+path,{headers:cookie?{cookie}:{}});
 const api='/api/releases?view=stats';
 assert.equal((await req(api)).status,401);
 const response=await fetch(app.origin+api,{headers:{authorization:'Bearer '+auth}});
 assert.equal(response.status,200);
 const body=await response.json();
 const url=(await say('/stats')).reply_markup.inline_keyboard[0][0].copy_text.text;
 const open=()=>fetch(app.origin+'/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket:new URL(url).hash.slice(1)})});
 const first=await open();
 const {path}=await first.json();
 assert.equal((await open()).status,401);
 assert(path.endsWith('/stats/?release=800'));
 const base=path.split('?')[0],cookie=first.headers.get('set-cookie').split(';')[0];
 assert(first.headers.get('set-cookie').includes('Path='+base));
 assert.equal((await req(path)).status,401);
 assert.equal((await req(api,cookie)).status,401);
 assert.equal((await req('/r/'+'a'.repeat(32)+'/report.json',cookie)).status,401);
 const normal=state.enter(state.ticket(owner,'a'.repeat(32)));
 assert.equal((await req(base+'data','qa='+normal.session)).status,401);
 for(const f of ['','stats.js','stats-model.js','stats.css','data']){
   const res=await req(base+f,cookie);
   assert.equal(res.status,200,f);
   assert.match(res.headers.get('cache-control'),/no-store/);
   if(f==='data')assert.deepEqual(await res.json(),body);
 }
 assert.equal((await req(base+'state.json',cookie)).status,404);
 state.revoke(owner);
 assert.equal((await req(base+'data',cookie)).status,401);
});
