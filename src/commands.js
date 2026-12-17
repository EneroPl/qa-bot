import { check, number, Problem } from './state.js';
import { button, home, views } from './views.js';
import { commandNames, helpFor, ownerCommands } from './catalog.js';

function releaseId(raw,app) {
  const input = raw?.trim() || '';
  if (/^\d+$/.test(input)) return number(input);
  let url;
  try { url = new URL(input); } catch {}
  const id = url?.pathname.match(/^\/task\/([1-9]\d{0,9})\/?$/)?.[1];
  check(id && url.origin===app.planfixOrigin && !url.username && !url.password,
    'Пришли номер релиза или ссылку на задачу из своего Planfix.');
  return id;
}

const privateMessage = (user,text,rows) => ({
  chat_id:user,text,link_preview_options:{is_disabled:true},
  reply_markup:{inline_keyboard:rows},
});
const callbacks = /^(?:(?:reports|releases|pick-sync|pick-remove):\d{1,6}|r:\d{1,10}(?::\d{1,6})?|(?:sync|remove|confirm-remove):\d{1,10}|(?:t|history):\d{1,10}:\d{1,10}(?::\d{1,6})?|b:\d{1,10}:\d{1,10}:\d{1,10}|confirm-revoke)$/;

export async function command(update, call, app) {
  const q = update.callback_query;
  const msg = q?.message ?? update.message;
  const user = q?.from?.id ?? msg?.from?.id;
  if (msg?.chat?.type !== 'private' || !Number.isSafeInteger(user) || user !== msg.chat.id) return false;
  const input = (msg.text ?? '').trim();
  const [raw,...args] = input.split(/\s+/);
  const action = q?.data ?? '';
  let [cmd,a,b,c] = q ? action.split(':') : [raw.startsWith('/') ? raw.slice(1).split('@')[0].toLowerCase() : '',args[0]];
  const send = (text,rows=[])=>call('sendMessage',{...privateMessage(user,text,rows),protect_content:true});
  if (cmd === 'id' && !q) { await send('Твой Telegram ID — '+user); return true; }
  if (!app) return false;
  const {state,sync} = app;
  const owner = state.isOwner(user);
  if (owner && !q && !cmd && input && app.expectReleaseUntil>Date.now()) {
    cmd='add';
    a=input;
  }
  if (q) {
    if (!commandNames.has(action) && !callbacks.test(action)) return false;
    await call('answerCallbackQuery',{callback_query_id:q.id});
  } else if (!commandNames.has(cmd)) return false;
  if (owner) app.expectReleaseUntil = 0;

  const show = (text,rows=[home]) => q ?
    call('editMessageText',{...privateMessage(user,text,rows),message_id:msg.message_id}) : send(text,rows);
  const view = views(app,user,show);
  const paired = state.registered(user);
  const run = async () => {
    if (ownerCommands.has(cmd) || cmd==='confirm-remove' || cmd.startsWith('pick-')) check(owner,'Релизами управляет владелец.',403);
    if (['releases','r','t','b'].includes(cmd)) check(owner || paired,'Сначала введи одноразовый код в QA Kit.',403);
    switch (cmd) {
      case 'help': return show(helpFor(owner));
      case 'pick-sync': return view.choose('sync',a);
      case 'pick-remove': return view.choose('remove',a);
      case 'pair': {
        const code = state.pair(user,user);
        return show('Подключение QA Kit\n\nQA_KIT_ORIGIN='+app.origin+
          '\n\nВведи код в защищённом поле команды python qa.py bot pair. Код одноразовый и действует 5 минут.\n\n'+code+
          (paired?'\n\nПосле подключения прежний ключ перестанет работать.':'')+
          '\n\nНе отправляй код в чат или отчёт.',
          [[{text:'Скопировать код',copy_text:{text:code}}],[{text:'Скопировать адрес',copy_text:{text:app.origin}}],
            [button('Проверить подключение','device')],home]);
      }
      case 'device': return view.device();
      case 'revoke':
        return show('Отключить QA Kit и закрыть браузерные сеансы?',[[button('Отключить','confirm-revoke'),button('Отмена','device')]]);
      case 'confirm-revoke':
        state.revoke(user);
        return show('Доступ отозван.',[[button('Подключить QA Kit','pair')],home]);
      case 'reports': return view.reports(q?a:0);
      case 'history': return view.reports(c,a,b);
      case 'releases': return view.releases(q?a:0);
      case 'r': return view.release(a,b);
      case 't': return view.task(a,b,c);
      case 'b': return view.bug(a,b,c);
      case 'remove': {
        if (!a) return view.choose('remove');
        const id = releaseId(a,app);
        check(state.releases().includes(id),'Такого релиза нет в списке.');
        return show('Снять релиз №'+id+' с обновления? Он исчезнет из списка. Сохранённые отчёты останутся в разделе «Отчёты».',
          [[button('Снять с обновления','confirm-remove:'+id)],[button('Отмена','releases')]]);
      }
      case 'confirm-remove':
        state.track(user,a,false);
        return view.releases(0,'Релиз №'+a+' снят с обновления.');
      case 'add':
      case 'sync': {
        check(sync,'Чтение Planfix не настроено.',503);
        const add = cmd==='add';
        if(add && !a) {
          app.expectReleaseUntil=Date.now()+5*60000;
          return show('Добавление релиза\n\nПришли номер задачи релиза или ссылку на неё в Planfix. Жду ответ 5 минут.',[[button('Отмена','releases')]]);
        }
        if (!a) return view.choose('sync');
        check(q || args.length<=1,'Укажи только один релиз.');
        const id = releaseId(a,app);
        if (!add) check(state.releases().includes(id),'Релиз не добавлен.');
        if (add && state.releases().includes(id)) return view.release(id,0,'Релиз уже добавлен.');
        if (app.manual) return show('Обновление уже идёт. Пришлю результат по завершении.',[home]);
        await show(add?'Проверяю состав релиза №'+id+' в Planfix…':'Обновляю релиз №'+id+' и его задачи…',[home]);
        // Report completion separately so navigation does not interrupt a long import.
        const done = views(app,user,send);
        app.manual = (async()=>{
          if(add) {
            await sync.add(user,id);
            return done.release(id,0,'Релиз добавлен.');
          }
          await sync.refreshOne(user,id);
          return done.release(id,0,'Данные обновлены.');
        })().catch(e=>send((add?'Не удалось добавить релиз. ':'Не удалось обновить данные. ')+
          (e instanceof Problem?e.message:'Проверь подключение и повтори позже.'),[[button('Релизы','releases')]]))
          .catch(()=>console.warn('Не удалось доставить результат обновления.'))
          .finally(()=>{app.manual=null;});
        return;
      }
      default: return view.main();
    }
  };
  try { await run(); }
  catch(e) {
    if (!(e instanceof Problem)) throw e;
    if (owner && cmd==='add' && e.status===422) app.expectReleaseUntil=Date.now()+5*60000;
    await show(e.message, e.status===403 && !paired ? [[button('Подключить QA Kit','pair')],home] : [home]);
  }
  return true;
}
