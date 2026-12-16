// 负责确保本地有经过目录树哈希校验的 ds-evolve 字节码引擎目录。
// 引擎由激活服务在订阅有效时从私有 Release 代理下载，不在安装包里分发。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractZip } from './engine-package.js'
import { fetchEngineZip, getLicenseStatus, readStoredToken } from './license-client.js'
import { verifyEngine } from './verify.js'

export const PLATFORM_KEY = `${process.platform}-${process.arch}`
export const ENGINE_ENTRY = path.join('bin', 'evolve.cjs')

export function engineCacheDir () {
  return path.join(os.homedir(), '.dev-sidecar', 'evolve-engine', PLATFORM_KEY)
}

export async function ensureEngine ({ force = false } = {}) {
  if (process.env.DS_EVOLVE_DIR) {
    const dir = process.env.DS_EVOLVE_DIR
    const verified = verifyEngine(dir)
    if (!verified.ok) {
      return { ok: false, error: verified.error }
    }
    return { ok: true, dir, entry: path.join(dir, ENGINE_ENTRY) }
  }

  const dir = engineCacheDir()
  if (!force) {
    const cached = verifyEngine(dir)
    if (cached.ok) {
      return { ok: true, dir, entry: path.join(dir, ENGINE_ENTRY) }
    }
  }

  const status = getLicenseStatus()
  if (!status.ok) {
    return { ok: false, error: status.message }
  }
  const token = readStoredToken()
  if (!token) {
    return { ok: false, error: '尚未激活订阅，请使用卡密激活' }
  }

  let buf
  try {
    buf = await fetchEngineZip(PLATFORM_KEY, token)
  } catch (e) {
    return { ok: false, error: e.message || '下载引擎失败' }
  }

  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`
  try {
    extractZip(buf, tmp)
    const verified = verifyEngine(tmp)
    if (!verified.ok) {
      throw new Error(verified.error)
    }
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    fs.renameSync(tmp, dir)
    return { ok: true, dir, entry: path.join(dir, ENGINE_ENTRY) }
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true })
    return { ok: false, error: `引擎下载或校验失败：${e.message || e}` }
  }
}
