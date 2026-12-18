export const systemPlatforms={
  pc:'Браузер ПК', mobile:'Мобильный веб', android:'Приложение Android',
  ios:'Приложение iOS', backend:'API', unknown:'Платформа не указана',
};
const types={desktop:'Компьютер',phone:'Телефон',tablet:'Планшет',server:'Сервер'};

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
