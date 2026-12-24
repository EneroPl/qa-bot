import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { check, digest, read } from './state.js';
import { snapshot } from './planfix.js';
import { isDevelopmentFix, normalize, prepare, restoreEvidence } from './report.js';
import { render } from './render.js';
import { bugIndex, descriptionReport, facts } from './backfill.js';

export const mediaTypes = { png:'image/png', jpg:'image/jpeg', gif:'image/gif', webp:'image/webp', mp4:'video/mp4', webm:'video/webm' };
export function mediaFile(bytes) {
  check(bytes.length > 12 && bytes.length <= 32 * 1024 * 1024, 'Размер файла должен быть до 32 МиБ.', 413);
  const signature = bytes.toString('hex', 0, 12);
  const type = signature.startsWith('89504e470d0a1a0a') ? 'png'
    : signature.startsWith('ffd8ff') ? 'jpg'
    : /^47494638(37|39)61/.test(signature) ? 'gif'
    : /^52494646.{8}57454250/.test(signature) ? 'webp'
    : /^.{8}66747970/.test(signature) ? 'mp4'
    : signature.startsWith('1a45dfa3') ? 'webm' : null;
  check(type, 'Допустимы PNG, JPEG, GIF, WebP, MP4 и WebM.', 415);
  return { name: digest(bytes) + '.' + type, mime: mediaTypes[type], bytes };
}

function resolve(state, input) {
  const candidates = [];
  for (const rid of state.releases()) {
    const release = snapshot(state, rid);
    if (!release || (input.release && ![rid,release.tag].includes(String(input.release)))) continue;
    for (const task of release.tasks) {
      if (input.task != null ? String(input.task) === task.id :
        typeof input.title === 'string' && task.name.trim().toLowerCase() === input.title.trim().toLowerCase()) {
        candidates.push({ task, release });
      }
    }
  }
  check(candidates.length === 1, 'Укажи точные ID задачи и релиза из загруженного списка.', 409);
  return candidates[0];
}

const dirs = (path, pattern) => !existsSync(path) ? [] :
  readdirSync(path, { withFileTypes: true }).filter(e => e.isDirectory() && pattern.test(e.name)).map(e => e.name);

function counts(items) {
  const bugs=items.filter(item=>item.kind==='bug');
  const fixedBugs=bugs.filter(isDevelopmentFix).length;
  return {bugs:bugs.length-fixedBugs,fixedBugs};
}

// Rebuild legacy views on demand. Never rewrite published reports or their media.
const reportVersion=4;
function storedReport(dir,meta) {
  if(meta.reportVersion>=reportVersion && meta.fixedBugs!=null)return {dir,meta};
  const document=join(dir,'report.json');
  if(meta.bugs && meta.fixedBugs==null) {
    try {
      const saved=read(document);
      if(saved?.id===meta.id)meta={...meta,...counts(saved.items)};
    } catch { /* Preserve the original counts if the document is unavailable. */ }
  }
  return {dir,meta,view(part) {
    // Version 4 only changes the HTML. Keep serving the existing data and retest templates.
    if(part!=='index.html' && (meta.reportVersion>=3 || meta.planfixId)){
      return part.endsWith('.json') ? read(join(dir,part)) : readFileSync(join(dir,part),'utf8');
    }
    try {
      const report=read(document);
      check(report?.id===meta.id && report.task===meta.task && report.rid===meta.rid,'Несовпадение отчёта.');
      if((meta.reportVersion??1)<2){
        let source;
        try {source=read(join(dir,'source.json'));} catch { /* Optional in old archives. */ }
        if(source)restoreEvidence(report,source);
      }
      if(part==='report.json')return report;
      const compiled=prepare(report);
      if(part==='templates.json')return compiled.templates;
      return part==='report.md' ? compiled.markdown : render(report,compiled.sections);
    } catch {
      // Even if the input predates the current renderer, the original files remain readable.
      return part.endsWith('.json') ? read(join(dir,part)) : readFileSync(join(dir,part),'utf8');
    }
  }};
}

export function store(state, journals) {
  const reports = new Map(), pending = new Map();
  const digits = /^[1-9]\d{0,9}$/;
  for (const rid of dirs(state.root, digits)) {
    for (const task of dirs(join(state.root,rid), digits)) {
      const qa = join(state.root, rid, task, 'qa');
      for (const id of dirs(qa, /^[a-f0-9]{32}$/)) {
        const dir = join(qa, id);
        const meta = read(join(dir,'meta.json'));
        if (meta?.id === id) reports.set(id,storedReport(dir,meta));
      }
    }
  }
  function list(withSample=false) {
    return [...reports.values()].map(({meta}) => meta).filter(m=>withSample || !m.sample)
      .sort((a,b) => Number(!!a.sample)-Number(!!b.sample) || b.date.localeCompare(a.date));
  }
  // Archived releases remain searchable. No global sort or recent-report limit.
  function* forTask(task) {
    for(const entry of reports.values())if(entry.meta.task===task)yield entry;
  }
  function get(id) {
    check(reports.has(id), 'Отчёт не найден.', 404);
    return reports.get(id);
  }
  function requestId(user, key) {
    check(typeof key === 'string' && /^[\w-]{12,100}$/.test(key), 'Нужен Idempotency-Key от 12 до 100 символов.');
    return digest(user + ':' + key).slice(0,32);
  }
  const index=bugIndex(state,{list,get,has:id=>reports.has(id)});
  index.rebuild();
  async function publish(id, fingerprint, input, files, {sample,entry,user}={}) {
    const { task, release } = entry ?? sample ?? resolve(state, input);
    const report = entry ? descriptionReport(entry,input) : normalize(input, task, release, id, files);
    const compiled = prepare(report);
    const page = render(report, compiled.sections);
    const meta = { id, fingerprint, reportVersion, rid: release.id, task: task.id, title: task.name, tag: release.tag,
      date: report.date, ...counts(report.items), ...(sample && {sample:true}),
      ...(entry && {source:'planfix',planfixId:entry.bug.id}) };
    const parent = join(state.root, release.id, task.id, 'qa');
    const dir = join(parent, id);
    await mkdir(parent, { recursive: true });
    const tmp = await mkdtemp(join(parent, '.writing-'));
    try {
      if(user!=null) journals?.prepare(tmp,id,user);
      await mkdir(join(tmp, 'media'));
      for (const [name,bytes] of new Map([...files.values()].map(f => [f.name, f.bytes]))) {
        await writeFile(join(tmp,'media',name), bytes);
      }
      for (const [name,body] of Object.entries({
        'meta.json': meta, 'source.json': input, 'report.json': report, 'templates.json': compiled.templates,
        'report.md': compiled.markdown, 'index.html': page,
      })) await writeFile(join(tmp, name), typeof body === 'string' ? body : JSON.stringify(body));
      // No await between the final revision check and the atomic publication.
      if(entry) index.resolve(input,true);
      renameSync(tmp, dir);
      reports.set(id, { dir, meta });
      if(entry) index.applied(meta);
      else if(!sample) index.rebuild();
      return id;
    } catch (e) {
      await rm(tmp, { recursive: true, force: true });
      throw e;
    }
  }
  function once(id,fingerprint,work) {
    const previous = reports.get(id)?.meta ?? pending.get(id);
    if (previous) {
      check(previous.fingerprint === fingerprint, 'Ключ уже использован для другого отчёта.', 409);
      return previous.job ?? Promise.resolve(id);
    }
    const job = work().finally(() => pending.delete(id));
    pending.set(id, { fingerprint, job });
    return job;
  }
  function save(user, key, input, files = new Map()) {
    check(input && typeof input === 'object' && !Array.isArray(input), 'Нужен объект отчёта.');
    const attachments = [...files].map(([name, f]) => [name, f.name]).sort();
    const fingerprint = digest(JSON.stringify([input,attachments]));
    const id = requestId(user, key || fingerprint);
    return once(id,fingerprint,()=>publish(id,fingerprint,input,files,{user}));
  }
  function backfill(body,params) {
    const input=facts(body);
    if(params) index.checkTarget(params,input.bug);
    const id=input.revision, fingerprint=digest(JSON.stringify(input));
    return once(id,fingerprint,()=>publish(id,fingerprint,input,new Map(),{entry:index.resolve(input)}));
  }
  async function ensureSample() {
    const asset=name=>new URL('./demo/'+name,import.meta.url);
    const input=read(asset('report.json'));
    const files=new Map(['inbox.png','invite.webm'].map(name=>[name,mediaFile(readFileSync(asset(name)))]));
    const fingerprint=digest(JSON.stringify(['sample-v1',input,...[...files.values()].map(f=>f.name)]));
    const id=fingerprint.slice(0,32);
    const sample={task:{id:'901',name:'Учебная задача · Уведомления о встречах'},release:{id:'sample',tag:'Учебный пример'}};
    const dir=join(state.root,'sample','901','qa',id);
    const meta=read(join(dir,'meta.json'));
    if(meta?.sample && meta.id===id) {
      reports.set(id,storedReport(dir,meta));
      return id;
    }
    return publish(id,fingerprint,input,files,{sample});
  }
  return { list, forTask, get, save, index, backfill, ensureSample, receipt: (user,key) => get(requestId(user,key)).meta.id };
}
