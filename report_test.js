// T10 1페이지 요약 리포트 · 기어 제원표 · 2D 도면 정합 단위 테스트
// 1단 / 2단 링 공유 / 2단 링 분리 3개 구성 모두에서 확정본(engine.js)과 수치 100% 일치 및 2D 도면 정합 검증
const assert = require('node:assert/strict');
const E = require('./engine.js');
globalThis.PGD = E;
require('./viewer3d.js');
require('./drawings.js');
require('./recommend-v2.js');
const S = require('./storage.js');
const REP = require('./report.js');

function checkCase(label, D, expectConfig) {
  const R = E.analyze(D);
  assert.equal(R.errors.length, 0, `${label}: 계산 오류 없음`);
  const snap = REP.buildSnapshot(D, R, { PGD3D: globalThis.PGD3D, PGDDraw: globalThis.PGDDraw, PGDStorage: S });

  // 1) 메타 · 구성 · 버전 · 개정
  assert.equal(snap.schema, 'pgd-report/1');
  assert.equal(snap.meta.config, expectConfig, `${label}: 구성 라벨 일치`);
  assert.ok(snap.meta.calcVersion.includes('ISO 6336:2019'), `${label}: 계산 버전 포함`);
  // 5급 향상 포인트: 6급 이상 설계면 5급 재계산값이 있고 허용 정격이 줄지 않음
  if (D.stages.some(st => (st.grade ?? 6) > 5)) {
    assert.ok(snap.kpi.grade5 && snap.kpi.grade5.cap >= snap.kpi.reducerCap - 1e-9, `${label}: 5급 향상 포인트`);
    assert.ok(REP.renderHTML(snap).includes('data-rep-grade5'), `${label}: 리포트에 5급 줄`);
  } else assert.equal(snap.kpi.grade5, null, `${label}: 5급 이하면 향상 줄 없음`);
  assert.ok(snap.meta.rev >= 1, `${label}: 개정 번호 존재`);

  // 2) 확정본(R)과 핵심 수치 100% 일치
  assert.equal(snap.kpi.ratio, R.ratio, `${label}: 감속비 100% 일치`);
  assert.equal(snap.kpi.reducerCap, R.reducerCap, `${label}: 허용 토크 100% 일치`);
  assert.equal(snap.kpi.Trated, D.req.Trated, `${label}: 요구 토크 100% 일치`);
  assert.equal(snap.kpi.governing, R.reducerGov, `${label}: 지배 부품 100% 일치`);
  const expectedMargin = ((R.reducerCap / D.req.Trated) - 1) * 100;
  assert.ok(Math.abs(snap.kpi.marginPct - expectedMargin) < 1e-12, `${label}: 여유율 일치`);

  // 3) 엔진 판정을 보존하고 토크 기준 B에서 바뀐 항목을 실제 계산값으로 재판정
  assert.equal(snap.verdict.length, R.verdict.length + 1);
  const byId = id => snap.verdict.find(v => v.id === id);
  for (const rv of R.verdict) {
    if (['비상 토크 정적 안전율', '출력 베어링 정적 s0 (최저)'].includes(rv.id)) continue;
    const sv = byId(rv.id);
    assert.equal(sv.value, rv.value);
    assert.equal(sv.target, rv.target);
  }
  const root = byId('gear-emergency-root'), rated = byId('out-bearing-rated-fs'), emergency = byId('out-bearing-emergency-fs');
  assert.equal(root.value, Math.min(...R.emerg.rows.map(r => r.SF)));
  assert.equal(root.target, 1.2); // 비상 SF ≥ 1.2 (사용자 Q3)
  assert.equal(root.ok, root.value >= 1.2);
  const { C0, dp, ext } = R.outBearing;
  assert.equal(rated.value, C0 / (ext.Fr + 2000 * ext.M / dp + .44 * ext.Fa));
  assert.equal(rated.target, Math.max(3, D.req.s0));
  assert.equal(rated.ok, rated.value >= rated.target);
  assert.equal(emergency.value, R.outBearing.s0emerg);
  assert.equal(emergency.target, 1);
  assert.equal(emergency.ok, emergency.value >= 1);
  assert.equal(snap.kpi.bearingM0, C0 * dp / 2000);
  assert.ok(snap.modPriority);
  assert.equal(snap.hasShift, R.ctx.stages.some(s => s.geo.parts.some(p => Math.abs(p.x) > 1e-4)));
  assert.deepEqual(snap.ratedFactors.map(s => [s.kg, s.kv]), R.rated.stages.map(s => [s.Kg, s.meshK.map(m => m.Kv)]));
  assert.ok(snap.verdict.some(v => v.approx && /효율/.test(v.label)), `${label}: 효율 근사 배지 확인`);

  // 4) 보류 사유 및 가정값 목록 존재
  const failCount = snap.verdict.filter(v => v.state === 'fail' || v.state === 'na').length;
  if (failCount > 0) {
    assert.equal(snap.status, 'hold', `${label}: 미달/계산불가 있으면 보류 판정`);
    assert.ok(snap.holdReasons.length >= failCount, `${label}: 보류 사유 누락 없음`);
  }
  assert.ok(snap.assumptions.length > 0, `${label}: 가정값 목록 포함`);

  // 5) 기어 제원표 100% 일치
  const expectedGears = R.ctx.stages.length * 3;
  assert.equal(snap.gearSpec.length, expectedGears, `${label}: 기어 제원 행 수 일치`);
  snap.gearSpec.forEach(g => {
    const stg = R.ctx.stages[g.stage - 1];
    const k = { '썬': 0, '유성': 1, '링': 2 }[g.part];
    const gp = stg.geo.parts[k];
    assert.equal(g.z, Math.abs(gp.z));
    assert.equal(g.d, gp.d);
    assert.equal(g.da, gp.da);
    assert.equal(g.df, gp.df);
    assert.equal(g.b, gp.width);
  });

  // 6) 2D 도면 ↔ 기어 제원표 치수 정합 100% 일치
  assert.equal(snap.drawingCheck.ok, true, `${label}: 2D 도면 정합 통과 (${JSON.stringify(snap.drawingCheck.mismatches)})`);
  assert.equal(snap.drawingCheck.mismatches.length, 0);
  assert.ok(snap.drawingCheck.checkedCount >= 6, `${label}: 최소 6개 이상 치수 대조`);

  // 7) HTML 렌더링 무결성 (NaN / undefined 노출 금지)
  const html = REP.renderHTML(snap, { D, R, PGDDraw: globalThis.PGDDraw });
  assert.match(html, /KISSsoft 방식 · 정격 Kv 포함/);
  assert.match(html, /Kγ .*AGMA 6123-C16 표 7 Level 1/);
  assert.doesNotMatch(html, /한계\(베어링\)/);
  assert.ok(html.includes(snap.meta.name));
  assert.ok(html.includes('2D 도면 ↔ 제원표 정합'));
  assert.ok(!/>undefined</.test(html), `${label}: HTML undefined 미노출`);
  assert.ok(!/>NaN</.test(html), `${label}: HTML NaN 미노출`);

  const standalone = REP.buildStandaloneHTML(snap, D, R);
  assert.ok(standalone.includes('<!DOCTYPE html>') && standalone.includes('<svg'));
  return snap;
}

async function main() {
  S._resetForTest();
  await S.init();

  // Suite 1: 1단 (HDS 기본) + 저장소 확정 잠금 연동 + 미저장 편집 혼용 차단 검증 (R-T10 차단 1)
  const d1 = E.defaultDesign();
  d1.req.Trated = 9;
  const saved = await S.saveCase({ schema: 'pgd-case/1', name: d1.name, D: d1 });
  await S.setLocked(saved.record.id, true);
  d1.meta = { caseId: saved.record.id, familyId: saved.record.familyId, rev: saved.record.rev };
  const s1 = checkCase('1단(확정잠금)', d1, '1단 유성');
  assert.equal(s1.meta.locked, true, '저장소 확정 잠금 상태 리포트 반영');
  assert.equal(s1.meta.hasUnsavedDraftDiff, false);
  assert.equal(s1.meta.rev, 1);

  // 확정 잠금본(9 N·m)을 편집 중(10 N·m)이어도 리포트는 확정본 수치(9 N·m)만 표시하고 미저장 변경 안내 표시
  const editedD1 = JSON.parse(JSON.stringify(d1));
  editedD1.req.Trated = 10;
  const editedR1 = E.analyze(editedD1);
  const s1Locked = REP.buildSnapshot(editedD1, editedR1, { PGD: E, PGD3D: globalThis.PGD3D, PGDDraw: globalThis.PGDDraw, PGDStorage: S });
  assert.equal(s1Locked.meta.locked, true);
  assert.equal(s1Locked.meta.hasUnsavedDraftDiff, true, '미저장 편집 감지');
  assert.equal(s1Locked.kpi.Trated, 9, '확정 잠금본 수치(9 N·m) 유지, 편집본(10 N·m) 혼용 금지');
  assert.equal(s1Locked.kpi.reducerCap, s1.kpi.reducerCap, '확정 잠금본 허용토크 일치');
  const lockedHtml = REP.renderHTML(s1Locked, { D: editedD1, R: editedR1, PGDDraw: globalThis.PGDDraw });
  assert.ok(lockedHtml.includes('data-rep-draft-note'), '미저장 변경 안내 배너 포함');
  assert.ok(lockedHtml.includes('>9.0<'), 'HTML에 확정본 9.0 표시');
  const oldRated = { ...s1Locked, kpi: { ...s1Locked.kpi, requestRated: 8 } };
  const legacyHtml = REP.renderHTML(oldRated);
  assert.match(legacyHtml, /허용 정격 \/ 저장 정격/);
  assert.match(legacyHtml, /의뢰 8\.0 N·m/);

  // Suite 2: 2단 링 공유 (RH065 템플릿)
  const d2 = E.templateDesign();
  checkCase('2단 링 공유', d2, '2단 링 공유');

  // Suite 3: 2단 링 분리
  const d3 = E.templateDesign();
  d3.config.sharedRing = false;
  d3.name = '2단 링 분리 테스트';
  checkCase('2단 링 분리', d3, '2단 링 분리');

  console.log('report_test: ALL 3 CONFIG SUITES PASSED (1-stage locked, 2-stage shared, 2-stage separate, 100% engine/spec/2D match)');
}

main().catch(e => { console.error(e); process.exit(1); });
