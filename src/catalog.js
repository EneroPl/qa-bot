import { html } from './telegram.js';

const entries = [
  ['start','Подключить QA Kit или проверить подключение'],
  ['user_id','Мой Telegram ID'],
  ['chat_id','ID текущего чата'],
  ['sync','Обновить релиз или задачу с подзадачами'],
  ['sync_task','Обновить задачу без подзадач'],
  ['retest','Ретест по номеру задачи или бага Planfix'],
  ['test_cases','Тест-кейсы задачи, бага или релиза в Markdown'],
  ['stats','Качество продукта и сравнение релизов'],
];
export const commandsFor = paired => entries.slice(0,paired ? entries.length : 1)
  .map(([command,description])=>({command,description}));
export const commandNames = new Set(entries.map(([key])=>key));

async function updateScope(call,scope,paired) {
  const commands=commandsFor(paired);
  for(const language_code of ['','ru']) {
    const params={scope,language_code};
    const current=await call('getMyCommands',params);
    if(language_code && !current.length) continue;
    if(current.length===commands.length && current.every(({command,description},i)=>
      commands[i].command===command && commands[i].description===description)) continue;
    await call('setMyCommands',{...params,commands});
  }
}

export async function syncMenu(call,state,user) {
  if(user===undefined) {
    for(const type of ['default','all_private_chats']) await updateScope(call,{type},false);
    const {type}=await call('getChatMenuButton',{});
    if(type!=='commands') await call('setChatMenuButton',{menu_button:{type:'commands'}});
  }
  for(const id of user===undefined ? state.deviceUsers() : [user]) {
    try {
      await updateScope(call,{type:'chat',chat_id:id},state.registered(id));
    } catch(e) {
      if(![400,403].includes(e.code)) throw e;
    }
  }
}

export function startMenuSync(call,app,signal) {
  let timer,tail=Promise.resolve();
  const update=user=>{
    tail=tail.then(async()=>{
      if(signal.aborted) return;
      await syncMenu(call,app.state,user);
      if(!user) console.log('Telegram подтвердил команды меню.');
    }).catch(e=>{
      if(signal.aborted) return;
      console.warn('Не удалось сверить меню Telegram. Повторю позже.');
      clearTimeout(timer);
      timer=setTimeout(()=>update(),Math.max(60,e.retryAfter||0)*1000);
      timer.unref();
    });
    return tail;
  };
  app.onPaired=user=>{
    void app.refreshMenu(user);
    return call('sendMessage',{chat_id:user,...html`<b>QA Kit подключён</b>

Нажми /retest, чтобы выбрать задачу. Остальные команды найдёшь в меню.`});
  };
  // Reconcile expirations without polling Telegram for every device on a timer.
  const enabled=new Set(app.state.deviceUsers().filter(app.state.registered));
  app.refreshMenu=user=>{
    if(app.state.registered(user)) enabled.add(user);
    else enabled.delete(user);
    return update(user);
  };
  const reconcile=setInterval(()=>{
    for(const id of app.state.deviceUsers()){
      if(enabled.has(id)!==app.state.registered(id)) void app.refreshMenu(id);
    }
  },60000);
  reconcile.unref();
  signal.addEventListener('abort',()=>{clearInterval(reconcile);clearTimeout(timer);},{once:true});
  return update();
}
