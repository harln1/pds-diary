// D1(SQLite) 테이블. Worker가 처음 요청을 받을 때 없으면 만듭니다.
// 날짜 규칙: 날짜(YYYY-MM-DD)는 서울 날짜, 시각은 UTC ISO 문자열(…Z)로 저장. 시간 단위는 모두 '분'.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    priority INTEGER NOT NULL CHECK (priority IN (1,2,3)),
    success_criteria TEXT NOT NULL,
    est_minutes INTEGER NOT NULL CHECK (est_minutes >= 0),
    from_retro_id INTEGER REFERENCES retros(id),
    improvement TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id)
  )`,
  `CREATE TABLE IF NOT EXISTS plan_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES plans(id),
    version INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    changed_at TEXT NOT NULL,
    UNIQUE (plan_id, version)
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES plans(id),
    title TEXT NOT NULL,
    due_date TEXT NOT NULL,
    priority INTEGER NOT NULL CHECK (priority IN (1,2,3)),
    tags TEXT NOT NULL DEFAULT '',
    est_minutes INTEGER NOT NULL CHECK (est_minutes >= 0),
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','done')),
    done_at TEXT,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS completions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL UNIQUE REFERENCES tasks(id),
    idempotency_key TEXT NOT NULL UNIQUE,
    completed_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    minutes INTEGER NOT NULL CHECK (minutes >= 0),
    blocker TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS retros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES plans(id),
    summary TEXT NOT NULL,
    improvement TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    password_changed_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_plan ON tasks(plan_id)`,
  `CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id)`
];

// 7번에서 추가: 6번 때 만든 plans 테이블에는 user_id 칸이 없으므로, 없을 때만 추가
export const MIGRATIONS = [
  { check: "SELECT COUNT(*) AS n FROM pragma_table_info('plans') WHERE name = 'user_id'", sql: 'ALTER TABLE plans ADD COLUMN user_id INTEGER REFERENCES users(id)' },
  { check: "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'idx_plans_user'", sql: 'CREATE INDEX idx_plans_user ON plans(user_id)' }
];
