// 查询当前网络是否按流量计费。
// 决定能不能自动跑 Evolve：一次完整测量约 30–80MB，计费网络上只允许做零字节的诊断探测。
//
// 平台能力：
// - Windows：WinRT 的 GetConnectionCost()，能给出 不计费/固定流量/按量计费/漫游/接近限额
// - Linux：NetworkManager 的 GENERAL.METERED 字段（nmcli），覆盖绝大多数桌面发行版
// - macOS：系统没有命令行接口暴露该状态，只能识别蜂窝接口；精确判断需要原生
//   NWPathMonitor（isExpensive / isConstrained），见文件末尾说明
// - 其它情况一律返回 unknown，由调用方按保守策略处理
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const CACHE_TTL = 60 * 1000

// 蜂窝/拨号类接口：联网本身就按流量计费
const CELLULAR_INTERFACE = /^(?:wwan|ppp|rmnet|cdc-wdm|pdp_ip)/i

const COST_LABELS = {
  unrestricted: '不计费',
  fixed: '固定流量套餐',
  variable: '按量计费',
  unknown: '未知',
}

let cache = null

function baseResult (patch = {}) {
  return {
    platform: process.platform,
    profile: '',
    cost: 'unknown',
    roaming: false,
    approachingDataLimit: false,
    overDataLimit: false,
    metered: false,
    // unknown 与 metered 分开：调用方对自动测量要求两者都为 false
    unknown: true,
    checkedAt: Date.now(),
    ...patch,
  }
}

function meteredResult (patch = {}) {
  return baseResult({ metered: true, unknown: false, ...patch })
}

function unmeteredResult (patch = {}) {
  return baseResult({ metered: false, unknown: false, ...patch })
}

async function run (file, args) {
  const { stdout } = await execFileAsync(file, args, {
    timeout: 5000,
    windowsHide: true,
    maxBuffer: 64 * 1024,
  })
  return String(stdout)
}

// 默认路由接口名；拿不到返回空串
async function defaultInterface () {
  try {
    if (process.platform === 'linux') {
      const stdout = await run('ip', ['-o', 'route', 'show', 'default'])
      const matched = stdout.match(/dev\s+(\S+)/)
      return matched ? matched[1] : ''
    }
    if (process.platform === 'darwin') {
      const stdout = await run('route', ['-n', 'get', 'default'])
      const matched = stdout.match(/interface:\s*(\S+)/)
      return matched ? matched[1] : ''
    }
  } catch {
    // 命令不存在或没有默认路由
  }
  return ''
}

export function parseNmcliMetered (stdout) {
  const value = (String(stdout).match(/GENERAL\.METERED:\s*([^\r\n]*)/) || [])[1] || ''
  const normalized = value.trim().toLowerCase()
  // nmcli 会输出 yes / no / unknown，也可能带 "yes (guessed)"
  if (normalized.startsWith('yes')) {
    return 'metered'
  }
  if (normalized === 'no') {
    return 'unmetered'
  }
  return 'unknown'
}

export function isCellularInterface (name) {
  return CELLULAR_INTERFACE.test(String(name || ''))
}

// extra/ 在开发时是 packages/gui/extra，打包后在 resources/extra（由主进程写入 DS_EXTRA_PATH）
function extraDir () {
  if (process.env.DS_EXTRA_PATH) {
    return process.env.DS_EXTRA_PATH
  }
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '../../extra')
}

export function parseMacPathProbe (stdout) {
  try {
    const parsed = JSON.parse(String(stdout).trim())
    if (!parsed || typeof parsed.expensive !== 'boolean') {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function macProbe () {
  // 只用系统自带的 osascript，不依赖编译产物
  return run('osascript', ['-l', 'JavaScript', path.join(extraDir(), 'mac/net-cost.jxa.js')])
}

const WINDOWS_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$null = [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]',
  '$profile = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()',
  'if (-not $profile) { Write-Output "none|False|False|False|"; exit 0 }',
  '$cost = $profile.GetConnectionCost()',
  'Write-Output ("{0}|{1}|{2}|{3}|{4}" -f $cost.NetworkCostType, $cost.Roaming, $cost.ApproachingDataLimit, $cost.OverDataLimit, $profile.ProfileName)',
].join('\n')

async function detectWindows () {
  const stdout = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT])
  const [cost = '', roaming = '', nearLimit = '', overLimit = '', profile = ''] = stdout.trim().split('|')
  const costType = cost.trim().toLowerCase()
  if (!costType || costType === 'none') {
    return baseResult()
  }
  const isRoaming = roaming.trim().toLowerCase() === 'true'
  const patch = {
    profile: profile.trim(),
    cost: costType,
    roaming: isRoaming,
    approachingDataLimit: nearLimit.trim().toLowerCase() === 'true',
    overDataLimit: overLimit.trim().toLowerCase() === 'true',
  }
  // Fixed / Variable 是 Windows 给出的计费标记：固定流量套餐、按量计费或移动数据
  if (costType === 'fixed' || costType === 'variable' || isRoaming) {
    return meteredResult(patch)
  }
  if (costType === 'unrestricted') {
    return unmeteredResult(patch)
  }
  return baseResult(patch)
}

async function detectLinux () {
  const iface = await defaultInterface()
  if (isCellularInterface(iface)) {
    return meteredResult({ profile: iface, cost: 'variable' })
  }
  try {
    const stdout = await run('nmcli', ['-t', '-f', 'GENERAL.METERED', 'device', 'show', iface || ''])
    const verdict = parseNmcliMetered(stdout)
    if (verdict === 'metered') {
      return meteredResult({ profile: iface, cost: 'fixed' })
    }
    if (verdict === 'unmetered') {
      return unmeteredResult({ profile: iface, cost: 'unrestricted' })
    }
  } catch {
    // 没有 NetworkManager（systemd-networkd / 服务器环境）：无法判断
  }
  return baseResult({ profile: iface })
}

async function detectMac () {
  const iface = await defaultInterface()
  // iPhone 通过 USB/蓝牙共享会走 pdp_ip*，这种必定计费。
  if (isCellularInterface(iface)) {
    return meteredResult({ profile: iface, cost: 'variable' })
  }
  // 系统自带的 osascript 跑 JXA，不需要编译或分发任何二进制。
  // 脚本不可用（策略禁用 osascript 等）时保持 unknown：
  // Wi-Fi 热点在系统里就是普通 en0，没有其它接口能判断是否计费。
  try {
    const probed = parseMacPathProbe(await macProbe())
    if (probed) {
      const patch = { profile: iface }
      if (probed.expensive || probed.constrained) {
        return meteredResult({ ...patch, cost: 'fixed' })
      }
      return unmeteredResult({ ...patch, cost: 'unrestricted' })
    }
  } catch {
    // osascript 不可用或脚本缺失
  }
  return baseResult({ profile: iface })
}

export async function getNetworkCost ({ force = false } = {}) {
  if (!force && cache && Date.now() - cache.checkedAt < CACHE_TTL) {
    return cache
  }
  try {
    if (process.platform === 'win32') {
      cache = await detectWindows()
    } else if (process.platform === 'linux') {
      cache = await detectLinux()
    } else if (process.platform === 'darwin') {
      cache = await detectMac()
    } else {
      cache = baseResult()
    }
  } catch {
    // 查询失败按 unknown 处理，由调用方决定是否保守
    cache = baseResult()
  }
  return cache
}

// 自动测量才允许在计费网络上跑的条件：探测不产生响应体流量。
export function allowsAutomaticMeasure (net) {
  return !!net && !net.metered && !net.unknown
}

export function describeNetworkCost (net) {
  if (!net || net.unknown) {
    return '网络计费状态未知'
  }
  const parts = [COST_LABELS[net.cost] || net.cost]
  if (net.roaming) {
    parts.push('漫游')
  }
  if (net.approachingDataLimit) {
    parts.push('接近流量上限')
  }
  if (net.overDataLimit) {
    parts.push('已超流量上限')
  }
  return parts.join('，')
}

// macOS 精确判断的后续方案：随 GUI 编译一个很小的 Swift 辅助程序，
// 用 NWPathMonitor 读取 isExpensive / isConstrained（低数据模式），
// 由它输出 "expensive|constrained"，Node 侧按普通子进程调用。
// 需要 macOS CI runner 上编译，且签名随主程序一起做；在补齐之前，macOS 保持 unknown。
