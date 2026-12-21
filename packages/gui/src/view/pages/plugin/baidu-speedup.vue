<script>
import { defineComponent } from 'vue'

import Plugin from '../../mixins/plugin'

export default defineComponent({
  name: 'BaiduSpeedup',
  mixins: [Plugin],

  data () {
    return {
      key: 'plugin.baidu_speedup',
      labelCol: { span: 4 },
      wrapperCol: { span: 20 },
    }
  },

  methods: {
    onEnabledChange (checked) {
      this.config.plugin.baidu_speedup.enabled = checked
    },
    onDurationChange (value) {
      this.config.plugin.baidu_speedup.setting.duration = value
    },
    async applyBefore () {
      const setting = this.config.plugin.baidu_speedup.setting
      const seconds = Number.parseInt(setting.duration, 10)
      setting.duration = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86400) : 300
    },
    async applyAfter () {
      const enabled = this.config.plugin.baidu_speedup.enabled === true
      if (enabled) {
        await this.$api.plugin.baidu_speedup.start()
      } else {
        await this.$api.plugin.baidu_speedup.close()
      }
      if (this.status.server?.enabled) {
        await this.$api.server.restart()
        this.$message.success('百度网盘提速规则已生效')
      } else {
        this.$message.info('代理服务未启动，设置将在启动代理服务后生效')
      }
    },
  },
})
</script>

<template>
  <ds-container>
    <template #header>
      百度网盘提速
    </template>

    <a-form v-if="config" :label-col="labelCol" :wrapper-col="wrapperCol">
      <a-form-item label="启用">
        <a-switch
          :checked="config.plugin.baidu_speedup.enabled"
          @change="onEnabledChange"
        />
        <div class="form-help">
          启用后拦截 pan.baidu.com 的极速下载券权益与消费接口，返回本地生成的响应；关闭后不再拦截。
        </div>
      </a-form-item>

      <a-form-item label="提速时长">
        <a-input-number
          :value="config.plugin.baidu_speedup.setting.duration"
          :min="1"
          :max="86400"
          :precision="0"
          addon-after="秒"
          @change="onDurationChange"
        />
        <div class="form-help">
          每次消费极速下载券时返回的时长，默认 300 秒；建议单次不超过 300 秒，结束后重新消费。
        </div>
      </a-form-item>

      <a-form-item label="使用前提">
        <div class="form-help">
          需要让百度网盘客户端流量经过 dev-sidecar 代理，并信任 dev-sidecar 的根证书。若客户端配置了独立代理，请将其指向本机代理地址 127.0.0.1:31181；若客户端自带证书包不信任根证书，需要先将 dev-sidecar 的根证书加入客户端证书配置。该功能可能违反百度网盘服务条款，请自行评估账号风险。
        </div>
      </a-form-item>

      <a-form-item :wrapper-col="{ offset: 4 }">
        <a-button type="primary" :loading="applyLoading" @click="apply()">
          保存并生效
        </a-button>
      </a-form-item>
    </a-form>
  </ds-container>
</template>
