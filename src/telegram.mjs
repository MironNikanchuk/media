import { setTimeout as delay } from 'node:timers/promises';
export class TelegramError extends Error {
  constructor(code, description, uncertain = false) {
    super(description); this.code = code; this.uncertain = uncertain;
  }
}
const READ_METHODS = new Set(['getMe','getChat','getChatMember','getWebhookInfo','getUpdates']);
export class Telegram {
  constructor(token, fetcher = fetch) { this.token = token; this.fetcher = fetcher; }
  async call(method, payload = {}, attempt = 0) {
    let response, data;
    try {
      response = await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(payload),
        signal: AbortSignal.timeout(method === 'getUpdates' ? 45000 : 20000)
      });
      data = await response.json();
    } catch {
      if (READ_METHODS.has(method) && attempt < 2) { await delay(1000 * 2 ** attempt); return this.call(method,payload,attempt+1); }
      throw new TelegramError(0, `Telegram: нет подтверждения ${method}.`, !READ_METHODS.has(method));
    }
    if (data.ok) return data.result;
    if (data.error_code === 429 && attempt < 2) {
      await delay(Math.min(data.parameters?.retry_after || 2, 60) * 1000);
      return this.call(method, payload, attempt + 1);
    }
    const safeDescription = String(data.description || `HTTP ${response.status}`).replaceAll(this.token, '[REDACTED]');
    throw new TelegramError(data.error_code || response.status, safeDescription, response.status >= 500 && !READ_METHODS.has(method));
  }
  async send(chatId, text, threadId, extra = {}) {
    let last;
    for (const chunk of splitHtmlLines(text)) {
      last = await this.call('sendMessage', { chat_id:chatId, text:chunk, parse_mode:'HTML',
        link_preview_options:{is_disabled:true}, ...(threadId ? {message_thread_id:threadId} : {}), ...extra });
    }
    return last;
  }
}
export const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
// Generated HTML tags are contained on individual lines, so splitting at newlines preserves markup.
export function splitHtmlLines(text) {
  const chunks=[];let chunk='';
  for (const line of text.split('\n')) {
    if(line.length>3500)throw new Error('Строка сообщения слишком длинная. Сократите содержимое.');
    if(chunk.length+line.length+1>3500){chunks.push(chunk);chunk='';}
    chunk+=(chunk?'\n':'')+line;
  }
  if(chunk)chunks.push(chunk);return chunks;
}
