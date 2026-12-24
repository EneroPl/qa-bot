import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { check, read } from './state.js';
import { filters, validateJournal, validateReview } from './journal-schema.js';

const privateDir='.journals';
const shortId=/^[a-f0-9]{16}$/;
const directory=path=>lstatSync(path,{throwIfNoEntry:false})?.isDirectory();
const present=dir=>directory(dir) && existsSync(join(dir,'meta.json')) && existsSync(join(dir,'report.json'));
const children=path=>readdirSync(path,{withFileTypes:true})
  .filter(d=>d.isDirectory() && shortId.test(d.name)).map(d=>d.name);
const put=(dir,file,data)=>writeFileSync(join(dir,file),JSON.stringify(data),{mode:0o600,flag:'wx'});
const missing='Отчёт не найден.';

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

  function open(store,user,id) {
    check(enabled,'Хранение QA Journal выключено.',403);
    const {dir,meta}=store.get(id);
    const root=join(dir,privateDir);
    check(!meta.sample && !meta.planfixId && present(dir) && directory(root) &&
      read(join(root,'owner.json'))===state.reportAuthor(id,user),missing,404);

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
  return {prepare,open,startCleanup};
}
