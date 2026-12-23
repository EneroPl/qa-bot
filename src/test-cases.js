import { check, digest, number } from './state.js';
import { snapshot } from './planfix.js';
import { revisionOf, titleKey } from './backfill.js';
import { forReader, materialsFor } from './case-materials.js';

const caseUsage='Укажи один номер задачи, бага или релиза без скобок. Пример — /test_cases 126827.';

function locate(state,id) {
  check(/^[1-9]\d{0,9}$/.test(id),caseUsage);
  const hits=new Map();
  for(const rid of state.releases()){
    const release=snapshot(state,rid);
    if(!release)continue;
    if(release.id===id)hits.set(rid,{kind:'release',release});
    for(const task of release.tasks){
      if(task.id===id)hits.set(rid+'/'+task.id,{kind:'task',release,task});
      for(const bug of task.bugs??[])if(bug.id===id){
        hits.set(rid+'/'+task.id+'/'+bug.id,{kind:'bug',release,task,bug});
      }
    }
  }
  check(hits.size,'№'+id+' не найден в загруженных релизах.',404);
  check(hits.size===1,'Номер №'+id+' неоднозначен. Проверь привязку к задаче и релизу.',409);
  return hits.values().next().value;
}

// A repeated row can occur in two branches of a Planfix tree. Coalesce exact
// repeats, but do not guess when the parent or the title disagrees.
function members(release) {
  const tasks=new Map(),bugs=new Map();
  for(const task of release.tasks){
    if(!tasks.has(task.id))tasks.set(task.id,{...task,bugs:[]});
    const parent=tasks.get(task.id);
    check(parent.name===task.name,'Разные названия задачи №'+task.id+' в одном релизе.',409);
    for(const bug of task.bugs??[]){
      const saved=bugs.get(bug.id);
      if(saved){
        check(saved.parent===task.id && saved.title===titleKey(bug.name),
          'Неоднозначная привязка бага №'+bug.id+'.',409);
        continue;
      }
      bugs.set(bug.id,{parent:task.id,title:titleKey(bug.name)});
      parent.bugs.push(bug);
    }
  }
  return tasks;
}

// store.list() is newest first. Prefer the original QA evidence to a
// supplemental description, and ignore supplements for stale snapshots.
function taskMaterials(store,release,task,records) {
  const registered=new Map(task.bugs.map(b=>[b.id,b]));
  const titles=Map.groupBy(task.bugs,b=>titleKey(b.name));
  const reports=[],supplements=[];
  for(const meta of records){
    if(!meta.planfixId)reports.push(meta);
    else{
      const bug=registered.get(meta.planfixId);
      if(bug && meta.id===revisionOf(release,task,bug))supplements.push(meta);
    }
  }
  const revisions=[...reports,...supplements].map(meta=>materialsFor(store,meta));
  return {
    main:revisions.find(r=>r.task)?.task,
    original:bug=>originalFor(bug,titles,revisions),
  };
}

// The report-local B-01 can be reused. Only match within this task by a
// confirmed Planfix number and title, or by a unique title on both sides.
function originalFor(bug,titles,revisions) {
  const key=titleKey(bug.name);
  if(!key)return {};
  const unique=titles.get(key).length===1;
  let ambiguous=false, saved;
  for(const {byId,byTitle} of revisions){
    const direct=byId.get(bug.id);
    const possible=direct??byTitle.get(key);
    if(!possible || !direct && possible.every(b=>b.planfixId))continue;
    if(possible.length!==1 || !direct && !unique){
      ambiguous=true;
      continue;
    }
    const row=possible[0];
    if(row.key!==key || !row.original)continue;
    if(!row.retest)return {original:row.original};
    saved??=row.original;
  }
  return {original:saved,ambiguous};
}

const md=s=>s.replace(/([\\`*_[\]<>|])/g,'\\$1');
const sentence=s=>/[.!?…]$/.test(s)?s:s+'.';
const link=(origin,id)=>'[№'+number(id)+']('+origin+'/task/'+id+')';
const note='Фактические результаты взяты из исходных баг-репортов. При ретесте сравнивайте поведение с ожидаемым результатом.';

function bugText(origin,id,data,heading,context=''){
  return [
    heading+' '+link(origin,id)+' · '+md(data.title),
    context,
    '**Шаги воспроизведения**',
    data.steps.map((s,i)=>(i+1)+'. '+md(s)).join('\n'),
    '**Ожидаемый результат**',md(data.expected),
    '**Фактический результат**',
    data.actual.map(line=>(data.actual.length>1?'- ':'')+md(line)).join('\n'),
  ].filter(Boolean).join('\n\n');
}

function taskText(origin,task,tag,main,bugs,summary) {
  const h=summary?'##':'#';
  const blocks=[h+' '+link(origin,task.id)+' · '+md(forReader(task.name))];
  if(!summary)blocks.push('**Релиз '+md(tag)+'**');
  if(main){
    if(main.preparation)blocks.push('**Подготовка.** '+md(main.preparation));
    blocks.push(h+'# 5 основных кейсов');
    for(const [i,c] of main.cases.entries()){
      const body=[c.condition,...c.steps,c.expected].filter(Boolean).map(sentence).join(' ');
      blocks.push('- [ ] **'+(i+1)+'. '+md(sentence(c.title))+'** '+md(body));
    }
  }
  if(bugs.length)blocks.push(h+'# Проверки по багам',note,...bugs.map(({id,original})=>
    bugText(origin,id,original,h+'##')));
  return blocks.join('\n\n');
}

export function testCasesFile(app,id) {
  const {release,kind,task,bug}=locate(app.state,id);
  const origin=app.planfixOrigin;
  check(origin,'Для ссылок на задачи нужен адрес Planfix.');
  const tag=forReader(release.tag);
  const tasks=members(release);
  const summary=kind==='release';
  const grouped=new Map();
  for(const meta of app.store.list()){
    if(meta.rid!==release.id || !tasks.has(meta.task) || task && task.id!==meta.task)continue;
    if(!grouped.has(meta.task))grouped.set(meta.task,[]);
    grouped.get(meta.task).push(meta);
  }
  const sections=[],missingTasks=[],missingBugs=[],unclear=[];
  let name=tag;
  for(const row of tasks.values()){
    if(task && task.id!==row.id)continue;
    const materials=taskMaterials(app.store,release,row,grouped.get(row.id)??[]);
    const main=materials.main;
    const bugs=[];
    for(const b of row.bugs){
      if(bug && b.id!==id)continue;
      const {original,ambiguous}=materials.original(b);
      if(original)bugs.push({id:b.id,original});
      else (ambiguous?unclear:missingBugs).push('№'+b.id);
    }
    if(bug){
      check(!unclear.length,'Несколько возможных привязок для бага №'+id+'. Уточни номер в отчёте.',409);
      check(bugs.length,'Для бага №'+id+' нет подтверждённого исходного описания с шагами и результатами.',404);
      name=bugs[0].original.title;
      const parent='**Задача разработки** '+link(origin,row.id)+' · '+md(forReader(row.name));
      sections.push(bugText(origin,id,bugs[0].original,'#',parent+'\n\n**Релиз '+md(tag)+'**\n\n'+note));
      break;
    }
    if(!summary)name=forReader(row.name);
    if(!main)missingTasks.push('№'+row.id);
    if(main || bugs.length)sections.push(taskText(origin,row,tag,main,bugs,summary));
  }
  check(sections.length || !unclear.length,'Неоднозначная привязка багов. Уточни номера в отчёте.',409);
  check(sections.length,summary?'В релизе №'+id+' пока нет готовых тест-кейсов.':
    'По задаче №'+id+' пока нет полного набора из пяти кейсов или материалов по багам.',404);
  const warnings=[];
  if(missingTasks.length)warnings.push('Нет пяти основных кейсов для '+missingTasks.join(', ')+'.');
  if(missingBugs.length)warnings.push('Нет подтверждённых материалов по багам '+missingBugs.join(', ')+'.');
  if(unclear.length)warnings.push('Неоднозначная привязка багов '+unclear.join(', ')+'.');
  const blocks=[];
  if(summary)blocks.push('# '+md(tag)+' · Тест-кейсы релиза '+link(origin,id));
  if(warnings.length)blocks.push('> **Неполный чек-лист.** '+warnings.join(' '));
  blocks.push(sections.join('\n\n---\n\n'));
  const text=blocks.join('\n\n')+'\n';
  check(Buffer.byteLength(text)<=48*1024*1024,'Документ слишком большой. Запроси кейсы по отдельной задаче.',413);
  const filename=(summary && /^v?\d+(?:\.\d+){1,4}$/i.test(tag)?tag:id)+'.md';
  const label={task:'Задача разработки',bug:'Баг',release:'Релиз'}[kind]+' №'+id;
  const title=label+' · '+[...name].slice(0,120).join('');
  const caption=title+'\n\nТест-кейсы'+(warnings.length?' · Неполный чек-лист':'');
  return {text,filename,id:digest(filename+'\0'+text),title,caption,
    caption_entities:[{type:'text_link',offset:0,length:title.length,url:origin+'/task/'+id}]};
}
