// case_profile_test.js — 실측 경도 곡선(모듈 비례 환산) vs 표면 아래 전단 (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js'); require('./viewer3d.js'); require('./checks.js');
const C = globalThis.PGDChecks;
const near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const prep = d => { C.ensure(d); C.applyNeedles(d); return d; };

// 1. 프리셋 적용: 깊이 = 0.20 mm × m/1.2, 곡선·출처 보관
const d = E.defaultDesign(); assert.ok(E.applyHardnessProfile(d, 'scm440-ion-m1.2'));
const m = d.stages[0].m;
near(d.materials[0].depth, +(0.2 * m / 1.2).toFixed(3), 1e-9, '유효 깊이 모듈 비례');
assert.equal(d.materials[0].family, 'NV'); assert.equal(d.materials[0].profileScale, 'module');
assert.match(d.materials[0].hardnessSource, /비공개/);

// 2. 해석: 오류 없음(표면 684 HV는 NV 상한 650 초과 → 상한 적용 경고), 곡선 판정 행 생성
const R = E.analyze(prep(d));
assert.deepEqual(R.errors, []);
assert.ok(R.ctx.stages[0].mats[0].hardness.status === 'above-range-capped');
assert.ok(R.caseProfile.length >= 4, '판정 행');
for (const c of R.caseProfile) {
  near(c.scale, m / 1.2, 1e-12, '환산 비율');
  near(c.zMax, 0.786 * c.b, 1e-9, '최대 전단 깊이 = 0.786 b');
  assert.ok(c.Smin > 0 && Number.isFinite(c.Smin));
  assert.ok(c.hvAtZmax <= 684 && c.hvAtZmax >= 331.5);
}

// 3. 이론 점검: 일정 경도(평탄 곡선)면 최소 여유 = kτ·HV / (0.300·p0)
const flat = E.defaultDesign(); E.applyHardnessProfile(flat, 'scm440-ion-m1.2');
flat.materials.forEach(x => { x.profile = [[0, 600], [5, 600]]; x.profileScale = 'process'; });
const Rf = E.analyze(prep(flat)), c0 = Rf.caseProfile[0];
near(c0.Smin, 0.8 * 600 / (0.3004 * c0.p0), 0.01 * c0.Smin, '평탄 곡선 여유 = 0.8·HV/τmax');
assert.equal(c0.mode, 'process');

// 4. 경고: 여유 < 1 행은 warns에 문구
const low = E.defaultDesign(); E.applyHardnessProfile(low, 'scm440-ion-m1.2');
low.materials.forEach(x => { x.profile = [[0, 300], [5, 300]]; });
const Rl = E.analyze(prep(low));
assert.ok(Rl.caseProfile.some(c => !c.ok));
assert.ok((Rl.warns || []).some(w => /경화층\(근사\)/.test(w)));

// 5. 곡선 없는 재료는 판정 행 없음(기존 동작 불변)
assert.equal(E.analyze(prep(E.defaultDesign())).caseProfile.length, 0);

console.log(`case profile: all passed (기본 설계 최소 여유 ${Math.min(...R.caseProfile.map(c => c.Smin)).toFixed(2)})`);
