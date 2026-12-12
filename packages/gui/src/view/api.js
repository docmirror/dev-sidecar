const { ipcRenderer, shell } = window.electron
import lodash from 'lodash'

let inited = false
let apiObj = null
export function apiInit (app) {
  const invoke = (api, args) => {
    return ipcRenderer.invoke('apiInvoke', [api, args]).catch((e) => {
      const notification = app.config.globalProperties.$notification
      if (notification) {
        notification.error({
          message: 'Api invoke error',
          description: e.message,
        })
      }
      throw e
    })
  }
  const send = (channel, message) => {
    console.log('ipcRenderer.send, channel=', channel, ', message=', message)
    return ipcRenderer.send(channel, message)
  }

  apiObj = {
    ipc: {
      on (channel, callback) {
        ipcRenderer.on(channel, callback)
      },
      removeAllListeners (channel) {
        ipcRenderer.removeAllListeners(channel)
      },
      removeListener (channel, callback) {
        ipcRenderer.removeListener(channel, callback)
      },
      invoke,
      // 直达 Electron 通道的调用，供不走后端 API 注册表的专用通道使用（如 diagnostics）
      invokeChannel (channel, message) {
        return ipcRenderer.invoke(channel, message)
      },
      postMessage (channel, ...args) {
        ipcRenderer.postMessage(channel, ...args)
      },
      send,
      async openExternal (href) {
        await shell.openExternal(href)
      },
      openPath (file) {
        return invoke('shell.openPath', file)
      },
    },
  }

  const bindApi = (api, param1) => {
    lodash.set(apiObj, api, (param2) => {
      return invoke(api, param2 || param1)
    })
  }

  if (!inited) {
    return invoke('getApiList').then((list) => {
      inited = true
      for (const item of list) {
        bindApi(item)
      }
      console.log('api inited:', apiObj)
      return apiObj
    })
  }

  return new Promise((resolve) => {
    resolve(apiObj)
  })
}
export function useApi () {
  return apiObj
}
