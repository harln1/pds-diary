// 8번 과제: 자기소개 페이지 비공개 영역의 패스키(WebAuthn) 인증 서버
// 직접 구현 (외부 라이브러리 없음). 서명 검증은 Cloudflare Workers의 표준 Web Crypto API로 함.
// - 등록: 서버가 일회용 챌린지 발급 → 인증기가 키 쌍 생성 → 서버는 공개키(JWK)와 자격 증명 ID만 저장
// - 로그인: 서버가 매번 새 챌린지 발급 → 인증기가 개인키로 서명 → 서버가 저장된 공개키로 서명 검증
// - 챌린지는 한 번 쓰면 바로 지우고(재사용 불가), 5분이 지나면 무효
// - 로그인 유지: 무작위 토큰을 Authorization: Bearer 로 보냄 (DB에는 SHA-256만 저장), 2시간 유효
const enc = new TextEncoder();
const CHALLENGE_MIN = 5;
const SESSION_HOURS = 2;

export const PK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pk_users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, user_handle TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pk_credentials (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES pk_users(id), public_key_jwk TEXT NOT NULL, alg INTEGER NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL, transports TEXT NOT NULL DEFAULT '', backed_up INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, last_used_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS pk_challenges (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL, user_id INTEGER, username TEXT, label TEXT, user_handle TEXT, expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pk_sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES pk_users(id), expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pk_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES pk_users(id), title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_pk_cred_user ON pk_credentials(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_pk_notes_user ON pk_notes(user_id)`
];

/* ---------- 작은 도구들 ---------- */
export const b64u = {
  enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new PkError(400, 'bad_request', '형식이 잘못됐어요');
    const b = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    return Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  }
};
const randomB64u = (n) => b64u.enc(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
const now = () => new Date();
const iso = (d) => d.toISOString();
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export class PkError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

// 최소한의 CBOR 해석기 (attestationObject, 공개키(COSE) 읽기용)
export function cborDecode(bytes) {
  let p = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function len(info) {
    if (info < 24) return info;
    if (info === 24) return view.getUint8(p++);
    if (info === 25) { const v = view.getUint16(p); p += 2; return v; }
    if (info === 26) { const v = view.getUint32(p); p += 4; return v; }
    throw new PkError(400, 'bad_cbor', 'CBOR 형식이 잘못됐어요');
  }
  function item() {
    const b = view.getUint8(p++);
    const type = b >> 5, info = b & 31;
    switch (type) {
      case 0: return len(info);
      case 1: return -1 - len(info);
      case 2: { const n = len(info); const v = bytes.slice(p, p + n); p += n; return v; }
      case 3: { const n = len(info); const v = new TextDecoder().decode(bytes.slice(p, p + n)); p += n; return v; }
      case 4: { const n = len(info); const a = []; for (let i = 0; i < n; i++) a.push(item()); return a; }
      case 5: { const n = len(info); const m = new Map(); for (let i = 0; i < n; i++) { const k = item(); m.set(k, item()); } return m; }
      case 7: if (info === 20) return false; if (info === 21) return true; if (info === 22) return null;
      // fallthrough
      default: throw new PkError(400, 'bad_cbor', 'CBOR 형식이 잘못됐어요');
    }
  }
  const v = item();
  return { value: v, length: p };
}

// authenticatorData 읽기
export function parseAuthData(ad) {
  if (ad.length < 37) throw new PkError(400, 'bad_auth_data', '인증기 데이터가 잘못됐어요');
  const flags = ad[32];
  const out = {
    rpIdHash: ad.slice(0, 32), flags,
    up: !!(flags & 0x01), uv: !!(flags & 0x04), be: !!(flags & 0x08), bs: !!(flags & 0x10), at: !!(flags & 0x40),
    signCount: new DataView(ad.buffer, ad.byteOffset + 33, 4).getUint32(0)
  };
  if (out.at) {
    let p = 37 + 16; // aaguid 건너뜀
    const idLen = (ad[p] << 8) | ad[p + 1]; p += 2;
    out.credentialId = ad.slice(p, p + idLen); p += idLen;
    const { value } = cborDecode(ad.slice(p));
    out.cose = value;
  }
  return out;
}

// COSE 공개키 → JWK (공개키만 있음. d(개인키) 값은 애초에 없음)
export function coseToJwk(cose) {
  const kty = cose.get(1), alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    return { alg: -7, jwk: { kty: 'EC', crv: 'P-256', x: b64u.enc(cose.get(-2)), y: b64u.enc(cose.get(-3)) } };
  }
  if (kty === 3 && alg === -257) {
    return { alg: -257, jwk: { kty: 'RSA', n: b64u.enc(cose.get(-1)), e: b64u.enc(cose.get(-2)) } };
  }
  throw new PkError(400, 'unsupported_key', '지원하지 않는 키 종류예요 (ES256, RS256만 지원)');
}

// ECDSA 서명(DER) → Web Crypto가 쓰는 r||s 64바이트
function derToRaw(der) {
  let p = 2;
  if (der[0] !== 0x30) throw new PkError(400, 'bad_signature', '서명 형식이 잘못됐어요');
  if (der[1] & 0x80) p = 2 + (der[1] & 0x7f);
  const read = () => {
    if (der[p++] !== 0x02) throw new PkError(400, 'bad_signature', '서명 형식이 잘못됐어요');
    const n = der[p++]; let v = der.slice(p, p + n); p += n;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32); out.set(v, 32 - v.length); return out;
  };
  const r = read(), s = read();
  const raw = new Uint8Array(64); raw.set(r, 0); raw.set(s, 32); return raw;
}

export async function verifySignature(alg, jwk, signature, data) {
  if (alg === -7) {
    const key = await crypto.subtle.importKey('jwk', { ...jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    let raw;
    try { raw = derToRaw(signature); } catch (e) { return false; }
    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw, data);
  }
  if (alg === -257) {
    const key = await crypto.subtle.importKey('jwk', { ...jwk, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, data);
  }
  return false;
}

/* ---------- 설정 ---------- */
function cfg(env) {
  return {
    rpId: (env && env.PK_RP_ID) || 'harln1.github.io',
    rpName: '하린 자기소개 비공개 영역',
    origins: String((env && env.PK_ORIGINS) || 'https://harln1.github.io').split(',').map((s) => s.trim()).filter(Boolean)
  };
}
export function corsHeaders(request, env) {
  const o = request.headers.get('origin');
  const ok = o && cfg(env).origins.includes(o);
  return ok ? {
    'access-control-allow-origin': o, vary: 'Origin',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-max-age': '600'
  } : { vary: 'Origin' };
}

/* ---------- 챌린지 ---------- */
async function newChallenge(db, purpose, extra = {}) {
  const challenge = randomB64u(32);
  const exp = new Date(now().getTime() + CHALLENGE_MIN * 60e3);
  await db.prepare('DELETE FROM pk_challenges WHERE expires_at < ?').bind(iso(now())).run(); // 지난 것 청소
  await db.prepare('INSERT INTO pk_challenges (challenge, purpose, user_id, username, label, user_handle, expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(challenge, purpose, extra.user_id ?? null, extra.username ?? null, extra.label ?? null, extra.user_handle ?? null, iso(exp)).run();
  return { challenge, expires_at: iso(exp) };
}
// 챌린지는 꺼내는 순간 지움 → 같은 챌린지로 두 번째 요청은 무조건 실패
async function takeChallenge(db, challenge, purpose) {
  const row = await db.prepare('SELECT * FROM pk_challenges WHERE challenge = ? AND purpose = ?').bind(challenge, purpose).first();
  if (!row) throw new PkError(400, 'challenge_invalid', '이미 사용했거나 없는 챌린지예요. 처음부터 다시 해 주세요');
  const del = await db.prepare('DELETE FROM pk_challenges WHERE challenge = ?').bind(challenge).run();
  if (!del.meta || del.meta.changes !== 1) throw new PkError(400, 'challenge_invalid', '이미 사용했거나 없는 챌린지예요. 처음부터 다시 해 주세요');
  if (row.expires_at <= iso(now())) throw new PkError(400, 'challenge_expired', '챌린지 유효 시간(5분)이 지났어요. 다시 해 주세요');
  return row;
}

function checkClientData(clientDataJSON, type, env) {
  let cd;
  try { cd = JSON.parse(new TextDecoder().decode(clientDataJSON)); } catch (e) { throw new PkError(400, 'bad_client_data', 'clientDataJSON이 잘못됐어요'); }
  if (cd.type !== type) throw new PkError(400, 'bad_client_data', '요청 종류가 맞지 않아요');
  if (!cfg(env).origins.includes(cd.origin)) throw new PkError(400, 'bad_origin', '허용되지 않은 사이트에서 온 요청이에요');
  return cd;
}

/* ---------- 세션 ---------- */
async function createSession(db, userId) {
  const token = randomB64u(32);
  const exp = new Date(now().getTime() + SESSION_HOURS * 3600e3);
  await db.prepare('INSERT INTO pk_sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').bind(b64u.enc(await sha256(token)), userId, iso(exp)).run();
  return { token, expires_at: iso(exp) };
}
async function currentUser(db, request) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer ([A-Za-z0-9_-]{20,100})$/);
  if (!m) return null;
  const th = b64u.enc(await sha256(m[1]));
  const row = await db.prepare('SELECT s.expires_at, u.id, u.username FROM pk_sessions s JOIN pk_users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(th).first();
  if (!row) return null;
  if (row.expires_at <= iso(now())) { await db.prepare('DELETE FROM pk_sessions WHERE token_hash = ?').bind(th).run(); return null; }
  return { id: row.id, username: row.username, token_hash: th };
}

/* ---------- 기본 비공개 메모 (가상의 내용) ---------- */
const DEFAULT_NOTES = (u) => [
  ['준비 중인 프로젝트 메모', '(가상 내용) ' + u + ' 계정의 메모: 팀 프로젝트 외부 웹에서 다음에 만들 화면을 적어 두는 칸이에요.'],
  ['지원하려는 곳 목록', '(가상 내용) 예시 회사 A, 예시 회사 B — 실제 회사 이름이 아니라 연습용으로 넣은 값이에요.'],
  ['개인 회고', '(가상 내용) 이번 주에 잘한 것 하나, 아쉬운 것 하나를 적는 칸이에요.']
];

const usernameOk = (u) => typeof u === 'string' && /^[a-z0-9_]{3,20}$/.test(u);
const labelOf = (l) => { const s = String(l || '').trim().slice(0, 40); return s || '내 패스키'; };

/* ---------- 라우터 ---------- */
let ready = false;
export function resetPkReady() { ready = false; }
async function ensure(db) { if (ready) return; await db.batch(PK_SCHEMA.map((s) => db.prepare(s))); ready = true; }

export async function handlePasskey(request, db, env = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/pk/, '').replace(/\/+$/, '') || '/';
  const method = request.method;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(request, env) } });
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  const c = cfg(env);
  try {
    await ensure(db);
    let body = {};
    if (method === 'POST' || method === 'DELETE') {
      const raw = await request.text();
      if (raw.length > 20000) throw new PkError(400, 'too_large', '보낸 내용이 너무 커요');
      if (raw) { try { body = JSON.parse(raw); } catch (e) { throw new PkError(400, 'bad_json', 'JSON 형식이 아니에요'); } }
    }
    const user = await currentUser(db, request);
    let m;

    /* 등록 1단계: 챌린지 발급 (새 계정이면 아이디, 로그인 상태면 내 계정에 패스키 추가) */
    if (path === '/register/options' && method === 'POST') {
      let userId = null, username, handle;
      const exclude = [];
      if (user) {
        userId = user.id; username = user.username;
        handle = (await db.prepare('SELECT user_handle FROM pk_users WHERE id = ?').bind(user.id).first()).user_handle;
        const { results } = await db.prepare('SELECT id, transports FROM pk_credentials WHERE user_id = ?').bind(user.id).all();
        for (const r of results) exclude.push({ type: 'public-key', id: r.id });
      } else {
        username = String(body.username || '').trim().toLowerCase();
        if (!usernameOk(username)) throw new PkError(400, 'bad_username', '아이디는 영어 소문자·숫자·_ 로 3~20자예요');
        if (await db.prepare('SELECT id FROM pk_users WHERE username = ?').bind(username).first()) throw new PkError(409, 'username_taken', '이미 있는 아이디예요. 그 계정으로 로그인한 뒤에 패스키를 추가해 주세요');
        handle = randomB64u(16);
      }
      const label = labelOf(body.label);
      const ch = await newChallenge(db, 'register', { user_id: userId, username, label, user_handle: handle });
      return json({
        challenge: ch.challenge, challenge_expires_at: ch.expires_at,
        rp: { id: c.rpId, name: c.rpName },
        user: { id: handle, name: username, displayName: username },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        timeout: CHALLENGE_MIN * 60000, attestation: 'none',
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
        excludeCredentials: exclude
      });
    }
    /* 등록 2단계: 인증기 응답 검증 → 공개키 저장 */
    if (path === '/register/verify' && method === 'POST') {
      const cred = body.credential || {};
      const r = cred.response || {};
      const clientDataJSON = b64u.dec(r.clientDataJSON);
      const cd = checkClientData(clientDataJSON, 'webauthn.create', env);
      const ch = await takeChallenge(db, cd.challenge, 'register');
      if (ch.user_id && (!user || user.id !== ch.user_id)) throw new PkError(403, 'forbidden', '이 챌린지를 받은 계정으로 로그인해 있어야 해요');
      const att = cborDecode(b64u.dec(r.attestationObject)).value;
      const ad = parseAuthData(att.get('authData'));
      if (!eq(ad.rpIdHash, await sha256(c.rpId))) throw new PkError(400, 'bad_rp', '다른 사이트용 패스키예요');
      if (!ad.up) throw new PkError(400, 'no_user_presence', '사용자 확인이 없었어요');
      if (!ad.at || !ad.credentialId) throw new PkError(400, 'no_credential', '공개키가 들어 있지 않아요');
      const credId = b64u.enc(ad.credentialId);
      if (cred.id && cred.id !== credId) throw new PkError(400, 'id_mismatch', '자격 증명 ID가 맞지 않아요');
      const { alg, jwk } = coseToJwk(ad.cose);
      if (await db.prepare('SELECT id FROM pk_credentials WHERE id = ?').bind(credId).first()) throw new PkError(409, 'already_registered', '이미 등록된 패스키예요');
      let userId = ch.user_id;
      if (!userId) {
        try {
          const ins = await db.prepare('INSERT INTO pk_users (username, user_handle, created_at) VALUES (?,?,?)').bind(ch.username, ch.user_handle, iso(now())).run();
          userId = ins.meta.last_row_id;
        } catch (e) { throw new PkError(409, 'username_taken', '이미 있는 아이디예요'); }
        await db.batch(DEFAULT_NOTES(ch.username).map(([t, b]) => db.prepare('INSERT INTO pk_notes (user_id, title, body, created_at) VALUES (?,?,?,?)').bind(userId, t, b, iso(now()))));
      }
      const transports = Array.isArray(r.transports) ? r.transports.filter((x) => typeof x === 'string').join(',').slice(0, 60) : '';
      await db.prepare('INSERT INTO pk_credentials (id, user_id, public_key_jwk, alg, sign_count, label, transports, backed_up, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(credId, userId, JSON.stringify(jwk), alg, ad.signCount, ch.label, transports, ad.bs ? 1 : 0, iso(now())).run();
      const out = { registered: true, username: ch.username, passkey: { id: credId, label: ch.label, alg, transports, backed_up: ad.bs, stored_public_key: jwk } };
      if (!user) { const s = await createSession(db, userId); out.token = s.token; out.expires_at = s.expires_at; }
      return json(out, 201);
    }
    /* 등록 취소: 발급했던 챌린지를 지움 (서버에 남는 것 없음) */
    if (path === '/challenge/cancel' && method === 'POST') {
      if (typeof body.challenge === 'string') await db.prepare('DELETE FROM pk_challenges WHERE challenge = ?').bind(body.challenge).run();
      return json({ cancelled: true });
    }
    /* 로그인 1단계: 매번 새 챌린지 */
    if (path === '/login/options' && method === 'POST') {
      const ch = await newChallenge(db, 'login');
      return json({ challenge: ch.challenge, challenge_expires_at: ch.expires_at, rpId: c.rpId, timeout: CHALLENGE_MIN * 60000, userVerification: 'preferred', allowCredentials: [] });
    }
    /* 로그인 2단계: 저장된 공개키로 서명 검증 */
    if (path === '/login/verify' && method === 'POST') {
      const cred = body.credential || {};
      const r = cred.response || {};
      const clientDataJSON = b64u.dec(r.clientDataJSON);
      const cd = checkClientData(clientDataJSON, 'webauthn.get', env);
      await takeChallenge(db, cd.challenge, 'login'); // 여기서 챌린지가 지워짐 → 재사용 불가
      const row = await db.prepare('SELECT * FROM pk_credentials WHERE id = ?').bind(String(cred.id || '')).first();
      if (!row) throw new PkError(401, 'unknown_passkey', '등록되지 않았거나 삭제된 패스키예요');
      const authData = b64u.dec(r.authenticatorData);
      const ad = parseAuthData(authData);
      if (!eq(ad.rpIdHash, await sha256(c.rpId))) throw new PkError(401, 'bad_rp', '다른 사이트용 패스키예요');
      if (!ad.up) throw new PkError(401, 'no_user_presence', '사용자 확인이 없었어요');
      const signed = new Uint8Array([...authData, ...(await sha256(clientDataJSON))]);
      const ok = await verifySignature(row.alg, JSON.parse(row.public_key_jwk), b64u.dec(r.signature), signed);
      if (!ok) throw new PkError(401, 'bad_signature', '서명 확인에 실패했어요');
      if (r.userHandle) {
        const u = await db.prepare('SELECT user_handle FROM pk_users WHERE id = ?').bind(row.user_id).first();
        if (u.user_handle !== r.userHandle) throw new PkError(401, 'user_mismatch', '패스키 주인이 맞지 않아요');
      }
      if (ad.signCount !== 0 || row.sign_count !== 0) {
        if (ad.signCount <= row.sign_count) throw new PkError(401, 'counter', '복제된 패스키로 의심돼요');
      }
      await db.prepare('UPDATE pk_credentials SET sign_count = ?, last_used_at = ? WHERE id = ?').bind(ad.signCount, iso(now()), row.id).run();
      const s = await createSession(db, row.user_id);
      const u = await db.prepare('SELECT username FROM pk_users WHERE id = ?').bind(row.user_id).first();
      return json({ logged_in: true, username: u.username, passkey_label: row.label, token: s.token, expires_at: s.expires_at });
    }

    /* [접근 제어] 여기부터는 패스키로 로그인한 사람만 (토큰 없거나 만료·로그아웃이면 401) */
    if (!user) throw new PkError(401, 'unauthorized', '패스키로 로그인해야 볼 수 있어요');

    if (path === '/me' && method === 'GET') return json({ username: user.username });
    if (path === '/logout' && method === 'POST') {
      await db.prepare('DELETE FROM pk_sessions WHERE token_hash = ?').bind(user.token_hash).run();
      return json({ logged_out: true });
    }
    if (path === '/passkeys' && method === 'GET') {
      const { results } = await db.prepare('SELECT id, label, alg, transports, backed_up, created_at, last_used_at FROM pk_credentials WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
      return json(results);
    }
    if ((m = path.match(/^\/passkeys\/([A-Za-z0-9_-]{1,400})$/)) && method === 'DELETE') {
      // 내 패스키인지 먼저 확인 (남의 것이면 404)
      const row = await db.prepare('SELECT id FROM pk_credentials WHERE id = ? AND user_id = ?').bind(m[1], user.id).first();
      if (!row) throw new PkError(404, 'not_found', '내 패스키 중에 없어요');
      const n = (await db.prepare('SELECT COUNT(*) AS n FROM pk_credentials WHERE user_id = ?').bind(user.id).first()).n;
      if (n <= 1) throw new PkError(409, 'last_passkey', '마지막 패스키는 지울 수 없어요. 새 패스키를 먼저 추가해 주세요');
      await db.prepare('DELETE FROM pk_credentials WHERE id = ? AND user_id = ?').bind(m[1], user.id).run();
      return json({ deleted: m[1] });
    }
    if (path === '/private' && method === 'GET') {
      // 주소에 ?user= 같은 걸 붙여도 무시하고 로그인한 사람(user.id) 것만
      const { results } = await db.prepare('SELECT id, title, body, created_at FROM pk_notes WHERE user_id = ? ORDER BY id').bind(user.id).all();
      return json({ owner: user.username, notes: results });
    }
    if (path === '/private' && method === 'POST') {
      const title = String(body.title || '').trim().slice(0, 60), text = String(body.body || '').trim().slice(0, 1000);
      if (!title || !text) throw new PkError(400, 'bad_note', '제목과 내용을 써 주세요');
      const ins = await db.prepare('INSERT INTO pk_notes (user_id, title, body, created_at) VALUES (?,?,?,?)').bind(user.id, title, text, iso(now())).run();
      return json({ id: ins.meta.last_row_id, title, body: text }, 201);
    }
    if ((m = path.match(/^\/private\/(\d+)$/))) {
      const row = await db.prepare('SELECT * FROM pk_notes WHERE id = ? AND user_id = ?').bind(Number(m[1]), user.id).first();
      if (!row) throw new PkError(404, 'not_found', '내 비공개 자료 중에 없어요');
      if (method === 'GET') return json(row);
      if (method === 'DELETE') { await db.prepare('DELETE FROM pk_notes WHERE id = ? AND user_id = ?').bind(row.id, user.id).run(); return json({ deleted: row.id }); }
    }
    throw new PkError(404, 'not_found', '없는 주소예요');
  } catch (e) {
    if (e instanceof PkError) return json({ error: e.code, message: e.message }, e.status);
    console.error('[pk] server error', e && e.message);
    return json({ error: 'server_error', message: '서버에서 문제가 생겼어요' }, 500);
  }
}
