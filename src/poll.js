import { setTimeout as sleep } from 'node:timers/promises';
import { handle } from './menu.js';
import { inlineQueue } from './inline.js';

export async function poll(call, signal, app) {
  if (app) app.lastPoll = 0;
  let offset = 0;
  const allowed_updates = ['message', 'callback_query'];
  if (app) allowed_updates.push('inline_query');
  const enqueue=app && inlineQueue(call,app,signal);
  let backoff = 1;
  let connected = false;
  while (!signal.aborted) {
    try {
      const updates = await call('getUpdates', {
        offset, timeout: 25, allowed_updates,
      });
      if (app) app.lastPoll = Date.now();
      if (!connected) {
        console.log('Telegram подтвердил получение обновлений.');
        connected = true;
      }
      for (const update of updates) {
        if (signal.aborted) return;
        try {
          if(update.inline_query && enqueue) enqueue(update.inline_query);
          else await handle(update, call, app);
        } catch (error) {
          // A stale button or a blocked chat must not hold up the next user.
          if (![400, 403].includes(error.code)) throw error;
          console.warn(error.message);
        }
        offset = update.update_id + 1;
      }
      backoff = 1;
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403, 404, 409].includes(error.code)) throw error;
      const seconds = Math.max(backoff, error.retryAfter || 0);
      console.warn(`${error.message}. Повтор через ${seconds} с.`);
      await sleep(seconds * 1000, undefined, { signal });
      backoff = Math.min(30, backoff * 2);
    }
  }
}
