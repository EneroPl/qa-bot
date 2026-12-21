// Run with Playwright like browser-check.cjs. The page and media stay in this browser context.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');

async function card(page,width){
  await page.setContent(`<style>body{margin:0;font:13px "Segoe UI";color:#47546a}
    article{width:${width}px;box-sizing:border-box;border-radius:9px;background:#f1f5fa;padding:10px}
    b{color:#243754}span{color:#5377a5}div{margin-top:8px}i{font-style:normal;float:right}
    </style><article><b>Анна QA</b> изменила время встречи<div><i>⌕　☑　♫</i>Обзор задач
    <span> · Новая дата — 20 ноября, 12:00–12:50</span></div></article>`);
  return page.locator('article').screenshot();
}

async function run(browser){
  const {normalize,prepare}=await import('../src/report.js');
  const {render}=await import('../src/render.js');
  const {mediaFile}=await import('../src/store.js');
  const context=await browser.newContext({offline:true,viewport:{width:820,height:900}});
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  const files=new Map([['a.png',mediaFile(await card(page,460))],['b.png',mediaFile(await card(page,328))]]);
  const issue={
    id:'B-01',title:'Дата переноса встречи уходит на новую строку в Инбоксе',
    environment:'Воспроизвелось в Chrome на ПК и в приложении на Android 14. На узком экране дата переносится на вторую строку.',
    systems:[
      {platform:'pc',deviceType:'desktop',browser:'Chrome',browserVersion:'158',os:'Windows',viewport:{width:1280,height:930},locale:'ru-RU'},
      {platform:'android',deviceType:'phone',os:'Android',osVersion:'14',model:'Pixel 7',appVersion:'3.19.0',locale:'ru-RU'},
    ],
    steps:['Создать встречу «Обзор задач» с двумя участниками.','Перенести встречу на 20 ноября, 12:00–12:50.',
      'От имени второго участника открыть Инбокс.','Сравнить положение даты и названия встречи.'],
    expected:'Название встречи и новая дата остаются в одной строке, если для них хватает места.',
    actual:'Дата отображается под названием встречи. Из-за этого карточка становится выше.',
    reproduced:'В Chrome при ширине окна 1280 px и на Pixel 7 перенос повторился в трёх проверках из трёх. В широкой колонке дата остаётся справа.',
    attachments:[{file:'a.png',label:'ПК, широкая колонка. Дата справа от названия.'},
      {file:'b.png',label:'Скриншот 2. Android 14. Дата переносится на вторую строку.'}],
  };
  const other={id:'B-02',title:'Тест <формы> & "поля"',systems:issue.systems,expected:'Общее ожидание',
    steps:'Открыть форму\nНажать «ОК»',actual:'Пусто',variants:{android:{steps:['Коснуться «ОК»'],actual:'<script>bad()</script>'}}};
  const input={branch:'canary · 215e1754f',checks:[{name:'Встреча',cells:{pc:'fail'}}],
    issues:[issue,other,{id:'B3',title:'Старый формат',summary:'Сохранённое описание'}],
    retests:[{bug:issue.id,platform:'pc',status:'Повторно открыт',note:'Служебная запись'}]};
  const doc=normalize(input,{id:'901',name:'Инбокс'},{id:'800',tag:'v0.9.0'},'a'.repeat(32),files);
  const report=render(doc,prepare(doc).sections);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let missing=false;
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='https://qa.invalid')return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:report});
    if(['/report.js','/report.css'].includes(url.pathname))return route.fulfill({path:'web'+url.pathname});
    for(const [key,file] of files)if(url.pathname==='/media/'+file.name && !(missing && key==='a.png')){
      return route.fulfill({contentType:file.mime,body:file.bytes});
    }
    return route.fulfill({status:404});
  });
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{
      async write([item]){
        const html=await (await item.getType('text/html')).text();
        const text=await (await item.getType('text/plain')).text();
        window.copied={html,text};
      },
      async writeText(text){window.copied={text}},
    }});
  });
  await page.goto('https://qa.invalid/');
  async function copy(index){
    const row=page.locator('.bug details').nth(index);
    await row.evaluate(el=>el.open=true);
    await page.evaluate(()=>window.copied=null);
    await row.locator('[data-copy]').click();
    await page.waitForFunction(()=>window.copied && !document.querySelector('[data-copy]:disabled'));
    return page.evaluate(()=>window.copied);
  }
  const {text,html}=await copy(0);
  const headings=['Окружение','Шаги воспроизведения','Ожидаемый результат','Фактический результат','Воспроизведение','Материалы'];
  assert.deepEqual(text.split('\n\n').map(s=>s.split('\n')[0]),[issue.title,...headings]);
  assert.doesNotMatch(text+html,/Исходн|Служебная запись|Ретесты|B-01|qa\.invalid|Скриншот 2\. Скриншот/);
  assert.match(text,/1\. Создать встречу/);
  const editor=await context.newPage();
  await editor.setContent('<body style="font:16px Segoe UI;margin:24px 42px"><main contenteditable="true"></main></body>');
  const target=editor.locator('main');
  await target.evaluate((el,markup)=>{el.focus();document.execCommand('insertHTML',false,markup)},html);
  assert.deepEqual(await target.locator('p > strong:only-child').allTextContents(),[issue.title,...headings]);
  const pictures=target.locator('img');
  assert.equal(await pictures.count(),2);
  for(const [i,file] of [...files.values()].entries()){
    const image=pictures.nth(i);
    await image.evaluate(el=>el.decode());
    assert.equal(await image.getAttribute('src'),'data:image/png;base64,'+file.bytes.toString('base64'));
    const caption=await image.evaluate(el=>el.closest('p').nextElementSibling.textContent);
    assert.equal(caption,(i?'':'Скриншот 1. ')+issue.attachments[i].label);
  }
  fs.mkdirSync('.run',{recursive:true});
  fs.writeFileSync('.run/planfix-copy.html','<!doctype html><meta charset="utf-8"><title>Пример вставки в Planfix</title><body style="font:16px Segoe UI;max-width:736px;margin:24px auto;padding:0 16px">'+html+'</body>');
  await target.blur();
  await editor.screenshot({path:'.run/planfix-copy.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  const variants=await copy(1);
  assert.match(variants.text,/ПК\n1\. Открыть форму\n2\. Нажать/);
  assert.match(variants.text,/Android\n1\. Коснуться/);
  assert.equal(variants.text.split('Общее ожидание').length,2);
  assert.match(variants.html,/&lt;script&gt;/);
  assert.doesNotMatch(variants.html,/<script>|Материалы|Воспроизведение/);
  assert.match((await copy(2)).text,/Фактический результат\nСохранённое описание/);
  missing=true;
  const partial=await copy(0);
  assert.doesNotMatch(partial.html,/Скриншот 1\./);
  assert.match(partial.html,/Скриншот 2\./);
  assert.match(await page.locator('#toast').textContent(),/1/);
  await page.evaluate(()=>delete navigator.clipboard.write);
  assert.equal((await copy(0)).text,text);
  assert.deepEqual(errors,[]);
  console.log('OK: Planfix clipboard, rich editor, inline PNG and captions, variants, escaping, partial download, text fallback.');
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.QA_BROWSER||'chrome',headless:true});
  try{await run(browser)}finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
