// Neither HTTP diagnostics nor response bodies should end up in the log.
export class TelegramError extends Error {
  constructor(method, code, retryAfter = 0) {
    super(`${method}: ${code ? 'Telegram ' + code : 'ошибка соединения'}`);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function telegram(token, signal, request = fetch) {
  return async (method, params = {}) => {
    const timeout = AbortSignal.timeout(((params.timeout ?? 0) + 12) * 1000);
    let response, data;
    try {
      response = await request(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.any([signal, timeout]),
        redirect: 'error',
      });
      data = await response.json();
    } catch {
      throw new TelegramError(method, response?.status >= 400 ? response.status : 0);
    }
    if (!response.ok || data?.ok !== true) {
      throw new TelegramError(method, data?.error_code ?? response.status, data?.parameters?.retry_after);
    }
    return data.result;
  };
}
