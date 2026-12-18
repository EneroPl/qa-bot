import { loadToken } from './token.js';
import { telegram } from './telegram.js';
import { poll } from './poll.js';
import { startService } from './service.js';
import { startMenuSync } from './catalog.js';

const controller = new AbortController();
const { signal } = controller;
for (const event of ['SIGINT', 'SIGTERM']) {
  process.once(event, () => controller.abort());
}

try {
  const call = telegram(loadToken(), signal);
  const me = await call('getMe');
  const info = await call('getWebhookInfo');
  console.log(`@${me.username} · ожидают обработки: ${info.pending_update_count}`);
  if (info.url) throw new Error('Подключён webhook. Настройки не менялись, опрос остановлен.');
  if (!process.argv.includes('--check')) {
    const app = await startService(process.env);
    let stopSync,stopDispatch;
    try {
      await app.store.ensureSample();
      app.username=me.username;
      startMenuSync(call,app,signal);
      stopDispatch=app.dispatch?.start(call);
      stopSync = app.sync?.start();
      console.log('Бот запущен. Остановка — Ctrl+C.');
      await poll(call, signal, app);
    } finally {
      stopSync?.();
      stopDispatch?.();
      app.close();
    }
  }
} catch (error) {
  if (!signal.aborted) {
    console.error(error.code === 409 ? 'Конфликт получения обновлений. Проверь другие запуски бота.' : error.message);
    process.exitCode = 1;
  }
}
