import { asCode, candidates, options, retest } from './retest.js';

function results(query,answer,app) {
  const {state,store}=app;
  const user=query.from?.id;
  if(!Number.isSafeInteger(user) || !state.registered(user)) {
    answer.button={text:'Подключить QA Kit',start_parameter:'connect'};
    return;
  }
  if(!/^(0|[1-9]\d{0,6})?$/.test(query.offset)) return;
  const input=query.query.trim().replace(/^\/?retest(?:\s+|$)/i,'');
  const [raw,...args]=input.split(/\s+/);
  if(!/^[№#]?\d*$/.test(raw)) return;
  const number=raw.replace(/^[№#]/,'');
  const params=options(args);
  let rows=candidates(store).filter(item=>item.task.startsWith(number));
  if(rows.some(item=>item.task===number)) rows=rows.filter(item=>item.task===number);
  const offset=Number(query.offset);
  for(const meta of rows.slice(offset,offset+8)) {
    const {text,brief}=retest(store,meta,params);
    const long=text.length>4096;
    const prompt=asCode(long?brief:text);
    if(long && rows.length===1) {
      const key=state.retestFile(user,{id:meta.id,params});
      answer.button={text:'Открыть полный .md в личном чате',start_parameter:'md_'+key};
    }
    answer.results.push({
      type:'article',id:meta.id,title:'№'+meta.task+' · '+meta.title,
      description:[meta.tag,'Багов — '+meta.bugs,long?'Краткий запрос для QA Kit':'Запрос на ретест'].join(' · '),
      input_message_content:{message_text:prompt.text,entities:prompt.entities,link_preview_options:{is_disabled:true}},
    });
  }
  if(rows.length>offset+8) answer.next_offset=String(offset+8);
}

export function inlineRetest(query,call,app) {
  const answer={inline_query_id:query.id,is_personal:true,cache_time:0,results:[],next_offset:''};
  try { results(query,answer,app); }
  catch { answer.results=[]; }
  if(!answer.results.length && !answer.button) answer.button={text:'Выбрать задачу для ретеста',start_parameter:'retest'};
  return call('answerInlineQuery',answer);
}
