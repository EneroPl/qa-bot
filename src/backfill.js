import { join } from 'node:path';
import { check, digest, number, read } from './state.js';
import { activeTasks, isClosed, snapshot } from './planfix.js';
import { kitTextOnly } from './devices.js';

export function reportBugs(store,meta) {
  const {dir,view}=store.get(meta.id);
  const report=view ? view('report.json') : read(join(dir,'report.json'));
  if(report?.id!==meta.id || report.task!==meta.task || report.rid!==meta.rid) return [];
  return report.items.filter(i=>i.kind==='bug');
}

export function titleKey(text) {
  return text.replace(/\s+/g,' ').trim().replace(/^\[?(?:bug|баг|дефект)(?:[\s:._\]-]+|$)/i,'').trim().toLowerCase();
}

// Both the dispatcher and the missing list use the same strict matching rules.
export function matchBug(records,task,bug) {
  const title=titleKey(bug.name);
  let matches=records.filter(t=>String(t.planfixId)===bug.id);
  if(!matches.length && title && task.bugs.filter(b=>titleKey(b.name)===title).length===1) {
    matches=records.filter(t=>t.planfixId==null && titleKey(t.title)===title);
  }
  return matches.length===1 ? matches[0] : undefined;
}

// A status change must not invalidate the report needed for a retest.
export function revisionOf(release,task,bug) {
  return digest(JSON.stringify(['pf-v1',release.id,task.id,bug.test,bug.parent,
    bug.id,bug.name,bug.description])).slice(0,32);
}

export function bugIndex(state,store) {
  let missing=new Map(), supplements=new Map(), covered=new Map(), active=new Map();
  function rebuild() {
    const next=new Map(), linked=new Map(), matches=new Map(), seen=new Set();
    const current=activeTasks(state);
    const latest=new Map();
    for(const meta of store.list()) {
      const key=meta.rid+'/'+meta.task;
      if(!meta.planfixId && !latest.has(key)) latest.set(key,meta);
    }
    for(const {task,release} of current.values()) {
      if(!task.bugs.length) continue;
      const meta=latest.get(release.id+'/'+task.id);
      let records=[];
      // Fixed findings are still covered and must not return to the missing queue.
      try { if(meta?.bugs || meta?.fixedBugs) records=reportBugs(store,meta); }
      catch { continue; } // Do not infer missing coverage from unreadable evidence.
      for(const bug of task.bugs) {
        // A moved bug can temporarily appear under two different parents.
        if(seen.has(bug.id)) {
          next.delete(bug.id);
          linked.delete(bug.id);
          matches.delete(bug.id);
          continue;
        }
        seen.add(bug.id);
        const item=matchBug(records,task,bug);
        if(item) {
          matches.set(bug.id,{meta,itemId:item.id});
          continue;
        }
        const revision=revisionOf(release,task,bug);
        if(store.has(revision)) {
          const saved=store.get(revision).meta;
          if(saved.planfixId===bug.id) linked.set(bug.id,saved);
        } else next.set(bug.id,{release,task,bug,revision});
      }
    }
    missing=next;
    supplements=linked;
    covered=matches;
    active=current;
  }
  function scope(params,writing=false) {
    const allowed=writing ? ['bug','task'] : ['bug','task','limit','after'];
    for(const k of params.keys()) check(allowed.includes(k) && params.getAll(k).length===1,'Проверь фильтры запроса.');
    check(!params.has('bug') || !params.has('task'),'Укажи номер задачи или бага.');
    if(!params.has('bug') && !params.has('task')) return;
    const bug=params.has('bug') ? number(params.get('bug')) : undefined;
    const task=bug ? missing.get(bug)?.task.id ?? lookup(bug)?.meta.task : number(params.get('task'));
    const entry=active.get(task);
    check(entry,'Номер не найден среди рабочих релизов.',404);
    return {task,release:entry.release.id,...(bug && {bug})};
  }
  function checkTarget(params,bug) {
    const selected=scope(params,true);
    if(!selected) return;
    const parent=missing.get(bug)?.task.id ?? lookup(bug)?.meta.task;
    check(selected.task===parent && (!selected.bug || selected.bug===bug),'Баг вне выбранного запроса.',409);
  }
  function page(params) {
    const selected=scope(params);
    const limit=Number(params.get('limit')??5);
    check(Number.isInteger(limit) && limit>=1 && limit<=10,'Размер страницы от 1 до 10.');
    const after=params.has('after') ? Number(number(params.get('after'))) : 0;
    // Paginate by immutable Planfix number, including existing cards for a targeted request.
    const ids=selected ? active.get(selected.task).task.bugs.map(b=>b.id)
      .filter(id=>!selected.bug || id===selected.bug) : [...missing.keys()];
    const rows=ids.filter(id=>Number(id)>after).sort((a,b)=>Number(a)-Number(b));
    const items=[],existing=[];
    for(const id of rows.slice(0,limit)) {
      const saved=lookup(id);
      if(saved) {
        existing.push({bug:id,id:saved.meta.id,item:saved.itemId});
        continue;
      }
      const row=missing.get(id);
      check(row,'Неоднозначная связь бага. Дождись следующего обновления.',409);
      const {bug,task,release,revision}=row;
      items.push({bug:id,revision,task:task.id,release:release.id,title:bug.name,
        description:kitTextOnly(bug.description || '')});
    }
    return {total:ids.filter(id=>missing.has(id)).length,items,next:rows.length>limit ? rows[limit-1] : null,
      ...(selected && {scope:selected,existing})};
  }
  function resolve(input,verify=false) {
    const row=missing.get(input.bug);
    check(row && row.revision===input.revision,'Баг изменился или уже покрыт отчётом. Обнови список.',409);
    if(verify) {
      // During a long sync, a new snapshot can land before the end-of-batch rebuild.
      const release=snapshot(state,row.release.id);
      const task=release?.tasks.find(t=>t.id===row.task.id);
      const bug=task?.bugs.find(b=>b.id===row.bug.id);
      check(bug && state.releases().includes(release.id) && !isClosed(release.status)
        && revisionOf(release,task,bug)===row.revision,'Снимок изменился. Обнови список.',409);
    }
    return row;
  }
  function applied(meta) {
    missing.delete(meta.planfixId);
    supplements.set(meta.planfixId,meta);
  }
  function lookup(bug) {
    const meta=supplements.get(bug);
    return meta ? {meta,itemId:'PF-'+bug} : covered.get(bug);
  }
  return {rebuild,page,resolve,applied,lookup,checkTarget,supplements:()=>supplements};
}

// Only observations stated in the source are valid. Task routing, configurations,
// test outcomes and arbitrary report fields cannot be supplied through this API.
export function facts(input) {
  const allowed=['bug','revision','summary','steps','expected','actual'];
  check(input && typeof input==='object' && Object.keys(input).every(k=>allowed.includes(k)),
    'Допустимы только номер, редакция и описание бага.');
  const bug=number(input.bug);
  check(typeof input.revision==='string' && /^[a-f0-9]{32}$/.test(input.revision),'Проверь редакцию бага.');
  function field(value) {
    check(typeof value==='string' && value.trim() && value.length<=8000 && !value.includes('\0'),
      'Нужен непустой текст до 8000 символов.');
    return value.trim();
  }
  const result={bug,revision:input.revision,summary:field(input.summary)};
  if(input.steps!==undefined) {
    check(Array.isArray(input.steps) && input.steps.length>0 && input.steps.length<=50,'Проверь список шагов.');
    result.steps=input.steps.map(field);
  }
  for(const key of ['expected','actual']) if(input[key]!==undefined) result[key]=field(input[key]);
  return result;
}

export function descriptionReport({release,task,bug,revision},input) {
  const {summary,steps,expected,actual}=input;
  return {
    id:revision,source:'planfix',rid:release.id,task:task.id,title:task.name,tag:release.tag,
    date:new Date().toISOString(),devices:[],checks:[],
    decision:'По описанию бага №'+bug.id+' в Planfix. Тестирование не проводилось.',
    items:[{id:'PF-'+bug.id,planfixId:bug.id,kind:'bug',title:bug.name,
      summary,steps,expected,actual,attachments:[],history:[]}],
  };
}
