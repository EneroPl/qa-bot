// Run only the repository's isolated checks. No service startup, Git writes or deployment.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const groups = {
  reports: ['report-evidence', 'fixed', 'questions', 'service'],
  telegram: ['bot', 'navigation', 'inline', 'dispatch'],
  sync: ['service', 'backfill', 'dispatch'],
  journal: ['journals', 'https', 'service'],
  cases: ['test-cases', 'inline', 'backfill'],
  stats: ['stats', 'https'],
};
const modes = [...Object.keys(groups), 'all', 'preview', 'browser'];
const args = process.argv.slice(2);
if (!args.length || (args.length === 1 && args[0] === '--help')) {
  console.log('node .agents/skills/qa-bot-engineer/scripts/check.mjs [' + modes.join(' | ') + ']');
  console.log('all — все тесты Node. preview — автономные примеры в .run. browser — примеры, офлайн-проверки и буфер Planfix.');
  process.exit(0);
}
const [mode] = args;
if (args.length !== 1 || !modes.includes(mode)) {
  console.error('Неизвестный режим. Используйте --help.');
  process.exit(2);
}

// Resolve a local skill link before looking for its repository.
const here = realpathSync(fileURLToPath(new URL('.', import.meta.url)));
const root = resolve(here, '../../../..');
if (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name !== 'yg-qa-bot') {
  throw new Error('Проверьте расположение навыка в .agents/skills репозитория qa-bot.');
}
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(?:QA_|PLANFIX_|TELEGRAM_|BOT_TOKEN)/i.test(name) && name !== 'QA_BROWSER') delete env[name];
}
function run(...params) {
  console.log('node', ...params);
  const result = spawnSync(process.execPath, params, {
    cwd: root, env, stdio: 'inherit', windowsHide: true, shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (mode === 'browser' || mode === 'preview') {
  for (const flags of [[], ['--questions'], ['--evidence']]) {
    run('scripts/export-demo.js', ...flags);
  }
  if (mode === 'browser') {
    // These modes mock clipboard writes, serve bundled examples and reject external requests.
    run('scripts/browser-check.cjs', '--offline', '--questions');
    run('scripts/browser-check.cjs', '--offline', '--evidence');
    run('scripts/check-planfix-copy.cjs');
  }
} else {
  const tests = mode === 'all' ? [] : groups[mode].map(name => 'test/' + name + '.test.js');
  run('--test', '--test-reporter=dot', ...tests);
}
