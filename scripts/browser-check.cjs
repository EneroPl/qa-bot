const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const offline = process.argv.includes('--offline');
async function questionReport(browser) {
  const questions=JSON.parse(fs.readFileSync('demo/questions.json','utf8'));
  for(const width of [1280,390,320]){
    const phone=width<600;
    const ctx=await browser.newContext({viewport:{width,height:844},isMobile:phone,hasTouch:phone,offline:true});
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('External request')});
    // Assert the exact clipboard payload without changing the person's clipboard.
    await page.addInitScript(()=>{
      window.copies=[];
      Object.defineProperty(navigator,'clipboard',{value:{
        async write(){window.copies.push('rich data')},
        async writeText(value){if(window.deny)throw Error('Denied');window.copies.push(value)},
      }});
    });
    await page.goto(pathToFileURL('.run/qa-bot-questions.html').href);
    const $=s=>page.locator(s);
    const click=el=>phone?el.tap():el.click();
    assert.equal(await $('.questions article').count(),questions.length);
    assert.equal(await $('.questions details,.questions [data-retest]').count(),0);
    assert.equal(await $('.bug [data-item]').count(),2);
    assert.equal(await $('.bug h2 small').textContent(),'2');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await $('.questions').screenshot({path:'.run/questions-'+width+'.png'});
    for(const q of questions){
      const row=$('.questions article').filter({has:page.getByText(q.id,{exact:true})});
      assert.equal(await row.locator('.recipient').textContent(),q.to==='design'?'Дизайнеру':'Разработчику');
      assert.equal(await row.locator('[data-question-text]').textContent(),q.text);
      assert.equal(await row.locator('.field p').count(),q.reason?1:0);
      if(q.reason)assert.equal(await row.locator('.field p').textContent(),q.reason);
      const button=row.getByRole('button',{name:'Скопировать вопрос'});
      assert(await button.isVisible());
      assert(await row.evaluate(el=>[el,...el.querySelectorAll('h3,header,.field,p')].every(x=>x.scrollWidth<=x.clientWidth+1&&x.scrollHeight<=x.clientHeight+1)));
      await click(button);
    }
    assert.deepEqual(await page.evaluate(()=>window.copies),questions.map(q=>q.text));
    await page.evaluate(()=>window.deny=true);
    await click($('.questions [data-copy]').first());
    await $('#toast').filter({hasText:'выделенный вопрос'}).waitFor();
    assert.equal(await page.evaluate(()=>getSelection().toString()),questions[0].text);
    await click($('.bug [data-retest]'));
    assert.equal(await $('#choices input').count(),2);
    for(const q of questions)assert(!(await $('#preview').inputValue()).includes(q.text));
    assert.deepEqual(errors,[]);
    await ctx.close();
    console.log('OK: recipients, exact text, manual selection, layout and retest at '+width);
  }
}
async function fixedReport(browser) {
  const evidence=process.argv.includes('--evidence');
  const example=evidence?'evidence':'fixed';
  for(const [width,height] of [[1280,950],[390,844],[320,568]]) {
    const phone=width<600;
    const ctx=await browser.newContext({viewport:{width,height},isMobile:phone,hasTouch:phone,offline:true});
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(/^https?:/.test(req.url())) errors.push('External request');});
    // Inspect the produced clipboard items without overwriting the user's clipboard.
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{async writeText(value){window.copied=value},async write([item]){
        const mime=item.types.includes('image/png')?'image/png':'text/plain';
        const blob=await item.getType(mime);
        window.copied=mime==='image/png'?blob.size:await blob.text();
      }}});
    });
    await page.goto(pathToFileURL('.run/qa-bot-'+example+'.html').href);
    const $=selector=>page.locator(selector);
    const click=selector=>phone?$(selector).tap():$(selector).click();
    const open='.bug details',fixed='.fixed details';
    assert.equal(await $('.fixed [data-copy],.fixed [data-retest],.fixed footer').count(),0);
    assert.equal(await $('.bug [data-copy],.design [data-copy],.developer [data-copy]').count(),3);
    assert.equal(await $('.fixed h2 small').textContent(),'1');
    assert.equal(await $('.bug h2 small').textContent(),'1');
    for(const recipient of ['.design','.developer']){
      await click(recipient+' [data-copy]');
      assert.equal(await page.evaluate(()=>window.copied),await $(recipient+' [data-question-text]').textContent());
    }
    await click(fixed+' summary');
    assert(await $(fixed+' article').isVisible());
    assert(await $(open+' article').isHidden());
    assert.equal(await $(fixed+' figcaption').count(),2);
    const img=$(fixed+' img');
    await img.scrollIntoViewIfNeeded();
    assert(await img.evaluate(async el=>{await el.decode();return el.naturalWidth>0;}));
    const video=$(fixed+' video');
    await video.scrollIntoViewIfNeeded();
    assert(await video.evaluate(async el=>{el.muted=true;await el.play();el.pause();return el.videoWidth>0;}));
    await click('.fixed [data-picture]');
    await page.waitForFunction(()=>typeof window.copied==='number' && window.copied>0);
    for(const [i,file] of ['inbox.png','invite.webm'].entries()) {
      const download=page.waitForEvent('download');
      await click('.fixed figure:nth-child('+(i+1)+') [download]');
      assert.deepEqual(fs.readFileSync(await (await download).path()),fs.readFileSync('src/demo/'+file));
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.evaluate(()=>{document.getElementById('toast').hidden=true;window.scrollTo(0,0);});
    await page.screenshot({path:'.run/'+example+'-'+width+'.png',fullPage:true});
    await click(fixed+' summary');
    assert(await $(fixed+' article').isHidden());
    await click(open+' summary');
    if(evidence){
      assert.equal(await $(fixed+' summary .bug-verdict').innerText(),'Принят');
      assert.equal(await $(open+' summary .bug-verdict').innerText(),'Заблокирован');
      assert.deepEqual(await $('.meta .build').allTextContents(),['Ветка — develop','Фронтенд — web-42','Бэкенд — api-17']);
      assert.deepEqual(await $('.matrix .method').allTextContents(),['e2e','api']);
      const cards=$(open+' .run-card');
      assert.equal(await cards.count(),2);
      assert.match(await cards.nth(0).innerText(),/Chrome[\s\S]*Исправлен/);
      assert.match(await cards.nth(1).innerText(),/Firefox[\s\S]*Заблокирован/);
      const [first,second]=await cards.evaluateAll(rows=>rows.map(el=>el.getBoundingClientRect()));
      assert(phone?second.top>=first.bottom:second.left>=first.right);
      assert.equal((await $(open+' .run-card .run-rate').allTextContents()).join('|'),'0 из 3');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const download=page.waitForEvent('download');
      await click('.bar a[download]');
      const markdown=fs.readFileSync(await (await download).path(),'utf8');
      assert.match(markdown,/Chrome.*Исправлен/);
      assert.match(markdown,/Firefox.*Заблокирован/);
      await page.screenshot({path:'.run/evidence-history-'+width+'.png',fullPage:true});
    }
    await click('.bug [data-copy]');
    await page.waitForFunction(()=>typeof window.copied==='string' && window.copied.includes('высота приглашения'));
    await click('.bug [data-retest]');
    assert.equal(await $('#choices :checked').count(),1);
    assert.match(await $('#preview').inputValue(),/Баг B-02/);
    assert.doesNotMatch(await $('#preview').inputValue(),/Баг B-01/);
    await click('#close');
    assert.deepEqual(errors,[]);
    await ctx.close();
    console.log('OK: fixed and open items, controls, media, downloads and retest at '+width);
  }
}
async function run() {
  const browser = await chromium.launch({channel:process.env.QA_BROWSER || 'chrome',headless:true});
  try {
    if(process.argv.includes('--questions')) return await questionReport(browser);
    if(process.argv.includes('--fixed')||process.argv.includes('--evidence')) return await fixedReport(browser);
    const ctx = await browser.newContext({permissions:['clipboard-read','clipboard-write']});
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const issues = [];
    page.on('pageerror',e=>issues.push(e.message));
    page.on('response',r=>{if(r.status()>=400)issues.push(r.url()+' '+r.status())});
    await page.setViewportSize({width:1280,height:950});
    if (offline) {
      await ctx.setOffline(true);
      page.on('request',request=>{if (/^https?:/.test(request.url())) issues.push('Unexpected HTTP request');});
      await page.goto(pathToFileURL('.run/qa-bot-report.html').href);
    } else await page.goto('http://127.0.0.1:'+(process.env.DEMO_PORT||18980)+'/');
    const $ = s => page.locator(s);
    const click = name => page.getByRole('button',{name,exact:true}).click();
    const preview = () => $('#preview').inputValue();
    assert.equal(await $('.design details,.design summary').count(),0);
    assert(await $('.design [data-copy]').isVisible());
    assert(await $('.design [data-question-text]').isVisible());
    assert.equal(await $('.bug details:not([open])').count(),2);
    assert.equal(await $('[data-retest]').count(),1);
    assert.equal(await $('[data-item] [data-retest]').count(),0);
    assert.equal(await $('[data-item] [data-copy]').count(),4);
    const checkHeading = async () => {
      const title = await $('.bug>h2').boundingBox();
      const button = await $('.bug>[data-retest]').boundingBox();
      assert(button.x>=title.x+title.width-1 && Math.abs(button.y+button.height/2-title.y-title.height/2)<2);
      assert(button.x+button.width<=page.viewportSize().width);
    };
    await checkHeading();
    fs.mkdirSync('.run',{recursive:true});
    if (!offline) await page.screenshot({path:'.run/report.png',fullPage:true});
    const markdown = page.waitForEvent('download');
    await $('.bar a[download]').click();
    assert.match(fs.readFileSync(await (await markdown).path(),'utf8'),/Матрица тестирования/);
    await click('Сгенерировать ретест');
    await $('dialog[open]').waitFor();
    assert.equal(await $('#choices :checked').count(),2);
    await $('#choices input').last().uncheck();
    assert.equal(await $('#choices :checked').count(),1);
    assert.equal(await $('#assets img').count(),1);
    assert.equal(await $('#assets video').count(),0);
    await click('Выбрать все');
    assert.equal(await $('#choices input').count(),2);
    assert.equal(await $('#choices :checked').count(),2);
    assert.equal(await $('#assets video').count(),1);
    assert.equal(await $('#assets figure:has(video) button').count(),0);
    assert(!/D-01|Q-01|вопрос/i.test(await preview()));
    if (offline) assert(!/file:|ID отчёта|\.html/.test(await preview()));
    await page.screenshot({path:offline ? '.run/offline.png' : '.run/media.png'});
    const png = page.waitForEvent('download');
    await $('#assets figure:has(img) a[download]').click();
    assert.deepEqual(fs.readFileSync(await (await png).path()),fs.readFileSync('src/demo/inbox.png'));
    await $('#assets video').evaluate(async el=>{el.muted=true; await el.play(); el.pause()});
    assert(await $('#assets video').evaluate(el=>el.videoWidth>0));
    const download = page.waitForEvent('download');
    await $('#assets figure:has(video) a[download]').click();
    const file = await download;
    assert.deepEqual(fs.readFileSync(await file.path()),fs.readFileSync('src/demo/invite.webm'));
    await $('#assets [data-picture]').click();
    await $('#toast').filter({hasText:'Изображение скопировано'}).waitFor();
    assert.deepEqual(await page.evaluate(async()=>{
      const [item] = await navigator.clipboard.read();
      const image = await createImageBitmap(await item.getType('image/png'));
      return [image.width,image.height];
    }),[750,444]);
    await $('#device').selectOption('pc');
    assert.equal(await $('#assets img').count(),0);
    assert.equal(await $('#assets video').count(),1);
    assert.match(await preview(),/375 px/);
    await $('#device').selectOption('android');
    assert.equal(await $('#assets img').count(),1);
    assert.equal(await $('#assets video').count(),0);
    await $('#plain').check();
    assert(!/375 px|iPhone|\.webm|\.png|QA Kit|Щёлкнуть/i.test(await preview()));
    await $('#device').selectOption('ios');
    assert(await $('#assets').isHidden());
    assert.match(await preview(),/iPhone/);
    await $('#env').selectOption('custom');
    assert(await $('#copy').isDisabled());
    await $('#branch').fill('fix/inbox');
    await $('#backend').selectOption('custom');
    await $('#backBranch').fill('fix/api');
    assert.match(await preview(),/fix\/inbox.*fix\/api/);
    await click('Снять все');
    assert(await $('#copy').isDisabled());
    assert(await $('#download').isDisabled());
    await click('Выбрать все');
    await $('#device').selectOption('all');
    for(const [width,height] of [[1366,768],[390,844],[320,568],[667,375]]){
      await page.setViewportSize({width,height});
      await checkHeading();
      assert(await page.evaluate(()=>[...document.querySelectorAll('#assets figure')].every(figure=>{
        const frame = figure.querySelector('img,video').getBoundingClientRect();
        const icons = figure.querySelector('.file-actions').getBoundingClientRect();
        return icons.top >= frame.top && icons.top <= frame.top+12 && icons.bottom < frame.bottom
          && icons.right <= frame.right && icons.right >= frame.right-12 && icons.left >= frame.left;
      })), 'media icons at '+width);
      assert(await page.evaluate(()=>{
        const box=document.querySelector('dialog'),body=box.querySelector('.body'),cta=box.querySelector('#copy').getBoundingClientRect();
        return cta.bottom<=innerHeight&&cta.top>0&&body.scrollWidth<=body.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth;
      }), 'overflow at '+width);
    }
    await $('#close').click();
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>scrollTo(0,0));
    if (!offline) await page.screenshot({path:'.run/mobile.png',fullPage:true});
    await $('.bug summary').first().click();
    assert.equal(await $('[data-retest]').count(),1);
    assert(await $('.bug [data-copy]').first().isVisible());
    assert(await $('.developer [data-copy]').isVisible());
    await $('.design [data-copy]').click();
    await $('#toast').filter({hasText:'Вопрос скопирован'}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),await $('.design [data-question-text]').textContent());
    assert.deepEqual(issues,[]);
    console.log('OK: single retest button next to Bugs, bug selection, card actions, PNG, video and four sizes.');
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e); process.exitCode=1});
