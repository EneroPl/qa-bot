export const systemPlatforms={
  pc:'Браузер ПК', mobile:'Мобильный веб', android:'Приложение Android',
  ios:'Приложение iOS', backend:'API', unknown:'Платформа не указана',
};
const types={desktop:'Компьютер',phone:'Телефон',tablet:'Планшет',server:'Сервер'};

// Only observed systems belong in a bug description. A retest variant is not evidence.
export function planfixEnvironment(item,builds=[]) {
  const rows=new Map();
  const join=(parts,sep=' · ')=>parts.filter(Boolean).join(sep);
  function add(key,value) {
    if(!value)return;
    if(!rows.has(key))rows.set(key,new Set());
    rows.get(key).add(value);
  }
  const systems=item.systems??[];
  for(const s of systems)add('Ветка',s.branch);
  for(const [key,value] of builds){
    if(key==='Ветка' && rows.has(key))continue;
    add(key,value);
  }
  for(const s of systems){
    const web=s.platform==='pc'||s.platform==='mobile';
    const os=join([s.os,s.osVersion],' ');
    const screen=web && s.viewport && s.viewport.width+' × '+s.viewport.height+' px';
    const env=s.environment==='custom' && s.branch ? '' : s.environment;
    if(env && !rows.get('Ветка')?.has(env))add(s.platform==='backend'?'Стенд бэкенда':'Стенд',env);
    add('Стенд бэкенда',s.backendEnvironment);
    if(web){
      const browser=join([s.browser,s.browserVersion],' ');
      const details=join([browser,os,screen]);
      if(details)add('Браузер',s.platform==='mobile'?'Мобильный веб · '+details:details);
    }else{
      add('Система',os);
      add('Браузер',join([s.browser,s.browserVersion],' '));
    }
    const app=join([s.appVersion,s.build && 'сборка '+s.build]);
    const native=['android','ios'].includes(s.platform);
    if(app)add(native?'Приложение':'Сборка',join([native && (os||systemPlatforms[s.platform]),app]));
    add('Язык',s.locale);
    add('Устройство',join([types[s.deviceType],s.model]));
  }
  if(!rows.has('Устройство')){
    for(const key of item.platforms??[])if(key!=='unknown' && Object.hasOwn(systemPlatforms,key))add('Платформа',systemPlatforms[key]);
  }
  const order=['Ветка','Стенд','Стенд бэкенда','Фронтенд','Бэкенд','Сборка','Браузер',
    'Система','Приложение','Язык','Устройство','Платформа'];
  return order.filter(key=>rows.has(key)).map(key=>[key,[...rows.get(key)].join(' / ')]);
}

export function configuration(s) {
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
  return fields.filter(Boolean).map(value=>String(value).replace(/\s+/g,' ').trim()).join(' · ');
}
