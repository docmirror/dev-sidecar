// 负责确保本地有经过 ML-DSA-65 签名清单校验的 ds-evolve 字节码引擎目录。
// 引擎由激活服务在订阅有效时从私有 Release 代理下载，不在安装包里分发。
// 信任链：内置公钥验签清单 -> 校验 zip 哈希 -> 解压 -> 校验目录树哈希 -> 缓存清单供离线复核。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractZip } from './engine-package.js'
import { fetchEngineZip, getLicenseStatus, readStoredToken } from './license-client.js'
import {
  compareEngineVersions,
  verifyEngine,
  verifyEngineArchive,
  verifyEngineManifest,
} from './verify.js'

export const PLATFORM_KEY = `${process.platform}-${process.arch}`
export const ENGINE_ENTRY = path.join('bin', 'evolve.cjs')
const MANIFEST_SUFFIX = '.manifest.json'
const MAX_MANIFEST_BYTES = 16 * 1024

export function engineCacheDir () {
  return path.join(os.homedir(), '.dev-sidecar', 'evolve-engine', PLATFORM_KEY)
}

export function engineManifestPath (dir) {
  return `${dir}${MANIFEST_SUFFIX}`
}

function readManifestFile (file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_MANIFEST_BYTES) {
      return null
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function validateCachedEngine (dir, manifestFile = engineManifestPath(dir)) {
  const manifest = readManifestFile(manifestFile)
  if (!manifest) {
    return { ok: false, error: `本地 Evolve 引擎缺少签名清单，需要重新下载: ${manifestFile}` }
  }
  const verified = verifyEngine(dir, manifest, { platformKey: PLATFORM_KEY })
  if (!verified.ok) {
    return verified
  }
  return {
    ok: true,
    dir,
    entry: path.join(dir, ENGINE_ENTRY),
    version: manifest.version,
    manifest,
  }
}

function assertNotDowngrade (previous, next) {
  if (!previous) {
    return
  }
  const checked = verifyEngineManifest(previous, { platformKey: PLATFORM_KEY })
  if (!checked.ok) {
    return
  }
  if (compareEngineVersions(next.version, previous.version) < 0) {
    throw new Error(`服务器返回的引擎版本 ${next.version} 低于本地已安装版本 ${previous.version}，已拒绝降级`)
  }
}

export async function ensureEngine ({ force = false } = {}) {
  if (process.env.DS_EVOLVE_DIR) {
    const dir = process.env.DS_EVOLVE_DIR
    const manifestFile = process.env.DS_EVOLVE_MANIFEST || engineManifestPath(dir)
    const verified = validateCachedEngine(dir, manifestFile)
    if (!verified.ok) {
      return { ok: false, error: verified.error }
    }
    return verified
  }

  const dir = engineCacheDir()
  const manifestPath = engineManifestPath(dir)
  if (!force) {
    const cached = validateCachedEngine(dir, manifestPath)
    if (cached.ok) {
      return cached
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

  let payload
  try {
    payload = await fetchEngineZip(PLATFORM_KEY, token)
  } catch (e) {
    return { ok: false, error: e.message || '下载引擎失败' }
  }

  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`
  const manifestTmp = `${manifestPath}.tmp-${process.pid}-${Date.now()}`
  try {
    const manifestCheck = verifyEngineManifest(payload.manifest, { platformKey: PLATFORM_KEY })
    if (!manifestCheck.ok) {
      throw new Error(manifestCheck.error)
    }
    assertNotDowngrade(readManifestFile(manifestPath), payload.manifest)
    const archiveCheck = verifyEngineArchive(payload.zip, payload.manifest)
    if (!archiveCheck.ok) {
      throw new Error(archiveCheck.error)
    }
    // 只有 zip 哈希与签名清单一致后才解析压缩包
    extractZip(payload.zip, tmp)
    const verified = verifyEngine(tmp, payload.manifest, { platformKey: PLATFORM_KEY })
    if (!verified.ok) {
      throw new Error(verified.error)
    }
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    fs.writeFileSync(manifestTmp, `${JSON.stringify(payload.manifest, null, 2)}\n`, { mode: 0o600 })
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(manifestPath, { force: true })
    fs.renameSync(tmp, dir)
    fs.renameSync(manifestTmp, manifestPath)
    return {
      ok: true,
      dir,
      entry: path.join(dir, ENGINE_ENTRY),
      version: payload.manifest.version,
      manifest: payload.manifest,
    }
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.rmSync(manifestTmp, { force: true })
    return { ok: false, error: `引擎下载或校验失败：${e.message || e}` }
  }
}
