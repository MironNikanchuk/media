import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.mjs';
import {createTask,createVideo,transitionVideo,requestApproval,decideApproval,addPublication,addMetrics,pickAssignee} from '../src/domain.mjs';
import {buildReport,deliverOnce} from '../src/reports.mjs';
import {Telegram,TelegramError,splitHtmlLines} from '../src/telegram.mjs';
import {loadConfig,parseDate,localClock} from '../src/config.mjs';
import {setupTopics} from '../src/topics.mjs';
import {Commands} from '../src/commands.mjs';
import {tick} from '../src/scheduler.mjs';
const cfg={chatId:-100123,admins:[],timezone:'Asia/Tashkent',dailyTime:'21:00',weeklyTime:'21:10',weeklyDay:7,reminderMinutes:360};
const actor={id:123,username:'member1',is_bot:false};
function apiMock() {
  const calls=[];let id=10;
  return {calls,
    async call(method,payload){calls.push({method,payload});if(method==='getMe')return{id:1,username:'test_bot'};
      if(method==='getChat')return{type:'supergroup',is_forum:true};
      if(method==='getChatMember')return{status:payload.user_id===1?'administrator':'member',can_manage_topics:true,can_pin_messages:true};
      if(method==='createForumTopic')return{message_thread_id:++id};return true;},
    async send(chatId,text,threadId,extra){calls.push({method:'send',chatId,text,threadId,extra});return{message_id:++id};}
  };
}
test('dates are explicit and invalid calendar days are rejected',()=>{
  assert.equal(parseDate('2026-12-02T21:00+05:00'),'2026-12-02T16:00:00.000Z');
  assert.throws(()=>parseDate('2026-02-30T21:00+05:00'));
  assert.throws(()=>parseDate('2026-12-02 21:00'));
  assert.equal(localClock(new Date('2026-12-02T16:00:00Z'),'Asia/Tashkent').time,'21:00');
});
test('configuration fails closed on missing secrets and invalid IDs',()=>{
  assert.throws(()=>loadConfig({}));
  assert.throws(()=>loadConfig({TELEGRAM_BOT_TOKEN:'123:abc',TELEGRAM_CHAT_ID:'x'}));
  assert.throws(()=>loadConfig({TELEGRAM_BOT_TOKEN:'123:abc',TELEGRAM_CHAT_ID:'-123',DAILY_REPORT_TIME:'25:00'}));
});
test('pipeline enforces fact checking, script approval, test approval and QC',()=>{
  const s=new Store();try{
    const id=createVideo(s,'izvilina','Почему небо синее',actor.id);
    assert.throws(()=>transitionVideo(s,id,'READY_TO_PUBLISH',actor.id));
    transitionVideo(s,id,'RESEARCHED',actor.id);transitionVideo(s,id,'SCRIPT_READY',actor.id);
    assert.throws(()=>requestApproval(s,id,'script',actor.id));
    transitionVideo(s,id,'FACT_CHECKED',999);
    const approval=requestApproval(s,id,'script',actor.id);decideApproval(s,approval,true,999);
    assert.throws(()=>decideApproval(s,approval,true,999));
    for(const next of ['ASSETS_READY','IN_PRODUCTION','TEST_RENDERED'])transitionVideo(s,id,next,actor.id);
    assert.throws(()=>transitionVideo(s,id,'RENDERED',actor.id));
    decideApproval(s,requestApproval(s,id,'test',actor.id),true,999);
    transitionVideo(s,id,'RENDERED',actor.id);transitionVideo(s,id,'QC_PENDING',actor.id);
    assert.throws(()=>transitionVideo(s,id,'QC_PASSED',actor.id));
    decideApproval(s,requestApproval(s,id,'qc',actor.id),true,999);
    transitionVideo(s,id,'READY_TO_PUBLISH',actor.id);
    const p=addPublication(s,id,'youtube','https://youtu.be/example','2026-01-01T12:00:00.000Z',actor.id);
    addMetrics(s,p,{views:100,likes:5,shares:1,completion:null},actor.id);
    assert.throws(()=>addMetrics(s,p,{views:-1,likes:0,shares:0,completion:0},actor.id));
    assert.throws(()=>addPublication(s,id,'youtube','https://evil.test/x','2026-01-01T12:00:00Z',actor.id));
    assert.equal(s.db.prepare('SELECT state FROM videos WHERE id=?').get(id).state,'PUBLISHED');
  }finally{s.close();}
});
test('outdated approvals cannot approve a changed video',()=>{
  const s=new Store();try{
    const id=createVideo(s,'durka','Тест',1);transitionVideo(s,id,'RESEARCHED',1);transitionVideo(s,id,'SCRIPT_READY',1);
    const a=requestApproval(s,id,'script',1);transitionVideo(s,id,'BLOCKED',1);
    assert.throws(()=>decideApproval(s,a,true,999));
  }finally{s.close();}
});
test('members cannot approve through commands or callbacks',async()=>{
  const s=new Store(),api=apiMock();try{
    const id=createVideo(s,'durka','Тест',1);transitionVideo(s,id,'RESEARCHED',1);transitionVideo(s,id,'SCRIPT_READY',1);
    const a=requestApproval(s,id,'script',1);
    const c=new Commands(s,api,cfg,{username:'test_bot'});
    await assert.rejects(c.execute('approve',String(a),{from:actor},()=>{}));
    await c.callback({id:'cb',from:actor,message:{chat:{id:cfg.chatId}},data:`review:approve:${a}`});
    assert.equal(s.db.prepare('SELECT status FROM approvals WHERE id=?').get(a).status,'pending');
    assert.equal(api.calls.at(-1).payload.show_alert,true);
    await c.message({chat:{id:999},from:actor,message_id:1,date:1,text:'/video durka | x'});
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM videos').get().n,1);
  }finally{s.close();}
});
test('tasks distribute among eligible members by active workload',()=>{
  const s=new Store();try{
    s.set('roster',JSON.stringify([{username:'@alice',brands:['durka'],role:'writer'},{username:'@bobby',brands:['durka'],role:'animator'}]));
    createTask(s,{brand:'durka',title:'A',assignee:'@alice',dueAt:'2026-12-03T12:00:00Z',actor:1});
    assert.equal(pickAssignee(s,'durka'),'@bobby');assert.equal(pickAssignee(s,'izvilina'),'не назначен');
  }finally{s.close();}
});
test('reports distinguish unknown metrics from actual zero and use latest snapshot',()=>{
  const s=new Store();try{
    const id=createVideo(s,'durka','Тест',1);
    s.db.prepare("UPDATE videos SET state='READY_TO_PUBLISH' WHERE id=?").run(id);
    const p=addPublication(s,id,'youtube','https://youtu.be/test','2026-01-01T12:00:00.000Z',1);
    let text=buildReport(s,{now:new Date('2026-01-03T12:00:00Z')});
    assert.match(text,/youtube: 1 публикаций · статистика не подключена/);
    addMetrics(s,p,{views:10,likes:0,shares:0,completion:null},1,new Date('2026-01-02T12:00:00Z'));
    addMetrics(s,p,{views:20,likes:1,shares:0,completion:null},1,new Date('2026-01-03T12:00:00Z'));
    text=buildReport(s,{now:new Date('2026-01-03T12:01:00Z')});
    assert.match(text,/20 просмотров/);assert.doesNotMatch(text,/30 просмотров/);
  }finally{s.close();}
});
test('uncertain sends are not automatically repeated across retries',async()=>{
  const s=new Store();try{
    let calls=0;const api={send:async()=>{calls++;throw new TelegramError(0,'unknown',true);}};
    await assert.rejects(deliverOnce(s,api,'daily:date',-1,'text',1));
    assert.equal(await deliverOnce(s,api,'daily:date',-1,'text',1),false);assert.equal(calls,1);
  }finally{s.close();}
});
test('topic setup and cards are idempotent',async()=>{
  const s=new Store(),api=apiMock();try{
    await setupTopics(s,api,cfg);await setupTopics(s,api,cfg);
    assert.equal(api.calls.filter(x=>x.method==='createForumTopic').length,8);
    assert.equal(api.calls.filter(x=>x.method==='send').length,8);
    assert.equal(api.calls.filter(x=>x.method==='pinChatMessage').length,8);
  }finally{s.close();}
});
test('unknown topic creation does not create a duplicate',async()=>{
  const s=new Store(),api=apiMock();try{
    const original=api.call;let failed=true;
    api.call=async(method,payload)=>{if(method==='createForumTopic' && failed){failed=false;throw new TelegramError(0,'unknown',true);}return original(method,payload);};
    await assert.rejects(setupTopics(s,api,cfg));await setupTopics(s,api,cfg);
    assert.equal(s.topic('durka').state,'unknown');assert.equal(s.topic('durka').thread_id,null);
    assert.equal(api.calls.filter(x=>x.method==='createForumTopic').length,7);
  }finally{s.close();}
});
test('scheduled reports and autonomous plan survive repeated ticks without duplicates',async()=>{
  const s=new Store(),api=apiMock();try{
    await setupTopics(s,api,cfg);
    s.set('roster',JSON.stringify([{username:'@secvector',brands:['durka'],role:'durka'},{username:'@mozah1st',brands:['clipnulsya','izvilina'],role:'production'}]));
    await tick(s,api,cfg,new Date('2026-12-03T04:30:00Z'));await tick(s,api,cfg,new Date('2026-12-03T04:31:00Z'));
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n,3);
    await tick(s,api,cfg,new Date('2026-12-03T16:00:00Z'));await tick(s,api,cfg,new Date('2026-12-03T16:01:00Z'));
    assert.equal(api.calls.filter(x=>x.method==='send' && x.text.includes('Ежедневный отчёт')).length,1);
  }finally{s.close();}
});
test('Telegram rejects uncertain write results without retry and hides tokens',async()=>{
  let count=0;const api=new Telegram('123:secret',async()=>{count++;throw new Error('123:secret');});
  await assert.rejects(api.call('sendMessage',{}),error=>error.uncertain && !error.message.includes('secret'));
  assert.equal(count,1);
  assert.ok(splitHtmlLines(Array(100).fill('<b>line</b> '+'.'.repeat(90)).join('\n')).every(x=>x.length<=3500));
});
