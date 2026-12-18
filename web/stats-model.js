// Shared by the bot and browser. Each issue occurs once per release, even on several platforms.
export const platforms=['Android','iOS','Браузер ПК','Мобильный веб','API','Не указана'];
export const components=['Инбокс','Календарь','Документы','Задачи','Чаты','Поиск','Встречи','Настройки','Уведомления','Не определён'];
export const types=['Логика','Интерфейс','Производительность','Интеграции','Данные','Не определён'];
export const priorities=['P1','P2','P3','P4','Не указан'];
export const metrics=[['n','Найдено багов'],['density','Багов на задачу'],['rate','Возвраты'],['important','Приоритет P1 и P2']];

export function measure(rel,key,index){
 const byPlatform=key==='p';
 const tasks=rel.tasks.filter(t=>t.checked && (!key || (byPlatform?t.coverage.includes(index):t.c===index)));
 const bugs=rel.bugs.filter(b=>!key || (byPlatform?b.platforms.includes(index):b[key]===index));
 const checked=bugs.filter(b=>b.retest);
 const failed=checked.filter(b=>b.retest==='Возврат');
 const high=bugs.filter(b=>b.priority<2);
 const classified=bugs.filter(b=>b.priority<4).length;
 const tested=new Set(tasks.map(t=>t.id));
 const observed=bugs.filter(b=>tested.has(b.task));
 return {tasks,bugs,checked,failed,high,classified,observed,n:bugs.length,
   density:tasks.length ? observed.length/tasks.length : null,
   rate:checked.length ? 100*failed.length/checked.length : null,
   important:classified || !bugs.length ? high.length : null};
}

const word=(n,forms)=>forms[(n%100>=11&&n%100<=14)?2:n%10===1?0:[2,3,4].includes(n%10)?1:2];
export const bugCount=n=>n+' '+word(n,['баг','бага','багов']);
export const taskCount=n=>n+' '+word(n,['задача','задачи','задач']);
export const taskObject=n=>n+' '+word(n,['задачу','задачи','задач']);
export const dec=(v,n=2)=>Number(v.toFixed(n)).toLocaleString('ru-RU',{maximumFractionDigits:n});
export const fmt=(v,key)=>v==null?'—':dec(v,key==='rate'?1:2)+(key==='rate'?' %':'');
export function change(v,old,key){
 if(v==null || old==null)return null;
 return Number((v-old).toFixed(key==='rate'?1:2));
}
