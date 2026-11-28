const assert = require('node:assert/strict');
const E = require('./engine.js');
const Report = require('./report.js');

const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} ≠ ${expected}`);
const vectorSum = (a, b) => a.map((x, i) => x + b[i]);
const zero = v => v.forEach(x => near(x, 0, 1e-8));

near(E.backdriveMeshEfficiency(4, 0.9), 5 / (1 + 4 / 0.9));
assert.equal(E.backdriveMeshEfficiency(4, 1), 1);
assert.equal(E.backdriveMeshEfficiency(4, 0), 0);
assert.equal(E.backdriveMeshEfficiency(4, NaN), null);

for (const make of [E.defaultDesign, E.templateDesign]) {
  const D = make(), before = JSON.stringify(D);
  const R = E.analyze(D);
  const b = E.backdrive(D, { ctx: R.ctx });
  assert.deepEqual(b.errors, []);
  assert.equal(b.automatic, true);
  near(b.torque, Math.min(b.limitBearing, b.limitTooth));
  assert.equal(b.stages.length, D.config.stages);
  assert.deepEqual(b.stages.map(s => s.stage), Array.from({ length: D.config.stages }, (_, i) => D.config.stages - i));
  assert.ok(b.etaMesh > 0 && b.etaMesh <= 1);
  assert.ok(b.etaBack > 0 && b.etaBack <= b.etaMesh, '기본 가정 마찰로 역구동 효율 숫자 산출');
  assert.ok(b.bearingNm > 0 && /가정값/.test(b.bearingNmSource), '기본 베어링 마찰 가정값 표기');
  assert.equal(b.sealNm, 0);
  assert.match(b.sealNmSource, /가정값/, '기본 씰 마찰 가정값 표기');
  assert.ok(b.startTorque > 0 && b.startFrictionAssumed === true, '역구동 시작 토크 숫자 산출 + 가정값 표기');
  assert.equal(b.starts, true);
  assert.equal(b.meshLock, false);
  assert.equal(b.flank, 'coast');
  for (const s of b.stages) {
    assert.equal(s.KgSource, '규격', '역구동 기본 Kγ = AGMA 6123-C16 규격 표');
    near(s.Kg, 1.23, 1e-6);
    assert.equal(s.sharingAssumed, true, '규격 표 Kγ 기준 1번 유성 최대·나머지 균등 분담');
    near(s.carrierTorque, s.sunTorque + s.ringReactionTorque);
    near(s.carrierTorque / s.sunTorque, s.ratio);
    assert.equal(s.planets.length, D.stages[s.stage - 1].n);
    assert.ok(s.planets[0].pinN > s.planets[1].pinN, '1번 유성 하중 > 나머지 유성 (Kγ=1.23 반영)');
    for (const p of s.planets) {
      zero(vectorSum(vectorSum(p.sp.xyz, p.pr.xyz), p.pin));
      near(p.pinN, Math.hypot(...p.pin));
    }
    const sunMesh = s.planets.reduce((a, p) => vectorSum(a, p.sun), [0, 0, 0]);
    zero(vectorSum(sunMesh, s.sunReaction));
  }
  if (b.stages.length === 2) near(b.stages[0].sunTorque, b.stages[1].carrierTorque);
  assert.equal(JSON.stringify(D), before, '역구동은 원본 설계에 쓰지 않는다');
  const snap = Report.buildSnapshot(D, R, { PGD: E });
  assert.equal(snap.backdrive.maxShock, b.maxShock);
  assert.match(Report.renderBackdrive(snap.backdrive), /치 파손 한계 토크/);
}

const D = E.templateDesign();
D.backdrive = { torque: 30, rpmOut: 120, ext: { Fr: 100, Fa: 80, M: 3 },
  bearingNm: 0.3, sealNm: 0.2, startBearingNm: 0.7, startSealNm: 0.2, inputHoldNm: 0.05,
  support: { 1: { span: 30, offset: 12, locating: 'b' } } };
const b = E.backdrive(D);
near(b.bearing.P0, 100 + 0.44 * 80 + 6000 / D.outBearing.dp);
near(b.bearing.s0, D.outBearing.C0 / b.bearing.P0);
near(b.etaBack, b.etaMesh * (1 - 0.5 / 30));
near(b.lossPower, 0.5 * 120 * Math.PI / 30);
near(b.startTorque, 0.9 + 0.05 * E.analyze(D).ratio / b.etaMesh);
const s = b.stages[0];
zero(vectorSum(s.supportReactions.a, s.supportReactions.b).map((x, i) => x - s.sunReaction[i]));
const Mt = s.planets.reduce((a, p) => vectorSum(a, p.sunMoment), [0, 0]);
near(-30 * s.supportReactions.b[1] + 12 * s.sunReaction[1] + Mt[0], 0);
near(30 * s.supportReactions.b[0] - 12 * s.sunReaction[0] + Mt[1], 0);

const drive = E.backdrive({ ...D, backdrive: { ...D.backdrive, flank: 'drive' } });
assert.equal(drive.flank, 'drive');
near(drive.stages[0].planets[0].sp.Fa, -s.planets[0].sp.Fa);
const stop = E.backdrive({ ...D, backdrive: { ...D.backdrive, rpmOut: 0, inputHoldNm: 0 } });
assert.equal(stop.etaBack, null);
near(stop.startTorque, 0.9);
assert.ok(E.backdrive({ ...D, backdrive: { torque: -2 } }).errors.length);
assert.equal(E.backdrive({ ...D, backdrive: { torque: 500 } }).withinLimit, false);

const modeled = E.backdrive({ ...D, backdrive: { torque: 30, rpmOut: 1, bearingF0: 2, sealNm: 0 } });
near(modeled.bearingNm, 2 * 160 * D.outBearing.dp ** 3 * 1e-10);
assert.ok(modeled.etaBack > 0);
const kgModelBd = E.backdrive({ ...D, loads: { ...D.loads, kgMode: 'model' } });
assert.equal(kgModelBd.stages[0].KgSource, '모델', '전문가 모드 힘평형 선택 시 역구동도 모델 Kγ 사용');
assert.equal(kgModelBd.stages[0].sharingAssumed, false);
console.log('backdrive: Willis, shock limits, one/two stages, force/moment balance, bearing, drag and start PASS');
