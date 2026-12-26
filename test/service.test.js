import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createState } from '../src/state.js';
import { scheduler, snapshot } from '../src/planfix.js';
import { store, mediaFile } from '../src/store.js';
import { handle } from '../src/menu.js';
import { startService } from '../src/service.js';
import { fixture, owner } from '../demo/fixture.js';

const user = 202;
const key = 'test-request-01';
const report = {
  task:'901', release:'800', checks:[{name:'Проверка',cells:{pc:'fail'}}],
  issues:[{title:'<script>alert(1)</script>',actual:'Без даты'}],
};
function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'qa-bot-test-'));
  t.after(()=>rmSync(path,{recursive:true,force:true,maxRetries:3}));
  return path;
}

test('Код доступен в личном чате, одноразовый, бессрочный и не хранится открытым', t=>{
  const path = temp(t);
  let now = 100;
  const state = createState(path,String(owner),()=>now);
  assert.throws(()=>state.pair(user,owner),{status:403});
  assert.throws(()=>state.exchange('invented'),{status:401});
  const first = state.pair(user,user);
  assert(!readFileSync(join(path,'state.json'),'utf8').includes(first));
  now += 365 * 86400000;
  const restarted=createState(path,String(owner),()=>now);
  assert.equal(restarted.pair(user,user),first);
  assert.equal(state.pair(user,user),first);
  state.pair(user,user,true);
  assert.throws(()=>state.exchange(first),{status:401});
  const code = state.pair(user,user);
  const token = state.exchange(code);
  assert.throws(()=>state.exchange(code),{status:401});
  const disk = readFileSync(join(path,'state.json'),'utf8');
  assert(!disk.includes(token) && !disk.includes(code));
  assert.equal(createState(path,String(owner),()=>now).authenticate(token),user);
  const {session} = state.enter(state.ticket(user,'report'));
  assert.equal(state.session(session),user);
  const replacement = state.exchange(state.pair(user,user));
  assert.throws(()=>state.session(session),{status:401});
  assert.throws(()=>state.authenticate(token),{status:401});
  state.revoke(user);
  assert.throws(()=>state.authenticate(replacement),{status:401});
});

test('Только владелец меняет релизы. Баг обнаружен по дереву, плохой снимок не заменяет предыдущий', async t=>{
  const state = createState(temp(t),String(owner));
  state.exchange(state.pair(owner,owner));
  assert.throws(()=>state.track(user,800,true),{status:403});
  assert.throws(()=>state.track(owner,'../800',true),{status:422});
  state.track(owner,800,true);
  const sync = scheduler(state,fixture);
  const running = sync.runScheduled();
  assert.equal(sync.runScheduled(),running);
  assert.deepEqual(await running,[{id:'800',count:2}]);
  const data = snapshot(state,800);
  assert.equal(data.tasks[0].tests[0].detectedBy,'bugs');
  assert.equal(data.tasks[0].bugs[0].test,'903');
  assert(existsSync(join(state.root,'800','901','qa')));
  assert(!existsSync(join(state.root,'800','902','qa')));
  const corrupt = scheduler(state,(id,offset)=>{
    const value = fixture(id,offset);
    if(id==='901') value[0].parent.id=999;
    return value;
  },()=>Date.now()+900000);
  assert.deepEqual(await corrupt.runScheduled(),[{id:'800',error:502}]);
  assert.deepEqual(snapshot(state,800),data);
  const archive = scheduler(state,(id,offset)=>{
    const value = fixture(id,offset);
    if(id==='800') value.status.name='Архив';
    return value;
  });
  await archive.refreshOne(owner,800);
  assert.deepEqual(await scheduler(state,fixture,()=>Date.now()+900000).runScheduled(),[]);
  assert.equal((await sync.refreshOne(owner,800)).tasks.length,2);
});

test('Параллельная отправка сохраняет один отчёт. Конфликт и неверная задача отклоняются', async t=>{
  const state = createState(temp(t),String(owner));
  state.track(owner,800,true);
  await scheduler(state,fixture).runScheduled();
  const db = store(state);
  const [id,other] = await Promise.all([db.save(user,key,report),db.save(user,key,report)]);
  assert.equal(id,other);
  assert.equal(db.list().length,1);
  assert.throws(()=>db.save(user,key,{...report,branch:'dev'}),{status:409});
  await assert.rejects(db.save(user,key+'-bad',{...report,task:999}),{status:409});
  assert.throws(()=>mediaFile(Buffer.from('invalid media file')),{status:415});
  const rebooted = store(state);
  assert.equal(rebooted.receipt(user,key),id);
  assert.throws(()=>rebooted.receipt(owner,key),{status:404});
  const {dir} = rebooted.get(id);
  const html = readFileSync(join(dir,'index.html'),'utf8');
  assert(html.includes('&lt;script&gt;') && !html.includes('<script>alert'));
  assert.match(readFileSync(join(dir,'report.md'),'utf8'),/Без даты/);
  assert(existsSync(join(dir,'templates.json')));
  state.track(owner,800,false);
  assert.equal(store(state).list().length,1);
});

async function local(t,root=temp(t)) {
  const probe = createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const origin = 'http://127.0.0.1:'+probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const app = await startService({QA_DATA:root,QA_OWNER_ID:String(owner),QA_ORIGIN:origin},fixture);
  t.after(()=>app.close());
  app.state.track(owner,800,true);
  await app.sync.runScheduled();
  return app;
}
async function message(app,text) {
  let result;
  await handle({message:{chat:{type:'private',id:user},from:{id:user},text}},
    async (method,data)=>{result=data;},app);
  return result;
}
async function pair(app) {
  return (await message(app,'/start')).reply_markup.inline_keyboard[0][0].copy_text.text;
}
test('Материалы тест-кейсов принимаются в обычном JSON и multipart и доступны только по авторизации',async t=>{
  const app=await local(t);
  const url=app.origin+'/api/reports';
  const auth={authorization:'Bearer '+app.state.exchange(await pair(app))};
  const cases=Array.from({length:5},(_,i)=>({id:'C'+i,title:'Экран '+i,steps:['Открой экран '+i],expected:'Есть дата.'}));
  const input={...report,testCases:{preparation:'Создай встречу.',cases}};
  const post=(body,headers)=>fetch(url,{method:'POST',body,headers});
  const headers={'content-type':'application/json'};
  assert.equal((await post(JSON.stringify(input),headers)).status,401);
  const invalid={...input,testCases:{bugs:[{issueId:'Q'}]}};
  assert.equal((await post(JSON.stringify(invalid),{...headers,...auth})).status,422);
  const json=await post(JSON.stringify(input),{...headers,...auth});
  const form=new FormData();
  form.set('report',JSON.stringify(input));
  const multipart=await post(form,auth);
  assert.equal(json.status,201);
  assert.equal(multipart.status,201);
  const {id}=await json.json();
  assert.equal((await multipart.json()).id,id);
  const path=url+'/'+id+'/report.json';
  assert.equal((await fetch(path)).status,401);
  assert.deepEqual((await fetch(path,{headers:auth}).then(r=>r.json())).testCases,input.testCases);
});
test('Очередь доступна только QA Kit. Маршрут определяет сервер, окружения и результаты запрещены',async t=>{
  const app=await local(t);
  const url=app.origin+'/api/requests/unreported';
  const headers={authorization:'Bearer '+app.state.exchange(await pair(app)),'content-type':'application/json'};
  const post=data=>fetch(url,{method:'POST',body:JSON.stringify(data),headers});
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url,{method:'POST'})).status,401);
  assert.equal((await fetch(url+'?limit=999',{headers})).status,422);
  const [{bug,revision,description}]=(await (await fetch(url,{headers})).json()).items;
  assert.equal(description,'Встреча без вложений');
  const data={bug,revision,summary:'Не помещается дата'};
  for(const extra of [{environment:'prod'},{systems:[]},{task:902},{release:9},{checks:[]},{steps:[{}]}]) {
    assert.equal((await post({...data,...extra})).status,422);
  }
  assert.equal((await post({...data,bug:'905'})).status,409);
  assert.deepEqual(await (await post(data)).json(),{id:revision,bug:'904',release:'800',task:'901'});
  assert.equal((await post(data)).status,200);
  assert.equal((await post({...data,summary:'Конфликт'})).status,409);
  assert.equal((await (await fetch(url,{headers})).json()).total,0);
});
test('Доступ к отчёту по одноразовой ссылке, ограничение браузерной сессии и отзыв', async t=>{
  const app = await local(t);
  const call = (path,options) => fetch(app.origin+path,options);
  const send = (path,input,headers={})=>call(path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(input)});
  const linked=[];
  app.onPaired=user=>linked.push(user);
  assert.match((await message(app,'/sync')).text,/подключи QA Kit/);
  assert.equal((await call('/api/reports')).status,401);
  const code = await pair(app);
  const {token} = await (await send('/api/pair',{code})).json();
  const auth = {authorization:'Bearer '+token};
  assert.equal((await send('/api/pair',{code})).status,401);
  const response = await send('/api/reports',report,auth);
  assert.equal(response.status,201);
  const {id} = await response.json();
  const path = '/r/'+id+'/';
  assert.equal((await call(path)).status,401);
  assert.deepEqual(linked,[user]);
  const url = (await send('/api/reports/'+id+'/open',{},auth).then(r=>r.json())).url;
  const ticket = new URL(url).hash.slice(1);
  const entry = await send('/api/session',{ticket});
  assert.equal((await entry.json()).path,path);
  assert.equal((await send('/api/session',{ticket})).status,401);
  assert.match(entry.headers.get('set-cookie'),/; Path=\/r\/; HttpOnly;/);
  const headers = {cookie:entry.headers.get('set-cookie').split(';')[0]};
  assert.equal((await call(path,{headers})).status,200);
  assert.equal((await call(path+'source.json',{headers})).status,404);
  assert.equal((await send('/api/reports',report,headers)).status,401);
  app.state.revoke(user);
  assert.equal((await call(path,{headers})).status,401);
  assert.equal((await call('/api/reports',{headers:auth})).status,401);
});

test('API возвращает привязки ретеста. Старые страницы и JSON восстанавливаются без записи в архив',async t=>{
  const root=temp(t), app=await local(t,root);
  const token=app.state.exchange(await pair(app));
  const headers={authorization:'Bearer '+token,'content-type':'application/json'};
  const input={task:901,branch:'develop',frontend:'web-1',backend:'service-2',
    checks:[{name:'Вход',cells:{mobile:{status:'fail',method:'e2e'}}}],
    issues:[{id:'B1',title:'Ошибка входа',steps:['Открыть форму'],environment:'Стенд 14',actual:'Сбой',
      systems:[{platform:'mobile',deviceType:'phone',browser:'Firefox',serial:'PRIVATE'}]}],
    retests:[{bug:'B1',platform:'mobile',systemIndex:0,status:'Заблокирован'}]};
  const publish=data=>fetch(app.origin+'/api/reports',{method:'POST',headers,body:JSON.stringify(data)});
  const bad=await publish({...input,retests:[{...input.retests[0],systemIndex:1}]});
  assert.equal(bad.status,422);
  assert.equal(app.store.list().length,0);
  const result=await publish(input);
  assert.equal(result.status,201);
  const {id}=await result.json();
  const api=server=>async part=>{
    const res=await fetch(server.origin+'/api/reports/'+id+'/'+part,{headers});
    assert.equal(res.status,200);
    return part.endsWith('.md')?res.text():res.json();
  };
  const check=async server=>{
    const get=api(server);
    const doc=await get('report.json');
    assert.deepEqual(doc.retests,input.retests);
    assert.deepEqual(await get('items/B1'),doc.items[0]);
    assert.deepEqual(doc.items[0].retests,input.retests);
    assert.doesNotMatch(JSON.stringify(doc),/PRIVATE/);
    assert.equal(doc.checks[0].cells.mobile.method,'e2e');
    assert.equal(doc.backend,input.backend);
    assert.match((await get('templates.json')).items[0].templates.all,/Открыть форму/);
    const entry=server.state.enter(server.state.ticket(user,id));
    const html=await (await fetch(server.origin+'/r/'+id+'/',{headers:{cookie:'qa='+entry.session}})).text();
    assert.match(html,/data-field="actual"/);
    assert.match(html,/data-copy data-environment="[^"]*Firefox/);
    assert.match(html,/class="run-card"/);
    assert.match(html,/class="result bug-verdict blocked"[^>]*>Заблокирован</);
    for(const page of [html,await get('report.md')]){
      for(const evidence of ['Открыть форму','Стенд 14','Firefox','Заблокирован','web-1','service-2','e2e'])assert(page.includes(evidence),evidence);
      assert.doesNotMatch(page,/PRIVATE|ПК/);
    }
  };
  await check(app);
  const {dir}=app.store.get(id);
  const save=(file,value)=>writeFileSync(join(dir,file),JSON.stringify(value));
  const read=file=>JSON.parse(readFileSync(join(dir,file),'utf8'));
  const meta=read('meta.json'),doc=read('report.json');
  writeFileSync(join(dir,'index.html'),'Legacy');
  for(const reportVersion of [4,3]){
    save('meta.json',{...meta,reportVersion});
    await check(await local(t,root));
    assert.equal(readFileSync(join(dir,'index.html'),'utf8'),'Legacy');
    assert.deepEqual(read('report.json'),doc);
  }
  delete meta.reportVersion;
  for(const field of ['branch','frontend','backend','retests'])delete doc[field];
  delete doc.checks[0].cells.mobile.method;
  delete doc.items[0].retests;
  doc.items[0].history=['mobile · Заблокирован'];
  save('meta.json',meta);
  save('report.json',doc);
  const reopened=await local(t,root);
  await check(reopened);
  assert.equal(readFileSync(join(dir,'index.html'),'utf8'),'Legacy');
  assert.deepEqual(read('report.json'),doc);
});

test('Один ретест на раздел багов, без ретеста в отчёте с одними вопросами',async t=>{
  const state = createState(temp(t),String(owner));
  await scheduler(state,fixture).add(owner,800);
  const db=store(state);
  const questions=[{to:'design',text:'Цвет?'},{to:'developer',text:'Лимит?'}];
  const html = id=>readFileSync(join(db.get(id).dir,'index.html'),'utf8');
  const empty=await db.save(user,key,{...report,issues:[],questions});
  assert.doesNotMatch(html(empty),/data-retest|Сгенерировать ретест/);
  assert.equal(html(empty).match(/data-copy/g).length,2);
  const issue = {...report.issues[0],systems:[{platform:'mobile',deviceType:'phone',os:'Android'}]};
  const id=await db.save(user,key+'-two',{...report,issues:[issue,issue],questions});
  assert.equal(html(id).match(/data-retest/g).length,1);
  assert.equal(html(id).match(/data-copy/g).length,4);
  assert.match(html(id),/Баги<small>2<\/small><\/h2>\s*<button [^>]*data-retest/);
  const data=JSON.parse(readFileSync(join(db.get(id).dir,'report.json'),'utf8'));
  assert.deepEqual(data.items[0].platforms,['mobile']);
  await assert.rejects(db.save(user,key+'-bad',{...report,issues:[{...issue,systems:[{platform:'Android 14'}]}]}),{status:422});
});

test('Клиент QA Kit передаёт JSON и бинарные вложения. Сервер отдаёт квитанцию и точные байты', async t=>{
  const app = await local(t);
  const config = temp(t);
  async function kit(args,input='') {
    const child = spawn(process.execPath,['scripts/kit.js',...args],{
      env:{...process.env,QA_KIT_ORIGIN:app.origin,QA_KIT_CONFIG:config},windowsHide:true,
    });
    let stdout='',stderr='';
    child.stdout.on('data',b=>stdout+=b);
    child.stderr.on('data',b=>stderr+=b);
    child.stdin.end(input);
    const [status]=await once(child,'close');
    assert.equal(status,0,stderr);
    return stdout.trim();
  }
  const code = await pair(app);
  assert.match(await kit(['pair'],code+'\n'),/подключён/);
  const data = readFileSync('src/demo/report.json');
  const args = ['send','-','--media','src/demo','--key',key];
  const receipt = await kit(args,data);
  const {id} = JSON.parse(receipt);
  assert.match(id,/^[a-f0-9]{32}$/);
  assert.equal(await kit(args,data),receipt);
  assert.equal(await kit(['receipt',key]),receipt);
  assert.equal(app.store.list().length,1);
  const item = JSON.parse(await kit(['get',id,'B-01']));
  assert.equal(item.systems[0].deviceType,'phone');
  assert.deepEqual(item.systems.map(s=>s.platform),['android']);
  assert.equal(item.systems[0].osVersion,'14');
  assert.equal(item.attachments[0].mime,'image/png');
  const target = join(config,'download.png');
  await kit(['media',id,item.attachments[0].name,target]);
  assert.deepEqual(readFileSync(target),readFileSync('src/demo/inbox.png'));
  const token = app.state.exchange(app.state.pair(owner,owner));
  const base = app.origin+'/api/reports/'+id;
  const headers = {authorization:'Bearer '+token};
  const bug = await (await fetch(base+'/items/B-02',{headers})).json();
  assert.equal(bug.systems[0].platform,'pc');
  assert.equal(bug.systems[0].browser,'Chrome');
  assert.deepEqual(bug.systems[0].viewport,{width:1440,height:900});
  const url = base+'/media/'+bug.attachments[0].name;
  assert.equal((await fetch(url)).status,401);
  const video = await fetch(url,{headers:{...headers,range:'bytes=0-31'}});
  assert.equal(video.status,206);
  assert.deepEqual(Buffer.from(await video.arrayBuffer()),readFileSync('src/demo/invite.webm').subarray(0,32));
});
