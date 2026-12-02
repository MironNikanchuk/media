import {setTimeout as delay} from 'node:timers/promises';
import {loadConfig} from './config.mjs';
import {Telegram} from './telegram.mjs';
import {Store} from './store.mjs';
import {checkAccess,setupTopics} from './topics.mjs';
import {Commands} from './commands.mjs';
import {tick} from './scheduler.mjs';

const config=loadConfig(),api=new Telegram(config.token),store=new Store(config.databasePath);
let running=true;
process.on('SIGTERM',()=>{running=false;});process.on('SIGINT',()=>{running=false;});
const log=(event,details={})=>console.log(JSON.stringify({at:new Date().toISOString(),event,...details}));
try {
  const {me,chat}=await checkAccess(api,config);
  const hook=await api.call('getWebhookInfo');
  if(hook.url)throw new Error('У бота активен webhook. Сначала согласуйте перенос; автоматически webhook не удаляется.');
  log('connected',{bot:me.username,chat:chat.id,timezone:config.timezone});
  const mode=process.argv[2];
  if(mode==='check') {
    log('check.ok',{forum:true,manageTopics:true,pinMessages:true});
  }else if(mode==='setup') {
    console.log(await setupTopics(store,api,config));
  }else {
    if(config.setupOnStart)console.log(await setupTopics(store,api,config));
    // Interrupted update handling is flagged for review instead of repeating external writes.
    const interrupted=store.db.prepare("UPDATE updates SET state='review_required' WHERE state='processing'").run().changes;
    if(interrupted)store.audit('system','updates.interrupted','restart',String(interrupted));
    const commands=new Commands(store,api,config,me);
    let nextTick=0;
    while(running) {
      try {
        const updates=await api.call('getUpdates',{offset:Number(store.get('offset','0')),timeout:25,allowed_updates:['message','callback_query']});
        for(const update of updates) {
          const claimed=store.db.prepare("INSERT OR IGNORE INTO updates VALUES (?,'processing')").run(update.update_id).changes;
          if(claimed) {
            try {
              if(update.message)await commands.message(update.message);
              if(update.callback_query)await commands.callback(update.callback_query);
              store.db.prepare("UPDATE updates SET state='done' WHERE id=?").run(update.update_id);
            }catch(error) {
              store.db.prepare("UPDATE updates SET state='review_required' WHERE id=?").run(update.update_id);
              store.audit('system','update.review_required',update.update_id,error.code?`telegram:${error.code}`:'handler_failed');
              log('update.review_required',{id:update.update_id,code:error.code||'handler_failed'});
            }
          }
          store.set('offset',update.update_id+1);
        }
        if(Date.now()>=nextTick) {await tick(store,api,config);nextTick=Date.now()+60000;store.set('heartbeat',new Date().toISOString());}
      }catch(error) {
        log('loop.error',{code:error.code||'local',uncertain:Boolean(error.uncertain)});
        if(error.code===401 || error.code===409)throw error;
        await delay(5000);
      }
    }
    log('stopped');
  }
}catch(error) {
  console.error(JSON.stringify({event:'fatal',message:String(error.message).replaceAll(config.token,'[REDACTED]')}));
  process.exitCode=1;
}finally {store.close();}
