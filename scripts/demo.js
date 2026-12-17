import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startService } from '../src/service.js';
import { handle } from '../src/menu.js';
import { fixture, owner } from '../demo/fixture.js';

const origin = 'http://127.0.0.1:' + (process.env.DEMO_PORT ?? 18980);
const dir = mkdtempSync(join(tmpdir(),'qa-bot-demo-'));
const app = await startService({ QA_OWNER_ID:owner, QA_ORIGIN:origin, QA_DATA:dir }, fixture);
try {
  const messages = [];
  const send = async (method, params) => messages.push(params);
  const message = text => handle({message:{chat:{type:'private',id:owner},from:{id:owner},text}}, send, app);
  await message('/add 800');
  await app.manual;
  await message('/pair');
  const code = messages.at(-1).reply_markup.inline_keyboard[0][0].copy_text.text;
  const api = async (path,body,headers) => {
    const response = await fetch(origin + '/api/' + path,{method:'POST',headers,body});
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    return data;
  };
  const {token} = await api('pair',JSON.stringify({code}),{'Content-Type':'application/json'});
  const form = new FormData();
  form.append('report',readFileSync(new URL('../demo/report.json', import.meta.url),'utf8'));
  form.append('file',new Blob([readFileSync(new URL('../demo/inbox.png',import.meta.url))]),'inbox.png');
  form.append('file',new Blob([readFileSync(new URL('../demo/invite.webm',import.meta.url))]),'invite.webm');
  const {id} = await api('reports',form,{Authorization:'Bearer '+token});
  app.demo = {user:owner,id};
  console.log('Учебный отчёт',origin+'/',id);
} catch (error) {
  app.close();
  throw error;
}
