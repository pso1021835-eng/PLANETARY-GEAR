// 로봇팔 CSV → 부하 스펙트럼 대화상자 브라우저 회귀 (CLD, 2026-11-30)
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
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

function csv() {
  const head = 'time_s,joint,target_deg,traj_ref_deg,actual_deg,displacement_deg,velocity_deg_s,output_torque_Nm,cmd_torque_unclipped_Nm,torque_limit_Nm,saturated,arm_mass_kg,payload_kg,payload_off_x_m,payload_off_y_m,payload_off_z_m,control_mode,ext_force_x_N,ext_force_y_N,ext_force_z_N,contact_force_max_N';
  const rows = [head]; let t = 0;
  for (const [n, q, v] of [[2000, 12, 30], [1000, -6, -120], [1500, 9, 0]]) for (let k = 0; k < n; k++) { rows.push([t.toFixed(4), 'right_elbow_joint', 0, 0, 0, 0, v, q, q, 40, 0, 1, 0, 0, 0, 0, 'pos', 0, 0, 0, 0].join(',')); t += 0.001; }
  return '﻿' + rows.join('\n');
}

(async () => {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port;
  const executable = process.env.PGD_TEST_CHROME;
  const browser = await chromium.launch({ ...(executable ? { executablePath: executable } : { channel: 'chrome' }), headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  const three = process.env.PGD_TEST_THREE || require.resolve('three/build/three.min.js');
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/three.min.js', r => r.fulfill({ path: three, contentType: 'text/javascript' }));
    await page.goto(base + '/');
    await page.waitForFunction(() => window.PGDApp && window.PGDDutyImportUI, null, { timeout: 30000 });
    await page.evaluate(() => window.PGDApp.go('it-1-4'));
    await page.waitForSelector('#impDuty', { timeout: 15000 });
    const before = await page.$$eval('[data-duty-row]', r => r.length);
    await page.click('#impDuty');
    await page.waitForSelector('dialog #diFile');
    await page.setInputFiles('dialog #diFile', { name: 'arm.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(), 'utf8') });
    await page.waitForFunction(() => !document.querySelector('#diApply').disabled, null, { timeout: 15000 });
    assert.match(await page.textContent('#diOut'), /3개 구간/);
    await page.click('#diApply');
    await page.click('#diClose');
    await page.waitForFunction(() => document.querySelectorAll('[data-duty-row]').length === 3, null, { timeout: 15000 });
    const units = await page.evaluate(() => window.PGDApp.state().D.req.dutyUnits);
    assert.deepEqual(units, { torque: 'Nm', time: 's' });
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log(`duty-import-browser: PASS (행 ${before} → 3)`);
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
