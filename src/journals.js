import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { check, number, read } from './state.js';
import { filters, validateJournal, validateReview } from './journal-schema.js';

const privateDir='.journals';
const shortId=/^[a-f0-9]{16}$/;
const directory=path=>lstatSync(path,{throwIfNoEntry:false})?.isDirectory();
const present=dir=>directory(dir) && existsSync(join(dir,'meta.json')) && existsSync(join(dir,'report.json'));
const children=path=>readdirSync(path,{withFileTypes:true})
  .filter(d=>d.isDirectory() && shortId.test(d.name)).map(d=>d.name);
const put=(dir,file,data)=>writeFileSync(join(dir,file),JSON.stringify(data),{mode:0o600,flag:'wx'});
const missing='Отчёт не найден.';
const invalidCursor='Неверный курсор QA Journal. Начни поиск заново.';
const pageSize=20;
const maxPageBytes=512*1024;

// A run ID is unique only within a report. The final tie-breaker keeps
// identical timestamps and reused run IDs stable across service restarts.
function newest(a,b) {
  return b.started-a.started || b.ended-a.ended || b.run.localeCompare(a.run)
    || b.report.localeCompare(a.report);
}

function runCases(events) {
  const cases=new Map();
  for(const {case:id,platform} of events){
    if(!id)continue;
    if(!cases.has(id))cases.set(id,new Set());
    if(platform)cases.get(id).add(platform);
  }
  return Array.from(cases,([id,platforms])=>({id,platforms:[...platforms]}));
}

// The signed boundary remains usable after its report or run expires.
function pageStart(params,sign) {
  if(!params.size)return;
  const cursor=params.get('cursor');
  check(params.size===1 && cursor && /^[A-Za-z0-9_-]{44,256}$/.test(cursor),invalidCursor);
  const position=cursor.slice(0,-43);
  check(timingSafeEqual(Buffer.from(sign(position)),Buffer.from(cursor.slice(-43))),invalidCursor);
  const [started,ended,run,report]=JSON.parse(Buffer.from(position,'base64url').toString('utf8'));
  return {started,ended,run,report};
}

function pageEnd({started,ended,run,report},sign) {
  const position=Buffer.from(JSON.stringify([started,ended,run,report])).toString('base64url');
  return position+sign(position);
}

// Publish a non-empty directory in one rename. Even concurrent writers cannot
// replace an existing run or review. JSON field order is irrelevant on replay.
function append(parent,id,doc,summary) {
  const target=join(parent,id);
  const replay=()=>{
    check(directory(target) && isDeepStrictEqual(read(join(target,'data.json')),doc),
      'Эта запись уже существует с другими данными.',409);
    return 200;
  };
  if(existsSync(target))return replay();
  const tmp=mkdtempSync(join(parent,'.pending-'));
  try{
    put(tmp,'data.json',doc);
    if(summary)put(tmp,'summary.json',summary);
    renameSync(tmp,target);
    return 201;
  }catch(error){
    rmSync(tmp,{recursive:true,force:true});
    if(existsSync(target))return replay();
    throw error;
  }
}

export function createJournals(state,env,clock=Date.now) {
  const days=Number(env.QA_JOURNAL_RETENTION_DAYS??0);
  const minutes=Number(env.QA_JOURNAL_CLEANUP_MINUTES??60);
  const enabled=env.QA_JOURNAL_ENABLED==='1';
  check(Number.isSafeInteger(days) && days>=0 && days<=36500 && (!enabled || days>0),
    'Для QA Journal укажи срок хранения QA_JOURNAL_RETENTION_DAYS в днях.');
  check(Number.isSafeInteger(minutes) && minutes>=1 && minutes<=1440,
    'QA_JOURNAL_CLEANUP_MINUTES должен быть от 1 до 1440.');
  const lifetime=days*86400000;

  // A complete report is published with its private, per-report proof. Never
  // assign a legacy, imported or sample report to the first person asking.
  function prepare(dir,id,user) {
    if(!enabled)return;
    const root=join(dir,privateDir);
    mkdirSync(root,{mode:0o700});
    put(root,'owner.json',state.reportAuthor(id,user));
  }

  function active(root,run) {
    const path=join(root,run);
    if(!directory(path))return;
    const saved=read(join(path,'summary.json'));
    if(!saved || saved.info?.run!==run)return;
    const expiry=enabled?Math.min(saved.expires,saved.received+lifetime):saved.expires;
    if(clock()<expiry)return saved.info;
    // Expired data is inaccessible even if a filesystem error delays cleanup.
    try{rmSync(path,{recursive:true,force:true});}
    catch{console.warn('Не удалось очистить просроченный журнал.');}
  }

  function ownedRoot({dir,meta},user) {
    const root=join(dir,privateDir);
    if(!meta.sample && !meta.planfixId && present(dir) && directory(root) &&
      read(join(root,'owner.json'))===state.reportAuthor(meta.id,user))return root;
  }

  function byTask(store,user,task,params) {
    check(enabled,'Хранение QA Journal выключено.',403);
    number(task);
    const sign=position=>state.journalCursorTag(user,task,position);
    const after=pageStart(params,sign);
    const candidates=[];
    for(const entry of store.forTask(task)){
      const root=ownedRoot(entry,user);
      if(!root)continue;
      const {id:report,rid,tag}=entry.meta;
      for(const run of children(root)){
        const info=active(root,run);
        if(!info)continue;
        const {mode,started,ended,complete}=info;
        const item={report,run,mode,started,ended,complete,rid,tag};
        if(!after || newest(item,after)>0)candidates.push(item);
      }
    }
    candidates.sort(newest);
    // Load event bodies only for this page. Never merge in report checks,
    // other runs, reviews or the base document of a supplement.
    const runs=[];
    let bytes=0;
    for(const item of candidates.slice(0,pageSize)){
      const {report,run}=item;
      const doc=read(join(store.get(report).dir,privateDir,run,'data.json'));
      check(doc?.report===report && doc.run===run && (!doc.task || doc.task===task),
        'Не удалось прочитать прогон QA Journal.',500);
      const row={...item,cases:runCases(doc.events)};
      if(doc.base)row.base=doc.base;
      bytes+=Buffer.byteLength(JSON.stringify(row))+1;
      if(runs.length && bytes>maxPageBytes-512)break;
      runs.push(row);
    }
    const next=runs.length<candidates.length?pageEnd(runs.at(-1),sign):null;
    return {task,runs,next};
  }

  function open(store,user,id) {
    check(enabled,'Хранение QA Journal выключено.',403);
    const entry=store.get(id);
    const {meta}=entry;
    const root=ownedRoot(entry,user);
    check(root,missing,404);

    function runDir(run){
      check(shortId.test(run) && active(root,run),'Прогон не найден.',404);
      return join(root,run);
    }
    return {
      list(){
        const runs=children(root).map(run=>active(root,run)).filter(Boolean);
        runs.sort((a,b)=>b.started-a.started || b.ended-a.ended || b.run.localeCompare(a.run));
        return {runs};
      },
      save(doc,key){
        validateJournal(doc,key,meta);
        if(doc.base){
          const base=store.get(doc.base).meta;
          check(base.task===meta.task && !base.sample,'Исходный отчёт относится к другой задаче.');
        }
        const {run,mode,started,ended,complete}=doc;
        active(root,run);
        const received=clock();
        const status=append(root,run,doc,{received,expires:received+lifetime,info:{run,mode,started,ended,complete}});
        return {status,body:{report:id,run}};
      },
      get(run,params){
        const doc=read(join(runDir(run),'data.json'));
        check(doc?.report===id && doc.run===run,'Прогон не найден.',404);
        if(!params.size)return doc;
        const events=doc.events.filter(filters(params));
        const used=new Set(events.map(e=>e.source));
        return {...doc,events,sources:doc.sources.filter(s=>used.has(s.id))};
      },
      review(run,doc,key){
        const path=runDir(run);
        validateReview(doc,key);
        return {status:append(path,doc.id,doc),body:{id:doc.id}};
      },
      reviews(run,params){
        const path=runDir(run);
        const matches=filters(params);
        const reviews=children(path).sort().map(k=>read(join(path,k,'data.json'))).filter(matches);
        return {reviews};
      },
    };
  }

  // Respect deadlines already issued, even if new uploads are disabled.
  function startCleanup(store) {
    let busy=false,stopped=false;
    async function sweep(){
      if(busy || stopped)return;
      busy=true;
      try{
        for(const {id} of store.list()){
          if(stopped)return;
          const {dir}=store.get(id);
          const root=join(dir,privateDir);
          try{
            if(!directory(dir) || !directory(root))continue;
            if(!present(dir)){
              rmSync(root,{recursive:true,force:true});
              continue;
            }
            for(const entry of readdirSync(root,{withFileTypes:true})){
              if(!entry.isDirectory())continue;
              if(shortId.test(entry.name))active(root,entry.name);
              else if(/^\.pending-[\w-]{6}$/.test(entry.name))
                rmSync(join(root,entry.name),{recursive:true,force:true});
            }
          }catch{console.warn('Не удалось очистить каталог QA Journal.');}
          await yieldLoop();
        }
      }finally{busy=false;}
    }
    const tick=()=>sweep().catch(()=>console.warn('Не удалось запустить очистку QA Journal.'));
    void tick();
    const timer=setInterval(tick,minutes*60000);
    timer.unref();
    return ()=>{stopped=true;clearInterval(timer);};
  }
  return {prepare,open,byTask,startCleanup};
}
