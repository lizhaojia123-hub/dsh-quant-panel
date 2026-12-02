/**
 * 谷形选股面板 — DSH Host 插件
 *
 * 把选股器挂到 DSH 自己的 web 服务下（/quant），因此：
 *   - 地址固定：http://127.0.0.1:3120/quant/
 *   - DSH 重启后插件自动加载，服务自动恢复，不需要手动启动任何东西
 *
 * 数据源：新浪财经；全部计算在本进程内完成（node 版引擎，不再依赖 Python）。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import * as E from './engine.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(__dirname, 'public')
const MODE = 'cyc'

export const name = 'quant-panel'
export const inject = ['webServer']

const DEFAULT_CONFIG = {
  mode: 'cyc',
  min_amount: 2e8,
  min_cap: 8e5,
  min_price: 3,
  exclude_st: true,
  exclude_star: true,
  exclude_bse: true,
  max_dist_ma20: 12,
  max_pos_60d: 70,
  kline_days: 90,
  workers: 24,
  limit: 0,
}

// ---------------------------------------------------------------- 状态
function homeDir() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function dataDir() {
  const d = path.join(homeDir(), 'quant-panel')
  try { fs.mkdirSync(d, { recursive: true }) } catch { /* 忽略 */ }
  return d
}

function watchFile() {
  return path.join(dataDir(), 'watchlist.json')
}

function loadWatchlist() {
  try { return JSON.parse(fs.readFileSync(watchFile(), 'utf8')).items || [] } catch { return [] }
}

function saveWatchlist(items) {
  const f = watchFile()
  const tmp = f + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ items }, null, 1))
  fs.renameSync(tmp, f)
}

const state = {
  listCache: null,        // { ts, rows }
  klineCache: new Map(),  // symbol -> { ts, bars }
  job: null,
  watchCache: new Map(),
}

// ---------------------------------------------------------------- 工具
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS })

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

function serveStatic(rel) {
  const safe = path.normalize(path.join(PUBLIC, rel)).replace(/^(\.\.[/\\])+/, '')
  if (!safe.startsWith(PUBLIC) || !fs.existsSync(safe) || !fs.statSync(safe).isFile()) {
    return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
  const ext = path.extname(safe).toLowerCase()
  return new Response(fs.readFileSync(safe), {
    headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' },
  })
}

async function getStockList(force = false) {
  const now = Date.now()
  if (!force && state.listCache && now - state.listCache.ts < 6 * 3600 * 1000) return state.listCache.rows
  const rows = await E.fetchStockList()
  if (rows.length) state.listCache = { ts: now, rows }
  return rows
}

// ---------------------------------------------------------------- 扫描
function startScan(cfgIn = {}) {
  const cfg = { ...DEFAULT_CONFIG }
  for (const [k, v] of Object.entries(cfgIn)) {
    if (!(k in cfg)) continue
    cfg[k] = typeof DEFAULT_CONFIG[k] === 'boolean' ? Boolean(v) : Number(v)
  }
  const job = {
    id: 'job' + Date.now(),
    state: 'running', stage: '拉取股票列表',
    done: 0, total: 0, universe: 0,
    results: [], error: '', cancelled: false,
    started: Date.now(), finished: null,
    cfg,
  }
  state.job = job
  runScan(job).catch((e) => {
    job.state = 'error'
    job.error = `${e?.name || 'Error'}: ${e?.message || e}`
    job.stage = '出错'
    job.finished = Date.now()
  })
  return job
}

async function runScan(job) {
  const cfg = job.cfg
  const rows = await getStockList(false)
  if (!rows.length) throw new Error('股票列表拉取失败（新浪接口不可用）')

  job.stage = '预筛候选池'
  let uni = E.filterUniverse(rows, {
    excludeSt: cfg.exclude_st, excludeStar: cfg.exclude_star, excludeBse: cfg.exclude_bse,
    minAmount: cfg.min_amount, minCap: cfg.min_cap, minPrice: cfg.min_price,
  })
  if (cfg.limit > 0) uni = uni.slice(0, cfg.limit)
  job.universe = uni.length
  if (!uni.length) throw new Error('预筛后候选池为空，请放宽成交额/市值条件')

  job.total = uni.length
  job.stage = '拉取日线'
  const symbols = uni.map((r) => r.symbol)
  const nameOf = new Map(uni.map((r) => [r.symbol, r.name]))

  const klines = await E.scanKlines(symbols, {
    n: cfg.kline_days, workers: cfg.workers, cache: state.klineCache,
    onProgress: (p) => { job.done = p.done; job.total = p.total },
  })
  if (job.cancelled) { job.state = 'cancelled'; job.stage = '已取消'; job.finished = Date.now(); return }

  job.stage = '形态分析'
  job.done = 0
  job.total = klines.size
  const hits = []
  let i = 0
  for (const [sym, bars] of klines) {
    i++
    if (job.cancelled) { job.state = 'cancelled'; job.stage = '已取消'; job.finished = Date.now(); return }
    job.done = i
    if (i % 200 === 0) await new Promise((r) => setImmediate(r))
    let a = null
    try {
      a = E.analyze(bars, {
        maxDistMa20: cfg.max_dist_ma20, maxPos60d: cfg.max_pos_60d, mode: cfg.mode,
      })
    } catch { a = null }
    if (a) { a.symbol = sym; a.name = nameOf.get(sym) || sym; hits.push(a) }
  }

  hits.sort((a, b) => b.score - a.score || a.freshestAge - b.freshestAge)
  job.results = hits
  job.state = 'done'
  job.stage = '完成'
  job.done = job.total
  job.message = `扫描 ${klines.size} 只，命中 ${hits.length} 只`
  job.finished = Date.now()
}

function jobView(job, withResults = false) {
  if (!job) return null
  const elapsed = ((job.finished || Date.now()) - job.started) / 1000
  const v = {
    id: job.id, state: job.state, stage: job.stage,
    done: job.done, total: job.total,
    pct: job.total ? Math.round((job.done / job.total) * 1000) / 10 : 0,
    message: job.message || '', error: job.error,
    elapsed: Math.round(elapsed * 10) / 10,
    universe_size: job.universe, count: job.results.length,
  }
  if (withResults) v.results = job.results
  return v
}

// ---------------------------------------------------------------- 个股 / 持仓
async function analyzeOne(symbol, cost = null) {
  const bars = await E.fetchKline(symbol, 90)
  if (!bars.length) return null
  let a = E.analyze(bars, { cost, mode: MODE })
  if (!a) {
    const closes = bars.map((b) => b.close)
    const c5 = E.maOrCyc(bars, 5, MODE), c10 = E.maOrCyc(bars, 10, MODE), c20 = E.maOrCyc(bars, 20, MODE)
    const last = bars.length - 1
    a = {
      shapes: [], score: 0, freshLabel: '—', mode: MODE, close: Math.round(closes[last] * 100) / 100,
      lastDate: bars[last].date, reasons: [], exits: E.exitSignals(bars, { cost, mode: MODE }),
      aboveMa5: c5[last] != null && closes[last] >= c5[last],
      cyc5: c5[last] == null ? null : Math.round(c5[last] * 100) / 100,
      cyc10: c10[last] == null ? null : Math.round(c10[last] * 100) / 100,
      cyc20: c20[last] == null ? null : Math.round(c20[last] * 100) / 100,
      distMa20Pct: c20[last] == null ? null : Math.round(E.pct(closes[last], c20[last]) * 100) / 100,
      chgPct: bars.length >= 2 ? Math.round(E.pct(closes[last], closes[last - 1]) * 100) / 100 : 0,
    }
  }
  a.symbol = symbol
  try {
    const rows = await getStockList(false)
    a.name = rows.find((r) => r.symbol === symbol)?.name || symbol
  } catch { a.name = symbol }

  const tail = bars.slice(-60)
  a.dates = tail.map((b) => b.date)
  a.bars = tail.map((b) => [b.date, Math.round(b.close * 100) / 100])
  for (const n of [5, 10, 20]) {
    const curve = E.maOrCyc(bars, n, MODE).slice(-60)
    a[`cyc${n}_series`] = curve.map((v) => (v == null ? null : Math.round(v * 100) / 100))
    a[`ma${n}_series`] = a[`cyc${n}_series`]
  }
  return a
}

async function checkWatchlist() {
  const items = loadWatchlist()
  if (!items.length) return { ok: true, items: [], summary: { count: 0, exit: 0, warn: 0, hold: 0 } }

  const out = await Promise.all(items.map(async (it) => {
    const sym = it.symbol
    let bars = null
    try { bars = await E.fetchKline(sym, 90) } catch { bars = null }
    if (!bars || !bars.length) {
      return { symbol: sym, name: it.name || sym, cost: it.cost, shares: it.shares, note: it.note || '', error: '取不到行情' }
    }
    const closes = bars.map((b) => b.close)
    const last = bars.length - 1
    const c5 = E.maOrCyc(bars, 5, MODE), c10 = E.maOrCyc(bars, 10, MODE), c20 = E.maOrCyc(bars, 20, MODE)
    const exits = E.exitSignals(bars, { cost: it.cost, mode: MODE })
    const close = closes[last]
    const pl = it.cost ? E.pct(close, it.cost) : null
    const strong = exits.filter((e) => e.level === 'exit').length
    const warn = exits.filter((e) => e.level === 'warn').length
    const status = strong ? 'exit' : warn ? 'warn' : 'hold'
    return {
      symbol: sym, name: it.name || sym, cost: it.cost ?? null, shares: it.shares ?? null,
      note: it.note || '', mode: MODE,
      close: Math.round(close * 100) / 100,
      chgPct: bars.length >= 2 ? Math.round(E.pct(close, closes[last - 1]) * 100) / 100 : 0,
      cyc5: c5[last] == null ? null : Math.round(c5[last] * 100) / 100,
      cyc10: c10[last] == null ? null : Math.round(c10[last] * 100) / 100,
      cyc20: c20[last] == null ? null : Math.round(c20[last] * 100) / 100,
      ma5: c5[last] == null ? null : Math.round(c5[last] * 100) / 100,
      ma10: c10[last] == null ? null : Math.round(c10[last] * 100) / 100,
      ma20: c20[last] == null ? null : Math.round(c20[last] * 100) / 100,
      aboveMa5: c5[last] != null && close >= c5[last],
      distMa20Pct: c20[last] == null ? null : Math.round(E.pct(close, c20[last]) * 100) / 100,
      pnlPct: pl == null ? null : Math.round(pl * 100) / 100,
      marketValue: pl != null && it.shares ? Math.round(close * it.shares * 100) / 100 : null,
      exits, status,
      statusText: status === 'exit' ? '建议离场' : status === 'warn' ? '注意观察' : '可持有',
      lastDate: bars[last].date,
    }
  }))

  out.sort((a, b) => ({ exit: 0, warn: 1, hold: 2 }[a.status] ?? 3) - ({ exit: 0, warn: 1, hold: 2 }[b.status] ?? 3) || (b.pnlPct ?? -999) - (a.pnlPct ?? -999))
  return {
    ok: true, items: out,
    summary: {
      count: out.length,
      exit: out.filter((r) => r.status === 'exit').length,
      warn: out.filter((r) => r.status === 'warn').length,
      hold: out.filter((r) => r.status === 'hold').length,
    },
  }
}

// ---------------------------------------------------------------- 导出
function csvEscape(v) {
  const s = v == null ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')]
  for (const r of rows) lines.push(r.map(csvEscape).join(','))
  return '\ufeff' + lines.join('\r\n')
}

function buildHighlights(results) {
  if (!results.length) return []
  const notes = []
  const fmtPct = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%')

  // 1. 位置最深（最接近真谷底）
  const deepest = [...results].sort((a, b) => (a.pos60 ?? 100) - (b.pos60 ?? 100)).slice(0, 4)
  if (deepest.length) {
    notes.push('位置最深（最接近真谷底）：' + deepest.map((h) =>
      `${h.name}(位置${h.pos60}%，距高点${fmtPct(h.drawdownFromHigh)})`).join('；'))
  }

  // 2. 回踩最到位
  const closest = [...results].sort((a, b) => Math.abs(a.distMa20Pct ?? 99) - Math.abs(b.distMa20Pct ?? 99)).slice(0, 4)
  if (closest.length) {
    notes.push('回踩最到位（距20日成本线最近）：' + closest.map((h) =>
      `${h.name}(${fmtPct(h.distMa20Pct)})`).join('；'))
  }

  // 3. 双重及以上形态，当天/次日形成
  const double = results.filter((h) => (h.shapes || []).length >= 2 && h.fresh === 'fresh' && (h.freshestAge ?? 99) <= 1)
  if (double.length) {
    notes.push('当天双重形态确认：' + double.slice(0, 6).map((h) =>
      `${h.name}(${h.shapes.join('+')}, 评分${h.score})`).join('；'))
  }

  // 4. 高评分但位置偏高
  const risky = results.filter((h) => (h.score || 0) >= 85 && (h.pos60 || 0) > 60)
  if (risky.length) {
    notes.push('提醒：以下个股评分高但60日位置偏高，追高需谨慎：' +
      risky.slice(0, 5).map((h) => `${h.name}(位置${h.pos60}%)`).join('；'))
  }
  return notes
}

function scanDataset(results, withNotes = true) {
  const headers = ['名称', '代码', '评分', '形态', '新鲜度', '距形成', '收盘', '涨跌%', 'CYC5', 'CYC10', 'CYC20', '距20成本线%', '60日位置%', '距高点%', '入选理由']
  const rows = results.map((r) => [
    r.name, r.symbol, r.score, (r.shapes || []).join(' / '), r.freshLabel,
    r.freshestAge == null ? '' : r.freshestAge + '日', r.close, r.chgPct,
    r.cyc5, r.cyc10, r.cyc20, r.distMa20Pct, r.pos60, r.drawdownFromHigh,
    (r.reasons || []).join('；'),
  ])
  if (withNotes) {
    const notes = buildHighlights(results)
    if (notes.length) {
      rows.push([])
      rows.push(['【值得注意】'])
      for (const n of notes) rows.push([n])
      rows.push([])
      rows.push(['数据来自公开接口，形态筛选仅供参考，不构成投资建议。'])
    }
  }
  return { headers, rows }
}

function watchDataset(items) {
  const headers = ['名称', '代码', '成本价', '现价', '盈亏%', '持股数', '市值', '状态', 'CYC5', 'CYC20', '距20成本线%', '离场信号', '备注']
  const rows = items.map((r) => [
    r.name, r.symbol, r.cost, r.close, r.pnlPct, r.shares, r.marketValue, r.statusText,
    r.cyc5, r.cyc20, r.distMa20Pct, (r.exits || []).map((e) => e.text).join('；'), r.note,
  ])
  return { headers, rows }
}

// 手写最小 xlsx（纯 JS，无依赖）
function zipStore(files) {
  // 极简 STORE 模式 zip（不压缩；文件很小，够用）
  const chunks = []
  const central = []
  let offset = 0
  const enc = new TextEncoder()
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      t[n] = c >>> 0
    }
    return t
  })()
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const u16 = (v) => [v & 0xff, (v >>> 8) & 0xff]
  const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]

  for (const f of files) {
    const nameBuf = enc.encode(f.name)
    const dataBuf = typeof f.data === 'string' ? enc.encode(f.data) : f.data
    const crc = crc32(dataBuf)
    const local = [
      ...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(dataBuf.length), ...u32(dataBuf.length),
      ...u16(nameBuf.length), ...u16(0), ...nameBuf,
    ]
    chunks.push(new Uint8Array(local), dataBuf)
    central.push({ nameBuf, crc, size: dataBuf.length, offset })
    offset += local.length + dataBuf.length
  }
  const centralStart = offset
  for (const c of central) {
    const rec = [
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(c.crc), ...u32(c.size), ...u32(c.size),
      ...u16(c.nameBuf.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0),
      ...u32(c.offset), ...c.nameBuf,
    ]
    chunks.push(new Uint8Array(rec))
    offset += rec.length
  }
  const end = [
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(central.length), ...u16(central.length),
    ...u32(offset - centralStart), ...u32(centralStart), ...u16(0),
  ]
  chunks.push(new Uint8Array(end))
  return Buffer.concat(chunks.map((c) => Buffer.from(c)))
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const colName = (i) => { let s = ''; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26) } return s }

function toXlsx(headers, rows, sheetName = '结果', title = '') {
  const ncols = headers.length
  const cell = (ref, v, style) => {
    const s = style ? ` s="${style}"` : ''
    if (v == null || v === '') return `<c r="${ref}"${s}/>`
    if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`
    return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`
  }
  const body = []
  let rowPtr = 0
  if (title) {
    body.push(`<row r="1" ht="26" customHeight="1">${cell('A1', title, 2)}</row>`)
    rowPtr = 1
  }
  const headRow = rowPtr + 1
  body.push(`<row r="${headRow}" ht="22" customHeight="1">${headers.map((h, i) => cell(`${colName(i)}${headRow}`, h, 1)).join('')}</row>`)
  rows.forEach((r, ri) => {
    const rn = headRow + ri + 1
    body.push(`<row r="${rn}">${r.map((v, ci) => cell(`${colName(ci)}${rn}`, v)).join('')}</row>`)
  })
  const lastRow = headRow + rows.length
  const cols = `<cols>${Array.from({ length: ncols }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === ncols - 1 ? 50 : 12}" customWidth="1"/>`).join('')}</cols>`
  const merge = title && ncols > 1 ? `<mergeCells count="1"><mergeCell ref="A1:${colName(ncols - 1)}1"/></mergeCells>` : ''
  const pane = `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headRow}" topLeftCell="A${headRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`

  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${colName(ncols - 1)}${Math.max(lastRow, 1)}"/>${pane}${cols}<sheetData>${body.join('')}</sheetData>${merge}</worksheet>`
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFB8860B"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`
  const wbr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`

  return zipStore([
    { name: '[Content_Types].xml', data: ct },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: wb },
    { name: 'xl/_rels/workbook.xml.rels', data: wbr },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ])
}

// ---------------------------------------------------------------- 路由处理
async function handle(request) {
  const url = new URL(request.url)
  const p = url.pathname.replace(/^\/quant/, '') || '/'
  const q = url.searchParams

  // 静态资源
  if (p === '/' || p === '/index.html') return serveStatic('index.html')
  if (p.startsWith('/static/')) return serveStatic(p.slice('/static/'.length))

  // API
  if (p === '/api/status') {
    return json({
      ok: true,
      latest_job: jobView(state.job),
      cache: { symbols: state.klineCache.size, list: state.listCache?.rows?.length || 0 },
      server_time: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
      engine: 'node',
    })
  }

  if (p === '/api/config') return json(DEFAULT_CONFIG)

  if (p === '/api/scan' && request.method === 'POST') {
    let body = {}
    try { body = await request.json() } catch { body = {} }
    const job = startScan(body.config || {})
    return json({ ok: true, job_id: job.id })
  }

  if (p === '/api/cancel' && request.method === 'POST') {
    let body = {}
    try { body = await request.json() } catch { body = {} }
    if (state.job && (!body.id || state.job.id === body.id)) state.job.cancelled = true
    return json({ ok: true })
  }

  if (p === '/api/job') {
    const withResults = q.get('results') === '1'
    const j = jobView(state.job, withResults)
    if (!j) return json({ ok: false, error: '没有扫描任务' }, 404)
    return json({ ok: true, job: j })
  }

  if (p === '/api/stock') {
    const sym = E.normalizeSymbol(q.get('symbol') || '')
    if (!sym) return json({ ok: false, error: '无法识别的代码: ' + (q.get('symbol') || '') }, 400)
    const costRaw = q.get('cost')
    const cost = costRaw ? parseFloat(costRaw) : null
    const a = await analyzeOne(sym, isFinite(cost) ? cost : null)
    if (!a) return json({ ok: false, error: '取不到该股票的日线数据' }, 404)
    return json({ ok: true, data: a })
  }

  if (p === '/api/watchlist') {
    if (request.method === 'POST') {
      let body = {}
      try { body = await request.json() } catch { body = {} }
      const action = (body.action || 'add').toLowerCase()
      const items = loadWatchlist()
      if (action === 'add') {
        const sym = E.normalizeSymbol(body.symbol || '')
        if (!sym) return json({ ok: false, error: '无法识别的代码' }, 400)
        const cost = body.cost == null || body.cost === '' ? null : parseFloat(body.cost)
        const shares = body.shares == null || body.shares === '' ? null : parseInt(body.shares, 10)
        let name = (body.name || '').trim()
        if (!name) {
          try {
            const rows = await getStockList(false)
            name = rows.find((r) => r.symbol === sym)?.name || sym
          } catch { name = sym }
        }
        const exist = items.find((x) => x.symbol === sym)
        if (exist) {
          if (isFinite(cost)) exist.cost = cost
          if (isFinite(shares)) exist.shares = shares
          if (name) exist.name = name
          if (body.note != null) exist.note = body.note
        } else {
          items.push({
            symbol: sym, name,
            cost: isFinite(cost) ? cost : null,
            shares: isFinite(shares) ? shares : null,
            note: body.note || '',
            added: new Date().toISOString().slice(0, 10),
          })
        }
        saveWatchlist(items)
        return json({ ok: true })
      }
      if (action === 'remove') {
        const sym = E.normalizeSymbol(body.symbol || '')
        saveWatchlist(items.filter((x) => x.symbol !== sym))
        return json({ ok: true, removed: 1 })
      }
      if (action === 'clear') { saveWatchlist([]); return json({ ok: true }) }
      return json({ ok: false, error: '未知 action' }, 400)
    }
    return json(await checkWatchlist())
  }

  if (p === '/api/watchlist/raw') return json({ ok: true, items: loadWatchlist() })

  if (p === '/api/export') {
    const type = q.get('type') || 'scan'
    const format = (q.get('format') || 'csv').toLowerCase()
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    let headers, rows, base, title
    if (type === 'scan') {
      if (!state.job || !state.job.results.length) return json({ ok: false, error: '没有可导出的选股结果，请先扫描' }, 404)
      ;({ headers, rows } = scanDataset(state.job.results))
      base = `谷形选股_${stamp}`
      title = `谷形选股结果 ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（共 ${rows.length} 只）`
    } else if (type === 'watch') {
      const r = await checkWatchlist()
      if (!r.items.length) return json({ ok: false, error: '自选股为空' }, 404)
      ;({ headers, rows } = watchDataset(r.items))
      base = `持仓监控_${stamp}`
      title = `持仓离场监控 ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（共 ${rows.length} 只）`
    } else {
      return json({ ok: false, error: 'type 只能是 scan 或 watch' }, 400)
    }

    if (format === 'csv') {
      const body = toCsv(headers, rows)
      return new Response(body, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(base + '.csv')}`,
          'cache-control': 'no-store',
        },
      })
    }
    if (format === 'xlsx') {
      const buf = toXlsx(headers, rows, '结果', title)
      return new Response(buf, {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(base + '.xlsx')}`,
          'cache-control': 'no-store',
        },
      })
    }
    return json({ ok: false, error: 'format 只能是 csv 或 xlsx' }, 400)
  }

  return json({ ok: false, error: '未知路径: ' + p }, 404)
}

export function apply(ctx) {
  // 静态 inject 已声明 webServer；apply 时服务必然就绪
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/quant',
    auth: 'anonymous',
    resource: (request) => handle(request),
  }), 'quant-panel: /quant route')
}

export default { name, inject, apply }
