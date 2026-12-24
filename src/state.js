import { randomBytes, createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function check(ok, message, status = 422) {
  if (!ok) throw new Problem(status, message);
}

export function number(value) {
  check(['number','string'].includes(typeof value) && /^[1-9]\d{0,9}$/.test(String(value)), 'Укажи числовой ID Planfix.');
  return String(value);
}

export const digest = data => createHash('sha256').update(data).digest('hex');
export const secret = () => randomBytes(24).toString('base64url');

export function read(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
}

// Small metadata only. A crash must not leave a half-written registry.
export function write(file, value) {
  const temp = file + '.new';
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  renameSync(temp, file);
}

export function createState(root, owner, clock = Date.now) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'state.json');
  let data = read(file, { devices: [], releases: [] });
  const pairingKey = join(root,'.pairing-key');
  if (!existsSync(pairingKey)) {
    check(!data.pending?.length, 'Для восстановления кодов нужен исходный ключ привязки.');
    writeFileSync(pairingKey,randomBytes(32),{mode:0o600,flag:'wx'});
  }
  const key = readFileSync(pairingKey);
  check(key.length===32,'Повреждён ключ привязки.');
  const pairCode = ({user,chat,nonce}) =>
    createHmac('sha256',key).update(JSON.stringify([user,chat,nonce])).digest().subarray(0,24).toString('base64url');
  data.pending ??= [];
  const volatile = new Map();
  const save = next => {
    write(file, next);
    data = next;
  };
  function issue(kind, user, ttl, extra = {}) {
    const now = clock();
    for (const [hash, entry] of volatile) {
      if (entry.until <= now) {
        volatile.delete(hash);
      }
    }
    check(volatile.size < 10000, 'Слишком много сессий. Попробуй позже.', 429);
    const key = secret();
    volatile.set(digest(key), { user, kind, until: now + ttl, ...extra });
    return key;
  }
  function lookup(kind, key, consume = false) {
    const hash = digest(String(key ?? ''));
    const entry = volatile.get(hash);
    check(entry?.kind === kind && entry.until > clock(), 'Код истёк или недействителен.', 401);
    if (consume) volatile.delete(hash);
    return entry;
  }
  function registered(user) {
    return data.devices.some(d => d.user === user && d.chat === user && d.until > clock());
  }
  return {
    root, registered,
    // Per-report proof, independent of device tokens. No Telegram ID on disk in the journal.
    reportAuthor: (id,user) => createHmac('sha256',key)
      .update(JSON.stringify(['qa-bot/report-author/v1',id,user])).digest('hex'),
    journalCursorTag: (user,task,position) => createHmac('sha256',key)
      .update(JSON.stringify(['qa-bot/journal-cursor/v1',user,task,position])).digest('base64url'),
    deviceUsers: () => [...new Set([Number(owner),...data.devices.map(d=>d.user)])],
    isOwner: user => String(user) === owner,
    releases: () => [...data.releases],
    track(user, value, enable) {
      check(String(user) === owner, 'Релизами управляет владелец.', 403);
      const id = number(value);
      const ids = new Set(data.releases);
      if (enable) ids.add(id); else ids.delete(id);
      save({ ...data, releases: [...ids] });
    },
    pair(user, chat, rotate=false) {
      check(Number.isSafeInteger(user) && user > 0 && chat === user, 'Нужен личный чат.', 403);
      const existing = data.pending.find(d=>d.user===user);
      if (existing && !rotate) return pairCode(existing);
      const entry = { user,chat,nonce:secret() };
      const code = pairCode(entry);
      const pending = data.pending.filter(d=>d.user!==user);
      pending.push({...entry,hash:digest(code)});
      save({...data,pending});
      return code;
    },
    exchange(code) {
      check(typeof code==='string' && /^[\w-]{32}$/.test(code),'Неверный код. Открой /start.',401);
      const hash = digest(code);
      const entry = data.pending.find(d=>d.hash===hash);
      check(entry && entry.user===entry.chat && pairCode(entry)===code,'Код недействителен или уже использован. Открой /start.',401);
      const {user,chat} = entry;
      const token = 'qa_' + secret();
      const devices = data.devices.filter(d => d.user !== user);
      // One active QA Kit per account. Re-pairing also invalidates browser sessions.
      for (const [hash, v] of volatile) if (v.user === user) volatile.delete(hash);
      devices.push({ user, chat, hash: digest(token), until: clock() + 90 * 86400000 });
      save({ ...data, devices, pending:data.pending.filter(d=>d.user!==user) });
      return token;
    },
    authenticate(token) {
      const hash = digest(token);
      const device = data.devices.find(d => d.hash === hash && d.until > clock());
      check(device && device.chat === device.user, 'Подключи QA Kit через бота.', 401);
      return device.user;
    },
    revoke(user) {
      save({ ...data, devices: data.devices.filter(d => d.user !== user), pending:data.pending.filter(d=>d.user!==user) });
      for (const [hash, v] of volatile) if (v.user === user) volatile.delete(hash);
    },
    ticket(user, report) {
      check(registered(user), 'Сначала подключи QA Kit.', 403);
      return issue('open', user, 5 * 60_000, { report });
    },
    statsTicket(user, release) {
      check(registered(user), 'Сначала подключи QA Kit.', 403);
      return issue('open',user,5*60_000,{stats:number(release)});
    },
    enter(ticket) {
      const { user, report, stats } = lookup('open', ticket, true);
      check(registered(user), 'Доступ отозван.', 401);
      if(stats)return {stats,session:issue('stats',user,8*3600_000)};
      return { report, session: issue('session', user, 8 * 3600_000) };
    },
    session(key,stats=false) {
      const { user } = lookup(stats?'stats':'session', key);
      check(registered(user), 'Доступ отозван.', 401);
      return user;
    },
  };
}
