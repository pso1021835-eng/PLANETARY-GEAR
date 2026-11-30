/* D009 추천 알고리즘 v2 코어 (globalThis.PGDRecommendV2)
   기준: discussions/D009-추천알고리즘-사양/00-사용자사양.md (28단계 + R-T3 4건)
         AGV-사양서-v1.md (v1.2) · 100-결정.md (Q1-A, Q2-A, Q3-A, Q4-C, Q5-A, Q6-A).
   원칙: engine.js 비변경(compat_test 0-diff 유지), 무난수·전순서 top-K 결정성, 청크 AbortSignal 취소,
         모든 기준값 출처 또는 가정값 명시. */
(function (root) {
  'use strict';

  const RAD = Math.PI / 180;
  const PI = Math.PI;
  const clone = o => JSON.parse(JSON.stringify(o));
  const r05 = v => Math.round(v * 2) / 2;
  const f05 = v => Math.floor(v * 2) / 2;
  const q4 = v => Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : v;
  const compareQuantized = (a, b, scale) => {
    const qa = Math.round(a * scale), qb = Math.round(b * scale);
    return qa < qb ? -1 : qa > qb ? 1 : 0;
  };
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  const STEEL_RHO = 7850; // kg/m^3, 일반 합금강 밀도 (표준 물성)

  const VERIFIED_BEARING_STATUS = new Set(['IKO 공식 확인', 'THK 공식 확인']);

  const RULE = {
    mods: [0.4, 0.6, 0.8, 1.0],              // 사용자 2026-11-29: 자동 탐색 모듈 0.4·0.6·0.8·1.0 (0.5·0.7 제외)
    modTiers: [[0.4, 0.6], [0.8, 1.0]],      // 1순위 {0.4,0.6} → 2순위 {0.8,1.0} (사용자 2026-11-29: 0.8·1.0 복귀)
    betas: [0, 12],                          // 스퍼 0° + 헬리컬 12° 교차 탐색 (사양 9)
    grade: 6,                                // 사용자 2026-11-28: 기본 ISO 6급 (5급은 추천안별 향상 포인트로만 표기)
    autoGrade5: false,                       // 6급 미달 시 5급 자동 대체 금지 (5급 효과는 row.grade5로 별도 제시)                                // 사용자 확정(2026-11-28): 자동제원계산 전체 ISO 5급 기준 탐색
    planetPrimary: [3],                      // 유성 3개 최우선 (사양 13)
    planetExtended: [4, 5, 6],               // 토크·3안 부족 시 확장 (사양 14)
    stageRatio: [3, 10],                     // 단 감속비 범위 (AD-2)
    minRingTeeth: 36,                        // 탐색 가정값
    maxRingTeeth: 130,                       // T26c 사용자 확정: 1·2단 링기어 잇수 상한 Zr ≤ 130
    minGearTeeth: 12,                        // 탐색 가정값
    ringTeethBand: 2,                        // 구 AD-2 롤러 피치원 하한 밴드 (ringPitchBandOnly=true일 때만 강제)
    ringPitchBandOnly: false,                // PG-IMP-2 ⑤: v3 통일 — 물리 간섭만 차단, 피치원 근접도는 순위
    adjMargin: 2.5,                          // KHK 무전위 P+2 + 0.5m 탐색 가정값
    bMin: 3,                                 // 최소 치폭 mm (AD-2)
    bMinPerMod: 10,                          // T29 사용자 규칙: 각 단 치폭 b ≥ 10·m
    bPerD1: 1.0,                             // b/d1 ≤ 1.0 (AD-2 설계 상한)
    sunRimFactor: 1.25,                      // ISO 6336-3 sR/ht ≥ 1.2 (YB=1) + 0.05 여유 가정값
    shiftLimit: 0.5,                         // 전위계수 ±0.5 탐색 가정값
    maxBalanceIters: 2,                      // 치폭 밸런스 최대 반복 (탐색 가정값)
    maxReworkIters: 6,                       // 재검토 최대 반복 (탐색 가정값)
    improveThreshold: 0.01,                  // 1% 이상 개선 시 채택 (탐색 가정값)
    whatIfWidthDelta: 2,                     // What-if 치폭 +2 mm (탐색 가정값)
    vt1Max: 10,                              // 1단 피치선속도 권장 상한 m/s (가정값)
    overRatio: 1.5,                          // 오버(과설계) 기준 배수 (가정값)
    s0Default: 1.0,                          // 베어링 정적 안전계수 기본값 (가정값; 충격 시 1.5~2.0)
    balanceMinRatio: 0.85,                   // 1·2단 강도 밸런스 목표비 (가정값)
    topMin: 3,                               // 최소 추천안 수 (사양 23)
    topDefault: 5,                           // 기본 추천안 수
    groupKeep: 3,                            // 그룹별 전순서 top-K 유지 상한
    chunkSize: 2000,                         // shortlist 비동기 청크 크기
    maxBearings: 2,                          // 장착 불가 시 재탐색할 서로 다른 치수(d×D×B) 베어링 후보 상한
    src: {
      ikoEq: 'IKO CAT-57166 식(5)-(6) · THK 515-1E B18-8 공통 정등가식 P0 = Fr + 2000·M/dp + 0.44·Fa (knowledge/planetary/cross-roller-stiffness.md 검증)',
      torqueProxy: 'D009 100-결정 Q1-A: 베어링 기울임 모멘트 M0를 감속기 한계토크 대용 지표(근사 정책)로 사용, 외력은 ISO 76/281 별도 검증',
      sfsh: 'ISO 6336:2019 (KISSsoft 방식) · 정격 SH≥1.0/SF≥1.4 · 피크·비상 SH≥1.0/SF≥1.2 (SF-1 사용자 합의 기준)',
      rim: 'ISO 6336-3 림 계수 YB=1 경계 sR/ht ≥ 1.2 (여유 1.25·ht 가정값)',
      q15: '사용자 확정(2026-11-28): 자동제원계산 전체 ISO 5급 기준 탐색 (호브+이온질화 5~6급, m≥0.4, 침탄 연삭은 m>0.4 외치만, 링 연삭 불가)',
      modPriority: 'D009 사용자 모듈 우선순위: 1순위 {0.4, 0.6} → 2순위 {0.5, 0.8} → 3순위 {0.7, 1.0}',
    },
  };

  function moduleTier(m) {
    for (let i = 0; i < RULE.modTiers.length; i++) {
      if (RULE.modTiers[i].some(v => Math.abs(v - m) < 1e-9)) return i + 1;
    }
    return RULE.modTiers.length + 1;
  }
  function designModTier(stages) {
    return stages?.length ? Math.max(...stages.map(s => moduleTier(s.m))) : RULE.modTiers.length + 1;
  }
  function modTierLabel(tier) {
    return tier >= 1 && tier <= RULE.modTiers.length ? `모듈 ${tier}순위` : '사용자 지정 모듈';
  }
  function buildModTierStages(mods) {
    const uniq = [...new Set((mods || []).filter(m => m > 0))].sort((a, b) => a - b);
    const stages = [];
    const acc = [];
    for (let t = 1; t <= RULE.modTiers.length + 1; t++) {
      const added = uniq.filter(m => moduleTier(m) === t);
      if (added.length) {
        acc.push(...added);
        stages.push({ tier: t, mods: acc.slice().sort((a, b) => a - b) });
      }
    }
    return stages.length ? stages : [{ tier: 1, mods: uniq }];
  }

  // ---- 직렬화: Infinity 원인별 명시 상태 (R-T7 재검토 반영)
  function serializeMetric(v, kind) {
    if (Number.isFinite(v)) return q4(v);
    if (v === Infinity) {
      if (kind === 'load_zero') return { status: 'unloaded', value: null };
      if (kind === 'endurance') return { status: 'endurance_inf', value: null };
      return { status: 'unbounded', value: null };
    }
    return { status: 'invalid', value: null };
  }

  function isVerifiedBearing(b) {
    return !!(b && VERIFIED_BEARING_STATUS.has(b.status));
  }

  const dpOf = b => b.dp ?? (b.d + b.D) / 2;
  const bearingId = b => `${b.maker || ''}:${b.model || ''}`;
  const bearingName = b => `${b.maker || ''} ${b.model || ''}`.trim();

  // T26 출력 베어링 수급 우선순위 (D009 100-결정):
  // 1: THK RA → 2: THK RAU → 3: IKO CRBS…8 → 4: IKO CRBS…V → 5: IKO CRBT → 6: 그 외 (수급 확인 필요)
  function bearingSupplyTier(b) {
    if (!b) return 6;
    const maker = String(b.maker || '').toUpperCase();
    const series = String(b.series || '').toUpperCase();
    const model = String(b.model || '').toUpperCase();
    if (maker === 'THK' && (series === 'RA' || /^RA\d/.test(model))) return 1;
    if (maker === 'THK' && (series === 'RAU' || /^RAU\d/.test(model))) return 2;
    if (maker === 'IKO' && /^CRBS\d*8$/.test(model)) return 3;
    if (maker === 'IKO' && (/^CRBS.*V$/.test(model) || (series.startsWith('CRBS') && series.includes('V')))) return 4;
    if (maker === 'IKO' && (series === 'CRBT' || /^CRBT\d/.test(model))) return 5;
    return 6;
  }
  function bearingSupplyLabel(tier) {
    return tier >= 1 && tier <= 5 ? `베어링 ${tier}순위` : '목록 외 (수동)';
  }
  // T26c 경량안 전용 베어링 수급 우선순위: 1: THK RAU → 2: IKO CRBT → 3: THK RA → 4: IKO CRBS…8 → 5: IKO CRBS…V → 6: 그 외
  function bearingLightSupplyTier(b) {
    const t = bearingSupplyTier(b);
    return ({ 2: 1, 5: 2, 1: 3, 3: 4, 4: 5 }[t]) || 6;
  }

  function autoBearingFits(b, spec) {
    return b.C0 > 0 && bearingSupplyTier(b) <= 5 &&
      (!(spec.hollow > 0) || b.d >= spec.hollow - 1e-9) &&
      (!(spec.OD > 0) || b.D < spec.OD - 1e-9) &&
      (!(spec.H > 0) || b.B <= Math.max(6, 0.35 * spec.H) + 1e-9);
  }

  // ---- Stage 1-A: 베어링 치수·강성 산출 (단계 2 · Q4-C)
  function estimateRollerGeom(b) {
    const dp = dpOf(b);
    const sec = Math.max(1, (b.D - b.d) / 2);
    const Dw = Math.max(0.5, r05(Math.min(sec * 0.3, b.B * 0.7)));
    const Lw = +(Dw * 0.9).toFixed(2);
    const Z = Math.max(8, Math.floor(PI * dp / (Dw * 1.15)));
    return { dp, Dw, Lw, Z };
  }

  function bearingStiffness(b, E) {
    const rg = estimateRollerGeom(b);
    const chartNote = Number.isFinite(b.kmChart) && b.kmChart > 0 ? {
      Km: q4(b.kmChart),
      method: b.kmMeta?.method || 'chart-secant',
      clearance: b.kmMeta?.clearance ?? 0,
      source: b.kmMeta?.source || 'THK 515-1E A18-19 Fig. 4–5 도표 판독 (베어링 단품, 방사 클리어런스 0, 할선, 비보증)',
    } : null;
    if (Number.isFinite(b.Km) && b.Km > 0) {
      return {
        status: 'ok', method: 'catalog',
        Kr: Number.isFinite(b.Kr) ? q4(b.Kr) : null,
        Ka: Number.isFinite(b.Ka) ? q4(b.Ka) : null,
        Km: q4(b.Km), KmTangent: null, chartReading: chartNote,
        conditions: { loadPoint: 'center', preloadUm: 0, contactAngleDeg: 45, material: 'steel/steel (catalog)' },
        units: { Kr: 'N/µm', Ka: 'N/µm', Km: 'N·m/arcmin' },
        source: b.source || '제조사 카탈로그',
      };
    }
    if (!E || typeof E.rollerModel !== 'function') {
      return { status: chartNote ? 'chart_only' : 'unconverged', method: chartNote ? 'chart-secant' : 'rollerModel', Kr: null, Ka: null, Km: chartNote ? chartNote.Km : null, KmTangent: null, chartReading: chartNote, source: chartNote ? chartNote.source : 'rollerModel 미제공' };
    }
    const baseOb = { dp: rg.dp, Dw: rg.Dw, Lw: rg.Lw, Z: rg.Z, preload: 0 };
    const probeD = (Fr, Fa, M) => ({ outBearing: baseOb, req: { ext: { Fr, Fa, M } } });
    const fProbe = Math.max(50, 0.05 * (b.C0 || 1000));
    const m0 = (b.C0 || 1000) * rg.dp / 2000;
    const mProbe = Math.max(2, 0.05 * m0);
    let rRad, rAx, rMom, rMom2;
    try {
      rRad = E.rollerModel(probeD(fProbe, 0, 0), 1);
      rAx = E.rollerModel(probeD(0, fProbe, 0), 1);
      rMom = E.rollerModel(probeD(0, 0, mProbe), 1);
      rMom2 = E.rollerModel(probeD(0, 0, mProbe * 1.05), 1);
    } catch (e) {
      return { status: 'unconverged', method: 'rollerModel', Kr: null, Ka: null, Km: null, KmTangent: null, chartReading: chartNote, error: e.message };
    }
    const okNum = x => Number.isFinite(x) && x > 1e-9;
    const Kr = okNum(rRad?.dr) ? fProbe / rRad.dr : null;
    const Ka = okNum(rAx?.da) ? fProbe / rAx.da : null;
    const Km = okNum(rMom?.tiltArcmin) ? mProbe / rMom.tiltArcmin : null;
    const dTilt = (rMom2?.tiltArcmin ?? NaN) - (rMom?.tiltArcmin ?? NaN);
    const KmTangent = okNum(dTilt) ? (mProbe * 0.05) / dTilt : null;
    if (Kr == null || Ka == null || Km == null) {
      return { status: 'unconverged', method: 'rollerModel-secant', Kr, Ka, Km, KmTangent, chartReading: chartNote, source: 'Palmgren 선접촉 수렴 실패' };
    }
    return {
      status: 'ok', method: chartNote ? 'chart-secant+rollerModel' : 'rollerModel-secant',
      Kr: q4(Kr), Ka: q4(Ka), Km: chartNote ? chartNote.Km : q4(Km), KmModel: q4(Km), KmTangent: KmTangent != null ? q4(KmTangent) : null,
      chartReading: chartNote,
      conditions: {
        loadPoint: 'center', preloadUm: 0, contactAngleDeg: 45,
        material: 'steel/steel (E=206 GPa, ν=0.3)',
        rollerEst: { Dw: rg.Dw, Lw: rg.Lw, Z: rg.Z },
      },
      units: { Kr: 'N/µm', Ka: 'N/µm', Km: 'N·m/arcmin' },
      source: chartNote
        ? `${chartNote.source} · Kr/Ka·KmModel은 Palmgren 선접촉 모델(프리로드 0 µm·롤러 치수 가정값)`
        : 'Palmgren 선접촉 모델(engine.js rollerModel · 프리로드 0 µm 및 롤러 치수 가정값; 공식 Km 미공개 계열)',
    };
  }

  // ---- Stage 1-B: 토크 기준 B (정격=의뢰, 피크=2×, 비상=3×, 전문가 지정값 우선) + 출력 베어링 외력 정격 fs≥3 AND 비상 fs≥1 + L10 + M0 참고
  function evaluateBearingLimits(b, req) {
    const dp = dpOf(b);
    const s0Req = Math.max(3, req.s0 > 0 ? req.s0 : 3); // 토크 기준 B: 공칭 정격 외력 정적 안전율 fs = C0/P0 ≥ 3 기본
    const s0EmergReq = 1.0; // 비상(×3) 외력 정적 안전율 fs ≥ 1.0 필수
    // M0: 카탈로그 정정격 역산 기울임 모멘트 (참고·점검 표시 전용, 토크 상한 강제 안 함)
    const M0 = b.C0 * dp / 2000;
    const reqTr = req.Trated > 0 ? req.Trated : 0;
    const reqTp = req.Tpeak > 0 ? req.Tpeak : +(reqTr * 2).toFixed(2);
    const reqTe = req.Temerg > 0 ? req.Temerg : +(reqTr * 3).toFixed(2);
    const ke = reqTr > 0 && reqTe > 0 ? Math.abs(reqTe / reqTr) : 3;
    const T_rated = reqTr;
    const T_peak = reqTp;
    const T_emerg = reqTe;
    const T_lim = M0;

    // 외부 하중 하중경로 검증 (정격 P0 = Fr + 2M/dp + 0.44Fa → fs≥3, 비상 P0·ke → fs≥1, ISO 281 수명 L10)
    const ext = req.ext || { Fr: 0, Fa: 0, M: 0 };
    const hasExt = (ext.Fr > 0) || (ext.Fa > 0) || (ext.M > 0);
    let P0Ext = 0, s0Ext = Infinity, s0Emerg = Infinity, L10hExt = Infinity;
    if (hasExt) {
      P0Ext = ext.Fr + 2000 * ext.M / dp + 0.44 * ext.Fa;
      s0Ext = P0Ext > 0 ? b.C0 / P0Ext : Infinity;
      s0Emerg = P0Ext > 0 ? b.C0 / (P0Ext * ke) : Infinity;
      const Fre = ext.Fr + 2000 * ext.M / dp;
      const P = (ext.Fa / Math.max(Fre, 1e-9) <= 1.5) ? (Fre + 0.45 * ext.Fa) : 0.67 * (Fre + ext.Fa);
      const nOut = (req.rpm > 0 && req.ratio > 0) ? (req.rpm / req.ratio) : 0;
      L10hExt = (P > 0 && nOut > 0) ? ((b.C / P) ** (10 / 3) * 1e6 / (nOut * 60)) : Infinity;
    }
    const extOk = (!hasExt) || (s0Ext >= s0Req && s0Emerg >= s0EmergReq && (!(req.lifeH > 0) || L10hExt >= req.lifeH));
    // 토크 기준 B: 출력 베어링 충족 판정은 정격 fs≥3 AND 비상 fs≥1 + L10 기준 (M0는 점검 표시)
    const meetsReqTorque = extOk;
    const formulaSource = b.maker === 'IKO'
      ? 'IKO CAT-57166 식(5)-(6) 정등가식 (토크 기준 B: 정격 fs≥3 AND 비상 fs≥1 + L10, M0 점검)'
      : 'THK 515-1E B18-8 정등가식 (토크 기준 B: 정격 fs≥3 AND 비상 fs≥1 + L10, M0 점검)';

    return {
      dp, r_pw: dp / 2, s0Req, s0EmergReq, M0, T_lim, T_rated, T_peak, T_emerg,
      hasExt, P0Ext, s0Ext, s0Emerg, L10hExt, extOk, meetsReqTorque,
      requestTarget: { Trated: reqTr, Tpeak: reqTp, Temerg: reqTe },
      requestDelta: {
        TratedDiff: reqTr > 0 ? M0 - reqTr : null,
        TpeakDiff: reqTp > 0 ? M0 - reqTp : null,
        TemergDiff: reqTe > 0 ? M0 - reqTe : null,
      },
      formulaSource,
    };
  }

  // ---- Stage 1-C: 베어링 후보 목록 필터 (T26 수급 우선순위 1~6 + 규칙 C: 상위 순위 시리즈 내 경량=최소·표준=중간·고토크=최대)
  function selectBearingCandidates(req, opt, bearings) {
    const list = bearings || (root.PGDBearings && root.PGDBearings.crossRoller) || [];
    if (!list.length) return [];
    const Dmax = opt.OD > 0 ? opt.OD : (req.Dmax > 0 ? req.Dmax : Infinity);
    const Hmax = opt.H > 0 ? opt.H : (req.Lmax > 0 ? req.Lmax : Infinity);

    if (opt.bearing) {
      const target = String(opt.bearing).trim().toUpperCase().replace(/\s+/g, ' ');
      const exact = list.find(b => bearingName(b).toUpperCase() === target || String(b.model).toUpperCase() === target);
      if (exact && opt.lockBearing) {
        const st = bearingSupplyTier(exact);
        return [{ b: exact, lim: evaluateBearingLimits(exact, req), supplyTier: st, supplyLabel: bearingSupplyLabel(st), sizeRole: 'locked' }];
      }
    }

    // T26 사용자 확정: ① 베어링 외경 D < 최대 외경 (엄격 미만) ② 목록 외 시리즈(6순위) 자동 탐색 후보 완전 제외 (DB 보존·전문가 수동 지정만 허용)
    const all = list.filter(b => autoBearingFits(b, { ...opt, OD: Dmax, H: Hmax })).map(b => {
      const supplyTier = bearingSupplyTier(b);
      const lightSupplyTier = bearingLightSupplyTier(b);
      return { b, lim: evaluateBearingLimits(b, req), ver: isVerifiedBearing(b), supplyTier, lightSupplyTier, supplyLabel: bearingSupplyLabel(supplyTier) };
    });
    if (!all.length) return [];

    // 외력·수명 충족 후보만 유지한 뒤, 동일 물리 치수(d×D×B)는 상위 수급 순위(작은 supplyTier) 1종으로 대표 압축
    const byDim = new Map(), lightByDim = new Map();
    for (const item of all) {
      if (!item.lim.extOk) continue;
      const dk = `${item.b.d}x${item.b.D}x${item.b.B}`;
      const prev = byDim.get(dk);
      const better = !prev
        || (item.supplyTier !== prev.supplyTier ? item.supplyTier < prev.supplyTier
          : ((Number(item.ver) - Number(prev.ver)) || (item.b.C0 - prev.b.C0) || prev.b.model.localeCompare(item.b.model)) > 0);
      if (better) byDim.set(dk, item);
      const prevLight = lightByDim.get(dk);
      if (!prevLight || (item.lightSupplyTier - prevLight.lightSupplyTier || Number(prevLight.ver) - Number(item.ver) ||
        prevLight.b.C0 - item.b.C0 || bearingId(item.b).localeCompare(bearingId(prevLight.b))) < 0) {
        lightByDim.set(dk, item);
      }
    }
    const qualifying = [...byDim.values()];
    if (!qualifying.length) return [];

    const picked = [], seenId = new Set();
    const pushUniq = item => {
      if (!item) return;
      const id = bearingId(item.b);
      if (seenId.has(id)) return;
      seenId.add(id);
      picked.push(item);
    };
    // 명시적 선호 베어링이 있으면 맨 앞
    if (opt.bearing) {
      const t = String(opt.bearing).trim().toUpperCase().replace(/\s+/g, ' ');
      const pref = qualifying.find(x => bearingName(x.b).toUpperCase() === t || String(x.b.model).toUpperCase() === t);
      if (pref) pushUniq({ ...pref, sizeRole: 'standard' });
    }
    // 수급 우선순위 1→2→3→4→5 순서대로 각 순위 안에서 규칙 C (최소·중간·최대 외경) 적용
    for (let tier = 1; tier <= 5; tier++) {
      const tierList = qualifying.filter(x => x.supplyTier === tier).sort((x, y) => {
        const xSlim = (x.b.d / x.lim.dp) >= 0.78, ySlim = (y.b.d / y.lim.dp) >= 0.78;
        return (x.b.D - y.b.D) || (Number(ySlim) - Number(xSlim)) || (x.b.B - y.b.B) || (y.b.C0 - x.b.C0) || bearingId(x.b).localeCompare(bearingId(y.b));
      });
      if (!tierList.length) continue;
      const byOD = [];
      const seenOD = new Set();
      for (const q of tierList) {
        if (seenOD.has(q.b.D)) continue;
        seenOD.add(q.b.D);
        byOD.push(q);
      }
      const minEntry = { ...byOD[0], sizeRole: 'light' };
      const maxEntry = { ...byOD[byOD.length - 1], sizeRole: 'high' };
      const targetMidD = (minEntry.b.D + maxEntry.b.D) / 2;
      const midCands = byOD.filter(x => x.b.D > minEntry.b.D && x.b.D < maxEntry.b.D);
      const midPick = midCands.length
        ? midCands.slice().sort((a, b) => Math.abs(a.b.D - targetMidD) - Math.abs(b.b.D - targetMidD) || a.b.B - b.b.B || bearingId(a.b).localeCompare(bearingId(b.b)))[0]
        : null;
      const midEntry = midPick ? { ...midPick, sizeRole: 'standard' } : null;
      pushUniq(minEntry);
      pushUniq(midEntry);
      pushUniq(maxEntry);
      // 장착 불가 대비 해당 순위 여분 1종 추가
      for (const q of byOD) {
        if (picked.filter(p => p.supplyTier === tier).length >= 4) break;
        pushUniq({ ...q, sizeRole: 'extra' });
      }
    }
    // 경량용 동치수 대안은 일반 수급 탐색에는 추가하지 않는다.
    for (const [key, item] of lightByDim) if (item !== byDim.get(key)) pushUniq({ ...item, sizeRole: 'light', lightOnly: true });
    return picked;
  }

  // ---- Stage 2 & 3 기하 헬퍼
  function internalOK(R, P, beta) {
    const at = Math.atan(Math.tan(20 * RAD) / Math.cos(beta * RAD));
    const mt = 1 / Math.cos(beta * RAD);
    const d2 = R * mt, da2 = d2 - 2, ca = d2 * Math.cos(at) / da2;
    return ca < 1 && P / R - 1 + Math.tan(Math.acos(ca)) / Math.tan(at) >= -0.01;
  }

  function geometryFailures(geo) {
    const failures = geo.checks.filter(c => !c.ok && !c.k.includes('ε')).map(c => c.k);
    return [...new Set([...geo.errors, ...failures])];
  }

  const ringGrid = [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.4, -0.4, 0.5, -0.5];
  const sumGrid = [0, ...Array.from({ length: 20 }, (_, i) => [(i + 1) / 20, -(i + 1) / 20]).flat()];

  function profileAtRing(E, st, xr) {
    for (const sum of sumGrid) {
      const xp = xr - E.ringShiftOffset(st, sum), xs = sum - xp;
      if (!Number.isFinite(xp) || Math.max(Math.abs(xs), Math.abs(xp)) > RULE.shiftLimit + 1e-10) continue;
      const profile = { xs, xp, xr };
      const geo = E.geometry({ ...st, ...profile });
      if (!geometryFailures(geo).length) return { profile, geo };
    }
    return null;
  }

  function makeProfileResolver(E, beta) {
    const cache = new Map();
    return (stage, xr) => {
      const key = `${stage.s}/${stage.p}/${stage.R}/${stage.n}/${xr}`;
      if (!cache.has(key)) {
        const st = { s: stage.s, p: stage.p, r: stage.R, n: stage.n, m: 1, b: 6, alpha: 20, beta };
        cache.set(key, profileAtRing(E, st, xr)?.profile || null);
      }
      return cache.get(key);
    };
  }

  function stageOptionsV2(m, R, ns, beta, allowShift, strictInteger, ratioBounds) {
    const out = [];
    const [iMin, iMax] = ratioBounds || RULE.stageRatio;
    for (const n of ns) {
      const sMax = Math.min(R - 2 * RULE.minGearTeeth + (allowShift ? 2 : 0), Math.floor(R / Math.max(iMin - 1, 1e-6)));
      const sMin = Math.max(RULE.minGearTeeth, Math.ceil(R / Math.max(iMax - 1, 1e-6)));
      for (let S = sMin; S <= sMax; S++) {
        // 사양 11: 단별 링/썬 정수비 (strictInteger일 때 R % S === 0 강제)
        if (strictInteger && (R % S !== 0)) continue;
        // KHK 등간격 조립 조건
        if ((S + R) % n !== 0) continue;
        const iStage = 1 + R / S;
        if (iStage < iMin - 1e-9 || iStage > iMax + 1e-9) continue;
        const nominal = (R - S) / 2;
        const pFirst = Math.max(RULE.minGearTeeth, Math.ceil(nominal - (allowShift ? 1 : 0)));
        const pLast = Math.floor(nominal + (allowShift ? 1 : 0));
        for (let P = pFirst; P <= pLast; P++) {
          if (!allowShift) {
            if (S + 2 * P !== R) continue;
            if ((S + P) * Math.sin(PI / n) <= P + RULE.adjMargin) continue;
            if (!internalOK(R, P, beta)) continue;
          }
          const g = gcd(R + S, S);
          out.push({ m, R, s: S, p: P, n, num: (R + S) / g, den: S / g, ratio: iStage });
        }
      }
    }
    return out;
  }

  // 간이 토크 프록시 (shortlist 순위용, 출력축 환산)
  function stageProxy(o, b, beta) {
    const mt = o.m / Math.cos(beta * RAD);
    const z1 = Math.min(o.s, o.p), u = Math.max(o.s, o.p) / z1;
    const d1 = mt * z1, ds = mt * o.s;
    const FtH = 10.8 * b * d1 * u / (u + 1);
    const FtF = 143 * b * o.m;
    const kg = 1 + 0.08 * (o.n - 3);
    return o.n * Math.min(FtH, FtF) / kg * ds / 2 * o.ratio / 1000;
  }

  // 1단 간이 관성 (kg·m^2, 고정 링·썬 입력 절대 자전비 포함)
  function proxyInertia1(st, b1, beta, hollow) {
    const mt = st.m / Math.cos(beta * RAD);
    const ds = mt * st.s / 1000, dp = mt * st.p / 1000, bw = b1 / 1000;
    const diS = hollow > 0 ? Math.min(hollow / 1000, ds * 0.8) : 0;
    const diP = 0.55 * (mt * st.p - 2.5 * st.m) / 1000;
    const ms = STEEL_RHO * PI / 4 * (ds * ds - diS * diS) * bw;
    const mp = STEEL_RHO * PI / 4 * Math.max(0, dp * dp - diP * diP) * bw;
    const Js = 0.5 * ms * ((ds / 2) ** 2 + (diS / 2) ** 2);
    const Jp = 0.5 * mp * ((dp / 2) ** 2 + (diP / 2) ** 2);
    const a1 = mt * (st.s + st.p) / 2 / 1000;
    const i1 = st.ratio;
    const wP = 1 / i1 - (st.s / st.p) * (1 - 1 / i1);
    return Js + st.n * (Jp * wP * wP + mp * a1 * a1 / (i1 * i1));
  }

  function candShortKey(c) {
    return `${bearingId(c.bearing)}|${c.type}|${c.beta}|` +
      c.stages.map(s => `${s.m}:${s.s}:${s.p}:${s.R}:${s.n}:${q4(s.profile?.xs || 0)}:${q4(s.profile?.xp || 0)}:${q4(s.profile?.xr || 0)}`).join('+');
  }

  // 전순서 비교기 (도착·청크 순서 무관 동일 top-K 보장)
  function compareShortlist(a, b) {
    // 1) 장착 보스 핀홀 간섭 없는 후보 우선, 2) n 합 작은 순(n=3 우선), 3) proxy 토크 높은 순(양자화 1e-4), 4) 관성 작은 순, 5) 롤러 피치원 근접, 6) 정규키
    if (a.bossClear !== b.bossClear) return Number(b.bossClear) - Number(a.bossClear);
    const nA = a.stages.reduce((v, s) => v + s.n, 0);
    const nB = b.stages.reduce((v, s) => v + s.n, 0);
    if (nA !== nB) return nA - nB;
    const pDiff = compareQuantized(b.proxyCap, a.proxyCap, 1e4);
    if (pDiff !== 0) return pDiff;
    const jDiff = compareQuantized(a.proxyJ1, b.proxyJ1, 1e9);
    if (jDiff !== 0) return jDiff;
    const dDiff = compareQuantized(Math.abs(a.dev2), Math.abs(b.dev2), 1e4);
    if (dDiff !== 0) return dDiff;
    return candShortKey(a).localeCompare(candShortKey(b));
  }

  function compareShortlistLight(a, b) {
    // 경량·저관성 축 별도 top-K 슬롯
    const jDiff = compareQuantized(a.proxyJ1, b.proxyJ1, 1e9);
    if (jDiff !== 0) return jDiff;
    const odDiff = compareQuantized(a.od1, b.od1, 1e4);
    if (odDiff !== 0) return odDiff;
    const pDiff = compareQuantized(b.proxyCap, a.proxyCap, 1e4);
    if (pDiff !== 0) return pDiff;
    return candShortKey(a).localeCompare(candShortKey(b));
  }

  // 전순서 Bounded Top-K 삽입 (스트리밍 도착 순서·청크 크기 불변, O(1) 빠른 거절)
  function insertTopK(bin, item, limit, cmp) {
    if (bin.length >= limit && cmp(item, bin[bin.length - 1]) >= 0) return;
    bin.push(item);
    bin.sort(cmp);
    if (bin.length > limit) bin.length = limit;
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) {
      const err = new Error('추천 계산이 취소되었습니다.');
      err.name = 'AbortError';
      err.aborted = true;
      throw err;
    }
  }

  const yieldTick = () => typeof setImmediate === 'function'
    ? new Promise(r => setImmediate(r))
    : new Promise(r => setTimeout(r, 0));

  const monotonicNow = () => globalThis.performance?.now() ?? Date.now();

  function createCheckpoint(signal) {
    let lastYield = monotonicNow();
    return async (force = false) => {
      checkAbort(signal);
      if (!force && monotonicNow() - lastYield < 8) return;
      await yieldTick();
      lastYield = monotonicNow();
      checkAbort(signal);
    };
  }

  // ---- Stage 2–3 비동기 탐색 (청크 진행률 + AbortSignal + 전순서 top-K)
  async function searchShortlistAsync(spec, bearingEntry, passCfg, E, opt = {}) {
    const { signal, onProgress, chunkSize = RULE.chunkSize, exactModTier = 0 } = opt;
    const { b: bearing, lim } = bearingEntry;
    const dp = lim.dp; // = 2 * r_pw
    const target = spec.ratio;
    const strictInt = passCfg.strictInteger;
    const tol = strictInt ? 1e-6 : target * (passCfg.ratioTolPct / 100) + 1e-9;
    const lo = target - tol, hi = target + tol;
    const mods = [...spec.mods].sort((a, b) => a - b);
    const betas = [...spec.betas].sort((a, b) => a - b);
    const ns = [...passCfg.ns].sort((a, b) => a - b);
    const allowShift = !!passCfg.allowShift;
    const hollow = spec.hollow > 0 ? spec.hollow : 0;
    const Dcap = Math.min(bearing.D, spec.OD > 0 ? spec.OD : bearing.D);
    const usePitchBand = spec.ringPitchBandOnly ?? RULE.ringPitchBandOnly;
    const keepPerBin = opt.groupKeep || RULE.groupKeep;
    const modes = spec.modes || { one: true, shared: true, sep: true };

    // 사전 수학 판정: strictInteger에서 목표 감속비가 정수가 아니면 즉시 0건 반환
    if (strictInt && Math.abs(target - Math.round(target)) > 1e-6) {
      if (onProgress) onProgress({ phase: 'shortlist', done: 1, total: 1, pct: 100 });
      return { total: 0, bins: [], integerBlocked: true };
    }

    const totalTasks = betas.length * mods.length;
    let doneTasks = 0, ops = 0, totalMatched = 0;
    let emittedFirst = false;
    const capBins = new Map();
    const lightBins = new Map();

    const sunHollowPreOK = (o, beta) => {
      if (!(hollow > 0)) return true;
      const mt = o.m / Math.cos(beta * RAD);
      const dfMax = mt * o.s - 2.5 * o.m + (allowShift ? 2 * RULE.shiftLimit * o.m : 0);
      return dfMax >= hollow + 2 * 1.2 * 2.25 * o.m - 1e-6;
    };

    const ringODEst = (m, R, beta) => (m / Math.cos(beta * RAD)) * R + 10.5 * m;

    const lightLimit = Math.max(1, Math.floor(keepPerBin / 2));

    const makeCandRaw = (type, beta, stages, dev2, od2, od1) => {
      const bGuess = stages.map(s => Math.min(RULE.bPerD1 * (s.m / Math.cos(beta * RAD)) * Math.min(s.s, s.p), 12));
      const pArr = stages.map((s, k) => stageProxy(s, Math.max(RULE.bMin, RULE.bMinPerMod * s.m, bGuess[k]), beta));
      const proxyCap = stages.length === 1 ? pArr[0] : Math.min(pArr[0] * stages[1].ratio, pArr[1]);
      const proxyJ1 = proxyInertia1(stages[0], Math.max(RULE.bMin, RULE.bMinPerMod * stages[0].m, bGuess[0]), beta, hollow);
      const lastS = stages[stages.length - 1];
      const mtLast = lastS.m / Math.cos(beta * RAD);
      const orbitLast = mtLast * (lastS.s + lastS.p) / 2;
      const pinRLast = Math.max(1, 0.16 * (mtLast * lastS.p - 2.5 * lastS.m));
      const rb = bearing.d / 2;
      const bossClear = (rb >= orbitLast + pinRLast) || (rb <= orbitLast - pinRLast);
      return { bearing, lim, type, beta, stages, dev2, od2, od1, proxyCap, proxyJ1, bossClear };
    };

    // 정확 분기한정(Branch-and-Bound): 이미 유효한 top-K 최하위보다 열등하면 전위 E.geometry 호출 생략 (전순서 top-K 수학적 동치)
    const canEnterAnyBin = cand => {
      const gKey = `${cand.type}@${cand.beta}`;
      const cBin = capBins.get(gKey);
      const lBin = lightBins.get(gKey);
      const enterCap = !cBin || cBin.length < keepPerBin || compareShortlist(cand, cBin[cBin.length - 1]) < 0;
      const enterLight = !lBin || lBin.length < lightLimit || compareShortlistLight(cand, lBin[lBin.length - 1]) < 0;
      return enterCap || enterLight;
    };

    const tryPushCand = (type, beta, rawStages, dev2, od2, od1, resolveFn) => {
      if (exactModTier && designModTier(rawStages) !== exactModTier) return;
      totalMatched++;
      const pre = makeCandRaw(type, beta, rawStages, dev2, od2, od1);
      if (!canEnterAnyBin(pre)) return;
      const resolved = resolveFn();
      if (!resolved) return;
      const cand = { ...pre, stages: resolved };
      const gKey = `${type}@${beta}`;
      if (!capBins.has(gKey)) capBins.set(gKey, []);
      if (!lightBins.has(gKey)) lightBins.set(gKey, []);
      insertTopK(capBins.get(gKey), cand, keepPerBin, compareShortlist);
      insertTopK(lightBins.get(gKey), cand, lightLimit, compareShortlistLight);
    };

    let lastYield = monotonicNow();
    const maybeYield = () => {
      ops++;
      if (emittedFirst && ops % chunkSize !== 0 &&
          (ops % 64 !== 0 || monotonicNow() - lastYield < 8)) return null;
      emittedFirst = true;
      checkAbort(signal);
      onProgress?.({
        phase: 'shortlist', done: doneTasks, total: Math.max(1, totalTasks),
        pct: Math.min(99, Math.round(100 * doneTasks / Math.max(1, totalTasks))),
      });
      return yieldTick().then(() => {
        lastYield = monotonicNow();
        checkAbort(signal);
      });
    };

    // Yield before beginning the first shortlist chunk.
    await maybeYield();

    for (const beta of betas) {
      const cosB = Math.cos(beta * RAD);
      const resolveProf = allowShift ? makeProfileResolver(E, beta) : null;
      const stageCache = new Map();
      const getStages = (m, R, bounds) => {
        const k = `${m}/${R}/${bounds[0]}-${bounds[1]}`;
        if (!stageCache.has(k)) stageCache.set(k, stageOptionsV2(m, R, ns, beta, allowShift, strictInt, bounds));
        return stageCache.get(k);
      };

      const resolveOneCache = new Map();
      const resolveOne = o => {
        if (!resolveProf) return { ...o, profile: { xs: 0, xp: 0, xr: 0 } };
        const k = `${o.s}/${o.p}/${o.R}/${o.n}`;
        if (!resolveOneCache.has(k)) {
          let found = null;
          for (const xr of ringGrid) {
            const p = resolveProf(o, xr);
            if (p) { found = p; break; }
          }
          resolveOneCache.set(k, found);
        }
        const p = resolveOneCache.get(k);
        return p ? { ...o, profile: p } : null;
      };
      const resolveShared = (o1, o2) => {
        if (!resolveProf) return [{ ...o1, profile: { xs: 0, xp: 0, xr: 0 } }, { ...o2, profile: { xs: 0, xp: 0, xr: 0 } }];
        for (const xr of ringGrid) {
          const p1 = resolveProf(o1, xr);
          if (!p1) continue;
          const p2 = resolveProf(o2, xr);
          if (!p2) continue;
          return [{ ...o1, profile: p1 }, { ...o2, profile: p2 }];
        }
        return null;
      };

      // 분리 링 1단 후보를 미리 수집·비율 정렬해 O(log N) 이진 탐색으로 매칭
      const sepFirstByMod = new Map();
      const canPairSep = (m1, m2) => m1 <= m2 + 1e-9 && (!exactModTier || Math.max(moduleTier(m1), moduleTier(m2)) === exactModTier);
      if (modes.sep) {
        for (const m1 of mods) {
          if (!mods.some(m2 => canPairSep(m1, m2))) continue;
          const mt1 = m1 / cosB;
          const R1cap = Math.min(RULE.maxRingTeeth, Math.floor((Dcap - 10.5 * m1) / mt1));
          const arr = [];
          for (let R1 = RULE.minRingTeeth; R1 <= R1cap; R1++) {
            const pause = maybeYield();
            if (pause) await pause;
            const od1 = ringODEst(m1, R1, beta);
            for (const o1 of getStages(m1, R1, RULE.stageRatio)) {
              if (!sunHollowPreOK(o1, beta)) continue;
              arr.push({ o1, od1 });
            }
          }
          arr.sort((a, b) => a.o1.ratio - b.o1.ratio || a.o1.R - b.o1.R || a.o1.s - b.o1.s || a.o1.p - b.o1.p || a.o1.n - b.o1.n);
          sepFirstByMod.set(m1, arr);
        }
      }

      const lowerBound = (arr, val) => {
        let l = 0, r = arr.length;
        while (l < r) { const mid = (l + r) >>> 1; if (arr[mid].o1.ratio < val) l = mid + 1; else r = mid; }
        return l;
      };

      for (const m2 of mods) {
        checkAbort(signal);
        const m2MatchesTier = !exactModTier || moduleTier(m2) === exactModTier;
        const m2HasSep = modes.sep && mods.some(m1 => canPairSep(m1, m2));
        if (!m2MatchesTier && !m2HasSep) { doneTasks++; continue; }
        const mt2 = m2 / cosB;
        const Rt = dp * cosB / m2;
        const usePitchBand = spec.ringPitchBandOnly ?? RULE.ringPitchBandOnly;
        const R2phys = Math.max(RULE.minRingTeeth, Math.ceil((bearing.d + 1.8 + 2 * m2) / mt2));
        const R2lo = usePitchBand
          ? Math.max(RULE.minRingTeeth, Math.round(Rt) - RULE.ringTeethBand)
          : Math.min(Math.max(RULE.minRingTeeth, Math.round(Rt) - RULE.ringTeethBand), R2phys);
        const R2hi = Math.min(RULE.maxRingTeeth, Math.max(R2lo, Math.floor((Dcap - 10.5 * m2) / mt2)));
        const singleBounds = [Math.min(RULE.stageRatio[0], Math.max(2, Math.floor(target))), RULE.stageRatio[1]];

        for (let R2 = R2lo; R2 <= R2hi; R2++) {
          const od2 = ringODEst(m2, R2, beta);
          const dev2 = mt2 * R2 - dp;
          const opts2 = getStages(m2, R2, target <= RULE.stageRatio[1] + 1e-6 ? singleBounds : RULE.stageRatio);

          for (const o2 of opts2) {
            const pause = maybeYield();
            if (pause) await pause;
            if (!sunHollowPreOK(o2, beta)) continue;
            const i2 = o2.ratio;

            // 1단 후보
            if (modes.one && m2MatchesTier && target <= RULE.stageRatio[1] + 1e-6 && i2 >= lo && i2 <= hi) {
              tryPushCand('one', beta, [o2], dev2, od2, od2, () => { const r2 = resolveOne(o2); return r2 ? [r2] : null; });
            }

            // 2단 후보 (i1 ∈ [3, 10])
            const l1 = lo / i2, h1 = hi / i2;
            if (h1 < RULE.stageRatio[0] - 1e-9 || l1 > RULE.stageRatio[1] + 1e-9) continue;

            // ① 링 공유 (단계 16)
            if (modes.shared && m2MatchesTier) {
              for (const o1 of opts2) {
                const pause = maybeYield();
                if (pause) await pause;
                if (o1.ratio < l1 - 1e-9 || o1.ratio > h1 + 1e-9) continue;
                if (!sunHollowPreOK(o1, beta)) continue;
                tryPushCand('shared', beta, [o1, o2], dev2, od2, od2, () => resolveShared(o1, o2));
              }
            }

            // ② 링 분리 (단계 17-18 · Q6-A 항상 병행 검토 · 이진 탐색 O(log N) + 분기한정)
            if (m2HasSep) {
              let r2Cached = undefined;
              const getR2 = () => { if (r2Cached === undefined) r2Cached = resolveOne(o2); return r2Cached; };
              for (const m1 of mods) {
                if (!canPairSep(m1, m2)) continue;
                const arr = sepFirstByMod.get(m1);
                if (!arr || !arr.length) continue;
                for (let idx = lowerBound(arr, l1 - 1e-9); idx < arr.length && arr[idx].o1.ratio <= h1 + 1e-9; idx++) {
                  const pause = maybeYield();
                  if (pause) await pause;
                  const { o1, od1 } = arr[idx];
                  if (od1 > od2 + 1e-6) continue;
                  if (m1 === m2 && o1.R === R2) continue;
                  tryPushCand('sep', beta, [o1, o2], dev2, od2, od1, () => {
                    const r2 = getR2(); if (!r2) return null;
                    const r1 = resolveOne(o1); return r1 ? [r1, r2] : null;
                  });
                }
              }
            }
          }
        }
        doneTasks++;
      }
    }

    if (onProgress) onProgress({ phase: 'shortlist', done: totalTasks, total: Math.max(1, totalTasks), pct: 100 });

    // 전순서 병합 (capBins + lightBins 중복 제거 후 단일 결정 정렬)
    const merged = new Map();
    for (const map of [capBins, lightBins]) {
      for (const bin of map.values()) {
        for (const c of bin) merged.set(candShortKey(c), c);
      }
    }
    const list = [...merged.values()].sort(compareShortlist);
    return { total: totalMatched, bins: list, integerBlocked: false };
  }

  // ---- Stage 4: 설계 생성 · 중공 3상태 · 베어링 안착 자동 맞춤 · 공통 정밀 평가
  function hollowStateOf(hollow) {
    if (hollow === 0) return 'solid';
    if (hollow > 0) return 'required';
    return 'auto_lightweight';
  }

  function catalogBearingObj(T, b, rg) {
    return {
      ...T,
      name: bearingName(b), type: 'roller', maker: b.maker, series: b.series, model: b.model,
      d: b.d, D: b.D, B: b.B, dp: rg.dp, dpEst: b.dp == null,
      C: b.C, C0: b.C0, mass: b.mass, r: b.r, rIn: b.rIn ?? b.r, rOut: b.rOut ?? b.r, rSrc: b.rSrc,
      status: b.status, source: b.source, holes: !!b.holes,
      Dw: rg.Dw, Lw: rg.Lw, DwEst: true, Z: 0,
      auto: '추천 v2: 베어링 기준 선정',
    };
  }

  function fillMissing(dst, src) {
    for (const k in src) {
      if (dst[k] === undefined || (dst[k] === null && src[k] !== null && typeof src[k] === 'object')) {
        dst[k] = clone(src[k]);
      } else if (Array.isArray(src[k]) && Array.isArray(dst[k])) {
        dst[k].forEach((v, i) => {
          if (v && typeof v === 'object' && src[k][i] && typeof src[k][i] === 'object' && !Array.isArray(v)) {
            fillMissing(v, src[k][i]);
          }
        });
      } else if (src[k] && typeof src[k] === 'object' && dst[k] && typeof dst[k] === 'object') {
        fillMissing(dst[k], src[k]);
      }
    }
    return dst;
  }

  function buildDesign(base, spec, cand, bs, opts, E) {
    const T = (E.templateDesign || E.defaultDesign)();
    const D = clone(T);
    for (const k of ['req', 'materials', 'lube', 'loads', 'design', 'reliability', 'perf', 'mc', 'anim']) {
      if (base[k]) D[k] = clone(base[k]);
    }
    // 토크 기준 B (T22b): 정격=의뢰, 피크=2×, 비상=3× (전문가 지정값 우선), 출력 베어링 외력 정격 fs≥3 & 비상 fs≥1 + L10
    const lim = cand.lim;
    const reqTr = base.req?.Trated > 0 ? base.req.Trated : 0;
    const reqTp = base.req?.Tpeak > 0 ? base.req.Tpeak : +(reqTr * 2).toFixed(2);
    const reqTe = base.req?.Temerg > 0 ? base.req.Temerg : +(reqTr * 3).toFixed(2);
    D.req.Trated = reqTr;
    D.req.Tpeak = reqTp;
    D.req.Temerg = reqTe;
    D.req.s0 = base.req?.s0 > 0 ? base.req.s0 : 1;
    D.req.ratio = spec.ratio;
    if (spec.OD > 0) D.req.Dmax = spec.OD;
    if (spec.H > 0) D.req.Lmax = spec.H;
    D.req.SH = base.req?.SH ?? 1.0;
    D.req.SF = base.req?.SF ?? 1.4;
    D.req.SHstat = base.req?.SHstat ?? 1.0;
    D.req.SFstat = base.req?.SFstat ?? 1.2;
    D.loads = { ...D.loads, basis: spec.basis || base.loads?.basis || 'iso', extraFsh: [0, 0] };

    const ns = cand.stages.length;
    const beta = cand.beta;
    const cosB = Math.cos(beta * RAD);
    const rg = estimateRollerGeom(cand.bearing);
    const ODref = Math.min(cand.bearing.D, spec.OD > 0 ? spec.OD : cand.bearing.D);
    const kScale = ODref / 68;
    const hState = hollowStateOf(spec.hollow);

    D.config = { stages: ns, sharedRing: cand.type === 'shared', floatingSun: false };
    D.outBearing = catalogBearingObj(T.outBearing, cand.bearing, rg);
    D.geom = {};
    const sc = o => Object.fromEntries(Object.entries(o).map(([key, v]) => [key, typeof v === 'number' && !['n', 'p'].includes(key) ? r05(v * kScale) || v : v]));
    D.struct = {
      ...T.struct,
      c1s2Dim: sc(T.struct.c1s2Dim),
      s1Dim: sc(T.struct.s1Dim),
      c1Support: ns > 1 ? 'nested' : T.struct.c1Support,
      obPos: 'outside',
      obFit: { inner: null },
    };

    const grade = opts.grade ?? RULE.grade;
    D.needle = [];
    D.stages = cand.stages.map((c, i) => {
      const out = i === ns - 1;
      const tpl = T.stages[out ? 1 : 0];
      const sBeta = c.beta ?? beta;                       // 단별 비틀림각 (v3: 링 분리 구성에서 1·2단 각이 다를 수 있음)
      const m = c.m, b = bs[i], mt = m / Math.cos(sBeta * RAD);
      const prof = c.profile || { xs: 0, xp: 0, xr: 0 };
      const dfS = mt * c.s + (2 * prof.xs - 2.5) * m;
      const dfP = mt * c.p + (2 * prof.xp - 2.5) * m;

      // 단계 21: 중공 3상태 (required / solid / auto_lightweight)
      let sunBore;
      if (hState === 'required') sunBore = +spec.hollow.toFixed(2);
      else if (hState === 'solid') sunBore = 0;
      else sunBore = Math.max(0, Math.floor((dfS - 2 * RULE.sunRimFactor * 2.25 * m) * 2) / 2);

      const boreP = Math.max(3, f05(0.55 * dfP));
      const nDw = Math.max(1, r05(0.21 * boreP));
      const pin = Math.max(2, boreP - 2 * nDw);
      const Z = Math.max(6, Math.floor(PI * (pin + nDw) / (nDw * 1.05)));
      D.needle.push({ use: true, apply: true, Dw: nDw, Lw: null, Z, HRCpin: 60, HRCbore: 58 });
      const bscale = (Z * nDw * b) / (11 * 1.5 * tpl.b);
      // T29 사용자 규칙: 캐리어 축방향 두께 = 양단지지 b + 10·m, 편단지지 10·m
      const carrierW = +(out ? (b + 10 * m) : (10 * m)).toFixed(2);
      const plate = +(out ? Math.max(1.0, (10 * m - 0.6) / 2) : carrierW).toFixed(2);

      // 출력 캐리어 보스: carrier-geometry.js 핀홀 간섭 규칙(rb ≥ orbit+pinR 또는 rb ≤ orbit-pinR) 및 checks.js 2-8 어깨(≥0.5mm) 동시 충족 시 자동 안착
      const orbit = mt * (c.s + c.p) / 2;
      const pinR = pin / 2;
      const sunDa = mt * c.s + (2 + 2 * prof.xs) * m;
      const ringDa = mt * c.R + (2 * prof.xr - 2) * m;
      let bossD = null, bossT = Math.max(2, r05(9.6 * kScale)), outerD = null;
      if (out && opts.autoSeat !== false) {
        const bD = +cand.bearing.d.toFixed(2);
        const rb = bD / 2;
        const bT = +(cand.bearing.B + 0.5).toFixed(1);
        const coversPin = rb >= orbit + pinR + 0.05;
        const avoidsPin = rb <= orbit - pinR - 0.05;
        const clearsSun = bD > sunDa + 1.4;
        if (clearsSun && (coversPin || avoidsPin)) {
          bossD = bD;
          bossT = bT;
          outerD = +(Math.max(bD + 1.2, 2 * (orbit + pinR) + 1.0, Math.min(ringDa - 1.0, bD + 2.0))).toFixed(2);
        }
      }

      const pocketR = out ? Math.min(2, Math.max(0.5, Math.floor(b + 0.6) / 2)) : null;
      const baseSunBrg = base.stages?.[i]?.sunBearing ? clone(base.stages[i].sunBearing) : undefined;
      return Object.assign(clone(tpl), {
        s: c.s, p: c.p, r: c.R, n: c.n, m, beta: sBeta, b, grade,
        xs: +prof.xs.toFixed(4), xp: +prof.xp.toFixed(4), xr: +prof.xr.toFixed(4),
        autoRingShift: false,
        sunBore, planetBore: boreP, ringOD: null,
        tipChamfer: [0, 0, 0],
        ...(baseSunBrg ? { sunBearing: baseSunBrg } : {}),
        bearing: { name: `풀니들 Ø${nDw} × ${Z} (추정)`, C: Math.round(1600 * bscale), C0: Math.round(1500 * bscale), count: 1 },
        pin: out
          ? { d: pin, type: 'double', material: 'SUJ2', wall: plate, allow: 1200, holeMode: 'through', depth: null }
          : { d: pin, type: 'single', material: 'SUJ2', wall: plate, allow: 1200, holeMode: 'through', depth: null },
        carrier: out
          ? { width: carrierW, groove: null, pocket: null, pocketR, pocketShape: 'slot', outerD, innerD: null, bossD, bossT, material: 'S45C' }
          : { width: carrierW, outerD: null, innerD: null, bossT: 0, bossD: null, axialClearance: 0.3, material: 'S45C' },
      });
    });

    // Q15: 침탄 옵션은 m > 0.4 외치(썬·유성)만 적용, 링은 연삭 불가로 NV 유지
    if (opts.carburize) {
      D.materials = D.materials.map((mat, idx) => {
        const stIdx = Math.floor(idx / 3);
        const partIdx = idx % 3;
        const st = D.stages[stIdx] || D.stages[0];
        if (partIdx < 2 && st && st.m > 0.4) {
          return { family: 'Eh', surfaceHRC: 60, coreHRC: 34, depth: +(Math.min(0.2, 0.1 + 0.15 * st.m)).toFixed(2) };
        }
        return mat;
      });
    }

    const tag = cand.stages.map(s => `m${s.m} ${s.s}/${s.p}/${s.R}×${s.n}`).join(' + ');
    D.name = `추천v2 · ${bearingName(cand.bearing)} · i ${q4(cand.stages.reduce((v, s) => v * s.ratio, 1))} · ${tag}`;
    D.meta = Object.assign({}, D.meta, { auto: true, method: 'recommend-v2' });
    return E.defaultDesign ? fillMissing(D, E.defaultDesign()) : D;
  }

  // ---- 1단 동역학 지표 (단계 18-19: 관성·속도·마찰·효율·강성 출력환산)
  function computeStage1Dynamics(R, D, L, PG, bom) {
    const stg0 = R.ctx.stages[0];
    const s0 = stg0.st;
    const g0 = stg0.geo;
    const i1 = g0.ratio;
    const iAfter = R.ctx.stages.slice(1).reduce((v, s) => v * s.geo.ratio, 1);

    // 실제 부품 질량 기반 관성 (1단 썬·유성·캐리어 포함, kg·m^2)
    let parts = bom || [];
    try { if (!bom && PG?.partsList) parts = PG.partsList(R, D); } catch (e) { }
    const massOfId = id => {
      const p = parts.find(x => x.id === id);
      return p ? (p.mass || 0) : null;
    };
    const ds = g0.parts[0].d / 1000, dp = g0.parts[1].d / 1000, bw = s0.b / 1000;
    const diS = (g0.rims?.[0]?.solid ? 0 : (g0.rims?.[0]?.diameter || 0)) / 1000;
    const diP = (g0.rims?.[1]?.solid ? 0 : (g0.rims?.[1]?.diameter || 0)) / 1000;
    const ms = massOfId('sun1') ?? (STEEL_RHO * PI / 4 * Math.max(0, ds * ds - diS * diS) * bw);
    const mp = massOfId('planet1') ?? (STEEL_RHO * PI / 4 * Math.max(0, dp * dp - diP * diP) * bw);
    const mc = massOfId('carrier1') ?? 0;
    const carOD = (stg0.carrier?.outerD ?? g0.parts[2].d * 0.8) / 1000;
    const carID = (stg0.carrier?.innerD ?? g0.parts[0].d * 1.1) / 1000;

    const J_s1 = 0.5 * ms * ((ds / 2) ** 2 + (diS / 2) ** 2);
    const J_p1 = 0.5 * mp * ((dp / 2) ** 2 + (diP / 2) ** 2);
    const J_c1 = 0.5 * mc * ((carOD / 2) ** 2 + (carID / 2) ** 2);
    const a1 = g0.meshes[0].center / 1000;
    // 고정 링·썬 입력 절대 자전비: ω_P/ω_S = 1/i1 − (zs/zp)(1 − 1/i1)
    const wC = 1 / i1;
    const wP = wC - (s0.s / s0.p) * (1 - wC);
    const J_eq = J_s1 + J_c1 * wC * wC + s0.n * (J_p1 * wP * wP + mp * a1 * a1 * wC * wC);

    const nIn = D.req.rpm || 0;
    const nC1 = nIn / i1;
    const vt1 = PI * g0.parts[0].d * Math.abs(nIn - nC1) / 60000;
    const mu1 = R.lube?.meshes?.[0]?.mu ?? null;
    const eta1 = R.eff?.stages?.[0]?.gear ?? null;
    const planetRpm1 = R.rated?.stages?.[0]?.planetRel ?? null;
    const Kc1_carrier = R.stiffness?.stages?.[0]?.Kc ?? null;
    const Kc1_out = Kc1_carrier != null ? Kc1_carrier * iAfter * iAfter : null;
    const stiffnessOut = R.stiffness?.NmPerArcmin ?? null;

    return {
      scope: '1단 썬·유성·캐리어 (모터 입력축 환산)',
      units: { J_eq: 'kg·m²', vt1: 'm/s', Kc1_out: 'N·m/rad', stiffnessOut: 'N·m/arcmin' },
      i1, wC, wP, J_s1, J_p1, J_c1, J_eq,
      vt1, mu1, eta1, planetRpm1, Kc1_carrier, Kc1_out, stiffnessOut,
      speedOk: vt1 <= RULE.vt1Max + 1e-9,
      stiffOk: !(D.req.stiffMin > 0) || (stiffnessOut != null && stiffnessOut >= D.req.stiffMin - 1e-9),
    };
  }

  // ---- 공통 정밀 평가 경로 (R-T3/R-T7: BOM 질량·2-8 장착·강도 전수 동기화)
  function mapMountStatus(raw) {
    if (raw === 'ok') return 'pass';
    if (raw === 'fail') return 'fail';
    if (raw === 'input') return 'input';
    return 'fail';
  }

  function isMandatoryVerdict(v) {
    // 효율·백래시는 참고 항목(autodesign.js 기준 동일), 나머지 강도·수명·베어링·핀 전항 필수
    return v.id !== '비상 토크 정적 안전율' && !/효율|백래시|스커핑/.test(v.k);
  }

  function gearRootAtLimit(ctx, M0, E, target = 1.2) {
    const rows = E.evaluate(ctx, { Tout: M0, rpm: 0, static: true }).rows;
    const SF = rows.length ? Math.min(...rows.map(r => r.SF)) : NaN;
    const SH = rows.length ? Math.min(...rows.map(r => r.SH)) : NaN;
    return { SF, SH, target, ok: SF >= target };
  }

  function gearRootCapacity(ctx, E) {
    // Zero contact target leaves only SF = 1 as the root-fracture torque criterion.
    return E.capacity(ctx, { rpm: 0, static: true }, { SH: 0, SF: 1 });
  }

  function evaluateDesign(D, spec, cand, bs, opts, env) {
    const { E, C, PG } = env;
    if (D.config.sharedRing && D.stages[1]) {
      E.syncSharedRing(D);
      const b = D.stages[1], st = E.sharedStage(D.stages[0], b);
      for (const k of ['p', 'm', 'beta', 'alpha']) b[k] = st[k];
      if (st.sharedRing.auto && Number.isFinite(st.sharedRing.xpFit)) b.xp = +st.sharedRing.xpFit.toFixed(4);
    }
    if (C) { C.ensure(D); C.applyNeedles(D); }

    // 0.1ms 사전 기하·배치 검증(E.prepare): 기하·캐리어 오류 시 11ms E.analyze 생략
    const ctxPre = E.prepare(D);
    if (ctxPre.errors && ctxPre.errors.length) return { ok: false, why: ctxPre.errors[0], D, bs };
    for (const stg of ctxPre.stages) {
      const gF = geometryFailures(stg.geo);
      if (gF.length) return { ok: false, why: `${stg.i + 1}단 기하 오류: ${gF.join(' · ')}`, D, bs };
    }

    if (opts.deferMountFail && C?.outBearingFit) {
      let fit, layout;
      try {
        layout = PG.layout({ ctx: ctxPre }, D);
        fit = C.outBearingFit({ ctx: ctxPre }, D, layout);
      }
      catch (e) { return { ok: false, why: '배치 계산 실패: ' + e.message, D, bs }; }
      // These failures already stop width tuning. Rate them only when needed to explain a shortfall.
      const mountFailure = fit?.inner?.checks.find(check => check.status === 'fail');
      const outsideOD = spec.OD > 0 && 2 * Math.max(layout.housR, layout.flangeR) > spec.OD + 0.05;
      const atMinB = D.stages.every(s => s.b <= Math.max(RULE.bMin, RULE.bMinPerMod * s.m) + 1e-6);
      const outsideH = atMinB && spec.H > 0 && (layout.zFlange[1] - layout.zIn) > spec.H + 0.05;
      if (mountFailure || outsideOD || outsideH) {
        return { ok: false, deferred: true, D, bs, why: mountFailure?.note || (outsideOD ? '외경 상한 초과' : '높이 상한 초과') };
      }
    }

    let R;
    try { R = E.analyze(D); } catch (e) { return { ok: false, why: '계산 오류: ' + e.message, D, bs }; }
    if (R.errors && R.errors.length) return { ok: false, why: R.errors[0], D, bs, R };

    let L;
    try { L = PG.layout(R, D); } catch (e) { return { ok: false, why: '배치 계산 실패: ' + e.message, D, bs, R }; }
    const OD = 2 * Math.max(L.housR, L.flangeR);
    const H = L.zFlange[1] - L.zIn;

    let CK = C ? C.compute(R, D, {}) : {};
    // 사용자 지적 10 (2026-11-30): 결합 방식이 견본 비례 치수로 미달이면 후보를 버리지 않고 다른 결합 방식을 차례로 시도
    // (기어·베어링 계산과 무관 → 판정만 다시 계산). 순서는 자동설계 JOINT_ORDER와 같고, 바꾼 내역은 D.struct.jointAuto에 남긴다.
    if (C) for (const [id, key, order] of [['2-6', 's1motor', ['key', 'clamp', 'spline', 'flange', 'integral']], ['2-5', 'c1s2', ['spline', 'pin', 'key', 'press', 'integral']]]) {
      if (CK[id]?.ok !== false) continue;
      const was = D.struct[key];
      for (const v of order) {
        if (v === was) continue;
        D.struct[key] = v;
        const ck = C.compute(R, D, {});
        if (ck[id]?.ok !== false) { CK = ck; (D.struct.jointAuto ||= {})[key] = { from: was, to: v }; break; }
        D.struct[key] = was;
      }
    }
    const rawMount = CK['2-8']?.fit?.inner?.status || 'fail';
    const mountStatus = mapMountStatus(rawMount);
    const mountChecks = CK['2-8']?.fit?.inner?.checks || [];

    // BOM 질량 정밀 산출
    let mass = Infinity, bom;
    try {
      bom = PG.partsList(R, D);
      mass = bom.reduce((s, p) => s + (p.mass || 0) * (p.qty || 1), 0);
    } catch (e) { mass = Infinity; }

    // 단별 허용 토크 (공통 출력축 환산: 1단은 reducerCap 직사용, 2단 중간반복은 rated 안전율 근사, 최종확정 시 E.capacity 정밀계산)
    let stageCap;
    if (R.ctx.stages.length === 1) {
      stageCap = [{ stage: 1, out: R.reducerCap, own: R.reducerCap }];
    } else if (opts.fastStageCap) {
      stageCap = R.ctx.stages.map((s, k) => {
        const rr = (R.rated?.rows || []).filter(x => x.stage === k + 1);
        const minH = rr.length ? Math.min(...rr.map(x => (x.SH / D.req.SH) ** 2)) : 0;
        const minF = rr.length ? Math.min(...rr.map(x => x.SF / D.req.SF)) : 0;
        const out = Math.min(D.req.Trated * Math.min(minH, minF), R.bearingCap?.[k] ?? Infinity);
        const after = R.ctx.stages.slice(k + 1).reduce((v, x) => v * x.geo.ratio, 1);
        return { stage: k + 1, out, own: out / after };
      });
    } else {
      const op = { rpm: D.req.rpm, cycles: E.cyclesFor(D.req.lifeH) };
      stageCap = R.ctx.stages.map((s, k) => {
        const out = Math.min(E.capacity(R.ctx, op, D.req, k + 1), R.bearingCap?.[k] ?? Infinity);
        const after = R.ctx.stages.slice(k + 1).reduce((v, x) => v * x.geo.ratio, 1);
        return { stage: k + 1, out, own: out / after };
      });
    }
    const outCaps = stageCap.map(s => s.out);
    const balance = outCaps.length > 1 ? Math.min(...outCaps) / Math.max(Math.max(...outCaps), 1e-9) : 1;

    // 1단 동역학
    const dynamics = computeStage1Dynamics(R, D, L, PG, bom);

    // 필수 판정 집계 (원값 판정 — 반올림 전)
    const failMap = new Map();
    const addFail = (key, label, need, have, unit, bound, basis) => failMap.set(key, { key, label, need, have, unit, bound, basis });

    // 비상 토크(기본 3×)에서 치근 정적 굽힘 SF ≥ SFstat(기본 1.2) 필수 (치면 SH 참고)
    const rootAtLimit = gearRootAtLimit(R.ctx, D.req.Temerg > 0 ? D.req.Temerg : cand.lim.T_emerg, E, D.req.SFstat ?? 1.2);
    if (!rootAtLimit.ok) {
      addFail('gear:root-at-emerg', '비상 토크 치근 정적 굽힘',
        rootAtLimit.target, rootAtLimit.SF, '', 'min', 'ISO 6336-3 정적 YNT · 비상 SF ≥ 1.2 (사용자 Q3)');
    }

    for (const v of R.verdict) {
      if (isMandatoryVerdict(v) && !v.ok) {
        addFail(`verdict:${v.k}`, v.k, v.target, v.value, v.unit || '', 'min', RULE.src.sfsh);
      }
    }
    // 토크 기준 B: 출력 베어링 정격 외력 fs≥3 AND 비상(×3) 외력 fs≥1 + 수명 L10 필수 (M0는 점검 표시)
    if (cand.lim && cand.lim.hasExt && !cand.lim.extOk) {
      if (cand.lim.s0Ext < cand.lim.s0Req) {
        addFail('brg:fs', '출력 베어링 정격 외력 안전율 fs', cand.lim.s0Req, cand.lim.s0Ext, '', 'min', cand.lim.formulaSource);
      }
      if (cand.lim.s0Emerg < (cand.lim.s0EmergReq || 1)) {
        addFail('brg:fs-emerg', '출력 베어링 비상 외력 안전율 fs', cand.lim.s0EmergReq || 1, cand.lim.s0Emerg, '', 'min', cand.lim.formulaSource);
      }
      if (D.req.lifeH > 0 && cand.lim.L10hExt < D.req.lifeH) {
        addFail('brg:L10', '출력 베어링 외력 수명 L10', D.req.lifeH, cand.lim.L10hExt, 'h', 'min', cand.lim.formulaSource);
      }
    }
    if (spec.OD > 0 && OD > spec.OD + 0.05) {
      addFail('env:OD', '최대 외경', spec.OD, OD, 'mm', 'max', '요구 외형 제약');
    }
    if (spec.H > 0 && H > spec.H + 0.05) {
      addFail('env:H', '최대 높이', spec.H, H, 'mm', 'max', '요구 외형 제약');
    }
    for (let si = 0; si < D.stages.length; si++) {
      const st = D.stages[si], minB = Math.max(RULE.bMin, RULE.bMinPerMod * st.m);
      if (st.b < minB - 1e-6) {
        addFail(`gear:b-min-${si + 1}`, `${si + 1}단 치폭 b≥10m`, minB, st.b, 'mm', 'min', 'T29 사용자 규칙 (b ≥ 10·m)');
      }
    }
    if (mountStatus === 'fail') {
      const badChecks = mountChecks.filter(c => c.status === 'fail').map(c => c.label).join(', ');
      addFail('mount:2-8', `출력 베어링 장착(${badChecks || '미달'})`, 'pass', 'fail', '', 'status', 'checks.js 2-8 (제조사 치수)');
    }
    if (spec.hollow > 0) {
      for (const stg of R.ctx.stages) {
        const rm = stg.geo.rims?.[0];
        if (!rm || rm.error || rm.ratio < 1.2 - 1e-9) {
          addFail(`rim:S${stg.i + 1}`, `${stg.i + 1}단 썬 림두께 sR/ht`, 1.2, rm?.ratio ?? 0, '', 'min', RULE.src.rim);
        }
      }
    }
    if (!dynamics.speedOk) {
      addFail('dyn:vt1', '1단 피치선속도 vt1', RULE.vt1Max, dynamics.vt1, 'm/s', 'max', '가정값 (10 m/s)');
    }
    if (!dynamics.stiffOk) {
      addFail('dyn:stiff', '비틀림 강성', D.req.stiffMin, dynamics.stiffnessOut, 'N·m/arcmin', 'min', '요구 강성 제약');
    }
    // PG-IMP-2 ⑨: 포켓-이끝 겹침 · 축 결합 미달(2-5/2-6) · 핀 전단(PG-IMP-1 연동)
    for (const stg of R.ctx.stages) {
      const pWarn = (stg.carrier?.warnings || []).find(w => w.includes('포켓 모서리 R'));
      if (pWarn) addFail(`carrier:pocket-tip-${stg.i + 1}`, `${stg.i + 1}단 캐리어 포켓 R–유성 이끝 겹침`, 'pass', 'fail', '', 'status', 'carrier-geometry.js 포켓 R 간섭');
    }
    if (CK['2-5'] && CK['2-5'].ok === false) {
      addFail('joint:2-5', '2단 썬–1단 캐리어 결합 미달', 'pass', 'fail', '', 'status', 'checks.js 2-5');
    }
    if (CK['2-6'] && CK['2-6'].ok === false) {
      addFail('joint:2-6', '1단 썬–모터축 결합 미달', 'pass', 'fail', '', 'status', 'checks.js 2-6');
    }
    for (const cp of R.carrierPin || []) {
      if (Number.isFinite(cp.Sshear) && cp.Sshear < 1 - 1e-9) {
        addFail(`pin:shear-${cp.stage}`, `${cp.stage}단 유성 핀 전단 안전율`, 1, cp.Sshear, '', 'min', '핀 전단 강도(PG-IMP-1)');
      }
    }

    const fails = [...failMap.values()];
    const failKeys = new Set(failMap.keys());
    const fullyFeasible = fails.length === 0 && mountStatus === 'pass';

    const row = {
      ok: true,
      fullyFeasible,
      mountStatus,
      rawMountStatus: rawMount,
      mountPending: mountStatus === 'input',
      mountChecks,
      D, R, CK, L, cand,
      bearing: cand.bearing,
      bearingLimits: cand.lim,
      type: cand.type,
      beta: cand.beta,
      stages: D.stages.map((s, k) => ({
        stage: k + 1, m: s.m, s: s.s, p: s.p, R: R.ctx.stages[k].geo.parts[2].z, n: s.n,
        beta: s.beta, b: s.b, grade: s.grade,
        xs: s.xs, xp: s.xp, xr: s.xr,
        sunBore: s.sunBore,
        mat: D.materials[k * 3]?.family || 'NV',
      })),
      bs: D.stages.map(s => s.b),
      ratio: R.ratio,
      OD, H, mass,
      cap: R.reducerCap,
      staticCap: R.staticCap,
      rootAtLimit,
      gov: R.reducerGov,
      stageCap, balance, dynamics,
      fails, failKeys,
      failCount: fails.length,
      opts: { grade: opts.grade ?? D.stages[0].grade, carburize: !!opts.carburize, strictInteger: !!opts.strictInteger, hollowState: hollowStateOf(spec.hollow) },
    };
    row.modTier = designModTier(row.stages);
    row.modTierLabel = modTierLabel(row.modTier);
    row.supplyTier = bearingSupplyTier(row.bearing);
    row.lightSupplyTier = bearingLightSupplyTier(row.bearing);
    row.supplyLabel = bearingSupplyLabel(row.supplyTier);
    row.gearKey = gearComboKey(row);
    row.canonicalKey = canonicalKeyOf(row);
    return row;
  }

  function gearComboKey(r) {
    return `${r.type}|${r.beta}|` + r.stages.map(s => `${s.m}:${s.s}:${s.p}:${s.R}:${s.n}:${s.beta ?? r.beta}`).join('+');
  }

  function canonicalKeyOf(r) {
    const sPart = r.stages.map(s =>
      `${s.beta}:${s.m}:${s.s}:${s.p}:${s.R}:${s.n}:${q4(s.xs)}:${q4(s.xp)}:${q4(s.xr)}:${q4(s.b)}:${s.mat}:${s.grade}`
    ).join('+');
    return `${bearingId(r.bearing)}|${r.type}|${sPart}|${r.opts.strictInteger ? 'I' : 'R'}|${r.opts.hollowState}`;
  }

  // ---- R-T3/R-T7 채택 불변 규칙: 기존 통과 필수 항목 신규 미달 0건 + pass→input 차단
  function noRegression(prev, alt) {
    if (!alt || !alt.ok) return false;
    if (prev.mountStatus === 'pass' && alt.mountStatus !== 'pass') return false;
    if (prev.mountStatus === 'input' && alt.mountStatus === 'fail') return false;
    for (const k of alt.failKeys) {
      if (!prev.failKeys.has(k)) return false; // 기존에 통과했던 필수 항목이 새로 미달됨 → 거부
    }
    return alt.failCount <= prev.failCount;
  }

  function sameTeethAndRatio(prev, alt) {
    if (prev.stages.length !== alt.stages.length) return false;
    for (let i = 0; i < prev.stages.length; i++) {
      const a = prev.stages[i], b = alt.stages[i];
      if (a.m !== b.m || a.s !== b.s || a.p !== b.p || a.R !== b.R || a.n !== b.n) return false;
    }
    return Math.abs(prev.ratio - alt.ratio) < 1e-9;
  }

  // ---- Stage 4: 치폭 배분·밸런스 + 재검토 (단계 20, 22)
  async function tuneAndRework(base, spec, cand, passOpts, env, checkpoint) {
    await checkpoint();
    const { E } = env;
    const cosB = Math.cos(cand.beta * RAD);
    const d1Of = s => (s.m / cosB) * Math.min(s.s, s.p);
    const bMinOf = s => Math.max(RULE.bMin, r05(RULE.bMinPerMod * s.m));
    const bMaxOf = s => Math.max(bMinOf(s), r05(RULE.bPerD1 * d1Of(s)));
    const clampB = (s, v) => Math.min(bMaxOf(s), Math.max(bMinOf(s), r05(v)));

    // 초기 치폭 추정 (의뢰 정격 토크 기준)
    const Ttarget = base.req?.Trated > 0 ? base.req.Trated : (cand.lim.T_rated || 20);
    let bs = cand.stages.map((s, k) => {
      const after = cand.stages.slice(k + 1).reduce((v, x) => v * x.ratio, 1);
      const p6 = stageProxy(s, 6, cand.beta) * after;
      return clampB(s, 6 * Ttarget / Math.max(p6, 1e-9));
    });

    // 0.1ms 사전 높이 맞춤 (E.prepare + PG.layout): 첫 E.analyze 호출 전에 치폭 합을 H_avail 안으로 보정
    if (spec.H > 0) {
      const Dpre = buildDesign(base, spec, cand, bs, passOpts, E);
      const ctxPre = E.prepare(Dpre);
      if (!ctxPre.errors?.length) {
        try {
          const Lpre = env.PG.layout({ ctx: ctxPre }, Dpre);
          const Hpre = Lpre.zFlange[1] - Lpre.zIn;
          if (Hpre > spec.H + 0.05) {
            const Hfixed = Hpre - bs.reduce((a, b) => a + b, 0);
            const Havail = Math.max(cand.stages.reduce((acc, s) => acc + bMinOf(s), 0), spec.H - Hfixed);
            const tot = bs.reduce((a, b) => a + b, 0);
            const ratioH = Havail / Math.max(tot, 1e-9);
            bs = bs.map((b, k) => clampB(cand.stages[k], f05(b * ratioH)));
          }
        } catch (e) { }
      }
    }

    // 높이 제약이 있으면 초기 치폭 합이 H_avail을 넘지 않게 축소
    const buildEval = async (w, o, deferMountFail = false) => {
      await checkpoint();
      const D = buildDesign(base, spec, cand, w, o, E);
      return evaluateDesign(D, spec, cand, w, { ...o, fastStageCap: true, deferMountFail }, env);
    };

    let curOpts = { ...passOpts };
    let best = await buildEval(bs, curOpts, true);
    if (!best.ok) return best;

    // 장착 불가 또는 외경 불가 등 치폭 조정으로 해결 불가한 후보는 즉시 반환
    if (best.mountStatus === 'fail' || best.failKeys.has('env:OD')) return best;

    // 1) 목표 토크 맞춤 반복 (최대 maxBalanceIters회; 사전 높이 보정 완료)
    for (let it = 0; it < RULE.maxBalanceIters; it++) {
      let nb = bs.slice();
      if (spec.H > 0 && best.H > spec.H + 0.05) {
        const excess = best.H - spec.H;
        const tot = bs.reduce((a, b) => a + b, 0);
        nb = bs.map((b, k) => clampB(cand.stages[k], b - excess * (b / Math.max(tot, 1e-9)) - 0.5));
      } else {
        const weakCap = Math.min(...best.stageCap.map(s => s.out));
        if (weakCap >= Ttarget && best.balance >= RULE.balanceMinRatio) break;
        nb = cand.stages.map((s, k) => {
          const capK = Math.max(best.stageCap[k].out, 1e-6);
          const scale = Math.min(2.2, Math.max(0.65, Ttarget / capK));
          return clampB(s, bs[k] * scale);
        });
        if (spec.H > 0) {
          const Hfixed = best.H - bs.reduce((a, b) => a + b, 0);
          const Havail = Math.max(cand.stages.reduce((acc, s) => acc + bMinOf(s), 0), spec.H - Hfixed);
          const sumNb = nb.reduce((a, b) => a + b, 0);
          if (sumNb > Havail) {
            const ratioH = Havail / sumNb;
            nb = nb.map((b, k) => clampB(cand.stages[k], f05(b * ratioH)));
          }
        }
      }
      if (nb.every((v, k) => v === bs[k])) break;
      const alt = await buildEval(nb, curOpts);
      if (alt.ok && sameTeethAndRatio(best, alt) && (
        (best.failKeys.has('env:H') && !alt.failKeys.has('env:H') && noRegression({ ...best, failKeys: new Set([...best.failKeys]) }, alt)) ||
        (noRegression(best, alt) && (alt.failCount < best.failCount || alt.cap > best.cap * (1 + RULE.improveThreshold) || (alt.fullyFeasible && best.fullyFeasible && alt.balance > best.balance + 0.05 && alt.mass < best.mass)))
      )) {
        best = alt; bs = nb;
      } else break;
    }

    // 2) 2단 강도 밸런스 (강한 단 치폭 → 약한 단 이동, 총 치폭 유지)
    const balanceTwoStage = async () => {
      if (bs.length !== 2 || best.failKeys.has('env:H') || !(best.cap >= Ttarget * 0.4)) return;
      const [c0, c1] = best.stageCap.map(s => s.out);
      if (best.fullyFeasible && Math.min(c0, c1) / Math.max(c0, c1, 1e-9) >= RULE.balanceMinRatio) return;
      const weak = c0 <= c1 ? 0 : 1, strong = 1 - weak;
      const step0 = Math.min(2, Math.max(0.5, r05(bs[strong] * 0.2)));
      const steps = best.cap >= Ttarget * 0.85 ? [...new Set([step0, 1.0])] : [step0];
      for (const step of steps.filter(x => x > 0 && bs[strong] - x >= bMinOf(cand.stages[strong]) - 1e-9)) {
        const nb = bs.slice();
        nb[strong] = +(nb[strong] - step).toFixed(1);
        nb[weak] = clampB(cand.stages[weak], nb[weak] + step);
        if (nb.every((v, k) => v === bs[k])) continue;
        const alt = await buildEval(nb, curOpts);
        if (alt.ok && sameTeethAndRatio(best, alt) && noRegression(best, alt) &&
            (alt.failCount < best.failCount || alt.cap > best.cap * (1 + RULE.improveThreshold))) {
          best = alt; bs = nb;
          break;
        }
      }
    };
    await balanceTwoStage();

    // 단별 정격 강도만으로 잡은 치폭이 수명에 모자라면 유성 3개 후보의 약한 단에 남은 축방향 공간을 쓴다.
    if (cand.stages.every(s => s.n === 3)) {
      const lifeKey = 'verdict:부하 스펙트럼 수명 (기어)';
      const ratingKey = 'verdict:정격 토크 · 목표 수명 (기어)';
      for (let it = 0; it < RULE.maxBalanceIters && !best.fullyFeasible; it++) {
        const { gov, minLife } = best.R.spectrum;
        if (!gov || !best.failKeys.has(lifeKey) || best.fails.some(f => f.key !== lifeKey && f.key !== ratingKey)) break;
        const weak = gov.stage - 1;
        const headroom = spec.H > 0 ? f05(spec.H + 0.05 - best.H) : RULE.whatIfWidthDelta;
        const needDelta = best.cap > 0 && Ttarget > best.cap ? r05(bs[weak] * (Ttarget / best.cap - 1) + 0.5) : RULE.whatIfWidthDelta;
        const step = Math.min(Math.max(RULE.whatIfWidthDelta, needDelta), headroom);
        const nb = bs.slice();
        nb[weak] = clampB(cand.stages[weak], bs[weak] + step);
        if (nb[weak] <= bs[weak]) break;
        const alt = await buildEval(nb, curOpts);
        if (!alt.ok || !sameTeethAndRatio(best, alt) || !noRegression(best, alt) || !(alt.R.spectrum.minLife > minLife)) break;
        best = alt;
        bs = nb;
      }
    }

    // 3) 단계 22 재검토 (최대 maxReworkIters회): 미충족 후보(실현가능권 cap ≥ 0.55·Ttarget)에 대해 전위 최적화 → 5급 → 침탄(외치, m>0.4)
    let reworkCount = 0;
    const canImprove = () => !best.fullyFeasible && !best.failKeys.has('env:H') && best.cap >= Ttarget * 0.55;
    if (passOpts.allowShift && canImprove() && cand.type !== 'shared' && E.shiftCandidates && reworkCount < RULE.maxReworkIters) {
      reworkCount++;
      const Dt = clone(best.D);
      let mod = false;
      for (let i = 0; i < Dt.config.stages; i++) {
        await checkpoint();
        const sc = E.shiftCandidates(Dt, i, 'slide')?.list?.[0];
        if (sc && Number.isFinite(sc.xs) && Number.isFinite(sc.xp)) {
          Dt.stages[i].xs = +sc.xs.toFixed(4);
          Dt.stages[i].xp = +sc.xp.toFixed(4);
          Dt.stages[i].autoRingShift = true;
          Dt.stages[i].r = null;
          mod = true;
        }
      }
      if (mod) {
        await checkpoint();
        const alt = evaluateDesign(Dt, spec, cand, bs, { ...curOpts, fastStageCap: true }, env);
        if (alt.ok && sameTeethAndRatio(best, alt) && noRegression(best, alt) &&
            (alt.failCount < best.failCount || alt.cap > best.cap * (1 + RULE.improveThreshold))) {
          best = alt;
        }
      }
    }

    // 6급으로 강도 미달 시 5급(호브+이온질화 Q15 한계) 대안 비교
    const hasGearFail = () => best.fails.some(f => f.key.startsWith('verdict:') && !/베어링|핀/.test(f.key));
    if (RULE.autoGrade5 && canImprove() && hasGearFail() && (curOpts.grade ?? best.D.stages[0].grade) > 5 && reworkCount < RULE.maxReworkIters) {
      reworkCount++;
      const o5 = { ...curOpts, grade: 5 };
      const alt = await buildEval(bs, o5);
      if (alt.ok && noRegression(best, alt) && (alt.failCount < best.failCount || alt.cap > best.cap * (1 + RULE.improveThreshold))) {
        best = alt; curOpts = o5;
        if (!best.fullyFeasible) await balanceTwoStage();
      }
    }

    // 여전히 강도 미달이고 m > 0.4이면 외치 침탄(Eh, 링 NV 유지) 대안 비교
    if (canImprove() && hasGearFail() && spec.allowCarburize !== false && cand.stages.some(s => s.m > 0.4) && !curOpts.carburize && reworkCount < RULE.maxReworkIters) {
      reworkCount++;
      const oC = { ...curOpts, carburize: true };
      const alt = await buildEval(bs, oC);
      if (alt.ok && noRegression(best, alt) && (alt.failCount < best.failCount || alt.cap > best.cap * (1 + RULE.improveThreshold))) {
        best = alt; curOpts = oC;
        if (!best.fullyFeasible) await balanceTwoStage();
      }
    }

    return best;
  }

  // ---- Stage 5-A: 미달 / 오버 근거표 (단계 24)
  function buildEvidence(r, baseReq) {
    const items = [];
    const push = (id, label, bound, reqVal, calcVal, unit, status, basis) => {
      let pct = null;
      if (Number.isFinite(reqVal) && reqVal > 0 && Number.isFinite(calcVal)) {
        pct = q4(100 * (calcVal - reqVal) / reqVal);
      }
      items.push({ id, label, bound, req: serializeMetric(reqVal, 'unbounded'), calc: serializeMetric(calcVal, 'endurance'), unit, deltaPct: pct, status, basis });
    };

    // 토크 기준 B: 요구 정격 vs 감속기 허용토크 · 비상 치근 SF · 베어링 M0 점검
    const Treq = r.D.req.Trated > 0 ? r.D.req.Trated : (baseReq?.Trated || 0);
    const capStatus = r.cap < Treq ? 'under' : (Treq > 0 && r.cap > Treq * RULE.overRatio ? 'over' : 'ok');
    push('cap_request', '감속기 허용 정격 vs 요구 정격', 'min', Treq, r.cap, 'N·m', capStatus, '토크 기준 B (정격=의뢰)');
    push('root_at_emerg', `비상 토크(${r.D.req.Temerg} N·m) 치근 정적 굽힘 SF`, 'min', 1, r.rootAtLimit.SF, '',
      r.rootAtLimit.ok ? 'ok' : 'under', 'ISO 6336-3 정적 YNT · 토크 기준 B');
    push('brg_M0_check', '출력 베어링 M0 (참고·점검)', 'min', 0, r.bearingLimits.M0, 'N·m', 'ok', 'M0 = C0·dp/2000 (점검 표시)');

    const rows = r.R.rated?.rows || [];
    if (rows.length) {
      const shMin = Math.min(...rows.map(x => x.SH));
      const sfMin = Math.min(...rows.map(x => x.SF));
      push('SH', '최소 치면 안전율 SH', 'min', r.D.req.SH, shMin, '', shMin < r.D.req.SH ? 'under' : (shMin > r.D.req.SH * RULE.overRatio ? 'over' : 'ok'), RULE.src.sfsh);
      push('SF', '최소 치근 안전율 SF', 'min', r.D.req.SF, sfMin, '', sfMin < r.D.req.SF ? 'under' : (sfMin > r.D.req.SF * RULE.overRatio ? 'over' : 'ok'), RULE.src.sfsh);
    }

    // 수명 (무부하 vs 내구한계 무한수명 구분)
    const minLife = r.R.spectrum?.minLife;
    const loaded = r.D.req.Trated > 0;
    const lifeCalc = Number.isFinite(minLife) ? q4(minLife) : serializeMetric(minLife, loaded ? 'endurance' : 'load_zero');
    const lifeSt = (Number.isFinite(minLife) && minLife < r.D.req.lifeH) ? 'under' : 'ok';
    items.push({ id: 'lifeH', label: '예측 기어 수명', bound: 'min', req: q4(r.D.req.lifeH), calc: lifeCalc, unit: 'h', deltaPct: Number.isFinite(minLife) && r.D.req.lifeH > 0 ? q4(100 * (minLife - r.D.req.lifeH) / r.D.req.lifeH) : null, status: lifeSt, basis: 'ISO 6336-6 S-N' });

    // 출력 베어링 외력 s0 (무부하 vs 하중)
    const s0ob = r.R.outBearing?.governing?.s0;
    const hasExt = r.bearingLimits.hasExt;
    const s0Calc = Number.isFinite(s0ob) ? q4(s0ob) : serializeMetric(s0ob, hasExt ? 'unbounded' : 'load_zero');
    const s0St = (hasExt && Number.isFinite(s0ob) && s0ob < r.D.req.s0) ? 'under' : 'ok';
    items.push({ id: 'ob_s0', label: '출력 베어링 정적 안전율 s0', bound: 'min', req: q4(r.D.req.s0), calc: s0Calc, unit: '', deltaPct: Number.isFinite(s0ob) ? q4(100 * (s0ob - r.D.req.s0) / r.D.req.s0) : null, status: s0St, basis: r.bearingLimits.formulaSource });

    // 외형 (상한)
    if (r.D.req.Dmax > 0) push('OD', '외경 Ø', 'max', r.D.req.Dmax, r.OD, 'mm', r.OD > r.D.req.Dmax + 0.05 ? 'over_limit' : 'ok', '외형 상한');
    if (r.D.req.Lmax > 0) push('H', '축방향 길이', 'max', r.D.req.Lmax, r.H, 'mm', r.H > r.D.req.Lmax + 0.05 ? 'over_limit' : 'ok', '외형 상한');

    // 장착 상태 (2-8)
    items.push({
      id: 'mount_2_8', label: '출력 베어링 장착 (2-8)', bound: 'status',
      req: 'pass', calc: r.mountStatus, unit: '', deltaPct: null,
      status: r.mountStatus === 'pass' ? 'ok' : (r.mountStatus === 'input' ? 'pending' : 'under'),
      basis: 'checks.js 2-8 (raw ok→pass)',
    });

    // 1단 속도 (상한)
    push('vt1', '1단 피치선속도 vt1', 'max', RULE.vt1Max, r.dynamics.vt1, 'm/s', r.dynamics.vt1 > RULE.vt1Max ? 'over_limit' : 'ok', '가정값 (10 m/s)');

    // 모듈 우선순위 (D009 추가 규칙)
    items.push({
      id: 'mod_tier', label: '모듈 우선순위', bound: 'status',
      req: '모듈 1순위 (0.4·0.6)', calc: `${r.modTierLabel} (${r.stages.map(s => 'm' + s.m).join('+')})`,
      unit: '', deltaPct: null, status: 'ok', basis: RULE.src.modPriority,
    });
    return items;
  }

  // ---- Stage 5-B: What-if 정량 개선 시뮬레이션 (단계 27, 실제 설계 재판정)
  async function runWhatIf(row, base, spec, env, allBearings, signal) {
    if (row.fullyFeasible) return [];
    const results = [];
    const baseCap = row.cap, baseMass = row.mass;

    const tryAction = async (action, mutator, basis) => {
      checkAbort(signal);
      await yieldTick();
      checkAbort(signal);
      const res = mutator();
      if (!res || !res.ok) {
        results.push({ action, applied: false, feasible: false, basis, note: res?.why || '기하·조립 조건 불가' });
        return;
      }
      results.push({
        action, applied: true,
        feasible: res.fullyFeasible,
        mountStatus: res.mountStatus,
        ratio: q4(res.ratio),
        OD: q4(res.OD), H: q4(res.H),
        cap: q4(res.cap), deltaCap: q4(res.cap - baseCap),
        lifeH: serializeMetric(res.R.spectrum?.minLife, res.D.req.Trated > 0 ? 'endurance' : 'load_zero'),
        massG: q4(res.mass * 1000), deltaMassG: q4((res.mass - baseMass) * 1000),
        failCount: res.failCount,
        basis,
      });
    };

    // 1) 유성 개수 +1 (지배 단 우선)
    await tryAction('유성 개수 +1', () => {
      const Dt = clone(row.D);
      const gi = row.stageCap.reduce((mi, s, i, a) => s.out < a[mi].out ? i : mi, 0);
      const st = Dt.stages[gi];
      const nNew = st.n + 1;
      const Rz = row.stages[gi].R;
      if ((st.s + Rz) % nNew !== 0) return { ok: false, why: `(S+R)=${st.s + Rz}이 n=${nNew}로 나누어 떨어지지 않음` };
      if ((st.s + st.p) * Math.sin(PI / nNew) <= st.p + RULE.adjMargin) return { ok: false, why: `n=${nNew} 인접 유성 간섭` };
      st.n = nNew;
      return evaluateDesign(Dt, spec, row.cand, Dt.stages.map(x => x.b), { ...row.opts, fastStageCap: true }, env);
    }, '사양 14 (등간격·인접간섭 재검증)');

    // 2) 지배 단 치폭 +2 mm
    await tryAction(`지배 단 치폭 +${RULE.whatIfWidthDelta} mm`, () => {
      const Dt = clone(row.D);
      const gi = row.stageCap.reduce((mi, s, i, a) => s.out < a[mi].out ? i : mi, 0);
      Dt.stages[gi].b = +(Dt.stages[gi].b + RULE.whatIfWidthDelta).toFixed(1);
      return evaluateDesign(Dt, spec, row.cand, Dt.stages.map(x => x.b), { ...row.opts, fastStageCap: true }, env);
    }, '탐색 가정값 (+2 mm, 외형·장착 동시 재판정)');

    // 3) 모듈 한 단계 상향 (동일 잇수비 유지, 외형 허용 내)
    await tryAction('지배 단 모듈 1단계 상향', () => {
      const Dt = clone(row.D);
      const gi = row.stageCap.reduce((mi, s, i, a) => s.out < a[mi].out ? i : mi, 0);
      const curM = Dt.stages[gi].m;
      const nextM = RULE.mods.find(m => m > curM + 1e-9);
      if (!nextM) return { ok: false, why: `최대 표준 모듈(${curM}) 도달` };
      if (Dt.config.sharedRing) Dt.stages.forEach(s => { s.m = nextM; });
      else Dt.stages[gi].m = nextM;
      return evaluateDesign(Dt, spec, row.cand, Dt.stages.map(x => x.b), { ...row.opts, fastStageCap: true }, env);
    }, '사용자 Q15 표준 모듈');

    // 4) 정밀도 5급
    await tryAction('정밀도 ISO 5급', () => {
      if (row.D.stages.every(s => s.grade <= 5)) return { ok: false, why: '이미 ISO 5급 기준 적용' };
      const Dt = clone(row.D);
      Dt.stages.forEach(s => { s.grade = 5; });
      return evaluateDesign(Dt, spec, row.cand, Dt.stages.map(x => x.b), { ...row.opts, grade: 5, fastStageCap: true }, env);
    }, '사용자 Q15 (호브+이온질화 5~6급, 성적서 확인 필요)');

    // 5) 침탄 (Eh, m > 0.4 외치만, 링 NV 유지)
    await tryAction('외치 침탄(Eh, 링 NV 유지)', () => {
      if (row.stages.every(s => s.m <= 0.4)) return { ok: false, why: 'm≤0.4는 연삭 불가(Q15)' };
      const Dt = clone(row.D);
      Dt.materials = Dt.materials.map((mat, idx) => {
        const stIdx = Math.floor(idx / 3), pIdx = idx % 3;
        const st = Dt.stages[stIdx] || Dt.stages[0];
        if (pIdx < 2 && st.m > 0.4) return { family: 'Eh', surfaceHRC: 60, coreHRC: 34, depth: +(Math.min(0.2, 0.1 + 0.15 * st.m)).toFixed(2) };
        return mat;
      });
      return evaluateDesign(Dt, spec, row.cand, Dt.stages.map(x => x.b), { ...row.opts, carburize: true, fastStageCap: true }, env);
    }, RULE.src.q15);

    // 6) 상위 출력 베어링 1단계 (C0 더 큰 공식 확인 베어링)
    await tryAction('출력 베어링 1단계 상향', () => {
      const next = allBearings
        .filter(b => isVerifiedBearing(b) && autoBearingFits(b, spec) && b.C0 > row.bearing.C0 * 1.05)
        .map(b => ({ b, lim: evaluateBearingLimits(b, { ...base.req, ratio: spec.ratio }) }))
        .filter(({ lim }) => lim.extOk)
        .sort((a, b) => bearingSupplyTier(a.b) - bearingSupplyTier(b.b) || a.b.D - b.b.D ||
          a.b.C0 - b.b.C0 || bearingId(a.b).localeCompare(bearingId(b.b)))[0];
      if (!next) return { ok: false, why: '외형·외력·수명을 충족하는 상위 공식 베어링 없음' };
      const { b: nextB, lim: lim2 } = next;
      const cand2 = { ...row.cand, bearing: nextB, lim: lim2 };
      const Dt = buildDesign(base, spec, cand2, row.bs, row.opts, env.E);
      return evaluateDesign(Dt, spec, cand2, row.bs, { ...row.opts, fastStageCap: true }, env);
    }, '베어링 카탈로그 (외형·장착 동시 재판정)');

    return results;
  }

  // ---- Stage 5-C: 대표안 3축 선택 (베어링 규칙 C: ① 표준=중간 ② 경량=최소 ③ 고토크=외경 제약 내 최대 · 무전위 우선)
  function cmpStandard(a, b) {
    if (a.fullyFeasible !== b.fullyFeasible) return Number(b.fullyFeasible) - Number(a.fullyFeasible);
    if (a.failCount !== b.failCount) return a.failCount - b.failCount;
    if (a.mountPending !== b.mountPending) return Number(a.mountPending) - Number(b.mountPending);
    if (a.fullyFeasible && b.fullyFeasible) {
      const shiftDiff = Number(Boolean(a.shiftApplied)) - Number(Boolean(b.shiftApplied));
      if (shiftDiff) return shiftDiff;
      const threeDiff = Number(b.stages.every(s => s.n === 3)) - Number(a.stages.every(s => s.n === 3));
      if (threeDiff) return threeDiff;
    }
    const mtDiff = (a.modTier || 9) - (b.modTier || 9);
    if (mtDiff !== 0) return mtDiff;
    const nA = a.stages.reduce((v, s) => v + s.n, 0);
    const nB = b.stages.reduce((v, s) => v + s.n, 0);
    if (nA !== nB) return nA - nB;
    const bDiff = compareQuantized(b.balance, a.balance, 1e4);
    if (bDiff !== 0) return bDiff;
    const cDiff = compareQuantized(b.cap, a.cap, 1e4);
    if (cDiff !== 0) return cDiff;
    return a.canonicalKey.localeCompare(b.canonicalKey);
  }

  function cmpLightweight(a, b) {
    if (a.fullyFeasible !== b.fullyFeasible) return Number(b.fullyFeasible) - Number(a.fullyFeasible);
    if (a.failCount !== b.failCount) return a.failCount - b.failCount;
    if (a.mountPending !== b.mountPending) return Number(a.mountPending) - Number(b.mountPending);
    if (a.fullyFeasible && b.fullyFeasible && Boolean(a.shiftApplied) !== Boolean(b.shiftApplied)) {
      return Number(Boolean(a.shiftApplied)) - Number(Boolean(b.shiftApplied));
    }
    const mDiff = Number(a.mass > b.mass) - Number(a.mass < b.mass);
    if (mDiff !== 0) return mDiff;
    const dDiff = compareQuantized(a.OD, b.OD, 10);
    if (dDiff !== 0) return dDiff;
    const mtDiff = (a.modTier || 9) - (b.modTier || 9);
    if (mtDiff !== 0) return mtDiff;
    const jDiff = compareQuantized(a.dynamics.J_eq, b.dynamics.J_eq, 1e9);
    if (jDiff !== 0) return jDiff;
    const eDiff = compareQuantized(b.dynamics.eta1 || 0, a.dynamics.eta1 || 0, 1e5);
    if (eDiff !== 0) return eDiff;
    return a.canonicalKey.localeCompare(b.canonicalKey);
  }

  function cmpHighTorque(a, b) {
    if (a.fullyFeasible !== b.fullyFeasible) return Number(b.fullyFeasible) - Number(a.fullyFeasible);
    if (a.failCount !== b.failCount) return a.failCount - b.failCount;
    if (a.mountPending !== b.mountPending) return Number(a.mountPending) - Number(b.mountPending);
    if (a.fullyFeasible && b.fullyFeasible && Boolean(a.shiftApplied) !== Boolean(b.shiftApplied)) {
      return Number(Boolean(a.shiftApplied)) - Number(Boolean(b.shiftApplied));
    }
    const mtDiff = (a.modTier || 9) - (b.modTier || 9);
    if (mtDiff !== 0) return mtDiff;
    const cDiff = Number(b.cap > a.cap) - Number(b.cap < a.cap);
    if (cDiff !== 0) return cDiff;
    const dDiff = compareQuantized(b.OD, a.OD, 10);
    if (dDiff !== 0) return dDiff;
    const kDiff = compareQuantized(b.dynamics.stiffnessOut || 0, a.dynamics.stiffnessOut || 0, 1e4);
    if (kDiff !== 0) return kDiff;
    return a.canonicalKey.localeCompare(b.canonicalKey);
  }

  function dedupeByGearCombo(rows) {
    const bestByGear = new Map();
    for (const r of rows) {
      const prev = bestByGear.get(r.gearKey);
      if (!prev) { bestByGear.set(r.gearKey, r); continue; }
      // R-T26: 충족 여부 최우선 → 상위 수급 순위(작은 supplyTier) 보존 → 표준 비교기 (하위 순위가 상위 충족안을 대체 금지)
      const better =
        (r.fullyFeasible !== prev.fullyFeasible) ? r.fullyFeasible
          : ((r.supplyTier || 6) !== (prev.supplyTier || 6)) ? ((r.supplyTier || 6) < (prev.supplyTier || 6))
            : (cmpStandard(r, prev) < 0);
      if (better) bestByGear.set(r.gearKey, r);
    }
    return [...bestByGear.values()];
  }

  const recommendationRoles = [
    ['standard', '표준 균형'],
    ['light', '저관성·고효율·경량'],
    ['high', '고토크·고강성'],
  ];

  function representativeKey(r) {
    if (!r.stages.every(s => Number.isInteger(s.s) && Number.isInteger(s.p) && Number.isInteger(s.R))) return r.gearKey;
    return JSON.stringify([Math.round(r.OD * 10), r.stages.map(s => [s.s, s.p, s.R])]);
  }

  function standardRole(row, rows) {
    const counts = row.stages.map(s => s.n);
    const label = counts.every(n => n === counts[0]) ? 'n=' + counts[0] : '단별 n=' + counts.join('/');
    const sameODThree = rows.filter(r => Math.abs(r.OD - row.OD) <= 0.05 && r.stages.every(s => s.n === 3));
    const fallback = counts.some(n => n !== 3) && sameODThree.length && sameODThree.every(r => !r.fullyFeasible)
      ? ': 동일 외경 n=3 미달' : '';
    return '표준 균형 (' + label + fallback + ')';
  }

  function pickRepresentativeTop(rows, topN) {
    const feasible = rows.filter(r => r.fullyFeasible);
    const used = new Set();
    const available = r => !used.has(representativeKey(r));
    const bySupply = (a, b) => (a.supplyTier ?? 6) - (b.supplyTier ?? 6);
    const lightTier = r => r.lightSupplyTier ?? (r.bearing ? bearingLightSupplyTier(r.bearing) : r.supplyTier ?? 6);

    const light = feasible.slice().sort((a, b) => lightTier(a) - lightTier(b) || cmpLightweight(a, b))[0];
    if (light) used.add(representativeKey(light));
    // 지배 금지: 경량안보다 무거운 안은 정격이 엄격히 높아야 한다 (같거나 낮으면 경량안이 우월)
    const beatsLight = r => !light || (r.mass >= light.mass && r.cap > light.cap + 1e-3);
    const general = feasible.filter(r => !r.lightOnly);
    const high = general.filter(r => available(r) && beatsLight(r)).sort((a, b) => bySupply(a, b) || cmpHighTorque(a, b))[0];
    if (high) used.add(representativeKey(high));

    const midpoint = light && high ? (light.OD + high.OD) / 2 : null;
    // ① 고토크 정격 > 표준 정격 (엄격 초과): 같은 정격의 중복 역할 방지 — 엄격 미만 표준 후보 없으면 고토크안을 표준으로 두고 고토크 공석("대안 없음")
    let finalHigh = high;
    let standard = general.filter(r => available(r) && beatsLight(r) && (!high || r.cap < high.cap - 1e-3))
      .sort((a, b) => bySupply(a, b) ||
        (midpoint == null ? 0 : compareQuantized(Math.abs(a.OD - midpoint), Math.abs(b.OD - midpoint), 10)) ||
        cmpStandard(a, b))[0];
    if (!standard && high) {
      // 고토크보다 낮은 정격의 별도 표준안이 없으면 high를 표준 균형으로 승격하고 고토크는 공석("대안 없음") 처리
      standard = high;
      finalHigh = undefined;
    }

    const choices = { standard, light, high: finalHigh };
    // 역할 부여 전 불변식: 경량안 질량 최소 · 고토크안 정격 > 표준 정격 · 대표키 중복 없음. 위반 역할은 공석(missingRoles) 처리.
    const keys = new Set();
    const selected = recommendationRoles.flatMap(([roleId, title]) => {
      const row = choices[roleId];
      if (!row) return [];
      const key = representativeKey(row);
      const violates = keys.has(key) ||
        (roleId !== 'light' && light && (row.mass < light.mass || row.cap <= light.cap + 1e-3)) ||
        (roleId !== 'high' && finalHigh && row.cap >= finalHigh.cap - 1e-3);
      if (violates) return [];
      keys.add(key);
      used.add(key);
      return [{ ...row, roleId, role: roleId === 'standard' ? standardRole(row, rows) : title }];
    });

    const rest = dedupeByGearCombo(rows)
      .sort((a, b) => Number(b.fullyFeasible) - Number(a.fullyFeasible) || bySupply(a, b) || cmpStandard(a, b));
    for (const row of rest) {
      if (selected.length >= topN) break;
      if (row.lightOnly || !available(row)) continue;
      used.add(representativeKey(row));
      selected.push({ ...row, role: row.fullyFeasible ? '추가 충족안' : (row.mountPending ? '장착 확인 필요' : '근접 미달안') });
    }
    return selected;
  }

  function lighterSeparateComparison(rows) {
    const shared = rows.filter(r => r.fullyFeasible && r.type === 'shared').sort(cmpLightweight);
    if (!shared.length) return null;
    const separate = rows.filter(r => r.fullyFeasible && r.type === 'sep').sort(cmpLightweight);
    for (const row of separate) {
      const baseline = shared.find(s => bearingId(s.bearing) === bearingId(row.bearing)) || shared[0];
      if (row.mass >= baseline.mass) continue;
      const summarize = r => ({
        bearing: bearingName(r.bearing), OD: r.OD, H: r.H, massG: r.mass * 1000, cap: r.cap,
        teeth: r.stages.map(s => [s.s, s.p, s.R].join('/')).join(' · '),
      });
      return { shared: summarize(baseline), separate: summarize(row) };
    }
    return null;
  }

  // ---- Stage 6: 불변량 검증
  function verifyInvariants(row, spec, strictInteger, env) {
    const errs = [];
    for (const s of row.stages) {
      if ((s.s + s.R) % s.n !== 0) errs.push(`조립 조건 위반 (${s.s}+${s.R})%${s.n}`);
      if (strictInteger && (s.R % s.s !== 0)) errs.push(`정수비 위반 ${s.R}%${s.s}`);
      if (s.R > RULE.maxRingTeeth) errs.push(`링기어 잇수 상한 초과 Zr=${s.R}>${RULE.maxRingTeeth}`);
      if (!Number.isFinite(s.m) || !Number.isFinite(s.b)) errs.push('치수 NaN');
    }
    if (!Number.isFinite(row.cap) || !Number.isFinite(row.OD) || !Number.isFinite(row.H) || !Number.isFinite(row.mass)) {
      errs.push('출력 지표 NaN/Infinity');
    }
    if (spec.hollow > 0 && row.fullyFeasible) {
      for (const stg of row.R.ctx.stages) {
        if ((stg.geo.rims?.[0]?.ratio ?? 0) < 1.2 - 1e-6) errs.push('중공 썬 림 sR/ht < 1.2');
      }
    }
    // BOM 질량 동기화 재검증
    try {
      const mRecalc = env.PG.partsList(row.R, row.D).reduce((s, p) => s + (p.mass || 0) * (p.qty || 1), 0);
      if (Math.abs(mRecalc - row.mass) > 1e-6) errs.push(`질량 불일치 ${row.mass} vs ${mRecalc}`);
    } catch (e) { errs.push('BOM 질량 계산 실패'); }
    return errs;
  }

  // ---- 결정적 JSON 직렬화 (실행시간 ms·진행률 제외, 10회 반복 바이트 일치 검증용)
  function toDeterministicSnapshot(result) {
    const pickRec = r => ({
      rank: r.rank,
      role: r.role,
      fullyFeasible: r.fullyFeasible,
      mountStatus: r.mountStatus,
      canonicalKey: r.canonicalKey,
      modTier: r.modTier,
      modTierLabel: r.modTierLabel,
      supplyTier: r.supplyTier,
      supplyLabel: r.supplyLabel,
      bearing: bearingName(r.bearing),
      type: r.type,
      beta: r.beta,
      ratio: q4(r.ratio),
      OD: q4(r.OD),
      H: q4(r.H),
      massG: q4(r.mass * 1000),
      cap: q4(r.cap),
      balance: q4(r.balance),
      failCount: r.failCount,
      failKeys: [...r.failKeys].sort(),
      stages: r.stages.map(s => ({ m: s.m, s: s.s, p: s.p, R: s.R, n: s.n, b: q4(s.b), grade: s.grade, mat: s.mat, xs: q4(s.xs), xp: q4(s.xp), xr: q4(s.xr), sunBore: q4(s.sunBore) })),
      dynamics: {
        J_eq: q4(r.dynamics.J_eq * 1e6), // kg·mm² 단위 양자화
        vt1: q4(r.dynamics.vt1),
        eta1: q4(r.dynamics.eta1),
        stiffnessOut: q4(r.dynamics.stiffnessOut),
      },
      evidence: r.evidence,
      whatIf: r.whatIf,
      grade5: r.grade5 ? { cap: q4(r.grade5.cap), capGainPct: q4(r.grade5.capGainPct), marginPct: q4(r.grade5.marginPct), failCount: r.grade5.failCount } : null,
    });
    return {
      schema: 'pgd-rec-v2/1',
      status: result.status,
      strictInteger: result.strictInteger,
      modTierUsed: result.modTierUsed,
      coverage: result.coverage,
      selectedBearing: result.bearing ? {
        name: bearingName(result.bearing),
        stiffness: result.bearingStiffness,
        limits: {
          T_lim: q4(result.bearingLimits.T_lim),
          T_rated: q4(result.bearingLimits.T_rated),
          T_peak: q4(result.bearingLimits.T_peak),
        },
      } : null,
      bearingsUsed: (result.bearingsUsed || []).map(b => bearingName(b.bearing)),
      recommendations: result.recommendations.map(pickRec),
    };
  }

  // ---- 메인 비동기 파이프라인 (단계 1–28 통합)
  async function run(baseDesign, rawSpec, env, opt = {}) {
    const t0 = Date.now();
    const { signal, onProgress } = opt;
    // 사용자 Q6-B: 전체 조합 탐색 — 가지치기 상한(그룹 top-K·베어링 치수 수)만 해제. 모듈·전위·수급 순위 규칙은 그대로 적용.
    const EX = !!opt.exhaustive, EXKEEP = 1e6;
    if (EX) opt = Object.assign({}, opt, { groupKeep: EXKEEP });
    const E = env.E || root.PGD;
    const C = env.C || root.PGDChecks;
    const PG = env.PG || root.PGD3D;
    const bearings = env.bearings || (root.PGDBearings && root.PGDBearings.crossRoller) || [];
    const evalEnv = { E, C, PG };

    checkAbort(signal);

    // 입력 정규화
    const req = clone(baseDesign.req || {});
    const ratio = rawSpec.ratio ?? req.ratio;
    if (!(ratio > 1)) {
      return { status: 'input', error: '목표 감속비는 1보다 커야 합니다.', recommendations: [], coverage: { targetMin: RULE.topMin, foundCount: 0, satisfied: false, constraints: ['ratio>1'], failReasons: ['감속비 입력 오류'], relaxations: [] }, ms: Date.now() - t0 };
    }
    req.ratio = ratio;

    const relaxRatio = !!rawSpec.relaxInteger && !Number.isInteger(ratio);
    const spec = {
      ratio,
      OD: rawSpec.OD ?? req.Dmax ?? 0,
      H: rawSpec.H ?? req.Lmax ?? 0,
      hollow: rawSpec.hollow !== undefined ? rawSpec.hollow : null,
      // 사용자 2026-11-28: 자동 탐색은 RULE.mods(0.4·0.6)만 — 그 외 요청 모듈은 제외
      mods: (() => { const req = (rawSpec.mods || []).filter(m => RULE.mods.some(v => Math.abs(v - m) < 1e-9)); return (req.length ? req : RULE.mods).slice().sort((a, b) => a - b); })(),
      betas: (rawSpec.betas?.length ? rawSpec.betas : RULE.betas).slice().sort((a, b) => a - b),
      modes: rawSpec.modes || { one: true, shared: true, sep: true },
      strictInteger: !relaxRatio,
      ratioTolPct: relaxRatio ? Math.min(1, rawSpec.ratioTolPct > 0 ? +rawSpec.ratioTolPct : 1) : 0,
      allowCarburize: rawSpec.allowCarburize !== false,
      allowShift: rawSpec.allowShift !== false,
      ringPitchBandOnly: rawSpec.ringPitchBandOnly ?? RULE.ringPitchBandOnly,
      ns: Array.isArray(rawSpec.ns) && rawSpec.ns.length ? rawSpec.ns.map(Number) : null,
      ns2: Array.isArray(rawSpec.ns2) && rawSpec.ns2.length ? rawSpec.ns2.map(Number) : null,
      minSunPCD: rawSpec.minSunPCD > 0 ? +rawSpec.minSunPCD : 0,
      basis: rawSpec.basis || baseDesign.loads?.basis || 'iso',
      bearing: rawSpec.bearing || null,
      lockBearing: !!rawSpec.lockBearing,
      maxBearings: EX ? Infinity : (rawSpec.maxBearings || RULE.maxBearings),
      topN: Math.max(RULE.topMin, rawSpec.topN || RULE.topDefault),
    };

    const bearingPool = selectBearingCandidates(req, spec, bearings);
    if (!bearingPool.length) {
      return {
        status: 'none',
        strictInteger: spec.strictInteger,
        bearing: null, bearingLimits: null, bearingStiffness: null, bearingsUsed: [],
        recommendations: [],
        coverage: {
          targetMin: RULE.topMin, foundCount: 0, satisfied: false,
          constraints: [`OD<${spec.OD}`, `H≤${spec.H}`, `hollow=${spec.hollow}`, '베어링 수급 1~5순위'],
          failReasons: ['수급 우선순위(1~5순위: THK RA·RAU, IKO CRBS…8·CRBS…V·CRBT) 내 외경(D < 최대외경)·길이·중공·외력 조건을 충족하는 크로스롤러 베어링이 없음'],
          relaxations: ['최대 외경(Ø) 확대, 길이 완화, 중공 지름 축소, 또는 전문가 모드에서 목록 외 베어링 수동 지정'],
        },
        ms: Date.now() - t0,
      };
    }

    const checkpoint = createCheckpoint(signal);

    // 전위 최후순위(T22b): Phase 0 = 무전위(allowShift:false)로 모듈 1→2→3순위 먼저 탐색 → 부족 시에만 Phase 1 = 전위 허용(allowShift:true)
    // PG-IMP-2 ④: 전문가 폼에서 allowShift=false 지정 시 전위 단계 생략, ns 지정 시 반영
    const nsPrim = spec.ns ? spec.ns.filter(n => RULE.planetPrimary.includes(n)) : RULE.planetPrimary;
    const nsExt = spec.ns ? spec.ns.filter(n => !RULE.planetPrimary.includes(n)) : RULE.planetExtended;
    const mkPass = (allowShift, keep1, keep2) => [
      nsPrim.length ? { name: `n3-${allowShift ? 'shift' : 'zero'}`, ns: nsPrim, allowShift, strictInteger: spec.strictInteger, ratioTolPct: spec.ratioTolPct, keep: keep1 } : null,
      nsExt.length ? { name: `n4to6-${allowShift ? 'shift' : 'zero'}`, ns: nsExt, allowShift, strictInteger: spec.strictInteger, ratioTolPct: spec.ratioTolPct, keep: keep2 } : null,
    ].filter(Boolean);
    const shiftPhases = [
      mkPass(false, opt.groupKeep || RULE.groupKeep, EX ? EXKEEP : 2),
      ...(spec.allowShift ? [mkPass(true, EX ? EXKEEP : Math.min(2, opt.groupKeep || RULE.groupKeep), EX ? EXKEEP : 1)] : []),
    ];

    const allEvaluated = [], deferred = [];
    const seenCandKeys = new Set();
    const rejectReasons = new Map();
    const noteReject = why => { if (why) rejectReasons.set(why, (rejectReasons.get(why) || 0) + 1); };
    let totalSearched = 0;
    let integerBlocked = false;

    const totalFeasibleCount = () => dedupeByGearCombo(allEvaluated).filter(r => r.fullyFeasible).length;
    const tierStages = buildModTierStages(spec.mods);
    let modTierUsed = tierStages[0]?.tier ?? 1;

    // T26: 베어링 풀을 수급 우선순위(1→2→3→4→5→6)별로 그룹화
    const supplyTierGroups = [];
    for (let st = 1; st <= 6; st++) {
      const grp = bearingPool.map((entry, idx) => ({ entry, idx })).filter(x => !x.entry.lightOnly && x.entry.supplyTier === st);
      if (grp.length) supplyTierGroups.push({ tier: st, items: grp });
    }

    const lightPriority = bearingPool.map((entry, idx) => ({ entry, idx, tier: entry.lightSupplyTier ?? bearingLightSupplyTier(entry.b) }))
      .sort((a, b) => a.tier - b.tier || a.entry.b.D - b.entry.b.D || a.entry.b.B - b.entry.b.B ||
        (a.entry.b.mass || 0) - (b.entry.b.mass || 0) || bearingId(a.entry.b).localeCompare(bearingId(b.entry.b)));
    const exploredPasses = new Set();
    const physPassResult = new Map();
    const bearingPhysKey = b => `${b.d}|${b.D}|${b.B}|${dpOf(b)}|${b.C}|${b.C0}|${b.mass ?? ''}|${b.r ?? ''}`;

    const runBearingPasses = async (bEntry, bi, passes, stopFn, maxTier = Infinity) => {
      const bId = bearingId(bEntry.b);
      const pKey = bearingPhysKey(bEntry.b);
      for (const tierStage of tierStages) {
        if (tierStage.tier > maxTier || stopFn()) break;
        checkAbort(signal);
        modTierUsed = Math.max(modTierUsed, tierStage.tier);
        const tierSpec = { ...spec, mods: tierStage.mods };
        for (const pass of passes) {
          checkAbort(signal);
          const visitKey = bId + "/" + tierStage.tier + "/" + pass.name;
          if (exploredPasses.has(visitKey)) continue;
          exploredPasses.add(visitKey);
          const physVisitKey = pKey + "/" + tierStage.tier + "/" + pass.name;
          if (physPassResult.get(physVisitKey) === false) continue;
          const baseKeep = pass.keep || opt.groupKeep || RULE.groupKeep;
          const tierKeep = EX ? baseKeep : (tierStage.tier > 1 ? Math.max(1, baseKeep - 1) : baseKeep);
          const sl = await searchShortlistAsync(tierSpec, bEntry, pass, E, {
            signal, onProgress, chunkSize: opt.chunkSize || RULE.chunkSize,
            groupKeep: tierKeep,
            exactModTier: tierStage.tier,
          });
          totalSearched += sl.total;
          if (sl.integerBlocked) { integerBlocked = true; break; }
          const toEval = sl.bins.filter(c => {
            const k = candShortKey(c);
            if (seenCandKeys.has(k)) return false;
            seenCandKeys.add(k);
            return true;
          });
          if (toEval.length) {
            onProgress?.({ phase: 'eval', done: 0, total: toEval.length, pct: 0 });
            await checkpoint(true);
          }
          let foundFeasInPass = false;
          for (let i = 0; i < toEval.length; i++) {
            checkAbort(signal);
            const cand = toEval[i];
            const row = await tuneAndRework(baseDesign, tierSpec, cand, { strictInteger: spec.strictInteger, allowShift: pass.allowShift }, evalEnv, checkpoint);
            if (row.deferred) deferred.push({ ...row, cand, bearingRank: bi, sizeRole: bEntry.sizeRole, lightOnly: bEntry.lightOnly });
            if (row.ok) {
              row.bearingRank = bi;
              row.sizeRole = bEntry.sizeRole;
              row.lightOnly = !!bEntry.lightOnly;
              row.shiftApplied = row.stages.some(s => Math.abs(s.xs) > 1e-4 || Math.abs(s.xp) > 1e-4 || Math.abs(s.xr) > 1e-4);
              const invErrs = verifyInvariants(row, tierSpec, spec.strictInteger, evalEnv);
              if (!invErrs.length) {
                allEvaluated.push(row);
                if (row.fullyFeasible) foundFeasInPass = true;
              }
              else noteReject('불변량 오류: ' + invErrs.join('; '));
            } else {
              noteReject(row.why);
            }
            if (onProgress) {
              onProgress({ phase: 'eval', done: i + 1, total: toEval.length, pct: Math.round(100 * (i + 1) / Math.max(1, toEval.length)) });
              await checkpoint();
            }
          }
          physPassResult.set(physVisitKey, (physPassResult.get(physVisitKey) || false) || foundFeasInPass);
          if (stopFn()) break;
        }
        if (integerBlocked || stopFn()) break;
      }
    };

    // 전체 무전위 우선(T22b) + 베어링 수급 우선순위(T26/T26c):
    // Phase 0 = 무전위(allowShift:false)로 수급 1→2→3→4→5순위 순차 탐색 + 경량 전용 최상위 순위(THK RAU→IKO CRBT) 보강 탐색.
    // 전체 무전위 탐색 결과 전 항목 충족 3안 미만일 때만 Phase 1(전위 허용) 진입.
    for (let shiftIdx = 0; shiftIdx < shiftPhases.length; shiftIdx++) {
      const passes = shiftPhases[shiftIdx];
      if (shiftIdx > 0 && totalFeasibleCount() >= RULE.topMin) break;
      for (const sGrp of supplyTierGroups) {
        if (totalFeasibleCount() >= RULE.topMin) break;
        const grpNeed = sGrp.items.length >= 3 ? 1 : RULE.topMin;
        const grpBearingSatisfied = bId => {
          const distinct = dedupeByGearCombo(allEvaluated.filter(r => bearingId(r.bearing) === bId));
          return distinct.filter(r => r.fullyFeasible).length >= grpNeed;
        };
        const grpRolesSatisfied = () => {
          const distinct = dedupeByGearCombo(allEvaluated.filter(r => (r.supplyTier || 6) === sGrp.tier && r.fullyFeasible));
          if (distinct.length < RULE.topMin) return false;
          const roles = ['light', 'standard', 'high'].filter(sr => sGrp.items.some(x => x.entry.sizeRole === sr));
          return roles.every(sr => distinct.some(r => r.sizeRole === sr));
        };
        for (let gi = 0; gi < sGrp.items.length; gi++) {
          const { entry: bEntry, idx: bi } = sGrp.items[gi];
          const bId = bearingId(bEntry.b);
          if (gi >= 3 && grpRolesSatisfied()) break;
          if (shiftIdx > 0 && grpBearingSatisfied(bId)) continue;
          await runBearingPasses(bEntry, bi, passes, () => grpBearingSatisfied(bId));
          if (integerBlocked) break;
        }
        if (integerBlocked) break;
      }
      if (!integerBlocked) {
        const maxLightModTier = totalFeasibleCount() >= RULE.topMin ? modTierUsed : Infinity;
        for (const { entry, idx, tier } of lightPriority) {
          if (allEvaluated.some(r => r.fullyFeasible && r.lightSupplyTier < tier)) break;
          const tierFeasBearings = new Set(allEvaluated.filter(r => r.fullyFeasible && r.lightSupplyTier === tier).map(r => bearingId(r.bearing)));
          if (tierFeasBearings.size >= 2) break;
          const hasForBearing = () => allEvaluated.some(r => r.fullyFeasible && bearingId(r.bearing) === bearingId(entry.b));
          await runBearingPasses(entry, idx, passes, hasForBearing, maxLightModTier);
          if (integerBlocked) break;
        }
      }
      if (integerBlocked) break;
    }

    // Keep enough rated near-misses to explain a shortfall without rating every identical seat failure.
    for (const entry of deferred.sort((a, b) => (a.bearingRank - b.bearingRank) || compareShortlist(a.cand, b.cand))) {
      if (pickRepresentativeTop(allEvaluated, spec.topN).length >= spec.topN) break;
      await checkpoint();
      const row = evaluateDesign(entry.D, spec, entry.cand, entry.bs, { strictInteger: spec.strictInteger, fastStageCap: true }, evalEnv);
      if (row.ok && !verifyInvariants(row, spec, spec.strictInteger, evalEnv).length) {
        row.bearingRank = entry.bearingRank;
        row.sizeRole = entry.sizeRole;
        row.lightOnly = !!entry.lightOnly;
        row.shiftApplied = row.stages.some(s => Math.abs(s.xs) > 1e-4 || Math.abs(s.xp) > 1e-4 || Math.abs(s.xr) > 1e-4);
        allEvaluated.push(row);
      }
    }

    const distinct = dedupeByGearCombo(allEvaluated);
    const feasibleDistinct = distinct.filter(r => r.fullyFeasible);
    const top = pickRepresentativeTop(allEvaluated, spec.topN);
    const missingRoles = recommendationRoles.filter(([roleId]) => !top.some(r => r.roleId === roleId))
      .map(([roleId, title]) => ({ roleId, title }));

    // 사용자 2026-11-28: 기본 6급, 각 추천안에 '5급 적용 시 향상 포인트' 산출(허용 정격·여유율)
    for (const row of top) {
      await checkpoint();
      if (row.D.stages.every(s => (s.grade ?? 6) <= 5)) { row.grade5 = null; continue; }
      try {
        const Dt = clone(row.D); Dt.stages.forEach(s => { s.grade = 5; });
        const alt = evaluateDesign(Dt, spec, row.cand, Dt.stages.map(x => x.b), { ...row.opts, grade: 5, fastStageCap: true }, evalEnv);
        const req = row.D.req.Trated || 0;
        row.grade5 = alt && alt.ok ? { cap: alt.cap, capGainPct: row.cap > 0 ? (alt.cap / row.cap - 1) * 100 : null, marginPct: req > 0 ? (alt.cap / req - 1) * 100 : null, failCount: alt.failCount } : null;
      } catch (_) { row.grade5 = null; }
    }

    const used = new Map();
    // 최종 상위안의 단별 한계·근거·What-if 산출
    for (let k = 0; k < top.length; k++) {
      await checkpoint();
      const row = top[k], { D, R } = row;
      row.rootCapacity = gearRootCapacity(R.ctx, E);
      if (row.stages.length > 1) {
        const op = { rpm: D.req.rpm, cycles: E.cyclesFor(D.req.lifeH) };
        for (let i = 0; i < row.stageCap.length; i++) {
          await checkpoint();
          const stage = row.stageCap[i];
          const after = R.ctx.stages.slice(i + 1).reduce((ratio, st) => ratio * st.geo.ratio, 1);
          stage.out = Math.min(E.capacity(R.ctx, op, D.req, i + 1), R.bearingCap?.[i] ?? Infinity);
          stage.own = stage.out / after;
        }
        const caps = row.stageCap.map(stage => stage.out);
        row.balance = Math.min(...caps) / Math.max(...caps, 1e-9);
      }
      const key = bearingId(row.bearing);
      if (!used.has(key)) used.set(key, { bearing: row.bearing, bearingLimits: row.bearingLimits, bearingStiffness: bearingStiffness(row.bearing, E) });
      row.bearingStiffness = used.get(key).bearingStiffness;
      row.rank = k + 1;
      top[k].evidence = buildEvidence(top[k], baseDesign.req);
      top[k].whatIf = top[k].fullyFeasible
        ? []
        : await runWhatIf(top[k], baseDesign, spec, evalEnv, bearings, signal);
      if (onProgress) onProgress({ phase: 'whatif', done: k + 1, total: top.length, pct: Math.round(100 * (k + 1) / Math.max(1, top.length)) });
    }

    // <3안 또는 0안 계약 (R-T7 반영: 장착 미확정 input 및 미달안은 foundCount 불산입)
    const constraints = [
      `감속비 ${spec.ratio} (${spec.strictInteger ? '단별 R%S=0 엄격' : `정수비 해제 ±${spec.ratioTolPct}%`})`,
      spec.OD > 0 ? `외경 ≤ Ø${spec.OD} mm` : '외경 자유',
      spec.H > 0 ? `길이 ≤ ${spec.H} mm` : '길이 자유',
      `중공 상태: ${hollowStateOf(spec.hollow)}${spec.hollow > 0 ? ` (Ø${spec.hollow} mm)` : ''}`,
      `기어 정밀도: ISO ${RULE.grade}급 기준`,
      `모듈 우선순위: ${modTierLabel(modTierUsed)}까지 탐색 (1순위 0.4·0.6 → 2순위 0.5·0.8 → 3순위 0.7·1.0)`,
    ];
    const failReasons = [];
    if (integerBlocked) {
      failReasons.push(`단별 링/썬 정수비(R%S=0) 제약으로 소수 목표 감속비 ${spec.ratio} 성립 불가`);
    }
    for (const r of distinct) {
      if (!r.fullyFeasible) {
        for (const f of r.fails) noteReject(f.label);
        if (r.mountPending) noteReject('출력 베어링 장착 확인 필요(2-8 input)');
      }
    }
    for (const [reason, cnt] of [...rejectReasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5)) {
      failReasons.push(`${reason} (${cnt}건)`);
    }

    const relaxations = [];
    if (integerBlocked) relaxations.push('소수 목표 감속비 완화(Q3-A: 단별 정수비 해제 후 목표 감속비 ±1% 적용)');
    if (feasibleDistinct.length < RULE.topMin) {
      if (!integerBlocked) relaxations.push('외경/길이 제약 완화 또는 상위 크로스롤러 베어링 선택');
      if (spec.hollow > 0) relaxations.push('중공 지름 축소 (썬 림두께 sR/ht ≥ 1.2 확보)');
    }

    const coverage = {
      targetMin: RULE.topMin,
      foundCount: feasibleDistinct.length, // mountStatus==='pass' && mandatoryFails===0 인 서로 다른 기어 조합 수만 집계
      totalValidEvaluated: distinct.length,
      satisfied: feasibleDistinct.length >= RULE.topMin,
      constraints,
      failReasons,
      relaxations,
    };

    const status = feasibleDistinct.length >= RULE.topMin
      ? 'ok'
      : (feasibleDistinct.length > 0 ? 'partial' : (top.length > 0 ? 'shortfall' : 'none'));

    return {
      status,
      strictInteger: spec.strictInteger,
      modTierUsed,
      bearing: top[0]?.bearing ?? null,
      bearingLimits: top[0]?.bearingLimits ?? null,
      bearingStiffness: top[0]?.bearingStiffness ?? null,
      bearingsUsed: [...used.values()],
      bearingCandidates: bearingPool.map(x => ({ name: bearingName(x.b), D: x.b.D, B: x.b.B, C0: x.b.C0, verified: x.ver, T_lim: q4(x.lim.T_lim), T_rated: q4(x.lim.T_rated), meetsReq: x.lim.meetsReqTorque && x.lim.extOk })),
      recommendations: top,
      missingRoles,
      separateComparison: lighterSeparateComparison(allEvaluated),
      coverage,
      searched: totalSearched,
      evaluated: allEvaluated.length,
      ms: Date.now() - t0,
    };
  }

  const api = {
    RULE,
    moduleTier,
    designModTier,
    modTierLabel,
    buildModTierStages,
    bearingSupplyTier,
    bearingSupplyLabel,
    bearingLightSupplyTier,
    dedupeByGearCombo,
    pickRepresentativeTop,
    isVerifiedBearing,
    bearingStiffness,
    evaluateBearingLimits,
    selectBearingCandidates,
    stageOptionsV2,
    buildDesign,
    computeStage1Dynamics,
    evaluateDesign,
    gearRootAtLimit,
    gearRootCapacity,
    noRegression,
    verifyInvariants,
    toDeterministicSnapshot,
    serializeMetric,
    run,
  };
  root.PGDRecommendV2 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
