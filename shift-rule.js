/* shift-rule.js — 전위 선정 규칙(설명 가능). 단 DB 생성기·추천이 같은 함수를 쓴다.
   원칙(사용자 확정): 무전위로 성립하면 무전위. 안 될 때만 전위.
   전위 선정:
     ① 후보 = 링 전위 0.1 단위 × 유성 전위 0.05 단위(둘 다 표준값 → 부품 공용), 썬 전위는 두 치합의 중심거리가 같아지도록 계산
     ② 필수 조건 = 엔진 기하 검사 전부(언더컷·이끝 두께 0.4m·간섭·이끝/이뿌리 간극·인접 유성 간격) + 정면 물림률 εα ≥ 1.2, 각 전위 |x| ≤ 0.5
     ③ 고르는 순서 = 네 이뿌리의 최대 미끄럼률이 가장 작은 것(0.05 단위로 같으면) → 전위량 합이 작은 것 → 링 전위가 작은 것
     ④ ②를 만족하는 후보가 없으면 εα 조건만 권장으로 낮춰 다시 고르고 "물림률 권장 미달"로 표시
   미끄럼률 최소는 마모·스커핑 균형을 위한 일반 설계 관행이며, 동률 판정 폭 0.05는 가정값이다. 강도는 이후 엔진이 실제 조건으로 판정한다. */
(function (root) {
  'use strict';
  const RULE = { ringStep: 0.1, planetStep: 0.05, limit: 0.5, eaMin: 1.2, slideBand: 0.05, adj: 2.5, version: 'shift-2' };
  const grid = step => { const n = Math.round(RULE.limit / step), out = [0]; for (let i = 1; i <= n; i++) out.push(+(i * step).toFixed(4), -+(i * step).toFixed(4)); return out; };
  const RING = grid(RULE.ringStep), PLANET = grid(RULE.planetStep), SUMS = [0, ...Array.from({ length: 20 }, (_, i) => [(i + 1) / 20, -(i + 1) / 20]).flat()];
  // 링 잇수는 엔진과 같은 규칙(E.ringTeeth: 지정값 없으면 S+2P)으로 읽는다
  const norm = (E, st) => ({ ...st, r: st.R ?? E.ringTeeth(st), alpha: st.alpha || 20, beta: st.beta || 0, autoRingShift: false });

  // 유성·링 전위가 정해졌을 때, 외접 중심거리 = 내접 중심거리가 되는 썬 전위 (이분법)
  function sunShiftFor(E, st, xp, xr) {
    const f = sum => xp + E.ringShiftOffset(st, sum) - xr;
    // 작동 압력각이 정의되지 않는 구간(NaN)이 있으므로 0.1 간격으로 훑어 부호가 바뀌는 구간을 먼저 찾는다
    let a = NaN, b = NaN, fa = NaN;
    for (let k = -16, pv = NaN, pf = NaN; k <= 16; k++) {
      const v = k / 10, fv = f(v);
      if (Number.isFinite(fv) && Number.isFinite(pf) && Math.sign(fv) !== Math.sign(pf)) { a = pv; b = v; fa = pf; break; }
      pv = v; pf = fv;
    }
    if (!Number.isFinite(a)) return NaN;
    for (let k = 0; k < 40; k++) { const m = (a + b) / 2, fm = f(m); if (Math.sign(fm) === Math.sign(fa)) { a = m; fa = fm; } else b = m; }
    return (a + b) / 2 - xp;
  }
  function point(E, st, xs, xp, xr) {
    const geo = E.geometry({ ...st, xs, xp, xr });
    const bad = geo.checks.filter(c => !c.ok && !/εβ/.test(c.k)).map(c => c.k);
    const hard = [...geo.errors, ...bad.filter(k => !/εα/.test(k))];
    const sl = geo.errors.length ? [] : geo.meshes.map(E.slidingOf);
    const slide = sl.length ? Math.max(...sl.map(s => s.max)) : Infinity;
    return { xs, xp, xr, geo, hard, eaLow: bad.some(k => /εα/.test(k)), slide: Number.isFinite(slide) ? slide : Infinity,
      ea: geo.meshes.map(m => m.ea), sa: Math.min(...geo.parts.map(p => p.tipThickness / p.m)), total: Math.abs(xs) + Math.abs(xp) + Math.abs(xr) };
  }
  const better = (a, b) => {
    const da = Math.round(a.slide / RULE.slideBand), db = Math.round(b.slide / RULE.slideBand);
    return da !== db ? da < db : Math.abs(a.total - b.total) > 1e-9 ? a.total < b.total : Math.abs(a.xr) < Math.abs(b.xr);
  };
  // 무전위가 안 되는 이유(첫 번째 원인 한 줄)
  function zeroFail(E, st0) {
    const st = norm(E, st0);
    if (st.s + 2 * st.p !== st.r) return `잇수 조건 S+2P≠R (${st.s}+2×${st.p}=${st.s + 2 * st.p}, 링 ${st.r}) — 중심거리를 전위로 맞춤`;
    if (!((st.s + st.p) * Math.sin(Math.PI / st.n) > st.p + RULE.adj)) return '인접 유성 간격 부족';
    const p = point(E, st, 0, 0, 0);
    return p.hard[0] || '';
  }
  // 후보를 규칙 순서로 줄 세운다: ②를 모두 만족(표준) → ④ εα만 권장 미달 → ⑤ 유성 전위 비표준. opt.xr = 링 전위 고정(공용 링).
  function rank(E, st0, opt = {}) {
    const st = norm(E, st0), rings = opt.xr != null ? [opt.xr] : RING, std = [], low = [], free = [];
    let n = 0;
    for (const xr of rings) for (const xp of PLANET) {
      const xs = sunShiftFor(E, st, xp, xr);
      if (!Number.isFinite(xs) || Math.abs(xs) > RULE.limit + 1e-9) continue;
      n++;
      const p = point(E, st, +xs.toFixed(6), xp, xr);
      if (!p.hard.length) (p.eaLow ? low : std).push(p);
    }
    const seen = new Set([...std, ...low].map(p => p.xr + '|' + p.xp.toFixed(4)));
    for (const xr of rings) for (const sum of SUMS) {
      const xp = xr - E.ringShiftOffset(st, sum), xs = sum - xp;
      if (!Number.isFinite(xp) || Math.max(Math.abs(xs), Math.abs(xp)) > RULE.limit + 1e-9 || seen.has(xr + '|' + xp.toFixed(4))) continue;
      const p = point(E, st, +xs.toFixed(6), +xp.toFixed(6), xr);
      if (!p.hard.length) free.push(p);
    }
    const srt = l => l.sort((a, b) => better(a, b) ? -1 : better(b, a) ? 1 : 0);
    srt(std); srt(low); free.sort((a, b) => a.eaLow !== b.eaLow ? (a.eaLow ? 1 : -1) : better(a, b) ? -1 : better(b, a) ? 1 : 0);
    const tag = (l, tier) => l.map(p => ({ ...p, tier }));
    return { list: [...tag(std, 'std'), ...(opt.allowEaLow === false ? [] : tag(low, 'eaLow')), ...tag(opt.allowEaLow === false ? free.filter(p => !p.eaLow) : free, 'free')], candidates: n, passed: std.length };
  }
  const pack = (p, why0, rk, order) => ({ xs: p.xs, xp: p.xp, xr: p.xr, shift: p.total > 1e-9, tier: p.tier, order, geo: p.geo,
    why: { zeroFail: why0, candidates: rk.candidates, passed: p.tier === 'std' ? rk.passed : rk.list.filter(q => q.tier === p.tier).length, slide: p.slide, ea: p.ea, sa: p.sa, eaLow: p.eaLow } });
  // 한 단의 전위 선정. opt.accept(후보) → false면 다음 순위로 넘어간다(예: 캐리어·핀 배치가 안 되는 중심거리). opt.maxTries 기본 60.
  function select(E, st0, opt = {}) {
    const st = norm(E, st0), why0 = zeroFail(E, st);
    if (!why0 && opt.xr == null) return { xs: 0, xp: 0, xr: 0, shift: false, tier: 'zero', order: 0, why: { zeroFail: '' } };
    const rk = rank(E, st, opt), lim = Math.min(rk.list.length, opt.accept ? (opt.maxTries || 60) : 1);
    for (let i = 0; i < lim; i++) { const r = pack(rk.list[i], why0, rk, i); if (!opt.accept || opt.accept(r)) return r; }
    return null;
  }
  const f2 = v => Number.isFinite(v) ? v.toFixed(2) : '—';
  const head0 = zf => zf ? `무전위 불가: ${zf}` : '무전위로도 성립하는 조합';
  // 현재 단의 전위가 어떻게 정해졌는지 한 줄로 (화면·리포트용)
  function explain(E, st0, opt = {}) {
    const st = norm(E, st0), cur = { xs: st.xs || 0, xp: st.xp || 0, xr: st.xr || 0 };
    const zero = Math.abs(cur.xs) + Math.abs(cur.xp) + Math.abs(cur.xr) < 1e-9;
    const zf = zeroFail(E, st);
    if (zero) return { rule: 'zero', text: zf ? `무전위 — 단, 무전위 기하 조건 미달: ${zf}` : '무전위 (무전위로 기하 조건이 성립해 전위하지 않음)' };
    const sel = zf || opt.xr != null ? select(E, st, opt) : { xs: 0, xp: 0, xr: 0, tier: 'zero', why: { slide: point(E, st, 0, 0, 0).slide } }, now = point(E, st, cur.xs, cur.xp, cur.xr);
    const eq = q => Math.abs(q.xs - cur.xs) < 2e-4 && Math.abs(q.xp - cur.xp) < 2e-4 && Math.abs(q.xr - cur.xr) < 2e-4;
    const same = sel && eq(sel);
    if (!same && sel && sel.tier !== 'zero') {
      // 1순위가 아니어도 규칙 후보 목록 안에 있으면 "n순위"로 설명한다 (상위 후보가 구조 조건에서 빠진 경우)
      const rk = rank(E, st, opt), k = rk.list.findIndex(eq);
      if (k > 0) { const q = pack(rk.list[k], zf, rk, k);
        return { rule: q.tier, order: k, sel: q, text: `${head0(zf)} → 규칙 후보 ${k + 1}순위(${q.tier === 'free' ? '유성 전위 비표준' : '유성·링 표준 전위'}). 앞 순위 후보는 캐리어·핀 배치 등 구조 조건이 맞지 않아 제외. 최대 미끄럼률 ${f2(q.why.slide)} (1순위 ${f2(sel.why.slide)}) · εα ${f2(q.why.ea[0])}/${f2(q.why.ea[1])} · 이끝 두께 ${f2(q.why.sa)}m${q.why.eaLow ? ' · 물림률 권장(1.2) 미달' : ''}` }; }
    }
    const f = v => Number.isFinite(v) ? v.toFixed(2) : '—';
    const head = zf ? `무전위 불가: ${zf}` : '무전위로도 성립하는 조합';
    if (same) return { rule: sel.tier, sel, text: `${head} → 규칙 선정값(${sel.tier === 'free' ? '표준 전위로는 해가 없어 유성 전위 비표준' : '유성·링 표준 전위, 썬이 중심거리를 맞춤'}). 조건 통과 후보 ${sel.why.passed}개 중 최대 미끄럼률 최소 ${f(sel.why.slide)} · εα ${f(sel.why.ea[0])}/${f(sel.why.ea[1])} · 이끝 두께 ${f(sel.why.sa)}m${sel.why.eaLow ? ' · 물림률 권장(1.2) 미달' : ''}` };
    return { rule: 'manual', sel, text: `${head} → 규칙 선정값과 다른 전위(직접 지정 또는 이전 방식). 현재 최대 미끄럼률 ${f(now.slide)}${!sel ? ' · 규칙을 만족하는 후보 없음' : sel.tier === 'zero' ? ` · 규칙 선정값은 무전위 (최대 미끄럼률 ${f(sel.why.slide)})` : ` · 규칙 선정값은 썬 ${sel.xs.toFixed(3)} / 유성 ${sel.xp.toFixed(3)} / 링 ${sel.xr.toFixed(3)} (최대 미끄럼률 ${f(sel.why.slide)})`}` };
  }
  // 설계 전체: 단마다 한 줄. 2단 공용 링이면 2단은 링 전위가 1단에서 정해진 값으로 고정된 조건에서 설명한다.
  function explainDesign(E, D) {
    const n = D.config?.stages || D.stages.length, out = [];
    for (let i = 0; i < n; i++) {
      const shared = i === 1 && D.config?.sharedRing;
      try {
        const st = shared ? E.sharedStage(D.stages[0], D.stages[1]) : { ...D.stages[i] };
        if (!shared && st.autoRingShift) st.xr = E.matchRingShift(st);
        const ex = explain(E, st, shared ? { xr: st.xr } : {});
        out.push({ stage: i + 1, rule: ex.rule, text: (shared ? '공용 링(링 전위는 1단 값으로 고정) · ' : '') + ex.text });
      } catch (e) { out.push({ stage: i + 1, rule: 'error', text: '전위 근거를 계산하지 못했습니다: ' + e.message }); }
    }
    return out;
  }
  const api = { RULE, RING, PLANET, rank, select, explain, explainDesign, zeroFail, sunShiftFor, point };
  if (typeof module !== 'undefined') module.exports = api;
  root.PGDShiftRule = api;
})(typeof self !== 'undefined' ? self : globalThis);
