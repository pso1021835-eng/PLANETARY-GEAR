// D010-B 1단 사전계산 기어 DB 보기 창 (엑셀형 표 + 항목별 분류 팝업 + 정렬 + 페이지 나눔 + CSV)
(function (root) {
  'use strict';

  const STAGE_COLS = [
    // 단 감속비는 자유 분수(예 3.333) → 표에는 3자리, 분류는 0.5 구간으로 묶음 (사용자 2026-11-29: 0.5단위 제한 해제)
    { key: 'i',        label: '단 감속비',       unit: ':1',  filter: 'value', bin: v => Math.floor(v * 2 + 1e-9) / 2, fmt: v => (+v.toFixed(3)).toString(), valLabel: v => v >= 10 ? '10' : `${v.toFixed(1)} 이상 ~ ${(v + 0.5).toFixed(1)} 미만` },
    { key: 'm',        label: '모듈',            unit: 'mm',  filter: 'value', fmt: v => String(v), valLabel: v => `m${v}` },
    { key: 'beta',     label: '비틀림각',        unit: '°',   filter: 'value', fmt: v => v === 0 ? '0° (스퍼)' : `${v}°`, valLabel: v => v === 0 ? '0° (스퍼)' : `${v}° (헬리컬)` },
    { key: 'n',        label: '유성 개수',       unit: '개',  filter: 'value', fmt: v => `${v}개`, valLabel: v => `${v}개` },
    { key: 'zs',       label: '썬 잇수',         unit: '',    filter: null,    fmt: v => String(v) },
    { key: 'zp',       label: '유성 잇수',       unit: '',    filter: null,    fmt: v => String(v) },
    { key: 'zr',       label: '링 잇수',         unit: '',    filter: null,    fmt: v => String(v) },
    { key: 'shift',    label: '전위 여부',       unit: '',    filter: 'value', fmt: v => v ? '전위' : '무전위', valLabel: v => v ? '전위' : '무전위' },
    { key: 'xs',       label: '썬 전위',         unit: '',    filter: null,    fmt: v => v ? v.toFixed(3) : '0' },
    { key: 'xp',       label: '유성 전위',       unit: '',    filter: null,    fmt: v => v ? v.toFixed(3) : '0' },
    { key: 'xr',       label: '링 전위',         unit: '',    filter: null,    fmt: v => v ? v.toFixed(3) : '0' },
    { key: 'b',        label: '치폭',            unit: 'mm',  filter: null,    fmt: v => v.toFixed(1) },
    { key: 'OD',       label: '최대 외경',       unit: 'mm',  filter: 'range', fmt: v => v.toFixed(1) },
    { key: 'Trated',   label: '허용 정격',       unit: 'N·m', filter: null,    fmt: v => v.toFixed(2) },
    { key: 'Tfatigue', label: '피로 한계',       unit: 'N·m', filter: null,    fmt: v => v.toFixed(2) },
    { key: 'Tstatic',  label: '정적 한계',       unit: 'N·m', filter: null,    fmt: v => v.toFixed(2) },
  ];

  // 기어 단위 보기(gear-db.js): 단 조합을 개별 기어로 분해한 표. 치수는 운전 조건과 무관한 값만.
  const useBin = v => v >= 10 ? 10 : v >= 2 ? 2 : 1;
  const GEAR_COLS = [
    { key: 'kind',    label: '종류',         unit: '',   filter: 'value', fmt: v => v === 'I' ? '내치(링)' : '외치', valLabel: v => v === 'I' ? '내치(링)' : '외치' },
    { key: 'm',       label: '모듈',         unit: 'mm', filter: 'value', fmt: v => String(v), valLabel: v => `m${v}` },
    { key: 'beta',    label: '비틀림각',     unit: '°',  filter: 'value', fmt: v => v === 0 ? '0° (스퍼)' : `${v}°`, valLabel: v => v === 0 ? '0° (스퍼)' : `${v}° (헬리컬)` },
    { key: 'hand',    label: '방향',         unit: '',   filter: null,    fmt: v => v === 'L' ? '좌' : v === 'R' ? '우' : '—' },
    { key: 'z',       label: '잇수',         unit: '',   filter: null,    fmt: v => String(v) },
    { key: 'x',       label: '전위계수',     unit: '',   filter: 'value', bin: v => v === 0 ? 0 : 1, fmt: v => v ? (v > 0 ? '+' : '') + v.toFixed(3) : '0', valLabel: v => +v ? '전위' : '무전위' },
    { key: 'd',       label: '기준원 지름',   unit: 'mm', filter: null,    fmt: v => v.toFixed(3) },
    { key: 'da',      label: '이끝원 지름',   unit: 'mm', filter: null,    fmt: v => v.toFixed(3) },
    { key: 'df',      label: '이뿌리원 지름', unit: 'mm', filter: null,    fmt: v => v.toFixed(3) },
    { key: 'db',      label: '기초원 지름',   unit: 'mm', filter: null,    fmt: v => v.toFixed(3) },
    { key: 'sa',      label: '이끝 두께',     unit: 'mm', filter: null,    fmt: v => v.toFixed(3) },
    { key: 'nSun',    label: '썬으로',       unit: '회', filter: null,    fmt: v => v ? String(v) : '—' },
    { key: 'nPlanet', label: '유성으로',     unit: '회', filter: null,    fmt: v => v ? String(v) : '—' },
    { key: 'nRing',   label: '링으로',       unit: '회', filter: null,    fmt: v => v ? String(v) : '—' },
    { key: 'nStage',  label: '쓰는 단 조합', unit: '개', filter: 'value', bin: useBin, fmt: v => String(v), valLabel: v => +v >= 10 ? '10개 이상' : +v >= 2 ? '2 ~ 9개' : '1개(전용)' },
    { key: 'nMate',   label: '짝 기어',      unit: '종', filter: null,    fmt: v => String(v) },
  ];
  let COLS = STAGE_COLS;

  const OD_BINS = [
    { id: '0-50',    label: '50 mm 미만',     min: 0,   max: 50 },
    { id: '50-70',   label: '50 ~ 70 mm',     min: 50,  max: 70 },
    { id: '70-90',   label: '70 ~ 90 mm',     min: 70,  max: 90 },
    { id: '90-120',  label: '90 ~ 120 mm',    min: 90,  max: 120 },
    { id: '120-inf', label: '120 mm 이상',    min: 120, max: Infinity },
  ];

  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  const S = {
    db: null,
    colIdx: {},
    loading: false,
    error: '',
    filters: {},         // key -> Set of allowed values (stringified) or OD bin ids; absent/null = all
    sortKey: 'OD',
    sortDir: 1,          // 1 asc, -1 desc
    page: 1,
    pageSize: 100,
    filtered: [],
    openPopKey: null,
    view: 'stage',       // 'stage' = 1단 조합표, 'gear' = 개별 기어표
    stageDb: null,
    gearDb: null,        // PGDGearDB.build 결과
    gearPick: null,      // 단 조합표를 이 기어(번호)를 쓰는 조합으로 좁힘
    saved: {},           // 보기별 필터·정렬 보관
  };

  let dlg = null;

  function odBinOf(v) {
    for (const b of OD_BINS) if (v >= b.min && v < b.max) return b.id;
    return OD_BINS[OD_BINS.length - 1].id;
  }

  function idxOf(key) {
    return S.colIdx[key] ?? -1;
  }

  function formatBasis(b) {
    if (!b) return '가정값 정보 없음';
    const parts = [];
    if (b.grade != null) parts.push(`ISO ${b.grade}급`);
    if (b.KA != null) parts.push(`사용계수 KA ${b.KA}`);
    if (b.lifeH != null) parts.push(`정격 수명 ${Number(b.lifeH).toLocaleString()} h`);
    if (b.rpm != null) parts.push(`입력 ${Number(b.rpm).toLocaleString()} rpm`);
    if (b.bRule) parts.push(`치폭 ${b.bRule}`);
    if (b.kgMode) parts.push(`하중분배 ${String(b.kgMode).toUpperCase()}`);
    if (b.version) parts.push(`기준 ${b.version}`);
    return parts.join(' · ');
  }

  function getDistinctOptions(key) {
    if (!S.db) return [];
    const ci = idxOf(key);
    if (ci < 0) return [];
    const col = COLS.find(c => c.key === key);
    if (col?.filter === 'range') {
      const counts = new Map(OD_BINS.map(b => [b.id, 0]));
      for (const r of S.db.rows) {
        const id = odBinOf(r[ci]);
        counts.set(id, (counts.get(id) || 0) + 1);
      }
      return OD_BINS.map(b => ({ val: b.id, label: b.label, count: counts.get(b.id) || 0 }));
    }
    const counts = new Map();
    for (const r of S.db.rows) {
      const v = col?.bin ? col.bin(r[ci]) : r[ci];
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    return [...counts.keys()]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map(v => ({ val: String(v), label: col?.valLabel ? col.valLabel(v) : String(v), count: counts.get(v) || 0 }));
  }

  function applyFilterSort(resetPage = true) {
    if (!S.db) { S.filtered = []; return; }
    const activeKeys = Object.keys(S.filters).filter(k => S.filters[k] instanceof Set);
    const out = [];
    const pickRefs = S.view === 'stage' && S.gearPick != null && S.gearDb ? S.gearDb.refs : null;
    for (let ri = 0; ri < S.db.rows.length; ri++) {
      const r = S.db.rows[ri];
      if (pickRefs && !pickRefs[ri].includes(S.gearPick)) continue;
      let ok = true;
      for (const k of activeKeys) {
        const ci = idxOf(k);
        const col = COLS.find(c => c.key === k);
        const token = col?.filter === 'range' ? odBinOf(r[ci]) : String(col?.bin ? col.bin(r[ci]) : r[ci]);
        if (!S.filters[k].has(token)) { ok = false; break; }
      }
      if (ok) out.push(r);
    }
    const si = idxOf(S.sortKey);
    if (si >= 0) {
      const dir = S.sortDir;
      out.sort((a, b) => {
        const x = a[si], y = b[si];
        return x === y ? 0 : (x < y ? -dir : dir);
      });
    }
    S.filtered = out;
    if (resetPage) S.page = 1;
    const maxPage = Math.max(1, Math.ceil(S.filtered.length / S.pageSize));
    if (S.page > maxPage) S.page = maxPage;
  }

  function activeFilterSummary() {
    const chips = [];
    if (S.view === 'stage' && S.gearPick != null && S.gearDb) {
      chips.push(`<span class="sdb-chip" data-sdb-chip="gearPick">선택 기어: <b>${esc(root.PGDGearDB.label(S.gearDb.rows[S.gearPick]))}</b> <button type="button" data-sdb-unpick aria-label="선택 기어 해제">×</button></span>`);
    }
    for (const col of COLS) {
      const set = S.filters[col.key];
      if (!(set instanceof Set)) continue;
      const opts = getDistinctOptions(col.key);
      if (set.size === opts.length) continue;
      const labels = opts.filter(o => set.has(o.val)).map(o => o.label);
      const txt = labels.length === 0 ? '없음' : (labels.length <= 3 ? labels.join(', ') : `${labels.slice(0, 2).join(', ')} 외 ${labels.length - 2}`);
      chips.push(`<span class="sdb-chip" data-sdb-chip="${esc(col.key)}">${esc(col.label)}: <b>${esc(txt)}</b> <button type="button" data-sdb-clear="${esc(col.key)}" aria-label="${esc(col.label)} 필터 해제">×</button></span>`);
    }
    return chips.join('');
  }

  function toCSV() {
    const header = COLS.map(c => c.unit ? `${c.label} (${c.unit})` : c.label);
    const cell = v => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [header.map(cell).join(',')];
    for (const r of S.filtered) {
      lines.push(COLS.map(c => {
        const ci = idxOf(c.key);
        const v = ci >= 0 ? r[ci] : '';
        if (c.key === 'shift') return cell(v ? '전위' : '무전위');
        if (typeof v === 'string' && c.fmt) return cell(c.fmt(v));
        return cell(v);
      }).join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  function downloadCSV() {
    const csv = toCSV();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${S.view === 'gear' ? 'gear-unit-db' : 'gear-stage-db'}-${S.filtered.length}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function ensureDialog() {
    if (dlg) return dlg;
    dlg = document.getElementById('stageDbDlg');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'stageDbDlg';
      dlg.className = 'sdb-dlg';
      dlg.setAttribute('aria-labelledby', 'sdbTitle');
      document.body.appendChild(dlg);
    }
    dlg.innerHTML = `
      <div class="sdb-wrap">
        <div class="sdb-head">
          <div>
            <h3 id="sdbTitle">기어 DB · 1단 사전계산표</h3>
            <div class="sdb-views" role="group" aria-label="보기 전환">
              <button type="button" class="btn" id="sdbViewStage" data-sdb-view="stage" aria-pressed="true">단 조합</button>
              <button type="button" class="btn" id="sdbViewGear" data-sdb-view="gear" aria-pressed="false">개별 기어</button>
            </div>
            <p class="sdb-basis note" id="sdbBasis" data-sdb-basis>불러오는 중…</p>
          </div>
          <div class="sdb-head-actions">
            <button type="button" class="btn" id="sdbReset" title="모든 열 필터 초기화">필터 초기화</button>
            <button type="button" class="btn" id="sdbCsv">CSV 내보내기</button>
            <button type="button" class="btn" id="sdbClose">닫기</button>
          </div>
        </div>
        <div class="sdb-bar">
          <span class="sdb-count" id="sdbCount" data-sdb-count>—</span>
          <div class="sdb-chips" id="sdbChips"></div>
          <div class="sdb-pager" id="sdbPager" data-sdb-pager></div>
        </div>
        <div class="sdb-scroll" id="sdbScroll">
          <table class="sdb-tbl" id="sdbTable">
            <thead id="sdbThead"></thead>
            <tbody id="sdbTbody"></tbody>
          </table>
        </div>
        <div class="sdb-pop" id="sdbPop" hidden></div>
      </div>`;

    dlg.querySelector('#sdbClose').onclick = () => close();
    dlg.querySelector('#sdbCsv').onclick = () => downloadCSV();
    dlg.querySelectorAll('[data-sdb-view]').forEach(b => { b.onclick = () => setView(b.dataset.sdbView); });
    dlg.querySelector('#sdbReset').onclick = () => {
      S.filters = {};
      S.gearPick = null;
      S.openPopKey = null;
      applyFilterSort(true);
      render();
    };
    dlg.addEventListener('click', e => {
      const pop = dlg.querySelector('#sdbPop');
      if (S.openPopKey && !pop.contains(e.target) && !e.target.closest('[data-sdb-filter]')) {
        S.openPopKey = null;
        pop.hidden = true;
      }
    });
    dlg.addEventListener('cancel', () => { S.openPopKey = null; });
    return dlg;
  }

  function renderHeader() {
    const thead = dlg.querySelector('#sdbThead');
    const extra = S.view === 'gear' ? '<th><div class="sdb-th"><span class="sdb-sort">단 조합 보기</span></div></th>' : '';
    const ths = COLS.map(col => {
      const sorted = S.sortKey === col.key;
      const arrow = sorted ? (S.sortDir > 0 ? '▲' : '▼') : '⇅';
      const hasFilter = col.filter != null;
      const fActive = S.filters[col.key] instanceof Set;
      const unitHtml = col.unit ? `<small>${esc(col.unit)}</small>` : '';
      return `<th data-sdb-col="${esc(col.key)}">
        <div class="sdb-th">
          <button type="button" class="sdb-sort${sorted ? ' on' : ''}" data-sdb-sort="${esc(col.key)}" title="${esc(col.label)} 정렬">${esc(col.label)}${unitHtml}<i class="sdb-arr">${arrow}</i></button>
          ${hasFilter ? `<button type="button" class="sdb-flt${fActive ? ' on' : ''}" data-sdb-filter="${esc(col.key)}" aria-label="${esc(col.label)} 분류 필터" aria-expanded="${S.openPopKey === col.key ? 'true' : 'false'}" title="${esc(col.label)} 분류 필터">▾</button>` : ''}
        </div>
      </th>`;
    }).join('');
    thead.innerHTML = `<tr>${ths}${extra}</tr>`;

    thead.querySelectorAll('[data-sdb-sort]').forEach(btn => {
      btn.onclick = () => {
        const key = btn.dataset.sdbSort;
        if (S.sortKey === key) S.sortDir = -S.sortDir;
        else { S.sortKey = key; S.sortDir = 1; }
        applyFilterSort(false);
        renderBody();
        renderHeader();
      };
    });
    thead.querySelectorAll('[data-sdb-filter]').forEach(btn => {
      btn.onclick = ev => {
        ev.stopPropagation();
        const key = btn.dataset.sdbFilter;
        if (S.openPopKey === key) {
          S.openPopKey = null;
          dlg.querySelector('#sdbPop').hidden = true;
          renderHeader();
        } else {
          S.openPopKey = key;
          renderHeader();
          openFilterPopover(key, btn);
        }
      };
    });
  }

  function openFilterPopover(key, anchorBtn) {
    const pop = dlg.querySelector('#sdbPop');
    const col = COLS.find(c => c.key === key);
    const opts = getDistinctOptions(key);
    const curSet = S.filters[key] instanceof Set ? S.filters[key] : new Set(opts.map(o => o.val));

    pop.dataset.sdbPop = key;
    pop.innerHTML = `
      <div class="sdb-pop-h">
        <b>${esc(col.label)} 분류</b>
        <div class="sdb-pop-btns">
          <button type="button" class="btn" data-sdb-all>전체 선택</button>
          <button type="button" class="btn" data-sdb-none>전체 해제</button>
        </div>
      </div>
      <div class="sdb-pop-list">
        ${opts.map(o => `
          <label class="sdb-pop-opt">
            <input type="checkbox" data-sdb-val="${esc(o.val)}" ${curSet.has(o.val) ? 'checked' : ''}>
            <span>${esc(o.label)}</span>
            <small>${o.count.toLocaleString()}</small>
          </label>`).join('')}
      </div>
      <div class="sdb-pop-f">
        <button type="button" class="btn primary" data-sdb-pop-close>닫기</button>
      </div>`;

    const syncFromChecks = () => {
      const checked = new Set([...pop.querySelectorAll('input[data-sdb-val]:checked')].map(el => el.dataset.sdbVal));
      if (checked.size === opts.length) delete S.filters[key];
      else S.filters[key] = checked;
      applyFilterSort(true);
      renderBar();
      renderBody();
      // update active class on header button without closing popover
      const thBtn = dlg.querySelector(`[data-sdb-filter="${key}"]`);
      if (thBtn) thBtn.classList.toggle('on', S.filters[key] instanceof Set);
    };

    pop.querySelectorAll('input[data-sdb-val]').forEach(cb => { cb.onchange = syncFromChecks; });
    pop.querySelector('[data-sdb-all]').onclick = () => {
      pop.querySelectorAll('input[data-sdb-val]').forEach(cb => { cb.checked = true; });
      syncFromChecks();
    };
    pop.querySelector('[data-sdb-none]').onclick = () => {
      pop.querySelectorAll('input[data-sdb-val]').forEach(cb => { cb.checked = false; });
      syncFromChecks();
    };
    pop.querySelector('[data-sdb-pop-close]').onclick = () => {
      S.openPopKey = null;
      pop.hidden = true;
      renderHeader();
    };

    pop.hidden = false;
    const dlgRect = dlg.getBoundingClientRect();
    const btnRect = anchorBtn.getBoundingClientRect();
    const popW = Math.min(270, dlgRect.width - 24);
    let left = btnRect.left - dlgRect.left;
    if (left + popW > dlgRect.width - 12) left = Math.max(12, dlgRect.width - popW - 12);
    const top = Math.min(dlgRect.height - 260, btnRect.bottom - dlgRect.top + 4);
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = `${Math.max(48, top)}px`;
  }

  function renderBar() {
    const total = S.db ? S.db.rows.length : 0;
    const shown = S.filtered.length;
    dlg.querySelector('#sdbCount').textContent = `표시 ${shown.toLocaleString()}건 / 전체 ${total.toLocaleString()}건`;
    const chipsEl = dlg.querySelector('#sdbChips');
    chipsEl.innerHTML = activeFilterSummary();
    const unpick = chipsEl.querySelector('[data-sdb-unpick]');
    if (unpick) unpick.onclick = () => { S.gearPick = null; applyFilterSort(true); render(); };
    chipsEl.querySelectorAll('[data-sdb-clear]').forEach(btn => {
      btn.onclick = () => {
        delete S.filters[btn.dataset.sdbClear];
        if (S.openPopKey === btn.dataset.sdbClear) {
          S.openPopKey = null;
          dlg.querySelector('#sdbPop').hidden = true;
        }
        applyFilterSort(true);
        render();
      };
    });

    const maxPage = Math.max(1, Math.ceil(shown / S.pageSize));
    const pager = dlg.querySelector('#sdbPager');
    pager.innerHTML = `
      <label class="sdb-psize">표시
        <select id="sdbPageSize" aria-label="페이지당 행 수">
          ${[50, 100, 200, 500].map(n => `<option value="${n}" ${S.pageSize === n ? 'selected' : ''}>${n}행</option>`).join('')}
        </select>
      </label>
      <button type="button" class="btn" data-sdb-pg="first" ${S.page <= 1 ? 'disabled' : ''}>«</button>
      <button type="button" class="btn" data-sdb-pg="prev" ${S.page <= 1 ? 'disabled' : ''}>이전</button>
      <span class="sdb-pg-num" data-sdb-pg-num>${S.page} / ${maxPage}</span>
      <button type="button" class="btn" data-sdb-pg="next" ${S.page >= maxPage ? 'disabled' : ''}>다음</button>
      <button type="button" class="btn" data-sdb-pg="last" ${S.page >= maxPage ? 'disabled' : ''}>»</button>`;

    pager.querySelector('#sdbPageSize').onchange = e => {
      S.pageSize = Math.max(10, +e.target.value || 100);
      S.page = 1;
      renderBar();
      renderBody();
    };
    const goPage = p => {
      S.page = Math.max(1, Math.min(maxPage, p));
      renderBar();
      renderBody();
      dlg.querySelector('#sdbScroll').scrollTop = 0;
    };
    pager.querySelector('[data-sdb-pg="first"]').onclick = () => goPage(1);
    pager.querySelector('[data-sdb-pg="prev"]').onclick = () => goPage(S.page - 1);
    pager.querySelector('[data-sdb-pg="next"]').onclick = () => goPage(S.page + 1);
    pager.querySelector('[data-sdb-pg="last"]').onclick = () => goPage(maxPage);
  }

  function renderBody() {
    const tbody = dlg.querySelector('#sdbTbody');
    if (S.loading) {
      tbody.innerHTML = `<tr><td colspan="${COLS.length + 1}" class="sdb-empty">1단 기어 DB 불러오는 중…</td></tr>`;
      return;
    }
    if (S.error) {
      tbody.innerHTML = `<tr><td colspan="${COLS.length + 1}" class="sdb-empty bad">${esc(S.error)}</td></tr>`;
      return;
    }
    if (!S.filtered.length) {
      tbody.innerHTML = `<tr><td colspan="${COLS.length + 1}" class="sdb-empty">조건에 맞는 조합이 없습니다. 필터를 완화하거나 초기화하세요.</td></tr>`;
      return;
    }
    const start = (S.page - 1) * S.pageSize;
    const slice = S.filtered.slice(start, start + S.pageSize);
    const idxs = COLS.map(c => idxOf(c.key));
    const gearView = S.view === 'gear';
    tbody.innerHTML = slice.map(r => `<tr>${COLS.map((c, j) => {
      const ci = idxs[j];
      const v = ci >= 0 ? r[ci] : '';
      return `<td data-k="${esc(c.key)}" data-v="${esc(v)}">${esc(c.fmt ? c.fmt(v) : v)}</td>`;
    }).join('')}${gearView ? `<td><button type="button" class="btn" data-sdb-pick="${r[0]}" title="이 기어를 쓰는 1단 조합만 보기">조합 ${r[idxOf('nStage')]}개</button></td>` : ''}</tr>`).join('');
    if (gearView) tbody.querySelectorAll('[data-sdb-pick]').forEach(b => { b.onclick = () => { S.gearPick = +b.dataset.sdbPick; setView('stage', true); }; });
  }

  // 보기 전환: 보기마다 필터·정렬을 따로 기억한다. 개별 기어표는 처음 열 때 단 DB에서 만든다(약 0.1 s).
  function setView(view, force) {
    if (!S.stageDb || (view === S.view && !force)) return;
    S.saved[S.view] = { filters: S.filters, sortKey: S.sortKey, sortDir: S.sortDir };
    if (view === 'gear' && !S.gearDb) {
      try { S.gearDb = root.PGDGearDB.build(S.stageDb, root.PGD); }
      catch (e) { S.error = (e && e.message) || '기어 단위 DB를 만들지 못했습니다.'; render(); return; }
    }
    S.view = view;
    COLS = view === 'gear' ? GEAR_COLS : STAGE_COLS;
    S.db = view === 'gear' ? S.gearDb : S.stageDb;
    S.colIdx = {};
    S.db.cols.forEach((k, i) => { S.colIdx[k] = i; });
    const sv = S.saved[view] || (view === 'gear' ? { filters: {}, sortKey: 'nStage', sortDir: -1 } : { filters: {}, sortKey: 'OD', sortDir: 1 });
    S.filters = sv.filters; S.sortKey = sv.sortKey; S.sortDir = sv.sortDir;
    S.openPopKey = null;
    const pop = dlg.querySelector('#sdbPop'); if (pop) pop.hidden = true;
    applyFilterSort(true);
    render();
  }

  function render() {
    ensureDialog();
    const basisEl = dlg.querySelector('#sdbBasis');
    dlg.querySelectorAll('[data-sdb-view]').forEach(b => { const on = b.dataset.sdbView === S.view; b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.classList.toggle('primary', on); });
    dlg.querySelector('#sdbTitle').textContent = S.view === 'gear' ? '기어 DB · 개별 기어표' : '기어 DB · 1단 사전계산표';
    if (S.view === 'gear' && S.gearDb) {
      const t = S.gearDb.stats;
      basisEl.innerHTML = `1단 조합 ${t.stages.toLocaleString()}개를 <b>개별 기어 ${t.gears.toLocaleString()}종</b>(외치 ${t.external.toLocaleString()} · 내치 ${t.internal.toLocaleString()})으로 분해 · 무전위 ${t.unshifted.toLocaleString()}종 · 둘 이상의 조합에 쓰이는 기어 ${t.reused.toLocaleString()}종. <span class="note">치수는 운전 조건·치폭·재료와 무관한 값(기준 랙 20°)입니다. 헬리컬 방향은 썬 좌·유성/링 우로 둔 <b>가정</b>입니다. "조합 N개"를 누르면 그 기어를 쓰는 단 조합만 봅니다.</span>`;
    } else if (S.db) {
      basisEl.innerHTML = `<b>가정값:</b> ${esc(formatBasis(S.db.basis))} · <span class="note">1단 단독 사전계산(링 림 외경·치폭 10·m)이며 실제 2단 추천 시 베어링·외력·실제 치폭으로 재검증</span>`;
    } else if (S.loading) {
      basisEl.textContent = '1단 사전계산 DB(stage-db.json)를 불러오는 중…';
    } else if (S.error) {
      basisEl.textContent = S.error;
    }
    renderHeader();
    renderBar();
    renderBody();
  }

  async function loadDB() {
    if (S.db || S.loading) return;
    S.loading = true;
    S.error = '';
    render();
    try {
      let data = root.PGDStageDB && Array.isArray(root.PGDStageDB.rows) ? root.PGDStageDB : null;
      if (!data) {
        const res = await fetch('stage-db.json?v=d010-1');
        if (!res.ok) throw new Error(`기어 DB 불러오기 실패 (HTTP ${res.status})`);
        data = await res.json();
      }
      if (!data || !Array.isArray(data.cols) || !Array.isArray(data.rows)) {
        throw new Error('기어 DB 형식이 올바르지 않습니다.');
      }
      S.db = data; S.stageDb = data;
      S.colIdx = {};
      data.cols.forEach((k, i) => { S.colIdx[k] = i; });
      applyFilterSort(true);
    } catch (e) {
      S.error = e?.message || '기어 DB를 불러오지 못했습니다.';
    } finally {
      S.loading = false;
      render();
    }
  }

  async function open() {
    ensureDialog();
    if (!dlg.open) dlg.showModal();
    if (!S.db) await loadDB();
    else render();
  }

  function close() {
    S.openPopKey = null;
    if (dlg) {
      const pop = dlg.querySelector('#sdbPop');
      if (pop) pop.hidden = true;
      if (dlg.open) dlg.close();
    }
  }

  function init() {
    const bind = id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', () => {
        const more = document.getElementById('moreMenu');
        if (more) more.hidden = true;
        open();
      });
    };
    bind('bStageDb');
    bind('bStageDbMenu');
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  root.PGDStageDBView = {
    open,
    close,
    toCSV,
    setView,
    state: () => ({
      loaded: !!S.db,
      view: S.view,
      gearPick: S.gearPick,
      gearStats: S.gearDb ? S.gearDb.stats : null,
      total: S.db ? S.db.rows.length : 0,
      filtered: S.filtered.length,
      page: S.page,
      pageSize: S.pageSize,
      sortKey: S.sortKey,
      sortDir: S.sortDir,
      basis: S.db?.basis || null,
      activeFilters: Object.fromEntries(Object.entries(S.filters).map(([k, v]) => [k, [...v]])),
    }),
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
