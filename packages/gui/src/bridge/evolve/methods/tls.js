export default {
  id: 'tls',
  title: 'TLS 版本兼容',
  phase: 'transport',
  risk: 'modifies',
  slot: 'setting.tls',
  priority: 10,
  conflicts: [],
  variants (base, ctx) {
    if (base.setting && base.setting.allowTls12 === true) {
      return []
    }
    return [{
      id: 'tls12',
      name: 'allow TLS 1.2',
      ops: [{ type: 'setSetting', key: 'allowTls12', value: true }],
      echOn: ctx.echHas,
      warning: '会放宽 TLS 版本限制，可能降低安全性；仅在目标站点不支持更高版本时使用。',
    }]
  },
}
