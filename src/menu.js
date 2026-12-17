import { command } from './commands.js';
import { inlineRetest } from './inline.js';

export async function handle(update,call,app) {
  if(!app) return;
  if(update.inline_query) return inlineRetest(update.inline_query,call,app);
  return command(update,call,app);
}
