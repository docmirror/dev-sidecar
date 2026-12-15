// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve 仓库 GitHub Actions 可重复构建（提交 b150418，run 49506982609，含订阅许可证校验）的产物：
  // Windows X64 / Linux X64 / Linux ARM64 / macOS ARM64 / macOS X64
  'win32-x64': 'b7ea5d9dad1a668da1e0335ebd484ef4e133765dfcc5620d68167085c7ddf12b',
  'linux-x64': '318e68694947391ca9fb3461292376b89571d5a0c9e36a06c7da712d25bbe1ee',
  'linux-arm64': 'a6567047cb615964157f078c6fe2a6e414e23f060149add39c1a395cf984d5e4',
  'darwin-arm64': 'c74b5a4c39378887f4521cd34eda4015522d784a8cab1801ded996e3063f2d49',
  'darwin-x64': 'c56565f041e4204ec7682ce47279686b4435fe9bd9f3e053d230f95bb75a731d',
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
