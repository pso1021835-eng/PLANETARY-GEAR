/* 설계 DB 영구 저장소 (globalThis.PGDStorage) — D007 정의서 v1 저장 합격 기준 구현
   - IndexedDB 주 저장소 (건수 제한 해제, localStorage pgd-db-v1 자동 마이그레이션 + 하위호환 미러)
   - 저장 실패 시 침묵 금지 (onError 콜백 + { ok: false, error } 즉시 반환)
   - 개정 관리(Rev 1, 2, …) 및 확정 잠금(locked): 확정본 덮어쓰기·삭제 차단, 편집 저장 시 새 개정 자동 생성
   - 무손실 백업 내보내기/가져오기 (pgd-backup/1 + pgd-case/1 하위호환) */
(function (root) {
  'use strict';

  const IDB_NAME = 'pgd-design-db';
  const IDB_VER = 1;
  const STORE = 'cases';
  const LEGACY_KEY = 'pgd-db-v1';
  const MIRROR_MAX = 40; // localStorage 미러는 최근 40건만(5MB 초과 방지), IndexedDB는 무제한

  const clone = o => JSON.parse(JSON.stringify(o));
  const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);

  let _db = null;
  let _cache = [];
  let _ready = false;
  let _errorHandlers = [];
  let _injectedFail = null;

  function emitError(msg, err) {
    const text = msg + (err?.message ? ` (${err.message})` : '');
    for (const fn of _errorHandlers) { try { fn(text, err); } catch (_) { } }
    return { ok: false, error: text };
  }

  function normalizeRecord(rec) {
    const r = clone(rec);
    if (!r.schema) r.schema = 'pgd-case/1';
    if (!r.id) r.id = uid();
    if (!r.saved) r.saved = new Date().toISOString();
    if (!r.familyId) r.familyId = r.id;
    if (!Number.isInteger(r.rev) || r.rev < 1) r.rev = 1;
    r.locked = !!r.locked;
    if (!r.locked) r.lockedAt = null;
    if (r.memo == null) r.memo = '';
    return r;
  }

  function sortDesc(list) {
    return list.sort((a, b) => String(b.saved || '').localeCompare(String(a.saved || '')) || (b.rev || 1) - (a.rev || 1) || String(b.id).localeCompare(String(a.id)));
  }

  // ---- IndexedDB 래퍼 (브라우저 전용, Node에서는 메모리 백엔드 자동 사용)
  function hasIDB() {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  }

  function openIDB() {
    if (!hasIDB()) return Promise.resolve(null);
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(IDB_NAME, IDB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
        };
        req.onsuccess = () => { _db = req.result; resolve(_db); };
        req.onerror = () => reject(req.error || new Error('IndexedDB 열기 실패'));
      } catch (e) { reject(e); }
    });
  }

  function idbGetAll(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error('IndexedDB 읽기 실패'));
    });
  }

  function idbPutOne(db, rec) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB 저장 실패'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB 저장 중단(용량 부족 등)'));
    });
  }

  function idbPutMany(db, list) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const st = tx.objectStore(STORE);
      for (const r of list) st.put(r);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB 일괄 저장 실패'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB 일괄 저장 중단'));
    });
  }

  function idbDeleteOne(db, id) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB 삭제 실패'));
    });
  }

  function readLegacy() {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(LEGACY_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(x => x && x.D).map(normalizeRecord) : [];
    } catch (_) { return []; }
  }

  // 기존 request-flow-browser.cjs 하위호환용 미러 (실패해도 IndexedDB가 주 저장소)
  function mirrorLegacy(list) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(LEGACY_KEY, JSON.stringify(list.slice(0, MIRROR_MAX)));
    } catch (_) { /* 용량 초과 시 IndexedDB가 보존하므로 미러만 생략 */ }
  }

  // ---- 초기화 (IndexedDB 로드 + localStorage 구버전 자동 마이그레이션)
  async function init() {
    const legacy = readLegacy();
    if (!hasIDB()) {
      _cache = sortDesc(legacy);
      _ready = true;
      return { ok: true, count: _cache.length, backend: 'memory' };
    }
    try {
      const db = await openIDB();
      const rows = (await idbGetAll(db)).map(normalizeRecord);
      const byId = new Map(rows.map(r => [r.id, r]));
      const toMigrate = [];
      for (const lr of legacy) {
        if (!byId.has(lr.id)) { byId.set(lr.id, lr); toMigrate.push(lr); }
      }
      if (toMigrate.length) await idbPutMany(db, toMigrate);
      _cache = sortDesc([...byId.values()]);
      _ready = true;
      mirrorLegacy(_cache);
      return { ok: true, count: _cache.length, migrated: toMigrate.length, backend: 'indexeddb' };
    } catch (e) {
      _cache = sortDesc(legacy);
      _ready = true;
      return emitError('브라우저 영구 저장소(IndexedDB) 초기화에 실패했습니다', e);
    }
  }

  function list() {
    if (!_ready && _cache.length === 0) _cache = sortDesc(readLegacy());
    return _cache.map(clone);
  }

  function getById(id) {
    const r = _cache.find(x => x.id === id);
    return r ? clone(r) : null;
  }

  // ---- 새 케이스 또는 새 개정 저장 (확정 잠금본은 절대 덮어쓰지 않고 Rev+1 생성)
  async function saveCase(record, opts = {}) {
    if (_injectedFail) return emitError(_injectedFail);
    const base = normalizeRecord(record);
    const parentId = opts.parentId || base.parentId || base.D?.meta?.caseId || null;
    const parent = parentId ? _cache.find(x => x.id === parentId) : null;

    if (parent) {
      base.familyId = parent.familyId || parent.id;
      const maxRev = _cache.filter(x => x.familyId === base.familyId).reduce((m, x) => Math.max(m, x.rev || 1), 1);
      base.rev = maxRev + 1;
      base.parentId = parent.id;
      base.id = uid();
      base.locked = false;
      base.lockedAt = null;
    } else if (_cache.some(x => x.id === base.id)) {
      const existing = _cache.find(x => x.id === base.id);
      if (existing.locked) {
        // 확정 잠금본 편집 저장 → 무조건 새 개정(Rev+1)으로 분기
        base.familyId = existing.familyId || existing.id;
        const maxRev = _cache.filter(x => x.familyId === base.familyId).reduce((m, x) => Math.max(m, x.rev || 1), 1);
        base.rev = maxRev + 1;
        base.parentId = existing.id;
        base.id = uid();
        base.locked = false;
        base.lockedAt = null;
      }
    }
    base.saved = new Date().toISOString();
    if (opts.memo != null) base.memo = String(opts.memo);
    // 불러올 때 원본 ID를 추적해 다음 편집 저장 시 자동으로 Rev+1 생성
    if (base.D) {
      base.D.meta = Object.assign({}, base.D.meta, { caseId: base.id, familyId: base.familyId, rev: base.rev });
    }

    const prevCache = _cache;
    _cache = sortDesc([base, ..._cache.filter(x => x.id !== base.id)]);
    mirrorLegacy(_cache);
    try {
      if (hasIDB()) {
        const db = await openIDB();
        await idbPutOne(db, base);
      }
      return { ok: true, record: clone(base) };
    } catch (e) {
      _cache = prevCache;
      mirrorLegacy(_cache);
      return emitError('설계 저장에 실패했습니다. 백업 파일로 내려받아 보관해 주세요', e);
    }
  }

  // ---- 확정 잠금 / 잠금 해제
  async function setLocked(id, locked) {
    if (_injectedFail) return emitError(_injectedFail);
    const idx = _cache.findIndex(x => x.id === id);
    if (idx < 0) return { ok: false, error: '해당 설계를 찾을 수 없습니다.' };
    const updated = clone(_cache[idx]);
    updated.locked = !!locked;
    updated.lockedAt = updated.locked ? new Date().toISOString() : null;
    try {
      if (hasIDB()) {
        const db = await openIDB();
        await idbPutOne(db, updated);
      }
      _cache[idx] = updated;
      mirrorLegacy(_cache);
      return { ok: true, record: clone(updated) };
    } catch (e) {
      return emitError('잠금 상태 저장에 실패했습니다', e);
    }
  }

  // ---- 삭제 (확정 잠금본은 삭제 차단)
  async function removeCase(id) {
    if (_injectedFail) return emitError(_injectedFail);
    const target = _cache.find(x => x.id === id);
    if (!target) return { ok: false, error: '해당 설계를 찾을 수 없습니다.' };
    if (target.locked) return { ok: false, error: '확정 잠금된 설계는 삭제할 수 없습니다. 먼저 잠금을 해제해 주세요.' };
    try {
      if (hasIDB()) {
        const db = await openIDB();
        await idbDeleteOne(db, id);
      }
      _cache = _cache.filter(x => x.id !== id);
      mirrorLegacy(_cache);
      return { ok: true };
    } catch (e) {
      return emitError('설계 삭제에 실패했습니다', e);
    }
  }

  // ---- 무손실 백업 내보내기 / 복원
  function exportBackup() {
    const cases = list();
    return {
      schema: 'pgd-backup/1',
      exportedAt: new Date().toISOString(),
      count: cases.length,
      cases,
    };
  }

  function parseBackupPayload(rawText) {
    const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    let items;
    if (parsed && parsed.schema === 'pgd-backup/1' && Array.isArray(parsed.cases)) items = parsed.cases;
    else if (Array.isArray(parsed)) items = parsed;
    else if (parsed && parsed.schema === 'pgd-case/1' && parsed.D) items = [parsed];
    else throw new Error('지원하는 설계 백업 형식이 아닙니다 (pgd-backup/1 또는 pgd-case/1).');
    const valid = items.filter(x => x && x.schema === 'pgd-case/1' && x.D).map(normalizeRecord);
    if (!valid.length) throw new Error('복원할 수 있는 유효한 설계 케이스가 없습니다.');
    return valid;
  }

  async function importBackup(rawText) {
    if (_injectedFail) return emitError(_injectedFail);
    let incoming;
    try { incoming = parseBackupPayload(rawText); }
    catch (e) { return { ok: false, error: e.message }; }

    const byId = new Map(_cache.map(x => [x.id, x]));
    let added = 0, updated = 0, skippedLocked = 0;
    const toWrite = [];
    for (const r of incoming) {
      const prev = byId.get(r.id);
      if (!prev) { byId.set(r.id, r); toWrite.push(r); added++; }
      else if (prev.locked) { skippedLocked++; }
      else { byId.set(r.id, r); toWrite.push(r); updated++; }
    }
    try {
      if (hasIDB() && toWrite.length) {
        const db = await openIDB();
        await idbPutMany(db, toWrite);
      }
      _cache = sortDesc([...byId.values()]);
      mirrorLegacy(_cache);
      return { ok: true, added, updated, skippedLocked, total: _cache.length };
    } catch (e) {
      return emitError('백업 복원 저장에 실패했습니다', e);
    }
  }

  // ---- 작업 초안 저장 (실패 즉시 알림)
  function saveDraft(key, design) {
    if (_injectedFail) return emitError(_injectedFail);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(design));
      return { ok: true };
    } catch (e) {
      return emitError('현재 작업 자동 저장에 실패했습니다 (브라우저 저장 공간 확인 필요)', e);
    }
  }

  function onError(fn) { if (typeof fn === 'function') _errorHandlers.push(fn); }
  function _injectFailure(msg) { _injectedFail = msg || null; }
  function _resetForTest() { _cache = []; _ready = false; _injectedFail = null; }

  const api = {
    IDB_NAME, STORE, LEGACY_KEY,
    init, list, getById, saveCase, setLocked, removeCase,
    exportBackup, parseBackupPayload, importBackup,
    saveDraft, onError, _injectFailure, _resetForTest,
  };
  root.PGDStorage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
