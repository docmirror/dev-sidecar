/* eslint-disable test/no-import-node-test -- GUI 没有 vitest 依赖，使用 Node 内置 test runner */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  canonicalEngineManifest,
  compareEngineVersions,
  computeTreeSha256,
  verifyEngine,
  verifyEngineArchive,
  verifyEngineManifest,
} from '../src/bridge/evolve/verify.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'engine-manifest-win32-x64.json'), 'utf8'))

function signWithTestKey (manifest, privateKey) {
  const signature = crypto.sign(null, Buffer.from(canonicalEngineManifest(manifest)), privateKey).toString('base64url')
  return { ...manifest, signature }
}

test('真实 v0.4.0 清单能通过内置公钥验签', () => {
  const checked = verifyEngineManifest(fixture, { platformKey: 'win32-x64' })
  assert.equal(checked.ok, true)
  assert.equal(checked.manifest.version, '0.4.0')
})

test('清单被篡改、平台不符或签名非法时拒绝', () => {
  assert.equal(verifyEngineManifest({ ...fixture, archiveSize: fixture.archiveSize + 1 }, { platformKey: 'win32-x64' }).ok, false)
  assert.equal(verifyEngineManifest({ ...fixture, version: '9.9.9' }, { platformKey: 'win32-x64' }).ok, false)
  assert.equal(verifyEngineManifest(fixture, { platformKey: 'linux-x64' }).ok, false)
  assert.equal(verifyEngineManifest({ ...fixture, signature: 'AAAA' }, { platformKey: 'win32-x64' }).ok, false)
})

test('zip 哈希与大小必须和签名清单一致', () => {
  const zip = Buffer.from('test-engine-archive')
  const hash = crypto.createHash('sha256').update(zip).digest('hex')
  const manifest = { ...fixture, archiveSha256: hash, archiveSize: zip.length }
  assert.equal(verifyEngineArchive(zip, manifest).ok, true)
  assert.equal(verifyEngineArchive(Buffer.from('tampered'), manifest).ok, false)
  assert.equal(verifyEngineArchive(zip, { ...manifest, archiveSha256: '0'.repeat(64) }).ok, false)
})

test('目录树复核拒绝篡改，并校验最低版本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-evolve-verify-'))
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ml-dsa-65')
  try {
    fs.mkdirSync(path.join(dir, 'bin'))
    fs.writeFileSync(path.join(dir, 'bin', 'evolve.cjs'), 'console.log("engine")\n')
    const treeSha256 = computeTreeSha256(dir)
    const manifest = signWithTestKey({
      schema: 2,
      algorithm: 'ML-DSA-65',
      version: '0.4.0',
      platform: 'win32-x64',
      archiveSha256: 'a'.repeat(64),
      archiveSize: 10,
      treeSha256,
    }, privateKey)
    const options = { platformKey: 'win32-x64', publicKey }
    assert.equal(verifyEngine(dir, manifest, options).ok, true)
    fs.writeFileSync(path.join(dir, 'bin', 'evolve.cjs'), 'console.log("tampered")\n')
    assert.equal(verifyEngine(dir, manifest, options).ok, false)

    const oldManifest = signWithTestKey({ ...manifest, treeSha256: computeTreeSha256(dir), version: '0.2.9' }, privateKey)
    const oldCheck = verifyEngineManifest(oldManifest, options)
    assert.equal(oldCheck.ok, false)
    assert.match(oldCheck.error, /低于最低要求/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('版本比较按数字段进行', () => {
  assert.equal(compareEngineVersions('0.3.0', '0.3.0'), 0)
  assert.equal(compareEngineVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareEngineVersions('0.3.0', '0.3.1'), -1)
  assert.throws(() => compareEngineVersions('bad', '0.3.0'))
})
