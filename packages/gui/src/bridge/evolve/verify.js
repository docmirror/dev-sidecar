// ds-evolve 引擎的信任根：GUI 内置 ML-DSA-65（FIPS 204）公钥，只信任用对应私钥签名的引擎清单。
// 清单绑定平台、版本、zip 哈希与解压后的目录树哈希；私钥只在 ds-evolve 发布流水线持有，
// 激活服务只转发签名清单与引擎包，无法伪造或替换可执行字节码。
// 清单签名格式：base64url(ML-DSA-65(canonicalEngineManifest(manifest)))，签名 3309 字节。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const ENGINE_PUBLIC_KEY_SPKI_BASE64 = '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'
export const ENGINE_MANIFEST_SCHEMA = 2
export const ENGINE_SIGNATURE_ALGORITHM = 'ML-DSA-65'
export const MIN_ENGINE_VERSION = '0.4.0'

const SIGNATURE_BYTES = 3309
const HASH_RE = /^[0-9a-f]{64}$/
const PLATFORM_RE = /^[a-z0-9]+-[a-z0-9]+$/
const VERSION_RE = /^[a-z0-9][\w.+-]{0,63}$/i
const SEMVER_CORE_RE = /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/

let cachedPublicKey = null

function publicKey () {
  if (!cachedPublicKey) {
    const key = crypto.createPublicKey({
      key: Buffer.from(ENGINE_PUBLIC_KEY_SPKI_BASE64, 'base64'),
      format: 'der',
      type: 'spki',
    })
    if (key.asymmetricKeyType !== 'ml-dsa-65') {
      throw new Error('内置引擎验签公钥必须是 ML-DSA-65')
    }
    cachedPublicKey = key
  }
  return cachedPublicKey
}

export function compareEngineVersions (a, b) {
  const ma = SEMVER_CORE_RE.exec(String(a || ''))
  const mb = SEMVER_CORE_RE.exec(String(b || ''))
  if (!ma || !mb) {
    throw new Error(`引擎版本格式非法: ${a} / ${b}`)
  }
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i])
    if (diff !== 0) {
      return diff < 0 ? -1 : 1
    }
  }
  return 0
}

export function canonicalEngineManifest (manifest) {
  const { schema, algorithm, version, platform, archiveSha256, archiveSize, treeSha256 } = manifest || {}
  if (schema !== ENGINE_MANIFEST_SCHEMA) {
    throw new Error(`不支持的引擎清单 schema: ${schema}`)
  }
  if (algorithm !== ENGINE_SIGNATURE_ALGORITHM) {
    throw new Error(`不支持的引擎签名算法: ${algorithm}`)
  }
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    throw new Error(`引擎清单 version 非法: ${version}`)
  }
  if (typeof platform !== 'string' || !PLATFORM_RE.test(platform)) {
    throw new Error(`引擎清单 platform 非法: ${platform}`)
  }
  if (typeof archiveSha256 !== 'string' || !HASH_RE.test(archiveSha256)) {
    throw new Error('引擎清单 archiveSha256 非法')
  }
  if (!Number.isSafeInteger(archiveSize) || archiveSize <= 0) {
    throw new Error(`引擎清单 archiveSize 非法: ${archiveSize}`)
  }
  if (typeof treeSha256 !== 'string' || !HASH_RE.test(treeSha256)) {
    throw new Error('引擎清单 treeSha256 非法')
  }
  return [
    'ds-evolve-engine-v2',
    `schema=${schema}`,
    `algorithm=${algorithm}`,
    `version=${version}`,
    `platform=${platform}`,
    `archiveSha256=${archiveSha256}`,
    `archiveSize=${archiveSize}`,
    `treeSha256=${treeSha256}`,
  ].join('\n')
}

export function verifyEngineManifest (manifest, {
  platformKey = `${process.platform}-${process.arch}`,
  publicKey: keyOverride = null,
} = {}) {
  let canonical
  try {
    canonical = canonicalEngineManifest(manifest)
  } catch (e) {
    return { ok: false, error: `引擎签名清单格式错误: ${e.message}` }
  }
  if (manifest.platform !== platformKey) {
    return { ok: false, error: `引擎清单平台不匹配：期望 ${platformKey}，实际 ${manifest.platform}` }
  }
  if (typeof manifest.signature !== 'string' || !manifest.signature) {
    return { ok: false, error: '引擎清单缺少签名，拒绝运行' }
  }
  let signature
  try {
    signature = Buffer.from(manifest.signature, 'base64url')
  } catch {
    return { ok: false, error: '引擎清单签名格式非法' }
  }
  if (signature.length !== SIGNATURE_BYTES) {
    return { ok: false, error: '引擎清单签名长度非法' }
  }
  let valid = false
  try {
    const key = keyOverride == null
      ? publicKey()
      : (keyOverride instanceof crypto.KeyObject ? keyOverride : crypto.createPublicKey(keyOverride))
    if (key.asymmetricKeyType !== 'ml-dsa-65') {
      throw new Error('验签公钥类型不是 ML-DSA-65')
    }
    valid = crypto.verify(null, Buffer.from(canonical, 'utf8'), key, signature)
  } catch {
    valid = false
  }
  if (!valid) {
    return { ok: false, error: 'ds-evolve 引擎签名校验失败，拒绝运行未授权代码' }
  }
  if (compareEngineVersions(manifest.version, MIN_ENGINE_VERSION) < 0) {
    return { ok: false, error: `引擎版本 ${manifest.version} 低于最低要求 ${MIN_ENGINE_VERSION}，已拒绝` }
  }
  return { ok: true, manifest }
}

export function verifyEngineArchive (buf, manifest) {
  if (!Buffer.isBuffer(buf)) {
    return { ok: false, error: '引擎压缩包内容无效' }
  }
  if (buf.length !== manifest.archiveSize) {
    return { ok: false, error: `引擎压缩包大小不匹配：期望 ${manifest.archiveSize}，实际 ${buf.length}` }
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
  if (sha256 !== manifest.archiveSha256) {
    return { ok: false, error: `引擎压缩包哈希不匹配：期望 ${manifest.archiveSha256}，实际 ${sha256}` }
  }
  return { ok: true, sha256 }
}

function listFiles (dir, prefix = '') {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const full = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      throw new Error(`引擎目录不允许包含符号链接: ${rel}`)
    }
    if (entry.isDirectory()) {
      files.push(...listFiles(full, rel))
    } else if (entry.isFile()) {
      files.push({ rel, full })
    }
  }
  return files
}

export function computeTreeSha256 (dir) {
  const files = listFiles(dir).sort((a, b) =>
    Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')))
  const hash = crypto.createHash('sha256')
  for (const { rel, full } of files) {
    const data = fs.readFileSync(full)
    const fileHash = crypto.createHash('sha256').update(data).digest('hex')
    hash.update(`${rel}\0${data.length}\0${fileHash}\n`)
  }
  return hash.digest('hex')
}

export function verifyEngine (engineDir, manifest, options = {}) {
  const manifestCheck = verifyEngineManifest(manifest, options)
  if (!manifestCheck.ok) {
    return manifestCheck
  }
  let actual
  try {
    if (!fs.existsSync(path.join(engineDir, 'bin', 'evolve.cjs'))) {
      return { ok: false, error: `未找到 Evolve 引擎入口: ${path.join(engineDir, 'bin', 'evolve.cjs')}` }
    }
    actual = computeTreeSha256(engineDir)
  } catch (e) {
    return { ok: false, error: `校验 ds-evolve 引擎目录失败: ${e.message}` }
  }
  if (actual !== manifest.treeSha256) {
    return {
      ok: false,
      error: `ds-evolve 引擎目录校验失败：签名清单期望 ${manifest.treeSha256}，实际 ${actual}`,
    }
  }
  return { ok: true, sha256: actual, manifest: manifestCheck.manifest, version: manifest.version }
}
