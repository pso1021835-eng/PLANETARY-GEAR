// duty_import_test.js — 로봇팔 CSV → 듀티 표 변환과 엔진 수명 연결 (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js'); require('./viewer3d.js'); require('./checks.js');
const C = globalThis.PGDChecks;
const DI = require('./duty-import.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// 합성 CSV: 관절 2개, 1 ms 간격. joint_a = 4구간(정방향 고토크·저속 / 역토크·고속 / 정지 유지 / 저토크), joint_b = 0
const head = 'time_s,joint,target_deg,traj_ref_deg,actual_deg,displacement_deg,velocity_deg_s,output_torque_Nm,cmd_torque_unclipped_Nm,torque_limit_Nm,saturated,arm_mass_kg,payload_kg,payload_off_x_m,payload_off_y_m,payload_off_z_m,control_mode,ext_force_x_N,ext_force_y_N,ext_force_z_N,contact_force_max_N';
const seg = [[2.0, 12, 30], [1.0, -6, -120], [1.5, 9, 0], [0.5, 2, 60]];   // [초, N·m, deg/s]
const rows = [head]; let t = 0;
for (const [dur, q, v] of seg) for (let k = 0; k < dur / 0.001 - 0.5; k++) {
  rows.push([t.toFixed(4), 'joint_a', 0, 0, 0, 0, v, q, q, 20, 0, 1, 0, 0, 0, 0, 'pos', 0, 0, 0, 0].join(','));
  rows.push([t.toFixed(4), 'joint_b', 0, 0, 0, 0, 0, 0, 0, 20, 0, 1, 0, 0, 0, 0, 'pos', 0, 0, 0, 0].join(','));
  t += 0.001;
}
const csv = '﻿' + rows.join('\n');

// 1. 파싱
const P = DI.parseRobotCsv(csv);
assert.deepEqual(P.joints, ['joint_a', 'joint_b']);
assert.equal(P.series.joint_a.t.length, 5000);
assert.throws(() => DI.parseRobotCsv('a,b\n1,2'), /열이 없습니다/);

// 2. 통계
const S = DI.stats(P.series.joint_a);
near(S.duration, 5.0, 2e-3, '총 시간');
near(S.peak, 12, 1e-9, '최대 토크');
near(S.rms, Math.sqrt((144 * 2 + 36 * 1 + 81 * 1.5 + 4 * 0.5) / 5), 1e-2, 'RMS');

// 3. 듀티 변환: 4구간이 그대로 4행, 시간 보존, 부호·정지·입력 회전수
const ratio = 4.5;
const R = DI.toDuty(P.series.joint_a, { ratio, Trated: 16.2 });
assert.equal(R.duty.length, 4, '구간 수');
near(R.duty.reduce((s, r) => s + r.time, 0), S.duration, 1e-6, '시간 합 보존');
const byT = q => R.duty.find(r => Math.abs(r.Tnm - q) < 1e-6);
assert.equal(byT(12).mode, 'set'); near(byT(12).rpm, 30 / 6 * ratio, 1e-6, '입력 회전수 = 출력°/s/6×i');
near(byT(-6).rpm, -120 / 6 * ratio, 1e-6, '역방향 회전수 부호');
assert.equal(byT(9).mode, 'stop'); assert.equal(byT(9).rpm, 0);
near(byT(12).torque, 12 / 16.2 * 100, 1e-6, '% 열');
near(byT(12).time, 2.0, 2e-3, '구간 시간');

// 4. 작은 칸 합치기: 최대 토크 보존, 시간 보존
const noisy = { t: [], tau: [], vel: [] };
for (let i = 0; i < 20000; i++) { noisy.t.push(i * 1e-3); noisy.tau.push(10 * Math.sin(i / 300) + (i === 12345 ? 25 : 0)); noisy.vel.push(50 * Math.cos(i / 300)); }
const Rn = DI.toDuty(noisy, { ratio: 10, Trated: 10, minFrac: 0.01 });
near(Math.max(...Rn.duty.map(r => Math.abs(r.Tnm))), Math.max(...Rn.duty.map(r => Math.abs(r.Tnm))), 0, '');
assert.ok(Rn.duty.some(r => Math.abs(r.Tnm) > 20), '단발 최대 토크 칸 보존');
near(Rn.duty.reduce((s, r) => s + r.time, 0), DI.stats(noisy).duration, 1e-6, '합친 뒤 시간 보존');
assert.ok(Rn.dropped > 0 && Rn.duty.length < 12 * 2 * 13, '칸 수 축소');

// 5. 엔진 연결: 같은 내용을 손으로 넣은 듀티 표와 수명이 같아야 함
const prep = d => { E.syncDutyTorque(d); C.ensure(d); C.applyNeedles(d); return d; };
const d1 = E.defaultDesign(); DI.applyToDesign(d1, R); prep(d1);
const d2 = E.defaultDesign(); d2.req.dutyUnits = { torque: 'Nm', time: 's' };
d2.req.duty = seg.map(([dur, q, v]) => ({ time: dur, mode: v ? 'set' : 'stop', rpm: v ? v / 6 * ratio : 0, Tnm: q, torque: q / 16.2 * 100 })); prep(d2);
const L1 = E.analyze(d1).spectrum, L2 = E.analyze(d2).spectrum;
assert.ok(Number.isFinite(L1.minLife) && L1.minLife > 0, '수명 계산됨');
near(L1.minLife / L2.minLife, 1, 2e-3, '변환 듀티 = 수기 듀티 수명');
assert.ok(L1.reversal, '역방향 하중 인식');

// 6. 되돌리기: applyToDesign이 이전 표를 돌려준다
const d3 = E.defaultDesign(); const before = JSON.stringify(d3.req.duty); const prev = DI.applyToDesign(d3, R);
assert.equal(JSON.stringify(prev.duty), before);

// 7. 관절 반력 열(감속기 판정 페이지 CSV) → 출력 베어링 외력 기준값·구간 %
{
  const h2 = head + ',joint_Fa_N,joint_Fr_N,joint_M_Nm'; const rw = [h2]; let tt = 0;
  for (const [dur, q, v, fa, fr, m] of [[2.0, 12, 30, 40, 300, 6], [1.0, -6, -120, 20, 150, 3]]) for (let k = 0; k < dur / 0.001 - 0.5; k++) {
    rw.push([tt.toFixed(4), 'j', 0, 0, 0, 0, v, q, q, 20, 0, 1, 0, 0, 0, 0, 'pos', 0, 0, 0, 0, fa, fr, m].join(',')); tt += 0.001;
  }
  const PW = DI.parseRobotCsv(rw.join(String.fromCharCode(10)));
  assert.ok(PW.series.j.hasWrench, '반력 열 인식');
  assert.ok(!P.series.joint_a.hasWrench, '반력 열 없는 CSV');
  const RW = DI.toDuty(PW.series.j, { ratio: 4.5, Trated: 6 });   // 정격 6 N·m, 기록 최대 12 N·m → 기준 = 최대 반력 × 0.5
  near(RW.ext.Fr, 150, 1e-6, 'Fr 기준'); near(RW.ext.M, 3, 1e-6, 'M 기준'); near(RW.ext.peak.Fr, 300, 1e-6, 'Fr 최대');
  near(RW.duty.find(r => r.Tnm > 0).ext, 200, 1e-6, '최대 구간 ext % = 최대/기준');
  near(RW.duty.find(r => r.Tnm < 0).ext, 100, 1e-6, '반 구간 ext %');
  const dW = E.defaultDesign(); const prevW = DI.applyToDesign(dW, RW, { setExt: true });
  assert.deepEqual(dW.req.ext, { Fr: 150, Fa: 20, M: 3 }); assert.deepEqual(prevW.ext, { Fr: 0, Fa: 0, M: 0 });
  prep(dW); const RA = E.analyze(dW);
  assert.ok(Number.isFinite(RA.outBearing.L10h), '출력 베어링 수명 계산');
}

// 8. 요구 조건 제안: 피크 = 최대 |T|, 정격 = RMS, 정격 rpm = 회전 구간 평균 |°/s|/6×i
{
  const sg = DI.suggest(P.series.joint_a, { ratio: 4.5 });
  near(sg.Tpeak, 12, 1e-9, '피크 제안'); near(sg.Trated, S.rms, 1e-4, '정격 제안 = RMS');
  const vmean = (30 * 2 + 120 * 1 + 60 * 0.5) / 3.5;   // 정지 1.5 s 제외
  near(sg.rpm, vmean / 6 * 4.5, 0.05, '정격 rpm 제안'); near(sg.rpmMax, 120 / 6 * 4.5, 1e-6, '최대 rpm');
  const dS = E.defaultDesign(); const pv = DI.applySuggest(dS, sg, ['Tpeak']);
  near(dS.req.Tpeak, 12, 1e-9, '선택 항목만 적용'); assert.equal(pv.Tpeak !== undefined, true); assert.notEqual(dS.req.Trated, sg.Trated);
}

console.log(`duty import: all passed (구간 ${R.duty.length}, 수명 ${L1.minLife.toFixed(1)} h, 지배 ${L1.gov?.mode || '-'})`);
