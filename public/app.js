/* Plan-Do-See 다이어리 화면
 * 사용자 글은 전부 textContent로만 넣어서, <script> 같은 글을 저장해도 실행되지 않고 글자 그대로 보여요. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const PRIO = { 1: '높음', 2: '보통', 3: '낮음' };
  const SORT_LABEL = { due_date: '마감일', priority: '우선순위', est_minutes: '예상 시간', created_at: '등록 순', title: '제목' };

  let plans = [];
  let planId = null;
  let tasks = [];
  let allTasks = [];
  let retroData = null;

  /* ---------- 도우미 ---------- */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  async function api(path, opts = {}) {
    const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.startsWith('/api/auth/')) { showAuth('로그인이 끝났어요. 다시 로그인해 주세요.'); throw new Error('로그인이 필요해요'); }
    if (!res.ok) throw new Error(data.message || '요청이 실패했어요');
    return data;
  }
  function say(msg, err) { const s = $('status'); s.textContent = msg; s.classList.toggle('err', !!err); clearTimeout(say.t); say.t = setTimeout(() => { s.textContent = ''; }, 4000); }
  const fmtMin = (m) => { m = Number(m); const sign = m < 0 ? '−' : ''; m = Math.abs(m); const hh = Math.floor(m / 60), mm = m % 60; return sign + (hh ? hh + '시간 ' : '') + (mm || !hh ? mm + '분' : '').trim(); };
  const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const toKst = (iso) => { const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString(); return d.slice(0, 10) + ' ' + d.slice(11, 16); };
  const kstInputToIso = (v) => new Date(v + ':00+09:00').toISOString();
  const kstInputNow = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16);
  const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');

  /* ---------- 탭 ---------- */
  function showTab(name) {
    document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.dataset.panel !== name; });
    if (name === 'see') loadRetro();
  }
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  /* ---------- 계획 ---------- */
  async function loadPlans(selectId) {
    plans = await api('/api/plans');
    const sel = $('planSelect');
    sel.replaceChildren(...plans.map((p) => h('option', { value: p.id }, p.title + ' (' + p.start_date + ' ~ ' + p.end_date + ')')));
    if (!plans.length) { planId = null; renderEmpty(); return; }
    planId = Number(selectId || (plans.some((p) => p.id === planId) ? planId : plans[0].id));
    sel.value = String(planId);
    await refreshAll();
  }
  $('planSelect').addEventListener('change', (e) => { planId = Number(e.target.value); refreshAll(); });

  function renderEmpty() {
    $('planCard').replaceChildren(h('h2', {}, '아직 계획이 없어요'), h('p', { class: 'muted' }, '위의 "+ 새 계획"을 눌러 지금 실제로 하고 있는 일을 계획으로 등록해 주세요.'));
    $('revList').replaceChildren();
    $('taskList').replaceChildren(h('li', { class: 'empty' }, '계획을 먼저 만들어 주세요.'));
    $('runList').replaceChildren(); $('runTask').replaceChildren();
  }

  async function refreshAll() {
    if (!planId) return;
    const plan = plans.find((p) => p.id === planId);
    renderPlan(plan);
    await Promise.all([loadRevisions(), loadTasks(), loadRuns()]);
    if (!document.querySelector('[data-panel="see"]').hidden) loadRetro();
  }

  function renderPlan(p) {
    const card = $('planCard');
    card.replaceChildren(
      h('div', { class: 'plan-head' },
        h('div', {}, h('p', { class: 'muted m0' }, '계획 #' + p.id + ' · 현재 v' + p.version), h('h2', { class: 'plan-title' }, p.title)),
        h('button', { type: 'button', class: 'btn', onclick: () => planDialog(p) }, '✎ 계획 수정')),
      h('dl', { class: 'facts' },
        fact('기간', p.start_date + ' ~ ' + p.end_date),
        fact('우선순위', PRIO[p.priority]),
        fact('예상 시간', fmtMin(p.est_minutes)),
        h('div', { class: 'full' }, h('dt', {}, '성공 기준'), h('dd', {}, p.success_criteria))),
      ...(p.improvement ? [h('p', { class: 'improve' }, '🔁 지난 회고에서 가져온 개선점: ', h('b', {}, p.improvement))] : [])
    );
  }
  const fact = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, v));

  async function loadRevisions() {
    const revs = await api('/api/plans/' + planId + '/revisions');
    const keys = { title: '제목', start_date: '시작', end_date: '끝', priority: '우선순위', success_criteria: '성공 기준', est_minutes: '예상 시간' };
    const show = (k, v) => (k === 'priority' ? PRIO[v] : k === 'est_minutes' ? fmtMin(v) : v);
    $('revList').replaceChildren(...revs.map((r, i) => {
      const prev = revs[i - 1];
      const changed = prev ? Object.keys(keys).filter((k) => prev.snapshot[k] !== r.snapshot[k]) : [];
      return h('li', {},
        h('b', {}, 'v' + r.version + (r.version === 1 ? ' (최초 계획)' : '')), ' · ' + toKst(r.changed_at),
        h('div', {}, r.snapshot.title + ' / ' + r.snapshot.start_date + ' ~ ' + r.snapshot.end_date + ' / ' + PRIO[r.snapshot.priority] + ' / ' + fmtMin(r.snapshot.est_minutes)),
        h('div', { class: 'muted m0' }, '성공 기준: ' + r.snapshot.success_criteria),
        changed.length ? h('div', { class: 'diff' }, '바뀐 것: ' + changed.map((k) => keys[k] + ' ' + show(k, prev.snapshot[k]) + ' → ' + show(k, r.snapshot[k])).join(', ')) : null);
    }));
  }

  function planDialog(p, fromRetro) {
    const today = kstToday();
    openDialog(p ? '계획 수정 (수정 전 내용은 이력에 남아요)' : '새 계획', [
      field('title', '계획 제목', 'text', p ? p.title : '', { maxlength: 100, required: true, span2: true }),
      field('start_date', '시작일', 'date', p ? p.start_date : today, { required: true }),
      field('end_date', '끝나는 날', 'date', p ? p.end_date : today, { required: true }),
      selectField('priority', '우선순위', p ? p.priority : 2),
      field('est_minutes', '예상 시간(분)', 'number', p ? p.est_minutes : 600, { min: 0, max: 100000, step: 10, required: true }),
      field('success_criteria', '성공 기준', 'text', p ? p.success_criteria : '', { maxlength: 300, required: true, span2: true }),
      fromRetro ? h('p', { class: 'improve span2' }, '🔁 회고 개선점을 이 계획에 반영해요: ', h('b', {}, fromRetro.improvement)) : null
    ], async (data) => {
      data.priority = Number(data.priority); data.est_minutes = Number(data.est_minutes);
      if (fromRetro) data.from_retro_id = fromRetro.id;
      const saved = p ? await api('/api/plans/' + p.id, { method: 'PUT', body: data }) : await api('/api/plans', { method: 'POST', body: data });
      say(p ? '계획을 고쳤어요. 이전 내용은 수정 이력에 남아 있어요.' : '계획을 만들었어요.');
      await loadPlans(saved.id);
      showTab('plan');
    });
  }
  $('newPlanBtn').addEventListener('click', () => planDialog(null));

  /* ---------- 할 일 ---------- */
  function query() {
    const q = new URLSearchParams({ plan_id: planId, sort: $('fSort').value, dir: $('fDir').value });
    if ($('fQ').value.trim()) q.set('q', $('fQ').value.trim());
    if ($('fStatus').value) q.set('status', $('fStatus').value);
    if ($('fPriority').value) q.set('priority', $('fPriority').value);
    if ($('fTag').value) q.set('tag', $('fTag').value);
    return q;
  }
  async function loadTasks() {
    const [res, all] = await Promise.all([api('/api/tasks?' + query()), api('/api/tasks?plan_id=' + planId + '&sort=due_date')]);
    tasks = res.tasks; allTasks = all.tasks;
    $('sortNote').textContent = '정렬 기준: ' + SORT_LABEL[res.sort] + ' ' + (res.dir === 'asc' ? '오름차순' : '내림차순') + ' (같으면 먼저 등록한 순) · ' + tasks.length + '개 / 전체 ' + allTasks.length + '개';
    const tagSel = $('fTag'); const cur = tagSel.value;
    const tagsAll = [...new Set(allTasks.flatMap((t) => t.tags))].sort();
    tagSel.replaceChildren(h('option', { value: '' }, '태그 전체'), ...tagsAll.map((t) => h('option', { value: t }, '#' + t)));
    tagSel.value = tagsAll.includes(cur) ? cur : '';
    renderTasks();
    $('runTask').replaceChildren(...allTasks.map((t) => h('option', { value: t.id }, '#' + t.id + ' ' + t.title)));
  }
  let fTimer;
  ['fStatus', 'fPriority', 'fTag', 'fSort', 'fDir'].forEach((id) => $(id).addEventListener('change', loadTasks));
  $('fQ').addEventListener('input', () => { clearTimeout(fTimer); fTimer = setTimeout(loadTasks, 250); });

  function renderTasks() {
    const today = kstToday();
    const list = $('taskList');
    if (!tasks.length) { list.replaceChildren(h('li', { class: 'empty' }, allTasks.length ? '조건에 맞는 할 일이 없어요.' : '아직 할 일이 없어요. 위에서 추가해 주세요.')); return; }
    list.replaceChildren(...tasks.map((t) => {
      const late = t.status !== 'done' && t.due_date < today;
      const key = newKey(); // 같은 버튼을 두 번 눌러도 같은 키 → 서버가 한 번만 저장
      return h('li', { class: 'task' + (t.status === 'done' ? ' done' : ''), id: 'task-' + t.id },
        h('button', { type: 'button', class: 'check', title: t.status === 'done' ? '진행 중으로 되돌리기' : '완료',
          'aria-label': (t.status === 'done' ? '되돌리기: ' : '완료: ') + t.title,
          onclick: () => (t.status === 'done' ? uncomplete(t) : complete(t, key)) }, t.status === 'done' ? '✓' : ''),
        h('div', {},
          h('div', { class: 't-title' }, '#' + t.id + ' ' + t.title),
          h('div', { class: 't-meta' },
            h('span', {}, '마감 ' + t.due_date), late ? h('span', { class: 'chip late' }, '지연') : null,
            h('span', { class: 'chip' + (t.priority === 1 ? ' p1' : '') }, PRIO[t.priority]),
            h('span', {}, '예상 ' + fmtMin(t.est_minutes)),
            ...t.tags.map((g) => h('span', { class: 'chip' }, '#' + g)),
            t.status === 'done' && t.done_at ? h('span', {}, '완료 ' + toKst(t.done_at)) : null)),
        h('div', { class: 't-actions' },
          h('button', { type: 'button', class: 'btn small', onclick: () => { $('runTask').value = String(t.id); $('runCard').scrollIntoView({ behavior: 'smooth' }); } }, '⏱ 실행 기록'),
          h('button', { type: 'button', class: 'btn small', onclick: () => taskDialog(t) }, '수정'),
          h('button', { type: 'button', class: 'btn small danger', onclick: () => removeTask(t) }, '삭제')));
    }));
  }
  const busy = new Set();
  const justDone = new Map(); // 완료 직후 1.5초 동안은 되돌리기 클릭을 무시 (더블클릭 방지)
  async function complete(t, key) {
    if (busy.has(t.id)) return; // 요청 중에 또 눌러도 한 번만
    busy.add(t.id);
    try { const r = await api('/api/tasks/' + t.id + '/complete', { method: 'POST', body: { idempotency_key: key } }); justDone.set(t.id, Date.now()); say(r.created ? '완료했어요.' : '이미 완료된 할 일이에요. (중복 저장 안 함)'); await loadTasks(); }
    catch (e) { say(e.message, true); }
    finally { busy.delete(t.id); }
  }
  async function uncomplete(t) {
    if (Date.now() - (justDone.get(t.id) || 0) < 1500) return;
    try { await api('/api/tasks/' + t.id + '/uncomplete', { method: 'POST', body: {} }); say('진행 중으로 되돌렸어요.'); await loadTasks(); }
    catch (e) { say(e.message, true); }
  }
  async function removeTask(t) {
    if (!confirm('"' + t.title + '"을(를) 삭제할까요?')) return;
    try { await api('/api/tasks/' + t.id, { method: 'DELETE' }); say('삭제했어요.'); await loadTasks(); await loadRuns(); }
    catch (e) { say(e.message, true); }
  }
  function taskDialog(t) {
    openDialog('할 일 수정', [
      field('title', '할 일', 'text', t.title, { maxlength: 120, required: true, span2: true }),
      field('due_date', '마감일', 'date', t.due_date, { required: true }),
      selectField('priority', '우선순위', t.priority),
      field('est_minutes', '예상 시간(분)', 'number', t.est_minutes, { min: 0, max: 100000, step: 5, required: true }),
      field('tags', '태그 (쉼표로 구분)', 'text', t.tags.join(', '), { maxlength: 200 })
    ], async (data) => {
      data.priority = Number(data.priority); data.est_minutes = Number(data.est_minutes);
      await api('/api/tasks/' + t.id, { method: 'PUT', body: data });
      say('할 일을 고쳤어요.'); await loadTasks();
    });
  }
  $('taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!planId) { say('계획을 먼저 만들어 주세요.', true); return; }
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api('/api/tasks', { method: 'POST', body: { plan_id: planId, title: f.title, due_date: f.due_date, priority: Number(f.priority), est_minutes: Number(f.est_minutes), tags: f.tags } });
      e.target.reset(); e.target.due_date.value = kstToday(); say('할 일을 추가했어요.'); await loadTasks();
    } catch (err) { say(err.message, true); }
  });

  /* ---------- 실행 기록 ---------- */
  async function loadRuns() {
    const runs = await api('/api/runs?plan_id=' + planId);
    $('runList').replaceChildren(...(runs.length ? runs.map((r) => h('li', { class: 'run', id: 'run-' + r.id },
      h('div', {}, h('b', {}, '#' + r.task_id + ' ' + r.task_title), h('div', { class: 'muted m0' }, toKst(r.started_at) + ' ~ ' + toKst(r.ended_at).slice(11) + ' · ' + fmtMin(r.minutes)),
        r.blocker ? h('div', { class: 'blk' }, '막힘: ' + r.blocker) : null),
      h('button', { type: 'button', class: 'btn small danger', onclick: async () => { if (!confirm('이 실행 기록을 지울까요?')) return; await api('/api/runs/' + r.id, { method: 'DELETE' }); loadRuns(); } }, '지우기')))
      : [h('li', { class: 'empty' }, '아직 실행 기록이 없어요.')]));
  }
  $('runForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api('/api/runs', { method: 'POST', body: { task_id: Number(f.task_id), started_at: kstInputToIso(f.started_at), ended_at: kstInputToIso(f.ended_at), minutes: f.minutes === '' ? undefined : Number(f.minutes), blocker: f.blocker } });
      const keep = f.task_id; e.target.reset(); e.target.task_id.value = keep; setRunDefaults();
      say('실행 기록을 저장했어요. 계획 값은 그대로예요.'); await loadRuns();
    } catch (err) { say(err.message, true); }
  });
  function setRunDefaults() { const n = kstInputNow(); $('runForm').ended_at.value = n; $('runForm').started_at.value = new Date(Date.now() + 9 * 3600e3 - 3600e3).toISOString().slice(0, 16); }

  /* ---------- 회고 ---------- */
  async function loadRetro() {
    if (!planId) return;
    retroData = await api('/api/plans/' + planId + '/retro');
    const r = retroData;
    $('retroMeta').textContent = '「' + r.plan_title + '」 ' + r.period.start + ' ~ ' + r.period.end + ' · 기준일 ' + r.today + ' (서울) · 단위 ' + r.unit;
    const m = (key, label, value, kind) => h('button', { type: 'button', class: 'metric', 'aria-pressed': 'false', dataset: { k: key }, onclick: (e) => showEvidence(key, label, kind, e.currentTarget) }, h('b', { class: kind === 'diff' ? (value > 0 ? 'plus' : value < 0 ? 'minus' : '') : '' }, value), h('span', {}, label));
    const diff = r.minutes.diff;
    $('metrics').replaceChildren(
      m('planned', '계획한 할 일', r.counts.planned + '개', 'task'),
      m('done', '완료', r.counts.done + '개', 'task'),
      m('delayed', '지연 (마감 지남·미완료)', r.counts.delayed + '개', 'task'),
      m('blocked', '막힘 있었음', r.counts.blocked + '개', 'task'),
      h('div', { class: 'metric wide' },
        m('estimated', '예상 시간 합계', fmtMin(r.minutes.estimated), 'task'),
        m('actual_runs', '실제 시간 합계 (실행 기록)', fmtMin(r.minutes.actual), 'run'),
        m('actual_runs', '차이 (실제 − 예상)', (diff > 0 ? '+' : '') + fmtMin(diff), 'diff')));
    $('evidence').hidden = true;
    loadRetros();
    loadDaily();
  }
  async function loadDaily() {
    const d = await api('/api/daily');
    $('dailyRule').textContent = '계산: ' + d.rule;
    $('dailyBody').replaceChildren(...(d.days.length ? d.days.map((x) => h('tr', {},
      h('td', {}, x.date), h('td', {}, x.est), h('td', {}, x.actual),
      h('td', {}, x.ratio === null ? '결측' : x.ratio + '%' + (x.outlier ? ' (이상값)' : '')))) : [h('tr', {}, h('td', { colspan: '4' }, '아직 완료한 할 일이 없어요.'))]));
    $('dailyFoot').replaceChildren(
      h('tr', {}, h('td', {}, '합계'), h('td', {}, d.total.est), h('td', {}, d.total.actual), h('td', {}, d.total.ratio === null ? '-' : d.total.ratio + '%')),
      h('tr', {}, h('td', {}, '하루 비율 평균'), h('td', {}, ''), h('td', {}, ''), h('td', {}, d.average_ratio === null ? '-' : d.average_ratio + '%')));
  }
  async function showEvidence(key, label, kind, btn) {
    document.querySelectorAll('.metric').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    const ids = retroData.evidence[key];
    $('evTitle').textContent = '근거 기록: ' + label + ' (' + ids.length + '건)';
    const box = $('evList');
    $('evidence').hidden = false;
    if (!ids.length) { box.replaceChildren(h('li', { class: 'empty' }, '해당하는 기록이 없어요. 그래서 값이 0이에요.')); return; }
    if (kind === 'task') {
      const res = await api('/api/tasks?ids=' + ids.join(',') + '&sort=due_date');
      box.replaceChildren(...res.tasks.map((t) => h('li', {}, h('a', { href: '#task-' + t.id, onclick: (e) => { e.preventDefault(); jump('task', t.id); } }, '할 일 #' + t.id), ' ' + t.title + ' · 마감 ' + t.due_date + ' · ' + (t.status === 'done' ? '완료' : '진행 중') + ' · 예상 ' + fmtMin(t.est_minutes))));
    } else {
      const runs = await api('/api/runs?ids=' + ids.join(','));
      box.replaceChildren(...runs.map((r) => h('li', {}, h('a', { href: '#run-' + r.id, onclick: (e) => { e.preventDefault(); jump('run', r.id); } }, '실행 기록 #' + r.id), ' 할 일 #' + r.task_id + ' ' + r.task_title + ' · ' + fmtMin(r.minutes) + (r.blocker ? ' · 막힘: ' + r.blocker : ''))));
    }
  }
  async function jump(kind, rid) {
    showTab('do');
    if (kind === 'task') { ['fQ', 'fStatus', 'fPriority', 'fTag'].forEach((i) => { $(i).value = ''; }); await loadTasks(); }
    const el = $(kind + '-' + rid);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2400);
  }
  async function loadRetros() {
    const list = (await api('/api/retros')).filter((x) => x.plan_id === planId);
    $('retroList').replaceChildren(...(list.length ? list.map((x) => {
      const used = plans.find((p) => p.from_retro_id === x.id);
      return h('li', {},
        h('div', {}, h('b', {}, '개선점: ' + x.improvement), h('div', { class: 'muted m0' }, toKst(x.created_at) + ' · 당시 완료 ' + x.summary.counts.done + '/' + x.summary.counts.planned + ', 차이 ' + fmtMin(x.summary.minutes.diff))),
        used ? h('span', { class: 'chip' }, '→ 계획 #' + used.id + '에 반영됨') : h('button', { type: 'button', class: 'btn small primary', onclick: () => planDialog(null, x) }, '이 개선점으로 다음 계획 만들기'));
    }) : [h('li', { class: 'empty' }, '아직 저장한 회고가 없어요.')]));
  }
  $('retroForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/retros', { method: 'POST', body: { plan_id: planId, improvement: e.target.improvement.value } }); e.target.reset(); say('회고를 저장했어요. "다음 계획 만들기"로 반영할 수 있어요.'); loadRetros(); }
    catch (err) { say(err.message, true); }
  });

  /* ---------- 대화창 ---------- */
  function field(name, label, type, value, o = {}) {
    return h('label', { class: o.span2 ? 'span2' : '' }, label, h('input', { name, type, value: value ?? '', maxlength: o.maxlength, min: o.min, max: o.max, step: o.step, required: o.required }));
  }
  function selectField(name, label, value) {
    const s = h('select', { name }, ...[1, 2, 3].map((n) => h('option', { value: n }, PRIO[n])));
    s.value = String(value);
    return h('label', {}, label, s);
  }
  let onSave = null;
  function openDialog(title, fields, save) {
    $('dlgTitle').textContent = title;
    $('dlgBody').replaceChildren(...fields.filter(Boolean));
    onSave = save;
    $('dlg').showModal();
  }
  $('dlgCancel').addEventListener('click', () => $('dlg').close());
  $('dlgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    try { await onSave(data); $('dlg').close(); } catch (err) { say(err.message, true); alertInDialog(err.message); }
  });
  function alertInDialog(msg) { let p = $('dlgErr'); if (!p) { p = h('p', { id: 'dlgErr', class: 'status err span2' }); $('dlgBody').append(p); } p.textContent = msg; }

  /* ---------- 다크 모드 ---------- */
  function themeLabel() { $('themeBtn').textContent = document.documentElement.classList.contains('dark') ? '☀️ 밝게' : '🌙 어둡게'; }
  $('themeBtn').addEventListener('click', () => {
    const dark = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('pds-theme', dark ? 'dark' : 'light'); } catch (e) {}
    themeLabel();
  });

  /* ---------- 로그인 ---------- */
  let authMode = 'login';
  function setAuthMode(mode) {
    authMode = mode;
    $('loginTab').setAttribute('aria-selected', String(mode === 'login'));
    $('registerTab').setAttribute('aria-selected', String(mode === 'register'));
    $('authBtn').textContent = mode === 'login' ? '로그인' : '가입하고 시작하기';
    $('authPw').setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
    $('authMsg').textContent = '';
  }
  $('loginTab').addEventListener('click', () => setAuthMode('login'));
  $('registerTab').addEventListener('click', () => setAuthMode('register'));
  function showAuth(msg) {
    $('appView').hidden = true; $('authView').hidden = false;
    setAuthMode('login');
    ['who', 'exportBtn', 'pwBtn', 'logoutBtn'].forEach((i) => { $(i).hidden = true; });
    $('authMsg').textContent = msg || '';
  }
  function showApp(user) {
    $('authView').hidden = true; $('appView').hidden = false;
    $('who').textContent = '👤 ' + user.username;
    ['who', 'exportBtn', 'pwBtn', 'logoutBtn'].forEach((i) => { $(i).hidden = false; });
    loadPlans().catch((e) => say('데이터를 불러오지 못했어요: ' + e.message, true));
  }
  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { username: $('authUser').value.trim().toLowerCase(), password: $('authPw').value };
    try {
      const r = await api('/api/auth/' + (authMode === 'login' ? 'login' : 'register'), { method: 'POST', body });
      $('authPw').value = '';
      showApp(r.user);
    } catch (err) { $('authMsg').textContent = err.message; }
  });
  $('logoutBtn').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch (e) {}
    plans = []; planId = null;
    showAuth('로그아웃했어요.');
  });
  $('pwBtn').addEventListener('click', () => {
    openDialog('비밀번호 바꾸기 (바꾸면 다른 기기 로그인은 모두 풀려요)', [
      h('label', { class: 'span2' }, '지금 비밀번호', h('input', { name: 'current_password', type: 'password', autocomplete: 'current-password', required: true })),
      h('label', { class: 'span2' }, '새 비밀번호 (8자 이상)', h('input', { name: 'new_password', type: 'password', autocomplete: 'new-password', minlength: '8', maxlength: '72', required: true }))
    ], async (data) => { await api('/api/auth/password', { method: 'POST', body: data }); say('비밀번호를 바꿨어요.'); });
  });
  $('deleteAccBtn').addEventListener('click', () => {
    openDialog('계정 삭제: 내 모든 기록이 함께 지워지고 되돌릴 수 없어요', [
      h('label', { class: 'span2' }, '확인을 위해 비밀번호를 입력하세요', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true }))
    ], async (data) => { await api('/api/auth/account', { method: 'DELETE', body: data }); plans = []; planId = null; showAuth('계정과 자료를 모두 지웠어요.'); });
  });

  /* ---------- 시작 ---------- */
  themeLabel();
  $('taskForm').due_date.value = kstToday();
  setRunDefaults();
  fetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).then((d) => (d ? showApp(d.user) : showAuth())).catch(() => showAuth());
})();
