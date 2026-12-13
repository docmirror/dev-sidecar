export default {
  id: 'family',
  title: 'IPv4 / IPv6',
  phase: 'transport',
  risk: 'modifies',
  slot: 'dns.family',
  priority: 10,
  conflicts: [],
  variants (base, ctx) {
    return [{
      id: 'dns-family-4',
      name: 'dns family IPv4',
      ops: [{ type: 'setFamily', key: ctx.mappingKey, family: '4' }],
      echOn: ctx.echHas,
      warning: '会为该域名固定使用 IPv4 解析，需复核其它路径和 IPv6 环境。',
    }]
  },
}
