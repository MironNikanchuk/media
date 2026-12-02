import { esc } from './telegram.mjs';
export const TOPICS = [
  {key:'durka',name:'01 / durka',color:16766590,card:'<b>durka · мультики без диагноза</b>\nАвторские мультфильмы, 15–35 секунд.\nИдея → сценарий → согласование → материалы → тест → согласование → полный рендер → QC.\nЗдесь: идеи, референсы, персонажи, сценарии, тесты и готовые ролики.\n/task durka | задача | @исполнитель или auto | дата\n/video durka | название\nСсылки на аккаунты пока не внесены.'},
  {key:'clipnulsya',name:'02 / clipnulsya',color:16478047,card:'<b>clipnulsya · пока ты пропускал стримы</b>\nНарезки разрешённых источников, 20–50 секунд.\nЗдесь: источники и права, таймкоды, транскрипции, монтаж, QC и статистика.\nДля каждого исходника фиксируйте источник и разрешение на использование.\n/task clipnulsya | задача | auto | дата\n/video clipnulsya | название\nСсылки на аккаунты пока не внесены.'},
  {key:'izvilina',name:'03 / izvilina',color:13338331,card:'<b>izvilina · +1 извилина за просмотр</b>\nПознавательные ролики, 25–60 секунд.\nЗдесь: темы, проверяемые источники, сценарии, инфографика, озвучка и результаты.\nДо согласования сценария нужен FACT_CHECKED.\n/task izvilina | задача | auto | дата\n/video izvilina | название\nСсылки на аккаунты пока не внесены.'},
  {key:'knowledge',name:'Knowledge Base',color:7322096,card:'<b>BLIZZARD MEDIA · база знаний</b>\nТри бренда: durka, clipnulsya, izvilina.\nСтандарт видео: 1080×1920, 30 FPS, MP4 H.264/AAC.\nХраним исходники и чистый мастер. Сценарий, тест и QC согласуют администраторы.\nПароли и токены в группе не размещаем.\n<a href="https://miro.com/app/board/uXjVEHO_KR0=/?moveToWidget=3458764692253889746">Master Flow в Miro</a>\n/help — команды операционного менеджера.'},
  {key:'offers',name:'Offers',color:9367192,card:'<b>Рекламные офферы</b>\nШаблон карточки: рекламодатель, договор, бренд, площадки, география, CPM, оплачиваемые просмотры, бюджет, сроки, маркировка, условия и статус проверки.\nНеполные карточки: PENDING REVIEW.\nБот первой версии не подключает рекламу и не подтверждает выплаты.\nОбщие просмотры, принятые просмотры, начисления и выплаты учитываются отдельно.'},
  {key:'analytics',name:'Analytics',color:16749490,card:'<b>Отчёты и аналитика</b>\nЕжедневная и недельная сводки, просроченные задачи, блокировки и очередь согласований.\nМетрики публикаций вносятся командой /metrics. Замеры: 24 часа, 72 часа и 7 дней.\n/report day или /report week\nПросмотры из последних замеров — накопленные, не прирост.\nНеизвестные показатели обозначаются как отсутствующие.'},
  {key:'development',name:'Development',color:7322096,card:'<b>Разработка Content Factory</b>\nТехнические задачи, ошибки, интеграции и улучшения.\nТекущая версия: Telegram-менеджер. Генерация, рендер, публикации и API соцсетей подключаются отдельными модулями.\n/health — состояние бота\n/audit — последние изменения\nРепозиторий: https://github.com/MironNikanchuk/media'},
  {key:'general',name:'General',color:9367192,card:'<b>BLIZZARD MEDIA · управление студией</b>\n/help — команды\n/dashboard — текущая сводка\n/tasks — задачи\n/team — команда и распределение\n/reviews — очередь согласований\n/report — отчёт\nРешения по сценариям, тестам и QC принимают администраторы.\nБот распределяет задачи между указанными исполнителями с учётом текущей нагрузки.'}
];

export async function checkAccess(api, config) {
  const me = await api.call('getMe');
  const chat = await api.call('getChat',{chat_id:config.chatId});
  const member = await api.call('getChatMember',{chat_id:config.chatId,user_id:me.id});
  if (chat.type !== 'supergroup' || !chat.is_forum) throw new Error('В группе нужно включить темы.');
  if (!['administrator','creator'].includes(member.status) || !member.can_manage_topics || !member.can_pin_messages) {
    throw new Error('Боту нужны права администратора: управление темами и закрепление сообщений.');
  }
  return {me,chat,member};
}

export async function setupTopics(store,api,config) {
  await checkAccess(api,config);
  const result=[];
  for (const topic of TOPICS) {
    let saved=store.topic(topic.key);
    if (saved && ['creating','unknown'].includes(saved.state)) {
      result.push(`${topic.name}: REVIEW REQUIRED; /topicbind ${topic.key} | ID существующей темы`); continue;
    }
    if (!saved?.thread_id) {
      store.db.prepare("INSERT INTO topics(key,state) VALUES (?,'creating') ON CONFLICT(key) DO UPDATE SET state='creating'").run(topic.key);
      let created;
      try {created=await api.call('createForumTopic',{chat_id:config.chatId,name:topic.name,icon_color:topic.color});}
      catch(error){store.db.prepare('UPDATE topics SET state=? WHERE key=?').run(error.uncertain?'unknown':'error',topic.key);throw error;}
      store.db.prepare("UPDATE topics SET thread_id=?,state='ready' WHERE key=?").run(created.message_thread_id,topic.key);
      saved=store.topic(topic.key);
      store.audit('system','topic.created',topic.key,String(saved.thread_id));
    }
    if (!saved.card_id && store.get(`card:${topic.key}`) !== 'unknown') {
      store.set(`card:${topic.key}`,'unknown');
      try {
        const msg=await api.send(config.chatId,topic.card,saved.thread_id);
        store.db.prepare('UPDATE topics SET card_id=? WHERE key=?').run(msg.message_id,topic.key);
        store.set(`card:${topic.key}`,'sent'); saved=store.topic(topic.key);
      }catch(error){if(!error.uncertain)store.set(`card:${topic.key}`,'error');throw error;}
    }
    if (saved.card_id && store.get(`pinned:${topic.key}`)!=='true') {
      await api.call('pinChatMessage',{chat_id:config.chatId,message_id:saved.card_id,disable_notification:true});
      store.set(`pinned:${topic.key}`,'true');
    }
    result.push(`${topic.name}: готово`);
  }
  await api.call('setMyCommands',{scope:{type:'chat',chat_id:config.chatId},commands:[
    {command:'dashboard',description:'Сводка студии'}, {command:'tasks',description:'Задачи и сроки'},
    {command:'videos',description:'Ролики и статусы'}, {command:'reviews',description:'Очередь согласований'},
    {command:'report',description:'Ежедневный или недельный отчёт'}, {command:'team',description:'Команда'},
    {command:'help',description:'Все команды'}, {command:'health',description:'Состояние бота'}
  ]});
  return result.map(esc).join('\n');
}
