// D010 추천 v3 (1단 DB 기반 역할별 3안) 회귀 테스트
const assert = require('node:assert/strict');
const E = require('./engine.js');
globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js');
globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js');
require('./checks.js');
const V2 = require('./recommend-v2.js');
const V3 = require('./recommend-v3.js');
const DB = require('./stage-db.js');
const env = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller, V2, stageDB: DB };

function base(T, i, OD, H) {
  const D = E.defaultDesign();
  D.config.stages = 2;
  D.stages = [structuredClone(D.stages[0]), structuredClone(D.stages[0])];
  D.stages.forEach(s => { s.grade = 6; });
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, { Trated: T, Tpeak: 2 * T, Temerg: 3 * T, s0: 1, ratio: i, Dmax: OD, Lmax: H, lifeH: 20000, rpm: 2000,
    ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
  D.loads.kgMode = 'agma'; D.loads.KA = 1.25;
  return D;
}

(async () => {
  // DB 기준과 엔진 기본값 일치 (기준 변경 시 DB 재생성 필요)
  assert.equal(DB.schema, 'pgd-stage-db/1');
  assert.equal(DB.basis.grade, V2.RULE.grade, 'DB 정밀도 등급 = 추천 기본 등급 (불일치 시 node tools/build-stage-db.cjs)');
  assert.equal(DB.basis.KA, 1.25);
  assert.equal(DB.basis.lifeH, 20000);
  const rows = V3.loadRows(DB);
  assert.ok(rows.length > 2000, 'DB 행 수');
  for (const r of rows) {
    assert.ok(r.zr <= 130 && (r.zs + r.zr) % r.n === 0, 'Zr≤130 · 등간격 조립');
    assert.ok(Math.abs(1 + r.zr / r.zs - r.i) < 1e-9 && r.i >= 3 - 1e-9 && r.i <= 10 + 1e-9, '단 감속비 3~10 (0.5단위 제한 없음, 사용자 2026-11-29)');
    assert.ok(Math.abs(r.b0 - 10 * r.m) < 1e-9, 'DB 치폭 = 10·m');
  }

  for (const [T, i, OD, H, opts = {}] of [
    [15, 20, 66, 35],
    [20, 16, 90, 55],
    [20, 22.5, 90, 55],
    [20, 25, 90, 55],
    [10, 6, 60, 30, { allowMissing: true, expectSingle: true }],
    [10, 6, 75, 35, { expectSingle: true }],
  ]) {
    const tag = `${T}/${i}/Ø${OD}/${H}`;
    const t0 = Date.now();
    const res = await V3.run(base(T, i, OD, H), { ratio: i, OD, H, hollow: null }, env);
    const ms = Date.now() - t0;
    const by = Object.fromEntries(res.recommendations.map(r => [r.roleId, r]));
    assert.equal(res.recommendations.length + res.missingRoles.length, 3, `${tag} 역할 3개 = 표시 + 공석`);
    for (const m of res.missingRoles) assert.ok(m.reason && m.reason.length > 0, `${tag} ${m.roleId} 공석 사유 명시`);
    for (const r of res.recommendations) {
      const role = V3.ROLES[r.roleId];
      assert.ok(r.fullyFeasible, `${tag} ${r.roleId} 전 항목 충족`);
      const m = r.cap / T - 1;
      assert.ok(m >= role.margin[0] - 1e-6 && (r.overMargin || m <= role.margin[1] + 1e-6) && r.overMargin === (m > role.margin[1] + 1e-6), `${tag} ${r.roleId} 여유율 창 ${(m * 100).toFixed(1)}%`);
      assert.ok(r.ringOD <= OD * role.env[1] + 0.05, `${tag} ${r.roleId} 링 외경 상한 ${r.ringOD} (하한은 순위만, RULE.odLower=false)`);
      assert.ok(Math.max(r.OD, r.ringOD) <= OD * role.env[1] + 0.05, `${tag} ${r.roleId} 전체 외경(베어링 포함) 상한 ${r.OD}`);
      assert.ok(r.bearing.D < OD * role.env[1], `${tag} 베어링 D < 외경 상한`);
      assert.ok(r.H <= H * role.env[1] + 0.05, `${tag} ${r.roleId} 길이 상한 ${r.H}`);
      assert.ok(Math.abs(r.ratio - i) / i <= 1e-6, `${tag} 감속비 정확 일치 (요청 ${i}, 결과 ${r.ratio})`);
      r.stages.forEach(s => {
        const dSun = s.m * s.s / Math.cos(r.D.stages[0].beta * Math.PI / 180);
        assert.ok(s.b >= 10 * s.m - 1e-9 && s.b <= dSun + 1e-9 && s.R <= 130, `${tag} b≥10m · b≤d썬 · Zr≤130`);
      });
      if (r.roleId === 'light') assert.equal(r.stages[0].n, 3, `${tag} 경량 1단 유성 3개`);
      assert.ok(r.grade5 && r.grade5.cap >= r.cap - 1e-9, `${tag} ${r.roleId} 5급 향상 포인트`);
      assert.ok(!r.R.ctx.stages.some(st => (st.carrier?.warnings || []).some(w => w.includes('링 이끝 내경'))), `${tag} ${r.roleId} 캐리어가 링 안에 들어감`);
      const outStage = r.R.ctx.stages[r.R.ctx.stages.length - 1];
      assert.ok(r.bearing.d + 1.2 < outStage.geo.parts[2].da, `${tag} ${r.roleId} 베어링 보스 < 출력단 링 이끝원`);
      if (r.stages.length >= 2) {
        const rimOD = r.R.ctx.stages.map(st => st.geo.rims[2].diameter);
        assert.ok(rimOD[0] <= rimOD[1] + 0.05, `${tag} ${r.roleId} 1단 링 외경 ≤ 2단 ${rimOD}`);
        if (r.roleId === 'high') assert.ok(r.stages[1].m >= r.stages[0].m, `${tag} 고토크 2단 모듈 ≥ 1단`);
      }
    }
    for (const x of res.extras || []) assert.ok(x.fullyFeasible && x.extraOf && x.cap >= T - 1e-6, `${tag} 추가 후보 충족`);
    if (by.light && by.standard) assert.ok(by.light.mass <= 0.8 * by.standard.mass + 1e-12 && by.light.cap < by.standard.cap, `${tag} 일관성: 경량은 표준보다 20% 이상 가볍고 정격 낮음`);
    if (by.standard && by.high) assert.ok(by.standard.cap < by.high.cap && by.standard.mass < by.high.mass, `${tag} 일관성: 표준 < 고토크`);
    if (by.standard && by.standard.stages.length >= 2) assert.equal(by.standard.type, 'shared', `${tag} 표준 링 공유 우선`);
    if (opts.expectSingle) assert.ok(res.recommendations.some(r => r.stages.length === 1), `${tag} 1단 후보 생성·채택 확인`);
    assert.ok(res.recommendations.length >= 1, `${tag} 최소 1안 이상 확보`);
    const missLog = res.missingRoles.length ? ' | 공석: ' + res.missingRoles.map(m => `${m.roleId}(${m.reason})`).join(', ') : '';
    console.log(`${tag} ${ms} ms | ` + res.recommendations.map(r => `${r.roleId}[${r.stages.length}단] ${r.cap.toFixed(2)} N·m ${(r.mass * 1000).toFixed(0)} g 링Ø${r.ringOD.toFixed(1)} 전체Ø${r.OD.toFixed(1)}×${r.H.toFixed(1)} ${r.bearing.model}`).join(' | ') + missLog);
  }
  // 외부 리뷰 #4: 공석 사유가 실제 원인 (중공 20 · i25 → '중공')
  {
    const res = await V3.run(base(20, 25, 90, 55), { ratio: 25, OD: 90, H: 55, hollow: 20 }, env);
    assert.ok(res.missingRoles.length && res.missingRoles.every(m => /중공/.test(m.reason)), '중공 사유 ' + JSON.stringify(res.missingRoles));
  }
  // 외부 리뷰 #1: 탐색 모드 표시 허용 정격을 그 토크로 재판정해도 전 항목 충족 (Ø66×40)
  {
    const D0 = base(1, 16, 66, 40);
    const ex = await V3.explore(D0, { OD: 66, H: 40, ratio: null, hollow: null }, env);
    assert.ok(ex.recommendations.length >= 2 && ex.summary, '탐색 결과');
    for (const x of [...ex.recommendations, ...ex.extras]) {
      const D = structuredClone(x.D), T = x.cap;
      Object.assign(D.req, { Trated: T, Tpeak: 2 * T, Temerg: 3 * T, ext: { Fr: 4 * T, Fa: 1.5 * T, M: 0.5 * T } });
      const R = E.analyze(D);
      const bad = (R.verdict || []).filter(v => !v.ok && !/효율|백래시|스커핑/.test(v.k));
      const lim = V2.evaluateBearingLimits(x.bearing, D.req);   // R-T36: 출력 베어링도 그 토크·외력으로
      if (!lim.extOk) bad.push({ k: '출력 베어링 외력 fs/L10' });
      assert.ok(Math.abs((x.bearingLimits?.s0Ext ?? lim.s0Ext) - lim.s0Ext) < 1e-6 * Math.max(1, lim.s0Ext), '표시 베어링 fs = 실제 토크 기준');
      assert.equal(bad.length, 0, `탐색 ${x.role} ${T.toFixed(2)} N·m 재판정 미달: ${bad.map(v => v.k).join(', ')}`);
    }
    const sig = new Set([...ex.recommendations, ...ex.extras].map(r => [r.ratio.toFixed(2), r.cap.toFixed(1), Math.round(r.mass * 1000)].join('|')));
    assert.equal(sig.size, ex.recommendations.length + ex.extras.length, '탐색 목록 중복 없음');
  }
  // 모듈 단계 회귀 (외부 리뷰 2026-11-29): 0.4·0.6으로 3안이 다 나오면 0.8·1.0을 쓰지 않는다 → 범위를 넓혀도 결과가 무거워지지 않음
  {
    const res = await V3.run(base(25, 25, 100, 100), { ratio: 25, OD: 100, H: 100, hollow: null }, env);
    assert.equal(res.modTierUsed, 1, '1순위 모듈로 3안 확보');
    assert.equal(res.recommendations.length, 3);
    assert.ok(res.recommendations.every(r => r.stages.every(st => st.m <= 0.6 + 1e-9)), '모듈 0.4·0.6만 사용');
    const std = res.recommendations.find(r => r.roleId === 'standard'), lt = res.recommendations.find(r => r.roleId === 'light');
    assert.ok(std.mass < 0.9 && lt.mass < 0.7, `질량 회귀 없음: 표준 ${(std.mass * 1000).toFixed(0)} g, 경량 ${(lt.mass * 1000).toFixed(0)} g`);
    // 1순위로 안 풀리는 큰 토크는 2순위(0.8·1.0)까지 넓혀 3안
    const big = await V3.run(base(70, 25, 130, 80), { ratio: 25, OD: 130, H: 80, hollow: null }, env);
    assert.ok(big.modTierUsed === 1 || big.modTierUsed === 2);   // 잇수 조합 확대 후에는 1순위 모듈만으로도 풀림
    assert.equal(big.recommendations.length, 3, '70 N·m · Ø130 3안');
  }
  // 한계 DB (미리 계산한 직경·길이·감속비별 최대 허용 정격): 기준 일치 + 즉시 조회 + 표시값 재대입
  {
    const LDB = require('./limit-db.js');
    assert.equal(LDB.schema, 'pgd-limit-db/1');
    assert.equal(LDB.stageDbAt, DB.generatedAt, '한계 DB는 현재 1단 DB로 만든 것 (다르면 node tools/build-limit-db.cjs)');
    assert.equal(LDB.basis.grade, V2.RULE.grade);
    const envL = { ...env, limitDB: LDB };
    const D0 = base(1, 16, 90, 55);
    const t0 = Date.now();
    const ex = await V3.explore(D0, { OD: 90, H: 55, ratio: null, hollow: null }, envL);
    assert.equal(ex.engine, 'v3-explore-db', '한계 DB 경로 사용');
    assert.ok(Date.now() - t0 < 15000, '한계 DB 조회는 빠름');
    assert.ok(ex.summary.exact && ex.summary.capMax > 60, 'Ø90×55 한계 ' + ex.summary.capMax);
    assert.ok(ex.envelope.filter(e => e.ok).length >= 12, '감속비 대부분 가능');
    for (const x of [...ex.recommendations, ...ex.extras]) {
      assert.ok(Math.max(x.ringOD, x.OD) <= 90.05 && x.H <= 55.05, '외경·길이 안');
      const D = structuredClone(x.D), T = x.cap;
      Object.assign(D.req, { Trated: T, Tpeak: 2 * T, Temerg: 3 * T, ext: { Fr: 4 * T, Fa: 1.5 * T, M: 0.5 * T } });
      const bad = (E.analyze(D).verdict || []).filter(v => !v.ok && !/효율|백래시|스커핑/.test(v.k));
      assert.equal(bad.length, 0, '한계 DB 카드 재판정 미달: ' + bad.map(v => v.k).join(', '));
      assert.ok(V2.evaluateBearingLimits(x.bearing, D.req).extOk, '출력 베어링');
    }
    // 외경이 커지면 한계는 줄지 않는다 (단조성)
    const caps = [];
    for (const od of [50, 70, 90, 110]) caps.push((await V3.explore(D0, { OD: od, H: null, ratio: null, hollow: null }, envL)).summary.capMax);
    for (let k = 1; k < caps.length; k++) assert.ok(caps[k] >= caps[k - 1], '외경↑ → 한계↑ ' + caps.join(', '));
    console.log('한계 DB: Ø50/70/90/110 최대 허용 정격', caps.map(v => v.toFixed(1)).join(' / '), 'N·m');
  }
  console.log('recommend_v3_test: PASS');
})().catch(e => { console.error(e); process.exit(1); });
