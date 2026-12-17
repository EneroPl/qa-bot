// This list drives Telegram suggestions, /help and the command router.
const entries = [
  ['menu','Открыть главное меню'],
  ['releases','Посмотреть релизы, задачи и баги'],
  ['reports','Открыть отчёты команды'],
  ['add','Добавить релиз по номеру или ссылке',true],
  ['sync','Обновить один релиз и его задачи',true],
  ['remove','Снять релиз с обновления',true],
  ['pair','Получить код для подключения QA Kit'],
  ['device','Проверить подключение QA Kit'],
  ['revoke','Отключить QA Kit и закрыть сеансы'],
  ['id','Узнать свой Telegram ID'],
  ['help','Справка по командам'],
  ['start','Запустить бота'],
];

export const commandNames = new Set(entries.map(([name])=>name));
export const ownerCommands = new Set(entries.filter(([, ,owner])=>owner).map(([name])=>name));

export function commandsFor(owner) {
  return entries.filter(([, ,restricted])=>!restricted || owner)
    .map(([command,description])=>({command,description}));
}

export function helpFor(owner) {
  const rows = commandsFor(owner).map(c=>'/'+c.command+' — '+c.description);
  rows.push('\nЧтобы отправить название задачи в любой чат, набери @qa_yg_hub_bot, пробел и номер или часть названия. Выбери задачу в подсказках.');
  if (owner) rows.push('\nМожно сразу указать номер релиза, например /sync 12345.');
  return rows.join('\n');
}

export async function syncMenu(call,ownerId) {
  const owner = Number(ownerId);
  if (!Number.isSafeInteger(owner) || owner < 1) throw Error('Invalid owner');
  const scopes = [{type:'all_private_chats'},{type:'chat',chat_id:owner}];
  for (const scope of scopes) {
    const commands = commandsFor(scope.type==='chat');
    // Keep a single default translation unless a more specific Russian list already exists.
    for (const language_code of ['','ru']) {
      const params = {scope,language_code};
      const current = await call('getMyCommands',params);
      if (language_code && !current.length) continue;
      const matches = list => list.length===commands.length && list.every(({command,description},i)=>
        command===commands[i].command && description===commands[i].description);
      if (!matches(current)) {
        await call('setMyCommands',{...params,commands});
        if (!matches(await call('getMyCommands',params))) throw Error('Command list was not updated');
      }
    }
    const params = scope.type==='chat'?{chat_id:owner}:{};
    const {type} = await call('getChatMenuButton',params);
    if (type!=='commands' && !(scope.type==='chat' && type==='default')) {
      await call('setChatMenuButton',{...params,menu_button:{type:'commands'}});
    }
  }
}

export function startMenuSync(call,ownerId,signal) {
  let timer;
  const run = async () => {
    try {
      await syncMenu(call,ownerId);
      console.log('Telegram подтвердил команды меню.');
    } catch(e) {
      if (signal.aborted) return;
      console.warn('Не удалось сверить меню Telegram. Повторю позже.');
      timer=setTimeout(run,Math.max(60,e.retryAfter||0)*1000);
      timer.unref();
    }
  };
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  void run();
}
