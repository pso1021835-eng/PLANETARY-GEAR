// T14 하중분배 개선 1: 썬 동심 지지 베어링(깊은홈 볼) 반경 강성(Palmgren/Harris) + 내부틈새(ISO 5753-1:2009) → Kγ 검증
const assert = require('node:assert/strict');
const E = require('./engine.js');

// 1) 미선택 기본값 불변 (compat 0-diff 전제)
const def = E.defaultDesign();
const supDef = E.sunSupportK(def, 0, 200);
assert.equal(supDef.k, 20, '미선택 시 기존 고정 20 N/µm 유지');
assert.equal(supDef.play, 0, '미선택 시 유격 0 유지');
assert.equal(supDef.model, undefined);

// 2) ISO 5753-1:2009 표 1 내부틈새 단조성 및 편측 유격(Cr/2) 검증
for (const d of [10, 15, 20, 25, 30]) {
  const c0 = E.sunBearingClearance(d, '0');
  const c2 = E.sunBearingClearance(d, 'C2');
  const cn = E.sunBearingClearance(d, 'CN');
  const c3 = E.sunBearingClearance(d, 'C3');
  const c4 = E.sunBearingClearance(d, 'C4');
  assert.equal(c0.play, 0);
  assert.ok(c2.play < cn.play && cn.play < c3.play && c3.play < c4.play, `d=${d}: C2 < CN < C3 < C4 단조 증가`);
  assert.equal(cn.play, (cn.min + cn.max) / 4, `d=${d}: 편측 유격 cs = Cr_mid/2`);
}

// 3) Palmgren/Harris 반경 강성 물리 범위 및 단조성 (6002 > 6802, 하중 증가 → 강성 증가)
const k6802Lo = E.sunSupportK({ stages: [{ sunBearing: { model: '6802', clearance: 'CN' } }] }, 0, 100);
const k6802Hi = E.sunSupportK({ stages: [{ sunBearing: { model: '6802', clearance: 'CN' } }] }, 0, 400);
const k6002Lo = E.sunSupportK({ stages: [{ sunBearing: { model: '6002', clearance: 'CN' } }] }, 0, 100);
assert.ok(k6802Lo.k > 15 && k6802Lo.k < 80, `6802 강성 물리 범위(15~80 N/µm): ${k6802Lo.k.toFixed(2)}`);
assert.ok(k6002Lo.k > k6802Lo.k, `표준 6002(${k6002Lo.k.toFixed(1)}) > 박형 6802(${k6802Lo.k.toFixed(1)})`);
assert.ok(k6802Hi.k > k6802Lo.k, `하중 증가 시 할선 강성 증가: ${k6802Hi.k.toFixed(1)} > ${k6802Lo.k.toFixed(1)}`);
assert.equal(k6802Lo.play, 5.25, 'd=15 CN Cr=[3,18] → cs=5.25 µm');

// 4) Kγ 힘평형 반영: 틈새 증가(0 → C2 → CN → C3 → C4)에 따라 Kγ 단조 감소/유지, n≥4 상승 경향
function runCase(n, model, clearance, posError = 15) {
  const D = E.defaultDesign();
  D.loads.basis = 'iso'; D.loads.kgMode = 'model'; D.loads.posError = posError;
  D.req.Trated = 25; D.req.Tpeak = 50; D.req.Temerg = 75;
  const st = D.stages[0];
  st.n = n; st.m = 0.6; st.b = 10; st.carrier.groove = 10.6; st.carrier.width = 16;
  st.s = 36; st.p = 18; st.r = 72; st.planetBore = 5; st.pin.d = 3;
  if (model) st.sunBearing = { model, clearance };
  const R = E.analyze(D);
  assert.equal(R.errors.length, 0, R.errors.join(', '));
  return { R, Kg: R.rated.stages[0].Kg, note: R.rated.stages[0].KgNote };
}

const r0 = runCase(3, '6802', '0', 15);
const rC2 = runCase(3, '6802', 'C2', 15);
const rCN = runCase(3, '6802', 'CN', 15);
const rC3 = runCase(3, '6802', 'C3', 15);
const rC4 = runCase(3, '6802', 'C4', 15);
assert.ok(r0.Kg > rC2.Kg && rC2.Kg > rCN.Kg && rCN.Kg > rC3.Kg && rC3.Kg >= rC4.Kg - 1e-4,
  `n=3 틈새 증가에 따른 Kγ 감소: 0=${r0.Kg.toFixed(3)} > C2=${rC2.Kg.toFixed(3)} > CN=${rCN.Kg.toFixed(3)} > C3=${rC3.Kg.toFixed(3)} ≥ C4=${rC4.Kg.toFixed(3)}`);
assert.ok(rC4.Kg >= 1.0 - 1e-4, 'Kγ ≥ 1.0 물리 하한');
assert.match(rCN.note, /6802 CN/, 'Kγ 근거에 베어링 형번·틈새 표시');

const r4CN = runCase(4, '6802', 'CN', 15);
const r6CN = runCase(6, '6802', 'CN', 15);
assert.ok(r4CN.Kg > rCN.Kg && r6CN.Kg >= r4CN.Kg - 1e-3, `n 증가 시 Kγ 상승: n=3(${rCN.Kg.toFixed(3)}) < n=4(${r4CN.Kg.toFixed(3)}) ≤ n=6(${r6CN.Kg.toFixed(3)})`);

// 5) register(가정 대장) 기록 확인
assert.ok(rCN.R.register.some(r => r.item === '썬 동심 지지 베어링' && r.value.includes('6802 CN') && r.src === '모델'));

console.log(`sun_bearing_test: PASS (6802 k=${k6802Lo.k.toFixed(1)} N/µm, n=3 Kγ 0=${r0.Kg.toFixed(3)}/C2=${rC2.Kg.toFixed(3)}/CN=${rCN.Kg.toFixed(3)}/C3=${rC3.Kg.toFixed(3)}/C4=${rC4.Kg.toFixed(3)}, n=4=${r4CN.Kg.toFixed(3)}, n=6=${r6CN.Kg.toFixed(3)})`);
