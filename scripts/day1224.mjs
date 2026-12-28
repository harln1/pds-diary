// 12/24 실제 기록 (5일 관찰 공식 일차는 아님, 참고용) — 같은 제목이 있으면 건너뜀
const BASE = 'https://pds-diary.baghalin199.workers.dev';
const api = async (path, method = 'GET', body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(d)); return d;
};
const plan = (await api('/api/plans')).find((p) => p.title === '팀플 외부 웹 구현');
const have = (await api('/api/tasks?plan_id=' + plan.id)).tasks.map((t) => t.title);
const D = '2026-12-24';
const rows = [
  ['노션 개발 일지 정리 (12/24)', 20, '노션', '10:00', '10:25', 25],
  ['MySQL에 sg_external_db 만들기', 15, 'DB', '10:25', '10:30', 5],
  ['.env 설정, get_db() 연결 테스트', 20, 'DB', '10:30', '11:15', 15],
  ['테이블 하나 만들어서 조회해 보기', 30, 'DB', null],
  ['보안팀께 보낼 로그 예시 준비', 15, '로그', null],
  ['회원가입 화면 틀 만들기', 30, '개발,화면', null]
];
for (const [title, est, tags, s, e, min] of rows) {
  if (have.includes(title)) { console.log('건너뜀', title); continue; }
  const t = await api('/api/tasks', 'POST', { plan_id: plan.id, title, due_date: D, priority: 2, tags, est_minutes: est });
  if (!s) { console.log('미완료', title); continue; }
  await api('/api/runs', 'POST', { task_id: t.id, started_at: D + 'T' + s + ':00+09:00', ended_at: D + 'T' + e + ':00+09:00', minutes: min, blocker: '' });
  await api('/api/tasks/' + t.id + '/complete', 'POST', { idempotency_key: 'd1224-task-' + t.id });
  console.log('입력', title);
}
