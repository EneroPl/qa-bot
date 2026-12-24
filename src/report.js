import { check, number } from './state.js';
import { kitDevices, kitVariant, kitTextOnly } from './devices.js';
import { configuration, systemPlatforms } from './configuration.js';
import { normalizeCases } from './case-materials.js';

export const fixedHeading = 'Баги, исправленные в ходе проверки';
export const isDevelopmentFix = item => item.kind === 'bug' &&
  item.foundDuringDevelopment === true && item.fixedDuringDevelopment === true;

export const platforms = { pc: 'ПК', mobile: 'Мобильный веб', android: 'Android', ios: 'iOS', a14: 'Android 14', a16: 'Android 16', backend: 'Бэкенд', unknown:'Платформа не указана', web:'Веб', app:'Приложение' };
export const marks = { pass: 'Пройдено', fail: 'Ошибка', blocked: 'Блок', skip: 'Пропуск', unknown: 'Нет данных', partial: 'Частично', na: 'Неприменимо', note: 'Заметка' };
export const label = key => Object.hasOwn(platforms, key) ? platforms[key] : key;
const text = v => typeof v === 'string' ? v.trim() : '';
const required = (value, name, max = 20000) => {
  check(text(value) && value.length <= max, 'Проверь поле ' + name);
  return text(value);
};
const list = v => {
  check(Array.isArray(v) && v.length <= 300, 'Нужен массив до 300 элементов.');
  return v;
};
const record = data => data && typeof data === 'object' && !Array.isArray(data);
const androidVersion = key => key==='a14' ? '14' : key==='a16' ? '16' : '';
const family = key => androidVersion(key) ? 'android' : key;
export const systemFields = ['model','os','osVersion','browser','browserVersion','appVersion','build',
  'environment','backendEnvironment','branch','locale'];
export function systemInfo(value) {
  check(record(value) && ['pc','mobile','android','ios','backend','unknown'].includes(family(value.platform))
    && ['desktop','phone','tablet','server','unknown'].includes(value.deviceType),
  'Проверь platform и deviceType в systems бага.');
  const result = { platform:family(value.platform), deviceType:value.deviceType };
  for (const key of systemFields) {
    if (value[key]!=null) result[key]=required(value[key],'systems.'+key,256);
  }
  const version=androidVersion(value.platform);
  if(version) {
    result.osVersion??=version;
    check(result.osVersion.split('.')[0]===version,'Версия Android не совпадает с платформой.');
  }
  if (value.viewport!=null) {
    const {width,height}=value.viewport;
    check([width,height].every(n=>Number.isSafeInteger(n)&&n>0),'Проверь размеры systems.viewport.');
    result.viewport={width,height};
  }
  return result;
}
const steps = v => Array.isArray(v) ? v.map((s,i) => (i+1) + '. ' + required(s, 'steps')).join('\n') : text(v);
const env = v => record(v) ? Object.entries(v).map(([k,s]) => k + ' — ' + text(s)).join('\n') : text(v);

// Keep the original configuration order. Only the bug's own systems can be referenced.
function retestRecords(bugs,rows) {
  const byId=new Map(bugs.map(b=>[b.id,b]));
  const records=list(rows).map(row=>{
    const bug=byId.get(row?.bug);
    check(bug && text(row.platform) && text(row.status),'Проверь привязку ретеста.');
    const entry={bug:bug.id,platform:text(row.platform),status:text(row.status)};
    for(const key of ['time','build','note'])if(text(row[key]))entry[key]=text(row[key]);
    if(Object.hasOwn(row,'systemIndex')) {
      const i=row.systemIndex;
      const system=Number.isSafeInteger(i) && i>=0 && bug.systems?.[i];
      const version=androidVersion(entry.platform);
      check(system && system.platform===family(entry.platform) && (!version || system.osVersion?.split('.')[0]===version),
        'Проверь systemIndex и платформу ретеста '+bug.id+'.');
      entry.systemIndex=i;
    }
    return entry;
  });
  for(const bug of bugs) {
    bug.retests=records.filter(row=>row.bug===bug.id);
    bug.history=bug.retests.map(row=>{
      const system=bug.systems?.[row.systemIndex];
      const config=system && ['№'+(row.systemIndex+1),system.browser,system.browserVersion,system.model,
        !androidVersion(row.platform) && system.os, !androidVersion(row.platform) && system.osVersion].filter(Boolean).join(' ');
      return [row.time,label(row.platform),config,row.status,row.build && 'Сборка ретеста — '+row.build,row.note]
        .filter(Boolean).join(' · ');
    });
  }
  return records;
}

export function buildFields(report) {
  if(!report.branch && !report.frontend && !report.backend)return report.build ? [['Сборка',report.build]] : [];
  return [['Ветка',report.branch],['Фронтенд',report.frontend],['Бэкенд',report.backend]].filter(([,value])=>value);
}

// Enrich legacy views only from explicitly saved fields, never from history text.
export function restoreEvidence(report,source) {
  for(const key of ['branch','frontend','backend'])if(text(source[key]))report[key]=text(source[key]);
  for(const [i,check] of report.checks.entries()){
    const original=source.checks?.[i];
    if(!original || (original.id??'C-'+(i+1))!==check.id)continue;
    for(const [key,cell] of Object.entries(check.cells)){
      const method=text(original.cells?.[key]?.method);
      if(method)cell.method=method;
    }
  }
  if(!report.retests && source.retests?.length) {
    try {
      report.retests=retestRecords(report.items.filter(b=>b.kind==='bug'),source.retests);
    } catch { /* If legacy references are invalid, keep the original readable history. */ }
  }
  return report;
}

export function normalize(input, task, release, id, files) {
  const ids = new Set(), used = new Set();
  function unique(value) {
    check(typeof value === 'string' && /^[\w.-]{1,80}$/.test(value) && !ids.has(value), 'Проверь ID и повторы в отчёте.');
    ids.add(value);
    return value;
  }
  const checks = list(input.checks).map((c,i) => {
    check(record(c) && record(c.cells) && Object.keys(c.cells).length, 'Нужны результаты по платформам.');
    const cells = {};
    for (const [key, cell] of Object.entries(c.cells)) {
      const status = cell?.status ?? cell;
      check(/^[a-z][\w-]{0,23}$/.test(key) && typeof status === 'string' && Object.hasOwn(marks, status), 'Неизвестная платформа или статус.');
      const method=text(cell.method);
      cells[key] = { status, detail: text(cell.detail), ...(method && {method}) };
    }
    return { id: unique(c.id ?? 'C-' + (i+1)), name: required(c.name, 'checks.name', 500), cells,
      actions: steps(c.actions), expected: text(c.expected), precondition: text(c.precondition), role: text(c.role) };
  });
  check(checks.length, 'Нужна хотя бы одна проверка.');
  const bugs = list(input.issues ?? []).map((b,i) => {
    check(record(b), 'Проверь формат бага.');
    if (b.criterion) check(checks.some(c => c.id === b.criterion), 'Неизвестная проверка.');
    if (b.variants != null) {
      check(record(b.variants), 'Нужен объект variants.');
      for (const [device, part] of Object.entries(b.variants)) {
        check(['all','web','app','pc','mobile','backend','android','a14','a16','ios'].includes(device) && record(part), 'Проверь варианты шагов.');
      }
    }
    check(list(b.platforms ?? []).every(k => typeof k === 'string' && /^[a-z][\w-]{0,23}$/.test(k)), 'Проверь платформы бага.');
    const systems = list(b.systems ?? []).map(systemInfo);
    const item = { ...b, systems, id: unique(b.id ?? 'B-' + (i+1)), kind: 'bug', title: required(b.title, 'title', 500),
      priority: text(b.priority), severity: text(b.severity), summary: text(b.summary), history: [] };
    if (b.planfixId!=null) item.planfixId=number(b.planfixId);
    if (!item.platforms?.length && systems.length) {
      item.platforms=[...new Set(systems.map(s=>s.platform).filter(p=>p!=='unknown'))];
    }
    check(item.summary || text(b.actual) || Object.values(b.variants ?? {}).some(v => text(v.actual)), 'Нужен факт или описание бага.');
    return item;
  });
  const questions = list(input.questions ?? []).map((value,i) => {
    const q = typeof value === 'string' ? { text: value } : value;
    check(record(q) && ['design','developer'].includes(q.to ?? 'design'), 'Адресат вопроса — design или developer.');
    return { ...q, id: unique(q.id ?? 'Q-' + (i+1)), kind: q.to ?? 'design',
      title: required(q.text, 'questions.text', 1200), summary: text(q.reason) };
  });
  const items = [...bugs, ...questions];
  const retests=retestRecords(bugs,input.retests??[]);
  for (const item of items) {
    item.attachments = list(item.attachments ?? []).map(a => {
      check(record(a) && files.has(a.file), 'Отсутствует вложение из отчёта.');
      const { name, mime } = files.get(a.file);
      used.add(a.file);
      const device = a.device ?? 'all';
      check(['all', 'pc', 'android', 'ios', 'app', 'web'].includes(device), 'Проверь устройство вложения.');
      return { name, mime, device, label: text(a.label) || a.file };
    });
  }
  check(used.size === files.size, 'Привяжи каждый файл к багу или вопросу.');
  const devices = [...new Set(checks.flatMap(c => Object.keys(c.cells)))];
  check(devices.length <= 16, 'Слишком много платформ.');
  return {
    id, rid: release.id, task: task.id, title: task.name, tag: release.tag, devices,
    ...(input.testCases!==undefined && {testCases:normalizeCases(input.testCases,bugs)}),
    date: new Date().toISOString(), build: text(input.branch) || text(input.frontend),
    branch:text(input.branch), frontend:text(input.frontend), backend:text(input.backend), retests,
    decision: text(input.recap?.decision) || text(input.decision) || text(input.summary),
    context: text(input.context), checks, items,
  };
}

function variant(item,device) {
  const v = item.variants ?? {};
  const key=family(device);
  const specific = ['pc','mobile'].includes(key) ? v.web : ['android','ios'].includes(key) ? v.app : undefined;
  return {...specific,...v[key],...v[device]};
}

function fields(data,original=false){
  return [
    ['Исходное окружение',env(data.environment),'environment'],
    ['Шаги воспроизведения',steps(data.steps),'steps'],
    ['Ожидаемый результат',text(data.expected),'expected'],
    [original?'Исходный факт':'Фактический результат',text(data.actual),'actual'],
    ['Воспроизведение',text(data.reproduced),'reproduced'],
  ].filter(([,value])=>value);
}

// The source report describes observed platforms. A template for a different
// retest target must not add that target to the list of observations.
function observations(item) {
  const declared=new Set(item.platforms??[]);
  const android=new Set();
  for(const system of item.systems??[]){
    if(system.platform==='android'){
      const alias='a'+system.osVersion?.split('.')[0];
      android.add(androidVersion(alias) && (declared.has(alias)||item.variants?.[alias]) ? alias : 'android');
    }else{
      declared.add(system.platform);
    }
  }
  // QA Kit supplies the generic Android platform even for version-specific systems.
  if(android.size && !android.has('android'))declared.delete('android');
  for(const key of android)declared.add(key);
  if(declared.size===1 && declared.has('unknown'))declared.clear();
  const base={...item,...item.variants?.all};
  const devices=declared.size?[...declared]:['all',...Object.keys(item.variants??{}).filter(k=>k!=='all')];
  const groups=new Map();
  for(const device of devices){
    const extra=variant(item,device);
    const rows=fields({...base,...extra},true);
    if(!rows.length)continue;
    const key=JSON.stringify(rows);
    if(!groups.has(key))groups.set(key,{devices:[],fields:rows});
    if(device!=='all')groups.get(key).devices.push(device);
  }
  return [...groups.values()];
}

export function reproductionFields(item, device, automatic=false) {
  const selected=variant(item,device);
  const base={...item,...item.variants?.all};
  const matched=!item.platforms?.length || item.platforms.some(p=>family(p)===device);
  const data={...base,...selected};
  if(!automatic && !matched && !item.variants?.all){
    data.environment=selected.environment;
    data.steps=selected.steps;
  }
  if(automatic)delete data.environment;
  return fields(data).map(([name,value])=>[
    name, ['Исходное окружение','Шаги воспроизведения'].includes(name)
      ? kitVariant(kitTextOnly(value),device) : kitTextOnly(value),
  ]).filter(([,value])=>value);
}

function formatItem(item,common,variants,facts,target='all',original=false) {
  const content=original ? value=>value : kitTextOnly;
  const blocks=common.map(([name,value])=>name+'\n'+kitVariant(value,target));
  if(target==='all'){
    for(const group of variants){
      if(group.devices.length)blocks.push(group.devices.map(label).join(' / '));
      for(const [name,value] of group.fields)blocks.push(name+'\n'+content(value));
    }
  }else{
    const rows=reproductionFields(item,target);
    if(!rows.some(([key])=>key==='Шаги воспроизведения') &&
        variants.some(v=>v.fields.some(([key])=>key==='Шаги воспроизведения'))){
      blocks.push('Для этой платформы нет отдельных шагов. Уточни сценарий перед проверкой.');
    }
    for(const [name,value] of rows)blocks.push(name+'\n'+value);
  }
  for(const [name,value] of facts)blocks.push(name+'\n'+content(value));
  const kind = { bug: 'Баг', design: 'Вопрос дизайнеру', developer: 'Вопрос разработчику' }[item.kind];
  return '## ' + kind + ' ' + item.id + '\n' + [item.title,...blocks].join('\n\n')
    .split('\n').map(l => '> ' + l).join('\n');
}

export function prepare(report) {
  const sections = report.items.map(item => {
    const fixed = isDevelopmentFix(item);
    const fix = fixed ? text(item.developmentFix) : '';
    let summary = item.kind==='bug' ? text(item.summary) : text(item.reason) || text(item.summary);
    // QA Kit appends the fix to summary. Split that exact suffix for display only.
    if (fix && (summary === fix || summary.endsWith('\n'+fix))) {
      summary = summary.slice(0,-fix.length).trimEnd();
    }
    const common = [];
    if (summary) common.push(item.kind==='bug' ? ['Описание',kitTextOnly(summary),'summary'] : ['Обоснование',summary]);
    if (fixed && item.systems?.length) {
      common.push(['Конфигурации', item.systems.map(row =>
        [systemPlatforms[row.platform],configuration(row)].filter(Boolean).join(' · ')).join('\n')]);
    }
    const variants=observations(item);
    const facts = [
      ['Исправление',fix && !summary.includes(fix) ? fix : ''],
      ['Ретесты',Array.isArray(item.history) ? item.history.join('\n\n') : ''],
    ].filter(([,v]) => v);
    const templates = {};
    if(item.kind==='bug'){
      for (const key of Object.keys(kitDevices)) templates[key]=formatItem(item,common,variants,facts,key);
    }
    const markdown=formatItem(item,common,variants,facts,'all',true);
    return { common, variants, facts, templates, markdown, group:fixed ? 'fixed' : item.kind };
  });
  // Group the visible sections without changing IDs or the order of the source items.
  const fixed = sections.filter(s=>s.group==='fixed');
  const content = fixed.length ? [
    ...sections.filter(s=>s.group==='bug').map(s=>s.markdown),
    '## '+fixedHeading,
    ...fixed.map(s=>'#'+s.markdown),
    ...sections.filter(s=>s.group==='design' || s.group==='developer').map(s=>s.markdown),
  ] : sections.map(s=>s.markdown);
  const md = [(report.source==='planfix' ? '# По описанию Planfix · ' : '# QA · ') + report.title,
    report.tag + ' · №' + report.task, ...buildFields(report).map(([name,value])=>name+' — '+value), report.decision,
    ...content,report.checks.length && '## Матрица тестирования'];
  for (const row of report.checks) {
    md.push('### ' + row.id + ' · ' + row.name, row.actions, row.expected,
      ...Object.entries(row.cells).map(([d,c]) => '- ' + label(d) + ' — ' + [marks[c.status],c.method,c.detail].filter(Boolean).join(' · ')));
  }
  return { sections, markdown: md.filter(Boolean).join('\n\n') + '\n',
    templates: { task: report.task, title: report.title, tag: report.tag, context: kitTextOnly(report.context),
      source:report.source, devices: kitDevices, items: report.items.flatMap((b,i) => b.kind==='bug' ? [{
        id: b.id, title: b.title, templates: sections[i].templates, attachments: b.attachments,
      }] : []) } };
}
