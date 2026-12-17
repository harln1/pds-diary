// 회고 저장 + 개선점을 반영한 다음 계획 만들기 (이미 있으면 건너뜀)
const BASE = 'https://pds-diary.baghalin199.workers.dev';
const api = async (path, method = 'GET', body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(d)); return d;
};
const plan = (await api('/api/plans')).find((p) => p.title === '팀플 티켓팅 준비');
const retros = (await api('/api/retros')).filter((x) => x.plan_id === plan.id);
if (retros.length) { console.log('이미 회고가 있어서 건너뜀'); process.exit(0); }
const retro = await api('/api/retros', 'POST', { plan_id: plan.id, improvement: '설계(구조·언어)를 먼저 정하고 나서 구현을 시작한다' });
const next = await api('/api/plans', 'POST', {
  title: '팀플 외부 웹 구현', start_date: '2026-12-18', end_date: '2027-01-31', priority: 1,
  success_criteria: 'DB 설계를 먼저 확정하고, 팬용 웹 메인·예매 화면이 Flask로 동작한다', est_minutes: 900, from_retro_id: retro.id
});
console.log('회고', retro.id, '→ 다음 계획', next.id, next.improvement);
