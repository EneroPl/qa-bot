const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const offline = process.argv.includes('--offline');
async function run() {
  const browser = await chromium.launch({channel:process.env.QA_BROWSER || 'chrome',headless:true});
  try {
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
    assert(await $('.design article').isVisible());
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
    await $('.developer summary').first().click();
    assert.equal(await $('[data-retest]').count(),1);
    assert(await $('.bug [data-copy]').first().isVisible());
    assert(await $('.developer [data-copy]').isVisible());
    await $('.design [data-copy]').click();
    await $('#toast').filter({hasText:'Скопировано для Planfix'}).waitFor();
    assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/Как сокращать/);
    assert.deepEqual(issues,[]);
    console.log('OK: single retest button next to Bugs, bug selection, card actions, PNG, video and four sizes.');
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e); process.exitCode=1});
