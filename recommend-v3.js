/* D010 추천 v3 — 1단 사전계산 DB(stage-db.js) 기반 역할별 3안 (globalThis.PGDRecommendV3)
   기준: discussions/D010-역할별조건-단DB/00-사용자사양.md · 100-결정.md (1A 2A 3A 4A 5A, 2026-11-28)
   클릭 시 하는 일: DB 1단 조합을 1·2단으로 짝지음 → 역할별 치폭 배분(토크 밸런스) → 정격 충족용 2단 두께 판단(길이 창)
                  → 중공 확인 → 출력 크로스롤러 선정 → 엔진 정밀 재검증(evaluateDesign) → 역할 창(여유율·외경·길이) 판정.
   DB 토크는 기본 조건(가정값) 1차 거르기용, 최종 수치는 항상 실제 입력으로 엔진이 다시 계산한다. */
(function (root) {
  'use strict';
  const RAD = Math.PI / 180;

  // 사용자 D010 역할 조건 (2026-11-28)
  const ROLES = {
    standard: { title: '표준 균형', margin: [0, 0.15], env: [0.95, 1.05], ring: 'shared', n1: [3, 4, 5], n2: [3, 4, 5], nPref: 3, module: 'same' },
    light: { title: '저관성·고효율·경량', margin: [0, 0.05], env: [0.75, 1.00], ring: 'sep', n1: [3], n2: [3, 4, 5], module: 'small' },
    high: { title: '고토크·고강성', margin: [0, 0.30], env: [1.00, 1.25], ring: null, n1: [3, 4, 5], n2: [3, 4, 5], module: 'large' },
  };
  const ROLE_ORDER = ['standard', 'light', 'high'];
  const RULE = {
    ratioTol: 1e-6,          // 총 감속비 = 요청값과 정확히 일치 (외부 리뷰·사용자 추천 A, 2026-11-29: ±1% 근사 금지)
    bPerMod: 10,             // b ≥ 10·m (T29 사용자)
    bPerD1: 1.0,             // b ≤ 1.0·d(썬) (AD-2 기본 상한, 치폭 하중 쏠림 방지)
    bPerD1Fallback: 1.25,    // PG-IMP-2 ⑧: 공석 시 완화 상한 (설정값 노출, 1.0 우선 시도 후 공석에만 적용)
    screenKeep: 40,          // 역할별 정밀 재검증 후보 목록 길이 — 충족안이 모이면 일찍 멈춤 (조합 6배 증가 대응, 탐색 가정값)
    evalBudget: 110,         // 역할별 정밀 계산 횟수 상한 (전체 조합 탐색은 4배) — 속도 보호
    bearingTries: 3,         // 후보당 베어링 시도 수 (탐색 가정값)
    allowTier6Fallback: true,// PG-IMP-2 ⑥: 1~5순위 베어링으로 공석 시 6순위 허용(경고 배지 표기, 설정값 노출)
    sizeIters: 5,            // 치폭 보정 반복 (탐색 가정값)
    sunRim: 1.25 * 2.25,     // 중공 썬 림 ≥ 1.25·ht (ISO 6336-3 YB=1 경계 + 여유, 가정값)
    odLower: false,          // 외경 하한 미적용(상한만, 하한은 순위로): 하한 강제 시 큰 기어 ↔ 여유율 상한 충돌로 공석 — 사용자 확인 대상
    modTiers: [[0.4, 0.6], [0.8, 1.0]],   // 1순위 → 2순위 (1순위로 3안이 다 나오면 2순위는 쓰지 않음)
    mods: [0.4, 0.6, 0.8, 1.0], // 사용자 2026-11-29: 자동 탐색 모듈 0.4·0.6·0.8·1.0 (0.5·0.7 제외)
    stage1LeStage2: true,    // 1단 링 외경 ≤ 2단 (사용자)
    exploreVerifyMax: 70,    // 탐색 재검증 대상 최대 수 (속도)
    extraMax: 15,            // 추가 후보 최대 개수 (사용자 2026-11-28)
    lightMassGap: 0.20,      // 경량안은 표준안보다 20% 이상 가벼움 (사용자 2026-11-28)
    lightMassGapFallback: 0.10, // PG-IMP-2 ⑦: 20%로 표준 공석 시 완화 기준(설정값 노출, 경고 배지 표기)
    highStage2Margin: 0.20,  // 고토크 2단 용량 ≥ 1단 × 1.2 (사용자 확정 2026-11-28)
    hLower: false,           // 길이 하한 미적용(상한만): 하한 강제 시 표준안 공석 다발 — 사용자 확인 대상 (2026-11-28)
    hScreen: 1.35,           // 길이 1차 거르기: (b1+b2+10m1+10m2)·계수 ≤ 상한 (가정값, 최종은 엔진 배치 길이)
  };

  const clone = o => JSON.parse(JSON.stringify(o));
  const r1 = v => Math.round(v * 10) / 10;

  function loadRows(db) {
    const c = Object.fromEntries(db.cols.map((k, i) => [k, i]));
    return db.rows.map(r => {
      const xs = r[c.xs], xp = r[c.xp], xr = r[c.xr];
      // PG-IMP-2 ③: 물리 전위 0인 8행이 DB에서 shift=1로 저장된 오분류 보정
      const shift = Math.abs(xs) > 1e-6 || Math.abs(xp) > 1e-6 || Math.abs(xr) > 1e-6;
      return {
        i: 1 + r[c.zr] / r[c.zs], m: r[c.m], beta: r[c.beta], n: r[c.n], zs: r[c.zs], zp: r[c.zp], zr: r[c.zr], shift,
        xs, xp, xr, b0: r[c.b], OD: r[c.OD], T0: r[c.Trated],
      };
    });
  }

  // 썬 이뿌리원 − 중공 ≥ 2·림 (가정값 계수)
  function hollowOK(row, hollow) {
    if (!(hollow > 0)) return true;
    const mt = row.m / Math.cos(row.beta * RAD);
    const dfS = mt * row.zs + (2 * row.xs - 2.5) * row.m;
    return dfS - hollow >= 2 * RULE.sunRim * row.m;
  }

  // 치폭 = 단별 안전율 기준 (사용자 D010 2A, 2026-11-28): 경량·표준은 두 단 출력환산 용량을 같게(균형),
  // 고토크는 2단 용량 ≥ 1단 × (1+RULE.highStage2Margin). 각 b ≥ 10m, b ≤ d(썬).
  // 1차 거르기 토크 모델: 단 토크 ∝ 치폭 (DB b0=10m 기준), 1단은 2단 감속비를 곱해 출력축 환산.
  function sizeWidths(a, b, need, roleId, bPerD1 = RULE.bPerD1) {
    const c1 = a.T0 / a.b0 * b.i, c2 = b.T0 / b.b0;
    const k2 = roleId === 'high' ? 1 + RULE.highStage2Margin : 1;
    const b1 = Math.ceil(Math.max(RULE.bPerMod * a.m, need / c1) * 2) / 2;
    const b2 = Math.ceil(Math.max(RULE.bPerMod * b.m, need * k2 / c2) * 2) / 2;
    if (b1 > bPerD1 * a.m * a.zs / Math.cos(a.beta * RAD) + 1e-9 || b2 > bPerD1 * b.m * b.zs / Math.cos(b.beta * RAD) + 1e-9) return null;
    return { b1, b2, tot: b1 + b2, cap: Math.min(b1 * c1, b2 * c2), w: b1 / (b1 + b2) };
  }

  function sizeWidth1(a, need, bPerD1 = RULE.bPerD1) {
    const c1 = a.T0 / a.b0;
    const bMin = RULE.bPerMod * a.m;
    const b1 = Math.ceil(Math.max(need / c1, bMin) * 2) / 2;
    if (b1 > bPerD1 * a.m * a.zs / Math.cos(a.beta * RAD) + 1e-9) return null;
    return { b1, tot: b1, cap: b1 * c1 };
  }

  function moduleKey(role, a, b) {
    if (!b) {
      if (role.module === 'same') return 0;
      if (role.module === 'small') return a.m;
      return -a.m * 10 + a.m;
    }
    const sum = a.m + b.m;
    if (role.module === 'same') return a.m === b.m ? 0 : 1;
    if (role.module === 'small') return sum;
    // 고토크(사용자 2026-11-28): 2단 여유 확보가 목적 → 2단은 큰 모듈부터, 1단은 작은 모듈부터
    return -b.m * 10 + a.m;
  }

  function screenKey(roleId, role, p) {
    return [p.over ? 1 : 0, ...screenKey0(roleId, role, p)];
  }
  function screenKey0(roleId, role, p) {
    const isOne = p.type === 'one', shared = p.type === 'shared';
    if (roleId === 'standard') return [isOne || shared ? 0 : 1, (p.b ? p.a.n === 3 && p.b.n === 3 : p.a.n === 3) ? 0 : 1, moduleKey(role, p.a, p.b), p.shift, p.vol];
    // 경량: 예상 부피(≈무게)가 작은 순이 먼저, 작은 모듈은 같은 부피대 안에서 우선 (조합이 늘면서 '작은 모듈 먼저'만 따르면 더 무거운 0.4+0.4가 0.4+0.6을 가림 — 2026-11-29)
    if (roleId === 'light') return [isOne || !shared ? 0 : 1, Math.round(Math.log(p.vol) * 8), moduleKey(role, p.a, p.b), p.shift, p.vol];
    return [moduleKey(role, p.a, p.b), p.shift, -p.cap, p.vol];     // 1차 거르기는 2단 큰 모듈 순 (최종 순위는 무게 대비 토크)
  }
  const cmpKey = (x, y) => { for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1; return 0; };

  // 보정 후에도 치폭 배분 ±10%p · b ≤ d(썬) 유지 (b ≥ 10m 클램프로 이탈 방지, R-D010B-2). 1단은 배분 규칙 해당 없음.
  function widthRuleOK(row, p, role, bPerD1 = RULE.bPerD1) {
    if (!p.b) {
      const b1 = row.bs[0];
      return b1 >= RULE.bPerMod * p.a.m - 1e-9 && b1 <= bPerD1 * p.a.m * p.a.zs / Math.cos(p.a.beta * RAD) + 1e-9;
    }
    // 고토크: 2단 출력환산 용량이 1단보다 RULE.highStage2Margin 이상 (2% 허용)
    if (role === ROLES.high && Array.isArray(row.stageCap) && row.stageCap.length === 2) {
      const [s1c, s2c] = row.stageCap.map(x => x.out);
      if (Number.isFinite(s1c) && Number.isFinite(s2c) && s2c < (1 + RULE.highStage2Margin) * s1c * 0.98) return false;
    }
    return [p.a, p.b].every((r, k) => row.bs[k] <= bPerD1 * r.m * r.zs / Math.cos(r.beta * RAD) + 1e-9);
  }

  // 감속비 정확 판정 (사용자 2026-11-29: 단 감속비는 자유, 두 단의 곱만 요청값과 정확히 같으면 됨)
  // (zs1+zr1)(zs2+zr2) = ratio·zs1·zs2 를 잇수 정수로 판정 → 3.333 × 6.75 = 22.5 같은 조합도 정확히 잡는다.
  // 공유 링 = 모듈·링 잇수·링 전위·비틀림각이 모두 같음
  const sameRing = (a, b) => a.m === b.m && a.zr === b.zr && Math.abs(a.xr - b.xr) < 1e-6 && a.beta === b.beta;
  // 전위 선택 (사용자 2026-11-29): spec.shift === 'none' 이면 무전위 기어만
  const shiftOK = (r, mode) => mode !== 'none' || !r.shift;
  // 헬리컬 선택: 'spur' = 스퍼(0°)만, 'helical' = 헬리컬(12°)만, 그 외 = 자동(단별 혼합 포함)
  const helixOK = (r, mode) => mode === 'spur' ? r.beta === 0 : mode === 'helical' ? r.beta > 0 : true;
  // 링기어 선택: 'shared' = 1·2단 공유만, 'sep' = 분리만, 그 외 = 자동. 1단 감속기는 해당 없음
  const ringOK = (type, mode) => type === 'one' || (mode === 'shared' ? type === 'shared' : mode === 'sep' ? type === 'sep' : true);
  const rowOK = (r, spec) => shiftOK(r, spec.shift) && helixOK(r, spec.helix);
  const ratioExact = (a, b, ratio) => {
    const den = a.zs * (b ? b.zs : 1);
    return Math.abs((a.zs + a.zr) * (b ? b.zs + b.zr : 1) - ratio * den) < 1e-6 * den;
  };
  // 단 감속비 색인: 1단 a에 대해 필요한 2단 감속비(ratio / a.i) 근처만 조회
  function stageIndex(list) {
    const m = new Map();
    for (const r of list) { const k = Math.round(r.i * 1e4); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    return m;
  }
  function partners(index, a, ratio) {
    const k = Math.round(ratio / a.i * 1e4), out = [];
    for (const kk of [k - 1, k, k + 1]) for (const b of index.get(kk) || []) if (ratioExact(a, b, ratio)) out.push(b);   // 1·2단 비틀림각은 달라도 됨 (링 분리 구성)
    return out;
  }

  const ringDaOf = r => r.m / Math.cos(r.beta * RAD) * r.zr + (2 * r.xr - 2) * r.m;

  function screen(rows, spec, T, roleId, keep = RULE.screenKeep, minBore = 0, bPerD1 = RULE.bPerD1) {
    const role = ROLES[roleId];
    const ODmax = spec.OD * role.env[1], Hmax = spec.H * role.env[1];
    const need = T * (1 + role.margin[0]) * 1.02;           // 정밀 재검증 전 2% 여유 (가정값)
    const capMax = T * (1 + role.margin[1]);
    const okRow = (r, ns) => ns.includes(r.n) && r.OD <= ODmax && hollowOK(r, spec.hollow);
    const s1 = rows.filter(r => okRow(r, role.n1)), s2 = rows.filter(r => okRow(r, role.n2));
    // 탈락 단계 집계 (보고서·공석 사유용)
    const fn = { od: rows.filter(r => r.OD > ODmax).length, hollow: rows.filter(r => r.OD <= ODmax && !hollowOK(r, spec.hollow)).length,
      ratio: 0, stage1Big: 0, bore: 0, width: 0, over: 0, length: 0, ring: 0, pass: 0 };
    const idx2 = stageIndex(s2);
    const out = [];
    // 1단 후보: 목표 감속비가 DB 단비(3~10, 0.5)로 ±1% 가능하면 1단 조합도 생성 (링 공유/분리 해당 없음, 2단과 동일 순위 경쟁)
    for (const a of s1) {
      if (!ratioExact(a, null, spec.ratio)) continue;
      if (minBore + 1.2 > ringDaOf(a) - 0.6) continue;
      const w = sizeWidth1(a, need, bPerD1);
      if (!w) continue;
      const over = w.cap > capMax * 1.08;
      const Lest = (w.tot + RULE.bPerMod * a.m) * RULE.hScreen;
      if (Lest > Hmax) continue;
      fn.ratio++; fn.pass++;
      out.push({ a, b: null, type: 'one', w, cap: w.cap, vol: a.OD ** 2 * w.tot, shift: Number(a.shift), Lest, iTot: a.i, over });
    }
    for (const a of s1) {
      {
        const iTot = spec.ratio;
        for (const b of partners(idx2, a, spec.ratio)) {
          fn.ratio++;
          if (RULE.stage1LeStage2 && a.OD > b.OD + 0.05) { fn.stage1Big++; continue; }
          if (minBore + 1.2 > ringDaOf(b) - 0.6) { fn.bore++; continue; }         // 출력 베어링 보스가 2단 링 안에 들어갈 수 없음
          const shared = sameRing(a, b);   // 공유 링 = 모듈·잇수·링 전위 동일 (R-D010B-2)
          const type = shared ? 'shared' : 'sep';
          if (!ringOK(type, spec.ring)) { fn.ring++; continue; }
          const w = sizeWidths(a, b, need, roleId, bPerD1);
          if (!w) { fn.width++; continue; }                         // 치폭 ≤ 썬 지름 안에서 요구 토크 불가
          const over = w.cap > capMax * 1.08;                      // 여유율 상한 초과(과설계): 사용자 1A — 제외 대신 후순위
          if (over) fn.over++;
          const Lest = (w.tot + RULE.bPerMod * (a.m + b.m)) * RULE.hScreen;
          if (Lest > Hmax) { fn.length++; continue; }
          fn.pass++;
          const vol = Math.max(a.OD, b.OD) ** 2 * w.tot;
          out.push({ a, b, type, w, cap: w.cap, vol, shift: Number(a.shift) + Number(b.shift), Lest, iTot, over });
        }
      }
    }
    out.sort((x, y) => cmpKey(screenKey(roleId, role, x), screenKey(roleId, role, y)));
    // PG-IMP-2 ②: 같은 잇수 중복 제거 후, (모듈 조합 × 유성수 × 링 구성) 버킷별 라운드로빈으로 다양성 확보
    // 앞쪽 단일 그룹(예: shared+n=3)이 evalBudget을 독점해 뒷순위(n=4·5/sep/타 모듈)를 가리는 현상 방지
    const seen = new Set(), buckets = new Map();
    for (const p of out) {
      const k = p.b
        ? [p.a.m, p.a.zs, p.a.zp, p.a.zr, p.a.n, p.b.m, p.b.zs, p.b.zp, p.b.zr, p.b.n, p.a.beta, p.b.beta, p.type].join('/')
        : ['1', p.a.m, p.a.zs, p.a.zp, p.a.zr, p.a.n, p.a.beta].join('/');
      if (seen.has(k)) continue;
      seen.add(k);
      const bk = `${p.over ? 1 : 0}|${p.type}|${p.a.m}+${p.b ? p.b.m : 0}|${p.a.n}/${p.b ? p.b.n : 0}`;
      if (!buckets.has(bk)) buckets.set(bk, []);
      buckets.get(bk).push(p);
    }
    const uniq = [];
    const bLists = [...buckets.values()];
    const perRound = 3;
    let idx = 0;
    while (uniq.length < keep) {
      let added = false;
      for (const list of bLists) {
        for (let t = 0; t < perRound && idx + t < list.length && uniq.length < keep; t++) {
          uniq.push(list[idx + t]);
          added = true;
        }
        if (uniq.length >= keep) break;
      }
      if (!added) break;
      idx += perRound;
    }
    uniq.funnel = fn;
    return uniq;
  }

  // 감속기 외경 ≈ max(베어링 D, 링 림 외경) → 역할 외경 창에 들어가는 베어링 우선, 창 안에서 수급 순위
  const ringODof = row => Math.max(...row.R.ctx.stages.map(s => s.geo.rims?.[2]?.diameter || 0));

  function bearingOrder(roleId, list, ringOD, V2, ODlo, ODhi, ODin) {
    const tier = b => roleId === 'light' ? V2.bearingLightSupplyTier(b.b) : V2.bearingSupplyTier(b.b);
    const est = b => Math.max(b.b.D, ringOD);
    // 최대 외경 = 링기어 림 외경(사용자 규칙), 베어링은 D < 역할 외경 상한 안에서 링 외경에 가까운 것부터 (과대 베어링 방지)
    const inWin = b => b.b.D <= ODhi + 0.05 ? 0 : 1;
    // 고토크: 외경 상한 안에서 가장 큰 베어링부터 (사용자: 고토크 베어링이 작음)
    const sizeKey = b => roleId === 'high' ? -b.b.D : Math.abs(b.b.D - ringOD) + (b.b.D < ringOD ? 0 : 0.5);
    return list.slice().sort((x, y) => inWin(x) - inWin(y) || tier(x) - tier(y) || sizeKey(x) - sizeKey(y) || x.b.B - y.b.B);
  }

  function roleLabel(title, r) {
    const ns = r.stages.map(s => s.n);
    return title + ' (' + (ns.every(n => n === ns[0]) ? 'n=' + ns[0] : '단별 n=' + ns.join('/')) + ')';
  }

  // ISO 5급 적용 시 향상 포인트 (기본 6급, 사용자 2026-11-28)
  function grade5Of(row, T, E) {
    if (!row.D || row.D.stages.every(s => (s.grade ?? 6) <= 5)) return null;
    try {
      const d5 = clone(row.D);
      d5.stages.forEach(s => { s.grade = 5; });
      const cap = E.analyze(d5).reducerCap;
      return Number.isFinite(cap) ? { cap, capGainPct: (cap / row.cap - 1) * 100, marginPct: (cap / T - 1) * 100 } : null;
    } catch (_) { return null; }
  }

  // 모듈 단계 탐색 (사용자: 0.4·0.6 먼저, 다음 0.8·1.0): 1순위 모듈만으로 3안이 모두 나오면 그대로 쓰고,
  // 빈 역할이 있을 때만 2순위까지 넓혀 다시 찾아 카드가 더 많이 나오는 쪽을 쓴다. (모듈 범위를 넓혀도 기존 결과가 무거워지지 않게)
  async function run(baseDesign, rawSpec, env, opt = {}) {
    const evalCache = opt._evalCache || new Map();
    let best = null;
    for (let t = 0; t < RULE.modTiers.length; t++) {
      const mods = RULE.modTiers.slice(0, t + 1).flat().filter(m => RULE.mods.includes(m));
      if (t > 0 && mods.length === best._modCount) continue;
      const res = await runCore(baseDesign, rawSpec, env, { ...opt, _mods: mods, _evalCache: evalCache });
      res.modTierUsed = t + 1; res._modCount = mods.length;
      if (!best || res.recommendations.length > best.recommendations.length ||
          (res.recommendations.length === best.recommendations.length && res.recommendations.length < 3)) best = res;
      if (best.recommendations.length >= 3) break;
    }
    return best;
  }

  async function runCore(baseDesign, rawSpec, env, opt = {}) {
    const t0 = Date.now();
    const V2 = env.V2 || root.PGDRecommendV2;
    const db = env.stageDB || root.PGDStageDB;
    if (!V2 || !db) throw new Error('추천 v3: PGDRecommendV2 또는 stage-db 미로딩');
    const useMods = opt._mods || RULE.mods;
    const evalCache = opt._evalCache || new Map();
    const allowTier6Fallback = rawSpec.allowTier6Fallback ?? opt.allowTier6Fallback ?? RULE.allowTier6Fallback;
    const baseMassGap = rawSpec.lightMassGap ?? opt.lightMassGap ?? RULE.lightMassGap;
    const fallbackMassGap = rawSpec.lightMassGapFallback ?? opt.lightMassGapFallback ?? RULE.lightMassGapFallback;
    const baseBPerD1 = rawSpec.bPerD1 ?? opt.bPerD1 ?? RULE.bPerD1;
    const fallbackBPerD1 = rawSpec.bPerD1Fallback ?? opt.bPerD1Fallback ?? RULE.bPerD1Fallback;
    const rows = loadRows(db).filter(r => useMods.some(m => Math.abs(r.m - m) < 1e-9) && rowOK(r, rawSpec));
    const T = baseDesign.req.Trated;
    const spec = { ratio: +rawSpec.ratio, OD: +rawSpec.OD, H: +rawSpec.H, hollow: rawSpec.hollow, ring: rawSpec.ring };
    const bearings = env.bearings || root.PGDBearings?.crossRoller || [];
    const progress = opt.onProgress || (() => {});
    const results = {}, missingRoles = [], tried = {}, diag = {};
    let done = 0;

    // 3안 일관성(사용자 D010): 경량 먼저 → 표준은 경량보다 정격↑·질량↑ → 고토크는 표준(없으면 경량)보다 정격↑
    // 역할 1개 탐색 → 창·하한(floorCap·floorMass) 충족안을 역할 순위로 정렬해 반환
    async function searchRole(roleId, floorCap, floorMass, keepOk, sOpt = {}) {
      const role = ROLES[roleId];
      const maxBrgTier = sOpt.maxBrgTier ?? 5;
      const bPerD1 = sOpt.bPerD1 ?? baseBPerD1;
      const relaxedTag = sOpt.relaxedTag || null;
      const ODlo = spec.OD * role.env[0], ODhi = spec.OD * role.env[1];
      const Hlo = spec.H * role.env[0], Hhi = spec.H * role.env[1];
      const capLo = T * (1 + role.margin[0]), capHi = T * (1 + role.margin[1]);
      const req = Object.assign(clone(baseDesign.req), { Dmax: ODhi, Lmax: Hhi });
      const brgAll = bearings.filter(b => b.C0 > 0 && V2.bearingSupplyTier(b) <= maxBrgTier && b.D < ODhi - 1e-9 &&
        (!(spec.hollow > 0) || b.d >= spec.hollow - 1e-9))
        .map(b => ({ b, lim: V2.evaluateBearingLimits(b, req) })).filter(x => x.lim.extOk);
      const minBore = brgAll.length ? Math.min(...brgAll.map(x => x.b.d)) : Infinity;
      const pairs = screen(rows, spec, T, roleId, (opt.exhaustive ? 4 : 1) * (roleId === 'high' ? 2 : 1) * RULE.screenKeep, minBore, bPerD1);
      tried[roleId] = { screened: pairs.length, evaluated: 0 };
      const ok = [];
      const evalFails = {};
      const bump = k => { evalFails[k] = (evalFails[k] || 0) + 1; };
      const budget = RULE.evalBudget * (opt.exhaustive ? 4 : 1);
      let budgetHit = false;
      for (const p of pairs) {
        if (tried[roleId].evaluated >= budget) { budgetHit = true; break; }
        if (opt.signal?.aborted) throw opt.signal.reason || new Error('취소');
        const outRow = p.b || p.a;
        const ringOD = p.b ? Math.max(p.a.OD, p.b.OD) : p.a.OD;
        const ringDaOut = ringDaOf(outRow);
        const brgFit = brgAll.filter(x => x.b.d + 1.2 <= ringDaOut - 0.6);
        const brgs = bearingOrder(roleId, brgFit, ringOD, V2, ODlo, ODhi, spec.OD).slice(0, RULE.bearingTries);
        let bsSeed = null;                                     // 치폭은 첫 베어링에서 정한 값을 이어 씀 (속도)
        for (const bE of brgs) {
          const stageRows = p.b ? [p.a, p.b] : [p.a];
          const cand = {
            beta: p.a.beta, type: p.type, bearing: bE.b, lim: bE.lim,
            stages: stageRows.map(r => ({ m: r.m, s: r.zs, p: r.zp, R: r.zr, n: r.n, beta: r.beta, ratio: r.i, profile: { xs: r.xs, xp: r.xp, xr: r.xr } })),
          };
          const candSig = stageRows.map(r => `${r.m}/${r.zs}/${r.zp}/${r.zr}/${r.n}/${r.beta}/${r.xs.toFixed(4)}`).join('+') + '|' + p.type + '|' + bE.b.model;
          let bs = bsSeed ? bsSeed.slice() : (p.b ? [p.w.b1, p.w.b2] : [p.w.b1]), row = null;
          const espec = { ratio: spec.ratio, OD: ODhi, H: Hhi, hollow: spec.hollow };
          for (let it = 0; it < RULE.sizeIters; it++) {
            const cKey = `${candSig}|${bs.join(',')}|${ODhi.toFixed(1)}|${Hhi.toFixed(1)}`;
            if (evalCache.has(cKey)) {
              row = evalCache.get(cKey);
            } else {
              const D = V2.buildDesign(baseDesign, espec, cand, bs, { grade: V2.RULE.grade }, env.E);
              row = V2.evaluateDesign(D, espec, cand, bs, { grade: V2.RULE.grade }, env);
              evalCache.set(cKey, row);
              tried[roleId].evaluated++;
            }
            if (!row.ok || !Number.isFinite(row.cap) || row.cap <= 0) break;
            // 고토크: 2단 용량이 1단 × (1+여유) 미만이면 2단 치폭만 키워 재계산 (사용자 2A)
            if (roleId === 'high' && p.b && Array.isArray(row.stageCap) && row.stageCap.length === 2) {
              const [s1c, s2c] = row.stageCap.map(x => x.out);
              const want = (1 + RULE.highStage2Margin) * s1c;
              if (Number.isFinite(s1c) && Number.isFinite(s2c) && s2c < want * 0.98 && it < RULE.sizeIters - 1) {
                const nb2 = Math.ceil(bs[1] * Math.min(1.5, want / s2c) * 1.02 * 2) / 2;
                if (nb2 > bs[1] && nb2 <= bPerD1 * p.b.m * p.b.zs / Math.cos(p.b.beta * RAD) + 1e-9) { bs = [bs[0], nb2]; continue; }
              }
            }
            // 두께 판단: 정격 미달/과설계면 치폭을 비율대로 보정 (b ≥ 10m 유지)
            const loEff = Math.max(capLo, floorCap);               // 이전 역할보다 정격이 높아야 함 (R-D010B-2)
            const target = Math.max(T * (1 + (role.margin[0] + role.margin[1]) / 2), Math.min(capHi, loEff * 1.03));
            if (row.cap >= loEff && row.cap <= capHi) break;
            if (row.cap < 0.5 * capLo) break;                     // 치폭 보정으로 회복 불가 (하중 쏠림 등)
            const f = Math.min(1.5, Math.max(0.67, target / row.cap));
            const nb = stageRows.map((r, k) => Math.max(RULE.bPerMod * r.m, Math.round(bs[k] * f * 2) / 2));
            if (nb.every((v, k) => v === bs[k])) break;
            bs = nb;
          }
          bsSeed = bs.slice();
          if (!row?.ok) continue;
          const totalOD = Math.max(ringODof(row), row.OD || 0);
          const carrierRingClash = row.R.ctx.stages.some(st => (st.carrier?.warnings || []).some(w => w.includes('링 이끝 내경')));
          const highS2Short = role === ROLES.high && p.b && Array.isArray(row.stageCap) && row.stageCap.length === 2 &&
            Number.isFinite(row.stageCap[0].out) && Number.isFinite(row.stageCap[1].out) &&
            row.stageCap[1].out < (1 + RULE.highStage2Margin) * row.stageCap[0].out * 0.98;
          const wOK = widthRuleOK(row, p, role, bPerD1);
          const inWin = row.fullyFeasible && row.cap >= capLo - 1e-6 &&
            (RULE.odLower ? ringODof(row) >= ODlo - 0.05 : true) && totalOD <= ODhi + 0.05 && (RULE.hLower ? row.H >= Hlo - 0.05 : true) && row.H <= Hhi + 0.05 &&
            row.cap > floorCap && row.mass >= floorMass && wOK && !carrierRingClash;
          if (inWin) {
            const tier6 = V2.bearingSupplyTier(bE.b) > 5;
            const relaxedRules = [...(relaxedTag ? [relaxedTag] : []), ...(tier6 ? ['수급 6순위 베어링(확인 필요)'] : [])];
            ok.push({ ...row, screen: p, overMargin: row.cap > capHi + 1e-6, tier6Fallback: tier6,
              supplyWarning: tier6 ? '수급 확인 필요(6순위)' : null, relaxedRules });
            if (row.cap <= capHi + 1e-6) break;
          }
          if (inWin) { /* 채택 */ }
          else if (!row.fullyFeasible) (row.fails || []).forEach(x => bump(x.label || x.key));
          else if (row.cap < capLo - 1e-6) bump('요구 정격 미달');
          else if (row.H > Hhi + 0.05) bump('길이 초과');
          else if (totalOD > ODhi + 0.05) bump('외경 초과');
          else if (!(row.cap > floorCap)) bump('이전 역할보다 정격 낮음');
          else if (!(row.mass >= floorMass)) bump('질량 순서 위반');
          else if (highS2Short) bump('고토크 2단 여유(1.2×) 미달');
          else if (carrierRingClash) bump('캐리어-링 간섭');
          else bump('치폭 상한 초과(b>d썬)');
          // 기어 쪽 탈락(베어링·외형과 무관)이면 다른 베어링을 시도해도 같은 결과 → 다음 후보로
          // PG-IMP-2 ②: 길이 초과(row.H > Hhi)일 때는 더 얇은 베어링 시도를 위해 break하지 않음
          const gearFail = !row.fullyFeasible && (row.fails || []).every(x => !/^(brg|env|mount)/.test(x.key));
          if (gearFail || row.cap < capLo - 1e-6 || (row.cap > capHi + 1e-6 && row.H <= Hhi + 0.05)) break;
        }
        done++;
        progress({ phase: 'eval', role: roleId, done, total: pairs.length * 3, pct: Math.min(100, Math.round(tried[roleId].evaluated / budget * 100)) });
        if (ok.length >= (opt.exhaustive ? 12 : keepOk)) break;
      }
      const rank = r => [r.tier6Fallback ? 1 : 0, r.overMargin ? 1 : 0, r.overMargin ? Math.round(r.cap * 100) : 0, ...rank0(r)];
      const rank0 = r => {
        const sp = r.screen, isOne = r.type === 'one';
        const outLo = ringODof(r) < ODlo - 0.05 ? 1 : 0;   // 외경 하한은 순위 (창 안 우선)
        if (roleId === 'standard') return [outLo, isOne || r.type === 'shared' ? 0 : 1, r.stages.every(s => s.n === 3) ? 0 : 1, moduleKey(role, sp.a, sp.b), r.mass];
        if (roleId === 'light') return [outLo, isOne || r.type === 'sep' ? 0 : 1, Math.round(r.mass * 1000 / 25), moduleKey(role, sp.a, sp.b), r.mass];   // 질량 25 g 구간 우선, 같은 구간이면 작은 모듈
        return [outLo, -Math.round(r.cap / r.mass * 10) / 10, moduleKey(role, sp.a, sp.b), r.mass];   // 사용자 2-B: 고토크도 무게 대비 토크 우선, 모듈은 그다음
      };
      ok.sort((x, y) => cmpKey(rank(x), rank(y)));
      ok.screened = pairs.length;
      ok.funnel = pairs.funnel;
      ok.evalFails = evalFails;
      ok.budgetHit = budgetHit;
      diag[roleId] = { funnel: pairs.funnel, evalFails, ok: ok.length, budgetHit };
      ok.noBrg = !brgAll.length;
      return ok;
    }

    // 공석 시 설정된 완화 폴백(⑥ 6순위 베어링, ⑧ 치폭/썬지름 완화) 순차 시도
    async function searchRoleWithFallback(roleId, floorCap, floorMass, keepOk) {
      let list = await searchRole(roleId, floorCap, floorMass, keepOk);
      if (!list.length && allowTier6Fallback && list.noBrg) {
        const t6 = await searchRole(roleId, floorCap, floorMass, keepOk, { maxBrgTier: 6 });
        if (t6.length) list = t6;
      }
      if (!list.length && fallbackBPerD1 > baseBPerD1 + 1e-6) {
        const fb = await searchRole(roleId, floorCap, floorMass, keepOk, {
          maxBrgTier: allowTier6Fallback ? 6 : 5, bPerD1: fallbackBPerD1, relaxedTag: `치폭 상한 완화(b≤${fallbackBPerD1}·d썬)`,
        });
        if (fb.length) list = fb;
      }
      return list;
    }

    const finalize = (roleId, r) => ({ ...r, ringOD: ringODof(r), roleId, role: roleLabel(ROLES[roleId].title, r), marginPct: (r.cap / T - 1) * 100, marginWindowPct: ROLES[roleId].margin[1] * 100, overMargin: !!r.overMargin, grade5: grade5Of(r, T, env.E) });
    const miss = (roleId, reason) => missingRoles.push({ roleId, title: ROLES[roleId].title, reason });
    const noBrgMsg = '외경 상한 내 외력·수명 충족 출력 베어링 없음';
    // PG-IMP-2 ①: 공석 사유 정확화 — 대칭 필터(stage1Big)는 최다 원인 경쟁에서 제외, 실제 사용 모듈(useMods) 및 예산 소진 표기
    const dbMaxRing = Math.max(...rows.map(r => r.OD));
    const why = (list, roleId, floorMsg) => {
      if (list.noBrg) return noBrgMsg;
      const fn = list.funnel || {}, ev = list.evalFails || {};
      const role = ROLES[roleId], ODhi = spec.OD * role.env[1];
      const dbNote = ODhi > dbMaxRing + 2 ? ` · DB 최대 링 외경 약 Ø${dbMaxRing.toFixed(0)}(모듈 ${useMods.join('·')}, Zr≤130) 한계` : '';
      const budNote = list.budgetHit ? ' (탐색 상한 도달)' : '';
      if (!fn.ratio) {
        if (spec.hollow > 0 && fn.hollow > 0) return `중공 Ø${spec.hollow}을 통과하는 썬기어로는 감속비 ${spec.ratio} 조합 불가 (DB ${fn.hollow}건 탈락)`;
        return `목표 외경 안에서 감속비 ${spec.ratio}에 맞는 1·2단 조합 없음` + dbNote;
      }
      if (!fn.pass) {
        const realFails = [
          ['출력 베어링이 2단 링 안에 들어가지 않음', fn.bore || 0],
          ['치폭 ≤ 썬 지름 안에서 요구 토크 부족', fn.width || 0],
          ['목표 길이 초과', fn.length || 0],
          ['선택한 링기어 구성(공유/분리) 조건에 맞는 조합 없음', fn.ring || 0],
        ].filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
        const top = realFails[0] || ['1단 링이 2단보다 커지는 조합만 남음', fn.stage1Big || 0];
        return top[0] + dbNote;
      }
      const topEv = Object.entries(ev).sort((a, b) => b[1] - a[1])[0];
      if (!topEv) return (floorMsg || '역할 조건 충족안 없음') + budNote;
      if (/이전 역할|질량 순서/.test(topEv[0]) && floorMsg) return floorMsg + budNote;
      return '정밀 검증 탈락: ' + topEv[0] + dbNote + budNote;
    };

    // 3안 일관성(사용자 D010): 경량 < 표준 < 고토크 (정격·질량), 경량은 표준보다 baseMassGap(20%) 이상 가벼움 (공석 시 fallbackMassGap 완화)
    const pool = [];                                            // 추가 후보 (사용자 2A: 다양한 조합 최대한 노출)
    const lights = await searchRoleWithFallback('light', -Infinity, -Infinity, 6);
    lights.forEach(r => pool.push(['light', r]));
    if (lights.length) {
      const minCap = Math.min(...lights.map(r => r.cap)), minMass = Math.min(...lights.map(r => r.mass));
      let stds = await searchRoleWithFallback('standard', minCap + 1e-3, minMass / (1 - baseMassGap) - 1e-9, 8);
      stds.forEach(r => pool.push(['standard', r]));
      const pickPair = (sList, gap) => {
        for (const L of lights) {
          const S = sList.find(s => s.gearKey !== L.gearKey && s.cap > L.cap + 1e-3 && L.mass <= (1 - gap) * s.mass + 1e-12);
          if (S) return [L, S];
        }
        return null;
      };
      let pair = pickPair(stds, baseMassGap);
      // PG-IMP-2 ⑦: 20% 질량차로 표준 공석 시 설정된 완화 기준(fallbackMassGap)으로 폴백 시도
      if (!pair && fallbackMassGap < baseMassGap - 1e-6) {
        const stdsFb = await searchRoleWithFallback('standard', minCap + 1e-3, minMass / (1 - fallbackMassGap) - 1e-9, 8);
        stdsFb.forEach(r => pool.push(['standard', r]));
        const fbPair = pickPair(stdsFb, fallbackMassGap);
        if (fbPair) {
          const pct = Math.round((1 - fbPair[0].mass / fbPair[1].mass) * 100);
          fbPair[1] = { ...fbPair[1], relaxedRules: [...(fbPair[1].relaxedRules || []), `경량 대비 질량차 ${pct}% (완화 기준 ≥${Math.round(fallbackMassGap * 100)}%)`] };
          pair = fbPair;
        }
      }
      if (pair) { results.light = finalize('light', pair[0]); results.standard = finalize('standard', pair[1]); }
      else {
        results.light = finalize('light', lights[0]);
        miss('standard', stds.length ? `경량안보다 ${Math.round(baseMassGap * 100)}% 이상 무겁고 정격 높은 표준안 없음` : why(stds, 'standard', '역할 창 안에서 경량안보다 정격 높은 안 없음'));
      }
    } else {
      miss('light', why(lights, 'light'));
      const stds = await searchRoleWithFallback('standard', -Infinity, -Infinity, 4);
      stds.forEach(r => pool.push(['standard', r]));
      if (stds[0]) results.standard = finalize('standard', stds[0]); else miss('standard', why(stds, 'standard'));
    }
    const prev = results.standard || results.light;
    const highs = await searchRoleWithFallback('high', prev ? prev.cap + 1e-3 : -Infinity, prev ? prev.mass - 1e-12 : -Infinity, 4);
    highs.forEach(r => pool.push(['high', r]));
    if (highs[0]) results.high = finalize('high', highs[0]);
    else miss('high', why(highs, 'high', prev ? '역할 창 안에서 ' + (results.standard ? '표준안' : '경량안') + '보다 정격 높은 안 없음' : null));

    // 같은 잇수 조합이 두 역할에 뽑히면 그 역할의 다음 후보로 대체 (외부 리뷰: 바로 공석 처리하던 문제). 대체안도 정격·질량 순서 유지
    const seen = new Set(), recommendations = [];
    for (const roleId of ROLE_ORDER) {
      let r = results[roleId];
      if (!r) continue;
      if (seen.has(r.gearKey)) {
        const others = recommendations;
        const alt = pool.filter(([rid, x]) => rid === roleId && !seen.has(x.gearKey)).map(([, x]) => x)
          .find(x => roleId !== 'high' || others.every(o => x.cap > o.cap + 1e-3 && x.mass >= o.mass - 1e-12));
        if (!alt) { missingRoles.push({ roleId, title: ROLES[roleId].title, reason: '다른 역할과 같은 조합뿐 (대체 후보 없음)' }); continue; }
        r = finalize(roleId, alt);
      }
      seen.add(r.gearKey); recommendations.push(r);
    }
    // 추가 후보: 역할 조건을 만족했지만 대표로 뽑히지 않은 조합 (같은 잇수·치폭 중복 제외, 최대 RULE.extraMax)
    const keyOf = r => r.gearKey + '|' + (r.bs || []).join('/');
    const used = new Set(recommendations.map(keyOf));
    const extras = [];
    for (const [roleId, r] of pool.sort((x, y) => x[1].mass - y[1].mass)) {
      if (extras.length >= RULE.extraMax) break;
      const k = keyOf(r);
      if (used.has(k)) continue;
      used.add(k);
      const fin = finalize(roleId, r);
      extras.push({ ...fin, roleId: undefined, extraOf: roleId, role: '추가 · ' + ROLES[roleId].title.split('·')[0] + ' 조건' });
    }
    // 빈 카드가 있으면 탐색 폭을 넓혀 한 번 더 (사용자 3A)
    if (recommendations.length < 3 && !opt.exhaustive && !opt._retried) {
      const again = await runCore(baseDesign, rawSpec, env, { ...opt, exhaustive: true, _retried: true });
      again.retried = true;
      if (again.recommendations.length >= recommendations.length) return again;
    }
    return { engine: 'v3-stage-db', recommendations, extras, missingRoles, tried, diag, ms: Date.now() - t0,
      basis: { db: db.basis, roles: ROLES } };
  }


  // ===== 한계 DB (사용자 승인 2026-11-29): 직경·길이·감속비별 최대 허용 정격을 미리 계산해 저장 → 탐색 모드에서 즉시 조회 =====
  // 한 점 = (1·2단 조합, 치폭, 출력 베어링)을 그 토크의 피크 2T·비상 3T·외력 T 비례로 전 항목 판정해 통과한 최대 토크.
  const LIMIT_RATIOS = [9, 10, 12, 14, 16, 18, 20, 22.5, 25, 30, 36, 40, 42, 49];
  const LIMIT_T0 = 0.5, LIMIT_BIG = 400;

  function limitBase(baseDesign, T) {
    const b = clone(baseDesign);
    Object.assign(b.req, { Trated: T, Tpeak: 2 * T, Temerg: 3 * T, ext: { Fr: 4 * T, Fa: 1.5 * T, M: 0.5 * T } });
    return b;
  }
  function limitCand(st, type, bearing, lim) {
    return { beta: st[0].beta, type, bearing, lim,
      stages: st.map(r => ({ m: r.m, s: r.zs, p: r.zp, R: r.zr, n: r.n, beta: r.beta, ratio: r.i, profile: { xs: r.xs, xp: r.xp, xr: r.xr } })) };
  }
  // 토크 T에서 설계 구성 + 전 항목 판정 (출력 베어링 한계도 그 외력으로 계산)
  function limitEvalAt(baseDesign, st, type, bs, bearing, T, hollow, env, V2) {
    const b2 = limitBase(baseDesign, T);
    const ratio = st.reduce((x, r) => x * r.i, 1);
    const lim = V2.evaluateBearingLimits(bearing, Object.assign(clone(b2.req), { Dmax: LIMIT_BIG, Lmax: LIMIT_BIG }));
    const cand = limitCand(st, type, bearing, lim);
    const espec = { ratio, OD: LIMIT_BIG, H: LIMIT_BIG, hollow: hollow ?? null };
    const D = V2.buildDesign(b2, espec, cand, bs, { grade: V2.RULE.grade }, env.E);
    const row = V2.evaluateDesign(D, espec, cand, bs, { grade: V2.RULE.grade }, env);
    if (row && row.ok && !lim.extOk) row.fullyFeasible = false;
    return row;
  }
  // 검증 허용 정격: T0에서 고유 용량을 구한 뒤 그 토크로 재판정, 미달이면 줄여 가며 통과하는 최대값
  function limitPoint(baseDesign, st, type, bs, bearing, env, V2) {
    const r0 = limitEvalAt(baseDesign, st, type, bs, bearing, LIMIT_T0, null, env, V2);
    if (!r0 || !r0.ok || !r0.fullyFeasible || !(r0.cap > LIMIT_T0)) return null;
    if (r0.R.ctx.stages.some(x => (x.carrier?.warnings || []).some(w => w.includes('링 이끝 내경')))) return null;
    let T = r0.cap;
    for (let it = 0; it < 6 && T > LIMIT_T0; it++) {
      const v = limitEvalAt(baseDesign, st, type, bs, bearing, T, null, env, V2);
      if (v.ok && v.fullyFeasible && v.cap >= T - 1e-6) return { T, mass: v.mass, OD: Math.max(ringODof(v), v.OD), ringOD: ringODof(v), H: v.H, row: v };
      const q = (v.fails || []).filter(x => x.bound === 'min' && x.need > 0 && Number.isFinite(x.have)).map(x => {
        const r = Math.max(0.05, x.have / x.need);
        return /수명|L10/.test(x.label || '') ? Math.pow(r, 0.3) : r;
      });
      T = T * (q.length ? Math.min(0.97, Math.min(...q) * 0.98) : 0.8);
    }
    return null;
  }
  // 한 감속비의 후보 짝: 링 외경 2 mm 구간마다 예상 용량 상위(최대 치폭 기준 4 + 최소 치폭 DB 정격 기준 4)
  function limitPairs(rows, i) {
    const bMaxOf = r => RULE.bPerD1 * r.m * r.zs / Math.cos(r.beta * RAD);
    const pairs = [];
    const idxL = stageIndex(rows);
    for (const a of rows) {
      if (ratioExact(a, null, i)) pairs.push({ a, b: null, type: 'one' });
      for (const b of partners(idxL, a, i)) {
        if (RULE.stage1LeStage2 && a.OD > b.OD + 0.05) continue;
        pairs.push({ a, b, type: sameRing(a, b) ? 'shared' : 'sep' });
      }
    }
    const estMax = p => p.b ? Math.min(p.a.T0 / p.a.b0 * bMaxOf(p.a) * p.b.i, p.b.T0 / p.b.b0 * bMaxOf(p.b)) : p.a.T0 / p.a.b0 * bMaxOf(p.a);
    const estMin = p => p.b ? Math.min(p.a.T0 * p.b.i, p.b.T0) : p.a.T0;
    const bins = new Map();
    for (const p of pairs) {
      const k = Math.floor(Math.max(p.a.OD, p.b ? p.b.OD : 0) / 2);
      if (!bins.has(k)) bins.set(k, []);
      bins.get(k).push(p);
    }
    const out = [];
    for (const list of bins.values()) {
      const top = [...new Set([...list.slice().sort((x, y) => estMax(y) - estMax(x)).slice(0, 5), ...list.slice().sort((x, y) => estMin(y) - estMin(x)).slice(0, 5)])];
      out.push(...top);
    }
    return out;
  }
  // 한 짝의 치폭 8단계(최소 10m ~ 최대 b=d썬)와 베어링 2종(수급 우선·가장 얇음)
  function limitVariants(p, brgList, V2) {
    const st = p.b ? [p.a, p.b] : [p.a];
    const bMax = st.map(r => Math.floor(RULE.bPerD1 * r.m * r.zs / Math.cos(r.beta * RAD) * 2) / 2);
    const bMin = st.map(r => RULE.bPerMod * r.m);
    const widths = [], seenW = new Set();
    for (const q of [0, 0.1, 0.2, 0.3, 0.45, 0.6, 0.8, 1]) {   // 짧은 길이에서 한계를 놓치지 않게 작은 쪽을 촘촘히
      const bs = bMin.map((v, j) => Math.max(v, Math.round((v + (bMax[j] - v) * q) * 2) / 2));
      const k = bs.join('/');
      if (!seenW.has(k)) { seenW.add(k); widths.push(bs); }
    }
    const ringDa = ringDaOf(st[st.length - 1]), ringOD = Math.max(...st.map(r => r.OD));
    const fitB = brgList.filter(b => b.d + 1.2 <= ringDa - 0.6);
    const bySupply = fitB.slice().sort((x, y) => V2.bearingSupplyTier(x) - V2.bearingSupplyTier(y) || Math.abs(x.D - ringOD) - Math.abs(y.D - ringOD) || x.B - y.B)[0];
    const thin = fitB.slice().sort((x, y) => x.B - y.B || Math.abs(x.D - ringOD) - Math.abs(y.D - ringOD))[0];
    return { st, widths, bearings: [...new Set([bySupply, thin].filter(Boolean))] };
  }

  // 탐색 모드(토크 미지정)를 한계 DB에서 즉시 조회. 쓸 수 없으면 null (→ 실시간 계산으로 대체)
  function exploreFromLimitDB(baseDesign, rawSpec, env, V2, db) {
    const L = env.limitDB || root.PGDLimitDB;
    if (!L || L.schema !== 'pgd-limit-db/1' || L.stageDbAt !== db.generatedAt) return null;
    if (L.basis.grade !== V2.RULE.grade || baseDesign.loads?.KA !== L.basis.KA || baseDesign.req?.lifeH !== L.basis.lifeH || baseDesign.req?.rpm !== L.basis.rpm) return null;
    const t0 = Date.now();
    const OD = +rawSpec.OD, H = +rawSpec.H > 0 ? +rawSpec.H : 150, hollow = rawSpec.hollow;
    const wantRatio = +rawSpec.ratio > 0 ? +rawSpec.ratio : null;
    if (wantRatio && !L.ratios.some(x => Math.abs(x - wantRatio) < 1e-9)) return null;
    const rowsAll = loadRows(db);
    const brgByModel = new Map((env.bearings || root.PGDBearings?.crossRoller || []).map(b => [b.model, b]));
    const c = Object.fromEntries(L.cols.map((k, i) => [k, i]));
    const pts = [];
    for (const r of L.rows) {
      const ratio = L.ratios[r[c.ri]];
      if (wantRatio && Math.abs(ratio - wantRatio) > 1e-9) continue;
      if (r[c.OD] > OD + 0.05 || r[c.H] > H + 0.05) continue;
      const a = rowsAll[r[c.a]], b = r[c.b] >= 0 ? rowsAll[r[c.b]] : null;
      if (!RULE.mods.some(m => Math.abs(a.m - m) < 1e-9) || (b && !RULE.mods.some(m => Math.abs(b.m - m) < 1e-9))) continue;
      if (!rowOK(a, rawSpec) || (b && !rowOK(b, rawSpec))) continue;
      if (b && !ringOK(sameRing(a, b) ? 'shared' : 'sep', rawSpec.ring)) continue;
      const brg = brgByModel.get(L.bearings[r[c.brg]]);
      if (!brg) continue;
      if (hollow > 0 && (!hollowOK(a, hollow) || (b && !hollowOK(b, hollow)) || brg.d < hollow)) continue;
      pts.push({ ratio, cap: r[c.T], mass: r[c.massG] / 1000, OD: r[c.OD], H: r[c.H], a, b, bs: b ? [r[c.b1], r[c.b2]] : [r[c.b1]], brg });
    }
    pts.sort((x, y) => y.cap - x.cap);
    // 표시 중복 제거: 감속비·정격(0.1)·질량(g) 같은 점은 1개
    const sig = new Set(), all = [];
    for (const p of pts) { const k = [p.ratio, p.cap.toFixed(1), Math.round(p.mass * 1000)].join('|'); if (!sig.has(k)) { sig.add(k); all.push(p); } }
    const ratios = wantRatio ? [wantRatio] : L.ratios;
    const envelope = ratios.map(i => {
      const at = all.filter(p => Math.abs(p.ratio - i) < 1e-9);
      if (!at.length) return { ratio: i, ok: false };
      const best = at[0], lightest = at.slice().sort((x, y) => x.mass - y.mass)[0];
      return { ratio: i, ok: true, capMax: best.cap, massG: best.mass * 1000, OD: best.OD, H: best.H, stages: best.b ? 2 : 1, lightCap: lightest.cap, lightMassG: lightest.mass * 1000 };
    });
    const okEnv = envelope.filter(e => e.ok);
    const summary = okEnv.length ? { ratioMin: Math.min(...okEnv.map(e => e.ratio)), ratioMax: Math.max(...okEnv.map(e => e.ratio)), capMax: Math.max(...okEnv.map(e => e.capMax)),
      capMaxRatio: okEnv.slice().sort((x, y) => y.capMax - x.capMax)[0].ratio, OD, exact: true } : null;
    // 카드·목록에 쓸 점만 실제 설계로 다시 구성 (저장된 토크로 전 항목 재판정 — 표시값 재대입 관문)
    const build = p => {
      const st = p.b ? [p.a, p.b] : [p.a];
      const type = !p.b ? 'one' : (sameRing(p.a, p.b) ? 'shared' : 'sep');
      const v = limitEvalAt(baseDesign, st, type, p.bs, p.brg, p.cap, hollow, env, V2);
      if (!v || !v.ok || !v.fullyFeasible || v.cap < p.cap - 1e-6) return null;
      return { ...v, cap: p.cap, ratedCap: v.cap, ringOD: ringODof(v), explore: true, verifiedT: p.cap };
    };
    const recs = [], used = new Set();
    const tag = (r, roleId, title) => ({ ...r, roleId, role: title + ' (i=' + r.ratio.toFixed(1) + ')', marginPct: null, grade5: grade5Of(r, r.cap, env.E) });
    const take = (cands, roleId, title) => {
      for (const p of cands) { if (used.has(p)) continue; const v = build(p); if (v) { used.add(p); recs.push(tag(v, roleId, title)); return p; } }
      return null;
    };
    if (all.length) {
      const dens = p => p.cap / p.mass;
      const high = take(all, 'high', '탐색 · 가장 셈');
      const top = high ? high.cap : all[0].cap;
      take(all.filter(p => p.cap >= 0.3 * top).sort((x, y) => dens(y) - dens(x)), 'standard', '탐색 · 토크 밀도 최고');
      take(all.filter(p => p.cap >= 0.5 * top).sort((x, y) => x.mass - y.mass), 'light', '탐색 · 작고 가벼움');
      recs.sort((x, y) => ROLE_ORDER.indexOf(x.roleId) - ROLE_ORDER.indexOf(y.roleId));
    }
    // 목록: 감속비마다 최강 + 토크 밀도 좋은 순으로 최대 30개
    const extras = [];
    const pool = [...okEnv.map(e => all.find(p => Math.abs(p.ratio - e.ratio) < 1e-9)), ...all.slice().sort((x, y) => y.cap / y.mass - x.cap / x.mass)];
    for (const p of pool) {
      if (extras.length >= 30) break;
      if (!p || used.has(p)) continue;
      const v = build(p);
      used.add(p);
      if (v) extras.push({ ...v, extraOf: 'explore', role: '탐색 · i=' + v.ratio.toFixed(1) });
    }
    extras.sort((x, y) => y.cap - x.cap);
    return { engine: 'v3-explore-db', explore: true, envelope, summary, recommendations: recs, extras,
      missingRoles: recs.length ? [] : [{ roleId: 'standard', title: '탐색', reason: '목표 외경·길이 안에 들어가는 조합 없음 (출력 베어링 또는 기어 형상)' }],
      ms: Date.now() - t0, basis: { db: db.basis, ratios, limitDb: L.generatedAt } };
  }

  // 탐색 모드 (사용자 2026-11-29): 정격 토크·감속비를 비우고 목표 외경(필수)·길이만 넣으면
  // 그 외형 안에 들어가는 소형 감속기 조합을 감속비별로 넓게 찾아 '허용 정격'을 보여 준다.
  // 각 감속비마다 링 외경이 작은(가벼운) 짝 2개 + 큰(센) 짝 2개를 고르고, 치폭은 최소(10m)·최대(b=d썬, 길이 안) 두 가지로 정밀 계산.
  const EXPLORE_RATIOS = [9, 10, 12, 14, 16, 20, 25, 30, 36, 42, 49];
  async function explore(baseDesign, rawSpec, env, opt = {}) {
    const t0 = Date.now();
    const V2 = env.V2 || root.PGDRecommendV2;
    const db = env.stageDB || root.PGDStageDB;
    // 토크 미지정 탐색은 한계 DB에서 즉시 조회 (없거나 기준이 다르면 아래 실시간 계산)
    if (!(+rawSpec.Tmin > 0) && !opt.noLimitDB) { const viaDB = exploreFromLimitDB(baseDesign, rawSpec, env, V2, db); if (viaDB) return viaDB; }
    const rows = loadRows(db).filter(r => RULE.mods.some(m => Math.abs(r.m - m) < 1e-9) && rowOK(r, rawSpec));
    const OD = +rawSpec.OD, H = +rawSpec.H > 0 ? +rawSpec.H : 150;
    const ratios = +rawSpec.ratio > 0 ? [+rawSpec.ratio] : EXPLORE_RATIOS;
    const bearings = env.bearings || root.PGDBearings?.crossRoller || [];
    const progress = opt.onProgress || (() => {});
    const T0 = 0.5;                                              // 판정용 최소 토크 (허용 정격은 설계 고유값)
    const base = clone(baseDesign);
    Object.assign(base.req, { Trated: T0, Tpeak: 2 * T0, Temerg: 3 * T0, ext: { Fr: 4 * T0, Fa: 1.5 * T0, M: 0.5 * T0 } });
    const req = Object.assign(clone(base.req), { Dmax: OD, Lmax: H });
    const brgAll = bearings.filter(b => b.C0 > 0 && V2.bearingSupplyTier(b) <= 5 && b.D <= OD + 1e-9 && (!(rawSpec.hollow > 0) || b.d >= rawSpec.hollow))
      .map(b => ({ b, lim: V2.evaluateBearingLimits(b, req) })).filter(x => x.lim.extOk);
    const minBore = brgAll.length ? Math.min(...brgAll.map(x => x.b.d)) : Infinity;
    const fit = rows.filter(r => r.OD <= OD && hollowOK(r, rawSpec.hollow));
    const out = [];
    let k = 0;
    for (const i of ratios) {
      if (opt.signal?.aborted) throw opt.signal.reason || new Error('취소');
      const pairs = [];
      const idxF = stageIndex(fit);
      for (const a of fit) {
        if (ratioExact(a, null, i) && minBore + 1.2 <= ringDaOf(a) - 0.6) pairs.push({ a, b: null, type: 'one' });
        for (const b of partners(idxF, a, i)) {
          if (RULE.stage1LeStage2 && a.OD > b.OD + 0.05) continue;
          if (minBore + 1.2 > ringDaOf(b) - 0.6) continue;
          if (!ringOK(sameRing(a, b) ? 'shared' : 'sep', rawSpec.ring)) continue;
          pairs.push({ a, b, type: sameRing(a, b) ? 'shared' : 'sep' });
        }
      }
      const odOf = p => Math.max(p.a.OD, p.b ? p.b.OD : 0);
      pairs.sort((x, y) => odOf(x) - odOf(y) || (x.a.T0 + (x.b?.T0 || 0)) - (y.a.T0 + (y.b?.T0 || 0)));
      // 한계 찾기: 최대 치폭(b=d썬) 기준 DB 예상 용량이 큰 짝 4개 + 가벼운 쪽(링 외경 20·40% 지점) 2개
      const bMaxOf = r => RULE.bPerD1 * r.m * r.zs / Math.cos(r.beta * RAD);
      // 길이 추정(가정값): 전체 길이 ≈ (치폭 합 + 10·모듈 합) × 1.7 → 목표 길이에 들어가는 치폭까지만 용량으로 본다
      const fitWidths = p => {
        const st = p.b ? [p.a, p.b] : [p.a];
        const bMin = st.map(r => RULE.bPerMod * r.m), bMx = st.map(bMaxOf);
        const budget = H / 1.7 - RULE.bPerMod * st.reduce((x, r) => x + r.m, 0);
        const sMin = bMin.reduce((x, y) => x + y, 0), sMax = bMx.reduce((x, y) => x + y, 0);
        if (budget < sMin - 1e-9) return null;                      // 최소 치폭(10m)만으로도 길이 초과
        const fct = sMax > sMin ? Math.min(1, (budget - sMin) / (sMax - sMin)) : 0;
        return bMin.map((v, j) => v + (bMx[j] - v) * fct);
      };
      const estCap = p => {
        const w = fitWidths(p);
        if (!w) return 0;
        return p.b ? Math.min(p.a.T0 / p.a.b0 * w[0] * p.b.i, p.b.T0 / p.b.b0 * w[1]) : p.a.T0 / p.a.b0 * w[0];
      };
      for (let j = pairs.length - 1; j >= 0; j--) if (!fitWidths(pairs[j])) pairs.splice(j, 1);   // 길이에 못 들어가는 짝 제외
      const Tmin = +rawSpec.Tmin > 0 ? +rawSpec.Tmin : 0;
      let pick;
      if (Tmin) {
        // 토크 지정: 요구 토크를 낼 수 있는 짝 중 '작은 외경'부터 (작고 토크 밀도 높은 안을 찾는 것이 목적)
        pick = pairs.filter(p => estCap(p) >= Tmin * 1.05).slice(0, opt.exhaustive ? 16 : 7);
      } else {
        const strong = pairs.slice().sort((x, y) => estCap(y) - estCap(x)).slice(0, opt.exhaustive ? 12 : 4);
        const light2 = pairs.length ? (opt.exhaustive ? [0.2, 0.4] : [0.3]).map(q => pairs[Math.min(pairs.length - 1, Math.round(q * (pairs.length - 1)))]) : [];
        const spread = pairs.length ? (opt.exhaustive ? [0.5, 0.6, 0.7, 0.8, 0.9, 1] : [0.6, 0.8, 1]).map(q => pairs[Math.min(pairs.length - 1, Math.round(q * (pairs.length - 1)))]) : [];
        // DB의 최소 치폭 정격(정밀 계산값)이 큰 짝도 후보에 넣는다 — 추정 용량 순위만으로는 좋은 조합을 놓침 (2026-11-29)
        const capMin = p => p.b ? Math.min(p.a.T0 * p.b.i, p.b.T0) : p.a.T0;
        const strongMin = pairs.slice().sort((x, y) => capMin(y) - capMin(x)).slice(0, opt.exhaustive ? 16 : 8);
        pick = [...new Set([...strong, ...strongMin, ...spread, ...light2])];
      }
      for (const p of pick) {
        const st = p.b ? [p.a, p.b] : [p.a];
        const bMax = st.map(r => Math.floor(RULE.bPerD1 * r.m * r.zs / Math.cos(r.beta * RAD) * 2) / 2);
        const bMin = st.map(r => RULE.bPerMod * r.m);
        const ringDa = ringDaOf(st[st.length - 1]);
        const ringOD = Math.max(...st.map(r => r.OD));
        const brgFit = bearingOrder('standard', brgAll.filter(x => x.b.d + 1.2 <= ringDa - 0.6), ringOD, V2, 0, OD, OD);
        // 수급 순위 상위 2개 + 폭이 가장 얇은 것 1개 (목표 길이가 짧을 때 대비)
        const thin = brgFit.slice().sort((x, y) => x.b.B - y.b.B || Math.abs(x.b.D - ringOD) - Math.abs(y.b.D - ringOD))[0];
        const brgs = [...new Set([...brgFit.slice(0, 2), thin].filter(Boolean))];
        const evalAt = bs => {
          let row = null;
          for (const brg of brgs) {                                   // 장착(2-8) 실패 시 다음 베어링
            const cand = { beta: p.a.beta, type: p.type, bearing: brg.b, lim: brg.lim,
              stages: st.map(r => ({ m: r.m, s: r.zs, p: r.zp, R: r.zr, n: r.n, beta: r.beta, ratio: r.i, profile: { xs: r.xs, xp: r.xp, xr: r.xr } })) };
            const espec = { ratio: i, OD, H, hollow: rawSpec.hollow };
            const D = V2.buildDesign(base, espec, cand, bs, { grade: V2.RULE.grade }, env.E);
            row = V2.evaluateDesign(D, espec, cand, bs, { grade: V2.RULE.grade }, env);
            if (!row.ok || row.fullyFeasible || !(row.fails || []).some(x => /^(mount|brg|env:OD|env:H)/.test(x.key))) break;   // 길이 초과면 더 얇은 베어링으로
          }
          progress({ phase: 'eval', pct: Math.min(100, Math.round(++k / (ratios.length * 27) * 100)) });
          return row;
        };
        const sum = a => a.reduce((x, y) => x + y, 0);
        const clampB = bs => bs.map((v, j) => Math.min(bMax[j], Math.max(bMin[j], Math.round(v * 2) / 2)));
        const good = row => row && row.ok && row.fullyFeasible && row.cap > T0 && Math.max(ringODof(row), row.OD) <= OD + 0.05 && row.H <= H + 0.05;
        const keep = row => out.push({ ...row, ringOD: ringODof(row), screen: p, explore: true });
        if (Tmin) {
          // 요구 토크를 내는 최소 치폭을 찾는다 (최소 치폭 → 부족하면 비율로 키움, 최대 3회)
          let bs = bMin.slice(), row = evalAt(bs);
          for (let it = 0; it < 3 && row && row.ok && Number.isFinite(row.cap) && row.cap > 0 && row.cap < Tmin * 1.03; it++) {
            const nb = clampB(bs.map(v => v * Math.min(2, Tmin * 1.08 / row.cap)));
            if (nb.every((v, j) => v === bs[j])) break;
            bs = nb; row = evalAt(bs);
          }
          if (good(row) && row.cap >= Tmin) keep(row);
        } else {
          // 외경 안 한계: 최소 치폭 1개 + 목표 길이에 들어가는 가장 큰 치폭 1개 (길이를 넘으면 줄여서 맞춤)
          const rMin = evalAt(bMin);
          if (good(rMin)) keep(rMin);
          let bs = bMax.slice(), row = evalAt(bs);
          for (let it = 0; it < 4 && row && row.ok && row.H > H + 0.05; it++) {
            // 길이 초과분만큼 치폭을 줄인다 (2단 캐리어 두께 = b + 10m 이라 치폭 1 mm ≈ 길이 1.6 mm, 가정)
            const extra = sum(bs) - sum(bMin);
            if (extra <= 0) break;
            const cut = (row.H - H) / 1.6 + 0.5;
            const fct = Math.max(0, (extra - cut) / extra);
            const nb = clampB(bs.map((v, j) => bMin[j] + (v - bMin[j]) * fct));
            if (nb.every((v, j) => v === bs[j])) break;
            bs = nb; row = evalAt(bs);
          }
          if (good(row) && bs.some((v, j) => v !== bMin[j])) keep(row);
        }
      }
    }
    // 같은 잇수·치폭 중복 제거 → 대표 3장(가장 가벼움 / 중간 / 가장 셈) + 나머지 목록 (허용 정격 큰 순)
    const seen = new Set(), all0 = [];
    for (const r of out.sort((x, y) => y.cap - x.cap)) { const key = r.gearKey + '|' + r.bs.join('/'); if (!seen.has(key)) { seen.add(key); all0.push(r); } }
    // 표시 허용 정격을 그 토크에서 재검증 (외부 리뷰 #1, 2026-11-29): 피크 2T·비상 3T·외력 T 비례로 전 항목 판정,
    // 미달이면 실패 항목 비율만큼 T를 줄여 재판정(최대 4회). 통과한 최대 T = 검증 허용 정격. 통과 못하면 제외.
    const verifyAt = (r, T) => {
      const b2 = clone(base);
      Object.assign(b2.req, { Trated: T, Tpeak: 2 * T, Temerg: 3 * T, ext: { Fr: 4 * T, Fa: 1.5 * T, M: 0.5 * T } });
      const espec = { ratio: r.ratio, OD, H, hollow: rawSpec.hollow };
      // 출력 베어링 한계도 그 토크·외력으로 다시 계산 (R-T36: T0 값 재사용 시 fs·L10 미검증)
      const cand = { ...r.cand, lim: V2.evaluateBearingLimits(r.cand.bearing, Object.assign(clone(b2.req), { Dmax: OD, Lmax: H })) };
      const D = V2.buildDesign(b2, espec, cand, r.bs, { grade: V2.RULE.grade }, env.E);
      return V2.evaluateDesign(D, espec, cand, r.bs, { grade: V2.RULE.grade }, env);
    };
    const all = [];
    // 재검증 대상: 감속비마다 용량 상위 3개 + 가장 가벼운 1개 (모든 감속비가 표에 남도록), 전체 상한 RULE.exploreVerifyMax
    const byRatio = new Map();
    for (const r of all0) { const k = r.ratio.toFixed(3); if (!byRatio.has(k)) byRatio.set(k, []); byRatio.get(k).push(r); }
    const toVerify = [];
    for (const list of byRatio.values()) {
      const lightest = list.slice().sort((x, y) => x.mass - y.mass)[0];
      for (const r of [...new Set([...list.slice(0, +rawSpec.Tmin > 0 ? 6 : 5), lightest])]) toVerify.push(r);
    }
    toVerify.sort((x, y) => y.cap - x.cap);
    for (const r of toVerify.slice(0, RULE.exploreVerifyMax)) {
      if (opt.signal?.aborted) throw opt.signal.reason || new Error('취소');
      let T = r.cap, lo = 0, hit = null;
      if (+rawSpec.Tmin > 0) {                                  // 토크 지정: 요구 토크·그에 비례한 외력으로 전 항목 판정
        const v = verifyAt(r, +rawSpec.Tmin);
        if (v.ok && v.fullyFeasible && v.cap >= +rawSpec.Tmin - 1e-6) all.push({ ...v, ringOD: ringODof(v), screen: r.screen, explore: true, verifiedT: +rawSpec.Tmin });
        continue;
      }
      for (let it = 0; it < 6 && T > T0; it++) {
        const v = verifyAt(r, T);
        if (v.ok && v.fullyFeasible && v.cap >= T - 1e-6) { hit = { v, T }; break; }
        const ratios2 = (v.fails || []).filter(x => x.bound === 'min' && x.need > 0 && Number.isFinite(x.have)).map(x => {
          const q = Math.max(0.05, x.have / x.need);
          return /수명|L10/.test(x.label || '') ? Math.pow(q, 0.3) : q;          // 수명은 토크에 대해 비선형(지수 근사)
        });
        const fct = ratios2.length ? Math.min(0.97, Math.min(...ratios2) * 0.98) : 0.8;
        T = Math.max(lo, T * fct);
      }
      if (!hit) continue;
      all.push({ ...hit.v, cap: hit.T, ratedCap: hit.v.cap, ringOD: ringODof(hit.v), screen: r.screen, explore: true, verifiedT: hit.T });
    }
    all.sort((x, y) => y.cap - x.cap);
    // 표시 중복 제거 (외부 리뷰): 감속비·검증 허용 정격(0.1)·질량(g)이 같은 조합은 1개만
    { const sig = new Set(); for (let j = all.length - 1; j >= 0; j--) { const r = all[j]; const k = [r.ratio.toFixed(2), r.cap.toFixed(1), Math.round(r.mass * 1000)].join('|'); if (sig.has(k)) all.splice(j, 1); else sig.add(k); } }
    const tag = (r, roleId, title) => ({ ...r, roleId, role: title + ' (i=' + r.ratio.toFixed(1) + ')', marginPct: null, grade5: grade5Of(r, r.cap, env.E) });
    const recs = [];
    if (all.length && +rawSpec.Tmin > 0) {
      // 토크 지정: 요구 토크를 내는 안 중 가장 가벼움 / 가장 작은 외경 / 가장 짧음 (서로 다른 안)
      const odT = r => Math.max(r.ringOD, r.OD);
      const light = all.slice().sort((x, y) => x.mass - y.mass)[0];
      const small = all.filter(r => r !== light).sort((x, y) => odT(x) - odT(y) || x.mass - y.mass)[0];
      const short = all.filter(r => r !== light && r !== small).sort((x, y) => x.H - y.H || x.mass - y.mass)[0];
      recs.push(...[small && tag(small, 'standard', '탐색 · 가장 작은 외경'), tag(light, 'light', '탐색 · 가장 가벼움'), short && tag(short, 'high', '탐색 · 가장 짧음')].filter(Boolean));
    } else if (all.length) {
      // 토크 미지정: 목적은 '작고 토크 밀도 높은 감속기' → 가장 셈 / 토크 밀도(N·m/kg) 최고 / 그 사이의 작은 안
      // (최강의 30% 미만인 약한 안은 카드에서 제외 — 가볍기만 하고 쓸모없는 안 방지)
      const high = all[0];
      const useful = all.filter(r => r.cap >= 0.3 * high.cap);
      const dens = r => r.cap / r.mass;
      const dense = useful.filter(r => r !== high).sort((x, y) => dens(y) - dens(x))[0];
      const small = useful.filter(r => r !== high && r !== dense && r.cap >= 0.5 * high.cap).sort((x, y) => x.mass - y.mass)[0];
      recs.push(...[dense && tag(dense, 'standard', '탐색 · 토크 밀도 최고'), small && tag(small, 'light', '탐색 · 작고 가벼움'), tag(high, 'high', '탐색 · 가장 셈')].filter(Boolean));
    }
    const used = new Set(recs.map(r => r.gearKey + '|' + r.bs.join('/')));
    const extras = all.filter(r => !used.has(r.gearKey + '|' + r.bs.join('/'))).slice(0, 30)
      .map(r => ({ ...r, extraOf: 'explore', role: '탐색 · i=' + r.ratio.toFixed(1) }));
    // 직경 안 한계 (사용자 2026-11-29): 감속비별 최대 허용 정격 + 그때 질량·외형, 가능 감속비 범위
    const envelope = ratios.map(i => {
      const at = all.filter(r => Math.abs(r.ratio - i) / i <= RULE.ratioTol + 1e-9);
      if (!at.length) return { ratio: i, ok: false };
      const best = at[0], lightest = at.slice().sort((x, y) => x.mass - y.mass)[0];
      return { ratio: i, ok: true, capMax: best.cap, massG: best.mass * 1000, OD: Math.max(best.ringOD, best.OD), H: best.H, stages: best.stages.length, lightCap: lightest.cap, lightMassG: lightest.mass * 1000 };
    });
    const okEnv = envelope.filter(e => e.ok);
    const summary = okEnv.length ? { ratioMin: Math.min(...okEnv.map(e => e.ratio)), ratioMax: Math.max(...okEnv.map(e => e.ratio)), capMax: Math.max(...okEnv.map(e => e.capMax)),
      capMaxRatio: okEnv.slice().sort((x, y) => y.capMax - x.capMax)[0].ratio, OD } : null;
    return { engine: 'v3-explore', explore: true, envelope, summary, recommendations: recs, extras,
      missingRoles: recs.length ? [] : [{ roleId: 'standard', title: '탐색', reason: '목표 외경·길이 안에 들어가는 조합 없음 (출력 베어링 또는 기어 형상)' }],
      ms: Date.now() - t0, basis: { db: db.basis, ratios } };
  }

  const api = { ROLES, RULE, loadRows, screen, sizeWidths, hollowOK, run, explore, LIMIT_RATIOS, limitPairs, limitVariants, limitPoint, limitEvalAt };
  if (typeof module !== 'undefined') module.exports = api; else root.PGDRecommendV3 = api;
})(typeof self !== 'undefined' ? self : this);
