window.__ModuleLoader__.load({id:`@deepseek-ai/dsh-quant-panel`,factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});let react=require(`react`);

/* ===== 引擎（浏览器版） ===== */
/**
 * 谷形选股 — 浏览器版引擎（client-only）
 * 数据源：腾讯（K线/批量行情，均带 CORS）+ 新浪（股票列表，带 CORS）
 * 计算逻辑与 node 版完全一致：CYC 成本均线 + 金山谷/银山谷/金三角 + 离场信号
 */

// ---------------------------------------------------------------- 基础指标
function sma(values, n) {
  const out = new Array(values.length).fill(null)
  if (values.length < n) return out
  let s = 0
  for (let i = 0; i < n; i++) s += values[i]
  out[n - 1] = s / n
  for (let i = n; i < values.length; i++) {
    s += values[i] - values[i - n]
    out[i] = s / n
  }
  return out
}

/** 成本均线 CYC(n)：n 日成交量加权平均价 */
function cyc(bars, n) {
  const out = new Array(bars.length).fill(null)
  if (bars.length < n) return out
  let pv = 0, vol = 0
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const typ = (b.high + b.low + b.close) / 3
    pv += typ * b.volume
    vol += b.volume
    if (i >= n) {
      const o = bars[i - n]
      const typOld = (o.high + o.low + o.close) / 3
      pv -= typOld * o.volume
      vol -= o.volume
    }
    if (i >= n - 1 && vol > 0) out[i] = pv / vol
  }
  return out
}

function maOrCyc(bars, n, mode) {
  return mode === 'ma' ? sma(bars.map((b) => b.close), n) : cyc(bars, n)
}

function ema(values, n) {
  const out = new Array(values.length).fill(null)
  if (!values.length) return out
  const k = 2 / (n + 1)
  let prev = values[0]
  out[0] = prev
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k)
    out[i] = prev
  }
  return out
}

function macd(closes, fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow)
  const dif = closes.map((_, i) => (ef[i] == null || es[i] == null ? null : ef[i] - es[i]))
  const dea = ema(dif.map((d) => d ?? 0), signal)
  return { dif, dea }
}

const crossUp = (f, s, i) => i >= 1 && f[i - 1] != null && s[i - 1] != null && f[i] != null && s[i] != null && f[i - 1] <= s[i - 1] && f[i] > s[i]
const crossDown = (f, s, i) => i >= 1 && f[i - 1] != null && s[i - 1] != null && f[i] != null && s[i] != null && f[i - 1] >= s[i - 1] && f[i] < s[i]
const pct = (a, b) => (b ? ((a - b) / b) * 100 : 0)
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100)

// ---------------------------------------------------------------- 形态
function findJinshan(bars, opt) {
  const { window = 10, gapMax = 40, maTol = 0.3, priceTol = 1.5, mode = 'cyc' } = opt || {}
  if (bars.length < 45) return null
  const closes = bars.map((b) => b.close)
  const ma5 = maOrCyc(bars, 5, mode), ma20 = maOrCyc(bars, 20, mode)
  const crosses = []
  for (let i = 1; i < bars.length; i++) if (crossUp(ma5, ma20, i)) crosses.push(i)
  if (!crosses.length) return null
  for (let k = crosses.length - 1; k > 0; k--) {
    const i2 = crosses[k]
    if (i2 < bars.length - window) break
    for (let j = k - 1; j >= 0; j--) {
      const i1 = crosses[j]
      if (i2 - i1 > gapMax) break
      if (i2 - i1 < 3) continue
      let ok = true, retestLow = null
      for (let t = i1 + 1; t < i2; t++) {
        if (ma5[t] == null || ma20[t] == null) continue
        if (ma5[t] < ma20[t] * (1 - maTol / 100)) { ok = false; break }
        if (closes[t] < ma20[t] * (1 - priceTol / 100)) { ok = false; break }
        if (retestLow == null || closes[t] < retestLow) retestLow = closes[t]
      }
      if (!ok || retestLow == null) continue
      if (closes[closes.length - 1] < ma20[ma20.length - 1]) continue
      const L = mode === 'cyc' ? 'CYC' : 'MA'
      return {
        age: bars.length - 1 - i2,
        cross1Date: bars[i1].date, cross2Date: bars[i2].date,
        detail: `${L}5 于 ${bars[i1].date} 上穿 ${L}20，回踩最低 ${retestLow.toFixed(2)} 未破${mode === 'cyc' ? '20日成本线' : '20日均线'}，${bars[i2].date} 二次金叉`,
      }
    }
  }
  return null
}

function findYinshan(bars, opt) {
  const { window = 10, gapMax = 20, holdTol = 0.15, mode = 'cyc' } = opt || {}
  if (bars.length < 45) return null
  const ma5 = maOrCyc(bars, 5, mode), ma10 = maOrCyc(bars, 10, mode), ma20 = maOrCyc(bars, 20, mode)
  const up510 = [], up1020 = []
  for (let i = 1; i < bars.length; i++) {
    if (crossUp(ma5, ma10, i)) up510.push(i)
    if (crossUp(ma10, ma20, i)) up1020.push(i)
  }
  if (!up510.length || !up1020.length) return null
  const last = bars.length - 1
  for (const b of up1020) {
    if (b < bars.length - window) continue
    for (const a of up510) {
      if (a >= b || b - a > gapMax) continue
      let broken = false
      for (let t = a + 1; t < b; t++) if (ma5[t] != null && ma10[t] != null && ma5[t] < ma10[t]) { broken = true; break }
      if (broken) continue
      for (let t = b + 1; t < bars.length; t++) {
        if (ma5[t] != null && ma10[t] != null && ma5[t] < ma10[t] * (1 - holdTol / 100)) { broken = true; break }
      }
      if (broken) continue
      if (!(ma5[last] > ma10[last] && ma10[last] > ma20[last])) continue
      const L = mode === 'cyc' ? 'CYC' : 'MA'
      return {
        age: bars.length - 1 - b,
        detail: `${bars[a].date} ${L}5 上穿 ${L}10，${bars[b].date} ${L}10 上穿 ${L}20，三角成立且未跌破`,
      }
    }
  }
  return null
}

function findJinsanjiao(bars, opt) {
  const { window = 5, clusterDays = 4, mode = 'cyc' } = opt || {}
  if (bars.length < 45) return null
  const ma5 = maOrCyc(bars, 5, mode), ma10 = maOrCyc(bars, 10, mode), ma20 = maOrCyc(bars, 20, mode)
  const up510 = [], up520 = [], up1020 = []
  for (let i = 1; i < bars.length; i++) {
    if (crossUp(ma5, ma10, i)) up510.push(i)
    if (crossUp(ma5, ma20, i)) up520.push(i)
    if (crossUp(ma10, ma20, i)) up1020.push(i)
  }
  const idxs = [...new Set([...up510, ...up520, ...up1020])].sort((a, b) => b - a)
  const last = bars.length - 1
  for (const i of idxs) {
    if (i < bars.length - window) break
    const cluster = idxs.filter((x) => Math.abs(x - i) <= clusterDays)
    if (!cluster.includes(i)) continue
    const types = new Set()
    for (const x of cluster) {
      if (up510.includes(x)) types.add('5-10')
      if (up1020.includes(x)) types.add('10-20')
      if (up520.includes(x)) types.add('5-20')
    }
    if (types.size < 2) continue
    if (!(ma5[last] > ma10[last] && ma10[last] > ma20[last])) continue
    const spread = Math.max(ma5[last], ma10[last], ma20[last]) - Math.min(ma5[last], ma10[last], ma20[last])
    if (ma20[last] && (spread / ma20[last]) * 100 > 8) continue
    const spanStart = Math.min(...cluster), spanEnd = Math.max(...cluster)
    return {
      age: bars.length - 1 - spanEnd,
      detail: `${bars[spanStart].date}~${bars[spanEnd].date} 三线密集交叉（${[...types].sort().join('/')}），当前多头排列`,
    }
  }
  return null
}

// ---------------------------------------------------------------- 离场
function exitSignals(bars, opt) {
  const { cost = null, stopLossPct = 7, volRatio = 1.5, mode = 'cyc' } = opt || {}
  const out = []
  if (bars.length < 25) return out
  const closes = bars.map((b) => b.close)
  const vols = bars.map((b) => b.volume)
  const ma5 = maOrCyc(bars, 5, mode), ma10 = maOrCyc(bars, 10, mode), ma20 = maOrCyc(bars, 20, mode)
  const { dif, dea } = macd(closes)
  const last = closes.length - 1
  const close = closes[last]
  const L = mode === 'cyc' ? '成本线' : '均线'

  if (ma5[last] != null && close < ma5[last]) {
    let days = 0, i = last
    while (i >= 0 && ma5[i] != null && closes[i] < ma5[i]) { days++; i-- }
    out.push({ level: days < 3 ? 'warn' : 'exit', text: `收盘 ${close.toFixed(2)} 跌破 5 日${L} ${ma5[last].toFixed(2)}（已连续 ${days} 日）` })
  }
  if (crossDown(ma5, ma10, last)) out.push({ level: 'exit', text: `5 日${L} ${ma5[last].toFixed(2)} 死叉 10 日${L} ${ma10[last].toFixed(2)}` })
  if (ma20[last] != null && close < ma20[last]) out.push({ level: 'exit', text: `收盘 ${close.toFixed(2)} 跌破 20 日${L} ${ma20[last].toFixed(2)}，中期趋势破位` })
  if (crossDown(dif, dea, last)) {
    const zone = dif[last] != null && dif[last] > 0 ? '零轴上方' : '零轴下方'
    out.push({ level: 'warn', text: `MACD ${zone}死叉，动能转弱` })
  }
  const v5 = vols.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, vols.length)
  const chg = closes.length >= 2 ? pct(closes[last], closes[last - 1]) : 0
  if (v5 && vols[last] > v5 * volRatio && chg < -3) out.push({ level: 'exit', text: `放量大跌 ${chg.toFixed(1)}%，量能为 5 日均量 ${(vols[last] / v5).toFixed(1)} 倍` })
  if (cost) {
    const pl = pct(close, cost)
    if (pl <= -stopLossPct) out.push({ level: 'exit', text: `已亏损 ${pl.toFixed(1)}%，触及 -${stopLossPct}% 止损线` })
    else if (pl > 0 && ma5[last] != null && close < ma5[last]) out.push({ level: 'info', text: `仍盈利 ${pl.toFixed(1)}%，但已跌破 5 日线，可考虑减仓锁盈` })
  }
  return out
}

// ---------------------------------------------------------------- 综合
function analyze(bars, opt) {
  const { cost = null, maxDistMa20 = 12, maxPos60d = 70, mode = 'cyc' } = opt || {}
  if (!bars || bars.length < 45) return null
  const closes = bars.map((b) => b.close)
  const last = bars.length - 1

  const seg = bars.length >= 60 ? bars.slice(-60) : bars
  const hi60 = Math.max(...seg.map((b) => b.close))
  const lo60 = Math.min(...seg.map((b) => b.close))
  const pos60 = hi60 > lo60 ? ((closes[last] - lo60) / (hi60 - lo60)) * 100 : 50
  if (maxPos60d && maxPos60d > 0 && maxPos60d < 100 && pos60 > maxPos60d) return null

  const ma5 = maOrCyc(bars, 5, mode), ma10 = maOrCyc(bars, 10, mode), ma20 = maOrCyc(bars, 20, mode)
  const { dif, dea } = macd(closes)
  if (ma20[last] == null || closes[last] < ma20[last]) return null
  const dist = pct(closes[last], ma20[last])
  if (dist > maxDistMa20) return null

  const js = findJinshan(bars, { mode })
  const ys = findYinshan(bars, { mode })
  const jj = findJinsanjiao(bars, { mode })
  if (!js && !ys && !jj) return null

  const shapes = [], ages = []
  if (jj) { shapes.push('金三角'); ages.push(jj.age) }
  if (js) { shapes.push('金山谷'); ages.push(js.age) }
  if (ys) { shapes.push('银山谷'); ages.push(ys.age) }
  const age = Math.min(...ages)
  const fresh = age <= 3 ? 'fresh' : age <= 7 ? 'valid' : 'old'
  const freshLabel = age <= 3 ? '刚形成' : age <= 7 ? '形成中' : '已老化'

  let score = 45
  const reasons = []
  if (jj) { score += 22 - Math.min(jj.age, 8) * 2; reasons.push(`金三角（${jj.age}日前）`) }
  if (js) { score += 18 - Math.min(js.age, 10) * 1.5; reasons.push(`金山谷（${js.age}日前二次金叉）`) }
  if (ys) { score += 13 - Math.min(ys.age, 10) * 1.2; reasons.push(`银山谷（${ys.age}日前）`) }
  if (ma5[last] > ma10[last] && ma10[last] > ma20[last]) { score += 6; reasons.push('多头排列') }
  const above5 = closes[last] >= ma5[last]
  const L = mode === 'cyc' ? '成本线' : '均线'
  if (above5) score += 5
  else { score -= 10; reasons.push(`已跌破5日${L}`) }
  if (bars.length > 5 && ma20[last - 5] != null && ma20[last] > ma20[last - 5]) { score += 5; reasons.push(`20日${L}上行`) }
  if (dif[last] != null && dea[last] != null && dif[last] > dea[last]) { score += 4; if (dif[last] > 0) score += 3 }
  else { score -= 4; reasons.push('MACD空头') }
  if (dist <= 4) { score += 5; reasons.push(`贴近20日${L}`) }
  else if (dist > 8) { score -= 6; reasons.push(`偏离20日${L}${dist.toFixed(1)}%`) }
  score = Math.max(0, Math.min(100, score))

  return {
    score: Math.round(score * 10) / 10,
    shapes, freshestAge: age, fresh, freshLabel, mode,
    jinshan: js, yinshan: ys, jinsanjiao: jj,
    aboveMa5: above5,
    close: r2(closes[last]),
    cyc5: r2(ma5[last]), cyc10: r2(ma10[last]), cyc20: r2(ma20[last]),
    distMa20Pct: r2(dist),
    pos60: Math.round(pos60 * 10) / 10,
    drawdownFromHigh: Math.round(pct(closes[last], hi60) * 10) / 10,
    reasons,
    exits: exitSignals(bars, { cost, mode }),
    lastDate: bars[last].date,
    chgPct: bars.length >= 2 ? r2(pct(closes[last], closes[last - 1])) : 0,
  }
}

// ---------------------------------------------------------------- 数据层（浏览器，全部 CORS）

// ---------------------------------------------------------------- JSONP（绕过 CORS）
let __cbSeq = 0
function jsonp(url, timeoutMs) {
  const to = timeoutMs || 15000
  return new Promise(function (resolve, reject) {
    const cb = '__qc' + (++__cbSeq) + '_' + Math.random().toString(36).slice(2, 8)
    let done = false
    const script = document.createElement('script')
    const timer = setTimeout(function () {
      if (done) return
      done = true
      cleanup()
      reject(new Error('timeout'))
    }, to)
    function cleanup() {
      clearTimeout(timer)
      try { delete window[cb] } catch (e) { window[cb] = undefined }
      if (script.parentNode) script.parentNode.removeChild(script)
    }
    window[cb] = function (data) {
      if (done) return
      done = true
      cleanup()
      resolve(data)
    }
    script.onerror = function () {
      if (done) return
      done = true
      cleanup()
      reject(new Error('jsonp error'))
    }
    script.src = url.replace('__CB__', cb)
    document.head.appendChild(script)
  })
}


function adjustDividends(bars, threshold) {
  const th = threshold == null ? 0.22 : threshold
  const out = bars.map((b) => ({ ...b }))
  for (let i = out.length - 1; i > 0; i--) {
    const prev = out[i - 1].close, cur = out[i].close
    if (prev <= 0 || cur <= 0) continue
    const ratio = cur / prev
    if (ratio < 1 - th) {
      for (let j = 0; j < i; j++) {
        out[j].open *= ratio; out[j].close *= ratio
        out[j].high *= ratio; out[j].low *= ratio
      }
    }
  }
  return out
}

/** 腾讯 K 线（CORS *，可并行） */
async function fetchKline(symbol, n) {
  const url = 'https://quotes.sina.cn/cn/api/jsonp_v2.php/__CB__/CN_MarketDataService.getKLineData'
    + '?symbol=' + symbol + '&scale=240&ma=no&datalen=' + (n || 90)
  const arr = await jsonp(url, 20000)
  if (!Array.isArray(arr)) throw new Error('bad kline data')
  const bars = []
  for (const it of arr) {
    const o = parseFloat(it.open), c = parseFloat(it.close)
    const h = parseFloat(it.high), l = parseFloat(it.low), v = parseFloat(it.volume)
    if (!isFinite(o) || !isFinite(c)) continue
    bars.push({ date: it.day, open: o, close: c, high: h, low: l, volume: v })
  }
  bars.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0 })
  return bars.length >= 30 ? adjustDividends(bars) : bars
}

/** 新浪股票列表（CORS *） */
async function fetchStockList() {
  const all = []
  for (let page = 1; page <= 70; page++) {
    const url = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/jsonp_v2.php/__CB__/Market_Center.getHQNodeData'
      + '?page=' + page + '&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=page'
    let rows
    try {
      rows = await jsonp(url, 20000)
    } catch (e) {
      if (page === 1) throw e
      break
    }
    if (!Array.isArray(rows) || !rows.length) break
    for (const x of rows) if (x.name) x.name = String(x.name).replace(/\s+/g, '')
    all.push.apply(all, rows)
    if (rows.length < 100) break
  }
  return all
}

function num(v, d) {
  const x = parseFloat(v)
  return isFinite(x) ? x : (d || 0)
}

function filterUniverse(rows, cfg) {
  const c = cfg || {}
  const excludeSt = c.excludeSt !== false, excludeStar = c.excludeStar !== false, excludeBse = c.excludeBse !== false
  const minAmount = c.minAmount != null ? c.minAmount : 2e8
  const minCap = c.minCap != null ? c.minCap : 8e5
  const minPrice = c.minPrice != null ? c.minPrice : 3
  const out = []
  for (const r of rows) {
    const sym = r.symbol || ''
    if (!sym) continue
    const name = (r.name || '').toUpperCase()
    if (excludeSt && (name.includes('ST') || name.includes('退') || name.includes('*'))) continue
    if (excludeStar && sym.startsWith('sh68')) continue
    if (excludeBse && sym.startsWith('bj')) continue
    if (num(r.volume) <= 0) continue
    if (num(r.amount) < minAmount) continue
    if (num(r.mktcap) < minCap) continue
    if (num(r.trade) < minPrice) continue
    out.push(r)
  }
  return out
}

function normalizeSymbol(text) {
  let t = String(text || '').trim().toLowerCase().replace(/[.\s]/g, '')
  if (/^(sh|sz|bj)/.test(t)) return t
  if (!/^\d{6}$/.test(t)) return null
  if (/^(60|68|51|58|11|90)/.test(t)) return 'sh' + t
  if (/^(00|30|12|15|16|18|20|39)/.test(t)) return 'sz' + t
  if (/^(43|83|87|92)/.test(t)) return 'bj' + t
  return 'sh' + t
}

/** 并发拉 K 线（浏览器 fetch） */
async function scanKlines(symbols, opt) {
  const o = opt || {}
  const n = o.n || 90
  const workers = o.workers || 6
  const onProgress = o.onProgress
  const out = new Map()
  const queue = symbols.slice()
  let done = 0
  const total = queue.length

  async function worker() {
    while (queue.length) {
      const s = queue.shift()
      try {
        const bars = await fetchKline(s, n)
        if (bars && bars.length) out.set(s, bars)
      } catch (e) { /* 单只失败跳过 */ }
      done++
      if (onProgress && (done % 10 === 0 || done === total)) onProgress({ done: out.size, total })
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, total)) }, worker))
  return out
}

function buildHighlights(results) {
  if (!results.length) return []
  const notes = []
  const fp = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%')

  const deepest = [...results].sort((a, b) => (a.pos60 == null ? 100 : a.pos60) - (b.pos60 == null ? 100 : b.pos60)).slice(0, 4)
  if (deepest.length) {
    notes.push('位置最深（最接近真谷底）：' + deepest.map((h) =>
      `${h.name}(位置${h.pos60}%，距高点${fp(h.drawdownFromHigh)})`).join('；'))
  }
  const closest = [...results].sort((a, b) => Math.abs(a.distMa20Pct == null ? 99 : a.distMa20Pct) - Math.abs(b.distMa20Pct == null ? 99 : b.distMa20Pct)).slice(0, 4)
  if (closest.length) {
    notes.push('回踩最到位（距20日成本线最近）：' + closest.map((h) => `${h.name}(${fp(h.distMa20Pct)})`).join('；'))
  }
  const double = results.filter((h) => (h.shapes || []).length >= 2 && h.fresh === 'fresh' && (h.freshestAge == null ? 99 : h.freshestAge) <= 1)
  if (double.length) {
    notes.push('当天双重形态确认：' + double.slice(0, 6).map((h) => `${h.name}(${h.shapes.join('+')}, 评分${h.score})`).join('；'))
  }
  const risky = results.filter((h) => (h.score || 0) >= 85 && (h.pos60 || 0) > 60)
  if (risky.length) {
    notes.push('提醒：评分高但60日位置偏高，追高需谨慎：' + risky.slice(0, 5).map((h) => `${h.name}(位置${h.pos60}%)`).join('；'))
  }
  return notes
}


/* ===== 样式 ===== */
var COLORS = {
  bg: '#0d1014', card: '#161b23', card2: '#1c222c', line: '#262e3a',
  text: '#e6edf3', dim: '#8b98a8', gold: '#e0b642',
  up: '#ef4444', down: '#22c55e', warn: '#f59e0b', bad: '#ef4444',
}

var S = {
  btn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: '32px', height: '32px', borderRadius: '8px', border: 'none',
    cursor: 'pointer', fontSize: '15px', fontWeight: 800, lineHeight: 1,
    background: 'linear-gradient(145deg, #e0b642, #9a7620)', color: '#14100a',
    boxShadow: '0 2px 8px rgba(224,182,66,.35)', fontFamily: 'inherit',
  },
  mask: {
    position: 'fixed', inset: 0, zIndex: 99999, background: COLORS.bg,
    display: 'flex', flexDirection: 'column',
  },
  bar: {
    display: 'flex', alignItems: 'center', gap: '10px', flex: 'none',
    padding: '10px 14px', background: COLORS.card,
    borderBottom: '1px solid ' + COLORS.line,
    paddingTop: 'calc(10px + env(safe-area-inset-top))',
  },
  title: { fontSize: '15px', fontWeight: 700, color: COLORS.text, fontFamily: 'inherit' },
  close: {
    width: '32px', height: '32px', borderRadius: '8px',
    border: '1px solid ' + COLORS.line, background: COLORS.card2,
    color: COLORS.dim, fontSize: '16px', cursor: 'pointer', fontFamily: 'inherit',
  },
  body: { flex: 1, overflowY: 'auto', padding: '12px 14px 30px' },
  row: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px' },
  label: { fontSize: '12px', color: COLORS.dim, display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 },
  select: {
    background: COLORS.card2, color: COLORS.text, border: '1px solid ' + COLORS.line,
    borderRadius: '8px', padding: '8px 10px', fontSize: '13px', fontFamily: 'inherit', outline: 'none',
  },
  scanBtn: {
    width: '100%', padding: '13px', borderRadius: '11px', border: 'none',
    background: 'linear-gradient(135deg, #ecc45a, #d3a12e)', color: '#14100a',
    fontSize: '15px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', marginBottom: '12px',
  },
  card: {
    background: COLORS.card, border: '1px solid ' + COLORS.line,
    borderRadius: '12px', padding: '12px 13px', marginBottom: '9px',
  },
  name: { fontSize: '15px', fontWeight: 700, color: COLORS.text },
  sym: { fontSize: '11px', color: COLORS.dim, marginLeft: '6px' },
  score: { float: 'right', fontSize: '15px', fontWeight: 800, color: COLORS.gold },
  badge: {
    display: 'inline-block', fontSize: '11px', padding: '2px 7px', borderRadius: '6px',
    background: '#232a35', color: '#a8b5c4', marginRight: '5px', marginTop: '6px',
  },
  meta: { fontSize: '12px', color: COLORS.dim, marginTop: '7px', lineHeight: 1.7 },
  msg: { fontSize: '12px', color: COLORS.dim, marginBottom: '10px', minHeight: '18px' },
  prog: {
    height: '5px', background: '#232a35', borderRadius: '3px',
    overflow: 'hidden', marginBottom: '10px',
  },
  progFill: { height: '100%', background: 'linear-gradient(90deg,#d3a12e,#f0cf6d)', transition: 'width .3s' },
}

/* ===== 组件 ===== */

var COL = COLORS

function fmtPct(v) {
  if (v == null) return '—'
  return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%'
}
function cls(v) {
  if (v == null) return ''
  return v > 0 ? 'up' : (v < 0 ? 'down' : '')
}

function QuantPanel() {
  var st = react.useState, ef = react.useEffect
  var openS = st(false), open = openS[0], setOpen = openS[1]
  var scanS = st(false), scanning = scanS[0], setScanning = scanS[1]
  var progS = st({ done: 0, total: 0 }), prog = progS[0], setProg = progS[1]
  var resS = st([]), results = resS[0], setResults = resS[1]
  var msgS = st(''), msg = msgS[0], setMsg = msgS[1]
  var posS = st(70), maxPos = posS[0], setMaxPos = posS[1]
  var distS = st(12), maxDist = distS[0], setMaxDist = distS[1]
  var limS = st(0), limit = limS[0], setLimit = limS[1]
  var expS = st(-1), expanded = expS[0], setExpanded = expS[1]

  function doScan() {
    if (scanning) return
    setScanning(true); setResults([]); setMsg('拉取股票列表…'); setProg({ done: 0, total: 0 })
    fetchStockList().then(function (rows) {
      if (!rows || !rows.length) throw new Error('股票列表拉取失败（新浪接口不可用）')
      setMsg('预筛候选池…')
      var uni = filterUniverse(rows, {
        excludeSt: true, excludeStar: true, excludeBse: true,
        minAmount: 2e8, minCap: 8e5, minPrice: 3,
      })
      if (limit > 0) uni = uni.slice(0, limit)
      if (!uni.length) throw new Error('预筛后候选池为空')
      setMsg('候选 ' + uni.length + ' 只，拉取日线…')
      setProg({ done: 0, total: uni.length })
      var nameOf = {}
      uni.forEach(function (r) { nameOf[r.symbol] = r.name })
      return scanKlines(uni.map(function (r) { return r.symbol }), {
        n: 90, workers: 12,
        onProgress: function (p) { setProg({ done: p.done, total: p.total }) },
      }).then(function (klines) {
        setMsg('形态分析…')
        var hits = []
        klines.forEach(function (bars, sym) {
          var a = analyze(bars, { maxDistMa20: maxDist, maxPos60d: maxPos, mode: 'cyc' })
          if (a) { a.symbol = sym; a.name = nameOf[sym] || sym; hits.push(a) }
        })
        hits.sort(function (a, b) { return b.score - a.score || a.freshestAge - b.freshestAge })
        setResults(hits)
        setMsg('扫描 ' + klines.size + ' 只，命中 ' + hits.length + ' 只')
      })
    }).catch(function (e) {
      setMsg('出错：' + (e && e.message ? e.message : String(e)))
    }).then(function () { setScanning(false) })
  }

  function exportCsv() {
    if (!results.length) return
    var headers = ['名称','代码','评分','形态','新鲜度','收盘','CYC5','CYC10','CYC20','距20成本线%','60日位置%','距高点%','入选理由']
    var lines = [headers.join(',')]
    results.forEach(function (r) {
      var row = [r.name, r.symbol, r.score, (r.shapes || []).join(' / '), r.freshLabel,
        r.close, r.cyc5, r.cyc10, r.cyc20, r.distMa20Pct, r.pos60, r.drawdownFromHigh,
        (r.reasons || []).join('；')]
      lines.push(row.map(function (v) {
        var s = v == null ? '' : String(v)
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
      }).join(','))
    })
    var notes = buildHighlights(results)
    if (notes.length) {
      lines.push(''); lines.push('【值得注意】')
      notes.forEach(function (n) { lines.push(n) })
      lines.push(''); lines.push('数据来自公开接口，形态筛选仅供参考，不构成投资建议。')
    }
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    var a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = '选股结果_' + String((results[0] && results[0].lastDate) || '').replace(/-/g, '') + '.csv'
    document.body.appendChild(a); a.click(); document.body.removeChild(a)
  }

  var kids = [react.createElement('button', {
    key: 'b', style: S.btn, title: '谷形选股', onClick: function () { setOpen(true) },
  }, '谷')]

  if (open) {
    var pctDone = prog.total ? Math.round(prog.done / prog.total * 100) : 0
    var body = []

    body.push(react.createElement('div', { key: 'params', style: S.row },
      react.createElement('label', { style: S.label }, '60日位置上限',
        react.createElement('select', {
          style: S.select, value: maxPos,
          onChange: function (e) { setMaxPos(Number(e.target.value)) },
        },
          [100, 80, 70, 60, 50].map(function (v) {
            return react.createElement('option', { key: v, value: v }, v >= 100 ? '不限' : v + '%')
          }))),
      react.createElement('label', { style: S.label }, '距20成本线上限',
        react.createElement('select', {
          style: S.select, value: maxDist,
          onChange: function (e) { setMaxDist(Number(e.target.value)) },
        }, [8, 12, 20].map(function (v) {
          return react.createElement('option', { key: v, value: v }, v + '%')
        }))),
      react.createElement('label', { style: S.label }, '试跑',
        react.createElement('select', {
          style: S.select, value: limit,
          onChange: function (e) { setLimit(Number(e.target.value)) },
        },
          [0, 100, 300, 600].map(function (v) {
            return react.createElement('option', { key: v, value: v }, v === 0 ? '全市场' : v + '只')
          }))),
    ))

    body.push(react.createElement('button', {
      key: 'scan', style: S.scanBtn, disabled: scanning,
      onClick: doScan,
    }, scanning ? '扫描中…' : (results.length ? '重新扫描' : '开始扫描')))

    if (prog.total) {
      body.push(react.createElement('div', { key: 'prog', style: S.prog },
        react.createElement('div', { style: Object.assign({}, S.progFill, { width: pctDone + '%' }) })))
    }

    if (msg) body.push(react.createElement('div', { key: 'msg', style: S.msg }, msg))

    if (results.length) {
      body.push(react.createElement('div', { key: 'exp', style: S.row },
        react.createElement('button', {
          style: Object.assign({}, S.scanBtn, { padding: '9px', fontSize: '13px', marginBottom: 0, background: COLORS.card2, color: COLORS.text, border: '1px solid ' + COLORS.line }),
          onClick: exportCsv,
        }, '导出 CSV（' + results.length + ' 只）')))

      results.forEach(function (r, i) {
        var badges = (r.shapes || []).map(function (s) {
          return react.createElement('span', { key: s, style: S.badge }, s)
        })
        badges.push(react.createElement('span', {
          key: 'f', style: Object.assign({}, S.badge, {
            background: r.fresh === 'fresh' ? 'rgba(239,68,68,.16)' : 'rgba(245,158,11,.14)',
            color: r.fresh === 'fresh' ? '#ff7a7a' : '#fbbf24',
          }),
        }, r.freshLabel + (r.freshestAge != null ? ' ' + r.freshestAge + '日' : '')))

        body.push(react.createElement('div', {
          key: 'c' + i, style: Object.assign({}, S.card, {
            borderLeft: r.fresh === 'fresh' ? '3px solid ' + COLORS.gold : '1px solid ' + COLORS.line,
          }),
          onClick: function () { setExpanded(expanded === i ? -1 : i) },
        },
          react.createElement('div', null,
            react.createElement('span', { style: S.name }, r.name),
            react.createElement('span', { style: S.sym }, r.symbol),
            react.createElement('span', { style: S.score }, r.score)),
          react.createElement('div', null, badges),
          react.createElement('div', { style: S.meta },
            '收盘 ' + r.close + ' · 距20成本线 ' + fmtPct(r.distMa20Pct) +
            ' · 60日位置 ' + r.pos60 + '% · 距高点 ' + fmtPct(r.drawdownFromHigh)),
          expanded === i ? react.createElement('div', { style: Object.assign({}, S.meta, { marginTop: '9px', borderTop: '1px solid ' + COLORS.line, paddingTop: '9px' }) },
            react.createElement('div', null, 'CYC5 ' + r.cyc5 + '  CYC10 ' + r.cyc10 + '  CYC20 ' + r.cyc20),
            react.createElement('div', { style: { marginTop: '6px' } }, (r.reasons || []).join(' · ')),
            r.jinsanjiao ? react.createElement('div', { style: { marginTop: '6px', color: '#ecc45a' } }, '金三角：' + r.jinsanjiao.detail) : null,
            r.jinshan ? react.createElement('div', { style: { marginTop: '4px', color: '#6cb0ff' } }, '金山谷：' + r.jinshan.detail) : null,
            r.yinshan ? react.createElement('div', { style: { marginTop: '4px', color: '#b39dff' } }, '银山谷：' + r.yinshan.detail) : null,
          ) : null))
      })
    }

    kids.push(react.createElement('div', { key: 'mask', style: S.mask },
      react.createElement('div', { style: S.bar },
        react.createElement('span', { style: S.title }, '谷形选股'),
        react.createElement('div', { style: { flex: 1 } }),
        react.createElement('button', {
          style: S.close, title: '关闭', onClick: function () { setOpen(false) },
        }, '✕')),
      react.createElement('div', { style: S.body }, body),
    ))
  }

  return react.createElement(react.Fragment, null, kids)
}

var inject = ['slots']

function apply(ctx) {
  ctx.slots.inject('sidebar.footer.action', function () {
    return ctx.slots.register({ name: 'sidebar.footer.action', id: 'quant-panel' }, QuantPanel)
  })
}

exports.apply = apply
exports.inject = inject
return module.exports}});
