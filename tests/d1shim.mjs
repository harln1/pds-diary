// 로컬 검사용: Node 내장 SQLite로 Cloudflare D1과 같은 모양의 객체를 만듭니다.
import { DatabaseSync } from 'node:sqlite';

export function makeD1(file = ':memory:') {
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA foreign_keys = ON');
  class Stmt {
    constructor(sql, args = []) { this.sql = sql; this.args = args; }
    bind(...args) { return new Stmt(this.sql, args); }
    async all() { return { results: sqlite.prepare(this.sql).all(...this.args) }; }
    async first() { return sqlite.prepare(this.sql).get(...this.args) ?? null; }
    async run() {
      const r = sqlite.prepare(this.sql).run(...this.args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    }
    _runSync() { const r = sqlite.prepare(this.sql).run(...this.args); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; }
  }
  return {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try { const out = stmts.map((s) => s._runSync()); sqlite.exec('COMMIT'); return out; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
    _raw: sqlite
  };
}
