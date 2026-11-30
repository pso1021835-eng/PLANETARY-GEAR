/* motor-match.js — 개선 목록 5번: 시뮬레이션 연계 (관성·모터 정합)
   ① 감속기 자체 관성을 입력축(모터축)으로 환산 — 부품 질량(3D 형상 근사) × 회전 반경, 유성은 자전 + 공전
   ② 링크(부하) 관성 → 모터축 반사 관성, 관성비
   ③ 모터 정합: 연속 토크·피크 토크(가속 토크 포함)·최대 속도
   ④ 2관성 고유진동수(모터+감속기 ↔ 링크, 비틀림 강성 연결) — 제어 대역 상한의 1차 지표
   ⑤ 로봇팔 CSV에서 링크 관성 추정(최소제곱: τ = J·α + 중력 sin/cos + 상수 + 쿨롱 마찰) — 시뮬레이션 추정
   모든 값은 근사(형상 근사 질량·고정 링·썬 입력·캐리어 출력). 단위: 관성 kg·m² (화면은 kg·cm²). */
(function (root) {
  'use strict';
  const KGMM2 = 1e-6;   // kg·mm² → kg·m²
  const ann = (m, ri, ro) => 0.5 * m * (ri * ri + ro * ro) * KGMM2;   // 두꺼운 원통(속 빈) 축 관성

  // 단별 속도비(입력=썬 1 기준): 캐리어 1/i, 유성 절대 자전 ω_c − (ω_s − ω_c)·zs/zp
  function stageKin(geo) {
    const zs = geo.parts[0].z, zp = geo.parts[1].z, i = geo.ratio, wc = 1 / i;
    return { i, wc, wp: wc - (1 - wc) * zs / zp, a: geo.meshes[0].center };
  }

  /** 감속기 관성(입력축 환산). parts = PGD3D.partsList(R, D) (질량 kg). 형상 근사 질량을 쓰므로 근사값. */
  function gearboxInertia(R, D, parts) {
    const stages = R?.ctx?.stages || [], by = id => parts.find(p => p.id === id);
    const rows = [];
    let scale = 1;    // (이 단 입력 속도 / 모터 속도)²
    stages.forEach((stg, k) => {
      const st = k + 1, g = stg.geo, kin = stageKin(g), n = stg.st.n;
      const sun = by(`sun${st}`), pl = by(`planet${st}`), car = by(`carrier${st}`), pin = by(`pin${st}`), nd = by(`needle${st}`);
      const bore = d => (+d > 0 ? +d : 0) / 2, rOut = p => (p.da + p.df) / 4;
      const sunR = [bore(stg.st.sunBore), rOut(g.parts[0])], plR = [bore(stg.st.planetBore), rOut(g.parts[1])];
      const add = (name, J) => { if (Number.isFinite(J) && J > 0) rows.push({ stage: st, name, J: J * scale }); };
      if (sun) add('썬', ann(sun.mass, ...sunR));
      if (pl) {
        const m = pl.mass * n;
        add(`유성 ×${n} 자전`, ann(m, ...plR) * kin.wp ** 2);
        add(`유성 ×${n} 공전`, m * kin.a ** 2 * KGMM2 * kin.wc ** 2);
      }
      const orbit = [pin, nd].filter(Boolean).reduce((s, p) => s + p.mass * (p.qty || 1), 0);
      if (orbit) add('핀·니들 공전', orbit * kin.a ** 2 * KGMM2 * kin.wc ** 2);
      if (car) {
        // 캐리어: 썬 이끝 바깥 ~ 유성 바깥 끝 사이 원판으로 근사
        const ri = g.parts[0].da / 2 + 0.5, ro = kin.a + g.parts[1].da / 2;
        add('캐리어', ann(car.mass, ri, ro) * kin.wc ** 2);
      }
      scale *= kin.wc ** 2;
    });
    const ob = by('xroller');
    if (ob && R.outBearing) {
      // 출력 베어링 내륜 쪽(회전부)만 절반 질량으로 근사
      const g = D.outBearing || {}, ro = (+g.dp || 0) / 2, ri = Math.max(0, ro - (+g.Dw || 2));
      if (ro > 0) rows.push({ stage: 'out', name: '베어링 회전부(1/2 질량)', J: ann(ob.mass * 0.5, ri, ro) * scale });
    }
    const J = rows.reduce((s, r) => s + r.J, 0);
    return { J, rows, ratio: R.ratio, src: '근사 · 3D 형상 질량 × 회전 반경, 유성 자전+공전, 고정 링 · 썬 입력 · 캐리어 출력' };
  }

  /** 모터 정합. M = { J (kg·cm²), Tc, Tp (N·m 모터축), nmax (rpm) }, L = { J (kg·m² 출력축 링크 관성), acc (rad/s² 출력축 최대 가속) } */
  function match(R, D, parts, M = {}, L = {}) {
    const gb = gearboxInertia(R, D, parts), i = R.ratio, eta = R.eff?.total || 0.95;
    const Jm = (+M.J || 0) * 1e-4, JL = +L.J || 0, JLr = JL / (i * i), Jrot = Jm + gb.J;
    const out = { gearbox: gb, i, eta, Jm, JL, JLreflected: JLr, Jrot,
      inertiaRatio: Jrot > 0 && JL > 0 ? JLr / Jrot : null,
      Joutput: Jrot * i * i,              // 링크(출력축)에서 본 모터+감속기 관성 — 충돌 시 링크가 밀어야 하는 관성
      checks: [], src: '근사' };
    const T = D.req || {};
    const acc = +L.acc || 0, accIn = acc * i;   // 입력축 각가속도 rad/s²
    const Tacc = (Jrot + JLr) * accIn;          // 입력축 가속 토크
    out.accIn = accIn; out.TaccIn = Tacc;
    const ck = (k, v, lim, ok, note) => out.checks.push({ k, v, lim, ok, note });
    if (+M.Tc > 0) ck('연속 토크 (정격 출력 ÷ 감속비 ÷ 효율)', T.Trated / i / eta, +M.Tc, T.Trated / i / eta <= +M.Tc, '모터 연속 정격 이하');
    if (+M.Tp > 0) { const v = T.Tpeak / i / eta + Tacc; ck(`피크 토크 (피크 출력 환산${acc ? ' + 가속 토크' : ''})`, v, +M.Tp, v <= +M.Tp, acc ? `가속 ${acc} rad/s² 출력축 기준` : '가속 토크 미포함 (최대 가속도 입력 시 포함)'); }
    if (+M.nmax > 0 && T.rpm > 0) ck('입력 회전수 (정격)', T.rpm, +M.nmax, T.rpm <= +M.nmax, '모터 최대 속도 이하');
    if (out.inertiaRatio != null) ck('관성비 (링크 반사 ÷ 모터+감속기)', out.inertiaRatio, 10, out.inertiaRatio <= 10, '일반 서보 권장 ≤ 10 (가정값) · 작을수록 응답 유리');
    // 2관성 고유진동수: J1 = 모터+감속기(출력 환산), J2 = 링크, K = 비틀림 강성(정격)
    const Krad = R.stiffness?.NmPerArcmin ? R.stiffness.NmPerArcmin * 10800 / Math.PI : NaN;
    if (Number.isFinite(Krad) && JL > 0 && out.Joutput > 0) {
      const J1 = out.Joutput, J2 = JL;
      out.fn = Math.sqrt(Krad * (J1 + J2) / (J1 * J2)) / (2 * Math.PI);      // 반공진(모터 측 관측) 위 공진
      out.fLink = Math.sqrt(Krad / J2) / (2 * Math.PI);                       // 모터 고정 시 링크 고유진동수
      out.Krad = Krad;
    }
    return out;
  }

  /** 로봇팔 CSV 한 관절 → 링크 관성 추정. s = { t, tau(출력 N·m), vel(°/s), pos(° 선택) }.
      τ = J·α + A·sin q + B·cos q + C + F·sign(ω) 최소제곱(위치 없으면 중력 항 제외). 시뮬레이션 추정 · 다른 관절 운동의 결합은 오차로 남는다. */
  function estimateLinkInertia(s) {
    const n = s.t.length, rad = Math.PI / 180;
    if (n < 20) return null;
    const hasPos = Array.isArray(s.pos) && s.pos.length === n && s.pos.every(Number.isFinite);
    // 각가속도: 중앙 차분 후 5점 이동 평균
    const w = s.vel.map(v => v * rad), a = new Array(n).fill(0);
    for (let k = 1; k < n - 1; k++) { const dt = s.t[k + 1] - s.t[k - 1]; a[k] = dt > 0 ? (w[k + 1] - w[k - 1]) / dt : 0; }
    const sm = a.map((_, k) => { let s0 = 0, c = 0; for (let j = Math.max(1, k - 2); j <= Math.min(n - 2, k + 2); j++) { s0 += a[j]; c++; } return c ? s0 / c : 0; });
    const X = [], y = [];
    for (let k = 2; k < n - 2; k++) {
      const row = [sm[k], 1, Math.sign(w[k])];
      if (hasPos) row.push(Math.sin(s.pos[k] * rad), Math.cos(s.pos[k] * rad));
      X.push(row); y.push(s.tau[k]);
    }
    const p = X[0].length, A = Array.from({ length: p }, () => new Array(p).fill(0)), b = new Array(p).fill(0);
    X.forEach((r, k) => { for (let i = 0; i < p; i++) { b[i] += r[i] * y[k]; for (let j = 0; j < p; j++) A[i][j] += r[i] * r[j]; } });
    for (let i = 0; i < p; i++) A[i][i] += 1e-9 * (A[i][i] || 1);
    const beta = solve(A, b);
    if (!beta) return null;
    const ym = y.reduce((s0, v) => s0 + v, 0) / y.length;
    let ssr = 0, sst = 0;
    X.forEach((r, k) => { const f = r.reduce((s0, v, i) => s0 + v * beta[i], 0); ssr += (y[k] - f) ** 2; sst += (y[k] - ym) ** 2; });
    const aMax = Math.max(...sm.map(Math.abs));
    // 가속 기여가 작으면(가속 변화 부족) 관성이 식별되지 않음
    const accShare = Math.sqrt(X.reduce((s0, r) => s0 + (r[0] * beta[0]) ** 2, 0) / X.length) / Math.sqrt(sst / X.length || 1);
    return { J: beta[0], coulomb: beta[2], offset: beta[1], gravity: hasPos ? Math.hypot(beta[3], beta[4]) : null, r2: sst > 0 ? 1 - ssr / sst : NaN,
      aMax, accShare, usedPos: hasPos, ok: beta[0] > 0 && accShare > 0.05, src: '시뮬레이션 추정 · 최소제곱(τ = J·α + 중력 + 상수 + 쿨롱)' };
  }
  function solve(A, b) {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      if (!(Math.abs(M[piv][c]) > 1e-15)) return null;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r, i) => r[n] / r[i]);
  }

  /** CSV 기록으로 모터축 RMS·피크 토크(가속 토크 포함). Jrot = 모터+감속기 입력축 관성 kg·m² */
  function motorFromSeries(s, { ratio, eta = 0.95, Jrot = 0 }) {
    const n = s.t.length, rad = Math.PI / 180;
    let T = 0, q2 = 0, pk = 0, wmax = 0;
    for (let k = 0; k < n - 1; k++) {
      const dt = s.t[k + 1] - s.t[k]; if (!(dt > 0)) continue;
      const accOut = (s.vel[k + 1] - s.vel[k]) * rad / dt;
      const load = s.tau[k] / ratio, Tm = (s.tau[k] * s.vel[k] >= 0 ? load / eta : load * eta) + Jrot * accOut * ratio;   // 구동/회생에 따라 효율 방향
      T += dt; q2 += Tm * Tm * dt; pk = Math.max(pk, Math.abs(Tm)); wmax = Math.max(wmax, Math.abs(s.vel[k]));
    }
    return { rms: Math.sqrt(q2 / (T || 1)), peak: pk, rpmMax: wmax / 6 * ratio, duration: T };
  }

  const api = { gearboxInertia, match, estimateLinkInertia, motorFromSeries, stageKin };
  if (typeof module !== 'undefined') module.exports = api;
  root.PGDMotor = api;
})(typeof self !== 'undefined' ? self : globalThis);
