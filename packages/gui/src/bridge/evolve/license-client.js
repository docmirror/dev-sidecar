// GUI 主进程内的订阅许可证客户端：激活、本地验签、设备指纹，以及向激活服务申请下载引擎字节码包。
// 许可证校验的最终防线仍在闭源字节码引擎内；这里用于在引擎下载前完成激活/状态展示。
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const LICENSE_PUBLIC_KEY_SPKI_BASE64 = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJJKxIGZ+bjiqKcCZO8DqT3TQKtWv8DhwzzqD/iecLvXyuDY0RsHIKIbYrbIeI9920UQlSJ+MOxN3hUp6yffBRg=='
const DEFAULT_LICENSE_ENDPOINT = 'https://evolve-activate.bestar.de5.net/api/license'
const DEFAULT_ENGINE_ENDPOINT = 'https://evolve-activate.bestar.de5.net/api/engine'
const LICENSE_FILE = 'evolve-license.json'

let cachedPublicKey = null
let cachedDeviceId = null

function publicKey () {
  if (!cachedPublicKey) {
    cachedPublicKey = crypto.createPublicKey({
      key: Buffer.from(LICENSE_PUBLIC_KEY_SPKI_BASE64, 'base64'),
      format: 'der',
      type: 'spki',
    })
  }
  return cachedPublicKey
}

export function licenseFilePath () {
  return path.join(os.homedir(), '.dev-sidecar', LICENSE_FILE)
}

function readMachineRawId () {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'reg',
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 },
      )
      const m = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/i)
      if (m) {
        return m[1]
      }
    } else if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 5000 })
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)
      if (m) {
        return m[1]
      }
    } else {
      for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const value = fs.readFileSync(file, 'utf8').trim()
          if (value) {
            return value
          }
        } catch {}
      }
    }
  } catch {}
  return `${os.hostname()}|${process.platform}|${process.arch}`
}

export function getDeviceId () {
  if (!cachedDeviceId) {
    const raw = String(readMachineRawId() || '').trim().toLowerCase()
    cachedDeviceId = crypto.createHash('sha256').update(`ds-evolve-device-v1:${raw}`).digest('hex')
  }
  return cachedDeviceId
}

function fail (code, message) {
  return { ok: false, licensed: false, error: code, code, message }
}

function formatTime (unixSec) {
  return new Date(unixSec * 1000).toISOString()
}

export function verifyLicenseToken (token, { now = Date.now(), deviceId = getDeviceId() } = {}) {
  if (typeof token !== 'string') {
    return fail('INVALID_TOKEN', '许可证无效或已损坏，请重新激活')
  }
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return fail('INVALID_TOKEN', '许可证格式不正确，请重新激活')
  }
  let payload
  let signature
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    signature = Buffer.from(parts[2], 'base64url')
  } catch {
    return fail('INVALID_TOKEN', '许可证内容无法解析，请重新激活')
  }
  let valid = false
  try {
    valid = crypto.verify(
      'sha256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      { key: publicKey(), dsaEncoding: 'ieee-p1363' },
      signature,
    )
  } catch {
    valid = false
  }
  if (!valid) {
    return fail('INVALID_TOKEN', '许可证签名无效，请重新激活')
  }
  if (
    !payload || payload.v !== 1
    || typeof payload.lid !== 'string' || !payload.lid
    || typeof payload.did !== 'string' || !/^[0-9a-f]{64}$/.test(payload.did)
    || typeof payload.plan !== 'string'
    || !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)
  ) {
    return fail('INVALID_TOKEN', '许可证字段不完整，请重新激活')
  }
  if (payload.did !== deviceId) {
    return fail('DEVICE_MISMATCH', '此许可证属于其他设备，请在本机使用卡密重新激活')
  }
  if (payload.exp * 1000 <= now) {
    return {
      ...fail('EXPIRED', `订阅已于 ${formatTime(payload.exp)} 过期，请购买新卡密后重新激活续费`),
      expiredAt: formatTime(payload.exp),
    }
  }
  return {
    ok: true,
    licensed: true,
    payload,
    plan: payload.plan,
    licenseId: payload.lid,
    expiresAt: formatTime(payload.exp),
    expiresAtUnix: payload.exp,
    remainingDays: Math.max(0, Math.ceil((payload.exp * 1000 - now) / 86400000)),
  }
}

export function readStoredToken () {
  try {
    const data = JSON.parse(fs.readFileSync(licenseFilePath(), 'utf8'))
    return typeof data.token === 'string' ? data.token : null
  } catch {
    return null
  }
}

export function getLicenseStatus () {
  const token = readStoredToken()
  if (!token) {
    return fail('NOT_ACTIVATED', '尚未激活订阅，请使用卡密激活')
  }
  return verifyLicenseToken(token)
}

function writeLicenseFile (token) {
  const file = licenseFilePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ token, savedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 })
  try {
    fs.chmodSync(file, 0o600)
  } catch {}
}

export async function activateLicense (code) {
  const trimmed = String(code || '').trim()
  if (!trimmed) {
    return fail('INVALID_CODE', '请输入卡密')
  }
  const deviceId = getDeviceId()
  let res
  try {
    res = await fetch(String(process.env.DS_EVOLVE_LICENSE_ENDPOINT || DEFAULT_LICENSE_ENDPOINT).trim(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'activate', code: trimmed, deviceId }),
      signal: AbortSignal.timeout(20000),
    })
  } catch (e) {
    const reason = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? '请求超时' : (e.message || '网络错误')
    return fail('NETWORK_ERROR', `无法连接激活服务（${reason}），请检查网络后重试`)
  }
  let body = null
  const text = await res.text()
  try {
    body = JSON.parse(text)
  } catch {}
  if (!body || typeof body !== 'object') {
    return fail('SERVER_ERROR', `激活服务返回异常（HTTP ${res.status}），请稍后重试`)
  }
  if (!res.ok || !body.ok) {
    return fail(body.error || 'ACTIVATION_FAILED', body.message || '激活失败，请稍后重试')
  }
  const check = verifyLicenseToken(body.token, { deviceId })
  if (!check.ok) {
    return check
  }
  writeLicenseFile(body.token)
  return { ...check, ok: true, renewed: Boolean(body.renewed) }
}

export async function fetchEngineZip (platformKey, token) {
  const endpoint = String(process.env.DS_EVOLVE_ENGINE_ENDPOINT || DEFAULT_ENGINE_ENDPOINT).trim()
  const url = `${endpoint}?platform=${encodeURIComponent(platformKey)}`
  let res
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(120000),
    })
  } catch (e) {
    const reason = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? '请求超时' : (e.message || '网络错误')
    throw new Error(`无法连接引擎下载服务（${reason}）`)
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const data = await res.json()
      if (data && data.message) {
        message = data.message
      }
    } catch {}
    throw new Error(`下载引擎失败：${message}`)
  }
  const encodedManifest = res.headers.get('x-engine-manifest')
  if (!encodedManifest) {
    throw new Error('引擎下载响应缺少签名清单，已拒绝该文件')
  }
  let manifest
  try {
    manifest = JSON.parse(Buffer.from(encodedManifest, 'base64url').toString('utf8'))
  } catch {
    throw new Error('引擎签名清单无法解析，已拒绝该文件')
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('引擎签名清单格式无效，已拒绝该文件')
  }
  const zip = Buffer.from(await res.arrayBuffer())
  return { zip, manifest }
}
