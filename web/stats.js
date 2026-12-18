import {measure,components,types,platforms,priorities,metrics,taskObject,taskCount,bugCount,dec,fmt,change} from './stats-model.js';

const $=s=>document.querySelector(s);
const paths={
 tag:'M3 4a1 1 0 0 1 1-1h8l9 9-9 9-9-9ZM8 8h.1',
 compare:'M4 6h16m-4-4 4 4-4 4M20 18H4m4-4-4 4 4 4',
 up:'m5 15 7-7 7 7',down:'m5 9 7 7 7-7',right:'M4 12h16m-6-6 6 6-6 6',
 x:'M6 6l12 12M6 18 18 6',info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.2',
 bug:'M8 4 6 2m10 2 2-2M7 9a5 5 0 0 1 10 0M6 9h12v6a6 6 0 0 1-12 0zM12 13v8M3 7l3 3m15-3-3 3M2 14h4m12 0h4M3 21l4-4m14 4-4-4',
 layers:'m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5',
 retest:'M3 11a9 9 0 1 1 2 7M3 4v7h7',flag:'M5 22V3m0 1c6-5 8 4 15 0v11c-7 4-9-5-15 0',
 android:'M3 16h18a9 9 0 0 0-18 0ZM7 8 5 4m12 4 2-4M8 12h.2m7.6 0h.2M5 19h14',
 phone:'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM11 18h2M9 3h6',
 pc:'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM12 17v4M8 21h8',
 globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c-6 4-6 16 0 20 6-4 6-16 0-20',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
 inbox:'M2 14 6 4h12l4 10v5H2Zm0 0h6l2 3h4l2-3h6',
 calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M7 3v4m10-4v4M3 10h18',
 file:'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6m-6 4h4',check:'M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10M8 11l4 4L22 4',
 message:'M21 11a9 9 0 0 1-13 8l-5 2 1-6A9 9 0 1 1 21 11Z',
 open:'M6 18 18 6H7m11 0v11'
};
function icon(name){
 return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
document.querySelectorAll('[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon));

const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const list=$('#list');
let releases=[],planfixOrigin,ri,bi,now,prev,a,b;
let unit='density',metric='density',group='type',sort='n',asc=false;
const empty='<p class="empty">Пока нет результатов проверки.</p>';
const options=(values,current)=>values.map((v,i)=>`<option value="${i}" ${i===current?'selected':''}>${esc(v)}</option>`).reverse().join('');
const delta=(current,previous,key)=>{
 const d=change(current,previous,key);
 if(d===null)return '<span class="delta neutral">—</span>';
 const tone=key==='n'||d===0?'neutral':d>0?'bad':'good';
 const str=(d===0?'':d>0?'↑ ':'↓ ')+dec(Math.abs(d))+(key==='rate'?' п. п.':'');
 return `<span title="Изменение к ${esc(prev.version)}" class="delta ${tone}">${str}</span>`;
};
function tabs(){
 document.querySelectorAll('[data-unit],[data-slice]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.unit===unit||el.dataset.slice===group)));
}
function selectRelease(i,compare){
 ri=i;
 bi=compare!=null && compare!==ri?compare:ri-1;
 now=releases[ri];
 prev=releases[bi];
 a=measure(now);
 b=prev && measure(prev);
 const versions=releases.map(r=>r.version);
 $('#release').innerHTML=options(versions,ri);
 $('#compare').innerHTML=options(versions,bi)+'<option value="-1" '+(!prev?'selected':'')+'>Без сравнения</option>';
 $('#compare').querySelector('option[value="'+ri+'"]').disabled=true;
 $('#compare').disabled=releases.length<2;
 const uri=new URL(location.href);
 uri.searchParams.set('release',now.id);
 history.replaceState(null,'',uri);
 $('#updated').textContent='Planfix · '+new Date(now.updated).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
 $('#subtitle').textContent='Проверено задач — '+a.tasks.length+' из '+now.tasks.length+(b?'  ·  '+prev.version+' — '+b.tasks.length+' из '+prev.tasks.length:'');
 const notices=[];
 for(const rel of [now,prev].filter(Boolean)){
   if(rel.stale)notices.push(rel.version+' · Синхронизация не удалась. Показан последний снимок.');
   if(rel.skipped)notices.push(rel.version+' · Не удалось прочитать отчётов — '+rel.skipped+'.');
 }
 if(!a.tasks.length)notices.push('Пока нет подтверждённых проверок. Плотность появится после первого результата.');
 if(a.observed.length!==a.n)notices.push('Багов без подтверждённой проверки — '+(a.n-a.observed.length)+'. Они исключены из расчёта плотности.');
 $('#notice').hidden=!notices.length;
 $('#notice').textContent=notices.join(' ');
 const fixed=a.bugs.filter(t=>t.fixed).length;
 const captions=[fixed?'Исправили при проверке — '+fixed:'Задач с багами — '+new Set(a.bugs.map(t=>t.task)).size,
   a.tasks.length?bugCount(a.observed.length)+' на '+taskObject(a.tasks.length):'Нет проверок',
   a.checked.length?a.failed.length+' из '+a.checked.length+' первых ретестов':'Нет результатов ретеста',
   a.classified<a.n?'Без приоритета — '+(a.n-a.classified):'P1 — '+a.high.filter(t=>!t.priority).length+'   ·   P2 — '+a.high.filter(t=>t.priority===1).length];
 $('#metrics').innerHTML=metrics.map(([key,label],i)=>
  `<button class="kpi tone${i}" data-list="${key}">
    <span class="kTitle"><i>${icon(['bug','layers','retest','flag'][i])}</i>${label}${icon('open')}</span>
    <span class="value"><strong>${fmt(a[key],key)}</strong>${b&&a[key]!=null&&b[key]!=null?delta(a[key],b[key],key):''}</span>
    <small>${captions[i]}</small></button>`).join('');
 tabs();drawChart();drawPlatforms();drawTable();drawSplit();
}
$('#release').onchange=e=>selectRelease(+e.target.value);
$('#compare').onchange=e=>selectRelease(ri,+e.target.value);
$('#trend').innerHTML=metrics.map(([key,name])=>`<option value="${key}">${name}</option>`).join('');
$('#trend').value=metric;
$('#trend').onchange=e=>{metric=e.target.value;drawChart()};

function drawChart(){
 const chart=$('#chart');
 const values=releases.map(r=>measure(r)[metric]);
 const w=chart.clientWidth||540,h=198,left=40,right=w-35,base=h-33;
 const max=Math.max(...values.filter(v=>v!=null),metric==='density'?0.1:1);
 const order=10**Math.floor(Math.log10(max/4));
 const step=Math.max(metric==='n'||metric==='important'?1:0,Math.ceil(max/(4*order))*order);
 const high=Math.ceil(max/step)*step;
 const X=i=>values.length===1?(right+left)/2:left+i*(right-left)/(values.length-1);
 const Y=v=>base-(v/high)*(base-16);
 $('#trendSummary').innerHTML=`<b>${fmt(a[metric],metric)}</b><span>${esc(now.version)}</span>`+
  (b?`<i></i><b>${fmt(b[metric],metric)}</b><span>${esc(prev.version)}</span>`:'');
 if(values.every(v=>v===null)){
   chart.innerHTML='<p class="empty">По этому показателю пока нет данных.</p>';
   return;
 }
 let grid='',line='',area='',dots='';
 for(let v=0;v<=high+.000001;v+=step){
   grid+=`<line x1="${left}" x2="${right}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e6e8ef" stroke-dasharray="${v===0?'0':'3 4'}"/><text text-anchor="end" x="${left-8}" y="${Y(v)+4}">${dec(v)}${metric==='rate'?'%':''}</text>`;
 }
 values.forEach((v,i)=>{
   if(v===null)return;
   const x=X(i),y=Y(v);
   const start=values[i-1]==null;
   line+=(start?'M':'L')+x+','+y;
   area+=(start?'M'+x+','+base:'')+'L'+x+','+y+(values[i+1]==null?'L'+x+','+base+'Z':'');
   if(i===ri)dots+=`<line x1="${x}" x2="${x}" y1="${y}" y2="${base}" stroke="#ed895b" stroke-dasharray="3 3"/><circle cx="${x}" cy="${y}" r="11" fill="#ffede3"/>`;
   dots+=`<circle cx="${x}" cy="${y}" r="${i===ri?5.5:4.2}" fill="${i===ri?'#f26933':i===bi?'#4c5566':'white'}" stroke="${i===ri?'white':i===bi?'#4c5566':'#f26933'}" stroke-width="2.2"/>`;
 });
 const spacing=(right-left)/Math.max(1,values.length-1);
 const stride=Math.max(1,Math.ceil(53/spacing));
 chart.innerHTML=`<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">
  <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fb853e" stop-opacity=".23"/><stop offset="1" stop-color="#fb853e" stop-opacity=".01"/></linearGradient></defs>
  ${grid}<path d="${area}" fill="url(#fill)"/>
  <path d="${line}" stroke="#f26933" stroke-width="2.8" fill="none" stroke-linejoin="round"/>${dots}
 </svg><div id="tip" hidden></div>`;
 const tip=$('#tip');
 releases.forEach((r,i)=>{
   const el=document.createElement('button');
   el.className='node'+(i===ri?' current':'');
   el.dataset.release=i;
   el.setAttribute('aria-label',r.version+' · '+fmt(values[i],metric));
   el.style.left=X(i)+'px';
   el.style.width=Math.min(spacing,74)+'px';
   const y=values[i]==null?base:Y(values[i]);
   el.style.setProperty('--point',y+'px');
   if(i===ri || (Math.abs(i-ri)%stride===0))el.textContent=r.version;
   function show(){
     const m=measure(r);
     tip.innerHTML=`<b>${esc(r.version)} · ${fmt(values[i],metric)}</b><br>${metric==='rate'?m.failed.length+' возвратов из '+m.checked.length:bugCount(m.n)+' · '+taskCount(m.tasks.length)}`;
     tip.hidden=false;
     tip.style.left=Math.max(0,Math.min(w-tip.offsetWidth,X(i)-tip.offsetWidth/2))+'px';
     tip.style.top=y-tip.offsetHeight-14+'px';
   }
   el.onmouseenter=el.onfocus=show;
   el.onmouseleave=el.onblur=()=>tip.hidden=true;
   chart.append(el);
 });
}
const scale=new ResizeObserver(([entry])=>{
 const width=entry.contentRect.width;
 if(now && width && width!==scale.width){scale.width=width;drawChart()}
});
scale.observe($('#chart'));

function drawPlatforms(){
 const rows=platforms.map((name,i)=>({name,i,cur:measure(now,'p',i),ref:prev&&measure(prev,'p',i)}))
   .filter(r=>r.i<4||r.cur.n||r.cur.tasks.length||r.ref?.n||r.ref?.tasks.length);
 const max=Math.max(.01,...rows.flatMap(r=>[r.cur[unit]??0,r.ref?.[unit]??0]))*1.04;
 $('#pLegend').innerHTML=`<span>${unit==='density'?'Багов на проверенную задачу':'Найдено багов'}</span>`+(prev?`<span><i></i>${esc(prev.version)}</span>`:'');
 const container=$('#platformList');
 container.innerHTML=rows.map(({name,i,cur,ref})=>`
  <button class="platformRow" data-list="p" data-id="${i}">
    <span class="platformName">${icon(['android','phone','pc','globe','layers','info'][i])}${name}</span>
    <small><span>${platformCaption(cur,false)}</span><span>${platformCaption(cur,true)}</span></small>
    <b>${fmt(cur[unit],unit)}</b>${delta(cur[unit],ref?.[unit],unit)}
    <span class="track"><span></span><i></i></span>
  </button>`).join('');
 container.querySelectorAll('.track').forEach((bar,i)=>{
   const {cur,ref}=rows[i];
   bar.firstElementChild.style.width=(cur[unit]??0)/max*100+'%';
   if(ref?.[unit]==null)bar.lastElementChild.hidden=true;
   else bar.lastElementChild.style.left=ref[unit]/max*100+'%';
 });
}

function platformCaption(cur,compact){
 if(unit!=='density')return taskCount(cur.tasks.length);
 if(!cur.tasks.length)return bugCount(cur.n);
 return compact?cur.observed.length+' / '+cur.tasks.length:bugCount(cur.observed.length)+' · '+taskCount(cur.tasks.length);
}
function drawTable(){
 const rows=components.map((name,i)=>{
   const m=measure(now,'c',i),ref=prev&&measure(prev,'c',i);
   return {i,name,n:m.n,density:m.density,count:m.tasks.length,delta:change(m.density,ref?.density,'density'),ref};
 }).filter(r=>r.count||r.n||now.tasks.some(t=>t.c===r.i))
   .sort((a,b)=>a[sort]===b[sort]?a.i-b.i:a[sort]===null?1:b[sort]===null?-1:(a[sort]-b[sort])*(asc?1:-1));
 if(!rows.length){$('#components').innerHTML=empty;return}
 const max=Math.max(1,...rows.map(r=>r.n));
 const heads=[['count','Проверено','Пров.'],['n','Багов','Багов'],['density','На задачу','На одну'],['delta','Динамика','Δ']];
 $('#components').innerHTML=`<table><thead><tr><th>Компонент</th>${heads.map(([key,name,short])=>`<th ${sort===key?'aria-sort="'+(asc?'ascending':'descending')+'"':''}><button data-sort="${key}" aria-label="${name}" title="${name}"><span>${name}</span><span>${short}</span>${sort===key?(asc?' ↑':' ↓'):''}</button></th>`).join('')}</tr></thead>
 <tbody>${rows.map(r=>`<tr data-list="c" data-id="${r.i}"><td><button data-list="c" data-id="${r.i}">${icon(['inbox','calendar','file','check','message','search','calendar','layers','inbox','info'][r.i])}${r.name}</button></td>
 <td>${r.count}</td><td><div class="inlineBar"><i></i><b>${r.n}</b></div></td>
 <td>${fmt(r.density,'density')}</td><td>${delta(r.density,r.ref?.density,'density')}</td></tr>`).join('')}</tbody></table>`;
 document.querySelectorAll('.inlineBar i').forEach((bar,i)=>bar.style.setProperty('--w',rows[i].n/max*100+'%'));
}
const colors=['#596bd9','#fc8045','#35b39b','#ad7ad7','#e4b044','#bac3d5'];
const importance=['#d64c61','#f48b46','#5374cf','#a7b4c6','#c4cbd9'];
function drawSplit(){
 const target=$('#breakdown');
 if(!a.n){target.innerHTML='<p class="empty">Багов пока нет.</p>';return}
 const labels=group==='type'?types:priorities;
 const palette=group==='type'?colors:importance;
 const parts=labels.map((name,i)=>({name,i,n:a.bugs.filter(t=>t[group]===i).length})).filter(t=>t.n);
 let offset=0;
 const arcs=parts.map(({n,i})=>{
   const arc=n/a.n*100;
   const gap=parts.length===1?0:Math.min(arc/4,.7);
   const out=`<circle cx="100" cy="100" r="80" pathLength="100" stroke="${palette[i]}" stroke-width="26" stroke-dasharray="${arc-gap} ${100-arc+gap}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)" data-list="${group}" data-id="${i}"/>`;
   offset+=arc;return out;
 }).join('');
 target.innerHTML=`<div class="ring"><svg viewBox="0 0 200 200" fill="none" aria-hidden="true">${arcs}</svg>
 <button data-list="all" aria-label="Все баги"><strong>${a.n}</strong>${bugCount(a.n).split(' ')[1]}</button></div>
 <div class="legend">${parts.map(({n,i,name})=>`<button data-list="${group}" data-id="${i}"><i></i>${name}<b>${n}</b><small>${Math.round(n/a.n*100)}%</small></button>`).join('')}</div>`;
 target.querySelectorAll('.legend i').forEach((el,i)=>el.style.background=palette[parts[i].i]);
}

function planfix(id,name){
 return planfixOrigin&&/^[1-9]\d*$/.test(id)?`<a target="_blank" rel="noopener noreferrer" href="${planfixOrigin}/task/${id}">${esc(name)} ↗</a>`:esc(name);
}
function openList(key,i){
 const criteria={c:[components[i],'Компонент'],p:[platforms[i],'Платформа'],type:[types[i],'Тип дефекта'],priority:[priorities[i],'Приоритет']};
 const heading={all:'Все баги',n:'Найдено багов',density:'Баги в проверенных задачах',rate:'Возвраты',important:'Приоритет P1 и P2'};
 const filter=criteria[key];
 const stats=filter?measure(now,key,i):a;
 const subset=key==='rate'?a.failed:key==='important'?a.high:key==='density'?a.observed:stats.bugs;
 const info=key==='rate'?(a.checked.length?a.failed.length+' из '+a.checked.length+' багов не прошли первый ретест':'Нет результатов ретеста'):
  key==='p'&&i===platforms.length-1?bugCount(subset.length)+' без данных о платформе':
  key==='density'||key==='p'||key==='c'?bugCount(subset.length)+' · Проверено задач — '+stats.tasks.length+(stats.density==null?'':' · '+fmt(stats.density,'density')+' на задачу'):
  key==='important'&&a.classified<a.n?'Без приоритета — '+(a.n-a.classified):bugCount(subset.length);
 list.innerHTML=`<div class="listTop">
  <div class="dialogHead"><span class="eyebrow">${esc(now.version)}  ·  ${filter?filter[1]:'Качество продукта'}</span><button data-close aria-label="Закрыть">${icon('x')}</button></div>
  <h2 id="listTitle">${filter?filter[0]:heading[key]}</h2><p>${info}</p>
  <div class="controls"><label class="search">${icon('search')}<input type="search" aria-label="Поиск бага" placeholder="Название или номер" id="search"></label>
   <label class="select compact"><select id="limit" aria-label="Дополнительный фильтр"><option value="">Все ${key==='p'?'компоненты':'платформы'}</option>${(key==='p'?components:platforms).map((name,j)=>`<option value="${j}">${name}</option>`).join('')}</select>${icon('down')}</label>
  </div></div><div class="results"></div>`;
 const tasks=new Map(now.tasks.map(t=>[t.id,t.name]));
 function results(){
    const value=$('#search').value.toLowerCase().trim().replace(/^№/,'');
    const choice=$('#limit').value;
    const matches=subset.filter(t=>(!choice||(key==='p'?t.c===+choice:t.platforms.includes(+choice)))&&
      [t.title,t.id,t.task,tasks.get(t.task)].join(' ').toLowerCase().includes(value));
    $('.results').innerHTML=`<div class="resultHead" role="status">Показано ${matches.length} из ${subset.length} <button class="link" data-list="all" ${key==='all'?'hidden':''}>Все баги релиза</button></div>`+
    (matches.length?matches.map(t=>`<details><summary>
     <span class="ref">${t.local?'QA · ':'№'}${esc(t.id)} <b>${t.priority===4?'Без приоритета':priorities[t.priority]}</b></span>
     <strong>${esc(t.title)}</strong><small>${components[t.c]} · ${t.platforms.map(p=>platforms[p]).join(', ')} · ${types[t.type]}</small>${icon('down')}</summary>
     <dl><dt>Задача разработки</dt><dd>${planfix(t.task,'№'+t.task+' · '+tasks.get(t.task))}</dd>
     ${t.local?'':`<dt>Баг в Planfix</dt><dd>${planfix(t.id,'№'+t.id)} ${esc(t.status)}</dd>`}
     <dt>Первый ретест</dt><dd>${t.retest||'Нет результата'}</dd>
     ${t.fixed?'<dt>Исправление</dt><dd>В ходе проверки</dd>':''}</dl></details>`).join(''):
    '<p class="empty">'+(subset.length?'Совпадений нет. Измени запрос или фильтр.':'В этой выборке нет багов.')+'</p>');
    list.querySelectorAll('.ref b').forEach((el,i)=>el.style.setProperty('--p',importance[matches[i].priority]));
    $('.results').scrollTop=0;
 }
 $('#search').oninput=$('#limit').onchange=results;
 results();
 if(!list.open)list.showModal();
}
document.addEventListener('click',e=>{
 const target=e.target.closest('button,[data-list]');
 if(!target)return;
 const d=target.dataset;
 if('close' in d)return target.closest('dialog').close();
 if(d.action==='help')return $('#help').showModal();
 if(d.list)return openList(d.list,+d.id);
 if(d.release!==undefined)return selectRelease(+d.release);
 if(d.unit){unit=d.unit;tabs();drawPlatforms()}
 if(d.slice){group=d.slice;tabs();drawSplit()}
 if(d.sort){
  asc=d.sort===sort?!asc:false;sort=d.sort;drawTable();
  $('#components [data-sort="'+sort+'"]').focus({preventScroll:true});
 }
});
document.querySelectorAll('dialog').forEach(el=>{
 el.addEventListener('click',e=>{
  const r=el.getBoundingClientRect();
  if(e.target===el&&(e.clientX<r.x||e.clientX>r.right||e.clientY<r.y||e.clientY>r.bottom))el.close();
 });
});
async function load(){
 const message=$('#message');
 $('#reload').disabled=true;
 try{
   const response=await fetch('data',{cache:'no-store'});
   if(!response.ok)throw new Error('http');
   const data=await response.json();
   planfixOrigin=/^https:\/\/[a-z0-9-]+\.planfix\.(?:ru|com)$/i.test(data.planfixOrigin)?data.planfixOrigin:null;
   releases=data.releases;
   if(!releases.length){
     $('main').hidden=true;
     message.textContent='Пока нет загруженных релизов. Добавь релиз через /sync.';
     message.hidden=false;
     now=null;
     return;
   }
   const selected=releases.findIndex(r=>r.id===new URLSearchParams(location.search).get('release'));
   const compare=prev?releases.findIndex(r=>r.id===prev.id):now?-1:undefined;
   $('main').hidden=false;
   message.hidden=true;
   selectRelease(selected>=0?selected:releases.length-1,compare);
 }catch{
   message.textContent='Не удалось загрузить статистику. Повтори запрос или открой новую ссылку через /stats.';
   message.hidden=false;
   $('main').hidden=true;
 }finally{$('#reload').disabled=false}
}
$('#reload').onclick=load;
load();
