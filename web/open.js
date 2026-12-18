const ticket = location.hash.slice(1);
const stats = new URLSearchParams(location.search).has('stats');
history.replaceState(null,'','/open');
try {
  const result = await fetch('/api/session',{
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ticket}),
  });
  if (!result.ok) throw Error();
  location.replace((await result.json()).path);
} catch {
  document.body.textContent = 'Ссылка истекла или уже использована. '+
    (stats?'Запроси новую командой /stats в личном чате с ботом.':'Открой отчёт заново через QA Kit.');
}
