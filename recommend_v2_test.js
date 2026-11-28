// D009 추천 알고리즘 v2 종합 테스트 (28단계 + Q1-A~Q6-A + R-T3 4건 + R-T7 결정성·취소·경계계약)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const E = require('./engine.js');
globalThis.PGD = E;
globalThis.PGDBearings = require('./bearings.js');
globalThis.PGDCarrier = require('./carrier-geometry.js');
require('./viewer3d.js');
require('./checks.js');
const V2 = require('./recommend-v2.js');
require('node:assert/strict').equal(V2.RULE.grade, 6, '기본 정밀도 ISO 6급');
V2.RULE.grade = 5; // 이 테스트의 시나리오(모듈 순위·대표안 로직)는 5급 기준 수치로 작성됨

const ENV = { E, C: globalThis.PGDChecks, PG: globalThis.PGD3D, bearings: globalThis.PGDBearings.crossRoller };

function makeBase(req, stages = 2, sharedRing = false) {
  const base = E.templateDesign();
  Object.assign(base.req, req);
  base.config = { stages, sharedRing, floatingSun: false };
  base.loads = { basis: 'iso', KA: 1.0, kgMode: 'model', kgFixed: 1.1, posError: 5, fmaMode: 'rss', carrierParallel: 10, extraFsh: [0, 0], reverse: true };
  base.lube = { type: 'grease', base: 'mineral', nu40: 320, nu100: 25, temp: 70, rho: 0.88, alphaP: 2, starvation: 0.7, XL: 1, XW: 1, fzg: 12, rzFlank: 1, rzRoot: 6 };
  const eh = { family: 'Eh', surfaceHRC: 60, coreHRC: 32, depth: 0.15 };
  const nv = { family: 'NV', surfaceHRC: 60, coreHRC: 30, depth: 0.15 };
  base.materials = [eh, eh, nv, eh, eh, nv];
  base.stages.forEach(s => { s.grade = 6; s.mod = { crown: 0, tip: 0, verified: 'none' }; });
  return base;
}

async function main() {
  // 1) 베어링 강성(Q4-C) & 토크 한계(Q1-A, Q2-A) & Infinity 직렬화 구분
  {
    const iko = ENV.bearings.find(b => b.model === 'CRBHV5013A');
    const thk = ENV.bearings.find(b => b.model === 'RB5013');
    assert.ok(iko && thk);
    const st = V2.bearingStiffness(iko, E);
    assert.equal(st.status, 'ok');
    assert.ok(st.Kr > 0 && st.Ka > 0 && st.Km > 0 && st.KmTangent > 0, '베어링 강성 Kr/Ka/Km 양수');
    assert.equal(st.units.Km, 'N·m/arcmin');
    const stBad = V2.bearingStiffness(iko, {});
    assert.equal(stBad.status, 'unconverged');

    const limIko = V2.evaluateBearingLimits(iko, { Trated: 50, rpm: 2000, lifeH: 5000, ratio: 16, ext: { Fr: 80, Fa: 30, M: 10 } });
    const limThk = V2.evaluateBearingLimits(thk, { Trated: 50, rpm: 2000, lifeH: 5000, ratio: 16, ext: { Fr: 80, Fa: 30, M: 10 } });
    assert.ok(Math.abs(limIko.M0 - iko.C0 * ((iko.d + iko.D) / 2) / 2000) < 1e-6);
    assert.equal(limIko.T_rated, 50, '토크 기준 B: 정격 = 의뢰');
    assert.equal(limIko.T_peak, 100, '토크 기준 B: 피크 = 2×');
    assert.equal(limIko.T_emerg, 150, '토크 기준 B: 비상 = 3×');
    assert.equal(limIko.s0Req, 3, '토크 기준 B: 출력 베어링 외력 fs ≥ 3 기본');
    assert.ok(limIko.s0Ext > 3 && limIko.extOk, '외력 fs≥3 + L10 충족');
    assert.match(limIko.formulaSource, /IKO/);
    assert.match(limThk.formulaSource, /THK 515-1E/);

    assert.deepEqual(V2.serializeMetric(Infinity, 'load_zero'), { status: 'unloaded', value: null });
    assert.deepEqual(V2.serializeMetric(Infinity, 'endurance'), { status: 'endurance_inf', value: null });
    assert.deepEqual(V2.serializeMetric(Infinity, 'unbounded'), { status: 'unbounded', value: null });
    const nearTie = [
      ['A', 50, 61], ['B', 50.04, 60], ['C', 50.08, 59],
    ].map(([model, torque, D]) => ({ ...iko, model, d: 40, dp: 50, B: 5, D, C0: torque * 40 }));
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const req = { Trated: 10, Tpeak: 20, Temerg: 30, s0: 1, ext: { Fr: 0, Fa: 0, M: 0 } };
    const rankings = orders.map(order => V2.selectBearingCandidates(req, { maxBearings: 3 }, order.map(i => nearTie[i]))
      .map(entry => entry.b.model).join(''));
    assert.equal(new Set(rankings).size, 1, '베어링 순위가 근접 동점의 입력 순서에 따라 달라지면 안 됨');
    console.log('1) Bearing stiffness, torque limits (Q1-A/Q4-C), Infinity serialization: PASS');
  }

  // 2) 정상 대표 시나리오: ≥3안 보장 + 3축 대표안(Q5-A) + Q6-A 링공유/분리 병행 + 불변량
  let detBase, detSpec, refSnap;
  {
    detBase = makeBase({
      Trated: 20, Tpeak: 40, Temerg: 60, rpm: 2000, lifeH: 5000, ratio: 16, Dmax: 90, Lmax: 55,
      ext: { Fr: 80, Fa: 30, M: 10 },
      duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 2, false);
    detSpec = { ratio: 16, OD: 90, H: 55, hollow: null, mods: [0.5, 0.6, 0.7, 0.8], betas: [0, 12] };
    const events = [];
    const t0 = Date.now();
    const res = await V2.run(detBase, detSpec, ENV, {
      onProgress: ev => events.push({ ...ev, elapsed: Date.now() - t0 }),
    });
    assert.ok(events.length > 0 && events[0].phase === 'shortlist', 'shortlist 진행률 이벤트 발행');
    assert.ok(events[0].elapsed <= 50, `첫 shortlist 진행률 ≤50ms 기대, 실제 ${events[0].elapsed}ms`);
    assert.equal(res.status, 'ok', `정상 케이스 ok 기대, 실제 ${res.status} (found=${res.coverage.foundCount}, reasons=${res.coverage.failReasons.join('; ')})`);
    assert.ok(res.coverage.foundCount >= 3 && res.coverage.satisfied, `≥3안 보장 기대, 실제 ${res.coverage.foundCount}`);
    const feas = res.recommendations.filter(r => r.fullyFeasible);
    assert.ok(feas.length >= 3, `추천안 중 완전 충족 ≥3개 기대, 실제 ${feas.length}`);

    const keys = new Set();
    for (const r of feas) {
      assert.equal(r.mountStatus, 'pass', '완전 충족안은 장착 pass 필수');
      assert.equal(r.failCount, 0);
      assert.ok(!keys.has(r.gearKey), '서로 다른 기어 조합');
      keys.add(r.gearKey);
      for (const s of r.stages) {
        assert.equal(s.R % s.s, 0, `단별 정수비 R%S=0 위반: ${s.R}/${s.s}`);
        assert.equal((s.s + s.R) % s.n, 0, '등간격 조립 조건');
      }
      // 1단 유성 절대 자전비 검증
      const s0 = r.stages[0];
      const i1 = 1 + s0.R / s0.s;
      const wPExpect = 1 / i1 - (s0.s / s0.p) * (1 - 1 / i1);
      assert.ok(Math.abs(r.dynamics.wP - wPExpect) < 1e-9, '유성 절대 자전비 공식 일치');
      assert.ok(r.dynamics.J_eq > 0 && Number.isFinite(r.dynamics.J_eq), '1단 환산 관성 양수');
      // BOM 질량 동기화 검증
      const mRecalc = ENV.PG.partsList(r.R, r.D).reduce((s, p) => s + (p.mass || 0) * (p.qty || 1), 0);
      assert.ok(Math.abs(mRecalc - r.mass) < 1e-6, 'BOM 질량 일치');
    }
    refSnap = JSON.stringify(V2.toDeterministicSnapshot(res));
    console.log(`2) Normal i=16 (≥3 feasible): PASS (found=${res.coverage.foundCount}, top=${res.recommendations.length}, ${res.ms}ms, roles=${res.recommendations.slice(0,3).map(r=>r.role).join(' | ')})`);
  }

  // 3) 결정성 검증: 동일 입력 10회 반복 + 청크 크기 변형 + 베어링 카탈로그 역순 셔플 → 100% 바이트 일치
  {
    for (let i = 0; i < 10; i++) {
      const r = await V2.run(detBase, detSpec, ENV, { chunkSize: i % 2 === 0 ? 17 : 500 });
      const snap = JSON.stringify(V2.toDeterministicSnapshot(r));
      assert.equal(snap, refSnap, `결정성 위반 (반복 ${i + 1}회차)`);
    }
    const revEnv = { ...ENV, bearings: [...ENV.bearings].reverse() };
    const rRev = await V2.run(detBase, detSpec, revEnv, { chunkSize: 31 });
    assert.equal(JSON.stringify(V2.toDeterministicSnapshot(rRev)), refSnap, '베어링 입력 순서 변형 시 결정성 위반');
    console.log('3) Determinism (10x repeat + chunkSize variance + reversed catalog): PASS (100% byte-identical)');
  }

  // 4) GC-01 (i=22.5): 엄격 정수비 해 없음 → Q3-A 완화 분기 동작 + 기존 GC-01 장착 input 분리 확인
  {
    const base1 = makeBase({
      Trated: 45, Tpeak: 111, Temerg: 150, rpm: 3000, lifeH: 5000, ratio: 22.5, Dmax: 76, Lmax: 40,
      ext: { Fr: 98.11, Fa: 25.54, M: 15.36 },
      duty: [{ torque: 100, time: 20, rpm: 0, mode: 'rated' }, { torque: 70, time: 30, rpm: 0, mode: 'rated' }, { torque: 40, time: 30, rpm: 0, mode: 'rated' }, { torque: 80, time: 20, rpm: 0, mode: 'stop' }],
    }, 2, true);
    const strictRes = await V2.run(base1, { ratio: 22.5, OD: 76, H: 40, mods: [0.5, 0.6, 0.7, 0.8], betas: [0, 12], modes: { shared: true, sep: true } }, ENV);
    assert.equal(strictRes.status, 'none');
    assert.equal(strictRes.coverage.foundCount, 0);
    assert.ok(strictRes.coverage.failReasons.some(s => /정수비/.test(s)), 'GC-01 엄격 모드 정수비 불가 사유 명시');
    assert.ok(strictRes.coverage.relaxations.some(s => /±1%/.test(s)), 'GC-01 완화안 제시');

    // Q3-A 사용자 완화 선택 시 (단별 정수비 해제 + ±1%) — 토크 기준 B에서 최소 충족 베어링 우선
    const relaxRes = await V2.run(base1, { ratio: 22.5, OD: 76, H: 40, mods: [0.5, 0.6, 0.7, 0.8], betas: [0, 12], relaxInteger: true, ratioTolPct: 1, modes: { shared: true, sep: true } }, ENV);
    assert.ok(relaxRes.recommendations.length > 0, 'GC-01 완화 모드 후보 도출');
    assert.ok(relaxRes.recommendations.every(r => Math.abs(r.ratio - 22.5) / 22.5 <= 0.01 + 1e-6), 'GC-01 완화 ±1% 범위 준수');
    const byModel = new Map(relaxRes.bearingsUsed.map(entry => [entry.bearing.model, entry]));
    assert.deepEqual([...byModel.keys()], [...new Set(relaxRes.recommendations.map(r => r.bearing.model))]);
    assert.equal(relaxRes.bearing.model, relaxRes.recommendations[0].bearing.model);
    assert.ok(relaxRes.recommendations[0].bearingLimits.extOk, '최소 충족 베어링 외력 fs≥3 + L10 충족');
    for (const row of relaxRes.recommendations) {
      const entry = byModel.get(row.bearing.model);
      assert.deepEqual(row.bearingLimits, entry.bearingLimits);
      assert.deepEqual(row.bearingStiffness, V2.bearingStiffness(row.bearing, E));
    }
    console.log(`4) GC-01 strict(none) & Q3-A relaxed(±1%): PASS (strict=0, relaxed=${relaxRes.recommendations.length}, feasible=${relaxRes.coverage.foundCount}, ${relaxRes.ms}ms)`);
  }

  // 5) GC-02 (i=20, 2단 분리 정수비 4×5): OD=62는 1~5순위 수명 충족 베어링 부재 → none+개선안, OD=70(RA5008 Ø66<70) 성능 ≤4초 & What-if 재판정
  {
    const base2 = makeBase({
      Trated: 28, Tpeak: 70, Temerg: 95, rpm: 3500, lifeH: 8000, ratio: 20, Dmax: 62, Lmax: 32,
      ext: { Fr: 88.40, Fa: 92.40, M: 21.00 },
      duty: [{ torque: 100, time: 20, rpm: 0, mode: 'rated' }, { torque: 60, time: 35, rpm: 0, mode: 'rated' }, { torque: 30, time: 30, rpm: 0, mode: 'rated' }, { torque: 70, time: 15, rpm: 0, mode: 'stop' }],
    }, 2, false);
    const res2Tight = await V2.run(base2, { ratio: 20, OD: 62, H: 32, mods: [0.4, 0.5, 0.6, 0.7], betas: [0, 12] }, ENV);
    assert.equal(res2Tight.status, 'none', 'GC-02 OD=62: 1~5순위 L10/fs 충족 베어링 부재 시 none 반환');
    assert.ok(res2Tight.coverage.relaxations.some(s => /외경/.test(s)), 'GC-02 OD=62: 외경 확대 개선안 제시');

    const res2 = await V2.run(base2, { ratio: 20, OD: 70, H: 32, mods: [0.4, 0.5, 0.6, 0.7], betas: [0, 12] }, ENV);
    assert.ok(res2.ms <= 4000, `GC-02 실행시간 ≤4000ms 목표, 실제 ${res2.ms}ms`);
    assert.ok(res2.recommendations.length > 0, 'GC-02 정수비(4×5 등) 후보 도출');
    for (const r of res2.recommendations) {
      for (const s of r.stages) assert.equal(s.R % s.s, 0, 'GC-02 단별 정수비 준수');
      if (!r.fullyFeasible && r.rank <= 3) {
        assert.ok(r.whatIf.length === 6, '미달 대표안 What-if 6개 조치 생성');
        for (const w of r.whatIf) {
          if (w.applied) assert.ok(Number.isFinite(w.cap) && Number.isFinite(w.massG) && typeof w.mountStatus === 'string', 'What-if 실제 재판정');
        }
      }
    }
    console.log(`5) GC-02 (OD62 none+relax, OD70 i=20 integer 4x5 + What-if + ≤4s): PASS (found=${res2.coverage.foundCount}, top=${res2.recommendations.length}, ${res2.ms}ms)`);
  }

  // 6) GC-03 (i=6, 1단 QDD 정수비) & 기존 GC-01/02/03 JSON 장착 상태(input/fail) 판별 회귀
  {
    const base3 = makeBase({
      Trated: 12, Tpeak: 25, Temerg: 35, rpm: 1800, lifeH: 5000, ratio: 6, Dmax: 52, Lmax: 22,
      ext: { Fr: 90.72, Fa: 44.16, M: 6.00 },
      duty: [{ torque: 100, time: 15, rpm: 0, mode: 'rated' }, { torque: 60, time: 35, rpm: 0, mode: 'rated' }, { torque: 30, time: 35, rpm: 0, mode: 'rated' }, { torque: 50, time: 15, rpm: 0, mode: 'stop' }],
    }, 1, false);
    const res3 = await V2.run(base3, { ratio: 6, OD: 52, H: 22, mods: [0.4, 0.5, 0.6, 0.7, 0.8], betas: [0, 12], modes: { one: true, shared: false, sep: false } }, ENV);
    assert.ok(res3.recommendations.length > 0, 'GC-03 1단 정수비 후보 도출');
    for (const r of res3.recommendations) {
      assert.equal(r.stages[0].R % r.stages[0].s, 0);
      const mRecalc = ENV.PG.partsList(r.R, r.D).reduce((s, p) => s + (p.mass || 0) * (p.qty || 1), 0);
      assert.ok(Math.abs(mRecalc - r.mass) < 1e-6, 'GC-03 최종 BOM 질량 동기화');
      const carrier = ENV.PG.partsList(r.R, r.D).find(p => p.id === 'carrier1');
      const geom = r.R.ctx.stages[0].carrier;
      const expected = 0.5 * carrier.mass * ((geom.outerD / 2000) ** 2 + (geom.innerD / 2000) ** 2);
      assert.ok(expected > 0 && Math.abs(r.dynamics.J_c1 - expected) < 1e-12, '캐리어 BOM 질량의 관성 반영');

    }

    // 장착 미확정(input) 및 장착 미달(fail)이 완전 충족에서 제외되는지 기존 T1 골든케이스 JSON으로 검증 (파일 존재 시)
    const gcDir = path.resolve(__dirname, '../../work/T1-골든케이스');
    if (fs.existsSync(path.join(gcDir, 'gc01-h2x-typeA-shared-ring.json'))) {
      for (const [fn, expMount] of [
        ['gc01-h2x-typeA-shared-ring.json', 'input'],
        ['gc02-h2x-typeB-split-ring.json', 'fail'],
        ['gc03-h2x-typeC-single-stage.json', 'fail'],
      ]) {
        const j = JSON.parse(fs.readFileSync(path.join(gcDir, fn), 'utf8'));
        const D = j.D;
        const b = ENV.bearings.find(x => `${x.maker} ${x.model}` === D.outBearing?.name) || ENV.bearings[0];
        const lim = V2.evaluateBearingLimits(b, D.req);
        const ev = V2.evaluateDesign(D, { OD: D.req.Dmax, H: D.req.Lmax, hollow: null }, { bearing: b, lim, type: D.config.stages === 1 ? 'one' : (D.config.sharedRing ? 'shared' : 'sep'), beta: D.stages[0].beta }, D.stages.map(s => s.b), { strictInteger: false }, ENV);
        assert.ok(ev.ok);
        assert.equal(ev.mountStatus, expMount, `${fn} 장착 상태 ${expMount} 기대, 실제 ${ev.mountStatus}`);
        assert.equal(ev.fullyFeasible, false, `${fn} 장착 ${expMount}는 완전 충족 불가`);
      }
    }
    console.log(`6) GC-03 (i=6 integer + BOM mass + legacy GC mounting input/fail): PASS (top=${res3.recommendations.length}, ${res3.ms}ms)`);
  }

  // 7) 중공 3상태(필수/중실/경량자동) & 중공 불가 경계 계약
  {
    const baseH = makeBase({ Trated: 15, Tpeak: 30, Temerg: 45, rpm: 2000, lifeH: 5000, ratio: 16, Dmax: 90, Lmax: 55, ext: { Fr: 0, Fa: 0, M: 0 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
    const rSolid = await V2.run(baseH, { ratio: 16, OD: 90, H: 55, hollow: 0, mods: [0.5, 0.6, 0.8], betas: [0, 12] }, ENV);
    assert.ok(rSolid.recommendations.length > 0 && rSolid.recommendations[0].stages.every(s => s.sunBore === 0), '중실 요청 시 sunBore === 0');

    const rHollow = await V2.run(baseH, { ratio: 16, OD: 90, H: 55, hollow: 8, mods: [0.5, 0.6, 0.8], betas: [0, 12] }, ENV);
    assert.ok(rHollow.recommendations.length > 0 && rHollow.recommendations[0].stages.every(s => s.sunBore === 8), '필수 중공 시 sunBore === 8');

    const rBadHollow = await V2.run(baseH, { ratio: 16, OD: 60, H: 40, hollow: 55, mods: [0.5, 0.6], betas: [0, 12] }, ENV);
    assert.equal(rBadHollow.status, 'none');
    assert.equal(rBadHollow.coverage.foundCount, 0);
    assert.ok(rBadHollow.coverage.relaxations.length > 0, '중공 불가 시 완화안 제시');
    console.log('7) Hollow 3-states (solid/required/auto) & impossible hollow contract: PASS');
  }

  // 8) 실행 중 AbortSignal 취소(<50ms) 및 재실행 정상 복구
  {
    const ac = new AbortController();
    let scheduledAt, timer, cancelledAt;
    await assert.rejects(() => V2.run(detBase, detSpec, ENV, {
      signal: ac.signal,
      onProgress: event => {
        if (event.phase !== 'eval' || event.done === 0 || event.done === event.total || scheduledAt !== undefined) return;
        scheduledAt = performance.now();
        timer = setTimeout(() => { cancelledAt = performance.now(); ac.abort(); }, 1);
      },
    }), { name: 'AbortError' });
    clearTimeout(timer);
    const cancelDelay = performance.now() - scheduledAt;
    assert.ok(cancelledAt !== undefined && cancelDelay < 50,
      `정밀평가 타이머 예약에서 취소 완료까지 50ms 미만, 실제 ${cancelDelay.toFixed(1)}ms`);
    // 취소 직후 재실행 정상 일치
    const after = await V2.run(detBase, detSpec, ENV);
    assert.equal(JSON.stringify(V2.toDeterministicSnapshot(after)), refSnap, '취소 후 재실행 결정성 일치');
    console.log(`8) AbortSignal cancel (${cancelDelay.toFixed(1)}ms < 50ms) & clean re-run: PASS`);
  }

  // 9) T22 토크 기준 B (정격=의뢰, 피크×2, 비상×3, 전문가 명시값 유지, 외력 fs≥3 차단) + noRegression + THK Km + 무부하 실출력 구분
  {
    // 외력 과다(M=30 N·m → CRBT305A P0=1690 N, fs=C0/P0=1.17 < 3) 시 출력 베어링 fs 미달 → fullyFeasible=false 필수
    const baseQ2 = makeBase({
      Trated: 8, Tpeak: 16, Temerg: 24, rpm: 1500, lifeH: 5000, ratio: 4, Dmax: 45, Lmax: 30, s0: 3,
      ext: { Fr: 100, Fa: 50, M: 30 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 1, false);
    const resQ2 = await V2.run(baseQ2, { ratio: 4, OD: 45, H: 30, bearing: 'IKO CRBT305A', lockBearing: true, betas: [0, 12], modes: { one: true, shared: false, sep: false } }, ENV);
    assert.equal(resQ2.coverage.foundCount, 0, '외력 fs<3 미달 시 foundCount=0 필수');
    assert.ok(resQ2.recommendations.length >= 3, '미달 추천안은 비교용으로 3안 이상 제공');
    assert.equal(resQ2.modTierUsed, 3, '미달안 3개를 확보해도 충족 3안 전에는 모듈 탐색을 끝내지 않는다');
    assert.ok(resQ2.recommendations.every(r => !r.fullyFeasible && r.failKeys.has('brg:fs')), '외력 fs<3 미달(brg:fs) 기록 필수');
    for (const r of resQ2.recommendations) {
      assert.equal(r.D.req.Trated, 8, '정격 = 의뢰값 유지');
      assert.equal(r.D.req.Tpeak, 16, '피크 = 2× 유지');
      assert.equal(r.D.req.Temerg, 24, '비상 = 3× 유지');
      assert.ok(!r.fails.some(f => /^verdict:비상/.test(f.key)), '비상에서 치면을 포함하는 엔진 집계는 필수 제외');
      assert.equal(r.failKeys.has('gear:root-at-emerg'), r.rootAtLimit.SF < 1.2, '비상에서 치근 SF만 필수');
      if (!r.R.peakCheck.ok) assert.ok(r.fails.some(f => /^verdict:피크/.test(f.key)), '피크 기어 판정 유지');
    }
    const tooth = resQ2.recommendations[0];
    assert.ok(Number.isFinite(tooth.rootCapacity) && tooth.rootCapacity > 0);
    assert.ok(V2.gearRootAtLimit(tooth.R.ctx, tooth.rootCapacity * 0.999, E, 1).ok, '치 파손 한계 미만');
    assert.ok(!V2.gearRootAtLimit(tooth.R.ctx, tooth.rootCapacity * 1.001, E, 1).ok, '치 파손 한계 초과');
    const contactFails = { evaluate: () => ({ rows: [{ SF: 1.2, SH: 0.8 }] }) };
    assert.ok(V2.gearRootAtLimit(null, 106.1, contactFails).ok, 'SF≥1.2 충족 시 비상에서의 SH 미달은 참고');
    // 무부하 외력(ext=0) 시 ob_s0는 'unloaded'로 직렬화 확인
    const baseZeroExt = makeBase({
      Trated: 8, rpm: 1500, lifeH: 5000, ratio: 4, Dmax: 45, Lmax: 30,
      ext: { Fr: 0, Fa: 0, M: 0 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 1, false);
    const resZero = await V2.run(baseZeroExt, { ratio: 4, OD: 45, H: 30, bearing: 'IKO CRBT305A', lockBearing: true, betas: [0, 12], modes: { one: true, shared: false, sep: false } }, ENV);
    const obEv = resZero.recommendations[0]?.evidence?.find(e => e.id === 'ob_s0');
    assert.deepEqual(obEv?.calc, { status: 'unloaded', value: null }, '무부하 출력 베어링 s0는 unloaded 직렬화');

    // noRegression 단위 검증: 동수 다른 항목 교체 금지 + pass→input 악화 금지
    assert.equal(V2.noRegression({ ok: true, mountStatus: 'pass', failCount: 1, failKeys: new Set(['verdict:SH']) }, { ok: true, mountStatus: 'pass', failCount: 1, failKeys: new Set(['mount:2-8']) }), false, '미달 동수 타항목 교체 금지');
    assert.equal(V2.noRegression({ ok: true, mountStatus: 'pass', failCount: 0, failKeys: new Set() }, { ok: true, mountStatus: 'input', failCount: 0, failKeys: new Set() }), false, '장착 pass→input 악화 금지');
    assert.equal(V2.noRegression({ ok: true, mountStatus: 'pass', failCount: 1, failKeys: new Set(['verdict:SH']) }, { ok: true, mountStatus: 'pass', failCount: 0, failKeys: new Set() }), true, '기존 미달 해소 허용');

    // THK RA5008 / RB5013 T8-B 공식 선도 Km 판독 통합 검증
    const ra50 = ENV.bearings.find(b => b.model === 'RA5008');
    const stRa = V2.bearingStiffness(ra50, E);
    assert.equal(stRa.method, 'chart-secant+rollerModel');
    assert.equal(stRa.Km, 43.6);
    assert.ok(stRa.KmModel > 0 && stRa.chartReading?.Km === 43.6);
    console.log('9) Q2-A blocking regression + noRegression invariants + THK chart Km + unloaded output: PASS');
  }

  // 10) T18 모듈 우선순위 규칙 (1순위 0.4·0.6 → 2순위 0.5·0.8 → 3순위 0.7·1.0, 상위 순위 우선 정렬·표기·결정성)
  {
    assert.equal(V2.moduleTier(0.4), 1);
    assert.equal(V2.moduleTier(0.6), 1);
    assert.equal(V2.moduleTier(0.5), 2);
    assert.equal(V2.moduleTier(0.8), 2);
    assert.equal(V2.moduleTier(0.7), 3);
    assert.equal(V2.moduleTier(1.0), 3);
    const stages = V2.buildModTierStages([0.4, 0.5, 0.6, 0.7, 0.8, 1.0]);
    assert.deepEqual(stages, [
      { tier: 1, mods: [0.4, 0.6] },
      { tier: 2, mods: [0.4, 0.5, 0.6, 0.8] },
      { tier: 3, mods: [0.4, 0.5, 0.6, 0.7, 0.8, 1.0] },
    ], '모듈 3단계 누적 파티션 일치');

    // T26 출력 베어링 수급 우선순위 (1: THK RA → 2: THK RAU → 3: IKO CRBS…8 → 4: IKO CRBS…V → 5: IKO CRBT → 6: 그 외 "수급 확인 필요")
    assert.equal(V2.bearingSupplyTier({ maker: 'THK', series: 'RA', model: 'RA5008' }), 1);
    assert.equal(V2.bearingSupplyTier({ maker: 'THK', series: 'RAU', model: 'RAU5005' }), 2);
    assert.equal(V2.bearingSupplyTier({ maker: 'IKO', series: 'CRBS', model: 'CRBS508' }), 3);
    assert.equal(V2.bearingSupplyTier({ maker: 'IKO', series: 'CRBS', model: 'CRBS708' }), 3);
    assert.equal(V2.bearingSupplyTier({ maker: 'IKO', series: 'CRBS…V', model: 'CRBS608V' }), 4);
    assert.equal(V2.bearingSupplyTier({ maker: 'IKO', series: 'CRBT', model: 'CRBT505A' }), 5);
    assert.equal(V2.bearingSupplyTier({ maker: 'IKO', series: 'CRBHV', model: 'CRBHV6013A' }), 6);
    assert.equal(V2.bearingSupplyTier({ maker: 'IKO', series: 'CRBFV', model: 'CRBFV2512AT' }), 6);
    assert.equal(V2.bearingSupplyTier({ maker: 'THK', series: 'RB', model: 'RB5013' }), 6);
    assert.equal(V2.bearingSupplyLabel(1), '베어링 1순위');
    assert.equal(V2.bearingSupplyLabel(5), '베어링 5순위');
    assert.equal(V2.bearingSupplyLabel(6), '목록 외 (수동)');

    // T26c 경량안 전용 베어링 수급 우선순위 (1: THK RAU → 2: IKO CRBT → 3: THK RA → 4: IKO CRBS…8 → 5: IKO CRBS…V → 6: 그 외)
    assert.equal(V2.bearingLightSupplyTier({ maker: 'THK', series: 'RAU', model: 'RAU4005' }), 1);
    assert.equal(V2.bearingLightSupplyTier({ maker: 'IKO', series: 'CRBT', model: 'CRBT405A' }), 2);
    assert.equal(V2.bearingLightSupplyTier({ maker: 'THK', series: 'RA', model: 'RA5008' }), 3);
    assert.equal(V2.bearingLightSupplyTier({ maker: 'IKO', series: 'CRBS', model: 'CRBS508' }), 4);
    assert.equal(V2.bearingLightSupplyTier({ maker: 'IKO', series: 'CRBS…V', model: 'CRBS508V' }), 5);
    assert.equal(V2.bearingLightSupplyTier({ maker: 'IKO', series: 'CRBHV', model: 'CRBHV6013A' }), 6);

    // T22b+T26+T26c: 의뢰 20 / 피크 40 / 비상 60 / i=16 / Ø90 / H55 → 표준·고토크 THK RA, 경량 THK RAU, 전안 Zr ≤ 130 & D < 90
    const baseT1 = makeBase({
      Trated: 20, Tpeak: 40, Temerg: 60, rpm: 2000, lifeH: 5000, ratio: 16, Dmax: 90, Lmax: 55,
      ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 2, false);
    const rT1 = await V2.run(baseT1, { ratio: 16, OD: 90, H: 55, mods: [0.4, 0.5, 0.6, 0.7, 0.8, 1.0], betas: [0, 12] }, ENV);
    assert.equal(rT1.status, 'ok', 'T26c 3안 탐색 충족');
    const [recStd, recLight, recHigh] = rT1.recommendations.slice(0, 3);
    assert.ok(recStd.supplyTier === 1 && /^RA\d/.test(recStd.bearing.model) && recStd.bearing.D < 90,
      `T26c: 표준안 1순위 THK RA & D < 90 (${recStd.bearing.model} D=${recStd.bearing.D})`);
    assert.ok(recHigh.supplyTier === 1 && /^RA\d/.test(recHigh.bearing.model) && recHigh.bearing.D < 90,
      `T26c: 고토크안 1순위 THK RA & D < 90 (${recHigh.bearing.model} D=${recHigh.bearing.D})`);
    assert.ok(recLight.lightSupplyTier === 1 && /^RAU\d/.test(recLight.bearing.model) && recLight.bearing.D < 90,
      `T26c: 경량안 경량 1순위 THK RAU & D < 90 (${recLight.bearing.model} D=${recLight.bearing.D})`);
    assert.ok(rT1.recommendations.every(r => r.stages.every(s => s.R <= 130)),
      `T26c: 전 추천안 1·2단 링기어 잇수 Zr ≤ 130 (${rT1.recommendations.slice(0,3).map(r=>r.stages.map(s=>s.R).join('/')).join(', ')})`);
    // T29 설계 규칙 회귀: 전 단 b ≥ 10·m & 캐리어 두께(양단 b+10·m / 편단 10·m) + 전문가 수동 경고(checks 3-7, 6-6)
    for (const r of rT1.recommendations.slice(0, 3)) {
      r.stages.forEach((s, si) => {
        assert.ok(s.b >= 10 * s.m - 1e-6, `T29: ${si + 1}단 치폭 b(${s.b}) ≥ 10m(${10 * s.m})`);
        const stg = r.R.ctx.stages[si];
        const dbl = stg.st.pin?.type !== 'single';
        const expW = dbl ? s.b + 10 * s.m : 10 * s.m;
        assert.ok(Math.abs(stg.carrier.width - expW) < 1e-2, `T29: ${si + 1}단 캐리어 두께 ${stg.carrier.width} === ${expW}`);
      });
    }
    {
      const thinD = JSON.parse(JSON.stringify(recStd.D));
      thinD.stages[0].b = 2.5; // < 10*m
      thinD.stages[0].carrier.width = 2.0; // < 10*m
      const thinR = E.analyze(thinD);
      const thinCK = ENV.C.compute(thinR, thinD, {});
      assert.equal(thinCK['3-7'].ok, false, 'T29 전문가 수동 설계: b < 10m 시 3-7 미달 경고');
      assert.equal(thinCK['6-6'].ok, false, 'T29 전문가 수동 설계: 캐리어 두께 미달 시 6-6 미달 경고');
    }
    assert.ok(recLight.OD < recStd.OD && recStd.OD < recHigh.OD,
      `T22b 규칙 C: 3안 외경 분산 필수 (경량 ${recLight.OD} < 표준 ${recStd.OD} < 고토크 ${recHigh.OD})`);
    assert.ok(recHigh.OD >= 81, `T22b: 고토크안 외경 ≥ Ø81(90% of 90), 실제 Ø${recHigh.OD}`);
    assert.ok(rT1.recommendations.slice(0, 3).every(r => r.bearingLimits.s0Ext >= 3 && r.bearingLimits.s0Emerg >= 1),
      'T22b: 3안 모두 정격 fs≥3 AND 비상 fs≥1 충족');
    assert.ok(rT1.recommendations.slice(0, 3).every(r => !r.shiftApplied), 'T22b: 무전위로 3안 확보 시 전위 미적용(최후순위)');
    assert.ok(recStd.evidence.some(e => e.id === 'mod_tier' && /모듈 [123]순위/.test(e.calc)), '근거에 모듈 우선순위 표기');
    assert.ok(recStd.evidence.some(e => e.id === 'brg_M0_check'), '근거에 베어링 M0 점검 표시');
    const rT1b = await V2.run(baseT1, { ratio: 16, OD: 90, H: 55, mods: [1.0, 0.7, 0.8, 0.5, 0.6, 0.4], betas: [12, 0] }, ENV);
    assert.equal(JSON.stringify(V2.toDeterministicSnapshot(rT1b)), JSON.stringify(V2.toDeterministicSnapshot(rT1)), '모듈 입력 순서 무관 결정성 유지');

    // T26 엄격 미만(D < Dmax) 검증: Dmax=66이면 D=66인 RA5008 제외 → 2순위 THK RAU(D=61 < 66) 자동 폴백
    const base66 = makeBase({
      Trated: 20, Tpeak: 40, Temerg: 60, rpm: 2000, lifeH: 5000, ratio: 16, Dmax: 66, Lmax: 55,
      ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 2, false);
    const r66 = await V2.run(base66, { ratio: 16, OD: 66, H: 55, mods: [0.4, 0.5, 0.6, 0.7, 0.8, 1.0], betas: [0, 12] }, ENV);
    assert.ok(r66.recommendations.length > 0 && r66.recommendations[0].supplyTier === 2 && r66.recommendations[0].bearing.D < 66,
      `T26 엄격 미만: Dmax=66에서 D=66 RA5008 제외 후 2순위 THK RAU(D<66) 선택 (실제 ${r66.recommendations[0]?.bearing?.model} D=${r66.recommendations[0]?.bearing?.D})`);

    // T26 목록 외 시리즈 제외 검증: 1~5순위 외 시리즈만 있는 풀에서는 자동 탐색 status='none' + 개선안 제시 (전문가 수동 lockBearing은 허용)
    const tier6Only = { ...ENV, bearings: ENV.bearings.filter(b => V2.bearingSupplyTier(b) === 6) };
    const base80 = makeBase({
      Trated: 20, Tpeak: 40, Temerg: 60, rpm: 2000, lifeH: 5000, ratio: 16, Dmax: 80, Lmax: 55,
      ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 2, false);
    const rNone = await V2.run(base80, { ratio: 16, OD: 80, H: 55, mods: [0.4, 0.5, 0.6], betas: [0, 12] }, tier6Only);
    assert.equal(rNone.status, 'none', '목록 외 시리즈만 존재 시 자동 탐색 후보 완전 제외(status=none)');
    assert.equal(rNone.recommendations.length, 0);
    assert.ok(rNone.coverage.relaxations.some(s => /외경/.test(s)), '충족 베어링 없음 시 외경 완화 등 개선안 제시');
    const rManual = await V2.run(base80, { ratio: 16, OD: 80, H: 55, bearing: 'IKO CRBHV5013A', lockBearing: true, mods: [0.4, 0.6], betas: [0, 12] }, tier6Only);
    assert.ok(rManual.recommendations.length > 0 && rManual.recommendations[0].bearing.model === 'CRBHV5013A', '전문가 수동 지정(lockBearing)은 목록 외 베어링 유지');

    // R-T26 회귀 1: 1순위 충족안 1개(Ø76) + 2순위 충족안 3개(Ø51/61/76, 더 높은 cap) → 1순위 충족안 반드시 보존(빈 슬롯 2개만 2순위)
    const mkRow = (id, supplyTier, OD, cap, gearKey = id) => ({
      gearKey, canonicalKey: id, fullyFeasible: true, failCount: 0, mountPending: false,
      supplyTier, shiftApplied: false, modTier: 1, OD, mass: OD / 100, cap, balance: 0.9,
      stages: [{ n: 3 }, { n: 3 }], dynamics: { J_eq: OD * 1e-6, eta1: 0.95, stiffnessOut: OD },
    });
    const mix1 = [
      mkRow('t1-76', 1, 76, 20.5, 'g-t1-76'),
      mkRow('t2-51', 2, 51, 21.0, 'g-t2-51'),
      mkRow('t2-61', 2, 61, 22.0, 'g-t2-61'),
      mkRow('t2-76', 2, 76, 35.0, 'g-t2-76'),
    ];
    const pickedMix1 = V2.pickRepresentativeTop(mix1, 3);
    assert.equal(pickedMix1.length, 3);
    assert.ok(pickedMix1.some(r => r.canonicalKey === 't1-76' && r.supplyTier === 1),
      `R-T26: 1순위 충족안 1개가 2순위 3안에 밀려 사라지면 안 됨 (${pickedMix1.map(r => r.canonicalKey).join(', ')})`);

    // R-T26 회귀 2: 1순위 충족안 2개 + 2순위 3개 → 1순위 2개 모두 보존 + 빈 슬롯 1개만 2순위
    const mix2 = [mkRow('t1-66', 1, 66, 20.1, 'g-t1-66'), ...mix1];
    const pickedMix2 = V2.pickRepresentativeTop(mix2, 3);
    assert.equal(pickedMix2.filter(r => r.supplyTier === 1).length, 2,
      `R-T26: 1순위 충족안 2개 모두 보존 (${pickedMix2.map(r => r.canonicalKey).join(', ')})`);

    // R-T26 회귀 3: 동일 기어 조합 중복 제거에서 2순위 높은 cap이 1순위 충족안을 대체 금지
    const duped = V2.dedupeByGearCombo([
      mkRow('t2-same', 2, 76, 40.0, 'same-gear'),
      mkRow('t1-same', 1, 76, 21.0, 'same-gear'),
    ]);
    assert.equal(duped.length, 1);
    assert.equal(duped[0].canonicalKey, 't1-same', 'R-T26: 동일 기어 조합 중복 제거 시 상위 수급 순위 충족안 보존');

    // 전문가 명시 피크/비상 배율 유지 확인 (예: 피크 55, 비상 85 입력 시 2×/3×로 덮어쓰지 않음)
    const limCustom = V2.evaluateBearingLimits(ENV.bearings.find(b => b.model === 'CRBT505A'), {
      Trated: 20, Tpeak: 55, Temerg: 85, rpm: 2000, lifeH: 5000, ratio: 16, ext: { Fr: 80, Fa: 30, M: 10 },
    });
    assert.equal(limCustom.T_peak, 55, '전문가 명시 피크 유지');
    assert.equal(limCustom.T_emerg, 85, '전문가 명시 비상 유지');

    // 비상 외력 fs < 1 차단 검증: 전문가 비상 5×(100 N·m)에서 정격 fs≥3이지만 비상 fs<1인 경우 미달 처리 필수
    const limEmergFail = V2.evaluateBearingLimits(ENV.bearings.find(b => b.model === 'CRBT505A'), {
      Trated: 20, Tpeak: 50, Temerg: 100, rpm: 2000, lifeH: 5000, ratio: 16, ext: { Fr: 100, Fa: 40, M: 21 },
    });
    assert.ok(limEmergFail.s0Ext >= 3 && limEmergFail.s0Emerg < 1 && !limEmergFail.extOk, '정격 fs≥3여도 비상 fs<1이면 extOk=false');

    // 최소 베어링 1순위 {0.4, 0.6}만으로 ≥3안 충족 시 2·3순위 미확장 (단일 베어링 잠금 기준)
    const baseT1Only = makeBase({
      Trated: 25, Tpeak: 50, Temerg: 75, rpm: 2000, lifeH: 5000, ratio: 16, Dmax: 90, Lmax: 55,
      ext: { Fr: 100, Fa: 40, M: 15 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }],
    }, 2, false);
    const rT1Only = await V2.run(baseT1Only, { ratio: 16, OD: 90, H: 55, bearing: 'IKO CRBHV6013A', lockBearing: true, mods: [0.4, 0.5, 0.6, 0.7, 0.8, 1.0], betas: [0, 12] }, ENV);
    assert.equal(rT1Only.status, 'ok');
    assert.equal(rT1Only.modTierUsed, 1, '1순위 {0.4, 0.6}만으로 ≥3안 확보 시 2순위 미확장');
    assert.ok(rT1Only.recommendations.slice(0, 3).every(r => r.modTier === 1 && r.modTierLabel === '모듈 1순위'), '상위 3안 모두 모듈 1순위');

    // 1순위 제외([0.5, 0.8, 0.7, 1.0]) → 2순위 {0.5, 0.8} 우선 탐색·선정 (3순위 미확장)
    const rT2 = await V2.run(baseT1Only, { ratio: 16, OD: 90, H: 55, bearing: 'IKO CRBHV6013A', lockBearing: true, mods: [0.5, 0.7, 0.8, 1.0], betas: [0, 12] }, ENV);
    assert.equal(rT2.status, 'ok', '2순위 탐색 충족');
    assert.equal(rT2.modTierUsed, 2, '2순위 {0.5, 0.8}만으로 ≥3안 확보 시 3순위 미확장');
    assert.ok(rT2.recommendations.slice(0, 3).every(r => r.modTier === 2 && r.modTierLabel === '모듈 2순위'), '상위 3안 모두 모듈 2순위');

    // 1·2순위 제외([0.7, 1.0]) → 3순위 탐색 및 표기 확인
    const rT3 = await V2.run(baseT1Only, { ratio: 16, OD: 90, H: 55, bearing: 'IKO CRBHV6013A', lockBearing: true, mods: [0.7, 1.0], betas: [0, 12] }, ENV);
    assert.equal(rT3.modTierUsed, 3, '3순위 도달 확인');
    assert.ok(rT3.recommendations.length > 0 && rT3.recommendations.every(r => r.modTier === 3 && r.modTierLabel === '모듈 3순위'), '3순위 표기 일치');
    console.log('10) T22b bearing rule C (min/mid/max OD spread) + emerg fs>=1 + zero-shift-first + T18 tiers: PASS');
  }

  console.log('recommend_v2_test: ALL 10 SUITES PASSED');
}

main().catch(e => { console.error(e); process.exit(1); });
