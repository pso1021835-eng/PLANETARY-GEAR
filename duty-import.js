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
    const series = {}, joints = [];
    for (let k = 1; k < lines.length; k++) {
      const c = splitCsvLine(lines[k]);
      const name = c[ij], t = +c[it], v = +c[iv], q = +c[iq];
      if (!name || !Number.isFinite(t) || !Number.isFinite(v) || !Number.isFinite(q)) continue;
      if (!series[name]) { series[name] = { t: [], tau: [], vel: [] }; joints.push(name); }
      const s = series[name]; s.t.push(t); s.tau.push(q); s.vel.push(v);
    }
    if (!joints.length) throw new Error('읽을 수 있는 관절 데이터가 없습니다');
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
      if (!c) cells.set(key, c = { time: 0, tq: 0, vel: 0, stop: Math.abs(s.vel[i]) < o.stopDegS, peak: 0 });
      c.time += dt; c.tq += s.tau[i] * dt; c.vel += s.vel[i] * dt;
      if (Math.abs(s.tau[i]) > Math.abs(c.peak)) c.peak = s.tau[i];
    }
    let list = [...cells.values()].map(c => ({ time: c.time, T: c.tq / c.time, v: c.vel / c.time, stop: c.stop, peak: c.peak }));
    // 아주 작은 칸 합치기 (최대 토크 칸은 보존)
    const peakAbs = st.peak; let dropped = 0;
    const big = list.filter(c => c.time / st.duration >= o.minFrac || Math.abs(c.peak) >= peakAbs - 1e-12);
    for (const c of list) {
      if (big.includes(c)) continue;
      const pool = big.filter(b => b.stop === c.stop);
      const tgt = (pool.length ? pool : big).reduce((a, b) => Math.abs(b.T - c.T) < Math.abs(a.T - c.T) ? b : a);
      const w = tgt.time + c.time; tgt.T = (tgt.T * tgt.time + c.T * c.time) / w; tgt.v = (tgt.v * tgt.time + c.v * c.time) / w; tgt.time = w; dropped++;
    }
    list = big.sort((a, b) => Math.abs(b.T) - Math.abs(a.T));
    const r6 = x => +x.toPrecision(9);
    const duty = list.map(c => {
      const rpm = c.stop ? 0 : c.v / 6 * o.ratio;   // 입력(모터) 회전수, 부호 유지
      const row = { time: r6(c.time), mode: c.stop ? 'stop' : 'set', rpm: r6(rpm), Tnm: r6(c.T) };
      if (o.Trated > 0) row.torque = r6(c.T / o.Trated * 100);
      return row;
    });
    return { duty, units: { torque: 'Nm', time: 's' }, stats: st, dropped };
  }

  /** 설계 D에 듀티 표 적용 (기존 표를 대체). 반환: 이전 표(되돌리기용) */
  function applyToDesign(D, res) {
    const prev = { duty: D.req.duty, dutyUnits: D.req.dutyUnits };
    D.req.duty = res.duty.map(r => Object.assign({}, r, { torque: r.torque != null ? r.torque : (D.req.Trated ? r.Tnm / D.req.Trated * 100 : 0) }));
    D.req.dutyUnits = Object.assign({}, res.units);
    return prev;
  }

  const api = { parseRobotCsv, stats, toDuty, applyToDesign };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PGDDutyImport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
