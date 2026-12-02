import {localClock} from './config.mjs';
import {buildReport,deliverOnce} from './reports.mjs';
import {createTask,pickAssignee,BRANDS} from './domain.mjs';
import {esc} from './telegram.mjs';
export async function tick(store,api,config,now=new Date()) {
  const clock=localClock(now,config.timezone);
  const analytics=store.thread('analytics'), general=store.thread('general');
  if(!analytics || !general)return;
  // A restart catches up reports later on the same day. Uncertain sends are not repeated.
  if(clock.time>=config.dailyTime) await deliverOnce(store,api,`daily:${clock.date}`,config.chatId,
    buildReport(store,{now,timezone:config.timezone}),analytics);
  if(clock.weekday===config.weeklyDay && clock.time>=config.weeklyTime) await deliverOnce(store,api,`weekly:${clock.date}`,config.chatId,
    buildReport(store,{days:7,now,timezone:config.timezone}),analytics);
  if(clock.time>='09:00' && clock.time<'12:00' && JSON.parse(store.get('roster','[]')).length) {
    for(const b of BRANDS) {
      const key=`plan:${clock.date}:${b}`;
      if(store.get(key))continue;
      const assignee=pickAssignee(store,b);
      if(assignee==='не назначен')continue;
      store.db.exec('BEGIN IMMEDIATE');
      try {
        const id=createTask(store,{brand:b,title:`План выпуска ${clock.date}: выбрать идею, обновить статусы роликов и зафиксировать блокировки`,assignee,
          dueAt:new Date(now.getTime()+9*3600000).toISOString(),actor:0});
        store.set(key,id); store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}
    }
    const ids=BRANDS.map(b=>store.get(`plan:${clock.date}:${b}`)).filter(Boolean);
    if(ids.length)await deliverOnce(store,api,`plan-notice:${clock.date}`,config.chatId,
      `<b>План на ${clock.date}</b>\nСозданы задачи: ${ids.map(x=>'#'+x).join(', ')}.\n/tasks — исполнители и сроки.`,general);
  }
  const bucket=Math.floor(now.getTime()/(config.reminderMinutes*60000));
  const overdue=store.db.prepare("SELECT * FROM tasks WHERE due_at<? AND status!='done' ORDER BY due_at LIMIT 10").all(now.toISOString());
  if(overdue.length)await deliverOnce(store,api,`reminder:${bucket}`,config.chatId,
    '<b>Просроченные задачи</b>\n'+overdue.map(x=>`#${x.id} · ${esc(x.brand)} · ${esc(x.title)} · ${esc(x.assignee)}`).join('\n'),general);
  // Activity stores IDs and timestamps only, not message bodies; retain it for 30 days.
  store.db.prepare('DELETE FROM activity WHERE at<?').run(new Date(now.getTime()-30*86400000).toISOString());
}
