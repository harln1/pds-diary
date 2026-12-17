// 하린이 확인한 실제 팀플 기록을 배포된 서버에 한 번만 넣는 스크립트 (할 일이 이미 있으면 아무것도 안 함)
const BASE = 'https://pds-diary.baghalin199.workers.dev';
const api = async (path, method = 'GET', body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(d)); return d;
};
const plans = await api('/api/plans');
const plan = plans.find((p) => p.title.includes('팀플'));
if (!plan) throw new Error('팀플 계획이 없음');
const existing = await api('/api/tasks?plan_id=' + plan.id);
if (existing.tasks.length) { console.log('이미 할 일이 있어서 건너뜀:', existing.tasks.length); process.exit(0); }
const T = [
  ['팀플 주제 조사 노션 정리', '2026-12-08', 2, '조사,노션', 120],
  ['서비스 운영정책 정리', '2026-12-17', 2, '기획', 90],
  ['기획·스토리보드·목업 제출', '2026-12-18', 1, '기획,제출', 180],
  ['DB 테이블 설계', '2026-12-24', 1, 'DB,설계', 180],
  ['외부(팬용) 웹 메인 화면 Flask 구현', '2026-12-31', 2, '개발,Flask', 240],
  ['예매·좌석 선택 화면 구현', '2027-01-15', 2, '개발,예매', 300]
];
const ids = [];
for (const [title, due_date, priority, tags, est_minutes] of T) ids.push((await api('/api/tasks', 'POST', { plan_id: plan.id, title, due_date, priority, tags, est_minutes })).id);
const R = [
  [ids[0], '2026-12-09T14:00:00+09:00', '2026-12-09T16:00:00+09:00', ''],
  [ids[1], '2026-12-09T19:00:00+09:00', '2026-12-09T20:30:00+09:00', '외부·내부 웹 구상과 내부망 조사 중 공격팀/방어팀 구조를 어떻게 나눌지 헷갈림'],
  [ids[4], '2026-12-16T14:00:00+09:00', '2026-12-16T16:00:00+09:00', 'Spring에서 Flask로 바꿔서 다시 세팅함']
];
for (const [task_id, started_at, ended_at, blocker] of R) await api('/api/runs', 'POST', { task_id, started_at, ended_at, blocker });
await api('/api/tasks/' + ids[0] + '/complete', 'POST', { idempotency_key: 'seed-topic-research-done' });
console.log('완료: 할 일', ids.length, '개, 실행 기록', R.length, '개');
