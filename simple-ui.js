/* T13 간소화 첫 화면 — 시안 A (단계 집중형, globalThis.PGDSimpleUI)
   1단계 요구 조건 입력 5칸 + [추천 제원 찾기] → 2단계 추천 3안 카드(허용 정격·여유율·질량·신호등) → 3단계 3D + 판정 요약 + [리포트]/[저장]
   용어 원칙: 정격 토크 = 기어 설계 기준(허용 정격 / 요구 정격), 피크 ×2 · 비상 ×3, M0 = 베어링 기울임 참고값, 여유율 = 요구 정격 대비 통일. */
(function (root) {
  'use strict';

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fin = x => Number.isFinite(x);

  const S = {
    input: { Trated: 20, ratio: 16, OD: 90, H: 55, hollow: '', shift: 'any', helix: 'any', ring: 'any' },
    recs: [],
    missingRoles: [],
    extras: [],
    separateComparison: null,
    improvements: [],
    pick: 0,
    busy: false,
    prog: '',
    msg: '',
    worker: null,
    view3d: null,
    initialized: false,
  };

  function dispose3D() {
    if (S.view3d) { try { S.view3d.dispose(); } catch (_) { } S.view3d = null; }
  }

  const AUTO_OD = 200, AUTO_L = 150;
  const blank = v => String(v ?? '').trim() === '';
  // 필수 입력(정격 토크·감속비) 확인 — 숨은 기본값으로 계산하지 않음
  function inputErrors() {
    const err = {};
    const T = +S.input.Trated, i = +S.input.ratio;
    // 토크·감속비는 비워도 됨 → 탐색 모드 (사용자 2026-11-29). 단 둘 중 하나라도 비면 목표 외경 필수
    if (!blank(S.input.Trated) && !(T > 0)) err.spT = '정격 토크는 0보다 커야 합니다 (비우면 탐색 모드)';
    if (!blank(S.input.ratio) && !(i >= 3)) err.spR = '감속비는 3 이상 (비우면 여러 감속비 탐색)';
    else if (!blank(S.input.ratio) && Math.abs(i * 2 - Math.round(i * 2)) > 1e-9) err.spR = '감속비는 0.5 단위로 입력하세요 (예: 22.5) — 요청값과 정확히 같은 조합만 찾습니다';
    if ((blank(S.input.Trated) || blank(S.input.ratio)) && blank(S.input.OD)) err.spD = '토크나 감속비를 비우면 목표 외경은 꼭 입력하세요 (그 외경 안의 조합을 탐색)';
    if (!blank(S.input.OD) && !(+S.input.OD >= 20)) err.spD = '목표 외경은 20 mm 이상 (비우면 자동)';
    if (!blank(S.input.H) && !(+S.input.H >= 10)) err.spL = '목표 길이는 10 mm 이상 (비우면 자동)';
    return err;
  }

  function buildBaseDesign(E) {
    const D = E.defaultDesign();
    D.config.stages = 2;
    D.config.sharedRing = false;
    D.stages = [JSON.parse(JSON.stringify(D.stages[0])), JSON.parse(JSON.stringify(D.stages[0]))];
    D.stages.forEach(s => { s.grade = 6; }); // 사용자 2026-11-28: 기본 ISO 6급(5급 효과는 리포트에 별도 표기)
    D.materials = [...D.materials.slice(0, 3), ...D.materials.slice(0, 3)];
    const T = Math.max(0.5, +S.input.Trated || 0.5);
    D.req.Trated = T;
    D.req.Tpeak = +(T * 2).toFixed(2);
    D.req.Temerg = +(T * 3).toFixed(2);
    D.req.s0 = 1;
    D.req.ratio = Math.max(2, +S.input.ratio || 16);
    // 빈 칸 = 자동(제한 없음): 외경 AUTO_OD · 길이 AUTO_L 상한으로 탐색 (가정값, 사용자 2026-11-28)
    D.req.Dmax = blank(S.input.OD) ? AUTO_OD : Math.max(20, +S.input.OD);
    D.req.Lmax = blank(S.input.H) ? AUTO_L : Math.max(15, +S.input.H);
    D.req.lifeH = 20000; // 사용자 Q5: 정격 수명 기본 20,000 h
    D.req.rpm = 2000;
    // 관절 외력 기본값 = 정격 토크 비례 (사용자 2026-11-28 1A, 가정값): T=20 N·m이면 80/30/10
    D.req.ext = { Fr: +(4 * T).toFixed(2), Fa: +(1.5 * T).toFixed(2), M: +(0.5 * T).toFixed(2) };
    D.req.duty = [{ torque: 100, time: 100, rpm: 0, mode: 'rated' }];
    D.loads.kgMode = 'agma';
    D.loads.KA = 1.25; // 사용자 Q1: 사용계수 KA 기본 1.25 (로봇 관절 충격)
    return D;
  }

  const selRec = () => S.pick >= 100 ? (S.extras || [])[S.pick - 100] : S.recs[S.pick];
  const capOf = r => r.cap ?? r.reducerCap ?? 0;
  const massGOf = r => Math.round((r.mass ?? 0) * 1000);
  const roleOf = (r, i) => r.role || ['표준 균형', '저관성·고효율·경량', '고토크·고강성'][i] || `추천 ${i + 1}안`;
  function comparisonHTML(comparison) {
    if (!comparison) return '';
    const rows = [['공유 링', comparison.shared], ['분리 링', comparison.separate]].map(([label, row]) =>
      `<tr><th scope="row">${label}</th><td>${esc(row.bearing)}</td><td>${esc(row.teeth)}</td><td>${row.OD.toFixed(1)}×${row.H.toFixed(1)}</td><td>${row.cap.toFixed(2)}</td><td>${row.massG.toFixed(1)}</td></tr>`).join('');
    return `<details data-ring-comparison><summary>더 가벼운 분리 링 비교</summary><div class="scroll"><table><thead><tr><th>구성</th><th>베어링</th><th>단별 잇수</th><th>외경×길이 (mm)</th><th>허용 정격 (N·m)</th><th>질량 (g)</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  }
  const failOf = r => r.fullyFeasible ? 0 : (r.failCount ?? 1);
  const modeOf = r => ({ one: '1단', shared: '2단 공유', sep: '2단 분리' }[r.type] || '');
  const brgFsOf = r => {
    const s = r.bearingLimits?.s0Ext;
    if (fin(s)) return s;
    const b = r.D?.outBearing, ext = r.D?.req?.ext;
    if (b?.C0 > 0 && b?.dp > 0 && ext) {
      const P0 = (ext.Fr || 0) + 2000 * (ext.M || 0) / b.dp + 0.44 * (ext.Fa || 0);
      return P0 > 0 ? b.C0 / P0 : Infinity;
    }
    return Infinity;
  };
  const brgEmergFsOf = r => {
    const se = r.bearingLimits?.s0Emerg;
    if (fin(se)) return se;
    const fs = brgFsOf(r);
    return fin(fs) ? fs / 3 : Infinity;
  };
  const brgM0Of = r => {
    if (fin(r.bearingLimits?.M0)) return r.bearingLimits.M0;
    const b = r.D?.outBearing;
    return (b?.C0 > 0 && b?.dp > 0) ? b.C0 * b.dp / 2000 : NaN;
  };
  const fmtFs = fs => !fin(fs) ? '무부하' : fs > 99 ? '>99' : fs.toFixed(1);
  // 토크 기준: 요구 정격 = 의뢰값, 피크 = 2×, 비상 = 3× (카탈로그 기준), 여유율 = 요구 정격 대비
  const marginPctOf = (r, reqTrated) => reqTrated > 0 ? ((capOf(r) / reqTrated) - 1) * 100 : 0;

  function applyReqToDesign(item) {
    const D = JSON.parse(JSON.stringify(item.D));
    // 정격 = 계산에 쓴 요구 토크. 탐색 모드(토크 빈칸)면 그 안의 검증 허용 정격 (외부 리뷰 #2: 0.5 N·m가 넘어가던 문제)
    const T = Math.max(0.5, S.ran?.T ?? (item.verifiedT ?? item.cap ?? +S.input.Trated));
    D.req.Trated = +T.toFixed(3);
    D.req.Tpeak = +(T * 2).toFixed(2);
    D.req.Temerg = +(T * 3).toFixed(2);
    D.req.ext = { Fr: +(4 * T).toFixed(2), Fa: +(1.5 * T).toFixed(2), M: +(0.5 * T).toFixed(2) };   // 외력도 T 비례로 재세팅
    D.req.s0 = 1;
    D.name = `추천안 · ${roleOf(item, S.pick)} (i=${item.ratio.toFixed(1)})`;
    return D;
  }

  function html(gearSpecs) {
    const inp = S.input;
    const fe = S.fieldErr || {};
    const errHTML = Object.keys(fe).length ? `<p class="note bad" id="spErr" role="alert">${Object.values(fe).map(esc).join(' · ')}</p>` : '';
    const exploring = !!S.ran?.explore;
    const reqT = Math.max(0.5, S.ran?.T ?? (+inp.Trated || 0.5));
    const peakT = reqT * 2, emergT = reqT * 3;
    // 축 결합 한 줄 (사용자 지적 10): 모터축–1단 썬, 1단 캐리어–2단 썬
    const JN = { integral: '일체', spline: '스플라인', key: '키', press: '압입', clamp: '클램프', pin: '다웰 핀', flange: '볼트 플랜지' };
    const jointLine = D => {
      if (!D?.struct) return '';
      const a = D.struct.jointAuto || {}, two = (D.config?.stages || D.stages?.length) > 1;
      const t = (k, label) => `${label} <b>${JN[D.struct[k]] || D.struct[k]}</b>${a[k] ? ` <span class="note">(${JN[a[k].from] || a[k].from} 전달 부족 → 자동 변경)</span>` : ''}`;
      return `<p class="note" data-sp-joint>축 결합: ${t('s1motor', '모터축–1단 썬')}${two ? ` · ${t('c1s2', '1단 캐리어–2단 썬')}` : ''} · 치수·판정은 전문 모드 2-5/2-6</p>`;
    };
    const cardsHTML = S.recs.map((r, i) => {
      const cap = capOf(r), fails = failOf(r), m = marginPctOf(r, reqT), fs = brgFsOf(r), fsE = brgEmergFsOf(r);
      const cls = fails === 0 ? 'ok' : fails <= 1 ? 'warn' : 'bad';
      const lbl = fails === 0 ? '충족' : `미달 ${fails}건`;
      const modLbl = r.modTierLabel || (r.modTier ? `모듈 ${r.modTier}순위` : '');
      const modStr = (r.stages || []).map(s => `m${s.m}`).join('+');
      const brgModel = r.bearing?.model || r.D?.outBearing?.name || '—';
      const supplyTag = r.supplyWarning || r.supplyLabel || (r.supplyTier >= 1 && r.supplyTier <= 5 ? `베어링 ${r.supplyTier}순위` : '목록 외');
      const relaxTag = (r.relaxedRules && r.relaxedRules.length) ? ` · 완화: ${r.relaxedRules.join(', ')}` : '';
      const shiftTag = r.shiftApplied ? ' · 전위 적용' : '';
      // 사용자 3A: 목표 외경·길이 대비 % (외경 = 링 림 외경), 여유율 상한 초과 표시 (1A)
      // 외경 = 전체(링 림·출력 베어링 중 큰 값), 괄호에 링 림 외경
      const odRef = Math.max(r.ringOD ?? 0, r.OD ?? 0), pctOf = (v, ref) => ref > 0 ? Math.round((v / ref - 1) * 100) : 0;
      const dOD = pctOf(odRef, S.ran?.OD), dH = pctOf(r.H, S.ran?.H), sgn = v => (v > 0 ? '+' : '') + v + '%';
      const envTag = `목표 대비 외경 ${S.ran?.autoOD ? '자동' : sgn(dOD)} · 길이 ${S.ran?.autoH ? '자동' : sgn(dH)}${r.ringOD && Math.abs(r.ringOD - odRef) > 0.5 ? ' · 링 Ø' + r.ringOD.toFixed(0) : ''}`;
      const overTag = r.overMargin ? ` (역할 범위 +${(r.marginWindowPct ?? 0).toFixed(0)}% 초과 — 범위 안 안 없음)` : '';
      return `<article class="sp-opt ${i === S.pick ? 'sel' : ''}" data-sp-pick="${i}" tabindex="0" role="button" aria-pressed="${i === S.pick}">
        <div class="sp-opt-top"><span class="sp-role">${esc(roleOf(r, i))}</span><span class="sp-light ${r.tier6Fallback || (r.relaxedRules && r.relaxedRules.length) ? 'warn' : cls}"><i></i>${esc(r.tier6Fallback ? '충족·6순위' : lbl)}</span></div>
        <div class="sp-big">${cap.toFixed(1)} <small>N·m (허용 정격)</small></div>
        <div class="sp-meta">
          ${exploring && !S.ran?.T ? `<div>탐색 모드<b data-sp-card-margin="${i}">요구 토크 없음 · 감속비 ${r.ratio.toFixed(1)}</b></div>` : `<div>여유율 (요구 ${reqT.toFixed(1)} 대비)<b class="${m >= 0 ? 'good' : 'bad'}" data-sp-card-margin="${i}">${m >= 0 ? '+' : ''}${m.toFixed(1)} %${overTag ? `<small class="warn" data-sp-card-over="${i}">${esc(overTag)}</small>` : ''}</b></div>`}
          <div>베어링 · 정격/비상 fs<b data-sp-card-fs="${i}">${esc(brgModel)} (<span class="${r.tier6Fallback ? 'warn' : ''}">${esc(supplyTag)}</span>) · fs ${fmtFs(fs)} / ${fmtFs(fsE)}</b></div>
          <div>피크 · 비상 (×2 / ×3)<b data-sp-card-req="${i}">${exploring && !S.ran?.T ? '허용 ' + (cap * 2).toFixed(1) + ' · ' + (cap * 3).toFixed(1) : peakT.toFixed(0) + ' · ' + emergT.toFixed(0)} N·m</b></div>
          <div>질량 · 외경×길이<b data-sp-card-tier="${i}">${massGOf(r)} g · Ø${odRef.toFixed(0)}×${r.H.toFixed(0)} <small data-sp-card-env="${i}">(${esc(envTag)})</small> · ${esc(modeOf(r))}${modLbl ? ` · ${esc(modLbl)}(${esc(modStr)})` : ''}${shiftTag}${relaxTag ? `<small class="warn" data-sp-card-relax="${i}">${esc(relaxTag)}</small>` : ''}</b></div>
        </div>
      </article>`;
    }).join('') + S.missingRoles.map(({ roleId, title, reason }) =>
      `<article class="sp-opt" data-sp-missing="${esc(roleId)}"><div class="sp-role">${esc(title)}</div><p class="note">대안 없음</p>${reason ? `<p class="note" data-sp-missing-reason="${esc(roleId)}">이유: ${esc(reason)}</p>` : ''}</article>`).join('');
    const notesHTML = S.msg && !S.busy ? `<p class="note" role="status">${esc(S.msg)}</p>` : '';
    // 추가 후보 (사용자 2A): 역할 조건은 만족했지만 대표로 뽑히지 않은 조합 — 클릭하면 아래에 표시
    // 직경 안 한계 (사용자 2026-11-29): 가능 감속비 범위·최대 허용 정격 + 감속비별 막대
    const env = S.envelope, sm = S.envSummary;
    const envHTML = env && exploring ? `<div class="sp-env" data-sp-env><p class="sp-env-sum"><b>Ø${sm ? sm.OD : S.ran?.OD} 안 한계</b> — ${sm ? `감속비 ${env.length}개 중 가능 <b>${env.filter(e => e.ok).map(e => e.ratio).join(', ')}</b> · 최대 허용 정격 <b data-sp-env-cap>${sm.capMax.toFixed(1)} N·m</b> (감속비 ${sm.capMaxRatio})` : '가능한 조합 없음'} <small class="note">· ${sm && sm.exact ? '미리 계산한 한계표 기준(조합·치폭·베어링별로 전 항목 검증한 값)' : '감속비마다 표본 조합으로 찾은 값(실제 한계는 이 이상일 수 있음) — [전체 조합 탐색]은 더 넓게 찾음'} · 기준 6급·20,000 h·2,000 rpm·피크 ×2·비상 ×3</small></p>
      <div class="scroll"><table class="sp-env-t"><thead><tr><th>감속비</th><th>최대 허용 정격 (이 외경 안 한계)</th><th>그때 질량 · 외경×길이</th><th>가장 가벼운 안</th></tr></thead><tbody>${env.map(e => e.ok
        ? `<tr><td>${e.ratio}</td><td><span class="sp-bar" style="width:${Math.max(3, e.capMax / sm.capMax * 55).toFixed(0)}%"></span> <b>${e.capMax.toFixed(1)} N·m</b></td><td>${e.massG.toFixed(0)} g · Ø${e.OD.toFixed(0)}×${e.H.toFixed(0)} · ${e.stages}단</td><td>${e.lightCap.toFixed(1)} N·m · ${e.lightMassG.toFixed(0)} g</td></tr>`
        : `<tr class="note"><td>${e.ratio}</td><td colspan="3">이 외경 안 불가</td></tr>`).join('')}</tbody></table></div></div>` : '';
    const extrasHTML = (S.extras || []).length ? `<details class="sp-extras" ${S.pick >= 100 ? 'open' : ''}><summary>다른 조합 ${S.extras.length}개 더 보기</summary><div class="scroll"><table><thead><tr><th>조건</th><th>허용 정격</th><th>여유율</th><th>질량</th><th>외경×길이</th><th>모듈·잇수</th><th>베어링</th></tr></thead><tbody>${S.extras.map((r, j) => `<tr data-sp-pick="${100 + j}" tabindex="0" role="button" class="${S.pick === 100 + j ? 'sel' : ''}"><td>${esc(r.role)}</td><td>${capOf(r).toFixed(1)} N·m</td><td>${exploring && !S.ran?.T ? '—' : (marginPctOf(r, reqT) >= 0 ? '+' : '') + marginPctOf(r, reqT).toFixed(1) + '%'}</td><td>${massGOf(r)} g</td><td>Ø${Math.max(r.ringOD ?? 0, r.OD ?? 0).toFixed(0)}×${r.H.toFixed(0)}</td><td>${esc((r.stages || []).map(s => 'm' + s.m + ' ' + s.s + '/' + s.p + '/' + s.R + '×' + s.n).join(' + '))}</td><td>${esc(r.bearing?.model || '—')}</td></tr>`).join('')}</tbody></table></div></details>` : '';
    const improvementHTML = S.improvements.length ? `<details><summary>미달안과 개선 조치</summary>${S.improvements.map(({ title, reasons, actions }) =>
      `<p class="note"><b>${esc(title)}</b> · ${esc(reasons.join(' · '))}</p><ul class="note">${actions.map(w =>
        `<li>${esc(w.action)} · ${w.applied ? `${w.feasible ? '충족' : '미달'} · ${w.cap.toFixed(2)} N·m · ${w.massG.toFixed(1)} g` : esc(w.note)}</li>`).join('')}</ul>`).join('')}</details>` : '';

    const sel = selRec();
    let sumHTML = '<p class="note">위에서 추천안을 선택하면 3D 형상과 판정 요약이 표시됩니다.</p>';
    if (sel) {
      const cap = capOf(sel), fails = failOf(sel), ok = fails === 0, m = marginPctOf(sel, reqT), fs = brgFsOf(sel), fsE = brgEmergFsOf(sel), m0 = brgM0Of(sel);
      const selSupply = sel.supplyLabel || (sel.supplyTier >= 1 && sel.supplyTier <= 5 ? `베어링 ${sel.supplyTier}순위` : '목록 외');
      sumHTML = `
        <div>
          <div class="sp-sum-head">
            <b>${esc(roleOf(sel, S.pick))}</b>
            <span class="sp-light ${ok ? 'ok' : 'bad'}"><i></i>${ok ? '전 항목 충족' : `미달 ${fails}건`}</span>
          </div>
          <div class="sp-kpis">
            <div class="sp-kpi"><span>허용 정격 / 요구 정격</span><b data-sp-sum-req>${cap.toFixed(1)} / ${reqT.toFixed(1)} N·m</b></div>
            <div class="sp-kpi"><span>여유율 (요구 정격 대비)</span><b class="${m >= 0 ? 'good' : 'bad'}" data-sp-sum-margin>${m >= 0 ? '+' : ''}${m.toFixed(1)} %</b></div>
            <div class="sp-kpi"><span>피크 · 비상 (×2 / ×3)</span><b data-sp-sum-pe>${peakT.toFixed(1)} · ${emergT.toFixed(1)} N·m</b></div>
            <div class="sp-kpi"><span>정격 fs · 비상 fs (M0 점검)</span><b data-sp-sum-fs>정격 ${fmtFs(fs)} · 비상 ${fmtFs(fsE)}${fin(m0) ? ` · M0 ${m0.toFixed(1)}` : ''}</b></div>
          </div>
          <p class="sp-gov note" data-sp-sum-tier>감속비 <b>${sel.ratio.toFixed(2)}:1</b> · Ø${sel.OD.toFixed(0)}×${sel.H.toFixed(0)} · <b>${massGOf(sel)}g</b> · 지배: <b>${esc(sel.gov || '—')}</b> · 베어링: <b>${esc(sel.bearing?.model || sel.D?.outBearing?.name || '—')} (${esc(selSupply)})</b>${sel.modTierLabel ? ` · <b>${esc(sel.modTierLabel)}</b> (${esc((sel.stages || []).map(s => 'm' + s.m).join('+'))})` : ''}${sel.shiftApplied ? ' · <b>전위 적용</b>' : ''}</p>
          ${jointLine(sel.D)}
          ${sel.grade5 && Number.isFinite(sel.grade5.cap) ? `<p class="note" data-sp-grade5>ISO 5급 적용 시: 허용 정격 <b>${sel.grade5.cap.toFixed(1)} N·m</b> (${sel.grade5.capGainPct >= 0 ? '+' : ''}${(sel.grade5.capGainPct ?? 0).toFixed(1)}%) · 여유율 ${(sel.grade5.marginPct ?? 0) >= 0 ? '+' : ''}${(sel.grade5.marginPct ?? 0).toFixed(1)}%</p>` : ''}
          <p class="note" data-sp-basis>적용 기준(가정값): ISO 6급 · 사용계수 KA 1.25 · 정격 수명 20,000 h · 관절 외력 Fr 4·T N · Fa 1.5·T N · M 0.5·T N·m (정격 토크 비례) · 피크·비상 정적 SF ≥ 1.2</p>
          ${S.msg ? `<p class="note good" id="spMsg">${esc(S.msg)}</p>` : ''}
        </div>
        <div class="sp-actions">
          <button class="btn primary" id="spReport" type="button">1페이지 리포트 보기</button>
          <button class="btn" id="spSave" type="button">내 설계에 저장</button>
        </div>`;
    }

    return `<div class="sp-wrap" id="simpleDesign">
      <section class="card">
        <p class="sp-step">1단계 · 요구 조건 입력 (핵심 5항목 + 선택 3종)</p>
        <div class="sp-in-row">
          <label class="f">요구 정격 토크 (N·m)<input id="spT" type="number" step="any" min="0.5" value="${esc(inp.Trated)}" placeholder="빈칸=탐색"${fe.spT ? ' aria-invalid="true"' : ''}></label>
          <label class="f">목표 감속비<input id="spR" type="number" step="any" min="3" value="${esc(inp.ratio)}" placeholder="빈칸=탐색"${fe.spR ? ' aria-invalid="true"' : ''}></label>
          <label class="f">목표 외경 (mm)<input id="spD" title="전체 외경(링기어 림·출력 베어링 중 큰 값) 기준. 역할별 상한: 경량 100% · 표준 105% · 고토크 125%" type="number" step="any" min="20" value="${esc(inp.OD)}" placeholder="빈칸=자동"${fe.spD ? ' aria-invalid="true"' : ''}></label>
          <label class="f">목표 길이 (mm)<input id="spL" title="역할별 상한: 경량 100% · 표준 105% · 고토크 125%" type="number" step="any" min="10" value="${esc(inp.H)}" placeholder="빈칸=자동"${fe.spL ? ' aria-invalid="true"' : ''}></label>
          <label class="f">중공 지름 (mm)<input id="spH" type="number" step="any" min="0" value="${esc(inp.hollow)}" placeholder="빈칸=자동 · 0=중실"></label>
          <div class="sp-btn-col">
            <button class="btn primary" id="spGo" type="button" ${S.busy ? 'disabled' : ''}>${S.busy ? '계산 중…' : '추천 제원 찾기'}</button>
            ${S.busy ? '<button class="btn" id="spCancel" type="button">취소</button>' : '<button class="btn" id="spGoAll" type="button" title="후보를 줄이지 않고 모든 조합을 평가해 더 가벼운·더 강한 안을 찾습니다 (느림). 헬리컬·전위·링기어 선택은 무시하고 전부 탐색합니다">전체 조합 탐색</button>'}
          </div>
        </div>
        <div class="sp-opts" data-sp-opts>
          <div class="sp-optgrp"><span class="note">헬리컬</span><div class="sp-seg" role="group" aria-label="헬리컬"><button type="button" class="btn${(inp.helix || 'any') === 'any' ? ' on' : ''}" data-sp-opt="helix" data-val="any" aria-pressed="${(inp.helix || 'any') === 'any'}" title="스퍼·헬리컬(12°)을 단별로 자동 선택 (1·2단 혼합 포함)">자동</button><button type="button" class="btn${(inp.helix || 'any') === 'spur' ? ' on' : ''}" data-sp-opt="helix" data-val="spur" aria-pressed="${(inp.helix || 'any') === 'spur'}" title="1·2단 모두 스퍼(0°)">스퍼만</button><button type="button" class="btn${(inp.helix || 'any') === 'helical' ? ' on' : ''}" data-sp-opt="helix" data-val="helical" aria-pressed="${(inp.helix || 'any') === 'helical'}" title="1·2단 모두 헬리컬(12°)">헬리컬만</button></div></div>
          <div class="sp-optgrp"><span class="note">전위</span><div class="sp-seg" role="group" aria-label="전위"><button type="button" class="btn${(inp.shift || 'any') === 'any' ? ' on' : ''}" data-sp-opt="shift" data-val="any" aria-pressed="${(inp.shift || 'any') === 'any'}" title="전위 기어 포함">허용</button><button type="button" class="btn${(inp.shift || 'any') === 'none' ? ' on' : ''}" data-sp-opt="shift" data-val="none" aria-pressed="${(inp.shift || 'any') === 'none'}" title="표준 치형(전위계수 0) 기어만 — 조합이 줄어 카드가 빌 수 있음">무전위만</button></div></div>
          <div class="sp-optgrp"><span class="note">링기어</span><div class="sp-seg" role="group" aria-label="링기어"><button type="button" class="btn${(inp.ring || 'any') === 'any' ? ' on' : ''}" data-sp-opt="ring" data-val="any" aria-pressed="${(inp.ring || 'any') === 'any'}" title="공유·분리 자동 선택 (표준안은 공유 우선, 경량안은 분리 우선)">자동</button><button type="button" class="btn${(inp.ring || 'any') === 'shared' ? ' on' : ''}" data-sp-opt="ring" data-val="shared" aria-pressed="${(inp.ring || 'any') === 'shared'}" title="1·2단이 링기어 하나를 함께 씀 (같은 모듈·잇수·비틀림각)">공유만</button><button type="button" class="btn${(inp.ring || 'any') === 'sep' ? ' on' : ''}" data-sp-opt="ring" data-val="sep" aria-pressed="${(inp.ring || 'any') === 'sep'}" title="1·2단 링기어 따로">분리만</button></div></div>
          <div class="sp-optgrp"><span class="note">공석 완화</span><div class="sp-seg" role="group" aria-label="공석 완화"><button type="button" class="btn${(inp.relax || 'on') === 'on' ? ' on' : ''}" data-sp-opt="relax" data-val="on" aria-pressed="${(inp.relax || 'on') === 'on'}" title="공석 시 6순위 베어링·경량-표준 질량차 10%·치폭≤1.25·d썬을 경고 배지와 함께 폴백 허용">완화 허용</button><button type="button" class="btn${(inp.relax || 'on') === 'strict' ? ' on' : ''}" data-sp-opt="relax" data-val="strict" aria-pressed="${(inp.relax || 'on') === 'strict'}" title="기존 엄격 기준 고정 (1~5순위 베어링 · 질량차 20% · 치폭≤1.0·d썬)">엄격 기준</button></div></div>
        </div>
        ${errHTML}
        ${S.busy && S.prog ? `<p class="note" id="spProg" style="margin:8px 0 0">${esc(S.prog)}</p>` : ''}
      </section>

      <section>
        <p class="sp-step">2단계 · 추천 후보 3안 (클릭해 선택) <small class="note">· 후보입니다 — 확정은 저장 후 '내 설계'에서 잠금(전 항목 충족 시에만 가능)</small></p>
        ${envHTML}
        <div class="sp-cards3" id="spCards">${cardsHTML || `<div class="sp-empty note">${esc(S.busy ? S.prog || '추천 제원을 계산하고 있습니다…' : '요구 조건을 입력하고 [추천 제원 찾기]를 누르세요.')}</div>`}</div>
        ${notesHTML}${extrasHTML}${improvementHTML}${comparisonHTML(S.separateComparison)}
      </section>

      <section class="card">
        <p class="sp-step">3단계 · 선택한 안 3D 확인 및 판정 요약</p>
        <div class="sp-detail">
          <div class="sp-viewer" id="spViewer"></div>
          <div class="sp-detail-side">
            <div class="sp-sum" id="spSummary">${sumHTML}</div>
            ${sel ? gearSpecs?.(sel.D) ?? '' : ''}
          </div>
        </div>
      </section>
    </div>`;
  }

  function mountSelected3D(m, hooks) {
    dispose3D();
    const sel = selRec();
    const host = m.querySelector('#spViewer');
    if (!sel || !host || !root.THREE || !root.PGD3D) return;
    const { E, C, PG } = hooks.env();
    const D = applyReqToDesign(sel);
    if (C) { C.ensure(D); C.applyNeedles(D); }
    const R = E.analyze(D);
    if (!R?.ctx || R.errors?.length) return;
    const ob = D.outBearing || {};
    const dimTxt = ob.d > 0 && ob.D > 0 && ob.B > 0 ? `${ob.d}×${ob.D}×${ob.B}` : '';
    const brgName = sel.bearing ? `${sel.bearing.maker ? sel.bearing.maker + ' ' : ''}${sel.bearing.model}` : (ob.name || '출력 크로스롤러');
    const brgLabel = `${brgName}${dimTxt ? ' ' + dimTxt : ''}`;
    try {
      S.view3d = PG.mount(host, { R, D, mode: 'gears', showBearing: true, names: { xroller: `출력 베어링 (${brgLabel})` }, save: () => { } });
      host.querySelector('[data-sp-brg-label]')?.remove();
      const tag = document.createElement('div');
      tag.setAttribute('data-sp-brg-label', '');
      tag.style.cssText = 'position:absolute;left:12px;bottom:10px;z-index:3;pointer-events:none;background:rgba(20,15,11,.84);border:1px solid rgba(214,160,90,.35);color:#f4ede4;padding:4px 10px;border-radius:6px;font-size:12px;line-height:1.35;backdrop-filter:blur(4px);';
      tag.textContent = `출력 베어링 · ${brgLabel} (캐리어 보스 단 안착)`;
      host.appendChild(tag);
    } catch (_) { }
  }

  async function runRecommend(hooks, exhaustive = false) {
    if (S.busy) return;
    S.fieldErr = inputErrors();
    if (Object.keys(S.fieldErr).length) { S.msg = ''; hooks.render(); return; }
    S.busy = true; S.msg = ''; S.prog = exhaustive ? '전체 조합 탐색 중… (수십 초 걸릴 수 있음)' : '후보 탐색 중…';
    S.missingRoles = []; S.extras = []; S.envelope = null; S.envSummary = null; S.separateComparison = null; S.improvements = [];
    hooks.render();
    const { E, C, PG } = hooks.env();
    const D = buildBaseDesign(E);
    const exploreMode = blank(S.input.Trated) || blank(S.input.ratio);
    S.ran = { explore: exploreMode, T: blank(S.input.Trated) ? null : D.req.Trated, ratio: blank(S.input.ratio) ? null : D.req.ratio, OD: blank(S.input.OD) ? null : D.req.Dmax, H: blank(S.input.H) ? null : D.req.Lmax, autoOD: blank(S.input.OD), autoH: blank(S.input.H) };
    const hRaw = String(S.input.hollow ?? '').trim();
    const spec = {
      ratio: exploreMode ? S.ran.ratio : D.req.ratio, OD: D.req.Dmax, H: D.req.Lmax, Tmin: S.ran.T || null,
      hollow: hRaw === '' ? null : +hRaw,
      // [전체 조합 탐색]은 선택 버튼(헬리컬·전위·링기어)을 무시하고 전부 탐색 (사용자 2026-11-29)
      shift: !exhaustive && S.input.shift === 'none' ? 'none' : 'any',
      helix: !exhaustive && ['spur', 'helical'].includes(S.input.helix) ? S.input.helix : 'any',
      ring: !exhaustive && ['shared', 'sep'].includes(S.input.ring) ? S.input.ring : 'any',
      allowTier6Fallback: S.input.relax !== 'strict',
      lightMassGapFallback: S.input.relax === 'strict' ? 0.20 : 0.10,
      bPerD1Fallback: S.input.relax === 'strict' ? 1.0 : 1.25,
      mods: [0.4, 0.6, 0.8, 1.0], betas: [0, 12], // 사용자 2026-11-29: 모듈 0.4·0.6·0.8·1.0
    };
    const finish = res => {
      S.busy = false; S.prog = ''; S.worker = null;
      const recommendations = res?.recommendations || [];
      S.recs = recommendations.filter(r => r.roleId);
      S.extras = res?.extras || [];
      S.envelope = res?.envelope || null; S.envSummary = res?.summary || null;
      S.missingRoles = res?.missingRoles || [];
      S.separateComparison = res?.separateComparison || null;
      S.improvements = recommendations.filter(r => !r.fullyFeasible).map(r => ({
        title: r.bearing?.model || r.role, reasons: (r.fails || []).map(f => f.label), actions: r.whatIf || [],
      }));
      S.pick = 0;
      const coverage = res?.coverage;
      const why = coverage?.failReasons?.join(' · ');
      const fix = coverage?.relaxations?.length ? `개선안 ${coverage.relaxations.join(' · ')}` : '';
      S.msg = coverage && (!coverage.satisfied || S.missingRoles.length)
        ? [`완전 충족 ${coverage.foundCount}안`, why, fix].filter(Boolean).join(' — ') : '';
      const autos = [S.ran?.autoOD && `외경 자동(최대 ${AUTO_OD} mm)`, S.ran?.autoH && `길이 자동(최대 ${AUTO_L} mm)`].filter(Boolean);
      if (res?.explore) S.msg = [`탐색 모드 — 목표 외경 Ø${S.ran.OD} 안에서 찾은 조합 ${S.recs.length + S.extras.length}개 (${S.ran.ratio ? '감속비 ' + S.ran.ratio : '감속비 9~49'}${S.ran.T ? ' · 정격 ' + S.ran.T + ' N·m 이상' : ''}). 카드 3장 = 가장 가벼움·중간·가장 셈, 나머지는 아래 목록`, S.msg].filter(Boolean).join(' — ');
      const limited = ['shift', 'helix', 'ring'].some(k => (S.input[k] || 'any') !== 'any');
      if (exhaustive && limited) S.msg = ['전체 조합 탐색 — 헬리컬·전위·링기어 선택을 무시하고 모든 조합에서 찾았습니다', S.msg].filter(Boolean).join(' — ');
      if (autos.length) S.msg = [`적용 조건: ${autos.join(' · ')}`, S.msg].filter(Boolean).join(' — ');
      if (S.recs[0]) hooks.applySilent(applyReqToDesign(S.recs[0]));
      hooks.render();
    };
    if (typeof Worker !== 'undefined' && location.protocol !== 'file:') {
      try {
        const w = new Worker('recommend-worker.js?v=d010-1');
        S.worker = w;
        w.onmessage = ({ data }) => {
          if (data.progress) {
            const p = data.progress;
            S.prog = `${p.phase === 'eval' ? '정밀 평가' : '후보 탐색'} ${Math.round(Math.min(100, p.pct || 0))}%`;
            const el = document.querySelector('#spProg');
            if (el) el.textContent = S.prog;
          } else if (data.result) { w.terminate(); finish(data.result); }
          else if (data.error) { w.terminate(); S.busy = false; S.prog = ''; S.msg = '계산 오류: ' + data.error; hooks.render(); }
        };
        w.onerror = () => { w.terminate(); S.worker = null; fallbackRun(); };
        w.postMessage({ design: D, spec, exhaustive, engine: exploreMode ? 'v3x' : (root.PGDRecommendV3 ? 'v3' : 'v2') });
        return;
      } catch (_) { }
    }
    async function fallbackRun() {
      try {
        const env = { E, C, PG, bearings: root.PGDBearings.crossRoller, V2: root.PGDRecommendV2, stageDB: root.PGDStageDB, limitDB: root.PGDLimitDB };
        const res = exploreMode ? await root.PGDRecommendV3.explore(D, spec, env, { exhaustive }) : await (root.PGDRecommendV3 && root.PGDStageDB ? root.PGDRecommendV3 : root.PGDRecommendV2).run(D, spec, env, { exhaustive });
        finish(res);
      } catch (e) { S.busy = false; S.prog = ''; S.msg = '계산 오류: ' + e.message; hooks.render(); }
    }
    await fallbackRun();
  }

  function bind(m, hooks) {
    const readInputs = () => {
      S.input.Trated = m.querySelector('#spT')?.value ?? S.input.Trated;
      S.input.ratio = m.querySelector('#spR')?.value ?? S.input.ratio;
      S.input.OD = m.querySelector('#spD')?.value ?? S.input.OD;
      S.input.H = m.querySelector('#spL')?.value ?? S.input.H;
      S.input.hollow = m.querySelector('#spH')?.value ?? S.input.hollow;
    };
    // 선택 버튼 3종 (헬리컬·전위·링기어): 누르면 선택만 바꾸고, 계산은 [추천 제원 찾기]로
    m.querySelectorAll('[data-sp-opt]').forEach(btn => {
      btn.onclick = () => { readInputs(); S.input[btn.dataset.spOpt] = btn.dataset.val; hooks.render(); };
    });
    ['#spT', '#spR', '#spD', '#spL', '#spH'].forEach(sel => {
      const el = m.querySelector(sel);
      if (el) el.onchange = readInputs;
    });
    const goBtn = m.querySelector('#spGo');
    if (goBtn) goBtn.onclick = () => { readInputs(); runRecommend(hooks); };
    const allBtn = m.querySelector('#spGoAll');
    if (allBtn) allBtn.onclick = () => { readInputs(); runRecommend(hooks, true); };
    const cancelBtn = m.querySelector('#spCancel');
    if (cancelBtn) cancelBtn.onclick = () => {
      if (S.worker) { S.worker.terminate(); S.worker = null; }
      S.busy = false; S.prog = ''; S.msg = '계산을 취소했습니다.';
      hooks.render();
    };
    m.querySelectorAll('[data-sp-pick]').forEach(el => {
      const pickFn = () => {
        S.pick = +el.dataset.spPick; S.msg = '';
        if (selRec()) hooks.applySilent(applyReqToDesign(selRec()));
        hooks.render();
      };
      el.onclick = pickFn;
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFn(); } };
    });
    const repBtn = m.querySelector('#spReport');
    if (repBtn) repBtn.onclick = () => {
      if (selRec()) hooks.applySilent(applyReqToDesign(selRec()));
      hooks.go('report');
    };
    const saveBtn = m.querySelector('#spSave');
    if (saveBtn) saveBtn.onclick = async () => {
      if (selRec()) hooks.applySilent(applyReqToDesign(selRec()));
      const res = await hooks.saveCurrent();
      S.msg = res?.ok ? `내 설계에 저장 완료 (Rev ${res.record?.rev || 1})` : (res?.error || '저장 실패');
      hooks.render();
    };
    mountSelected3D(m, hooks);
    if (!S.initialized && !S.recs.length && !S.busy) {
      S.initialized = true;
      runRecommend(hooks);
    }
  }

  root.PGDSimpleUI = { html, bind, comparisonHTML, dispose: dispose3D, state: () => S };
})(typeof globalThis !== 'undefined' ? globalThis : this);
