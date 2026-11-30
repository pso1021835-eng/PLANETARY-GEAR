/* 1페이지 요약 리포트 · 기어 제원표 · 2D 도면 정합 검증 (globalThis.PGDReport)
   근거: D007 완벽한 사이트 정의서 v1 (리포트 합격 기준)
   - 1페이지 요약: 선정안 · 여유율 · 지배부품 · 정격/피크/비상 합불 · 보류사유 · 가정값 목록 · 개정(Rev/잠금) · 계산버전
   - 확정본(engine.js 분석 결과)과 수치 100% 일치
   - 기어 제원표(발주·가공 기준) ↔ 2D 도면(PGDDraw.model) 치수 정합 자동 검증 */
(function (root) {
  'use strict';

  const CALC_VERSION = 'PGD-engine/pgd-1 · ISO 6336:2019 · PG-IMP-1';
  const APPROX_RE = /효율|백래시|강성|변형|열평형/;

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fin = x => Number.isFinite(x);
  const f = (x, d = 2) => fin(x) ? x.toFixed(d) : (x === Infinity ? '∞' : '—');
  const fTrim = (x, d = 3) => fin(x) ? (+x.toFixed(d)).toString() : '—';

  function configLabel(D) {
    const n = D?.config?.stages || D?.stages?.length || 1;
    if (n <= 1) return '1단 유성';
    return D?.config?.sharedRing ? `${n}단 링 공유` : `${n}단 링 분리`;
  }

  const verdictDigits = x => Math.abs(x) < 10 ? 3 : 1;
  const targetDigits = x => Math.abs(x) < 10 ? 2 : 1;
  function needsExactSafety(v) {
    return !v.unit && fin(v.value) && fin(v.target) &&
      (v.value >= v.target) !== (+v.value.toFixed(verdictDigits(v.value)) >= +v.target.toFixed(targetDigits(v.target)));
  }

  function formatVerdictValue(v) {
    if (v.na || typeof v.ok !== 'boolean' || Number.isNaN(v.value)) return '계산 불가';
    if (!fin(v.value)) return v.value === Infinity ? '∞' : '—';
    if (needsExactSafety(v)) return String(v.value);
    const d = v.unit === 'h' ? 0 : v.unit === 'µm' ? 1 : verdictDigits(v.value);
    const num = v.unit === 'h' && v.value >= 1e6 ? (v.value / 1e6).toFixed(1) + 'M'
      : v.unit === 'h' && v.value >= 1e4 ? (v.value / 1e3).toFixed(0) + 'k'
      : v.value.toFixed(d);
    return v.unit ? `${num} ${v.unit}` : num;
  }

  function formatTargetValue(v) {
    if (!fin(v.target)) return '—';
    if (needsExactSafety(v)) return String(v.target);
    const d = v.unit === 'h' ? 0 : v.unit === 'µm' ? 1 : targetDigits(v.target);
    const num = v.unit === 'h' && v.target >= 1e6 ? (v.target / 1e6).toFixed(1) + 'M'
      : v.unit === 'h' && v.target >= 1e4 ? (v.target / 1e3).toFixed(0) + 'k'
      : v.target.toFixed(d);
    return v.unit ? `${num} ${v.unit}` : num;
  }

  function partIdFor(kind, stageIdx, stageCount) {
    return stageCount > 1 ? `${kind}${stageIdx + 1}` : kind;
  }

  function buildGearSpec(D, R) {
    const rows = [];
    if (!R?.ctx?.stages) return rows;
    const nStages = R.ctx.stages.length;
    const shared = !!D.config?.sharedRing && nStages > 1;
    const ratedRows = R.rated?.rows || [];
    const toothArr = R.tooth || [];

    R.ctx.stages.forEach((stg, i) => {
      const st = stg.st, g = stg.geo, tooth = toothArr[i];
      const kinds = ['sun', 'planet', 'ring'];
      g.parts.forEach((gp, k) => {
        // 2단 링 공유: 2단 링은 1단 링과 한 몸체이므로 제원표에 공유 표기
        const partName = ['썬', '유성', '링'][k];
        const partId = (k === 2 && shared) ? 'ring1' : partIdFor(kinds[k], i, nStages);
        const qty = k === 1 ? st.n : 1;
        const mat = (D.materials || [])[i * 3 + k] || {};
        const tp = tooth?.parts?.[k] || null;
        const meshRows = ratedRows.filter(r => r.stage === i + 1 && r.partName === partName);
        const minSH = meshRows.length ? Math.min(...meshRows.map(r => r.SH)) : NaN;
        const minSF = meshRows.length ? Math.min(...meshRows.map(r => r.SF)) : NaN;
        const heatTreat = mat.family === 'Eh'
          ? `침탄 HRC ${mat.surfaceHRC ?? '—'} (깊이 ${mat.depth ?? '—'} mm)`
          : mat.family === 'NV'
          ? `질화 HRC ${mat.surfaceHRC ?? '—'} (깊이 ${mat.depth ?? '—'} mm)`
          : `${mat.family || '—'} HRC ${mat.surfaceHRC ?? '—'}`;
        rows.push({
          stage: i + 1,
          part: partName,
          partId,
          sharedRingBody: k === 2 && shared && i > 0,
          z: Math.abs(gp.z),
          mn: st.m,
          alpha: st.alpha ?? 20,
          beta: st.beta ?? 0,
          x: gp.x,
          d: gp.d,
          da: gp.da,
          df: gp.df,
          b: gp.width,
          grade: st.grade,
          qty,
          sn: tp?.sn ? [tp.sn[0], tp.sn[1]] : null,
          k: tp?.k ?? null,
          Wk: tp?.Wk ? [tp.Wk[0], tp.Wk[1]] : null,
          DM: tp?.DM ?? null,
          Md: tp?.Md ? [tp.Md[0], tp.Md[1]] : null,
          insp: g.tol?.[k] ? { fp: g.tol[k].pitch, Fp: g.tol[k].cumPitch, Fa: g.tol[k].profileTotal, Fb: g.tol[k].helixTotal, Fr: g.tol[k].runout } : null,
          SH: minSH,
          SF: minSF,
          material: mat.name || mat.family || '—',
          heatTreat,
        });
      });
    });
    return rows;
  }

  function verifyDrawingConsistency(D, R, gearSpec, PGD3D, PGDDraw) {
    if (!PGD3D || !PGDDraw || !R?.ctx?.stages) {
      return { ok: false, checkedCount: 0, mismatches: [{ partId: '—', field: '모듈', spec: '—', draw: '—', reason: '3D/2D 모듈 미로드' }], parts: [] };
    }
    const L = PGD3D.layout(R, D);
    const mismatches = [];
    const parts = [];
    const seen = new Set();
    let checkedCount = 0;

    const checkNum = (partId, field, specVal, drawVal) => {
      if (!fin(specVal) || !fin(drawVal)) return;
      checkedCount++;
      if (Math.abs(specVal - drawVal) > 1e-3) {
        mismatches.push({ partId, field, spec: +specVal.toFixed(4), draw: +drawVal.toFixed(4), diff: +(drawVal - specVal).toFixed(4) });
      }
    };

    for (const row of gearSpec) {
      if (row.sharedRingBody || seen.has(row.partId)) continue;
      seen.add(row.partId);
      let M;
      try { M = PGDDraw.model(R, D, row.partId); } catch (e) {
        mismatches.push({ partId: row.partId, field: 'model', spec: 'ok', draw: e.message });
        continue;
      }
      const fdByLabel = Object.fromEntries((M.fd || []).map(x => [x.label, x.value]));
      const adFirst = (M.ad || [])[0];
      checkNum(row.partId, 'd (PCD)', row.d, fdByLabel['d']);
      const daDraw = fdByLabel['da'] ?? fdByLabel['da (내측)'];
      checkNum(row.partId, 'da', row.da, daDraw);
      const expectedB = (row.part === '링' && L.shared) ? L.gearEnd : row.b;
      if (adFirst) checkNum(row.partId, '치폭 b', expectedB, adFirst.value);
      parts.push({ id: row.partId, label: `${row.stage}단 ${row.part}`, notes: M.notes || [] });
    }

    // 핀·출력 베어링 치수도 추가 확인
    const nStages = R.ctx.stages.length;
    for (let i = 0; i < nStages; i++) {
      const pinId = partIdFor('pin', i, nStages);
      try {
        const pm = PGDDraw.model(R, D, pinId);
        const pinD = pm.fd?.[0]?.value;
        checkNum(pinId, '핀 지름', D.stages[i].pin.d, pinD);
      } catch (_) { }
    }
    return { ok: mismatches.length === 0 && checkedCount > 0, checkedCount, mismatches, parts };
  }

  function canonicalDesignKey(d) {
    if (!d) return '';
    const pick = {
      name: d.name, config: d.config, req: d.req, loads: d.loads,
      stages: d.stages, materials: d.materials, outBearing: d.outBearing,
      lube: d.lube, perf: d.perf, geom: d.geom, options: d.options, backdrive: d.backdrive,
    };
    return JSON.stringify(pick);
  }

  function criterionVerdicts(D, R) {
    const ob = R.outBearing;
    const ext = ob?.ext;
    const hasBearing = !ob?.invalid && ext && ob.C0 > 0 && ob.dp > 0;
    const p0 = hasBearing ? ext.Fr + 2000 * ext.M / ob.dp + .44 * ext.Fa : NaN;
    const emergencyRows = R.emerg?.rows || [];
    const engineRoot = R.emergRootCheck;
    const root = engineRoot?.row ?? emergencyRows.reduce((worst, row) => !worst || row.SF < worst.SF ? row : worst, null);
    const rootSafety = engineRoot?.S ?? (emergencyRows.every(row => typeof row.SF === 'number' && !Number.isNaN(row.SF)) ? root?.SF : NaN);
    const check = (id, k, value, target, note, valid = true) => {
      const na = !valid || typeof value !== 'number' || Number.isNaN(value);
      return { id, k, value, target, ok: !na && value >= target, na, note };
    };
    const rated = check('out-bearing-rated-fs', '출력 베어링 정격 fs', ob?.C0 / p0,
      Math.max(3, Number(D.req?.s0) || 0), hasBearing ? `정격 P₀ ${f(p0, 1)} N` : '출력 베어링 정정격·외력 확인', !!hasBearing);
    const emergency = check('out-bearing-emergency-fs', '출력 베어링 비상 fs', ob?.s0emerg, 1,
      hasBearing ? `${f(D.req?.Temerg, 1)} N·m 비상 외력` : '출력 베어링 정정격·외력 확인', !!hasBearing);
    const rootCheck = check('gear-emergency-root', '비상 토크 치근 SF', rootSafety, engineRoot?.target ?? D.req?.SFstat ?? 1.2,
      root ? `${f(D.req?.Temerg, 1)} N·m · ${root.stage}단 ${root.mesh} ${root.partName}` : '비상 치근 평가 없음', D.req?.Temerg > 0);
    const labels = {
      '정격 토크 · 목표 수명 (기어)': '정격 피로 · 목표 수명 (기어)',
      '피크 토크 정적 안전율': '피크 토크 정적 안전율 (기어)',
    };
    return (R.verdict || []).flatMap(v => {
      const id = v.id || v.k;
      if (id === '비상 토크 정적 안전율') return [rootCheck];
      if (id === '출력 베어링 정적 s0 (최저)') return [rated, emergency];
      return [labels[id] ? { ...v, k: labels[id] } : v];
    });
  }

  function gearGoverningHTML(current = [], comparison = []) {
    if (!current.length) return '';
    const tbody = (rows, label) => rows.map(s => `<tr><td>${s.stage}단 · ${label}</td><td>${esc(s.kind)} ${fTrim(s.beta)}° · ${s.grade}급</td><td>${esc(s.mesh)} · ${esc(s.part)} · ${s.mode === 'H' ? '치면' : '치근'}</td><td>${f(s.SH, 3)} / ${f(s.SF, 3)}</td><td>${f(s.KHb, 3)}</td><td>${f(s.ea, 3)} / ${f(s.eb, 3)}</td></tr>`).join('');
    return `<div class="scroll"><table class="rep-tbl" data-gear-governing>
      <caption>정격 운전에서 단별 기어 지배 조건</caption>
      <tr><th>비교</th><th>치형·정밀도</th><th>지배 위치</th><th>SH / SF</th><th>KHβ</th><th>물림률 εα / εβ</th></tr>
      ${tbody(current, '현 설계')}${tbody(comparison, '5급 비교')}</table></div>`;
  }

  function buildSnapshot(D, R, opts = {}) {
    const E = opts.PGD || root.PGD;
    const C = opts.PGDChecks || root.PGDChecks;
    const PGD3D = opts.PGD3D || root.PGD3D;
    const PGDDraw = opts.PGDDraw || root.PGDDraw;
    const storage = opts.PGDStorage || root.PGDStorage;
    const caseId = D?.meta?.caseId || null;
    const stored = (caseId && storage && typeof storage.getById === 'function') ? storage.getById(caseId) : null;

    // 차단 1 대응: 확정 잠금본은 편집 중인 미저장 D/R을 절대 혼용하지 않고, 저장된 확정본(stored.D)을 재계산해 100% 일치시킴
    let srcD = D, srcR = R, hasUnsavedDraftDiff = false;
    if (stored && stored.locked && stored.D && E && typeof E.analyze === 'function') {
      hasUnsavedDraftDiff = canonicalDesignKey(stored.D) !== canonicalDesignKey(D);
      srcD = JSON.parse(JSON.stringify(stored.D));
      if (srcD.config?.sharedRing && srcD.config.stages > 1 && srcD.stages?.[1]) {
        E.syncSharedRing(srcD);
        const b = srcD.stages[1], stage = E.sharedStage(srcD.stages[0], b);
        for (const key of ['p', 'm', 'beta', 'alpha']) b[key] = stage[key];
        if (stage.sharedRing.auto && Number.isFinite(stage.sharedRing.xpFit)) b.xp = +stage.sharedRing.xpFit.toFixed(4);
      }
      if (typeof E.syncDutyTorque === 'function') E.syncDutyTorque(srcD);
      if (C) { C.ensure(srcD); C.applyNeedles(srcD); }
      srcR = E.analyze(srcD);
    }

    const meta = {
      name: srcD?.name || '이름 없음',
      config: configLabel(srcD),
      caseId,
      familyId: stored?.familyId || srcD?.meta?.familyId || null,
      rev: stored?.rev || srcD?.meta?.rev || 1,
      locked: !!stored?.locked,
      lockedAt: stored?.lockedAt || null,
      hasUnsavedDraftDiff,
      calcVersion: CALC_VERSION,
      basis: ({ ideal: '이론 (오차 0)', tolerance: 'ISO 6336:2019 (공차 한계)',
        iso: 'ISO 6336:2019 (KISSsoft 방식 · 정격 Kv 포함)' })[srcR?.ctx?.basis] || '—',
      generatedAt: opts.now || new Date().toISOString(),
    };

    if (!srcR || srcR.errors?.length) {
      return {
        schema: 'pgd-report/1',
        meta,
        status: 'error',
        statusLabel: '계산 불가 (보류)',
        errors: srcR?.errors || ['해석 결과 없음'],
        kpi: null,
        verdict: [],
        holdReasons: (srcR?.errors || ['해석 결과 없음']).map(e => ({ kind: 'error', text: e })),
        assumptions: [],
        gearSpec: [],
        drawingCheck: { ok: false, checkedCount: 0, mismatches: [], parts: [] },
        _srcD: srcD,
        _srcR: srcR,
      };
    }

    let OD = NaN, Ltot = NaN, massG = NaN;
    if (PGD3D) {
      try {
        const L = PGD3D.layout(srcR, srcD);
        OD = 2 * Math.max(L.housR, L.flangeR);
        Ltot = L.zFlange[1] - L.zIn;
      } catch (_) { }
      try {
        const plist = PGD3D.partsList(srcR, srcD);
        massG = plist.reduce((s, p) => s + (p.mass || 0) * (p.qty || 1), 0) * 1000;
      } catch (_) { }
    }

    const Trated = srcD.req?.Trated;
    const reducerCap = srcR.reducerCap;
    const ob = srcD.outBearing;
    const bearingM0 = (ob?.C0 > 0 && ob?.dp > 0) ? ob.C0 * ob.dp / 2000 : NaN;
    const marginNm = fin(reducerCap) && fin(Trated) ? reducerCap - Trated : NaN;
    const marginPct = fin(reducerCap) && fin(Trated) && Trated > 0 ? ((reducerCap / Trated) - 1) * 100 : NaN;
    // ISO 5급 적용 시 향상 포인트 (기본 6급 — 2026-11-28 사용자 지시): 같은 설계를 5급으로만 바꿔 재계산
    let grade5 = null;
    if (E && typeof E.analyze === 'function' && fin(reducerCap) && srcD.stages?.some(st => (st.grade ?? 6) > 5)) {
      try {
        const d5 = JSON.parse(JSON.stringify(srcD));
        d5.stages.forEach(st => { st.grade = 5; });
        const cap5 = E.analyze(d5).reducerCap;
        if (fin(cap5)) grade5 = { cap: cap5, capGainPct: reducerCap > 0 ? (cap5 / reducerCap - 1) * 100 : NaN, marginPct: Trated > 0 ? (cap5 / Trated - 1) * 100 : NaN };
      } catch (_) { grade5 = null; }
    }

    const verdict = criterionVerdicts(srcD, srcR).map(v => {
      const isNa = !!(v.na || typeof v.ok !== 'boolean' || Number.isNaN(v.value));
      const state = isNa ? 'na' : v.ok ? 'pass' : 'fail';
      return {
        id: v.id || v.k,
        label: v.k,
        value: v.value,
        target: v.target,
        unit: v.unit || '',
        valueText: formatVerdictValue(v),
        targetText: formatTargetValue(v),
        state,
        ok: state === 'pass',
        na: isNa,
        approx: APPROX_RE.test(v.id || v.k),
        note: v.note || '',
      };
    });

    const failed = verdict.filter(v => v.state === 'fail');
    const unavailable = verdict.filter(v => v.state === 'na');
    const holdReasons = [
      ...failed.map(v => ({ kind: 'fail', id: v.id, text: `${v.label}: ${v.valueText} (기준 ${v.targetText})` })),
      ...unavailable.map(v => ({ kind: 'na', id: v.id, text: `${v.label}: ${v.note || '계산 불가'}` })),
    ];

    const assumptions = (srcR.register || [])
      .filter(r => r.src === '가정')
      .map(r => ({ group: r.group, item: r.item, value: String(r.value ?? ''), basis: r.basis || '' }));

    const gearSpec = buildGearSpec(srcD, srcR);
    const priority = opts.PGDRecommendV2 || root.PGDRecommendV2;
    const stageSettings = (srcR.ctx?.stages || []).map(({ st }) => st);
    const modPriority = stageSettings.length && priority ? priority.modTierLabel(priority.designModTier(stageSettings)) : null;
    const carrierWidths = (srcR.ctx?.stages || []).map(({ i, st, carrier }) => ({
      stage: i + 1,
      support: st.pin?.type === 'single' ? '편단' : '양단',
      width: carrier?.width,
    })).filter(c => fin(c.width));
    const ratedFactors = (srcR.rated?.stages || []).map(s => ({
      stage: s.i + 1, kg: s.Kg, kgSource: s.KgNote || s.KgSrc,
      kv: (s.meshK || []).map(m => m.Kv),
    }));
    const drawingCheck = verifyDrawingConsistency(srcD, srcR, gearSpec, PGD3D, PGDDraw);
    if (!drawingCheck.ok && drawingCheck.mismatches.length) {
      holdReasons.push({ kind: 'draw', id: 'drawing', text: `2D 도면↔제원표 불일치 ${drawingCheck.mismatches.length}건` });
    }

    const status = holdReasons.length === 0 ? 'pass' : 'hold';
    const statusLabel = status === 'pass'
      ? '전 항목 충족 (확정 가능)'
      : `보류 (미달 ${failed.length}건${unavailable.length ? ` · 계산 불가 ${unavailable.length}건` : ''}${!drawingCheck.ok ? ' · 도면 불일치' : ''})`;

    return {
      schema: 'pgd-report/1',
      meta,
      status,
      statusLabel,
      errors: [],
      kpi: {
        ratio: srcR.ratio,
        OD,
        L: Ltot,
        massG,
        Trated,
        requestRated: srcD.req?.reqInput,
        Tpeak: srcD.req?.Tpeak,
        Temerg: srcD.req?.Temerg,
        rpm: srcD.req?.rpm,
        lifeH: srcD.req?.lifeH,
        reducerCap,
        grade5,
        bearingM0,
        capacityLife: srcR.capacityLife,
        staticCap: srcR.staticCap,
        marginNm,
        marginPct,
        governing: srcR.reducerGov || '—',
        effPct: fin(srcR.eff?.total) ? srcR.eff.total * 100 : NaN,
        backlashArcmin: srcR.backlash?.stages?.some(x => x.mode === 'asn') ? srcR.backlash.range?.[1] : srcR.backlash?.arcmin,
        outBearing: srcD.outBearing?.name || '—',
      },
      verdict,
      ratedFactors,
      gearGoverning: srcR.gearGoverning || [],
      gearGradeComparison: E?.gearGradeComparison?.(srcD) || [],
      modPriority,
      carrierWidths,
      hasShift: gearSpec.some(g => Math.abs(g.x) > 1e-4),
      holdReasons,
      assumptions,
      backdrive: E?.backdrive?.(srcD, { ctx: srcR.ctx }),
      gearSpec,
      drawingCheck,
      _srcD: srcD,
      _srcR: srcR,
    };
  }

  function renderBackdrive(b) {
    if (!b) return '<p class="note">역구동 계산 결과 없음</p>';
    if (b.errors?.length) return `<p class="bad">${b.errors.map(esc).join(' · ')}</p>`;
    const positive = x => x === true ? '충족' : x === false ? '미달' : '미확정';
    const n = (x, digits = 2) => x === Infinity ? '∞' : f(x, digits);
    const pct = x => fin(x) ? `${f(x * 100, 2)}%` : '미확정';
    const vec = v => v.map(x => n(x, 1)).join(' / ');
    const mesh = x => `${n(x.Ft, 1)} / ${n(x.Fr, 1)} / ${n(x.Fa, 1)} / ${n(x.Fn, 1)}`;
    const ob = b.bearing;
    const stages = b.stages.map(s => `<h4>${s.stage}단 · 캐리어 → 유성핀 → 썬·고정 링</h4>
      <p>캐리어 ${n(s.carrierTorque)} → 썬 ${n(s.sunTorque)} N·m · 고정 링 반력 ${n(s.ringReactionTorque)} N·m · Kγ ${n(s.Kg, 3)} (${esc(s.KgSource)})<br>
      치근 SF ${n(s.SF, 3)} / ${n(b.staticTargets.SF, 1)} ${positive(s.rootOK)} (${esc(s.rootAt)}) · 치면 SH ${n(s.SH, 3)} / ${n(b.staticTargets.SH, 1)} ${positive(s.contactOK)} (참고 · ${esc(s.contactAt)})<br>
      치합 역효율 ${pct(s.etaBack)} · R→P ${pct(s.etaMesh?.ringToPlanet)} · P→S ${pct(s.etaMesh?.planetToSun)} · 최대 핀 접선 하중 ${n(s.maxPinTangential, 1)} N · 핀 굽힘 ${n(s.pinStress, 1)} MPa · 캐리어 웹 굽힘 ${n(s.carrierStress, 1)} MPa<br>
      썬 동심 지지 합반력 (X/Y/Z) ${vec(s.sunReaction)} N</p>
      ${s.supportReactions ? `<p>동심 베어링 A ${vec(s.supportReactions.a)} N · B ${vec(s.supportReactions.b)} N (X/Y/Z)</p>` : ''}
      ${s.sharingAssumed ? '<p class="note">유성별 분담 가정값: 1번 유성에 Kγ 최대, 나머지에 잔여 하중 균등 분배.</p>' : ''}
      <div class="scroll"><table class="rep-tbl"><thead><tr><th>유성</th><th>S–P Ft/Fr/Fa/Fn (N)</th><th>P–R Ft/Fr/Fa/Fn (N)</th><th>핀 반력 X/Y/Z (N)</th><th>핀 합력 (N)</th></tr></thead><tbody>
      ${s.planets.map(p => `<tr><td>${p.planet}</td><td>${mesh(p.sp)}</td><td>${mesh(p.pr)}</td><td>${vec(p.pin)}</td><td>${n(p.pinN, 1)}</td></tr>`).join('')}</tbody></table></div>`).join('');
    return `<p><b>출력축 충격 ${n(b.torque)} N·m</b> (${b.automatic ? '자동' : '입력'} · ${b.flank === 'coast' ? '코스트' : '드라이브'} 치면) · 최대 충격 ${n(b.maxShock)} N·m · ${positive(b.withinLimit)}<br>
      비상 토크 ${n(b.limitEmerg)} N·m · 치 파손 한계 토크 ${n(b.limitTooth)} N·m (비상 대비 ${n(b.limitEmerg > 0 ? b.limitTooth / b.limitEmerg : null)}배)${b.limitBearing != null ? ` · 베어링 M₀ 참고 ${n(b.limitBearing)} N·m` : ''}</p>
      <p><b>출력 크로스롤러</b> ${esc(ob.name || '')} · Fr ${n(ob.Fr, 1)} N · Fa ${n(ob.Fa, 1)} N · M ${n(ob.M)} N·m<br>
      정등가 P₀ ${n(ob.P0, 1)} N · s₀ ${n(ob.s0)} / ${n(ob.s0Required)} ${positive(ob.ok)}${ob.rollerQmax != null ? ` · 최대 롤러 ${n(ob.rollerQmax, 1)} N · 롤러 모델 s₀ ${n(ob.rollerS0)}` : ''}
      ${ob.errors.length ? `<br><span class="bad">${ob.errors.map(esc).join(' · ')}</span>` : ''}</p>
      <p><b>역구동 효율 ${pct(b.etaBack)}${b.frictionAssumed && fin(b.etaBack) ? ' (가정값 포함)' : ''}</b> · 치합만 ${pct(b.etaMesh)} @ 출력 ${n(b.rpmOut, 0)} rpm<br>
      운전 무부하 마찰 (출력 환산) 베어링 ${n(b.bearingNm, 4)} N·m${b.bearingNmSource ? ` (${esc(b.bearingNmSource)})` : ''} · 씰 ${n(b.sealNm, 4)} N·m${b.sealNmSource ? ` (${esc(b.sealNmSource)})` : ''} · 손실 ${n(b.lossPower)} W · 입력축 전달토크 ${n(b.deliveredInputTorque)} N·m<br>
      치합 자기잠금 ${b.meshLock === false ? '없음 (모델)' : b.meshLock === true ? '역전달 불가 (모델)' : '미확정'} · 역구동 시작 토크 ${n(b.startTorque, 4)} N·m${b.startFrictionAssumed && fin(b.startTorque) ? ' (기동마찰 1.5× 가정값)' : ''} · 입력 충격에서 기동 ${b.starts === true ? '가능 (모델)' : b.starts === false ? '불가 (모델)' : '미확정'}</p>
      ${stages}
      <p class="note">정적 스크리닝. 출력축의 비틀림은 캐리어로, Fr·Fa·기울임 M은 출력 베어링 지지로 전달됩니다. 치합력은 관성·백래시 충돌과 마찰 감쇠를 제외한 공칭 평형값입니다. 동심 베어링 분담은 단순 지지 평형 모델이며, 지지 치수를 입력하면 표시합니다. 치면 강도와 역효율은 참고값입니다.</p>
      <p class="note">운전·기동 마찰 미입력 시 기본 가정값(Schaeffler f₀=2.0 출력 베어링, 씰 0 N·m, 기동마찰 1.5×, 모터 저항 0 N·m 개방)으로 산출합니다. 실측값을 입력하면 입력값이 우선합니다. 치합 마찰계수는 현행 윤활 모델을 양방향에 적용한 근사입니다.</p>
      <p class="note">근거 <a href="https://www.mdpi.com/2076-0825/15/7/396">Willis 역전달 식 (16)</a> · <a href="https://wsupress.wayne.edu/9780814316634/">Müller</a> · <a href="https://djvu.online/file/1S57VDTRPNxl8">Kudryavtsev 편람</a> · <a href="https://www.iso.org/standard/30109.html">ISO/TR 14179-2</a> · <a href="https://tech.thk.com/en/products/pdf/en_b18_008.pdf">THK B18-8</a> · <a href="https://evolution.skf.com/us/using-a-friction-model-as-an-engineering-tool-2/">SKF 기동 마찰</a> · <a href="https://www.schaeffler.com/remotemedien/media/_shared_media/08_media_library/01_publications/schaeffler_2/tpi/downloads_8/tpi_176_de_en.pdf">Schaeffler TPI 176 p.38</a></p>`;
  }

  function renderHTML(snap, opts = {}) {
    const D = snap._srcD || opts.D, R = snap._srcR || opts.R, PGDDraw = opts.PGDDraw || root.PGDDraw;
    const m = snap.meta;
    const lockTag = m.locked
      ? `<span class="tag 모델" data-rep-lock>Rev ${m.rev} · 확정 잠금</span>`
      : `<span class="tag" data-rep-lock>Rev ${m.rev} · 작업 중</span>`;
    const draftNotice = m.hasUnsavedDraftDiff
      ? `<div class="rep-draft-note" data-rep-draft-note>현재 화면에 미저장 편집 내용이 있습니다. 이 리포트는 <b>확정 잠금본(Rev ${m.rev})</b> 수치와 도면으로 작성되었습니다.</div>`
      : '';

    if (snap.status === 'error') {
      return `<div class="rep-wrap"><div class="card rep-banner bad"><h2>${esc(m.name)}</h2><p class="bad"><b>${esc(snap.statusLabel)}</b></p><ul>${snap.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div></div>`;
    }

    const k = snap.kpi;
    const legacyRated = fin(k.requestRated) && k.requestRated > 0 && Math.abs(k.Trated - k.requestRated) > .005;
    const specified = (value, factor) => fin(value) && fin(k.Trated) && Math.abs(value - k.Trated * factor) > .005 ? ' (지정)' : '';
    const carTxt = (snap.carrierWidths || []).length ? `캐리어 두께 ${snap.carrierWidths.map(c => `${c.stage}단 ${f(c.width, 1)}(${c.support})`).join('/')}` : null;
    const setup = [snap.modPriority, snap.hasShift ? '전위 적용' : '무전위', carTxt].filter(Boolean).join(' · ');
    const factors = snap.ratedFactors || [];
    const factorSource = [...new Set(factors.map(s => s.kgSource).filter(Boolean))].join(' / ');
    const marginCls = fin(k.marginPct) ? (k.marginPct >= 0 ? 'good' : 'bad') : '';
    const marginStr = fin(k.marginPct) ? `${k.marginPct >= 0 ? '+' : ''}${k.marginPct.toFixed(1)}% (${k.marginNm >= 0 ? '+' : ''}${f(k.marginNm, 1)} N·m)` : '—';
    const drawCls = snap.drawingCheck.ok ? 'good' : 'bad';
    const drawTxt = snap.drawingCheck.ok
      ? `일치 (${snap.drawingCheck.checkedCount}/${snap.drawingCheck.checkedCount})`
      : `불일치 ${snap.drawingCheck.mismatches.length}건`;

    // 판정 근거 (외부 리뷰 2026-11-29): 계산 기준과 실물 예측을 분리 + 상용 로봇 관절 토크 배율 비교 (출처: work/T33, work/T21)
    const mods = (snap.gearSpec || []).map(g => g.mn).filter(fin);
    const minMod = mods.length ? Math.min(...mods) : NaN;
    const basisBox = `<div class="rep-basis note" data-rep-basis><b>판정 근거</b> — ① 계산: ISO 6336:2019 KISSsoft 방식(Kv 포함, Kγ AGMA 6123 표), KISSsoft 예제로 대조 검증한 계산식. ② 실물 예측: 소형 모듈${fin(minMod) ? ' (최소 m' + fTrim(minMod, 2) + ')' : ''} 보정 계수 1.00 — 공개 시험에서 침탄·연삭 외치 m0.45~0.6은 ISO보다 치근 +30~40%·피팅 +20% 여유가 보고되었으나 이온질화·내접 링 근거가 부족해 반영하지 않음(보수적). ③ 토크 배율: 본 설계 피크 ×2 · 비상 ×3(카탈로그 기준), 상용 로봇 관절 8종은 반복피크 2.3~3.6배 · 순간 4.2~7배 — 충격이 큰 관절은 피크·비상 토크를 직접 입력해 확인.</div>`;
    const holdBox = snap.holdReasons.length
      ? `<div class="rep-hold"><b>보류 사유 (${snap.holdReasons.length}건)</b><ul>${snap.holdReasons.map(h => `<li>${esc(h.text)}</li>`).join('')}</ul></div>`
      : `<div class="rep-pass"><b>확정 가능</b> — 계산·강도·베어링·도면 정합 항목을 모두 충족했습니다. 아래 가정값 목록만 최종 검토하세요.</div>`;

    const verdictRows = snap.verdict.map(v => {
      const badge = v.state === 'pass' ? '<b class="good">충족</b>' : v.state === 'fail' ? '<b class="bad">미달</b>' : '<span class="note">계산 불가</span>';
      const approxTag = v.approx ? ' <span class="tag">근사</span>' : '';
      return `<tr class="${v.state === 'fail' ? 'bad' : ''}" data-rep-v="${esc(v.id)}"><td class="l">${esc(v.label)}${approxTag}</td><td>${esc(v.valueText)}</td><td>${esc(v.targetText)}</td><td>${badge}</td><td class="l note">${esc(v.note)}</td></tr>`;
    }).join('');

    const assumptionItems = snap.assumptions.map(a =>
      `<div class="rep-assump-item"><span class="tag 가정">가정</span> <b>${esc(a.item)}</b>: <span>${esc(a.value)}</span> <small class="note">(${esc(a.group)}${a.basis ? ' · ' + esc(a.basis) : ''})</small></div>`
    ).join('');

    const gearRows = snap.gearSpec.map(g => {
      const snTxt = g.sn ? `${f(g.sn[0], 3)}~${f(g.sn[1], 3)}` : '—';
      const wkTxt = g.Wk ? `${f(g.Wk[0], 3)}~${f(g.Wk[1], 3)} (k=${g.k})` : '—';
      const mdTxt = g.Md ? `${f(g.Md[0], 3)}~${f(g.Md[1], 3)} (Ø${f(g.DM, 2)})` : '—';
      return `<tr data-rep-gear="${esc(g.stage + '-' + g.part)}"><td>${g.stage}단</td><td class="l"><b>${esc(g.part)}</b>${g.sharedRingBody ? ' <small class="note">(공유)</small>' : ''}</td><td>${g.z}</td><td>${fTrim(g.mn, 3)}</td><td>${fTrim(g.alpha, 1)}°</td><td>${fTrim(g.beta, 1)}°</td><td>${f(g.x, 4)}</td><td>${f(g.d, 3)}</td><td>${f(g.da, 3)}</td><td>${f(g.df, 3)}</td><td>${fTrim(g.b, 2)}</td><td>${g.grade}급</td><td>${g.qty}</td><td>${snTxt}</td><td>${wkTxt}</td><td>${mdTxt}</td><td class="${fin(g.SH) && g.SH < 1 ? 'bad' : ''}">${f(g.SH, 3)}</td><td class="${fin(g.SF) && g.SF < 1.4 ? 'bad' : ''}">${f(g.SF, 3)}</td><td class="l note">${esc(g.material)} · ${esc(g.heatTreat)}</td></tr>`;
    }).join('');

    // 검사 제원 (ISO 1328-1:2013 형태 · 등급별 허용 편차 µm) — 가공·검사 발주용
    const inspRows = snap.gearSpec.filter(g => g.insp && !g.sharedRingBody).map(g => `<tr data-rep-insp="${esc(g.stage + '-' + g.part)}"><td>${g.stage}단</td><td class="l">${esc(g.part)}</td><td>${g.grade ?? '—'}급</td><td>${f(g.insp.fp, 1)}</td><td>${f(g.insp.Fp, 1)}</td><td>${f(g.insp.Fa, 1)}</td><td>${f(g.insp.Fb, 1)}</td><td>${f(g.insp.Fr, 1)}</td></tr>`).join('');
    // 전위 선정 근거 (shift-rule.js) — 단마다 한 줄
    const SR = opts.PGDShiftRule || root.PGDShiftRule, EE = opts.PGD || root.PGD;
    const shiftWhy = (D && SR && EE) ? SR.explainDesign(EE, D).map(w => `<li data-rep-shift="${w.stage}"><b>${w.stage}단</b> ${esc(w.text)}</li>`).join('') : '';
    const drawCards = (D && R && PGDDraw) ? snap.drawingCheck.parts.map(p => {
      let svg = '';
      try { svg = PGDDraw.render(R, D, p.id); } catch (e) { svg = `<p class="bad">도면 생성 실패: ${esc(e.message)}</p>`; }
      return `<div class="rep-dw" data-rep-draw="${esc(p.id)}"><h4>${esc(p.label)} <small class="note">${esc(p.notes.join(' · '))}</small></h4>${svg}</div>`;
    }).join('') : '';

    return `<div class="rep-wrap" id="reportRoot">
      <div class="rep-head">
        <div>
          <p class="note rep-eyebrow">1페이지 요약 리포트 · <span data-rep-ver>${esc(m.calcVersion)}</span> · ${esc(m.basis)}</p>
          <h2 data-rep-name>${esc(m.name)}</h2>
          <p class="rep-meta"><span class="tag 규격" data-rep-cfg>${esc(m.config)}</span> ${lockTag} <span class="note">생성: ${esc(new Date(m.generatedAt).toLocaleString('ko-KR'))}</span></p>
        </div>
        <div class="rep-actions no-print">
          <button type="button" class="btn primary" id="repPrint">인쇄 / PDF 저장</button>
          <button type="button" class="btn" id="repHtmlDl">리포트 HTML 저장</button>
          <button type="button" class="btn" id="repJsonCopy">스냅샷 JSON 복사</button>
        </div>
      </div>

      <section class="card rep-page1">
        ${draftNotice}
        <div class="rep-status-row">
          <div><span class="note">종합 판정</span><div class="rep-status ${snap.status === 'pass' ? 'good' : 'bad'}" data-rep-status>${esc(snap.statusLabel)}</div></div>
          <div class="rep-draw-badge"><span class="note">2D 도면 ↔ 제원표 정합</span><div class="${drawCls}" data-rep-drawchk><b>${esc(drawTxt)}</b></div></div>
        </div>
        ${holdBox}
        ${basisBox}

        <div class="rep-kpis">
          <div class="rep-kpi"><span class="note">감속비 · 외형 · 질량</span><b data-rep-ratio>${f(k.ratio, 3)} : 1</b><small class="note">${fin(k.OD) ? `Ø${f(k.OD, 1)} × ${f(k.L, 1)} mm` : '—'}${fin(k.massG) ? ` · ${Math.round(k.massG)} g` : ''}</small></div>
          <div class="rep-kpi"><span class="note">허용 정격 / ${legacyRated ? '저장 정격' : '요구 정격(의뢰)'}</span><b><span data-rep-cap>${f(k.reducerCap, 2)}</span> / <span data-rep-req>${f(k.Trated, 1)}</span> N·m</b><small class="${marginCls}" data-rep-margin>여유율 ${esc(marginStr)}${legacyRated ? ` · 의뢰 ${f(k.requestRated, 1)} N·m` : ''}${k.grade5 ? `<br><span class="note" data-rep-grade5>ISO 5급 적용 시 ${f(k.grade5.cap, 2)} N·m (${k.grade5.capGainPct >= 0 ? '+' : ''}${f(k.grade5.capGainPct, 1)}%) · 여유율 ${k.grade5.marginPct >= 0 ? '+' : ''}${f(k.grade5.marginPct, 1)}%</span>` : ''}</small></div>
          <div class="rep-kpi"><span class="note">지배 부품</span><b data-rep-gov>${esc(k.governing)}</b><small class="note" data-rep-torques title="D009 토크 기준 B · 사용자 결정">피크 ${f(k.Tpeak, 1)}${specified(k.Tpeak, 2)} · 비상 ${f(k.Temerg, 1)}${specified(k.Temerg, 3)} N·m<br>기본 ×2 / ×3 · ${f(k.rpm, 0)} rpm · ${f(k.lifeH, 0)} h</small></div>
          <div class="rep-kpi"><span class="note">출력 베어링</span><b>${esc(k.outBearing)}</b><small class="note" data-rep-bearing-m0>기울임 M0 참고 ${f(k.bearingM0, 1)} N·m</small></div>
        </div>
        <p class="rep-meta note" data-rep-design-method>${esc(setup)}${factors.length ? ` · ${factors.map(s => `${s.stage}단 Kγ ${f(s.kg, 3)} · Kv ${s.kv.map(v => f(v, 3)).join('/')}`).join(' / ')}${factorSource ? ` · ${esc(factorSource)}` : ''}` : ''}</p>

        <h3>항목별 합불 판정 (정격 · 피크 · 정지 · 비상 · 베어링 · 핀)</h3>
        <div class="scroll"><table class="rep-tbl rep-verdict-tbl">
          <tr><th class="l">항목</th><th>계산값</th><th>기준</th><th>판정</th><th class="l">비고</th></tr>
          ${verdictRows}
        </table></div>
        ${gearGoverningHTML(snap.gearGoverning, snap.gearGradeComparison)}

        <h3>가정값 목록 (${snap.assumptions.length}건 · 확정 전 확인 대상)</h3>
        <div class="rep-assump-grid" data-rep-assumptions>
          ${assumptionItems || '<p class="note">등록된 가정값이 없습니다.</p>'}
        </div>
      </section>

      <section class="card rep-page2">
        <h3>기어 제원표 (발주 · 가공 기준 · 확정본 100% 일치)</h3>
        <div class="scroll"><table class="rep-tbl rep-spec">
          <tr><th>단</th><th class="l">부품</th><th>z</th><th>mn</th><th>αn</th><th>β</th><th>x</th><th>d</th><th>da</th><th>df</th><th>b</th><th>등급</th><th>수량</th><th>치두께 sn</th><th>걸치기 Wk</th><th>볼넘김 Md</th><th>SH</th><th>SF</th><th class="l">재질 · 열처리</th></tr>
          ${gearRows}
        </table></div>
        ${shiftWhy ? `<p class="note"><b>전위 선정 근거</b> (규칙: 무전위 우선 → 유성·링 표준 전위 → 최대 미끄럼률 최소 → 전위량 최소)</p><ul class="note">${shiftWhy}</ul>` : ''}
        ${inspRows ? `<h3>검사 제원 (허용 편차 µm · ISO 1328-1:2013 식 형태, 원문 대조 전)</h3>
        <div class="scroll"><table class="rep-tbl rep-insp"><tr><th>단</th><th class="l">부품</th><th>등급</th><th>단일 피치 fp</th><th>누적 피치 Fp</th><th>전체 치형 Fα</th><th>전체 잇줄 Fβ</th><th>흔들림 Fr</th></tr>${inspRows}</table></div>
        <p class="note">Fα = √(fHα²+ffα²), Fβ = √(fHβ²+ffβ²), Fr = 0.9·Fp(가정). 측정 치수(걸치기·오버볼)는 위 표.</p>` : ''}
      </section>

      ${drawCards ? `<section class="card rep-page3">
        <h3>2D 부품 도면 (제원표 연동 · 정합 ${esc(drawTxt)})</h3>
        <div class="rep-dw-grid">${drawCards}</div>
      </section>` : ''}
      ${snap.backdrive ? `<section class="card rep-page3" data-rep-backdrive><h3>역구동 · 외부 충격</h3>${renderBackdrive(snap.backdrive)}</section>` : ''}
    </div>`;
  }

  function buildStandaloneHTML(snap, D, R) {
    const body = renderHTML(snap, { D: snap._srcD || D, R: snap._srcR || R });
    return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${esc(snap.meta.name)} — 유성감속기 설계 리포트</title>
<style>
@page{size:A4 portrait;margin:8mm 9mm}
*{box-sizing:border-box}
body{margin:0;padding:8px;font:10.5px/1.3 "Pretendard","Malgun Gothic",system-ui,sans-serif;color:#111;background:#fff}
.no-print{display:none!important}
.rep-head{display:flex;justify-content:space-between;align-items:flex-start;margin:0 0 6px}
.rep-eyebrow{margin:0 0 2px;font-size:9.5px}.rep-meta{margin:2px 0 0;display:flex;gap:6px;align-items:center}
h2{margin:0;font-size:15px;line-height:1.2}h3{margin:7px 0 3px;font-size:11px;border-bottom:1px solid #ddd;padding-bottom:2px}h4{margin:6px 0 3px;font-size:11px}
.card{border:1px solid #ccc;border-radius:4px;padding:7px 9px;margin:0 0 8px;background:#fff}
.note{color:#555;font-size:9.5px}.good{color:#1b6b3a}.bad{color:#b42318}
.tag{display:inline-block;font-size:8.5px;padding:0 5px;border-radius:999px;border:1px solid #bbb;color:#444}
.tag.가정{border-color:#b42318;color:#b42318}.tag.규격{border-color:#1d5fbf;color:#1d5fbf}.tag.모델{border-color:#1b6b3a;color:#1b6b3a}
.rep-draft-note{background:#fff8e6;border:1px solid #e0b860;border-radius:4px;padding:4px 7px;margin:0 0 5px;font-size:9.5px}
.rep-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:5px 0 6px}.rep-kpi{border:1px solid #ddd;border-radius:4px;padding:5px 6px}
.rep-kpi b{display:block;font-size:12px;margin:1px 0}.rep-kpi small{font-size:8.5px}
.rep-status-row{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px}.rep-status{font-size:13px;font-weight:700}
.rep-hold{background:#fff3f1;border:1px solid #e0a095;border-radius:4px;padding:4px 7px;margin:0 0 5px;font-size:9.5px}.rep-hold ul{margin:2px 0 0;padding-left:15px}.rep-basis{border:1px solid #ccc;border-radius:4px;padding:4px 7px;margin:0 0 5px;font-size:9px;line-height:1.35}
.rep-pass{background:#eef8f1;border:1px solid #9cc7b0;border-radius:4px;padding:4px 7px;margin:0 0 5px;font-size:9.5px}
table{width:100%;border-collapse:collapse;font-size:9.5px;font-variant-numeric:tabular-nums}th,td{padding:2px 4px;border-bottom:1px solid #e2e2e2;text-align:right;vertical-align:top}
th.l,td.l{text-align:left}tr.bad td{color:#b42318}
.rep-verdict-tbl td.note{max-width:210px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rep-assump-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 10px;font-size:8.8px;line-height:1.25}
.rep-assump-item{padding:1.5px 0;border-bottom:1px dotted #e5e5e5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rep-page1{break-after:page;page-break-after:always}
.rep-page2,.rep-page3{break-before:page;page-break-before:always}
.rep-dw-grid{display:grid;grid-template-columns:1fr;gap:10px}
.dw-row{display:grid;grid-template-columns:1fr 1fr;gap:8px}.dw-v{margin:0;background:#f7f7f4;border:1px solid #d9d9d4;padding:4px}
.dw-svg{width:100%;height:auto;display:block;font:10px sans-serif}
.dw-svg .ol{fill:none;stroke:#1f2328;stroke-width:1.1}.dw-svg .th{fill:none;stroke:#1f2328;stroke-width:.6}.dw-svg .cl,.dw-svg .axis{fill:none;stroke:#8a3b2e;stroke-width:.6;stroke-dasharray:9 2 2 2}
.dw-svg .cut{fill:#e8eaed;stroke:#1f2328;stroke-width:1.1}.dw-svg .tooth{fill:#e2e4e8;stroke:#1f2328;stroke-width:.6}.dw-svg .void{fill:#f7f7f4;stroke:#1f2328;stroke-width:.8}
.dw-svg .dm line,.dw-svg .dm polyline{stroke:#55575c;stroke-width:.7;fill:none}.dw-svg .dm text{fill:#333}
</style></head><body>${body}</body></html>`;
  }

  const api = { CALC_VERSION, buildSnapshot, renderHTML, buildStandaloneHTML, verifyDrawingConsistency, renderBackdrive, gearGoverningHTML };
  root.PGDReport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
