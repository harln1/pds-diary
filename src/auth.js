// 회원 인증 (7번 과제)
// - 비밀번호: Web Crypto 표준 PBKDF2-SHA256, 반복 100,000회, 계정마다 16바이트 무작위 솔트
// - 로그인 유지: 서버 세션. 무작위 32바이트 값을 HttpOnly 쿠키로 주고, DB에는 그 값의 SHA-256만 저장
// - 세션 값은 순수 난수라서 서명용 비밀키가 필요 없음 → 숨겨야 할 서버 비밀키가 없음
export const SESSION_COOKIE = 'pds_sid';
export const SESSION_DAYS = 7;
const ITER = 100000; // Cloudflare Workers에서 PBKDF2가 허용하는 최대 반복 횟수
const enc = new TextEncoder();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, ITER);
  return 'pbkdf2_sha256$' + ITER + '$' + b64(salt) + '$' + b64(hash);
}
export async function verifyPassword(password, stored) {
  const [alg, iter, salt, hash] = String(stored).split('$');
  if (alg !== 'pbkdf2_sha256' || !salt || !hash) return false;
  const got = new Uint8Array(await pbkdf2(password, fromB64(salt), Number(iter)));
  const want = fromB64(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i]; // 끝까지 비교해서 시간 차이로 정답을 짐작 못 하게
  return diff === 0;
}
// 없는 아이디로 로그인해도 같은 계산을 하도록 쓰는 가짜 저장값 (안내 문구·걸리는 시간을 똑같이)
export const DUMMY_HASH = 'pbkdf2_sha256$' + ITER + '$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

export const sha256 = async (s) => b64url(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
export function sessionCookie(token, maxAgeSec) {
  return SESSION_COOKIE + '=' + token + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAgeSec;
}

export async function createSession(db, userId) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86400e3);
  await db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256(token), userId, now.toISOString(), expires.toISOString()).run();
  return { token, expires_at: expires.toISOString() };
}

// 쿠키의 세션 값으로 로그인한 사람 찾기. 쿠키가 없거나, DB에서 지워졌거나(로그아웃·비밀번호 변경), 만료됐으면 null
export async function currentUser(db, request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  const th = await sha256(token);
  const row = await db.prepare('SELECT s.expires_at, u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(th).first();
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(th).run();
    return null;
  }
  return { id: row.id, username: row.username, token_hash: th, expires_at: row.expires_at };
}

export const usernameOk = (u) => typeof u === 'string' && /^[a-z0-9_]{3,20}$/.test(u);
export const passwordOk = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 72;
