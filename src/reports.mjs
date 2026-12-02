import { esc } from './telegram.mjs';
import { localClock } from './config.mjs';
export function buildReport(store, {days=1, now=new Date(), timezone='Europe/Moscow'} = {}) {
  const since = new Date(now.getTime() - days*86400000).toISOString();
  const tasks = store.db.prepare("SELECT * FROM tasks WHERE status!='done' ORDER BY due_at").all();
  const due = tasks.filter(x => x.due_at < now.toISOString());
  const blocked = tasks.filter(x => x.status === 'blocked');
  const videos = store.db.prepare('SELECT brand,state,COUNT(*) AS n FROM videos GROUP BY brand,state ORDER BY brand,state').all();
  const done = store.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='task.status' AND detail='done' AND at>=?").get(since).n;
  const activity = store.db.prepare('SELECT COUNT(*) AS messages,COUNT(DISTINCT actor) AS people FROM activity WHERE at>=?').get(since);
  const pending = store.db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'").get().n;
  const publications = store.db.prepare(`SELECT p.*,v.brand,v.title,m.views,m.measured_at FROM publications p JOIN videos v ON v.id=p.video_id
    LEFT JOIN metrics m ON m.id=(SELECT id FROM metrics WHERE publication_id=p.id ORDER BY measured_at DESC LIMIT 1) ORDER BY p.published_at DESC`).all();
  const fresh = publications.filter(x => x.published_at >= since);
  const needsMetrics = publications.filter(x => {
    const age = now.getTime() - Date.parse(x.published_at);
    const latest = x.measured_at ? Date.parse(x.measured_at)-Date.parse(x.published_at) : -1;
    return [24,72,168].some(h => age >= h*3600000 && latest < h*3600000);
  });
  const unknown = store.db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE state IN ('unknown','sending')").get().n;
  const lines = [`<b>BLIZZARD MEDIA · ${days===1?'Ежедневный':'Недельный'} отчёт</b>`,
    `${localClock(now,timezone).date} · ${esc(timezone)} · последние ${days*24} ч`, '',
    `<b>Задачи</b>: активных ${tasks.length}, завершений за период ${done}`,
    `Просрочено: ${due.length} · заблокировано: ${blocked.length} · согласований: ${pending}`,
    ...due.slice(0,6).map(x => `⚠️ #${x.id} ${esc(x.brand)} · ${esc(x.title)} · ${esc(x.assignee)}`),
    '', '<b>Производство</b>', ...videos.map(x=>`${esc(x.brand)} · ${esc(x.state)}: ${x.n}`)];
  if (!videos.length) lines.push('Ролики ещё не заведены.');
  lines.push('',`<b>Публикации за период</b>: ${fresh.length}`);
  for (const platform of ['youtube','tiktok','instagram']) {
    const items = publications.filter(x=>x.platform===platform);
    const known = items.filter(x=>x.views!==null);
    lines.push(`${platform}: ${items.length} публикаций · ${known.length ? known.reduce((sum,x)=>sum+x.views,0).toLocaleString('ru-RU')+' просмотров по последним снимкам' : 'статистика не подключена'}`);
  }
  lines.push(`Нужно внести замеры 24/72 ч/7 дней: ${needsMetrics.length}`);
  for (const p of needsMetrics.slice(0,6)) lines.push(`📊 P${p.id} ${esc(p.brand)} · ${esc(p.platform)} · /metrics ${p.id} ...`);
  lines.push('',`<b>Группа</b>: ${activity.messages} сообщений, ${activity.people} активных участников (с момента запуска бота).`,
    '<b>Финансы</b>: источники выручки, выплат и расходов пока не подключены.');
  if (unknown) lines.push(`⚠️ Отправок без подтверждения: ${unknown}; проверьте журнал перед повтором.`);
  lines.push('', '<i>Просмотры — накопленные значения из последних ручных замеров, не прирост за период. Отсутствующие показатели не считаются нулевыми.</i>');
  return lines.join('\n');
}

export async function deliverOnce(store, api, key, chatId, text, threadId) {
  if (!store.claim(key)) return false;
  try {
    const msg = await api.send(chatId,text,threadId);
    store.delivered(key,msg.message_id); return true;
  } catch(error) { store.failedDelivery(key,error.uncertain ?? true); throw error; }
}
