/* 谷形选股 - 前端逻辑 */
'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  jobId: null,
  results: [],
  filter: 'all',
  polling: null,
  lastJob: null,
};

/* ---------------- 通用 ---------------- */
async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

function setStatus(text, cls) {
  $('statusText').textContent = text;
  $('statusDot').className = 'dot ' + (cls || '');
}

function fmtPct(v) {
  if (v === null || v === undefined) return '—';
  return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
}

function pnlClass(v) {
  if (v === null || v === undefined) return '';
  return v > 0 ? 'up' : (v < 0 ? 'down' : '');
}

/* ---------------- 参数面板 ---------------- */
function toggleSettings() {
  $('settingsPanel').classList.toggle('collapsed');
}
function toggleWatch() {
  $('watchBody').classList.toggle('hidden');
  $('chev2').style.transform = $('watchBody').classList.contains('hidden') ? 'rotate(-90deg)' : '';
}

function readConfig() {
  return {
    min_amount: Number($('cfgMinAmount').value),
    min_cap: Number($('cfgMinCap').value),
    max_dist_ma20: Number($('cfgMaxDist').value),
    max_pos_60d: Number($('cfgMaxPos').value),
    mode: $('cfgMode').value,
    limit: Number($('cfgLimit').value),
    exclude_st: $('cfgNoST').checked,
    exclude_star: $('cfgNoStar').checked,
    exclude_bse: $('cfgNoBse').checked,
  };
}

function resetConfig() {
  $('cfgMinAmount').value = '200000000';
  $('cfgMinCap').value = '800000';
  $('cfgMaxDist').value = '12';
  $('cfgMaxPos').value = '70';
  $('cfgMode').value = 'cyc';
  $('cfgLimit').value = '0';
  $('cfgNoST').checked = true;
  $('cfgNoStar').checked = true;
  $('cfgNoBse').checked = true;
}

/* ---------------- 状态 ---------------- */
async function refreshStatus() {
  try {
    const j = await api('api/status');
    const c = j.cache || {};
    $('cacheInfo').textContent = c.symbols
      ? `缓存 ${c.symbols} 只 · 最新 ${c.latest_date || '—'} · ${c.size_mb}MB`
      : '缓存空';
    if (j.latest_job && j.latest_job.state === 'running') {
      // 页面刷新后接续正在跑的任务
      state.jobId = j.latest_job.id;
      showProgress(j.latest_job);
      pollJob();
    }
  } catch (e) { /* 忽略 */ }
}

/* ---------------- 扫描 ---------------- */
async function startScan() {
  const btn = $('btnScan');
  btn.disabled = true;
  $('scanBtnText').textContent = '扫描中…';
  $('emptyState').classList.add('hidden');
  setStatus('启动扫描…', 'run');
  try {
    const j = await api('api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: readConfig() }),
    });
    state.jobId = j.job_id;
    $('progressWrap').classList.remove('hidden');
    pollJob();
  } catch (e) {
    setStatus('启动失败：' + e.message, 'err');
    btn.disabled = false;
    $('scanBtnText').textContent = '开始扫描';
  }
}

function showProgress(job) {
  $('progressWrap').classList.remove('hidden');
  $('progressStage').textContent = job.stage || '进行中';
  $('progressPct').textContent = (job.pct || 0).toFixed(0) + '%';
  $('progressFill').style.width = Math.min(100, job.pct || 0) + '%';
  let d = '';
  if (job.universe_size) d += `候选 ${job.universe_size} 只`;
  if (job.total) d += ` · 已处理 ${job.done}/${job.total}`;
  if (job.fetch_stats && job.fetch_stats.cached) d += ` · 缓存命中 ${job.fetch_stats.cached}`;
  if (job.elapsed) d += ` · ${job.elapsed}s`;
  $('progressDetail').textContent = d;
}

async function pollJob() {
  if (state.polling) clearTimeout(state.polling);
  if (!state.jobId) return;
  try {
    const j = await api('api/job?id=' + encodeURIComponent(state.jobId));
    const job = j.job;
    state.lastJob = job;
    showProgress(job);

    if (job.state === 'running') {
      setStatus(`${job.stage} · ${job.pct.toFixed(0)}%`, 'run');
      state.polling = setTimeout(pollJob, 1000);
      return;
    }
    if (job.state === 'done') {
      setStatus(`完成：命中 ${job.count} 只`, 'on');
      await loadResults();
      finishScanUI();
      return;
    }
    if (job.state === 'error') {
      setStatus('出错：' + (job.error || '未知'), 'err');
      finishScanUI();
      return;
    }
    if (job.state === 'cancelled') {
      setStatus('已取消', '');
      finishScanUI();
      return;
    }
  } catch (e) {
    setStatus('查询进度失败：' + e.message, 'err');
    state.polling = setTimeout(pollJob, 2000);
  }
}

function finishScanUI() {
  $('btnScan').disabled = false;
  $('scanBtnText').textContent = '重新扫描';
  setTimeout(() => $('progressWrap').classList.add('hidden'), 1200);
  refreshStatus();
}

async function cancelScan() {
  if (!state.jobId) return;
  try {
    await api('api/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: state.jobId }),
    });
    setStatus('已请求取消…', '');
  } catch (e) { /* 忽略 */ }
}

/* ---------------- 结果 ---------------- */
async function loadResults() {
  const j = await api('api/job?id=' + encodeURIComponent(state.jobId) + '&results=1');
  state.results = j.job.results || [];
  renderTabs();
  renderResults();
  $('exportBar').classList.toggle('hidden', !state.results.length);
}

function renderTabs() {
  const rs = state.results;
  $('tabs').classList.remove('hidden');
  $('cntAll').textContent = rs.length;
  $('cntFresh').textContent = rs.filter(r => r.fresh === 'fresh').length;
  $('cntJJ').textContent = rs.filter(r => r.shapes.includes('金三角')).length;
  $('cntJS').textContent = rs.filter(r => r.shapes.includes('金山谷')).length;
  $('cntYS').textContent = rs.filter(r => r.shapes.includes('银山谷')).length;
}

document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.filter = btn.dataset.filter;
    renderResults();
  });
});

function filteredResults() {
  const f = state.filter;
  if (f === 'all') return state.results;
  if (f === 'fresh') return state.results.filter(r => r.fresh === 'fresh');
  return state.results.filter(r => r.shapes.includes(f));
}

function renderResults() {
  const box = $('results');
  const rs = filteredResults();
  if (!state.results.length) {
    box.innerHTML = '';
    $('emptyState').classList.remove('hidden');
    return;
  }
  $('emptyState').classList.add('hidden');
  if (!rs.length) {
    box.innerHTML = `<div class="empty"><p>该分类下暂无股票</p></div>`;
    return;
  }
  box.innerHTML = rs.map((r, i) => {
    const shapeBadges = r.shapes.map(s => {
      const cls = s === '金三角' ? 'jj' : s === '金山谷' ? 'js' : 'ys';
      return `<span class="badge ${cls}">${s}</span>`;
    }).join('');
    const freshBadge = `<span class="badge ${r.fresh}">${r.fresh_label}${r.freshest_age !== undefined && r.freshest_age !== null ? ' ' + r.freshest_age + '日' : ''}</span>`;
    return `
      <div class="card ${r.fresh === 'fresh' ? 'fresh' : ''}" data-idx="${state.results.indexOf(r)}" onclick="openDetail(${state.results.indexOf(r)})">
        <div class="card-row1">
          <span class="card-name">${esc(r.name)}</span>
          <span class="card-sym">${r.symbol}</span>
          <span class="card-score">${r.score}</span>
        </div>
        <div class="card-row2">${shapeBadges}${freshBadge}</div>
        <div class="card-row3">
          <span>收盘 <b>${r.close}</b></span>
          <span>涨跌 <b class="${pnlClass(r.chg_pct)}">${fmtPct(r.chg_pct)}</b></span>
          <span>距20成本线 <b class="${pnlClass(r.dist_ma20_pct)}">${fmtPct(r.dist_ma20_pct)}</b></span>
          <span>60日位置 <b>${r.pos_60d ?? '—'}%</b></span>
          <span>距高点 <b class="${pnlClass(r.drawdown_from_high)}">${fmtPct(r.drawdown_from_high)}</b></span>
        </div>
      </div>`;
  }).join('');
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- 详情 ---------------- */
async function openDetail(idx) {
  const r = state.results[idx];
  if (!r) return;
  $('sheetMask').classList.remove('hidden');
  $('sheetBody').innerHTML = `<div style="text-align:center;color:#8b98a8;padding:30px 0">加载中…</div>`;

  let detail = null;
  try {
    const j = await api('api/stock?symbol=' + encodeURIComponent(r.symbol));
    detail = j.data;
  } catch (e) { /* 用列表数据兜底 */ }
  renderSheet(r, detail);
}

function renderSheet(r, detail) {
  const d = detail || r;
  const shapes = (d.shapes || r.shapes || []).map(s => {
    const cls = s === '金三角' ? 'jj' : s === '金山谷' ? 'js' : 'ys';
    return `<span class="badge ${cls}">${s}</span>`;
  }).join('');

  let shapeDetail = '';
  if (d.jinsanjiao) shapeDetail += `<div class="detail-text" style="margin-bottom:8px"><b style="color:#ecc45a">金三角</b>：${esc(d.jinsanjiao.detail)}</div>`;
  if (d.jinshan) shapeDetail += `<div class="detail-text" style="margin-bottom:8px"><b style="color:#6cb0ff">金山谷</b>：${esc(d.jinshan.detail)}</div>`;
  if (d.yinshan) shapeDetail += `<div class="detail-text" style="margin-bottom:8px"><b style="color:#b39dff">银山谷</b>：${esc(d.yinshan.detail)}</div>`;

  const exits = (d.exits || []);
  const exitHtml = exits.length
    ? exits.map(e => `<div class="exit-item ${e.level}"><span class="tag">${e.level === 'exit' ? '离场' : e.level === 'warn' ? '警告' : '提示'}</span><span>${esc(e.text)}</span></div>`).join('')
    : `<div class="exit-item info"><span class="tag">持有</span><span>未触发离场信号，可继续持有</span></div>`;

  const chart = d.dates && d.dates.length ? `<canvas id="kchart" height="200"></canvas>
    <div class="legend">
      <span><i style="background:#8b98a8"></i>收盘</span>
      <span><i style="background:#e0b642"></i>CYC5</span>
      <span><i style="background:#4b9fff"></i>CYC10</span>
      <span><i style="background:#a078ff"></i>CYC20</span>
    </div>` : '';

  $('sheetBody').innerHTML = `
    <div class="sheet-head">
      <h2>${esc(d.name || r.name)}</h2>
      <span class="card-sym">${d.symbol || r.symbol}</span>
      <button class="sheet-close" onclick="closeSheet()">✕</button>
    </div>
    <div class="card-row2" style="margin-bottom:10px">${shapes}<span class="badge ${d.fresh || 'old'}">${d.fresh_label || ''}</span></div>

    <div class="kv">
      <div><div class="k">收盘价</div><div class="v ${pnlClass(d.chg_pct)}">${d.close ?? '—'}</div></div>
      <div><div class="k">当日涨跌</div><div class="v ${pnlClass(d.chg_pct)}">${fmtPct(d.chg_pct)}</div></div>
      <div><div class="k">CYC5（5日成本）</div><div class="v">${d.cyc5 ?? d.ma5 ?? '—'}</div></div>
      <div><div class="k">CYC20（20日成本）</div><div class="v">${d.cyc20 ?? d.ma20 ?? '—'}</div></div>
      <div><div class="k">距 20 日成本线</div><div class="v ${pnlClass(d.dist_ma20_pct)}">${fmtPct(d.dist_ma20_pct)}</div></div>
      <div><div class="k">60 日位置</div><div class="v">${d.pos_60d ?? '—'}%</div></div>
      <div><div class="k">距 60 日高点</div><div class="v ${pnlClass(d.drawdown_from_high)}">${fmtPct(d.drawdown_from_high)}</div></div>
      <div><div class="k">综合评分</div><div class="v" style="color:#e0b642">${d.score ?? '—'}</div></div>
    </div>

    <div class="section-title">K 线与成本均线（近 60 日）</div>
    ${chart}

    <div class="section-title">形态依据</div>
    ${shapeDetail || '<div class="detail-text">—</div>'}

    ${(d.reasons && d.reasons.length) ? `<div class="section-title">评分因子</div><div class="reason-chips">${d.reasons.map(x => `<span class="reason-chip">${esc(x)}</span>`).join('')}</div>` : ''}

    <div class="section-title">当前离场信号</div>
    ${exitHtml}

    <div style="height:10px"></div>
  `;

  if (d.dates && d.dates.length) drawChart(d);
}

function drawChart(d) {
  const cv = $('kchart');
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = cv.clientWidth || 340;
  const cssH = 200;
  cv.width = cssW * dpr;
  cv.height = cssH * dpr;
  cv.style.height = cssH + 'px';
  const ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);

  const padL = 6, padR = 6, padT = 10, padB = 16;
  const W = cssW - padL - padR, H = cssH - padT - padB;

  const closes = d.bars.map(b => b[1]);
  const series = {
    close: closes,
    ma5: d.cyc5_series || d.ma5_series,
    ma10: d.cyc10_series || d.ma10_series,
    ma20: d.cyc20_series || d.ma20_series,
  };
  let all = closes.slice();
  ['ma5', 'ma10', 'ma20'].forEach(k => {
    (series[k] || []).forEach(v => { if (v !== null && v !== undefined) all.push(v); });
  });
  const min = Math.min(...all), max = Math.max(...all);
  const rng = (max - min) || 1;
  const n = closes.length;

  const X = i => padL + (n <= 1 ? 0 : (i / (n - 1)) * W);
  const Y = v => padT + H - ((v - min) / rng) * H;

  // 背景网格
  ctx.strokeStyle = '#232a35'; ctx.lineWidth = 1;
  for (let k = 0; k <= 4; k++) {
    const y = padT + (H / 4) * k;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + W, y); ctx.stroke();
  }

  const drawLine = (arr, color, width) => {
    if (!arr || !arr.length) return;
    ctx.beginPath();
    ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    let started = false;
    arr.forEach((v, i) => {
      if (v === null || v === undefined) { started = false; return; }
      const x = X(i), y = Y(v);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  // 收盘价填充
  ctx.beginPath();
  ctx.moveTo(X(0), Y(closes[0]));
  for (let i = 1; i < n; i++) ctx.lineTo(X(i), Y(closes[i]));
  ctx.lineTo(X(n - 1), padT + H);
  ctx.lineTo(X(0), padT + H);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, padT, 0, padT + H);
  grad.addColorStop(0, 'rgba(139,152,168,.18)');
  grad.addColorStop(1, 'rgba(139,152,168,0)');
  ctx.fillStyle = grad; ctx.fill();

  drawLine(series.close, '#8b98a8', 1.6);
  drawLine(series.ma5, '#e0b642', 1.3);
  drawLine(series.ma10, '#4b9fff', 1.3);
  drawLine(series.ma20, '#a078ff', 1.3);

  // 首尾日期
  ctx.fillStyle = '#6b7684'; ctx.font = '10px system-ui';
  ctx.textBaseline = 'top';
  const first = d.dates[0].slice(5), last = d.dates[d.dates.length - 1].slice(5);
  ctx.textAlign = 'left'; ctx.fillText(first, padL, padT + H + 4);
  ctx.textAlign = 'right'; ctx.fillText(last, padL + W, padT + H + 4);
}

function closeSheet(e) {
  if (e && e.target !== $('sheetMask') && e.type === 'click' && e.target.closest('.sheet')) return;
  $('sheetMask').classList.add('hidden');
}

/* ---------------- 导出 ---------------- */
function exportData(type, format) {
  let url = `api/export?type=${type}&format=${format}`;
  if (type === 'scan' && state.jobId) url += '&job=' + encodeURIComponent(state.jobId);
  // 用隐藏 a 标签触发下载，手机浏览器兼容性最好
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setStatus(`正在导出 ${format.toUpperCase()}…`, 'on');
}

/* ---------------- 自选股 / 持仓 ---------------- */
async function loadWatchlist() {
  try {
    const j = await api('api/watchlist');
    renderWatchlist(j);
  } catch (e) {
    $('watchList').innerHTML = `<p class="hint" style="color:#ef4444">加载失败：${esc(e.message)}</p>`;
  }
}

async function addWatch() {
  const sym = $('watchSymbol').value.trim();
  const cost = $('watchCost').value.trim();
  const shares = $('watchShares').value.trim();
  if (!sym) { setStatus('请输入股票代码', 'err'); return; }
  try {
    await api('api/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add', symbol: sym, cost: cost || null, shares: shares || null }),
    });
    $('watchSymbol').value = '';
    $('watchCost').value = '';
    $('watchShares').value = '';
    setStatus('已添加', 'on');
    await loadWatchlist();
  } catch (e) {
    setStatus('添加失败：' + e.message, 'err');
  }
}

async function removeWatch(sym, ev) {
  if (ev) ev.stopPropagation();
  try {
    await api('api/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove', symbol: sym }),
    });
    await loadWatchlist();
  } catch (e) {
    setStatus('删除失败：' + e.message, 'err');
  }
}

async function refreshWatch() {
  $('watchList').innerHTML = `<p class="hint">刷新中…</p>`;
  await loadWatchlist();
  setStatus('自选股已刷新', 'on');
}

function renderWatchlist(data) {
  const items = data.items || [];
  const sm = data.summary || {};

  if (!items.length) {
    $('watchSummary').innerHTML = '还没有添加股票。填入代码（和成本价）后点「添加」。';
    $('watchList').innerHTML = '';
    return;
  }
  $('watchSummary').innerHTML =
    `共 <b>${sm.count}</b> 只 · <span class="s-exit">${sm.exit || 0} 只建议离场</span> · ` +
    `<span class="s-warn">${sm.warn || 0} 只注意</span> · <span class="s-hold">${sm.hold || 0} 只可持有</span>`;

  $('watchList').innerHTML = items.map(it => {
    const err = it.error ? `<div class="watch-row2" style="color:#ef4444">${esc(it.error)}</div>` : '';
    const sigs = (it.exits || []).map(e =>
      `<div class="exit-item ${e.level}"><span class="tag">${e.level === 'exit' ? '离场' : e.level === 'warn' ? '警告' : '提示'}</span><span>${esc(e.text)}</span></div>`
    ).join('');
    const pnl = it.pnl_pct;
    const pnlHtml = pnl !== null && pnl !== undefined
      ? `<span>盈亏 <b class="${pnlClass(pnl)}">${fmtPct(pnl)}</b></span>` : '';
    const costHtml = it.cost ? `<span>成本 <b>${it.cost}</b></span>` : '';
    const mvHtml = it.market_value ? `<span>市值 <b>${it.market_value}</b></span>` : '';
    return `
      <div class="watch-item ${it.status || ''}">
        <div class="watch-row1">
          <span class="watch-name">${esc(it.name)}</span>
          <span class="watch-sym">${it.symbol}</span>
          <span class="watch-status ${it.status}">${esc(it.status_text || '')}</span>
          <button class="watch-del" onclick="removeWatch('${it.symbol}', event)" title="删除">✕</button>
        </div>
        ${err}
        ${it.error ? '' : `
        <div class="watch-row2">
          <span>现价 <b class="${pnlClass(it.chg_pct)}">${it.close}</b></span>
          ${costHtml}${pnlHtml}${mvHtml}
          <span>距20成本线 <b>${fmtPct(it.dist_ma20_pct)}</b></span>
        </div>`}
        ${sigs ? `<div class="watch-sig">${sigs}</div>` : ''}
      </div>`;
  }).join('');
}

/* ---------------- 初始化 ---------------- */
(async function init() {
  await refreshStatus();
  await loadWatchlist();

  // 页面刷新后若已有结果，直接展示最近一次完成的任务
  try {
    const j = await api('api/job');
    if (j.job && j.job.state === 'done' && j.job.count > 0) {
      state.jobId = j.job.id;
      await loadResults();
      $('scanBtnText').textContent = '重新扫描';
      setStatus(`上次扫描命中 ${j.job.count} 只`, 'on');
    }
  } catch (e) { /* 无历史任务 */ }

  // 回车即添加
  ['watchCost', 'watchShares', 'watchSymbol'].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener('keydown', e => { if (e.key === 'Enter') addWatch(); });
  });

  // 每 30 秒刷新缓存信息
  setInterval(refreshStatus, 30000);
})();
