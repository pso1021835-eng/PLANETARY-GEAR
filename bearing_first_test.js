// 베어링 기준 자동 설계 (AD-2): 목표 정격 M0/3, M0 = C0·dp/(2000·s0).
const assert = require('assert');
const E = require('./engine.js'); globalThis.PGDBearings = require('./bearings.js');
require('./carrier-geometry.js'); require('./viewer3d.js'); require('./checks.js');
const REC = require('./recommend.js'), BF = require('./bearing-first.js'), Q = require('./request.js');
const env = { E, C: globalThis.PGDChecks, REC, PG: globalThis.PGD3D };
const near = (a, b, t, m) => assert(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
(async () => {
  // 1) 의뢰서 PGD-REQ-3
  let q = Q.parseBF({ I7: 25, B1: 'THK RU42', I3: 3000 });
  assert(q.ok, JSON.stringify(q.errors)); assert.strictEqual(q.bearing.model, 'RU42'); assert.strictEqual(q.shift, false); assert.strictEqual(q.shared, false); assert.strictEqual(q.gap, 3);
  near(q.derived.M0, 8350 * 41.5 / 2000, 1e-6, 'M0'); near(q.derived.Trated, q.derived.M0 / 3, 1e-6, '정격');
  // 이전 PGD-REQ-3에 κ=1을 넣으면 세 요구 토크가 모두 M0=106.1로 저장됐다.
  const reported = { ...q.bearing, dp: 40, C0: 5305 };
  const oldRequest = Q.parseBF({ I7: 5, B1: 'RU42', I3: 3000, K1: 1 }, { findBearing: () => reported });
  assert(oldRequest.ok); near(oldRequest.derived.M0, 106.1, 1e-6, '한계');
  near(oldRequest.derived.Trated, 106.1 / 3, 1e-6, 'K1=1도 요구 정격 M0/3');
  near(oldRequest.derived.Tpeak, 2 * 106.1 / 3, 1e-6, '피크');
  const oldDesign = { req: { Trated: 106.1, Tpeak: 106.1, Temerg: 106.1 },
    outBearing: reported, meta: { method: 'bearing-first', request: { Trated: 106.1, kappa: 1, s0: 1 } } };
  assert(!BF.migrateLegacyLimit({ ...oldDesign, req: { ...oldDesign.req, Trated: 35.8 } }), '수동 지정된 정격 보존');
  assert(BF.migrateLegacyLimit(oldDesign)); assert(!BF.migrateLegacyLimit(oldDesign), '재적용은 무효');
  near(oldDesign.req.Trated, 106.1 / 3, 1e-9, '기존 설계 정격 보정');
  near(oldDesign.req.Tpeak, 2 * 106.1 / 3, 1e-9, '기존 설계 피크 보정');
  near(oldDesign.req.Temerg, oldDesign.req.Tpeak, 1e-9, '기존 설계 최대 판정 하중은 피크');
  near(oldDesign.meta.request.bearingLimit, 106.1, 1e-9, '기존 설계 베어링 상한');
  assert(!Q.parseBF({ I7: 25, B1: 'XX999', I3: 3000 }).ok, '없는 형번');
  assert(!Q.parseBF({ I7: 25, B1: 'RU42', I3: 3000, O1: '아마' }).ok, 'Y/N');
  assert.strictEqual(Q.parseBF({ I7: 25, B1: 'RU42', I3: 3000, O1: 'Y', O2: 'y' }).shared, true);
  // 2) 링 분리 · 전위 0
  let r = await BF.run(q, env);
  assert.strictEqual(r.status, 'ok', r.error); assert(r.top.length >= 3 && r.top.length <= 5);
  for (const x of r.top) {
    const st = x.stages, last = st[st.length - 1], dRing = last.m * last.R / Math.cos(12 * Math.PI / 180);
    assert(dRing >= 41.5 - 2.5 * last.m / Math.cos(12 * Math.PI / 180) - 1e-9, `링 피치원 ${dRing} ≥ 롤러 피치원 근처`);
    assert(x.OD <= 70 + 1e-6, `2단 링 외경 ${x.OD} ≤ 베어링 외경 70`);
    assert(x.D.materials.every(m => m.family === 'NV'), '기본 재료 SCM440 이온질화');
    assert.strictEqual(x.type, 'sep'); assert(x.ring1 <= x.OD + 1e-6, '1단 링 외경 ≤ 2단');
    assert(st.every(o => !o.profile || [o.profile.xs, o.profile.xp, o.profile.xr].every(v => v === 0)), '전위 0');
    near(x.ratio, 25, 0.25 + 1e-9, '감속비 ±1 %'); near(x.L, x.bs[0] + 3 + x.bs[1], 1e-9, '길이 = b1 + 간격 + b2');
    near(x.OD, x.R.ctx.stages[1].geo.rims[2].diameter, 1e-9, '외경 = 2단 링 림 포함');
    assert.strictEqual(x.D.outBearing.model, 'RU42'); assert(x.cap > 0 && x.stageCap.length === 2);
    near(x.D.req.Trated, r.bt.M0 / 3, 1e-9, '적용안 정격');
    near(x.D.req.Tpeak, 2 * r.bt.M0 / 3, 1e-9, '적용안 피크');
    near(x.D.req.Temerg, x.D.req.Tpeak, 1e-9, '적용안 최대 판정 하중은 피크');
    near(x.D.meta.request.bearingLimit, r.bt.M0, 1e-9, '적용안 베어링 상한');
    assert(x.rootCapacity > 0);
    assert.strictEqual(x.fails.includes('베어링 한계에서 치근 정적 굽힘 미달'), x.rootAtLimit.SF < 1.2); // 비상 SF ≥ 1.2 (사용자 Q3)
  }
  for (let k = 1; k < r.top.length; k++) {
    const a = r.top[k - 1], b = r.top[k];
    assert(Number(a.rootAtLimit.ok) >= Number(b.rootAtLimit.ok), '치근 한계 충족 우선');
    if (a.rootAtLimit.ok === b.rootAtLimit.ok) assert(Math.round(a.cap * 10) >= Math.round(b.cap * 10), '한계 토크 순');
  }
  // 침탄 연삭 옵션 (O3): 같은 베어링에서 한계 토크가 오른다 (ISO).
  { const c = await BF.run(Q.parseBF({ I7: 25, B1: 'THK RU42', I3: 3000, O3: 'Y' }), env); assert.strictEqual(c.status, 'ok'); assert(c.top[0].D.materials.every(m => m.family === 'Eh'));
    assert(c.top[0].cap > r.top[0].cap); }
  // 3) 링 공유 + 전위 탐색
  r = await BF.run(Q.parseBF({ I7: 25, B1: 'THK RU42', I3: 3000, O1: 'Y', O2: 'Y' }), env);
  assert.strictEqual(r.status, 'ok', r.error); assert(r.top.every(x => x.type === 'shared' && x.D.config.sharedRing && x.stages[0].R === x.stages[1].R && x.stages[0].m === x.stages[1].m));
  // 4) 1단 (감속비 ≤ 10)
  r = await BF.run(Q.parseBF({ I7: 5, B1: 'THK RU42', I3: 3000 }), env);
  assert.strictEqual(r.status, 'ok', r.error); assert(r.top.some(x => x.type === 'one'));
  console.log('bearing-first autodesign: passed');
})().catch(e => { console.error(e); process.exit(1); });
