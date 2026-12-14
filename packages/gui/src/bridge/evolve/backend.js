import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { fork, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import electron from '../../electron.js'
import DevSidecar from '@blue-frontier/dev-sidecar'
import log from '../../utils/util.log.gui.js'
import { findMapKey, hasDomainInList, withoutDomain } from './methods/keys.js'
import { applyOps, deepMerge, maxRisk, opsToDiff } from './methods/ops.js'
import { builtinProvider } from './methods/index.js'
import { collectMethods, isConflicting, sortByPriority } from './methods/providers.js'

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
  timeout: 15,
  maxIp: 6,
  range: true,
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

async function curlMeasure (url, proxyPort, timeoutSec) {
  const curlArgs = [
    '-sS',
    '-k',
    '--max-time', String(timeoutSec),
    '--connect-timeout', '8',
    '-o', DEVNULL,
    '-w', '%{http_code} %{time_starttransfer} %{time_total} %{size_download}',
    '-H', 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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
  const ttfb = Number(parts[1] || 0) * 1000
  const total = Number(parts[2] || 0) * 1000
  const size = Number(parts[3] || 0)
  const ok = code >= 200 && code < 400 && size > 0
  return {
    ok,
    code,
    ttfb: Number.isFinite(ttfb) ? ttfb : Infinity,
    total: Number.isFinite(total) ? total : Infinity,
    size,
    error: error ? String(stderr || error.message).trim().slice(-300) : null,
  }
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
    samples,
  }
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
  if (ar !== br) {
    return br - ar
  }
  if (an !== bn) {
    return bn - an
  }
  if (!Number.isFinite(a.ttfb) || !Number.isFinite(b.ttfb)) {
    return 0
  }
  const ttfbDiff = a.ttfb - b.ttfb
  // 测量差在噪声范围内时，用冲突/优先级做确定性裁决。
  if (Math.abs(ttfbDiff) > 5) {
    return ttfbDiff
  }
  const aMethod = { id: a.method, conflicts: a.methodConflicts || [], slot: a.methodSlot }
  const bMethod = { id: b.method, conflicts: b.methodConflicts || [], slot: b.methodSlot }
  if (isConflicting(aMethod, bMethod)) {
    return (b.methodPriority || 0) - (a.methodPriority || 0)
  }
  return ttfbDiff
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
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  STATE.children.add(child)
  let childError = ''
  child.stdout?.on('data', () => {})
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
    await curlMeasure(OPT.url, cfg.port, Math.min(10, OPT.timeout))
    const samples = []
    for (let i = 0; i < count; i++) {
      if (STATE.cancelled) {
        throw new Error('已取消')
      }
      samples.push(await curlMeasure(OPT.url, cfg.port, OPT.timeout))
      if (i < count - 1) {
        await sleep(interval)
      }
    }
    return { samples }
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
  await curlMeasure(OPT.url, null, Math.min(10, OPT.timeout))
  const samples = []
  for (let i = 0; i < count; i++) {
    if (STATE.cancelled) {
      throw new Error('已取消')
    }
    samples.push(await curlMeasure(OPT.url, null, OPT.timeout))
    if (i < count - 1) {
      await sleep(interval)
    }
  }
  return { samples }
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
  const summary = { ...candidate, ...summarize(result.samples) }
  printRow(summary)
  return summary
}

async function runDirect (candidate, index, total) {
  logLine(`[${index}/${total}] ${candidate.name} ...`)
  const result = await measureDirect(OPT.samples, OPT.interval)
  const summary = { ...candidate, ...summarize(result.samples) }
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
      const best = [...list].filter(item => item.ok).sort(rank)[0]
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
    const transport = []
    for (const method of transportMethods) {
      const variants = await method.variants(base, ctx)
      for (const variant of variants) {
        transport.push(makeCandidate(method, variant))
      }
    }

    const results = []
    let index = 0
    const totalPlanned = transport.length
    for (const candidate of transport) {
      if (STATE.cancelled) {
        throw new Error('已取消')
      }
      index++
      try {
        results.push(candidate.direct
          ? await runDirect(candidate, index, totalPlanned)
          : await runProxyCandidate(candidate, base, index, totalPlanned))
      } catch (e) {
        if (STATE.cancelled) {
          throw e
        }
        logLine(`  ${candidate.name} ERROR ${e.message}`)
        results.push({ ...candidate, ok: false, error: e.message })
      }
    }

    snapshot('transport', results)

    const ranked = [...results].sort(rank)
    const bestTransport = ranked.find(item => item.ok && item.kind === 'transport' && !item.bypass)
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

    const all = [...results, ...overlayResults]
    snapshot('overlay', all)

    // 组合求解：以单方法测量结果为依据，从最佳单项出发，
    // 按优先级和互斥关系逐个叠加兼容方法，并实测每个组合。
    const bestByMethod = new Map()
    for (const result of all) {
      if (!result.ok || result.kind === 'composition') {
        continue
      }
      const previous = bestByMethod.get(result.method)
      if (!previous || rank(result, previous) < 0) {
        bestByMethod.set(result.method, result)
      }
    }
    const methodById = new Map(allMethods.map(method => [method.id, method]))
    const compositionResults = []
    const start = [...all].sort(rank)[0]
    if (start && start.ok && !start.bypass && start.kind !== 'composition') {
      let current = start
      let currentMethods = [...(current.methods || [current.method])]
      const methodsToTry = sortByPriority(allMethods.filter(method => method.id !== 'baseline'))
      logLine(`composition: start ${current.name}`)
      for (const method of methodsToTry) {
        if (currentMethods.includes(method.id)) {
          continue
        }
        const best = bestByMethod.get(method.id)
        if (!best || !best.ok) {
          continue
        }
        const currentDescriptors = currentMethods.map(id => methodById.get(id)).filter(Boolean)
        if (currentDescriptors.some(existing => isConflicting(existing, method))) {
          logLine(`  skip ${method.id}: 与当前组合互斥`)
          continue
        }
        const nextMethods = [...currentMethods, method.id]
        const candidate = buildComposition(nextMethods, bestByMethod)
        if (!candidate) {
          continue
        }
        logLine(`  test ${candidate.name}`)
        index++
        const result = await runProxyCandidate(candidate, base, index, totalAll + methodsToTry.length)
        compositionResults.push(result)
        if (rank(result, current) < 0) {
          current = result
          currentMethods = result.methods
          logLine(`  keep ${result.name}`)
        }
      }
      snapshot('greedy', [...all, ...compositionResults])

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
          if (rank(result, current) < 0) {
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
          if (rank(result, current) < 0) {
            current = result
            readdMethods = result.methods
            improved = true
            logLine(`  keep ${result.name}`)
            break
          }
        }
      }
    }
    snapshot('ablation', [...all, ...compositionResults])
    all.push(...compositionResults)

    if (OPT.soak > 0) {
      const targets = [...all].filter(item => item.ok).sort(rank).slice(0, 3)
      if (targets.length > 0) {
        logLine(`stability check: top ${targets.length} candidate(s), +${OPT.soak} samples each`)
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

    const rankedAll = [...all].sort(rank)
    const winner = rankedAll.find(item => item.ok)
    if (!winner) {
      throw new Error('没有候选成功')
    }
    const safe = rankedAll.filter(item => item.ok && !item.bypass && !item.destructive && !item.modifies)
    const bestSafe = safe[0]

    const warnings = []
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
