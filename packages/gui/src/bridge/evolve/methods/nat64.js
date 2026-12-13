import { hasDomainInList } from './keys.js'

export default {
  id: 'nat64',
  title: 'NAT64',
  phase: 'transport',
  risk: 'destructive',
  variants (base, ctx) {
    const nat64 = base.dns.nat64 || {}
    if (!nat64.enabled || !nat64.prefix || hasDomainInList(nat64.domains, ctx.domain)) {
      return []
    }
    return [{
      id: 'nat64',
      name: 'NAT64 + ECH',
      ops: [{ type: 'addNat64', domains: [...(nat64.domains || []), ctx.domain] }],
      echOn: true,
      warning: '会为该域名启用 NAT64，需要确认 NAT64 网关可用且其它路径不受影响。',
    }]
  },
}
