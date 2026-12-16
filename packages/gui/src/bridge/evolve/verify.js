// ds-evolve 引擎目录的受信任目录树 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// CI 会根据 ds-evolve Release 的 ENGINE-TREE-SHA256.txt 自动注入 EXPECTED_SHA256；
// 本地无 token 开发时使用仓库中提交的这份基线。
// 校验规则：按相对路径 UTF-8 字节序排序，对所有普通文件计算
//   sha256( 每个文件 "relPath\0size\0sha256(file)\n" 依次拼接 )
// 只读文件内容，不依赖文件时间戳和权限，与 ds-evolve 构建脚本的 treeSha256 一致。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve v0.3.0 Release 的字节码引擎 ENGINE-TREE-SHA256.txt（CI 会按 Release 标签自动覆盖注入）
  'win32-x64': '3582c989005224607976b8b85748359d5aa966368800168d1e5b6047cd931446',
  'linux-x64': '04acf0ed7d686190eb3b2d1a8be3cf97f2a349eeef1f42ebf593c975f0e1ee0d',
  'linux-arm64': 'f3d7aeb64385601a8d5647f2402c424e532e958b2e6b66b21a83eabab195ece0',
  'darwin-arm64': 'aa1ea9cbe68dadff170ce4f61aeeb957575a49fde0fc8d54ce2398b3e510dda6',
  'darwin-x64': '0fa954991c9253d436a73d8e2f886b3df5cf740af3d1e00e67caec72d0865022',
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

export function verifyEngine (engineDir, platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`
  const expected = EXPECTED_SHA256[key]
  if (!expected) {
    return { ok: false, error: `当前平台 ${key} 没有记录受信任的 ds-evolve 引擎哈希，拒绝运行` }
  }
  let actual
  try {
    if (!fs.existsSync(path.join(engineDir, 'bin', 'evolve.cjs'))) {
      return { ok: false, error: `未找到 Evolve 引擎入口: ${path.join(engineDir, 'bin', 'evolve.cjs')}` }
    }
    actual = computeTreeSha256(engineDir)
  } catch (e) {
    return { ok: false, error: `校验 ds-evolve 引擎失败: ${e.message}` }
  }
  if (actual !== expected) {
    return { ok: false, error: `ds-evolve 引擎校验失败：期望 ${expected}，实际 ${actual}` }
  }
  return { ok: true, sha256: actual }
}
