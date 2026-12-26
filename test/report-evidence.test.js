import test from 'node:test';
import assert from 'node:assert/strict';
import {normalize,prepare,fixedHeading} from '../src/report.js';
import {render} from '../src/render.js';
import {planfixEnvironment} from '../src/configuration.js';

const system=(platform,extra={})=>({platform,deviceType:platform==='pc'?'desktop':platform==='backend'?'server':'phone',...extra});
const issue={id:'B1',title:'Имя сбросилось',steps:['Переименовать','Заново открыть'],environment:'Сборка 50',
  expected:'Новое имя',actual:'Старое имя'};

test('Для Planfix берутся только подтверждённые конфигурации бага и известные сборки',()=>{
  const systems=[
    system('pc',{browser:'Chrome',browserVersion:'158',os:'Windows',viewport:{width:1280,height:930},locale:'ru-RU'}),
    system('android',{model:'Pixel 7',os:'Android',osVersion:'14',appVersion:'3.19',build:'42',locale:'ru-RU'}),
  ];
  const bug={...issue,systems,variants:{ios:{environment:'Не проверялось'}}};
  assert.deepEqual(planfixEnvironment(bug,[['Ветка','canary']]),[
    ['Ветка','canary'],['Браузер','Chrome 158 · Windows · 1280 × 930 px'],
    ['Система','Android 14'],['Приложение','Android 14 · 3.19 · сборка 42'],
    ['Язык','ru-RU'],['Устройство','Компьютер / Телефон · Pixel 7'],
  ]);
  assert.deepEqual(planfixEnvironment(issue),[]);
  const branch=system('backend',{environment:'custom',branch:'feature/a',deviceType:'unknown'});
  assert.deepEqual(planfixEnvironment({systems:[branch]},[['Ветка','develop']]),[['Ветка','feature/a']]);
});

function compile(bug,extra={}){
  const platform=bug.systems?.[0].platform??bug.platforms?.[0]??'pc';
  const input={checks:[{name:'Имя',cells:{[platform]:'fail'}}],issues:[bug],...extra};
  const doc=normalize(input,{id:'901',name:'Список'},{id:'800',tag:'v0.9.0'},'a'.repeat(32),new Map());
  const {sections,markdown}=prepare(doc);
  return {doc,section:sections[0],md:markdown,html:render(doc,sections)};
}

test('В отчёте остаются исходные шаги именно для наблюдавшейся платформы',()=>{
  for(const [platform,name] of [['pc','ПК'],['mobile','Мобильный веб'],['backend','Бэкенд'],['a14','Android'],['a16','Android'],['ios','iOS']]){
    const {html,md}=compile({...issue,systems:[system(platform)]});
    for(const output of [html,md]){
      for(const evidence of [name,...issue.steps,issue.environment,issue.expected,issue.actual])assert(output.includes(evidence),evidence);
      if(platform!=='pc')assert(!output.includes('ПК'),platform);
    }
  }
});

test('Варианты берутся по платформе, исходные шаги сохраняются отдельно от инструкций ретеста',()=>{
  const {section,html,md}=compile({...issue,platforms:['mobile','backend','ios'],variants:{
    web:{environment:'Safari 18',steps:['Коснуться имени']},
    pc:{steps:['Кликнуть мышью']},
    backend:{actual:'Прежнее значение в БД',environment:'Сервис 9'},
    app:{steps:['Задать ширину окна 375 px.','Коснуться поля.']},
    ios:{expected:'Новый заголовок iOS'},
  }});
  assert.deepEqual(section.variants.map(v=>v.devices),[['mobile'],['backend'],['ios']]);
  const [mobile,server,ios]=section.variants.map(v=>Object.fromEntries(v.fields));
  assert.equal(mobile['Исходное окружение'],'Safari 18');
  assert.equal(mobile['Шаги воспроизведения'],'1. Коснуться имени');
  assert.equal(mobile['Исходный факт'],issue.actual);
  assert.equal(server['Исходный факт'],'Прежнее значение в БД');
  assert.equal(server['Шаги воспроизведения'],'1. Переименовать\n2. Заново открыть');
  assert.equal(ios['Исходное окружение'],issue.environment);
  for(const output of [html,md]){
    assert.match(output,/Мобильный веб[\s\S]*Safari 18[\s\S]*Бэкенд[\s\S]*Сервис 9[\s\S]*iOS[\s\S]*375 px[\s\S]*Новый заголовок iOS/);
    assert.doesNotMatch(output,/Кликнуть мышью|ПК/);
  }
  assert.match(section.templates.pc,/Кликнуть мышью/);
  assert.doesNotMatch(section.templates.ios,/375 px|Сервис 9|Safari/);
  assert.match(section.templates.ios,/Коснуться поля/);
});

test('Совпадающие шаги трёх платформ имеют явную общую подпись, без выдуманных устройств',()=>{
  const {html,md}=compile({...issue,systems:['mobile','ios','backend'].map(p=>system(p))});
  for(const output of [html,md]){
    assert.match(output,/Мобильный веб [·/] iOS [·/] Бэкенд/);
    assert.equal(output.split('Заново открыть').length,2);
    assert.doesNotMatch(output,/ПК/);
  }
});

test('Версионные шаги Android заменяют общие шаги без дополнительной вымышленной конфигурации',()=>{
  const {section,html,md}=compile({...issue,platforms:['android'],systems:[system('a14'),system('a16')],
    variants:{android:{environment:'Приложение'},a14:{steps:'Версия 14'},a16:{steps:'Версия 16'}}});
  assert.deepEqual(section.variants.map(v=>v.devices),[['a14'],['a16']]);
  for(const output of [html,md]){
    assert.match(output,/Android 14[\s\S]*Приложение[\s\S]*Версия 14[\s\S]*Android 16[\s\S]*Приложение[\s\S]*Версия 16/);
    assert.doesNotMatch(output,/Заново открыть/);
  }
});

test('Сборки, методы и вердикт сохраняются независимо, старый формат без методов читается',()=>{
  const methods=['api','integration','service','job','e2e'];
  const checks=methods.map((method,i)=>({name:'Проверка '+i,cells:{[i===4?'pc':'backend']:{status:'pass',method,detail:'Готово'}}}));
  const {doc,md,html}=compile(issue,{checks,branch:'develop',frontend:'web-051',backend:'server-008',recap:{decision:'Принято'}});
  assert.equal(doc.build,'develop');
  assert.equal(doc.branch,'develop');
  assert.equal(doc.frontend,'web-051');
  assert.equal(doc.backend,'server-008');
  assert.deepEqual(doc.checks.map(c=>Object.values(c.cells)[0].method),methods);
  for(const output of [html,md])for(const s of ['Ветка — develop','Фронтенд — web-051','Бэкенд — server-008','Принято',...methods])assert(output.includes(s),s);
  const old=compile(issue);
  assert.equal(old.doc.checks[0].cells.pc.method,undefined);
  assert.doesNotMatch(old.html,/undefined|class="method"|Фронтенд —|Бэкенд —/);
  const escaped=compile(issue,{frontend:'<tag>',checks:[{name:'Тест',cells:{pc:{status:'pass',method:'<tag>'}}}]});
  assert.doesNotMatch(escaped.html,/<tag>/);
});

test('Индекс 0 сохраняется. Перестановка конфигураций меняет привязки и подписи без серийных номеров',()=>{
  const bug={...issue,systems:['Chrome','Firefox'].map(browser=>system('pc',{browser,serialNumber:'PRIVATE',serial:'PRIVATE'}))};
  for(const i of [0,1]){
    const retests=['Исправлен','Заблокирован'].map((status,j)=>({bug:'B1',platform:'pc',build:'51',status,systemIndex:j===0?i:1-i}));
    const {doc,html,md}=compile(bug,{retests:retests.map(r=>({...r,serial:'PRIVATE'}))});
    assert.deepEqual(doc.retests,retests);
    assert.deepEqual(doc.items[0].retests,retests);
    assert(!Object.hasOwn(doc.items[0],'fixedDuringDevelopment'));
    assert(!Object.hasOwn(doc.items[0],'foundDuringDevelopment'));
    for(const output of [JSON.stringify(doc),html,md]){
      assert(!output.includes('PRIVATE'));
      assert(!output.includes(fixedHeading));
    }
    for(const line of [html,md,doc.items[0].history.join('\n')]){
      assert.match(line,i===0?/Chrome.*Исправлен/:/Firefox.*Исправлен/);
      assert.match(line,i===0?/Firefox.*Заблокирован/:/Chrome.*Заблокирован/);
    }
  }
  const old=compile(bug,{retests:[{bug:'B1',platform:'pc',status:'Исправлен'}]});
  assert(!Object.hasOwn(old.doc.retests[0],'systemIndex'));
  assert.doesNotMatch(old.doc.items[0].history[0],/Firefox|Chrome/);
});

test('Ретесты отображаются по прогонам своего бага, с конфигурацией, временем и числом проявлений',()=>{
  const bugs=[{...issue,systems:[system('mobile',{browser:'Chrome',browserVersion:'159'})],
    retestEvidence:[{index:1,occurrences:0,attempts:3},{index:0,occurrences:3,attempts:3}]},
    {...issue,id:'B2',retestEvidence:[{index:0,occurrences:1,attempts:5}]}];
  const row={bug:'B1',platform:'mobile',systemIndex:0,status:'Повторяется',time:'12:30',
    build:'build <A>',note:'Сетка сдвинулась. Проявления — 3 из 3.'};
  const retests=[row,{bug:'B2',platform:'ios',status:'Частично исправлен',note:'Иной случай.'},
    {...row,status:'Исправлен',note:'Время сохранилось. Проявления — 0 из 3.',build:'build B'}];
  const {doc,html,md}=compile(issue,{issues:bugs,retests});
  const cards=html.split('<li class="run-card">').slice(1).map(s=>s.split('</li>')[0]);
  assert.equal(cards.length,3);
  assert.match(cards[0],/Мобильный веб.*Chrome 159.*12:30.*result fail.*Повторяется/);
  assert.match(cards[0],/Сетка сдвинулась[\s\S]*3 из 3[\s\S]*build &lt;A&gt;/);
  assert.match(cards[1],/result pass[\s\S]*0 из 3[\s\S]*build B/);
  assert.match(cards[2],/iOS.*result partial[\s\S]*Иной случай[\s\S]*1 из 5/);
  assert.doesNotMatch(cards[2],/Chrome|Сборка|build B/);
  assert.doesNotMatch(html,/Проявления —|<A>/);
  assert.equal(html.split('Сетка сдвинулась.').length,2);
  assert.deepEqual(doc.retests,retests);
  assert.match(md,/Сетка сдвинулась\. Проявления — 3 из 3\./);
});

test('Нет вымышленных результатов, история старых отчётов и произвольные заметки сохраняются',()=>{
  const {doc,html}=compile(issue);
  assert.doesNotMatch(html,/run-history|run-card/);
  const item=doc.items[0];
  delete item.retests;
  item.history=['Первый прогон · <script>','Второй прогон'];
  const legacy=render(doc,prepare(doc).sections);
  assert.equal(legacy.match(/class="run-card"/g).length,2);
  assert.match(legacy,/Первый прогон · &lt;script&gt;/);
  assert.doesNotMatch(legacy,/run-rate|run-head/);
  const record={bug:'B1',platform:'pc',status:'Не проверен',note:'Уточнить. Проявления — 2 из 3.'};
  const {html:incomplete}=compile({...issue,retestEvidence:[{index:0,attempts:1,occurrences:2}]},
    {retests:[record]});
  assert.doesNotMatch(incomplete,/run-rate/);
  assert.match(incomplete,/Уточнить. Проявления — 2 из 3\./);
});

test('Итог в заголовке бага учитывает последний ретест каждой конфигурации отдельно',()=>{
  const bug={...issue,priority:'P2',systems:['Chrome','Firefox'].map(browser=>system('pc',{browser}))};
  const row=(status,systemIndex)=>({bug:bug.id,platform:'pc',status,systemIndex});
  const pass=row('Исправлен',0),other=row('Исправлен',1),fail=row('Повторяется',1);
  const verdict=(...retests)=>{
    const {html}=compile(bug,{retests});
    const summary=html.match(/<summary>([\s\S]*?)<\/summary>/)[1];
    assert.match(summary,/class="priority"[^>]*>P2</);
    return summary.match(/class="result bug-verdict [a-z]+"[^>]*>([^<]+)</)[1];
  };
  assert.equal(verdict(),'Без ретеста');
  assert.equal(verdict(pass),'Не завершён');
  assert.equal(verdict(pass,fail),'Не принят');
  assert.equal(verdict(fail,pass),'Не принят');
  assert.equal(verdict(fail,pass,other),'Принят');
  assert.equal(verdict(pass,other,row('Повторно открыт',0)),'Не принят');
  assert.equal(verdict(pass,row('Частично исправлен',1)),'Не принят');
  assert.equal(verdict(pass,row('Заблокирован',1)),'Заблокирован');
  assert.equal(verdict(pass,row('Не проверен',1)),'Не завершён');
  assert.equal(verdict(pass,row('Новый статус',1)),'Не завершён');
  assert.equal(verdict({bug:'B1',platform:'pc',status:'Исправлен'}),'Не завершён');
});

test('Ретесты без индексов учитывают платформы бага, версии Android и отдельные баги',()=>{
  const bugs=[{...issue,systems:[system('a14'),system('a16')]},
    {...issue,id:'B2',platforms:['pc','ios']},{...issue,id:'B3',platforms:['pc']}];
  const row=(bug,platform,status='Исправлен')=>({bug,platform,status});
  const retests=[row('B1','a14'),row('B2','pc'),row('B3','pc','Повторяется'),row('B1','a16'),row('B3','pc')];
  const {html}=compile(issue,{issues:bugs,retests});
  assert.deepEqual([...html.matchAll(/class="result bug-verdict [a-z]+"[^>]*>([^<]+)</g)].map(m=>m[1]),
    ['Принят','Не завершён','Принят']);
});

test('Индекс относится к текущему багу и согласован с платформой и версией Android',()=>{
  const issues=[{...issue,systems:[system('android',{osVersion:'14.1'}),system('a16')]},
    {...issue,id:'B2',systems:[system('ios')]}];
  const row=(platform,systemIndex,bug='B1')=>({bug,platform,systemIndex,status:'Заблокирован'});
  const run=(...retests)=>compile(issue,{issues,retests});
  const {doc}=run(row('a14',0),row('ios',0,'B2'),row('a16',1),row('android',1));
  assert.deepEqual(doc.items[0].retests.map(r=>r.systemIndex),[0,1,1]);
  assert.deepEqual(doc.items[1].retests,[row('ios',0,'B2')]);
  assert.equal(doc.items[0].systems[1].osVersion,'16');
  for(const r of [row('a14',1),row('a16',0),row('a14',0,'B2'),row('ios',1,'B2'),row('unknown',0),
    ...[-1,0.1,2,'0',true,null].map(i=>row('android',i))]){
    assert.throws(()=>run(r),{status:422,message:/systemIndex/});
  }
  assert.throws(()=>compile({...issue,systems:[system('android')]},{retests:[row('a14',0)]}),{status:422});
});
