import { check } from './state.js';
import { systemFields, systemInfo } from './report.js';

const fields=['schema','report','run','task','skill','mode','started','ended','sources','events','complete','base'];
const eventFields=['kind','origin','text','case','platform','at','source','status','attempt',
  'systemIndex','bug','evidence','system','phase','effect'];
const reviewFields=['id','case','platform','finding','evidence','cause','prevention','verification'];
const kinds=new Set(['scope','plan','change','setup','action','observe','gap','decision','cleanup','delivery']);
const origins=new Set(['manual','driver','test','user','kit','summary']);
const modes=new Set(['full','quick','bug','supplement','regression']);
const shortId=/^[a-f0-9]{16}$/;
const reportId=/^[a-f0-9]{32}$/;
const reference=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;
const platform=/^(?:pc|mobile|backend|ios|android|a14|a16|a17)$/;

// Reject the whole request. Never log, echo or silently edit a submitted observation.
const unsafe=[
  /[\x00-\x1f\x7f\ud800-\udfff\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u,
  /@[\p{L}\p{N}_-]+|(?:\+?\d[\s().-]*){10,15}(?!\d)/u,
  /(?:\b(?:gh[pousr]_|github_pat_|sk-|qa_)[\w-]{12,}|\d{7,}:[\w-]{24,}|-----BEGIN |eyJ[\w-]+\.[\w-]+\.)/i,
  /(?:bearer|basic)\s+\S+|(?:cookie|password|passwd|authorization|token|secret|api[-_ ]?key|пароль|токен|ключ доступа|код привязки|telegram[_ ]?id|chat[_ ]?id|serial|imei|фио)["']?\s*[:=]/i,
  /(?:^|[^\p{L}\d])(?:cookie|password|passwd|authorization|token|secret|planfixauth|access[-_]?token|api[-_]?key|пароль|токен|секрет|device[_-]?id|user[_-]?id|serial(?:number)?)(?=\s|[:=])/iu,
  /[a-z]+:\/\/|www\.|\/open#|[a-z]:[\\/]|\\\\|(?:^|\s)\/[^\s/]+\/|\/(?:home|users|root|tmp|var|private|mnt|etc|opt)\//i,
  /\b(?:[a-z0-9_-]{32}|[a-z0-9_-]{42,})\b/i,
  /(?:<\s*[!/?a-z][^>]*>|&lt;\/?[a-z]|data:\S*;base64|base64,|[a-z0-9+/]{96,}={0,2}|!\[[^\]]*\]\()/i,
  /(?:^|\W)(?:GET|POST|HEAD|PUT|PATCH|OPTIONS|DELETE)\s+\/|HTTP\/\d|(?:^|\s)(?:host|content-type|set-cookie|user-agent|x-api-key|assistant|system|developer|user|пользователь|ассистент|рассуждения|chain.of.thought)\s*:/i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
];

function shape(value,allowed){
  check(value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).every(k=>allowed.includes(k)),'Проверь поля QA Journal.');
}
function text(value,limit=1000){
  check(typeof value==='string' && value.trim() && value.length<=2*limit && [...value].length<=limit,
    'Проверь текст и длину полей QA Journal.');
  const normalized=value.normalize('NFKC');
  check(!unsafe.some(pattern=>pattern.test(normalized)),
    'Убери личные и служебные данные, ссылки, разметку и вложения из QA Journal.');
}
function identifier(value,pattern=reference){
  check(typeof value==='string' && pattern.test(value),'Проверь идентификаторы QA Journal.');
  text(value,80);
}
function timestamp(n){
  return Number.isSafeInteger(n) && n>0 && n<1e13;
}
function system(value,client){
  shape(value,['platform','deviceType','viewport',...systemFields]);
  if('viewport' in value){
    shape(value.viewport,['width','height']);
    check(['pc','mobile'].includes(value.platform),'Размер окна доступен для браузера.');
  }
  for(const key of systemFields)if(key in value)text(value[key],240);
  const info=systemInfo(value);
  if(client){
    const version=/^a\d+$/.test(client)?client.slice(1):null;
    check(version?info.platform==='android' && info.osVersion?.split('.')[0]===version:
      info.platform===client,'Система не совпадает с платформой события.');
  }
}

export function filters(params) {
  for(const key of params.keys()){
    check(['case','platform'].includes(key) && params.getAll(key).length===1,'Проверь фильтры QA Journal.');
    identifier(params.get(key),key==='platform'?platform:reference);
  }
  const pairs=[...params];
  return row=>pairs.every(([key,value])=>!(key in row) || row[key]===value);
}

export function validateJournal(doc,key,meta){
  shape(doc,fields);
  check(doc.schema===1 && doc.report===meta.id && typeof doc.run==='string' &&
    shortId.test(doc.run) && doc.run===key,'Проверь отчёт, прогон и Idempotency-Key.');
  if('task' in doc)check(typeof doc.task==='string' && doc.task===meta.task,'Номер задачи расходится с отчётом.');
  if('base' in doc)check(typeof doc.base==='string' && reportId.test(doc.base) &&
    doc.base!==doc.report,'Проверь ссылку на исходный отчёт.');
  check(typeof doc.skill==='string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(doc.skill) &&
    modes.has(doc.mode),'Проверь версию QA Kit и режим проверки.');
  check(timestamp(doc.started) && timestamp(doc.ended) && doc.started<=doc.ended &&
    typeof doc.complete==='boolean','Проверь период и полноту прогона.');
  check(Array.isArray(doc.sources) && Array.isArray(doc.events) && doc.events.length<=3000,
    'Нужны источники и не более 3000 событий.');
  const sources=new Set();
  for(const row of doc.sources){
    shape(row,['id','label','revision']);
    identifier(row.id);
    check(!sources.has(row.id),'Повторяется идентификатор источника.');
    sources.add(row.id);
    text(row.label);
    if('revision' in row)text(row.revision);
  }
  let last=doc.started;
  for(const row of doc.events){
    shape(row,eventFields);
    check(kinds.has(row.kind) && origins.has(row.origin),'Проверь вид события и его происхождение.');
    text(row.text);
    for(const field of ['case','bug','evidence','effect'])if(field in row)identifier(row[field]);
    if('platform' in row)identifier(row.platform,platform);
    if('source' in row)check(sources.has(row.source),'Событие ссылается на неизвестный источник.');
    if('phase' in row)check(['transition','final'].includes(row.phase),'Проверь фазу события.');
    if('status' in row)text(row.status);
    if('at' in row){
      check(timestamp(row.at) && row.at>=last && row.at<=doc.ended,'Проверь последовательность событий.');
      last=row.at;
    }
    if('attempt' in row)check(Number.isSafeInteger(row.attempt) && row.attempt>=1,'Проверь номер попытки.');
    if('systemIndex' in row)check(Number.isSafeInteger(row.systemIndex) && row.systemIndex>=0,
      'Проверь индекс конфигурации.');
    if('system' in row)system(row.system,row.platform);
  }
}

export function validateReview(doc,key){
  shape(doc,reviewFields);
  check(typeof doc.id==='string' && shortId.test(doc.id) && doc.id===key,'Проверь ID разбора и Idempotency-Key.');
  identifier(doc.case);
  identifier(doc.platform,platform);
  for(const field of reviewFields.slice(3))text(doc[field]);
}
