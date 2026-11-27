// T9 저장·불러오기 단위 테스트 (200건 제한 해제 · 개정 Rev · 확정 잠금 보호 · 백업 무손실 복원 · 저장 실패 즉시 알림)
const assert = require('node:assert/strict');
const E = require('./engine.js');
const S = require('./storage.js');

async function main() {
  S._resetForTest();
  await S.init();

  // 1) 건수 제한 해제 검증: 250건 저장해도 200건 잘림 없이 전수 보존
  const sampleD = E.defaultDesign();
  for (let i = 1; i <= 250; i++) {
    const r = await S.saveCase({
      schema: 'pgd-case/1', name: `케이스-${i}`,
      request: { Trated: 10 + i }, summary: { ratio: 9, reducerCap: 20 + i, verdictFail: [] },
      D: { ...sampleD, name: `케이스-${i}` },
    });
    assert.equal(r.ok, true);
  }
  assert.equal(S.list().length, 250, '200건 제한 없이 250건 모두 보존');

  // 2) 개정(Rev) 및 확정 잠금(locked) 보호 검증
  S._resetForTest();
  await S.init();
  const r1 = await S.saveCase({ schema: 'pgd-case/1', name: 'H2X-A', request: { Trated: 45 }, summary: { ratio: 22.5, reducerCap: 51 }, D: { ...sampleD, name: 'H2X-A' } });
  assert.equal(r1.ok, true);
  assert.equal(r1.record.rev, 1);
  assert.equal(r1.record.locked, false);

  // 확정 잠금 설정 → 삭제 차단 확인
  const lk = await S.setLocked(r1.record.id, true);
  assert.equal(lk.ok, true);
  assert.equal(lk.record.locked, true);
  assert.ok(lk.record.lockedAt);
  const delBlocked = await S.removeCase(r1.record.id);
  assert.equal(delBlocked.ok, false, '확정 잠금본 삭제 차단');

  // 확정 잠금본을 불러와 수정 저장 → Rev 2 자동 생성, Rev 1(잠금) 원형 보존
  const r2 = await S.saveCase({
    schema: 'pgd-case/1', name: 'H2X-A 수정', parentId: r1.record.id,
    request: { Trated: 50 }, summary: { ratio: 22.5, reducerCap: 55 },
    D: { ...sampleD, name: 'H2X-A 수정' },
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.record.rev, 2);
  assert.equal(r2.record.familyId, r1.record.familyId);
  assert.equal(r2.record.parentId, r1.record.id);
  assert.equal(r2.record.locked, false);
  const orig = S.getById(r1.record.id);
  assert.equal(orig.locked, true);
  assert.equal(orig.name, 'H2X-A');

  // 3) 백업 내보내기 → 빈 저장소(새 브라우저 시뮬레이션) 무손실 복원
  const backup = S.exportBackup();
  assert.equal(backup.schema, 'pgd-backup/1');
  assert.equal(backup.count, 2);
  const backupJson = JSON.stringify(backup);

  S._resetForTest();
  await S.init();
  assert.equal(S.list().length, 0);
  const imp = await S.importBackup(backupJson);
  assert.equal(imp.ok, true);
  assert.equal(imp.added, 2);
  assert.equal(S.list().length, 2);
  const restoredRev1 = S.getById(r1.record.id);
  const restoredRev2 = S.getById(r2.record.id);
  assert.equal(restoredRev1.locked, true);
  assert.equal(restoredRev1.rev, 1);
  assert.equal(restoredRev2.rev, 2);
  assert.equal(restoredRev2.parentId, r1.record.id);
  assert.deepEqual(restoredRev1.D.req, orig.D.req);

  // 4) 저장 실패 주입 시 침묵 없이 즉시 에러 콜백 + { ok: false } 반환
  let caughtMsg = '';
  S.onError(m => { caughtMsg = m; });
  S._injectFailure('QuotaExceededError 테스트');
  const failedSave = await S.saveCase({ schema: 'pgd-case/1', name: '실패 테스트', D: sampleD });
  assert.equal(failedSave.ok, false);
  assert.match(caughtMsg, /QuotaExceededError/);
  const failedDraft = S.saveDraft('pgd-design-v1', sampleD);
  assert.equal(failedDraft.ok, false);
  S._injectFailure(null);

  // 5) 잠금 해제 후 삭제 허용
  await S.setLocked(r1.record.id, false);
  const delOk = await S.removeCase(r1.record.id);
  assert.equal(delOk.ok, true);
  assert.equal(S.list().length, 1);

  console.log('storage_test: ALL 5 SUITES PASSED (250+ unlimited, rev/lock, lossless backup, error alert)');
}

main().catch(e => { console.error(e); process.exit(1); });
