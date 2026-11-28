// D009 추천 알고리즘 v2 브라우저 E2E 회귀 테스트 (#recDlg 열기 · v2 계산 · 배너/표 검증 · 적용 · v1 호환)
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
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    const three = process.env.PGD_TEST_THREE || require.resolve('three/build/three.min.js');
    await page.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));

    await page.goto(base + '/#overview');
    await page.waitForFunction(() => window.PGDApp && window.PGDRecommendV2, null, { timeout: 30000 });

    // 1) v2 기본 모드 실행
    await page.click('#bMore');
    await page.click('#bRecommend');
    await page.waitForSelector('#recDlg[open]');
    assert.equal(await page.$eval('#rEngine', el => el.value), 'v2');

    await page.fill('#rOD', '90');
    await page.fill('#rH', '55');
    await page.fill('#rRatio', '16');
    await page.fill('#rMods', '0.5, 0.6, 0.8');
    const cancelMs = await page.evaluate(() => new Promise((resolve, reject) => {
      const out = document.querySelector('#recOut');
      let started;
      const observer = new MutationObserver(() => {
        if (started === undefined && /정밀 계산·장착 검증… [1-9]/.test(out.textContent)) {
          started = performance.now();
          setTimeout(() => document.querySelector('#recCancel').click(), 0);
        }
        if (out.textContent.includes('추천 계산을 취소했습니다.')) {
          observer.disconnect();
          clearTimeout(deadline);
          resolve(performance.now() - started);
        }
      });
      const deadline = setTimeout(() => {
        observer.disconnect();
        reject(new Error('정밀 계산 중 추천 취소 확인 실패'));
      }, 10000);
      observer.observe(out, { childList: true });
      document.querySelector('#recGo').click();
    }));
    assert.ok(cancelMs < 50, `정밀 계산 중 타이머 취소 <50ms, 실제 ${cancelMs.toFixed(1)}ms`);

    await page.click('#recGo');
    await page.waitForSelector('#recOut table', { timeout: 30000 });

    const outTxt = await page.$eval('#recOut', el => el.textContent);
    assert.match(outTxt, /출력 베어링:/);
    assert.match(outTxt, /모듈 [1-3]순위/);
    const rows = await page.$$eval('#recOut > .scroll > table tr', rows => rows
      .filter(row => row.querySelector('[data-rec]'))
      .map(row => ({
        bearing: row.cells[7].textContent,
        limit: row.cells[6].querySelector('em')?.title
      })));
    const rowCount = rows.length;
    assert.ok(rowCount >= 3, `최소 3안 기대, 실제 ${rowCount}안`);
    for (const { bearing, limit } of rows) {
      assert.match(bearing, /(?:THK|IKO) .+M0 참고.+피크.+비상.+Km /);
      assert.match(bearing, /치 파손 한계 토크 [\d.]+ N·m \(비상 토크 대비 [\d.]+배\)/);
      assert.match(bearing, /비상 치근 SF [\d.]+/);
      assert.match(limit, /정격 기준 [\d.]+ N·m/);
    }

    // 2) 1안 적용 후 다이얼로그 닫힘 & 설계명 갱신
    await page.click('#recOut [data-rec="0"]');
    const isOpen = await page.$eval('#recDlg', el => el.open);
    assert.equal(isOpen, false);
    const dname = await page.$eval('#dname', el => el.value);
    assert.match(dname, /추천v2/);

    // 3) 기존 v1 모드 호환 확인
    await page.click('#bMore');
    await page.click('#bRecommend');
    await page.waitForSelector('#recDlg[open]');
    await page.selectOption('#rEngine', 'v1');
    await page.fill('#rOD', '90');
    await page.fill('#rH', '55');
    await page.fill('#rRatio', '9');
    await page.fill('#rRatioTol', '0');
    await page.fill('#rMods', '0.6');
    await page.click('#recGo');
    await page.waitForSelector('#recOut table', { timeout: 30000 });

    assert.equal(errors.length, 0, `pageerror 발생: ${errors.join(' | ')}`);
    console.log(`recommend-v2-browser: PASS (cancel=${cancelMs.toFixed(1)}ms, v2 rows=${rowCount}, applied="${dname}", v1 compat ok, errors=0)`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
