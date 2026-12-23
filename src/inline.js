import { byTask, documentCaption, documentTitle, options, retest, sendMarkdown } from './retest.js';
import { Problem } from './state.js';
import { testCasesFile } from './test-cases.js';

async function inlineCases(input,call,app,user,current) {
  try {
    const file=testCasesFile(app,input);
    const id=await sendMarkdown(call,app,user,file,{temporary:true});
    if(!id)throw new Error('Telegram file ID missing');
    if(!current() || !app.state.registered(user))return [];
    return [{type:'document',id:file.id,document_file_id:id,title:file.title,
      description:file.filename,caption:file.caption,caption_entities:file.caption_entities}];
  } catch(e) {
    if(!current() || !app.state.registered(user))return [];
    const message=e instanceof Problem?e.message:'Не удалось собрать файл. Попробуй повторить запрос в личном чате.';
    return [{type:'article',id:'test_cases-help',title:'Тест-кейсы',description:message,
      input_message_content:{message_text:message}}];
  }
}

export async function inlineRetest(query,call,app,current=()=>true) {
  const answer={inline_query_id:query.id,is_personal:true,cache_time:0,results:[],next_offset:''};
  const user=query.from?.id;
  // Never offer a task picker or redirect to the bot while arguments are being typed.
  if(Number.isSafeInteger(user) && app.state.registered(user) && !query.offset) {
    const cases=query.query.trim().match(/^\/?test_cases(?:\s+([\s\S]*))?$/i);
    if(cases){
      answer.results=await inlineCases(cases[1]??'',call,app,user,current);
      return call('answerInlineQuery',answer);
    }
    const input=query.query.trimStart().replace(/^\/?retest\s+/i,'');
    const [raw,...args]=input.split(/\s+/);
    if(/^[№#]?[1-9]\d{0,9}$/.test(raw) && !args.includes('')) {
      try {
        const params=options(args);
        const meta=byTask(app.store,raw.replace(/^[№#]/,''));
        const file=retest(app.store,meta,params);
        const id=await sendMarkdown(call,app,user,file,{temporary:true});
        if(id && current() && app.state.registered(user)) {
          answer.results.push({
            type:'document',id:file.id,document_file_id:id,title:documentTitle(meta,file.bugTitle),
            description:file.filename,...documentCaption(app,meta,params,file.bugTitle),
          });
        }
      } catch(e) {
        if(!(e instanceof Problem)) console.warn('Не удалось подготовить файл inline-ретеста.',e.code);
      }
    }
  }
  return call('answerInlineQuery',answer);
}

// Polling must keep reading keystrokes while we wait for a complete request.
export function inlineQueue(call,app,signal,delay=500) {
  const latest=new Map();
  signal.addEventListener('abort',()=>{
    for(const timer of latest.values()) clearTimeout(timer);
    latest.clear();
  },{once:true});
  return query=>{
    const user=query.from?.id;
    clearTimeout(latest.get(user));
    const current=()=>latest.get(user)===timer;
    const timer=setTimeout(async()=>{
      try {
        await inlineRetest(query,call,app,current);
      } catch(e) {
        if(!signal.aborted && e.code!==400) console.warn('Telegram не принял inline-ответ.',e.code);
      } finally {
        if(current()) latest.delete(user);
      }
    },delay);
    latest.set(user,timer);
  };
}
