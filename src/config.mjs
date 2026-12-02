export function loadConfig(env = process.env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = Number(env.TELEGRAM_CHAT_ID);
  if (!token || !/^\d+:[\w-]+$/.test(token)) throw new Error('Укажи TELEGRAM_BOT_TOKEN в .env.');
  if (!Number.isSafeInteger(chatId) || chatId >= 0) throw new Error('TELEGRAM_CHAT_ID должен быть отрицательным ID группы.');
  const timezone = env.TIMEZONE || 'Europe/Moscow';
  new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  const time = (name, fallback) => {
    const value = env[name] || fallback;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error(`${name}: нужен формат HH:MM.`);
    return value;
  };
  const weeklyDay = Number(env.WEEKLY_REPORT_DAY || 7);
  const reminderMinutes = Number(env.REMINDER_INTERVAL_MINUTES || 360);
  if (!Number.isInteger(weeklyDay) || weeklyDay < 1 || weeklyDay > 7) throw new Error('WEEKLY_REPORT_DAY: 1–7.');
  if (!Number.isInteger(reminderMinutes) || reminderMinutes < 5) throw new Error('REMINDER_INTERVAL_MINUTES: минимум 5.');
  const admins = (env.ADMIN_USER_IDS || '').split(',').filter(Boolean).map(x => Number(x.trim()));
  if (admins.some(x => !Number.isSafeInteger(x) || x <= 0)) throw new Error('ADMIN_USER_IDS: положительные ID через запятую.');
  return { token, chatId, timezone, databasePath: env.DATABASE_PATH || './data/media.sqlite',
    dailyTime: time('DAILY_REPORT_TIME', '21:00'), weeklyTime: time('WEEKLY_REPORT_TIME', '21:10'),
    weeklyDay, reminderMinutes, admins, setupOnStart: env.SETUP_ON_START === 'true' };
}

export function localClock(now, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(now).filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`,
    weekday: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(parts.weekday) + 1 };
}

export function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error('Дата: YYYY-MM-DDTHH:MM+03:00 (или Z).');
  }
  const datePart = value.slice(0,10);
  const [year, month, day] = datePart.split('-').map(Number);
  if (new Date(Date.UTC(year,month-1,day)).toISOString().slice(0,10) !== datePart) throw new Error('Такой даты нет в календаре.');
  return new Date(value).toISOString();
}
