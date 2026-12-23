import { join } from 'node:path';
import { check, number, read } from './state.js';
import { kitTextOnly } from './devices.js';
import { titleKey } from './backfill.js';

const object = v => v && typeof v==='object' && !Array.isArray(v);
const validId = v => typeof v==='string' && /^[\w.-]{1,80}$/.test(v);
function text(value, limit=8000) {
  check(typeof value==='string' && value.trim() && value.length<=limit && !value.includes('\0'),
    'Проверь текст в testCases.');
  return value.trim();
}
function steps(value) {
  check(Array.isArray(value) && value.length>0 && value.length<=100,'Нужны шаги в testCases.');
  return value.map(s=>text(s));
}

// Bind to an actual issue in this report, never to questions or a client-selected parent.
export function normalizeCases(input, issues) {
  check(object(input) && Object.keys(input).every(k=>['preparation','cases','bugs'].includes(k)),
    'В testCases допустимы preparation, cases и bugs.');
  const result={};
  if(input.preparation!=null)result.preparation=text(input.preparation);
  if(input.cases!=null){
    check(Array.isArray(input.cases) && input.cases.length<=5,'В testCases допустимо до пяти основных кейсов.');
    const ids=new Set(), distinct=new Set();
    result.cases=input.cases.map(row=>{
      check(object(row) && validId(row.id) && !ids.has(row.id),'Проверь ID кейсов.');
      ids.add(row.id);
      const item={id:row.id,title:text(row.title,500),steps:steps(row.steps),expected:text(row.expected)};
      const key=[...item.steps,item.expected].join(' ').replace(/\s+/g,' ').toLowerCase();
      check(!distinct.has(key),'В testCases повторяется сценарий.');
      distinct.add(key);
      return item;
    });
  }
  if(input.bugs!=null){
    check(Array.isArray(input.bugs) && input.bugs.length<=issues.length,'Проверь testCases.bugs.');
    const byId=new Map(issues.map(issue=>[issue.id,issue]));
    result.bugs=input.bugs.map(row=>{
      check(object(row) && validId(row.issueId),'Проверь ID бага в testCases.');
      const id=row.issueId;
      const issue=byId.get(id);
      const title=text(row.title,500);
      check(issue && issue.confirmed!==false && titleKey(title) && titleKey(title)===titleKey(issue.title),
        'В testCases нужен ID и исходный заголовок бага из issues.');
      byId.delete(id);
      const bug={issueId:id,title,steps:steps(row.steps),
        expected:text(row.expected),actual:text(row.actual)};
      if(row.planfixId!=null){
        bug.planfixId=number(row.planfixId);
        check(!issue.planfixId || issue.planfixId===bug.planfixId,'Номера бага Planfix расходятся.');
      }
      return bug;
    });
  }
  return result;
}

// Only these public fields belong in the handout. Exclude report context, retest
// history, attachments and systems, even for earlier reports without testCases.
const internal=/^(?:окружение|стенд|ветка|сборка|фронтенд|бэкенд|версия прогона|номер прогона|прогон|ретесты?|environment|branch|build|run[ -]?id)\s*[:·—–#№-]/i;
export function forReader(value,privateNames=[]) {
  if(typeof value!=='string')return '';
  const lines=kitTextOnly(value).split(/\r?\n/).map(s=>s.trim())
    .filter(s=>!internal.test(s.replace(/^[-*•\s]+/,'').replaceAll('**','')));
  let result=lines.join(' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi,' ')
    .replace(/(?:^|\s)(?:(?:на|в|для)\s+)?(?:develop|canary|stage|staging|production|prod|dev)(?=$|[\s.,·;:)])/gi,' ')
    .replace(/(?:^|\s)(?:ветк[аеуи]|(?:номер |версия )?прогона?|сборк[аеуи]|стенд[ае]?|branch|build)\s*[#:№]?\s*[\w./+-]+/gi,' ');
  for(const name of privateNames)result=result.replace(name,' ');
  return result.replace(/\s+/g,' ').replace(/\s+([,.;])/g,'$1').replace(/^[ ·,;:—–-]+|[ ·,;:—–-]+$/g,'').trim();
}

function extract(report) {
  const privateNames=[report.branch,report.frontend,report.backend,report.build,
    ...report.items.flatMap(b=>(b.systems??[]).map(s=>s.branch))];
  const names=[...new Set(privateNames.filter(s=>typeof s==='string' && s.length>=4 && s.length<=500 && !/^\d+$/.test(s)))]
    .map(s=>new RegExp('(?<![\\p{L}\\d])'+s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')+'(?![\\p{L}\\d])','giu'));
  const clean=value=>forReader(value,names);
  const lines=value=>(Array.isArray(value)?value:typeof value==='string'?value.split(/\r?\n/):[])
    .map(s=>clean(s).replace(/^\d+[.)]\s+/, '')).filter(Boolean);
  const data=report.testCases;
  const legacy=(report.checks??[]).filter(row=>Object.values(row.cells??{}).some(c=>
    ['pass','fail','partial'].includes(c.status??c)));
  const cases=(data?data.cases??[]:legacy).map(row=>({
    title:clean(row.title??row.name),expected:clean(row.expected),
    steps:lines(row.steps??row.actions),condition:clean(row.precondition),
  }));
  const complete=cases.length===5 && cases.every(c=>c.title && c.expected && c.steps.length) &&
    new Set(cases.map(c=>[...c.steps,c.expected].join(' ').toLowerCase())).size===5;
  const task=complete?{preparation:clean(data?.preparation),cases}:null;
  const materials=new Map((data?.bugs??[]).map(b=>[b.issueId,b]));
  const bugs=[];
  for(const issue of report.items){
    if(issue.kind!=='bug' || issue.confirmed===false)continue;
    const explicit=materials.get(issue.id);
    const raw=explicit??issue;
    const retest=!!(issue.retests?.length || issue.history?.length);
    // QA Kit may have collapsed a bullet list into a single line.
    const actual=typeof raw.actual==='string'?raw.actual.trim():'';
    const observations=/^[-•]\s/.test(actual)?actual.split(/(?:^|\s+)[-•]\s+/):actual.split(/\r?\n/);
    const evidence={title:clean(raw.title),steps:lines(raw.steps),expected:clean(raw.expected),
      actual:observations.map(clean).filter(Boolean)};
    const usable=evidence.title && evidence.steps.length && evidence.expected && evidence.actual.length &&
      !/^(?:исправлен[ао]?|не повторяется|не воспроизводится|пройдено|pass|fixed)[.!]?$/i.test(evidence.actual.join(' '));
    bugs.push({key:titleKey(issue.title),planfixId:issue.planfixId??explicit?.planfixId,
      retest,original:usable && (explicit || (!data && !retest))?evidence:null});
  }
  return {task,byId:Map.groupBy(bugs,b=>b.planfixId),byTitle:Map.groupBy(bugs,b=>b.key)};
}

// Reports are immutable. Bound the number of projections held for repeated inline queries.
const cache=new Map();
export function materialsFor(store,meta) {
  if(cache.has(meta))return cache.get(meta);
  const {dir,view}=store.get(meta.id);
  const doc=view ? view('report.json') : read(join(dir,'report.json'));
  check(doc?.id===meta.id && doc.rid===meta.rid && doc.task===meta.task,'Данные отчёта не совпадают.',409);
  const material=extract(doc);
  cache.set(meta,material);
  if(cache.size>128)cache.delete(cache.keys().next().value);
  return material;
}
