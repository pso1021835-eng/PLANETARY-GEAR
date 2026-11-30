/* duty-import.js — 로봇팔(ROBOT-ARM-TORQUE) 시뮬레이터 CSV → 감속기 부하 스펙트럼(듀티 표)
 * 브라우저(window.PGDDutyImport)·Node(module.exports) 공용. 엔진은 바꾸지 않고 D.req.duty 표만 만든다.
 *
 * 입력 CSV: ROBOT-ARM-TORQUE "CSV 저장" 형식 — time_s, joint, ..., velocity_deg_s, output_torque_Nm, ...
 *   output_torque_Nm = 감속기 출력축 토크(관절이 링크에 실제로 전달하는 토크), velocity_deg_s = 관절(=감속기 출력) 각속도.
 * 변환: 표본마다 구간 시간 dt(다음 표본까지)를 가중치로, (토크 구간 × 속도 구간) 격자에 시간을 쌓는다.
 *   입력 회전수 = 출력 각속도[deg/s] / 6 × 감속비 (부호 유지),  |출력 각속도| < 정지 기준이면 '정지' 구간.
 *   각 칸의 대표 토크·회전수 = 그 칸 안의 시간 가중 평균 (부호 유지 → 역방향 치면 하중은 음수 토크로 남는다).
 */
(function (root) {
  'use strict';

  function splitCsvLine(line) { return line.split(',').map(s => s.trim()); }

  /** CSV 문자열 → { joints:[이름], series:{이름:{t:[],tau:[],vel:[]}} } */
  function parseRobotCsv(text) {
    const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) throw new Error('CSV에 데이터가 없습니다');
    const head = splitCsvLine(lines[0]);
    const col = n => { const i = head.indexOf(n); if (i < 0) throw new Error(`CSV에 '${n}' 열이 없습니다 (로봇팔 사이트의 CSV 저장 파일인지 확인)`); return i; };
    const it = col('time_s'), ij = col('joint'), iv = col('velocity_deg_s'), iq = col('output_torque_Nm');
    // 선택 열: 관절 반력(감속기 판정 페이지에서 저장한 CSV에만 값이 있음)
    const iPos = head.indexOf('actual_deg');   // 선택 열: 관절 각도(링크 관성 추정의 중력 항)
    const iFa = head.indexOf('joint_Fa_N'), iFr = head.indexOf('joint_Fr_N'), iM = head.indexOf('joint_M_Nm');
    // 반력 크기만 사용(로봇팔 CSV는 크기로 기록하지만 부호 있는 외부 CSV도 받도록 절댓값 — GHB 리뷰)
    const num = (c, i) => (i >= 0 && c[i] !== undefined && c[i] !== '' && Number.isFinite(+c[i])) ? Math.abs(+c[i]) : NaN;
    const series = {}, joints = [];
    for (let k = 1; k < lines.length; k++) {
      const c = splitCsvLine(lines[k]);
      const name = c[ij], t = +c[it], v = +c[iv], q = +c[iq];
      if (!name || !Number.isFinite(t) || !Number.isFinite(v) || !Number.isFinite(q)) continue;
      if (!series[name]) { series[name] = { t: [], tau: [], vel: [], pos: [], fa: [], fr: [], mm: [] }; joints.push(name); }
      const s = series[name]; s.t.push(t); s.tau.push(q); s.vel.push(v); s.pos.push(iPos >= 0 && c[iPos] !== '' ? +c[iPos] : NaN);
      s.fa.push(num(c, iFa)); s.fr.push(num(c, iFr)); s.mm.push(num(c, iM));
    }
    if (!joints.length) throw new Error('읽을 수 있는 관절 데이터가 없습니다');
    for (const j of joints) { const z = series[j]; z.hasWrench = z.fa.some(Number.isFinite) && z.fr.some(Number.isFinite) && z.mm.some(Number.isFinite); }
    return { joints, series };
  }

  /** 한 관절의 시계열 → 통계 (출력축 기준) */
  function stats(s) {
    const n = s.t.length; let T = 0, a1 = 0, a2 = 0, a3 = 0, peak = 0, vmax = 0;
    for (let i = 0; i < n; i++) {
      const dt = i + 1 < n ? s.t[i + 1] - s.t[i] : (n > 1 ? s.t[n - 1] - s.t[n - 2] : 0);
      if (!(dt > 0)) continue;
      const q = Math.abs(s.tau[i]); T += dt; a1 += q * dt; a2 += q * q * dt; a3 += q ** 3 * dt;
      peak = Math.max(peak, q); vmax = Math.max(vmax, Math.abs(s.vel[i]));
    }
    return { duration: T, peak, mean: T ? a1 / T : 0, rms: T ? Math.sqrt(a2 / T) : 0, cubic: T ? Math.cbrt(a3 / T) : 0, vmaxDegS: vmax, samples: n };
  }

  /**
   * 시계열 → 듀티 표.
   * opt: { ratio(감속비, 필수), Trated(N·m, % 열 계산용), torqueBins=12, speedBins=6, stopDegS=1, minFrac=0.002 }
   * 반환: { duty:[{time, mode, rpm, Tnm, torque}], units:{torque:'Nm', time:'s'}, stats, dropped }
   *   minFrac 미만 비중의 칸은 가장 가까운 큰 칸(같은 정지/회전 구분, 토크 거리 최소)에 시간을 합친다 — 총 시간·최대 토크 보존.
   */
  function toDuty(s, opt) {
    const o = Object.assign({ torqueBins: 12, speedBins: 6, stopDegS: 1, minFrac: 0.002 }, opt);
    if (!(o.ratio > 0)) throw new Error('감속비가 필요합니다');
    const st = stats(s), n = s.t.length;
    if (!(st.duration > 0)) throw new Error('시간 열이 증가하지 않습니다');
    const Tmax = Math.max(st.peak, 1e-9), Vmax = Math.max(st.vmaxDegS, o.stopDegS * 1.0001);
    const tq = q => Math.max(-o.torqueBins, Math.min(o.torqueBins - 1, Math.floor(q / Tmax * o.torqueBins)));      // 부호 있는 토크 칸
    const sp = v => Math.abs(v) < o.stopDegS ? 'stop' : (v < 0 ? -1 : 1) * Math.min(o.speedBins, 1 + Math.floor((Math.abs(v) - o.stopDegS) / (Vmax - o.stopDegS) * o.speedBins));
    const cells = new Map();
    for (let i = 0; i < n; i++) {
      const dt = i + 1 < n ? s.t[i + 1] - s.t[i] : (n > 1 ? s.t[n - 1] - s.t[n - 2] : 0);
      if (!(dt > 0)) continue;
      const key = `${tq(s.tau[i])}|${sp(s.vel[i])}`;
      let c = cells.get(key);
      if (!c) cells.set(key, c = { time: 0, tq: 0, vel: 0, stop: Math.abs(s.vel[i]) < o.stopDegS, peak: 0, fa: 0, fr: 0, mm: 0, tw: 0 });
      c.time += dt; c.tq += s.tau[i] * dt; c.vel += s.vel[i] * dt;
      if (s.hasWrench && Number.isFinite(s.fa[i]) && Number.isFinite(s.fr[i]) && Number.isFinite(s.mm[i])) { c.fa += s.fa[i] * dt; c.fr += s.fr[i] * dt; c.mm += s.mm[i] * dt; c.tw += dt; }
      if (Math.abs(s.tau[i]) > Math.abs(c.peak)) c.peak = s.tau[i];
    }
    let list = [...cells.values()].map(c => ({ time: c.time, T: c.tq / c.time, v: c.vel / c.time, stop: c.stop, peak: c.peak,
      W: c.tw > 0 ? { Fa: c.fa / c.tw, Fr: c.fr / c.tw, M: c.mm / c.tw } : null }));
    // 아주 작은 칸 합치기 (최대 토크 칸은 보존)
    const peakAbs = st.peak; let dropped = 0;
    const big = list.filter(c => c.time / st.duration >= o.minFrac || Math.abs(c.peak) >= peakAbs - 1e-12);
    for (const c of list) {
      if (big.includes(c)) continue;
      const pool = big.filter(b => b.stop === c.stop);
      const tgt = (pool.length ? pool : big).reduce((a, b) => Math.abs(b.T - c.T) < Math.abs(a.T - c.T) ? b : a);
      const w = tgt.time + c.time; tgt.T = (tgt.T * tgt.time + c.T * c.time) / w; tgt.v = (tgt.v * tgt.time + c.v * c.time) / w;
      if (c.W) tgt.W = tgt.W ? { Fa: Math.max(tgt.W.Fa, c.W.Fa), Fr: Math.max(tgt.W.Fr, c.W.Fr), M: Math.max(tgt.W.M, c.W.M) } : c.W;   // 합칠 때 반력은 큰 쪽(보수)
      tgt.time = w; dropped++;
    }
    list = big.sort((a, b) => Math.abs(b.T) - Math.abs(a.T));
    const r6 = x => +x.toPrecision(9);
    const duty = list.map(c => {
      const rpm = c.stop ? 0 : c.v / 6 * o.ratio;   // 입력(모터) 회전수, 부호 유지
      const row = { time: r6(c.time), mode: c.stop ? 'stop' : 'set', rpm: r6(rpm), Tnm: r6(c.T) };
      if (o.Trated > 0) row.torque = r6(c.T / o.Trated * 100);
      return row;
    });
    // 출력 베어링 외력 (시뮬레이션 추정): 기준 = 반력 최대값을 '정격 토크 1배' 기준으로 환산 (외력은 관절 토크에 비례한다는 엔진 가정과 정합)
    //   ext 기준값 = 성분별 최대 반력 × Trated / 기록 최대 토크,  구간 ext % = 100 × max_c(구간 반력_c / 기준_c) (성분 중 가장 큰 비율 — 보수)
    let ext = null;
    if (s.hasWrench && o.Trated > 0) {
      const W = list.filter(c => c.W).map(c => c.W);
      const pk = { Fr: Math.max(0, ...W.map(w => w.Fr)), Fa: Math.max(0, ...W.map(w => w.Fa)), M: Math.max(0, ...W.map(w => w.M)) };
      const k = o.Trated / st.peak;
      ext = { Fr: r6(pk.Fr * k), Fa: r6(pk.Fa * k), M: r6(pk.M * k), peak: { Fr: r6(pk.Fr), Fa: r6(pk.Fa), M: r6(pk.M) } };
      list.forEach((c, i) => {
        if (!c.W) return;
        const f = Math.max(ext.Fr > 0 ? c.W.Fr / ext.Fr : 0, ext.Fa > 0 ? c.W.Fa / ext.Fa : 0, ext.M > 0 ? c.W.M / ext.M : 0);
        duty[i].ext = r6(f * 100);
      });
    }
    return { duty, units: { torque: 'Nm', time: 's' }, stats: st, dropped, ext };
  }

  /** 설계 D에 듀티 표 적용 (기존 표를 대체). 반환: 이전 표(되돌리기용) */
  function applyToDesign(D, res, opt = {}) {
    const prev = { duty: D.req.duty, dutyUnits: D.req.dutyUnits, ext: D.req.ext };
    if (opt.setExt && res.ext) D.req.ext = { Fr: res.ext.Fr, Fa: res.ext.Fa, M: res.ext.M };
    D.req.duty = res.duty.map(r => Object.assign({}, r, { torque: r.torque != null ? r.torque : (D.req.Trated ? r.Tnm / D.req.Trated * 100 : 0) }));
    D.req.dutyUnits = Object.assign({}, res.units);
    return prev;
  }

  /**
   * 요구 조건 제안 (시뮬레이션 추정) — 사용자가 확인 후 선택 적용.
   *   반복 피크 토크 = 기록 최대 |토크| · 정격(연속) 토크 = 기록 RMS 토크(열·연속 등가, 가정) ·
   *   정격 입력 회전수 = 회전 구간의 시간가중 평균 |각속도| ÷ 6 × 감속비 · 최대 입력 회전수 = 최대 |각속도| ÷ 6 × 감속비
   *   비상 토크는 기록으로 정하지 않는다(충격 시나리오 의존) — 기록 최대가 현재 비상값을 넘으면 경고만.
   */
  function suggest(s, opt) {
    const o = Object.assign({ stopDegS: 1 }, opt);
    const st = stats(s), n = s.t.length; let tm = 0, vs = 0;
    for (let i = 0; i < n; i++) {
      const dt = i + 1 < n ? s.t[i + 1] - s.t[i] : (n > 1 ? s.t[n - 1] - s.t[n - 2] : 0);
      if (!(dt > 0) || Math.abs(s.vel[i]) < o.stopDegS) continue;
      tm += dt; vs += Math.abs(s.vel[i]) * dt;
    }
    const r = o.ratio > 0 ? o.ratio : NaN, r6 = x => Number.isFinite(x) ? +x.toPrecision(6) : NaN;
    return { Tpeak: r6(st.peak), Trated: r6(st.rms), rpm: r6(tm ? vs / tm / 6 * r : 0), rpmMax: r6(st.vmaxDegS / 6 * r), movingFrac: st.duration ? tm / st.duration : 0, source: '시뮬레이션 추정' };
  }

  /** 제안값을 설계 요구에 적용 (선택 항목만). 반환: 이전 값 */
  function applySuggest(D, sg, keys = ['Trated', 'Tpeak', 'rpm']) {
    const prev = {}; for (const k of keys) { prev[k] = D.req[k]; if (Number.isFinite(sg[k]) && sg[k] > 0) D.req[k] = sg[k]; }
    return prev;
  }

  const api = { parseRobotCsv, stats, toDuty, applyToDesign, suggest, applySuggest };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PGDDutyImport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
