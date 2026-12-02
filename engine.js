/**
 * 谷形选股引擎（Node 版）
 * 数据源：新浪财经（列表 / 日线）
 * 策略：成本均线 CYC 体系下的 金山谷 / 银山谷 / 金三角 + 离场信号
 */
import https from 'node:https'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

// ---------------------------------------------------------------- HTTP
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

function request(url, { timeout = 15000, referer, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(url) } catch (e) { return reject(e) }
    const mod = u.protocol === 'https:' ? https : http
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        'User-Agent': UA,
        Accept: '*/*',
        ...(referer ? { Referer: referer } : {}),
      },
      timeout,
      // 新浪证书链在部分环境不完整；这里只影响本插件对行情源的读取
      rejectUnauthorized: false,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        return request(new URL(res.headers.location, url).href, { timeout, referer, binary }).then(resolve, reject)
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume()
        return reject(new Error(`HTTP ${res.statusCode} ${url.slice(0, 90)}`))
      }
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve(binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8')))
      res.on('error', reject)
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', reject)
    req.end()
  })
}

// ---------------------------------------------------------------- 基础指标
export function sma(values, n) {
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
export function cyc(bars, n) {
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

export function maOrCyc(bars, n, mode = 'cyc') {
  return mode === 'ma' ? sma(bars.map((b) => b.close), n) : cyc(bars, n)
}

export function ema(values, n) {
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

export function macd(closes, fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow)
  const dif = closes.map((_, i) => (ef[i] == null || es[i] == null ? null : ef[i] - es[i]))
  const dea = ema(dif.map((d) => d ?? 0), signal)
  const hist = closes.map((_, i) => (dif[i] == null || dea[i] == null ? null : 2 * (dif[i] - dea[i])))
  return { dif, dea, hist }
}

const crossUp = (f, s, i) => i >= 1 && f[i - 1] != null && s[i - 1] != null && f[i] != null && s[i] != null && f[i - 1] <= s[i - 1] && f[i] > s[i]
const crossDown = (f, s, i) => i >= 1 && f[i - 1] != null && s[i - 1] != null && f[i] != null && s[i] != null && f[i - 1] >= s[i - 1] && f[i] < s[i]
export const pct = (a, b) => (b ? ((a - b) / b) * 100 : 0)
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100)

// ---------------------------------------------------------------- 形态识别
export function findJinshan(bars, { window = 10, gapMax = 40, maTol = 0.3, priceTol = 1.5, mode = 'cyc' } = {}) {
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
      let ok = true, retestLow = null, ma20AtLow = null
      for (let t = i1 + 1; t < i2; t++) {
        if (ma5[t] == null || ma20[t] == null) continue
        if (ma5[t] < ma20[t] * (1 - maTol / 100)) { ok = false; break }
        if (closes[t] < ma20[t] * (1 - priceTol / 100)) { ok = false; break }
        if (retestLow == null || closes[t] < retestLow) { retestLow = closes[t]; ma20AtLow = ma20[t] }
      }
      if (!ok || retestLow == null) continue
      if (closes[closes.length - 1] < ma20[ma20.length - 1]) continue
      const L = mode === 'cyc' ? 'CYC' : 'MA'
      return {
        stage: 'formed', age: bars.length - 1 - i2, mode,
        cross1Date: bars[i1].date, cross2Date: bars[i2].date,
        retestLow: r2(retestLow), ma20AtRetest: r2(ma20AtLow),
        distMa20Pct: r2(pct(closes[closes.length - 1], ma20[ma20.length - 1])),
        detail: `${L}5 于 ${bars[i1].date} 上穿 ${L}20，回踩最低 ${retestLow.toFixed(2)} 未破${mode === 'cyc' ? '20日成本线' : '20日均线'}，${bars[i2].date} 二次金叉`,
      }
    }
  }
  return null
}

export function findYinshan(bars, { window = 10, gapMax = 20, holdTol = 0.15, mode = 'cyc' } = {}) {
  if (bars.length < 45) return null
  const ma5 = maOrCyc(bars, 5, mode), ma10 = maOrCyc(bars, 10, mode), ma20 = maOrCyc(bars, 20, mode)
  const up510 = [], up1020 = []
  for (let i = 1; i < bars.length; i++) {
    if (crossUp(ma5, ma10, i)) up510.push(i)
    if (crossUp(ma10, ma20, i)) up1020.push(i)
  }
  if (!up510.length || !up1020.length) return null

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
      const L = mode === 'cyc' ? 'CYC' : 'MA'
      const last = bars.length - 1
      if (!(ma5[last] > ma10[last] && ma10[last] > ma20[last])) continue
      return {
        stage: 'formed', age: bars.length - 1 - b, mode,
        cross510Date: bars[a].date, cross1020Date: bars[b].date,
        detail: `${bars[a].date} ${L}5 上穿 ${L}10，${bars[b].date} ${L}10 上穿 ${L}20，三角成立且未跌破`,
      }
    }
  }
  return null
}

export function findJinsanjiao(bars, { window = 5, clusterDays = 4, mode = 'cyc' } = {}) {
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
    const spread = (Math.max(ma5[last], ma10[last], ma20[last]) - Math.min(ma5[last], ma10[last], ma20[last]))
    if (ma20[last] && (spread / ma20[last]) * 100 > 8) continue
    const spanStart = Math.min(...cluster), spanEnd = Math.max(...cluster)
    return {
      stage: 'formed', age: bars.length - 1 - spanEnd, mode,
      span: `${bars[spanStart].date}~${bars[spanEnd].date}`,
      types: [...types].sort(),
      detail: `${bars[spanStart].date}~${bars[spanEnd].date} 三线密集交叉（${[...types].sort().join('/')}），当前多头排列`,
    }
  }
  return null
}

// ---------------------------------------------------------------- 离场信号
export function exitSignals(bars, { cost = null, stopLossPct = 7, volRatio = 1.5, mode = 'cyc' } = {}) {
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
    out.push({
      level: days < 3 ? 'warn' : 'exit', code: 'break_ma5',
      text: `收盘 ${close.toFixed(2)} 跌破 5 日${L} ${ma5[last].toFixed(2)}（已连续 ${days} 日）`,
    })
  }
  if (crossDown(ma5, ma10, last)) {
    out.push({ level: 'exit', code: 'dead_cross_5_10', text: `5 日${L} ${ma5[last].toFixed(2)} 死叉 10 日${L} ${ma10[last].toFixed(2)}` })
  }
  if (ma20[last] != null && close < ma20[last]) {
    out.push({ level: 'exit', code: 'break_ma20', text: `收盘 ${close.toFixed(2)} 跌破 20 日${L} ${ma20[last].toFixed(2)}，中期趋势破位` })
  }
  if (crossDown(dif, dea, last)) {
    const zone = dif[last] != null && dif[last] > 0 ? '零轴上方' : '零轴下方'
    out.push({ level: 'warn', code: 'macd_dead', text: `MACD ${zone}死叉，动能转弱` })
  }
  const v5 = vols.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, vols.length)
  const chg = closes.length >= 2 ? pct(closes[last], closes[last - 1]) : 0
  if (v5 && vols[last] > v5 * volRatio && chg < -3) {
    out.push({ level: 'exit', code: 'heavy_drop', text: `放量大跌 ${chg.toFixed(1)}%，量能为 5 日均量 ${(vols[last] / v5).toFixed(1)} 倍` })
  }
  if (cost) {
    const pl = pct(close, cost)
    if (pl <= -stopLossPct) {
      out.push({ level: 'exit', code: 'stop_loss', text: `已亏损 ${pl.toFixed(1)}%，触及 -${stopLossPct}% 止损线` })
    } else if (pl > 0 && ma5[last] != null && close < ma5[last]) {
      out.push({ level: 'info', code: 'breakeven', text: `仍盈利 ${pl.toFixed(1)}%，但已跌破 5 日线，可考虑减仓锁盈` })
    }
  }
  return out
}

// ---------------------------------------------------------------- 综合评估
export function analyze(bars, { cost = null, maxDistMa20 = 12, maxPos60d = 70, mode = 'cyc' } = {}) {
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
  if (dif[last] != null && dea[last] != null && dif[last] > dea[last]) {
    score += 4; if (dif[last] > 0) score += 3
  } else { score -= 4; reasons.push('MACD空头') }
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
    high60: r2(hi60), low60: r2(lo60),
    drawdownFromHigh: Math.round(pct(closes[last], hi60) * 10) / 10,
    dif: dif[last] == null ? null : Math.round(dif[last] * 1000) / 1000,
    dea: dea[last] == null ? null : Math.round(dea[last] * 1000) / 1000,
    reasons,
    exits: exitSignals(bars, { cost, mode }),
    lastDate: bars[last].date,
    chgPct: bars.length >= 2 ? r2(pct(closes[last], closes[last - 1])) : 0,
  }
}

// ---------------------------------------------------------------- 数据层
export function adjustDividends(bars, threshold = 0.22) {
  const out = bars.map((b) => ({ ...b }))
  for (let i = out.length - 1; i > 0; i--) {
    const prev = out[i - 1].close, cur = out[i].close
    if (prev <= 0 || cur <= 0) continue
    const ratio = cur / prev
    if (ratio < 1 - threshold) {
      for (let j = 0; j < i; j++) {
        out[j].open *= ratio; out[j].close *= ratio
        out[j].high *= ratio; out[j].low *= ratio
      }
    }
  }
  return out
}

function cleanName(n) {
  return (n || '').replace(/\s+/g, '')
}

export async function fetchStockList() {
  const all = []
  for (let page = 1; page <= 70; page++) {
    const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${page}&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=page`
    let rows
    try {
      const txt = await request(url, { referer: 'https://finance.sina.com.cn/' })
      rows = JSON.parse(txt)
    } catch (e) {
      if (page === 1) throw e
      break
    }
    if (!Array.isArray(rows) || !rows.length) break
    for (const r of rows) if (r.name) r.name = cleanName(r.name)
    all.push(...rows)
    if (rows.length < 100) break
  }
  return all
}

export async function fetchKline(symbol, n = 90) {
  const url = `https://quotes.sina.cn/cn/api/jsonp_v2.php/x/CN_MarketDataService.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=${n}`
  const txt = await request(url, { referer: 'https://finance.sina.com.cn/' })
  const m = txt.match(/\((\[[\s\S]*\])\)/)
  if (!m) return []
  let arr
  try { arr = JSON.parse(m[1]) } catch { return [] }
  const bars = []
  for (const it of arr) {
    const o = parseFloat(it.open), c = parseFloat(it.close)
    const h = parseFloat(it.high), l = parseFloat(it.low), v = parseFloat(it.volume)
    if (!isFinite(o) || !isFinite(c)) continue
    bars.push({ date: it.day, open: o, close: c, high: h, low: l, volume: v })
  }
  bars.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  return bars.length >= 30 ? adjustDividends(bars) : bars
}

// ---------------------------------------------------------------- 缓存与扫描
const num = (v, d = 0) => {
  const x = parseFloat(v)
  return isFinite(x) ? x : d
}

export function filterUniverse(rows, cfg = {}) {
  const {
    excludeSt = true, excludeStar = true, excludeBse = true,
    minAmount = 2e8, minCap = 8e5, minPrice = 3,
  } = cfg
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

export function normalizeSymbol(text) {
  let t = String(text || '').trim().toLowerCase().replace(/[.\s]/g, '')
  if (/^(sh|sz|bj)/.test(t)) return t
  if (!/^\d{6}$/.test(t)) return null
  if (/^(60|68|51|58|11|90)/.test(t)) return 'sh' + t
  if (/^(00|30|12|15|16|18|20|39)/.test(t)) return 'sz' + t
  if (/^(43|83|87|92)/.test(t)) return 'bj' + t
  return 'sh' + t
}

/** 并发拉取 K 线，带内存缓存 */
export async function scanKlines(symbols, { n = 90, workers = 24, onProgress = null, cache = new Map(), ttlMs = 8 * 3600 * 1000 } = {}) {
  const now = Date.now()
  const need = []
  const out = new Map()
  for (const s of symbols) {
    const c = cache.get(s)
    if (c && c.bars && now - c.ts < ttlMs) out.set(s, c.bars)
    else need.push(s)
  }
  let done = 0, fetched = 0
  const total = need.length

  const work = async () => {
    while (true) {
      const s = need.shift()
      if (!s) return
      try {
        const bars = await fetchKline(s, n)
        if (bars.length) { out.set(s, bars); cache.set(s, { ts: now, bars }) }
      } catch { /* 单只失败跳过 */ }
      fetched++
      if (onProgress && (fetched % 20 === 0 || fetched === total)) onProgress({ done: out.size, total: symbols.length, fetched })
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, need.length)) }, work))
  return out
}

export default {
  sma, cyc, maOrCyc, ema, macd, pct,
  findJinshan, findYinshan, findJinsanjiao, exitSignals, analyze,
  adjustDividends, fetchStockList, fetchKline, filterUniverse,
  normalizeSymbol, scanKlines,
}
