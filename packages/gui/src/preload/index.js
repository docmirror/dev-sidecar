import { contextBridge, ipcRenderer } from 'electron'

// 渲染进程只能访问这里显式列出的通道。contextBridge 不是安全边界：
// 不做白名单的话，页面里的任意脚本都能调用 apiInvoke（即整个后端 API）。
const INVOKE_CHANNELS = new Set([
  'apiInvoke', // 后端 API 注册表（getApiList、shell.openExternal 等）
  'diagnostics', // 网页诊断会话
  'feedback', // 反馈日志打包
])

const SEND_CHANNELS = new Set([
  'close',
  'change-showHideShortcut',
  'auto-start',
  'file-selector',
  'electron-baidu-tongji-message',
  'update',
  // main.js 的启动日志（主进程没有对应监听器，仅用于观察）
  'main.js start',
  'main.js finished',
  'view初始化出现未知异常：',
  '[ERROR] 页面加载出现未知异常：',
])

const LISTEN_CHANNELS = new Set([
  'close.showTip',
  'search-bar',
  'shortcut.register-failed',
  'config.changed',
  'error.core',
  'error',
  'status',
  'speed',
  'traffic',
  'update',
  'auto-start',
  'file-selector',
  'electron-baidu-tongji-reply',
  'diagnostics',
])

function assertAllowed (channels, channel, method) {
  if (!channels.has(channel)) {
    throw new Error(`[preload] 禁止的 IPC 通道: ${method} ${channel}`)
  }
}

// main.js 用动态通道名上报脚本异常，只允许这个前缀。
function assertSendAllowed (channel) {
  if (!SEND_CHANNELS.has(channel) && !String(channel).startsWith('[ERROR] ')) {
    assertAllowed(SEND_CHANNELS, channel, 'send')
  }
}

// 绝不把 Electron 的 event 对象交给渲染进程：event.sender 就是完整的
// ipcRenderer，会把上面所有白名单全部绕过。同时包装回调，让渲染侧拿到的
// 参数与原始 listener 的形参一致（去掉第一个 event 参数）。
const wrappedListeners = new WeakMap()

function wrapListener (channel, listener, once) {
  if (typeof listener !== 'function') {
    throw new TypeError('[preload] IPC listener 必须是函数')
  }
  assertAllowed(LISTEN_CHANNELS, channel, once ? 'once' : 'on')

  let byChannel = wrappedListeners.get(listener)
  if (!byChannel) {
    byChannel = new Map()
    wrappedListeners.set(listener, byChannel)
  }
  const cached = byChannel.get(channel)
  if (cached) {
    return cached
  }

  const wrapped = once
    ? (_event, ...args) => {
        byChannel.delete(channel)
        listener(...args)
      }
    : (_event, ...args) => listener(...args)

  byChannel.set(channel, wrapped)
  return wrapped
}

function unwrapListener (channel, listener) {
  const wrapped = wrappedListeners.get(listener)?.get(channel)
  if (!wrapped) {
    return null
  }
  wrappedListeners.get(listener).delete(channel)
  return wrapped
}

contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send (channel, ...args) {
      assertSendAllowed(channel)
      ipcRenderer.send(channel, ...args)
    },
    on (channel, listener) {
      ipcRenderer.on(channel, wrapListener(channel, listener, false))
    },
    once (channel, listener) {
      ipcRenderer.once(channel, wrapListener(channel, listener, true))
    },
    removeListener (channel, listener) {
      const wrapped = unwrapListener(channel, listener)
      if (wrapped) {
        ipcRenderer.removeListener(channel, wrapped)
      }
    },
    removeAllListeners (channel) {
      assertAllowed(LISTEN_CHANNELS, channel, 'removeAllListeners')
      ipcRenderer.removeAllListeners(channel)
    },
    invoke (channel, ...args) {
      assertAllowed(INVOKE_CHANNELS, channel, 'invoke')
      return ipcRenderer.invoke(channel, ...args)
    },
  },
})
