import dns from 'node:dns'

export default {
  id: 'family',
  title: 'IPv4 / IPv6',
  phase: 'transport',
  risk: 'modifies',
  slot: 'dns.family',
  priority: 10,
  conflicts: [],
  async variants (base, ctx) {
    // 没有 AAAA 记录的域名本来只会走 IPv4，固定 IPv4 是行为空转，不生成候选。
    try {
      const ipv6 = await dns.promises.resolve6(ctx.domain)
      if (!ipv6 || ipv6.length === 0) {
        return []
      }
    } catch {
      return []
    }
    return [{
      id: 'dns-family-4',
      name: 'dns family IPv4',
      ops: [{ type: 'setFamily', key: ctx.mappingKey, family: '4' }],
      echOn: ctx.echHas,
      warning: '会为该域名固定使用 IPv4 解析，需复核其它路径和 IPv6 环境。',
    }]
  },
}
