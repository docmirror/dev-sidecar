/**
 * 把应用内主题（app.theme）同步到 Electron 原生主题。
 *
 * 应用内的 dark/light 主题只作用于渲染进程的 CSS（data-theme），
 * 但 Windows/macOS 的原生标题栏由主进程的 nativeTheme 决定。
 * 不设置 nativeTheme.themeSource 时它跟随系统，于是系统为亮色、
 * 应用为暗色时，标题栏仍是白色（截图里的问题）。
 *
 * nativeTheme.themeSource 取值与 app.theme 一致：'dark' | 'light' | 'system'，
 * 其中 'system' 表示跟随系统，正好对应 Electron 的默认值。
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
    // 主题设置失败不应影响启动，仅记录到 stderr（此工具运行在主进程）
    console.warn('[native-theme] 设置原生主题失败:', safeMode, e)
  }
}

/**
 * 从当前应用配置读取 app.theme 并同步到原生主题。
 * 需要在配置加载后、创建窗口前调用一次；主题变更时再调用一次。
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
