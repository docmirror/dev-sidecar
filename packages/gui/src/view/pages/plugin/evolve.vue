<template>
  <div class="evolve-page">
    <a-card title="Evolve 域名优化" :bordered="false">
      <div class="evolve-license">
        <div class="evolve-license-row">
          <span v-if="!licenseChecked" class="evolve-license-tip">正在检查订阅状态...</span>
          <template v-else-if="license && license.licensed">
            <a-tag color="green">已订阅</a-tag>
            <span>到期时间：{{ formatDate(license.expiresAt) }}（剩余约 {{ license.remainingDays }} 天）</span>
          </template>
          <template v-else>
            <a-tag color="orange">未激活</a-tag>
            <span class="evolve-license-tip">{{ (license && license.message) || '请使用卡密激活订阅' }}</span>
          </template>
          <a-button size="small" :loading="licenseBusy" @click="refreshLicense">刷新状态</a-button>
        </div>
        <a-form layout="inline" class="evolve-activate-form" @submit.prevent>
          <a-form-item label="卡密">
            <a-input-password
              v-model:value="cardCode"
              placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
              style="width: 280px"
              @press-enter="activateLicense"
            />
          </a-form-item>
          <a-form-item>
            <a-button type="primary" :loading="licenseBusy" @click="activateLicense">
              {{ license && license.licensed ? '续费' : '激活' }}
            </a-button>
          </a-form-item>
          <span class="evolve-license-tip">还没有卡密？请先前往购买页面购买。激活成功后会自动下载引擎。</span>
        </a-form>
      </div>
      <p class="evolve-tip">
        对目标域名测试 dev-sidecar 的 SNI、ECH、DNS、预设 IP、proxy 规则等方法，输出最佳 server 配置。
        默认 3 次采样，并对前 3 名追加 5 次稳定性复核。
      </p>
      <a-form layout="inline" class="evolve-form">
        <a-form-item label="域名">
          <a-input v-model:value="domain" placeholder="x.com" allow-clear @press-enter="start" />
        </a-form-item>
        <a-form-item label="URL（可选）">
          <a-input v-model:value="url" placeholder="https://x.com/" allow-clear @press-enter="start" />
        </a-form-item>
        <a-form-item>
          <a-button type="primary" :loading="running" @click="start">开始优化</a-button>
          <a-button v-if="running" danger class="evolve-cancel" @click="cancel">取消</a-button>
        </a-form-item>
      </a-form>

      <div v-if="supportedMethods.length" class="evolve-methods">
        <span class="evolve-methods-label">覆盖手段：</span>
        <a-tag
          v-for="method in supportedMethods"
          :key="method.id"
          :title="method.conflicts && method.conflicts.length ? `互斥: ${method.conflicts.join(', ')}；优先级 ${method.priority}` : `优先级 ${method.priority}`"
        >
          {{ method.title }}<span v-if="method.provider && method.provider !== 'builtin'"> · {{ method.providerTitle }}</span>
        </a-tag>
      </div>

      <a-alert v-if="error" type="error" :message="error" show-icon class="evolve-alert" />
      <a-alert
        v-if="warnings.length"
        type="warning"
        message="推荐配置需要复核"
        :description="warnings.join('；')"
        show-icon
        class="evolve-alert"
      />

      <a-spin :spinning="running" tip="正在测试候选配置，可能需要几分钟">
        <a-table
          v-if="rows.length"
          :columns="columns"
          :data-source="rows"
          :pagination="false"
          size="small"
          row-key="name"
          class="evolve-table"
        />
      </a-spin>

      <div v-if="logText" class="evolve-block">
        <div class="evolve-block-title">运行日志</div>
        <pre class="evolve-log">{{ logText }}</pre>
      </div>

      <div v-if="resultJson" class="evolve-block">
        <div class="evolve-block-title">
          最佳配置
          <a-button size="small" @click="copyJson">复制 JSON</a-button>
        </div>
        <pre class="evolve-json">{{ resultJson }}</pre>
      </div>
    </a-card>
  </div>
</template>

<script>
export default {
  name: 'Evolve',
  data () {
    return {
      domain: '',
      url: '',
      running: false,
      logs: [],
      rows: [],
      result: null,
      error: null,
      evolveHandler: null,
      license: null,
      licenseChecked: false,
      licenseBusy: false,
      licenseAction: '',
      cardCode: '',
      columns: [
        { title: '候选', dataIndex: 'name', key: 'name', width: 260 },
        {
          title: '风险',
          dataIndex: 'risk',
          key: 'risk',
          width: 70,
          customRender: ({ text }) => (text ? '需复核' : ''),
        },
        {
          title: '结果',
          dataIndex: 'ok',
          key: 'ok',
          width: 80,
          customRender: ({ text }) => (text ? 'ok' : 'FAIL'),
        },
        { title: 'code', dataIndex: 'code', key: 'code', width: 70 },
        {
          title: 'TTFB',
          dataIndex: 'ttfb',
          key: 'ttfb',
          width: 90,
          customRender: ({ text }) => (text == null ? '-' : `${text}ms`),
        },
        { title: '采样', dataIndex: 'samples', key: 'samples', width: 80 },
        { title: '备注', dataIndex: 'note', key: 'note', ellipsis: true },
      ],
    }
  },
  computed: {
    logText () {
      return this.logs.join('\n')
    },
    resultJson () {
      return this.result ? JSON.stringify(this.result.output, null, 2) : ''
    },
    warnings () {
      return this.result?.output?._evolve?.warnings || []
    },
    supportedMethods () {
      return this.result?.methods || []
    },
  },
  mounted () {
    this.evolveHandler = (event, message) => this.handleEvolve(message)
    this.$api.ipc.on('evolve', this.evolveHandler)
    this.refreshLicense()
  },
  beforeUnmount () {
    if (this.evolveHandler) {
      this.$api.ipc.removeListener('evolve', this.evolveHandler)
      this.evolveHandler = null
    }
  },
  methods: {
    formatDate (iso) {
      if (!iso) {
        return '-'
      }
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) {
        return iso
      }
      const pad = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    },
    refreshLicense () {
      if (this.licenseBusy) {
        return
      }
      this.licenseBusy = true
      this.licenseAction = 'status'
      this.$api.evolve.licenseStatus()
    },
    activateLicense () {
      if (this.licenseBusy) {
        return
      }
      const code = String(this.cardCode || '').trim()
      if (!code) {
        this.$message.warning('请输入卡密')
        return
      }
      this.licenseBusy = true
      this.licenseAction = 'activate'
      this.$api.evolve.activate(code)
    },
    handleLicense (message) {
      this.licenseBusy = false
      this.licenseChecked = true
      this.license = message
      if (this.licenseAction === 'activate') {
        if (message.ok && message.licensed) {
          this.cardCode = ''
          this.$message.success(message.renewed ? '续费成功' : '激活成功')
          if (message.engineError) {
            this.$message.warning(`引擎下载失败：${message.engineError}`)
          }
        } else {
          this.$message.error(message.message || '激活失败')
        }
      }
    },
    start () {
      if (this.running) {
        return
      }
      if (!this.license || !this.license.licensed) {
        this.$message.warning('请先激活或续费订阅')
        return
      }
      const domain = String(this.domain || '').trim()
      if (!domain) {
        this.$message.warning('请输入域名')
        return
      }
      this.running = true
      this.logs = []
      this.rows = []
      this.result = null
      this.error = null
      this.$api.evolve.run({
        domain,
        url: String(this.url || '').trim() || undefined,
      })
    },
    cancel () {
      this.$api.evolve.cancel()
      this.$message.info('正在取消...')
    },
    handleEvolve (message) {
      if (!message || !message.key) {
        return
      }
      if (message.key === 'log') {
        this.logs.push(message.value)
        return
      }
      if (message.key === 'license') {
        this.handleLicense(message.value)
        return
      }
      if (message.key === 'done') {
        this.running = false
        this.result = message.value
        this.rows = message.value.rows || []
        return
      }
      if (message.key === 'error') {
        this.running = false
        if (message.value === '已取消') {
          this.$message.info('已取消')
          return
        }
        this.error = message.value
        this.$message.error(message.value)
      }
    },
    async copyJson () {
      try {
        await navigator.clipboard.writeText(this.resultJson)
        this.$message.success('已复制')
      } catch (e) {
        this.$message.error(`复制失败：${e.message || e}`)
      }
    },
  },
}
</script>

<style scoped>
.evolve-license {
  margin-bottom: 16px;
  padding: 12px 14px;
  border-radius: 6px;
  background: rgba(127, 127, 127, 0.08);
}
.evolve-license-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.evolve-license-row .ant-btn {
  margin-left: auto;
}
.evolve-license-tip {
  color: rgba(127, 127, 127, 0.95);
}
.evolve-activate-form {
  row-gap: 8px;
}
.evolve-tip {
  margin-bottom: 16px;
  color: rgba(127, 127, 127, 0.95);
  line-height: 1.7;
}
.evolve-form {
  margin-bottom: 8px;
}
.evolve-cancel {
  margin-left: 8px;
}
.evolve-methods {
  margin: 8px 0 12px;
  line-height: 2;
}
.evolve-methods-label {
  margin-right: 8px;
  color: rgba(127, 127, 127, 0.95);
}
.evolve-alert {
  margin: 12px 0;
}
.evolve-table {
  margin: 12px 0;
}
.evolve-block {
  margin-top: 18px;
}
.evolve-block-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-weight: 600;
}
.evolve-log,
.evolve-json {
  max-height: 360px;
  overflow: auto;
  margin: 0;
  padding: 12px;
  border-radius: 6px;
  background: rgba(127, 127, 127, 0.1);
  font-family: Consolas, Monaco, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}
.evolve-json {
  max-height: 520px;
}
</style>
