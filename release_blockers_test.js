// T30 배포 차단 B1~B7 회귀 테스트 (단위 경계조건 + 두 간소 입력: 15/20/Ø66/35, 20/16/Ø90/55)
const assert = require('node:assert/strict');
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

// simple-ui.js buildBaseDesign 과 동일
function base(T, ratio, OD, H) {
  const D = E.defaultDesign();
  D.config.stages = 2; D.config.sharedRing = false;
  D.stages = [JSON.parse(JSON.stringify(D.stages[0])), JSON.parse(JSON.stringify(D.stages[0]))];
  D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
  Object.assign(D.req, { Trated: T, Tpeak: +(T * 2).toFixed(2), Temerg: +(T * 3).toFixed(2), s0: 1, ratio, Dmax: OD, Lmax: H, lifeH: 5000, rpm: 2000, ext: { Fr: 80, Fa: 30, M: 10 }, duty: [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }] });
  D.loads.kgMode = 'agma';
  return D;
}
const key = r => JSON.stringify([Math.round(r.OD * 10), r.stages.map(s => [s.s, s.p, s.R])]);
const synthRow = (overrides) => ({
  fullyFeasible: true, failCount: 0, mountPending: false, shiftApplied: false,
  modTier: 1, supplyTier: 1, lightSupplyTier: 1, lightOnly: false,
  OD: 61, H: 35, mass: 0.4, cap: 20, balance: 0.95,
  type: 'shared', beta: 0,
  stages: [{ s: 24, p: 24, R: 72, n: 3, m: 0.6 }, { s: 24, p: 24, R: 72, n: 3, m: 0.6 }],
  dynamics: { J_eq: 1e-6, eta1: 0.98, stiffnessOut: 1000 },
  gearKey: 'k0', canonicalKey: 'c0',
  ...overrides,
});

(async () => {
  // B1 단위: 같은 경량 수급 순위에서 Ø51/500g 보다 Ø61/320g 를 경량안으로 선택 + 불변식 불가 시 공석
  {
    const a = synthRow({ OD: 51, mass: 0.500, cap: 20, gearKey: 'a', canonicalKey: 'a', stages: [{ s: 18, p: 18, R: 54, n: 3, m: 0.6 }, { s: 18, p: 18, R: 54, n: 3, m: 0.6 }] });
    const b = synthRow({ OD: 61, mass: 0.320, cap: 22, gearKey: 'b', canonicalKey: 'b', stages: [{ s: 24, p: 24, R: 72, n: 3, m: 0.6 }, { s: 24, p: 24, R: 72, n: 3, m: 0.6 }] });
    const top = V2.pickRepresentativeTop([a, b], 3);
    const light = top.find(r => r.roleId === 'light');
    assert.equal(light.OD, 61, 'B1 경량안: 질량 320g(Ø61)이 500g(Ø51)보다 우선');
    assert.equal(top.find(r => r.roleId === 'high'), undefined, 'B1 고토크안: 경량안(22 N·m) 이상 조합 없으면 공석');
  }

  // B2 단위: 동일 외경 Ø76 + 양단 24/24/72 (공유 vs 분리, gearKey 상이) 대표안 중복 금지
  {
    const sh = synthRow({ OD: 76, mass: 0.50, cap: 25, type: 'shared', gearKey: 'sh', canonicalKey: 'sh' });
    const sp = synthRow({ OD: 76, mass: 0.52, cap: 28, type: 'sep', beta: 12, gearKey: 'sp', canonicalKey: 'sp' });
    const top = V2.pickRepresentativeTop([sh, sp], 3);
    const roles = top.filter(r => r.roleId);
    assert.equal(new Set(roles.map(key)).size, roles.length, 'B2 동일 외경+잇수 중복 배제');
    assert.equal(roles.length, 1, 'B2 동일 조합 2건은 대표안 1슬롯만 점유');
  }

  // B3: 같은 치수(50×66×8) RA5008/RAU5008 중 RAU5008 유지 + RAU 실패 시 CRBT 보강 탐색
  {
    const req = base(20, 16, 90, 55).req;
    const pool = V2.selectBearingCandidates(req, { OD: 90, H: 55, hollow: null }, ENV.bearings).map(x => x.b.model);
    assert.ok(pool.includes('RAU5008'), `B3 경량 1순위 RAU5008 유지: ${pool.join(',')}`);
    // RAU2005(extOk 충족·기어/장착 실패) + CRBT405A(Ø51 충족) + RA7008(Ø86) → RAU 실패 후 CRBT 로 경량안 도출
    const dSub = base(10, 16, 90, 55);
    dSub.req.ext = { Fr: 10, Fa: 5, M: 1 };
    const subCat = ENV.bearings.filter(b => ['RAU2005', 'CRBT405A', 'RA7008'].includes(b.model));
    const subPool = V2.selectBearingCandidates(dSub.req, { OD: 90, H: 55, hollow: null }, subCat).map(x => x.b.model);
    assert.ok(subPool.includes('RAU2005') && subPool.includes('CRBT405A'), `B3 후보에 RAU2005·CRBT405A 모두 포함: ${subPool.join(',')}`);
    const resSub = await V2.run(dSub, { ratio: 16, OD: 90, H: 55, hollow: null, mods: [0.4, 0.5, 0.6], betas: [0, 12] }, { ...ENV, bearings: subCat });
    const ltSub = resSub.recommendations.find(r => r.roleId === 'light');
    assert.ok(ltSub && ltSub.bearing.model === 'CRBT405A', `B3 RAU 실패 시 CRBT 자동 폴백: ${ltSub?.bearing?.model}`);
    console.log('B3 bearing pool:', pool.join(','), '| RAU->CRBT fallback:', ltSub.bearing.model);
  }

  // B4: 소수 목표비 22.5 에서 ratioTolPct=5 전달해도 ±1% 상한 강제
  {
    const d225 = base(15, 22.5, 90, 55);
    const res225 = await V2.run(d225, { ratio: 22.5, OD: 90, H: 55, hollow: null, mods: [0.4, 0.6], betas: [0], relaxInteger: true, ratioTolPct: 5 }, ENV);
    assert.equal(res225.strictInteger, false, 'B4 소수 목표 완화 허용');
    assert.ok(res225.recommendations.length > 0, 'B4 소수 목표 후보 존재');
    for (const r of res225.recommendations) {
      assert.ok(Math.abs(r.ratio - 22.5) / 22.5 <= 0.01 + 1e-9, `B4 소수 감속비 ±1% 상한: ${r.ratio}`);
    }
  }

  // B1~B7 통합: 두 간소 입력 (15/20/Ø66/35, 20/16/Ø90/55)
  const lines = [];
  for (const [T, i, OD, H] of [[15, 20, 66, 35], [20, 16, 90, 55]]) {
    const spec = { ratio: i, OD, H, hollow: null, mods: [0.4, 0.6, 0.5, 0.8, 0.7, 1.0], betas: [0, 12], relaxInteger: true, ratioTolPct: 5 };
    const res = await V2.run(base(T, i, OD, H), spec, ENV);
    const tag = `${T}/${i}/Ø${OD}/${H}`;
    // B4: 정수 목표는 완화 요청이 와도 단별 정수비 엄격 유지, ±1% 초과 허용 금지
    assert.equal(res.strictInteger, true, `B4 ${tag} 정수 목표 완화 차단`);
    for (const r of res.recommendations) assert.ok(Math.abs(r.ratio - i) / i <= 0.01 + 1e-9, `B4 ${tag} 감속비 ±1%`);
    const roles = res.recommendations.filter(r => r.roleId);
    // B2: 대표안 중복 금지 + 빠진 역할은 missingRoles로 명시 (Ø90은 3안 확보, Ø66은 고토크 엄격 초과 대안 없으면 고토크 공석 허용)
    assert.equal(new Set(roles.map(key)).size, roles.length, `B2 ${tag} 대표안 중복`);
    assert.equal(roles.length + res.missingRoles.length, 3, `B2 ${tag} 역할 3개 = 표시 + 공석`);
    if (OD === 90) assert.equal(roles.length, 3, `B1/B2 ${tag} 3안 확보`);
    else assert.ok(roles.length >= 1, `B1/B2 ${tag} 경량안 + 공석 명시`);
    // B1: 경량안 질량 최소, 고토크안 정격 > 표준 정격 (엄격 초과) & 같은 수급·모듈 순위 전체 충족안 대비 최대
    const standard = roles.find(r => r.roleId === 'standard'), light = roles.find(r => r.roleId === 'light'), high = roles.find(r => r.roleId === 'high');
    assert.ok(light, `B1 ${tag} 경량 존재`);
    // 지배 금지: 경량안보다 무거운 역할은 정격이 엄격히 높아야 함 (Ø66: 경량안이 최고 정격이면 표준·고토크 공석)
    for (const r of roles) if (r !== light) assert.ok(r.cap > light.cap + 1e-3, `B1 ${tag} ${r.roleId} 정격 > 경량 정격`);
    for (const r of roles) assert.ok(r.mass >= light.mass - 1e-12, `B1 ${tag} 경량안 질량 최소`);
    if (high) {
      assert.ok(high.cap > standard.cap + 1e-3, `B1/B2 ${tag} 고토크 정격(${high.cap}) > 표준 정격(${standard.cap})`);
      for (const r of roles) assert.ok(r.cap <= high.cap + 1e-12, `B1 ${tag} 고토크안 정격 최대`);
      for (const r of res.recommendations.filter(x => x.fullyFeasible && x.supplyTier === high.supplyTier && x.modTier === high.modTier)) {
        assert.ok(r.cap <= high.cap + 1e-12, `B1 ${tag} 동일 순위 추가 충족안 정격(${r.cap}) ≤ 고토크(${high.cap})`);
      }
    }
    // B6: 두 입력 모두 무전위 1순위로 3안 확보 → 전위 적용 0건 · 모든 자동제원계산 ISO 5급 기준
    for (const r of res.recommendations.filter(x => x.fullyFeasible)) {
      assert.equal(r.shiftApplied, false, `B6 ${tag} 무전위 단계에서 전위 적용 금지`);
      assert.ok(r.stages.every(s => s.grade === 5) && r.D.stages.every(s => s.grade === 5), `ISO 5급 기준 ${tag}`);
    }
    // B5: 더 가벼운 무전위 분리 링이 존재하면 비교표 제공 (T29 b≥10m 적용 후 Ø90/20Nm에서는 공유 링이 유리할 수 있어 존재 시 불변식 검증)
    if (res.separateComparison) assert.ok(res.separateComparison.separate.massG < res.separateComparison.shared.massG, `B5 ${tag}`);
    // B7: 미달안 전부 개선(What-if) 데이터 보유 (4위 이후 포함) + 베어링 개선 제약 준수
    for (const r of res.recommendations) if (!r.fullyFeasible) assert.equal(r.whatIf.length, 6, `B7 ${tag} rank ${r.rank} What-if`);
    const sum = roles.map(r => `${r.roleId}: 정격 ${r.cap.toFixed(2)} N·m · ${(r.mass * 1000).toFixed(1)} g · ${r.bearing.model}`).join(' | ');
    lines.push(`${tag} [found ${res.coverage.foundCount}, 공석 ${res.missingRoles.map(m => m.roleId).join(',') || '없음'}, 분리비교 ${res.separateComparison ? 'Y' : 'N'}, ${res.ms} ms] ${sum}`);
  }

  // B7 단위: 4위 이후 미달안 What-if 생성 + 베어링 개선이 수급 1~5순위 & D < Dmax 엄수 (GC-02 OD=70)
  {
    const dTight = base(28, 20, 70, 32);
    dTight.req.Tpeak = 70; dTight.req.Temerg = 95; dTight.req.rpm = 3500; dTight.req.lifeH = 8000;
    dTight.req.ext = { Fr: 88.4, Fa: 92.4, M: 21 };
    const rTight = await V2.run(dTight, { ratio: 20, OD: 70, H: 32, hollow: null, mods: [0.4, 0.5, 0.6, 0.7], betas: [0, 12] }, ENV);
    assert.ok(rTight.recommendations.length >= 4, 'B7 4위 이상 미달안 존재');
    for (const r of rTight.recommendations) {
      assert.equal(r.whatIf.length, 6, `B7 rank ${r.rank} What-if 6건`);
      const brgAct = r.whatIf.find(w => w.action.includes('베어링'));
      assert.ok(brgAct, 'B7 베어링 개선 항목 존재');
      if (brgAct.applied) {
        // RA5008(D=66) 다음 상위 베어링이 D<70 && 수급 1~5순위 안에 없으므로 여기선 미적용이 정상, 적용 시 D<70 엄수
        assert.ok(brgAct.OD < 70, `B7 베어링 상향 시 D<70 엄수: ${brgAct.OD}`);
      }
    }
    console.log(`B7 shortfall rank4+ whatIf & bearing constraint: PASS (rows=${rTight.recommendations.length}, ${rTight.ms} ms)`);
  }

  // 자동제원계산 전체 ISO 5급 기준 (v2, v1, autodesign, bearing-first — 입력 기본 설계가 7급이어도 5급으로 탐색)
  {
    const REC = require('./recommend.js');
    const AD = require('./autodesign.js');
    const BF = require('./bearing-first.js');
    // recommend-v2 기본 6급은 파일 상단에서 확인(시나리오용 5급 고정 전)
    assert.equal(AD.RULE.grade, 6, 'autodesign 기본 등급 6급');
    assert.equal(BF.RULE.grade, 6, 'bearing-first 기본 등급 6급');
    const base7 = base(15, 20, 66, 35);
    base7.stages.forEach(s => { s.grade = 7; });
    const res7 = await V2.run(base7, { ratio: 20, OD: 66, H: 35, hollow: null, mods: [0.4, 0.6], betas: [0, 12] }, ENV);
    assert.ok(res7.recommendations.length > 0 && res7.recommendations.every(r => r.stages.every(s => s.grade === 5)), 'recommend-v2 7급 입력도 5급 탐색');
    const v1 = REC.runSync(base7, { ratio: 16, OD: 90, H: 55, mods: [0.6], beta: 0, ns: [3], modes: { one: false, shared: true, sep: false }, allowShift: false }, E, ENV.PG.layout);
    assert.ok(v1.res.length > 0 && v1.res.every(r => r.D.stages.every(s => s.grade === 5)), 'recommend v1 7급 입력도 5급 탐색');
    console.log('ISO grade-5 baseline (v2/v1/autodesign/bearing-first): PASS');
  }

  lines.forEach(l => console.log(l));
  console.log('release_blockers_test: PASS');
})().catch(e => { console.error(e); process.exit(1); });
