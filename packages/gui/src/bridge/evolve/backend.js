import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import dns from 'node:dns'
import { fileURLToPath } from 'node:url'
import { fork, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import electron from '../../electron.js'
import log from '../../utils/util.log.gui.js'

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

function keyMatches (key, host) {
  if (key === host) {
    return true
  }
  if (key === `*.${host}` || key === `*${host}`) {
    return true
  }
  let re = null
  if (key.startsWith('^')) {
    re = key
  } else if (key.includes('*')) {
    const escaped = key
      .replace(/\\/g, '\\\\')
      .replace(/\./g, '\\.')
      .replace(/\*/g, '.*')
    re = `^${escaped}$`
  } else {
    return false
  }
  try {
    return new RegExp(re).test(host)
  } catch {
    return false
  }
}

function findMapKey (map, host) {
  for (const key of Object.keys(map || {})) {
    if (keyMatches(key, host)) {
      return key
    }
  }
  return null
}

function findPathKey (rules, url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const p = u.pathname + u.search
  for (const key of Object.keys(rules || {})) {
    try {
      if (new RegExp(key).test(p)) {
        return key
      }
    } catch {
      // ignore
    }
  }
  return null
}

function hasDomainInList (list, host) {
  return (list || []).some(item => keyMatches(item, host))
}

function withoutDomain (list, host) {
  return (list || []).filter(item => !keyMatches(item, host))
}

function deepMerge (a, b) {
  const out = Array.isArray(a) ? [...a] : { ...(a || {}) }
  for (const [key, value] of Object.entries(b || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = deepMerge(out[key], value)
    } else {
      out[key] = Array.isArray(value) ? [...value] : value
    }
  }
  return out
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
  return a.ttfb - b.ttfb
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
  candidate.mutate(cfg)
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
    risk: !!(result.bypass || result.destructive || result.modifies),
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
  const tag = (result.bypass || result.destructive || result.modifies) ? ' [risk]' : ''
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
  return { domain, hostKey, presetKey, mappingKey, echHas, echWithout, echWith, echPreSetWith, presetMap }
}

function buildTransportCandidates (base, ctx) {
  const candidates = []
  const { domain, hostKey, presetKey, mappingKey } = ctx

  candidates.push({ id: 'baseline', name: 'baseline (current config)', kind: 'transport', echOn: ctx.echHas, mutate () {}, diff: {} })

  candidates.push({
    id: 'direct',
    name: 'direct (no proxy)',
    kind: 'direct',
    direct: true,
    bypass: true,
    warning: '直连会绕过 sidecar 的 MITM，现有 intercepts（镜像、脚本、缓存）对该域名不再生效；直连在受限网络中通常不稳定，需要长时间复核。',
    echOn: false,
    diff: { whiteList: { [domain]: true } },
  })

  candidates.push({
    id: 'whitelist',
    name: 'sidecar whitelist (tunnel)',
    kind: 'transport',
    bypass: true,
    warning: '白名单会绕过 MITM，现有 intercepts（镜像、脚本、缓存）对该域名不再生效；需要复核直连稳定性。',
    echOn: false,
    mutate (cfg) {
      cfg.whiteList[domain] = true
    },
    diff: { whiteList: { [domain]: true } },
  })

  if (ctx.echHas) {
    candidates.push({
      id: 'ech-off',
      name: 'ECH off',
      kind: 'transport',
      destructive: true,
      warning: '会从 ECH 域名列表移除该域名，可能降低对 SNI 阻断的抵抗能力。',
      echOn: false,
      mutate (cfg) {
        cfg.dns.ech.domains = [...ctx.echWithout]
      },
      diff: { dns: { ech: { domains: [...ctx.echWithout] } } },
    })
  } else {
    candidates.push({
      id: 'ech-on',
      name: 'ECH on',
      kind: 'transport',
      modifies: true,
      warning: '会把该域名加入 ECH 列表，强制走 ECH DNS/直连路径；域名不支持 ECH 时会退化为普通 TLS，需复核。',
      echOn: true,
      mutate (cfg) {
        cfg.dns.ech.domains = [...ctx.echWith]
      },
      diff: { dns: { ech: { domains: [...ctx.echWith] } } },
    })
  }

  for (const sni of ['baidu.com', 'g.cn', 'www.baidu.com', '']) {
    for (const insecure of [false, true]) {
      const id = `sni-${sni || 'none'}${insecure ? '-insecure' : ''}`
      const action = { sni }
      if (insecure) {
        action.unVerifySsl = true
      }
      candidates.push({
        id,
        name: id,
        kind: 'transport',
        destructive: true,
        modifies: true,
        warning: `会关闭该域名的 ECH，并把默认 SNI 覆盖为 ${sni || '关闭 SNI'}；其它路径需要复核。`,
        echOn: false,
        mutate (cfg) {
          cfg.dns.ech.domains = [...ctx.echWithout]
          const rules = { ...(cfg.intercepts[hostKey] || {}) }
          rules['.*'] = { ...(rules['.*'] || {}), ...action }
          cfg.intercepts[hostKey] = rules
        },
        diff: {
          intercepts: { [hostKey]: { '.*': action } },
          dns: { ech: { domains: [...ctx.echWithout] } },
        },
      })
    }
  }

  for (const provider of Object.keys(base.dns.providers || {})) {
    candidates.push({
      id: `dns-${provider}`,
      name: `dns ${provider}`,
      kind: 'transport',
      destructive: true,
      warning: `会删除该域名的预设 IP 并关闭 ECH，改用 DNS ${provider}；解析结果和其它路径需要复核。`,
      echOn: false,
      mutate (cfg) {
        cfg.dns.ech.domains = [...ctx.echWithout]
        if (ctx.presetKey) {
          delete cfg.preSetIpList[ctx.presetKey]
        }
        cfg.dns.mapping[mappingKey] = provider
      },
      diff: deepMerge(
        { dns: { mapping: { [mappingKey]: provider }, ech: { domains: [...ctx.echWithout] } } },
        ctx.presetKey ? { preSetIpList: { [ctx.presetKey]: null } } : {},
      ),
    })
  }

  candidates.push({
    id: 'dns-family-4',
    name: 'dns family IPv4',
    kind: 'transport',
    modifies: true,
    warning: '会为该域名固定使用 IPv4 解析，需复核其它路径和 IPv6 环境。',
    echOn: ctx.echHas,
    mutate (cfg) {
      if (!cfg.dns.familyMapping) {
        cfg.dns.familyMapping = {}
      }
      cfg.dns.familyMapping[mappingKey] = '4'
    },
    diff: { dns: { familyMapping: { [mappingKey]: '4' } } },
  })

  if (base.setting && base.setting.allowTls12 !== true) {
    candidates.push({
      id: 'tls12',
      name: 'allow TLS 1.2',
      kind: 'transport',
      modifies: true,
      warning: '会放宽 TLS 版本限制，可能降低安全性；仅在目标站点不支持更高版本时使用。',
      echOn: ctx.echHas,
      mutate (cfg) {
        cfg.setting.allowTls12 = true
      },
      diff: { setting: { allowTls12: true } },
    })
  }

  const ruleKey = findPathKey(base.intercepts[hostKey], OPT.url)
  const rule = ruleKey ? base.intercepts[hostKey][ruleKey] : null
  if (rule && rule.proxy) {
    candidates.push({
      id: 'proxy-off',
      name: 'remove matching proxy rule',
      kind: 'transport',
      destructive: true,
      warning: '会删除该 URL 命中的现有 proxy 规则，镜像/缓存/脚本等能力可能丢失；其它路径需要复核。',
      echOn: ctx.echHas,
      mutate (cfg) {
        delete cfg.intercepts[hostKey][ruleKey]
      },
      diff: { intercepts: { [hostKey]: { [ruleKey]: null } } },
    })
    const backups = Array.isArray(rule.backup) ? rule.backup : []
    backups.forEach((backup, index) => {
      const target = String(backup)
      candidates.push({
        id: `proxy-backup-${index + 1}`,
        name: `proxy backup ${index + 1}`,
        kind: 'transport',
        destructive: true,
        warning: '会替换该 URL 的 proxy 目标并删除原备份列表；其它路径需要复核。',
        echOn: ctx.echHas,
        mutate (cfg) {
          const next = { ...rule, proxy: target }
          delete next.backup
          cfg.intercepts[hostKey][ruleKey] = next
        },
        diff: { intercepts: { [hostKey]: { [ruleKey]: { proxy: target, backup: null } } } },
      })
    })
  }

  const nat64 = base.dns.nat64 || {}
  if (nat64.enabled && nat64.prefix && !hasDomainInList(nat64.domains, domain)) {
    const nat64With = [...(nat64.domains || []), domain]
    candidates.push({
      id: 'nat64',
      name: 'NAT64 + ECH',
      kind: 'transport',
      destructive: true,
      warning: '会为该域名启用 NAT64，需要确认 NAT64 网关可用且其它路径不受影响。',
      echOn: true,
      mutate (cfg) {
        cfg.dns.nat64.domains = nat64With
      },
      diff: { dns: { nat64: { domains: nat64With } } },
    })
  }

  return candidates
}

function presetDiffFor (ctx, ip) {
  const diff = {}
  for (const old of Object.keys(ctx.presetMap)) {
    diff[old] = null
  }
  diff[ip] = true
  return diff
}

async function resolveIps (ctx) {
  const set = new Set(Object.keys(ctx.presetMap))
  try {
    const v4 = await dns.promises.resolve4(ctx.domain)
    v4.forEach(ip => set.add(ip))
  } catch {
    // ignore
  }
  return [...set]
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

  try {
    const base = loadBase()
    const ctx = buildContext(base)
    logLine(`domain: ${OPT.domain}`)
    logLine(`url:    ${OPT.url}`)
    logLine(`samples: ${OPT.samples}  soak: ${OPT.soak}`)

    const transport = buildTransportCandidates(base, ctx)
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

    const ranked = [...results].sort(rank)
    const bestTransport = ranked.find(item => item.ok && item.kind === 'transport' && !item.bypass)
    const ipResults = []
    if (bestTransport) {
      const ips = await resolveIps(ctx)
      const maxIp = Math.max(0, OPT.maxIp)
      logLine(`best transport: ${bestTransport.name}; testing ${Math.min(ips.length, maxIp)} preset IP(s)`)
      for (const ip of ips.slice(0, maxIp)) {
        if (STATE.cancelled) {
          throw new Error('已取消')
        }
        index++
        const preset = presetDiffFor(ctx, ip)
        let diff = deepMerge(clone(bestTransport.diff || {}), { preSetIpList: { [ctx.presetKey]: preset } })
        if (bestTransport.echOn) {
          diff = deepMerge(diff, { dns: { ech: { preSetIpDomains: [...ctx.echPreSetWith] } } })
        }
        const candidate = {
          id: `ip-${ip}`,
          name: `ip ${ip}`,
          kind: 'ip',
          modifies: true,
          destructive: !!bestTransport.destructive,
          warning: [bestTransport.warning, `会把该域名的预设 IP 列表替换为 ${ip}；其它路径需要复核。`].filter(Boolean).join(' '),
          echOn: bestTransport.echOn,
          mutate (cfg) {
            bestTransport.mutate(cfg)
            cfg.preSetIpList[ctx.presetKey] = { [ip]: true }
            if (bestTransport.echOn) {
              cfg.dns.ech.preSetIpDomains = [...ctx.echPreSetWith]
            }
          },
          diff,
        }
        try {
          ipResults.push(await runProxyCandidate(candidate, base, index, totalPlanned + Math.min(ips.length, maxIp)))
        } catch (e) {
          if (STATE.cancelled) {
            throw e
          }
          logLine(`  ${candidate.name} ERROR ${e.message}`)
          ipResults.push({ ...candidate, ok: false, error: e.message })
        }
      }
    }

    const all = [...results, ...ipResults]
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
    if (winner.bypass) {
      warnings.push('这是直连/白名单方案，属于现有手段的子集，长期稳定性需要复核。')
    } else if (winner.destructive) {
      warnings.push('该配置删除了现有规则或能力，属于现有手段的子集，应用前请复核。')
    } else if (winner.modifies) {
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
        risk: winner.bypass ? 'bypass' : winner.destructive ? 'destructive' : winner.modifies ? 'modifies' : 'none',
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
      best: winner.name,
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
