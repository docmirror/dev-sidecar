// Evolve：引擎不在本仓库内，安装包也不携带引擎。
// 用户激活订阅后，GUI 通过激活服务下载经 ML-DSA-65 签名清单校验的 V8 字节码引擎到用户缓存目录，
// 之后复用 Electron 自带的 Node 运行时（ELECTRON_RUN_AS_NODE=1）启动引擎。
import { spawn } from 'node:child_process'
import { activateLicense, getLicenseStatus } from './license-client.js'
import { ensureEngine } from './runtime.js'

function send (win, key, value) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('evolve', { key, value })
  }
}

function spawnEngine (engine, args, stdio) {
  return spawn(process.execPath, [engine.entry, ...args], {
    stdio,
    windowsHide: true,
    // 复用 dev-sidecar 自带的 Electron Node 运行时
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DS_EVOLVE_ENGINE_DIR: engine.dir },
  })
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

function publicStatus (status) {
  if (status.ok) {
    return {
      ok: true,
      licensed: true,
      plan: status.plan,
      licenseId: status.licenseId,
      expiresAt: status.expiresAt,
      remainingDays: status.remainingDays,
    }
  }
  return {
    ok: false,
    licensed: false,
    code: status.code || status.error,
    message: status.message,
  }
}

export default {
  install (context) {
    const { win, ipcMain: ipc } = context
    let child = null
    let starting = false
    let settled = false
    let licenseBusy = false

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

    ipc.on('evolve', async (event, arg) => {
      if (!arg || !arg.key) {
        return
      }
      if (arg.key === 'license-status') {
        if (licenseBusy) {
          return
        }
        licenseBusy = true
        try {
          send(win, 'license', { action: 'status', ...publicStatus(getLicenseStatus()) })
        } finally {
          licenseBusy = false
        }
        return
      }
      if (arg.key === 'activate') {
        if (licenseBusy) {
          return
        }
        const code = String(arg.code || '').trim()
        if (!code) {
          send(win, 'license', { action: 'activate', ok: false, licensed: false, message: '请输入卡密' })
          return
        }
        licenseBusy = true
        try {
          const result = await activateLicense(code)
          if (!result.ok) {
            send(win, 'license', { action: 'activate', ...publicStatus(result) })
            return
          }
          // 激活成功后立即下载引擎，失败不否定激活结果，下次运行时再重试
          let engineError = null
          if (!process.env.DS_EVOLVE_DIR) {
            const engine = await ensureEngine()
            if (!engine.ok) {
              engineError = engine.error
            }
          }
          send(win, 'license', {
            action: 'activate',
            ...publicStatus(result),
            renewed: Boolean(result.renewed),
            engineError,
          })
        } catch (e) {
          send(win, 'license', {
            action: 'activate',
            ok: false,
            licensed: false,
            message: e.message || '激活失败',
          })
        } finally {
          licenseBusy = false
        }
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
      if (child || starting) {
        send(win, 'error', '已有任务正在运行')
        return
      }
      const options = arg.options || {}
      if (!options.domain || !String(options.domain).trim()) {
        send(win, 'error', '请输入域名')
        return
      }
      starting = true
      let engine
      try {
        engine = await ensureEngine()
      } finally {
        starting = false
      }
      if (!engine.ok) {
        send(win, 'error', engine.error)
        return
      }

      settled = false
      child = spawnEngine(engine, buildArgs(options), ['pipe', 'pipe', 'pipe'])

      let buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        buffer += chunk
        while (true) {
          const idx = buffer.indexOf('\n')
          if (idx < 0) {
            break
          }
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
