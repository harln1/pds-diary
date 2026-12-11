# Plan-Do-See 다이어리

계획(Plan) → 실행(Do) → 회고(See)를 서버 DB에 기록하는 다이어리예요.
계획을 고쳐도 처음 계획이 남고, 실행 기록은 계획과 따로 저장되고, 회고 숫자는 누르면 근거 기록을 보여줘요.

> 지금은 로그인이 없어 링크를 아는 사람은 누구나 볼 수 있습니다. 남이 봐도 괜찮은 내용만 넣으세요

## 구조
- `src/` — Cloudflare Worker (API) · `schema.js` 테이블, `api.js` 기능, `index.js` 진입점
- `public/` — 화면 (HTML/CSS/JS, 사용자 글은 textContent로만 표시)
- `contracts/pds-schema-v2.json` — 데이터 계약 (테이블, 날짜·시간 규칙, 회고 집계 규칙)
- `tests/` — 자동 검사 (Node 내장 SQLite로 D1 흉내)

## 로컬 검사
```bash
npm test          # API 검사 21개
npm run dev       # http://localhost:8787 에서 화면 확인
```

## 배포
Cloudflare Workers + D1. 대시보드에서 GitHub 저장소를 연결해 배포하고, 저장소에는 API 토큰이나 비밀키를 두지 않아요.
