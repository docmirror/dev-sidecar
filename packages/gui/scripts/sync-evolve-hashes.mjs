// CI 构建时（或本地需要同步时）从私有仓库 ds-evolve 的 Release 获取
// ENGINE-TREE-SHA256.txt，把五个平台的引擎目录树哈希注入 GUI 的 verify.js。
// 安装包不再携带引擎，引擎由订阅激活后的用户端向激活服务下载。
//
// 用法：
//   DS_EVOLVE_TOKEN=... node packages/gui/scripts/sync-evolve-hashes.mjs --tag v0.3.0
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const guiDir = path.resolve(scriptDir, '..')
const verifyFile = path.join(guiDir, 'src', 'bridge', 'evolve', 'verify.js')

const KEYS = ['win32-x64', 'linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64']

function argValue (name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const tag = argValue('--tag', process.env.DS_EVOLVE_RELEASE_TAG || 'v0.3.0')
const repo = argValue('--repo', 'Blue-Frontier/ds-evolve')
const token = (process.env.DS_EVOLVE_TOKEN || process.env.GITHUB_TOKEN || '').trim()
if (!token) {
  console.error('缺少 DS_EVOLVE_TOKEN（需要能读取 Blue-Frontier/ds-evolve Release 的 GitHub Token）')
  process.exit(1)
}

const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'dev-sidecar-build',
}

async function downloadBuffer (assetUrl) {
  let res = await fetch(assetUrl, {
    redirect: 'manual',
    headers: { ...headers, Accept: 'application/octet-stream' },
  })
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    res = await fetch(res.headers.get('location'), { headers: { 'User-Agent': 'dev-sidecar-build' } })
  }
  if (!res.ok) {
    throw new Error(`下载失败 HTTP ${res.status}`)
  }
  return Buffer.from(await res.arrayBuffer())
}

function parseTreeMap (text) {
  const map = {}
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+([a-z0-9]+-[a-z0-9]+)$/i)
    if (m) {
      map[m[2]] = m[1].toLowerCase()
    }
  }
  return map
}

let release
try {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers })
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 200)}`)
  }
  release = await res.json()
} catch (e) {
  console.error(`获取 Release ${repo}@${tag} 失败: ${e.message}`)
  console.error('请确认 ds-evolve 已发布该 tag，且 DS_EVOLVE_TOKEN 有该仓库 Contents: Read 权限')
  process.exit(1)
}

const asset = (release.assets || []).find(a => a.name === 'ENGINE-TREE-SHA256.txt')
if (!asset) {
  console.error(`Release ${tag} 缺少 ENGINE-TREE-SHA256.txt`)
  process.exit(1)
}
const hashes = parseTreeMap((await downloadBuffer(asset.url)).toString('utf8'))
for (const key of KEYS) {
  if (!hashes[key]) {
    console.error(`ENGINE-TREE-SHA256.txt 缺少 ${key} 的哈希`)
    process.exit(1)
  }
}

const content = fs.readFileSync(verifyFile, 'utf8')
const lines = ['export const EXPECTED_SHA256 = {']
for (const key of KEYS) {
  lines.push(`  '${key}': '${hashes[key]}',`)
}
lines.push('}')
const re = /export const EXPECTED_SHA256 = \{[\s\S]*?\n\}/
if (!re.test(content)) {
  console.error('verify.js 中找不到 EXPECTED_SHA256 定义')
  process.exit(1)
}
fs.writeFileSync(verifyFile, content.replace(re, lines.join('\n')).replace(/\s*$/, '\n'))
console.log(`已注入 EXPECTED_SHA256 -> ${path.relative(process.cwd(), verifyFile)}`)
