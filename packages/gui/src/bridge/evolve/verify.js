// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve 仓库 GitHub Actions 可重复构建（提交 6714634，run 49499243770 / 49499785138 哈希一致）的产物：
  // Windows X64 / Linux X64 / Linux ARM64 / macOS ARM64 / macOS X64
  'win32-x64': 'ab2325499d3414e4ca0dd36991cb4d96245aa29ed6e3d05c6f56e29afa7fb3ca',
  'linux-x64': 'ac6d1c5b397442e7fd85acef9b8909db510776e7f32c9d2f123c3330759e3709',
  'linux-arm64': '9f322063b0c5a9e07c02e345ab2a32a1a7ed8737c5f2e4179654ded6b898fa50',
  'darwin-arm64': '744249fc8ffcff2437803e111544781daf465b7837586828e1b6198388fc24d2',
  'darwin-x64': 'c205cb2e5c620114013319fa5112713303f3f9f1d210976626b4ba2f759ef497',
}

export function verifyBinary (binPath, platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`
  const expected = EXPECTED_SHA256[key]
  if (!expected) {
    return { ok: false, error: `当前平台 ${key} 没有记录受信任的 ds-evolve 哈希，拒绝运行` }
  }
  let actual
  try {
    actual = crypto.createHash('sha256').update(fs.readFileSync(binPath)).digest('hex')
  } catch (e) {
    return { ok: false, error: `读取 ds-evolve 失败: ${e.message}` }
  }
  if (actual !== expected) {
    return { ok: false, error: `ds-evolve 校验失败：期望 ${expected}，实际 ${actual}` }
  }
  return { ok: true, sha256: actual }
}
