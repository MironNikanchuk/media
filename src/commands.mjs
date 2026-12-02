import {esc} from './telegram.mjs';
import {parseDate} from './config.mjs';
import {TOPICS,setupTopics} from './topics.mjs';
import {buildReport} from './reports.mjs';
import {BRANDS,brand,boundedText,numberId,createTask,setTaskStatus,createVideo,transitionVideo,
  requestApproval,decideApproval,addPublication,addMetrics,pickAssignee} from './domain.mjs';

export const HELP = `<b>BLIZZARD MEDIA · команды</b>
/dashboard — состояние студии
/tasks [бренд] — активные задачи
/task бренд | задача | @исполнитель или auto | дата
/taskstate ID open/doing/blocked/done
/videos [бренд] — ролики и статусы
/video бренд | название
/state ID СТАТУС — следующий этап ролика
/review ID script/test/qc — запросить согласование
/reviews — ожидающие решения
/approve ID или /reject ID — решение администратора
/publication ID_ролика | youtube/tiktok/instagram | ссылка | дата
/publications — зарегистрированные публикации
/metrics ID_публикации | просмотры | лайки | репосты | досмотр_проценты_или_-
/report day/week — отчёт по фактическим данным
/team — команда; /join бренд,бренд — записаться исполнителем
/member @username | бренд,бренд | роль — назначение администратором
/setup — создать разделы и закрепить карточки (админ)
/topicbind ключ | ID_темы — привязать существующую тему (админ)
/health — расписание и подключения
/audit — журнал изменений (админ)

<b>Дата:</b> 2026-12-03T18:00+05:00
Пример: /task durka | Написать сценарий | auto | 2026-12-03T18:00+05:00
Статусы: IDEA → RESEARCHED → SCRIPT_READY → APPROVED → ASSETS_READY → IN_PRODUCTION → TEST_RENDERED → RENDERED → QC_PENDING → QC_PASSED → READY_TO_PUBLISH → SCHEDULED → PUBLISHED → TRACKING → ARCHIVED.
APPROVED и QC_PASSED устанавливаются через согласование. Для izvilina перед согласованием сценария нужен FACT_CHECKED. Полный рендер — после согласования теста.
Бот учитывает работу; создание видео и API соцсетей подключаются отдельно.`;

export class Commands {
  constructor(store,api,config,me) {Object.assign(this,{store,api,config,me});}
  async admin(user) {
    if(!user?.id || user.is_bot)return false;
    if(this.config.admins.includes(user.id))return true;
    const member=await this.api.call('getChatMember',{chat_id:this.config.chatId,user_id:user.id});
    return ['creator','administrator'].includes(member.status);
  }
  async requireAdmin(user) {if(!await this.admin(user))throw new Error('Эта команда доступна администраторам группы.');}
  split(text,count) {
    const parts=text.split('|').map(x=>x.trim());
    if(parts.length!==count || parts.some(x=>!x))throw new Error(`Нужно ${count} полей через |. См. /help.`);
    return parts;
  }
  async callback(q) {
    if(q.message?.chat?.id!==this.config.chatId)return;
    if(!/^review:(approve|reject):\d+$/.test(q.data||''))return;
    try {
      await this.requireAdmin(q.from);
      const [,action,id]=q.data.split(':');
      const result=decideApproval(this.store,numberId(id),action==='approve',q.from.id);
      await this.api.call('answerCallbackQuery',{callback_query_id:q.id,text:action==='approve'?'Утверждено':'На доработку'});
      await this.api.send(this.config.chatId,`Согласование #${id}: <b>${esc(result.status)}</b>. Ролик #${result.video_id}: ${esc(result.next)}.`,q.message.message_thread_id);
    }catch(error){await this.api.call('answerCallbackQuery',{callback_query_id:q.id,text:error.message.slice(0,180),show_alert:true});}
  }
  async message(m) {
    if(m.chat?.id!==this.config.chatId || !m.from || m.from.is_bot)return;
    if(m.message_id && !m.sender_chat)this.store.db.prepare('INSERT OR IGNORE INTO activity VALUES (?,?,?,?)')
      .run(m.message_id,m.message_thread_id||null,m.from.id,new Date(m.date*1000).toISOString());
    const match=/^\/([a-z]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(m.text||'');
    if(!match || (match[2] && match[2].toLowerCase()!==this.me.username.toLowerCase()))return;
    if(m.sender_chat)return; // Anonymous senders cannot be authenticated as individual administrators.
    const command=match[1],args=(match[3]||'').trim();
    const reply=(text,extra={})=>this.api.send(this.config.chatId,text,m.message_thread_id,extra);
    try {
      const output=await this.execute(command,args,m,reply);
      if(output)await reply(output);
    }catch(error) {
      this.store.audit(m.from.id,'command.error',command,error.code ? `telegram:${error.code}` : error.message);
      // A lost acknowledgement of a write is not safely repeatable.
      if(error.uncertain)throw error;
      await reply(`Не выполнено: ${esc(error.message)}\n/help — форматы команд.`);
    }
  }
  async execute(command,args,m,reply) {
    const {store,api,config}=this, actor=m.from.id;
    switch(command) {
      case 'start': case 'help': return HELP;
      case 'dashboard': return buildReport(store,{timezone:config.timezone});
      case 'report': {
        if(args && !['day','week'].includes(args))throw new Error('Укажи day или week.');
        return buildReport(store,{days:args==='week'?7:1,timezone:config.timezone});
      }
      case 'health': return `<b>Бот работает</b>\nЧасовой пояс: ${esc(config.timezone)}\nЕжедневно: ${config.dailyTime}\nНедельный: день ${config.weeklyDay}, ${config.weeklyTime}\nНапоминания: раз в ${config.reminderMinutes} мин при просрочке\nУтренний план: 09:00–12:00 при наличии исполнителей\nРазделов: ${store.db.prepare("SELECT COUNT(*) AS n FROM topics WHERE state='ready'").get().n}/${TOPICS.length}\nСоцсети: ручные замеры\nВидео: производство и публикация выполняются командой\nВерсия: 0.1.0`;
      case 'team': {
        const roster=JSON.parse(store.get('roster','[]'));
        return '<b>Команда</b>\n'+(roster.map(x=>`${esc(x.username)} — ${esc(x.brands.join(', '))} · ${esc(x.role)}`).join('\n')||'Исполнители пока не добавлены. /join или /member.');
      }
      case 'join': case 'member': {
        let username,brands,role;
        if(command==='member') {
          await this.requireAdmin(m.from);
          const parts=this.split(args,3); [username,brands,role]=parts;
        }else {
          if(!m.from.username)throw new Error('Нужен Telegram username для назначения задач.');
          username='@'+m.from.username; brands=args; role='участник';
        }
        if(!/^@[A-Za-z0-9_]{5,32}$/.test(username))throw new Error('Некорректный @username.');
        const list=brands.split(',').map(x=>brand(x.trim()));boundedText(role,'Роль',100);
        const roster=JSON.parse(store.get('roster','[]'));
        const record={username,brands:[...new Set(list)],role};
        const index=roster.findIndex(x=>x.username.toLowerCase()===username.toLowerCase());
        if(index<0)roster.push(record);else roster[index]=record;
        store.set('roster',JSON.stringify(roster));store.audit(actor,'team.updated',username,list.join(','));
        return `${esc(username)}: ${esc(list.join(', '))}. Автоматическое назначение включено.`;
      }
      case 'task': {
        const [b,title,who,due]=this.split(args,4);brand(b);
        const assignee=who==='auto'?pickAssignee(store,b):who;
        if(assignee!=='не назначен' && !/^@[A-Za-z0-9_]{5,32}$/.test(assignee))throw new Error('Исполнитель: @username или auto.');
        const id=createTask(store,{brand:b,title,assignee,dueAt:parseDate(due),actor});
        return `Задача <b>#${id}</b> · ${esc(b)}\n${esc(title)}\nИсполнитель: ${esc(assignee)}\nСрок: ${esc(due)}`;
      }
      case 'tasks': {
        if(args)brand(args);
        const rows=store.db.prepare("SELECT * FROM tasks WHERE status!='done' AND (?='' OR brand=?) ORDER BY due_at LIMIT 15").all(args,args);
        return '<b>Активные задачи</b>\n'+(rows.map(x=>`#${x.id} · ${esc(x.brand)} · ${esc(x.status)}\n${esc(x.title)} · ${esc(x.assignee)}\n${esc(new Date(x.due_at).toLocaleString('ru-RU',{timeZone:config.timezone}))}`).join('\n\n')||'Пока нет задач.');
      }
      case 'taskstate': {
        const [idValue,status]=args.split(/\s+/),id=numberId(idValue);
        const task=store.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
        if(!task)throw new Error('Задача не найдена.');
        if(task.created_by!==actor && task.assignee.toLowerCase()!=='@'+(m.from.username||'').toLowerCase())await this.requireAdmin(m.from);
        setTaskStatus(store,id,status,actor);return `Задача #${id}: ${esc(status)}.`;
      }
      case 'video': {
        const [b,title]=this.split(args,2),id=createVideo(store,b,title,actor);
        return `Ролик <b>#${id}</b> · ${esc(b)} · IDEA\n${esc(title)}`;
      }
      case 'videos': {
        if(args)brand(args);
        const rows=store.db.prepare("SELECT * FROM videos WHERE (?='' OR brand=?) ORDER BY id DESC LIMIT 20").all(args,args);
        return '<b>Ролики</b>\n'+(rows.map(x=>`#${x.id} · ${esc(x.brand)} · ${esc(x.state)} · ${esc(x.title)}`).join('\n')||'Пока нет роликов.');
      }
      case 'state': {
        const [idValue,next]=args.split(/\s+/),id=numberId(idValue);
        if(next==='FACT_CHECKED')await this.requireAdmin(m.from);
        transitionVideo(store,id,next,actor);return `Ролик #${id}: ${esc(next)}.`;
      }
      case 'review': {
        const [idValue,stage]=args.split(/\s+/),id=numberId(idValue);
        const approvalId=requestApproval(store,id,stage,actor);
        await reply(`<b>Согласование #${approvalId}</b>\nРолик #${id} · этап ${esc(stage)}\nАдминистратор проверяет материалы в теме и принимает решение.`,{
          reply_markup:{inline_keyboard:[[{text:'✅ Утвердить',callback_data:`review:approve:${approvalId}`},{text:'✏️ Доработать',callback_data:`review:reject:${approvalId}`}]]}
        });return null;
      }
      case 'reviews': {
        const rows=store.db.prepare("SELECT a.*,v.title FROM approvals a JOIN videos v ON v.id=a.video_id WHERE a.status='pending' ORDER BY a.id LIMIT 20").all();
        return '<b>Ожидают согласования</b>\n'+(rows.map(x=>`#${x.id} · ролик ${x.video_id} · ${esc(x.stage)} · ${esc(x.title)}`).join('\n')||'Очередь пуста.');
      }
      case 'approve': case 'reject': {
        await this.requireAdmin(m.from);const result=decideApproval(store,numberId(args),command==='approve',actor);
        return `Согласование #${args}: ${esc(result.status)}. Ролик #${result.video_id}: ${esc(result.next)}.`;
      }
      case 'publication': {
        const [idValue,platform,url,date]=this.split(args,4);
        const id=addPublication(store,numberId(idValue),platform,url,parseDate(date),actor);
        return `Публикация <b>P${id}</b> зарегистрирована. /metrics ${id} | просмотры | лайки | репосты | досмотр_или_-`;
      }
      case 'publications': {
        const rows=store.db.prepare('SELECT p.*,v.brand FROM publications p JOIN videos v ON v.id=p.video_id ORDER BY p.id DESC LIMIT 15').all();
        return '<b>Публикации</b>\n'+(rows.map(x=>`P${x.id} · ролик #${x.video_id} · ${esc(x.brand)} · ${esc(x.platform)}\n${esc(x.url)}`).join('\n')||'Пока нет публикаций.');
      }
      case 'metrics': {
        const [idValue,views,likes,shares,completion]=this.split(args,5);
        addMetrics(store,numberId(idValue),{views:Number(views),likes:Number(likes),shares:Number(shares),completion:completion==='-'?null:Number(completion)},actor);
        return `Замер для P${idValue} сохранён. Источник: ручной ввод; время: сейчас.`;
      }
      case 'audit': {
        await this.requireAdmin(m.from);
        return '<b>Журнал</b>\n'+store.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 15').all()
          .map(x=>`${esc(x.at)} · ${esc(x.actor)} · ${esc(x.action)} · ${esc(x.entity)}`).join('\n');
      }
      case 'setup': await this.requireAdmin(m.from); return await setupTopics(store,api,config);
      case 'topicbind': {
        await this.requireAdmin(m.from);const [key,idValue]=this.split(args,2);
        if(!TOPICS.some(x=>x.key===key))throw new Error('Ключи: '+TOPICS.map(x=>x.key).join(', '));
        const id=numberId(idValue),previous=store.topic(key);
        if(previous?.thread_id && previous.thread_id!==id)throw new Error('Для этого раздела уже сохранена другая тема. Изменение выполняется оператором на сервере.');
        store.db.prepare("INSERT INTO topics(key,thread_id,state) VALUES (?,?,'ready') ON CONFLICT(key) DO UPDATE SET thread_id=excluded.thread_id,state='ready'").run(key,id);
        store.audit(actor,'topic.bound',key,String(id));return `Раздел ${esc(key)} привязан к теме ${id}. /setup добавит карточку.`;
      }
      default:return 'Команда не найдена. /help — доступные команды.';
    }
  }
}
