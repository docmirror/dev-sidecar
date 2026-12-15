/**
 * 渲染进程访问 IPC 的统一入口。
 *
 * 不能在模块顶层直接 `const { ipcRenderer } = window.electron`：preload 注入
 * 失败时这会抛一个不可读的 TypeError，且发生在模块求值阶段，整个应用白屏。
 * 这里提供无操作兜底，让页面至少能显示出来并报出明确错误。
 */
function noop () {}
const ipcUnavailable = () => Promise.reject(new Error('Electron preload 未加载，IPC 不可用'))

const injected = globalThis.window?.electron?.ipcRenderer

export const ipcRenderer = injected || {
  on: noop,
  once: noop,
  send: noop,
  invoke: ipcUnavailable,
  removeListener: noop,
  removeAllListeners: noop,
}

export default ipcRenderer
