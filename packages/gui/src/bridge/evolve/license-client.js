// GUI 主进程内的订阅许可证客户端：激活、本地验签、设备指纹，以及向激活服务申请下载引擎字节码包。
// 许可证校验的最终防线仍在闭源字节码引擎内；这里用于在引擎下载前完成激活/状态展示。
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const LICENSE_PUBLIC_KEY_SPKI_BASE64 = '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'
const DEFAULT_LICENSE_ENDPOINT = 'https://evolve-activate.bestar.de5.net/api/license'
const DEFAULT_ENGINE_ENDPOINT = 'https://evolve-activate.bestar.de5.net/api/engine'
const LICENSE_TOKEN_VERSION = 'v2'
const LICENSE_SIGNATURE_ALGORITHM = 'ML-DSA-65'
const LICENSE_SIGNATURE_BYTES = 3309
const LICENSE_FILE = 'evolve-license.json'

let cachedPublicKey = null
let cachedDeviceId = null

function publicKey () {
  if (!cachedPublicKey) {
    const key = crypto.createPublicKey({
      key: Buffer.from(LICENSE_PUBLIC_KEY_SPKI_BASE64, 'base64'),
      format: 'der',
      type: 'spki',
    })
    if (key.asymmetricKeyType !== 'ml-dsa-65') {
      throw new Error(`许可证验签公钥必须是 ${LICENSE_SIGNATURE_ALGORITHM}`)
    }
    cachedPublicKey = key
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
  if (parts.length !== 3 || parts[0] !== LICENSE_TOKEN_VERSION) {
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
    valid = signature.length === LICENSE_SIGNATURE_BYTES && crypto.verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`),
      publicKey(),
      signature,
    )
  } catch {
    valid = false
  }
  if (!valid) {
    return fail('INVALID_TOKEN', '许可证签名无效，请重新激活')
  }
  if (
    !payload || payload.v !== 2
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
  const fetchLicensed = async (action, label) => {
    let res
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, platform: platformKey, action }),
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
      throw new Error(`${label}失败：${message}`)
    }
    return res
  }

  const manifestRes = await fetchLicensed('manifest', '获取引擎签名清单')
  let manifestPayload
  try {
    manifestPayload = await manifestRes.json()
  } catch {
    throw new Error('引擎签名清单无法解析，已拒绝该文件')
  }
  const manifest = manifestPayload && manifestPayload.manifest
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('引擎签名清单格式无效，已拒绝该文件')
  }

  const zipRes = await fetchLicensed('download', '下载引擎')
  const zip = Buffer.from(await zipRes.arrayBuffer())
  return { zip, manifest }
}
