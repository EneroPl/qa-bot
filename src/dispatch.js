import { join } from 'node:path';
import { check, read, write } from './state.js';
import { activeTasks } from './planfix.js';
import { assignedRetest, documentCaption, sendMarkdown } from './retest.js';
import { accessLink } from './http.js';
import { html } from './telegram.js';

const phase=status=>String(status).trim().replace(/\s+/g,' ').toLowerCase();
const ready=new Set(['на тест','в ретест']);

export function reportButtons(app,user,ids) {
  // Large groups still have all report IDs in the document.
  const rows=[];
  for(const id of ids.slice(0,20)) {
    const {planfixId}=app.store.get(id).meta;
    const text=planfixId ? 'Баг №'+planfixId : 'Открыть отчёт';
    const url=accessLink(app,user,id);
    if(!rows.length || rows.at(-1).length===2) rows.push([]);
    rows.at(-1).push(app.origin.startsWith('https://') ? {text,url} : {text,copy_text:{text:url}});
  }
  return rows;
}

function current(state) {
  const people=new Map(), events=new Map(), known=new Set();
  for(const {task,release} of activeTasks(state).values()) {
    for(const test of task.tests) {
      if(test.tester) people.set(test.tester.id,test.tester.name || test.tester.id);
    }
    for(const bug of task.bugs) {
      known.add(task.id+'/'+bug.id);
      const status=phase(bug.status);
      if(!ready.has(status)) continue;
      const employee=task.tests.find(test=>test.id===bug.test)?.tester?.id;
      // A change of assignee, release or title alone is not a new status transition.
      events.set(task.id+'/'+bug.id+'/'+status,{task,release,bug,employee});
    }
  }
  return {events,people,known};
}

export function dispatcher(app,clock=Date.now) {
  const {state,store}=app;
  const path=join(state.root,'dispatch.json');
  let data=read(path,{users:[],seen:null,pending:[]});
  // The startup scan persists the migration without resetting subscriptions or pending deliveries.
  for(const link of data.users) delete link.params;
  let timer,call,running;
  const save=next=>{write(path,next);data=next;};
  const profile=user=>data.users.find(row=>row.user===user);
  const people=()=>current(state).people;
  function configure(user,employee) {
    check(state.registered(user),'Подключи QA Kit.',403);
    const users=data.users.filter(row=>row.user!==user && state.registered(row.user));
    const active=current(state);
    if(employee) {
      check(active.people.has(employee),'Исполнитель больше не назначен на тестирование.');
      check(!users.some(u=>u.employee===employee),
        'Этот сотрудник уже подключён к другому аккаунту Telegram.');
      if(profile(user)?.employee===employee) return;
      users.push({user,employee,name:active.people.get(employee)});
    }
    save({...data,users,seen:data.seen??[...active.events.keys()],known:data.known??[...active.known],
      pending:data.pending.filter(p=>p.user!==user && state.registered(p.user))});
  }
  function valid(p,events) {
    const entry=events.get(p.key);
    return entry && entry.release.id===p.rid && entry.employee===p.employee &&
      profile(p.user)?.employee===p.employee && state.registered(p.user);
  }
  function scan() {
    const {events,known}=current(state);
    const seen=new Set(data.seen??events.keys());
    const previous=new Set(data.known);
    const pending=data.pending.filter(p=>valid(p,events));
    for(const [key,{task,release,employee,bug}] of events) {
      // The first import establishes a baseline. Only observed changes trigger delivery.
      if(!employee || seen.has(key) || !previous.has(task.id+'/'+bug.id)) continue;
      const link=data.users.find(u=>u.employee===employee && state.registered(u.user));
      if(link) pending.push({key,user:link.user,employee,rid:release.id,task:task.id,attempts:0,due:clock()});
    }
    save({...data,known:[...known],seen:[...events.keys()],pending});
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if(!call || running || !data.pending.length) return;
    const due=Math.min(...data.pending.map(p=>p.due));
    timer=setTimeout(()=>void flush(call).catch(()=>console.error('Ошибка очереди ретестов.')),
      Math.max(1000,due-clock()));
    timer.unref();
  }
  async function deliver(send) {
    const now=clock();
    const first=data.pending.find(p=>p.due<=now);
    if(!first) return;
    const batch=data.pending.filter(p=>p.user===first.user && p.task===first.task && p.due<=now);
    const {events}=current(state);
    const rows=batch.filter(p=>valid(p,events)).map(p=>events.get(p.key));
    let retry=0;
    if(rows.length) {
      try {
        const {task,release}=rows[0];
        const {file,reports,matched}=assignedRetest(store,release,task,rows.map(r=>r.bug));
        const sources=matched ? 'По отчёту QA — '+matched+' из '+rows.length : 'По описаниям из Planfix';
        const info=documentCaption(app,{task:task.id,title:task.name,tag:release.tag,bugs:rows.length});
        info.caption+='\n\n'+sources;
        const links=app.origin.startsWith('https://') ? reportButtons(app,first.user,reports) : [];
        if(app.planfixOrigin) {
          if(!links.length || links.at(-1).length===2) links.push([]);
          links.at(-1).push({text:'Задача в Planfix',url:app.planfixOrigin+'/task/'+task.id});
        }
        const markup=links.length?{inline_keyboard:links}:undefined;
        await sendMarkdown(send,app,first.user,file,{...info,markup});
      } catch(e) {
        if(![400,403].includes(e.code) && first.attempts<5) {
          retry=clock()+Math.max(15000*2**first.attempts,(e.retryAfter||0)*1000);
        }
        console.warn('Отправка ретеста не удалась.',e.code??'network',retry?'retry':'stopped');
      }
    }
    // A synchronization or an opt-out can occur during the Telegram request.
    save({...data,pending:data.pending.flatMap(p=>!batch.includes(p)?[p]:
      retry?[{...p,due:retry,attempts:p.attempts+1}]:[])});
  }
  function flush(send) {
    if(!running) running=deliver(send).finally(()=>{running=null;schedule();});
    return running;
  }
  function start(send) {
    call=send;
    scan();
    return ()=>{clearTimeout(timer);call=null;};
  }
  return {profile,people,configure,scan,start,flush};
}

const button=(text,arg)=>({text,callback_data:'v2:dispatch:'+arg});
const view=(message,rows)=>({...message,reply_markup:{inline_keyboard:rows}});
export const dispatchButton=()=>button('Автоматический ретест','open');

export function dispatchMenu(dispatch,user,[action,option]) {
  if(action==='off') dispatch.configure(user,null);
  if(action==='enable') dispatch.configure(user,'user:'+option);
  const target=dispatch.profile(user);
  const back=[button('‹ Назад','home')];
  if(action==='choose') {
    const people=[...dispatch.people()].sort((a,b)=>a[1].localeCompare(b[1],'ru'));
    const page=Math.min(Math.max(0,Number(option)||0),Math.max(0,Math.ceil(people.length/8)-1));
    const rows=people.slice(page*8,page*8+8).map(([id,name])=>
      [button(name.slice(0,40)+' · '+id,'confirm:'+id.slice(5))]);
    const nav=[];
    if(page) nav.push(button('‹','choose:'+(page-1)));
    if((page+1)*8<people.length) nav.push(button('›','choose:'+(page+1)));
    if(nav.length) rows.push(nav);
    return view(people.length?html`<b>Кто ты в Planfix?</b>
Выбери себя в списке исполнителей тестовых подзадач.`:
      html`<b>Список исполнителей пуст</b>
Дождись синхронизации активных релизов или обнови релиз через /sync.`,[...rows,back]);
  }
  if(action==='confirm') {
    const name=dispatch.people().get('user:'+option);
    check(name,'Обнови список сотрудников.');
    return view(html`<b>${name}</b> · <code>user:${option}</code>

Присылать сюда файлы для ретеста? Учту только новые переходы багов в «На тест» или «В ретест».`,
      [[button('Это я, включить','enable:'+option)],back]);
  }
  if(!target) return view(html`<b>Автоматический ретест выключен</b>

Если баг перейдёт в «На тест» или «В ретест», пришлю сюда файл .md после ближайшей синхронизации.`,
    [[button('Выбрать себя в Planfix','choose')]]);
  return view(html`<b>Автоматический ретест включён</b>
Исполнитель в Planfix · ${target.name}`,[
    [button('Сменить сотрудника','choose'),button('Выключить','off')]]);
}
