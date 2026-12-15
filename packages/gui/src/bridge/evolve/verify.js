// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve 仓库 GitHub Actions run 49490001888（提交 48f255d）的产物（每次发布新版本需同步更新）：
  // Windows X64 / Linux X64 / Linux ARM64 / macOS ARM64 / macOS X64
  'win32-x64': 'c17266820703b4545b7926642ef979fd4d544cacf232eb05947bd7f292780dfe',
  'linux-x64': '23cec0781c25d4daa6a03c549a81acd4a9cc19bc445b9cb294f112ab875002b0',
  'linux-arm64': 'd6f50d3f85850a09f06d506d76d66c3a8626cb9a58cfda635427625d1b0943ed',
  'darwin-arm64': 'd6e99e87e1d66ba621c9c4ddadb3bc7dfebfceb00ff416f6aed9a330f6c248a9',
  'darwin-x64': '91bc5a1a29e2aed4a8ac3f58e1a16e8fab6ceaab087a4192d6374ac6ad135a06',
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
