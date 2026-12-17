import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// Only the Windows user who saved this token can decrypt it locally.
export function loadToken() {
  let token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token && process.platform === 'win32') {
    const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const read = `
      $ErrorActionPreference = 'Stop'
      $env:PSModulePath = Join-Path $PSHOME 'Modules'
      $path = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Yourgood\\qa-bot\\telegram.dpapi'
      $secret = ConvertTo-SecureString -String ([IO.File]::ReadAllText($path))
      [Console]::Write([Net.NetworkCredential]::new('', $secret).Password)
    `;
    try {
      token = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', read], {
        encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000,
      }).trim();
    } catch {
      throw new Error('Не удалось прочитать токен. Выполни npm run token или задай TELEGRAM_BOT_TOKEN.');
    }
  }
  if (!/^\d+:[\w-]{30,}$/.test(token ?? '')) {
    throw new Error('Проверь TELEGRAM_BOT_TOKEN или обнови токен через npm run token.');
  }
  return token;
}
