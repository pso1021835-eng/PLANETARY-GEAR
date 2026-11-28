// T13 시안 A 간소화 첫 화면 흐름 + 전문가 모드(설계 지도 포함) + 용어 통일 브라우저 E2E
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const http = require('node:http');
const fsp = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const STATIC = /^(?:[\w-]+\.(?:html|js|css)|designs\/[\w-]+\.json|templates\/[^/]+\.xlsx|h2x-arm\/.+|vendor\/.+)$/;

function serve() {
  const server = http.createServer(async (req, res) => {
    const file = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1)) || 'index.html';
    if (!STATIC.test(file) || file.includes('..')) { res.writeHead(404).end(); return; }
    try {
      const body = await fsp.readFile(path.join(root, file));
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2' };
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port;
  const executable = process.env.PGD_TEST_CHROME;
  const browser = await chromium.launch({
    ...(executable ? { executablePath: executable } : { channel: 'chrome' }),
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const errors = [];
  const three = process.env.PGD_TEST_THREE || path.join(root, 'vendor', 'three', 'three.min.js');
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));

    // 1) 기본 진입 = 시안 A (#design), 상단 탭 3개, 전문가 모드 OFF
    await page.goto(base + '/');
    await page.waitForFunction(() => window.PGDApp && window.PGDSimpleUI, null, { timeout: 20000 });
    const initTabs = await page.$$eval('#tabs button', bs => bs.map(b => b.textContent.trim()));
    assert.deepEqual(initTabs, ['설계', '결과 · 리포트', '내 설계'], '기본 상단 메뉴 3개');

    // 2) 자동 추천 3안 카드 생성 및 3D 캔버스 확인
    await page.waitForSelector('[data-sp-pick="2"]', { timeout: 25000 });
    await page.waitForSelector('#spViewer canvas', { timeout: 15000 });

    // 3) 카드 2 클릭 → 카드 여유율 === 요약 여유율(설계 요구 정격 = max(의뢰, 한계/3) 대비 통일) & 한계(베어링) 별도 표기 확인
    await page.click('[data-sp-pick="1"]');
    const check = await page.evaluate(() => ({
      cardMargin: (document.querySelector('[data-sp-card-margin="1"]')?.textContent || '').trim(),
      cardReq: (document.querySelector('[data-sp-card-req="1"]')?.textContent || '').trim(),
      sumMargin: (document.querySelector('[data-sp-sum-margin]')?.textContent || '').trim(),
      sumReq: (document.querySelector('[data-sp-sum-req]')?.textContent || '').trim(),
      blim: (document.querySelector('[data-sp-sum-blim]')?.textContent || '').trim(),
      chip: (document.querySelector('#vchip')?.textContent || '').trim(),
    }));
    assert.equal(check.cardMargin, check.sumMargin, '카드와 요약 여유율 통일');
    assert.match(check.blim, /N·m/, '한계(베어링) 별도 표기');
    assert.match(check.chip, /허용 정격.*요구 정격/, '상단 칩 용어 통일');
    // 사용자 규칙: 한계 88.8 → 한계/3 = 29.6 > 의뢰 20.0 → 요구 정격 29.6, 의뢰 20.0 보조 표기
    const blVal = parseFloat(check.blim);
    const reqExpected = Math.max(20, blVal / 3).toFixed(1);
    assert.equal(check.cardReq, `${reqExpected} N·m`, `카드 요구 정격 = max(의뢰, 한계/3) = ${reqExpected}`);
    assert.ok(check.sumReq.includes(`/ ${reqExpected} N·m`), `요약 요구 정격 ${reqExpected} 일치: ${check.sumReq}`);
    assert.ok(check.chip.includes(`요구 정격 ${reqExpected} N·m`), `상단 칩 요구 정격 ${reqExpected} 일치: ${check.chip}`);
    if (blVal / 3 > 20.05) assert.ok(check.chip.includes('의뢰 20.0'), `상단 칩 의뢰 보조 표기: ${check.chip}`);

    // 4) [내 설계에 저장] → [1페이지 리포트 보기]
    await page.click('#spSave');
    await page.waitForSelector('#spMsg');
    assert.match(await page.textContent('#spMsg'), /저장 완료/);
    await page.click('#spReport');
    await page.waitForSelector('#reportRoot');

    // 5) 전문가 모드 ON → 기존 상세 화면(설계 지도 포함) 복원 및 설계 지도 진입 확인
    await page.click('#bExpert');
    const expTabs = await page.$$eval('#tabs button', bs => bs.map(b => b.textContent.trim()));
    assert.ok(expTabs.includes('설계 지도') && expTabs.includes('3D · 종합판정'), '전문가 모드 상세 메뉴 복원');
    await page.click('#tabs button[data-v="map"]');
    await page.waitForSelector('#mapHost svg', { timeout: 15000 });

    // 선택적 스크린샷 저장
    if (process.env.PGD_T13_SHOT) {
      await page.click('#bExpert'); // 기본 모드 복귀 → #design
      await page.waitForSelector('#spViewer canvas', { timeout: 15000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: process.env.PGD_T13_SHOT, fullPage: true });
    }

    await ctx.close();
    assert.equal(errors.length, 0, `오류 발생: ${errors.join(' | ')}`);
    console.log('simple-flow-browser: PASS (3 tabs, 5-in->3-cards->3D->save->report, unified margin, expert mode+map, errors=0)');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
