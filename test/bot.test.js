import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/menu.js';
import { poll } from '../src/poll.js';
import { telegram, TelegramError } from '../src/telegram.js';

test('Без сервиса старые учебные команды не отвечают',async()=>{
  const actions=[];
  for(const text of ['/start','/menu','/help','/id']) {
    await handle({message:{chat:{id:42,type:'private'},text}},m=>actions.push(m));
  }
  assert.deepEqual(actions,[]);
});

test('polling advances the offset and aborts cleanly', async () => {
  const controller = new AbortController();
  const offsets = [];
  const calls = [];
  await poll(async (method, params) => {
    if (method !== 'getUpdates') return calls.push(method);
    assert.ok(params.timeout > 0);
    assert.deepEqual(params.allowed_updates, ['message', 'callback_query']);
    offsets.push(params.offset);
    if (offsets.length > 1) {
      controller.abort();
      return [];
    }
    return [{update_id:5},{update_id:9}];
  }, controller.signal);
  assert.deepEqual(offsets, [0, 10]);
  assert.deepEqual(calls, []);
});

test('conflicting polling instance exits instead of fighting', async () => {
  const failure = new TelegramError('getUpdates', 409);
  await assert.rejects(poll(async () => { throw failure; }, new AbortController().signal), failure);
});

test('readiness waits for a successful Telegram poll', async () => {
  const controller = new AbortController();
  const app = {};
  const started = Date.now();
  await poll(async () => {
    assert.equal(app.lastPoll,0);
    controller.abort();
    return [];
  }, controller.signal, app);
  assert.ok(app.lastPoll >= started);
});

test('Telegram transport conceals the request URL and propagates rate limits', async () => {
  const signal = new AbortController().signal;
  const fail = telegram('sample', signal, async url => { throw new Error(url); });
  await assert.rejects(fail('getMe'), error => error.code === 0 && !error.stack.includes('sample'));
  const limited = telegram('sample', signal, async (url, options) => {
    assert.equal(url, 'https://api.telegram.org/botsample/getUpdates');
    assert.equal(options.redirect, 'error');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { offset: 9 });
    return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 8 } }, { status: 429 });
  });
  await assert.rejects(limited('getUpdates', { offset: 9 }), e => e.code === 429 && e.retryAfter === 8);
});
