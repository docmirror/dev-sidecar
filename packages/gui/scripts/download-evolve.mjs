// 从私有仓库 Blue-Frontier/ds-evolve 的 GitHub Release 下载各平台 ds-evolve 可执行文件，
// 校验 SHA-256 与 verify.js 中写死的 EXPECTED_SHA256 一致后，按目标平台/架构放入
// packages/gui/evolve/<platform>-<arch>/，供 electron-builder 的 afterPack 打进安装包。
//
// 用法：
//   DS_EVOLVE_TOKEN=... node packages/gui/scripts/download-evolve.mjs --tag v0.1.0 --platforms win32,linux,darwin --inject
// 选项：
//   --tag <tag>            release tag，默认 env DS_EVOLVE_RELEASE_TAG 或 v0.1.0
//   --repo <owner/repo>    默认 Blue-Frontier/ds-evolve
//   --platforms <list>     可选 win32,linux,darwin（逗号分隔），不填则下载全部
//   --out <dir>            输出目录，默认 packages/gui/evolve
//   --inject               CI 构建时用 Release 的 SHA256SUMS.txt 更新 verify.js 的 EXPECTED_SHA256（只改工作区，不提交）
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXPECTED_SHA256 } from '../src/bridge/evolve/verify.js'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const guiDir = path.resolve(scriptDir, '..')

const ASSETS = [
  { key: 'win32-x64', platform: 'win32', asset: 'ds-evolve-windows-x64.exe', file: 'ds-evolve.exe' },
  { key: 'linux-x64', platform: 'linux', asset: 'ds-evolve-linux-x64', file: 'ds-evolve' },
  { key: 'linux-arm64', platform: 'linux', asset: 'ds-evolve-linux-arm64', file: 'ds-evolve' },
  { key: 'darwin-arm64', platform: 'darwin', asset: 'ds-evolve-darwin-arm64', file: 'ds-evolve' },
  { key: 'darwin-x64', platform: 'darwin', asset: 'ds-evolve-darwin-x64', file: 'ds-evolve' },
]

function argValue (name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const tag = argValue('--tag', process.env.DS_EVOLVE_RELEASE_TAG || 'v0.1.0')
const repo = argValue('--repo', 'Blue-Frontier/ds-evolve')
const outDir = path.resolve(argValue('--out', path.join(guiDir, 'evolve')))
const platformsArg = argValue('--platforms', '')
const platforms = platformsArg
  ? new Set(platformsArg.split(',').map(s => s.trim()).filter(Boolean))
  : null
const injectHashes = process.argv.includes('--inject')
const verifyFile = path.join(guiDir, 'src', 'bridge', 'evolve', 'verify.js')

const token = (process.env.DS_EVOLVE_TOKEN || process.env.GITHUB_TOKEN || '').trim()
if (!token) {
  console.error('缺少 DS_EVOLVE_TOKEN（需要能读取 Blue-Frontier/ds-evolve Release 的 GitHub Token）')
  process.exit(1)
}

function sha256 (file) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

async function apiGet (url, accept = 'application/vnd.github+json') {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dev-sidecar-build',
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`GitHub API ${res.status}: ${text.slice(0, 200)}`)
  }
  return res
}

async function downloadBuffer (assetUrl) {
  // 先带 token 请求 API 的 asset URL；GitHub 会 302 到签名存储地址，签名地址不带 Authorization
  let res = await fetch(assetUrl, {
    redirect: 'manual',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/octet-stream',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dev-sidecar-build',
    },
  })
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    res = await fetch(res.headers.get('location'), {
      headers: { 'User-Agent': 'dev-sidecar-build' },
    })
  }
  if (!res.ok) {
    throw new Error(`下载失败 HTTP ${res.status}`)
  }
  return Buffer.from(await res.arrayBuffer())
}

async function downloadAsset (assetUrl, dest) {
  const buf = await downloadBuffer(assetUrl)
  const tmp = `${dest}.part`
  fs.writeFileSync(tmp, buf)
  fs.renameSync(tmp, dest)
}

function parseChecksums (text) {
  const map = {}
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i)
    if (m) {
      map[m[2].trim()] = m[1].toLowerCase()
    }
  }
  return map
}

function injectHashesIntoVerifyFile (hashes) {
  const content = fs.readFileSync(verifyFile, 'utf8')
  const lines = ['export const EXPECTED_SHA256 = {']
  for (const item of ASSETS) {
    if (!hashes[item.key]) {
      throw new Error(`缺少 ${item.key} 的哈希，无法注入 verify.js`)
    }
    lines.push(`  '${item.key}': '${hashes[item.key]}',`)
  }
  lines.push('}')
  const block = lines.join('\n')
  const re = /export const EXPECTED_SHA256 = \{[\s\S]*?\n\}/
  if (!re.test(content)) {
    throw new Error('verify.js 中找不到 EXPECTED_SHA256 定义')
  }
  fs.writeFileSync(verifyFile, content.replace(re, block).replace(/\s*$/, '\n'))
  console.log(`已注入 EXPECTED_SHA256 -> ${path.relative(process.cwd(), verifyFile)}（${Object.keys(hashes).length} 个平台）`)
}

const selected = ASSETS.filter(it => !platforms || platforms.has(it.platform))
if (selected.length === 0) {
  console.error(`没有可下载的目标平台: ${[...platforms || []].join(',')}`)
  process.exit(1)
}

const releaseUrl = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
let release
try {
  const res = await apiGet(releaseUrl)
  release = await res.json()
} catch (e) {
  console.error(`获取 Release ${repo}@${tag} 失败: ${e.message}`)
  console.error('请确认 ds-evolve 已打 tag 并发布 Release，且 DS_EVOLVE_TOKEN 有该仓库 Contents: Read 权限')
  process.exit(1)
}

const assetByName = new Map((release.assets || []).map(a => [a.name, a]))
fs.mkdirSync(outDir, { recursive: true })

// Release 里随产物上传的 SHA256SUMS.txt 是下载校验和注入的基准
let releaseHashes = {}
const sumsAsset = assetByName.get('SHA256SUMS.txt')
if (sumsAsset) {
  releaseHashes = parseChecksums((await downloadBuffer(sumsAsset.url)).toString('utf8'))
} else if (injectHashes) {
  console.error(`Release ${tag} 缺少 SHA256SUMS.txt，无法注入哈希`)
  process.exit(1)
}
const assetToKey = new Map(ASSETS.map(it => [it.asset, it.key]))
const publishedByKey = {}
for (const [name, hash] of Object.entries(releaseHashes)) {
  const key = assetToKey.get(name)
  if (key) {
    publishedByKey[key] = hash
  }
}

for (const item of selected) {
  const asset = assetByName.get(item.asset)
  if (!asset) {
    console.error(`Release ${tag} 缺少资产 ${item.asset}`)
    process.exit(1)
  }
  const expected = publishedByKey[item.key] || EXPECTED_SHA256[item.key]
  if (!expected) {
    console.error(`没有 ${item.asset} 的校验哈希，拒绝下载`)
    process.exit(1)
  }
  const destDir = path.join(outDir, item.key)
  fs.mkdirSync(destDir, { recursive: true })
  const dest = path.join(destDir, item.file)
  console.log(`下载 ${item.asset} -> ${path.relative(process.cwd(), dest)}`)
  await downloadAsset(asset.url, dest)
  const actual = sha256(dest)
  if (actual !== expected) {
    fs.rmSync(dest, { force: true })
    console.error(`${item.asset} 哈希不匹配！期望 ${expected}，实际 ${actual}`)
    console.error('请确认 Release 资产与 SHA256SUMS.txt 一致，且未被替换')
    process.exit(1)
  }
  if (item.platform !== 'win32') {
    try {
      fs.chmodSync(dest, 0o755)
    } catch {}
  }
  console.log(`  sha256 校验通过: ${actual}`)
}

if (injectHashes) {
  const hashes = {}
  for (const item of ASSETS) {
    hashes[item.key] = publishedByKey[item.key] || EXPECTED_SHA256[item.key]
  }
  injectHashesIntoVerifyFile(hashes)
}
console.log('ds-evolve 产物准备完成')
