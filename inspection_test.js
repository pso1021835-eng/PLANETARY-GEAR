// inspection_test.js — 검사 제원 Fp·Fα·Fβ (ISO 1328-1:2013 식 형태) 손계산 대조 (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js');
const r = v => (v < 5 ? Math.round(v * 10) / 10 : v <= 10 ? Math.round(v * 2) / 2 : Math.round(v));   // §5.2.3 반올림
for (const [z, m, b, beta, A] of [[30, 1, 10, 0, 6], [57, 0.6, 8, 15, 5], [120, 0.8, 12, 0, 7]]) {
  const t = E.tolerances(z, m, b, beta, A), d = m * z / Math.cos(beta * Math.PI / 180), s = 2 ** ((A - 5) / 2);
  assert.equal(t.cumPitch, r((0.002 * d + 0.55 * Math.sqrt(d) + 0.7 * m + 12) * s), `Fp z${z}`);
  assert.equal(t.profileTotal, r(Math.hypot(0.4 * m + 0.001 * d + 4, 0.55 * m + 5) * s), `Fα z${z}`);
  assert.equal(t.helixTotal, r(Math.hypot(0.05 * Math.sqrt(d) + 0.35 * Math.sqrt(b) + 4, 0.07 * Math.sqrt(d) + 0.45 * Math.sqrt(b) + 4) * s), `Fβ z${z}`);
  assert.ok(t.cumPitch > t.pitch && t.profileTotal >= Math.max(t.profileForm, t.profileSlope) && t.helixTotal >= Math.max(t.helixForm, t.helixSlope));
}
// 등급 1단계 = √2배
const a = E.tolerances(40, 1, 10, 0, 5), b = E.tolerances(40, 1, 10, 0, 7);
assert.ok(Math.abs(b.cumPitch / a.cumPitch - 2) < 0.1, '2등급 차 = 2배');
console.log('inspection: all passed');
