import {join} from 'node:path';
import {read,check} from './state.js';
import {snapshot,isClosed} from './planfix.js';
import {isDevelopmentFix} from './report.js';
import {titleKey} from './backfill.js';
import {html} from './telegram.js';
import {components,types,platforms,measure,change,dec,fmt} from '../web/stats-model.js';

const clean=value=>typeof value==='string'?value.replace(/\s+/g,' ').trim():'';
const componentRules=[/инбокс|inbox|входящ/i,/календар|calendar|ежедневник/i,/документ|доках|доки(?![а-яё])|docs\b/i,
 /задач|чек.?лист|канбан/i,/чат|мессенджер|переписк/i,/поиск|search/i,/встреч|meeting/i,
 /настройк|профил/i,/уведомлен|пуши|push/i];
const typeRules=[/логик[аи]|бизнес.правил|неправильн.+расч[её]т/i,
 /верстк|вёрстк|отступ|обреза|перекрыва|съезжа|цвет|цвета|шрифт|иконк|на вторую строку|разметк|высот[ау]|ширин[ау]|\bui\b/i,
 /медлен|завис|тормоз|производительн|долг(?:о|ая) загруз/i,/интеграц|webhook|внешн.+календар/i,
 /потеря данн|теря[ею]тся|не сохраня|дублиру|пропада/i];
function classify(labels,rules,explicit,title) {
 const label=clean(explicit).toLowerCase();
 const k=labels.findIndex(s=>s.toLowerCase()===label);
 if(k>=0)return k;
 const found=rules.findIndex(pattern=>pattern.test(title));
 return found<0 ? labels.length-1 : found;
}
function platform(raw){
 const key=clean(raw).toLowerCase();
 if(/^(?:android|a\d+)$/.test(key))return 0;
 return ['android','ios','pc','mobile','backend'].indexOf(key);
}
function declaredPlatforms(bug) {
 // Only platform tags in a title or the explicit environment line, never steps or arbitrary prose.
 const env=bug.description?.match(/(?:^|\n)\s*(?:окружение|платформа|устройство)\s*[:·—-]?\s*([^\n]{1,200})/i);
 const s=bug.name+' '+(env?.[1]??'');
 const mobile=/мобильн\p{L}* (?:веб|браузер)|mobile web|моб\.? веб/iu.test(s);
 const web=mobile||/браузер|chrome|safari|firefox/i.test(s);
 const result=[];
 if(mobile)result.push(3);
 if(!web||/приложени|(?:^|\s)мп /i.test(s)) {
   if(/\bandroid\b|андроид/i.test(s))result.push(0);
   if(/\bios\b|айос/i.test(s))result.push(1);
 }
 if(/браузер пк|десктоп|desktop|(?:^|[\s[(])пк(?:$|[\s,:)\]])/i.test(s))result.push(2);
 if(/\bapi\b/i.test(s))result.push(4);
 return result;
}
const cache=new WeakMap();
const verdicts=new Map([
 ['исправлен','Пройден'],['pass','Пройден'],['fixed','Пройден'],
 ['повторяется','Возврат'],['частично исправлен','Возврат'],['повторно открыт','Возврат'],['fail','Возврат'],['reopened','Возврат'],
]);
// source.json keeps structured verdicts; report.json only has human-readable history.
function evidence(store,meta){
 if(cache.has(meta))return cache.get(meta);
 const {dir}=store.get(meta.id);
 const report=read(join(dir,'report.json'));
 check(report?.id===meta.id && report.rid===meta.rid && report.task===meta.task,'Несовпадение отчёта.');
 const source=read(join(dir,'source.json'),{});
 const coverage=new Set(),first=new Map();
 let ran=false;
 for(const row of report.checks)for(const [key,cell] of Object.entries(row.cells)){
   if(!['pass','fail','partial'].includes(cell.status))continue;
   ran=true;
   const p=platform(key);
   if(p>=0)coverage.add(p);
 }
 for(const row of source.retests??[]){
   const result=verdicts.get(clean(row.status).toLowerCase());
   if(result && !first.has(row.bug))first.set(row.bug,result);
 }
 const items=report.items.filter(x=>x.kind==='bug').map(x=>({
   title:x.title,id:x.id,planfixId:x.planfixId,priority:x.priority,category:clean(x.category)||clean(x.type),
   component:clean(x.component),fixed:isDevelopmentFix(x),retest:first.get(x.id),
   platforms:[...new Set([...(x.systems??[]).map(s=>s.platform),...(x.platforms??[])].map(platform).filter(p=>p>=0))]
 }));
 const data={items,ran,coverage:[...coverage],component:clean(source.component)||items.find(x=>x.component)?.component};
 cache.set(meta,data);
 return data;
}
function defect(task,bug) {
 const id=bug?.id;
 const priority=bug?.name.match(/(?:^|[\s\[(])P([1-4])(?:$|[\s\])·:])/i);
 return {id,task:task.id,title:clean(bug?.name),platforms:[],priority:priority?+priority[1]-1:4,
   status:clean(bug?.status),fixed:false,retest:null};
}

// A later QA revision can add a Planfix ID even if the Planfix title has since changed.
// Only infer a link when all titled records point to one ID and the report has one candidate.
function associations(task,reports){
 const titles=new Map();
 function remember(title,id){
   const key=titleKey(title);
   if(key && id)titles.set(key,titles.has(key)&&titles.get(key)!==id?null:id);
 }
 for(const bug of task.bugs)remember(bug.name,bug.id);
 for(const report of reports)for(const item of report.items)remember(item.title,item.planfixId);
 return items=>{
   const result=new Map(),claimed=new Set(items.map(item=>item.planfixId).filter(Boolean));
   const candidates=new Map();
   for(const item of items){
     if(item.planfixId)continue;
     const pf=titles.get(titleKey(item.title));
     if(pf&&!claimed.has(pf))candidates.set(pf,candidates.has(pf)?null:item);
   }
   for(const [pf,item] of candidates)if(item)result.set(item,pf);
   return result;
 };
}

function summarize(release,group){
 const tasks=[],bugs=[],seen=new Set();
 for(const task of release.tasks) {
   const reports=group.get(task.id)??[];
   const c=classify(components,componentRules,reports.find(r=>r.component)?.component,task.name);
   const coverage=new Set(reports.flatMap(r=>r.coverage));
   const tested=task.tests.some(t=>isClosed(t.status)) || task.bugs.some(b=>b.test) || reports.some(r=>r.ran);
   const rows=new Map();
   for(const bug of task.bugs){
     const item=defect(task,bug);
     item.platforms=declaredPlatforms(bug);
     rows.set(bug.id,item);
   }
   const link=associations(task,reports);
   // Read revisions chronologically. Local B-01 IDs are scoped to a report.
   for(const report of reports.slice().reverse()) {
     const matched=link(report.items);
     const repeats=new Map();
     for(const item of report.items){
       const key=titleKey(item.title)||item.id;
       const ordinal=(repeats.get(key)??0)+1;
       repeats.set(key,ordinal);
       const pf=matched.get(item)??item.planfixId;
       const identity=pf??('qa:'+key+':'+ordinal);
       const row=rows.get(identity)??{...defect(task),id:pf??item.id,local:!pf,title:item.title};
       row.qa=true;
       row.fixed=item.fixed;
       row.retest??=item.retest??null;
       if(/^P[1-4]$/i.test(item.priority))row.priority=+item.priority[1]-1;
       if(item.category)row.category=item.category;
       if(item.platforms.length)row.platforms=[...new Set([...(row.fromKit?row.platforms:[]),...item.platforms])];
       if(item.platforms.length)row.fromKit=true;
       rows.set(identity,row);
     }
   }
   for(const row of rows.values()){
     if(!row.local && seen.has(row.id))continue;
     if(!row.local)seen.add(row.id);
     const {category,fromKit,...data}=row;
     if(tested)for(const p of data.platforms)coverage.add(p);
     if(!data.platforms.length)data.platforms=[platforms.length-1];
     bugs.push({...data,c,type:classify(types,typeRules,category,row.title)});
   }
   tasks.push({id:task.id,name:task.name,c,checked:tested,coverage:[...coverage]});
 }
 return {id:release.id,version:release.tag,updated:release.updated,tasks,bugs};
}

export function qualityData(app) {
 const grouped=new Map(),releases=[];
 for(const meta of app.store.list()){
   // A generated description is not an independent finding or a QA run.
   if(meta.sample||meta.planfixId||meta.source==='planfix')continue;
   if(!grouped.has(meta.rid))grouped.set(meta.rid,new Map());
   const group=grouped.get(meta.rid);
   if(!group.has(meta.task))group.set(meta.task,[]);
   group.get(meta.task).push(meta);
 }
 for(const id of app.state.releases()){
   const release=snapshot(app.state,id);
   if(!release)continue;
   const reports=new Map();
   let skipped=0;
   for(const [task,entries] of grouped.get(id)??[]){
     const rows=[];
     for(const meta of entries){
       try {rows.push(evidence(app.store,meta));}
       catch {skipped++;}
     }
     reports.set(task,rows);
   }
   const stats=summarize(release,reports);
   releases.push({...stats,skipped,stale:!!app.sync?.failure(id)});
 }
 releases.sort((a,b)=>a.version.localeCompare(b.version,'en',{numeric:true})||Number(a.id)-Number(b.id));
 return {releases,planfixOrigin:app.planfixOrigin};
}

export function statsMessage(app,user,args){
 const {releases}=qualityData(app);
 if(!releases.length)return {text:'Пока нет загруженных релизов. Открой /sync.'};
 check(args.length<=1,'Укажи один номер или версию релиза после /stats.');
 const key=args[0]?.replace(/^[№#]/,'').replace(/^v/i,'');
 const selected=args.length?releases.findIndex(r=>r.id===key||r.version.slice(1)===key):releases.length-1;
 check(selected>=0,'Релиз не найден. Отправь /stats без номера или укажи версию, например /stats v3.34.0.');
 const rel=releases[selected],prev=releases[selected-1];
 const a=measure(rel),b=prev && measure(prev);
 const field=k=>{
   if(a[k]==null)return 'нет данных';
   const d=change(a[k],b?.[k],k);
   const suffix=d==null?'':' ('+(d<0?'−':d>0?'+':'')+dec(Math.abs(d))+(k==='rate'?' п. п.':'')+')';
   return fmt(a[k],k)+suffix;
 };
 const notes=[];
 if(prev){
   const changes=platforms.slice(0,-1).map((name,i)=>{
     const cur=measure(rel,'p',i).density,ref=measure(prev,'p',i).density;
     return {name,cur,ref,delta:change(cur,ref,'density')};
   }).filter(x=>x.delta>0).sort((x,y)=>y.delta-x.delta);
   const peak=changes[0];
   if(peak)notes.push(peak.name+' · багов на задачу '+dec(peak.ref)+' → '+dec(peak.cur));
 }
 const top=components.slice(0,-1).map((name,i)=>({name,n:measure(rel,'c',i).n})).sort((a,b)=>b.n-a.n);
 if(top[0].n>top[1].n)notes.push('Больше всего багов среди известных компонентов — «'+top[0].name+'» ('+top[0].n+').');
 if(a.classified<a.n)notes.push('Без приоритета — '+(a.n-a.classified)+'.');
 if(!a.n)notes.push(a.tasks.length?'Багов пока не зафиксировано.':'Пока нет результатов проверки.');
 if(rel.skipped||rel.stale)notes.push('Данные неполные. Проверь обновление и отчёты.');
 const message=html`<b>Качество продукта · ${rel.version}</b>
${prev?'Сравнение с '+prev.version:'Первый загруженный релиз'}

Проверено задач — <b>${a.tasks.length} из ${rel.tasks.length}</b>
Найдено багов — <b>${field('n')}</b>
Багов на задачу — <b>${field('density')}</b>
Возвраты — <b>${field('rate')}</b>
P1 и P2 — <b>${field('important')}</b>`;
 if(notes.length)message.text+=html`\n\n<b>На что обратить внимание</b>\n${notes.join('\n')}`.text;
 const url=app.origin+'/open?stats#'+app.state.statsTicket(user,rel.id);
 const row=[{text:'Открыть статистику',...(app.origin.startsWith('https://')?{url}:{copy_text:{text:url}})}];
 const nav=[];
 if(prev)nav.push({text:'‹ '+prev.version,callback_data:'v2:stats:'+prev.id});
 const next=releases[selected+1];
 if(next)nav.push({text:next.version+' ›',callback_data:'v2:stats:'+next.id});
 return {...message,reply_markup:{inline_keyboard:nav.length?[row,nav]:[row]}};
}
