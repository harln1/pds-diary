// Cloudflare Worker 입구: /api/* 는 D1 데이터베이스, 나머지는 public/ 화면 파일
import { handleApi } from './api.js';
import { handlePasskey } from './passkey.js';

const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY'
};

function withHeaders(res, extra = {}) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SECURITY, ...extra })) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/pk/')) {
      // 8번: 자기소개 페이지(harln1.github.io)의 패스키 비공개 영역 서버
      const res = await handlePasskey(request, env.DB, env);
      return withHeaders(res, { 'cache-control': 'no-store' });
    }
    if (url.pathname.startsWith('/api/')) {
      const res = await handleApi(request, env.DB, { env });
      return withHeaders(res, { 'cache-control': 'no-store' });
    }
    const res = await env.ASSETS.fetch(request);
    return withHeaders(res);
  }
};
