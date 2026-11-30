// T34 1단 사전계산 기어 DB 보기 창 브라우저 E2E (엑셀형 정렬 · 열별 분류 팝업 · 페이지 나눔 · 가정값 · CSV)
'use strict';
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
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.woff2': 'font/woff2',
      };
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  const server = await serve();
  const port = server.address().port;
  const executable = process.env.PLAYWRIGHT_CHROME || process.env.CHROME_PATH;
  const browser = await chromium.launch({
    ...(executable ? { executablePath: executable } : { channel: 'chrome' }),
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#bMore');

    // 1) [파일] 메뉴의 "기어 DB"로 별도 창 열기 (상단 줄 넘침 방지로 메뉴에 둠)
    await page.click('#bMore');
    await page.click('#bStageDbMenu');
    await page.waitForSelector('#stageDbDlg[open]');
    await page.waitForFunction(() => window.PGDStageDBView?.state()?.loaded === true, null, { timeout: 15000 });
    assert.equal(await page.isVisible('#sdbPop'), false, '필터 팝업은 열기 전 숨김 (제목 가림 방지)');

    const init = await page.evaluate(() => ({
      st: window.PGDStageDBView.state(),
      basis: document.querySelector('[data-sdb-basis]')?.textContent?.trim() || '',
      count: document.querySelector('[data-sdb-count]')?.textContent?.trim() || '',
      rowsOnPage: document.querySelectorAll('#sdbTbody tr').length,
      headers: [...document.querySelectorAll('#sdbThead th .sdb-sort')].map(el => el.textContent.trim()),
    }));

    assert.ok(init.st.total > 500, `DB 전체 행 수 > 500: ${init.st.total}`);
    assert.equal(init.st.filtered, init.st.total, '초기 필터 없음: 전체 행 표시');
    assert.equal(init.rowsOnPage, Math.min(100, init.st.total), '페이지 나눔 기본 100행 렌더');
    assert.ok(init.basis.includes('가정값') && init.basis.includes('ISO 6급') && init.basis.includes('20,000'), `표 위 가정값 표시: ${init.basis}`);
    assert.ok(init.headers.some(h => h.includes('단 감속비')) && init.headers.some(h => h.includes('유성 개수')) && init.headers.some(h => h.includes('최대 외경')), '쉬운 한글 열 이름');

    // 2) 열별 분류 팝업: 유성 개수 n=3만 선택 → 모든 표시 행 n=3 검증 (1페이지 + 2페이지)
    await page.click('[data-sdb-filter="n"]');
    await page.waitForSelector('#sdbPop:not([hidden])');
    await page.click('#sdbPop [data-sdb-none]');
    await page.check('#sdbPop input[data-sdb-val="3"]');
    await page.click('#sdbPop [data-sdb-pop-close]');
    assert.equal(await page.isVisible('#sdbPop'), false, '분류 팝업 닫기 버튼으로 실제로 닫힘 (사용자 보고)');

    const afterN3 = await page.evaluate(() => {
      const st = window.PGDStageDBView.state();
      const ns = [...document.querySelectorAll('#sdbTbody td[data-k="n"]')].map(td => Number(td.dataset.v));
      return { st, ns };
    });
    assert.ok(afterN3.st.filtered > 0 && afterN3.st.filtered < init.st.total, `n=3 필터 후 행 수 축소: ${afterN3.st.filtered}/${init.st.total}`);
    assert.ok(afterN3.ns.length > 0 && afterN3.ns.every(v => v === 3), `1페이지 모든 행 n=3: ${JSON.stringify([...new Set(afterN3.ns)])}`);

    if (afterN3.st.filtered > 100) {
      await page.click('[data-sdb-pg="next"]');
      const page2Ns = await page.$$eval('#sdbTbody td[data-k="n"]', tds => tds.map(td => Number(td.dataset.v)));
      assert.ok(page2Ns.length > 0 && page2Ns.every(v => v === 3), '2페이지 모든 행도 n=3');
    }

    // 3) 복합 분류: 최대 외경 범위 50~70 mm 추가 필터
    await page.click('[data-sdb-filter="OD"]');
    await page.waitForSelector('#sdbPop:not([hidden])');
    await page.click('#sdbPop [data-sdb-none]');
    await page.check('#sdbPop input[data-sdb-val="50-70"]');
    await page.click('#sdbPop [data-sdb-pop-close]');

    const afterOD = await page.evaluate(() => {
      const st = window.PGDStageDBView.state();
      const ns = [...document.querySelectorAll('#sdbTbody td[data-k="n"]')].map(td => Number(td.dataset.v));
      const ods = [...document.querySelectorAll('#sdbTbody td[data-k="OD"]')].map(td => Number(td.dataset.v));
      return { st, ns, ods };
    });
    assert.ok(afterOD.st.filtered > 0, `n=3 & OD 50~70 행 존재: ${afterOD.st.filtered}`);
    assert.ok(afterOD.ns.every(v => v === 3), '복합 필터 후에도 모든 행 n=3');
    assert.ok(afterOD.ods.every(v => v >= 50 && v < 70), `모든 행 50 ≤ OD < 70: min=${Math.min(...afterOD.ods)}, max=${Math.max(...afterOD.ods)}`);

    // 4) 열 머리 클릭 정렬: 허용 정격 오름차순 → 내림차순
    await page.click('[data-sdb-sort="Trated"]');
    const ascT = await page.$$eval('#sdbTbody td[data-k="Trated"]', tds => tds.map(td => Number(td.dataset.v)));
    for (let k = 1; k < ascT.length; k++) assert.ok(ascT[k] >= ascT[k - 1] - 1e-9, `오름차순 위반: ${ascT[k - 1]} > ${ascT[k]}`);
    await page.click('[data-sdb-sort="Trated"]');
    const descT = await page.$$eval('#sdbTbody td[data-k="Trated"]', tds => tds.map(td => Number(td.dataset.v)));
    for (let k = 1; k < descT.length; k++) assert.ok(descT[k] <= descT[k - 1] + 1e-9, `내림차순 위반: ${descT[k - 1]} < ${descT[k]}`);

    // 5) CSV 내보내기 형식 검증 (BOM + 한글 헤더 + 필터링된 전체 행 수)
    const csvCheck = await page.evaluate(() => {
      const csv = window.PGDStageDBView.toCSV();
      const lines = csv.split('\r\n');
      return { bom: csv.startsWith('\uFEFF'), head: lines[0], lineCount: lines.length, filtered: window.PGDStageDBView.state().filtered };
    });
    assert.ok(csvCheck.bom, 'CSV UTF-8 BOM 포함');
    assert.ok(csvCheck.head.includes('단 감속비') && csvCheck.head.includes('허용 정격'), `CSV 한글 헤더: ${csvCheck.head}`);
    assert.equal(csvCheck.lineCount, csvCheck.filtered + 1, 'CSV 행 수 = 필터 행 수 + 헤더 1');

    // 6) 필터 초기화 → 닫기 → 파일 메뉴에서 다시 열기
    await page.click('#sdbReset');
    const resetSt = await page.evaluate(() => window.PGDStageDBView.state());
    assert.equal(resetSt.filtered, init.st.total, '필터 초기화 후 전체 행 복원');
    await page.click('#sdbClose');
    assert.equal(await page.evaluate(() => document.getElementById('stageDbDlg').open), false, '닫기 확인');

    await page.click('#bMore');
    await page.click('#bStageDbMenu');
    await page.waitForSelector('#stageDbDlg[open]');
    assert.equal(await page.evaluate(() => document.getElementById('stageDbDlg').open), true, '파일 메뉴로 기어 DB 열기 확인');

    // 7) 개별 기어 보기: 단 조합을 기어로 분해 → 기어 하나를 골라 그 기어를 쓰는 조합만 보기 → 해제
    await page.click('#sdbViewGear');
    await page.waitForFunction(() => window.PGDStageDBView.state().view === 'gear');
    const gv = await page.evaluate(() => ({
      st: window.PGDStageDBView.state(),
      heads: [...document.querySelectorAll('#sdbThead th')].map(el => el.textContent.trim()),
      first: +document.querySelector('#sdbTbody td[data-k="nStage"]').dataset.v,
      kinds: [...document.querySelectorAll('#sdbTbody td[data-k="kind"]')].map(td => td.textContent),
      csvHead: window.PGDStageDBView.toCSV().split(String.fromCharCode(13, 10))[0],
    }));
    assert.ok(gv.st.total > 1000 && gv.st.gearStats.mismatch === 0, `개별 기어 수: ${gv.st.total}`);
    assert.ok(gv.heads.some(h => h.includes('이끝원 지름')) && gv.heads.some(h => h.includes('쓰는 단 조합')), '기어표 열 이름');
    assert.ok(gv.first > 1 && gv.kinds.every(k => /외치|내치/.test(k)), '기본 정렬 = 많이 쓰이는 기어부터');
    assert.ok(gv.csvHead.includes('전위계수') && gv.csvHead.includes('이끝 두께'), `기어표 CSV 헤더: ${gv.csvHead}`);
    await page.click('#sdbTbody [data-sdb-pick]');
    await page.waitForFunction(() => window.PGDStageDBView.state().view === 'stage');
    const picked = await page.evaluate(() => ({ st: window.PGDStageDBView.state(), chip: document.querySelector('[data-sdb-chip="gearPick"]')?.textContent || '' }));
    assert.equal(picked.st.filtered, gv.first, '선택 기어를 쓰는 단 조합 수 = 기어표의 사용 횟수');
    assert.match(picked.chip, /선택 기어/);
    await page.click('[data-sdb-unpick]');
    assert.equal((await page.evaluate(() => window.PGDStageDBView.state())).filtered, init.st.total, '기어 선택 해제 후 전체 복원');

    assert.equal(errors.length, 0, `브라우저 에러 없음: ${errors.join('; ')}`);
    console.log(`stage-db-browser: PASS (gears=${gv.st.total}, total=${init.st.total}, n3=${afterN3.st.filtered}, n3+OD50-70=${afterOD.st.filtered}, sort/page/CSV/menu OK, errors=0)`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
