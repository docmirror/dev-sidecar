<script>
import * as Icons from '@ant-design/icons-vue';

import { ipcRenderer } from 'electron'
import { BRAND_ICONS } from '@/view/components/icons/brand-icons'
import createMenus from '@/view/router/menu'
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import { appliedTheme, initTheme, getAntThemeConfig } from './composables/theme'
import { installOverlayGuard } from './utils/overlay-guard'

const MENU_OPEN_KEYS_STORAGE_KEY = 'ds:menu:openKeys'
const DEFAULT_MENU_OPEN_KEYS = ['/plugin']

function loadMenuOpenKeys () {
  try {
    const raw = localStorage.getItem(MENU_OPEN_KEYS_STORAGE_KEY)
    if (raw) {
      const stored = JSON.parse(raw)
      if (Array.isArray(stored) && stored.every(key => typeof key === 'string')) {
        return stored
      }
    }
  } catch (e) {
    console.warn('读取菜单展开状态失败:', e)
  }
  return [...DEFAULT_MENU_OPEN_KEYS]
}

function saveMenuOpenKeys (keys) {
  try {
    if (Array.isArray(keys) && keys.every(key => typeof key === 'string')) {
      localStorage.setItem(MENU_OPEN_KEYS_STORAGE_KEY, JSON.stringify(keys))
    }
  } catch (e) {
    console.warn('保存菜单展开状态失败:', e)
  }
}

export default {
  name: 'App',

  data() {
    return {
      locale: zhCN,
      info: {
        configProfiles: {
          internal: {},
          user: {},
          sharedRemote: {},
          personalRemote: {},
          selectedVersion: '',
          personalSelectedVersion: '',
          history: [],
          personalHistory: [],
        },
      },
      config: undefined,
      configReadyPromise: null,
      selectedKeys: [],
      openKeys: loadMenuOpenKeys(),
      menus: [],
      hideSearchBar: true,
      searchBarIsFocused: false,
      searchBarInputKeyupTimeout: null,
    }
  },

  computed: {
    theme() {
      return appliedTheme.value
    },
    themeConfig() {
      return getAntThemeConfig(this.theme === 'dark')
    },
    updateState() {
      return (this.$global && this.$global.update) || null
    },
    isPreRelease () {
      const version = this.info && this.info.version
      return typeof version === 'string' && version.includes('-')
    },
    // 预计算菜单图标引用，避免 ant-design-vue 渲染上下文无法访问 $options 方法
    menuIconMap () {
      const map = {}
      const resolveIcon = (icon) => {
        if (!icon) {
          return Icons.FileOutlined
        }
        // 品牌图标（npm / git / python）优先于 antd 图标解析
        if (BRAND_ICONS[icon]) {
          return BRAND_ICONS[icon]
        }
        const iconName = icon.replace(/(^|-)(\w)/g, (_, _s, c) => c.toUpperCase()) + 'Outlined'
        return Icons[iconName] || Icons.FileOutlined
      }
      for (const item of this.menus) {
        map[item.path] = resolveIcon(item.icon)
        if (item.children) {
          for (const child of item.children) {
            map[child.path] = resolveIcon(child.icon)
          }
        }
      }
      return map
    },
    /**
     * 底部展示的「配置版本」。
     *
     * 直接读当前生效配置的 app.metaInfo（配置文件里的 version 字段），
     * 而不是只读共享远程：个人远程配置优先级更高，启用后 metaInfo 会被个人配置覆盖。
     *
     * 来源按「版本号来自哪一层」判断，而不是只看 id：
     * 用户 config.json 里的 app.metaInfo 可能只保留了 id（例如 internal），
     * version 实际来自共享远程；这时不能因为它仍叫 internal 就显示「内置配置」。
     * 版本来源顺序：个人远程 > 共享远程 > 内置配置 > 用户配置。
     */
    configVersionInfo () {
      const hasVersion = value => value != null && value !== '' && value !== 0 && value !== '0'
      const meta = this.config?.app?.metaInfo || {}
      const profiles = this.info?.configProfiles || {}
      const layers = [
        { meta: profiles.personalRemote || {}, active: profiles.personalRemote?.enabled === true, label: '个人远程' },
        { meta: profiles.sharedRemote || {}, active: profiles.sharedRemote?.enabled === true, label: '共享远程' },
        { meta: profiles.internal || {}, active: true, label: '内置配置' },
        { meta: profiles.user || {}, active: true, label: '用户配置' },
      ]

      let id = meta.id || ''
      let version = hasVersion(meta.version) ? meta.version : null
      let source = ''
      let matched

      if (version != null) {
        matched = layers.find(layer => layer.active && hasVersion(layer.meta.version)
          && String(layer.meta.version) === String(version))
      } else {
        matched = layers.find(layer => layer.active && hasVersion(layer.meta.version))
        if (matched) {
          version = matched.meta.version
        }
      }

      if (version == null) {
        return { text: '', source: '' }
      }
      if (matched) {
        id = matched.meta.id || id || ''
        source = matched.label
      }

      return {
        text: id ? `${id}:${version}` : String(version),
        source,
      }
    },
    sharedVersionSelector () {
      const profiles = this.info?.configProfiles || {}
      const shared = profiles.sharedRemote || {}
      return {
        visible: shared.enabled === true,
        selected: profiles.selectedVersion || '',
        options: profiles.history || [],
        placeholder: shared.url ? '暂无可用版本（远程配置未下载成功）' : '未配置共享远程地址',
      }
    },
    personalVersionSelector () {
      const profiles = this.info?.configProfiles || {}
      const personal = profiles.personalRemote || {}
      return {
        visible: personal.enabled === true,
        selected: profiles.personalSelectedVersion || '',
        options: profiles.personalHistory || [],
        placeholder: personal.url ? '暂无可用版本（请重载远程配置）' : '未配置个人远程地址',
      }
    },
  },

  watch: {
    openKeys: {
      deep: true,
      handler (keys) {
        saveMenuOpenKeys(keys)
      },
    },
  },

  created() {
    this.menus = createMenus(this)
    this.configReadyPromise = this.refreshConfigAndInfo()
    ipcRenderer.on('config.changed', this.onConfigChanged)

    ipcRenderer.on('search-bar', (_, message) => {
      if (window.config.disableSearchBar) {
        this.hideSearchBar = true
        return
      }

      // 如果不是显示/隐藏操作，并且还未显示检索框，先按显示操作处理
      if (!message.key.includes('hide') && this.hideSearchBar) {
        message = { key: 'show-hide' }
      }

      try {
        if (message.key === 'show-hide') { // 显示/隐藏
          const hide = message.hideSearchBar != null ? message.hideSearchBar : !this.hideSearchBar

          // 如果为隐藏操作，但SearchBar未隐藏且未获取焦点，则获取焦点
          if (hide && !this.hideSearchBar && !this.searchBarIsFocused) {
            this.doSearchBarInputFocus()
            return
          }

          this.hideSearchBar = hide

          // 显示后，获取输入框焦点
          if (!this.hideSearchBar) {
            this.doSearchBarInputFocus()
          }
        } else if (message.key === 'search-next') { // 下一个
          this.doSearchBarSearch(message)
        } else if (message.key === 'search-previous') { // 上一个
          this.doSearchBarSearch(message, true)
        }
      } catch (e) {
        console.error('search-bar event handle error:', e)
      }
    })
  },

  async mounted() {
    if (this.configReadyPromise) {
      await this.configReadyPromise
    }

    // 初始化主题系统
    const appConfig = (this.config && this.config.app) || (this.$global && this.$global.config && this.$global.config.app) || {}
    const initialThemeMode = appConfig.theme || 'dark'
    this.cleanupTheme = initTheme(initialThemeMode)
    this.cleanupOverlayGuard = installOverlayGuard()

    // 设置默认选中的菜单项
    this.updateSelectedKeys(this.$route.fullPath)
  },

  beforeUnmount() {
    ipcRenderer.removeListener('config.changed', this.onConfigChanged)
    // 清理主题监听器
    if (this.cleanupTheme) {
      this.cleanupTheme()
    }
    if (this.cleanupOverlayGuard) {
      this.cleanupOverlayGuard()
    }
  },

  methods: {
    async setRemoteConfigVersion (suffix, version) {
      try {
        // 动态 api 桥接只传一个参数，必须用对象承载 suffix/version。
        await this.$api.config.setRemoteConfigVersion({ suffix: suffix || '', version: version || '' })
        await this.refreshConfigAndInfo()
        this.$message.success('远程配置版本已切换，请重启代理服务使其完全生效')
      } catch (e) {
        this.$message.error(`切换远程配置版本失败：${e.message || e}`)
      }
    },
    /**
     * 版本下拉项文案。
     * - 最新版本：显示当前 live 配置的 id/version，保证不选历史快照时也能看到版本号；
     * - 历史快照：显示配置自身版本号，并附带快照时间，便于同名版本区分。
     */
    versionOptionLabel (item) {
      const idVersion = item.id ? `${item.id}:${item.label}` : String(item.label ?? '')
      if (item.latest) {
        return idVersion ? `最新版本（${idVersion}）` : '最新版本'
      }
      const base = idVersion || String(item.version)
      const snapshot = this.formatSnapshotTime(item.version)
      return snapshot ? `${base}（快照 ${snapshot}）` : base
    },
    formatSnapshotTime (value) {
      const timestamp = Number(value)
      if (!Number.isFinite(timestamp) || timestamp <= 0) {
        return ''
      }
      const date = new Date(timestamp)
      if (Number.isNaN(date.getTime())) {
        return ''
      }
      const pad = num => String(num).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    },
    async refreshConfigAndInfo() {
      try {
        const config = await this.$api.config.get()
        if (config) {
          this.config = config
          this.$global.config = config
        } else {
          this.config = this.config || this.$global.config || {}
        }
      } catch (e) {
        console.error('刷新配置出现异常：', e)
        this.config = this.config || this.$global.config || {}
      }

      try {
        this.info = await this.$api.info.get()
      } catch (e) {
        console.error('刷新信息出现异常：', e)
      }
    },
    async onConfigChanged() {
      await this.refreshConfigAndInfo()
    },
    updateSelectedKeys(currentPath) {
      for (const item of this.menus || []) {
        if (item.path === currentPath) {
          this.selectedKeys = [item.path]
          return
        }
        if (item.children) {
          for (const child of item.children) {
            if (child.path === currentPath) {
              this.selectedKeys = [child.path]
              if (!this.openKeys.includes(item.path)) {
                this.openKeys = [...this.openKeys, item.path]
              }
              return
            }
          }
        }
      }
      // 默认选中第一个菜单项
      if (this.menus && this.menus.length > 0) {
        this.selectedKeys = [this.menus[0].path]
      }
    },
    handleMenuClick({ key }) {
      console.log('menu click:', key)
      window.config.disableSearchBar = false
      this.$router.replace(key)
      this.selectedKeys = [key]
      // 确保点击子菜单项时父级保持展开
      for (const item of this.menus) {
        if (item.children) {
          for (const child of item.children) {
            if (child.path === key && !this.openKeys.includes(item.path)) {
              this.openKeys = [...this.openKeys, item.path]
              return
            }
          }
        }
      }
    },
    async openExternal(url) {
      await this.$api.ipc.openExternal(url)
    },
    doSearchBarInputFocus() {
      this.$nextTick(() => {
        const searchBarInput = document.getElementById('search-bar-input')
        if (searchBarInput) {
          searchBarInput.focus()
        }
      })
    },
    doSearchBarSearch(message, isPrevious) {
      this.$nextTick(() => {
        const searchBarInput = document.getElementById('search-bar-input')
        if (searchBarInput) {
          const event = new CustomEvent('search-bar-search', {
            detail: { keyword: searchBarInput.value, isPrevious }
          })
          document.dispatchEvent(event)
        }
      })
    },
    onSearchBarInput(value) {
      const event = new CustomEvent('search-bar-input', {
        detail: { keyword: value }
      })
      document.dispatchEvent(event)
    },
    onSearchBarInputKeyup(event) {
      if (this.searchBarInputKeyupTimeout) {
        clearTimeout(this.searchBarInputKeyupTimeout)
      }
      this.searchBarInputKeyupTimeout = setTimeout(() => {
        this.onSearchBarInput(event.target.value)
      }, 300)
    },
    onSearchBarFocus() {
      this.searchBarIsFocused = true
    },
    onSearchBarBlur() {
      this.searchBarIsFocused = false
    },
  },
}
</script>

<template>
  <a-config-provider :locale="locale" :theme="themeConfig">
    <!-- antd-vue 4 静态 Modal/$confirm/$success/message 需要 App 上下文，否则可能只出遮罩 -->
    <a-app>
      <div
        v-if="updateState && updateState.downloading"
        class="update-progress-banner"
      >
        正在下载新版本：{{ Math.floor(updateState.progress || 0) }}%
      </div>
      <div class="ds_layout">
      <a-layout>
        <a-layout-sider :style="{ background: theme === 'dark' ? '#1e1f22' : '#ffffff', overflowY: 'auto' }">
          <div class="logo" />
          <div class="aside">
            <a-menu
              mode="inline"
              v-model:selectedKeys="selectedKeys"
              v-model:openKeys="openKeys"
              @click="handleMenuClick"
            >
              <template v-for="item in menus" :key="item.path">
                <a-sub-menu v-if="item.children && item.children.length" :key="item.path">
                  <template #icon>
                    <component :is="menuIconMap[item.path]" />
                  </template>
                  <template #title>{{ item.title }}</template>
                  <a-menu-item v-for="child in item.children" :key="child.path">
                    <template #icon>
                      <component :is="menuIconMap[child.path]" />
                    </template>
                    {{ child.title }}
                  </a-menu-item>
                </a-sub-menu>
                <a-menu-item v-else :key="item.path">
                  <template #icon>
                    <component :is="menuIconMap[item.path]" />
                  </template>
                  {{ item.title }}
                </a-menu-item>
              </template>
            </a-menu>
          </div>
        </a-layout-sider>
        <a-layout>
          <!-- <a-layout-header>Header</a-layout-header> -->
          <a-layout-content>
            <div v-if="isPreRelease" class="pre-release-banner">
              当前运行的是测试版本，可能不稳定，请谨慎使用
            </div>
            <div v-show="!hideSearchBar" class="search-bar">
              <a-input
                id="search-bar-input"
                placeholder="搜索..."
                @keyup="onSearchBarInputKeyup"
                @focus="onSearchBarFocus"
                @blur="onSearchBarBlur"
              />
            </div>
            <div class="content-inner">
              <router-view id="document" />
            </div>
          </a-layout-content>
          <a-layout-footer>
            <div class="footer">
              <div class="footer-config-row">
                <!-- 只有内置配置生效时才显示版本行；共享/个人/用户配置由下方版本选择器展示，避免重复。 -->
                <div v-if="configVersionInfo.source === '内置配置' && configVersionInfo.text" class="config-version">
                  <label>配置版本：</label>
                  <code>{{ configVersionInfo.text }}</code>
                  <span v-if="configVersionInfo.source" class="config-version-source">（{{ configVersionInfo.source }}）</span>
                </div>

                <div v-if="sharedVersionSelector.visible" class="config-profile-selector">
                  <label>共享远程版本：</label>
                  <a-select
                    :value="sharedVersionSelector.selected"
                    :placeholder="sharedVersionSelector.placeholder"
                    :dropdown-match-select-width="false"
                    :dropdown-style="{ minWidth: '380px' }"
                    size="small"
                    style="width: 350px"
                    @change="version => setRemoteConfigVersion('', version)"
                  >
                    <a-select-option v-if="!sharedVersionSelector.options.length" value="" disabled>
                      {{ sharedVersionSelector.placeholder }}
                    </a-select-option>
                    <a-select-option
                      v-for="item in sharedVersionSelector.options"
                      :key="item.version || 'latest'"
                      :value="item.version"
                    >
                      {{ versionOptionLabel(item) }}
                    </a-select-option>
                  </a-select>
                </div>

                <div v-if="personalVersionSelector.visible" class="config-profile-selector">
                  <label>个人远程版本：</label>
                  <a-select
                    :value="personalVersionSelector.selected"
                    :placeholder="personalVersionSelector.placeholder"
                    :dropdown-match-select-width="false"
                    :dropdown-style="{ minWidth: '380px' }"
                    size="small"
                    style="width: 350px"
                    @change="version => setRemoteConfigVersion('_personal', version)"
                  >
                    <a-select-option v-if="!personalVersionSelector.options.length" value="" disabled>
                      {{ personalVersionSelector.placeholder }}
                    </a-select-option>
                    <a-select-option
                      v-for="item in personalVersionSelector.options"
                      :key="item.version || 'latest'"
                      :value="item.version"
                    >
                      {{ versionOptionLabel(item) }}
                    </a-select-option>
                  </a-select>
                </div>
              </div>

              <div class="mt5">
                ©2020-{{ new Date().getFullYear() }} docmirror.cn by
                <a @click="openExternal('https://github.com/greper')">Greper</a>,
                <a @click="openExternal('https://github.com/wangliang181230')">WangLiang</a>,
                <a @click="openExternal('https://github.com/cute-omega')">CuteOmega</a>
                <span class="ml5">{{ info.version }}</span>
                <!-- 内核身份：只展示提交 SHA（内核 version 已废弃）；完整 SHA 放 tooltip 便于排障对照 -->
                <span
                  class="ml5"
                  :title="info.kernel && info.kernel.shaFull ? '内核完整提交：' + info.kernel.shaFull : '未取到内核提交（可能是未经 prebuild 的构建）'"
                >内核 ds-core@{{ info.kernel && info.kernel.sha ? info.kernel.sha : '未知' }}</span>
                <span v-if="isPreRelease" class="pre-release-tag">非正式版</span>
              </div>
            </div>
          </a-layout-footer>
        </a-layout>
      </a-layout>
    </div>
    </a-app>
  </a-config-provider>
</template>

<style scoped>
.footer-config-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px 16px;
}

.update-progress-banner {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2000;
  padding: 6px 14px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  font-size: 13px;
}

.footer {
  text-align: center;
}

.config-version,
.config-profile-selector {
  display: flex;
  align-items: center;
  gap: 4px;
}

.config-version-source {
  opacity: 0.75;
}
</style>

