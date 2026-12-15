// ds-evolve 可执行文件的 SHA-256 校验（独立成模块，便于单元测试）。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// 期望的 SHA-256 来源（任一匹配即可）：
//   1. 环境变量 DS_EVOLVE_SHA256（发布时固定，优先级最高）
//   2. 可执行文件旁的 <exe>.sha256
//   3. 同目录 SHA256SUMS.txt 里对应文件名的条目
export function readExpectedHashes (binPath, env = process.env) {
  const expected = []
  if (env.DS_EVOLVE_SHA256) {
    for (const part of env.DS_EVOLVE_SHA256.split(/[\s,]+/)) {
      if (/^[0-9a-f]{64}$/i.test(part.trim())) {
        expected.push(part.trim().toLowerCase())
      }
    }
  }
  try {
    const side = fs.readFileSync(`${binPath}.sha256`, 'utf8').trim().split(/\s+/)[0]
    if (/^[0-9a-f]{64}$/i.test(side)) {
      expected.push(side.toLowerCase())
    }
  } catch {
    // 没有 .sha256
  }
  try {
    const sums = fs.readFileSync(path.join(path.dirname(binPath), 'SHA256SUMS.txt'), 'utf8')
    for (const line of sums.split(/\r?\n/)) {
      const matched = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i)
      if (matched && path.basename(matched[2].trim()) === path.basename(binPath)) {
        expected.push(matched[1].toLowerCase())
      }
    }
  } catch {
    // 没有 SHA256SUMS.txt
  }
  return [...new Set(expected)]
}

export function verifyBinary (binPath, env = process.env) {
  const expected = readExpectedHashes(binPath, env)
  if (expected.length === 0) {
    return {
      ok: false,
      error: '缺少 SHA256 校验文件：请把 ds-evolve 的 .sha256 放在同目录，或设置环境变量 DS_EVOLVE_SHA256',
    }
  }
  let actual
  try {
    actual = crypto.createHash('sha256').update(fs.readFileSync(binPath)).digest('hex')
  } catch (e) {
    return { ok: false, error: `读取 ds-evolve 失败: ${e.message}` }
  }
  if (!expected.includes(actual)) {
    return { ok: false, error: `ds-evolve 校验失败：SHA256 期望 ${expected[0]}，实际 ${actual}` }
  }
  return { ok: true, sha256: actual }
}
