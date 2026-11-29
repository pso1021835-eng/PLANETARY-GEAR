// 한계 DB 생성기 (사용자 승인 2026-11-29): 감속비별로 (조합·치폭·출력 베어링) 점을 전 항목 검증해 저장
// → 탐색 모드에서 "이 직경·길이 안의 최대 허용 정격"을 즉시·정확하게 조회.
// 기준(가정값): ISO 6급 · KA 1.25 · 20,000 h · 입력 2000 rpm · 피크 ×2 · 비상 ×3 · 외력 Fr 4T/Fa 1.5T/M 0.5T
// 사용: node tools/build-limit-db.cjs [출력=limit-db.js] [워커수] [--ratios 16,25]
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const root = path.resolve(__dirname, '..');

function load() {
  const E = require(path.join(root, 'engine.js'));
  globalThis.PGD = E;
  globalThis.PGDBearings = require(path.join(root, 'bearings.js'));
  globalThis.PGDCarrier = require(path.join(root, 'carrier-geometry.js'));
  require(path.join(root, 'viewer3d.js'));
  require(path.join(root, 'checks.js'));
  const V2 = require(path.join(root, 'recommend-v2.js'));
  const V3 = require(path.join(root, 'recommend-v3.js'));
  const DB = require(path.join(root, 'stage-db.js'));
  return { E, V2, V3, DB };
}
const BASIS = { grade: 6, KA: 1.25, lifeH: 20000, rpm: 2000, peak: 2, emerg: 3, ext: 'Fr 4T / Fa 1.5T / M 0.5T', version: 'limit-1' };

function baseDesign(E) {
  const D = E.defaultDesign();
  D.config.stages = 2;
  D.stages = [structuredClone(D.stages[0]), structuredClone(D.stages[0])];
  D.stages.forEach(s => { s.grade = BASIS.grade; });
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, { s0: 1, lifeH: BASIS.lifeH, rpm: BASIS.rpm, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
  D.loads.kgMode = 'agma'; D.loads.KA = BASIS.KA;
  return D;
}

if (isMainThread) {
  const args = process.argv.slice(2);
  const pos = args.filter(a => !a.startsWith('--') && !/^[\d.,]+$/.test(a) || /\.js$/.test(a));
  const out = path.resolve(pos[0] || path.join(root, 'limit-db.js'));
  const nW = +(args.find(a => /^\d+$/.test(a)) || Math.max(1, os.cpus().length - 2));
  const { V3, DB } = load();
  const rIdx = args.indexOf('--ratios');
  const ratios = rIdx >= 0 ? args[rIdx + 1].split(',').map(Number) : V3.LIMIT_RATIOS;
  const queue = ratios.map((r, i) => i);
  const rowsOut = [], bearings = [];
  const t0 = Date.now();
  let active = 0, stats = [];
  console.log(`ratios=${ratios.join(',')} workers=${Math.min(nW, ratios.length)}`);
  const finish = () => {
    // 지배 제거: 같은 감속비에서 외경·길이·질량이 모두 작거나 같고 정격이 크거나 같은 점이 있으면 삭제
    const byR = new Map();
    for (const r of rowsOut) { if (!byR.has(r[0])) byR.set(r[0], []); byR.get(r[0]).push(r); }
    const kept = [];
    for (const list of byR.values()) {
      list.sort((x, y) => y[1] - x[1]);
      const front = [];
      for (const p of list) {
        if (front.some(q => q[3] <= p[3] + 1e-9 && q[4] <= p[4] + 1e-9 && q[2] <= p[2] + 1e-9 && q[1] >= p[1] - 1e-9)) continue;
        front.push(p);
      }
      kept.push(...front);
    }
    const db = { schema: 'pgd-limit-db/1', basis: BASIS, generatedAt: new Date().toISOString(), stageDbAt: DB.generatedAt, ratios, bearings,
      cols: ['ri', 'T', 'massG', 'OD', 'H', 'a', 'b', 'b1', 'b2', 'brg'], rows: kept };
    const body = JSON.stringify(db);
    fs.writeFileSync(out, `/* 자동 생성: node tools/build-limit-db.cjs — 직접 수정 금지 */\n(function (root) { const db = ${body};\n  if (typeof module !== 'undefined') module.exports = db; else root.PGDLimitDB = db; })(typeof self !== 'undefined' ? self : this);\n`);
    console.log(`limit-db: 계산 ${rowsOut.length}점 → 저장 ${kept.length}점, ${((Date.now() - t0) / 1000).toFixed(0)} s, ${(fs.statSync(out).size / 1024).toFixed(0)} KB → ${out}`);
    console.log(stats.sort((a, b) => a.ratio - b.ratio).map(s => `i${s.ratio}: 짝 ${s.pairs} 점 ${s.points} (${s.sec}s)`).join(' | '));
  };
  const spawn = () => {
    if (!queue.length) { if (!active) finish(); return; }
    const ri = queue.shift();
    active++;
    const wk = new Worker(__filename, { workerData: { ri, ratio: ratios[ri] } });
    wk.on('message', m => {
      for (const p of m.points) {
        let bi = bearings.indexOf(p.brg);
        if (bi < 0) { bearings.push(p.brg); bi = bearings.length - 1; }
        rowsOut.push([ri, p.T, p.massG, p.OD, p.H, p.a, p.b, p.b1, p.b2, bi]);
      }
      stats.push(m.stat);
      console.log(`  i=${m.stat.ratio} 완료: 점 ${m.stat.points} (${m.stat.sec}s)`);
    });
    wk.on('error', e => { console.error('worker error', ratios[ri], e.message); });
    wk.on('exit', () => { active--; spawn(); });
  };
  for (let w = 0; w < Math.min(nW, ratios.length); w++) spawn();
} else {
  const { E, V2, V3, DB } = load();
  const env = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller, V2, stageDB: DB };
  const { ri, ratio } = workerData;
  const t0 = Date.now();
  const all = V3.loadRows(DB);
  const idx = new Map(all.map((r, i) => [r, i]));
  const rows = all.filter(r => V3.RULE.mods.some(m => Math.abs(r.m - m) < 1e-9));
  const brgList = env.bearings.filter(b => b.C0 > 0 && V2.bearingSupplyTier(b) <= 5);
  const base = baseDesign(E);
  const pairs = V3.limitPairs(rows, ratio);
  const points = [];
  for (const p of pairs) {
    const { st, widths, bearings } = V3.limitVariants(p, brgList, V2);
    for (const brg of bearings) {
      for (const bs of widths) {
        let hit = null;
        try { hit = V3.limitPoint(base, st, p.type, bs, brg, env, V2); } catch (_) { hit = null; }
        if (!hit) continue;
        points.push({ T: +hit.T.toFixed(2), massG: Math.round(hit.mass * 1000), OD: +hit.OD.toFixed(1), H: +hit.H.toFixed(1),
          a: idx.get(p.a), b: p.b ? idx.get(p.b) : -1, b1: bs[0], b2: p.b ? bs[1] : 0, brg: brg.model });
      }
    }
  }
  parentPort.postMessage({ points, stat: { ratio, pairs: pairs.length, points: points.length, sec: ((Date.now() - t0) / 1000).toFixed(0) } });
}
