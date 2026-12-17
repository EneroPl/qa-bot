const ticket = location.hash.slice(1);
history.replaceState(null,'','/open');
try {
  const result = await fetch('/api/session',{
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ticket}),
  });
  if (!result.ok) throw Error();
  location.replace((await result.json()).path);
} catch {
  document.body.textContent = 'Ссылка истекла или уже использована. Запроси новую в Telegram через /reports.';
}
