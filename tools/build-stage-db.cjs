// D010-B 1단 사전계산 DB 생성기 (사용자 사양 2026-11-28)
// 단 감속비 3~10 (0.5 단위) · 모듈별 잇수 조합 전수 · 치폭 10·m · 유성 3/4/5 · 스퍼/12° 분리
// 링/썬 비는 단 감속비에서 결정 (Zr = (i-1)·Zs). 무전위 배치 불가(유성 잇수 비정수·인접 간섭)일 때만 전위 탐색.
// 기준(가정값): ISO 6급 · KA 1.25 · 20,000 h · 입력 2000 rpm · 기본 재료. 추천 단계에서 실제 조건으로 재검증.
// 사용: node tools/build-stage-db.cjs [출력파일=stage-db.js] [--limit N]
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
const E = require(path.join(root, 'engine.js'));
globalThis.PGD = E;
globalThis.PGDBearings = require(path.join(root, 'bearings.js'));
globalThis.PGDCarrier = require(path.join(root, 'carrier-geometry.js'));
require(path.join(root, 'viewer3d.js'));
require(path.join(root, 'checks.js'));
const V2 = require(path.join(root, 'recommend-v2.js'));
const SR = require(path.join(root, 'shift-rule.js'));   // 전위 선정 규칙(설명 가능) — 2026-11-30
const BRG = globalThis.PGDBearings.crossRoller.find(b => /RA6008/.test(b.model || b.name || '')) || globalThis.PGDBearings.crossRoller[0];
const RAD = Math.PI / 180;

const MODS = [0.4, 0.6, 0.8, 1.0];                    // 사용자 2026-11-29: 자동 탐색 모듈만 (0.5·0.7 제외)
const BETAS = [0, 12];
const NS = [3, 4, 5];
const I_MIN = 3, I_MAX = 10;                           // 단 감속비 범위 (사용자 2026-11-29: 0.5단위 제한 해제 — 두 단의 곱만 요청값과 정확히 일치하면 됨)
const ZMIN = 12, ZR_MAX = 130, ADJ = 2.5, SHIFT_LIMIT = 0.5;
const BASIS = { grade: 6, KA: 1.25, lifeH: 20000, rpm: 2000, bRule: '10m', kgMode: 'agma', version: 'd010-3', stageRatio: 'free 3~10', shiftRule: SR.RULE.version };

const args = process.argv.slice(2);
const out = path.resolve(args.find(a => !a.startsWith('--')) || path.join(root, 'stage-db.js'));
const limitIdx = args.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? +args[limitIdx + 1] : Infinity;

function baseDesign() {
  const D = E.defaultDesign();
  D.config.stages = 1; D.config.sharedRing = false;
  D.stages = [JSON.parse(JSON.stringify(D.stages[0]))];
  D.materials = D.materials.slice(0, 3);
  Object.assign(D.req, { Trated: 1, Tpeak: 2, Temerg: 3, lifeH: BASIS.lifeH, rpm: BASIS.rpm, ext: { Fr: 0, Fa: 0, M: 0 },
    duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
  D.loads.KA = BASIS.KA; D.loads.kgMode = BASIS.kgMode;
  return D;
}
const BASE = baseDesign();

const geomFails = geo => [...geo.errors, ...geo.checks.filter(c => !c.ok && !c.k.includes('ε')).map(c => c.k)];
// 전위 선정: shift-rule.js (유성·링 표준 전위 → 최대 미끄럼률 최소 → 전위량 최소). 이전 방식은 격자의 첫 통과값이었다.
// 1순위 전위가 캐리어·핀 배치 등으로 평가되지 않으면 규칙 순서대로 다음 후보를 쓴다(최대 60개).
function findProfile(st) {
  let ev = null;
  const r = SR.select(E, st, { accept: c => { const e = evaluate({ ...st, xs: c.xs, xp: c.xp, xr: c.xr }); if (e && Number.isFinite(e.rated)) { ev = e; return true; } return false; } });
  return r ? { xs: r.xs, xp: r.xp, xr: r.xr, ev } : null;
}

function evaluate(st) {
  // 추천 엔진과 같은 부품 치수 규칙(유성 보어·핀·니들·캐리어 두께)으로 1단 설계 구성 — 단독(출력단) 기준
  const cand = { beta: st.beta, type: 'sep', bearing: BRG, lim: {},
    stages: [{ m: st.m, s: st.s, p: st.p, R: st.r, n: st.n, ratio: 1 + st.r / st.s, profile: { xs: st.xs, xp: st.xp, xr: st.xr } }] };
  const D = V2.buildDesign(BASE, { ratio: 1 + st.r / st.s, OD: 0, H: 0, hollow: 0 }, cand, [st.b], { grade: BASIS.grade }, E);
  D.req.ext = { Fr: 0, Fa: 0, M: 0 };
  // R-D010B 차단2: 추천 엔진과 같은 니들·유성 베어링 보정 후 판정
  const C = globalThis.PGDChecks;
  if (C) { C.ensure(D); C.applyNeedles(D); }
  const R = E.analyze(D);
  if (R.errors?.length) return null;
  const s = R.ctx?.stages?.[0];
  const OD = s?.geo?.rims?.[2]?.diameter;
  const fatigue = R.capacityLife, stat = R.staticCap;
  // 정격 허용 = min(감속기 정격(기어·유성 베어링 포함), 피크 정적/2, 비상 정적(SH≥1·SF≥1.2)/3)
  const emerg = E.capacity(R.ctx, { rpm: 0, static: true }, { SH: 1, SF: 1.2 });
  const rated = Math.min(Number.isFinite(R.reducerCap) ? R.reducerCap : fatigue, stat / 2, emerg / 3);
  return { OD, fatigue, stat, rated };
}

const rows = [];
const t0 = Date.now();
// --part "beta:m" 로 한 구간만 계산 (병렬 실행 후 --merge 로 합침)
const partIdx = args.indexOf('--part');
const PART = partIdx >= 0 ? args[partIdx + 1].split(':').map(Number) : null;
outer:
for (const beta of BETAS) for (const m of MODS) {
  if (args.includes('--merge')) continue;                 // 합치기만 할 때는 계산 생략
  if (PART && (PART[0] !== beta || PART[1] !== m)) continue;
  for (let S = ZMIN; S <= ZR_MAX / (I_MIN - 1); S++) for (let Rr = Math.ceil((I_MIN - 1) * S - 1e-9); Rr <= Math.min(ZR_MAX, Math.floor((I_MAX - 1) * S + 1e-9)); Rr++) {
    const i = 1 + Rr / S;
    for (const n of NS) {
      if ((S + Rr) % n !== 0) continue;                  // 등간격 조립 조건
      const nominal = (Rr - S) / 2;
      // R-D010B 차단3: 정수 중심값도 무전위 실패 시 P−1 전위 조합 탐색
      const Ps = Number.isInteger(nominal) ? [nominal, nominal - 1] : [Math.floor(nominal), Math.ceil(nominal)];
      let nominalZeroOK = false;
      for (const P of Ps) {
        if (P < ZMIN) continue;
        if (P === nominal - 1 && nominalZeroOK) continue;   // 무전위 성립 시 전위 대안 불필요 (사용자: 배치 불가일 때만 전위)
        const st = { s: S, p: P, r: Rr, n, m, beta, alpha: 20, b: +(10 * m).toFixed(3), xs: 0, xp: 0, xr: 0 };
        let shift = false, preEv = null;
        const zeroOK = S + 2 * P === Rr && (S + P) * Math.sin(Math.PI / n) > P + ADJ && !geomFails(E.geometry(st)).length;
        if (!zeroOK) {
          const prof = findProfile(st);
          if (!prof) continue;
          Object.assign(st, { xs: prof.xs, xp: prof.xp, xr: prof.xr }); preEv = prof.ev;
          shift = Math.abs(st.xs) > 1e-6 || Math.abs(st.xp) > 1e-6 || Math.abs(st.xr) > 1e-6;
        }
        const ev = preEv || evaluate(st);
        if (!ev || !Number.isFinite(ev.rated)) continue;
        if (zeroOK && P === nominal) nominalZeroOK = true;   // 무전위안이 평가까지 통과했을 때만 전위 대안을 생략 (감사 E 지적)
        rows.push([+i.toFixed(4), m, beta, n, S, P, Rr, shift ? 1 : 0, +st.xs.toFixed(6), +st.xp.toFixed(6), +st.xr.toFixed(6),   // R-D010B 차단1: 중심거리 보존
          st.b, +ev.OD.toFixed(2), +ev.rated.toFixed(3), +ev.fatigue.toFixed(3), +ev.stat.toFixed(3)]);
        if (rows.length >= LIMIT) break outer;
      }
    }
  }
}
if (PART) { fs.writeFileSync(out, JSON.stringify(rows)); console.log(`part ${PART.join(':')}: ${rows.length} rows, ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(0); }
// --merge a.json,b.json,… : 부분 결과를 순서대로 합침
const mergeIdx = args.indexOf('--merge');
if (mergeIdx >= 0) { rows.length = 0; for (const pf of args[mergeIdx + 1].split(',')) rows.push(...JSON.parse(fs.readFileSync(pf, 'utf8'))); }
const db = {
  schema: 'pgd-stage-db/1', basis: BASIS, generatedAt: new Date().toISOString(),
  cols: ['i', 'm', 'beta', 'n', 'zs', 'zp', 'zr', 'shift', 'xs', 'xp', 'xr', 'b', 'OD', 'Trated', 'Tfatigue', 'Tstatic'],
  rows,
};
// 브라우저·워커·Node 공용 (정적 서버가 .js만 허용) — root.PGDStageDB
const body = JSON.stringify(db);
fs.writeFileSync(out, out.endsWith('.json') ? body : `/* 자동 생성: node tools/build-stage-db.cjs — 직접 수정 금지 */
(function (root) { const db = ${body};
  if (typeof module !== 'undefined') module.exports = db; else root.PGDStageDB = db; })(typeof self !== 'undefined' ? self : this);
`);
console.log(`stage-db: ${rows.length} rows, ${((Date.now() - t0) / 1000).toFixed(1)} s, ${(fs.statSync(out).size / 1024).toFixed(0)} KB → ${out}`);
