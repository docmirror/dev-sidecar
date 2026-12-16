// 从私有仓库 Blue-Frontier/ds-evolve 的 GitHub Release 下载各平台引擎 zip，
// 按 Release 的 SHA256SUMS.txt / ENGINE-TREE-SHA256.txt 校验后解压到
// packages/gui/evolve/<platform>-<arch>/，供 electron-builder 的 afterPack 打进安装包。
// 引擎不内嵌 Node，运行时由 dev-sidecar 的 Electron 以 ELECTRON_RUN_AS_NODE=1 启动。
//
// 用法：
//   DS_EVOLVE_TOKEN=... node packages/gui/scripts/download-evolve.mjs --tag v0.2.0 --platforms win32,linux,darwin --inject
// 选项：
//   --tag <tag>            release tag，默认 env DS_EVOLVE_RELEASE_TAG 或 v0.2.0
//   --repo <owner/repo>    默认 Blue-Frontier/ds-evolve
//   --platforms <list>     可选 win32,linux,darwin（逗号分隔），不填则下载全部
//   --out <dir>            输出目录，默认 packages/gui/evolve
//   --inject               用 Release 的 ENGINE-TREE-SHA256.txt 更新 verify.js 的 EXPECTED_SHA256（只改工作区，不提交）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractZip, parseChecksums, parseTreeMap, sha256, treeSha256 } from './engine-package.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const guiDir = path.resolve(scriptDir, '..')

const ASSETS = [
  { key: 'win32-x64', platform: 'win32', asset: 'ds-evolve-engine-windows-x64.zip' },
  { key: 'linux-x64', platform: 'linux', asset: 'ds-evolve-engine-linux-x64.zip' },
  { key: 'linux-arm64', platform: 'linux', asset: 'ds-evolve-engine-linux-arm64.zip' },
  { key: 'darwin-arm64', platform: 'darwin', asset: 'ds-evolve-engine-darwin-arm64.zip' },
  { key: 'darwin-x64', platform: 'darwin', asset: 'ds-evolve-engine-darwin-x64.zip' },
]

function argValue (name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const tag = argValue('--tag', process.env.DS_EVOLVE_RELEASE_TAG || 'v0.2.0')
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

function injectHashesIntoVerifyFile (hashes) {
  const content = fs.readFileSync(verifyFile, 'utf8')
  const lines = ['export const EXPECTED_SHA256 = {']
  for (const item of ASSETS) {
    if (!hashes[item.key]) {
      throw new Error(`缺少 ${item.key} 的引擎哈希，无法注入 verify.js`)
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
const sumsAsset = assetByName.get('SHA256SUMS.txt')
const treeAsset = assetByName.get('ENGINE-TREE-SHA256.txt')
if (!sumsAsset || !treeAsset) {
  console.error(`Release ${tag} 缺少 SHA256SUMS.txt 或 ENGINE-TREE-SHA256.txt，需要 ds-evolve v0.2.0 及以上版本`)
  process.exit(1)
}
const zipHashes = parseChecksums((await downloadBuffer(sumsAsset.url)).toString('utf8'))
const treeHashes = parseTreeMap((await downloadBuffer(treeAsset.url)).toString('utf8'))
const assetToKey = new Map(ASSETS.map(it => [it.asset, it.key]))
const zipHashesByKey = {}
for (const [name, hash] of Object.entries(zipHashes)) {
  const key = assetToKey.get(name)
  if (key) {
    zipHashesByKey[key] = hash
  }
}

fs.mkdirSync(outDir, { recursive: true })
for (const item of selected) {
  const asset = assetByName.get(item.asset)
  if (!asset) {
    console.error(`Release ${tag} 缺少资产 ${item.asset}`)
    process.exit(1)
  }
  const expectedZip = zipHashesByKey[item.key]
  if (!expectedZip) {
    console.error(`SHA256SUMS.txt 缺少 ${item.asset} 的哈希，拒绝下载`)
    process.exit(1)
  }
  console.log(`下载并解压 ${item.asset} -> ${path.relative(process.cwd(), path.join(outDir, item.key))}`)
  const buf = await downloadBuffer(asset.url)
  const actualZip = sha256(buf)
  if (actualZip !== expectedZip) {
    console.error(`${item.asset} 哈希不匹配！期望 ${expectedZip}，实际 ${actualZip}`)
    process.exit(1)
  }
  const destDir = path.join(outDir, item.key)
  extractZip(buf, destDir)
  const actualTree = treeSha256(destDir)
  const expectedTree = treeHashes[item.key]
  if (!expectedTree || actualTree !== expectedTree) {
    fs.rmSync(destDir, { recursive: true, force: true })
    console.error(`${item.key} 引擎目录树哈希不匹配！期望 ${expectedTree || '(缺失)'}，实际 ${actualTree}`)
    process.exit(1)
  }
  console.log(`  zip sha256 校验通过: ${actualZip}`)
  console.log(`  引擎目录树 sha256 校验通过: ${actualTree}`)
}

if (injectHashes) {
  const hashes = {}
  for (const item of ASSETS) {
    if (!treeHashes[item.key]) {
      console.error(`ENGINE-TREE-SHA256.txt 缺少 ${item.key} 的哈希，无法注入 verify.js`)
      process.exit(1)
    }
    hashes[item.key] = treeHashes[item.key]
  }
  injectHashesIntoVerifyFile(hashes)
}
console.log('ds-evolve 引擎准备完成')
