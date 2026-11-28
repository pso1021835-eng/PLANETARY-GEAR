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
    await page.evaluate(() => {
      const D = structuredClone(window.PGDApp.state().D);
      Object.assign(D.req, { Trated: 20, Tpeak: 40, Temerg: 60 });
      localStorage.setItem('pgd-design-v1', JSON.stringify(D));
    });
    await page.reload();
    await page.click('#dbSave2');
    await page.waitForSelector('[data-dblock]');
    await page.evaluate(() => { window.PGD_ALLOW_HOLD_LOCK = true; });   // 잠금본 불변성 검증용 (확정 관문은 storage-browser에서 검증)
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
    assert.match(await page.textContent('[data-rep-torques]'), /피크 40\.0 · 비상 60\.0 N·m/);
    assert.match(await page.textContent('[data-rep-design-method]'), /모듈 [123]순위.*(?:무전위|전위 적용).*Kγ.*Kv.*AGMA 6123-C16/);
    assert.match(await page.textContent('[data-rep-bearing-m0]'), /기울임 M0 참고/);
    assert.equal((await page.locator('[data-rep-v="gear-emergency-root"] td').nth(2).textContent()).trim(), '1.20'); // 비상 치근 SF ≥ 1.2 (사용자 Q3)
    assert.equal((await page.locator('[data-rep-v="out-bearing-rated-fs"] td').nth(2).textContent()).trim(), '3.00');
    assert.equal((await page.locator('[data-rep-v="out-bearing-emergency-fs"] td').nth(2).textContent()).trim(), '1.00');
    assert.doesNotMatch(await page.textContent('.rep-page1'), /한계\(베어링\)/);
    assert.equal(check.gearRowCount, check.expectedGears, '기어 제원표 행 수 일치');
    assert.ok(check.drawSvgCount >= 3, '2D 부품 SVG 도면 렌더링 확인');

    // 4) R-T10 차단 1 검증: 확정 잠금(Rev 1) 후 편집 중(미저장) 값 변경해도 리포트는 확정본 수치 유지 + 안내 표시
    const lockedReqVal = check.liveReq;
    await page.evaluate(() => {
      const { D } = PGDApp.state();
      D.req.Trated = 99.5;
      PGDApp.go('report');
    });
    await page.waitForSelector('[data-rep-draft-note]');
    const afterEditReq = (await page.textContent('[data-rep-req]')).trim();
    assert.equal(afterEditReq, lockedReqVal, '미저장 편집(99.5)이 확정 잠금본 리포트에 혼용되지 않음');

    // 5) R-T10 차단 2 검증: A4 인쇄 시 요약(rep-head + rep-page1) 1페이지 이내 + 제원표/도면 다음 장 분리
    await page.emulateMedia({ media: 'print' });
    const printLayout = await page.evaluate(() => {
      const head = document.querySelector('.rep-head').getBoundingClientRect();
      const p1 = document.querySelector('.rep-page1').getBoundingClientRect();
      const p2 = document.querySelector('.rep-page2').getBoundingClientRect();
      const a4PrintablePx = Math.floor((297 - 16) * 96 / 25.4); // A4 297mm - 16mm margins ≈ 1062px
      return {
        page1Height: Math.round(p1.bottom - head.top),
        a4PrintablePx,
        p1BreakAfter: getComputedStyle(document.querySelector('.rep-page1')).breakAfter,
        p2BreakBefore: getComputedStyle(document.querySelector('.rep-page2')).breakBefore,
        assumpCount: document.querySelectorAll('.rep-assump-item').length,
        hasHold: !!document.querySelector('.rep-hold, .rep-pass'),
      };
    });
    assert.ok(printLayout.page1Height <= printLayout.a4PrintablePx, `A4 요약 1장 초과: ${printLayout.page1Height}px > ${printLayout.a4PrintablePx}px`);
    assert.ok(printLayout.assumpCount > 0 && printLayout.hasHold, '1페이지 내 보류사유·가정값 유지');
    await page.emulateMedia({ media: 'screen' });

    // 6) 독립 리포트 HTML 다운로드 + 독립 HTML A4 1페이지 검증
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#repHtmlDl')]);
    const htmlStr = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(htmlStr.includes('<!DOCTYPE html>') && htmlStr.includes(check.liveRatio) && htmlStr.includes('<svg'));
    assert.match(htmlStr, /역구동 · 외부 충격/);
    assert.match(htmlStr, /치 파손 한계 토크/);

    const p2 = await ctx.newPage();
    await p2.setContent(htmlStr, { waitUntil: 'load' });
    await p2.emulateMedia({ media: 'print' });
    const standaloneH = await p2.evaluate(() => {
      const head = document.querySelector('.rep-head').getBoundingClientRect();
      const p1 = document.querySelector('.rep-page1').getBoundingClientRect();
      return Math.round(p1.bottom - head.top);
    });
    assert.ok(standaloneH <= printLayout.a4PrintablePx, `독립 HTML A4 요약 1장 초과: ${standaloneH}px > ${printLayout.a4PrintablePx}px`);
    await p2.close();

    // 선택적 스크린샷 저장 (PGD_REPORT_SHOT 설정 시)
    if (process.env.PGD_REPORT_SHOT) {
      await page.screenshot({ path: process.env.PGD_REPORT_SHOT, fullPage: true });
    }

    await page.locator('#bExpert').check();
    await page.click('#bMore');
    await page.click('#bBackdrive');
    await page.locator('#backdriveResult').waitFor();
    const shock = page.locator('[data-p="backdrive.torque"]');
    await shock.fill('25');
    await shock.press('Tab');
    await page.locator('#backdriveResult', { hasText: '출력축 충격 25.00 N·m' }).waitFor();
    await page.evaluate(() => PGDApp.go('report'));
    const locked = page.locator('[data-rep-backdrive]');
    await locked.waitFor();
    assert.doesNotMatch(await locked.textContent(), /출력축 충격 25\.00 N·m/, '잠금본 리포트에 편집 충격값 혼용 금지');

    await ctx.close();
    assert.equal(errors.length, 0, `pageerror 발생: ${errors.join(' | ')}`);
    console.log(`report-browser: PASS (locked-immutable, A4 1-page ${printLayout.page1Height}px/${standaloneH}px <= ${printLayout.a4PrintablePx}px, 2D sync, HTML export, errors=0)`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
