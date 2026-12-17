import { readFile, writeFile, lstat, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { text as readInput } from 'node:stream/consumers';
import { check, digest, Problem } from '../src/state.js';

const [action,arg,...extra] = process.argv.slice(2);
const origin = process.env.QA_KIT_ORIGIN || 'http://127.0.0.1:18981';
const home = process.env.QA_KIT_CONFIG || join(homedir(), '.config', 'yg-qa-bot');
const windows = process.platform === 'win32';
const vault = join(home,digest(origin || '').slice(0,24)+(windows ? '.dpapi' : '.key'));
const idPattern = /^[a-f0-9]{32}$/;

function protect(value,encode) {
  if (!windows) return value;
  const script = encode ?
    'ConvertFrom-SecureString (ConvertTo-SecureString -AsPlainText -Force ([Console]::In.ReadToEnd()))' :
    "[Net.NetworkCredential]::new('',(ConvertTo-SecureString -String ([Console]::In.ReadToEnd()))).Password";
  return execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; $env:PSModulePath=Join-Path $PSHOME 'Modules'; "+script],
    {input:value,windowsHide:true,encoding:'utf8',stdio:['pipe','pipe','ignore']}).trim();
}

let token;
async function api(path,options={}) {
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization','Bearer '+token);
  const response = await fetch(origin+'/api/'+path,{...options,headers,redirect:'error',signal:AbortSignal.timeout(90000)});
  if (!response.ok) {
    const data = await response.json().catch(()=>({}));
    throw new Problem(response.status, data.error || 'HTTP '+response.status);
  }
  return response;
}

async function open(id) {
  const { url } = await (await api('reports/'+id+'/open',{method:'POST'})).json();
  check(url.startsWith(origin+'/open#') && /^[\w-]{32}$/.test(new URL(url).hash.slice(1)), 'Неверная ссылка.');
  const helper = windows ? 'powershell.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = windows ? ['-NoProfile','-NonInteractive','-Command','Start-Process -FilePath $env:QA_OPEN_URL'] : [url];
  await new Promise((resolve,reject)=>{
    const child = spawn(helper,args,{stdio:'ignore',windowsHide:true,env:{...process.env,QA_OPEN_URL:url}});
    child.once('error',reject);
    child.once('exit',code=>code===0 ? resolve() : reject(Error()));
  });
}

async function send() {
  const json = arg && arg !== '-' ? await readFile(arg,'utf8') : await readInput(process.stdin);
  const facts = JSON.parse(json.replace(/^\uFEFF/,''));
  const option = key => extra.includes(key) ? extra[extra.indexOf(key)+1] : null;
  const folder = option('--media');
  const form = new FormData();
  form.append('report',JSON.stringify(facts));
  const hash = digest(JSON.stringify(facts));
  const ids = [hash];
  const names = new Set([...(facts.issues ?? []),...(facts.questions ?? [])].flatMap(it => it.attachments?.map(a=>a.file) ?? []));
  let size = 0;
  for (const name of [...names].sort()) {
    check(folder && /^[\w-][\w.-]{0,125}$/.test(name), 'Нужен --media с каталогом вложений.');
    const file = join(resolve(folder), name);
    const stat = await lstat(file);
    size += stat.size;
    check(stat.isFile() && stat.size <= 32*1024**2 && size < 64*1024**2, 'Проверь тип и размер файла.');
    const bytes = await readFile(file);
    ids.push(name, digest(bytes));
    form.append('file',new Blob([bytes]),name);
  }
  const key = option('--key') || digest(JSON.stringify(ids));
  check(/^[\w-]{12,100}$/.test(key),'Недопустимый ключ отправки.');
  let id;
  try {
    ({id} = await (await api('reports',{method:'POST',body:form,headers:{'Idempotency-Key':key}})).json());
  } catch (err) {
    if (err instanceof Problem && err.status < 500) throw err;
    try { ({id} = await (await api('requests/'+key)).json()); }
    catch { throw new Problem(503,'Подтверждение не получено. Проверь через receipt '+key); }
  }
  check(idPattern.test(id), 'Сервер не подтвердил сохранение.');
  console.log(JSON.stringify({id}));
  if (extra.includes('--open')) await open(id).catch(()=>console.error('Отчёт сохранён. Открой через open '+id));
}

async function main() {
  check(/^https:\/\/[a-z0-9.-]+(?::\d+)?$|^http:\/\/127\.0\.0\.1:\d+$/i.test(origin),'Укажи QA_KIT_ORIGIN.');
  if (action === 'pair') {
    const ui = createInterface({input:process.stdin,output:process.stderr});
    let code;
    try { code = (await ui.question('Одноразовый код из Telegram: ')).trim(); } finally { ui.close(); }
    check(/^[\w-]{32}$/.test(code),'Проверь одноразовый код.');
    const result = await (await api('pair',{method:'POST',body:JSON.stringify({code}),headers:{'Content-Type':'application/json'}})).json();
    check(/^qa_[\w-]{32}$/.test(result.token),'Неверный ответ сервера.');
    await mkdir(home,{recursive:true,mode:0o700});
    await writeFile(vault,protect(result.token,true),{mode:0o600});
    console.log('QA Kit подключён.');
    return;
  }
  token = protect(await readFile(vault,'utf8'),false);
  if (action === 'send') return send();
  if (['reports','releases'].includes(action)) return console.log(await (await api(action)).text());
  if (action === 'receipt') {
    check(/^[\w-]{12,100}$/.test(arg),'Проверь ключ.');
    return console.log(await (await api('requests/'+arg)).text());
  }
  check(idPattern.test(arg),'Укажи ID отчёта.');
  if (action === 'open') return open(arg);
  if (action === 'media') {
    const [name,target] = extra;
    check(/^[a-f0-9]{64}\.(png|jpg|gif|webp|mp4|webm)$/.test(name) && target,'Укажи имя материала и путь сохранения.');
    const result = await api('reports/'+arg+'/media/'+name);
    const bytes = Buffer.from(await result.arrayBuffer());
    check(digest(bytes) === name.split('.')[0], 'Не совпала контрольная сумма.');
    await writeFile(target,bytes,{flag:'wx',mode:0o600});
    return;
  }
  check(action === 'get' && (!extra.length || /^[\w-][\w.-]{0,79}$/.test(extra[0])), 'Проверь команду get.');
  const suffix = extra.length ? '/items/'+extra[0] : '/report.md';
  console.log(await (await api('reports/'+arg+suffix)).text());
}

main().catch(e=>{
  console.error(e instanceof Problem ? e.message : e.code === 'ENOENT' ?
    'Отсутствует файл или привязка к этому серверу.' : 'Проверь входные данные и соединение.');
  process.exitCode = 1;
});
