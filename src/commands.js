import { number, check, Problem } from './state.js';
import { commandNames } from './catalog.js';
import { snapshot, trackedTasks } from './planfix.js';
import { byTask, candidates, documentCaption, options, retest, sendMarkdown, usage } from './retest.js';
import { dispatchButton, dispatchMenu, reportButtons } from './dispatch.js';

const button=(text,key)=>({text,callback_data:'v2:'+key});
const copy=(text,value)=>({text,copy_text:{text:value}});
const keyboard=rows=>({reply_markup:{inline_keyboard:rows}});
const clip=s=>[...s.replace(/\s+/g,' ')].slice(0,48).join('');
const locked='Сначала подключи QA Kit. Открой /start в личном чате с ботом.';
const numbered=['sync','sync_task','retest'];

function picker(app,cmd,page=0) {
  const rows=[], size=7;
  let items,title;
  if(cmd==='sync') {
    items=app.state.releases().reverse().map(id=>{
      const r=snapshot(app.state,id);
      const failure=app.sync?.failure(id);
      const duration=failure?' · '+(failure.reason==='quota'?'Лимит Planfix':'Сбой обновления'):
        r?.durationMs!=null?' · '+(r.durationMs/1000).toFixed(1)+' с':'';
      return {id,name:r ? r.tag+' · '+r.status+duration : 'Релиз'};
    });
    title='Какой релиз обновить вместе с задачами?';
  } else if(cmd==='sync_task') {
    items=trackedTasks(app.state);
    title='Какую задачу обновить без подзадач?';
  } else {
    items=candidates(app.store).map(r=>({id:r.task,name:r.title}));
    title='Выбери задачу для ретеста всех её багов или укажи номер одного бага Planfix после /retest. Пример с окружением\n'+usage;
  }
  if(!items.length) return {text:'Нет доступных '+(cmd==='sync'?'релизов.':'задач.')};
  const pos=Math.min(page,Math.floor((items.length-1)/size));
  for(const item of items.slice(pos*size,(pos+1)*size)){
    rows.push([button('№'+item.id+' · '+clip(item.name),cmd+':'+item.id)]);
  }
  const nav=[];
  if(pos) nav.push(button('‹ Назад','page:'+cmd+':'+(pos-1)));
  if((pos+1)*size<items.length) nav.push(button('Ещё ›','page:'+cmd+':'+(pos+1)));
  if(nav.length) rows.push(nav);
  return {text:title,...keyboard(rows)};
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
  await send({text:'Обновляю '+label+' №'+id+'…'});
  app.manual=(async()=>{
    if(task) {
      const row=await sync.refreshTask(user,id,cmd==='sync');
      return 'Задача №'+row.id+' · '+row.name+'\n'+row.status+
        (cmd==='sync_task'?'\nПодзадачи не обновлялись.':'\nПодзадачи обновлены.');
    }
    const row=release ? await sync.refreshOne(user,id) : await sync.add(user,id);
    return (release?'Обновлён':'Добавлен')+' релиз '+row.tag+' · №'+row.id+
      '\n'+row.status+' · Задач — '+row.tasks.length+
      '\nЗагрузка — '+(row.durationMs/1000).toFixed(1)+' с · Запросов — '+row.requests;
  })().catch(e=>e instanceof Problem ? e.message : 'Проверка Planfix не удалась. Повтори позже.')
    .then(text=>state.registered(user) && send({text}))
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
  const showCode=rotate=>{
    const code=state.pair(user,chat,rotate);
    return send({text:'Привет! Я QA Bot. '+(paired?'Новый код заменит привязку только после подтверждения QA Kit.':
      'Пока ты не подключишь QA Kit, остальные команды недоступны.')+
      '\n\nВведи этот код в защищённом поле QA Kit. Нажми на код, чтобы скопировать.\n\n<code>'+code+'</code>'+
      '\n\nКод действует до первого использования. Не пересылай его другим людям.'+
      '\n\nСервер · <code>'+app.origin+'</code>',parse_mode:'HTML',
      ...keyboard([[copy('Скопировать код',code)],[button('Заменить код','rotate')]])});
  };
  try {
    let cmd,args;
    if(q) {
      const action=q.data??'';
      if(!dm || !action.startsWith('v2:')) {
        return call('answerCallbackQuery',{callback_query_id:q.id,text:'Открой /start в личном чате.'});
      }
      await call('answerCallbackQuery',{callback_query_id:q.id});
      [,cmd,...args]=action.split(':');
      if(cmd==='rotate') return showCode(true);
    } else {
      const [raw,...rest]=(msg.text??'').trim().split(/\s+/);
      const match=raw.match(/^\/([a-z_]+)(?:@(\w+))?$/i);
      if(!match || (match[2] && match[2].toLowerCase()!==app.username?.toLowerCase())) return;
      cmd=match[1].toLowerCase();
      if(!commandNames.has(cmd)) return;
      args=rest;
      if(cmd==='start' && dm) {
        if(!paired) return showCode(false);
        if(args[0]==='dispatch' && app.dispatch) return send(dispatchMenu(app.dispatch,user,['home']));
        if(args[0]==='retest') return send(picker(app,'retest'));
        if(args[0]!=='demo') return send({text:'Привет! QA Kit подключён.\n\n/sync — обновить релиз или задачу\n/sync_task — обновить только задачу\n/retest — подготовить запрос на ретест\n/user_id и /chat_id — показать ID\n\nПопробуй /retest 901 или в любом чате @'+
          app.username+' 901\n\nСервер · '+app.origin,
          ...keyboard([...(app.dispatch?[[dispatchButton()]]:[]),[button('Учебный ретест','retest:901')],[button('Подключить другое устройство','rotate')]])});
        cmd='retest';
        args=['901'];
      }
    }
    if(!paired) return send({text:locked});
    if(cmd==='user_id'||cmd==='chat_id') {
      return send({text:(cmd==='user_id'?'ID пользователя':'ID чата')+' · <code>'+(cmd==='user_id'?user:chat)+'</code>',parse_mode:'HTML'});
    }
    if(!dm) return send({text:'Открой бота в личном чате. Для ретеста здесь укажи номер задачи или бага после @'+app.username+'.'});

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
