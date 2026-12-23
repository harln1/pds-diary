// 5일 관찰 2일차(2026-12-23) 실제 기록 입력 — 같은 제목 할 일이 있으면 건너뜀
const BASE = 'https://pds-diary.baghalin199.workers.dev';
const api = async (path, method = 'GET', body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(d)); return d;
};
const plan = (await api('/api/plans')).find((p) => p.title === '팀플 외부 웹 구현');
const have = (await api('/api/tasks?plan_id=' + plan.id)).tasks.map((t) => t.title);
const D = '2026-12-23';
const rows = [
  ['DB 연결 준비', 30, '개발,DB', '13:00', '13:30', 30],
  ['공통 화면 틀 목업대로 수정, 캡처 전달', 30, '개발,화면', '13:30', '14:15', 45],
  ['팀 로고 넣기, 폴더 정리', 20, '개발', '14:15', '14:45', 30],
  ['노션 개발 일지 수정', 20, '노션', '14:45', '15:05', 20],
  ['DB 공개 자료 출처 조사, 표', 60, 'DB,조사', '15:05', '16:15', 70]
];
for (const [title, est, tags, s, e, min] of rows) {
  if (have.includes(title)) { console.log('건너뜀', title); continue; }
  const t = await api('/api/tasks', 'POST', { plan_id: plan.id, title, due_date: D, priority: 2, tags, est_minutes: est });
  await api('/api/runs', 'POST', { task_id: t.id, started_at: D + 'T' + s + ':00+09:00', ended_at: D + 'T' + e + ':00+09:00', minutes: min, blocker: '' });
  await api('/api/tasks/' + t.id + '/complete', 'POST', { idempotency_key: 'day2-task-' + t.id });
  console.log('입력', title);
}
