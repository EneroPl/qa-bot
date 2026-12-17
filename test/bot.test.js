import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/menu.js';
import { poll } from '../src/poll.js';
import { telegram, TelegramError } from '../src/telegram.js';

const chat = { id: 42, type: 'private' };
const start = { message: { chat, text: '/start' } };
const click = data => ({
  callback_query: { id: 'event', from: { id: 42 }, data, message: { chat, message_id: 9 } },
});

async function actions(update) {
  const calls = [];
  await handle(update, (method, params) => calls.push({ method, params }));
  return calls;
}

test('start and menu show the same two actions', async () => {
  const [first] = await actions(start);
  assert.equal(first.method, 'sendMessage');
  assert.equal(first.params.chat_id, chat.id);
  assert.deepEqual(first.params.reply_markup.inline_keyboard.flat().map(b => b.callback_data), ['ping', 'example']);
  for (const text of ['/menu', '/help', '/start demo']) {
    assert.deepEqual(await actions({ message: { chat, text } }), [first]);
  }
});

test('ping only acknowledges the click', async () => {
  assert.deepEqual(await actions(click('ping')), [
    { method: 'answerCallbackQuery', params: { callback_query_id: 'event', text: 'На связи! 🦊' } },
  ]);
});

test('example and back change the same message', async () => {
  const [ack, card] = await actions(click('example'));
  assert.equal(ack.method, 'answerCallbackQuery');
  assert.equal(card.method, 'editMessageText');
  assert.equal(card.params.message_id, 9);
  assert.match(card.params.text, /Ожидаемый результат/);
  const back = card.params.reply_markup.inline_keyboard[0][0];
  const [, menu] = await actions(click(back.callback_data));
  assert.equal(menu.method, 'editMessageText');
  assert.deepEqual(menu.params, { ...(await actions(start))[0].params, message_id: 9 });
});

test('no chat output from unrelated messages, groups or stale buttons', async () => {
  assert.deepEqual(await actions({ message: { chat, text: 'hello' } }), []);
  assert.deepEqual(await actions({ message: { chat: { type: 'group', id: -1 }, text: '/start' } }), []);
  const other = click('example');
  other.callback_query.from.id = 7;
  for (const update of [other, click('old')]) {
    assert.deepEqual((await actions(update)).map(c => c.method), ['answerCallbackQuery']);
  }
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
    return [{ update_id: 5, ...start }, { update_id: 9, ...click('ping') }];
  }, controller.signal);
  assert.deepEqual(offsets, [0, 10]);
  assert.deepEqual(calls, ['sendMessage', 'answerCallbackQuery']);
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
