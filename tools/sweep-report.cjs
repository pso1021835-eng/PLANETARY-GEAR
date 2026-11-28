// sweep-v3 결과(jsonl) → 역할별 지배 부품·취약 부위·공석 사유 집계 (마크다운)
'use strict';
const fs = require('node:fs');
const [, , inp, out] = process.argv;
const recs = fs.readFileSync(inp, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const ROLES = { light: '경량', standard: '표준', high: '고토크' };
const inc = (m, k, n = 1) => { m[k] = (m[k] || 0) + n; };
const top = (m, n = 6) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n);
const pct = (a, b) => b ? (a / b * 100).toFixed(0) + '%' : '-';
// 지배 부품 문자열 정리: "기어 · 2단 썬–유성 썬 치면(피팅)" → 부품군·단·모드
const govKey = g => String(g || '알 수 없음').replace(/\s+/g, ' ').trim();
const govGroup = g => {
  const s = govKey(g);
  const stage = (s.match(/([12])단/) || [])[1];
  const mode = /치면|피팅/.test(s) ? '치면(피팅)' : /치근|굽힘/.test(s) ? '치근(굽힘)' : /베어링/.test(s) ? '베어링' : /핀/.test(s) ? '핀' : /캐리어/.test(s) ? '캐리어' : '기타';
  const part = /썬–유성|썬-유성/.test(s) ? (/ 썬 /.test(s) ? '썬' : '유성') : /유성–링|유성-링/.test(s) ? (/링/.test(s.split('유성–링')[1] || '') ? '링' : '유성') : /베어링/.test(s) ? '베어링' : '기타';
  return `${stage ? stage + '단 ' : ''}${part} ${mode}`;
};

const by = { light: { n: 0, gov: {}, govG: {}, weak: {}, miss: {}, funnel: {}, evalF: {}, mods: {}, massG: [], margin: [] },
  standard: null, high: null };
by.standard = JSON.parse(JSON.stringify(by.light)); by.high = JSON.parse(JSON.stringify(by.light));
let full = 0, none = 0, err = 0;
const byT = {}, byOD = {}, byL = {}, byH = {}, byI = {};
for (const r of recs) {
  if (r.error) { err++; continue; }
  const [T, i, OD, L, h] = r.c;
  const k = r.cards.length;
  if (k === 3) full++; if (k === 0) none++;
  for (const [m, key] of [[byT, T], [byI, i], [byOD, OD], [byL, L], [byH, h]]) { m[key] = m[key] || [0, 0]; m[key][0] += k; m[key][1] += 3; }
  for (const c of r.cards) {
    const b = by[c.role]; b.n++;
    inc(b.gov, govKey(c.gov)); inc(b.govG, govGroup(c.gov));
    (c.weak || []).forEach(w => inc(b.weak, w.replace(/\s[\d.]+$/, '')));
    inc(b.mods, (c.st.match(/m[\d.]+/g) || []).join('+'));
    b.margin.push(c.cap / T - 1);
  }
  for (const m of r.missing || []) {
    const b = by[m.role]; inc(b.miss, m.reason);
    const d = r.diag?.[m.role];
    if (d?.funnel) {
      const f = d.funnel;
      const stage = f.pass > 0 ? '정밀 검증에서 탈락' : f.ratio === 0 ? '감속비 맞는 1·2단 짝 없음(외경·중공으로 DB 행 탈락)'
        : f.width + f.over + f.length + f.bore + f.stage1Big === f.ratio ? (top({ '치폭≤썬지름으로 토크 부족': f.width, '최소 치폭(10m)만으로 여유율 상한 초과(과설계)': f.over, '길이 초과': f.length, '베어링이 2단 링 안에 안 들어감': f.bore, '1단 링 > 2단 링': f.stage1Big }, 1)[0] || ['?'])[0] : '?';
      inc(b.funnel, stage);
    }
    if (d?.evalFails) for (const [kk, v] of Object.entries(d.evalFails)) inc(b.evalF, kk, v);
  }
}
const L1 = [];
L1.push(`# D010 입력 격자 계산 보고 (추천 v3, ISO 6급·KA 1.25·20,000 h)`);
L1.push('');
L1.push(`- 격자: 정격 {1,3,5,10,20,50,100} N·m × 감속비 {10,16,25,36,50} × 최대외경 {40,60,80,100,120} × 최대길이 {10,30,55,80,100} × 중공 {0,10,20} = **${recs.length}건**`);
L1.push(`- 3안 모두 나옴 **${full}건 (${pct(full, recs.length)})** · 한 장도 안 나옴 ${none}건 (${pct(none, recs.length)}) · 오류 ${err}건`);
L1.push('');
for (const [rid, name] of Object.entries(ROLES)) {
  const b = by[rid];
  L1.push(`## ${name}안 — 나온 경우 ${b.n}건 (${pct(b.n, recs.length)})`);
  L1.push(`- 지배 부품(부품·모드): ` + top(b.govG).map(([k, v]) => `${k} ${pct(v, b.n)}`).join(' · '));
  L1.push(`- 취약 부위(여유 가장 작은 판정 2개 중): ` + top(b.weak, 5).map(([k, v]) => `${k} ${pct(v, b.n)}`).join(' · '));
  L1.push(`- 모듈 조합: ` + top(b.mods, 5).map(([k, v]) => `${k} ${v}`).join(' · '));
  const mg = b.margin.sort((x, y) => x - y);
  if (mg.length) L1.push(`- 여유율 분포: 최소 ${(mg[0] * 100).toFixed(1)}% · 중앙 ${(mg[mg.length >> 1] * 100).toFixed(1)}% · 최대 ${(mg[mg.length - 1] * 100).toFixed(1)}%`);
  L1.push(`- 안 나온 이유(1차 거르기 단계): ` + top(b.funnel).map(([k, v]) => `${k} ${v}`).join(' · '));
  L1.push(`- 정밀 검증 탈락 항목(누적): ` + top(b.evalF, 6).map(([k, v]) => `${k} ${v}`).join(' · '));
  L1.push('');
}
const rate = m => Object.entries(m).map(([k, [a, t]]) => `${k}: ${pct(a, t)}`).join(' · ');
L1.push('## 입력별 카드 확보율 (나온 카드 수 / 3)');
L1.push(`- 정격 토크: ${rate(byT)}`);
L1.push(`- 감속비: ${rate(byI)}`);
L1.push(`- 최대 외경: ${rate(byOD)}`);
L1.push(`- 최대 길이: ${rate(byL)}`);
L1.push(`- 중공: ${rate(byH)}`);
fs.writeFileSync(out, L1.join('\n') + '\n');
console.log(L1.join('\n'));
