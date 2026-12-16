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
  // 对应 ds-evolve v0.2.0 Release 的 ENGINE-TREE-SHA256.txt（CI 会按所选 Release 标签自动覆盖注入）
  'win32-x64': '9aa04c635dd3cfa7df8010f5103934c97b90f7360f0fe81fc96c5619cb614976',
  'linux-x64': '276a66768c777819e022397dbab27c69cf746657c38927ea35a94dd11d147fc3',
  'linux-arm64': '14d8bb9c611ec89d83e972636f839e24a8784a2349c0b3b735168df950cc160d',
  'darwin-arm64': '0718a895587fcb03d15a7cb124b2a30f0829922e8346a78f7f02718898f10ebe',
  'darwin-x64': '11ab5b5e6ca2c895494dbdceb42fa6094eac3f8a639b28c84a40c1e7ea6ded8f',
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
    if (!fs.existsSync(path.join(engineDir, 'bin', 'evolve.mjs'))) {
      return { ok: false, error: `未找到 Evolve 引擎入口: ${path.join(engineDir, 'bin', 'evolve.mjs')}` }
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
