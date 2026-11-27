// T11 UI·접근성(WCAG 2.2 AA 명암비 4.5:1)·Pretendard·콘솔오류 0·재계산 지연(≤300ms) 브라우저 검증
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

    const views = ['design', 'overview', 'req', 'db', 'core', 'studio', 'map'];
    const allFails = [];

    for (const h of views) {
      await page.goto(base + '/#' + h);
      await page.waitForFunction(() => window.PGDApp, null, { timeout: 20000 });
      await page.waitForTimeout(250);

      const res = await page.evaluate(() => {
        function parseRGBA(s) {
          const m = s && s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
          return m ? [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]] : null;
        }
        function blend(fg, bg) {
          const a = fg[3];
          return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
        }
        function lum(r, g, b) {
          const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        }
        function ratio(c1, c2) {
          const l1 = lum(...c1), l2 = lum(...c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
        function effBg(el) {
          const stack = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const c = parseRGBA(getComputedStyle(cur).backgroundColor);
            if (c && c[3] > 0) stack.push(c);
            cur = cur.parentElement;
          }
          let rgb = [23, 18, 14];
          for (let i = stack.length - 1; i >= 0; i--) rgb = blend(stack[i], rgb);
          return rgb;
        }

        const fails = [];
        for (const el of document.querySelectorAll('body *')) {
          if (el.namespaceURI === 'http://www.w3.org/2000/svg') continue; // SVG uses fill, checked separately
          if (el.offsetParent === null) continue;
          const txt = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
          if (!txt) continue;
          const cs = getComputedStyle(el);
          const fg = parseRGBA(cs.color);
          if (!fg || fg[3] < 0.1) continue;
          const bg = effBg(el);
          const r = ratio(blend(fg, bg), bg);
          const fs = parseFloat(cs.fontSize);
          const fw = parseInt(cs.fontWeight, 10) || 400;
          const minR = (fs >= 24 || (fs >= 18.66 && fw >= 700)) ? 3.0 : 4.5;
          if (r < minR) fails.push({ sel: el.tagName + '.' + [...el.classList].join('.'), ratio: +r.toFixed(2), minR, txt: txt.slice(0, 24) });
        }

        const fontLoaded = [...document.fonts].some(f => /Pretendard/i.test(f.family) && f.status === 'loaded');
        return { fontLoaded, bodyFont: getComputedStyle(document.body).fontFamily, fails };
      });

      assert.match(res.bodyFont, /Pretendard/, `${h}: Pretendard 선언 확인`);
      assert.equal(res.fontLoaded, true, `${h}: Pretendard 폰트 로드 확인`);
      for (const f of res.fails) allFails.push({ view: h, ...f });
    }

    assert.equal(allFails.length, 0, `WCAG 2.2 AA 명암비 미달: ${JSON.stringify(allFails.slice(0, 5))}`);

    // 에러 입력(.ferr) 및 포커스(.focus-hl) 다크 테마 명암비 검증
    await page.goto(base + '/#req');
    await page.waitForFunction(() => window.PGDApp);
    const darkStateOk = await page.evaluate(() => {
      function parseRGBA(s) { const m = s && s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/); return m ? [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]] : null; }
      function blend(fg, bg) { const a = fg[3]; return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)]; }
      function lum(r, g, b) { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }
      function ratio(c1, c2) { const l1 = lum(...c1), l2 = lum(...c2); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
      const d = document.createElement('div');
      d.className = 'card';
      d.innerHTML = '<label class="f ferr"><input value="999"><span class="fnote bad">오류 안내</span></label><button class="lnk">바로가기</button><div class="focus-hl">강조 텍스트</div>';
      document.body.appendChild(d);
      const panelBg = [31, 24, 19];
      const inp = d.querySelector('input'), fn = d.querySelector('.fnote'), lnk = d.querySelector('.lnk'), fh = d.querySelector('.focus-hl');
      const rInp = ratio(parseRGBA(getComputedStyle(inp).color), blend(parseRGBA(getComputedStyle(inp).backgroundColor), panelBg));
      const rFn = ratio(parseRGBA(getComputedStyle(fn).color), panelBg);
      const rLnk = ratio(parseRGBA(getComputedStyle(lnk).color), panelBg);
      const rFh = ratio(parseRGBA(getComputedStyle(fh).color), blend(parseRGBA(getComputedStyle(fh).backgroundColor), panelBg));
      d.remove();
      return { rInp: +rInp.toFixed(2), rFn: +rFn.toFixed(2), rLnk: +rLnk.toFixed(2), rFh: +rFh.toFixed(2) };
    });
    assert.ok(darkStateOk.rInp >= 4.5, `.ferr input 명암비 ≥4.5: ${darkStateOk.rInp}`);
    assert.ok(darkStateOk.rFn >= 4.5, `.fnote.bad 명암비 ≥4.5: ${darkStateOk.rFn}`);
    assert.ok(darkStateOk.rLnk >= 4.5, `.lnk 명암비 ≥4.5: ${darkStateOk.rLnk}`);
    assert.ok(darkStateOk.rFh >= 4.5, `.focus-hl 명암비 ≥4.5: ${darkStateOk.rFh}`);

    // 재계산 지연 ≤ 300 ms 검증
    const recalcMs = await page.evaluate(() => {
      const t0 = performance.now();
      const { D } = PGDApp.state();
      PGD.analyze(D);
      return +(performance.now() - t0).toFixed(2);
    });
    assert.ok(recalcMs <= 300, `재계산 지연 ≤300ms: ${recalcMs}ms`);
    assert.equal(errors.length, 0, `콘솔/페이지 오류 0건: ${errors.join(' | ')}`);

    console.log(`ui-a11y-browser: PASS (6 views WCAG AA 0 fails, dark states ${JSON.stringify(darkStateOk)}, Pretendard loaded, recalc ${recalcMs}ms <= 300ms, console errors=0)`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
