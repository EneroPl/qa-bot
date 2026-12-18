import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { startService } from '../src/service.js';
import { owner, fixture } from '../demo/fixture.js';

const root=mkdtempSync(join(tmpdir(),'qabot-proxy-'));
const hub=createServer((req,res)=>res.end('legacy'));
const origin='http://127.0.0.1:28980';
let app,proxy;
try {
  hub.listen(28982,'127.0.0.1');
  await once(hub,'listening');
  app=await startService({QA_ORIGIN:origin,QA_PORT:'28981',QA_OWNER_ID:owner,QA_DATA:root},fixture);
  await app.sync.add(owner,'800');
  const conf=readFileSync('deploy/qa-bot.nginx','utf8')
    .replace('include /opt/qa-hub/deploy/upstream.inc;', 'proxy_pass http://127.0.0.1:28982;')
    .replace('127.0.0.1:18981','127.0.0.1:28981').replace('!= 443','!= 28980')
    .replace('__Secure-qabot=', 'qa=');
  writeFileSync(join(root,'nginx.conf'),`
    error_log stderr;
    pid nginx.pid;
    events {}
    http {
      access_log off;
      client_body_temp_path body;
      proxy_temp_path proxy;
      fastcgi_temp_path fastcgi;
      uwsgi_temp_path uwsgi;
      scgi_temp_path scgi;
      server {
        listen 127.0.0.1:28980;
        ${conf}
        location / { proxy_pass http://127.0.0.1:28982; }
      }
    }`);
  const args=['-p',root+'/', '-c','nginx.conf','-e','stderr'];
  execFileSync('nginx',[...args,'-t']);
  proxy=spawn('nginx',[...args,'-g','daemon off;'],{stdio:'inherit'});
  const call=(path,opts)=>fetch(origin+path,{...opts,redirect:'error',signal:AbortSignal.timeout(4000)});
  for(let n=0;n<40;n++){
    try { if ((await call('/qa-bot/healthz')).ok) break; } catch {}
    await wait(50);
  }
  assert.equal((await (await call('/qa-bot/healthz')).json()).service,'qa-bot');
  for (const path of ['/','/healthz','/api/reports','/api/releases','/api/reports/123.md','/api/reports/inbox','/api/releases/800/scope']){
    assert.equal(await (await call(path)).text(),'legacy',path);
  }
  const send=(path,data,headers)=>call(path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
  const {token}=await (await send('/api/pair',{code:app.state.pair(owner,owner)})).json();
  const auth={authorization:'Bearer '+token};
  const queue='/api/requests/unreported';
  const [{bug,revision}]=(await (await call(queue+'?limit=1',{headers:auth})).json()).items;
  assert.equal(bug,'904');
  assert.equal((await send(queue+'?task=902',{bug,revision,summary:'Example'},auth)).status,409);
  assert.equal((await (await send(queue+'?task=901',{bug,revision,summary:'Example'},auth)).json()).id,revision);
  assert.equal((await (await call(queue+'?limit=5&bug=904',{headers:auth})).json()).existing[0].id,revision);
  assert.equal((await (await call('/api/releases',{headers:auth})).json())[0].id,'800');
  assert.equal((await call('/api/reports',{headers:{authorization:'Bearer qa_bad'}})).status,401);
  const key='check-report-0001';
  const report={task:'901',checks:[{name:'Example',cells:{pc:'pass'}}]};
  const result=await send('/api/reports',report,{...auth,'idempotency-key':key});
  assert.equal(result.status,201);
  const {id}=await result.json();
  assert.equal((await (await call('/api/requests/'+key,{headers:auth})).json()).id,id);
  const {url}=await (await send('/api/reports/'+id+'/open',{},auth)).json();
  const entry=await send('/api/session',{ticket:new URL(url).hash.slice(1)},{origin});
  const {path}=await entry.json();
  const cookie='__Host-ygqa=example; '+entry.headers.get('set-cookie').split(';')[0]+'; other=1';
  assert.equal((await call(path)).status,401);
  assert.match(await (await call(path,{headers:{cookie}})).text(),/<!doctype html>/i);
  assert.equal((await call(path+'report.md',{headers:{cookie}})).status,200);
  const statsEntry=await send('/api/session',{ticket:app.state.statsTicket(owner,'800')},{origin});
  const statsPath=(await statsEntry.json()).path.split('?')[0];
  const statsCookie=statsEntry.headers.get('set-cookie').split(';')[0];
  const headers={cookie:statsCookie+'; '+cookie};
  assert.equal((await call(statsPath+'data',{headers:{cookie}})).status,401);
  assert.equal((await call(path,{headers:{cookie:statsCookie}})).status,401);
  for(const asset of ['','stats-model.js','stats.js','stats.css']){
    assert.equal((await call(statsPath+asset,{headers})).status,200,asset);
  }
  const stats=await (await call(statsPath+'data',{headers})).json();
  assert.equal(stats.releases[0].bugs.length,1);
  assert.deepEqual(await (await call('/api/releases?view=stats',{headers:auth})).json(),stats);
  console.log('QA Bot proxy, pairing, report submission, receipt, isolated stats, session and legacy routes OK');
} finally {
  if (proxy && proxy.exitCode===null) {
    const ended=once(proxy,'exit');
    proxy.kill();
    await ended;
  }
  app?.close();
  hub.close();
  hub.closeAllConnections();
  rmSync(root,{recursive:true,force:true});
}
