// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve 仓库 GitHub Actions 构建的操作系统产物（每次发布新版本需同步更新）：
  // Windows X64 / Linux X64 / macOS ARM64
  'win32-x64': '3ec436ccc0b0c86212e2c8f3ced93d5c87cb05c8b4ca50a2cc49032fea6821b0',
  'linux-x64': '2424993196fc337c70e17dcc0ef4300fe1c771690dc38dcb3888bc41ed381dbd',
  'darwin-arm64': 'd80004383640703f2c760e20ee7244d503cb58494403691100cd9fc11ed6f15c',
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
