export const BRANDS = ['durka','clipnulsya','izvilina'];
export const PLATFORMS = ['youtube','tiktok','instagram'];
export const VIDEO_STATES = ['IDEA','RESEARCHED','SCRIPT_READY','FACT_CHECKED','APPROVED','ASSETS_READY','IN_PRODUCTION',
  'TEST_RENDERED','RENDERED','QC_PENDING','REVISION_REQUIRED','QC_PASSED','READY_TO_PUBLISH','SCHEDULED','PUBLISHED','TRACKING','ARCHIVED','BLOCKED','FAILED','REVIEW_REQUIRED'];
const NEXT = {
  IDEA:['RESEARCHED'], RESEARCHED:['SCRIPT_READY'], SCRIPT_READY:['FACT_CHECKED'], FACT_CHECKED:[], APPROVED:['ASSETS_READY'],
  ASSETS_READY:['IN_PRODUCTION'], IN_PRODUCTION:['TEST_RENDERED'], TEST_RENDERED:['RENDERED'], RENDERED:['QC_PENDING'],
  QC_PENDING:[], REVISION_REQUIRED:['SCRIPT_READY','IN_PRODUCTION'], QC_PASSED:['READY_TO_PUBLISH'],
  READY_TO_PUBLISH:['SCHEDULED'], SCHEDULED:[], PUBLISHED:['TRACKING'], TRACKING:['ARCHIVED'],
  BLOCKED:['IDEA'], FAILED:['IDEA'], REVIEW_REQUIRED:['IDEA']
};
export function brand(value) {
  if (!BRANDS.includes(value)) throw new Error(`Бренд: ${BRANDS.join(', ')}.`);
  return value;
}
export function boundedText(value, label, max=250) {
  value = String(value || '').trim();
  if (!value || value.length > max) throw new Error(`${label}: 1–${max} символов.`);
  return value;
}
export function numberId(value) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) throw new Error('Нужен положительный числовой ID.');
  return Number(value);
}
export function createTask(store, {brand: b, title, assignee, dueAt, actor}) {
  brand(b); boundedText(title,'Задача'); boundedText(assignee,'Исполнитель',64);
  const result = store.db.prepare('INSERT INTO tasks(brand,title,assignee,due_at,created_by,created_at) VALUES (?,?,?,?,?,?)')
    .run(b,title,assignee,dueAt,actor,new Date().toISOString());
  const id = Number(result.lastInsertRowid); store.audit(actor,'task.created',id,assignee); return id;
}
export function setTaskStatus(store, id, status, actor) {
  if (!['open','doing','blocked','done'].includes(status)) throw new Error('Статус: open, doing, blocked, done.');
  const result = store.db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status,id);
  if (!result.changes) throw new Error('Задача не найдена.');
  store.audit(actor,'task.status',id,status);
}
export function createVideo(store, b, title, actor) {
  brand(b); boundedText(title,'Название');
  const result = store.db.prepare('INSERT INTO videos(brand,title,created_by,created_at) VALUES (?,?,?,?)').run(b,title,actor,new Date().toISOString());
  const id = Number(result.lastInsertRowid); store.audit(actor,'video.created',id,b); return id;
}
export function videoById(store, id) {
  const video = store.db.prepare('SELECT * FROM videos WHERE id=?').get(id);
  if (!video) throw new Error('Ролик не найден.');
  return video;
}
export function transitionVideo(store, id, next, actor) {
  const video = videoById(store,id);
  if (!VIDEO_STATES.includes(next)) throw new Error('Неизвестный статус ролика.');
  if (['APPROVED','QC_PASSED','PUBLISHED'].includes(next)) throw new Error('Этот статус устанавливается согласованием или регистрацией публикации.');
  if (!['BLOCKED','FAILED','REVIEW_REQUIRED','REVISION_REQUIRED'].includes(next) && !(NEXT[video.state] || []).includes(next)) {
    throw new Error(`Переход ${video.state} → ${next} недоступен.`);
  }
  if (next === 'FACT_CHECKED' && video.brand !== 'izvilina') throw new Error('FACT_CHECKED используется для izvilina.');
  if (next === 'RENDERED' && !store.db.prepare("SELECT id FROM approvals WHERE video_id=? AND stage='test' AND status='approved'").get(id)) {
    throw new Error('Сначала согласуйте тестовый фрагмент: /review ID test.');
  }
  store.db.prepare('UPDATE videos SET state=? WHERE id=?').run(next,id);
  if (next === 'REVISION_REQUIRED') store.db.prepare('DELETE FROM approvals WHERE video_id=?').run(id);
  store.audit(actor,'video.state',id,`${video.state} -> ${next}`);
}
export function requestApproval(store, id, stage, actor) {
  const video = videoById(store,id);
  const expected = {script:video.brand === 'izvilina' ? 'FACT_CHECKED' : 'SCRIPT_READY',test:'TEST_RENDERED',qc:'QC_PENDING'};
  if (!expected[stage]) throw new Error('Этап: script, test, qc.');
  if (video.state !== expected[stage]) throw new Error(`Для ${stage} нужен статус ${expected[stage]}.`);
  const previous = store.db.prepare('SELECT * FROM approvals WHERE video_id=? AND stage=?').get(id,stage);
  if (previous) throw new Error(`Согласование #${previous.id} уже существует: ${previous.status}.`);
  const result = store.db.prepare('INSERT INTO approvals(video_id,stage,requested_by,created_at) VALUES (?,?,?,?)').run(id,stage,actor,new Date().toISOString());
  const approvalId = Number(result.lastInsertRowid); store.audit(actor,'approval.requested',approvalId,`${id}:${stage}`); return approvalId;
}
export function decideApproval(store, id, approve, actor) {
  const item = store.db.prepare('SELECT * FROM approvals WHERE id=?').get(id);
  if (!item || item.status !== 'pending') throw new Error('Согласование уже обработано или не найдено.');
  const video = videoById(store,item.video_id);
  const expected = {script:video.brand === 'izvilina' ? 'FACT_CHECKED' : 'SCRIPT_READY',test:'TEST_RENDERED',qc:'QC_PENDING'};
  if (video.state !== expected[item.stage]) throw new Error('Статус ролика изменился. Создайте актуальное согласование.');
  const status = approve ? 'approved' : 'rejected';
  const next = !approve ? 'REVISION_REQUIRED' : ({script:'APPROVED',test:'TEST_RENDERED',qc:'QC_PASSED'})[item.stage];
  store.db.exec('BEGIN IMMEDIATE');
  try {
    store.db.prepare('UPDATE approvals SET status=? WHERE id=?').run(status,id);
    store.db.prepare('UPDATE videos SET state=? WHERE id=?').run(next,item.video_id);
    store.audit(actor,`approval.${status}`,id,`${item.video_id}:${item.stage}`);
    store.db.exec('COMMIT');
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
  return {...item, status, next};
}
export function addPublication(store, id, platform, url, publishedAt, actor) {
  const video = videoById(store,id);
  if (!['READY_TO_PUBLISH','SCHEDULED','PUBLISHED','TRACKING'].includes(video.state)) throw new Error('Публикация регистрируется после QC и READY_TO_PUBLISH.');
  if (!PLATFORMS.includes(platform)) throw new Error('Площадка: youtube, tiktok, instagram.');
  boundedText(url,'Ссылка',500);
  if(Date.parse(publishedAt)>Date.now()+60000)throw new Error('Фактическая публикация не может быть в будущем.');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Нужна ссылка https на публикацию.'); }
  const hosts = {youtube:['youtube.com','www.youtube.com','youtu.be'],tiktok:['tiktok.com','www.tiktok.com','vm.tiktok.com','vt.tiktok.com'],instagram:['instagram.com','www.instagram.com']};
  if (parsed.protocol !== 'https:' || !hosts[platform].includes(parsed.hostname) || parsed.username || parsed.password) throw new Error('Ссылка должна вести на выбранную площадку по HTTPS.');
  const result = store.db.prepare('INSERT INTO publications(video_id,platform,url,published_at) VALUES (?,?,?,?)').run(id,platform,url,publishedAt);
  store.db.prepare("UPDATE videos SET state='PUBLISHED' WHERE id=?").run(id);
  const publicationId = Number(result.lastInsertRowid); store.audit(actor,'publication.recorded',publicationId,url); return publicationId;
}
export function addMetrics(store, publicationId, values, actor, now=new Date()) {
  if (!store.db.prepare('SELECT id FROM publications WHERE id=?').get(publicationId)) throw new Error('Публикация не найдена.');
  for (const key of ['views','likes','shares']) if (!Number.isSafeInteger(values[key]) || values[key] < 0) throw new Error(`${key}: целое число ≥ 0.`);
  if (values.completion !== null && (!Number.isFinite(values.completion) || values.completion < 0 || values.completion > 100)) throw new Error('Досмотр: 0–100 или знак «-», если неизвестен.');
  store.db.prepare('INSERT INTO metrics(publication_id,measured_at,views,likes,shares,completion) VALUES (?,?,?,?,?,?)')
    .run(publicationId,now.toISOString(),values.views,values.likes,values.shares,values.completion);
  store.audit(actor,'metrics.recorded',publicationId,'manual');
}

export function pickAssignee(store, b) {
  const roster = JSON.parse(store.get('roster','[]')).filter(x => x.brands.includes(b));
  if (!roster.length) return 'не назначен';
  const count = store.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE assignee=? AND status NOT IN ('done')");
  return roster.map(x => ({...x,load:count.get(x.username).n})).sort((a,b)=>a.load-b.load || a.username.localeCompare(b.username))[0].username;
}
