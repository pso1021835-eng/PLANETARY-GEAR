// 화면 기준 이미지(시각 회귀): 현재 디자인을 기준으로 잠그고, 이후 변경이 화면을 바꾸면 검출한다.
//   기준 만들기:  node tests/visual-baseline.cjs update
//   비교하기:     node tests/visual-baseline.cjs            (차이 이미지는 tests/visual/diff/)
//   일부 화면만:  node tests/visual-baseline.cjs check overview,req
// 기준 이미지는 만든 환경(OS·글꼴·GPU 대체 렌더러)에 묶인다. 같은 환경에서 비교할 것.
// 결정성: 고정 시각, 고정 난수, 애니메이션 정지, 빈 localStorage, 1920×1080, three.js r128 로컬 파일.
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const outDir = path.join(__dirname, 'visual');
const diffDir = path.join(outDir, 'diff');
const mode = process.argv[2] === 'update' ? 'update' : 'check';
const only = (process.argv[3] || '').split(',').filter(Boolean);
const PIXEL_THRESHOLD = 0.1;      // 픽셀 하나의 색 차이 허용 (pixelmatch 기준)
const MAX_DIFF_RATIO = 0.001;     // 화면 전체에서 다른 픽셀 비율 허용 (0.1%)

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

async function preparePage(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, locale: 'ko-KR', timezoneId: 'Asia/Seoul', reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    let s = 20261127; Math.random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const T = Date.UTC(2026, 10, 27, 0, 0, 0); const D = Date;
    // eslint-disable-next-line no-global-assign
    Date = class extends D { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };
    performance.now = () => 0;
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const three = process.env.PGD_TEST_THREE || require.resolve('three/build/three.min.js');
  await page.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));
  await page.goto(base + '/#overview');
  await page.waitForFunction(() => window.PGDApp && typeof PGDApp.go === 'function', null, { timeout: 30000 });
  await page.waitForLoadState('networkidle');
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
  return { page, errors, context };
}

// 사용자가 실제로 이동하는 화면: 상단 메뉴(STEPS) + 의뢰·DB·핵심 검토·부품 편집 + 검토 그룹(cg-) + 전체 항목(it-)
async function views(page) {
  const text = await fsp.readFile(path.join(root, 'app.js'), 'utf8');
  const steps = text.slice(text.indexOf('const STEPS = ['), text.indexOf('];', text.indexOf('const STEPS = [')));
  const stepIds = [...steps.matchAll(/\['([\w-]+)',/g)].map(m => m[1]);
  const dyn = await page.evaluate(() => ({ groups: PGDApp.groups(), items: PGDApp.items() }));
  return [...new Set(['req', 'db', 'core', 'studio', ...stepIds, ...dyn.groups.map(g => 'cg-' + g), ...dyn.items.map(i => 'it-' + i)])];
}

async function shoot(page, view) {
  await page.evaluate(v => PGDApp.go(v), view);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(600);           // 계산·3D 첫 프레임
  await page.evaluate(async () => { window.scrollTo(0, 0); await document.fonts.ready; });
  return page.screenshot({ fullPage: false, animations: 'disabled', caret: 'hide' });
}

function compare(name, actualBuf) {
  const basePath = path.join(outDir, name + '.png');
  if (!fs.existsSync(basePath)) return { name, status: 'missing' };
  const a = PNG.sync.read(fs.readFileSync(basePath));
  const b = PNG.sync.read(actualBuf);
  if (a.width !== b.width || a.height !== b.height) return { name, status: 'size', detail: `${a.width}x${a.height} → ${b.width}x${b.height}` };
  const diff = new PNG({ width: a.width, height: a.height });
  const n = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: PIXEL_THRESHOLD });
  const ratio = n / (a.width * a.height);
  if (ratio > MAX_DIFF_RATIO) {
    fs.mkdirSync(diffDir, { recursive: true });
    fs.writeFileSync(path.join(diffDir, name + '.diff.png'), PNG.sync.write(diff));
    fs.writeFileSync(path.join(diffDir, name + '.actual.png'), actualBuf);
    return { name, status: 'changed', detail: (ratio * 100).toFixed(3) + '%' };
  }
  return { name, status: 'same', detail: (ratio * 100).toFixed(3) + '%' };
}

async function run() {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port;
  const executable = process.env.PGD_TEST_CHROME;
  const browser = await chromium.launch({ ...(executable ? { executablePath: executable } : { channel: 'chrome' }), headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--font-render-hinting=none', '--disable-lcd-text'] });
  const results = [];
  try {
    const { page, errors, context } = await preparePage(browser, base);
    const list = (await views(page)).filter(v => !only.length || only.includes(v));
    fs.mkdirSync(outDir, { recursive: true });
    for (const v of list) {
      let buf;
      try { buf = await shoot(page, v); } catch (e) { results.push({ name: v, status: 'error', detail: e.message.split('\n')[0] }); continue; }
      if (mode === 'update') { fs.writeFileSync(path.join(outDir, v + '.png'), buf); results.push({ name: v, status: 'saved' }); }
      else results.push(compare(v, buf));
    }
    if (errors.length) results.push({ name: '(page errors)', status: 'error', detail: [...new Set(errors)].slice(0, 5).join(' | ') });
    await context.close();
  } finally { await browser.close(); server.close(); }
  for (const r of results) console.log(`${r.status.padEnd(8)} ${r.name}${r.detail ? '  ' + r.detail : ''}`);
  const bad = results.filter(r => !['same', 'saved'].includes(r.status));
  console.log(`\n${mode}: ${results.length - bad.length}/${results.length} ok`);
  if (mode === 'check' && bad.length) process.exitCode = 1;
}

run().catch(e => { console.error(e); process.exit(1); });
