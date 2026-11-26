import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export class Store {
  constructor(root) {
    this.root = resolve(root);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(this.root, 'control.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, task TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, body TEXT NOT NULL);`);
  }
  close() { this.db.close(); }
  get(id) {
    const row = this.db.prepare('SELECT body FROM tasks WHERE id=?').get(id);
    if (!row) throw new Error(`Unknown task: ${id}`);
    return JSON.parse(row.body);
  }
  list() { return this.db.prepare('SELECT body FROM tasks ORDER BY rowid').all().map(r => JSON.parse(r.body)); }
  save(task, type, data = {}) {
    task.updatedAt = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO tasks VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
        .run(task.id, JSON.stringify(task));
      this.db.prepare('INSERT INTO events(task,body) VALUES (?,?)')
        .run(task.id, JSON.stringify({ type, at: task.updatedAt, ...data }));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return task;
  }
  create(input) {
    return this.save({ id: randomUUID(), status: 'queued', attempts: [], checkpoints: [],
      createdAt: new Date().toISOString(), ...input }, 'task.created');
  }
  events(id) {
    return this.db.prepare('SELECT seq,body FROM events WHERE task=? ORDER BY seq').all(id)
      .map(r => ({ seq: r.seq, ...JSON.parse(r.body) }));
  }
  provider(id) {
    const row = this.db.prepare('SELECT body FROM providers WHERE id=?').get(id);
    return row ? JSON.parse(row.body) : { id, enabled: false, cooldownUntil: 0 };
  }
  saveProvider(provider) {
    this.db.prepare('INSERT INTO providers VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(provider.id, JSON.stringify(provider));
  }
}
