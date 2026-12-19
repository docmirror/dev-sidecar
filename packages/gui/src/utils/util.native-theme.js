/**
 * 把应用内主题（app.theme）同步到 Electron 原生主题。
 */
import DevSidecar from '@blue-frontier/dev-sidecar'
import electron from '../electron.js'

const { nativeTheme } = electron

const VALID_MODES = new Set(['dark', 'light', 'system'])

/**
 * 设置 Electron 原生主题。
 * @param {'dark'|'light'|'system'} mode 应用主题模式
 */
export function setNativeTheme (mode) {
  const safeMode = VALID_MODES.has(mode) ? mode : 'system'
  try {
    if (nativeTheme.themeSource !== safeMode) {
      nativeTheme.themeSource = safeMode
    }
  } catch (e) {
    console.warn('[native-theme] 设置原生主题失败:', safeMode, e)
  }
}

/**
 * 从当前应用配置读取 app.theme 并同步到原生主题。
 */
export function applyAppThemeToNative () {
  let mode = 'system'
  try {
    const config = DevSidecar.api.config.get()
    mode = (config && config.app && config.app.theme) || 'dark'
  } catch (e) {
    console.warn('[native-theme] 读取应用主题失败，使用 system:', e)
  }
  setNativeTheme(mode)
}
