// 빠른 탐색 vs 전체 조합 탐색 비교 (사용자 Q6-B). node exhaustive_compare.cjs
const E = require('./engine.js'); globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js'); globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js'); require('./checks.js');
const V2 = require('./recommend-v2.js');
const ENV = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller };
function base(T, ratio, OD, H) {
  const D = E.defaultDesign();
  D.config.stages = 2; D.config.sharedRing = false;
  D.stages = [JSON.parse(JSON.stringify(D.stages[0])), JSON.parse(JSON.stringify(D.stages[0]))];
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, { Trated: T, Tpeak: +(T * 2).toFixed(2), Temerg: +(T * 3).toFixed(2), s0: 1, ratio, Dmax: OD, Lmax: H, lifeH: 5000, rpm: 2000, ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
  D.loads.kgMode = 'agma';
  return D;
}
const fmt = r => r ? `${r.roleId || '-'}: ${(+r.cap).toFixed(2)}N·m ${(r.mass*1000).toFixed(0)}g Ø${r.OD}×${(+r.H).toFixed(1)} ${r.bearing?.model || ''}` : '공석';
(async () => {
  for (const [T, i, OD, H] of [[15, 20, 66, 35], [20, 16, 90, 55]]) {
    for (const ex of [false, true]) {
      const t = Date.now();
      const res = await V2.run(base(T, i, OD, H), { ratio: i, OD, H }, ENV, { exhaustive: ex });
      const recs = res.recommendations || [];
      console.log(`${T}/${i}/Ø${OD}/${H} ${ex ? '전체' : '빠른'} ${((Date.now()-t)/1000).toFixed(1)}s | ` + ['light','standard','high'].map(id => fmt(recs.find(r => r.roleId === id))).join(' | '));
    }
  }
})().catch(e => { console.error(e); process.exit(1); });
