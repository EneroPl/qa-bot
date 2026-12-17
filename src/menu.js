import { command } from './commands.js';
import { inlineTasks } from './inline.js';

const menu = {
  text: '🦊 Привет! Я помогаю с тестированием.\n\nПроверь связь со мной или открой пример теста.',
  reply_markup: {
    inline_keyboard: [[
      { text: '📡 Пинг', callback_data: 'ping' },
      { text: '🧪 Пример теста', callback_data: 'example' },
    ]],
  },
};

const example = {
  text: [
    '🧪 Учебный тест · Поиск задачи',
    '',
    '1. Открой список задач.',
    '2. Введи «Встреча» в строку поиска.',
    '3. Очисти строку.',
    '',
    'Ожидаемый результат',
    'При поиске видны только совпадения. После очистки снова виден весь список.',
  ].join('\n'),
  reply_markup: {
    inline_keyboard: [[{ text: '← В меню', callback_data: 'menu' }]],
  },
};

export async function handle(update, call, app) {
  if (update.inline_query && app) return inlineTasks(update.inline_query,call,app.state);
  if (await command(update, call, app)) return;
  const { message, callback_query: query } = update;
  if (message?.chat.type === 'private' && /^\/(start|menu|help)(?:@\w+)?(?:\s|$)/i.test(message.text ?? '')) {
    return call('sendMessage', { chat_id: message.chat.id, ...menu });
  }
  if (!query) return;
  const answer = (text) => call('answerCallbackQuery', { callback_query_id: query.id, text });
  const source = query.message;
  if (source?.chat.type !== 'private' || source.chat.id !== query.from.id) {
    return answer('Открой бота в личном чате.');
  }
  if (query.data === 'ping') return answer('На связи! 🦊');
  const page = query.data === 'example' ? example : query.data === 'menu' ? menu : null;
  if (!page) return answer('Обнови меню командой /start.');
  await answer();
  return call('editMessageText', {
    chat_id: source.chat.id,
    message_id: source.message_id,
    ...page,
  });
}
