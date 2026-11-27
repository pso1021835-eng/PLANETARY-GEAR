// T10 1페이지 리포트 · 제원표 · 2D 도면 정합 브라우저 E2E (스냅샷 ↔ 리포트 100% 대조)
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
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
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));

    // 1) 설계 DB에서 Rev 1 저장 및 확정 잠금
    await page.goto(base + '/#db');
    await page.waitForFunction(() => window.PGDApp && window.PGDStorage && window.PGDReport, null, { timeout: 30000 });
    await page.click('#dbSave2');
    await page.waitForSelector('[data-dblock]');
    await page.click('[data-dblock]');
    await page.waitForFunction(() => (document.querySelector('table.dbt')?.textContent || '').includes('잠금 해제'));

    // 2) 파일 메뉴 → 1페이지 리포트 열기
    await page.click('#bMore');
    await page.click('#bReport');
    await page.waitForSelector('#reportRoot');

    // 3) 확정본(PGDApp.state) ↔ 리포트 DOM 수치 100% 일치 대조
    const check = await page.evaluate(() => {
      const { D, R } = PGDApp.state();
      const txt = sel => (document.querySelector(sel)?.textContent || '').trim();
      const gearRowCount = document.querySelectorAll('[data-rep-gear]').length;
      const drawSvgCount = document.querySelectorAll('[data-rep-draw] svg').length;
      return {
        liveRatio: R.ratio.toFixed(3) + ' : 1',
        domRatio: txt('[data-rep-ratio]'),
        liveCap: R.reducerCap.toFixed(2),
        domCap: txt('[data-rep-cap]'),
        liveReq: D.req.Trated.toFixed(1),
        domReq: txt('[data-rep-req]'),
        liveGov: R.reducerGov,
        domGov: txt('[data-rep-gov]'),
        lockText: txt('[data-rep-lock]'),
        verText: txt('[data-rep-ver]'),
        drawChk: txt('[data-rep-drawchk]'),
        gearRowCount,
        expectedGears: R.ctx.stages.length * 3,
        drawSvgCount,
      };
    });
    assert.equal(check.domRatio, check.liveRatio, '감속비 100% 일치');
    assert.equal(check.domCap, check.liveCap, '허용 토크 100% 일치');
    assert.equal(check.domReq, check.liveReq, '요구 정격 토크 100% 일치');
    assert.equal(check.domGov, check.liveGov, '지배 부품 100% 일치');
    assert.match(check.lockText, /Rev 1 · 확정 잠금/, '개정·확정 잠금 배지 일치');
    assert.match(check.verText, /ISO 6336:2019/, '계산 버전 표시');
    assert.match(check.drawChk, /일치/, '2D 도면↔제원표 정합 일치');
    assert.equal(check.gearRowCount, check.expectedGears, '기어 제원표 행 수 일치');
    assert.ok(check.drawSvgCount >= 3, '2D 부품 SVG 도면 렌더링 확인');

    // 4) 독립 리포트 HTML 다운로드 동작 확인
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#repHtmlDl')]);
    const htmlStr = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(htmlStr.includes('<!DOCTYPE html>') && htmlStr.includes(check.liveRatio) && htmlStr.includes('<svg'));

    // 선택적 스크린샷 저장 (PGD_REPORT_SHOT 설정 시)
    if (process.env.PGD_REPORT_SHOT) {
      await page.screenshot({ path: process.env.PGD_REPORT_SHOT, fullPage: true });
    }

    await ctx.close();
    assert.equal(errors.length, 0, `pageerror 발생: ${errors.join(' | ')}`);
    console.log('report-browser: PASS (100% snapshot-to-DOM match, Rev 1 locked, 2D drawing sync, HTML export, errors=0)');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
