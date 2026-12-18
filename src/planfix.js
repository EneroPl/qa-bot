import https from 'node:https';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { check, number, read, write } from './state.js';

const field = 153044;
const bug = /^\[?\s*(?:bug|баг|дефект)(?=[\s:._\]-]|$)/i;
const test = /^\[?\s*(?:тест(?:ирование|ы)?|ретест|qa|test(?:ing)?|retest)(?=[\s:._\]-]|$)/i;
export const isClosed = status => /^(?:в архиве|архив(?:ная|ный)?|archived?|(?:заверш[её]н|выполнен)(?:а|о|ы|ный|ная|ное)?|finished|completed|done)$/i
  .test(String(status).trim().replace(/\s+/g,' '));
const interval = 15 * 60_000;
const label = v => {
  check(typeof v === 'string' && v.trim(), 'Неполный снимок Planfix.', 502);
  return v.trim().slice(0, 600);
};
export const snapshot = (state, id) => read(join(state.root, number(id), 'release.json'), null);

// A task can appear in several snapshots during a move between releases.
export function activeTasks(state) {
  const tasks=new Map();
  for(const rid of state.releases()) {
    const release=snapshot(state,rid);
    if(!release || isClosed(release.status)) continue;
    for(const task of release.tasks) {
      const previous=tasks.get(task.id);
      const updated=Math.max(Date.parse(release.updated),Date.parse(task.treeUpdated)||0);
      if(!previous || updated>previous.updated) tasks.set(task.id,{task,release,updated});
    }
  }
  return tasks;
}

// A bug may be assigned to a developer. Only the direct QA task identifies the tester.
function tester(group) {
  if (!Array.isArray(group?.users) || group.users.length!==1) return;
  for (const [key,value] of Object.entries(group)) {
    if (key!=='users' && (Array.isArray(value) ? value.length : value)) return;
  }
  const person=group.users[0];
  const id=person?.id ?? person;
  if (typeof id!=='string' || !/^user:[1-9]\d{0,14}$/.test(id)) return;
  const name=typeof person.name==='string' ? person.name.replace(/\s+/g,' ').trim().slice(0,100) : '';
  return {id,name};
}

export function branches(root, rows, tag) {
  const children = new Map(), seen = new Set([String(root)]);
  for (const row of rows) {
    const id = number(row.id), parent = number(row.parent?.id ?? row.parent);
    check(!seen.has(id), 'Повтор в дереве Planfix.', 502);
    seen.add(id);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({
      id, parent, name: label(row.name), status: label(row.status?.name),
      ...(parent===String(root) && {tester:tester(row.assignees)}),
      ...(bug.test(row.name) && { description: String(row.description ?? '').replace(/<(br|p|li|div)\b[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '').trim().slice(0, 16000) }),
    });
  }
  const tests = [], bugs = [];
  let visited = 1;
  for (const child of children.get(String(root)) ?? []) {
    visited++;
    const nested = [...(children.get(child.id) ?? [])];
    for (const node of nested) nested.push(...(children.get(node.id) ?? []));
    visited += nested.length;
    const found = nested.filter(n => bug.test(n.name));
    if (bug.test(child.name)) {
      // Direct bugs have no QA assignee. Never notify their developer as a tester.
      const {tester:ignored,...direct}=child;
      bugs.push(direct,...found);
      continue;
    }
    const named = test.test(child.name) || child.name.match(/^\d+(?=[\s:]|$)/)?.[0] === tag.split('.')[1];
    if (named || found.length) {
      tests.push({ ...child, detectedBy: named ? 'name' : 'bugs' });
      bugs.push(...found.map(b => ({ ...b, test: child.id })));
    }
  }
  check(visited === seen.size, 'В дереве есть неподтверждённые связи.', 502);
  return { tests, bugs };
}

export function planfixClient({ QA_PLANFIX_ORIGIN, QA_PLANFIX_TOKEN, QA_PLANFIX_SOCKET }) {
  check(/^https:\/\/[a-z0-9-]+\.planfix\.(ru|com)\/?$/i.test(QA_PLANFIX_ORIGIN) && QA_PLANFIX_TOKEN,
    'Нужны QA_PLANFIX_ORIGIN и QA_PLANFIX_TOKEN.', 503);
  const hostname = new URL(QA_PLANFIX_ORIGIN).hostname;
  let next = 0;
  return async (id, offset, taskOnly=false) => {
    await wait(Math.max(0, next - Date.now()));
    next = Date.now() + 1100;
    const tree = offset !== undefined;
    const body = tree ? JSON.stringify({
      fields: 'id,name,parent,status,description,assignees', offset, pageSize: 100,
      filters: [{ type: 307, operator: 'equal', value: Number(number(id)) }],
    }) : undefined;
    // Only these two read operations. No redirects or user-provided API paths.
    const response = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname, servername: hostname, socketPath: QA_PLANFIX_SOCKET || undefined,
        method: tree ? 'POST' : 'GET',
        path: tree ? '/rest/task/list' : '/rest/task/' + number(id) + '?fields=id,name,status' + (taskOnly?'':','+field),
        headers: { Authorization: 'Bearer ' + QA_PLANFIX_TOKEN, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20000),
      }, resolve);
      req.on('error', reject);
      req.end(body);
    });
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      check(size <= 4 * 1024 * 1024, 'Слишком большой ответ Planfix.', 502);
      chunks.push(chunk);
    }
    check(response.statusCode !== 429 && !(Number(response.headers['x-ratelimit-remaining']) <= 250),
      'Квота Planfix на исходе.', 429);
    if([408,500,502,503,504].includes(response.statusCode)) {
      throw Object.assign(new Error('Временная ошибка Planfix.'),{code:'PLANFIX_TRANSIENT'});
    }
    check(response.statusCode === 200, 'Planfix HTTP ' + response.statusCode, 502);
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    check(result.result === 'success', 'Planfix не подтвердил запрос.', 502);
    return tree ? result.tasks : result.task;
  };
}

async function descendants(id,request) {
  const rows=[];
  for (;;) {
    const page = await request(id,rows.length);
    check(Array.isArray(page) && page.length <= 100 && rows.length < 5000, 'Неполное дерево задач.', 502);
    rows.push(...page);
    if (page.length < 100) return rows;
  }
}

export function trackedTasks(state) {
  const tasks=new Map();
  for(const rid of state.releases().reverse()) {
    const release=snapshot(state,rid);
    for(const task of release?.tasks??[]) {
      if(!tasks.has(task.id)) tasks.set(task.id,{id:task.id,name:task.name,tags:[]});
      tasks.get(task.id).tags.push(release.tag);
    }
  }
  return [...tasks.values()];
}

const transient=new Set(['PLANFIX_TRANSIENT','ABORT_ERR','ECONNRESET','ETIMEDOUT','EPIPE',
  'ECONNREFUSED','EAI_AGAIN','ERR_STREAM_PREMATURE_CLOSE']);

export async function pull(id, fetchPage) {
  const start=performance.now();
  let requests=0;
  const request=async(...args)=>{
    requests++;
    try { return await fetchPage(...args); }
    catch(error) {
      // Read-only page, same offset. Do not retry authorization, quota or validation failures.
      if(!transient.has(error.code)) throw error;
      await wait(1200);
      requests++;
      return fetchPage(...args);
    }
  };
  const release = await request(id);
  check(number(release?.id) === id, 'Не совпал ID релиза.', 502);
  const tag = label(release.name).match(/^(?:релиз|release)?\s*v?\s*(\d{1,6}(?:\.\d{1,6}){1,3}(?:[-+][\w.-]{1,32})?)(?:(?:\s*,\s*|\s+)на\s+проде\s+с\s+\d{1,2}[./-]\d{1,2}[./-]\d{4}(?:\s+(?:в\s+)?\d{1,2}:\d{2}(?::\d{2})?)?)?$/i);
  const members = release.customFieldData?.find(f => f.field?.id === field);
  check(tag && members?.field?.type === 17 && Array.isArray(members.value),
    'Нет версии или списка задач в поле 153044.', 502);
  const result = { id, tag: 'v' + tag[1], status: label(release.status?.name), tasks: [] };
  const seen = new Set([id]);
  for (const member of members.value) {
    const task = number(member.id);
    check(!seen.has(task), 'Повтор задачи в составе релиза.', 502);
    seen.add(task);
    const rows = await descendants(task,request);
    result.tasks.push({ id: task, name: label(member.name), ...branches(task, rows, result.tag) });
  }
  return { ...result, schema:2, updated: new Date().toISOString(), requests, durationMs: Math.round(performance.now()-start) };
}

function persist(state,release) {
  const root = join(state.root,release.id);
  mkdirSync(root, {recursive:true});
  for (const task of release.tasks) {
    const path = join(root,task.id);
    mkdirSync(task.bugs.length ? join(path,'qa') : path, {recursive:true});
  }
  write(join(root,'release.json'),release);
}

export function scheduler(state, request, clock=Date.now, changed=()=>{}) {
  const jobs = new Map();
  const retryAfter = new Map();
  const failures = new Map();
  let tail = Promise.resolve();
  function enqueue(key, work) {
    if (jobs.has(key)) return jobs.get(key);
    const job = tail.then(work).finally(()=>jobs.delete(key));
    tail = job.catch(()=>{});
    jobs.set(key,job);
    return job;
  }
  function add(user, value) {
    check(state.isOwner(user),'Релизами управляет владелец.',403);
    const id = number(value);
    return enqueue('add:'+id,async ()=>{
      if (state.releases().includes(id) && snapshot(state,id)) return snapshot(state,id);
      const release = await pull(id,request);
      persist(state,release);
      state.track(user,id,true);
      changed();
      return release;
    });
  }
  async function refresh(id, batch=false) {
    check(state.releases().includes(id),'Релиз не добавлен.',404);
    let release;
    try { release=await pull(id,request); }
    catch (error) {
      const reason=error.status===429?'quota':transient.has(error.code)?'transport':'response';
      failures.set(id,{reason,at:new Date(clock()).toISOString()});
      throw error;
    }
    check(state.releases().includes(id),'Релиз снят с обновления.',404);
    // The release field supplies member names, but not their individual statuses.
    const previous=new Map(snapshot(state,id)?.tasks.map(t=>[t.id,t]));
    for(const task of release.tasks) {
      const saved=previous.get(task.id);
      if(saved?.updated) Object.assign(task,{status:saved.status,updated:saved.updated});
    }
    persist(state,release);
    failures.delete(id);
    if(!batch) changed();
    retryAfter.delete(id);
    return release;
  }
  function refreshOne(user,value) {
    check(state.registered(user),'Подключи QA Kit через /start.',403);
    const id = number(value);
    return enqueue('manual:'+id,()=>refresh(id));
  }
  function refreshTask(user,value,tree=false) {
    check(state.registered(user),'Подключи QA Kit через /start.',403);
    const id=number(value);
    return enqueue('task:'+id+':'+tree,async()=>{
      const releases=state.releases().map(rid=>snapshot(state,rid))
        .filter(r=>r?.tasks.some(t=>t.id===id));
      check(releases.length,'Задача не найдена среди загруженных релизов.',404);
      const item=await request(id,undefined,true);
      check(number(item?.id)===id,'Не совпал номер задачи.',502);
      const info={id,name:label(item.name),status:label(item.status?.name),updated:new Date().toISOString()};
      const rows=tree ? await descendants(id,request) : null;
      for(const release of releases) {
        const task=release.tasks.find(t=>t.id===id);
        Object.assign(task,info,tree ? {...branches(id,rows,release.tag),treeUpdated:info.updated} : {});
      }
      for(const release of releases) {
        if(state.releases().includes(release.id)) persist(state,release);
      }
      if(tree) changed();
      return info;
    });
  }
  let quotaPause = 0;
  function due(id) {
    const data = snapshot(state,id);
    if (isClosed(data?.status)) return Infinity;
    // Upgrade old active snapshots once, including assignees needed by the dispatcher.
    const next=data?.schema===2 ? (Date.parse(data.updated)||0)+interval : 0;
    return Math.max(next,retryAfter.get(id)||0,quotaPause);
  }
  function runScheduled() {
    return enqueue('auto',async()=>{
      const summary=[];
      for (const id of state.releases()) {
        if (due(id)>clock()) continue;
        try {
          const release = await refresh(id,true);
          summary.push({id,count:release.tasks.length});
        } catch (error) {
          summary.push({id,error:error.status||502});
          retryAfter.set(id,clock()+interval);
          if (error.status===429) {
            quotaPause=clock()+interval;
            break;
          }
        }
      }
      if(summary.some(row=>!row.error)) changed();
      return summary;
    });
  }
  function start() {
    let timer,stopped=false;
    const tick = async () => {
      let delay=interval;
      try {
        const result=await runScheduled();
        if (result.length) console.log('Planfix',result);
        for (const id of state.releases()) delay=Math.min(delay,due(id)-clock());
      } catch { console.error('Не удалось обновить релизы.'); }
      if (!stopped) timer=setTimeout(tick,Math.max(delay,1000));
    };
    void tick();
    return ()=>{stopped=true;clearTimeout(timer);};
  }
  return { runScheduled, refreshOne, refreshTask, start, add, failure:id=>failures.get(id) };
}
