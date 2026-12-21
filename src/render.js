import { buildFields, fixedHeading, label, marks } from './report.js';
import { planfixEnvironment } from './configuration.js';

const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const icons = {
  fixed: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6',
  bug: 'M8 4 6 2m10 2 2-2M7 9a5 5 0 0 1 10 0M6 9h12v6a6 6 0 0 1-12 0zM12 13v8M3 7l3 3m15-3-3 3M2 14h4m12 0h4M3 21l4-4m14 4-4-4',
  design: 'm4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4M4 16l4 4',
  developer: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  questions: 'M20 12a8 8 0 0 1-8 8 9 9 0 0 1-4-1l-5 2 2-5a8 8 0 1 1 15-4ZM9.6 9.4a2.5 2.5 0 1 1 3.8 2.1c-1 .6-1.4.9-1.4 2M12 16h.01',
  matrix: 'M3 4h18v16H3zM3 10h18M10 4v16',
  down: 'm6 9 6 6 6-6', copy:'M9 9h12v12H9zM5 15H3V3h12v2',
  retest:'M3 11a9 9 0 1 1 2 7M3 4v7h7', save:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const headings = { bug:'Баги', fixed:fixedHeading };
const recipients = { design:'Дизайнеру', developer:'Разработчику' };
const field = ([title,value,key]) => `<div class="field"${key ? ` data-field="${key}"` : ''}><b>${h(title)}</b><p>${h(value)}</p></div>`;

function card(item, i, section, builds) {
  const { common, variants } = section;
  const body = variants.map(v => `<section>
    ${v.devices.length ? `<h3>${v.devices.map(k=>h(label(k))).join(' · ')}</h3>` : ''}
    ${v.fields.map(field).join('')}</section>`).join('');
  const files = item.attachments.map(a => {
    const path = 'media/' + a.name;
    return `<figure>${a.mime.startsWith('video/') ?
      `<video controls preload="none" src="${path}"></video>` :
      `<a href="${path}" target="_blank" rel="noopener"><img loading="lazy" src="${path}" alt="${h(a.label)}"></a>`}
      <figcaption>${h(a.label)}</figcaption>
      <div class="file-actions">${a.mime.startsWith('image/') ? `<button type="button" data-picture title="Скопировать изображение" aria-label="Скопировать изображение">${icon('copy')}</button>` : ''}
        <a download="${h(item.id)}-${a.name.slice(0,8)}.${a.name.split('.').at(-1)}" href="${path}" title="Скачать оригинал" aria-label="Скачать оригинал">${icon('save')}</a></div></figure>`;
  }).join('');
  const media = files ? `<div class="media">${files}</div>` : '';
  if (Object.hasOwn(recipients,item.kind)) {
    return `<article class="${item.kind}" data-item="${i}" data-kind="${item.kind}" aria-labelledby="question-${i}">
      <header>
        <span class="recipient">${icon(item.kind)}${recipients[item.kind]}</span>
        <span class="code">${h(item.id)}</span>
        <button type="button" data-copy aria-label="Скопировать вопрос" aria-describedby="question-${i}">${icon('copy')}<span>Скопировать<span> вопрос</span></span></button>
      </header>
      <h3 id="question-${i}" data-question-text>${h(item.title)}</h3>
      ${common.map(field).join('')}${body}${section.facts.map(field).join('')}${media}
    </article>`;
  }
  return `<details data-item="${i}" data-kind="${item.kind}"><summary>
    <span class="code">${h(item.id)}</span><strong>${h(item.title)}</strong>
    ${item.priority ? `<span class="priority" title="${h(item.severity)}">${h(item.priority)}</span>` : ''}
    ${icon('down')}</summary>
    <div class="inner">
      <article>${common.map(field).join('')}${body}${section.facts.map(field).join('')}</article>
      ${media}
      ${section.group==='fixed' ? '' : `<footer><button data-copy data-environment="${h(JSON.stringify(planfixEnvironment(item,builds)))}">${icon('copy')}Скопировать в Planfix</button></footer>`}
    </div></details>`;
}

function matrix({ devices, checks }) {
  const cols = devices.map(k => `<th>${h(label(k))}</th>`).join('');
  const rows = checks.map(c => {
    const cells = devices.map(k => {
      const cell = Object.hasOwn(c.cells,k) && c.cells[k];
      const method=cell?.method ? `<span class="method" title="Метод проверки">${h(cell.method)}</span>` : '';
      return `<td data-platform="${h(label(k))}">${cell ? `<span class="result ${cell.status}">${marks[cell.status]}</span>${method}` : '—'}</td>`;
    }).join('');
    const fields = [['Роль',c.role],['Условия',c.precondition],['Шаги',c.actions],['Ожидание',c.expected],
      ...Object.entries(c.cells).map(([k,v]) => [label(k),v.detail])].filter(([,v])=>v);
    return `<tr><td><details><summary>${icon('down')}${h(c.name)}</summary>${fields.map(field).join('')}</details></td>${cells}</tr>`;
  }).join('');
  return `<section><h2>${icon('matrix')}Матрица тестирования <small>${checks.length}</small></h2>
    <div class="panel matrix"><table><thead><tr><th>Проверка</th>${cols}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

const modal = `<dialog aria-labelledby="title"><form>
  <header><h2 id="title">Запрос на ретест</h2><button type="button" id="close" aria-label="Закрыть">×</button></header>
  <div class="body">
    <fieldset><legend>Что проверить</legend><div id="choices"></div></fieldset>
    <div class="pair"><label>Устройство<select id="device"></select></label>
      <label>Окружение<select id="env"></select></label></div>
    <div id="custom" hidden>
      <div class="pair"><label>Ветка фронтенда<input id="branch" maxlength="120" placeholder="feature/search"></label>
      <label>Бэкенд<select id="backend"></select></label></div>
      <label id="customBack" hidden>Ветка бэкенда<input id="backBranch" maxlength="120"></label>
    </div>
    <div id="assets" hidden><b>Медиа</b><div class="media"></div></div>
    <label class="check"><input id="context" type="checkbox">Включить контекст задачи</label>
    <label class="check"><input id="plain" type="checkbox">Я не использую QA Kit</label>
    <label>Предпросмотр Markdown<textarea readonly id="preview" rows="7"></textarea></label>
  </div>
  <footer><button id="download" type="button">${icon('save')}Скачать .md</button>
    <button type="button" id="copy" class="primary">${icon('copy')}Скопировать</button></footer>
  </form></dialog>`;

export function render(report, sections) {
  const builds=buildFields(report);
  const groups = Object.entries(headings).map(([kind,title]) => {
    const cards = report.items.map((b,i) => sections[i].group === kind ? card(b,i,sections[i],builds) : '').filter(Boolean);
    return cards.length ? `<section class="${kind}"><h2>${icon(kind)}${title}<small>${cards.length}</small></h2>
      ${kind === 'bug' ? `<button class="primary" type="button" data-retest aria-haspopup="dialog">${icon('retest')}Сгенерировать ретест</button>` : ''}
      <div class="panel">${cards.join('')}</div></section>` : '';
  }).join('');
  const questions=Object.keys(recipients).flatMap(kind=>report.items.flatMap((item,i)=>
    item.kind===kind ? [card(item,i,sections[i])] : []));
  const questionList=questions.length ? `<section class="questions">
    <h2>${icon('questions')}Вопросы<small>${questions.length}</small></h2>
    ${questions.join('')}
  </section>` : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${h(report.title)} · QA Bot</title><link rel="stylesheet" href="/report.css">
    <script type="module" src="/report.js"></script></head>
    <body><header class="bar"><div class="wrap"><span class="brand">
      <svg viewBox="0 0 32 32" aria-hidden="true"><path fill="#ef6429" d="M1 3 12 8h8L31 3l-2 17-13 10L3 20Z"/>
      <path fill="#ff9c43" d="m1 3 15 22L31 3 20 8h-8Z"/><path fill="#fff" d="m4 16 9 4 3 6 3-6 9-4-12 13Z"/>
      <path fill="#352125" d="M12 25h8l-4 5Z"/></svg>QA Bot</span>
      <span class="sub">${report.source==='planfix'?'По описанию Planfix':'Отчёт о тестировании'}</span><a class="download" href="report.md" download="qa-${report.task}.md">${icon('save')}Скачать .md</a>
    </div></header>
    <main class="wrap"><div class="meta"><span>${h(report.tag)}</span>Задача №${report.task} <i></i>
    ${new Date(report.date).toLocaleDateString('ru-RU',{ day:'numeric',month:'long', year:'numeric',timeZone:'Europe/Moscow' })}
    ${builds.map(([name,value])=>`<i></i><span class="build">${name} — ${h(value)}</span>`).join('')}</div>
    <h1>${h(report.title)}</h1>
    ${report.decision ? `<p class="lead">${h(report.decision)}</p>` : ''}
    ${groups}${questionList}${report.checks.length ? matrix(report) : ''}</main>${modal}
    <div id="toast" role="status" hidden></div></body></html>`;
}
