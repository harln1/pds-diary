// 8번 패스키 검사. 실행: node --no-warnings tests/passkey.test.mjs
// 진짜 인증기 대신 Node의 Web Crypto로 "가짜 인증기"를 만들어 실제 WebAuthn 형식(CBOR·서명)으로 요청을 보냅니다.
// 요청·응답은 docs/T08/검증기록.md 에 남기고, 토큰 값은 가립니다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeD1 } from './d1shim.mjs';
import { handlePasskey, resetPkReady, b64u } from '../src/passkey.js';

const RP = 'harln1.github.io', ORIGIN = 'https://harln1.github.io';
const env = { PK_RP_ID: RP, PK_ORIGINS: ORIGIN };
const db = makeD1(); resetPkReady();
const log = [], results = [];
const enc = new TextEncoder();
const sha = async (d) => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof d === 'string' ? enc.encode(d) : d));
const mask = (s) => String(s).replace(/("token":")([A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, '$1$2…생략').replace(/(Bearer )([A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, '$1$2…생략');
const short = (s, n = 260) => (s.length > n ? s.slice(0, n) + '…' : s);

/* ---- 최소 CBOR 인코더 (가짜 인증기용) ---- */
function cbor(v) {
  const out = [];
  const head = (t, n) => {
    if (n < 24) out.push((t << 5) | n);
    else if (n < 256) out.push((t << 5) | 24, n);
    else if (n < 65536) out.push((t << 5) | 25, n >> 8, n & 255);
    else out.push((t << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
  };
  const w = (x) => {
    if (typeof x === 'number') { if (x >= 0) head(0, x); else head(1, -1 - x); }
    else if (typeof x === 'string') { const b = enc.encode(x); head(3, b.length); out.push(...b); }
    else if (x instanceof Uint8Array) { head(2, x.length); out.push(...x); }
    else if (x instanceof Map) { head(5, x.size); for (const [k, val] of x) { w(k); w(val); } }
    else throw new Error('cbor');
  };
  w(v); return new Uint8Array(out);
}
function rawToDer(raw) {
  const part = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); if (b[0] & 0x80) b = new Uint8Array([0, ...b]); return [0x02, b.length, ...b]; };
  const r = part(raw.slice(0, 32)), s = part(raw.slice(32));
  return new Uint8Array([0x30, r.length + s.length, ...r, ...s]);
}

/* ---- 가짜 인증기: 개인키는 이 객체 안에만 있고 서버로 보내지 않음 ---- */
class FakeAuthenticator {
  constructor(name) { this.name = name; this.creds = new Map(); }
  async create(opts) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const credId = crypto.getRandomValues(new Uint8Array(16));
    this.creds.set(b64u.enc(credId), { key: kp.privateKey, count: 0, userHandle: opts.user.id });
    const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, b64u.dec(jwk.x)], [-3, b64u.dec(jwk.y)]]);
    const coseBytes = cbor(cose);
    const authData = new Uint8Array([...(await sha(opts.rp.id)), 0x45, 0, 0, 0, 0, ...new Uint8Array(16), 0, credId.length, ...credId, ...coseBytes]);
    const clientDataJSON = enc.encode(JSON.stringify({ type: 'webauthn.create', challenge: opts.challenge, origin: ORIGIN, crossOrigin: false }));
    const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return { id: b64u.enc(credId), rawId: b64u.enc(credId), type: 'public-key', response: { clientDataJSON: b64u.enc(clientDataJSON), attestationObject: b64u.enc(attestationObject), transports: ['internal'] } };
  }
  async get(opts, credId = [...this.creds.keys()][0]) {
    const c = this.creds.get(credId);
    c.count += 1;
    const authData = new Uint8Array([...(await sha(opts.rpId)), 0x05, (c.count >>> 24) & 255, (c.count >> 16) & 255, (c.count >> 8) & 255, c.count & 255]);
    const clientDataJSON = enc.encode(JSON.stringify({ type: 'webauthn.get', challenge: opts.challenge, origin: ORIGIN, crossOrigin: false }));
    const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, c.key, new Uint8Array([...authData, ...(await sha(clientDataJSON))])));
    return { id: credId, rawId: credId, type: 'public-key', response: { clientDataJSON: b64u.enc(clientDataJSON), authenticatorData: b64u.enc(authData), signature: b64u.enc(rawToDer(raw)), userHandle: c.userHandle } };
  }
}

async function call(method, path, body, token, extra = {}) {
  const headers = { 'content-type': 'application/json', origin: ORIGIN, ...extra };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await handlePasskey(new Request('https://pds-diary.baghalin199.workers.dev/api/pk' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), db, env);
  return { status: res.status, data: await res.json() };
}
function rec(title, method, path, body, r, note = '') {
  log.push('**' + title + '**  \n`' + method + ' /api/pk' + path + '`' + note + (body ? '  \n요청 본문: `' + short(mask(JSON.stringify(body))) + '`' : '') + '  \n→ 응답 **' + r.status + '** `' + short(mask(JSON.stringify(r.data))) + '`\n');
}
async function t(id, name, fn) {
  log.push('\n### ' + id + ' ' + name + '\n');
  try { await fn(); results.push('PASS ' + id + ' ' + name); } catch (e) { results.push('FAIL ' + id + ' ' + name + '\n     ' + e.message); process.exitCode = 1; }
}
async function register(auth, username, label, token) {
  const o = await call('POST', '/register/options', token ? { label } : { username, label }, token);
  const cred = await auth.create(o.data);
  const v = await call('POST', '/register/verify', { credential: cred }, token);
  return { o, cred, v };
}
async function login(auth, credId) {
  const o = await call('POST', '/login/options', {});
  const cred = await auth.get(o.data, credId);
  const v = await call('POST', '/login/verify', { credential: cred });
  return { o, cred, v };
}
const count = (sql, ...a) => db._raw.prepare(sql).get(...a).n;

const phoneA = new FakeAuthenticator('하린 휴대폰'), laptopA = new FakeAuthenticator('하린 노트북'), deviceB = new FakeAuthenticator('테스트 계정 기기');
let tokA, tokB;

await t('C15-C17', '패스키 없이 비공개 자료 직접 요청 → 401', async () => {
  for (const p of ['/private', '/private/1', '/passkeys', '/me']) {
    const r = await call('GET', p);
    rec('로그인 없이 직접 요청', 'GET', p, null, r);
    assert.equal(r.status, 401);
  }
});
await t('C19-C24', '패스키 등록: 챌린지 매번 다름, 서버엔 공개키만 저장', async () => {
  const a = await register(phoneA, 'harin', '하린 휴대폰 (구글 비밀번호 관리자)');
  rec('등록 1단계: 챌린지 받기', 'POST', '/register/options', { username: 'harin', label: '하린 휴대폰 (구글 비밀번호 관리자)' }, a.o);
  rec('등록 2단계: 인증기 응답 보내기 (개인키 없음)', 'POST', '/register/verify', { credential: a.cred }, a.v);
  assert.equal(a.v.status, 201); tokA = a.v.data.token;
  const keys = JSON.stringify(a.cred);
  assert.ok(!/"d"\s*:/.test(keys) && !keys.includes('privateKey'));
  const stored = db._raw.prepare('SELECT id, public_key_jwk, alg, label FROM pk_credentials WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)').get('harin');
  log.push('서버 DB `pk_credentials`에 저장된 값:\n\n```\nid(자격 증명 ID) = ' + stored.id + '\nalg = ' + stored.alg + ' (ES256)\nlabel = ' + stored.label + '\npublic_key_jwk = ' + stored.public_key_jwk + '\n```\n`x`, `y`는 P-256 **공개키** 좌표예요. 개인키 값(`d`)은 없고, 비밀번호도 아니에요. 등록 요청 본문에는 `clientDataJSON`, `attestationObject`(그 안에 공개키), `transports`만 있고 개인키는 없어요.\n');
  assert.ok(!JSON.parse(stored.public_key_jwk).d);
  const b = await register(deviceB, 'tester_b', '테스트 계정 기기');
  tokB = b.v.data.token;
  rec('다른 계정(tester_b) 등록 1단계', 'POST', '/register/options', { username: 'tester_b' }, b.o);
  log.push('두 등록 요청의 챌린지: `' + a.o.data.challenge + '` / `' + b.o.data.challenge + '` → 서로 다름: ' + (a.o.data.challenge !== b.o.data.challenge) + '\n');
  assert.notEqual(a.o.data.challenge, b.o.data.challenge);
  assert.equal(count('SELECT COUNT(*) AS n FROM pk_challenges WHERE challenge = ?', a.o.data.challenge), 0);
});
await t('C25', '등록 중간 취소 → 서버에 아무것도 안 남음', async () => {
  const before = count('SELECT COUNT(*) AS n FROM pk_users') + count('SELECT COUNT(*) AS n FROM pk_credentials');
  const o = await call('POST', '/register/options', { username: 'cancel_test', label: '취소' });
  const c = await call('POST', '/challenge/cancel', { challenge: o.data.challenge });
  rec('등록 대화상자에서 취소 → 챌린지 지우기', 'POST', '/challenge/cancel', { challenge: o.data.challenge }, c);
  const after = count('SELECT COUNT(*) AS n FROM pk_users') + count('SELECT COUNT(*) AS n FROM pk_credentials');
  assert.equal(before, after);
  assert.equal(count('SELECT COUNT(*) AS n FROM pk_challenges WHERE challenge = ?', o.data.challenge), 0);
  log.push('취소 전후 계정+패스키 수: ' + before + ' → ' + after + ', 챌린지 남은 수: 0\n');
});
await t('C27-C31', '로그인: 챌린지 매번 새로, 서명 확인, 틀린 서명·재사용 챌린지 거절', async () => {
  const l1 = await login(phoneA), l2 = await login(phoneA);
  rec('로그인 성공 (서명 확인 통과)', 'POST', '/login/verify', { credential: l1.cred }, l1.v);
  assert.equal(l1.v.status, 200);
  log.push('로그인 두 번의 챌린지: `' + l1.o.data.challenge + '` / `' + l2.o.data.challenge + '` → 서로 다름: ' + (l1.o.data.challenge !== l2.o.data.challenge) + '\n');
  assert.notEqual(l1.o.data.challenge, l2.o.data.challenge);
  const o = await call('POST', '/login/options', {});
  const good = await phoneA.get(o.data);
  const bad = JSON.parse(JSON.stringify(good));
  const sig = b64u.dec(bad.response.signature); sig[sig.length - 1] ^= 0x01; bad.response.signature = b64u.enc(sig);
  const r = await call('POST', '/login/verify', { credential: bad });
  rec('서명을 1비트 바꿔서 보냄', 'POST', '/login/verify', { credential: bad }, r);
  assert.equal(r.status, 401); assert.equal(r.data.error, 'bad_signature');
  const o2 = await call('POST', '/login/options', {});
  const once = await phoneA.get(o2.data);
  const first = await call('POST', '/login/verify', { credential: once });
  const again = await call('POST', '/login/verify', { credential: once });
  rec('① 챌린지로 처음 로그인', 'POST', '/login/verify', { credential: once }, first);
  rec('② 똑같은 요청(같은 챌린지·서명)을 한 번 더', 'POST', '/login/verify', { credential: once }, again);
  assert.equal(first.status, 200); assert.equal(again.status, 400); assert.equal(again.data.error, 'challenge_invalid');
});
await t('C32-C34', '로그아웃 뒤 같은 토큰 → 거절', async () => {
  const l = await login(phoneA);
  const tk = l.v.data.token;
  const before = await call('GET', '/private', null, tk);
  rec('① 로그인 상태', 'GET', '/private', null, before, ' (Authorization: Bearer ' + tk.slice(0, 4) + '…생략)');
  await call('POST', '/logout', {}, tk);
  const after = await call('GET', '/private', null, tk);
  rec('② 로그아웃 뒤 같은 토큰', 'GET', '/private', null, after, ' (Authorization: Bearer ' + tk.slice(0, 4) + '…생략)');
  assert.equal(before.status, 200); assert.equal(after.status, 401);
});
await t('C36-C41', '다른 계정 비공개 자료 접근 거절 (양방향), 건수 그대로', async () => {
  await call('POST', '/private', { title: 'B만의 메모', body: '(가상 내용) 테스트 계정에만 있는 메모' }, tokB);
  const aNotes = (await call('GET', '/private', null, tokA)).data.notes;
  const bNotes = (await call('GET', '/private', null, tokB)).data.notes;
  log.push('계정 A(harin) 비공개 자료 ' + aNotes.length + '건, 계정 B(tester_b) ' + bNotes.length + '건 (내용이 서로 다름)\n');
  const bCred = db._raw.prepare('SELECT id FROM pk_credentials WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)').get('tester_b').id;
  const aCred = db._raw.prepare('SELECT id FROM pk_credentials WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)').get('harin').id;
  for (const [tok, who, otherNote, otherCred, otherUser] of [[tokA, 'A→B', bNotes[0].id, bCred, 'tester_b'], [tokB, 'B→A', aNotes[0].id, aCred, 'harin']]) {
    const n0 = count('SELECT COUNT(*) AS n FROM pk_notes WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)', otherUser);
    const k0 = count('SELECT COUNT(*) AS n FROM pk_credentials WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)', otherUser);
    const r1 = await call('GET', '/private/' + otherNote, null, tok);
    const r2 = await call('DELETE', '/private/' + otherNote, {}, tok);
    const r3 = await call('DELETE', '/passkeys/' + otherCred, {}, tok);
    rec(who + ' 남의 비공개 자료 읽기', 'GET', '/private/' + otherNote, null, r1);
    rec(who + ' 남의 비공개 자료 삭제', 'DELETE', '/private/' + otherNote, {}, r2);
    rec(who + ' 남의 패스키 삭제', 'DELETE', '/passkeys/' + otherCred.slice(0, 8) + '…', {}, r3);
    assert.equal(r1.status, 404); assert.equal(r2.status, 404); assert.equal(r3.status, 404);
    const n1 = count('SELECT COUNT(*) AS n FROM pk_notes WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)', otherUser);
    const k1 = count('SELECT COUNT(*) AS n FROM pk_credentials WHERE user_id = (SELECT id FROM pk_users WHERE username = ?)', otherUser);
    log.push(who + ' 거절 앞뒤 상대 비공개 자료 ' + n0 + ' → ' + n1 + '건, 상대 패스키 ' + k0 + ' → ' + k1 + '개\n');
    assert.equal(n0, n1); assert.equal(k0, k1);
  }
  const q = await call('GET', '/private?user=tester_b&user_id=2', null, tokA);
  rec('주소에 다른 계정(?user=tester_b&user_id=2)', 'GET', '/private?user=tester_b&user_id=2', null, q);
  assert.equal(q.data.owner, 'harin'); assert.ok(q.data.notes.every((x) => aNotes.some((y) => y.id === x.id)));
  const p = await call('POST', '/private', { title: '남의 것인 척', body: '(가상)', user_id: 2, username: 'tester_b' }, tokA);
  rec('본문에 다른 계정(user_id, username) 적어서 저장', 'POST', '/private', { title: '남의 것인 척', body: '(가상)', user_id: 2, username: 'tester_b' }, p);
  assert.equal(db._raw.prepare('SELECT user_id FROM pk_notes WHERE id = ?').get(p.data.id).user_id, db._raw.prepare("SELECT id FROM pk_users WHERE username='harin'").get().id);
  const bl = await login(deviceB);
  const bp = await call('GET', '/private', null, bl.v.data.token);
  rec('B의 패스키로 로그인해서 비공개 자료 조회 → B 것만', 'GET', '/private', null, bp);
  assert.equal(bp.data.owner, 'tester_b'); assert.ok(!JSON.stringify(bp.data).includes('harin 계정의 메모'));
});
await t('카드4', '패스키 두 개 등록 → 하나 삭제 → 남은 패스키로 로그인', async () => {
  const add = await register(laptopA, null, '하린 노트북 (기기 자체: Windows Hello)', tokA);
  rec('로그인 상태에서 두 번째 패스키 추가', 'POST', '/register/verify', { credential: add.cred }, add.v);
  assert.equal(add.v.status, 201);
  const list = await call('GET', '/passkeys', null, tokA);
  rec('패스키 목록', 'GET', '/passkeys', null, list);
  assert.equal(list.data.length, 2);
  const phoneId = [...phoneA.creds.keys()][0];
  const del = await call('DELETE', '/passkeys/' + phoneId, {}, tokA);
  rec('휴대폰 패스키 삭제', 'DELETE', '/passkeys/' + phoneId.slice(0, 8) + '…', {}, del);
  assert.equal(del.status, 200);
  const old = await login(phoneA);
  rec('삭제한 휴대폰 패스키로 로그인', 'POST', '/login/verify', { credential: old.cred }, old.v);
  assert.equal(old.v.status, 401); assert.equal(old.v.data.error, 'unknown_passkey');
  const ok = await login(laptopA);
  rec('남은 노트북 패스키로 로그인', 'POST', '/login/verify', { credential: ok.cred }, ok.v);
  assert.equal(ok.v.status, 200); assert.equal(ok.v.data.username, 'harin');
  const last = await call('DELETE', '/passkeys/' + [...laptopA.creds.keys()][0], {}, ok.v.data.token);
  rec('마지막 남은 패스키 삭제 시도', 'DELETE', '/passkeys/…', {}, last);
  assert.equal(last.status, 409);
});

console.log(results.join('\n'));
const pass = results.filter((x) => x.startsWith('PASS')).length;
console.log('\n' + pass + '/' + results.length + ' 통과');
fs.mkdirSync(new URL('../docs/T08/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../docs/T08/검증기록.md', import.meta.url),
  '# 8번 패스키 인증 검증 기록\n\n로컬 자동 검사(tests/passkey.test.mjs)로 만든 요청·응답이에요. 실제 인증기 대신 Web Crypto로 만든 가짜 인증기가 진짜 WebAuthn 형식(CBOR, ES256 서명)으로 요청을 보내요. 토큰 값은 앞 4글자만 남기고 가렸어요. 비공개 자료는 모두 직접 만든 가상의 내용이에요.\n\n결과: ' + pass + '/' + results.length + ' 통과\n' + log.join('\n'));
