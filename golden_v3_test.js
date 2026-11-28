// 골든 케이스 3건(H2-X 로봇 관절 경량화+고토크) × 추천 v3 회귀 + 표시값 재대입 관문 (TEAM_RULES §2-1-12)
// 조건 출처: work/T1-골든케이스 (값만 인용). 결과가 바뀌면 의도한 변경인지 확인할 것.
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

const GC = [
  { id: 'GC-01', req: { Trated: 45, Tpeak: 111, Temerg: 150, rpm: 3000, lifeH: 5000, ratio: 22.5, Dmax: 76, Lmax: 40, ext: { Fr: 98.11, Fa: 25.54, M: 15.36 },
    duty: [{ torque: 100, time: 20, rpm: 0, mode: 'rated' }, { torque: 70, time: 30, rpm: 0, mode: 'rated' }, { torque: 40, time: 30, rpm: 0, mode: 'rated' }, { torque: 80, time: 20, rpm: 0, mode: 'stop' }] }, minCards: 1 },
  { id: 'GC-02', req: { Trated: 28, Tpeak: 70, Temerg: 95, rpm: 3500, lifeH: 8000, ratio: 20, Dmax: 62, Lmax: 32, ext: { Fr: 88.4, Fa: 92.4, M: 21 },
    duty: [{ torque: 100, time: 20, rpm: 0, mode: 'rated' }, { torque: 60, time: 35, rpm: 0, mode: 'rated' }, { torque: 30, time: 30, rpm: 0, mode: 'rated' }, { torque: 70, time: 15, rpm: 0, mode: 'stop' }] }, minCards: 0 },
  { id: 'GC-03', req: { Trated: 12, Tpeak: 25, Temerg: 35, rpm: 1800, lifeH: 5000, ratio: 6, Dmax: 52, Lmax: 22, ext: { Fr: 90.72, Fa: 44.16, M: 6 },
    duty: [{ torque: 100, time: 15, rpm: 0, mode: 'rated' }, { torque: 60, time: 35, rpm: 0, mode: 'rated' }, { torque: 30, time: 35, rpm: 0, mode: 'rated' }, { torque: 50, time: 15, rpm: 0, mode: 'stop' }] }, minCards: 1 },
];

function base(req) {
  const D = E.defaultDesign();
  D.config.stages = 2;
  D.stages = [structuredClone(D.stages[0]), structuredClone(D.stages[0])];
  D.stages.forEach(s => { s.grade = 6; });
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, structuredClone(req), { s0: 1, SH: 1, SF: 1.4, SHstat: 1, SFstat: 1.2 });
  D.loads.kgMode = 'agma'; D.loads.KA = 1.25;
  return D;
}

(async () => {
  for (const g of GC) {
    const res = await V3.run(base(g.req), { ratio: g.req.ratio, OD: g.req.Dmax, H: g.req.Lmax, hollow: null }, env);
    assert.ok(res.recommendations.length >= g.minCards, `${g.id} 카드 ${res.recommendations.length} ≥ ${g.minCards}`);
    assert.equal(res.recommendations.length + res.missingRoles.length, 3, `${g.id} 역할 3개 = 카드 + 공석`);
    for (const m of res.missingRoles) assert.ok(m.reason && !/^역할 조건 충족안 없음$/.test(m.reason), `${g.id} 공석 사유 구체적: ${m.reason}`);
    for (const r of [...res.recommendations, ...(res.extras || [])]) {
      assert.ok(Math.abs(r.ratio - g.req.ratio) / g.req.ratio <= 1e-6, `${g.id} 감속비 정확 일치`);
      // 표시값 재대입: 카드의 설계를 요구 조건 그대로 다시 판정 → 기어·핀·베어링 전 항목 충족
      const D = structuredClone(r.D);
      const R = E.analyze(D);
      const bad = (R.verdict || []).filter(v => !v.ok && !/효율|백래시|스커핑/.test(v.k));
      const lim = V2.evaluateBearingLimits(r.bearing, D.req);
      assert.equal(bad.length, 0, `${g.id} 재판정 미달: ${bad.map(v => v.k).join(', ')}`);
      assert.ok(lim.extOk, `${g.id} 출력 베어링 외력·수명`);
    }
    console.log(`${g.id}: 카드 ${res.recommendations.map(r => `${r.roleId} ${r.cap.toFixed(1)} N·m`).join(', ') || '없음'} | 공석 ${res.missingRoles.map(m => m.roleId + '(' + m.reason + ')').join(', ') || '없음'}`);
  }
  console.log('golden_v3_test: PASS');
})().catch(e => { console.error(e); process.exit(1); });
