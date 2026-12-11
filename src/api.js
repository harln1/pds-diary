// Plan-Do-See 다이어리 API (Cloudflare D1 / SQLite 공통)
import { SCHEMA } from './schema.js';

const ok = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
const fail = (status, code, message) => ok({ error: code, message }, status);

class BadRequest extends Error { constructor(m) { super(m); this.status = 400; } }
class NotFound extends Error { constructor(m) { super(m || '찾을 수 없어요'); this.status = 404; } }

/* ---------- 날짜 ---------- */
export function kstToday(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
const nowIso = () => new Date().toISOString();
function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function isIso(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s));
}

/* ---------- 입력 검사 ---------- */
function text(v, name, max, required = true) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new BadRequest(name + '은(는) 글자여야 해요');
  v = v.trim();
  if (required && !v) throw new BadRequest(name + '을(를) 입력해 주세요');
  if (v.length > max) throw new BadRequest(name + '은(는) ' + max + '자 이하로 써 주세요');
  return v;
}
function date(v, name) { if (!isDate(v)) throw new BadRequest(name + ' 날짜 형식이 맞지 않아요 (YYYY-MM-DD)'); return v; }
function prio(v) { const n = Number(v); if (![1, 2, 3].includes(n)) throw new BadRequest('우선순위는 1(높음)·2(보통)·3(낮음) 중 하나예요'); return n; }
function minutes(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new BadRequest(name + '은(는) 0 이상의 정수(분)예요');
  return n;
}
function tags(v) {
  const arr = (Array.isArray(v) ? v : String(v || '').split(','))
    .map((t) => String(t).trim()).filter(Boolean);
  const uniq = [...new Set(arr)];
  if (uniq.length > 10) throw new BadRequest('태그는 10개까지예요');
  for (const t of uniq) if (t.length > 20 || t.includes(',')) throw new BadRequest('태그는 20자 이하, 쉼표 없이 써 주세요');
  return uniq.join(',');
}
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new NotFound(); return n; };

/* ---------- 행 변환 ---------- */
const planRow = (r) => r && ({ ...r, priority: Number(r.priority), est_minutes: Number(r.est_minutes), version: Number(r.version) });
const taskRow = (r) => r && ({ ...r, priority: Number(r.priority), est_minutes: Number(r.est_minutes), tags: r.tags ? r.tags.split(',') : [] });

/* ---------- 계획 ---------- */
function planInput(b) {
  const p = {
    title: text(b.title, '계획 제목', 100),
    start_date: date(b.start_date, '시작'),
    end_date: date(b.end_date, '끝'),
    priority: prio(b.priority),
    success_criteria: text(b.success_criteria, '성공 기준', 300),
    est_minutes: minutes(b.est_minutes, '예상 시간')
  };
  if (p.end_date < p.start_date) throw new BadRequest('끝 날짜가 시작 날짜보다 빨라요');
  return p;
}
const snap = (p) => JSON.stringify({ title: p.title, start_date: p.start_date, end_date: p.end_date, priority: p.priority, success_criteria: p.success_criteria, est_minutes: p.est_minutes, improvement: p.improvement || '' });

async function createPlan(db, b) {
  const p = planInput(b);
  let improvement = '';
  let fromRetro = null;
  if (b.from_retro_id) {
    const r = await db.prepare('SELECT * FROM retros WHERE id = ?').bind(id(b.from_retro_id)).first();
    if (!r) throw new BadRequest('가져올 회고가 없어요');
    fromRetro = r.id;
    improvement = r.improvement;
  }
  const t = nowIso();
  const res = await db.prepare(`INSERT INTO plans (title,start_date,end_date,priority,success_criteria,est_minutes,from_retro_id,improvement,version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,1,?,?)`).bind(p.title, p.start_date, p.end_date, p.priority, p.success_criteria, p.est_minutes, fromRetro, improvement, t, t).run();
  const pid = res.meta.last_row_id;
  await db.prepare('INSERT INTO plan_revisions (plan_id,version,snapshot,changed_at) VALUES (?,?,?,?)').bind(pid, 1, snap({ ...p, improvement }), t).run();
  return getPlan(db, pid);
}
async function getPlan(db, pid) {
  const r = await db.prepare('SELECT * FROM plans WHERE id = ?').bind(pid).first();
  if (!r) throw new NotFound('계획이 없어요');
  return planRow(r);
}
async function updatePlan(db, pid, b) {
  const old = await getPlan(db, pid);
  const p = planInput({ ...old, ...b });
  const t = nowIso();
  const v = old.version + 1;
  // 현재 값만 바꾸고, 수정 전 내용은 plan_revisions에 그대로 남아 있음 (v1 = 최초 계획)
  await db.batch([
    db.prepare('UPDATE plans SET title=?,start_date=?,end_date=?,priority=?,success_criteria=?,est_minutes=?,version=?,updated_at=? WHERE id=?')
      .bind(p.title, p.start_date, p.end_date, p.priority, p.success_criteria, p.est_minutes, v, t, pid),
    db.prepare('INSERT INTO plan_revisions (plan_id,version,snapshot,changed_at) VALUES (?,?,?,?)').bind(pid, v, snap({ ...p, improvement: old.improvement }), t)
  ]);
  return getPlan(db, pid);
}

/* ---------- 할 일 ---------- */
function taskInput(b, partial) {
  const out = {};
  if (!partial || b.title !== undefined) out.title = text(b.title, '할 일', 120);
  if (!partial || b.due_date !== undefined) out.due_date = date(b.due_date, '마감');
  if (!partial || b.priority !== undefined) out.priority = prio(b.priority);
  if (!partial || b.tags !== undefined) out.tags = tags(b.tags);
  if (!partial || b.est_minutes !== undefined) out.est_minutes = minutes(b.est_minutes, '예상 시간');
  return out;
}
async function getTask(db, tid, includeDeleted = false) {
  const r = await db.prepare('SELECT * FROM tasks WHERE id = ?' + (includeDeleted ? '' : ' AND deleted_at IS NULL')).bind(tid).first();
  if (!r) throw new NotFound('할 일이 없어요');
  return taskRow(r);
}
const SORTS = { due_date: 'due_date', priority: 'priority', est_minutes: 'est_minutes', created_at: 'created_at', title: 'title' };
async function listTasks(db, q) {
  const where = ['deleted_at IS NULL'];
  const args = [];
  if (q.get('plan_id')) { where.push('plan_id = ?'); args.push(id(q.get('plan_id'))); }
  if (q.get('status') === 'todo' || q.get('status') === 'done') { where.push('status = ?'); args.push(q.get('status')); }
  if (['1', '2', '3'].includes(q.get('priority'))) { where.push('priority = ?'); args.push(Number(q.get('priority'))); }
  if (q.get('tag')) { where.push("(',' || tags || ',') LIKE ? ESCAPE '\\'"); args.push('%,' + likeEsc(q.get('tag').trim()) + ',%'); }
  if (q.get('q')) { where.push("(title LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')"); const s = '%' + likeEsc(q.get('q').trim()) + '%'; args.push(s, s); }
  if (q.get('ids')) {
    const ids = q.get('ids').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    where.push(ids.length ? 'id IN (' + ids.map(() => '?').join(',') + ')' : '0');
    args.push(...ids);
  }
  const sort = SORTS[q.get('sort')] || 'due_date';
  const dir = q.get('dir') === 'desc' ? 'DESC' : 'ASC';
  const sql = 'SELECT * FROM tasks WHERE ' + where.join(' AND ') + ' ORDER BY ' + sort + ' ' + dir + ', id ASC';
  const { results } = await db.prepare(sql).bind(...args).all();
  return { sort, dir: dir.toLowerCase(), tie_breaker: 'id asc', tasks: results.map(taskRow) };
}
const likeEsc = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

async function completeTask(db, tid, key) {
  const task = await getTask(db, tid);
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new BadRequest('완료 요청 키가 필요해요');
  const t = nowIso();
  // 같은 요청(같은 키)이나 이미 완료된 할 일은 무시 → 완료 기록은 할 일마다 최대 1건
  const res = await db.prepare('INSERT OR IGNORE INTO completions (task_id, idempotency_key, completed_at) VALUES (?,?,?)').bind(tid, key, t).run();
  const created = res.meta.changes === 1;
  if (created) await db.prepare("UPDATE tasks SET status='done', done_at=?, updated_at=? WHERE id=?").bind(t, t, tid).run();
  return { created, task: await getTask(db, task.id) };
}
async function uncompleteTask(db, tid) {
  await getTask(db, tid);
  const t = nowIso();
  await db.batch([
    db.prepare('DELETE FROM completions WHERE task_id = ?').bind(tid),
    db.prepare("UPDATE tasks SET status='todo', done_at=NULL, updated_at=? WHERE id=?").bind(t, tid)
  ]);
  return getTask(db, tid);
}

/* ---------- 실행 기록 ---------- */
async function createRun(db, b) {
  const tid = id(b.task_id);
  await getTask(db, tid);
  if (!isIso(b.started_at) || !isIso(b.ended_at)) throw new BadRequest('시작·종료 시각 형식이 맞지 않아요');
  const s = new Date(b.started_at), e = new Date(b.ended_at);
  if (e < s) throw new BadRequest('종료 시각이 시작 시각보다 빨라요');
  const autoMin = Math.round((e - s) / 60000);
  const m = b.minutes === undefined || b.minutes === '' ? autoMin : minutes(b.minutes, '실제 시간');
  const blocker = text(b.blocker, '막힘 사유', 300, false);
  const t = nowIso();
  const res = await db.prepare('INSERT INTO runs (task_id,started_at,ended_at,minutes,blocker,created_at) VALUES (?,?,?,?,?,?)')
    .bind(tid, s.toISOString(), e.toISOString(), m, blocker, t).run();
  return db.prepare('SELECT * FROM runs WHERE id = ?').bind(res.meta.last_row_id).first();
}
async function listRuns(db, q) {
  const where = ['t.deleted_at IS NULL'];
  const args = [];
  if (q.get('plan_id')) { where.push('t.plan_id = ?'); args.push(id(q.get('plan_id'))); }
  if (q.get('task_id')) { where.push('r.task_id = ?'); args.push(id(q.get('task_id'))); }
  if (q.get('ids')) {
    const ids = q.get('ids').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    where.push(ids.length ? 'r.id IN (' + ids.map(() => '?').join(',') + ')' : '0');
    args.push(...ids);
  }
  const { results } = await db.prepare('SELECT r.*, t.title AS task_title FROM runs r JOIN tasks t ON t.id = r.task_id WHERE ' + where.join(' AND ') + ' ORDER BY r.started_at DESC, r.id DESC').bind(...args).all();
  return results;
}

/* ---------- 회고 집계 ---------- */
export async function retro(db, pid, today) {
  const plan = await getPlan(db, pid);
  const { results: tasks } = await db.prepare('SELECT * FROM tasks WHERE plan_id = ? AND deleted_at IS NULL ORDER BY id').bind(pid).all();
  const { results: runs } = await db.prepare('SELECT r.* FROM runs r JOIN tasks t ON t.id = r.task_id WHERE t.plan_id = ? AND t.deleted_at IS NULL ORDER BY r.id').bind(pid).all();
  const planned = tasks.map((t) => t.id);
  const done = tasks.filter((t) => t.status === 'done').map((t) => t.id);
  const delayed = tasks.filter((t) => t.status !== 'done' && t.due_date < today).map((t) => t.id);
  const blockedSet = new Set(runs.filter((r) => r.blocker && r.blocker.trim()).map((r) => r.task_id));
  const blocked = tasks.filter((t) => blockedSet.has(t.id)).map((t) => t.id);
  const est = tasks.reduce((s, t) => s + Number(t.est_minutes), 0);
  const actual = runs.reduce((s, r) => s + Number(r.minutes), 0);
  return {
    plan_id: plan.id, plan_title: plan.title, period: { start: plan.start_date, end: plan.end_date }, today, unit: '분',
    counts: { planned: planned.length, done: done.length, delayed: delayed.length, blocked: blocked.length },
    minutes: { estimated: est, actual, diff: actual - est },
    evidence: { planned, done, delayed, blocked, estimated: planned, actual_runs: runs.map((r) => r.id) }
  };
}
async function createRetro(db, b, today) {
  const pid = id(b.plan_id);
  const improvement = text(b.improvement, '개선점', 200);
  const summary = await retro(db, pid, today);
  const res = await db.prepare('INSERT INTO retros (plan_id, summary, improvement, created_at) VALUES (?,?,?,?)')
    .bind(pid, JSON.stringify({ counts: summary.counts, minutes: summary.minutes, today }), improvement, nowIso()).run();
  return db.prepare('SELECT * FROM retros WHERE id = ?').bind(res.meta.last_row_id).first();
}

/* ---------- 내보내기 ---------- */
async function exportAll(db) {
  const all = async (t) => (await db.prepare('SELECT * FROM ' + t + ' ORDER BY id').all()).results;
  return {
    schema: 'pds-schema-v2', exported_at: nowIso(), timezone_rule: '날짜는 Asia/Seoul 기준 YYYY-MM-DD, 시각은 UTC ISO 8601, 시간 단위는 분',
    plans: await all('plans'), plan_revisions: await all('plan_revisions'), tasks: await all('tasks'),
    completions: await all('completions'), runs: await all('runs'), retros: await all('retros')
  };
}

/* ---------- 라우터 ---------- */
let ready = false;
export async function ensureSchema(db) {
  if (ready) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  ready = true;
}
export function resetReady() { ready = false; }

export async function handleApi(request, db, opts = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;
  const today = (opts.allowTodayParam && isDate(url.searchParams.get('today'))) ? url.searchParams.get('today') : kstToday();
  try {
    await ensureSchema(db);
    const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await readJson(request) : {};
    let m;
    if (path === '/api/plans' && method === 'GET') {
      const { results } = await db.prepare('SELECT * FROM plans ORDER BY start_date DESC, id DESC').all();
      return ok(results.map(planRow));
    }
    if (path === '/api/plans' && method === 'POST') return ok(await createPlan(db, body), 201);
    if ((m = path.match(/^\/api\/plans\/(\d+)$/))) {
      if (method === 'GET') return ok(await getPlan(db, id(m[1])));
      if (method === 'PUT') return ok(await updatePlan(db, id(m[1]), body));
    }
    if ((m = path.match(/^\/api\/plans\/(\d+)\/revisions$/)) && method === 'GET') {
      await getPlan(db, id(m[1]));
      const { results } = await db.prepare('SELECT * FROM plan_revisions WHERE plan_id = ? ORDER BY version').bind(id(m[1])).all();
      return ok(results.map((r) => ({ ...r, snapshot: JSON.parse(r.snapshot) })));
    }
    if ((m = path.match(/^\/api\/plans\/(\d+)\/retro$/)) && method === 'GET') return ok(await retro(db, id(m[1]), today));
    if (path === '/api/tasks' && method === 'GET') return ok(await listTasks(db, url.searchParams));
    if (path === '/api/tasks' && method === 'POST') {
      const pid = id(body.plan_id);
      await getPlan(db, pid);
      const tk = taskInput(body, false);
      const t = nowIso();
      const res = await db.prepare('INSERT INTO tasks (plan_id,title,due_date,priority,tags,est_minutes,status,created_at,updated_at) VALUES (?,?,?,?,?,?,\'todo\',?,?)')
        .bind(pid, tk.title, tk.due_date, tk.priority, tk.tags, tk.est_minutes, t, t).run();
      return ok(await getTask(db, res.meta.last_row_id), 201);
    }
    if ((m = path.match(/^\/api\/tasks\/(\d+)$/))) {
      const tid = id(m[1]);
      if (method === 'GET') return ok(await getTask(db, tid));
      if (method === 'PUT') {
        await getTask(db, tid);
        const tk = taskInput(body, true);
        const keys = Object.keys(tk);
        if (!keys.length) throw new BadRequest('바꿀 내용이 없어요');
        await db.prepare('UPDATE tasks SET ' + keys.map((k) => k + '=?').join(',') + ', updated_at=? WHERE id=?').bind(...keys.map((k) => tk[k]), nowIso(), tid).run();
        return ok(await getTask(db, tid));
      }
      if (method === 'DELETE') {
        await getTask(db, tid);
        await db.prepare('UPDATE tasks SET deleted_at=?, updated_at=? WHERE id=?').bind(nowIso(), nowIso(), tid).run();
        return ok({ deleted: tid });
      }
    }
    if ((m = path.match(/^\/api\/tasks\/(\d+)\/complete$/)) && method === 'POST') return ok(await completeTask(db, id(m[1]), body.idempotency_key));
    if ((m = path.match(/^\/api\/tasks\/(\d+)\/uncomplete$/)) && method === 'POST') return ok(await uncompleteTask(db, id(m[1])));
    if (path === '/api/runs' && method === 'GET') return ok(await listRuns(db, url.searchParams));
    if (path === '/api/runs' && method === 'POST') return ok(await createRun(db, body), 201);
    if ((m = path.match(/^\/api\/runs\/(\d+)$/)) && method === 'DELETE') {
      await db.prepare('DELETE FROM runs WHERE id = ?').bind(id(m[1])).run();
      return ok({ deleted: id(m[1]) });
    }
    if (path === '/api/retros' && method === 'GET') {
      const { results } = await db.prepare('SELECT * FROM retros ORDER BY id DESC').all();
      return ok(results.map((r) => ({ ...r, summary: JSON.parse(r.summary) })));
    }
    if (path === '/api/retros' && method === 'POST') return ok(await createRetro(db, body, today), 201);
    if (path === '/api/export' && method === 'GET') {
      return ok(await exportAll(db), 200, { 'content-disposition': 'attachment; filename="pds-diary-export-' + kstToday() + '.json"' });
    }
    return fail(404, 'not_found', '없는 주소예요');
  } catch (e) {
    if (e.status) return fail(e.status, e.status === 404 ? 'not_found' : 'bad_request', e.message);
    console.error('[pds] server error', e && e.message);
    return fail(500, 'server_error', '서버에서 문제가 생겼어요');
  }
}

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 20000) throw new BadRequest('보낸 내용이 너무 커요');
  try { return await request.json(); } catch (e) { throw new BadRequest('JSON 형식이 아니에요'); }
}
