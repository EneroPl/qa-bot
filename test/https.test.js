import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createState } from '../src/state.js';
import { httpServer } from '../src/http.js';

test('Публичная проверка QA Bot, привязка и доступ на общем HTTPS-хосте',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'qa-api-test-'));
  const state=createState(folder,'1');
  const app={origin:'https://qa.example.org',state,store:{list:()=>[]},revision:'a'.repeat(40)};
  const server=httpServer(app).listen(0,'127.0.0.1');
  t.after(()=>{server.close();server.closeAllConnections();rmSync(folder,{recursive:true,force:true});});
  await once(server,'listening');
  const request=(path,body,headers={})=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path,method:body?'POST':'GET',
      headers:{host:'qa.example.org','content-type':'application/json',...headers}},res=>{
        let data='';
        res.setEncoding('utf8').on('data',c=>data+=c);
        res.on('end',()=>resolve({code:res.statusCode,body:JSON.parse(data),headers:res.headers}));
      });
    req.on('error',reject);
    req.end(body&&JSON.stringify(body));
  });
  assert.deepEqual((await request('/qa-bot/healthz')).body,{ok:true,service:'qa-bot',revision:app.revision});
  for(const [lastPoll,ready] of [[0,false],[Date.now(),true],[Date.now()-95000,false]]){
    app.lastPoll=lastPoll;
    assert.equal((await request('/qa-bot/healthz')).body.telegram,ready);
  }
  assert.equal((await request('/qa-bot/healthz',null,{host:'untrusted.invalid'})).code,403);
  const code=state.pair(123,123);
  assert.equal((await request('/api/pair',{code},{origin:'https://untrusted.invalid'})).code,403);
  const token=(await request('/api/pair',{code})).body.token;
  for(const path of ['/api/releases','/api/reports']){
    assert.equal((await request(path,null,{cookie:'__Host-ygqa=sample'})).code,401);
    assert.equal((await request(path,null,{authorization:'Bearer '+token})).code,200);
  }
  const ticket=state.ticket(123,'b'.repeat(32));
  const session=await request('/api/session',{ticket},{origin:app.origin});
  assert.equal(session.code,200);
  assert.match(session.headers['set-cookie'][0],/^__Secure-qabot=[\w-]{32}; Path=\/r\/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure$/);
});
