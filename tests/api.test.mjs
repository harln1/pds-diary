// 자동 검사: node --no-warnings tests/api.test.mjs
import assert from 'node:assert/strict';
import { makeD1 } from './d1shim.mjs';
import { handleApi, resetReady } from '../src/api.js';

const results = [];
let db;
let cookie = '';
async function call(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await handleApi(new Request('http://x' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), db, { allowTodayParam: true });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  return { status: res.status, data: await res.json(), headers: res.headers };
}
async function t(id, name, fn) {
  try { await fn(); results.push('PASS ' + id + ' ' + name); }
  catch (e) { results.push('FAIL ' + id + ' ' + name + '\n     ' + e.message); process.exitCode = 1; }
}

db = makeD1(); resetReady();
await call('POST', '/api/auth/register', { username: 't06user', password: 'test-pass-1234' });
const plan0 = { title: '팀플 티켓팅 기획 준비', start_date: '2026-12-08', end_date: '2026-12-21', priority: 1, success_criteria: '기획서 초안과 DB 설계를 팀에 공유', est_minutes: 900 };
let plan, tasks = [];

await t('C04-07', '계획에 기간·우선순위·성공 기준·예상 시간 저장', async () => {
  const r = await call('POST', '/api/plans', plan0);
  assert.equal(r.status, 201);
  plan = r.data;
  const g = (await call('GET', '/api/plans/' + plan.id)).data;
  assert.equal(g.start_date, '2026-12-08'); assert.equal(g.end_date, '2026-12-21');
  assert.equal(g.priority, 1); assert.equal(g.success_criteria, plan0.success_criteria); assert.equal(g.est_minutes, 900);
});
await t('C08', '계획을 고쳐도 최초 계획(v1) 보존, ID 유지', async () => {
  const r = await call('PUT', '/api/plans/' + plan.id, { est_minutes: 1200, end_date: '2026-12-24' });
  assert.equal(r.data.id, plan.id); assert.equal(r.data.version, 2); assert.equal(r.data.est_minutes, 1200);
  const revs = (await call('GET', '/api/plans/' + plan.id + '/revisions')).data;
  assert.equal(revs.length, 2);
  assert.equal(revs[0].version, 1); assert.equal(revs[0].snapshot.est_minutes, 900); assert.equal(revs[0].snapshot.end_date, '2026-12-21');
  assert.equal(revs[1].snapshot.est_minutes, 1200);
});
await t('입력검사', '잘못된 날짜·우선순위·끝<시작은 거절', async () => {
  assert.equal((await call('POST', '/api/plans', { ...plan0, start_date: '2026-13-01' })).status, 400);
  assert.equal((await call('POST', '/api/plans', { ...plan0, priority: 5 })).status, 400);
  assert.equal((await call('POST', '/api/plans', { ...plan0, end_date: '2026-12-01' })).status, 400);
});

const T = [
  ['티켓팅 서비스 사례 조사', '2026-12-09', 1, '조사', 120],
  ['기능 목록 정리', '2026-12-10', 2, '기획', 90],
  ['DB 테이블 설계', '2026-12-12', 1, '설계,DB', 180],
  ['화면 흐름 스케치', '2026-12-14', 3, '기획', 60],
  ['팀 회의 자료 만들기', '2026-12-16', 2, '공유', 60]
];
await t('C09/C14-17', '할 일 생성 + 마감일·우선순위·태그·예상 시간 저장', async () => {
  for (const [title, due, p, tg, est] of T) {
    const r = await call('POST', '/api/tasks', { plan_id: plan.id, title, due_date: due, priority: p, tags: tg, est_minutes: est });
    assert.equal(r.status, 201); tasks.push(r.data);
  }
  assert.deepEqual(tasks[2].tags, ['설계', 'DB']); assert.equal(tasks[2].due_date, '2026-12-12'); assert.equal(tasks[2].priority, 1); assert.equal(tasks[2].est_minutes, 180);
});
await t('C10', '할 일 내용 수정', async () => {
  const r = await call('PUT', '/api/tasks/' + tasks[1].id, { title: '핵심 기능 목록 정리', est_minutes: 100 });
  assert.equal(r.data.title, '핵심 기능 목록 정리'); assert.equal(r.data.est_minutes, 100); tasks[1] = r.data;
});
await t('C11/C21', '완료 + 같은 키로 두 번 눌러도 완료 기록 1건', async () => {
  const a = await call('POST', '/api/tasks/' + tasks[0].id + '/complete', { idempotency_key: 'click-abcdef12' });
  const b = await call('POST', '/api/tasks/' + tasks[0].id + '/complete', { idempotency_key: 'click-abcdef12' });
  const c = await call('POST', '/api/tasks/' + tasks[0].id + '/complete', { idempotency_key: 'other-key-9999' });
  assert.equal(a.data.created, true); assert.equal(b.data.created, false); assert.equal(c.data.created, false);
  assert.equal(a.data.task.status, 'done');
  const n = (await db.prepare('SELECT COUNT(*) AS n FROM completions WHERE task_id = ?').bind(tasks[0].id).first()).n;
  assert.equal(n, 1);
});
await t('C22', '두 번 눌러도 회고 완료 수는 1만 증가', async () => {
  const before = (await call('GET', '/api/plans/' + plan.id + '/retro?today=2026-12-11')).data.counts.done;
  await Promise.all([1, 2].map(() => call('POST', '/api/tasks/' + tasks[1].id + '/complete', { idempotency_key: 'double-click-1' })));
  const after = (await call('GET', '/api/plans/' + plan.id + '/retro?today=2026-12-11')).data.counts.done;
  assert.equal(after - before, 1);
});
await t('C12', '완료 취소 → 진행 중', async () => {
  const r = await call('POST', '/api/tasks/' + tasks[1].id + '/uncomplete', {});
  assert.equal(r.data.status, 'todo'); assert.equal(r.data.done_at, null);
  const again = await call('POST', '/api/tasks/' + tasks[1].id + '/complete', { idempotency_key: 'second-time-1' });
  assert.equal(again.data.created, true);
});
await t('C13', '할 일 삭제 (목록·집계에서 빠짐)', async () => {
  const extra = (await call('POST', '/api/tasks', { plan_id: plan.id, title: '지울 할 일', due_date: '2026-12-20', priority: 3, tags: '', est_minutes: 30 })).data;
  assert.equal((await call('DELETE', '/api/tasks/' + extra.id)).status, 200);
  const list = (await call('GET', '/api/tasks?plan_id=' + plan.id)).data.tasks;
  assert.ok(!list.some((x) => x.id === extra.id));
  assert.equal((await call('GET', '/api/tasks/' + extra.id)).status, 404);
});
await t('C18', '검색 (제목·태그)', async () => {
  const r = (await call('GET', '/api/tasks?plan_id=' + plan.id + '&q=설계')).data.tasks;
  assert.deepEqual(r.map((x) => x.id), [tasks[2].id]);
  const pct = (await call('GET', '/api/tasks?plan_id=' + plan.id + '&q=%25')).data.tasks;
  assert.equal(pct.length, 0, '% 기호는 와일드카드가 아닌 글자로 검색');
});
await t('C19', '필터 (상태·우선순위·태그)', async () => {
  assert.equal((await call('GET', '/api/tasks?plan_id=' + plan.id + '&status=done')).data.tasks.length, 2);
  assert.equal((await call('GET', '/api/tasks?plan_id=' + plan.id + '&priority=1')).data.tasks.length, 2);
  assert.deepEqual((await call('GET', '/api/tasks?plan_id=' + plan.id + '&tag=기획')).data.tasks.map((x) => x.title), ['핵심 기능 목록 정리', '화면 흐름 스케치']);
});
await t('C20', '정렬 기준대로 + 같으면 id 순', async () => {
  const r = (await call('GET', '/api/tasks?plan_id=' + plan.id + '&sort=priority&dir=asc')).data;
  assert.equal(r.sort, 'priority'); assert.equal(r.tie_breaker, 'id asc');
  assert.deepEqual(r.tasks.map((x) => x.priority), [1, 1, 2, 2, 3]);
  assert.ok(r.tasks[0].id < r.tasks[1].id);
  const e = (await call('GET', '/api/tasks?plan_id=' + plan.id + '&sort=est_minutes&dir=desc')).data.tasks.map((x) => x.est_minutes);
  assert.deepEqual(e, [...e].sort((a, b) => b - a));
});
let planBefore;
await t('C23-27', '실행 기록: 시작·종료·실제 시간·막힘 저장, 계획 값은 그대로', async () => {
  planBefore = (await call('GET', '/api/plans/' + plan.id)).data;
  const r1 = await call('POST', '/api/runs', { task_id: tasks[0].id, started_at: '2026-12-09T19:00:00+09:00', ended_at: '2026-12-09T21:30:00+09:00', blocker: '' });
  const r2 = await call('POST', '/api/runs', { task_id: tasks[2].id, started_at: '2026-12-11T10:00:00+09:00', ended_at: '2026-12-11T12:00:00+09:00', minutes: 110, blocker: 'ERD 관계를 어떻게 나눌지 헷갈림' });
  const r3 = await call('POST', '/api/runs', { task_id: tasks[1].id, started_at: '2026-12-10T20:00:00+09:00', ended_at: '2026-12-10T21:10:00+09:00', blocker: '' });
  assert.equal(r1.data.started_at, '2026-12-09T10:00:00.000Z'); assert.equal(r1.data.ended_at, '2026-12-09T12:30:00.000Z');
  assert.equal(r1.data.minutes, 150); assert.equal(r2.data.minutes, 110); assert.equal(r2.data.blocker, 'ERD 관계를 어떻게 나눌지 헷갈림'); assert.equal(r3.data.minutes, 70);
  const after = (await call('GET', '/api/plans/' + plan.id)).data;
  assert.deepEqual(after, planBefore);
  const t2 = (await call('GET', '/api/tasks/' + tasks[2].id)).data;
  assert.equal(t2.est_minutes, 180);
  assert.equal((await call('POST', '/api/runs', { task_id: tasks[0].id, started_at: '2026-12-09T21:00:00Z', ended_at: '2026-12-09T20:00:00Z' })).status, 400);
});
await t('C28-32', '회고 집계 규칙 (오늘 = 2026-12-13 서울)', async () => {
  const r = (await call('GET', '/api/plans/' + plan.id + '/retro?today=2026-12-13')).data;
  // 남은 할 일 5개: #1 완료, #2 완료, #3(12/12) 미완료 → 지연, #4(12/14), #5(12/16) 미완료 → 지연 아님
  assert.deepEqual(r.counts, { planned: 5, done: 2, delayed: 1, blocked: 1 });
  assert.equal(r.minutes.estimated, 120 + 100 + 180 + 60 + 60);
  assert.equal(r.minutes.actual, 150 + 110 + 70);
  assert.equal(r.minutes.diff, 330 - 520);
  assert.deepEqual(r.evidence.delayed, [tasks[2].id]);
  assert.deepEqual(r.evidence.blocked, [tasks[2].id]);
  assert.equal(r.evidence.actual_runs.length, 3);
});
await t('C30', '완료한 할 일은 마감이 지나도 지연에 안 들어감', async () => {
  const r = (await call('GET', '/api/plans/' + plan.id + '/retro?today=2026-12-31')).data;
  assert.equal(r.counts.delayed, 3); assert.ok(!r.evidence.delayed.includes(tasks[0].id));
});
await t('C32', '대상 데이터가 없으면 0', async () => {
  const empty = (await call('POST', '/api/plans', { ...plan0, title: '빈 계획' })).data;
  const r = (await call('GET', '/api/plans/' + empty.id + '/retro?today=2026-12-13')).data;
  assert.deepEqual(r.counts, { planned: 0, done: 0, delayed: 0, blocked: 0 });
  assert.deepEqual(r.minutes, { estimated: 0, actual: 0, diff: 0 });
});
await t('C83', '근거 기록 조회 (ids로 그 할 일·실행 기록만)', async () => {
  const r = (await call('GET', '/api/plans/' + plan.id + '/retro?today=2026-12-13')).data;
  const ev = (await call('GET', '/api/tasks?ids=' + r.evidence.done.join(','))).data.tasks;
  assert.equal(ev.length, 2); assert.ok(ev.every((x) => x.status === 'done'));
  const runs = (await call('GET', '/api/runs?ids=' + r.evidence.actual_runs.join(','))).data;
  assert.equal(runs.reduce((s, x) => s + x.minutes, 0), r.minutes.actual);
});
await t('C33', '회고 개선점이 다음 계획에 반영', async () => {
  const retro = (await call('POST', '/api/retros?today=2026-12-13', { plan_id: plan.id, improvement: '설계 작업은 예상 시간을 1.5배로 잡는다' })).data;
  const next = (await call('POST', '/api/plans', { ...plan0, title: '팀플 2주차', start_date: '2026-12-22', end_date: '2027-01-04', from_retro_id: retro.id })).data;
  assert.equal(next.from_retro_id, retro.id); assert.equal(next.improvement, '설계 작업은 예상 시간을 1.5배로 잡는다');
});
await t('C57', '스크립트 글자는 그대로 저장 (실행은 화면에서 textContent로 막음)', async () => {
  const s = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const r = await call('POST', '/api/tasks', { plan_id: plan.id, title: s, due_date: '2026-12-20', priority: 3, tags: '', est_minutes: 5 });
  assert.equal(r.data.title, s);
  assert.match(r.headers.get('content-type'), /application\/json/);
  await call('DELETE', '/api/tasks/' + r.data.id);
});
await t('C35', '다시 읽어도 ID·날짜·값·단위가 같음 (DB 파일 재연결)', async () => {
  const file = '/tmp/pds-persist-test.db';
  try { (await import('node:fs')).unlinkSync(file); } catch (e) {}
  db = makeD1(file); resetReady();
  await call('POST', '/api/auth/register', { username: 'persist', password: 'test-pass-1234' });
  const p = (await call('POST', '/api/plans', plan0)).data;
  const tk = (await call('POST', '/api/tasks', { plan_id: p.id, title: '유지 확인', due_date: '2026-12-15', priority: 2, tags: 'a', est_minutes: 45 })).data;
  const run = (await call('POST', '/api/runs', { task_id: tk.id, started_at: '2026-12-11T09:00:00+09:00', ended_at: '2026-12-11T09:45:00+09:00' })).data;
  db = makeD1(file); resetReady(); // 서버를 껐다 켠 것처럼 새로 연결
  assert.deepEqual((await call('GET', '/api/plans/' + p.id)).data, p);
  assert.deepEqual((await call('GET', '/api/tasks/' + tk.id)).data, tk);
  const runs = (await call('GET', '/api/runs?task_id=' + tk.id)).data;
  assert.equal(runs[0].id, run.id); assert.equal(runs[0].minutes, 45); assert.equal(runs[0].started_at, '2026-12-11T00:00:00.000Z');
});
await t('C36', '전체 내보내기 (파일 하나, 모든 테이블)', async () => {
  const r = await call('GET', '/api/export');
  assert.match(r.headers.get('content-disposition'), /attachment; filename="pds-diary-export-/);
  for (const k of ['plans', 'plan_revisions', 'tasks', 'completions', 'runs', 'retros']) assert.ok(Array.isArray(r.data[k]), k);
  assert.ok(r.data.plans.length >= 1 && r.data.runs.length >= 1);
});

console.log(results.join('\n'));
const pass = results.filter((x) => x.startsWith('PASS')).length;
console.log('\n' + pass + '/' + results.length + ' 통과');
