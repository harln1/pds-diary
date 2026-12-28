// 7번 인증·접근 제어 검사. 실행: node --no-warnings tests/auth.test.mjs
// 요청과 응답을 나란히 docs/T07/검증기록.md 에 남깁니다. 비밀번호·세션 값은 가려서 적습니다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeD1 } from './d1shim.mjs';
import { handleApi, resetReady } from '../src/api.js';

const env = { LEGACY_OWNER: 'harin' };
const db = makeD1(); resetReady();
const log = [];
const results = [];
const PW = 'test-pass-1234'; // 검사용 가짜 비밀번호 (실제 계정 비밀번호 아님)
const mask = (s) => String(s)
  .replace(/pds_sid=([A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, 'pds_sid=$1…생략')
  .replace(new RegExp(PW, 'g'), '••••••••');

function agent(name) {
  let cookie = '';
  return {
    name,
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
    async req(method, path, body, extraHeaders = {}) {
      const headers = { 'content-type': 'application/json', ...extraHeaders };
      if (cookie) headers.cookie = cookie;
      const res = await handleApi(new Request('https://pds.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), db, { env, allowTodayParam: true });
      const sc = res.headers.get('set-cookie');
      if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
      const data = await res.json();
      return { status: res.status, data, setCookie: sc };
    }
  };
}
function rec(title, who, method, path, body, r, extra = '') {
  log.push('**' + title + '**  \n`' + method + ' ' + path + '`' + (who ? ' (' + who + ')' : '') + (body ? '  \n요청 본문: `' + mask(JSON.stringify(body)) + '`' : '') + extra +
    '  \n→ 응답 **' + r.status + '** `' + mask(JSON.stringify(r.data)).slice(0, 220) + '`' + (r.setCookie ? '  \nSet-Cookie: `' + mask(r.setCookie) + '`' : '') + '\n');
}
async function t(id, name, fn) {
  log.push('\n### ' + id + ' ' + name + '\n');
  try { await fn(); results.push('PASS ' + id + ' ' + name); }
  catch (e) { results.push('FAIL ' + id + ' ' + name + '\n     ' + e.message); process.exitCode = 1; }
}
const count = async (sql, ...a) => (await db.prepare(sql).bind(...a).first()).n;

// 6번 때 넣은 자료(주인 없음)를 흉내: 로그인 기능 전 계획 1개
await db.batch([]).catch(() => {});
const anon = agent('익명');
await anon.req('GET', '/api/auth/me'); // 테이블 만들기
const nowI = new Date().toISOString();
await db.prepare("INSERT INTO plans (title,start_date,end_date,priority,success_criteria,est_minutes,improvement,version,created_at,updated_at) VALUES ('6번 때 만든 계획','2026-12-11','2027-02-19',1,'기준',600,'',1,?,?)").bind(nowI, nowI).run();

const A = agent('계정 A = harin');
const B = agent('계정 B = tester_b');

await t('C94/C100', '가입 + 6번 자료가 내 계정으로 옮겨짐', async () => {
  const r = await A.req('POST', '/api/auth/register', { username: 'harin', password: PW });
  rec('가입', A.name, 'POST', '/api/auth/register', { username: 'harin', password: PW }, r);
  assert.equal(r.status, 201);
  const p = await A.req('GET', '/api/plans');
  rec('가입 직후 내 계획 목록', A.name, 'GET', '/api/plans', null, p);
  assert.equal(p.data.length, 1); assert.equal(p.data[0].title, '6번 때 만든 계획');
});
await t('C98', '같은 아이디로 두 번 가입 안 됨', async () => {
  const r = await agent('x').req('POST', '/api/auth/register', { username: 'harin', password: PW });
  rec('같은 아이디로 다시 가입', '', 'POST', '/api/auth/register', { username: 'harin', password: PW }, r);
  assert.equal(r.status, 409);
  assert.equal(await count('SELECT COUNT(*) AS n FROM users WHERE username = ?', 'harin'), 1);
});
await t('C95/C96', '로그인·로그아웃', async () => {
  const L = agent('로그인 테스트');
  const r = await L.req('POST', '/api/auth/login', { username: 'harin', password: PW });
  rec('로그인 성공', '', 'POST', '/api/auth/login', { username: 'harin', password: PW }, r);
  assert.equal(r.status, 200); assert.match(r.setCookie, /HttpOnly; Secure; SameSite=Lax; Max-Age=604800/);
  const o = await L.req('POST', '/api/auth/logout', {});
  rec('로그아웃', '', 'POST', '/api/auth/logout', {}, o);
  assert.equal(o.status, 200);
});
await t('C99', '비밀번호만 틀림 / 아이디가 없음 → 같은 문구', async () => {
  const a = await agent('x').req('POST', '/api/auth/login', { username: 'harin', password: 'wrong-password' });
  const b = await agent('x').req('POST', '/api/auth/login', { username: 'nobody_here', password: 'wrong-password' });
  rec('아이디는 맞고 비밀번호만 틀림', '', 'POST', '/api/auth/login', { username: 'harin', password: '(틀린 값)' }, a);
  rec('아이디 자체가 없음', '', 'POST', '/api/auth/login', { username: 'nobody_here', password: '(틀린 값)' }, b);
  assert.equal(a.status, 401); assert.equal(b.status, 401); assert.deepEqual(a.data, b.data);
});
await t('C97/C124', '로그인 없이 자료 요청 → 401', async () => {
  const x = agent('로그인 안 함');
  for (const path of ['/api/plans', '/api/tasks', '/api/runs', '/api/export', '/api/plans/1']) {
    const r = await x.req('GET', path);
    rec('로그인 없이 직접 요청', x.name, 'GET', path, null, r);
    assert.equal(r.status, 401); assert.equal(r.data.error, 'unauthorized');
  }
});

let hashA, hashB;
await t('C101-104', '비밀번호는 PBKDF2 해시로만 저장, 같은 비밀번호도 저장값이 다름', async () => {
  const r = await B.req('POST', '/api/auth/register', { username: 'tester_b', password: PW });
  assert.equal(r.status, 201);
  hashA = (await db.prepare('SELECT password_hash FROM users WHERE username = ?').bind('harin').first()).password_hash;
  hashB = (await db.prepare('SELECT password_hash FROM users WHERE username = ?').bind('tester_b').first()).password_hash;
  log.push('계정 A(harin)와 계정 B(tester_b)를 **같은 비밀번호**로 만든 뒤 users 테이블에 저장된 값:\n\n```\nharin    ' + hashA + '\ntester_b ' + hashB + '\n```\n형식: `알고리즘$반복횟수$솔트(Base64)$해시(Base64)`\n');
  assert.ok(!hashA.includes(PW)); assert.notEqual(hashA, hashB); assert.match(hashA, /^pbkdf2_sha256\$100000\$/);
});
await t('C105/C106', '요청·응답·저장 어디에도 비밀번호 원문 없음', async () => {
  const L = agent('x');
  const r = await L.req('POST', '/api/auth/login', { username: 'harin', password: PW });
  assert.ok(!JSON.stringify(r.data).includes(PW));
  const dump = JSON.stringify(db._raw.prepare('SELECT * FROM users').all()) + JSON.stringify(db._raw.prepare('SELECT * FROM sessions').all());
  assert.ok(!dump.includes(PW));
  log.push('로그인 응답 본문: `' + JSON.stringify(r.data) + '` (비밀번호 없음)  \nusers·sessions 테이블 전체에서 비밀번호 원문 검색: 0건\n');
});

await t('C108-111/C115', '세션 방식, 로그아웃 뒤 같은 값으로 다시 요청 → 거절', async () => {
  const S = agent('세션 테스트');
  const l = await S.req('POST', '/api/auth/login', { username: 'harin', password: PW });
  const saved = S.cookie;
  const before = await S.req('GET', '/api/auth/me');
  rec('① 로그인 상태에서 요청', '쿠키 ' + mask(saved), 'GET', '/api/auth/me', null, before);
  assert.equal(before.status, 200);
  const ms = Date.parse(l.data.expires_at) - Date.now();
  assert.ok(ms > 6.9 * 86400e3 && ms <= 7 * 86400e3);
  log.push('만료 시각: 로그인한 때부터 7일 (응답 expires_at, 쿠키 Max-Age=604800초)\n');
  await S.req('POST', '/api/auth/logout', {});
  S.cookie = saved; // 로그아웃 전에 받아 둔 같은 값을 그대로 다시 씀
  const after = await S.req('GET', '/api/auth/me');
  rec('② 로그아웃 뒤 같은 쿠키 값으로 같은 요청', '쿠키 ' + mask(saved), 'GET', '/api/auth/me', null, after);
  assert.equal(after.status, 401);
});
await t('C114', '비밀번호를 바꾸면 예전에 받은 세션은 거절', async () => {
  const P1 = agent('기기1'), P2 = agent('기기2');
  await P1.req('POST', '/api/auth/login', { username: 'tester_b', password: PW });
  await P2.req('POST', '/api/auth/login', { username: 'tester_b', password: PW });
  const old = P2.cookie;
  const c = await P1.req('POST', '/api/auth/password', { current_password: PW, new_password: PW + '-new' });
  assert.equal(c.status, 200);
  const r = await P2.req('GET', '/api/plans');
  rec('비밀번호 변경 뒤, 변경 전에 받은 세션으로 요청', '쿠키 ' + mask(old), 'GET', '/api/plans', null, r);
  assert.equal(r.status, 401);
  await P1.req('POST', '/api/auth/password', { current_password: PW + '-new', new_password: PW });
  B.cookie = P1.cookie;
});

// 계정 A·B에 각각 자료 넣기
let aPlan, aTask, aRun, bPlan, bTask, bRun;
const seed = async (ag, tag) => {
  const p = (await ag.req('POST', '/api/plans', { title: tag + ' 계획', start_date: '2026-12-22', end_date: '2026-12-31', priority: 2, success_criteria: '확인', est_minutes: 120 })).data;
  const tk = (await ag.req('POST', '/api/tasks', { plan_id: p.id, title: tag + ' 할 일', due_date: '2026-12-22', priority: 2, tags: 'x', est_minutes: 30 })).data;
  const rn = (await ag.req('POST', '/api/runs', { task_id: tk.id, started_at: '2026-12-22T10:00:00+09:00', ended_at: '2026-12-22T10:40:00+09:00' })).data;
  return [p, tk, rn];
};
await t('C116', '계정 두 개에 각각 자료 넣기', async () => {
  [aPlan, aTask, aRun] = await seed(A, 'A');
  [bPlan, bTask, bRun] = await seed(B, 'B');
  log.push('계정 A: 계획 #' + aPlan.id + ', 할 일 #' + aTask.id + ', 실행 기록 #' + aRun.id + '  \n계정 B: 계획 #' + bPlan.id + ', 할 일 #' + bTask.id + ', 실행 기록 #' + bRun.id + '  \n(비밀번호는 적지 않음)\n');
  assert.ok(aTask.id && bTask.id);
});

const snapshot = async (uid) => JSON.stringify({
  plans: db._raw.prepare('SELECT * FROM plans WHERE user_id = ?').all(uid),
  tasks: db._raw.prepare('SELECT * FROM tasks WHERE plan_id IN (SELECT id FROM plans WHERE user_id = ?)').all(uid),
  runs: db._raw.prepare('SELECT * FROM runs WHERE task_id IN (SELECT id FROM tasks WHERE plan_id IN (SELECT id FROM plans WHERE user_id = ?))').all(uid)
});
const uidOf = (u) => db._raw.prepare('SELECT id FROM users WHERE username = ?').get(u).id;

for (const [X, Y, yPlan, yTask, yRun, yName, id] of [[A, B, () => bPlan, () => bTask, () => bRun, 'tester_b', 'C117-119'], [B, A, () => aPlan, () => aTask, () => aRun, 'harin', 'C120']]) {
  await t(id, X.name + ' → ' + Y.name + ' 자료 읽기·수정·삭제 모두 거절, 상대 자료 그대로', async () => {
    const before = await snapshot(uidOf(yName));
    const nBefore = await count('SELECT COUNT(*) AS n FROM tasks WHERE deleted_at IS NULL AND plan_id IN (SELECT id FROM plans WHERE user_id = ?)', uidOf(yName));
    const tries = [
      ['읽기', 'GET', '/api/tasks/' + yTask().id],
      ['읽기', 'GET', '/api/plans/' + yPlan().id],
      ['수정', 'PUT', '/api/tasks/' + yTask().id, { title: '남이 바꿈' }],
      ['수정', 'PUT', '/api/plans/' + yPlan().id, { title: '남이 바꿈' }],
      ['수정', 'POST', '/api/tasks/' + yTask().id + '/complete', { idempotency_key: 'hack-key-0001' }],
      ['삭제', 'DELETE', '/api/tasks/' + yTask().id],
      ['삭제', 'DELETE', '/api/runs/' + yRun().id]
    ];
    for (const [kind, method, path, body] of tries) {
      const r = await X.req(method, path, body);
      rec(kind + ': 남의 자료', X.name, method, path, body, r);
      assert.equal(r.status, 404, path);
    }
    const after = await snapshot(uidOf(yName));
    const nAfter = await count('SELECT COUNT(*) AS n FROM tasks WHERE deleted_at IS NULL AND plan_id IN (SELECT id FROM plans WHERE user_id = ?)', uidOf(yName));
    log.push('거절 전후 ' + Y.name + ' 할 일 수: ' + nBefore + ' → ' + nAfter + ', 계획·할 일·실행 기록 전체 내용 같음: ' + (before === after) + '\n');
    assert.equal(nBefore, nAfter); assert.equal(before, after);
  });
}
await t('C123', '주소·헤더·본문에 남의 계정을 적어도 내 자료만', async () => {
  const bId = uidOf('tester_b');
  const r1 = await A.req('GET', '/api/tasks?user_id=' + bId + '&plan_id=' + bPlan.id);
  rec('주소에 B의 user_id·plan_id', A.name, 'GET', '/api/tasks?user_id=' + bId + '&plan_id=' + bPlan.id, null, r1);
  assert.equal(r1.data.tasks.length, 0);
  const r2 = await A.req('GET', '/api/plans', null, { 'x-user-id': String(bId) });
  rec('헤더 X-User-Id: ' + bId, A.name, 'GET', '/api/plans', null, r2);
  assert.ok(r2.data.every((p) => p.user_id === uidOf('harin')));
  const r3 = await A.req('POST', '/api/plans', { user_id: bId, title: 'B 것인 척', start_date: '2026-12-22', end_date: '2026-12-22', priority: 3, success_criteria: 'x', est_minutes: 0 });
  rec('본문에 user_id = B', A.name, 'POST', '/api/plans', { user_id: bId, title: 'B 것인 척' }, r3);
  assert.equal(r3.data.user_id, uidOf('harin'));
  const r4 = await A.req('POST', '/api/runs', { task_id: bTask.id, started_at: '2026-12-22T10:00:00+09:00', ended_at: '2026-12-22T10:10:00+09:00' });
  rec('본문에 B의 할 일 id로 실행 기록 추가', A.name, 'POST', '/api/runs', { task_id: bTask.id }, r4);
  assert.equal(r4.status, 404);
});
await t('C125', '목록 응답에 남의 자료 없음', async () => {
  const pl = await A.req('GET', '/api/plans');
  const tk = await A.req('GET', '/api/tasks');
  const rn = await A.req('GET', '/api/runs');
  const rt = await A.req('GET', '/api/retros');
  const ex = await A.req('GET', '/api/export');
  const all = JSON.stringify([pl.data, tk.data, rn.data, rt.data, ex.data]);
  log.push('계정 A의 목록·내보내기 응답 전체에서 B 자료 찾기: 계획 #' + bPlan.id + ' ' + all.includes('"B 계획"') + ', 할 일 "B 할 일" ' + all.includes('B 할 일') + '\n');
  assert.ok(!all.includes('B 계획') && !all.includes('B 할 일'));
  assert.ok(!tk.data.tasks.some((x) => x.id === bTask.id)); assert.ok(!rn.data.some((x) => x.id === bRun.id));
});
await t('C132', '하루 비율 합계·평균이 손계산과 같음', async () => {
  const D = agent('계산'); await D.req('POST', '/api/auth/register', { username: 'calc_user', password: PW });
  const p = (await D.req('POST', '/api/plans', { title: 'c', start_date: '2026-12-22', end_date: '2026-12-31', priority: 2, success_criteria: 'c', est_minutes: 0 })).data;
  const add = async (due, est, min, done = true) => {
    const tk = (await D.req('POST', '/api/tasks', { plan_id: p.id, title: 't' + Math.random(), due_date: due, priority: 2, tags: '', est_minutes: est })).data;
    if (min !== null) await D.req('POST', '/api/runs', { task_id: tk.id, started_at: due + 'T10:00:00+09:00', ended_at: due + 'T11:00:00+09:00', minutes: min });
    if (done) await D.req('POST', '/api/tasks/' + tk.id + '/complete', { idempotency_key: 'k' + tk.id + 'xxxxxxx' });
  };
  await add('2026-12-22', 30, 10); await add('2026-12-22', 60, 45); await add('2026-12-22', 45, 35); await add('2026-12-22', 20, 15);
  await add('2026-12-23', 160, 195);
  await add('2026-12-24', 30, null, false); // 못 한 일 → 계산 제외
  const d = (await D.req('GET', '/api/daily')).data;
  assert.deepEqual(d.days.map((x) => [x.date, x.est, x.actual, x.ratio]), [['2026-12-22', 155, 105, 68], ['2026-12-23', 160, 195, 122]]);
  assert.equal(d.total.ratio, Math.round(300 / 315 * 100)); assert.equal(d.average_ratio, Math.round((68 + 122) / 2));
});
await t('C133/C134', '내 자료 내보내기, 계정 삭제 시 내 자료 함께 삭제', async () => {
  const E = agent('삭제'); await E.req('POST', '/api/auth/register', { username: 'delete_me', password: PW });
  await seed(E, 'E');
  const ex = await E.req('GET', '/api/export');
  assert.equal(ex.data.plans.length, 1); assert.equal(ex.data.tasks.length, 1);
  const uid = uidOf('delete_me');
  const r = await E.req('DELETE', '/api/auth/account', { password: PW });
  rec('계정 삭제', '', 'DELETE', '/api/auth/account', { password: PW }, r);
  assert.equal(r.status, 200);
  assert.equal(await count('SELECT COUNT(*) AS n FROM plans WHERE user_id = ?', uid), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM users WHERE id = ?', uid), 0);
  const again = await E.req('GET', '/api/plans');
  assert.equal(again.status, 401);
});

console.log(results.join('\n'));
const pass = results.filter((x) => x.startsWith('PASS')).length;
console.log('\n' + pass + '/' + results.length + ' 통과');
fs.mkdirSync(new URL('../docs/T07/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../docs/T07/검증기록.md', import.meta.url),
  '# 7번 인증·접근 제어 검증 기록\n\n로컬 자동 검사(tests/auth.test.mjs)로 만든 요청·응답 기록이에요. 비밀번호는 ••••••••, 세션 값은 앞 4글자만 남기고 가렸어요. 검사용 계정의 비밀번호는 실제 계정 비밀번호가 아니에요.\n\n결과: ' + pass + '/' + results.length + ' 통과\n' + log.join('\n'));
