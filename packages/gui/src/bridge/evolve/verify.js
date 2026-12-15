// ds-evolve 可执行文件的受信任 SHA-256，按「平台-架构」写死在 GUI 仓库代码里。
// 不读取环境变量，也不读取旁置的 .sha256 / SHA256SUMS.txt：
// 校验基准只能随 GUI 一起发布，避免替换二进制时顺便替换校验文件绕过检查。
// 发布新版 ds-evolve 时，把各平台产物的哈希更新到这里并提交 GUI。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const EXPECTED_SHA256 = {
  'win32-x64': 'df715595f44fee51a7dfff851b60dfae0bc510c3f3155bbeb0dbc100f9e6fcdc',
  // 其余平台需分别在对应系统上构建后补充：
  // 'darwin-x64': '',
  // 'darwin-arm64': '',
  // 'linux-x64': '',
  // 'linux-arm64': '',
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
