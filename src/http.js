import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { check, Problem, read, digest } from './state.js';
import { mediaFile, mediaTypes } from './store.js';
import { snapshot } from './planfix.js';
import { qualityData } from './stats.js';

const root = fileURLToPath(new URL('../web/', import.meta.url));
// The shared proxy routes /r/<32 hex>/... to this service. No public data in the URL.
const statsPath='/r/'+digest('qa-bot/quality').slice(0,32)+'/stats/';
const MB = 1024 ** 2;
const json = 'application/json; charset=utf-8';
const html = 'text/html; charset=utf-8';
async function body(req, limit) {
  check(Number(req.headers['content-length'] || 0) <= limit, 'Слишком большой запрос.', 413);
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= limit, 'Слишком большой запрос.', 413);
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
function parse(value) {
  try { return JSON.parse(value); } catch { throw new Problem(400,'Нужен JSON.'); }
}
async function journalPayload(req) {
  const type=req.headers['content-type']??'';
  check(/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type)
    && !req.headers['content-encoding'],'Для QA Journal нужен JSON в UTF-8.',415);
  const bytes=await body(req,512*1024);
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {throw new Problem(422,'Проверь формат JSON и кодировку UTF-8.');}
}
async function payload(req) {
  const type = req.headers['content-type'] ?? '';
  if (/^application\/json\b/i.test(type)) return [parse(await body(req, MB)), new Map()];
  check(/^multipart\/form-data;/i.test(type), 'Нужен JSON или multipart/form-data.', 415);
  const bytes = await body(req, 64 * MB);
  let parts;
  try {
    parts = await new Response(bytes, { headers: { 'content-type':type } }).formData();
  } catch { throw new Problem(400,'Некорректная форма.'); }
  const files = new Map();
  const source = parts.get('report');
  check(typeof source === 'string' && Buffer.byteLength(source) <= MB && parts.getAll('report').length === 1, 'Нужно одно поле report до 1 МиБ.');
  for (const [key,file] of parts) {
    if (key === 'report') continue;
    check(key === 'file' && file instanceof File && /^[\w-][\w.-]{0,125}$/.test(file.name)
      && !files.has(file.name) && files.size < 24, 'Проверь список файлов и их имена.');
    files.set(file.name,mediaFile(Buffer.from(await file.arrayBuffer())));
  }
  return [parse(source),files];
}

export function accessLink(app, user, id) {
  app.store.get(id);
  return app.origin + '/open#' + app.state.ticket(user,id);
}

async function serve(req, res, path, mime) {
  check(existsSync(path), 'Файл не найден.', 404);
  const { size } = statSync(path);
  let start = 0, end = size - 1;
  res.setHeader('Content-Type',mime);
  if (mime.startsWith('video/')) {
    res.setHeader('Accept-Ranges','bytes');
    if (req.headers.range) {
      const range = req.headers.range.match(/^bytes=(\d+)-(\d*)$/);
      check(range, 'Неверный диапазон.', 416);
      start = Number(range[1]);
      if (range[2]) end = Math.min(end,Number(range[2]));
      check(start <= end, 'Неверный диапазон.', 416);
      res.statusCode = 206;
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    }
  }
  res.setHeader('Content-Length', end-start+1);
  await pipeline(createReadStream(path,{start,end}),res);
}

const omitHash = ({ fingerprint, ...publicMeta }) => publicMeta;
export function httpServer(app) {
  const { state, store, origin } = app;
  const secure = origin.startsWith('https://');
  const host = new URL(origin).host;
  const cookie = secure ? '__Secure-qabot' : 'qa';
  let uploads = 0;
  async function route(req,res) {
    const send = (value,status = 200,mime=json) => {
      res.writeHead(status,{'Content-Type':mime});
      res.end(mime === json ? JSON.stringify(value) : value);
    };
    const setSession = ({ report, session, stats }) => {
      const scope=stats?statsPath:'/r/';
      res.setHeader('Set-Cookie',cookie+'='+session+'; Path='+scope+'; HttpOnly; SameSite=Lax; Max-Age=28800'+(secure?'; Secure':''));
      if(stats)return statsPath+'?release='+stats;
      return '/r/' + report + '/';
    };
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data:");
    check(req.headers.host === host, 'Неверный адрес.', 403);
    const get = req.method === 'GET';
    check(get || req.method === 'POST', 'Метод не поддерживается.',405);
    if (!get && req.headers.origin) check(req.headers.origin === origin, 'Неверный источник.',403);
    const path = req.url.split('?')[0];
    if (get && path === '/healthz') return send({ ok:true });
    if (get && path === '/qa-bot/healthz') {
      const telegram = app.lastPoll === undefined ? undefined : Date.now() - app.lastPoll < 90000;
      return send({ok:true, service:'qa-bot', revision:app.revision, telegram});
    }
    if (get && path === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (get && app.demo && (path === '/' || (/^\/r\/[a-f0-9]{32}\/$/.test(path) && path !== '/r/' + app.demo.id + '/'))) {
      res.writeHead(302,{Location:'/r/' + app.demo.id + '/'});
      return res.end();
    }
    if (get && path === '/open') return send('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>QA Bot</title><body>Открываю QA Bot…<script type="module" src="/open.js"></script></body></html>',200,html);
    if (get && ['/open.js','/report.js','/report.css'].includes(path)) {
      return serve(req,res,join(root,path.slice(1)),path.endsWith('.css')?'text/css':'text/javascript');
    }
    if (!get && ['/api/session','/api/pair'].includes(path)) {
      check(req.headers['content-type']?.startsWith('application/json'), 'Нужен JSON.',415);
      const data = parse(await body(req,1024));
      if (path === '/api/pair') {
        const token=state.exchange(data?.code);
        const user=state.authenticate(token);
        send({token});
        // A failed Telegram notification cannot break or repeat a committed exchange.
        void Promise.resolve().then(()=>app.onPaired?.(user))
          .catch(()=>console.warn('Не удалось отправить подтверждение привязки.'));
        return;
      }
      return send({ path:setSession(state.enter(data?.ticket)) });
    }

    // The stats session is disjoint from report sessions, even if the cookie is copied.
    const page = path.match(/^\/r\/([a-f0-9]{32})\/(.*)$/);
    let user,bearer;
    if (get && page) {
      const key = req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(cookie+'='))?.slice(cookie.length+1);
      if(path.startsWith(statsPath)){
        state.session(key,true);
        const file=path.slice(statsPath.length);
        if(!file)return serve(req,res,join(root,'stats.html'),html);
        if(file==='data')return send(qualityData(app));
        check(['stats.js','stats-model.js','stats.css'].includes(file),'Файл не найден.',404);
        return serve(req,res,join(root,file),file.endsWith('.css')?'text/css':'text/javascript');
      }
      if (app.demo && page[1] === app.demo.id && !page[2]) {
        setSession(state.enter(state.ticket(app.demo.user, app.demo.id)));
        user = app.demo.user;
      } else user = state.session(key);
    } else {
      const match = req.headers.authorization?.match(/^Bearer (qa_[\w-]+)$/);
      check(match, 'Требуется QA Kit.',401);
      bearer=match[1];
      user = state.authenticate(bearer);
    }
    if (path === '/api/requests/unreported') {
      const params=new URL(req.url,origin).searchParams;
      if(get) return send(store.index.page(params));
      check(/^application\/json\b/i.test(req.headers['content-type']??''),'Нужен JSON.',415);
      check(uploads < 2,'Повтори отправку позже.',429);
      uploads++;
      try {
        const id=await store.backfill(parse(await body(req,64*1024)),params);
        const {rid,task,planfixId}=store.get(id).meta;
        return send({id,release:rid,task,bug:planfixId});
      } finally { uploads--; }
    }
    if (!get && path === '/api/reports') {
      check(uploads < 2, 'Повтори отправку позже.', 429);
      uploads++;
      try {
        const [input,files] = await payload(req);
        const id = await store.save(user,req.headers['idempotency-key'],input,files);
        return send({id},201);
      } finally { uploads--; }
    }
    if (get && path === '/api/reports') return send(store.list().slice(0,50).map(omitHash));
    if (get && path === '/api/releases' && new URL(req.url,origin).searchParams.get('view')==='stats') {
      return send(qualityData(app));
    }
    if (get && path === '/api/releases') return send(state.releases().map(id => {
      const data = snapshot(state,id);
      return {id,tag:data?.tag,status:data?.status,updated:data?.updated,durationMs:data?.durationMs,requests:data?.requests,
        syncFailure:app.sync?.failure(id),
        testers:new Set(data?.tasks.flatMap(t=>t.tests.map(v=>v.tester?.id).filter(Boolean))).size,
        tasks:data?.tasks.map(t=>({id:t.id,name:t.name,status:t.status,updated:t.updated,bugs:t.bugs.length}))};
    }));
    const receipt = path.match(/^\/api\/requests\/([\w-]{12,100})$/);
    if (get && receipt) return send({id:store.receipt(user,receipt[1])});
    // Only the authenticated API has these routes. Browser sessions and report
    // tickets cannot be used even by the author to read the private directory.
    const taskJournals=path.match(/^\/api\/tasks\/([^/]+)\/journals$/);
    if(taskJournals){
      check(get,'Метод не поддерживается.',405);
      return send(app.journals.byTask(store,user,taskJournals[1],new URL(req.url,origin).searchParams));
    }
    const journal=path.match(/^\/api\/reports\/([a-f0-9]{32})\/journals(?=\/|$)(.*)$/);
    if(journal){
      const [,id,suffix]=journal;
      const access=app.journals.open(store,user,id);
      const target=suffix.match(/^(?:\/([a-f0-9]{16})(\/reviews)?)?$/);
      check(target,'Маршрут не найден.',404);
      const [,run,reviews]=target;
      const params=new URL(req.url,origin).searchParams;
      check(!params.size || (get && run),'Фильтры доступны только при чтении прогона или разборов.');
      if(get){
        if(!run)return send(access.list());
        return send(reviews?access.reviews(run,params):access.get(run,params));
      }
      check(!run || reviews,'Прогон нельзя изменить.',405);
      check(uploads<2,'Повтори отправку позже.',429);
      uploads++;
      try{
        const doc=await journalPayload(req);
        const key=req.headers['idempotency-key'];
        // The user may have revoked the device during a slow upload.
        const current=app.journals.open(store,state.authenticate(bearer),id);
        const result=reviews?current.review(run,doc,key):current.save(doc,key);
        return send(result.body,result.status);
      }finally{uploads--;}
    }
    const match = page ?? path.match(/^\/api\/reports\/([a-f0-9]{32})(?:\/(.*))?$/);
    check(match,'Маршрут не найден.',404);
    const [,id,part] = match;
    const {dir,meta,view} = store.get(id);
    if (!get && part === 'open') return send({url:accessLink(app,user,id)});
    check(get,'Маршрут не найден.',404);
    if (!part && page) return view ? send(view('index.html'),200,html) : serve(req,res,join(dir,'index.html'),html);
    if (!part) return send(omitHash(meta));
    if (['report.json','templates.json','report.md'].includes(part)) {
      const mime=part.endsWith('.md')?'text/markdown; charset=utf-8':json;
      return view ? send(view(part),200,mime) : serve(req,res,join(dir,part),mime);
    }
    const item = part.match(/^items\/([\w.-]{1,80})$/);
    if (item && !page) {
      const report=view ? view('report.json') : read(join(dir,'report.json'));
      const row = report.items.find(b => b.id === item[1]);
      check(row,'Пункт не найден.',404);
      return send(row);
    }
    const media = part.match(/^media\/([a-f0-9]{64}\.(png|jpg|gif|webp|mp4|webm))$/);
    check(media,'Файл не найден.',404);
    return serve(req,res,join(dir,'media',media[1]),mediaTypes[media[2]]);
  }
  return createServer({requestTimeout:90000, headersTimeout:10000},(req,res) => {
    route(req,res).catch(error => {
      if (res.headersSent) return res.destroy();
      const expected = error instanceof Problem;
      if (!expected) console.error('HTTP request failed',error.code || error.name);
      res.writeHead(expected ? error.status : 500,{'Content-Type':json});
      res.end(JSON.stringify({error: expected ? error.message : 'Ошибка обработки запроса.'}));
    });
  });
}
