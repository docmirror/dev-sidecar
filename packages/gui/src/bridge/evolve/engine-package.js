// ds-evolve 字节码引擎 zip 解压（仅支持本项目确定性 zip 使用的 store/deflate）
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export function extractZip (buf, destDir) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) {
    throw new Error('无效的 zip 文件：找不到 EOCD')
  }
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  fs.rmSync(destDir, { recursive: true, force: true })
  fs.mkdirSync(destDir, { recursive: true })
  const destRoot = path.resolve(destDir) + path.sep
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error('无效的 zip 文件：中央目录损坏')
    }
    const method = buf.readUInt16LE(off + 10)
    const crc = buf.readUInt32LE(off + 16)
    const compSize = buf.readUInt32LE(off + 20)
    const uncompSize = buf.readUInt32LE(off + 24)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const extAttr = buf.readUInt32LE(off + 38)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8')
    off += 46 + nameLen + extraLen + commentLen
    if (buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new Error('无效的 zip 文件：本地文件头损坏')
    }
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataOff = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataOff, dataOff + compSize)
    let data
    if (method === 0) {
      data = Buffer.from(comp)
    } else if (method === 8) {
      data = zlib.inflateRawSync(comp)
    } else {
      throw new Error(`不支持的 zip 压缩方式: ${method}`)
    }
    if (data.length !== uncompSize) {
      throw new Error(`zip 条目解压大小不一致: ${name}`)
    }
    if (typeof zlib.crc32 === 'function' && (zlib.crc32(data) >>> 0) !== crc) {
      throw new Error(`zip 条目 CRC 校验失败: ${name}`)
    }
    const rel = name.replace(/\\/g, '/')
    if (!rel || rel.startsWith('/') || rel.split('/').some(part => !part || part === '..')) {
      throw new Error(`zip 中存在非法路径: ${name}`)
    }
    const target = path.resolve(destDir, ...rel.split('/'))
    if (!target.startsWith(destRoot)) {
      throw new Error(`zip 路径越界: ${name}`)
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, data)
    const mode = (extAttr >>> 16) & 0o777
    try {
      fs.chmodSync(target, mode || 0o644)
    } catch {}
  }
}
