import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture,owner } from '../demo/fixture.js';
import { createState } from '../src/state.js';
import { scheduler } from '../src/planfix.js';
import { store } from '../src/store.js';
import { byTask,candidates,retest } from '../src/retest.js';
import { normalize,prepare } from '../src/report.js';
import { render } from '../src/render.js';

const questions=JSON.parse(readFileSync(new URL('../demo/questions.json',import.meta.url),'utf8'));
const input={task:'901',checks:[{name:'Время встречи',cells:{pc:'pass'}}],recap:{decision:'Задача принята.'}};
const documentFor=extra=>normalize({...input,...extra},{id:'901',name:'Встреча'},{id:'800',tag:'v0.9.0'},'a'.repeat(32),new Map());

test('Questions are addressed individually, with a separate optional reason and no change to the verdict',()=>{
  const baseline=documentFor({});
  const doc=documentFor({questions});
  assert.equal(doc.decision,baseline.decision);
  assert.deepEqual(doc.checks,baseline.checks);
  const {sections,templates,markdown}=prepare(doc);
  const html=render(doc,sections);
  assert.deepEqual(templates.items,[]);
  assert.doesNotMatch(html,/class="bug"|Скопировать в Planfix|data-retest/);
  assert.equal(html.match(/data-question-text/g).length,4);
  assert.equal(html.match(/aria-label="Скопировать вопрос"/g).length,4);
  assert.equal(html.match(/<b>Обоснование<\/b>/g).length,3);
  for(const [i,q] of questions.entries()){
    const card=html.split('aria-labelledby="question-'+i+'"')[1].split('</article>')[0];
    assert(card.includes(q.to==='design'?'Дизайнеру':'Разработчику'));
    assert(card.includes('data-question-text>'+q.text+'</h3>'));
    assert(markdown.includes(q.text));
    if(q.reason){
      assert(card.includes('<b>Обоснование</b><p>'+q.reason+'</p>'));
      assert(markdown.includes(q.reason.replaceAll('\n','\n> ')));
    } else assert.doesNotMatch(card,/Обоснование/);
  }
  assert.doesNotMatch(render(baseline,prepare(baseline).sections),/class="questions"/);
});

test('Legacy string questions and special characters render safely, unknown recipients and question retests are rejected',()=>{
  const doc=documentFor({questions:['Как сопоставить <имя> & "код"?']});
  const html=render(doc,prepare(doc).sections);
  assert.match(html,/Дизайнеру/);
  assert.match(html,/&lt;имя&gt; &amp; &quot;код&quot;/);
  assert.doesNotMatch(html,/Обоснование/);
  assert.throws(()=>documentFor({questions:[{...questions[0],to:'owner'}]}),/Адресат/);
  assert.throws(()=>documentFor({questions,retests:[{bug:'Q-01',platform:'pc',status:'Исправлен'}]}),/привязку ретеста/);
});

test('Only bugs enter the retest list and prompt, including when reopening a version 2 report without rewriting it',async t=>{
  const root=mkdtempSync(join(tmpdir(),'qa-questions-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const state=createState(root,String(owner));
  await scheduler(state,fixture).add(owner,800);
  const db=store(state);
  const only=await db.save(owner,null,{...input,task:'902',questions});
  assert.equal(db.get(only).meta.bugs,0);
  assert.deepEqual(candidates(db),[]);
  const issues=[{id:'B1',title:'Дата встречи исчезла',actual:'Дата не отображается.'}];
  const id=await db.save(owner,null,{...input,questions,issues});
  const {dir,meta}=db.get(id);
  assert.equal(meta.bugs,1);
  assert.equal(meta.fixedBugs,0);
  const prompt=retest(db,byTask(db,901),{}).text;
  assert.match(prompt,/Баг B1/);
  for(const q of questions){
    assert(!prompt.includes(q.text));
    if(q.reason)assert(!prompt.includes(q.reason));
  }
  writeFileSync(join(dir,'meta.json'),JSON.stringify({...meta,reportVersion:2}));
  writeFileSync(join(dir,'index.html'),'old');
  const reopened=store(state);
  const {view}=reopened.get(id);
  assert.match(view('index.html'),/data-question-text/);
  assert.deepEqual(view('templates.json').items.map(item=>item.id),['B1']);
  assert.equal(retest(reopened,byTask(reopened,901),{}).text,prompt);
  assert.equal(readFileSync(join(dir,'index.html'),'utf8'),'old');
});
