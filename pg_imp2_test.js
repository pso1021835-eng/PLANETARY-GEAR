// PG-IMP-2 회귀 테스트: ①~⑨ 수정·완화·연동 규약 검증
'use strict';
const assert = require('node:assert/strict');
const E = require('./engine.js');
globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js');
globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js');
require('./checks.js');
const V2 = require('./recommend-v2.js');
const V3 = require('./recommend-v3.js');
const BF = require('./bearing-first.js');
const DB = require('./stage-db.js');
const env = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller, V2, stageDB: DB };

function base(T, i, OD, H) {
  const D = E.defaultDesign();
  D.config.stages = 2;
  D.stages = [structuredClone(D.stages[0]), structuredClone(D.stages[0])];
  D.stages.forEach(s => { s.grade = 6; });
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, {
    Trated: T, Tpeak: 2 * T, Temerg: 3 * T, s0: 1, ratio: i, Dmax: OD, Lmax: H, lifeH: 20000, rpm: 2000,
    ext: { Fr: 4 * T, Fa: 1.5 * T, M: 0.5 * T }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
  });
  D.loads.kgMode = 'agma'; D.loads.KA = 1.25;
  return D;
}

(async () => {
  // ③ 무전위 필터 누락 8행 복구 확인
  const rows = V3.loadRows(DB);
  const badZero = rows.filter(r => r.shift && Math.abs(r.xs) <= 1e-6 && Math.abs(r.xp) <= 1e-6 && Math.abs(r.xr) <= 1e-6);
  assert.equal(badZero.length, 0, '③ 물리 전위 0인 행은 shift=false여야 함');
  const zeroCount = rows.filter(r => !r.shift).length;
  // 단 DB 재생성(전위 규칙 shift-2, 2026-11-30) 뒤에는 오표시 8행이 생성 단계에서 바로 잡혀 무전위 행 = 전위값이 모두 0인 행
  const physZero = rows.filter(r => Math.abs(r.xs) <= 1e-6 && Math.abs(r.xp) <= 1e-6 && Math.abs(r.xr) <= 1e-6).length;
  assert.equal(zeroCount, physZero, `③ 무전위 행 수 = 물리 전위 0인 행 수 (실제 ${zeroCount} / ${physZero})`);
  assert.ok(zeroCount >= 7740, `③ 무전위 행 수 유지 (${zeroCount})`);

  // ① why() 공석 사유에 거짓 '1단 링이 2단보다 커지는 조합만 남음' 미노출 확인
  {
    const res = await V3.run(base(50, 9, 55, 30), { ratio: 9, OD: 55, H: 30, hollow: null }, env);
    for (const m of res.missingRoles) {
      assert.ok(!m.reason.includes('1단 링이 2단보다'), `① 거짓 stage1Big 사유 제거: ${m.roleId}=${m.reason}`);
    }
  }

  // ④ v2 allowShift=false 전달 준수 확인
  {
    const res = await V2.run(base(15, 16, 90, 55), { ratio: 16, OD: 90, H: 55, hollow: null, allowShift: false, mods: [0.4, 0.6] }, env);
    assert.ok(res.recommendations.length > 0, '④ 무전위 추천안 존재');
    for (const r of res.recommendations) {
      assert.equal(r.shiftApplied, false, '④ allowShift=false 시 전위 기어 미포함');
    }
  }

  // ⑤ 베어링 피치 밴드 설정값 노출(v2 · bearing-first 통일)
  assert.equal(V2.RULE.ringPitchBandOnly, false, '⑤ v2 기본값 물리 간섭만 차단');
  assert.equal(BF.RULE.ringPitchBandOnly, false, '⑤ bearing-first 기본값 물리 간섭만 차단');

  // ⑥⑦⑧ 완화 설정값 노출 확인 (strict vs relaxed)
  assert.equal(V3.RULE.allowTier6Fallback, true, '⑥ 6순위 베어링 공석 폴백 기본 활성');
  assert.equal(V3.RULE.lightMassGapFallback, 0.10, '⑦ 경량-표준 질량차 폴백 기본 10%');
  assert.equal(V3.RULE.bPerD1Fallback, 1.25, '⑧ 치폭 상한 폴백 기본 1.25·d썬');

  // PG-IMP-1 연동: base.stages[i].sunBearing 보존 확인
  {
    const b0 = base(20, 16, 90, 55);
    b0.stages[0].sunBearing = { kind: 'custom-test', d: 10 };
    const cand = {
      beta: 0, type: 'shared', bearing: env.bearings[0], lim: V2.evaluateBearingLimits(env.bearings[0], b0.req),
      stages: [
        { m: 0.6, s: 20, p: 20, R: 60, n: 3, beta: 0, ratio: 4, profile: { xs: 0, xp: 0, xr: 0 } },
        { m: 0.6, s: 20, p: 20, R: 60, n: 3, beta: 0, ratio: 4, profile: { xs: 0, xp: 0, xr: 0 } },
      ],
    };
    const D = V2.buildDesign(b0, { ratio: 16, OD: 90, H: 55, hollow: null }, cand, [6, 6], { grade: 6 }, E);
    assert.deepEqual(D.stages[0].sunBearing, { kind: 'custom-test', d: 10 }, 'PG-IMP-1 sunBearing 보존');
    assert.ok(D.stages[1].carrier.pocketR <= 2.0, '⑨ 자동 포켓 R ≤ 2.0 mm (유성 이끝 간섭 방지)');
  }

  console.log('pg_imp2_test: ALL PASS');
})();
