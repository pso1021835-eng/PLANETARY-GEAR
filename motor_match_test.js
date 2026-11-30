// motor_match_test.js — 개선 목록 5번: 감속기 관성·반사 관성·모터 정합·링크 관성 추정 (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js'); globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js'); globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js'); require('./checks.js');
const M = require('./motor-match.js'), DI = require('./duty-import.js');
const C = globalThis.PGDChecks, near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const prep = d => { C.ensure(d); C.applyNeedles(d); return d; };

// 1. 유성 운동학: 캐리어 = 1/i, 유성 절대 자전 = ω_c − (1 − ω_c)·zs/zp (링 고정)
const D = prep(E.defaultDesign()), R = E.analyze(D), parts = globalThis.PGD3D.partsList(R, D);
const g = R.ctx.stages[0].geo, k = M.stageKin(g);
near(k.wc, 1 / g.ratio, 1e-12, '캐리어 속도');
near(k.wp, 1 / g.ratio - (1 - 1 / g.ratio) * g.parts[0].z / g.parts[1].z, 1e-12, '유성 자전');
// 링과 맞물림 점 속도 0 확인: 공전 속도 = 자전 × 유성 피치 반경 (방향 반대)
near(k.wc * k.a + k.wp * g.parts[1].d / 2 * (g.meshes[0].center / ((g.parts[0].d + g.parts[1].d) / 2)), 0, 0.02 * k.wc * k.a, '링 접점 속도 ≈ 0');

// 2. 감속기 관성: 항목 합 = 합계, 썬 항 = ½m(ri²+ro²), 모두 양수
const gb = M.gearboxInertia(R, D, parts);
near(gb.rows.reduce((s, r) => s + r.J, 0), gb.J, 1e-15, '합계');
assert.ok(gb.rows.length >= 5 && gb.rows.every(r => r.J > 0));
const sun = parts.find(p => p.id === 'sun1'), rs = (g.parts[0].da + g.parts[0].df) / 4, rb = (+D.stages[0].sunBore || 0) / 2;
near(gb.rows.find(r => r.name === '썬').J, 0.5 * sun.mass * (rs * rs + rb * rb) * 1e-6, 1e-15, '썬 관성');

// 3. 2단이면 2단 부품은 (1/i1)² 로 줄어든다: 같은 단 두 번 → 2단 기여 = 1단 기여 / i1²
const D2 = E.defaultDesign(); D2.config.stages = 2; D2.config.sharedRing = false;
D2.stages = [structuredClone(D2.stages[0]), structuredClone(D2.stages[0])]; D2.materials = [...D2.materials.slice(0, 3), ...D2.materials.slice(0, 3)];
prep(D2); const R2 = E.analyze(D2), gb2 = M.gearboxInertia(R2, D2, globalThis.PGD3D.partsList(R2, D2));
const st = n => gb2.rows.filter(r => r.stage === n && r.name === '썬')[0].J;
near(st(2) / st(1), 1 / R2.ctx.stages[0].geo.ratio ** 2, 1e-9, '2단 썬 환산');

// 4. 모터 정합: 반사 관성 = JL/i², 관성비, 연속·피크(가속 포함)·속도 판정, 2관성 공진
const o = M.match(R, D, parts, { J: 0.05, Tc: 5, Tp: 10, nmax: 6000 }, { J: 0.01, acc: 100 });
near(o.JLreflected, 0.01 / R.ratio ** 2, 1e-15, '반사 관성');
near(o.inertiaRatio, o.JLreflected / (0.05e-4 + gb.J), 1e-9, '관성비');
near(o.checks[0].v, D.req.Trated / R.ratio / R.eff.total, 1e-12, '연속 토크');
near(o.checks[1].v, D.req.Tpeak / R.ratio / R.eff.total + (o.Jrot + o.JLreflected) * 100 * R.ratio, 1e-12, '피크 + 가속');
const K = R.stiffness.NmPerArcmin * 10800 / Math.PI, J1 = o.Jrot * R.ratio ** 2;
near(o.fn, Math.sqrt(K * (J1 + 0.01) / (J1 * 0.01)) / 2 / Math.PI, 1e-6, '2관성 공진');
assert.ok(o.fn > o.fLink, '공진 > 모터 고정 링크 고유진동수');
assert.equal(M.match(R, D, parts).checks.length, 0, '입력 없으면 판정 없음');

// 5. 링크 관성 추정: 알려진 J·중력·마찰로 만든 기록에서 J 복원 (CSV 왕복 포함)
const Jtrue = 0.035, rad = Math.PI / 180;
const head = 'time_s,joint,target_deg,traj_ref_deg,actual_deg,displacement_deg,velocity_deg_s,output_torque_Nm';
const rows = [head];
for (let i = 0; i < 4000; i++) {
  const t = i * 0.001, q = 40 * Math.sin(2 * Math.PI * 0.8 * t) + 15 * Math.sin(2 * Math.PI * 2.1 * t);
  const w = 40 * 2 * Math.PI * 0.8 * Math.cos(2 * Math.PI * 0.8 * t) + 15 * 2 * Math.PI * 2.1 * Math.cos(2 * Math.PI * 2.1 * t);
  const a = -40 * (2 * Math.PI * 0.8) ** 2 * Math.sin(2 * Math.PI * 0.8 * t) - 15 * (2 * Math.PI * 2.1) ** 2 * Math.sin(2 * Math.PI * 2.1 * t);
  const tau = Jtrue * a * rad + 2.4 * Math.cos(q * rad) + 0.15 * Math.sign(w);
  rows.push([t.toFixed(4), 'j', 0, 0, q.toFixed(5), 0, w.toFixed(5), tau.toFixed(6)].join(','));
}
const P = DI.parseRobotCsv(rows.join(String.fromCharCode(10)));
assert.ok(P.series.j.pos.every(Number.isFinite), '각도 열 읽음');
const est = M.estimateLinkInertia(P.series.j);
near(est.J, Jtrue, 0.03 * Jtrue, '링크 관성 복원 (3 %)');
near(est.gravity, 2.4, 0.05, '중력 진폭'); near(est.coulomb, 0.15, 0.03, '쿨롱 마찰');
assert.ok(est.ok && est.r2 > 0.99);
// 각도 열이 없는 CSV(이전 형식)도 동작
const noPos = DI.parseRobotCsv(rows.map(r => r.split(',').map((c, j) => j === 4 ? '' : c).join(',')).join(String.fromCharCode(10)));
assert.ok(M.estimateLinkInertia(noPos.series.j).usedPos === false);

// 6. 기록 기준 모터축 토크: 관성 0·효율 1이면 RMS = 출력 RMS / i
const mf = M.motorFromSeries(P.series.j, { ratio: 10, eta: 1, Jrot: 0 }), st0 = DI.stats(P.series.j);
near(mf.rms, st0.rms / 10, 0.01 * st0.rms / 10, '모터 RMS = 출력 RMS / i');
assert.ok(M.motorFromSeries(P.series.j, { ratio: 10, eta: 1, Jrot: 1e-4 }).rms > mf.rms, '가속 토크가 더해짐');

console.log(`motor match: all passed (감속기 관성 ${(gb.J * 1e4).toFixed(4)} kg·cm², 링크 관성 복원 ${est.J.toFixed(4)} / ${Jtrue}, 공진 ${o.fn.toFixed(0)} Hz)`);
