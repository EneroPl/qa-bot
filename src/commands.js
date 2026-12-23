import { number, check, Problem } from './state.js';
import { commandNames } from './catalog.js';
import { snapshot, trackedTasks } from './planfix.js';
import { byTask, candidates, documentCaption, options, retest, sendMarkdown, usage } from './retest.js';
import { dispatchButton, dispatchMenu, reportButtons } from './dispatch.js';
import { html } from './telegram.js';
import { statsMessage } from './stats.js';
import { testCasesFile } from './test-cases.js';

const button=(text,key)=>({text,callback_data:'v2:'+key});
const copy=(text,value)=>({text,copy_text:{text:value}});
const keyboard=rows=>({reply_markup:{inline_keyboard:rows}});
const clip=s=>[...s.replace(/\s+/g,' ')].slice(0,48).join('');
const locked=html`<b>Сначала подключи QA Kit</b>

Открой /start в личном чате с ботом и скопируй код.`;
const seconds=ms=>ms<50?'<0,1 с':(ms/1000).toFixed(1).replace('.',',')+' с';
const numbered=['sync','sync_task','retest'];

function picker(app,cmd,page=0) {
  const rows=[], size=7;
  let items,prompt;
  if(cmd==='sync') {
    items=app.state.releases().reverse().map(id=>{
      const r=snapshot(app.state,id);
      const failure=app.sync?.failure(id);
      const duration=failure?' · '+(failure.reason==='quota'?'Лимит Planfix':'Сбой обновления'):
        r?.durationMs!=null?' · '+seconds(r.durationMs):'';
      return {id,name:r ? r.tag+' · '+r.status+duration : 'Релиз'};
    });
    prompt=html`<b>Выбери релиз</b>
Обновлю его вместе с задачами и подзадачами.`;
  } else if(cmd==='sync_task') {
    items=trackedTasks(app.state);
    prompt=html`<b>Выбери задачу</b>
Подзадачи останутся без изменений.`;
  } else {
    items=candidates(app.store).map(r=>({id:r.task,name:r.title}));
    prompt=html`<b>Выбери задачу для ретеста</b>
В файл попадут все открытые баги задачи. Для одного бага укажи его номер в Planfix после /retest.

Пример с окружением
<code>${usage}</code>`;
  }
  if(!items.length) return {text:cmd==='retest'?'Пока нет отчётов с багами для ретеста.':
    cmd==='sync'?'Пока нет загруженных релизов.':'В загруженных релизах пока нет задач.'};
  const pos=Math.min(page,Math.floor((items.length-1)/size));
  for(const item of items.slice(pos*size,(pos+1)*size)){
    rows.push([button('№'+item.id+' · '+clip(item.name),cmd+':'+item.id)]);
  }
  const nav=[];
  if(pos) nav.push(button('‹ Назад','page:'+cmd+':'+(pos-1)));
  if((pos+1)*size<items.length) nav.push(button('Ещё ›','page:'+cmd+':'+(pos+1)));
  if(nav.length) rows.push(nav);
  return {...prompt,...keyboard(rows)};
}

async function refresh(app,user,cmd,id,send) {
  const {sync,state}=app;
  check(sync,'Planfix не подключён.');
  const release=cmd==='sync' && state.releases().includes(id);
  const task=!release && trackedTasks(state).some(t=>t.id===id);
  check(release || task || id!=='901','№901 — учебная задача. Попробуй /retest 901.');
  check(release || task || (cmd==='sync' && state.isOwner(user)),
    'Номер не найден в загруженных релизах.');
  check(!app.manual,'Обновление уже идёт. Попробуй после его завершения.');
  const label=release || !task ? 'релиз' : 'задачу';
  await send(html`Обновляю <b>${label} №${id}</b>…`);
  app.manual=(async()=>{
    if(task) {
      const row=await sync.refreshTask(user,id,cmd==='sync');
      return html`<b>${row.name}</b>
Задача №${row.id} · ${row.status}

${cmd==='sync_task'?'Задача обновлена без подзадач.':'Задача и подзадачи обновлены.'}`;
    }
    const row=release ? await sync.refreshOne(user,id) : await sync.add(user,id);
    return html`<b>Релиз ${row.tag} ${release?'обновлён':'добавлен'}</b>
№${row.id} · ${row.status}

Задач — ${row.tasks.length} · Запросов — ${row.requests}
Время обновления — ${seconds(row.durationMs)}`;
  })().catch(e=>({text:e instanceof Problem ? e.message : 'Проверка Planfix не удалась. Повтори позже.'}))
    .then(body=>state.registered(user) && send(body))
    .catch(()=>console.warn('Не удалось доставить результат обновления.'))
    .finally(()=>{app.manual=null;});
}

export async function command(update,call,app) {
  const q=update.callback_query;
  const msg=q?.message ?? update.message;
  const user=q?.from?.id ?? msg?.from?.id;
  if(!msg?.chat || !Number.isSafeInteger(user) || user<=0 || msg.from?.is_bot && !q) return;
  const {state,store}=app;
  const chat=msg.chat.id;
  const dm=msg.chat.type==='private' && user===chat;
  const send=body=>call('sendMessage',{chat_id:chat,link_preview_options:{is_disabled:true},...body});
  const paired=state.registered(user);
  const codeMessage=rotate=>{
    const code=state.pair(user,chat,rotate);
    const title=paired?'Подключение другого устройства':'Привет! Я QA Bot';
    const note=paired?'Текущее устройство отключится, когда QA Kit подтвердит новый код.':
      'Пока не подключишь QA Kit, доступна только команда /start.';
    return {...html`<b>${title}</b>
${note}

Вставь код в защищённое поле QA Kit.
<code>${code}</code>

Код одноразовый, без срока действия. Не пересылай его другим.`,
      ...keyboard([[copy('Скопировать код',code)],[button('Заменить код','rotate')]])};
  };
  try {
    let cmd,args;
    if(q) {
      const action=q.data??'';
      if(!dm || !action.startsWith('v2:')) {
        return call('answerCallbackQuery',{callback_query_id:q.id,text:'Открой /start в личном чате.'});
      }
      [,cmd,...args]=action.split(':');
      if(cmd==='rotate') {
        const notify=text=>call('answerCallbackQuery',{callback_query_id:q.id,text});
        if(!msg.message_id || msg.date===0) return notify('Открой /start ещё раз.');
        try {
          await call('editMessageText',{chat_id:chat,message_id:msg.message_id,...codeMessage(true)});
        } catch {
          return notify('Не удалось обновить сообщение. Открой /start ещё раз.');
        }
        return notify('Код обновлён');
      }
      await call('answerCallbackQuery',{callback_query_id:q.id});
      if(cmd==='device' && paired) return send(codeMessage(true));
    } else {
      const [raw,...rest]=(msg.text??'').trim().split(/\s+/);
      const match=raw.match(/^\/([a-z_]+)(?:@(\w+))?$/i);
      if(!match || (match[2] && match[2].toLowerCase()!==app.username?.toLowerCase())) return;
      cmd=match[1].toLowerCase();
      if(!commandNames.has(cmd)) return;
      args=rest;
      if(cmd==='start' && dm) {
        if(!paired) return send(codeMessage(false));
        if(args[0]==='dispatch' && app.dispatch) return send(dispatchMenu(app.dispatch,user,['home']));
        if(args[0]==='retest') return send(picker(app,'retest'));
        if(args[0]!=='demo') return send({...html`<b>QA Kit подключён</b>

/retest — подготовить файл для ретеста
/test_cases — скачать тест-кейсы задачи, бага или релиза
/stats — сравнить качество релизов
/sync — обновить релиз или задачу
/sync_task — обновить задачу без подзадач

/user_id — твой ID
/chat_id — ID этого чата

<b>Ретест в любом чате</b>
<code>@${app.username} 901</code>`,
          ...keyboard([...(app.dispatch?[[dispatchButton()]]:[]),[button('Учебный ретест','retest:901')],[button('Подключить другое устройство','device')]])});
        cmd='retest';
        args=['901'];
      }
    }
    if(!paired) return send(locked);
    if(cmd==='user_id'||cmd==='chat_id') {
      return send(cmd==='user_id'?html`<b>Твой ID</b> · <code>${user}</code>`:
        html`<b>ID чата</b> · <code>${chat}</code>`);
    }
    if(!dm && cmd==='test_cases') return send(html`Введи в этом чате <code>@${app.username} /test_cases 126827</code>, подставив свой номер.`);
    if(!dm) return send(html`Открой бота в личном чате.

<b>Ретест в этом чате</b>
Введи @${app.username} и номер задачи или бага.`);

    if(!q && cmd==='test_cases'){
      const file=testCasesFile(app,args.join(' '));
      return await sendMarkdown(call,app,user,file,{caption:file.caption,caption_entities:file.caption_entities});
    }
    if(cmd==='stats'){
      const body=statsMessage(app,user,args);
      return q?call('editMessageText',{chat_id:chat,message_id:msg.message_id,...body}):send(body);
    }
    if(q && cmd==='dispatch' && app.dispatch) {
      const body=dispatchMenu(app.dispatch,user,args);
      if(args[0]==='open') return send(body);
      return call('editMessageText',{chat_id:chat,message_id:msg.message_id,...body});
    }
    if(q && cmd==='page' && numbered.includes(args[0]) && /^\d{1,7}$/.test(args[1])) {
      return call('editMessageText',{chat_id:chat,message_id:msg.message_id,...picker(app,args[0],Number(args[1]))});
    }
    if(!numbered.includes(cmd)) return;
    if(!args.length) return send(picker(app,cmd));
    const id=number(args.shift().replace(/^[№#]/,''));
    if(cmd!=='retest') {
      check(!args.length,'После команды укажи только номер.');
      return await refresh(app,user,cmd,id,send);
    }
    const params=options(args);
    const meta=byTask(store,id);
    const file=retest(store,meta,params);
    const links=reportButtons(app,user,(meta.parts??[meta]).map(part=>part.id));
    return await sendMarkdown(call,app,user,file,{markup:{inline_keyboard:links},
      ...documentCaption(app,meta,params,file.bugTitle)});
  } catch(e) {
    if(e instanceof Problem) return send({text:e.message});
    throw e;
  }
}
