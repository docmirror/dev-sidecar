// Evolve：独立可执行文件 ds-evolve 的宿主桥接。
// 引擎不在本仓库内；这里只负责找到可执行文件、校验 SHA-256、spawn 并转发 NDJSON 事件。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import electron from '../../electron.js'
import { verifyBinary } from './verify.js'

const { app } = electron
const EXE_NAME = process.platform === 'win32' ? 'ds-evolve.exe' : 'ds-evolve'

function send (win, key, value) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('evolve', { key, value })
  }
}

function findBinary () {
  const candidates = []
  if (process.env.DS_EVOLVE_BIN) {
    candidates.push(process.env.DS_EVOLVE_BIN)
  }
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'evolve', EXE_NAME))
  }
  candidates.push(path.join(app.getAppPath(), 'evolve', EXE_NAME))
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    candidates.push(path.join(dir, EXE_NAME))
  }
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {
      // 忽略无权限或无效路径
    }
  }
  return null
}

function buildArgs (options) {
  const args = ['--events', String(options.domain || '').trim()]
  if (options.url && String(options.url).trim()) {
    args.push('--url', String(options.url).trim())
  }
  for (const key of ['samples', 'soak', 'timeout']) {
    if (options[key] != null && Number.isFinite(Number(options[key]))) {
      args.push(`--${key}`, String(options[key]))
    }
  }
  return args
}

export default {
  install (context) {
    const { win, ipcMain: ipc } = context
    let child = null
    let settled = false

    const finish = () => {
      settled = true
    }
    const fail = (message) => {
      if (settled) {
        return
      }
      finish()
      send(win, 'error', message)
    }

    ipc.on('evolve', (event, arg) => {
      if (!arg || !arg.key) {
        return
      }
      if (arg.key === 'cancel') {
        if (child && child.stdin && child.stdin.writable) {
          try {
            child.stdin.write('cancel\n')
          } catch {
            // 子进程可能刚好退出
          }
        }
        return
      }
      if (arg.key !== 'run') {
        return
      }
      if (child) {
        send(win, 'error', '已有任务正在运行')
        return
      }
      const options = arg.options || {}
      if (!options.domain || !String(options.domain).trim()) {
        send(win, 'error', '请输入域名')
        return
      }
      const bin = findBinary()
      if (!bin) {
        send(win, 'error', `未找到 ds-evolve 可执行文件（${EXE_NAME}）：请将它与 SHA256 校验文件放到 resources/evolve/，或设置环境变量 DS_EVOLVE_BIN`)
        return
      }
      const verified = verifyBinary(bin)
      if (!verified.ok) {
        send(win, 'error', verified.error)
        return
      }

      settled = false
      child = spawn(bin, buildArgs(options), {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })

      let buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        buffer += chunk
        let idx
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim()
          buffer = buffer.slice(idx + 1)
          if (!line) {
            continue
          }
          let message
          try {
            message = JSON.parse(line)
          } catch {
            send(win, 'log', line)
            continue
          }
          if (message.type === 'log') {
            send(win, 'log', message.value)
          } else if (message.type === 'done') {
            finish()
            send(win, 'done', { ...message.report, rows: message.rows || [] })
          } else if (message.type === 'error') {
            fail(message.message)
          }
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          if (line.trim()) {
            send(win, 'log', line.trimEnd())
          }
        }
      })
      child.on('error', (e) => {
        fail(`启动 ds-evolve 失败: ${e.message}`)
      })
      child.on('exit', (code, signal) => {
        child = null
        if (settled) {
          return
        }
        if (code === 0 && signal == null) {
          finish()
          return
        }
        fail(`ds-evolve 意外退出（code=${code}${signal ? `, signal=${signal}` : ''}）`)
      })
    })
  },
}
