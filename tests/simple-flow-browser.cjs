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

async function checkGearSpecs(page, count, sharing) {
  const panel = page.getByRole('region', { name: '기어 제원', exact: true });
  await panel.waitFor();
  assert.equal(await panel.getByRole('table').count(), count, '단 수에 맞는 치수표');
  assert.equal(await panel.locator('input, select, textarea, [contenteditable]').count(), 0, '제원 패널은 읽기 전용');
  const { labels, fields, dimensions, expected, ratio, shared } = await panel.evaluate(el => {
    const { D, R } = window.PGDApp.state();
    const read = node => [...node.children].map(n => n.textContent.trim());
    return {
      labels: read(el.querySelector(':scope > dl')).map(text => text.replace(/^(링기어 공유|총 감속비)/, '')),
      fields: [...el.querySelectorAll('.sp-spec-stage dd')].map(n => n.textContent.trim()),
      dimensions: [...el.querySelectorAll('tbody')].map(body => [...body.rows].map(read)),
      expected: R.ctx.stages.map(({ st, geo }) => ({
        fields: [`${st.beta.toFixed(2)}°`, `${st.m.toFixed(3)} mm`, `${st.b.toFixed(2)} mm`, `${st.n}개`,
          `${geo.ratio.toFixed(3)} : 1`, `Ø${(2 * geo.meshes[0].center).toFixed(3)} mm`],
        dimensions: geo.parts.map(p => [p.name, String(p.z), p.d.toFixed(3), p.da.toFixed(3), p.df.toFixed(3),
          geo.br ? (Math.PI * p.d / Math.tan(geo.br)).toFixed(3) : '∞']),
      })),
      ratio: `${R.ratio.toFixed(3)} : 1`,
      shared: D.config.sharedRing,
    };
  });
  assert.deepEqual(labels, [sharing ?? (shared ? '1·2단 공유' : '단별 분리'), ratio]);
  assert.deepEqual(fields, expected.flatMap(stage => stage.fields));
  assert.deepEqual(dimensions, expected.map(stage => stage.dimensions));
  return dimensions;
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

    // 2) 자동 추천 3안 카드 생성 및 3D 캔버스 + T20 출력 크로스롤러 베어링(캐리어 보스 단 안착) 확인
    await page.waitForSelector('[data-sp-pick="2"]', { timeout: 25000 });
    await page.waitForSelector('#spViewer canvas', { timeout: 15000 });
    const standard = await page.evaluate(() => {
      const { recs } = window.PGDSimpleUI.state();
      const { D, H, fullyFeasible } = recs[0];
      const assessment = window.PGD.analyze(structuredClone(D));
      return {
        ODs: recs.map(rec => rec.OD), H, fullyFeasible,
        caps: recs.map(rec => rec.cap), masses: recs.map(rec => rec.mass),
        grades: recs.flatMap(rec => rec.D.stages.map(s => s.grade)),
        gears: D.stages.map(s => [s.s, s.p, s.r, s.m, s.n]),
        cap: assessment.reducerCap, rated: D.req.Trated, lifeOK: assessment.spectrum.minLife >= D.req.lifeH,
      };
    });
    // 6급 기본: 경량 Ø61(24.8 N·m)이 Ø66안(22.7 N·m)을 지배 → 표준은 Ø76으로 승격, 고토크 공석('대안 없음')
    // D010 v3 역할 창: 링 외경 상한 표준 Ø94.5 / 경량 Ø90 / 고토크 Ø112.5, 여유율 표준 0~15% · 경량 0~5% · 고토크 0~30%
    const inside = (v, lo, hi) => v >= lo - 0.05 && v <= hi + 0.05;
    const ringODs = await page.evaluate(() => window.PGDSimpleUI.state().recs.map(r => r.ringOD));
    assert.ok(ringODs[0] <= 94.55 && ringODs[1] <= 90.05 && ringODs[2] <= 112.55, 'D010 역할 링 외경 상한 ' + JSON.stringify(ringODs));
    assert.ok(standard.masses[1] < standard.masses[0] && standard.masses[0] < standard.masses[2], '3안 일관성: 질량 경량 < 표준 < 고토크');
    // 사용자 1A: 여유율 상한은 우선 순위 — 넘으면 카드에 '범위 초과' 표시가 있어야 함
    const overs = await page.evaluate(() => window.PGDSimpleUI.state().recs.map(r => !!r.overMargin));
    for (const [k, [lo, hi]] of [[0, 0.15], [0, 0.05], [0, 0.30]].entries()) {
      const mm = standard.caps[k] / 20 - 1;
      assert.ok(mm >= lo - 1e-6 && (overs[k] || mm <= hi + 1e-6), 'D010 역할 여유율 ' + JSON.stringify(standard.caps));
      assert.equal(await page.locator(`[data-sp-card-over="${k}"]`).count(), overs[k] ? 1 : 0, '여유율 범위 초과 표시');
    }
    assert.match(await page.locator('[data-sp-card-env="0"]').textContent(), /목표 대비 외경 [+-]?\d+% · 길이 [+-]?\d+%/, '목표 대비 % 표시 (사용자 3A)');
    assert.ok(standard.caps[1] < standard.caps[0] && standard.caps[0] < standard.caps[2], '3안 일관성: 정격 경량 < 표준 < 고토크');
    assert.ok(standard.grades.every(g => g === 6), `자동제원계산 기본 ISO 6급: ${JSON.stringify(standard.grades)}`);
    assert.ok(standard.masses.every(m => standard.masses[1] <= m), 'T30 B1: 경량안 최소 질량');
    
    assert.ok(standard.gears.every(g => g[2] <= 130), `표준안 두 단 모두 유성 3개 우선 & Zr≤130: ${JSON.stringify(standard.gears)}`);
    assert.equal(standard.rated, 20);
    assert.ok(standard.fullyFeasible && standard.H <= 55.05 && standard.cap >= 20 && standard.lifeOK, '유성 3개가 길이·정격·수명 요구 충족');
    assert.equal(await page.locator('[data-sp-pick="0"] .sp-role').textContent(), '표준 균형 (n=3)');
    // T32: 전체 조합 탐색 버튼 → 완료 후 경량안 질량 ≤ 빠른 탐색 경량안
    const fastLight = standard.masses[1];
    await page.click('#spGoAll');
    await page.waitForSelector('#spCancel', { timeout: 5000 });
    await page.waitForSelector('#spGoAll', { timeout: 120000 });
    const allRes = await page.evaluate(() => window.PGDSimpleUI.state().recs.map(r => ({ id: r.roleId, mass: r.mass, cap: r.cap })));
    const allLight = allRes.find(r => r.id === 'light');
    assert.ok(allLight && allLight.mass <= fastLight + 1e-9, 'T32 전체 조합 탐색 경량안 질량 <= 빠른 탐색 ' + JSON.stringify([allLight, fastLight]));
    console.log('T32 exhaustive light', allLight.mass, 'fast', fastLight);
    await page.click('#spGo');
    await page.waitForSelector('#spGoAll', { timeout: 60000 });
    await page.waitForSelector('[data-sp-pick="2"]', { timeout: 25000 });
    const brg3d = await page.evaluate(() => {
      const v = window.PGDSimpleUI.state().view3d;
      const lbl = (document.querySelector('[data-sp-brg-label]')?.textContent || '').trim();
      const ids = v?.partIds?.() || [];
      const bb = v?.partBounds?.('xroller');
      const info = v?.layoutInfo?.();
      return { lbl, hasXroller: ids.includes('xroller'), bb, info };
    });
    assert.ok(brg3d.hasXroller, 'T20: 간소 3D에 출력 크로스롤러 베어링(xroller) 메쉬 존재');
    assert.match(brg3d.lbl, /(?:RA|RAU|CRB|RB|RE|RU).*\d+×\d+×\d+/, `T20: 베어링 형번·치수 라벨 표시 (${brg3d.lbl})`);
    assert.ok(brg3d.bb && brg3d.info, 'T20: 베어링 경계 및 보스 단 좌표 조회');
    const brgZMinLocal = brg3d.bb.min[2] - brg3d.info.rootOffsetZ;
    assert.ok(Math.abs(brgZMinLocal - brg3d.info.zBossShoulder) < 0.35,
      `T20: 베어링 내륜 축방향 위치(${brgZMinLocal.toFixed(2)}) === 캐리어 보스 단(${brg3d.info.zBossShoulder.toFixed(2)})`);
    const first = await checkGearSpecs(page, 2);

    // 3) 카드 2 클릭 → 카드 여유율 === 요약 여유율(토크 기준 B: 요구 정격=의뢰 20.0, 피크×2=40, 비상×3=60, 베어링 fs 표시, 한계(베어링) 제거)
    await page.click('[data-sp-pick="1"]');
    const check = await page.evaluate(() => ({
      cardMargin: (document.querySelector('[data-sp-card-margin="1"]')?.textContent || '').trim(),
      cardFs: (document.querySelector('[data-sp-card-fs="1"]')?.textContent || '').trim(),
      sumMargin: (document.querySelector('[data-sp-sum-margin]')?.textContent || '').trim(),
      sumReq: (document.querySelector('[data-sp-sum-req]')?.textContent || '').trim(),
      sumPe: (document.querySelector('[data-sp-sum-pe]')?.textContent || '').trim(),
      sumFs: (document.querySelector('[data-sp-sum-fs]')?.textContent || '').trim(),
      cardTier: (document.querySelector('[data-sp-card-tier="1"]')?.textContent || '').trim(),
      sumTier: (document.querySelector('[data-sp-sum-tier]')?.textContent || '').trim(),
      chip: (document.querySelector('#vchip')?.textContent || '').trim(),
    }));
    assert.equal(check.cardMargin, check.sumMargin, '카드와 요약 여유율 통일');
    assert.match(check.cardFs, /(?:RA|RAU|CRB).*\(베어링 [1-5]순위\).*fs .*\/ /, `카드 베어링 형번 + 수급 순위(1~5) + 정격/비상 fs 표기: ${check.cardFs}`);
    assert.match(check.cardTier, /모듈 [123]순위/, '카드 모듈 우선순위 표기');
    assert.match(check.sumTier, /모듈 [123]순위/, '요약 모듈 우선순위 표기');
    assert.ok(check.sumReq.includes('/ 20.0 N·m'), `요약 요구 정격 = 의뢰값 20.0 N·m: ${check.sumReq}`);
    assert.equal(check.sumPe, '40.0 · 60.0 N·m', `피크 2×(40) · 비상 3×(60) 표기: ${check.sumPe}`);
    assert.match(check.sumFs, /정격 .*비상 .*M0/, `요약 정격/비상 fs + M0 점검 표기: ${check.sumFs}`);
    assert.match(check.chip, /허용 정격.*요구 정격 20\.0 N·m.*피크 40\.0.*비상 60\.0.*정격 fs .*비상 fs/, `상단 칩 T22b 용어 통일: ${check.chip}`);
    assert.ok(!check.chip.includes('한계(베어링)'), '상단 칩 한계(베어링) 표기 제거');
    const chosen = await checkGearSpecs(page, 2);
    assert.notDeepEqual(chosen, first, '추천안 전환 시 치수표도 갱신');
    const [viewer, summary, panel] = await Promise.all(['#spViewer', '#spSummary', '#spSpecs'].map(s => page.locator(s).boundingBox()));
    assert.ok(panel.x >= viewer.x + viewer.width && panel.y >= summary.y + summary.height, '제원은 3D 오른쪽 판정 요약 아래');
    if (process.env.PGD_T19_SHOT) {
      await page.setViewportSize({ width: 1440, height: 1200 });
      await page.locator('#simpleDesign > section').last().screenshot({ path: process.env.PGD_T19_SHOT });
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    // 4) [내 설계에 저장] → [1페이지 리포트 보기]
    await page.click('#spSave');
    await page.waitForSelector('#spMsg');
    assert.match(await page.textContent('#spMsg'), /저장 완료/);
    await page.click('#spReport');
    await page.waitForSelector('#reportRoot');

    // 5) 3D 링기어 내치 메쉬 회귀 검증 (1단 / 2단 공유 헬리컬 / 2단 분리 양전위 xr=+1.3)
    const ringChecks = await page.evaluate(() => {
      const E = window.PGD, C = window.PGDChecks, PG = window.PGD3D;
      function inspect(label, D) {
        const d0 = JSON.parse(JSON.stringify(D));
        C.ensure(d0); C.applyNeedles(d0);
        const R = E.analyze(d0), L = PG.layout(R, d0);
        return (L.shared ? [L.S[0]] : L.S).map((x, i) => {
          const g = x.g.parts[2], depth = L.shared ? L.gearEnd : x.st.b;
          const pts = PG.outline(g, x.g.at);
          let backSteps = 0;
          for (let k = 1; k < pts.length; k++) {
            let da = Math.atan2(pts[k][1], pts[k][0]) - Math.atan2(pts[k - 1][1], pts[k - 1][0]);
            if (da < -Math.PI) da += 2 * Math.PI;
            if (da > Math.PI) da -= 2 * Math.PI;
            if (da < -1e-6) backSteps++;
          }
          const geo = PG.gearGeometry(g, x.g.at, depth, -x.st.beta, true, x.ringOD);
          const pos = geo.attributes.position;
          let capFrontBad = 0, capBackBad = 0, minR = Infinity;
          for (let k = 0; k < pos.count; k++) { const r = Math.hypot(pos.getX(k), pos.getY(k)); if (r < minR) minR = r; }
          for (let k = 0; k < pos.count; k += 3) {
            const z0 = pos.getZ(k), z1 = pos.getZ(k + 1), z2 = pos.getZ(k + 2);
            const cross = (pos.getX(k + 1) - pos.getX(k)) * (pos.getY(k + 2) - pos.getY(k)) - (pos.getY(k + 1) - pos.getY(k)) * (pos.getX(k + 2) - pos.getX(k));
            if (Math.abs(z0 - depth) < 1e-3 && Math.abs(z1 - depth) < 1e-3 && Math.abs(z2 - depth) < 1e-3 && cross < -1e-6) capFrontBad++;
            if (Math.abs(z0) < 1e-3 && Math.abs(z1) < 1e-3 && Math.abs(z2) < 1e-3 && cross > 1e-6) capBackBad++;
          }
          geo.dispose();
          return { label, stage: i + 1, z: g.z, faces: pos.count / 3, backSteps, capFrontBad, capBackBad, minR, daHalf: g.da / 2 };
        });
      }
      const d1 = E.defaultDesign();
      const dSh = E.templateDesign();
      const dSep = E.templateDesign();
      dSep.config.sharedRing = false;
      dSep.stages[0].beta = 0; dSep.stages[0].m = 0.6; dSep.stages[0].b = 7; dSep.stages[0].s = 18; dSep.stages[0].p = 27; dSep.stages[0].r = 72; dSep.stages[0].xs = 0.4; dSep.stages[0].xp = 0.45; dSep.stages[0].autoRingShift = true;
      dSep.stages[1].beta = 0; dSep.stages[1].m = 0.8; dSep.stages[1].b = 14; dSep.stages[1].s = 18; dSep.stages[1].p = 27; dSep.stages[1].r = 72; dSep.stages[1].xs = 0.4; dSep.stages[1].xp = 0.45; dSep.stages[1].autoRingShift = true;
      return [...inspect('1-stage', d1), ...inspect('2-stage-shared', dSh), ...inspect('2-stage-sep-posX', dSep)];
    });
    for (const rc of ringChecks) {
      assert.equal(rc.backSteps, 0, `${rc.label} S${rc.stage} 내치 윤곽 자기교차 없음`);
      assert.equal(rc.capFrontBad, 0, `${rc.label} S${rc.stage} 앞끝면 뒤집힘 없음`);
      assert.equal(rc.capBackBad, 0, `${rc.label} S${rc.stage} 뒤끝면 뒤집힘 없음`);
      assert.ok(rc.faces >= rc.z * 20, `${rc.label} S${rc.stage} 내치 메쉬 면 수 충분 (${rc.faces})`);
      assert.ok(Math.abs(rc.minR - rc.daHalf) < 0.2, `${rc.label} S${rc.stage} 내치 이끝 반경 일치`);
    }

    // 6) 제원 편집 링크 → 전문가 모드와 제원 편집 패널 → 기존 설계 지도
    await page.click('#tabs button[data-v="design"]');
    await page.getByRole('link', { name: '전문가 모드에서 편집' }).click();
    assert.equal(await page.locator('#bExpert').isChecked(), true);
    await page.locator('#cadDrawer [data-cad-panel="spec"] input').first().waitFor();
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

    // 7) 같은 렌더링 경로로 1단 및 공유 링 추천안 표시, 모바일 문서 폭 확인
    if (await page.locator('#bExpert').isChecked()) await page.click('#bExpert');
    await page.evaluate(() => {
      const state = window.PGDSimpleUI.state();
      const seed = state.recs[0];
      const one = window.PGD.templateDesign();
      Object.assign(one.config, { stages: 1, sharedRing: false });
      const shared = structuredClone(seed.D);
      shared.config.sharedRing = true;
      shared.stages[1] = structuredClone(shared.stages[0]);
      const separate = structuredClone(shared);
      separate.config.sharedRing = false;
      while (state.recs.length < 3) state.recs.push(seed); state.recs.length = 3;
      state.recs.push({ ...seed, D: one, type: 'one' }, { ...seed, D: shared, type: 'shared' }, { ...seed, D: separate, type: 'sep' });
      window.PGDApp.go('design');
    });
    await page.click('[data-sp-pick="3"]');
    await checkGearSpecs(page, 1, '해당 없음 (1단)');
    await page.click('[data-sp-pick="4"]');
    await checkGearSpecs(page, 2, '1·2단 공유');
    await page.click('[data-sp-pick="5"]');
    await checkGearSpecs(page, 2, '단별 분리');
    // 추가 후보 목록 (사용자 2A): 펼쳐서 한 줄 클릭 → 그 안이 선택되어 요약에 표시
    const nExtra = await page.evaluate(() => (window.PGDSimpleUI.state().extras || []).length);
    assert.ok(nExtra > 0, '다른 조합 목록이 있어야 함');
    await page.click('.sp-extras summary');
    await page.click('[data-sp-pick="100"]');
    assert.equal(await page.evaluate(() => window.PGDSimpleUI.state().pick), 100, '추가 후보 선택');
    assert.ok(await page.locator('[data-sp-pick="100"].sel').count() === 1);
    // 빈 칸 처리 (사용자 2026-11-28): 필수(토크·감속비) 비면 계산 안 하고 안내, 외경·길이 비면 자동
    await page.evaluate(() => window.PGDApp.go('design'));
    for (const id of ['#spT', '#spR', '#spD', '#spL']) { await page.fill(id, ''); await page.dispatchEvent(id, 'change'); }
    await page.click('#spGo');
    await page.waitForSelector('#spErr', { timeout: 5000 });
    assert.match(await page.locator('#spErr').textContent(), /목표 외경은 꼭 입력/);
    assert.equal(await page.locator('#spGo').textContent(), '추천 제원 찾기', '외경까지 비면 계산 시작 안 함');
    // 탐색 모드 (사용자 2026-11-29): 토크·감속비 비우고 목표 외경만 → 그 외경 안의 소형 조합
    await page.fill('#spD', '60'); await page.dispatchEvent('#spD', 'change');
    await page.click('#spGo');
    await page.waitForSelector('#spGoAll', { timeout: 90000 });
    const ex = await page.evaluate(() => { const st = window.PGDSimpleUI.state(); return { n: st.recs.length, ne: st.extras.length, od: st.recs.map(r => Math.max(r.ringOD, r.OD)) }; });
    assert.ok(ex.n >= 2 && ex.ne >= 5 && ex.od.every(v => v <= 60.05), '탐색 모드 결과 ' + JSON.stringify(ex));
    assert.match(await page.locator('#simpleDesign').textContent(), /탐색 모드 — 목표 외경 Ø60/);
    // 외부 리뷰 #2: 탐색 카드를 고르면 그 안의 검증 허용 정격·T 비례 외력이 설계에 들어감 (0.5 N·m 아님)
    await page.click('[data-sp-pick="0"]');
    const applied = await page.evaluate(() => { const { D } = window.PGDApp.state(); const r = window.PGDSimpleUI.state().recs[0]; return { T: D.req.Trated, M: D.req.ext.M, cap: r.cap }; });
    assert.ok(Math.abs(applied.T - applied.cap) < 0.01 && applied.T > 0.5 && Math.abs(applied.M - 0.5 * applied.T) < 0.01, '탐색 카드 적용 정격 ' + JSON.stringify(applied));
    await page.fill('#spD', ''); await page.dispatchEvent('#spD', 'change');
    await page.fill('#spT', '20'); await page.dispatchEvent('#spT', 'change');
    await page.fill('#spR', '16'); await page.dispatchEvent('#spR', 'change');
    await page.click('#spGo');
    await page.waitForSelector('#spGoAll', { timeout: 60000 });
    assert.equal(await page.locator('#spErr').count(), 0);
    assert.match(await page.locator('#simpleDesign').textContent(), /외경 자동\(최대 200 mm\) · 길이 자동/, '외경·길이 빈 칸 = 자동 표시');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, '모바일 문서 가로 넘침 없음');

    await ctx.close();
    assert.equal(errors.length, 0, `오류 발생: ${errors.join(' | ')}`);
    console.log('simple-flow-browser: PASS (recommendation, save/report, gear specs for 1/2 stages, expert link, mobile, errors=0)');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
