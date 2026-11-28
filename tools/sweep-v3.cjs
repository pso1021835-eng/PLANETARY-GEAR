// D010 추천 v3 입력 격자 전수 계산 → 3안별 지배 부품·취약 부위·공석 사유 (사용자 2026-11-28)
// 사용: node tools/sweep-v3.cjs <출력.jsonl> [워커수]
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const root = path.resolve(__dirname, '..');

const GRID = {
  T: [1, 3, 5, 10, 20, 50, 100],
  i: [10, 16, 25, 36, 50],
  OD: [40, 60, 80, 100, 120],
  L: [10, 30, 55, 80, 100],
  hollow: [0, 10, 20],
};

if (isMainThread) {
  const out = path.resolve(process.argv[2] || 'sweep-v3.jsonl');
  const nW = +(process.argv[3] || Math.max(1, os.cpus().length - 2));
  const cases = [];
  for (const T of GRID.T) for (const i of GRID.i) for (const OD of GRID.OD) for (const L of GRID.L) for (const h of GRID.hollow) cases.push([T, i, OD, L, h]);
  const fd = fs.openSync(out, 'w');
  let next = 0, done = 0;
  const t0 = Date.now();
  console.log(`cases=${cases.length} workers=${nW}`);
  for (let w = 0; w < nW; w++) {
    const wk = new Worker(__filename, { workerData: { root } });
    const feed = () => { if (next < cases.length) wk.postMessage(cases[next++]); else wk.postMessage(null); };
    wk.on('message', rec => {
      fs.writeSync(fd, JSON.stringify(rec) + '\n');
      done++;
      if (done % 100 === 0) console.log(`${done}/${cases.length} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      feed();
    });
    wk.on('exit', () => { if (done >= cases.length) { /* noop */ } });
    feed();
  }
  process.on('exit', () => { fs.closeSync(fd); console.log(`done ${done} in ${((Date.now() - t0) / 1000).toFixed(0)} s → ${out}`); });
} else {
  const r = workerData.root;
  const E = require(path.join(r, 'engine.js'));
  globalThis.PGD = E;
  globalThis.PGDBearings = require(path.join(r, 'bearings.js'));
  globalThis.PGDCarrier = require(path.join(r, 'carrier-geometry.js'));
  require(path.join(r, 'viewer3d.js'));
  require(path.join(r, 'checks.js'));
  const V2 = require(path.join(r, 'recommend-v2.js'));
  const V3 = require(path.join(r, 'recommend-v3.js'));
  const DB = require(path.join(r, 'stage-db.js'));
  const env = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller, V2, stageDB: DB };
  const base = (T, i, OD, H) => {
    const D = E.defaultDesign();
    D.config.stages = 2;
    D.stages = [structuredClone(D.stages[0]), structuredClone(D.stages[0])];
    D.stages.forEach(s => { s.grade = 6; });
    D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
    Object.assign(D.req, { Trated: T, Tpeak: 2 * T, Temerg: 3 * T, s0: 1, ratio: i, Dmax: OD, Lmax: H, lifeH: 20000, rpm: 2000,
      ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
    D.loads.kgMode = 'agma'; D.loads.KA = 1.25;
    return D;
  };
  // 취약 부위: 판정 항목 중 여유(계산값/기준, 상한형은 기준/계산값)가 가장 작은 2개
  const weakest = R => (R.verdict || []).filter(v => Number.isFinite(v.value) && Number.isFinite(v.target) && v.target > 0 && !/효율|백래시/.test(v.k))
    .map(v => ({ k: v.k, r: v.max ? v.target / v.value : v.value / v.target }))
    .sort((a, b) => a.r - b.r).slice(0, 2).map(x => `${x.k} ${x.r.toFixed(2)}`);
  parentPort.on('message', async c => {
    if (!c) { process.exit(0); }
    const [T, i, OD, L, h] = c;
    const t0 = Date.now();
    let rec;
    try {
      const res = await V3.run(base(T, i, OD, L), { ratio: i, OD, H: L, hollow: h }, env);
      rec = { c, ms: Date.now() - t0, cards: res.recommendations.map(r => ({
        role: r.roleId, cap: +r.cap.toFixed(2), massG: Math.round(r.mass * 1000), ringOD: +r.ringOD.toFixed(1), H: +r.H.toFixed(1),
        gov: r.gov || r.R?.reducerGov || '', weak: weakest(r.R), brg: r.bearing?.model,
        st: r.stages.map(s => `m${s.m} ${s.s}/${s.p}/${s.R}x${s.n} b${s.b}`).join(' + '), type: r.type,
      })), missing: res.missingRoles.map(m => ({ role: m.roleId, reason: m.reason })), tried: res.tried, diag: res.diag };
    } catch (e) { rec = { c, ms: Date.now() - t0, error: e.message }; }
    parentPort.postMessage(rec);
  });
}
