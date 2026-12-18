import { kitTextOnly, kitVariant } from './devices.js';
import { reproductionFields } from './report.js';

const platforms={
  pc:'Браузер ПК', mobile:'Мобильный веб', android:'Приложение Android',
  ios:'Приложение iOS', backend:'API', unknown:'Платформа не указана',
};
const types={desktop:'Компьютер',phone:'Телефон',tablet:'Планшет',server:'Сервер'};
const clean=value=>String(value??'').replace(/\s+/g,' ').trim();
const quote=text=>text.split(/\r?\n/).map(line=>'> '+line).join('\n');

function configuration(s) {
  const web=s.platform==='pc'||s.platform==='mobile';
  const version=(name,value,fallback)=>[name||value&&fallback,value].filter(Boolean).join(' ');
  const fields=[
    types[s.deviceType],s.model,version(s.os,s.osVersion,'Версия ОС'),
    version(s.browser,s.browserVersion,'Версия браузера'),
    web && s.viewport && s.viewport.width+'×'+s.viewport.height+' CSS px',
    s.appVersion && 'Версия приложения — '+s.appVersion,
    s.build && 'Исходная сборка — '+s.build,
    s.locale && 'Локаль — '+s.locale,
  ];
  const environment=s.environment==='custom' && s.branch ? 'ветка '+s.branch : s.environment;
  if(environment) {
    const label=s.platform==='backend' && !s.backendEnvironment?'Бэкенд':
      ['backend','unknown'].includes(s.platform)?'Окружение':'Фронтенд';
    fields.push(label+' — '+environment);
  }
  if(s.branch && s.environment!=='custom') fields.push('Ветка — '+s.branch);
  if(s.backendEnvironment) fields.push('Бэкенд — '+s.backendEnvironment);
  return fields.filter(Boolean).map(clean).join(' · ');
}

function applies(device,platform) {
  return device===platform || (device==='web' && ['pc','mobile'].includes(platform)) ||
    (device==='app' && ['android','ios'].includes(platform));
}

const media=file=>'> Материал · '+file.name+' · '+clean(file.label);

// Read the normalized bug from report.json, including reports published before
// per-system retests existed. An available variant is not proof of reproduction.
export function systemRetest(bug) {
  const groups=new Map();
  for(const row of bug.systems??[]) {
    const platform=row.platform;
    if(!groups.has(platform)) groups.set(platform,new Set());
    const details=configuration(row);
    if(details) groups.get(platform).add(details);
  }
  if(!groups.size) groups.set('unknown',new Set());
  const files=bug.attachments??[];
  const blocks=['## Баг '+bug.id,quote(clean(bug.title))];
  for(const [platform,configs] of groups) {
    blocks.push('### '+platforms[platform]);
    if(configs.size) blocks.push([...configs].map(c=>'- '+c).join('\n'));
    if(platform==='unknown') blocks.push('Уточни платформу перед проверкой.');
    const summary=kitVariant(kitTextOnly(bug.summary),platform);
    if(summary) blocks.push(quote(summary));
    const fields=reproductionFields(bug,platform,true);
    for(const [label,text] of fields) blocks.push(quote(label+'\n'+text));
    for(const file of files) if(applies(file.device,platform)) blocks.push(media(file));
  }
  const common=files.filter(f=>f.device==='all');
  if(common.length) blocks.push('### Общие материалы бага',...common.map(media));
  if(bug.history?.length) blocks.push('### Предыдущие ретесты',quote(kitTextOnly(bug.history.join('\n'))));
  return blocks.join('\n\n');
}
