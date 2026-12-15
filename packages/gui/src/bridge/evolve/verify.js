// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  // 对应 ds-evolve 仓库 GitHub Actions 构建的操作系统产物（每次发布新版本需同步更新）：
  // Windows X64 / Linux X64 / Linux ARM64 / macOS ARM64
  'win32-x64': 'c8775a1498f484986af45361efed36670107fa3e18bb0edb5da882c9162d69ee',
  'linux-x64': '98a15e54d95b3cb428cfefd63d09402a4e57ea131275d3af9e2d1dd4eed835ab',
  'linux-arm64': '63cbfd438a54ea9e2769f0866977723ccbaaf506afd4c31067f71131520fc196',
  'darwin-arm64': '5f7720f239a68a0eae591251c8f0c4e33a9cd0476bed9aa68b3b3c73d68bd2a0',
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
