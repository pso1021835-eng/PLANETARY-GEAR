/* gear-db.js — 기어 단위 DB (2계층). 1단 사전계산표(stage-db)를 개별 기어·치합 쌍·단 참조로 분해한다.
   1계층 = 개별 기어(외치/내치·모듈·비틀림각·방향·잇수·전위) + 운전 조건과 무관한 치수
   2계층 = 치합 쌍(썬–유성, 유성–링) + 단 조합이 가리키는 기어 번호 3개
   별도 파일을 내려받지 않고 stage-db에서 실행 중에 만든다(약 0.1 s) → 단 DB와 항상 일치. 엔진 계산은 건드리지 않는다. */
(function (root) {
  'use strict';
  const SCHEMA = 'pgd-gear-db/1';
  const COLS = ['id', 'kind', 'm', 'beta', 'hand', 'z', 'x', 'd', 'da', 'df', 'db', 'sa', 'nSun', 'nPlanet', 'nRing', 'nStage', 'nMate'];
  const CI = Object.fromEntries(COLS.map((k, i) => [k, i]));
  // 헬리컬 방향 규약(가정): 썬 좌(L) · 유성 우(R) · 링 우(R, 내접은 같은 방향끼리 물림). 스퍼는 방향 없음('-').
  const HAND = { sun: 'L', planet: 'R', ring: 'R' };
  const ROLES = ['sun', 'planet', 'ring'];
  const r6 = v => Math.round(v * 1e6) / 1e6, r4 = v => Math.round(v * 1e4) / 1e4;
  const keyOf = (kind, m, beta, hand, z, x) => `${kind}|${m}|${beta}|${hand}|${z}|${r6(x)}`;

  function build(stageDB, E) {
    E = E || root.PGD;
    if (!stageDB || !Array.isArray(stageDB.rows) || !E) throw new Error('기어 단위 DB: stage-db 또는 엔진 미로딩');
    const c = Object.fromEntries(stageDB.cols.map((k, i) => [k, i]));
    const rows = [], byKey = new Map(), refs = new Array(stageDB.rows.length);
    const uses = [], mates = [];                       // 기어 번호 → 단 행 번호들 / 짝 기어 번호 Set
    const ext = new Map(), int = new Map();            // 'a|b' → {a,b,aw,ea,n}
    let mismatch = 0;
    stageDB.rows.forEach((r, si) => {
      const st = { m: r[c.m], beta: r[c.beta], n: r[c.n], s: r[c.zs], p: r[c.zp], r: r[c.zr], xs: r[c.xs], xp: r[c.xp], xr: r[c.xr], alpha: 20, b: r[c.b] };
      const geo = E.geometry(st);
      const ids = geo.parts.slice(0, 3).map((p, k) => {
        const role = ROLES[k], kind = p.internal ? 'I' : 'E', hand = st.beta ? HAND[role] : '-';
        const key = keyOf(kind, st.m, st.beta, hand, p.z, p.x);
        let id = byKey.get(key);
        if (id === undefined) {
          id = rows.length; byKey.set(key, id);
          rows.push([id, kind, st.m, st.beta, hand, p.z, r6(p.x), r4(p.d), r4(p.da), r4(p.df), r4(p.db), r4(p.tipThickness), 0, 0, 0, 0, 0]);
          uses.push([]); mates.push(new Set());
        } else if (Math.abs(rows[id][CI.da] - p.da) > 2e-4 || Math.abs(rows[id][CI.df] - p.df) > 2e-4) mismatch++;   // 같은 키인데 치수가 다르면 키가 부족한 것
        rows[id][CI.nSun + k]++;
        if (uses[id][uses[id].length - 1] !== si) { uses[id].push(si); rows[id][CI.nStage]++; }   // 한 단에서 썬·유성 겸용이면 조합은 1개로 센다
        return id;
      });
      refs[si] = ids;
      const [s, p, g] = ids;
      mates[s].add(p); mates[p].add(s); mates[p].add(g); mates[g].add(p);
      // 스퍼 외접 쌍은 썬·유성 역할이 바뀌어도 같은 쌍이므로 번호 순으로 정리해 한 번만 센다
      [[ext, Math.min(s, p), Math.max(s, p), geo.meshes[0]], [int, p, g, geo.meshes[1]]].forEach(([map, a, b, me]) => {
        const k = a + '|' + b, cur = map.get(k);
        if (cur) cur.n++; else map.set(k, { a, b, aw: r4(me.center), alphaW: r4(me.aw * 180 / Math.PI), ea: r4(me.ea), n: 1 });
      });
    });
    rows.forEach((g, id) => { g[CI.nMate] = mates[id].size; });
    const cnt = k => rows.filter(g => g[CI.kind] === k).length;
    return { schema: SCHEMA, stageDbAt: stageDB.generatedAt, cols: COLS, rows, refs, uses, mates, ext, int, byKey,
      stats: { stages: stageDB.rows.length, gears: rows.length, external: cnt('E'), internal: cnt('I'),
        unshifted: rows.filter(g => g[CI.x] === 0).length, extPairs: ext.size, intPairs: int.size,
        reused: rows.filter(g => g[CI.nStage] > 1).length, mismatch } };
  }

  let cache = null;
  function get() {
    const db = root.PGDStageDB;
    if (!cache || cache.stageDbAt !== db?.generatedAt) cache = build(db, root.PGD);
    return cache;
  }
  const find = (G, q) => G.byKey.get(keyOf(q.kind, q.m, q.beta, q.beta ? q.hand : '-', q.z, q.x || 0));
  const stagesOf = (G, id) => G.uses[id] || [];
  // 이 기어와 물리는 짝 기어 목록: 외접(썬–유성)·내접(유성–링) 쌍의 작동 중심거리·작동 압력각·정면 물림률
  function matesOf(G, id) {
    const out = [];
    for (const [map, type] of [[G.ext, '외접'], [G.int, '내접']]) for (const me of map.values()) {
      if (me.a === id || me.b === id) out.push({ id: me.a === id ? me.b : me.a, type, aw: me.aw, alphaW: me.alphaW, ea: me.ea, stages: me.n });
    }
    return out.sort((p, q) => q.stages - p.stages);
  }
  // 설계 1건이 쓰는 기어 종류(부품 공용화 확인): 단마다 썬·유성·링의 키를 만들어 겹치는 것을 센다
  function partsOf(D, E) {
    E = E || root.PGD;
    const n = D.config?.stages || D.stages.length, seen = new Map(), list = [];
    D.stages.slice(0, n).forEach((st, si) => {
      const beta = +st.beta || 0;
      E.geometry(st).parts.slice(0, 3).forEach((p, k) => {
        if (k === 2 && si > 0 && D.config?.sharedRing) { list[2].stages.push(si + 1); return; }   // 공용 링은 부품 1개
        const key = keyOf(p.internal ? 'I' : 'E', st.m, beta, beta ? HAND[ROLES[k]] : '-', p.z, p.x);
        if (seen.has(key)) list[seen.get(key)].stages.push(si + 1);
        else { seen.set(key, list.length); list.push({ key, role: ROLES[k], kind: p.internal ? 'I' : 'E', m: st.m, beta, z: p.z, x: r6(p.x), stages: [si + 1] }); }
      });
    });
    return { distinct: list.length, total: n * 3, shared: list.filter(g => g.stages.length > 1), list };
  }
  const label = g => `${g[CI.kind] === 'I' ? '내치' : '외치'} m${g[CI.m]} z${g[CI.z]}${g[CI.beta] ? ` β${g[CI.beta]}°${g[CI.hand] === 'L' ? '좌' : '우'}` : ''}${g[CI.x] ? ` x${g[CI.x] > 0 ? '+' : ''}${g[CI.x].toFixed(3)}` : ''}`;

  const api = { SCHEMA, COLS, CI, build, get, find, stagesOf, matesOf, partsOf, label, keyOf };
  if (typeof module !== 'undefined') module.exports = api;
  root.PGDGearDB = api;
})(typeof self !== 'undefined' ? self : globalThis);
