// T14 하중분배 개선 1 (사용자 결정 B): 썬 동심 지지 베어링 반경 강성(Palmgren/Harris)만 Kγ에 반영, 내부틈새=0(예압 가정, 보수)
const assert = require('node:assert/strict');
const E = require('./engine.js');

// 1) 미선택 기본값 불변 (compat 0-diff 전제)
const def = E.defaultDesign();
const supDef = E.sunSupportK(def, 0, 200);
assert.equal(supDef.k, 20, '미선택 시 기존 고정 20 N/µm 유지');
assert.equal(supDef.play, 0, '미선택 시 틈새 0 유지');
assert.equal(supDef.model, undefined);

// 2) 사용자 결정 B: 베어링 선택 시(기존 JSON에 CN/C4가 들어있어도) 항상 틈새 0 가정(보수)
for (const cls of [undefined, '0', 'C2', 'CN', 'C3', 'C4']) {
  const sup = E.sunSupportK({ stages: [{ sunBearing: { model: '6802', clearance: cls } }] }, 0, 100);
  assert.equal(sup.play, 0, `clearance=${cls}여도 play=0 (예압 가정)`);
  assert.equal(sup.clearance, '0');
}

// 3) Palmgren/Harris 반경 강성 물리 범위 및 단조성 (6002 > 6802, 하중 증가 → 강성 증가)
const k6802Lo = E.sunSupportK({ stages: [{ sunBearing: { model: '6802' } }] }, 0, 100);
const k6802Hi = E.sunSupportK({ stages: [{ sunBearing: { model: '6802' } }] }, 0, 400);
const k6002Lo = E.sunSupportK({ stages: [{ sunBearing: { model: '6002' } }] }, 0, 100);
assert.ok(k6802Lo.k > 15 && k6802Lo.k < 80, `6802 강성 물리 범위(15~80 N/µm): ${k6802Lo.k.toFixed(2)}`);
assert.ok(k6002Lo.k > k6802Lo.k, `표준 6002(${k6002Lo.k.toFixed(1)}) > 박형 6802(${k6802Lo.k.toFixed(1)})`);
assert.ok(k6802Hi.k > k6802Lo.k, `하중 증가 시 할선 강성 증가: ${k6802Hi.k.toFixed(1)} > ${k6802Lo.k.toFixed(1)}`);

// 4) Kγ 힘평형 반영: 틈새 0 가정(보수), 지지 강성이 클수록(20 < 6802 < 6002) Kγ 상승, n≥4 상승 경향
function runCase(n, model, posError = 15) {
  const D = E.defaultDesign();
  D.loads.basis = 'iso'; D.loads.kgMode = 'model'; D.loads.posError = posError;
  D.req.Trated = 25; D.req.Tpeak = 50; D.req.Temerg = 75;
  const st = D.stages[0];
  st.n = n; st.m = 0.6; st.b = 10; st.carrier.groove = 10.6; st.carrier.width = 16;
  st.s = 36; st.p = 18; st.r = 72; st.planetBore = 5; st.pin.d = 3;
  if (model) st.sunBearing = { model };
  const R = E.analyze(D);
  assert.equal(R.errors.length, 0, R.errors.join(', '));
  return { R, Kg: R.rated.stages[0].Kg, note: R.rated.stages[0].KgNote };
}

const rDef3 = runCase(3, null, 15);
const r6802_3 = runCase(3, '6802', 15);
const r6806_3 = runCase(3, '6806', 15);
assert.ok(rDef3.Kg > 1.0 && r6802_3.Kg > rDef3.Kg && r6806_3.Kg > r6802_3.Kg,
  `지지 강성 증가에 따른 Kγ 상승: 기본(20)=${rDef3.Kg.toFixed(3)} < 6802=${r6802_3.Kg.toFixed(3)} < 6806=${r6806_3.Kg.toFixed(3)}`);
assert.match(r6802_3.note, /6802/, 'Kγ 근거에 베어링 형번 표시');
assert.match(r6802_3.note, /틈새 0 가정\(보수\)/, 'Kγ 근거에 틈새 0 가정(보수) 표기');

const r6802_4 = runCase(4, '6802', 15);
const r6802_6 = runCase(6, '6802', 15);
assert.ok(r6802_4.Kg > r6802_3.Kg && r6802_6.Kg >= r6802_4.Kg - 1e-3,
  `n 증가 시 Kγ 상승: n=3(${r6802_3.Kg.toFixed(3)}) < n=4(${r6802_4.Kg.toFixed(3)}) ≤ n=6(${r6802_6.Kg.toFixed(3)})`);

// 5) register(가정 대장) 출처·가정 명시 및 비활성 모드(fixed/agma) 미적용 표시 검증
const cat6802 = E.SUN_BEARINGS.find(b => b.model === '6802');
assert.equal(cat6802.C, 2280, 'NSK 6802 정격 C=2280 N');
assert.equal(cat6802.C0, 1260, 'NSK 6802 정격 C0=1260 N');
const regModel = r6802_3.R.register.find(r => r.item === '썬 동심 지지 베어링');
assert.ok(regModel && regModel.value.includes('6802') && regModel.value.includes('틈새 0 가정(보수)') && !regModel.value.includes('미적용'));
assert.match(regModel.basis, /0\.05·C0.*Fmean/, 'Fr 하한 및 Fmean 대용 가정 명시');

const dFixed = E.defaultDesign();
dFixed.loads.kgMode = 'fixed';
dFixed.stages[0].sunBearing = { model: '6802' };
const rFixed = E.analyze(dFixed);
const regFixed = rFixed.register.find(r => r.item === '썬 동심 지지 베어링');
assert.ok(regFixed && regFixed.value.includes('미적용: Kγ=fixed') && regFixed.value.includes('틈새 0 가정(보수)'), 'fixed 모드에서는 미적용 상태 및 틈새 0 가정 명시');

console.log(`sun_bearing_test: PASS (6802 NSK C0=1260 k=${k6802Lo.k.toFixed(1)} N/µm · 틈새 0 가정(보수), n=3 Kγ 기본=${rDef3.Kg.toFixed(3)} / 6802=${r6802_3.Kg.toFixed(3)} / 6806=${r6806_3.Kg.toFixed(3)}, 6802 n=4=${r6802_4.Kg.toFixed(3)} / n=6=${r6802_6.Kg.toFixed(3)})`);
