// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve 仓库 GitHub Actions 可重复构建（提交 141c31d，run 49580775135，激活域名 evolve-activate.bestar.de5.net）的产物：
  // Windows X64 / Linux X64 / Linux ARM64 / macOS ARM64 / macOS X64
  'win32-x64': '3ca72f62ff047b77f61e6ba226bc6915c284d8328070da2814562ea4abd56b67',
  'linux-x64': '726f820af29305bbad4a8f459a3b4f0670c9037f033f1a99befb570a0e41c267',
  'linux-arm64': '8fc117c1b0967e44f5013293871bd00219e6416417412d7a8b4ba0eff3ffee14',
  'darwin-arm64': 'f305d65a7c3730895955671f23cccd9694450e8cbc9e9a2b28719e156f44d157',
  'darwin-x64': '69c23162c243b9cebfcd3a07134a6277412847c870227b6194b967a1f21fdd0c',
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
