export default {
  id: 'tls',
  title: 'TLS 版本兼容',
  phase: 'transport',
  risk: 'modifies',
  slot: 'setting.tls',
  priority: 10,
  conflicts: [],
  variants (base, ctx) {
    const setting = base.setting || {}
    const mapping = setting.tlsVersionMapping || {}
    const existing = mapping[ctx.domain]
    const forced12 = typeof existing === 'string'
      ? /1\.2/.test(existing)
      : !!(existing && existing.enabled !== false && /1\.2/.test(existing.version || existing.value || ''))
    if (setting.allowTls12 === true || forced12) {
      return []
    }
    // 按域名指定版本，而不是打开全局 allowTls12：只影响这个域名，
    // 其它站点仍保持 TLS 1.3 的最低版本要求。
    return [{
      id: 'tls12',
      name: 'allow TLS 1.2 (this domain only)',
      ops: [{ type: 'setTlsVersion', key: ctx.domain, version: 'TLSv1.2' }],
      echOn: ctx.echHas,
      warning: '会把该域名的最低 TLS 版本降到 1.2，可能存在降级风险；仅在目标确实不支持 1.3 时使用。',
    }]
  },
}
