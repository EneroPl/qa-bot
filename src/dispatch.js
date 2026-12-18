import { join } from 'node:path';
import { check, read, write } from './state.js';
import { snapshot, isClosed } from './planfix.js';
import { assignedRetest, sendMarkdown } from './retest.js';
import { accessLink } from './http.js';

const phase=status=>String(status).trim().replace(/\s+/g,' ').toLowerCase();
const ready=new Set(['на тест','в ретест']);
const devices={none:'Не указано',all:'Все',pc:'ПК',android:'Android',ios:'iOS'};
const environments={none:'Не указано',canary:'canary',stage:'stage',develop:'develop'};
const fields={device:['Устройство',devices],frontend:['Фронтенд',environments],backend:['Бэкенд',environments]};

function current(state) {
  const people=new Map(), events=new Map(), tasks=new Map(), known=new Set();
  for(const rid of state.releases()){
    const release=snapshot(state,rid);
    if(!release || isClosed(release.status)) continue;
    for(const task of release.tasks) {
      const previous=tasks.get(task.id);
      const updated=Math.max(Date.parse(release.updated),Date.parse(task.treeUpdated)||0);
      if(!previous || updated>previous.updated) tasks.set(task.id,{task,release,updated});
    }
  }
  for(const {task,release} of tasks.values()) {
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
      users.push({user,employee,name:active.people.get(employee),params:{}});
    }
    save({...data,users,seen:data.seen??[...active.events.keys()],known:data.known??[...active.known],
      pending:data.pending.filter(p=>p.user!==user && state.registered(p.user))});
  }
  function setting(user,field,value) {
    const link=profile(user);
    check(link && state.registered(user),'Сначала выбери исполнителя.',403);
    check(Object.hasOwn(fields,field) && Object.hasOwn(fields[field][1],value),'Неизвестная настройка.');
    const params={...link.params,[field]:value==='none'?undefined:value};
    save({...data,users:data.users.map(row=>row===link?{...link,params}:row)});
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
        const {file,report,matched}=assignedRetest(store,release,task,rows.map(r=>r.bug),profile(first.user).params);
        const sources=matched ? 'По отчёту QA — '+matched+' из '+rows.length : 'По описаниям из Planfix';
        const caption='Ретест · '+release.tag+' · №'+task.id+'\n'+task.name.slice(0,350)+
          '\nБагов для проверки — '+rows.length+' · '+sources;
        const links=[];
        if(report && app.origin.startsWith('https://')) links.push({text:'Открыть отчёт',url:accessLink(app,first.user,report)});
        if(app.planfixOrigin) links.push({text:'Задача в Planfix',url:app.planfixOrigin+'/task/'+task.id});
        const markup=links.length?{inline_keyboard:[links]}:undefined;
        await sendMarkdown(send,app,first.user,file,{caption,markup});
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
  return {profile,people,configure,setting,scan,start,flush};
}

const button=(text,arg)=>({text,callback_data:'v2:dispatch:'+arg});
const view=(text,rows)=>({text,reply_markup:{inline_keyboard:rows}});
export const dispatchButton=()=>button('Автоматический ретест','open');

export function dispatchMenu(dispatch,user,[action,option,value]) {
  if(action==='off') dispatch.configure(user,null);
  if(action==='enable') dispatch.configure(user,'user:'+option);
  if(action==='set') dispatch.setting(user,option,value);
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
    return view(people.length?'Выбери себя среди исполнителей тестовых подзадач.':
      'В активных релизах пока нет исполнителей. Дождись полной синхронизации или обнови релиз через /sync.',[...rows,back]);
  }
  if(action==='confirm') {
    const name=dispatch.people().get('user:'+option);
    check(name,'Обнови список сотрудников.');
    return view('Получать в этот чат файлы для '+name+' (user:'+option+')? Пришлю только новые переходы багов после подключения.',
      [[button('Это я, включить','enable:'+option)],back]);
  }
  if(action==='field' && Object.hasOwn(fields,option) && target) {
    const [title,choices]=fields[option];
    return view(title+' для автоматических ретестов',[
      ...Object.entries(choices).map(([key,name])=>[button(name,'set:'+option+':'+key)]),back]);
  }
  const info='Когда баг перейдёт в «На тест» или «В ретест», после синхронизации пришлю .md в этот чат. '+
    'Баги одной задачи объединю. Если связи с отчётом нет, возьму описание из Planfix.';
  if(!target) return view('Автоматический ретест выключен.\n\n'+info,[[button('Выбрать себя в Planfix','choose')]]);
  return view('Автоматический ретест включён · '+target.name+'\n\n'+info,[
    ...Object.entries(fields).map(([key,[title,choices]])=>[button(title+' · '+choices[target.params[key]??'none'],'field:'+key)]),
    [button('Сменить сотрудника','choose'),button('Выключить','off')]]);
}
