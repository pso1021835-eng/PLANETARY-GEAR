// T30 배포 차단 B1~B7 재현 테스트 (두 간소 입력: 15/20/Ø66/35, 20/16/Ø90/55)
const assert = require('node:assert/strict');
const E = require('./engine.js');
globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js');
globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js');
require('./checks.js');
const V2 = require('./recommend-v2.js');
const ENV = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller };

// simple-ui.js buildBaseDesign 과 동일
function base(T, ratio, OD, H) {
  const D = E.defaultDesign();
  D.config.stages = 2; D.config.sharedRing = false;
  D.stages = [JSON.parse(JSON.stringify(D.stages[0])), JSON.parse(JSON.stringify(D.stages[0]))];
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, { Trated: T, Tpeak: +(T * 2).toFixed(2), Temerg: +(T * 3).toFixed(2), s0: 1, ratio, Dmax: OD, Lmax: H, lifeH: 5000, rpm: 2000, ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
  D.loads.kgMode = 'agma';
  return D;
}
const key = r => JSON.stringify([Math.round(r.OD * 10), r.stages.map(s => [s.s, s.p, s.R])]);

(async () => {
  // B3: 같은 치수(50×66×8) RA5008/RAU5008 — 경량 전용 1순위 RAU5008이 후보에서 제거되면 안 됨
  {
    const req = base(20, 16, 90, 55).req;
    const pool = V2.selectBearingCandidates(req, { OD: 90, H: 55, hollow: null }, ENV.bearings).map(x => x.b.model);
    assert.ok(pool.includes('RAU5008'), `B3 경량 1순위 RAU5008 유지: ${pool.join(',')}`);
    console.log('B3 bearing pool:', pool.join(','));
  }
  const lines = [];
  for (const [T, i, OD, H] of [[15, 20, 66, 35], [20, 16, 90, 55]]) {
    const spec = { ratio: i, OD, H, hollow: null, mods: [0.4, 0.6, 0.5, 0.8, 0.7, 1.0], betas: [0, 12], relaxInteger: true, ratioTolPct: 5 };
    const res = await V2.run(base(T, i, OD, H), spec, ENV);
    const tag = `${T}/${i}/Ø${OD}/${H}`;
    // B4: 정수 목표는 완화 요청이 와도 단별 정수비 엄격 유지, ±1% 초과 허용 금지
    assert.equal(res.strictInteger, true, `B4 ${tag} 정수 목표 완화 차단`);
    for (const r of res.recommendations) assert.ok(Math.abs(r.ratio - i) / i <= 0.01 + 1e-9, `B4 ${tag} 감속비 ±1%`);
    const roles = res.recommendations.filter(r => r.roleId);
    // B2: 대표안 중복 금지 + 빠진 역할은 missingRoles로 명시
    assert.equal(new Set(roles.map(key)).size, roles.length, `B2 ${tag} 대표안 중복`);
    assert.equal(roles.length + res.missingRoles.length, 3, `B2 ${tag} 역할 3개 = 표시 + 공석`);
    // B1: 경량안 질량 최소, 고토크안 정격 최대
    const light = roles.find(r => r.roleId === 'light'), high = roles.find(r => r.roleId === 'high');
    if (light) for (const r of roles) assert.ok(r.mass >= light.mass - 1e-12, `B1 ${tag} 경량안 질량 최소`);
    if (high) for (const r of roles) assert.ok(r.cap <= high.cap + 1e-12, `B1 ${tag} 고토크안 정격 최대`);
    const std = roles.find(r => r.roleId === 'standard');
    if (std && high) assert.ok(std.mass <= high.mass + 1e-12, `B1 ${tag} 표준안이 고토크안보다 무겁지 않음`);
    // B5: 분리 비교가 있으면 실제로 더 가벼워야 함
    if (res.separateComparison) assert.ok(res.separateComparison.separate.massG < res.separateComparison.shared.massG, `B5 ${tag}`);
    // B7: 미달안 전부 개선(What-if) 데이터 보유 (4위 이후 포함)
    for (const r of res.recommendations) if (!r.fullyFeasible) assert.equal(r.whatIf.length, 6, `B7 ${tag} rank ${r.rank} What-if`);
    const sum = roles.map(r => `${r.roleId}: 정격 ${r.cap.toFixed(2)} N·m · ${(r.mass * 1000).toFixed(1)} g · ${r.bearing.model}`).join(' | ');
    lines.push(`${tag} [found ${res.coverage.foundCount}, 공석 ${res.missingRoles.map(m => m.roleId).join(',') || '없음'}, 분리비교 ${res.separateComparison ? 'Y' : 'N'}, ${res.ms} ms] ${sum}`);
  }
  lines.forEach(l => console.log(l));
  console.log('release_blockers_test: PASS');
})().catch(e => { console.error(e); process.exit(1); });
