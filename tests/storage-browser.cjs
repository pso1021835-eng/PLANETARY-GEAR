// T9 저장·불러오기 브라우저 E2E 회귀 테스트
// IndexedDB 영속성 · 확정 잠금 · 편집 시 새 개정(Rev 2) · 비교표 · 백업 파일 → 새 브라우저 무손실 복원 · 저장 실패 즉시 알림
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
  const three = process.env.PGD_TEST_THREE || require.resolve('three/build/three.min.js');
  try {
    // --- Browser Context 1: 저장 → 새로고침 영속 → 확정 잠금 → 수정 저장(Rev 2) → 비교표 → 백업 파일 내려받기 → 실패 알림
    const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = await ctx1.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));

    await page.goto(base + '/#db');
    await page.waitForFunction(() => window.PGDApp && window.PGDStorage, null, { timeout: 30000 });
    await page.waitForSelector('#dbSave2');

    // 1) Rev 1 저장 후 새로고침 → IndexedDB에서 복원 확인
    await page.fill('#dname', '로봇관절 A안');
    await page.dispatchEvent('#dname', 'change');
    await page.click('#dbSave2');
    await page.waitForSelector('#dbMsg');
    assert.match(await page.textContent('#dbMsg'), /Rev 1/);

    await page.reload();
    await page.waitForSelector('table.dbt');
    await page.waitForFunction(() => (document.querySelector('table.dbt')?.textContent || '').includes('로봇관절 A안'));

    // 2-0) 확정 관문 (D007): 보류(미달) 설계는 잠금이 막히고 사유가 표시됨
    await page.click('[data-dblock]');
    await page.waitForFunction(() => document.body.textContent.includes('확정 불가'), null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.PGDStorage.list()[0].locked), false, '보류 설계 잠금 차단');
    // 2) 확정 잠금 동작 자체 검증 (테스트 전용 스위치) → 삭제 버튼 비활성화 확인
    await page.evaluate(() => { window.PGD_ALLOW_HOLD_LOCK = true; });
    await page.click('[data-dblock]');
    await page.waitForFunction(() => (document.querySelector('table.dbt')?.textContent || '').includes('잠금 해제'));
    const delDisabled = await page.$eval('[data-dbx]', el => el.disabled);
    assert.equal(delDisabled, true, '확정 잠금 시 삭제 버튼 비활성');

    // 3) 확정 잠금본 불러오기 → 수정 후 저장 → Rev 2 자동 생성 (Rev 1 잠금 유지)
    await page.click('[data-dbo^="id:"]');
    await page.waitForFunction(() => PGDApp.view() === 'overview');
    await page.fill('#dname', '로봇관절 A안 (경량화)');
    await page.dispatchEvent('#dname', 'change');
    await page.evaluate(() => PGDApp.go('db'));
    await page.waitForSelector('#dbSave2');
    await page.click('#dbSave2');
    await page.waitForFunction(() => (document.querySelector('table.dbt')?.textContent || '').includes('Rev 2'));
    const tblTxt = await page.textContent('table.dbt');
    assert.match(tblTxt, /Rev 1 · 확정 잠금/);
    assert.match(tblTxt, /Rev 2/);

    // 4) 2건 선택 → 나란히 비교표 표시 확인
    await page.locator('[data-dbcmp]').nth(0).click();
    await page.waitForFunction(() => (document.querySelector('#main')?.textContent || '').includes('비교 선택 1/3'));
    await page.locator('[data-dbcmp]').nth(1).click();
    await page.waitForFunction(() => (document.querySelector('#main')?.textContent || '').includes('선택 설계 비교 (2건)'));

    // 5) 백업 파일(.json) 다운로드
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dbDl')]);
    const backupPath = await dl.path();
    const backupBuf = fs.readFileSync(backupPath);
    const backupObj = JSON.parse(backupBuf.toString('utf8'));
    assert.equal(backupObj.schema, 'pgd-backup/1');
    assert.equal(backupObj.count, 2);

    // 6) 저장 실패 주입 → 즉시 알림 배너(#saveBanner) 표시 확인
    await page.evaluate(() => PGDStorage._injectFailure('테스트 저장 공간 부족'));
    await page.click('#dbSave2');
    await page.waitForFunction(() => !document.querySelector('#saveBanner').hidden);
    assert.match(await page.textContent('#saveBannerMsg'), /테스트 저장 공간 부족/);
    await page.evaluate(() => PGDStorage._injectFailure(null));
    await ctx1.close();

    // --- Browser Context 2 (완전 빈 새 브라우저): 백업 파일 무손실 복원 확인
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page2 = await ctx2.newPage();
    page2.on('pageerror', e => errors.push(e.message));
    await page2.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));

    await page2.goto(base + '/#db');
    await page2.waitForSelector('#dbUpBtn');
    assert.equal(await page2.evaluate(() => PGDStorage.list().length), 0, '새 브라우저는 0건 시작');

    await page2.setInputFiles('#dbUpFile', { name: 'backup.json', mimeType: 'application/json', buffer: backupBuf });
    await page2.waitForFunction(() => (document.querySelector('#dbMsg')?.textContent || '').includes('백업 복원 완료'));
    const restoredCount = await page2.evaluate(() => PGDStorage.list().length);
    assert.equal(restoredCount, 2, '새 브라우저 2건 무손실 복원');
    const txt2 = await page2.textContent('table.dbt');
    assert.match(txt2, /로봇관절 A안/);
    assert.match(txt2, /Rev 1 · 확정 잠금/);
    assert.match(txt2, /Rev 2/);

    // 새 브라우저 새로고침 후에도 IndexedDB 유지 확인
    await page2.reload();
    await page2.waitForFunction(() => (document.querySelector('table.dbt')?.textContent || '').includes('Rev 1 · 확정 잠금'));
    await ctx2.close();

    assert.equal(errors.length, 0, `pageerror 발생: ${errors.join(' | ')}`);
    console.log('storage-browser: PASS (IDB persist, lock, Rev 2, compare, fresh-browser lossless restore, error banner, errors=0)');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
