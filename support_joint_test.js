// support_joint_test.js — 사용자 지적 5·10·11 (CLD, 2026-11-30): 썬 지지 반력·수명, 결합 방식 자동 전환, 숨은 제약 목록
const assert = require('node:assert/strict');
const E = require('./engine.js'); globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js'); globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js'); require('./checks.js');
const C = globalThis.PGDChecks, near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const prep = d => { C.ensure(d); C.applyNeedles(d); return d; };

// 1. 썬 지지 반력: 반경 = (Kγ−1)·Fn·n/(n−1), 축 = n·Ft·tanβ (스퍼 0)
const D = prep(E.defaultDesign()), R = E.analyze(D), s = R.sunSupport[0], so = R.rated.stages[0], st = R.ctx.stages[0];
const Fn = so.Ft / Math.cos(st.geo.meshes[0].at ?? st.geo.at), n = st.st.n;
near(s.rated.Fr, (so.Kg - 1) * Fn * n / (n - 1), 1e-9, '반경 반력'); assert.equal(s.rated.Fa, 0, '스퍼 축력 0');
const H = E.defaultDesign(); H.stages[0].beta = 12; H.stages[0].sunBearing = { model: '6802' }; prep(H);
const RH = E.analyze(H), sh = RH.sunSupport[0];
near(sh.rated.Fa, n * RH.rated.stages[0].Ft * Math.tan(12 * Math.PI / 180), 1e-9, '헬리컬 축력');
// 2. 수명·정적: 6802 C 2280 N, P = X·Fr + Y·Fa, L10h = (C/P)³·10⁶/(60·rpm)
const P = E.dgbbP(sh.rated.Fr, sh.rated.Fa, 1260).P;
near(sh.selected.L10h, (2280 / P) ** 3 * 1e6 / (60 * sh.rpm), 1e-6 * sh.selected.L10h, 'L10h');
assert.ok(sh.selected.s0 > 1 && sh.suggest, '정적·추천 형번');
assert.equal(E.dgbbP(100, 0, 1000).P, 100, '축력 0이면 P = Fr');
assert.ok(E.dgbbP(100, 200, 1000).P > 100, '축력이 크면 P 증가');
// 기존 계산 불변: 썬 지지 출력은 추가 항목일 뿐
assert.ok(Number.isFinite(R.capacityLife));

// 3. 결합 자동 전환: 모터축 결합을 일부러 약하게 → 추천 평가에서 다른 방식으로 바뀌고 2-6 충족
const V2 = require('./recommend-v2.js');
const W = E.defaultDesign(); W.stages = W.stages.slice(0, W.config.stages); prep(W); W.struct.s1motor = 'flange'; W.struct.s1Dim = { ...W.struct.s1Dim, n: 1, bd: 0.5, pcd: 3 };
const RW = E.analyze(W), CK0 = C.compute(RW, W, {});
assert.equal(CK0['2-6'].ok, false, '약한 플랜지는 미달');
const env = { E, C, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller, V2 };
const ev = V2.evaluateDesign ? V2.evaluateDesign(W, { ratio: RW.ratio, OD: 0, H: 0 }, { stages: [], bearing: { maker: 'test', model: 'x' }, beta: 0, type: 'one' }, W.stages.map(x => x.b), {}, env) : null;
if (ev) {
  assert.notEqual(W.struct.s1motor, 'flange', '다른 결합으로 전환');
  assert.equal(W.struct.jointAuto.s1motor.from, 'flange');
  assert.notEqual(C.compute(E.analyze(W), W, {})['2-6'].ok, false, '전환 후 2-6 충족');
}

// 4. 숨은 제약 목록: 137개, 근거 종류 3가지, 오늘 바뀐 항목 표시
const K = require('./constraints.js');
assert.equal(K.rows.length, 137);
assert.ok(K.rows.every(r => ['user', 'std', 'assume'].includes(r[6])));
assert.ok(K.rows.find(r => r[0] === 38)[7].includes('shift-rule'));

console.log(`support/joint: all passed (썬 반경 ${s.rated.Fr.toFixed(0)} N, 헬리컬 축 ${sh.rated.Fa.toFixed(0)} N, 6802 L10 ${sh.selected.L10h.toFixed(0)} h, 결합 전환 ${ev ? W.struct.jointAuto.s1motor.to : '미노출'})`);
