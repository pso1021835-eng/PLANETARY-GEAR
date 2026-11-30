/* duty-import-ui.js — "로봇팔 CSV 불러오기" 대화상자 (부하 스펙트럼 페이지). 계산은 duty-import.js, 엔진은 그대로. */
(function () {
  'use strict';
  const DI = () => window.PGDDutyImport;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const f = (v, d = 2) => Number.isFinite(v) ? v.toFixed(d) : '—';

  function open(D, changed) {
    const ratioGuess = (window.PGDApp?.state?.().R?.ratio) || D.req.ratio || '';
    const dlg = document.createElement('dialog');
    dlg.className = 'card'; dlg.style.cssText = 'max-width:720px;width:92vw';
    dlg.innerHTML = `<h3>로봇팔 CSV → 부하 스펙트럼</h3>
      <p class="note">로봇팔 토크–각변위 사이트에서 <b>CSV 저장</b>한 파일을 고르세요. 선택한 관절의 <b>감속기 출력축 토크</b>와 <b>관절 각속도</b>를
      시간 가중으로 토크×속도 구간에 모아 듀티 표를 만듭니다. 입력 회전수 = 관절 °/s ÷ 6 × 감속비, 정지 기준 미만은 "정지(유지 토크)" 구간입니다.
      <b>기존 부하 스펙트럼 표를 대체</b>합니다(되돌리기 가능).</p>
      <div class="grid">
        <label class="f">CSV 파일<input type="file" id="diFile" accept=".csv,text/csv"></label>
        <label class="f">관절<select id="diJoint" disabled><option>파일을 먼저 고르세요</option></select></label>
        <label class="f">감속비<input type="number" id="diRatio" step="any" value="${esc(ratioGuess)}"></label>
        <label class="f">토크 구간 수(부호별)<input type="number" id="diNT" value="12" min="2" max="50"></label>
        <label class="f">속도 구간 수(방향별)<input type="number" id="diNV" value="6" min="1" max="30"></label>
        <label class="f">정지 기준 (°/s)<input type="number" id="diStop" value="1" step="any"></label>
        <label class="f">출력 베어링 외력<span><input type="checkbox" id="diExt" checked disabled> CSV 관절 반력으로 채우기</span></label>
      </div>
      <div id="diOut" class="note"></div>
      <p><button class="btn primary" id="diApply" type="button" disabled>표에 적용</button>
         <button class="btn" id="diUndo" type="button" disabled>되돌리기</button>
         <button class="btn" id="diClose" type="button">닫기</button></p>`;
    document.body.appendChild(dlg);
    const $ = id => dlg.querySelector('#' + id);
    let parsed = null, result = null, prev = null, lastSg = null, prevSg = null;

    const preview = () => {
      result = null; $('diApply').disabled = true;
      if (!parsed) return;
      try {
        const s = parsed.series[$('diJoint').value];
        result = DI().toDuty(s, { ratio: +$('diRatio').value, Trated: D.req.Trated, torqueBins: +$('diNT').value, speedBins: +$('diNV').value, stopDegS: +$('diStop').value });
        const st = result.stats, Tr = D.req.Trated;
        $('diOut').innerHTML = `<p>기록 ${f(st.duration, 2)} s · ${st.samples} 표본 → <b>${result.duty.length}개 구간</b>${result.dropped ? ` (아주 짧은 칸 ${result.dropped}개는 가까운 구간에 합침)` : ''}.<br>
          최대 |토크| <b>${f(st.peak)} N·m</b>${Tr ? ` (정격의 ${f(st.peak / Tr * 100, 0)} %)` : ''} · RMS ${f(st.rms)} · 3제곱 평균 ${f(st.cubic)} N·m · 최대 각속도 ${f(st.vmaxDegS, 1)} °/s</p>
          ${result.ext ? `<p>관절 반력(시뮬레이션 추정) 최대 Fr ${f(result.ext.peak.Fr, 0)} N · Fa ${f(result.ext.peak.Fa, 0)} N · M ${f(result.ext.peak.M, 2)} N·m → 정격 토크 기준 외력 Fr ${f(result.ext.Fr, 0)} N · Fa ${f(result.ext.Fa, 0)} N · M ${f(result.ext.M, 2)} N·m (외력 ∝ 관절 토크 가정). 구간별 외력 %는 세 성분 중 가장 큰 비율.</p>`
            : '<p class="note">이 CSV에는 관절 반력 열이 없습니다 — 외력은 기존 값을 유지합니다 (로봇팔 사이트의 <b>감속기 판정 페이지</b>에서 저장한 CSV에 반력이 들어 있습니다).</p>'}
          ${(() => { const sg = DI().suggest(s, { ratio: +$('diRatio').value, stopDegS: +$('diStop').value }); lastSg = sg;
            const row = (k, label, cur, val, unit) => `<tr><td class="l"><label><input type="checkbox" data-sg="${k}"> ${label}</label></td><td>${f(cur, k === 'rpm' ? 0 : 2)}</td><td><b>${f(val, k === 'rpm' ? 0 : 2)}</b> ${unit}</td></tr>`;
            return `<p><b>요구 조건 제안</b> (시뮬레이션 추정 — 체크한 항목만 적용)</p><table><tr><th class="l">항목</th><th>현재</th><th>기록 기준 제안</th></tr>
              ${row('Tpeak', '반복 피크 토크 = 기록 최대', D.req.Tpeak, sg.Tpeak, 'N·m')}
              ${row('Trated', '정격(연속) 토크 = 기록 RMS (가정)', D.req.Trated, sg.Trated, 'N·m')}
              ${row('rpm', '정격 입력 회전수 = 회전 구간 평균', D.req.rpm, sg.rpm, 'rpm')}</table>
              <p class="note">기록 최대 입력 회전수 ${f(sg.rpmMax, 0)} rpm · 회전 시간 비율 ${f(sg.movingFrac * 100, 0)} %. 비상 토크는 충격 시나리오에 따라 정하므로 기록으로 제안하지 않습니다.</p>`; })()}
          ${Tr && st.peak > (D.req.Tpeak || Infinity) ? '<p class="warn">기록의 최대 토크가 현재 피크 토크 요구값보다 큽니다 — 1-2/1-3 요구 토크도 확인하세요.</p>' : ''}
          <div class="scroll" style="max-height:220px"><table><tr><th>구간</th><th>토크 N·m</th><th>시간 s</th><th>비중</th><th>회전</th><th>입력 rpm</th></tr>
          ${result.duty.map((r, i) => `<tr><td>${i + 1}</td><td>${f(r.Tnm)}</td><td>${f(r.time, 3)}</td><td>${f(r.time / st.duration * 100, 1)} %</td><td>${r.mode === 'stop' ? '정지' : '회전'}</td><td>${f(r.rpm, 0)}</td></tr>`).join('')}
          </table></div>
          <p class="note">수명 = 이 기록이 설계 수명(1-6) 동안 같은 비율로 반복된다는 가정의 Miner 누적 손상입니다. 짧은 기록은 실제 사용 비율을 대표하는지 확인하세요.</p>`;
        $('diExt').disabled = !result.ext; if (!result.ext) $('diExt').checked = false;
        $('diApply').disabled = false;
      } catch (e) { $('diOut').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    };

    $('diFile').onchange = async () => {
      const file = $('diFile').files[0]; if (!file) return;
      try {
        parsed = DI().parseRobotCsv(await file.text());
        $('diJoint').innerHTML = parsed.joints.map(j => `<option value="${esc(j)}">${esc(j)}</option>`).join('');
        $('diJoint').disabled = false;
        // 토크가 가장 큰 관절을 기본 선택
        const best = parsed.joints.map(j => [j, DI().stats(parsed.series[j]).peak]).sort((a, b) => b[1] - a[1])[0];
        if (best) $('diJoint').value = best[0];
        preview();
      } catch (e) { parsed = null; $('diOut').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    };
    ['diJoint', 'diRatio', 'diNT', 'diNV', 'diStop'].forEach(id => $(id).onchange = preview);
    $('diApply').onclick = () => { if (!result) return; prev = DI().applyToDesign(D, result, { setExt: $('diExt').checked });
      const keys = [...dlg.querySelectorAll('[data-sg]:checked')].map(c => c.dataset.sg);
      prevSg = keys.length && lastSg ? DI().applySuggest(D, lastSg, keys) : null; $('diUndo').disabled = false; changed(); $('diOut').insertAdjacentHTML('afterbegin', '<p class="ok">부하 스펙트럼 표에 적용했습니다.</p>'); };
    $('diUndo').onclick = () => { if (!prev) return; D.req.duty = prev.duty; D.req.dutyUnits = prev.dutyUnits; D.req.ext = prev.ext; if (prevSg) Object.assign(D.req, prevSg); prev = prevSg = null; $('diUndo').disabled = true; changed(); };
    $('diClose').onclick = () => { dlg.close(); dlg.remove(); };
    dlg.showModal();
  }

  window.PGDDutyImportUI = { open };
})();
