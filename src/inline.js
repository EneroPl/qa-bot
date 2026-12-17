import { snapshot } from './planfix.js';

const pageSize = 15;
const normalize = text => text.toLowerCase().replaceAll('ё','е').trim().replace(/\s+/g,' ');

function matches(state, query) {
  const tasks = new Map();
  for (const releaseId of state.releases().reverse()) {
    const release = snapshot(state,releaseId);
    if (!release) continue;
    for (const {id,name} of release.tasks) {
      if (!tasks.has(id)) tasks.set(id,{id,name,tags:new Set()});
      tasks.get(id).tags.add(release.tag);
    }
  }
  const number = query.match(/^[№#]?\s*(\d+)$/)?.[1];
  if (number && tasks.has(number)) return [tasks.get(number)];
  const words = normalize(query).split(' ');
  return [...tasks.values()].filter(task => {
    if (number) return task.id.startsWith(number);
    const title = normalize(task.name);
    return words.every(word => title.includes(word));
  });
}

export function inlineTasks(query, call, state) {
  // An inline query identifies its author, not the recipients of the message.
  const user = query.from?.id;
  const answer = {
    inline_query_id:query.id, is_personal:true, cache_time:0, next_offset:'', results:[],
  };
  if (!Number.isSafeInteger(user) || user<=0 || !(state.isOwner(user) || state.registered(user))) {
    answer.button = {text:'Подключить QA Kit в личном чате',start_parameter:'connect'};
  } else if (/^(0|[1-9]\d{0,6})?$/.test(query.offset)) {
    const offset = Number(query.offset);
    const all = matches(state, query.query.trim());
    answer.results = all.slice(offset,offset+pageSize).map(({id,name,tags}) => ({
      type:'article', id:'task-'+id, title:name,
      description:'№'+id+' · '+[...tags].join(' · '),
      input_message_content:{message_text:name,link_preview_options:{is_disabled:true}},
    }));
    if (all.length > offset+pageSize) answer.next_offset=String(offset+pageSize);
  }
  return call('answerInlineQuery',answer);
}
