// gear_db_test.js — 기어 단위 DB(2계층): 단 DB 분해·역참조·치수 일치 (CLD, 2026-11-30)
const assert = require('node:assert/strict');
const E = require('./engine.js');
const DB = require('./stage-db.js');
const G = require('./gear-db.js');
const near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const g = G.build(DB, E), CI = G.CI, c = Object.fromEntries(DB.cols.map((k, i) => [k, i]));

// 1. 모든 단 행이 기어 3개를 가리키고, 가리킨 기어의 잇수·전위·모듈이 단 행과 같다 (전수)
assert.equal(g.refs.length, DB.rows.length);
DB.rows.forEach((r, i) => {
  const [s, p, q] = g.refs[i].map(id => g.rows[id]);
  assert.ok(s[CI.z] === r[c.zs] && p[CI.z] === r[c.zp] && q[CI.z] === r[c.zr], `잇수 ${i}`);
  assert.ok(s[CI.m] === r[c.m] && q[CI.beta] === r[c.beta] && s[CI.kind] === 'E' && p[CI.kind] === 'E' && q[CI.kind] === 'I', `종류 ${i}`);
  near(s[CI.x], r[c.xs], 1e-6, '썬 전위'); near(p[CI.x], r[c.xp], 1e-6, '유성 전위'); near(q[CI.x], r[c.xr], 1e-6, '링 전위');
});

// 2. 같은 키의 기어는 어느 단에서 계산해도 치수가 같다(키가 충분하다는 뜻) · 사용 횟수 합 = 단 수 × 3
assert.equal(g.stats.mismatch, 0);
assert.equal(g.rows.reduce((s, r) => s + r[CI.nSun] + r[CI.nPlanet] + r[CI.nRing], 0), DB.rows.length * 3);
g.rows.forEach((r, id) => { assert.ok(r[CI.nStage] <= r[CI.nSun] + r[CI.nPlanet] + r[CI.nRing]); assert.equal(new Set(g.uses[id]).size, r[CI.nStage], '쓰는 단 조합 수 = 서로 다른 단 수'); });
assert.equal(g.stats.external + g.stats.internal, g.stats.gears);

// 3. 역참조: 기어 → 그 기어를 쓰는 단 행 (왕복 일치)
const busy = [...g.rows].sort((a, b) => b[CI.nStage] - a[CI.nStage])[0];
const used = G.stagesOf(g, busy[CI.id]);
assert.equal(used.length, busy[CI.nStage]);
used.forEach(i => assert.ok(g.refs[i].includes(busy[CI.id])));
assert.equal(G.find(g, { kind: busy[CI.kind], m: busy[CI.m], beta: busy[CI.beta], hand: busy[CI.hand], z: busy[CI.z], x: busy[CI.x] }), busy[CI.id]);

// 4. 짝 기어: 중복 없음, 수 = nMate, 무전위 스퍼 쌍의 중심거리 = m(z1+z2)/2
const mates = G.matesOf(g, busy[CI.id]);
assert.equal(new Set(mates.map(x => x.type + x.id)).size, mates.length, '짝 중복 없음');
assert.equal(new Set(mates.map(x => x.id)).size, busy[CI.nMate]);
const m0 = mates.find(x => x.type === '외접' && g.rows[x.id][CI.x] === 0 && busy[CI.x] === 0 && busy[CI.beta] === 0);
if (m0) near(m0.aw, busy[CI.m] * (busy[CI.z] + g.rows[m0.id][CI.z]) / 2, 1e-4, '무전위 중심거리');

// 5. 헬리컬은 방향이 키에 들어간다: 같은 잇수·전위라도 썬(좌)과 유성(우)은 다른 부품, 스퍼는 같은 부품
assert.ok(g.rows.every(r => (r[CI.beta] === 0) === (r[CI.hand] === '-')));
assert.ok(g.rows.some(r => r[CI.beta] === 0 && r[CI.nSun] > 0 && r[CI.nPlanet] > 0), '스퍼: 썬·유성 겸용 기어 존재');
assert.ok(!g.rows.some(r => r[CI.beta] !== 0 && r[CI.nSun] > 0 && r[CI.nPlanet] > 0), '헬리컬: 썬·유성 겸용 없음');

// 6. 설계 1건의 부품 종류: 2단 공용 링이면 링 1종, 같은 단을 두 번 쓰면 3종으로 줄어든다
const D = E.defaultDesign(); const one = G.partsOf(D, E);
assert.equal(one.total, (D.config.stages || D.stages.length) * 3);
const D2 = E.defaultDesign(); D2.config.stages = 2; D2.config.sharedRing = false;
D2.stages = [JSON.parse(JSON.stringify(D.stages[0])), JSON.parse(JSON.stringify(D.stages[0]))];
const two = G.partsOf(D2, E);
assert.equal(two.total, 6); assert.equal(two.distinct, 3); assert.equal(two.shared.length, 3);

console.log(`gear db: all passed (단 ${g.stats.stages} → 기어 ${g.stats.gears}종 [외치 ${g.stats.external}·내치 ${g.stats.internal}], 무전위 ${g.stats.unshifted}, 2회 이상 재사용 ${g.stats.reused}, 외접 쌍 ${g.stats.extPairs}·내접 쌍 ${g.stats.intPairs})`);
