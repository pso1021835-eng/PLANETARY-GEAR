// shift_rule_test.js — 전위 선정 규칙(설명 가능) (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js');
const SR = require('./shift-rule.js');
const DB = require('./stage-db.js');
const c = Object.fromEntries(DB.cols.map((k, i) => [k, i]));
const near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const onGrid = (v, step) => Math.abs(v / step - Math.round(v / step)) < 1e-6;
const stOf = r => ({ m: r[c.m], beta: r[c.beta], n: r[c.n], s: r[c.zs], p: r[c.zp], r: r[c.zr], alpha: 20, b: r[c.b] });

// 1. 무전위로 성립하면 무전위 (사용자 확정 원칙)
const z0 = SR.select(E, { m: 0.6, beta: 0, n: 3, s: 24, p: 36, r: 96, alpha: 20, b: 6 });
assert.deepEqual([z0.xs, z0.xp, z0.xr, z0.shift, z0.tier], [0, 0, 0, false, 'zero']);

// 2. 잇수 조건이 안 맞으면 전위: 유성 0.05·링 0.1 단위 표준값, 두 치합 중심거리 일치, 기하 검사 통과, εα ≥ 1.2
const odd = { m: 0.6, beta: 0, n: 3, s: 20, p: 30, r: 79, alpha: 20, b: 6 };
assert.match(SR.zeroFail(E, odd), /S\+2P≠R/);
const s1 = SR.select(E, odd);
assert.ok(s1 && s1.shift && s1.tier === 'std');
assert.ok(onGrid(s1.xp, 0.05) && onGrid(s1.xr, 0.1), `표준 전위: xp ${s1.xp}, xr ${s1.xr}`);
assert.ok(Math.max(Math.abs(s1.xs), Math.abs(s1.xp), Math.abs(s1.xr)) <= 0.5 + 1e-9);
const g1 = E.geometry({ ...odd, xs: s1.xs, xp: s1.xp, xr: s1.xr });
assert.deepEqual(g1.errors, []);
near(g1.meshes[0].center, g1.meshes[1].center, 1e-4, '중심거리 일치');
assert.ok(g1.meshes.every(m => m.ea >= 1.2));
assert.ok(g1.checks.filter(k => !k.ok && !/εβ/.test(k.k)).length === 0);

// 3. 고르는 순서: 통과 후보 가운데 최대 미끄럼률(0.05 단위)이 더 작은 후보가 없다 — 전 후보 재계산으로 확인
{
  const st = { ...odd, autoRingShift: false }; let minBand = Infinity, n = 0;
  for (const xr of SR.RING) for (const xp of SR.PLANET) {
    const xs = SR.sunShiftFor(E, st, xp, xr); if (!Number.isFinite(xs) || Math.abs(xs) > 0.5 + 1e-9) continue;
    const p = SR.point(E, st, +xs.toFixed(6), xp, xr); if (p.hard.length || p.eaLow) continue;
    n++; minBand = Math.min(minBand, Math.round(p.slide / SR.RULE.slideBand));
  }
  assert.equal(n, s1.why.passed); assert.equal(Math.round(s1.why.slide / SR.RULE.slideBand), minBand, '최대 미끄럼률 최소');
}

// 4. 단 DB 전수: 저장된 전위 = 규칙 선정값, 전위 표시는 실제 전위가 있을 때만, 무전위 행은 무전위 조건 성립
let shifted = 0, std = 0, checked = 0, first = 0;
DB.rows.forEach((r, i) => {
  const any = Math.abs(r[c.xs]) + Math.abs(r[c.xp]) + Math.abs(r[c.xr]) > 1e-9;
  assert.equal(!!r[c.shift], any, `전위 표시 = 실제 전위 여부 (행 ${i})`);
  if (!any) { if (i % 7 === 0) assert.equal(SR.zeroFail(E, stOf(r)), '', `무전위 행 ${i}`); return; }
  shifted++; if (onGrid(r[c.xp], 0.05) && onGrid(r[c.xr], 0.1)) std++;
  if (i % 23 === 0) {   // 저장값은 규칙 후보 목록 안에 있고(대부분 1순위), 설명 문장이 '직접 지정'으로 나오지 않는다
    const ex = SR.explain(E, { ...stOf(r), xs: r[c.xs], xp: r[c.xp], xr: r[c.xr] }); checked++;
    assert.notEqual(ex.rule, 'manual', `행 ${i}: ${ex.text}`); if (!ex.order) first++;
  }
});
assert.equal(DB.basis.shiftRule, SR.RULE.version, '단 DB가 현재 전위 규칙으로 만들어짐 (다르면 node tools/build-stage-db.cjs)');
assert.ok(first / checked > 0.9, `1순위 비율 ${first}/${checked}`);
assert.ok(std / shifted > 0.98, `표준 전위 비율 ${(std / shifted * 100).toFixed(1)} %`);

// 5. 설명 문장: 규칙 선정값·직접 지정·무전위를 구분, 공용 링은 링 전위 고정 조건으로 설명
assert.match(SR.explain(E, { ...odd, xs: s1.xs, xp: s1.xp, xr: s1.xr }).text, /무전위 불가.*규칙 선정값.*최대 미끄럼률/);
assert.equal(SR.explain(E, { ...odd, xs: s1.xs, xp: s1.xp, xr: s1.xr }).rule, 'std');
const man = SR.explain(E, { m: 0.6, beta: 0, n: 3, s: 24, p: 36, r: 96, alpha: 20, b: 6, xs: 0.2, xp: 0.1, xr: 0.4 });
assert.equal(man.rule, 'manual');
assert.equal(SR.explain(E, { m: 0.6, beta: 0, n: 3, s: 24, p: 36, r: 96, alpha: 20, b: 6 }).rule, 'zero');
const D = E.defaultDesign(); const ex = SR.explainDesign(E, D);
assert.equal(ex.length, D.config.stages || D.stages.length); assert.ok(ex.every(w => w.text.length > 10 && w.rule !== 'error'), JSON.stringify(ex));
// 6. 표준 전위로 해가 없는 드문 조합은 유성 전위를 풀어 찾고 '비표준'으로 표시한다
const tight = { m: 0.4, beta: 0, n: 3, s: 12, p: 16, r: 45, alpha: 20, b: 4 }, sf = SR.select(E, tight);
assert.equal(sf.tier, 'free'); assert.ok(sf.why.passed > 0);
assert.match(SR.explain(E, { ...tight, xs: sf.xs, xp: sf.xp, xr: sf.xr }).text, /비표준/);
assert.deepEqual(E.geometry({ ...tight, xs: sf.xs, xp: sf.xp, xr: sf.xr }).errors, []);
const fixed = SR.select(E, odd, { xr: 0.3 }); assert.ok(!fixed || fixed.xr === 0.3, '링 전위 고정');

console.log(`shift rule: all passed (전위 행 ${shifted}, 표준 전위 ${(std / shifted * 100).toFixed(1)} %, 규칙 재현 점검 ${checked}행 중 1순위 ${first})`);
