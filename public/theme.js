// 저장해 둔 다크 모드를 화면이 그려지기 전에 적용 (CSP 때문에 인라인 대신 파일로 둠)
try { if (localStorage.getItem('pds-theme') === 'dark') document.documentElement.classList.add('dark'); } catch (e) {}
