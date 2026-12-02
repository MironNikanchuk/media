import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
export class Store {
  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true});
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS topics (key TEXT PRIMARY KEY, thread_id INTEGER, card_id INTEGER, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, brand TEXT NOT NULL, title TEXT NOT NULL,
        assignee TEXT NOT NULL, due_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_by INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS videos (id INTEGER PRIMARY KEY, brand TEXT NOT NULL, title TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'IDEA', created_by INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS publications (id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL REFERENCES videos(id),
        platform TEXT NOT NULL, url TEXT NOT NULL UNIQUE, published_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS metrics (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL REFERENCES publications(id),
        measured_at TEXT NOT NULL, views INTEGER NOT NULL CHECK(views>=0), likes INTEGER NOT NULL CHECK(likes>=0),
        shares INTEGER NOT NULL CHECK(shares>=0), completion REAL CHECK(completion>=0 AND completion<=100),
        UNIQUE(publication_id,measured_at));
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activity (message_id INTEGER PRIMARY KEY, thread_id INTEGER, actor INTEGER NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries (key TEXT PRIMARY KEY, state TEXT NOT NULL, message_id INTEGER, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals (id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL REFERENCES videos(id),
        stage TEXT NOT NULL, requested_by INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL,
        UNIQUE(video_id,stage));
      CREATE INDEX IF NOT EXISTS tasks_due ON tasks(status,due_at);
      CREATE INDEX IF NOT EXISTS metrics_publication ON metrics(publication_id,measured_at);
      CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
    `);
  }
  get(key, fallback = null) { return this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? fallback; }
  set(key, value) { this.db.prepare('INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,String(value)); }
  audit(actor, action, entity, detail = '') { this.db.prepare('INSERT INTO audit(at,actor,action,entity,detail) VALUES (?,?,?,?,?)').run(new Date().toISOString(),String(actor),action,String(entity),String(detail)); }
  topic(key) { return this.db.prepare('SELECT * FROM topics WHERE key=?').get(key); }
  thread(key) { return this.topic(key)?.thread_id; }
  claim(key) { return this.db.prepare("INSERT OR IGNORE INTO deliveries(key,state,at) VALUES (?,'sending',?)").run(key,new Date().toISOString()).changes === 1; }
  delivered(key, id) { this.db.prepare("UPDATE deliveries SET state='sent',message_id=? WHERE key=?").run(id,key); }
  failedDelivery(key, uncertain) {
    if (uncertain) this.db.prepare("UPDATE deliveries SET state='unknown' WHERE key=?").run(key);
    else this.db.prepare('DELETE FROM deliveries WHERE key=?').run(key);
  }
  close() { this.db.close(); }
}
