import { isClosed, snapshot } from './planfix.js';
import { check } from './state.js';
import { accessLink } from './http.js';

const format = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const date = value => format.format(new Date(value)) + ' МСК';
const clip = (s,n=46) => {
  const chars = [...s.replace(/\s+/g,' ').trim()];
  return chars.length>n ? chars.slice(0,n-1).join('')+'…' : chars.join('');
};
export const button = (text,callback_data) => ({text,callback_data});
export const home = [button('В меню','menu')];
const back = (target,label='Назад') => [button('‹ '+label,target),...home];

function page(items,offset,key,render) {
  const length = 6;
  const last = Math.max(0, Math.ceil(items.length/length)-1);
  const index = Math.min(last,Number(offset)||0);
  const rows = items.slice(index*length,(index+1)*length).map((entry,i)=>[render(entry,index*length+i)]);
  const nav = [];
  if (index) nav.push(button('‹ Назад',key+':'+(index-1)));
  if (index<last) nav.push(button('Дальше ›',key+':'+(index+1)));
  if (nav.length) rows.push(nav);
  return rows;
}

export function views(app,user,show) {
  const {state,store,sync,origin} = app;
  const owner = state.isOwner(user);
  const paired = state.registered(user);
  const local = origin.startsWith('http://127.0.0.1:');
  function release(id) {
    check(state.releases().includes(id),'Релиз уже снят с обновления.',404);
    const data = snapshot(state,id);
    check(data,'Данных по релизу пока нет.',404);
    return data;
  }
  function taskIn(data,tid) {
    const task = data.tasks.find(t=>t.id===tid);
    check(task,'Задача больше не входит в релиз.',404);
    return task;
  }
  const reportsOf = (rid,tid) => store.list().filter(r=>!rid || (r.rid===rid && r.task===tid));
  function reportLink(item,short) {
    const url = accessLink(app,user,item.id);
    const label = short ? date(item.date)+' · багов '+item.bugs : item.tag+' · №'+item.task+' · '+clip(item.title,31);
    return local ? {text:'📋 '+label,copy_text:{text:url}} : {text:label,url};
  }
  const howToOpen = local ? 'Нажми на отчёт и вставь скопированную ссылку в браузер на этом ПК. Ссылка одноразовая, действует 5 минут.' :
    'Выбери отчёт. Ссылка одноразовая, действует 5 минут.';
  return {
    main() {
      const rows = [];
      const lines = ['QA Bot'+(app.training?' · Учебный режим':'')];
      if (paired || owner) {
        const n = state.releases().length;
        lines.push('Релизов — '+n+(paired?'   ·   Отчётов — '+store.list().length:''));
        rows.push([button('Релизы','releases'),button('Отчёты','reports')]);
      }
      if (paired) {
        lines.push('QA Kit подключён.');
        rows.push([button('Управление QA Kit','device')]);
      } else {
        lines.push('Для доступа к отчётам получи одноразовый код и введи его в защищённом поле QA Kit.');
        rows.push([button('Подключить QA Kit','pair')]);
      }
      if (owner) lines.push('Ты управляешь списком релизов.');
      if (local) lines.push('Сервис работает на локальном ПК.');
      return show(lines.join('\n\n'),rows);
    },
    device() {
      return show((paired ? 'QA Kit подключён. При новой привязке прежний ключ и ссылки перестанут работать.' :
        'Подключи QA Kit с помощью одноразового кода из личного чата.')+'\n\nQA_KIT_ORIGIN='+origin,[
        [{text:'Скопировать адрес',copy_text:{text:origin}}],
        [button(paired?'Подключить заново':'Получить код','pair')],
        ...(paired?[[button('Отключить устройство','revoke')]]:[]),home]);
    },
    choose(action,offset=0) {
      const ids=state.releases().reverse();
      const title=action==='sync'?'Какой релиз обновить вместе с задачами?':'Какой релиз снять с обновления?';
      const rows=page(ids,offset,'pick-'+action,id=>{
        const r=snapshot(state,id);
        return button((r?clip(r.tag,18)+' · '+clip(r.status,19)+' · ':'')+'№'+id,action+':'+id);
      });
      return show(ids.length?title:'Пока нет добавленных релизов.',[...rows,back('releases','Релизы')]);
    },
    releases(offset=0,notice='') {
      const ids = state.releases().reverse();
      const rows = page(ids,offset,'releases',id=>{
        const r = snapshot(state,id);
        return button((r?clip(r.tag,18)+' · '+clip(r.status,19):'Загрузка')+' · №'+id,'r:'+id);
      });
      if (owner && sync) {
        rows.push([button('＋ Добавить релиз','add')]);
      }
      const text = [notice,'Релизы · '+ids.length,
        ids.length ? 'Выбери релиз, чтобы посмотреть задачи и баги.' : 'Пока нет добавленных релизов.',
        owner && !sync ? 'Подключение Planfix не настроено.' : ''].filter(Boolean).join('\n\n');
      return show(text,[...rows,home]);
    },
    release(rid,offset=0,notice='') {
      const r = release(rid);
      const total = r.tasks.reduce((n,t)=>n+t.bugs.length,0);
      const rows = page(r.tasks,offset,'r:'+rid,t=>button('№'+t.id+' · '+clip(t.name,33)+(t.bugs.length?' · 🐞 '+t.bugs.length:''),'t:'+rid+':'+t.id));
      if (owner) {
        rows.push([...(sync?[button('Обновить','sync:'+rid)]:[]),button('Снять с обновления','remove:'+rid)]);
      }
      const status = isClosed(r.status)?'Автообновление остановлено':sync?'Обновление каждые 15 минут':'Автообновление выключено';
      return show([notice,r.tag+' · №'+rid+' · '+clip(r.status,80),
        'Задач — '+r.tasks.length+'   ·   Багов Planfix — '+total,
        status+'\nДанные за '+date(r.updated)].filter(Boolean).join('\n\n'),[...rows,back('releases','Релизы')]);
    },
    task(rid,tid,offset=0) {
      const r = release(rid);
      const t = taskIn(r,tid);
      const prefix = rid+':'+tid;
      const lines = [r.tag+' · №'+tid+'\n'+t.name];
      const tests = t.tests.slice(0,6).map(test=>'№'+test.id+' · '+clip(test.status,44)+' · '+clip(test.name,55));
      if (t.tests.length>6) tests.push('Ещё тестовых подзадач — '+(t.tests.length-6));
      lines.push(tests.length ? 'Тестирование\n'+tests.join('\n') : 'Тестовых подзадач пока нет.');
      lines.push('Баги Planfix · '+t.bugs.length);
      const rows = page(t.bugs,offset,'t:'+prefix,b=>button(clip(b.status,16)+' · '+clip(b.name,38),'b:'+prefix+':'+b.id));
      if (paired) rows.push([button('Отчёты QA · '+reportsOf(rid,tid).length,'history:'+prefix)]);
      const pos = Math.floor(r.tasks.indexOf(t)/6);
      return show(lines.join('\n\n'),[...rows,back('r:'+rid+':'+pos,r.tag)]);
    },
    bug(rid,tid,bid) {
      const r = release(rid);
      const t = taskIn(r,tid);
      const bug = t.bugs.find(b=>b.id===bid);
      check(bug,'Бага больше нет в этой задаче.',404);
      const pos = Math.floor(t.bugs.indexOf(bug)/6);
      return show('№'+bid+' · '+clip(bug.status,64)+'\n'+bug.name+'\n\n'+
        (bug.description ? clip(bug.description,1200):'В Planfix нет описания.'),
        [back('t:'+rid+':'+tid+':'+pos,'Задача №'+tid)]);
    },
    reports(offset=0,rid,tid) {
      check(paired,'Сначала введи одноразовый код в QA Kit.',403);
      const items = reportsOf(rid,tid);
      const key = rid?'history:'+rid+':'+tid:'reports';
      const rows = page(items,offset,key,r=>reportLink(r,!!tid));
      const text = (tid?'Отчёты по задаче №'+tid:'Отчёты команды')+' · '+items.length;
      return show(text+'\n\n'+(items.length?howToOpen:'Пока нет отчётов.'),
        [...rows,tid?back('t:'+rid+':'+tid,'К задаче'):home]);
    },
  };
}
