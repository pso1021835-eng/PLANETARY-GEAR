// stiffness_thermal_test.js — 니들 포함 비틀림 강성·하중별 강성·로스트모션, 효율 곡선·열평형 (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js'); require('./viewer3d.js'); require('./checks.js');
const C = globalThis.PGDChecks;
const near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const prep = d => { C.ensure(d); C.applyNeedles(d); return d; };
const d = prep(E.defaultDesign()), R = E.analyze(d), S = R.stiffness, T = R.thermal;

// 강성: 니들을 직렬로 더하면 이전 값보다 작고, 하중이 커질수록 단조 증가(비선형 접촉), 단별 직렬 합 정합
assert.ok(S.NmPerArcmin < S.NmPerArcminMeshPinCarrier, '니들 포함 < 제외');
assert.ok(!S.needleMissing, '기본 니들 치수 인식');
for (let i = 1; i < S.atLoad.length; i++) assert.ok(S.atLoad[i].NmPerArcmin > S.atLoad[i - 1].NmPerArcmin, '하중 증가 → 강성 증가');
near(S.atLoad[S.atLoad.length - 1].NmPerArcmin, S.NmPerArcmin, 1e-9, '100 % = 정격 강성');
const s0 = S.stages[0]; near(1 / s0.Kc, 1 / s0.Kmesh + 1 / s0.Knb + 1 / s0.Kcar, 1e-12, '직렬 합');
// 로스트 모션 ≥ 백래시, 탄성분 = 2·0.03·Tr/K(3 %)
assert.ok(S.lostMotion.arcmin[1] >= R.backlash.range[1]);
assert.ok(S.lostMotion.windupArcmin > 0 && S.lostMotion.windupArcmin < 5);
// 니들 치수 없으면 니들 미포함 플래그
const d2 = prep(E.defaultDesign()); d2.stages[0].bearing = { ...d2.stages[0].bearing, name: '사용자 베어링', Dw: undefined };
const S2 = E.analyze(d2).stiffness; assert.ok(S2.needleMissing); near(S2.NmPerArcmin, S2.NmPerArcminMeshPinCarrier, 1e-9, '니들 없으면 이전 값');

// 열: 손실 = 부품 합, 효율 ≤ 치합 효율, ΔT = P/(αA), 기본 듀티(정격 100 %) 평균 손실 = 정격 손실
const c100 = T.curve[T.curve.length - 1];
near(c100.Ploss, c100.parts.mesh + c100.parts.needle + c100.parts.outBearing + c100.parts.seal, 1e-9, '손실 합');
assert.ok(c100.eta <= R.eff.total + 1e-12 && c100.eta > 0.8);
near(T.dTrated, T.Prated / (T.alpha * T.A), 1e-9, 'ΔT');
near(T.Pduty, T.Prated, 1e-6 * T.Prated, '정격 단일 듀티 = 정격 손실');
// 방열 계수 2배 → ΔT 절반
const d3 = prep(E.defaultDesign()); d3.perf.alphaHousing = 30; near(E.analyze(d3).thermal.dTrated, T.dTrated / 2, 1e-6 * T.dTrated, 'α 2배');
// 정지 구간 50 % 듀티 → 평균 손실 절반
const d4 = prep(E.defaultDesign()); d4.req.duty = [{ torque: 100, time: 50, mode: 'rated' }, { torque: 100, time: 50, mode: 'stop', rpm: 0 }];
near(E.analyze(d4).thermal.Pduty, T.Prated / 2, 1e-6 * T.Prated, '정지 50 % → 손실 절반');
console.log(`stiffness/thermal: all passed (강성 ${S.NmPerArcmin.toFixed(1)} N·m/′, 정격 손실 ${T.Prated.toFixed(1)} W)`);
