// ds-evolve 引擎的信任根：GUI 内置 Ed25519 公钥，只信任用对应私钥签名的引擎清单。
// 清单绑定平台、版本、zip 哈希与解压后的目录树哈希；私钥只在 ds-evolve 发布流水线持有，
// 激活服务只转发签名清单与引擎包，无法伪造或替换可执行字节码。
// 清单签名格式：base64url(ed25519(canonicalEngineManifest(manifest)))，无额外哈希算法。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const ENGINE_PUBLIC_KEY_SPKI_BASE64 = 'MCowBQYDK2VwAyEALIXVa4dbgGZ+mnpMdqsHpxwrZ8fXleKxt8ulkFpCUV8='
export const ENGINE_MANIFEST_SCHEMA = 1
export const MIN_ENGINE_VERSION = '0.3.0'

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
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error('内置引擎验签公钥必须是 Ed25519')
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
  const { schema, version, platform, archiveSha256, archiveSize, treeSha256 } = manifest || {}
  if (schema !== ENGINE_MANIFEST_SCHEMA) {
    throw new Error(`不支持的引擎清单 schema: ${schema}`)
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
    'ds-evolve-engine-v1',
    `schema=${schema}`,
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
  if (signature.length !== 64) {
    return { ok: false, error: '引擎清单签名长度非法' }
  }
  let valid = false
  try {
    const key = keyOverride == null
      ? publicKey()
      : (keyOverride instanceof crypto.KeyObject ? keyOverride : crypto.createPublicKey(keyOverride))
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
