import { check, number } from './state.js';
import { kitDevices, kitVariant, kitTextOnly } from './devices.js';
import { configuration, systemPlatforms } from './configuration.js';

export const fixedHeading = 'Баги, исправленные в ходе проверки';
export const isDevelopmentFix = item => item.kind === 'bug' &&
  item.foundDuringDevelopment === true && item.fixedDuringDevelopment === true;

export const platforms = { pc: 'ПК', mobile: 'Моб. веб', android: 'Android', ios: 'iOS', a14: 'Android 14', a16: 'Android 16', backend: 'API' };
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
const systemFields = ['model','os','osVersion','browser','browserVersion','appVersion','build',
  'environment','backendEnvironment','branch','locale'];
function systemInfo(value) {
  check(record(value) && ['pc','mobile','android','ios','backend','unknown'].includes(value.platform)
    && ['desktop','phone','tablet','server','unknown'].includes(value.deviceType),
  'Проверь platform и deviceType в systems бага.');
  const result = { platform:value.platform, deviceType:value.deviceType };
  for (const key of systemFields) {
    if (value[key]!=null) result[key]=required(value[key],'systems.'+key,256);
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
      cells[key] = { status, detail: text(cell.detail) };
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
        check(['all','web','app','pc','android','ios'].includes(device) && record(part), 'Проверь варианты шагов.');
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
  for (const row of list(input.retests ?? [])) {
    const bug = bugs.find(b => b.id === row?.bug);
    check(bug && text(row.platform) && text(row.status), 'Проверь привязку ретеста.');
    bug.history.push([row.time,row.platform,row.build,row.status,row.note].map(text).filter(Boolean).join(' · '));
  }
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
    date: new Date().toISOString(), build: text(input.branch) || text(input.frontend),
    decision: text(input.recap?.decision) || text(input.decision) || text(input.summary),
    context: text(input.context), checks, items,
  };
}

export function reproductionFields(item, device, automatic=false) {
  const v = item.variants ?? {};
  const specific = ['pc','mobile'].includes(device) ? v.web : ['android','ios'].includes(device) ? v.app : undefined;
  const base = { ...item, ...v.all };
  const selected = { ...specific, ...v[device] };
  const format = value => kitVariant(kitTextOnly(value), device);
  const matched = !item.platforms?.length || item.platforms.some(p => p === device || (device === 'android' && /^a\d+$/.test(p)));
  const allowBase = automatic || matched || !!v.all;
  const fact = key => automatic ? kitTextOnly(text(selected[key]) || text(base[key])) : text(selected[key]);
  const result = [
    ['Исходное окружение', automatic ? '' : format(env(selected.environment ?? (allowBase && base.environment)))],
    ['Шаги воспроизведения', format(steps(selected.steps ?? (allowBase && base.steps)))],
    ['Ожидаемый результат', fact('expected')],
    ['Фактический результат', fact('actual')],
    ['Воспроизведение', fact('reproduced')],
  ];
  return result.filter(([,value]) => value);
}

export function prepare(report) {
  const sections = report.items.map(item => {
    const fixed = isDevelopmentFix(item);
    const fix = fixed ? text(item.developmentFix) : '';
    let summary = text(item.summary);
    // QA Kit appends the fix to summary. Split that exact suffix for display only.
    if (fix && (summary === fix || summary.endsWith('\n'+fix))) {
      summary = summary.slice(0,-fix.length).trimEnd();
    }
    const common = summary ? [[item.kind === 'bug' ? 'Описание' : 'Контекст', kitTextOnly(summary)]] : [];
    if (fixed && item.systems?.length) {
      common.push(['Конфигурации', item.systems.map(row =>
        [systemPlatforms[row.platform],configuration(row)].filter(Boolean).join(' · ')).join('\n')]);
    }
    const base = { ...item, ...item.variants?.all };
    const observed = item.platforms?.length ? ' · ' + item.platforms.map(label).join(', ') : '';
    const facts = [
      ['Ожидаемый результат',text(base.expected)],
      ['Исходный факт'+observed,text(base.actual)],
      ['Воспроизведение'+observed,text(base.reproduced)],
      ['Исправление',fix && !summary.includes(fix) ? fix : ''],
      ['Ретесты',Array.isArray(item.history) ? item.history.join('\n') : ''],
    ].filter(([,v]) => v);
    const rows = Object.fromEntries(['pc','android','ios'].map(key => [key, reproductionFields(item,key)]));
    const variants = [];
    for (const [device, data] of Object.entries(rows)) {
      if (!data.length) continue;
      const match = variants.find(g => JSON.stringify(g.fields) === JSON.stringify(data));
      if (match) match.devices.push(device);
      else variants.push({ devices: [device], fields: data });
    }
    const templates = {};
    for (const key of Object.keys(kitDevices)) {
      const blocks = common.map(([name,value]) => name + '\n' + kitVariant(value,key));
      for (const group of variants) {
        if (key !== 'all' && !group.devices.includes(key)) continue;
        if (key === 'all' && group.devices.length < 3) blocks.push(group.devices.map(label).join(' / '));
        for (const [name,value] of group.fields) blocks.push(name + '\n' + value);
      }
      if (key !== 'all' && variants.length && !rows[key].length) {
        blocks.push('Для этой платформы нет отдельных шагов. Уточни сценарий перед проверкой.');
      }
      for (const [name,value] of facts) blocks.push(name + '\n' + kitTextOnly(value));
      const kind = { bug: 'Баг', design: 'Вопрос дизайнеру', developer: 'Вопрос разработчику' }[item.kind];
      templates[key] = '## ' + kind + ' ' + item.id + '\n' + [item.title,...blocks].join('\n\n')
        .split('\n').map(l => '> ' + l).join('\n');
    }
    return { common, variants, facts, templates, group:fixed ? 'fixed' : item.kind };
  });
  // Keep original indices for templates, attachments and the retest dialog.
  const fixed = sections.filter(s=>s.group==='fixed');
  const content = fixed.length ? [
    ...sections.filter(s=>s.group==='bug').map(s=>s.templates.all),
    '## '+fixedHeading,
    ...fixed.map(s=>'#'+s.templates.all),
    ...sections.filter(s=>s.group==='design' || s.group==='developer').map(s=>s.templates.all),
  ] : sections.map(s=>s.templates.all);
  const md = [(report.source==='planfix' ? '# По описанию Planfix · ' : '# QA · ') + report.title,
    report.tag + ' · №' + report.task, report.decision,
    ...content,report.checks.length && '## Матрица тестирования'];
  for (const row of report.checks) {
    md.push('### ' + row.id + ' · ' + row.name, row.actions, row.expected,
      ...Object.entries(row.cells).map(([d,c]) => '- ' + label(d) + ' — ' + marks[c.status] + (c.detail ? ' · '+c.detail : '')));
  }
  return { sections, markdown: md.filter(Boolean).join('\n\n') + '\n',
    templates: { task: report.task, title: report.title, tag: report.tag, context: kitTextOnly(report.context),
      source:report.source, devices: kitDevices, items: report.items.map((b,i) => ({
        id: b.id, title: b.title, templates: sections[i].templates, attachments: b.attachments,
      })) } };
}
