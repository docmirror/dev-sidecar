import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { execFile, fork } from 'node:child_process'
import { promisify } from 'node:util'
import electron from '../../electron.js'
import DevSidecar from '@blue-frontier/dev-sidecar'
import log from '../../utils/util.log.gui.js'
import { findMapKey, hasDomainInList, withoutDomain } from './methods/keys.js'
import { applyOps, deepMerge, maxRisk, opsToDiff } from './methods/ops.js'
import { builtinProvider } from './methods/index.js'
import { collectMethods, isConflicting, sortByPriority } from './methods/providers.js'
import { describeNetworkCost, getNetworkCost } from '../../utils/net-cost.js'

const { app } = electron
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const execFileAsync = promisify(execFile)

const USER_HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()
const DS_HOME = path.join(USER_HOME, '.dev-sidecar')
const RUNNING = path.join(DS_HOME, 'running.json')
const DEVNULL = process.platform === 'win32' ? 'NUL' : '/dev/null'
const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl'
// 复用 GUI 现有的 mitmproxy 子进程入口，避免另外复制一份 fork 脚本。
const MITM_BRIDGE = path.join(__dirname, '../mitmproxy.js')

const DEFAULTS = {
  samples: 3,
  interval: 800,
  soak: 5,
  soakDelay: 2000,
  timeout: 10,
  maxIp: 6,
  range: true,
  // 同时测几个 transport 候选。提升明显但有代价：并发会分摊带宽，TTFB 抖动变大。
  concurrency: 3,
}

let OPT = null
let WIN = null
let STATE = null
let ROWS = []

function sleep (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function send (win, key, value) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('evolve', { key, value })
  }
}

function logLine (text) {
  log.info('[evolve]', text)
  send(WIN, 'log', text)
}

function clone (o) {
  return JSON.parse(JSON.stringify(o))
}

function median (arr) {
  if (!arr.length) {
    return Infinity
  }
  const s = [...arr].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function getPluginProviders () {
  const pluginApi = DevSidecar.api && DevSidecar.api.plugin
  if (!pluginApi) {
    return []
  }
  const providers = []
  for (const [key, plugin] of Object.entries(pluginApi)) {
    if (!plugin || typeof plugin.getEvolveMethods !== 'function') {
      continue
    }
    try {
      const payload = plugin.getEvolveMethods()
      if (!payload || !Array.isArray(payload.methods) || payload.methods.length === 0) {
        continue
      }
      providers.push({
        id: `plugin:${key}`,
        title: key,
        version: payload.version || 1,
        methods: () => payload.methods,
      })
    } catch (e) {
      log.warn(`[evolve] 插件 ${key} 的 getEvolveMethods() 失败:`, e.message)
    }
  }
  return providers
}

function getMethodProviders () {
  return [builtinProvider, ...getPluginProviders()]
}

function detectRootDir () {
  if (process.env.DS_EXTRA_PATH) {
    return path.dirname(process.env.DS_EXTRA_PATH)
  }
  return app.getAppPath()
}

function loadBase () {
  if (!fs.existsSync(RUNNING)) {
    throw new Error('未找到 running.json，请先在首页开启加速服务')
  }
  const base = JSON.parse(fs.readFileSync(RUNNING, 'utf8'))
  base.host = '127.0.0.1'
  base.enabled = true
  if (!base.setting) {
    base.setting = {}
  }
  base.setting.rootDir = detectRootDir()
  if (!base.dns) {
    throw new Error('running.json 缺少 server.dns')
  }
  if (!base.intercepts) {
    base.intercepts = {}
  }
  if (!base.preSetIpList) {
    base.preSetIpList = {}
  }
  if (!base.whiteList) {
    base.whiteList = {}
  }
  if (!base.dns.mapping) {
    base.dns.mapping = {}
  }
  if (!base.dns.ech) {
    base.dns.ech = { domains: [] }
  }
  base.dns.ech.domains = base.dns.ech.domains || []
  base.dns.ech.preSetIpDomains = base.dns.ech.preSetIpDomains || []
  return base
}

function freePort () {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

function waitPort (port, timeoutMs) {
  const start = Date.now()
  return new Promise((resolve) => {
    const tryOnce = () => {
      const sock = net.connect(port, '127.0.0.1')
      let done = false
      const finish = (ok) => {
        if (done) {
          return
        }
        done = true
        sock.destroy()
        if (ok) {
          resolve(true)
        } else if (Date.now() - start > timeoutMs) {
          resolve(false)
        } else {
          setTimeout(tryOnce, 200)
        }
      }
      sock.once('connect', () => finish(true))
      sock.once('error', () => finish(false))
      sock.setTimeout(800, () => finish(false))
    }
    tryOnce()
  })
}

// 预置动作（关闭 ECH、移除预设 IP）是某些方法的前置条件，不是它们的主张。
// 归因时必须单独测一遍「只做前置动作」的对照，否则会把前置动作的收益算到方法头上。
const PREREQUISITE_OPS = new Set(['setEchDomains', 'setEchPreSetDomains', 'removePreset'])

function splitOps (ops) {
  const prerequisites = []
  const primary = []
  for (const op of ops || []) {
    (PREREQUISITE_OPS.has(op.type) ? prerequisites : primary).push(op)
  }
  return { prerequisites, primary }
}

function describePrerequisite (ops) {
  const labels = ops.map(op => (op.type === 'removePreset' ? '移除预设 IP' : '关闭 ECH'))
  return [...new Set(labels)].join(' + ')
}

function prerequisiteKey (ops) {
  return JSON.stringify(ops)
}

// 配置应用后与当前完全一致，说明这个候选没有实际改动，测出来的只是噪声
function isNoop (base, candidate) {
  if (!candidate.ops || candidate.ops.length === 0) {
    return false
  }
  const applied = applyOps(JSON.parse(JSON.stringify(base)), candidate.ops)
  return JSON.stringify(applied) === JSON.stringify(base)
}

// 响应必须和当前配置可比：阻断页、错误页、别的站点都会让 TTFB 好看但没有意义。
// 判据用「最终 URL 一致 + 体积差在 8% 内」：
// 字节级哈希会把不同边缘节点返回的同类页面（几百字节差异）误判成不同内容。
const SIZE_TOLERANCE = 0.08

function normalizeUrl (url) {
  return String(url || '').replace(/\/+$/, '').toLowerCase()
}

function markContentMismatch (list, baseline) {
  if (!baseline || !baseline.ok || !baseline.size) {
    return
  }
  const baseUrl = normalizeUrl(baseline.finalUrl)
  // 当前配置本身可能就是错误页/阻断页（体积很小）。这种情况下只拦「返回内容明显更少」的候选，
  // 否则会把能访问到真实站点的修复方案误杀。
  const baselineHealthy = baseline.size >= 64 * 1024
  for (const item of list) {
    if (!item.ok) {
      continue
    }
    const urlDiff = baseUrl && item.finalUrl && normalizeUrl(item.finalUrl) !== baseUrl
    const sizeDiff = baselineHealthy
      ? Math.abs(item.size - baseline.size) / baseline.size > SIZE_TOLERANCE
      : item.size < baseline.size * (1 - SIZE_TOLERANCE)
    if (!urlDiff && !sizeDiff) {
      continue
    }
    item.contentMismatch = true
    item.warning = [
      item.warning,
      `响应内容与当前配置不一致（最终 URL: ${item.finalUrl || '未知'}，${Math.round(item.size / 1024)}KB vs ${Math.round(baseline.size / 1024)}KB），可能命中了阻断页、错误页或其它站点，不能作为优化方案。`,
    ].filter(Boolean).join(' ')
  }
}

function isEligible (item) {
  return !!item.ok && !item.echFallback && !item.contentMismatch && !item.confounded && !item.noop
}

async function curlMeasure (url, proxyPort, timeoutSec) {
  const curlArgs = [
    '-sS',
    '-k',
    // 跟随重定向：否则 302(372B) 和 200(222KB) 会被当成同一件事比较 TTFB
    '-L',
    '--max-redirs',
    '5',
    '--max-time',
    String(timeoutSec),
    '--connect-timeout',
    '4',
    '-o',
    DEVNULL,
    '-w',
    '%{http_code} %{time_starttransfer} %{time_total} %{size_download} %{time_redirect} %{url_effective}',
    '-H',
    'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  ]
  if (OPT.range) {
    curlArgs.push('-r', '0-1048575')
  }
  if (proxyPort) {
    curlArgs.push('-x', `http://127.0.0.1:${proxyPort}`)
  } else {
    curlArgs.push('--noproxy', '*')
  }
  curlArgs.push(url)

  let stdout = ''
  let stderr = ''
  let error = null
  try {
    const res = await execFileAsync(CURL, curlArgs, {
      timeout: (timeoutSec + 5) * 1000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    })
    stdout = res.stdout
    stderr = res.stderr
  } catch (e) {
    stdout = e.stdout || ''
    stderr = e.stderr || ''
    error = e
  }
  const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
  const parts = line.split(/\s+/)
  const code = Number(parts[0] || 0)
  const redirect = Number(parts[4] || 0) * 1000
  // 跟随重定向后 time_starttransfer 只算最后一次请求，补上重定向耗时才是用户的真实首字节时间
  const ttfb = Number(parts[1] || 0) * 1000 + (Number.isFinite(redirect) ? redirect : 0)
  const total = Number(parts[2] || 0) * 1000
  const size = Number(parts[3] || 0)
  const finalUrl = parts.slice(5).join(' ') || ''
  const ok = code >= 200 && code < 400 && size > 0
  return {
    ok,
    code,
    ttfb: Number.isFinite(ttfb) ? ttfb : Infinity,
    total: Number.isFinite(total) ? total : Infinity,
    size,
    finalUrl,
    errorKind: error ? classifyCurlError(stderr, code) : null,
    error: error ? String(stderr || error.message).trim().slice(-300) : null,
  }
}

function classifyCurlError (stderr, code) {
  const text = String(stderr || '').toLowerCase()
  if (!text) {
    return code >= 200 && code < 400 ? null : 'other'
  }
  if (text.includes('could not resolve') || text.includes('name or service not known') || text.includes('getaddrinfo')) {
    return 'dns'
  }
  if (text.includes('handshake') || text.includes('wrong version') || text.includes('unsupported protocol') || text.includes('ssl') || text.includes('tls') || text.includes('certificate')) {
    return 'tls'
  }
  if (text.includes('timed out')) {
    return 'timeout'
  }
  if (text.includes('connection refused') || text.includes('failed to connect') || text.includes('connection reset') || text.includes('empty reply')) {
    return 'connect'
  }
  return 'other'
}

function summarize (samples) {
  const good = samples.filter(s => s.ok)
  const stable = good.length === samples.length
  return {
    ok: good.length > 0,
    stable,
    code: good.length ? good[0].code : (samples[0] ? samples[0].code : 0),
    ttfb: median(good.map(s => s.ttfb)),
    total: median(good.map(s => s.total)),
    size: good.length ? median(good.map(s => s.size)) : 0,
    good: good.length,
    errorKind: good.length ? null : (samples[0] ? samples[0].errorKind || null : null),
    samples,
  }
}

// 同一配置重复测量的漂移实测可达 35ms（github 的 ech 被测出 129/94/107ms）。
// 容差只能用于「成对判断要不要换配置」，不能进排序比较器：
// 带容差的比较不满足传递性，Array.sort 会给出任意顺序（实测 251ms 输给 275ms）。
function noiseFloor (a, b) {
  if (!Number.isFinite(a.ttfb) || !Number.isFinite(b.ttfb)) {
    return 15
  }
  return Math.max(15, 0.05 * Math.min(a.ttfb, b.ttfb))
}

function isWithinNoise (a, b) {
  if (!Number.isFinite(a.ttfb) || !Number.isFinite(b.ttfb)) {
    return true
  }
  return Math.abs(a.ttfb - b.ttfb) <= noiseFloor(a, b)
}

function isClearlyBetter (a, b) {
  return Number.isFinite(a.ttfb) && Number.isFinite(b.ttfb) && a.ttfb + noiseFloor(a, b) < b.ttfb
}

function rank (a, b) {
  const ao = a.ok ? 1 : 0
  const bo = b.ok ? 1 : 0
  if (ao !== bo) {
    return bo - ao
  }
  const an = a.samples ? a.samples.length : 0
  const bn = b.samples ? b.samples.length : 0
  const ar = an ? (a.good || 0) / an : 0
  const br = bn ? (b.good || 0) / bn : 0
  if (Math.abs(ar - br) > 0.001) {
    return br - ar
  }
  // 严格按 TTFB 排序，保证比较器可传递；采样数不参与（soak 过的候选样本更多，
  // 若按样本数优先，被 soak 的候选会自动夺冠）。噪声只在决定是否换配置时成对使用。
  if (a.ttfb !== b.ttfb && Number.isFinite(a.ttfb) && Number.isFinite(b.ttfb)) {
    return a.ttfb - b.ttfb
  }
  // 完全相同的延迟：方法更少 → risk 更小 → priority 更高，保证顺序稳定
  const aCount = (a.methods || [a.method]).length
  const bCount = (b.methods || [b.method]).length
  if (aCount !== bCount) {
    return aCount - bCount
  }
  const riskOrder = { none: 0, modifies: 1, bypass: 2, destructive: 3 }
  const aRisk = riskOrder[a.risk] ?? 0
  const bRisk = riskOrder[b.risk] ?? 0
  if (aRisk !== bRisk) {
    return aRisk - bRisk
  }
  const aMethod = { id: a.method, conflicts: a.methodConflicts || [], slot: a.methodSlot }
  const bMethod = { id: b.method, conflicts: b.methodConflicts || [], slot: b.methodSlot }
  if (isConflicting(aMethod, bMethod)) {
    return (b.methodPriority || 0) - (a.methodPriority || 0)
  }
  return 0
}

async function stopChild (child) {
  try {
    child.send({ type: 'close' })
  } catch {
    // ignore
  }
  await sleep(800)
  try {
    child.kill()
  } catch {
    // ignore
  }
  STATE?.children.delete(child)
}

async function measureWithProxy (candidate, base, count, interval) {
  if (STATE.cancelled) {
    throw new Error('已取消')
  }
  const cfg = clone(base)
  applyOps(cfg, candidate.ops || [])
  cfg.port = await freePort()
  cfg.host = '127.0.0.1'
  cfg.enabled = true
  cfg.setting.rootDir = detectRootDir()

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-evolve-'))
  const cfgPath = path.join(tmpDir, 'config.json')
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))

  const child = fork(MITM_BRIDGE, [cfgPath], {
    // 强制子进程把日志打到 stdout：Evolve 用它判断 ECH 是否真的协商成功，
    // 不能只按「域名有没有配 ECH」来推测。
    env: { ...process.env, DEV_SIDECAR_LOG_TO_CONSOLE: 'true' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  STATE.children.add(child)
  let childError = ''
  let childOut = ''
  child.stdout?.on('data', (data) => {
    childOut = (childOut + data.toString()).slice(-64 * 1024)
  })
  child.stderr?.on('data', (data) => {
    childError = (childError + data.toString()).slice(-4000)
  })

  try {
    const started = await Promise.race([
      waitPort(cfg.port, 20000).then(ok => ({ ok, error: ok ? null : `代理未监听 ${cfg.port}` })),
      new Promise((resolve) => {
        child.once('exit', code => resolve({ ok: false, error: `代理进程退出 ${code}: ${childError}` }))
        child.once('error', e => resolve({ ok: false, error: e.message }))
      }),
    ])
    if (!started.ok) {
      return { error: started.error || '代理启动失败' }
    }
    const warm = await curlMeasure(OPT.url, cfg.port, OPT.timeout)
    if (!warm.ok) {
      // 预热就失败，后面几次采样只会重复等超时
      return { samples: [warm], echNegotiated: 'unknown', finalUrl: warm.finalUrl }
    }
    const samples = []
    for (let i = 0; i < count; i++) {
      if (STATE.cancelled) {
        throw new Error('已取消')
      }
      const sample = await curlMeasure(OPT.url, cfg.port, OPT.timeout)
      samples.push(sample)
      if (!sample.ok) {
        // 失败即止损：死路径不再付满额超时，成功率按已有采样计算
        break
      }
      if (i < count - 1) {
        await sleep(interval)
      }
    }
    // 代理只有在真正完成 ECH 握手时才打这个标记；没有标记就是回退到普通 TLS
    const echMarker = `已使用ECH: ${OPT.domain}:`
    const echNegotiated = childOut.length === 0
      ? 'unknown'
      : (childOut.includes(echMarker) ? 'yes' : 'no')
    return { samples, echNegotiated, finalUrl: warm.finalUrl }
  } finally {
    await stopChild(child)
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

async function measureDirect (count, interval) {
  const warm = await curlMeasure(OPT.url, null, OPT.timeout)
  if (!warm.ok) {
    return { samples: [warm], finalUrl: warm.finalUrl }
  }
  const samples = []
  for (let i = 0; i < count; i++) {
    if (STATE.cancelled) {
      throw new Error('已取消')
    }
    const sample = await curlMeasure(OPT.url, null, OPT.timeout)
    samples.push(sample)
    if (!sample.ok) {
      break
    }
    if (i < count - 1) {
      await sleep(interval)
    }
  }
  return { samples, finalUrl: warm.finalUrl }
}

function recordRow (result) {
  const total = result.samples ? result.samples.length : 0
  const row = {
    name: result.name,
    risk: !!result.risk && result.risk !== 'none',
    ok: !!result.ok,
    code: result.code || 0,
    ttfb: Number.isFinite(result.ttfb) ? Math.round(result.ttfb) : null,
    total: Number.isFinite(result.total) ? Math.round(result.total) : null,
    size: result.size || 0,
    samples: total ? `${result.good}/${total}` : '-',
    note: result.error || result.warning || '',
  }
  const index = ROWS.findIndex(item => item.name === result.name)
  if (index >= 0) {
    ROWS[index] = row
  } else {
    ROWS.push(row)
  }
}

function printRow (result) {
  const tag = result.risk && result.risk !== 'none' ? ' [risk]' : ''
  const name = `${result.name}${tag}`.padEnd(26).slice(0, 26)
  if (!result.ok) {
    logLine(`  ${name} FAIL  ${result.error || 'no response'}`)
    recordRow(result)
    return
  }
  const total = result.samples ? result.samples.length : 0
  const ttfb = Number.isFinite(result.ttfb) ? `${Math.round(result.ttfb)}ms` : '-'
  const size = result.size > 1024 ? `${(result.size / 1024).toFixed(1)}KB` : `${Math.round(result.size)}B`
  logLine(`  ${name} ok    code ${result.code}  ttfb ${ttfb}  ${size}  ${result.stable ? 'stable' : `${result.good}/${total}`}`)
  recordRow(result)
}

async function runProxyCandidate (candidate, base, index, total) {
  logLine(`[${index}/${total}] ${candidate.name} ...`)
  const result = await measureWithProxy(candidate, base, OPT.samples, OPT.interval)
  if (result.error) {
    logLine(`  ${candidate.name} FAIL  ${result.error}`)
    const failed = { ...candidate, ok: false, error: result.error }
    recordRow(failed)
    return failed
  }
  const summary = {
    ...candidate,
    ...summarize(result.samples),
    echNegotiated: result.echNegotiated,
    finalUrl: result.finalUrl,
  }
  // ECH 候选只有在真正协商成功时才算 ECH 方案；否则它只是普通 TLS，
  // 把域名写进 dns.ech.domains 也不会产生加密 SNI 的效果，必须排除出推荐。
  if (candidate.echOn && result.echNegotiated === 'no') {
    summary.echFallback = true
    summary.name = `${candidate.name}（未协商 ECH）`
    summary.warning = [candidate.warning, '该域名没有协商到 ECH，实际走了普通 TLS，不能当作 ECH 方案。']
      .filter(Boolean)
      .join(' ')
  }
  printRow(summary)
  return summary
}

async function runDirect (candidate, index, total) {
  logLine(`[${index}/${total}] ${candidate.name} ...`)
  const result = await measureDirect(OPT.samples, OPT.interval)
  const summary = { ...candidate, ...summarize(result.samples), finalUrl: result.finalUrl }
  printRow(summary)
  return summary
}

async function soakCandidate (candidate, base) {
  logLine(`  soak ${candidate.name} (+${OPT.soak} samples, ${OPT.soakDelay}ms apart) ...`)
  const result = candidate.direct || candidate.kind === 'direct'
    ? await measureDirect(OPT.soak, OPT.soakDelay)
    : await measureWithProxy(candidate, base, OPT.soak, OPT.soakDelay)
  if (result.error) {
    logLine(`  soak ${candidate.name} failed: ${result.error}`)
    return candidate
  }
  const samples = [...(candidate.samples || []), ...result.samples]
  const updated = { ...candidate, ...summarize(samples) }
  printRow(updated)
  return updated
}

function buildContext (base) {
  const domain = OPT.domain
  const hostKey = findMapKey(base.intercepts, domain) || domain
  const presetKey = findMapKey(base.preSetIpList, domain) || domain
  const mappingKey = findMapKey(base.dns.mapping, domain) || domain
  const ech = base.dns.ech
  const echHas = hasDomainInList(ech.domains, domain)
  const echWithout = withoutDomain(ech.domains, domain)
  const echWith = echHas ? ech.domains : [...ech.domains, domain]
  const echPreSetHas = hasDomainInList(ech.preSetIpDomains, domain)
  const echPreSetWith = echPreSetHas ? ech.preSetIpDomains : [...ech.preSetIpDomains, domain]
  const presetMap = base.preSetIpList[presetKey] || {}
  return {
    domain,
    hostKey,
    presetKey,
    mappingKey,
    echHas,
    echWithout,
    echWith,
    echPreSetWith,
    presetMap,
    url: OPT.url,
    maxIp: OPT.maxIp,
  }
}

function makeCandidate (method, variant) {
  const ops = variant.ops || []
  const risk = variant.risk || method.risk || 'none'
  return {
    id: variant.id,
    name: variant.name,
    method: method.id,
    methodTitle: method.title,
    kind: method.phase === 'overlay' ? 'overlay' : 'transport',
    ops,
    diff: variant.diff || opsToDiff(ops),
    risk,
    bypass: risk === 'bypass',
    destructive: risk === 'destructive',
    modifies: risk === 'modifies',
    warning: variant.warning || method.warning || null,
    direct: !!variant.direct,
    echOn: variant.echOn,
    methodConflicts: Array.isArray(method.conflicts) ? method.conflicts : [],
    methodPriority: Number(method.priority) || 0,
    methodSlot: method.slot || null,
    methods: [method.id],
    methodOps: ops,
    tightensSecurity: !!variant.tightensSecurity,
  }
}

function buildComposition (methods, bestByMethod) {
  const selected = methods
    .map(id => bestByMethod.get(id))
    .filter(Boolean)
    .sort((a, b) => (a.methodPriority || 0) - (b.methodPriority || 0))
  if (selected.length === 0) {
    return null
  }
  const ops = selected.flatMap(item => item.methodOps || [])
  return {
    id: `combo-${methods.join('-')}`,
    name: `combo: ${methods.join(' + ')}`,
    kind: 'composition',
    methods,
    ops,
    methodOps: ops,
    diff: opsToDiff(ops),
    risk: maxRisk(...selected.map(item => item.risk)),
    warning: selected.map(item => item.warning).filter(Boolean).join(' '),
    methodConflicts: [...new Set(selected.flatMap(item => item.methodConflicts || []))],
    methodPriority: Math.max(...selected.map(item => item.methodPriority || 0)),
    methodSlot: null,
    echOn: selected[selected.length - 1] ? selected[selected.length - 1].echOn : false,
  }
}

async function runEvolve (options, win) {
  OPT = { ...DEFAULTS, ...options }
  OPT.domain = String(options.domain || '').trim()
  if (!OPT.domain) {
    throw new Error('请输入域名')
  }
  OPT.url = options.url ? String(options.url).trim() : `https://${OPT.domain}/`
  WIN = win
  STATE = { cancelled: false, children: new Set() }
  ROWS = []
  // 完整测量每个候选最多下载 1MB，整体 30–80MB；计费网络要先告诉用户。
  const network = await getNetworkCost().catch(() => null)
  const meteredNote = network && network.metered
    ? `当前网络按流量计费（${describeNetworkCost(network)}），本次测量预计消耗 30–80MB 流量。`
    : ''
  if (meteredNote) {
    logLine(`WARN: ${meteredNote}`)
  }
  const startedAt = Date.now()
  const stages = []

  try {
    const base = loadBase()
    const ctx = buildContext(base)
    logLine(`domain: ${OPT.domain}`)
    logLine(`url:    ${OPT.url}`)
    logLine(`samples: ${OPT.samples}  soak: ${OPT.soak}`)

    const collected = collectMethods(getMethodProviders())
    for (const warning of collected.warnings) {
      logLine(`WARN: ${warning}`)
    }
    logLine(`providers: ${collected.providers.map(item => `${item.id}(${item.count})`).join(', ')}`)
    const allMethods = collected.methods

    const snapshot = (stage, list) => {
      const usable = list.filter(isEligible)
      const best = [...(usable.length ? usable : list.filter(item => item.ok))].sort(rank)[0]
      if (!best) {
        return
      }
      const entry = {
        stage,
        elapsedMs: Date.now() - startedAt,
        best: best.name,
        methods: best.methods || [best.method],
        ttfbMs: Number.isFinite(best.ttfb) ? Math.round(best.ttfb) : null,
        success: best.samples ? `${best.good}/${best.samples.length}` : null,
      }
      stages.push(entry)
      logLine(`stage ${stage}: ${entry.best} (${entry.methods.join(' + ')}) ttfb ${entry.ttfbMs}ms ${entry.success || ''}`)
    }

    const transportMethods = allMethods.filter(method => method.phase === 'transport')
    const transportRaw = []
    for (const method of transportMethods) {
      // TLS 1.2 只在 baseline 出现版本协商错误时才需要，生成候选前不知道，先跳过
      if (method.id === 'tls') {
        continue
      }
      const variants = await method.variants(base, ctx)
      for (const variant of variants) {
        transportRaw.push(makeCandidate(method, variant))
      }
    }
    // 先跑每个手段的一个代表，再补齐同手段的其余变体：
    // 这样「哪种手段可能有效」在头 10 个候选内就能看出来，也便于全失败时立刻收手。
    const firstPerMethod = []
    const restPerMethod = []
    const seenMethods = new Set()
    for (const candidate of transportRaw) {
      if (seenMethods.has(candidate.method)) {
        restPerMethod.push(candidate)
      } else {
        seenMethods.add(candidate.method)
        firstPerMethod.push(candidate)
      }
    }
    const transport = [...firstPerMethod, ...restPerMethod]

    const results = []
    // 配置没有任何实际改动的候选不测：测到的只是噪声
    const runnable = []
    for (const candidate of transport) {
      if (isNoop(base, candidate)) {
        logLine(`skip ${candidate.name}: 配置与当前一致，没有实际改动`)
        results.push({ ...candidate, ok: false, noop: true, error: '配置与当前一致（无实际改动）' })
      } else {
        runnable.push(candidate)
      }
    }
    const representativeCount = runnable.filter(candidate => firstPerMethod.includes(candidate)).length

    let index = 0
    let successes = 0
    let completed = 0
    let stoppedEarly = false
    const totalPlanned = runnable.length

    // baseline 先单独测：慢站点的真实延迟决定后续候选的超时预算，
    // 固定 10 秒会在 TTFB 3 秒以上的站点上把正常候选判成失败。
    const baselineCandidate = runnable.find(candidate => candidate.method === 'baseline')
    if (baselineCandidate) {
      runnable.splice(runnable.indexOf(baselineCandidate), 1)
      index++
      // baseline 先用宽松预算测，避免慢站点一开始就被 10 秒判死
      const previousTimeout = OPT.timeout
      OPT.timeout = Math.max(OPT.timeout, 20)
      const baselineRun = await runProxyCandidate(baselineCandidate, base, index, totalPlanned)
      OPT.timeout = previousTimeout
      results.push(baselineRun)
      completed++
      if (baselineRun.ok) {
        successes++
      }
      if (baselineRun.ok && Number.isFinite(baselineRun.ttfb)) {
        const needed = Math.ceil((baselineRun.ttfb * 4) / 1000) + 2
        if (needed > OPT.timeout) {
          OPT.timeout = Math.min(30, needed)
          logLine(`baseline ${Math.round(baselineRun.ttfb)}ms，后续超时预算提升到 ${OPT.timeout}s`)
        }
      }
    }

    const queue = [...runnable]
    const worker = async () => {
      while (queue.length > 0 && !stoppedEarly) {
        if (STATE.cancelled) {
          throw new Error('已取消')
        }
        const candidate = queue.shift()
        index++
        try {
          const result = candidate.direct
            ? await runDirect(candidate, index, totalPlanned)
            : await runProxyCandidate(candidate, base, index, totalPlanned)
          results.push(result)
          if (result.ok) {
            successes++
          }
        } catch (e) {
          if (STATE.cancelled) {
            throw e
          }
          logLine(`  ${candidate.name} ERROR ${e.message}`)
          results.push({ ...candidate, ok: false, error: e.message })
        }
        completed++
        // 每种手段的代表都失败时，目标基本不可达，继续测只是重复超时。
        if (successes === 0 && completed >= representativeCount) {
          stoppedEarly = true
          logLine(`前 ${completed} 个候选（覆盖 ${representativeCount} 种手段）全部失败，目标可能不可达，停止继续测量`)
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(OPT.concurrency, runnable.length)) }, worker),
    )

    // 内容一致性：与当前配置返回不同页面的候选（阻断页、错误页、别的站点）不参与评比
    const baselineAny = results.find(item => item.method === 'baseline')
    // 只有 baseline 在 TLS 版本协商上失败时才尝试 1.2 回退；
    // 1.3 正常工作时放宽版本限制没有意义，只会扩大攻击面。
    const tlsMethod = allMethods.find(method => method.id === 'tls')
    if (tlsMethod && baselineAny && !baselineAny.ok && baselineAny.errorKind === 'tls') {
      logLine('baseline 在 TLS 版本协商上失败，追加测试 TLS 1.2 回退')
      const tlsVariants = await tlsMethod.variants(base, ctx)
      for (const variant of tlsVariants) {
        const candidate = makeCandidate(tlsMethod, variant)
        index++
        try {
          const result = await runProxyCandidate(candidate, base, index, totalPlanned + tlsVariants.length)
          results.push(result)
        } catch (e) {
          if (STATE.cancelled) {
            throw e
          }
          logLine(`  ${candidate.name} ERROR ${e.message}`)
          results.push({ ...candidate, ok: false, error: e.message })
        }
      }
    }
    const baselineResult = results.find(item => item.method === 'baseline' && item.ok)
    markContentMismatch(results, baselineResult)

    // 前置动作对照：只做「关闭 ECH / 移除预设 IP」的配置单独测一遍。
    // 否则 sni/dns/cloudflare/nat64 的收益会被算到方法头上，而真正起作用的可能只是关闭了 ECH。
    const controlResults = []
    const controlByKey = new Map()
    const prerequisiteSets = new Map()
    for (const item of results) {
      if (!item.ok || !item.ops) {
        continue
      }
      const { prerequisites, primary } = splitOps(item.ops)
      if (primary.length === 0 || prerequisites.length === 0) {
        continue
      }
      const key = prerequisiteKey(prerequisites)
      if (!prerequisiteSets.has(key)) {
        prerequisiteSets.set(key, prerequisites)
      }
    }
    for (const [key, ops] of prerequisiteSets) {
      const candidate = {
        id: `control-${controlResults.length + 1}`,
        name: `control: 只做前置动作（${describePrerequisite(ops)}）`,
        method: 'control',
        kind: 'transport',
        phase: 'transport',
        risk: 'destructive',
        ops,
        diff: opsToDiff(ops),
        methods: ['control'],
        warning: '这是前置动作的对照配置，用于判断收益来自方法本身还是来自关闭 ECH/移除预设 IP。',
      }
      if (isNoop(base, candidate)) {
        continue
      }
      logLine(`对照: ${candidate.name}`)
      index++
      try {
        const result = await runProxyCandidate(candidate, base, index, totalPlanned + prerequisiteSets.size)
        controlResults.push(result)
        controlByKey.set(key, result)
      } catch (e) {
        if (STATE.cancelled) {
          throw e
        }
        logLine(`  ${candidate.name} ERROR ${e.message}`)
        const failed = { ...candidate, ok: false, error: e.message }
        controlResults.push(failed)
        controlByKey.set(key, failed)
      }
    }
    results.push(...controlResults)
    markContentMismatch(controlResults, baselineResult)

    // 归因：方法候选没有明显超过它的前置对照时，收益属于前置动作
    for (const item of results) {
      if (!item.ok || !item.ops) {
        continue
      }
      const { prerequisites, primary } = splitOps(item.ops)
      if (primary.length === 0 || prerequisites.length === 0) {
        continue
      }
      const control = controlByKey.get(prerequisiteKey(prerequisites))
      if (control && control.ok && !isClearlyBetter(item, control)) {
        item.confounded = true
        item.warning = [
          item.warning,
          `与「只做前置动作（${describePrerequisite(prerequisites)}）」相比没有明显优势，收益不能归因到该方法。`,
        ].filter(Boolean).join(' ')
      }
    }

    snapshot('transport', results)

    const ranked = [...results].sort(rank)
    const bestTransport = ranked.find(item => isEligible(item) && item.kind === 'transport' && !item.bypass)
    const overlayCandidates = []
    if (bestTransport) {
      const overlayMethods = sortByPriority(allMethods.filter(method => method.phase === 'overlay'))
      const bestMethod = { id: bestTransport.method, conflicts: bestTransport.methodConflicts || [], slot: bestTransport.methodSlot }
      for (const method of overlayMethods) {
        if (isConflicting(method, bestMethod)) {
          logLine(`skip overlay ${method.id}: 与 ${bestTransport.method} 互斥`)
          continue
        }
        const variants = await method.variants(base, ctx, bestTransport)
        for (const variant of variants) {
          overlayCandidates.push({ method, variant })
        }
      }
    }
    const totalAll = totalPlanned + overlayCandidates.length
    const overlayResults = []
    for (const { method, variant } of overlayCandidates) {
      if (STATE.cancelled) {
        throw new Error('已取消')
      }
      index++
      const baseCandidate = makeCandidate(method, variant)
      const candidate = {
        ...baseCandidate,
        ops: [...(bestTransport.ops || []), ...(variant.ops || [])],
        diff: deepMerge(bestTransport.diff || {}, baseCandidate.diff || {}),
        risk: maxRisk(bestTransport.risk, baseCandidate.risk),
        warning: [bestTransport.warning, baseCandidate.warning].filter(Boolean).join(' '),
        echOn: bestTransport.echOn,
        methodConflicts: [...new Set([...(bestTransport.methodConflicts || []), ...(baseCandidate.methodConflicts || [])])],
        methodPriority: Math.max(bestTransport.methodPriority || 0, baseCandidate.methodPriority || 0),
        methodSlot: null,
        methods: [...(bestTransport.methods || [bestTransport.method]), method.id],
      }
      candidate.bypass = candidate.risk === 'bypass'
      candidate.destructive = candidate.risk === 'destructive'
      candidate.modifies = candidate.risk === 'modifies'
      try {
        overlayResults.push(await runProxyCandidate(candidate, base, index, totalAll))
      } catch (e) {
        if (STATE.cancelled) {
          throw e
        }
        logLine(`  ${candidate.name} ERROR ${e.message}`)
        overlayResults.push({ ...candidate, ok: false, error: e.message })
      }
    }

    markContentMismatch(overlayResults, baselineResult)
    const all = [...results, ...overlayResults]
    snapshot('overlay', all)

    // 组合求解：overlay 已经把「最佳 transport + 各 overlay 方法」实测过了，
    // 再逐个叠加其余方法在 6 个域名上没有一次收益（纯耗时），因此直接进入 ablation。
    const bestByMethod = new Map()
    for (const result of all) {
      if (!isEligible(result) || result.kind === 'composition') {
        continue
      }
      const previous = bestByMethod.get(result.method)
      if (!previous || rank(result, previous) < 0) {
        bestByMethod.set(result.method, result)
      }
    }
    const methodById = new Map(allMethods.map(method => [method.id, method]))
    const compositionResults = []
    const start = [...all].filter(isEligible).sort(rank)[0]
    if (start && start.ok && !start.bypass && start.kind !== 'composition') {
      let current = start
      const methodsToTry = sortByPriority(allMethods.filter(method => method.id !== 'baseline'))
      logLine(`composition: start ${current.name}`)

      // ablation 局部搜索：逐个去掉已选方法实测，变好就保留，并重新尝试添加。
      const totalForCompositions = totalAll + allMethods.length * 3
      let ablationRounds = 0
      let improved = true
      while (improved && ablationRounds < 2) {
        improved = false
        ablationRounds++
        const currentList = [...(current.methods || [current.method])]
        for (const id of currentList) {
          if (id === 'baseline') {
            continue
          }
          const nextMethods = currentList.filter(item => item !== id)
          if (nextMethods.length === 0) {
            continue
          }
          const candidate = buildComposition(nextMethods, bestByMethod)
          if (!candidate) {
            continue
          }
          candidate.id = `ablate-${nextMethods.join('-')}`
          candidate.name = `ablate: ${nextMethods.join(' + ')}`
          logLine(`ablation: test without ${id}`)
          index++
          const result = await runProxyCandidate(candidate, base, index, totalForCompositions)
          compositionResults.push(result)
          if (!isClearlyBetter(current, result)) {
            current = result
            improved = true
            logLine(`  keep ${result.name}`)
            break
          }
        }
        if (!improved) {
          continue
        }
        let readdMethods = [...(current.methods || [current.method])]
        for (const method of methodsToTry) {
          if (readdMethods.includes(method.id)) {
            continue
          }
          const best = bestByMethod.get(method.id)
          if (!best || !best.ok) {
            continue
          }
          const currentDescriptors = readdMethods.map(id => methodById.get(id)).filter(Boolean)
          if (currentDescriptors.some(existing => isConflicting(existing, method))) {
            continue
          }
          const nextMethods = [...readdMethods, method.id]
          const candidate = buildComposition(nextMethods, bestByMethod)
          if (!candidate) {
            continue
          }
          candidate.id = `readd-${nextMethods.join('-')}`
          candidate.name = `readd: ${nextMethods.join(' + ')}`
          logLine(`readd: test ${candidate.name}`)
          index++
          const result = await runProxyCandidate(candidate, base, index, totalForCompositions)
          compositionResults.push(result)
          if (isClearlyBetter(result, current)) {
            current = result
            readdMethods = result.methods
            improved = true
            logLine(`  keep ${result.name}`)
            break
          }
        }
      }
    }
    markContentMismatch(compositionResults, baselineResult)
    snapshot('ablation', [...all, ...compositionResults])
    all.push(...compositionResults)

    if (OPT.soak > 0) {
      // 只复核冠军；第二名与冠军差在噪声内时一起复核，避免样本数不对等导致的误判。
      const rankedBeforeSoak = [...all].filter(isEligible).sort(rank)
      const soakPool = rankedBeforeSoak.length
        ? rankedBeforeSoak
        : [...all].filter(item => item.ok).sort(rank)
      const targets = soakPool.slice(0, 1)
      const runnerUp = soakPool[1]
      if (runnerUp && targets[0] && isWithinNoise(runnerUp, targets[0])) {
        targets.push(runnerUp)
      }
      if (targets.length > 0) {
        logLine(`stability check: ${targets.length} candidate(s), +${OPT.soak} samples each`)
        for (const target of targets) {
          if (STATE.cancelled) {
            throw new Error('已取消')
          }
          const updated = await soakCandidate(target, base)
          const index2 = all.indexOf(target)
          if (index2 >= 0) {
            all[index2] = updated
          }
        }
      }
    }

    snapshot('soak', all)

    // soak 可能改变排名（复核后原冠军变差）。如果新冠军还没复核，再补一次，
    // 避免最终推荐一个样本数仍为 3、稳定性未知的配置。
    for (let round = 0; round < 2; round++) {
      const champion = [...all].filter(isEligible).sort(rank)[0]
      if (!champion || (champion.samples || []).length > OPT.samples) {
        break
      }
      if (STATE.cancelled) {
        throw new Error('已取消')
      }
      const updated = await soakCandidate(champion, base)
      const index3 = all.indexOf(champion)
      if (index3 >= 0) {
        all[index3] = updated
      }
    }

    const rankedAll = [...all].sort(rank)
    // 未协商 ECH 的候选只能作为兜底：它等价于普通 TLS，不应写成 ECH 方案
    const eligible = rankedAll.filter(isEligible)
    const best = eligible[0] || rankedAll.find(item => item.ok)
    if (!best) {
      throw new Error('没有候选成功')
    }
    // 和当前配置的差距落在噪声内时不改配置：收益不成立，改动只增加风险。
    // 例外是「收紧证书校验」的候选：性能相同也应该采纳，因为它去掉了不安全的豁免。
    const baseline = all.find(item => item.method === 'baseline' && isEligible(item))
    let winner = best
    if (baseline && !isClearlyBetter(best, baseline)) {
      const securityUpgrade = rankedAll.find(item => isEligible(item) && item.tightensSecurity && isWithinNoise(item, baseline))
      winner = securityUpgrade || baseline
    }
    const safe = rankedAll.filter(item => item.ok && !item.bypass && !item.destructive && !item.modifies)
    const bestSafe = safe[0]

    const warnings = []
    if (winner.echFallback) {
      warnings.push('只有 ECH 直连路径能访问该域名，但实际未协商 ECH（普通 TLS），收益来自解析/直连而非加密 SNI。')
    }
    if (winner.warning) {
      warnings.push(winner.warning)
    }
    if (winner.samples && winner.good < winner.samples.length) {
      warnings.push(`采样 ${winner.good}/${winner.samples.length} 成功，稳定性不足。`)
    }
    if (winner.risk === 'bypass') {
      warnings.push('这是直连/白名单方案，属于现有手段的子集，长期稳定性需要复核。')
    } else if (winner.risk === 'destructive') {
      warnings.push('该配置删除了现有规则或能力，属于现有手段的子集，应用前请复核。')
    } else if (winner.risk === 'modifies') {
      warnings.push('该配置覆盖了现有规则，应用前请复核。')
    }
    if (meteredNote) {
      warnings.push(meteredNote)
    }

    logLine(`best: ${winner.name}  code ${winner.code}  ttfb ${Math.round(winner.ttfb)}ms  (${winner.good}/${winner.samples.length} samples)`)
    for (const warning of warnings) {
      logLine(`WARNING: ${warning}`)
    }
    if (bestSafe && bestSafe !== winner) {
      logLine(`safer alternative: ${bestSafe.name}  ttfb ${Math.round(bestSafe.ttfb)}ms  (${bestSafe.good}/${bestSafe.samples.length})`)
    }

    const diff = winner.diff || {}
    const output = { server: diff }
    if (warnings.length > 0) {
      output._evolve = {
        domain: ctx.domain,
        url: OPT.url,
        generatedAt: new Date().toISOString(),
        best: winner.name,
        ttfbMs: Math.round(winner.ttfb),
        samples: { total: winner.samples.length, success: winner.good },
        risk: winner.risk,
        methods: winner.methods || [winner.method],
        stages,
        warnings,
        saferAlternative: bestSafe && bestSafe !== winner
          ? {
              name: bestSafe.name,
              ttfbMs: Math.round(bestSafe.ttfb),
              samples: { total: bestSafe.samples.length, success: bestSafe.good },
              server: bestSafe.diff || {},
            }
          : null,
      }
    }
    return {
      output,
      rows: ROWS,
      methods: allMethods.map(method => ({
        id: method.id,
        title: method.title,
        phase: method.phase,
        risk: method.risk,
        provider: method.provider,
        providerTitle: method.providerTitle,
        conflicts: method.conflicts,
        priority: method.priority,
        slot: method.slot,
      })),
      bestMethods: winner.methods || [winner.method],
      best: winner.name,
      stages,
      warnings,
      safer: bestSafe ? { name: bestSafe.name, ttfbMs: Math.round(bestSafe.ttfb) } : null,
    }
  } finally {
    STATE = null
    WIN = null
    OPT = null
  }
}

function cancelRun () {
  if (!STATE) {
    return
  }
  STATE.cancelled = true
  for (const child of STATE.children) {
    try {
      child.send({ type: 'close' })
    } catch {
      // ignore
    }
    try {
      child.kill()
    } catch {
      // ignore
    }
  }
}

export default {
  install (context) {
    const { win, ipcMain: ipc } = context
    ipc.on('evolve', async (event, arg) => {
      if (!arg || !arg.key) {
        return
      }
      if (arg.key === 'run') {
        if (STATE) {
          send(win, 'error', '已有任务在运行')
          return
        }
        try {
          const result = await runEvolve(arg.options || {}, win)
          send(win, 'done', result)
        } catch (e) {
          send(win, 'error', e.message || String(e))
        }
      } else if (arg.key === 'cancel') {
        cancelRun()
      }
    })
  },
}
