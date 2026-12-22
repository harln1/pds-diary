// 5일 관찰 1일차(2026-12-22) 실제 기록 입력 — 같은 제목 할 일이 있으면 건너뜀
const BASE = 'https://pds-diary.baghalin199.workers.dev';
const api = async (path, method = 'GET', body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(d)); return d;
};
const plan = (await api('/api/plans')).find((p) => p.title === '팀플 외부 웹 구현');
const have = (await api('/api/tasks?plan_id=' + plan.id)).tasks.map((t) => t.title);
const D = '2026-12-22';
const rows = [
  ['Step 3 마무리 (index.html + render_template)', 30, '개발,Flask', '14:28', '14:38', 10],
  ['메인 화면(EXT-MAIN-01) 틀 만들기', 60, '개발,화면', '14:38', '16:30', 45],
  ['log.py 초안', 45, '개발,로그', '16:30', '19:12', 35],
  ['노션 개발 일지 정리', 20, '노션', '16:31', '19:18', 15]
];
for (const [title, est, tags, s, e, min] of rows) {
  if (have.includes(title)) { console.log('건너뜀', title); continue; }
  const t = await api('/api/tasks', 'POST', { plan_id: plan.id, title, due_date: D, priority: 2, tags, est_minutes: est });
  await api('/api/runs', 'POST', { task_id: t.id, started_at: D + 'T' + s + ':00+09:00', ended_at: D + 'T' + e + ':00+09:00', minutes: min, blocker: '' });
  await api('/api/tasks/' + t.id + '/complete', 'POST', { idempotency_key: 'day1-task-' + t.id });
  console.log('입력', title);
}
